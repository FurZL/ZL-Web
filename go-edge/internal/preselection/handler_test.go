package preselection

import (
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/auth"
	edgecrypto "github.com/FurZL/ZL-Web/go-edge/internal/crypto"
)

type fakeRepo struct {
	mu           sync.Mutex
	activeUsers  map[string]bool
	syncState    SyncState
	catalogs     map[string]*CatalogRow
	rawFetches   atomic.Int32
	revFetches   atomic.Int32
	noticeFetches atomic.Int32
	rawDelay     time.Duration
}

func (f *fakeRepo) IsUserActive(_ context.Context, userID string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.activeUsers[userID], nil
}

func (f *fakeRepo) ListNotices(_ context.Context) (SyncState, []NoticeRow, error) {
	f.noticeFetches.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	var rows []NoticeRow
	for _, c := range f.catalogs {
		rows = append(rows, c.NoticeRow)
	}
	return f.syncState, rows, nil
}

func (f *fakeRepo) GetCatalogRevision(_ context.Context, term string) (int, bool, error) {
	f.revFetches.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	c, ok := f.catalogs[term]
	if !ok {
		return 0, false, nil
	}
	return c.Revision, true, nil
}

func (f *fakeRepo) GetCatalogRaw(_ context.Context, term string) (*CatalogRow, error) {
	if f.rawDelay > 0 {
		time.Sleep(f.rawDelay)
	}
	f.rawFetches.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	c, ok := f.catalogs[term]
	if !ok {
		return nil, nil
	}
	cp := *c
	return &cp, nil
}

func signTestAccessToken(t *testing.T, secret, userID string, exp int64) string {
	t.Helper()
	subkey, err := edgecrypto.DeriveSubkey(secret, "jwt:access", 32)
	if err != nil {
		t.Fatalf("derive key: %v", err)
	}
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payloadBytes, _ := json.Marshal(map[string]any{
		"sub":     userID,
		"exp":     exp,
		"purpose": "access",
	})
	payload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	signingInput := hdr + "." + payload
	mac := hmac.New(sha256.New, subkey)
	_, _ = mac.Write([]byte(signingInput))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return signingInput + "." + sig
}

func TestComputeRoundWindow(t *testing.T) {
	lines := []string{
		"第一轮选课：2026年12月28日(周一) 09:00—12月30日 16:00",
		"第二轮：2027年1月5日 10:00 至 2027年1月7日 17:00",
	}

	// Open during round 1
	openTime := time.Date(2026, 12, 29, 12, 0, 0, 0, chinaTZ)
	win := ComputeRoundWindow(lines, openTime)
	if win.Phase != "open" || win.Round == nil || *win.Round != 1 {
		t.Fatalf("expected open round 1, got %+v", win)
	}
	if win.StartsAt == nil || *win.StartsAt != "2026-12-28T09:00:00+08:00" {
		t.Fatalf("unexpected starts_at: %+v", win.StartsAt)
	}
	if win.EndsAt == nil || *win.EndsAt != "2026-12-30T16:00:00+08:00" {
		t.Fatalf("unexpected ends_at: %+v", win.EndsAt)
	}

	// Between round 1 and round 2 -> upcoming round 2
	between := time.Date(2026, 12, 31, 0, 0, 0, 0, chinaTZ)
	win2 := ComputeRoundWindow(lines, between)
	if win2.Phase != "upcoming" || win2.Round == nil || *win2.Round != 2 {
		t.Fatalf("expected upcoming round 2, got %+v", win2)
	}

	// After round 2 -> unknown
	after := time.Date(2027, 2, 1, 0, 0, 0, 0, chinaTZ)
	win3 := ComputeRoundWindow(lines, after)
	if win3.Phase != "unknown" || win3.Round != nil {
		t.Fatalf("expected unknown, got %+v", win3)
	}

	// Invalid calendar date (Feb 30) must be ignored
	bad := ComputeRoundWindow([]string{"第1轮：2026年2月30日 09:00-2026年3月2日 12:00"}, openTime)
	if bad.Phase != "unknown" {
		t.Fatalf("expected invalid date ignored, got %+v", bad)
	}
}

