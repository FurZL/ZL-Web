// Package config loads runtime configuration compatible with /etc/furry-zjut/api.env.
package config

import (
	"os"
	"strconv"
	"strings"
)

// Config mirrors the shared environment variables used by the Python backend so
// zl-edge can share /etc/furry-zjut/api.env without duplicating secrets.
type Config struct {
	ListenAddr            string
	APIV1Prefix           string
	SecretKey             string
	DatabaseURL           string
	RedisURL              string
	CORSOrigins           map[string]struct{}
	AppReleaseManifest    string
	AppReleaseSignature   string
	AppReleaseManifestDir string
	AppReleaseSigFile     string
	DisableBingFetch      bool

	// Auth & COS / Private Profile Media / Selection settings (Stages 2 & 3)
	LegacyAccessCutoff    int64
	AccessTokenTTLMinutes int
	COSSecretID                     string
	COSSecretKey                    string
	COSRegion                       string
	COSBucket                       string
	COSDevPrefix                    string
	PublicAssetBaseURL              string
	StorageProvider                 string
	PrivateURLTTLSeconds            int
	UploadMaxBytes                  int64
	CompressedUploadMaxBytes        int64
	ImageDisplayMaxPx               int
	ImageThumbMaxPx                 int
	ImageDisplayEncodeMaxPx         int
	ImageThumbEncodeMaxPx           int
	ImageQuality                    int
	ImageDisplayQuality             int
	ImageThumbQuality               int
	ImageMaxPixels                  int64
	ImageWorkerConcurrency          int
	ImageWorkerReconcileIntervalSec int
	ImageWorkerReconcileGraceSec    int
	LayoutMaxBlocks                 int
	EdgePublicCacheSeconds    int
	EdgeCatalogMetaTTLSeconds int
}

