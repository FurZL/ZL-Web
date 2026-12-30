package server_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/FurZL/ZL-Web/go-edge/internal/apprelease"
	"github.com/FurZL/ZL-Web/go-edge/internal/config"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
	"github.com/FurZL/ZL-Web/go-edge/internal/server"
)

type fakePing struct {
	err error
}

func (f fakePing) Ping(_ context.Context) error { return f.err }

func TestCORSAndHealthRoutes(t *testing.T) {
	cfg := config.Config{
		APIV1Prefix: "/api/v1",
		CORSOrigins: map[string]struct{}{
			"https://www.furzl.cn": {},
			"https://app.furzl.cn": {},
		},
	}
	h := server.New(cfg, server.Dependencies{
		AppRelease: &apprelease.Handler{},
		RedisPing:  fakePing{},
	})

	// Preflight for allowed origin
	optReq := httptest.NewRequest(http.MethodOptions, "/api/v1/captcha/verify", nil)
	optReq.Header.Set("Origin", "https://www.furzl.cn")
	optReq.Header.Set("Access-Control-Request-Method", "POST")
	optRec := httptest.NewRecorder()
	h.ServeHTTP(optRec, optReq)
	if optRec.Code != http.StatusOK ||
		optRec.Header().Get("Access-Control-Allow-Origin") != "https://www.furzl.cn" ||
		optRec.Header().Get("Access-Control-Allow-Credentials") != "true" {
		t.Fatalf("allowed preflight failed: code=%d headers=%v", optRec.Code, optRec.Header())
	}

	// Disallowed origin must NOT receive ACAO
	badReq := httptest.NewRequest(http.MethodGet, "/api/v1/app/release", nil)
	badReq.Header.Set("Origin", "https://evil.example")
	badRec := httptest.NewRecorder()
	h.ServeHTTP(badRec, badReq)
	if badRec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("disallowed origin leaked ACAO: %q", badRec.Header().Get("Access-Control-Allow-Origin"))
	}
	if badRec.Header().Get("X-Request-ID") == "" || badRec.Header().Get("X-Process-Time-Ms") == "" {
		t.Fatalf("missing observability headers: %v", badRec.Header())
	}

	// /readyz degraded when Redis ping fails
	hDown := server.New(cfg, server.Dependencies{RedisPing: fakePing{err: errors.New("down")}})
	rRec := httptest.NewRecorder()
	hDown.ServeHTTP(rRec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when redis down, got %d", rRec.Code)
	}
}

func TestClientIPTrustsLoopbackProxyOnly(t *testing.T) {
	// Untrusted remote peer spoofing X-Forwarded-For must be ignored
	r1 := httptest.NewRequest(http.MethodGet, "/", nil)
	r1.RemoteAddr = "198.51.100.2:44321"
	r1.Header.Set("X-Real-IP", "1.2.3.4")
	if got := httpx.ClientIP(r1); got != "198.51.100.2" {
		t.Fatalf("spoofed header must be ignored: got %q", got)
	}

	// Trusted loopback proxy uses X-Real-IP
	r2 := httptest.NewRequest(http.MethodGet, "/", nil)
	r2.RemoteAddr = "127.0.0.1:44321"
	r2.Header.Set("X-Real-IP", "203.0.113.55")
	if got := httpx.ClientIP(r2); got != "203.0.113.55" {
		t.Fatalf("loopback proxy should trust X-Real-IP: got %q", got)
	}
}
