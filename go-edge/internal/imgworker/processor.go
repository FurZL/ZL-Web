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

	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/gen2brain/webp"
	xdraw "golang.org/x/image/draw"
)

// ErrDecompressionBomb indicates an image whose pixel count exceeds IMAGE_MAX_PIXELS.
var ErrDecompressionBomb = errors.New("image exceeds maximum allowed pixel count")

// Processor decodes, resizes, WebP-encodes, and uploads derived images to COS.
type Processor struct {
	COS                cos.ObjectStore
	DisplayMaxPx       int
	ThumbMaxPx         int
	DisplayEncodeMaxPx int
	ThumbEncodeMaxPx   int
	Quality            int
	DisplayQuality     int
	ThumbQuality       int
	MaxPixels          int64
	UploadMaxBytes     int64
}

// DeriveDisplayKey delegates to cos.DeriveDisplayKey.
func DeriveDisplayKey(objectKey string, displayMaxPx int) (string, error) {
	return cos.DeriveDisplayKey(objectKey, displayMaxPx)
}

// DeriveThumbKey delegates to cos.DeriveThumbKey.
func DeriveThumbKey(objectKey string, thumbMaxPx int) (string, error) {
	return cos.DeriveThumbKey(objectKey, thumbMaxPx)
}

// DeriveProfileThumbKey delegates to cos.DeriveProfileThumbKey.
func DeriveProfileThumbKey(objectKey string, thumbMaxPx int) (string, error) {
	return cos.DeriveProfileThumbKey(objectKey, thumbMaxPx)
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
	displayKeyPx := p.DisplayMaxPx
	if displayKeyPx <= 0 {
		displayKeyPx = 2000
	}
	thumbKeyPx := p.ThumbMaxPx
	if thumbKeyPx <= 0 {
		thumbKeyPx = 800
	}
	displayEncodePx := p.DisplayEncodeMaxPx
	if displayEncodePx <= 0 {
		displayEncodePx = displayKeyPx
	}
	thumbEncodePx := p.ThumbEncodeMaxPx
	if thumbEncodePx <= 0 {
		thumbEncodePx = thumbKeyPx
	}
	quality := p.Quality
	if quality <= 0 {
		quality = 85
	}
	displayQ := p.DisplayQuality
	if displayQ <= 0 {
		displayQ = quality
	}
	thumbQ := p.ThumbQuality
	if thumbQ <= 0 {
		thumbQ = quality
	}

	displayKey, err := DeriveDisplayKey(objectKey, displayKeyPx)
	if err != nil {
		return 0, 0, err
	}
	thumbKey, err := DeriveThumbKey(objectKey, thumbKeyPx)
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

	displayImg := Resize(img, displayEncodePx)
	displayBytes, err := EncodeWebP(displayImg, displayQ)
	if err != nil {
		return 0, 0, err
	}
	thumbImg := Resize(img, thumbEncodePx)
	thumbBytes, err := EncodeWebP(thumbImg, thumbQ)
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
	thumbKeyPx := p.ThumbMaxPx
	if thumbKeyPx <= 0 {
		thumbKeyPx = 800
	}
	thumbEncodePx := p.ThumbEncodeMaxPx
	if thumbEncodePx <= 0 {
		thumbEncodePx = thumbKeyPx
	}
	quality := p.Quality
	if quality <= 0 {
		quality = 85
	}
	thumbQ := p.ThumbQuality
	if thumbQ <= 0 {
		thumbQ = quality
	}

	thumbKey, err := DeriveProfileThumbKey(objectKey, thumbKeyPx)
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

	thumbImg := Resize(img, thumbEncodePx)
	thumbBytes, err := EncodeWebP(thumbImg, thumbQ)
	if err != nil {
		return 0, 0, err
	}

	if err := p.COS.PutBytes(ctx, bucket, thumbKey, thumbBytes, "image/webp"); err != nil {
		return 0, 0, err
	}
	return w, h, nil
}
