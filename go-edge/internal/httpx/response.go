// Package httpx provides FastAPI-compatible JSON envelopes, CORS, client IP
// extraction, and request ID middleware.
package httpx

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
)

type okEnvelope struct {
	Success   bool    `json:"success"`
	Data      any     `json:"data"`
	Error     any     `json:"error"`
	RequestID *string `json:"request_id"`
}

type detailBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type detailEnvelope struct {
	Detail detailBody `json:"detail"`
}

// WriteOK writes the unified success envelope matching backend/app/api/response.py:ok().
func WriteOK(w http.ResponseWriter, status int, data any) {
	writeJSON(w, status, okEnvelope{
		Success:   true,
		Data:      data,
		Error:     nil,
		RequestID: nil,
	})
}

// WriteCachedOK writes the unified success envelope with Cache-Control and a
// deterministic weak ETag, returning 304 Not Modified when If-None-Match matches.
func WriteCachedOK(w http.ResponseWriter, r *http.Request, cacheControl string, data any) {
	buf, err := json.Marshal(okEnvelope{
		Success:   true,
		Data:      data,
		Error:     nil,
		RequestID: nil,
	})
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"success":false,"data":null,"error":{"code":"INTERNAL_ERROR","message":"服务器内部错误"},"request_id":null}`))
		return
	}
	sum := sha256.Sum256(buf)
	etag := `W/"` + hex.EncodeToString(sum[:8]) + `"`
	if cacheControl != "" {
		w.Header().Set("Cache-Control", cacheControl)
	}
	w.Header().Set("ETag", etag)
	if r != nil && MatchesETag(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf)
}

// MatchesETag checks RFC 9110 weak comparison for If-None-Match lists.
func MatchesETag(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	normTarget := strings.TrimPrefix(strings.TrimSpace(etag), "W/")
	for _, item := range strings.Split(ifNoneMatch, ",") {
		cand := strings.TrimSpace(item)
		if cand == "*" {
			return true
		}
		if strings.TrimPrefix(cand, "W/") == normTarget {
			return true
		}
	}
	return false
}

// WriteDetailError writes FastAPI-compatible HTTPException JSON:
// {"detail": {"code": "...", "message": "..."}}.
func WriteDetailError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, detailEnvelope{
		Detail: detailBody{
			Code:    code,
			Message: message,
		},
	})
}

// WriteRawJSON writes an arbitrary JSON object (e.g. /api/v1/health).
func WriteRawJSON(w http.ResponseWriter, status int, payload any) {
	writeJSON(w, status, payload)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	buf, err := json.Marshal(payload)
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"success":false,"data":null,"error":{"code":"INTERNAL_ERROR","message":"服务器内部错误"},"request_id":null}`))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(buf)
}

// NewRequestID generates a 16-char hex request ID when the reverse proxy did not pass one.
func NewRequestID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "0000000000000000"
	}
	return hex.EncodeToString(b[:])
}
