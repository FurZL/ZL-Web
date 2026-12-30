// Package apprelease serves GET /api/v1/app/release with offline ML-DSA-65
// signed Android release manifests using mtime-based in-memory caching.
package apprelease

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
)

const algorithm = "ML-DSA-65"

// Handler serves the offline-signed Android release manifest without storing any
// private keys on the server.
type Handler struct {
	InlineManifest  string
	InlineSignature string
	ManifestFile    string
	SignatureFile   string

	mu            sync.RWMutex
	cachedMTime   time.Time
	cachedMSize   int64
	cachedSTime   time.Time
	cachedSSize   int64
	cachedPayload *configuredPayload
}

type unconfiguredPayload struct {
	Configured bool   `json:"configured"`
	Algorithm  string `json:"algorithm"`
}

type configuredPayload struct {
	Configured   bool            `json:"configured"`
	Algorithm    string          `json:"algorithm"`
	ManifestJSON string          `json:"manifest_json"`
	SignatureB64 string          `json:"signature_b64"`
	Manifest     json.RawMessage `json:"manifest"`
}

// Get handles GET /api/v1/app/release.
func (h *Handler) Get(w http.ResponseWriter, _ *http.Request) {
	payload := h.load()
	if payload == nil {
		httpx.WriteOK(w, http.StatusOK, unconfiguredPayload{
			Configured: false,
			Algorithm:  algorithm,
		})
		return
	}
	httpx.WriteOK(w, http.StatusOK, payload)
}

func (h *Handler) load() *configuredPayload {
	// Inline env vars take precedence, matching backend/app/api/v1/endpoints/app_release.py.
	if strings.TrimSpace(h.InlineManifest) != "" || strings.TrimSpace(h.InlineSignature) != "" {
		return buildPayload(
			readSource(h.InlineManifest, h.ManifestFile),
			readSource(h.InlineSignature, h.SignatureFile),
		)
	}

	if h.ManifestFile == "" || h.SignatureFile == "" {
		return nil
	}

	mStat, err := os.Stat(h.ManifestFile)
	if err != nil || mStat.IsDir() {
		h.clearCache()
		return nil
	}
	sStat, err := os.Stat(h.SignatureFile)
	if err != nil || sStat.IsDir() {
		h.clearCache()
		return nil
	}

	h.mu.RLock()
	if h.cachedPayload != nil &&
		h.cachedMTime.Equal(mStat.ModTime()) && h.cachedMSize == mStat.Size() &&
		h.cachedSTime.Equal(sStat.ModTime()) && h.cachedSSize == sStat.Size() {
		p := h.cachedPayload
		h.mu.RUnlock()
		return p
	}
	h.mu.RUnlock()

	mBytes, err := os.ReadFile(h.ManifestFile)
	if err != nil {
		h.clearCache()
		return nil
	}
	sBytes, err := os.ReadFile(h.SignatureFile)
	if err != nil {
		h.clearCache()
		return nil
	}

	payload := buildPayload(strings.TrimSpace(string(mBytes)), strings.TrimSpace(string(sBytes)))

	h.mu.Lock()
	h.cachedMTime = mStat.ModTime()
	h.cachedMSize = mStat.Size()
	h.cachedSTime = sStat.ModTime()
	h.cachedSSize = sStat.Size()
	h.cachedPayload = payload
	h.mu.Unlock()

	return payload
}

func (h *Handler) clearCache() {
	h.mu.Lock()
	h.cachedPayload = nil
	h.cachedMTime = time.Time{}
	h.cachedSTime = time.Time{}
	h.mu.Unlock()
}

func readSource(inlineValue, filePath string) string {
	if s := strings.TrimSpace(inlineValue); s != "" {
		return s
	}
	if filePath == "" {
		return ""
	}
	b, err := os.ReadFile(filePath)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func buildPayload(manifestRaw, signatureB64 string) *configuredPayload {
	if manifestRaw == "" || signatureB64 == "" {
		return nil
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(manifestRaw), &obj); err != nil || obj == nil {
		return nil
	}
	// Preserve exact manifestRaw bytes in both manifest_json (signed payload) and
	// manifest (parsed JSON object) so Android ML-DSA-65 verification always passes.
	return &configuredPayload{
		Configured:   true,
		Algorithm:    algorithm,
		ManifestJSON: manifestRaw,
		SignatureB64: signatureB64,
		Manifest:     json.RawMessage(manifestRaw),
	}
}
