package preselection

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/auth"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
)

const (
	DefaultCatalogMetaTTL = 2 * time.Second
	DefaultNoticesTTL     = 5 * time.Second
)

var catalogTermRe = regexp.MustCompile(`^20[0-9]{2}-[12]$`)

type cachedCatalog struct {
	revision  int
	etag      string
	checkedAt time.Time
	rawJSON   []byte
	gzipJSON  []byte
}

type inflightCatalog struct {
	done  chan struct{}
	entry *cachedCatalog
	found bool
	err   error
}

type cachedNoticesSnapshot struct {
	fetchedAt time.Time
	state     SyncState
	rows      []NoticeRow
}

// Handler serves GET /api/v1/educlient/preselection/notices and
// GET /api/v1/educlient/preselection/catalog/{term}.
type Handler struct {
	Access         *auth.AccessVerifier
	Repo           Repository
	CatalogMetaTTL time.Duration
	NoticesTTL     time.Duration
	Now            func() time.Time

	catMu       sync.RWMutex
	catalogs    map[string]*cachedCatalog
	catInflight map[string]*inflightCatalog

	noticesMu    sync.RWMutex
	noticesCache *cachedNoticesSnapshot
}

func (h *Handler) now() time.Time {
	if h.Now != nil {
		return h.Now().UTC()
	}
	return time.Now().UTC()
}

func (h *Handler) catalogMetaTTL() time.Duration {
	if h.CatalogMetaTTL > 0 {
		return h.CatalogMetaTTL
	}
	return DefaultCatalogMetaTTL
}

func (h *Handler) noticesTTL() time.Duration {
	if h.NoticesTTL > 0 {
		return h.NoticesTTL
	}
	return DefaultNoticesTTL
}

// Notices handles GET /api/v1/educlient/preselection/notices.
func (h *Handler) Notices(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if !h.authenticate(w, r) {
		return
	}

	state, rows, err := h.loadNoticesSnapshot(r.Context())
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取选课通知失败")
		return
	}

	now := h.now()
	items := make([]map[string]any, 0, len(rows))
	var active []string
	for _, row := range rows {
		merged := buildSummaryMap(row)
		rounds := extractRoundStrings(merged["rounds"])
		win := ComputeRoundWindow(rounds, now)
		merged["phase"] = win.Phase
		merged["round"] = win.Round
		merged["starts_at"] = win.StartsAt
		merged["ends_at"] = win.EndsAt
		if win.Phase == "open" {
			if termStr, ok := merged["term"].(string); ok && termStr != "" {
				active = append(active, termStr)
			} else if row.Term != "" {
				active = append(active, row.Term)
			}
		}
		items = append(items, merged)
	}

	var preferred any
	if len(active) == 1 {
		preferred = active[0]
	}
	var checkedAt any
	if state.CheckedAt != nil {
		checkedAt = formatUTCISO(*state.CheckedAt)
	}

	httpx.WriteOK(w, http.StatusOK, map[string]any{
		"items":       items,
		"active_term": preferred,
		"as_of":       formatUTCISO(now),
		"sync_note":   state.Note,
		"checked_at":  checkedAt,
	})
}

