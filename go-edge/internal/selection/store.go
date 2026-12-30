package selection

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	edgecrypto "github.com/FurZL/ZL-Web/go-edge/internal/crypto"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const aeadDomain = "aead:course_selections:v1"

var (
	// ErrRevisionConflict signals base_revision != current database revision.
	ErrRevisionConflict = errors.New("selection revision conflict")
	// ErrUserInactive signals the user does not exist or is no longer active.
	ErrUserInactive = errors.New("user inactive")
)

// Result is the API payload returned inside ok(...) for GET/PUT/DELETE.
type Result struct {
	OwnerID   string    `json:"owner_id"`
	Term      string    `json:"term"`
	Revision  int       `json:"revision"`
	SyncedAt  *string   `json:"synced_at"`
	Selection *Snapshot `json:"selection"`
}

// Repository abstracts PostgreSQL operations for unit testing.
type Repository interface {
	IsUserActive(ctx context.Context, ownerID string) (bool, error)
	ReadRevision(ctx context.Context, ownerID, term string) (int, error)
	ReadResult(ctx context.Context, ownerID, term string) (*Result, error)
	Replace(ctx context.Context, ownerID, term string, baseRevision int, snap *Snapshot) (*Result, error)
}

// PGStore persists encrypted course_selections rows with PostgreSQL row-level locking.
type PGStore struct {
	Pool         *pgxpool.Pool
	MasterSecret string
}

// Topic computes the exact Redis PubSub channel used by Python selection._topic().
func Topic(ownerUUID, term string) string {
	return "course-selection:" + strings.ReplaceAll(strings.ToLower(ownerUUID), "-", "") + ":" + term
}

// AAD computes the exact AES-GCM AAD used by Python selection._aad().
func AAD(ownerUUID, term string, revision int) []byte {
	return []byte(fmt.Sprintf("course_selections:%s:%s:%d", strings.ToLower(ownerUUID), term, revision))
}

func (s *PGStore) IsUserActive(ctx context.Context, ownerID string) (bool, error) {
	var isActive bool
	var status string
	err := s.Pool.QueryRow(ctx, `SELECT is_active, status FROM users WHERE id = $1::uuid`, ownerID).Scan(&isActive, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return isActive && status == "active", nil
}

func (s *PGStore) ReadRevision(ctx context.Context, ownerID, term string) (int, error) {
	var rev int
	err := s.Pool.QueryRow(
		ctx,
		`SELECT revision FROM course_selections WHERE user_id = $1::uuid AND term = $2`,
		ownerID, term,
	).Scan(&rev)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	return rev, err
}

func (s *PGStore) ReadResult(ctx context.Context, ownerID, term string) (*Result, error) {
	var rev int
	var encrypted *string
	var syncedAt *time.Time
	err := s.Pool.QueryRow(
		ctx,
		`SELECT revision, snapshot, synced_at FROM course_selections WHERE user_id = $1::uuid AND term = $2`,
		ownerID, term,
	).Scan(&rev, &encrypted, &syncedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return &Result{
			OwnerID:   strings.ToLower(ownerID),
			Term:      term,
			Revision:  0,
			SyncedAt:  nil,
			Selection: nil,
		}, nil
	}
	if err != nil {
		return nil, err
	}

	var snap *Snapshot
	if encrypted != nil {
		plain, err := edgecrypto.DecryptSecret(s.MasterSecret, aeadDomain, *encrypted, AAD(ownerID, term, rev))
		if err != nil {
			return nil, err
		}
		parsed, err := ParseStoredSnapshot([]byte(plain))
		if err != nil {
			return nil, err
		}
		snap = parsed
	}
	return formatResult(ownerID, term, rev, syncedAt, snap), nil
}

func (s *PGStore) Replace(ctx context.Context, ownerID, term string, baseRevision int, snap *Snapshot) (*Result, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Serialize first-insert, update, and delete on the user row, matching Python selection.py.
	var lockedID string
	if err := tx.QueryRow(ctx, `SELECT id::text FROM users WHERE id = $1::uuid FOR UPDATE`, ownerID).Scan(&lockedID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrUserInactive
		}
		return nil, err
	}

	var curRev int
	err = tx.QueryRow(
		ctx,
		`SELECT revision FROM course_selections WHERE user_id = $1::uuid AND term = $2`,
		ownerID, term,
	).Scan(&curRev)
	if errors.Is(err, pgx.ErrNoRows) {
		curRev = 0
	} else if err != nil {
		return nil, err
	}

	if baseRevision != curRev {
		return nil, ErrRevisionConflict
	}

	newRev := baseRevision + 1
	var encrypted *string
	var syncedAt *time.Time
	if snap != nil {
		rawBytes, err := json.Marshal(snap)
		if err != nil {
			return nil, err
		}
		ct, err := edgecrypto.EncryptSecret(s.MasterSecret, aeadDomain, string(rawBytes), AAD(ownerID, term, newRev))
		if err != nil {
			return nil, err
		}
		encrypted = &ct
		now := time.Now().UTC()
		syncedAt = &now
	}

	_, err = tx.Exec(
		ctx,
		`INSERT INTO course_selections (user_id, term, revision, snapshot, synced_at)
		 VALUES ($1::uuid, $2, $3, $4, $5)
		 ON CONFLICT (user_id, term) DO UPDATE
		 SET revision = EXCLUDED.revision,
		     snapshot = EXCLUDED.snapshot,
		     synced_at = EXCLUDED.synced_at`,
		ownerID, term, newRev, encrypted, syncedAt,
	)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	return formatResult(ownerID, term, newRev, syncedAt, snap), nil
}

func formatResult(ownerID, term string, rev int, syncedAt *time.Time, snap *Snapshot) *Result {
	var stamp *string
	if syncedAt != nil {
		formatted := syncedAt.UTC().Format("2006-01-02T15:04:05.999999+00:00")
		stamp = &formatted
	}
	return &Result{
		OwnerID:   strings.ToLower(ownerID),
		Term:      term,
		Revision:  rev,
		SyncedAt:  stamp,
		Selection: snap,
	}
}
