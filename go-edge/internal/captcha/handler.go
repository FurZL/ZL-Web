package captcha

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
	"github.com/FurZL/ZL-Web/go-edge/internal/ratelimit"
	"github.com/redis/go-redis/v9"
)

const (
	ChallengeTTL = 120 * time.Second
	VerifyTTL    = 300 * time.Second
	Tolerance    = 6
	maxBGBytes   = 2 << 20 // 2 MiB safety cap for external Bing background images
)

var (
	// ErrNotFound signals an expired or already-consumed captcha key.
	ErrNotFound = errors.New("captcha key not found")

	bingBGs = []string{
		"https://bing.com/th?id=OHR.SanMiguelAllende_ZH-CN1840507091_640x360.jpg",
		"https://cn.bing.com/th?id=OHR.AmazonianEcuador_ZH-CN9873999948_640x360.jpg",
		"https://bing.com/th?id=OHR.DalyanTombs_ZH-CN1519154607_640x360.jpg",
		"https://bing.com/th?id=OHR.TheGreatHeat2024_ZH-CN6033129823_640x360.jpg",
		"https://bing.com/th?id=OHR.HauntedEdinburgh_ZH-CN1461834159_640x360.jpg",
		"https://bing.com/th?id=OHR.BabySloth_ZH-CN8329403615_640x360.jpg",
		"https://bing.com/th?id=OHR.SantaPark_ZH-CN7444715899_640x360.jpg",
		"https://bing.com/th?id=OHR.MassapequaOwl_ZH-CN8747028921_640x360.jpg",
		"https://bing.com/th?id=OHR.SardiniaFlavia_ZH-CN6784449568_640x360.jpg",
		"https://bing.com/th?id=OHR.Antilles_ZH-CN8267285876_640x360.jpg",
	}
)

// Store abstracts Redis operations needed by slider captcha endpoints.
type Store interface {
	Set(ctx context.Context, key, value string, ttl time.Duration) error
	GetDel(ctx context.Context, key string) (string, error)
}

// RedisStore persists captcha state into the shared Redis instance using the
// exact keys read by Python backend/app/api/v1/endpoints/captcha.py.
type RedisStore struct {
	Client *redis.Client
}

func (s *RedisStore) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	return s.Client.Set(ctx, key, value, ttl).Err()
}

func (s *RedisStore) GetDel(ctx context.Context, key string) (string, error) {
	val, err := s.Client.GetDel(ctx, key).Result()
	if errors.Is(err, redis.Nil) {
		return "", ErrNotFound
	}
	return val, err
}

// Handler serves GET /captcha/challenge and POST /captcha/verify.
type Handler struct {
	Store            Store
	Limiter          *ratelimit.Limiter
	HTTPClient       *http.Client
	DisableBingFetch bool

	bgMu    sync.RWMutex
	bgCache map[string][]byte
}

// NewHandler creates a Handler with default 2.5s Bing timeout and in-memory cache.
func NewHandler(store Store, limiter *ratelimit.Limiter, disableBing bool) *Handler {
	return &Handler{
		Store:            store,
		Limiter:          limiter,
		HTTPClient:       &http.Client{Timeout: 2500 * time.Millisecond},
		DisableBingFetch: disableBing,
		bgCache:          make(map[string][]byte, len(bingBGs)),
	}
}

