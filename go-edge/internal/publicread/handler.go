package publicread

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
	"github.com/FurZL/ZL-Web/go-edge/internal/ratelimit"
)

const (
	clubStatsRedisKey = "club:stats:v1"
	clubStatsRedisTTL = 60 * time.Second
	defaultCacheTTL   = 15 * time.Second
	externalProvider  = "external"
)

var (
	uuidRe     = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	pageSlugRe = regexp.MustCompile(`^[a-z0-9\-]{1,128}$`)
)

// Handler serves public read-only hotspot endpoints with bounded short-TTL
// caching and identical response contracts to the Python FastAPI backend.
type Handler struct {
	Repo          Repository
	RedisKV       KVStore
	Limiter       *ratelimit.Limiter
	COS           *cos.Client
	DisplayMaxPx  int
	ThumbMaxPx    int
	CacheTTL      time.Duration
	Cache         *TTLCache
	Now           func() time.Time
}

func (h *Handler) now() time.Time {
	if h.Now != nil {
		return h.Now().UTC()
	}
	return time.Now().UTC()
}

func (h *Handler) cacheTTL() time.Duration {
	if h.CacheTTL > 0 {
		return h.CacheTTL
	}
	return defaultCacheTTL
}

func (h *Handler) displayMaxPx() int {
	if h.DisplayMaxPx > 0 {
		return h.DisplayMaxPx
	}
	return 2000
}

func (h *Handler) thumbMaxPx() int {
	if h.ThumbMaxPx > 0 {
		return h.ThumbMaxPx
	}
	return 800
}

func (h *Handler) publicURL(bucket, key string) string {
	if h.COS != nil {
		return h.COS.PublicURL(bucket, key)
	}
	return key
}

// PublicConfig handles GET /api/v1/site/public-config.
func (h *Handler) PublicConfig(w http.ResponseWriter, r *http.Request) {
	val, err := h.Cache.GetOrLoad(r.Context(), "site:public-config", h.cacheTTL(), nil, func(ctx context.Context) (any, error) {
		qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		rows, err := h.Repo.GetSiteSettings(qCtx, []string{
			"public_config",
			"registration_config",
			"schedule_config",
			"oauth_config",
			"snow_config",
		})
		cancel()
		if err != nil {
			return nil, err
		}

		cfg := mergePublicMap(defaultPublicConfig(), rows, "public_config", true)
		reg := mergePublicMap(defaultRegistrationConfig(), rows, "registration_config", true)
		sched := buildScheduleConfig(rows["schedule_config"])
		oauthRaw := mergePublicMap(defaultOAuthConfig(), rows, "oauth_config", true)
		snowRaw := mergePublicMap(defaultSnowConfig(), rows, "snow_config", true)

		cfg["registration_config"] = reg
		cfg["schedule_config"] = sched
		cfg["oauth_config"] = map[string]any{
			"enabled":     asBool(oauthRaw["enabled"], false),
			"qq_enabled":  asBool(oauthRaw["qq_enabled"], false),
			"vds_enabled": asBool(oauthRaw["vds_enabled"], false),
		}
		cfg["snow_config"] = sanitizeSnowConfig(snowRaw)
		return cfg, nil
	})
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取站点配置失败")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=30, stale-while-revalidate=60", val)
}

// Footer handles GET /api/v1/site/footer.
func (h *Handler) Footer(w http.ResponseWriter, r *http.Request) {
	val, err := h.Cache.GetOrLoad(r.Context(), "site:footer", h.cacheTTL(), nil, func(ctx context.Context) (any, error) {
		qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		rows, err := h.Repo.GetSiteSettings(qCtx, []string{"footer"})
		cancel()
		if err != nil {
			return nil, err
		}
		return mergePublicMap(defaultFooter(), rows, "footer", true), nil
	})
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取页脚配置失败")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=30, stale-while-revalidate=60", val)
}

