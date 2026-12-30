// Package upload handles direct-to-COS image upload intents and completions
// (/api/v1/images/upload-{intent,complete} and
// /api/v1/profile/me/images/upload-{intent,complete}) with role-enforced
// lossless permissions, concurrent COS HEAD + Range 512B magic-byte sniffing,
// and atomic PostgreSQL persistence.
package upload

import (
	"bytes"
	"encoding/base64"
	"regexp"
	"strings"
)

const (
	ThumbDerivativeMaxBytes   int64 = 2 * 1024 * 1024
	DisplayDerivativeMaxBytes int64 = 8 * 1024 * 1024
)

var (
	allowedMIMEs = map[string]struct{}{
		"image/jpeg": {},
		"image/png":  {},
		"image/webp": {},
		"image/gif":  {},
		"image/avif": {},
	}
	unsafeNameCharsRe = regexp.MustCompile(`[<>:"|?*\x00-\x1f]`)
	multiSpaceRe      = regexp.MustCompile(`\s+`)
)

// IsAllowedMIME reports whether mime is on the bitmap allowlist.
func IsAllowedMIME(mime string) bool {
	_, ok := allowedMIMEs[strings.ToLower(strings.TrimSpace(mime))]
	return ok
}

// SniffImageMIME detects the real bitmap MIME from leading magic bytes,
// rejecting disguised HTML, SVG, scripts, or arbitrary binary payloads.
func SniffImageMIME(head []byte) (string, bool) {
	if len(head) >= 3 && head[0] == 0xff && head[1] == 0xd8 && head[2] == 0xff {
		return "image/jpeg", true
	}
	if len(head) >= 8 && bytes.Equal(head[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return "image/png", true
	}
	if len(head) >= 6 && (bytes.Equal(head[:6], []byte("GIF87a")) || bytes.Equal(head[:6], []byte("GIF89a"))) {
		return "image/gif", true
	}
	if len(head) >= 12 && bytes.Equal(head[:4], []byte("RIFF")) && bytes.Equal(head[8:12], []byte("WEBP")) {
		return "image/webp", true
	}
	if len(head) >= 12 && bytes.Equal(head[4:8], []byte("ftyp")) {
		major := head[8:12]
		if bytes.Equal(major, []byte("avif")) || bytes.Equal(major, []byte("avis")) {
			return "image/avif", true
		}
		if bytes.Equal(major, []byte("mif1")) || bytes.Equal(major, []byte("msf1")) {
			end := len(head)
			if end > 32 {
				end = 32
			}
			compat := head[12:end]
			if bytes.Contains(compat, []byte("avif")) || bytes.Contains(compat, []byte("avis")) {
				return "image/avif", true
			}
		}
	}
	return "", false
}

// SanitizeFilename mirrors backend/app/services/image.py:sanitize_filename().
func SanitizeFilename(filename string) string {
	name := strings.ReplaceAll(filename, "\\", "/")
	if idx := strings.LastIndexByte(name, '/'); idx >= 0 {
		name = name[idx+1:]
	}
	name = unsafeNameCharsRe.ReplaceAllString(name, "")
	name = strings.TrimSpace(name)
	name = multiSpaceRe.ReplaceAllString(name, " ")
	if name == "" {
		name = "未命名图片"
	}
	return base64.StdEncoding.EncodeToString([]byte(name))
}

// HasGalleryUploadPermission mirrors backend/app/core/permissions.py
// "gallery.image.upload.public" (photographer / moderator / admin / super_admin).
func HasGalleryUploadPermission(role string) bool {
	return roleLevel(role) >= roleLevel("photographer")
}

// HasLosslessPermission mirrors backend/app/core/permissions.py
// "image.upload.lossless" (photographer / moderator / admin / super_admin).
func HasLosslessPermission(role string) bool {
	return roleLevel(role) >= roleLevel("photographer")
}

func roleLevel(role string) int {
	switch role {
	case "guest":
		return 0
	case "member":
		return 1
	case "photographer":
		return 2
	case "moderator":
		return 3
	case "admin":
		return 4
	case "super_admin":
		return 5
	default:
		return -1
	}
}
