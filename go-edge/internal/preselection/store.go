package preselection

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// NoticeRow holds a course_catalogs row WITHOUT the multi-MB courses JSONB column.
type NoticeRow struct {
	Term      string
	NoticeRaw json.RawMessage
	Manual    bool
	Revision  int
	UpdatedAt time.Time
}

// CatalogRow holds both the notice metadata and raw courses JSONB bytes for a term.
type CatalogRow struct {
	NoticeRow
	CoursesRaw json.RawMessage
}

// SyncState mirrors the course_sync("zstu") row.
type SyncState struct {
	Note      string
	CheckedAt *time.Time
}

// Repository abstracts PostgreSQL reads for unit tests.
type Repository interface {
	IsUserActive(ctx context.Context, userID string) (bool, error)
	ListNotices(ctx context.Context) (SyncState, []NoticeRow, error)
	GetCatalogRevision(ctx context.Context, term string) (revision int, found bool, err error)
	GetCatalogRaw(ctx context.Context, term string) (*CatalogRow, error)
}

// PGStore reads course_catalogs and course_sync from PostgreSQL.
type PGStore struct {
	Pool *pgxpool.Pool
}

// IsUserActive verifies that the member exists, is active, and is not disabled.
func (s *PGStore) IsUserActive(ctx context.Context, userID string) (bool, error) {
	var status string
	var isActive bool
	err := s.Pool.QueryRow(
		ctx,
		`SELECT status, is_active FROM users WHERE id = $1::uuid`,
		userID,
	).Scan(&status, &isActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return status == "active" && isActive, nil
}

// ListNotices fetches sync metadata and every term's notice header without
// touching the large courses JSONB column.
func (s *PGStore) ListNotices(ctx context.Context) (SyncState, []NoticeRow, error) {
	var state SyncState
	err := s.Pool.QueryRow(
		ctx,
		`SELECT note, checked_at FROM course_sync WHERE source = 'zstu'`,
	).Scan(&state.Note, &state.CheckedAt)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return SyncState{}, nil, err
	}

	rows, err := s.Pool.Query(
		ctx,
		`SELECT term, notice, manual, revision, updated_at
		 FROM course_catalogs
		 ORDER BY term DESC`,
	)
	if err != nil {
		return SyncState{}, nil, err
	}
	defer rows.Close()

	var items []NoticeRow
	for rows.Next() {
		var r NoticeRow
		var noticeBytes []byte
		if err := rows.Scan(&r.Term, &noticeBytes, &r.Manual, &r.Revision, &r.UpdatedAt); err != nil {
			return SyncState{}, nil, err
		}
		r.NoticeRaw = append(json.RawMessage(nil), noticeBytes...)
		items = append(items, r)
	}
	if err := rows.Err(); err != nil {
		return SyncState{}, nil, err
	}
	return state, items, nil
}

// GetCatalogRevision runs a tiny primary-key lookup to check whether the
// in-memory zero-copy cached catalog is still current.
func (s *PGStore) GetCatalogRevision(ctx context.Context, term string) (int, bool, error) {
	var rev int
	err := s.Pool.QueryRow(
		ctx,
		`SELECT revision FROM course_catalogs WHERE term = $1`,
		term,
	).Scan(&rev)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return rev, true, nil
}

// GetCatalogRaw fetches the raw JSONB bytes for notice and courses without
// deserializing thousands of course objects into Go structs.
func (s *PGStore) GetCatalogRaw(ctx context.Context, term string) (*CatalogRow, error) {
	var row CatalogRow
	var noticeBytes, coursesBytes []byte
	err := s.Pool.QueryRow(
		ctx,
		`SELECT term, notice, courses, manual, revision, updated_at
		 FROM course_catalogs
		 WHERE term = $1`,
		term,
	).Scan(&row.Term, &noticeBytes, &coursesBytes, &row.Manual, &row.Revision, &row.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	row.NoticeRaw = append(json.RawMessage(nil), noticeBytes...)
	row.CoursesRaw = append(json.RawMessage(nil), coursesBytes...)
	return &row, nil
}
