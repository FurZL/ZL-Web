package cos

import (
	"fmt"
	"path"
	"strings"
)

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