// Legal handles GET /api/v1/site/legal.
func (h *Handler) Legal(w http.ResponseWriter, r *http.Request) {
	val, err := h.Cache.GetOrLoad(r.Context(), "site:legal", h.cacheTTL(), nil, func(ctx context.Context) (any, error) {
		qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		rows, err := h.Repo.GetSiteSettings(qCtx, []string{"legal"})
		cancel()
		if err != nil {
			return nil, err
		}
		return mergePublicMap(defaultLegal(), rows, "legal", true), nil
	})
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取法律配置失败")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=30, stale-while-revalidate=60", val)
}

// ClubIntro handles GET /api/v1/club/intro.
func (h *Handler) ClubIntro(w http.ResponseWriter, r *http.Request) {
	if !h.checkPublicRateLimit(w, r, "club_public", 60, 60) {
		return
	}

	val, err := h.Cache.GetOrLoad(r.Context(), "club:intro", h.cacheTTL(), nil, func(ctx context.Context) (any, error) {
		qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		rows, err := h.Repo.GetSiteSettings(qCtx, []string{"club_intro"})
		cancel()
		if err != nil {
			return nil, err
		}
		return mergePublicMap(defaultClubIntro(), rows, "club_intro", true), nil
	})
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取社团简介失败")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=60, stale-while-revalidate=120", val)
}

// ClubStats handles GET /api/v1/club/stats.
func (h *Handler) ClubStats(w http.ResponseWriter, r *http.Request) {
	if !h.checkPublicRateLimit(w, r, "club_public", 60, 60) {
		return
	}

	val, err := h.Cache.GetOrLoad(r.Context(), "club:stats", h.cacheTTL(), nil, func(ctx context.Context) (any, error) {
		// Check shared Redis key club:stats:v1 first (parity with backend/app/api/v1/endpoints/club.py).
		if h.RedisKV != nil {
			rCtx, cancel := context.WithTimeout(ctx, time.Second)
			raw, hit, err := h.RedisKV.Get(rCtx, clubStatsRedisKey)
			cancel()
			if err == nil && hit && raw != "" {
				var cached ClubStats
				if json.Unmarshal([]byte(raw), &cached) == nil {
					return cached, nil
				}
			}
		}

		qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		stats, err := h.Repo.GetClubStatsCounts(qCtx)
		cancel()
		if err != nil {
			return nil, err
		}

		if h.RedisKV != nil {
			if encoded, err := json.Marshal(stats); err == nil {
				wCtx, cancel := context.WithTimeout(ctx, time.Second)
				_ = h.RedisKV.Set(wCtx, clubStatsRedisKey, string(encoded), clubStatsRedisTTL)
				cancel()
			}
		}
		return stats, nil
	})
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取社团统计失败")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=60, stale-while-revalidate=120", val)
}

// PublishedAnnouncements handles GET /api/v1/announcements/published.
func (h *Handler) PublishedAnnouncements(w http.ResponseWriter, r *http.Request) {
	val, err := h.Cache.GetOrLoad(r.Context(), "announcements:published", h.cacheTTL(), nil, func(ctx context.Context) (any, error) {
		qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		rows, err := h.Repo.ListPublishedAnnouncements(qCtx, h.now())
		cancel()
		if err != nil {
			return nil, err
		}
		items := make([]map[string]any, 0, len(rows))
		for _, a := range rows {
			items = append(items, map[string]any{
				"id":           a.ID,
				"title":        a.Title,
				"content":      a.Content,
				"status":       a.Status,
				"is_pinned":    a.IsPinned,
				"published_at": formatTimePtr(a.PublishedAt),
				"expires_at":   formatTimePtr(a.ExpiresAt),
				"created_at":   formatTimePtr(a.CreatedAt),
				"updated_at":   formatTimePtr(a.UpdatedAt),
			})
		}
		return map[string]any{"items": items}, nil
	})
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取公告列表失败")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=30, stale-while-revalidate=60", val)
}