// Catalog handles GET /api/v1/educlient/preselection/catalog/{term}.
// Multi-MB courses JSONB payloads are cached verbatim (plus pre-gzipped bytes)
// per (term, revision), eliminating per-request JSON decode/encode overhead.
func (h *Handler) Catalog(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Add("Vary", "Accept-Encoding")

	if !h.authenticate(w, r) {
		return
	}

	term := r.PathValue("term")
	if !catalogTermRe.MatchString(term) {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "PRESELECTION_INVALID", "学期格式不正确")
		return
	}

	entry, found, err := h.getOrRefreshCatalog(r.Context(), term)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取课程目录失败")
		return
	}
	if !found || entry == nil {
		httpx.WriteDetailError(w, http.StatusNotFound, "PRESELECTION_INVALID", "该学期尚无选课通知。")
		return
	}

	if entry.etag != "" {
		w.Header().Set("ETag", entry.etag)
		if httpx.MatchesETag(r.Header.Get("If-None-Match"), entry.etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if acceptsGzip(r.Header.Get("Accept-Encoding")) && len(entry.gzipJSON) > 0 {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Length", strconv.Itoa(len(entry.gzipJSON)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(entry.gzipJSON)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(entry.rawJSON)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(entry.rawJSON)
}

func (h *Handler) authenticate(w http.ResponseWriter, r *http.Request) bool {
	tok, ok := auth.ParseBearer(r.Header.Get("Authorization"))
	if !ok {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "NOT_AUTHENTICATED", "请先登录")
		return false
	}
	userID, err := h.Access.Decode(tok)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "登录已失效，请重新登录")
		return false
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	active, err := h.Repo.IsUserActive(ctx, userID)
	cancel()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "服务器内部错误")
		return false
	}
	if !active {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "账号不可用")
		return false
	}
	return true
}

func (h *Handler) loadNoticesSnapshot(ctx context.Context) (SyncState, []NoticeRow, error) {
	now := h.now()
	h.noticesMu.RLock()
	if h.noticesCache != nil && now.Sub(h.noticesCache.fetchedAt) < h.noticesTTL() {
		snap := h.noticesCache
		h.noticesMu.RUnlock()
		return snap.state, snap.rows, nil
	}
	h.noticesMu.RUnlock()

	qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	state, rows, err := h.Repo.ListNotices(qCtx)
	cancel()
	if err != nil {
		return SyncState{}, nil, err
	}

	h.noticesMu.Lock()
	h.noticesCache = &cachedNoticesSnapshot{
		fetchedAt: now,
		state:     state,
		rows:      rows,
	}
	h.noticesMu.Unlock()
	return state, rows, nil
}

func (h *Handler) getOrRefreshCatalog(ctx context.Context, term string) (*cachedCatalog, bool, error) {
	now := h.now()

	// Fast path: cached entry verified within CatalogMetaTTL.
	h.catMu.RLock()
	cached := h.catalogs[term]
	h.catMu.RUnlock()
	if cached != nil && now.Sub(cached.checkedAt) < h.catalogMetaTTL() {
		return cached, true, nil
	}

	// Singleflight coalescing per term so concurrent requests on cache miss /
	// revision check only hit PostgreSQL and gzip once.
	h.catMu.Lock()
	if h.catalogs == nil {
		h.catalogs = make(map[string]*cachedCatalog)
	}
	if h.catInflight == nil {
		h.catInflight = make(map[string]*inflightCatalog)
	}
	if c := h.catalogs[term]; c != nil && now.Sub(c.checkedAt) < h.catalogMetaTTL() {
		h.catMu.Unlock()
		return c, true, nil
	}
	if call, busy := h.catInflight[term]; busy {
		h.catMu.Unlock()
		select {
		case <-call.done:
			return call.entry, call.found, call.err
		case <-ctx.Done():
			return nil, false, ctx.Err()
		}
	}
	call := &inflightCatalog{done: make(chan struct{})}
	h.catInflight[term] = call
	existing := h.catalogs[term]
	h.catMu.Unlock()

	entry, found, err := h.refreshCatalogUncoalesced(ctx, term, existing)

	h.catMu.Lock()
	if err == nil {
		if found && entry != nil {
			h.catalogs[term] = entry
		} else {
			delete(h.catalogs, term)
		}
	}
	delete(h.catInflight, term)
	call.entry = entry
	call.found = found
	call.err = err
	close(call.done)
	h.catMu.Unlock()

	return entry, found, err
}

