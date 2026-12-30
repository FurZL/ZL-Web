package upload

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// UserInfo holds minimal authenticated member state for RBAC & response formatting.
type UserInfo struct {
	ID          string
	Role        string
	DisplayName string
	AvatarURL   *string
	Status      string
	IsActive    bool
}

// CreateGalleryParams holds validated fields for inserting a public gallery image.
type CreateGalleryParams struct {
	UserID           string
	Provider         string
	Bucket           string
	ObjectKey        string
	Visibility       string
	MimeType         *string
	SizeBytes        int64
	ProcessingStatus string // "ready" or "pending"
	OriginalNameB64  string
	Tags             *string
	Description      *string
	Width            *int
	Height           *int
	ModerationStatus string // "approved" or "pending"
	IsPublic         bool
	EnqueueJob       bool
}

// CreatedGalleryRecord holds the newly persisted gallery image identifiers.
type CreatedGalleryRecord struct {
	ImageID   string
	CreatedAt time.Time
}

// CreateProfileParams holds validated fields for inserting a private profile image.
type CreateProfileParams struct {
	UserID           string
	Provider         string
	Bucket           string
	ObjectKey        string
	MimeType         *string
	SizeBytes        int64
	ProcessingStatus string // "ready" or "pending"
	OriginalNameB64  string
	Description      *string
	Width            *int
	Height           *int
	EnqueueJob       bool
}

// Repository abstracts PostgreSQL operations for unit testing.
type Repository interface {
	GetUser(ctx context.Context, userID string) (*UserInfo, error)
	CreateGalleryImage(ctx context.Context, p CreateGalleryParams) (CreatedGalleryRecord, error)
	CreateProfileImage(ctx context.Context, p CreateProfileParams) (string, error)
}

// PGStore persists upload metadata atomically in PostgreSQL.
type PGStore struct {
	Pool *pgxpool.Pool
	Now  func() time.Time
}

func (s *PGStore) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *PGStore) GetUser(ctx context.Context, userID string) (*UserInfo, error) {
	var u UserInfo
	err := s.Pool.QueryRow(
		ctx,
		`SELECT id::text, role, display_name, avatar_url, status, is_active
		 FROM users
		 WHERE id = $1::uuid`,
		userID,
	).Scan(&u.ID, &u.Role, &u.DisplayName, &u.AvatarURL, &u.Status, &u.IsActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *PGStore) CreateGalleryImage(ctx context.Context, p CreateGalleryParams) (CreatedGalleryRecord, error) {
	storedID, err := newUUIDv4()
	if err != nil {
		return CreatedGalleryRecord{}, err
	}
	imageID, err := newUUIDv4()
	if err != nil {
		return CreatedGalleryRecord{}, err
	}
	now := s.now()

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return CreatedGalleryRecord{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO stored_objects
			(id, provider, bucket, object_key, visibility, mime_type, size_bytes, processing_status, created_by, created_at, updated_at)
		 VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::uuid, $10, $10)`,
		storedID, p.Provider, p.Bucket, p.ObjectKey, p.Visibility, p.MimeType, p.SizeBytes, p.ProcessingStatus, p.UserID, now,
	); err != nil {
		return CreatedGalleryRecord{}, err
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO images
			(id, stored_object_id, original_name, uploader_id, tags, width, height, description, moderation_status, is_public, created_at, updated_at)
		 VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $11)`,
		imageID, storedID, p.OriginalNameB64, p.UserID, p.Tags, p.Width, p.Height, p.Description, p.ModerationStatus, p.IsPublic, now,
	); err != nil {
		return CreatedGalleryRecord{}, err
	}

	if p.EnqueueJob {
		jobID, err := newUUIDv4()
		if err != nil {
			return CreatedGalleryRecord{}, err
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO image_processing_jobs
				(id, kind, image_id, status, attempts, next_attempt_at, created_at, updated_at)
			 VALUES ($1::uuid, 'gallery', $2::uuid, 'pending', 0, $3, $3, $3)`,
			jobID, imageID, now,
		); err != nil {
			return CreatedGalleryRecord{}, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return CreatedGalleryRecord{}, err
	}
	return CreatedGalleryRecord{ImageID: imageID, CreatedAt: now}, nil
}

func (s *PGStore) CreateProfileImage(ctx context.Context, p CreateProfileParams) (string, error) {
	storedID, err := newUUIDv4()
	if err != nil {
		return "", err
	}
	imageID, err := newUUIDv4()
	if err != nil {
		return "", err
	}
	now := s.now()

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO stored_objects
			(id, provider, bucket, object_key, visibility, mime_type, size_bytes, processing_status, created_by, created_at, updated_at)
		 VALUES ($1::uuid, $2, $3, $4, 'private', $5, $6, $7, $8::uuid, $9, $9)`,
		storedID, p.Provider, p.Bucket, p.ObjectKey, p.MimeType, p.SizeBytes, p.ProcessingStatus, p.UserID, now,
	); err != nil {
		return "", err
	}

	if _, err := tx.Exec(
		ctx,
		`INSERT INTO profile_images
			(id, owner_id, stored_object_id, original_name, description, width, height, is_displayable, created_at)
		 VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, false, $8)`,
		imageID, p.UserID, storedID, p.OriginalNameB64, p.Description, p.Width, p.Height, now,
	); err != nil {
		return "", err
	}

	if p.EnqueueJob {
		jobID, err := newUUIDv4()
		if err != nil {
			return "", err
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO image_processing_jobs
				(id, kind, image_id, status, attempts, next_attempt_at, created_at, updated_at)
			 VALUES ($1::uuid, 'profile', $2::uuid, 'pending', 0, $3, $3, $3)`,
			jobID, imageID, now,
		); err != nil {
			return "", err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return imageID, nil
}

func newUUIDv4() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}
