package selection_test

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/auth"
	edgecrypto "github.com/FurZL/ZL-Web/go-edge/internal/crypto"
	"github.com/FurZL/ZL-Web/go-edge/internal/ratelimit"
	"github.com/FurZL/ZL-Web/go-edge/internal/selection"
)

const (
	testSecret = "selection-unit-test-secret-key!!"
	ownerA     = "11111111-2222-3333-4444-555555555555"
	ownerB     = "99999999-8888-7777-6666-555555555555"
	testTerm   = "2098-2"
)

func sampleRow() map[string]any {
	return map[string]any{
		"code":     "00101",
		"group":    "(2098-2099-2)-00101-02",
		"course":   "模拟课程甲",
		"teacher":  "模拟教师",
		"time":     "周五第 3-4 节",
		"location": "模拟教室",
		"credits":  "2.00",
		"capacity": "50",
		"taken":    "62",
		"state":    "待筛选",
	}
}

func sampleWriteBody(owner string, baseRev int) map[string]any {
	return map[string]any{
		"owner_id":      owner,
		"base_revision": baseRev,
		"confirmed":     true,
		"selection": map[string]any{
			"term":       testTerm,
			"firstRound": true,
			"complete":   true,
			"identity":   "missing",
			"rows":       []any{sampleRow()},
		},
	}
}

func mintAccessToken(t *testing.T, secret, userID string, now time.Time) string {
	t.Helper()
	key, err := edgecrypto.DeriveSubkey(secret, "jwt:access", 32)
	if err != nil {
		t.Fatal(err)
	}
	hdr, _ := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	pay, _ := json.Marshal(map[string]any{
		"sub":     userID,
		"role":    "member",
		"purpose": "access",
		"iat":     now.Unix() - 5,
		"exp":     now.Unix() + 900,
	})
	input := base64.RawURLEncoding.EncodeToString(hdr) + "." + base64.RawURLEncoding.EncodeToString(pay)
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(input))
	return input + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

type memRepo struct {
	mu      sync.Mutex
	active  map[string]bool
	records map[string]*selection.Result
}

func newMemRepo() *memRepo {
	return &memRepo{
		active:  map[string]bool{ownerA: true, ownerB: true},
		records: make(map[string]*selection.Result),
	}
}

func (m *memRepo) key(owner, term string) string { return owner + ":" + term }

func (m *memRepo) IsUserActive(_ context.Context, ownerID string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.active[ownerID], nil
}

func (m *memRepo) ReadRevision(_ context.Context, ownerID, term string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r, ok := m.records[m.key(ownerID, term)]; ok {
		return r.Revision, nil
	}
	return 0, nil
}

func (m *memRepo) ReadResult(_ context.Context, ownerID, term string) (*selection.Result, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r, ok := m.records[m.key(ownerID, term)]; ok {
		cp := *r
		return &cp, nil
	}
	return &selection.Result{OwnerID: ownerID, Term: term, Revision: 0}, nil
}

func (m *memRepo) Replace(_ context.Context, ownerID, term string, baseRev int, snap *selection.Snapshot) (*selection.Result, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	cur := 0
	if existing, ok := m.records[m.key(ownerID, term)]; ok {
		cur = existing.Revision
	}
	if baseRev != cur {
		return nil, selection.ErrRevisionConflict
	}
	var stamp *string
	if snap != nil {
		s := time.Now().UTC().Format("2006-01-02T15:04:05.999999+00:00")
		stamp = &s
	}
	res := &selection.Result{
		OwnerID:   ownerID,
		Term:      term,
		Revision:  baseRev + 1,
		SyncedAt:  stamp,
		Selection: snap,
	}
	m.records[m.key(ownerID, term)] = res
	cp := *res
	return &cp, nil
}

type localHub struct {
	mu      sync.Mutex
	healthy bool
	subs    map[string]map[chan struct{}]struct{}
}

func newLocalHub() *localHub {
	return &localHub{healthy: true, subs: make(map[string]map[chan struct{}]struct{})}
}

func (l *localHub) Subscribe(topic string) (<-chan struct{}, func(), bool) {
	ch := make(chan struct{}, 1)
	l.mu.Lock()
	if l.subs[topic] == nil {
		l.subs[topic] = make(map[chan struct{}]struct{})
	}
	l.subs[topic][ch] = struct{}{}
	ok := l.healthy
	l.mu.Unlock()
	return ch, func() {
		l.mu.Lock()
		delete(l.subs[topic], ch)
		l.mu.Unlock()
	}, ok
}

