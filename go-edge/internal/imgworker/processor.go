// Package imgworker implements a standalone zero-CGO Go background worker that
// consumes PostgreSQL image_processing_jobs leases and generates WebP variants
// compatible with backend/app/services/image_processing.py.
package imgworker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"path"
	"strings"

	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/gen2brain/webp"
	xdraw "golang.org/x/image/draw"
)

// ErrDecompressionBomb indicates an image whose pixel count exceeds IMAGE_MAX_PIXELS.
var ErrDecompressionBomb = errors.New("image exceeds maximum allowed pixel count")

// Processor decodes, resizes, WebP-encodes, and uploads derived images to COS.
type Processor struct {
	COS            cos.ObjectStore
	DisplayMaxPx   int
	ThumbMaxPx     int
	Quality        int
	MaxPixels      int64
	UploadMaxBytes int64
}

// DeriveDisplayKey mirrors backend/app/services/image_processing.py:derive_display_key().
// public/gallery/original/{yyyy}/{mm}/{token} -> public/gallery/derived/{yyyy}/{mm}/{token}/display_{px}.webp
func DeriveDisplayKey(objectKey string, displayMaxPx int) (string, error) {
	dir, err := deriveGalleryDir(objectKey)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s/display_%d.webp", dir, displayMaxPx), nil
}

// DeriveThumbKey mirrors backend/app/services/image_processing.py:derive_thumb_key().
// public/gallery/original/{yyyy}/{mm}/{token} -> public/gallery/derived/{yyyy}/{mm}/{token}/thumb_{px}.webp
func DeriveThumbKey(objectKey string, thumbMaxPx int) (string, error) {
	dir, err := deriveGalleryDir(objectKey)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s/thumb_%d.webp", dir, thumbMaxPx), nil
}

// DeriveProfileThumbKey mirrors backend/app/services/image_processing.py:derive_profile_thumb_key().
// private/profiles/{user_id}/{token} -> private/profiles/{user_id}/thumb_{px}/{token}.webp
func DeriveProfileThumbKey(objectKey string, thumbMaxPx int) (string, error) {
	cleaned := path.Clean(strings.TrimLeft(objectKey, "/"))
	parts := strings.Split(cleaned, "/")
	if len(parts) < 4 || parts[0] != "private" || parts[1] != "profiles" {
		return "", fmt.Errorf("invalid profile original key: %s", objectKey)
	}
	userID := parts[2]
	token := parts[len(parts)-1]
	if userID == "" || token == "" || userID == ".." || token == ".." {
		return "", fmt.Errorf("invalid profile original key: %s", objectKey)
	}
	return fmt.Sprintf("private/profiles/%s/thumb_%d/%s.webp", userID, thumbMaxPx, token), nil
}

func deriveGalleryDir(objectKey string) (string, error) {
	cleaned := path.Clean(strings.TrimLeft(objectKey, "/"))
	parts := strings.Split(cleaned, "/")
	// public/gallery/original/{yyyy}/{mm}/{token} -> len == 6 (or >= 4 matching Python)
	if len(parts) < 6 || parts[0] != "public" || parts[2] != "original" {
		return "", fmt.Errorf("invalid gallery original key: %s", objectKey)
	}
	token := parts[len(parts)-1]
	month := parts[len(parts)-2]
	year := parts[len(parts)-3]
	if year == "" || month == "" || token == "" || year == ".." || month == ".." || token == ".." {
		return "", fmt.Errorf("invalid gallery original key: %s", objectKey)
	}
	return fmt.Sprintf("public/gallery/derived/%s/%s/%s", year, month, token), nil
}

// DecodeAndValidate checks pixel dimensions BEFORE allocating the full image
// buffer to block decompression bombs, then decodes JPEG/PNG/GIF/WebP inputs.
func DecodeAndValidate(raw []byte, maxPixels int64) (image.Image, int, int, error) {
	if maxPixels <= 0 {
		maxPixels = 40_000_000
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("decode image config: %w", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > maxPixels {
		return nil, 0, 0, ErrDecompressionBomb
	}
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("decode image: %w", err)
	}
	b := img.Bounds()
	return img, b.Dx(), b.Dy(), nil
}

// Resize scales img proportionally so its longest edge is <= maxPx using Catmull-Rom.
func Resize(img image.Image, maxPx int) image.Image {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	longest := max(w, h)
	if maxPx <= 0 || longest <= maxPx {
		return img
	}
	scale := float64(maxPx) / float64(longest)
	newW := max(1, int(math.Round(float64(w)*scale)))
	newH := max(1, int(math.Round(float64(h)*scale)))
	dst := image.NewRGBA(image.Rect(0, 0, newW, newH))
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), img, b, xdraw.Over, nil)
	return dst
}

