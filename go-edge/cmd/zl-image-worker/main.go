// zl-image-worker is the standalone zero-CGO Go image processing worker for
// Furry ZJUT (啫喱小站). It consumes PostgreSQL image_processing_jobs leases so
// heavy WebP resizing/encoding stays strictly isolated from the API process.
package main

import (
	"context"
	"log"
	"os/signal"
	"syscall"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/config"
	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/FurZL/ZL-Web/go-edge/internal/imgworker"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	cfg := config.Load()
	if cfg.DatabaseURL == "" {
		log.Fatalf("zl-image-worker: DATABASE_URL is required")
	}
	cosClient := cos.NewClient(cfg.COSSecretID, cfg.COSSecretKey, cfg.COSRegion, cfg.COSBucket, cfg.COSDevPrefix)
	if !cosClient.Configured() {
		log.Fatalf("zl-image-worker: COS_SECRET_ID/COS_SECRET_KEY/COS_REGION/COS_BUCKET are required")
	}

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("zl-image-worker: invalid DATABASE_URL: %v", err)
	}
	concurrency := cfg.ImageWorkerConcurrency
	if concurrency < 1 {
		concurrency = 2
	}
	poolCfg.MaxConns = int32(concurrency + 2)
	poolCfg.MinConns = 0
	poolCfg.MaxConnIdleTime = 2 * time.Minute
	poolCfg.ConnConfig.ConnectTimeout = 3 * time.Second

	pool, err := pgxpool.NewWithConfig(context.Background(), poolCfg)
	if err != nil {
		log.Fatalf("zl-image-worker: pgxpool init failed: %v", err)
	}
	defer pool.Close()

	runner := &imgworker.Runner{
		Store: &imgworker.PGStore{Pool: pool},
		Processor: &imgworker.Processor{
			COS:            cosClient,
			DisplayMaxPx:   cfg.ImageDisplayMaxPx,
			ThumbMaxPx:     cfg.ImageThumbMaxPx,
			Quality:        cfg.ImageQuality,
			MaxPixels:      cfg.ImageMaxPixels,
			UploadMaxBytes: cfg.UploadMaxBytes,
		},
		Concurrency: concurrency,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	log.Printf(
		"zl-image-worker started (concurrency=%d display=%dpx thumb=%dpx quality=%d max_pixels=%d)",
		concurrency, cfg.ImageDisplayMaxPx, cfg.ImageThumbMaxPx, cfg.ImageQuality, cfg.ImageMaxPixels,
	)
	runner.Run(ctx)
	log.Printf("zl-image-worker stopped cleanly")
}
