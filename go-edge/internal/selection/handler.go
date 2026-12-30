package selection

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/auth"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
	"github.com/FurZL/ZL-Web/go-edge/internal/ratelimit"
)

const (
	DefaultWaitDuration    = 15 * time.Second
	DefaultFallbackWait    = 2 * time.Second
	DefaultMaxUserWaiters  = 8
	DefaultMaxTotalWaiters = 2000
	WaiterRetrySeconds     = 5
	maxBodyBytes           = 256 << 10 // 256 KiB cap
)

// Handler serves GET / PUT / DELETE /api/v1/educlient/preselection/selection/{term}.
type Handler struct {
	Access          *auth.AccessVerifier
	Repo            Repository
	Hub             Notifier
	Limiter         *ratelimit.Limiter
	WaitDuration    time.Duration
	FallbackWait    time.Duration
	MaxUserWaiters  int
	MaxTotalWaiters int

	mu           sync.Mutex
	userWaiters  map[string]int
	totalWaiters int
}

// Get handles GET /api/v1/educlient/preselection/selection/{term}?after=...
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")

	ownerID, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	if !h.checkUserRateLimit(w, r, "selection_read", ownerID, 60, 60) {
		return
	}

	term := r.PathValue("term")
	if !ValidTerm(term) {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "学期格式不正确")
		return
	}

	var after *int
	if rawAfter := r.URL.Query().Get("after"); rawAfter != "" {
		parsed, err := strconv.Atoi(rawAfter)
		if err != nil || parsed < 0 {
			httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "after 参数必须是非负整数")
			return
		}
		after = &parsed
	}

	if after != nil {
		release, acquired := h.acquireWaiter(ownerID)
		if !acquired {
			w.Header().Set("Retry-After", strconv.Itoa(WaiterRetrySeconds))
			httpx.WriteDetailError(w, http.StatusTooManyRequests, "RATE_LIMITED", "同步连接过多，请稍后再试")
			return
		}
		aborted := h.waitForChange(r.Context(), ownerID, term, *after)
		release()
		if aborted {
			return
		}
		// Re-check account status after waiting (account may have been suspended).
		checkCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		active, err := h.Repo.IsUserActive(checkCtx, ownerID)
		cancel()
		if err != nil {
			httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "服务器内部错误")
			return
		}
		if !active {
			httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "账号不可用")
			return
		}
	}

	readCtx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	res, err := h.Repo.ReadResult(readCtx, ownerID, term)
	cancel()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取选课记录失败")
		return
	}
	httpx.WriteOK(w, http.StatusOK, res)
}

// Put handles PUT /api/v1/educlient/preselection/selection/{term}.
func (h *Handler) Put(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")

	ownerID, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	if !h.checkUserRateLimit(w, r, "selection_write", ownerID, 30, 60) {
		return
	}

	term := r.PathValue("term")
	if !ValidTerm(term) {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "学期格式不正确")
		return
	}

	raw, err := readLimitedBody(w, r)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "请求体格式不正确")
		return
	}
	input, err := ParseWriteBody(raw)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", err.Error())
		return
	}
	if input.OwnerID != ownerID {
		httpx.WriteDetailError(w, http.StatusForbidden, "SELECTION_OWNER_CHANGED", "小站账号已切换，请重新核验")
		return
	}
	if input.Snapshot.Term != term {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "选课记录与当前学期不一致。")
		return
	}

	h.applyReplace(w, r, ownerID, term, input.BaseRevision, &input.Snapshot)
}

// Delete handles DELETE /api/v1/educlient/preselection/selection/{term}.
func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")

	ownerID, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	if !h.checkUserRateLimit(w, r, "selection_write", ownerID, 30, 60) {
		return
	}

	term := r.PathValue("term")
	if !ValidTerm(term) {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "学期格式不正确")
		return
	}

	raw, err := readLimitedBody(w, r)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "请求体格式不正确")
		return
	}
	input, err := ParseRevisionBody(raw)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", err.Error())
		return
	}
	if input.OwnerID != ownerID {
		httpx.WriteDetailError(w, http.StatusForbidden, "SELECTION_OWNER_CHANGED", "小站账号已切换，请重新核验")
		return
	}

	h.applyReplace(w, r, ownerID, term, input.BaseRevision, nil)
}