func (h *Handler) refreshCatalogUncoalesced(ctx context.Context, term string, existing *cachedCatalog) (*cachedCatalog, bool, error) {
	now := h.now()

	if existing != nil {
		revCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		rev, found, err := h.Repo.GetCatalogRevision(revCtx, term)
		cancel()
		if err != nil {
			return nil, false, err
		}
		if !found {
			return nil, false, nil
		}
		if rev == existing.revision {
			return &cachedCatalog{
				revision:  existing.revision,
				etag:      existing.etag,
				checkedAt: now,
				rawJSON:   existing.rawJSON,
				gzipJSON:  existing.gzipJSON,
			}, true, nil
		}
	}

	readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	row, err := h.Repo.GetCatalogRaw(readCtx, term)
	cancel()
	if err != nil {
		return nil, false, err
	}
	if row == nil {
		return nil, false, nil
	}

	rawJSON, err := buildCatalogEnvelope(*row)
	if err != nil {
		return nil, false, err
	}
	sum := sha256.Sum256(rawJSON)
	etag := fmt.Sprintf(`W/"cat-%s-r%d-%s"`, term, row.Revision, hex.EncodeToString(sum[:6]))
	gzJSON := compressGzip(rawJSON)
	return &cachedCatalog{
		revision:  row.Revision,
		etag:      etag,
		checkedAt: now,
		rawJSON:   rawJSON,
		gzipJSON:  gzJSON,
	}, true, nil
}

// buildCatalogEnvelope constructs {"success":true,"data":{"notice":{...},"courses":<raw>},"error":null,"request_id":null}
// without decoding row.CoursesRaw.
func buildCatalogEnvelope(row CatalogRow) ([]byte, error) {
	summaryMap := buildSummaryMap(row.NoticeRow)
	courses := row.CoursesRaw
	if len(bytes.TrimSpace(courses)) == 0 {
		courses = json.RawMessage("[]")
	}
	envelope := struct {
		Success bool `json:"success"`
		Data    struct {
			Notice  map[string]any  `json:"notice"`
			Courses json.RawMessage `json:"courses"`
		} `json:"data"`
		Error     any     `json:"error"`
		RequestID *string `json:"request_id"`
	}{
		Success: true,
	}
	envelope.Data.Notice = summaryMap
	envelope.Data.Courses = courses
	return json.Marshal(envelope)
}

func buildSummaryMap(row NoticeRow) map[string]any {
	out := make(map[string]any)
	if len(row.NoticeRaw) > 0 {
		_ = json.Unmarshal(row.NoticeRaw, &out)
	}
	out["manual"] = row.Manual
	out["revision"] = row.Revision
	out["updated_at"] = formatUTCISO(row.UpdatedAt)
	return out
}

func extractRoundStrings(v any) []string {
	rawList, ok := v.([]any)
	if !ok || len(rawList) == 0 {
		return nil
	}
	out := make([]string, 0, len(rawList))
	for _, item := range rawList {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func formatUTCISO(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.999999+00:00")
}

func compressGzip(raw []byte) []byte {
	var buf bytes.Buffer
	gz, err := gzip.NewWriterLevel(&buf, gzip.DefaultCompression)
	if err != nil {
		return nil
	}
	if _, err := gz.Write(raw); err != nil {
		_ = gz.Close()
		return nil
	}
	if err := gz.Close(); err != nil {
		return nil
	}
	return buf.Bytes()
}

func acceptsGzip(header string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		name := part
		q := 1.0
		if idx := strings.IndexByte(part, ';'); idx >= 0 {
			name = strings.TrimSpace(part[:idx])
			for _, param := range strings.Split(part[idx+1:], ";") {
				kv := strings.SplitN(strings.TrimSpace(param), "=", 2)
				if len(kv) == 2 && strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
					if parsed, err := strconv.ParseFloat(strings.TrimSpace(kv[1]), 64); err == nil {
						q = parsed
					}
				}
			}
		}
		if strings.EqualFold(name, "gzip") && q > 0 {
			return true
		}
	}
	return false
}