// PublishedPage handles GET /api/v1/pages/{slug}.
func (h *Handler) PublishedPage(w http.ResponseWriter, r *http.Request) {
	slug := r.PathValue("slug")
	if !pageSlugRe.MatchString(slug) || slug == "admin" {
		httpx.WriteDetailError(w, http.StatusNotFound, "NOT_FOUND", "页面不存在")
		return
	}

	val, err := h.Cache.GetOrLoad(
		r.Context(),
		"page:"+slug,
		h.cacheTTL(),
		func(v any) bool { return v != nil }, // Do not cache arbitrary 404 slugs
		func(ctx context.Context) (any, error) {
			qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			row, err := h.Repo.GetPublishedPage(qCtx, slug)
			cancel()
			if err != nil {
				return nil, err
			}
			if row == nil {
				return nil, nil
			}
			return row, nil
		},
	)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取页面失败")
		return
	}
	row, _ := val.(*DynamicPageRow)
	if row == nil {
		httpx.WriteDetailError(w, http.StatusNotFound, "NOT_FOUND", "页面不存在")
		return
	}

	// Always enforce active schedule window against current clock even on cache hit.
	now := h.now()
	if row.StartsAt != nil && now.Before(row.StartsAt.UTC()) {
		httpx.WriteDetailError(w, http.StatusNotFound, "NOT_FOUND", "页面不存在")
		return
	}
	if row.EndsAt != nil && now.After(row.EndsAt.UTC()) {
		httpx.WriteDetailError(w, http.StatusNotFound, "NOT_FOUND", "页面不存在")
		return
	}

	httpx.WriteCachedOK(w, r, "public, max-age=30, stale-while-revalidate=60", map[string]any{
		"id":              row.ID,
		"slug":            row.Slug,
		"title":           row.Title,
		"status":          row.Status,
		"schema_json":     row.SchemaJSON,
		"starts_at":       formatTimePtr(row.StartsAt),
		"ends_at":         formatTimePtr(row.EndsAt),
		"seo_title":       row.SEOTitle,
		"seo_description": row.SEODescription,
		"published_at":    formatTimePtr(row.PublishedAt),
		"created_at":      formatTimePtr(row.CreatedAt),
		"updated_at":      formatTimePtr(row.UpdatedAt),
	})
}

// ListImages handles GET /api/v1/images/ (and /api/v1/images).
func (h *Handler) ListImages(w http.ResponseWriter, r *http.Request) {
	page := 1
	if raw := r.URL.Query().Get("page"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 {
			httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "page 参数必须为正整数")
			return
		}
		page = parsed
	}
	pageSize := 20
	if raw := r.URL.Query().Get("page_size"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 50 {
			httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "page_size 参数必须在 1 到 50 之间")
			return
		}
		pageSize = parsed
	}

	cacheKey := fmt.Sprintf("gallery:list:%d:%d", page, pageSize)
	shouldCache := func(any) bool { return page <= 5 }

	val, err := h.Cache.GetOrLoad(r.Context(), cacheKey, h.cacheTTL(), shouldCache, func(ctx context.Context) (any, error) {
		qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		rows, total, err := h.Repo.ListPublicImages(qCtx, page, pageSize)
		cancel()
		if err != nil {
			return nil, err
		}
		items := make([]map[string]any, 0, len(rows))
		for _, row := range rows {
			items = append(items, h.imageToMap(row))
		}
		return map[string]any{
			"items": items,
			"pagination": map[string]int{
				"page":      page,
				"page_size": pageSize,
				"total":     total,
			},
		}, nil
	})
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取公开图片列表失败")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=30, stale-while-revalidate=60", val)
}

