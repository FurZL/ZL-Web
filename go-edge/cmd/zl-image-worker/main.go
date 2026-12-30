// zl-image-worker is the standalone zero-CGO Go image processing worker for
// Furry ZJUT (啫喱小站). It consumes PostgreSQL image_processing_jobs leases so
// heavy WebP resizing/encoding stays strictly isolated from the API process.
//
// Pass -reconcile (optionally with -apply -old-workers-stopped) to scan or
// backfill unfinished images missing queue rows during worker cutovers.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/config"
	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/FurZL/ZL-Web/go-edge/internal/imgworker"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	reconcileMode := flag.Bool("reconcile", false, "Find or enqueue unfinished images missing image_processing_jobs rows and exit")
	applyFlag := flag.Bool("apply", false, "Insert missing jobs (requires -reconcile and -old-workers-stopped)")
	oldStoppedFlag := flag.Bool("old-workers-stopped", false, "Confirm old Python/Go image workers have fully stopped before -apply")
	flag.Parse()

	if *applyFlag && !*reconcileMode {
		fmt.Fprintln(os.Stderr, "zl-image-worker: -apply requires -reconcile")
		os.Exit(2)
	}
	if *applyFlag && !*oldStoppedFlag {
		fmt.Fprintln(os.Stderr, "zl-image-worker: -apply requires -old-workers-stopped")
		os.Exit(2)
	}

	cfg := config.Load()
	if cfg.DatabaseURL == "" {
		log.Fatalf("zl-image-worker: DATABASE_URL is required")
	}

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("zl-image-worker: invalid DATABASE_URL: %v", err)
	}
	concurrency := cfg.ImageWorkerConcurrency
	if concurrency < 1 {
		concurrency = 2
	}
	if *reconcileMode {
		poolCfg.MaxConns = 2
	} else {
		poolCfg.MaxConns = int32(concurrency + 2)
	}
	poolCfg.MinConns = 0
	poolCfg.MaxConnIdleTime = 2 * time.Minute
	poolCfg.ConnConfig.ConnectTimeout = 3 * time.Second

	pool, err := pgxpool.NewWithConfig(context.Background(), poolCfg)
	if err != nil {
		log.Fatalf("zl-image-worker: pgxpool init failed: %v", err)
	}
	defer pool.Close()

	store := &imgworker.PGStore{Pool: pool}

	if *reconcileMode {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		count, err := store.ReconcileMissingJobs(ctx, *applyFlag)
		if err != nil {
			log.Fatalf("zl-image-worker reconcile failed: %v", err)
		}
		if *applyFlag {
			fmt.Printf("Inserted image jobs: %d\n", count)
		} else {
			fmt.Printf("Missing image jobs: %d\n", count)
		}
		return
	}

	cosClient := cos.NewClient(cfg.COSSecretID, cfg.COSSecretKey, cfg.COSRegion, cfg.COSBucket, cfg.COSDevPrefix)
	if !cosClient.Configured() {
		log.Fatalf("zl-image-worker: COS_SECRET_ID/COS_SECRET_KEY/COS_REGION/COS_BUCKET are required")
	}

	reconcileInterval := time.Duration(cfg.ImageWorkerReconcileIntervalSec) * time.Second
	reconcileGrace := time.Duration(cfg.ImageWorkerReconcileGraceSec) * time.Second

	runner := &imgworker.Runner{
		Store:      store,
		Reconciler: store,
		Processor: &imgworker.Processor{
			COS:                cosClient,
			DisplayMaxPx:       cfg.ImageDisplayMaxPx,
			ThumbMaxPx:         cfg.ImageThumbMaxPx,
			DisplayEncodeMaxPx: cfg.ImageDisplayEncodeMaxPx,
			ThumbEncodeMaxPx:   cfg.ImageThumbEncodeMaxPx,
			Quality:            cfg.ImageQuality,
			DisplayQuality:     cfg.ImageDisplayQuality,
			ThumbQuality:       cfg.ImageThumbQuality,
			MaxPixels:          cfg.ImageMaxPixels,
			UploadMaxBytes:     cfg.UploadMaxBytes,
		},
		Concurrency:       concurrency,
		ReconcileInterval: reconcileInterval,
		ReconcileGrace:    reconcileGrace,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	log.Printf(
		"zl-image-worker started (concurrency=%d display=%dpx thumb=%dpx quality=%d max_pixels=%d patrol=%s grace=%s)",
		concurrency, cfg.ImageDisplayMaxPx, cfg.ImageThumbMaxPx, cfg.ImageQuality, cfg.ImageMaxPixels,
		reconcileInterval, reconcileGrace,
	)
	runner.Run(ctx)
	log.Printf("zl-image-worker stopped cleanly")
}