// Load reads settings from environment variables with safe defaults matching
// backend/app/core/config.py.
func Load() Config {
	prefix := strings.TrimRight(envOr("API_V1_PREFIX", "/api/v1"), "/")
	if prefix == "" {
		prefix = "/api/v1"
	}

	origins := make(map[string]struct{})
	addCSV(origins, envOr("FRONTEND_ORIGINS", "http://localhost:5173"))
	addCSV(origins, envOr("NATIVE_APP_ORIGINS", "https://app.furzl.cn,capacitor://localhost"))

	return Config{
		ListenAddr:            envOr("EDGE_LISTEN_ADDR", "127.0.0.1:8081"),
		APIV1Prefix:           prefix,
		SecretKey:             strings.TrimSpace(os.Getenv("SECRET_KEY")),
		DatabaseURL:           NormalizeDatabaseURL(strings.TrimSpace(os.Getenv("DATABASE_URL"))),
		RedisURL:              envOr("REDIS_URL", "redis://localhost:6379/0"),
		CORSOrigins:           origins,
		AppReleaseManifest:    strings.TrimSpace(os.Getenv("APP_RELEASE_MANIFEST_JSON")),
		AppReleaseSignature:   strings.TrimSpace(os.Getenv("APP_RELEASE_SIGNATURE_B64")),
		AppReleaseManifestDir: envOr("APP_RELEASE_MANIFEST_FILE", "/opt/furry-zjut/shared/app-release.json"),
		AppReleaseSigFile:     envOr("APP_RELEASE_SIGNATURE_FILE", "/opt/furry-zjut/shared/app-release.pqc.sig"),
		DisableBingFetch:      strings.EqualFold(strings.TrimSpace(os.Getenv("CAPTCHA_DISABLE_BING")), "true") || os.Getenv("CAPTCHA_DISABLE_BING") == "1",

		LegacyAccessCutoff:    envInt64("LEGACY_ACCESS_TOKEN_ISSUED_BEFORE", 0),
		AccessTokenTTLMinutes: envInt("ACCESS_TOKEN_TTL_MINUTES", 15),
		COSSecretID:                     strings.TrimSpace(os.Getenv("COS_SECRET_ID")),
		COSSecretKey:                    strings.TrimSpace(os.Getenv("COS_SECRET_KEY")),
		COSRegion:                       strings.TrimSpace(os.Getenv("COS_REGION")),
		COSBucket:                       strings.TrimSpace(os.Getenv("COS_BUCKET")),
		COSDevPrefix:                    strings.Trim(strings.TrimSpace(os.Getenv("COS_DEV_PREFIX")), "/"),
		PublicAssetBaseURL:              strings.TrimRight(envOr("PUBLIC_ASSET_BASE_URL", "https://img.example.com"), "/"),
		StorageProvider:                 envOr("STORAGE_PROVIDER", "cos"),
		PrivateURLTTLSeconds:            envInt("PRIVATE_URL_TTL_SECONDS", 900),
		UploadMaxBytes:                  envInt64("UPLOAD_MAX_BYTES", 52_428_800),
		CompressedUploadMaxBytes:        envInt64("COMPRESSED_UPLOAD_MAX_BYTES", 15_728_640),
		ImageDisplayMaxPx:               envInt("IMAGE_DISPLAY_MAX_PX", 2000),
		ImageThumbMaxPx:                 envInt("IMAGE_THUMB_MAX_PX", 800),
		ImageDisplayEncodeMaxPx:         envInt("IMAGE_DISPLAY_ENCODE_MAX_PX", 1600),
		ImageThumbEncodeMaxPx:           envInt("IMAGE_THUMB_ENCODE_MAX_PX", 640),
		ImageQuality:                    envInt("IMAGE_QUALITY", 85),
		ImageDisplayQuality:             envInt("IMAGE_DISPLAY_QUALITY", 78),
		ImageThumbQuality:               envInt("IMAGE_THUMB_QUALITY", 74),
		ImageMaxPixels:                  envInt64("IMAGE_MAX_PIXELS", 40_000_000),
		ImageWorkerConcurrency:          envInt("IMAGE_WORKER_CONCURRENCY", 2),
		ImageWorkerReconcileIntervalSec: envNonNegativeInt("IMAGE_WORKER_RECONCILE_INTERVAL_SECONDS", 600),
		ImageWorkerReconcileGraceSec:    envInt("IMAGE_WORKER_RECONCILE_GRACE_SECONDS", 300),
		LayoutMaxBlocks:                 envInt("PROFILE_LAYOUT_MAX_BLOCKS", 16),
		EdgePublicCacheSeconds:    envInt("EDGE_PUBLIC_CACHE_SECONDS", 15),
		EdgeCatalogMetaTTLSeconds: envInt("EDGE_CATALOG_META_TTL_SECONDS", 2),
	}
}

// NormalizeDatabaseURL strips SQLAlchemy driver suffixes (+psycopg, +asyncpg)
// so pgxpool can directly connect using the same DATABASE_URL as Python.
func NormalizeDatabaseURL(raw string) string {
	for _, prefix := range []string{"postgresql+psycopg://", "postgresql+asyncpg://", "postgres+psycopg://"} {
		if strings.HasPrefix(raw, prefix) {
			return "postgresql://" + strings.TrimPrefix(raw, prefix)
		}
	}
	return raw
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if parsed, err := strconv.Atoi(v); err == nil && parsed > 0 {
			return parsed
		}
	}
	return fallback
}

func envNonNegativeInt(key string, fallback int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if parsed, err := strconv.Atoi(v); err == nil && parsed >= 0 {
			return parsed
		}
	}
	return fallback
}

func envInt64(key string, fallback int64) int64 {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if parsed, err := strconv.ParseInt(v, 10, 64); err == nil && parsed > 0 {
			return parsed
		}
	}
	return fallback
}

func addCSV(dst map[string]struct{}, raw string) {
	// Support both comma-separated strings and JSON array syntax (e.g. ["https://..."]).
	cleaned := strings.TrimSpace(raw)
	cleaned = strings.TrimPrefix(cleaned, "[")
	cleaned = strings.TrimSuffix(cleaned, "]")
	for _, part := range strings.Split(cleaned, ",") {
		item := strings.Trim(strings.TrimSpace(part), `"'`)
		if item != "" {
			dst[item] = struct{}{}
		}
	}
}