// GetImage handles GET /api/v1/images/{image_id}.
func (h *Handler) GetImage(w http.ResponseWriter, r *http.Request) {
	imageID := r.PathValue("image_id")
	if !uuidRe.MatchString(imageID) {
		httpx.WriteDetailError(w, http.StatusBadRequest, "INVALID_ID", "无效的图片 ID")
		return
	}
	canonicalID := strings.ToLower(imageID)

	val, err := h.Cache.GetOrLoad(
		r.Context(),
		"gallery:item:"+canonicalID,
		h.cacheTTL(),
		func(v any) bool { return v != nil }, // Do not cache arbitrary 404 UUIDs
		func(ctx context.Context) (any, error) {
			qCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			row, err := h.Repo.GetPublicImage(qCtx, canonicalID)
			cancel()
			if err != nil {
				return nil, err
			}
			if row == nil {
				return nil, nil
			}
			return h.imageToMap(*row), nil
		},
	)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取图片详情失败")
		return
	}
	if val == nil {
		httpx.WriteDetailError(w, http.StatusNotFound, "NOT_FOUND", "图片不存在")
		return
	}
	httpx.WriteCachedOK(w, r, "public, max-age=30, stale-while-revalidate=60", val)
}

func (h *Handler) imageToMap(row GalleryImageRow) map[string]any {
	var objectKey any
	var urlVal any
	var displayURL any
	var thumbURL any
	var procStatus any

	if row.HasStored && row.ObjectKey != nil {
		key := *row.ObjectKey
		objectKey = key
		isExternal := row.Provider != nil && *row.Provider == externalProvider
		if row.ProcessingStatus != nil {
			procStatus = *row.ProcessingStatus
		}
		if isExternal {
			urlVal = key
			displayURL = key
			thumbURL = key
		} else {
			bucket := ""
			if row.Bucket != nil {
				bucket = *row.Bucket
			}
			urlVal = h.publicURL(bucket, key)
			if row.ProcessingStatus != nil && *row.ProcessingStatus == "ready" && key != "" {
				if dk, err := cos.DeriveDisplayKey(key, h.displayMaxPx()); err == nil {
					displayURL = h.publicURL(bucket, dk)
				}
				if tk, err := cos.DeriveThumbKey(key, h.thumbMaxPx()); err == nil {
					thumbURL = h.publicURL(bucket, tk)
				}
			}
		}
	}

	title := "未命名"
	if row.Description != nil && *row.Description != "" {
		title = *row.Description
	}
	tags := make([]string, 0)
	if row.Tags != nil && *row.Tags != "" {
		for _, part := range strings.Split(*row.Tags, ",") {
			if part != "" {
				tags = append(tags, part)
			}
		}
	}

	photographer := "未知"
	if row.UploaderDisplayName != nil && *row.UploaderDisplayName != "" {
		photographer = *row.UploaderDisplayName
	}

	var photographerAvatar any
	if row.UploaderAvatarURL != nil && *row.UploaderAvatarURL != "" {
		av := *row.UploaderAvatarURL
		if strings.HasPrefix(av, "public/avatars/") {
			photographerAvatar = h.publicURL("", av)
		} else {
			photographerAvatar = av
		}
	}

	return map[string]any{
		"id":                  row.ID,
		"url":                 urlVal,
		"display_url":         displayURL,
		"thumb_url":           thumbURL,
		"object_key":          objectKey,
		"original_name":       row.OriginalName,
		"title":               title,
		"description":         row.Description,
		"tags":                tags,
		"photographer":        photographer,
		"photographer_avatar": photographerAvatar,
		"moderation_status":   row.ModerationStatus,
		"is_public":           row.IsPublic,
		"width":               row.Width,
		"height":              row.Height,
		"uploaded_at":         formatTimePtr(row.CreatedAt),
		"processing_status":   procStatus,
	}
}

