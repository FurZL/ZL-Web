// Package server wires HTTP routes and middleware for the zl-edge gateway.
package server

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/apprelease"
	"github.com/FurZL/ZL-Web/go-edge/internal/captcha"
	"github.com/FurZL/ZL-Web/go-edge/internal/config"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
	"github.com/FurZL/ZL-Web/go-edge/internal/media"
	"github.com/FurZL/ZL-Web/go-edge/internal/preselection"
	"github.com/FurZL/ZL-Web/go-edge/internal/publicread"
	"github.com/FurZL/ZL-Web/go-edge/internal/selection"
	"github.com/FurZL/ZL-Web/go-edge/internal/upload"
)

// Pinger checks downstream connectivity for /readyz and /api/v1/ready.
type Pinger interface {
	Ping(ctx context.Context) error
}

// Dependencies holds injected handlers and probes for New().
type Dependencies struct {
	Captcha      *captcha.Handler
	AppRelease   *apprelease.Handler
	ProfileMedia *media.Handler
	Selection    *selection.Handler
	Preselection *preselection.Handler
	PublicRead   *publicread.Handler
	Upload       *upload.Handler
	RedisPing    Pinger
	DBPing       Pinger
}

// New builds the HTTP handler with Stages 1–5 routes and CORS/Request-ID middleware.
func New(cfg config.Config, deps Dependencies) http.Handler {
	mux := http.NewServeMux()
	p := cfg.APIV1Prefix

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		httpx.WriteRawJSON(w, http.StatusOK, map[string]string{
			"status":  "ok",
			"service": "zl-edge",
		})
	})

	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		status := http.StatusOK
		resp := map[string]string{"status": "ok"}

		if deps.RedisPing != nil {
			ctx, cancel := context.WithTimeout(r.Context(), time.Second)
			err := deps.RedisPing.Ping(ctx)
			cancel()
			if err != nil {
				status = http.StatusServiceUnavailable
				resp["status"] = "degraded"
				resp["redis"] = "error"
			} else {
				resp["redis"] = "ok"
			}
		}

		if deps.DBPing != nil {
			ctx, cancel := context.WithTimeout(r.Context(), time.Second)
			err := deps.DBPing.Ping(ctx)
			cancel()
			if err != nil {
				status = http.StatusServiceUnavailable
				resp["status"] = "degraded"
				resp["database"] = "error"
			} else {
				resp["database"] = "ok"
			}
		}

		httpx.WriteRawJSON(w, status, resp)
	})

	mux.HandleFunc("GET "+p+"/health", func(w http.ResponseWriter, _ *http.Request) {
		httpx.WriteRawJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	// Mirrors backend/app/api/v1/endpoints/health.py:/ready (3s concurrent probe).
	mux.HandleFunc("GET "+p+"/ready", func(w http.ResponseWriter, r *http.Request) {
		var dbOK, redisOK bool
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			if deps.DBPing == nil {
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()
			dbOK = deps.DBPing.Ping(ctx) == nil
		}()
		go func() {
			defer wg.Done()
			if deps.RedisPing == nil {
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()
			redisOK = deps.RedisPing.Ping(ctx) == nil
		}()
		wg.Wait()

		statusCode := http.StatusOK
		state := "ready"
		if !dbOK || !redisOK {
			statusCode = http.StatusServiceUnavailable
			state = "degraded"
		}
		httpx.WriteRawJSON(w, statusCode, map[string]any{
			"status":   state,
			"database": dbOK,
			"redis":    redisOK,
		})
	})

	if deps.AppRelease != nil {
		mux.HandleFunc("GET "+p+"/app/release", deps.AppRelease.Get)
	}
	if deps.Captcha != nil {
		mux.HandleFunc("GET "+p+"/captcha/challenge", deps.Captcha.Challenge)
		mux.HandleFunc("POST "+p+"/captcha/verify", deps.Captcha.Verify)
	}
	if deps.ProfileMedia != nil {
		mux.HandleFunc("GET "+p+"/profile/media/{image_id}/{variant}", deps.ProfileMedia.Serve)
	}
	if deps.Selection != nil {
		mux.HandleFunc("GET "+p+"/educlient/preselection/selection/{term}", deps.Selection.Get)
		mux.HandleFunc("PUT "+p+"/educlient/preselection/selection/{term}", deps.Selection.Put)
		mux.HandleFunc("DELETE "+p+"/educlient/preselection/selection/{term}", deps.Selection.Delete)
	}
	if deps.Preselection != nil {
		mux.HandleFunc("GET "+p+"/educlient/preselection/notices", deps.Preselection.Notices)
		mux.HandleFunc("GET "+p+"/educlient/preselection/catalog/{term}", deps.Preselection.Catalog)
	}
	if deps.PublicRead != nil {
		mux.HandleFunc("GET "+p+"/site/public-config", deps.PublicRead.PublicConfig)
		mux.HandleFunc("GET "+p+"/site/footer", deps.PublicRead.Footer)
		mux.HandleFunc("GET "+p+"/site/legal", deps.PublicRead.Legal)
		mux.HandleFunc("GET "+p+"/club/intro", deps.PublicRead.ClubIntro)
		mux.HandleFunc("GET "+p+"/club/stats", deps.PublicRead.ClubStats)
		mux.HandleFunc("GET "+p+"/announcements/published", deps.PublicRead.PublishedAnnouncements)
		mux.HandleFunc("GET "+p+"/pages/{slug}", deps.PublicRead.PublishedPage)
		// Exact-match {$} prevents subtree capture of /images/{id}/download etc.
		mux.HandleFunc("GET "+p+"/images/{$}", deps.PublicRead.ListImages)
		mux.HandleFunc("GET "+p+"/images", deps.PublicRead.ListImages)
		mux.HandleFunc("GET "+p+"/images/{image_id}", deps.PublicRead.GetImage)
	}
	if deps.Upload != nil {
		mux.HandleFunc("POST "+p+"/images/upload-intent", deps.Upload.GalleryUploadIntent)
		mux.HandleFunc("POST "+p+"/images/upload-complete", deps.Upload.GalleryUploadComplete)
		mux.HandleFunc("POST "+p+"/profile/me/images/upload-intent", deps.Upload.ProfileUploadIntent)
		mux.HandleFunc("POST "+p+"/profile/me/images/upload-complete", deps.Upload.ProfileUploadComplete)
	}

	return httpx.Middleware(cfg.CORSOrigins, mux)
}
