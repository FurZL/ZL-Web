package imgworker

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	MaxAttempts       = 5
	LeaseDuration     = 120 * time.Second
	HeartbeatInterval = 30 * time.Second
	PollInterval      = 2 * time.Second
)

// ClaimedJob holds the lease metadata and COS coordinates of a claimed task.
type ClaimedJob struct {
	JobID          string
	Kind           string // "gallery" or "profile"
	ImageID        string
	StoredObjectID string
	Bucket         string
	ObjectKey      string
	LeaseToken     string
	Attempts       int
}

// JobStore abstracts PostgreSQL queue operations for unit testing.
type JobStore interface {
	Claim(ctx context.Context) (*ClaimedJob, error)
	RenewLease(ctx context.Context, jobID, leaseToken string) (bool, error)
	MarkProcessing(ctx context.Context, storedObjectID string) error
	MarkReady(ctx context.Context, kind, imageID, storedObjectID string, width, height int) error
	Finish(ctx context.Context, job *ClaimedJob, success bool) error
}

// OrphanReconciler backfills unfinished images that have remained without an
// image_processing_jobs row longer than a grace period.
type OrphanReconciler interface {
	ReconcileOrphanedJobs(ctx context.Context, olderThan time.Duration) (int64, error)
}

// PGStore manages image_processing_jobs leases in PostgreSQL identically to
// backend/app/workers/image_worker.py.
type PGStore struct {
	Pool *pgxpool.Pool
	Now  func() time.Time
}

func (s *PGStore) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