func (h *Handler) checkPublicRateLimit(w http.ResponseWriter, r *http.Request, scope string, limit, windowSec int) bool {
	if h.Limiter == nil {
		return true
	}
	allowed, retryAfter := h.Limiter.Allow(r.Context(), scope, httpx.ClientIP(r), limit, windowSec)
	if !allowed {
		w.Header().Set("Retry-After", retryAfter)
		httpx.WriteDetailError(w, http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后再试")
		return false
	}
	return true
}

func formatTimePtr(t *time.Time) any {
	if t == nil {
		return nil
	}
	return t.UTC().Format("2006-01-02T15:04:05.999999+00:00")
}

// ---------- Default SiteSetting values (mirroring backend/app/services/site_setting.py) ----------

func defaultPublicConfig() map[string]any {
	return map[string]any{
		"site_name":     "啫喱小站",
		"site_subtitle": "温暖、可爱、有社群感的同好之家",
		"logo_url":      nil,
		"favicon_url":   nil,
		"icp_number":    nil,
		"police_number": nil,
	}
}

func defaultFooter() map[string]any {
	return map[string]any{
		"links": []map[string]string{
			{"label": "用户协议", "href": "/legal/terms"},
			{"label": "隐私政策", "href": "/legal/privacy"},
			{"label": "版权声明", "href": "/legal/copyright"},
			{"label": "联系我们", "href": "/legal/contact"},
		},
		"icp_number":      nil,
		"police_number":   nil,
		"copyright_owner": "啫喱小站",
	}
}

func defaultLegal() map[string]any {
	return map[string]any{
		"terms_url":        "/legal/terms",
		"privacy_url":      "/legal/privacy",
		"copyright_notice": "本站图片与文字内容由对应作者授权展示，转载请联系站点运营团队并注明来源。",
		"contact_email":    "contact@furzl.cn",
	}
}

func defaultClubIntro() map[string]any {
	return map[string]any{
		"title":   "关于我们",
		"content": "",
	}
}

func defaultRegistrationConfig() map[string]any {
	return map[string]any{
		"registration_enabled":       true,
		"require_email_verification": true,
		"require_phone_verification": true,
	}
}

func defaultOAuthConfig() map[string]any {
	return map[string]any{
		"enabled":     false,
		"qq_enabled":  false,
		"vds_enabled": false,
	}
}

func defaultSnowConfig() map[string]any {
	return map[string]any{
		"enabled":    false,
		"accumulate": false,
		"variant":    "snowflake",
		"color":      "#6FC7B1",
	}
}

func mergePublicMap(defaults map[string]any, rows map[string]SettingRow, key string, requirePublic bool) map[string]any {
	row, ok := rows[key]
	if !ok || (requirePublic && !row.IsPublic) {
		return defaults
	}
	for k, v := range row.ValueJSON {
		defaults[k] = v
	}
	return defaults
}

func buildScheduleConfig(row SettingRow) map[string]bool {
	out := map[string]bool{
		"file_import_enabled":  true,
		"group_join_enabled":   true,
		"public_share_enabled": true,
		"fixed_invite_enabled": true,
	}
	for k := range out {
		if raw, ok := row.ValueJSON[k]; ok {
			if b, ok := raw.(bool); ok {
				out[k] = b
			}
		}
	}
	return out
}

func sanitizeSnowConfig(merged map[string]any) map[string]any {
	variant := "snowflake"
	if v, ok := merged["variant"].(string); ok && (v == "snowflake" || v == "square" || v == "round") {
		variant = v
	}
	color := "#6FC7B1"
	if c, ok := merged["color"].(string); ok && strings.TrimSpace(c) != "" {
		color = strings.TrimSpace(c)
	}
	return map[string]any{
		"enabled":    asBool(merged["enabled"], false),
		"accumulate": asBool(merged["accumulate"], false),
		"variant":    variant,
		"color":      color,
	}
}

func asBool(v any, fallback bool) bool {
	if v == nil {
		return fallback
	}
	if b, ok := v.(bool); ok {
		return b
	}
	if f, ok := v.(float64); ok {
		return f != 0
	}
	if s, ok := v.(string); ok {
		return s != ""
	}
	return fallback
}