type challengeResponse struct {
	Token      string `json:"token"`
	BGImage    string `json:"bg_image"`
	PieceImage string `json:"piece_image"`
	Y          int    `json:"y"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	PieceSize  int    `json:"piece_size"`
	ExpiresIn  int    `json:"expires_in"`
}

type verifyRequest struct {
	Token string `json:"token"`
	X     *int   `json:"x"`
}

type verifyResponse struct {
	VerificationToken string `json:"verification_token"`
	ExpiresIn         int    `json:"expires_in"`
}

// Challenge handles GET /api/v1/captcha/challenge.
func (h *Handler) Challenge(w http.ResponseWriter, r *http.Request) {
	if !h.checkRateLimit(w, r, "captcha_challenge", 30, 60) {
		return
	}

	token, err := makeToken()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "验证码生成失败")
		return
	}

	gapX := randBelow(180) + 40 // 40 ~ 219
	gapY := randBelow(90) + 20  // 20 ~ 109

	rawBG := h.fetchBGBytes(r.Context())
	bgImage, pieceImage, err := RenderPuzzle(rawBG, gapX, gapY)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "验证码渲染失败")
		return
	}

	storeCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := h.Store.Set(storeCtx, captchaKey(token), fmt.Sprintf("%d,%d", gapX, gapY), ChallengeTTL); err != nil {
		httpx.WriteDetailError(w, http.StatusServiceUnavailable, "CAPTCHA_UNAVAILABLE", "验证服务暂不可用，请稍后再试")
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteOK(w, http.StatusOK, challengeResponse{
		Token:      token,
		BGImage:    bgImage,
		PieceImage: pieceImage,
		Y:          gapY,
		Width:      Width,
		Height:     Height,
		PieceSize:  PieceSize,
		ExpiresIn:  int(ChallengeTTL.Seconds()),
	})
}

// Verify handles POST /api/v1/captcha/verify.
func (h *Handler) Verify(w http.ResponseWriter, r *http.Request) {
	if !h.checkRateLimit(w, r, "captcha_verify", 30, 60) {
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var body verifyRequest
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&body); err != nil || body.Token == "" || body.X == nil {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "验证码参数格式不正确")
		return
	}

	storeCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	stored, err := h.Store.GetDel(storeCtx, captchaKey(body.Token))
	if errors.Is(err, ErrNotFound) {
		httpx.WriteDetailError(w, http.StatusBadRequest, "CAPTCHA_EXPIRED", "验证已过期，请刷新重试")
		return
	}
	if err != nil {
		httpx.WriteDetailError(w, http.StatusServiceUnavailable, "CAPTCHA_UNAVAILABLE", "验证服务暂不可用，请稍后再试")
		return
	}

	parts := strings.SplitN(stored, ",", 2)
	gapX, parseErr := strconv.Atoi(parts[0])
	if parseErr != nil {
		httpx.WriteDetailError(w, http.StatusBadRequest, "CAPTCHA_EXPIRED", "验证已过期，请刷新重试")
		return
	}

	diff := *body.X - gapX
	if diff < 0 {
		diff = -diff
	}
	if diff > Tolerance {
		httpx.WriteDetailError(w, http.StatusBadRequest, "CAPTCHA_FAILED", "验证失败，请重试")
		return
	}

	verifyToken, err := makeToken()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "验证令牌生成失败")
		return
	}
	if err := h.Store.Set(storeCtx, verifyKey(verifyToken), "1", VerifyTTL); err != nil {
		httpx.WriteDetailError(w, http.StatusServiceUnavailable, "CAPTCHA_UNAVAILABLE", "验证服务暂不可用，请稍后再试")
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	httpx.WriteOK(w, http.StatusOK, verifyResponse{
		VerificationToken: verifyToken,
		ExpiresIn:         int(VerifyTTL.Seconds()),
	})
}

func (h *Handler) checkRateLimit(w http.ResponseWriter, r *http.Request, scope string, limit, windowSeconds int) bool {
	if h.Limiter == nil {
		return true
	}
	allowed, retryAfter := h.Limiter.Allow(r.Context(), scope, httpx.ClientIP(r), limit, windowSeconds)
	if !allowed {
		w.Header().Set("Retry-After", retryAfter)
		httpx.WriteDetailError(w, http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后再试")
		return false
	}
	return true
}

func (h *Handler) fetchBGBytes(ctx context.Context) []byte {
	if h.DisableBingFetch || len(bingBGs) == 0 {
		return nil
	}
	url := bingBGs[randBelow(len(bingBGs))]

	h.bgMu.RLock()
	cached := h.bgCache[url]
	h.bgMu.RUnlock()
	if len(cached) > 0 {
		return cached
	}

	client := h.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 2500 * time.Millisecond}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBGBytes+1))
	if err != nil || len(data) == 0 || len(data) > maxBGBytes {
		return nil
	}

	h.bgMu.Lock()
	h.bgCache[url] = data
	h.bgMu.Unlock()
	return data
}

func makeToken() (string, error) {
	var buf [24]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf[:]), nil
}

func captchaKey(token string) string {
	return "captcha:" + token
}

func verifyKey(token string) string {
	return "captcha_verified:" + token
}