// Claim atomically leases the oldest ready or expired-lease job using
// FOR UPDATE SKIP LOCKED.
func (s *PGStore) Claim(ctx context.Context) (*ClaimedJob, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	instant := s.now()
	var jobID, kind, imageID string
	var attempts int
	err = tx.QueryRow(
		ctx,
		`SELECT id::text, kind, image_id::text, attempts
		 FROM image_processing_jobs
		 WHERE (status = 'pending' AND next_attempt_at <= $1)
		    OR (status = 'processing' AND lease_until <= $1)
		 ORDER BY next_attempt_at, created_at
		 FOR UPDATE SKIP LOCKED
		 LIMIT 1`,
		instant,
	).Scan(&jobID, &kind, &imageID, &attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	var storedID, bucket, objectKey, procStatus string
	var lookupErr error
	if kind == "gallery" {
		lookupErr = tx.QueryRow(
			ctx,
			`SELECT so.id::text, so.bucket, so.object_key, so.processing_status
			 FROM images i
			 JOIN stored_objects so ON so.id = i.stored_object_id
			 WHERE i.id = $1::uuid`,
			imageID,
		).Scan(&storedID, &bucket, &objectKey, &procStatus)
	} else {
		lookupErr = tx.QueryRow(
			ctx,
			`SELECT so.id::text, so.bucket, so.object_key, so.processing_status
			 FROM profile_images pi
			 JOIN stored_objects so ON so.id = pi.stored_object_id
			 WHERE pi.id = $1::uuid`,
			imageID,
		).Scan(&storedID, &bucket, &objectKey, &procStatus)
	}

	if errors.Is(lookupErr, pgx.ErrNoRows) || (lookupErr == nil && procStatus == "ready") {
		_, err = tx.Exec(
			ctx,
			`UPDATE image_processing_jobs
			 SET status = 'done', lease_token = NULL, lease_until = NULL, updated_at = $2
			 WHERE id = $1::uuid`,
			jobID, instant,
		)
		if err != nil {
			return nil, err
		}
		return nil, tx.Commit(ctx)
	}
	if lookupErr != nil {
		return nil, lookupErr
	}

	if attempts >= MaxAttempts {
		if _, err := tx.Exec(
			ctx,
			`UPDATE image_processing_jobs
			 SET status = 'failed', lease_token = NULL, lease_until = NULL, updated_at = $2
			 WHERE id = $1::uuid`,
			jobID, instant,
		); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE stored_objects SET processing_status = 'failed', updated_at = $2 WHERE id = $1::uuid`,
			storedID, instant,
		); err != nil {
			return nil, err
		}
		return nil, tx.Commit(ctx)
	}

	token, err := newUUIDv4()
	if err != nil {
		return nil, err
	}
	newAttempts := attempts + 1
	leaseUntil := instant.Add(LeaseDuration)
	if _, err := tx.Exec(
		ctx,
		`UPDATE image_processing_jobs
		 SET status = 'processing', lease_token = $2::uuid, lease_until = $3, attempts = $4, updated_at = $5
		 WHERE id = $1::uuid`,
		jobID, token, leaseUntil, newAttempts, instant,
	); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return &ClaimedJob{
		JobID:          jobID,
		Kind:           kind,
		ImageID:        imageID,
		StoredObjectID: storedID,
		Bucket:         bucket,
		ObjectKey:      objectKey,
		LeaseToken:     token,
		Attempts:       newAttempts,
	}, nil
}

// RenewLease extends lease_until by LeaseDuration while this worker owns the lease.
func (s *PGStore) RenewLease(ctx context.Context, jobID, leaseToken string) (bool, error) {
	instant := s.now()
	tag, err := s.Pool.Exec(
		ctx,
		`UPDATE image_processing_jobs
		 SET lease_until = $3, updated_at = $4
		 WHERE id = $1::uuid AND status = 'processing' AND lease_token = $2::uuid`,
		jobID, leaseToken, instant.Add(LeaseDuration), instant,
	)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// MarkProcessing marks the stored object as actively processing.
func (s *PGStore) MarkProcessing(ctx context.Context, storedObjectID string) error {
	_, err := s.Pool.Exec(
		ctx,
		`UPDATE stored_objects SET processing_status = 'processing', updated_at = $2 WHERE id = $1::uuid`,
		storedObjectID, s.now(),
	)
	return err
}

// MarkReady atomically saves image dimensions and transitions stored_objects to ready.
func (s *PGStore) MarkReady(ctx context.Context, kind, imageID, storedObjectID string, width, height int) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	instant := s.now()
	if kind == "gallery" {
		if _, err := tx.Exec(
			ctx,
			`UPDATE images SET width = $2, height = $3, updated_at = $4 WHERE id = $1::uuid`,
			imageID, width, height, instant,
		); err != nil {
			return err
		}
	} else {
		if _, err := tx.Exec(
			ctx,
			`UPDATE profile_images SET width = $2, height = $3 WHERE id = $1::uuid`,
			imageID, width, height,
		); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(
		ctx,
		`UPDATE stored_objects SET processing_status = 'ready', updated_at = $2 WHERE id = $1::uuid`,
		storedObjectID, instant,
	); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Finish transitions the job to done, pending (with exponential backoff), or failed.
func (s *PGStore) Finish(ctx context.Context, job *ClaimedJob, success bool) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	instant := s.now()
	if success {
		if _, err := tx.Exec(
			ctx,
			`UPDATE image_processing_jobs
			 SET status = 'done', lease_token = NULL, lease_until = NULL, updated_at = $3
			 WHERE id = $1::uuid AND status = 'processing' AND lease_token = $2::uuid`,
			job.JobID, job.LeaseToken, instant,
		); err != nil {
			return err
		}
		return tx.Commit(ctx)
	}

	nextStatus := "pending"
	if job.Attempts >= MaxAttempts {
		nextStatus = "failed"
	}
	backoffSec := BackoffSeconds(job.Attempts)
	tag, err := tx.Exec(
		ctx,
		`UPDATE image_processing_jobs
		 SET status = $3, lease_token = NULL, lease_until = NULL, next_attempt_at = $4, updated_at = $5
		 WHERE id = $1::uuid AND status = 'processing' AND lease_token = $2::uuid`,
		job.JobID, job.LeaseToken, nextStatus, instant.Add(time.Duration(backoffSec)*time.Second), instant,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 {
		objStatus := "pending"
		if job.Attempts >= MaxAttempts {
			objStatus = "failed"
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE stored_objects
			 SET processing_status = $2, updated_at = $3
			 WHERE id = $1::uuid AND processing_status <> 'ready'`,
			job.StoredObjectID, objStatus, instant,
		); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// BackoffSeconds matches Python min(300, 5 * 2^(attempts-1)).
func BackoffSeconds(attempts int) int {
	if attempts <= 1 {
		return 5
	}
	shift := attempts - 1
	if shift > 10 {
		return 300
	}
	v := 5 * (1 << shift)
	if v > 300 {
		return 300
	}
	return v
}

const reconcileCandidatesSQL = `
	SELECT 'gallery' AS kind, i.id AS image_id
	FROM images i JOIN stored_objects s ON s.id = i.stored_object_id
	WHERE s.processing_status IN ('pending', 'processing')
	  AND s.visibility = 'public' AND s.deleted_at IS NULL
	UNION ALL
	SELECT 'profile' AS kind, i.id AS image_id
	FROM profile_images i JOIN stored_objects s ON s.id = i.stored_object_id
	WHERE s.processing_status IN ('pending', 'processing')
	  AND s.visibility = 'private' AND s.deleted_at IS NULL
`

// ReconcileMissingJobs mirrors backend/scripts/reconcile_image_jobs.py:
// dry-run counts unfinished images missing durable queue rows; apply=true
// inserts them idempotently with ON CONFLICT DO NOTHING.
func (s *PGStore) ReconcileMissingJobs(ctx context.Context, apply bool) (int64, error) {
	if apply {
		tag, err := s.Pool.Exec(
			ctx,
			`INSERT INTO image_processing_jobs (id, kind, image_id, status, attempts)
			 SELECT gen_random_uuid(), c.kind, c.image_id, 'pending', 0
			 FROM (`+reconcileCandidatesSQL+`) c
			 ON CONFLICT (kind, image_id) DO NOTHING`,
		)
		if err != nil {
			return 0, err
		}
		return tag.RowsAffected(), nil
	}

	var count int64
	err := s.Pool.QueryRow(
		ctx,
		`SELECT count(*) FROM (`+reconcileCandidatesSQL+`) c
		 WHERE NOT EXISTS (
			SELECT 1 FROM image_processing_jobs j
			WHERE j.kind = c.kind AND j.image_id = c.image_id
		 )`,
	).Scan(&count)
	return count, err
}

// ReconcileOrphanedJobs safely backfills pending/processing images that have
// had no image_processing_jobs row for at least olderThan, avoiding any race
// with in-flight uploads or active legacy workers.
func (s *PGStore) ReconcileOrphanedJobs(ctx context.Context, olderThan time.Duration) (int64, error) {
	if olderThan < 0 {
		olderThan = 0
	}
	cutoff := s.now().Add(-olderThan)
	tag, err := s.Pool.Exec(
		ctx,
		`INSERT INTO image_processing_jobs (id, kind, image_id, status, attempts)
		 SELECT gen_random_uuid(), c.kind, c.image_id, 'pending', 0
		 FROM (
			SELECT 'gallery' AS kind, i.id AS image_id
			FROM images i JOIN stored_objects s ON s.id = i.stored_object_id
			WHERE s.processing_status IN ('pending', 'processing')
			  AND s.visibility = 'public' AND s.deleted_at IS NULL
			  AND s.updated_at <= $1
			UNION ALL
			SELECT 'profile' AS kind, i.id AS image_id
			FROM profile_images i JOIN stored_objects s ON s.id = i.stored_object_id
			WHERE s.processing_status IN ('pending', 'processing')
			  AND s.visibility = 'private' AND s.deleted_at IS NULL
			  AND s.updated_at <= $1
		 ) c
		 WHERE NOT EXISTS (
			SELECT 1 FROM image_processing_jobs j
			WHERE j.kind = c.kind AND j.image_id = c.image_id
		 )
		 ON CONFLICT (kind, image_id) DO NOTHING`,
		cutoff,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func newUUIDv4() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}
