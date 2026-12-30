// zl-edge is the lightweight Go edge gateway for Furry ZJUT (啫喱小站).
// Stage 1: slider captcha (/api/v1/captcha/*) + offline-signed Android release manifests (/api/v1/app/release).
// Stage 2: 32 KiB zero-buffering streaming private profile media proxy (/api/v1/profile/media/{id}/{variant}).
// Stage 3: single-connection Redis PSUBSCRIBE fan-out selection sync gateway (/api/v1/educlient/preselection/selection/{term}).
// Stage 5: revision-keyed zero-copy preselection catalog/notices cache + first-screen public read-only hotspot cache.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/apprelease"
	"github.com/FurZL/ZL-Web/go-edge/internal/auth"
	"github.com/FurZL/ZL-Web/go-edge/internal/captcha"
	"github.com/FurZL/ZL-Web/go-edge/internal/config"
	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/FurZL/ZL-Web/go-edge/internal/media"
	"github.com/FurZL/ZL-Web/go-edge/internal/preselection"
	"github.com/FurZL/ZL-Web/go-edge/internal/publicread"
	"github.com/FurZL/ZL-Web/go-edge/internal/ratelimit"
	"github.com/FurZL/ZL-Web/go-edge/internal/selection"
	"github.com/FurZL/ZL-Web/go-edge/internal/server"
	"github.com/FurZL/ZL-Web/go-edge/internal/upload"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

type redisPinger struct {
	client *redis.Client
}

func (p redisPinger) Ping(ctx context.Context) error {
	return p.client.Ping(ctx).Err()
}

type dbPinger struct {
	pool *pgxpool.Pool
}

func (p dbPinger) Ping(ctx context.Context) error {
	return p.pool.Ping(ctx)
}

