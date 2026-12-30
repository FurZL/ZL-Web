// Package httpx provides FastAPI-compatible JSON envelopes, CORS, client IP
// extraction, and request ID middleware.
package httpx

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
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