func TestCatalogZeroCopyCacheAndRevisionBump(t *testing.T) {
	const secret = "test-secret-stage5-catalog"
	const uid = "11111111-2222-3333-4444-555555555555"

	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	verifier, err := auth.NewAccessVerifier(secret, 0, 15)
	if err != nil {
		t.Fatalf("verifier: %v", err)
	}
	verifier.Now = func() time.Time { return now }

	repo := &fakeRepo{
		activeUsers: map[string]bool{uid: true},
		catalogs: map[string]*CatalogRow{
			"2026-2": {
				NoticeRow: NoticeRow{
					Term:      "2026-2",
					NoticeRaw: json.RawMessage(`{"term":"2026-2","title":"测试通知","rounds":["第一轮：2026年12月28日 09:00—12月30日 16:00"]}`),
					Manual:    false,
					Revision:  1,
					UpdatedAt: now,
				},
				CoursesRaw: json.RawMessage(`[{"id":"abc","name":"高等数学","teacher":"张老师"}]`),
			},
		},
		rawDelay: 20 * time.Millisecond,
	}

	currentTime := now
	h := &Handler{
		Access:         verifier,
		Repo:           repo,
		CatalogMetaTTL: 2 * time.Second,
		NoticesTTL:     5 * time.Second,
		Now:            func() time.Time { return currentTime },
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/educlient/preselection/catalog/{term}", h.Catalog)
	mux.HandleFunc("GET /api/v1/educlient/preselection/notices", h.Notices)

	token := signTestAccessToken(t, secret, uid, now.Add(10*time.Minute).Unix())

	// 1. Concurrent storm of 10 requests -> singleflight coalesces to 1 GetCatalogRaw!
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/catalog/2026-2", nil)
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Accept-Encoding", "gzip, deflate")
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Errorf("expected 200, got %d: %s", rec.Code, rec.Body.String())
				return
			}
			if rec.Header().Get("Content-Encoding") != "gzip" {
				t.Errorf("expected gzip response, got %q", rec.Header().Get("Content-Encoding"))
				return
			}
			if rec.Header().Get("Cache-Control") != "private, no-store" {
				t.Errorf("missing Cache-Control private, no-store")
			}
			gr, err := gzip.NewReader(rec.Body)
			if err != nil {
				t.Errorf("gzip reader: %v", err)
				return
			}
			body, err := io.ReadAll(gr)
			_ = gr.Close()
			if err != nil {
				t.Errorf("gzip read: %v", err)
				return
			}
			var parsed struct {
				Success bool `json:"success"`
				Data    struct {
					Notice  map[string]any `json:"notice"`
					Courses []map[string]any `json:"courses"`
				} `json:"data"`
			}
			if err := json.Unmarshal(body, &parsed); err != nil {
				t.Errorf("json unmarshal: %v", err)
				return
			}
			if !parsed.Success || len(parsed.Data.Courses) != 1 || parsed.Data.Notice["revision"] != float64(1) {
				t.Errorf("unexpected payload: %+v", parsed)
			}
		}()
	}
	wg.Wait()
	if got := repo.rawFetches.Load(); got != 1 {
		t.Fatalf("expected singleflight to coalesce 10 concurrent misses to 1 raw fetch, got %d", got)
	}

	// 2. Advance past MetaTTL with same revision -> checks revision only, NO raw fetch!
	currentTime = currentTime.Add(3 * time.Second)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/catalog/2026-2", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept-Encoding", "gzip;q=0")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected plain JSON 200 when gzip;q=0, got %d ce=%q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	if repo.revFetches.Load() != 1 || repo.rawFetches.Load() != 1 {
		t.Fatalf("expected 1 rev check & still 1 raw fetch, got rev=%d raw=%d", repo.revFetches.Load(), repo.rawFetches.Load())
	}

	// 3. Bump revision in DB -> next check reloads raw bytes cleanly!
	repo.mu.Lock()
	repo.catalogs["2026-2"].Revision = 2
	repo.catalogs["2026-2"].CoursesRaw = json.RawMessage(`[{"id":"def","name":"线性代数"}]`)
	repo.mu.Unlock()
	currentTime = currentTime.Add(3 * time.Second)

	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/catalog/2026-2", nil)
	req2.Header.Set("Authorization", "Bearer "+token)
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK || repo.rawFetches.Load() != 2 {
		t.Fatalf("expected reload on revision bump, code=%d rawFetches=%d", rec2.Code, repo.rawFetches.Load())
	}
	if !json.Valid(rec2.Body.Bytes()) {
		t.Fatalf("invalid JSON response")
	}
	etag2 := rec2.Header().Get("ETag")
	if etag2 == "" {
		t.Fatalf("expected ETag header on catalog response")
	}
	// Matching If-None-Match returns 304 Not Modified with empty body
	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/catalog/2026-2", nil)
	req304.Header.Set("Authorization", "Bearer "+token)
	req304.Header.Set("If-None-Match", etag2)
	rec304 := httptest.NewRecorder()
	mux.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Fatalf("expected 304 Not Modified with empty body, got %d len=%d", rec304.Code, rec304.Body.Len())
	}

	// 4. Notices endpoint reflects open active_term dynamically!
	reqN := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/notices", nil)
	reqN.Header.Set("Authorization", "Bearer "+token)
	recN := httptest.NewRecorder()
	mux.ServeHTTP(recN, reqN)
	if recN.Code != http.StatusOK {
		t.Fatalf("notices failed: %d %s", recN.Code, recN.Body.String())
	}
	var noticesResp struct {
		Success bool `json:"success"`
		Data    struct {
			ActiveTerm string           `json:"active_term"`
			Items      []map[string]any `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recN.Body.Bytes(), &noticesResp); err != nil {
		t.Fatalf("notices unmarshal: %v", err)
	}
	if noticesResp.Data.ActiveTerm != "2026-2" || len(noticesResp.Data.Items) != 1 || noticesResp.Data.Items[0]["phase"] != "open" {
		t.Fatalf("unexpected notices payload: %+v", noticesResp)
	}

	// 5. Missing term -> 404 PRESELECTION_INVALID; bad term -> 422; no auth -> 401
	req404 := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/catalog/2025-1", nil)
	req404.Header.Set("Authorization", "Bearer "+token)
	rec404 := httptest.NewRecorder()
	mux.ServeHTTP(rec404, req404)
	if rec404.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown term, got %d", rec404.Code)
	}

	req422 := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/catalog/badterm", nil)
	req422.Header.Set("Authorization", "Bearer "+token)
	rec422 := httptest.NewRecorder()
	mux.ServeHTTP(rec422, req422)
	if rec422.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid term, got %d", rec422.Code)
	}

	req401 := httptest.NewRequest(http.MethodGet, "/api/v1/educlient/preselection/notices", nil)
	rec401 := httptest.NewRecorder()
	mux.ServeHTTP(rec401, req401)
	if rec401.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec401.Code)
	}
}