func (l *localHub) Publish(_ context.Context, topic, _ string) {
	l.mu.Lock()
	for ch := range l.subs[topic] {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
	l.mu.Unlock()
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

func TestSchemaValidationMatchesPythonRules(t *testing.T) {
	validJSON, _ := json.Marshal(sampleWriteBody(ownerA, 0))
	if _, err := selection.ParseWriteBody(validJSON); err != nil {
		t.Fatalf("valid payload rejected: %v", err)
	}

	row := sampleRow()
	badSnapPatches := []map[string]any{
		{"complete": false},
		{"identity": "conflict"},
		{"rows": []any{row, row}},
		{"rows": func() []any {
			out := make([]any, 61)
			for i := range out {
				out[i] = row
			}
			return out
		}()},
		{"rows": []any{mergeMap(row, map[string]any{"action": "enroll"})}},
		{"rows": []any{mergeMap(row, map[string]any{"state": "可选"})}},
		{"rows": []any{mergeMap(row, map[string]any{"code": "101"})}},
		{"rows": []any{mergeMap(row, map[string]any{"group": "(2098-2099-1)-00101-02"})}},
		{"rows": []any{mergeMap(row, map[string]any{"teacher": "<script>"})}},
		{"rows": []any{mergeMap(row, map[string]any{"capacity": "NaN"})}},
		{"rows": []any{mergeMap(row, map[string]any{"time": "周一\n周三"})}},
		{"student": "test"},
		{"cookie": "test"},
	}
	for i, patch := range badSnapPatches {
		body := sampleWriteBody(ownerA, 0)
		body["selection"] = mergeMap(body["selection"].(map[string]any), patch)
		raw, _ := json.Marshal(body)
		if _, err := selection.ParseWriteBody(raw); err == nil {
			t.Fatalf("patch #%d (%v) should have been rejected", i, patch)
		}
	}

	badTopPatches := []map[string]any{
		{"confirmed": 1},
		{"confirmed": false},
		{"base_revision": -1},
		{"extra_field": 1},
	}
	for i, patch := range badTopPatches {
		raw, _ := json.Marshal(mergeMap(sampleWriteBody(ownerA, 0), patch))
		if _, err := selection.ParseWriteBody(raw); err == nil {
			t.Fatalf("top patch #%d (%v) should have been rejected", i, patch)
		}
	}
}

func TestSelectionCRUDFanoutWaitersAndRateLimits(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	verifier, err := auth.NewAccessVerifier(testSecret, 0, 15)
	if err != nil {
		t.Fatal(err)
	}
	verifier.Now = func() time.Time { return now }

	repo := newMemRepo()
	hub := newLocalHub()
	counter := &memCounter{counts: make(map[string]int64)}
	limiter := &ratelimit.Limiter{
		Counter: counter,
		Now:     func() time.Time { return now },
	}
	h := &selection.Handler{
		Access:          verifier,
		Repo:            repo,
		Hub:             hub,
		Limiter:         limiter,
		WaitDuration:    5 * time.Second,
		FallbackWait:    50 * time.Millisecond,
		MaxUserWaiters:  2,
		MaxTotalWaiters: 3,
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/educlient/preselection/selection/{term}", h.Get)
	mux.HandleFunc("PUT /api/v1/educlient/preselection/selection/{term}", h.Put)
	mux.HandleFunc("DELETE /api/v1/educlient/preselection/selection/{term}", h.Delete)

	tokA := mintAccessToken(t, testSecret, ownerA, now)
	tokB := mintAccessToken(t, testSecret, ownerB, now)

	doReq := func(method, path, tok string, body any) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rdr)
		if tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	url := "/api/v1/educlient/preselection/selection/" + testTerm

	// 1. Unauthenticated returns 401
	if rec := doReq(http.MethodGet, url, "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rec.Code)
	}

	// 2. Concurrent multi-device fan-out wakeup + per-user waiter cap (MaxUserWaiters=2)
	var wg sync.WaitGroup
	waitResults := make([]*httptest.ResponseRecorder, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			waitResults[idx] = doReq(http.MethodGet, url+"?after=0", tokA, nil)
		}(i)
	}
	// Wait until both goroutines register on hub
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		u, _ := h.ActiveWaiters(ownerA)
		if u == 2 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if u, _ := h.ActiveWaiters(ownerA); u != 2 {
		t.Fatalf("expected 2 active waiters, got %d", u)
	}

	// 3rd concurrent long-poll for ownerA immediately hits 429 RATE_LIMITED
	third := doReq(http.MethodGet, url+"?after=0", tokA, nil)
	if third.Code != http.StatusTooManyRequests || third.Header().Get("Retry-After") != "5" {
		t.Fatalf("3rd waiter expected 429 Retry-After:5, got %d %v", third.Code, third.Header())
	}
	// Immediate GET without after still succeeds
	if imm := doReq(http.MethodGet, url, tokA, nil); imm.Code != http.StatusOK {
		t.Fatalf("immediate read expected 200, got %d", imm.Code)
	}

	// PUT from ownerA wakes BOTH waiting goroutines simultaneously with revision=1!
	putRec := doReq(http.MethodPut, url, tokA, sampleWriteBody(ownerA, 0))
	if putRec.Code != http.StatusOK || putRec.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("PUT expected 200 private no-store, got %d %s", putRec.Code, putRec.Body.String())
	}
	wg.Wait()
	for i, wr := range waitResults {
		if wr.Code != http.StatusOK || !strings.Contains(wr.Body.String(), `"revision":1`) {
			t.Fatalf("waiter %d expected 200 rev 1, got %d %s", i, wr.Code, wr.Body.String())
		}
	}
	if u, total := h.ActiveWaiters(ownerA); u != 0 || total != 0 {
		t.Fatalf("waiter slots leaked: user=%d total=%d", u, total)
	}

	// 3. Stale PUT returns 409 SELECTION_REVISION_CHANGED; wrong owner returns 403
	if stale := doReq(http.MethodPut, url, tokA, sampleWriteBody(ownerA, 0)); stale.Code != http.StatusConflict || !strings.Contains(stale.Body.String(), "SELECTION_REVISION_CHANGED") {
		t.Fatalf("stale PUT expected 409, got %d %s", stale.Code, stale.Body.String())
	}
	if cross := doReq(http.MethodPut, url, tokB, sampleWriteBody(ownerA, 1)); cross.Code != http.StatusForbidden || !strings.Contains(cross.Body.String(), "SELECTION_OWNER_CHANGED") {
		t.Fatalf("cross-owner PUT expected 403, got %d %s", cross.Code, cross.Body.String())
	}

	// 4. DELETE clears snapshot and bumps revision to 2
	delRec := doReq(http.MethodDelete, url, tokA, map[string]any{"owner_id": ownerA, "base_revision": 1})
	if delRec.Code != http.StatusOK || !strings.Contains(delRec.Body.String(), `"revision":2`) || !strings.Contains(delRec.Body.String(), `"selection":null`) {
		t.Fatalf("DELETE expected 200 rev 2 null selection, got %d %s", delRec.Code, delRec.Body.String())
	}

	// 5. Client abort cleans up waiter slot with zero leak
	ctx, cancel := context.WithCancel(context.Background())
	var abortWG sync.WaitGroup
	abortWG.Add(1)
	go func() {
		defer abortWG.Done()
		req := httptest.NewRequest(http.MethodGet, url+"?after=2", nil).WithContext(ctx)
		req.Header.Set("Authorization", "Bearer "+tokA)
		mux.ServeHTTP(httptest.NewRecorder(), req)
	}()
	deadline = time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if u, _ := h.ActiveWaiters(ownerA); u == 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	abortWG.Wait()
	if u, total := h.ActiveWaiters(ownerA); u != 0 || total != 0 {
		t.Fatalf("aborted waiter leaked slot: user=%d total=%d", u, total)
	}

	// 6. Per-user write rate limit isolates ownerA from ownerB
	counter.counts = make(map[string]int64)
	for i := 0; i < 30; i++ {
		_ = doReq(http.MethodDelete, url, tokA, map[string]any{"owner_id": ownerA, "base_revision": 999})
	}
	if lim := doReq(http.MethodDelete, url, tokA, map[string]any{"owner_id": ownerA, "base_revision": 2}); lim.Code != http.StatusTooManyRequests {
		t.Fatalf("31st write for ownerA expected 429, got %d", lim.Code)
	}
	if okB := doReq(http.MethodPut, url, tokB, sampleWriteBody(ownerB, 0)); okB.Code != http.StatusOK {
		t.Fatalf("ownerB write should not be affected by ownerA limit, got %d", okB.Code)
	}
}

func mergeMap(base, patch map[string]any) map[string]any {
	out := make(map[string]any, len(base)+len(patch))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range patch {
		out[k] = v
	}
	return out
}
