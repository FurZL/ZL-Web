package media

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
)

var (
	uuidPattern  = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	allowedMimes = map[string]bool{
		"image/jpeg": true,
		"image/png":  true,
		"image/webp": true,
		"image/gif":  true,
		"image/avif": true,
	}
	copyBufPool = sync.Pool{
		New: func() any {
			b := make([]byte, 32*1024) // 32 KiB streaming buffer
			return &b
		},
	}
)

// Handler serves GET /api/v1/profile/media/{image_id}/{variant} by streaming
// directly from COS in 32 KiB chunks after strict ticket and DB authorization.
type Handler struct {
	Verifier        *Verifier
	Repo            Repository
	COS             cos.Fetcher
	UploadMaxBytes  int64
	ThumbMaxPx      int
	LayoutMaxBlocks int
}

// Serve handles GET /api/v1/profile/media/{image_id}/{variant}?ticket=...
func (h *Handler) Serve(w http.ResponseWriter, r *http.Request) {
	rawID := r.PathValue("image_id")
	variant := r.PathValue("variant")
	ticket := r.URL.Query().Get("ticket")

	if !uuidPattern.MatchString(rawID) || (variant != "thumb" && variant != "original") || ticket == "" {
		writeNotFound(w, "图片不存在或链接已失效")
		return
	}
	imageID := strings.ToLower(rawID)

	claims, err := h.Verifier.Verify(ticket, imageID, variant)
	if err != nil {
		writeNotFound(w, "图片不存在或链接已失效")
		return
	}

	dbCtx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	rec, err := h.Repo.FindMediaRecord(dbCtx, imageID)
	cancel()
	if err != nil {
		writeNotFound(w, "图片不存在或链接已失效")
		return
	}

	bucket, objectKey, mime, ok := h.authorize(rec, claims, variant)
	if !ok {
		writeNotFound(w, "图片不存在或链接已失效")
		return
	}

	stream, err := h.COS.OpenStream(r.Context(), bucket, objectKey)
	if err != nil {
		if errors.Is(err, cos.ErrNotFound) {
			writeNotFound(w, "图片不存在或链接已失效")
			return
		}
		httpx.WriteRawJSON(w, http.StatusBadGateway, map[string]string{"detail": "图片存储服务暂不可用"})
		return
	}
	defer func() { _ = stream.Body.Close() }()

	// If MIME wasn't in our allowlist, sniff ONLY the first <=512 bytes without
	// buffering the whole file in memory.
	var headBuf [512]byte
	var headLen int
	if mime == "application/octet-stream" {
		n, readErr := io.ReadFull(stream.Body, headBuf[:])
		if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
			writeNotFound(w, "图片不可用")
			return
		}
		headLen = n
		detected := detectAllowedImageMIME(headBuf[:headLen])
		if detected == "" {
			writeNotFound(w, "图片不可用")
			return
		}
		mime = detected
	}

	hdr := w.Header()
	hdr.Set("Content-Type", mime)
	hdr.Set("Cache-Control", "private, no-store")
	hdr.Set("X-Content-Type-Options", "nosniff")
	hdr.Set("Referrer-Policy", "no-referrer")
	if stream.ContentLength >= 0 {
		hdr.Set("Content-Length", strconv.FormatInt(stream.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)

	if headLen > 0 {
		if _, err := w.Write(headBuf[:headLen]); err != nil {
			return
		}
	}

	bufPtr := copyBufPool.Get().(*[]byte)
	defer copyBufPool.Put(bufPtr)
	_, _ = io.CopyBuffer(w, stream.Body, *bufPtr)
}

func (h *Handler) authorize(rec *Record, claims *TicketClaims, variant string) (string, string, string, bool) {
	if rec == nil || strings.ToLower(rec.OwnerID) != strings.ToLower(claims.Sub) {
		return "", "", "", false
	}
	if rec.UserStatus != "active" || !rec.UserIsActive {
		return "", "", "", false
	}
	if rec.DeletedAt != nil || rec.Visibility != "private" {
		return "", "", "", false
	}
	maxBytes := h.UploadMaxBytes
	if maxBytes <= 0 {
		maxBytes = 52_428_800
	}
	if rec.SizeBytes != nil && *rec.SizeBytes > maxBytes {
		return "", "", "", false
	}

	ownerPrefix := "private/profiles/" + strings.ToLower(rec.OwnerID) + "/"
	if !strings.HasPrefix(rec.ObjectKey, ownerPrefix) || strings.Contains(rec.ObjectKey, "..") {
		return "", "", "", false
	}
	if variant == "thumb" && rec.ProcessingStatus != "ready" {
		return "", "", "", false
	}

	if claims.Scope == "public" {
		if !rec.IsDisplayable || !rec.HasLayout || !rec.LayoutIsPublic || len(rec.PublishedBlocks) == 0 {
			return "", "", "", false
		}
		maxBlocks := h.LayoutMaxBlocks
		if maxBlocks <= 0 {
			maxBlocks = 16
		}
		keys, valid := CollectPublishedMediaKeys(rec.PublishedBlocks, rec.LayoutTheme, maxBlocks)
		if !valid {
			return "", "", "", false
		}
		if _, referenced := keys[rec.ObjectKey]; !referenced {
			return "", "", "", false
		}
	}

	targetKey := rec.ObjectKey
	if variant == "thumb" {
		thumbPx := h.ThumbMaxPx
		if thumbPx <= 0 {
			thumbPx = 800
		}
		derived, ok := DeriveProfileThumbKey(rec.ObjectKey, thumbPx)
		if !ok {
			return "", "", "", false
		}
		targetKey = derived
	}

	mime := "application/octet-stream"
	if variant == "thumb" {
		mime = "image/webp"
	} else if rec.MimeType != nil && allowedMimes[*rec.MimeType] {
		mime = *rec.MimeType
	}
	return rec.Bucket, targetKey, mime, true
}

// DeriveProfileThumbKey mirrors backend/app/services/image_processing.py:derive_profile_thumb_key().
// private/profiles/{user_id}/{token} -> private/profiles/{user_id}/thumb_{px}/{token}.webp
func DeriveProfileThumbKey(objectKey string, thumbMaxPx int) (string, bool) {
	cleaned := path.Clean(strings.TrimLeft(objectKey, "/"))
	parts := strings.Split(cleaned, "/")
	if len(parts) < 4 || parts[0] != "private" || parts[1] != "profiles" {
		return "", false
	}
	userID := parts[2]
	token := parts[len(parts)-1]
	if userID == "" || token == "" || userID == ".." || token == ".." {
		return "", false
	}
	return fmt.Sprintf("private/profiles/%s/thumb_%d/%s.webp", userID, thumbMaxPx, token), true
}

func detectAllowedImageMIME(head []byte) string {
	if len(head) == 0 {
		return ""
	}
	// Check AVIF ISO BMFF signature: bytes 4..8 == "ftyp" and major brand "avif" / "avis".
	if len(head) >= 12 && bytes.Equal(head[4:8], []byte("ftyp")) {
		brand := head[8:12]
		if bytes.Equal(brand, []byte("avif")) || bytes.Equal(brand, []byte("avis")) {
			return "image/avif"
		}
	}
	detected := http.DetectContentType(head)
	if allowedMimes[detected] {
		return detected
	}
	return ""
}

func writeNotFound(w http.ResponseWriter, detail string) {
	httpx.WriteRawJSON(w, http.StatusNotFound, map[string]string{"detail": detail})
}