func (h *Handler) applyReplace(w http.ResponseWriter, r *http.Request, ownerID, term string, baseRev int, snap *Snapshot) {
	writeCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	res, err := h.Repo.Replace(writeCtx, ownerID, term, baseRev, snap)
	cancel()
	if err != nil {
		switch {
		case errors.Is(err, ErrRevisionConflict):
			httpx.WriteDetailError(w, http.StatusConflict, "SELECTION_REVISION_CHANGED", "其他设备已更新选课记录，请重新核验")
		case errors.Is(err, ErrUserInactive):
			httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "账号不可用")
		default:
			httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存选课记录失败")
		}
		return
	}

	if h.Hub != nil {
		h.Hub.Publish(context.Background(), Topic(ownerID, term), strconv.Itoa(res.Revision))
	}
	httpx.WriteOK(w, http.StatusOK, res)
}

func (h *Handler) waitForChange(ctx context.Context, ownerID, term string, after int) (aborted bool) {
	waitDur := h.WaitDuration
	if waitDur <= 0 {
		waitDur = DefaultWaitDuration
	}
	fallbackDur := h.FallbackWait
	if fallbackDur <= 0 {
		fallbackDur = DefaultFallbackWait
	}

	if h.Hub == nil {
		return sleepOrCancel(ctx, fallbackDur)
	}

	// 1. Register local channel on shared PSUBSCRIBE hub BEFORE reading DB revision
	// so commits between subscribe and check are never missed.
	ch, unsub, healthy := h.Hub.Subscribe(Topic(ownerID, term))
	defer unsub()

	revCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	rev, err := h.Repo.ReadRevision(revCtx, ownerID, term)
	cancel()
	if err != nil || rev != after {
		return ctx.Err() != nil
	}

	if !healthy {
		// Shared Redis PSUBSCRIBE temporarily down: fall back to 2s sleep then DB read.
		return sleepOrCancel(ctx, fallbackDur)
	}

	timer := time.NewTimer(waitDur)
	defer timer.Stop()
	select {
	case <-ch:
		return false
	case <-timer.C:
		return false
	case <-ctx.Done():
		return true
	}
}

func (h *Handler) authenticate(w http.ResponseWriter, r *http.Request) (string, bool) {
	rawToken, hasBearer := auth.ParseBearer(r.Header.Get("Authorization"))
	if !hasBearer {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "UNAUTHORIZED", "未登录")
		return "", false
	}
	ownerID, err := h.Access.Decode(rawToken)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "令牌无效或已过期")
		return "", false
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	active, err := h.Repo.IsUserActive(ctx, ownerID)
	cancel()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "服务器内部错误")
		return "", false
	}
	if !active {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "账号不可用")
		return "", false
	}
	return ownerID, true
}

func (h *Handler) checkUserRateLimit(w http.ResponseWriter, r *http.Request, scope, ownerID string, limit, windowSeconds int) bool {
	if h.Limiter == nil {
		return true
	}
	// Share exact key ratelimit:{scope}:{user_id.hex}:{bucket} with Python deps.user_rate_limit.
	ownerHex := strings.ReplaceAll(strings.ToLower(ownerID), "-", "")
	allowed, retryAfter := h.Limiter.Allow(r.Context(), scope, ownerHex, limit, windowSeconds)
	if !allowed {
		w.Header().Set("Retry-After", retryAfter)
		httpx.WriteDetailError(w, http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后再试")
		return false
	}
	return true
}

func (h *Handler) acquireWaiter(ownerID string) (func(), bool) {
	maxUser := h.MaxUserWaiters
	if maxUser <= 0 {
		maxUser = DefaultMaxUserWaiters
	}
	maxTotal := h.MaxTotalWaiters
	if maxTotal <= 0 {
		maxTotal = DefaultMaxTotalWaiters
	}

	h.mu.Lock()
	if h.userWaiters == nil {
		h.userWaiters = make(map[string]int)
	}
	if h.userWaiters[ownerID] >= maxUser || h.totalWaiters >= maxTotal {
		h.mu.Unlock()
		return nil, false
	}
	h.userWaiters[ownerID]++
	h.totalWaiters++
	h.mu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() {
			h.mu.Lock()
			h.totalWaiters--
			if rem := h.userWaiters[ownerID] - 1; rem > 0 {
				h.userWaiters[ownerID] = rem
			} else {
				delete(h.userWaiters, ownerID)
			}
			h.mu.Unlock()
		})
	}, true
}

// ActiveWaiters returns current (userCount, totalCount) for unit tests.
func (h *Handler) ActiveWaiters(ownerID string) (int, int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.userWaiters[ownerID], h.totalWaiters
}

func sleepOrCancel(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return false
	case <-ctx.Done():
		return true
	}
}

func readLimitedBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	return io.ReadAll(r.Body)
}
