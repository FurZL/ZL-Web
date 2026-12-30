package imgworker

import (
	"context"
	"log"
	"sync"
	"time"
)

// Runner coordinates concurrent worker goroutines polling image_processing_jobs
// and an optional periodic lightweight patrol for orphaned unfinished images.
type Runner struct {
	Store             JobStore
	Reconciler        OrphanReconciler
	Processor         *Processor
	Concurrency       int
	PollInterval      time.Duration
	HeartbeatInterval time.Duration
	ReconcileInterval time.Duration
	ReconcileGrace    time.Duration
}

// Run launches Concurrency workers (plus an optional periodic orphan patrol)
// and blocks until ctx is cancelled and all in-flight jobs finish draining.
func (r *Runner) Run(ctx context.Context) {
	n := r.Concurrency
	if n < 1 {
		n = 1
	}
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			r.loop(ctx, id)
		}(i)
	}
	if r.Reconciler != nil && r.ReconcileInterval > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			r.reconcileLoop(ctx)
		}()
	}
	wg.Wait()
}

func (r *Runner) reconcileLoop(ctx context.Context) {
	grace := r.ReconcileGrace
	if grace <= 0 {
		grace = 5 * time.Minute
	}
	ticker := time.NewTicker(r.ReconcileInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			qCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			inserted, err := r.Reconciler.ReconcileOrphanedJobs(qCtx, grace)
			cancel()
			if err != nil {
				if ctx.Err() != nil {
					return
				}
				log.Printf("zl-image-worker: patrol reconcile error: %v", err)
				continue
			}
			if inserted > 0 {
				log.Printf("zl-image-worker: patrol reconciled %d orphaned image job(s)", inserted)
			}
		}
	}
}

func (r *Runner) loop(ctx context.Context, workerID int) {
	poll := r.PollInterval
	if poll <= 0 {
		poll = PollInterval
	}
	for {
		if ctx.Err() != nil {
			return
		}
		worked, err := r.ProcessOnce(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("zl-image-worker[%d]: claim/process error: %v", workerID, err)
			sleepContext(ctx, poll)
			continue
		}
		if !worked {
			sleepContext(ctx, poll)
		}
	}
}

// ProcessOnce claims and executes at most one job. Returns (true, nil) when a
// job was claimed (even if it failed and was rescheduled).
func (r *Runner) ProcessOnce(ctx context.Context) (bool, error) {
	claimCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	job, err := r.Store.Claim(claimCtx)
	cancel()
	if err != nil {
		return false, err
	}
	if job == nil {
		return false, nil
	}

	hbInterval := r.HeartbeatInterval
	if hbInterval <= 0 {
		hbInterval = HeartbeatInterval
	}
	hbCtx, stopHB := context.WithCancel(context.Background())
	var hbWG sync.WaitGroup
	hbWG.Add(1)
	go func() {
		defer hbWG.Done()
		ticker := time.NewTicker(hbInterval)
		defer ticker.Stop()
		for {
			select {
			case <-hbCtx.Done():
				return
			case <-ticker.C:
				renewCtx, cancel := context.WithTimeout(hbCtx, 5*time.Second)
				ok, err := r.Store.RenewLease(renewCtx, job.JobID, job.LeaseToken)
				cancel()
				if err != nil {
					log.Printf("zl-image-worker: lease renew failed job=%s: %v", job.JobID, err)
				} else if !ok {
					return
				}
			}
		}
	}()

	// Execute the job with a bounded timeout so a stuck upstream never leaks a worker.
	jobCtx, cancelJob := context.WithTimeout(ctx, 90*time.Second)
	err = r.execute(jobCtx, job)
	cancelJob()

	stopHB()
	hbWG.Wait()

	finishCtx, cancelFinish := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelFinish()
	if err != nil {
		log.Printf("zl-image-worker: job failed kind=%s image=%s attempt=%d: %v", job.Kind, job.ImageID, job.Attempts, err)
		if finErr := r.Store.Finish(finishCtx, job, false); finErr != nil {
			log.Printf("zl-image-worker: finish(false) failed job=%s: %v", job.JobID, finErr)
		}
		return true, nil
	}

	if finErr := r.Store.Finish(finishCtx, job, true); finErr != nil {
		log.Printf("zl-image-worker: finish(true) failed job=%s: %v", job.JobID, finErr)
	}
	return true, nil
}

func (r *Runner) execute(ctx context.Context, job *ClaimedJob) error {
	if err := r.Store.MarkProcessing(ctx, job.StoredObjectID); err != nil {
		return err
	}
	var w, h int
	var err error
	if job.Kind == "gallery" {
		w, h, err = r.Processor.ProcessGallery(ctx, job.Bucket, job.ObjectKey)
	} else {
		w, h, err = r.Processor.ProcessProfile(ctx, job.Bucket, job.ObjectKey)
	}
	if err != nil {
		return err
	}
	if err := r.Store.MarkReady(ctx, job.Kind, job.ImageID, job.StoredObjectID, w, h); err != nil {
		return err
	}
	log.Printf("zl-image-worker: processed kind=%s image=%s %dx%d", job.Kind, job.ImageID, w, h)
	return nil
}

func sleepContext(ctx context.Context, d time.Duration) {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}
