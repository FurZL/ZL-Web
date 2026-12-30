// Package server wires HTTP routes and middleware for the zl-edge gateway.
package server

import (
	"context"
	"net/http"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/apprelease"
	"github.com/FurZL/ZL-Web/go-edge/internal/captcha"
	"github.com/FurZL/ZL-Web/go-edge/internal/config"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
	"github.com/FurZL/ZL-Web/go-edge/internal/media"
	"github.com/FurZL/ZL-Web/go-edge/internal/selection"
)

// Pinger checks downstream connectivity for /readyz.
type Pinger interface {
	Ping(ctx context.Context) error
}

// Dependencies holds injected handlers and probes for New().
type Dependencies struct {
	Captcha      *captcha.Handler
	AppRelease   *apprelease.Handler
	ProfileMedia *media.Handler
	Selection    *selection.Handler
	RedisPing    Pinger
	DBPing       Pinger
}

// New builds the HTTP handler with Phase 1 + Phase 2 routes and CORS/Request-ID middleware.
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

	return httpx.Middleware(cfg.CORSOrigins, mux)
}