func main() {
	cfg := config.Load()

	redisOpts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		log.Fatalf("zl-edge: invalid REDIS_URL: %v", err)
	}
	redisOpts.DialTimeout = 2 * time.Second
	redisOpts.ReadTimeout = 2 * time.Second
	redisOpts.WriteTimeout = 2 * time.Second
	redisOpts.PoolSize = 16

	rdb := redis.NewClient(redisOpts)
	defer func() { _ = rdb.Close() }()

	limiter := &ratelimit.Limiter{
		Counter: &ratelimit.RedisCounter{Client: rdb},
	}
	captchaHandler := captcha.NewHandler(&captcha.RedisStore{Client: rdb}, limiter, cfg.DisableBingFetch)
	releaseHandler := &apprelease.Handler{
		InlineManifest:  cfg.AppReleaseManifest,
		InlineSignature: cfg.AppReleaseSignature,
		ManifestFile:    cfg.AppReleaseManifestDir,
		SignatureFile:   cfg.AppReleaseSigFile,
	}

	deps := server.Dependencies{
		Captcha:    captchaHandler,
		AppRelease: releaseHandler,
		RedisPing:  redisPinger{client: rdb},
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// Shared PostgreSQL pool for Stages 2, 3, and 5.
	var pgPool *pgxpool.Pool
	if cfg.DatabaseURL != "" {
		poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
		if err != nil {
			log.Fatalf("zl-edge: invalid DATABASE_URL: %v", err)
		}
		poolCfg.MaxConns = 8
		poolCfg.MinConns = 0
		poolCfg.MaxConnIdleTime = 2 * time.Minute
		poolCfg.ConnConfig.ConnectTimeout = 3 * time.Second

		pgPool, err = pgxpool.NewWithConfig(context.Background(), poolCfg)
		if err != nil {
			log.Fatalf("zl-edge: pgxpool init failed: %v", err)
		}
		defer pgPool.Close()
		deps.DBPing = dbPinger{pool: pgPool}

		cosClient := cos.NewClient(cfg.COSSecretID, cfg.COSSecretKey, cfg.COSRegion, cfg.COSBucket, cfg.COSDevPrefix)
		cosClient.PublicBase = cfg.PublicAssetBaseURL

		// Stage 5b: First-screen public read-only hotspot cache (does not require SECRET_KEY).
		pubTTL := time.Duration(cfg.EdgePublicCacheSeconds) * time.Second
		pubCache := &publicread.TTLCache{TTL: pubTTL, MaxEntries: 256}
		deps.PublicRead = &publicread.Handler{
			Repo:         &publicread.PGStore{Pool: pgPool},
			RedisKV:      &publicread.RedisKV{Client: rdb},
			Limiter:      limiter,
			COS:          cosClient,
			DisplayMaxPx: cfg.ImageDisplayMaxPx,
			ThumbMaxPx:   cfg.ImageThumbMaxPx,
			CacheTTL:     pubTTL,
			Cache:        pubCache,
		}
		log.Printf("zl-edge: public read-only cache enabled (ttl=%s)", pubTTL)

		if cfg.SecretKey != "" {
			accessVerifier, err := auth.NewAccessVerifier(cfg.SecretKey, cfg.LegacyAccessCutoff, cfg.AccessTokenTTLMinutes)
			if err != nil {
				log.Fatalf("zl-edge: access verifier init failed: %v", err)
			}

			// Stage 2 + Upload pipeline (when COS is configured).
			if cosClient.Configured() {
				mediaVerifier, err := media.NewVerifier(cfg.SecretKey)
				if err != nil {
					log.Fatalf("zl-edge: media verifier init failed: %v", err)
				}
				deps.ProfileMedia = &media.Handler{
					Verifier:        mediaVerifier,
					Repo:            &media.PGStore{Pool: pgPool},
					COS:             cosClient,
					UploadMaxBytes:  cfg.UploadMaxBytes,
					ThumbMaxPx:      cfg.ImageThumbMaxPx,
					LayoutMaxBlocks: cfg.LayoutMaxBlocks,
				}
				deps.Upload = &upload.Handler{
					Access:                   accessVerifier,
					Repo:                     &upload.PGStore{Pool: pgPool},
					Storage:                  cosClient,
					StorageProvider:          cfg.StorageProvider,
					UploadMaxBytes:           cfg.UploadMaxBytes,
					CompressedUploadMaxBytes: cfg.CompressedUploadMaxBytes,
					PrivateURLTTLSeconds:     cfg.PrivateURLTTLSeconds,
					DisplayMaxPx:             cfg.ImageDisplayMaxPx,
					ThumbMaxPx:               cfg.ImageThumbMaxPx,
					ImageMaxPixels:           cfg.ImageMaxPixels,
					OnGalleryUploaded: func() {
						pubCache.InvalidatePrefix("gallery:list:")
						pubCache.Delete("club:stats")
						delCtx, cancel := context.WithTimeout(context.Background(), time.Second)
						_ = rdb.Del(delCtx, "club:stats:v1").Err()
						cancel()
					},
				}
				log.Printf("zl-edge: profile media streaming + direct image upload gateway enabled (bucket=%s, region=%s)", cfg.COSBucket, cfg.COSRegion)
			}

			// Stage 3: Single-connection Redis PSUBSCRIBE fan-out selection sync gateway.
			hub := selection.NewFanoutHub(rdb)
			go hub.Run(ctx)

			deps.Selection = &selection.Handler{
				Access:  accessVerifier,
				Repo:    &selection.PGStore{Pool: pgPool, MasterSecret: cfg.SecretKey},
				Hub:     hub,
				Limiter: limiter,
			}
			log.Printf("zl-edge: selection fan-out sync gateway enabled (1 shared Redis PSUBSCRIBE)")

			// Stage 5a: Revision-keyed zero-copy preselection catalog + notices cache.
			metaTTL := time.Duration(cfg.EdgeCatalogMetaTTLSeconds) * time.Second
			deps.Preselection = &preselection.Handler{
				Access:         accessVerifier,
				Repo:           &preselection.PGStore{Pool: pgPool},
				CatalogMetaTTL: metaTTL,
				NoticesTTL:     5 * time.Second,
			}
			log.Printf("zl-edge: preselection zero-copy catalog cache enabled (meta_ttl=%s)", metaTTL)
		} else {
			log.Printf("zl-edge: JWT/ticket handlers disabled (requires SECRET_KEY)")
		}
	} else {
		log.Printf("zl-edge: DB-backed handlers disabled (requires DATABASE_URL)")
	}

	handler := server.New(cfg, deps)

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	go func() {
		log.Printf("zl-edge listening on %s (prefix=%s)", cfg.ListenAddr, cfg.APIV1Prefix)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("zl-edge listen error: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("zl-edge shutting down...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("zl-edge graceful shutdown error: %v", err)
	}
}
