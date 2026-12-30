package media

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrRecordNotFound indicates no matching profile_image/user/stored_object row.
var ErrRecordNotFound = errors.New("media record not found")

// Record contains the fields required to authorize and locate a private profile image.
type Record struct {
	OwnerID          string
	IsDisplayable    bool
	UserStatus       string
	UserIsActive     bool
	Bucket           string
	ObjectKey        string
	Visibility       string
	MimeType         *string
	SizeBytes        *int64
	ProcessingStatus string
	DeletedAt        *time.Time
	HasLayout        bool
	LayoutIsPublic   bool
	PublishedBlocks  []byte
	LayoutTheme      []byte
}

// Repository loads authorization metadata for a profile image.
type Repository interface {
	FindMediaRecord(ctx context.Context, imageID string) (*Record, error)
}

// PGStore queries PostgreSQL via a single JOIN to minimize DB round-trips.
type PGStore struct {
	Pool *pgxpool.Pool
}

const mediaLookupSQL = `
SELECT
	pi.owner_id::text,
	pi.is_displayable,
	u.status,
	u.is_active,
	so.bucket,
	so.object_key,
	so.visibility,
	so.mime_type,
	so.size_bytes,
	so.processing_status,
	so.deleted_at,
	(pl.user_id IS NOT NULL) AS has_layout,
	COALESCE(pl.is_public, false) AS layout_is_public,
	pl.published_blocks,
	pl.theme
FROM profile_images pi
JOIN users u ON u.id = pi.owner_id
JOIN stored_objects so ON so.id = pi.stored_object_id
LEFT JOIN profile_layouts pl ON pl.user_id = pi.owner_id
WHERE pi.id = $1::uuid
`

// FindMediaRecord executes the single-roundtrip lookup for profile_image authorization.
func (s *PGStore) FindMediaRecord(ctx context.Context, imageID string) (*Record, error) {
	if s == nil || s.Pool == nil {
		return nil, ErrRecordNotFound
	}
	var rec Record
	err := s.Pool.QueryRow(ctx, mediaLookupSQL, imageID).Scan(
		&rec.OwnerID,
		&rec.IsDisplayable,
		&rec.UserStatus,
		&rec.UserIsActive,
		&rec.Bucket,
		&rec.ObjectKey,
		&rec.Visibility,
		&rec.MimeType,
		&rec.SizeBytes,
		&rec.ProcessingStatus,
		&rec.DeletedAt,
		&rec.HasLayout,
		&rec.LayoutIsPublic,
		&rec.PublishedBlocks,
		&rec.LayoutTheme,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrRecordNotFound
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}
