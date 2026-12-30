package publicread

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

// SettingRow represents a row in site_settings.
type SettingRow struct {
	Key       string
	ValueJSON map[string]any
	IsPublic  bool
}

// ClubStats mirrors backend/app/api/v1/endpoints/club.py:ClubStatsOut.
type ClubStats struct {
	Members int `json:"members"`
	Events  int `json:"events"`
	Images  int `json:"images"`
}

// AnnouncementRow mirrors backend/app/models/content.py:Announcement.
type AnnouncementRow struct {
	ID          string
	Title       string
	Content     string
	Status      string
	IsPinned    bool
	PublishedAt *time.Time
	ExpiresAt   *time.Time
	CreatedAt   *time.Time
	UpdatedAt   *time.Time
}

// DynamicPageRow mirrors backend/app/models/content.py:DynamicPage.
type DynamicPageRow struct {
	ID             string
	Slug           string
	Title          string
	Status         string
	SchemaJSON     json.RawMessage
	StartsAt       *time.Time
	EndsAt         *time.Time
	SEOTitle       *string
	SEODescription *string
	PublishedAt    *time.Time
	CreatedAt      *time.Time
	UpdatedAt      *time.Time
}

// GalleryImageRow joins images + stored_objects + users in a single SQL query.
type GalleryImageRow struct {
	ID               string
	OriginalName     *string
	Tags             *string
	Description      *string
	ModerationStatus string
	IsPublic         bool
	Width            *int
	Height           *int
	CreatedAt        *time.Time

	HasStored        bool
	Provider         *string
	Bucket           *string
	ObjectKey        *string
	ProcessingStatus *string

	UploaderDisplayName *string
	UploaderAvatarURL   *string
}

// Repository abstracts PostgreSQL reads for unit testing.
type Repository interface {
	GetSiteSettings(ctx context.Context, keys []string) (map[string]SettingRow, error)
	GetClubStatsCounts(ctx context.Context) (ClubStats, error)
	ListPublishedAnnouncements(ctx context.Context, now time.Time) ([]AnnouncementRow, error)
	GetPublishedPage(ctx context.Context, slug string) (*DynamicPageRow, error)
	ListPublicImages(ctx context.Context, page, pageSize int) ([]GalleryImageRow, int, error)
	GetPublicImage(ctx context.Context, imageID string) (*GalleryImageRow, error)
}

// KVStore abstracts Redis get/set for shared club stats caching.
type KVStore interface {
	Get(ctx context.Context, key string) (string, bool, error)
	Set(ctx context.Context, key, value string, ttl time.Duration) error
}

// RedisKV wraps a go-redis client as KVStore.
type RedisKV struct {
	Client *redis.Client
}

func (r *RedisKV) Get(ctx context.Context, key string) (string, bool, error) {
	if r == nil || r.Client == nil {
		return "", false, nil
	}
	val, err := r.Client.Get(ctx, key).Result()
	if errors.Is(err, redis.Nil) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return val, true, nil
}

func (r *RedisKV) Set(ctx context.Context, key, value string, ttl time.Duration) error {
	if r == nil || r.Client == nil {
		return nil
	}
	return r.Client.Set(ctx, key, value, ttl).Err()
}

// PGStore executes read-only public hotspot queries against PostgreSQL.
type PGStore struct {
	Pool *pgxpool.Pool
}

func (s *PGStore) GetSiteSettings(ctx context.Context, keys []string) (map[string]SettingRow, error) {
	rows, err := s.Pool.Query(
		ctx,
		`SELECT key, value_json, is_public FROM site_settings WHERE key = ANY($1)`,
		keys,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]SettingRow, len(keys))
	for rows.Next() {
		var key string
		var raw []byte
		var isPublic bool
		if err := rows.Scan(&key, &raw, &isPublic); err != nil {
			return nil, err
		}
		val := make(map[string]any)
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &val)
		}
		out[key] = SettingRow{Key: key, ValueJSON: val, IsPublic: isPublic}
	}
	return out, rows.Err()
}

func (s *PGStore) GetClubStatsCounts(ctx context.Context) (ClubStats, error) {
	var stats ClubStats
	err := s.Pool.QueryRow(
		ctx,
		`SELECT
			(SELECT count(*) FROM users WHERE status = 'active'),
			(SELECT count(*) FROM events WHERE status = 'published'),
			(SELECT count(*) FROM images WHERE is_public = true AND moderation_status = 'approved')`,
	).Scan(&stats.Members, &stats.Events, &stats.Images)
	return stats, err
}

