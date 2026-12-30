package captcha_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/captcha"
	"github.com/FurZL/ZL-Web/go-edge/internal/ratelimit"
)

type memStore struct {
	mu   sync.Mutex
	data map[string]string
	fail bool
}

func newMemStore() *memStore {
	return &memStore{data: make(map[string]string)}
}

func (m *memStore) Set(_ context.Context, key, value string, _ time.Duration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail {
		return errors.New("redis down")
	}
	m.data[key] = value
	return nil
}

func (m *memStore) GetDel(_ context.Context, key string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fail {
		return "", errors.New("redis down")
	}
	v, ok := m.data[key]
	if !ok {
		return "", captcha.ErrNotFound
	}
	delete(m.data, key)
	return v, nil
}

type memCounter struct {
	mu     sync.Mutex
	counts map[string]int64
	fail   bool
}

func (c *memCounter) IncrementWindow(_ context.Context, key string, _ time.Duration) (int64, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fail {
		return 0, errors.New("redis down")
	}
	c.counts[key]++
	return c.counts[key], nil
}

func TestChallengeAndVerifyFlowMatchesPythonContract(t *testing.T) {
	store := newMemStore()
	counter := &memCounter{counts: make(map[string]int64)}
	limiter := &ratelimit.Limiter{
		Counter: counter,
		Now:     func() time.Time { return time.Unix(1_700_000_000, 0) },
	}
	h := captcha.NewHandler(store, limiter, true)

	// 1. GET /challenge
	req := httptest.NewRequest(http.MethodGet, "/api/v1/captcha/challenge", nil)
	req.RemoteAddr = "127.0.0.1:54321"
	req.Header.Set("X-Real-IP", "203.0.113.10")
	rec := httptest.NewRecorder()
	h.Challenge(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("challenge status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", rec.Header().Get("Cache-Control"))
	}

	var env struct {
		Success bool           `json:"success"`
		Data    map[string]any `json:"data"`
		Error   any            `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal challenge: %v", err)
	}
	if !env.Success || env.Error != nil {
		t.Fatalf("unexpected envelope: %+v", env)
	}
	if _, leaked := env.Data["gap_x"]; leaked {
		t.Fatalf("gap_x must NEVER be exposed in challenge response")
	}

	token, _ := env.Data["token"].(string)
	if len(token) < 20 {
		t.Fatalf("unexpected token: %q", token)
	}
	if int(env.Data["width"].(float64)) != captcha.Width ||
		int(env.Data["height"].(float64)) != captcha.Height ||
		int(env.Data["piece_size"].(float64)) != captcha.PieceSize ||
		int(env.Data["expires_in"].(float64)) != 120 {
		t.Fatalf("unexpected dimensions/ttl: %+v", env.Data)
	}

	// Validate rendered JPEG and PNG dimensions
	bgURI, _ := env.Data["bg_image"].(string)
	pieceURI, _ := env.Data["piece_image"].(string)
	if !strings.HasPrefix(bgURI, "data:image/jpeg;base64,") {
		t.Fatalf("bg_image not jpeg data URI")
	}
	if !strings.HasPrefix(pieceURI, "data:image/png;base64,") {
		t.Fatalf("piece_image not png data URI")
	}
	bgRaw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(bgURI, "data:image/jpeg;base64,"))
	if err != nil {
		t.Fatalf("decode bg b64: %v", err)
	}
	bgImg, err := jpeg.Decode(bytes.NewReader(bgRaw))
	if err != nil || bgImg.Bounds().Dx() != captcha.Width || bgImg.Bounds().Dy() != captcha.Height {
		t.Fatalf("invalid bg jpeg: err=%v bounds=%v", err, bgImg.Bounds())
	}
	pieceRaw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(pieceURI, "data:image/png;base64,"))
	if err != nil {
		t.Fatalf("decode piece b64: %v", err)
	}
	pieceImg, err := png.Decode(bytes.NewReader(pieceRaw))
	if err != nil || pieceImg.Bounds().Dx() != captcha.PieceSize || pieceImg.Bounds().Dy() != captcha.PieceSize {
		t.Fatalf("invalid piece png: err=%v bounds=%v", err, pieceImg.Bounds())
	}

	// Redis key matches Python captcha:{token} = "{gap_x},{gap_y}"
	stored, ok := store.data["captcha:"+token]
	if !ok {
		t.Fatalf("missing captcha key in redis store")
	}
	gapX, err := strconv.Atoi(strings.Split(stored, ",")[0])
	if err != nil || gapX < 40 || gapX > 219 {
		t.Fatalf("invalid stored gapX: %q", stored)
	}

	// 2. POST /verify within ±6px tolerance succeeds and stores captcha_verified:{token} = "1"
	verifyBody, _ := json.Marshal(map[string]any{"token": token, "x": gapX + 2})
	vReq := httptest.NewRequest(http.MethodPost, "/api/v1/captcha/verify", bytes.NewReader(verifyBody))
	vReq.RemoteAddr = "127.0.0.1:54321"
	vReq.Header.Set("X-Real-IP", "203.0.113.10")
	vRec := httptest.NewRecorder()
	h.Verify(vRec, vReq)
	if vRec.Code != http.StatusOK {
		t.Fatalf("verify status=%d body=%s", vRec.Code, vRec.Body.String())
	}
	var vEnv struct {
		Success bool `json:"success"`
		Data    struct {
			VerificationToken string `json:"verification_token"`
			ExpiresIn         int    `json:"expires_in"`
		} `json:"data"`
	}
	if err := json.Unmarshal(vRec.Body.Bytes(), &vEnv); err != nil {
		t.Fatalf("unmarshal verify: %v", err)
	}
	if !vEnv.Success || vEnv.Data.VerificationToken == "" || vEnv.Data.ExpiresIn != 300 {
		t.Fatalf("unexpected verify response: %+v", vEnv)
	}
	if store.data["captcha_verified:"+vEnv.Data.VerificationToken] != "1" {
		t.Fatalf("expected captcha_verified key compatible with Python backend")
	}

	// 3. Replaying the same challenge token must fail with CAPTCHA_EXPIRED
	rReq := httptest.NewRequest(http.MethodPost, "/api/v1/captcha/verify", bytes.NewReader(verifyBody))
	rReq.RemoteAddr = "127.0.0.1:54321"
	rRec := httptest.NewRecorder()
	h.Verify(rRec, rReq)
	if rRec.Code != http.StatusBadRequest || !strings.Contains(rRec.Body.String(), "CAPTCHA_EXPIRED") {
		t.Fatalf("replay expected 400 CAPTCHA_EXPIRED, got %d %s", rRec.Code, rRec.Body.String())
	}
}

func TestVerifyWrongCoordinateConsumesChallengeAndBlocksRetry(t *testing.T) {
	store := newMemStore()
	h := captcha.NewHandler(store, nil, true)

	rec := httptest.NewRecorder()
	h.Challenge(rec, httptest.NewRequest(http.MethodGet, "/api/v1/captcha/challenge", nil))
	var env struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &env)
	gapX, _ := strconv.Atoi(strings.Split(store.data["captcha:"+env.Data.Token], ",")[0])

	wrongBody, _ := json.Marshal(map[string]any{"token": env.Data.Token, "x": gapX + captcha.Tolerance + 20})
	wRec := httptest.NewRecorder()
	h.Verify(wRec, httptest.NewRequest(http.MethodPost, "/api/v1/captcha/verify", bytes.NewReader(wrongBody)))
	if wRec.Code != http.StatusBadRequest || !strings.Contains(wRec.Body.String(), "CAPTCHA_FAILED") {
		t.Fatalf("expected 400 CAPTCHA_FAILED, got %d %s", wRec.Code, wRec.Body.String())
	}

	// Retrying with the true gapX must now return CAPTCHA_EXPIRED (one-shot GETDEL)
	rightBody, _ := json.Marshal(map[string]any{"token": env.Data.Token, "x": gapX})
	rRec := httptest.NewRecorder()
	h.Verify(rRec, httptest.NewRequest(http.MethodPost, "/api/v1/captcha/verify", bytes.NewReader(rightBody)))
	if rRec.Code != http.StatusBadRequest || !strings.Contains(rRec.Body.String(), "CAPTCHA_EXPIRED") {
		t.Fatalf("expected 400 CAPTCHA_EXPIRED after wrong attempt, got %d %s", rRec.Code, rRec.Body.String())
	}
}

func TestCaptchaRateLimitAndFailOpen(t *testing.T) {
	store := newMemStore()
	counter := &memCounter{counts: make(map[string]int64)}
	limiter := &ratelimit.Limiter{
		Counter: counter,
		Now:     func() time.Time { return time.Unix(1_700_000_000, 0) },
	}
	h := captcha.NewHandler(store, limiter, true)

	for i := 0; i < 30; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/captcha/challenge", nil)
		req.RemoteAddr = "127.0.0.1:9999"
		req.Header.Set("X-Real-IP", "198.51.100.7")
		rec := httptest.NewRecorder()
		h.Challenge(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("req %d expected 200, got %d", i+1, rec.Code)
		}
	}

	// 31st request hits 429 RATE_LIMITED with Retry-After: 60
	req := httptest.NewRequest(http.MethodGet, "/api/v1/captcha/challenge", nil)
	req.RemoteAddr = "127.0.0.1:9999"
	req.Header.Set("X-Real-IP", "198.51.100.7")
	rec := httptest.NewRecorder()
	h.Challenge(rec, req)
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") != "60" || !strings.Contains(rec.Body.String(), "RATE_LIMITED") {
		t.Fatalf("31st expected 429 RATE_LIMITED, got %d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
	}

	// Rate limiter fails open when Redis pipeline fails
	counter.fail = true
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/captcha/challenge", nil)
	req2.RemoteAddr = "127.0.0.1:9999"
	req2.Header.Set("X-Real-IP", "198.51.100.7")
	rec2 := httptest.NewRecorder()
	h.Challenge(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("fail-open expected 200, got %d", rec2.Code)
	}
}