// EncodeWebP converts img to opaque RGB and encodes lossy WebP (method=6),
// matching backend/app/services/image_processing.py:_encode_webp().
func EncodeWebP(img image.Image, quality int) ([]byte, error) {
	if quality <= 0 || quality > 100 {
		quality = 85
	}
	opaque := toOpaqueRGBA(img)
	var buf bytes.Buffer
	if err := webp.Encode(&buf, opaque, webp.Options{
		Quality: quality,
		Method:  6,
	}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func toOpaqueRGBA(src image.Image) *image.RGBA {
	b := src.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	// Flatten transparency onto black/opaque RGB matching Pillow img.convert("RGB").
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			r, g, bl, _ := src.At(b.Min.X+x, b.Min.Y+y).RGBA()
			dst.SetRGBA(x, y, color.RGBA{
				R: uint8(r >> 8),
				G: uint8(g >> 8),
				B: uint8(bl >> 8),
				A: 255,
			})
		}
	}
	return dst
}

// ProcessGallery downloads a public gallery original, generates display + thumb
// WebP variants, and uploads both to COS.
func (p *Processor) ProcessGallery(ctx context.Context, bucket, objectKey string) (int, int, error) {
	displayPx := p.DisplayMaxPx
	if displayPx <= 0 {
		displayPx = 2000
	}
	thumbPx := p.ThumbMaxPx
	if thumbPx <= 0 {
		thumbPx = 800
	}
	quality := p.Quality
	if quality <= 0 {
		quality = 85
	}

	displayKey, err := DeriveDisplayKey(objectKey, displayPx)
	if err != nil {
		return 0, 0, err
	}
	thumbKey, err := DeriveThumbKey(objectKey, thumbPx)
	if err != nil {
		return 0, 0, err
	}

	raw, err := p.COS.GetBytes(ctx, bucket, objectKey, p.UploadMaxBytes)
	if err != nil {
		return 0, 0, err
	}
	img, w, h, err := DecodeAndValidate(raw, p.MaxPixels)
	if err != nil {
		return 0, 0, err
	}
	raw = nil // release original bytes early before allocating scaled variants

	displayImg := Resize(img, displayPx)
	displayBytes, err := EncodeWebP(displayImg, quality)
	if err != nil {
		return 0, 0, err
	}
	thumbImg := Resize(img, thumbPx)
	thumbBytes, err := EncodeWebP(thumbImg, quality)
	if err != nil {
		return 0, 0, err
	}

	if err := p.COS.PutBytes(ctx, bucket, displayKey, displayBytes, "image/webp"); err != nil {
		return 0, 0, err
	}
	if err := p.COS.PutBytes(ctx, bucket, thumbKey, thumbBytes, "image/webp"); err != nil {
		return 0, 0, err
	}
	return w, h, nil
}

// ProcessProfile downloads a private profile original, generates its WebP
// thumbnail, and uploads it to COS with private, no-store cache headers.
func (p *Processor) ProcessProfile(ctx context.Context, bucket, objectKey string) (int, int, error) {
	thumbPx := p.ThumbMaxPx
	if thumbPx <= 0 {
		thumbPx = 800
	}
	quality := p.Quality
	if quality <= 0 {
		quality = 85
	}

	thumbKey, err := DeriveProfileThumbKey(objectKey, thumbPx)
	if err != nil {
		return 0, 0, err
	}

	raw, err := p.COS.GetBytes(ctx, bucket, objectKey, p.UploadMaxBytes)
	if err != nil {
		return 0, 0, err
	}
	img, w, h, err := DecodeAndValidate(raw, p.MaxPixels)
	if err != nil {
		return 0, 0, err
	}
	raw = nil

	thumbImg := Resize(img, thumbPx)
	thumbBytes, err := EncodeWebP(thumbImg, quality)
	if err != nil {
		return 0, 0, err
	}

	if err := p.COS.PutBytes(ctx, bucket, thumbKey, thumbBytes, "image/webp"); err != nil {
		return 0, 0, err
	}
	return w, h, nil
}