func (s *PGStore) ListPublishedAnnouncements(ctx context.Context, now time.Time) ([]AnnouncementRow, error) {
	rows, err := s.Pool.Query(
		ctx,
		`SELECT id::text, title, content, status, is_pinned, published_at, expires_at, created_at, updated_at
		 FROM announcements
		 WHERE status = 'published' AND (expires_at IS NULL OR expires_at > $1)
		 ORDER BY is_pinned DESC, published_at DESC`,
		now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []AnnouncementRow
	for rows.Next() {
		var r AnnouncementRow
		if err := rows.Scan(
			&r.ID, &r.Title, &r.Content, &r.Status, &r.IsPinned,
			&r.PublishedAt, &r.ExpiresAt, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *PGStore) GetPublishedPage(ctx context.Context, slug string) (*DynamicPageRow, error) {
	var r DynamicPageRow
	var schemaBytes []byte
	err := s.Pool.QueryRow(
		ctx,
		`SELECT id::text, slug, title, status, schema_json, starts_at, ends_at,
		        seo_title, seo_description, published_at, created_at, updated_at
		 FROM dynamic_pages
		 WHERE slug = $1 AND status = 'published'
		 LIMIT 1`,
		slug,
	).Scan(
		&r.ID, &r.Slug, &r.Title, &r.Status, &schemaBytes, &r.StartsAt, &r.EndsAt,
		&r.SEOTitle, &r.SEODescription, &r.PublishedAt, &r.CreatedAt, &r.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if len(schemaBytes) == 0 {
		r.SchemaJSON = json.RawMessage("{}")
	} else {
		r.SchemaJSON = append(json.RawMessage(nil), schemaBytes...)
	}
	return &r, nil
}

func (s *PGStore) ListPublicImages(ctx context.Context, page, pageSize int) ([]GalleryImageRow, int, error) {
	offset := (page - 1) * pageSize
	rows, err := s.Pool.Query(
		ctx,
		`SELECT
			i.id::text, i.original_name, i.tags, i.description,
			i.moderation_status, i.is_public, i.width, i.height, i.created_at,
			so.id IS NOT NULL, so.provider, so.bucket, so.object_key, so.processing_status,
			u.display_name, u.avatar_url
		 FROM images i
		 LEFT JOIN stored_objects so ON so.id = i.stored_object_id
		 LEFT JOIN users u ON u.id = i.uploader_id
		 WHERE i.is_public = true AND i.moderation_status = 'approved'
		 ORDER BY i.created_at DESC
		 OFFSET $1 LIMIT $2`,
		offset, pageSize,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	var items []GalleryImageRow
	for rows.Next() {
		var r GalleryImageRow
		if err := rows.Scan(
			&r.ID, &r.OriginalName, &r.Tags, &r.Description,
			&r.ModerationStatus, &r.IsPublic, &r.Width, &r.Height, &r.CreatedAt,
			&r.HasStored, &r.Provider, &r.Bucket, &r.ObjectKey, &r.ProcessingStatus,
			&r.UploaderDisplayName, &r.UploaderAvatarURL,
		); err != nil {
			return nil, 0, err
		}
		items = append(items, r)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	var total int
	if err := s.Pool.QueryRow(
		ctx,
		`SELECT count(*) FROM images WHERE is_public = true AND moderation_status = 'approved'`,
	).Scan(&total); err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func (s *PGStore) GetPublicImage(ctx context.Context, imageID string) (*GalleryImageRow, error) {
	var r GalleryImageRow
	err := s.Pool.QueryRow(
		ctx,
		`SELECT
			i.id::text, i.original_name, i.tags, i.description,
			i.moderation_status, i.is_public, i.width, i.height, i.created_at,
			so.id IS NOT NULL, so.provider, so.bucket, so.object_key, so.processing_status,
			u.display_name, u.avatar_url
		 FROM images i
		 LEFT JOIN stored_objects so ON so.id = i.stored_object_id
		 LEFT JOIN users u ON u.id = i.uploader_id
		 WHERE i.id = $1::uuid AND i.is_public = true AND i.moderation_status = 'approved'`,
		imageID,
	).Scan(
		&r.ID, &r.OriginalName, &r.Tags, &r.Description,
		&r.ModerationStatus, &r.IsPublic, &r.Width, &r.Height, &r.CreatedAt,
		&r.HasStored, &r.Provider, &r.Bucket, &r.ObjectKey, &r.ProcessingStatus,
		&r.UploaderDisplayName, &r.UploaderAvatarURL,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}
