package publicread

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
)

type fakeRepo struct {
	mu            sync.Mutex
	settings      map[string]SettingRow
	stats         ClubStats
	announcements []AnnouncementRow
	pages         map[string]*DynamicPageRow
	images        []GalleryImageRow
	settingsHits  atomic.Int32
	statsHits     atomic.Int32
}

func (f *fakeRepo) GetSiteSettings(_ context.Context, keys []string) (map[string]SettingRow, error) {
	f.settingsHits.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]SettingRow)
	for _, k := range keys {
		if row, ok := f.settings[k]; ok {
			out[k] = row
		}
	}
	return out, nil
}

func (f *fakeRepo) GetClubStatsCounts(_ context.Context) (ClubStats, error) {
	f.statsHits.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stats, nil
}

func (f *fakeRepo) ListPublishedAnnouncements(_ context.Context, _ time.Time) ([]AnnouncementRow, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]AnnouncementRow(nil), f.announcements...), nil
}

func (f *fakeRepo) GetPublishedPage(_ context.Context, slug string) (*DynamicPageRow, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.pages[slug], nil
}

func (f *fakeRepo) ListPublicImages(_ context.Context, page, pageSize int) ([]GalleryImageRow, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	total := len(f.images)
	start := (page - 1) * pageSize
	if start >= total {
		return nil, total, nil
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	return append([]GalleryImageRow(nil), f.images[start:end]...), total, nil
}

func (f *fakeRepo) GetPublicImage(_ context.Context, imageID string) (*GalleryImageRow, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.images {
		if f.images[i].ID == imageID {
			cp := f.images[i]
			return &cp, nil
		}
	}
	return nil, nil
}

type memKV struct {
	mu   sync.Mutex
	data map[string]string
}

func (m *memKV) Get(_ context.Context, key string) (string, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.data[key]
	return v, ok, nil
}

func (m *memKV) Set(_ context.Context, key, value string, _ time.Duration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.data == nil {
		m.data = make(map[string]string)
	}
	m.data[key] = value
	return nil
}

func strPtr(s string) *string { return &s }
func intPtr(i int) *int       { return &i }

func TestPublicConfigAndCache(t *testing.T) {
	now := time.Date(2026, 12, 31, 0, 0, 0, 0, time.UTC)
	repo := &fakeRepo{
		settings: map[string]SettingRow{
			"public_config": {
				Key:       "public_config",
				IsPublic:  true,
				ValueJSON: map[string]any{"site_name": "啫喱福瑞圈"},
			},
			// schedule_config is non-public in DB but still exposed in /public-config (matching Python).
			"schedule_config": {
				Key:       "schedule_config",
				IsPublic:  false,
				ValueJSON: map[string]any{"file_import_enabled": false},
			},
			"oauth_config": {
				Key:      "oauth_config",
				IsPublic: true,
				ValueJSON: map[string]any{
					"enabled":       true,
					"vds_enabled":   true,
					"secret_leaked": "must-not-appear",
				},
			},
			"snow_config": {
				Key:       "snow_config",
				IsPublic:  true,
				ValueJSON: map[string]any{"enabled": true, "variant": "invalid-shape", "color": "  "},
			},
		},
	}

	h := &Handler{
		Repo:     repo,
		CacheTTL: 15 * time.Second,
		Cache:    &TTLCache{TTL: 15 * time.Second, Now: func() time.Time { return now }},
		Now:      func() time.Time { return now },
	}

	// Call twice -> only 1 DB fetch
	for i := 0; i < 2; i++ {
		rec := httptest.NewRecorder()
		h.PublicConfig(rec, httptest.NewRequest(http.MethodGet, "/api/v1/site/public-config", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			Success bool           `json:"success"`
			Data    map[string]any `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if body.Data["site_name"] != "啫喱福瑞圈" {
			t.Fatalf("expected overridden site_name, got %v", body.Data["site_name"])
		}
		sched := body.Data["schedule_config"].(map[string]any)
		if sched["file_import_enabled"] != false || sched["group_join_enabled"] != true {
			t.Fatalf("unexpected schedule_config: %+v", sched)
		}
		oauth := body.Data["oauth_config"].(map[string]any)
		if _, leaked := oauth["secret_leaked"]; leaked {
			t.Fatalf("oauth_config must strip extra fields")
		}
		if oauth["vds_enabled"] != true || oauth["qq_enabled"] != false {
			t.Fatalf("unexpected oauth_config: %+v", oauth)
		}
		snow := body.Data["snow_config"].(map[string]any)
		if snow["variant"] != "snowflake" || snow["color"] != "#6FC7B1" || snow["enabled"] != true {
			t.Fatalf("snow_config sanitization mismatch: %+v", snow)
		}
	}
	if repo.settingsHits.Load() != 1 {
		t.Fatalf("expected cached public-config to hit DB once, got %d", repo.settingsHits.Load())
	}
}

func TestClubStatsRedisParity(t *testing.T) {
	kv := &memKV{}
	repo := &fakeRepo{stats: ClubStats{Members: 42, Events: 7, Images: 128}}
	h := &Handler{
		Repo:     repo,
		RedisKV:  kv,
		CacheTTL: 15 * time.Second,
		Cache:    &TTLCache{TTL: 15 * time.Second},
	}

	rec := httptest.NewRecorder()
	h.ClubStats(rec, httptest.NewRequest(http.MethodGet, "/api/v1/club/stats", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Cache-Control") != "public, max-age=60, stale-while-revalidate=120" {
		t.Fatalf("missing Cache-Control header: %q", rec.Header().Get("Cache-Control"))
	}
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected ETag header on club stats")
	}
	req304 := httptest.NewRequest(http.MethodGet, "/api/v1/club/stats", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	h.ClubStats(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Fatalf("expected 304 Not Modified for matching ETag, got %d len=%d", rec304.Code, rec304.Body.Len())
	}
	if kv.data[clubStatsRedisKey] == "" {
		t.Fatalf("expected Redis club:stats:v1 to be populated")
	}

	// Second handler with empty in-memory cache reads from shared Redis without hitting PG!
	h2 := &Handler{
		Repo:     repo,
		RedisKV:  kv,
		CacheTTL: 15 * time.Second,
		Cache:    &TTLCache{TTL: 15 * time.Second},
	}
	rec2 := httptest.NewRecorder()
	h2.ClubStats(rec2, httptest.NewRequest(http.MethodGet, "/api/v1/club/stats", nil))
	if rec2.Code != http.StatusOK || repo.statsHits.Load() != 1 {
		t.Fatalf("expected Redis cache hit without PG query, code=%d pgHits=%d", rec2.Code, repo.statsHits.Load())
	}
}

func TestPublishedPageTimeWindowAndGalleryImages(t *testing.T) {
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	future := now.Add(time.Hour)
	past := now.Add(-time.Hour)

	cosClient := cos.NewClient("id", "key", "ap-shanghai", "my-bucket", "")
	cosClient.PublicBase = "https://img.furzl.cn"

	repo := &fakeRepo{
		pages: map[string]*DynamicPageRow{
			"live": {
				ID:         "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
				Slug:       "live",
				Title:      "迎新活动",
				Status:     "published",
				SchemaJSON: json.RawMessage(`{"blocks":[]}`),
				StartsAt:   &past,
				EndsAt:     &future,
			},
			"scheduled": {
				ID:         "aaaaaaaa-bbbb-cccc-dddd-ffffffffffff",
				Slug:       "scheduled",
				Title:      "未开始",
				Status:     "published",
				SchemaJSON: json.RawMessage(`{"blocks":[]}`),
				StartsAt:   &future,
			},
		},
		images: []GalleryImageRow{
			{
				ID:                  "11111111-2222-3333-4444-555555555555",
				OriginalName:        strPtr("Zm9vLmpwZw=="),
				Tags:                strPtr("毛毛,校园,"),
				Description:         strPtr("秋日合影"),
				ModerationStatus:    "approved",
				IsPublic:            true,
				Width:               intPtr(1600),
				Height:              intPtr(900),
				CreatedAt:           &now,
				HasStored:           true,
				Provider:            strPtr("cos"),
				Bucket:              strPtr("my-bucket"),
				ObjectKey:           strPtr("public/gallery/original/2026/12/token123"),
				ProcessingStatus:    strPtr("ready"),
				UploaderDisplayName: strPtr("瑞卡"),
				UploaderAvatarURL:   strPtr("public/avatars/u1/av1"),
			},
			{
				ID:               "22222222-3333-4444-5555-666666666666",
				Description:      nil,
				ModerationStatus: "approved",
				IsPublic:         true,
				HasStored:        true,
				Provider:         strPtr("external"),
				Bucket:           strPtr("external"),
				ObjectKey:        strPtr("https://cdn.other.test/pic.webp"),
				ProcessingStatus: strPtr("ready"),
			},
		},
	}

	h := &Handler{
		Repo:         repo,
		COS:          cosClient,
		DisplayMaxPx: 2000,
		ThumbMaxPx:   800,
		CacheTTL:     15 * time.Second,
		Cache:        &TTLCache{TTL: 15 * time.Second, Now: func() time.Time { return now }},
		Now:          func() time.Time { return now },
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/pages/{slug}", h.PublishedPage)
	mux.HandleFunc("GET /api/v1/images/{$}", h.ListImages)
	mux.HandleFunc("GET /api/v1/images", h.ListImages)
	mux.HandleFunc("GET /api/v1/images/{image_id}", h.GetImage)

	// Live page -> 200; future-scheduled page -> 404; reserved admin slug -> 404
	recLive := httptest.NewRecorder()
	mux.ServeHTTP(recLive, httptest.NewRequest(http.MethodGet, "/api/v1/pages/live", nil))
	if recLive.Code != http.StatusOK {
		t.Fatalf("expected 200 for live page, got %d", recLive.Code)
	}
	recSched := httptest.NewRecorder()
	mux.ServeHTTP(recSched, httptest.NewRequest(http.MethodGet, "/api/v1/pages/scheduled", nil))
	if recSched.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for future page, got %d", recSched.Code)
	}
	recAdmin := httptest.NewRecorder()
	mux.ServeHTTP(recAdmin, httptest.NewRequest(http.MethodGet, "/api/v1/pages/admin", nil))
	if recAdmin.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for admin slug, got %d", recAdmin.Code)
	}

	// List images -> checks derived URLs, external URL, avatar URL, fallback title & photographer
	recList := httptest.NewRecorder()
	mux.ServeHTTP(recList, httptest.NewRequest(http.MethodGet, "/api/v1/images/?page=1&page_size=20", nil))
	if recList.Code != http.StatusOK {
		t.Fatalf("expected 200 for list images, got %d: %s", recList.Code, recList.Body.String())
	}
	var listResp struct {
		Success bool `json:"success"`
		Data    struct {
			Items      []map[string]any `json:"items"`
			Pagination map[string]int   `json:"pagination"`
		} `json:"data"`
	}
	if err := json.Unmarshal(recList.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("unmarshal list: %v", err)
	}
	if len(listResp.Data.Items) != 2 || listResp.Data.Pagination["total"] != 2 {
		t.Fatalf("unexpected list response: %+v", listResp)
	}
	first := listResp.Data.Items[0]
	if first["display_url"] != "https://img.furzl.cn/public/gallery/derived/2026/12/token123/display_2000.webp" {
		t.Fatalf("unexpected display_url: %v", first["display_url"])
	}
	if first["thumb_url"] != "https://img.furzl.cn/public/gallery/derived/2026/12/token123/thumb_800.webp" {
		t.Fatalf("unexpected thumb_url: %v", first["thumb_url"])
	}
	if first["photographer_avatar"] != "https://img.furzl.cn/public/avatars/u1/av1" {
		t.Fatalf("unexpected avatar url: %v", first["photographer_avatar"])
	}
	second := listResp.Data.Items[1]
	if second["title"] != "未命名" || second["photographer"] != "未知" || second["url"] != "https://cdn.other.test/pic.webp" {
		t.Fatalf("unexpected external item: %+v", second)
	}

	// Invalid UUID -> 400 INVALID_ID
	recBad := httptest.NewRecorder()
	mux.ServeHTTP(recBad, httptest.NewRequest(http.MethodGet, "/api/v1/images/not-a-uuid", nil))
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid UUID, got %d", recBad.Code)
	}

	// Single image lookup -> 200
	recOne := httptest.NewRecorder()
	mux.ServeHTTP(recOne, httptest.NewRequest(http.MethodGet, "/api/v1/images/11111111-2222-3333-4444-555555555555", nil))
	if recOne.Code != http.StatusOK {
		t.Fatalf("expected 200 for get image, got %d", recOne.Code)
	}
}
