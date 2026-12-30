package httpx

import (
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
)

// ClientIP mirrors backend/app/api/deps.py:get_client_ip().
// X-Real-IP / X-Forwarded-For are ONLY trusted when the direct TCP peer is
// loopback (127.0.0.1 or ::1).
func ClientIP(r *http.Request) string {
	peerHost := extractHost(r.RemoteAddr)
	if peerHost == "127.0.0.1" || peerHost == "::1" {
		if ip := parseValidIP(r.Header.Get("X-Real-IP")); ip != "" {
			return ip
		}
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			first := strings.Split(xff, ",")[0]
			if ip := parseValidIP(first); ip != "" {
				return ip
			}
		}
	}
	if ip := parseValidIP(peerHost); ip != "" {
		return ip
	}
	return "unknown"
}

func extractHost(addr string) string {
	if addr == "" {
		return ""
	}
	host, _, err := net.SplitHostPort(addr)
	if err == nil {
		return host
	}
	return addr
}

func parseValidIP(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	addr, err := netip.ParseAddr(trimmed)
	if err != nil {
		return ""
	}
	return addr.Unmap().String()
}

// Middleware adds X-Request-ID, X-Process-Time-Ms, panic recovery, and strict
// allowlist CORS matching backend/app/main.py.
func Middleware(allowedOrigins map[string]struct{}, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		reqID := strings.TrimSpace(r.Header.Get("X-Request-ID"))
		if reqID == "" || len(reqID) > 128 {
			reqID = NewRequestID()
		}
		w.Header().Set("X-Request-ID", reqID)

		// Strict CORS allowlist (never "*" with credentials).
		origin := r.Header.Get("Origin")
		if origin != "" {
			if _, ok := allowedOrigins[origin]; ok {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Expose-Headers", "X-Request-ID, Retry-After, ETag")
				w.Header().Add("Vary", "Origin")

				if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
					w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
					w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-CSRF-Token, X-Request-ID, Idempotency-Key, X-Auth-Transport, If-None-Match")
					w.Header().Set("Access-Control-Max-Age", "600")
					w.Header().Set("X-Process-Time-Ms", fmt.Sprintf("%.2f", float64(time.Since(start).Microseconds())/1000.0))
					w.WriteHeader(http.StatusOK)
					return
				}
			}
		}

		rw := &timingWriter{ResponseWriter: w, start: start}
		defer func() {
			if rec := recover(); rec != nil {
				if !rw.wroteHeader {
					WriteRawJSON(rw, http.StatusInternalServerError, map[string]any{
						"success":    false,
						"data":       nil,
						"error":      map[string]string{"code": "INTERNAL_ERROR", "message": "服务器内部错误"},
						"request_id": reqID,
					})
				}
			}
		}()

		next.ServeHTTP(rw, r)
	})
}

type timingWriter struct {
	http.ResponseWriter
	start       time.Time
	wroteHeader bool
}

func (tw *timingWriter) WriteHeader(code int) {
	if !tw.wroteHeader {
		tw.wroteHeader = true
		tw.Header().Set("X-Process-Time-Ms", fmt.Sprintf("%.2f", float64(time.Since(tw.start).Microseconds())/1000.0))
	}
	tw.ResponseWriter.WriteHeader(code)
}

func (tw *timingWriter) Write(p []byte) (int, error) {
	if !tw.wroteHeader {
		tw.WriteHeader(http.StatusOK)
	}
	return tw.ResponseWriter.Write(p)
}
