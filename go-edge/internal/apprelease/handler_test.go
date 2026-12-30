package apprelease_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/apprelease"
)

func TestAppReleaseUnconfiguredAndHotReload(t *testing.T) {
	dir := t.TempDir()
	manifestFile := filepath.Join(dir, "app-release.json")
	sigFile := filepath.Join(dir, "app-release.pqc.sig")

	h := &apprelease.Handler{
		ManifestFile:  manifestFile,
		SignatureFile: sigFile,
	}

	// 1. Missing files -> configured: false
	rec := httptest.NewRecorder()
	h.Get(rec, httptest.NewRequest(http.MethodGet, "/api/v1/app/release", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	var env struct {
		Success bool `json:"success"`
		Data    struct {
			Configured   bool           `json:"configured"`
			Algorithm    string         `json:"algorithm"`
			ManifestJSON string         `json:"manifest_json"`
			SignatureB64 string         `json:"signature_b64"`
			Manifest     map[string]any `json:"manifest"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if !env.Success || env.Data.Configured || env.Data.Algorithm != "ML-DSA-65" {
		t.Fatalf("expected unconfigured response, got %+v", env)
	}

	// 2. Write files -> returns exact raw manifest_json + signature_b64 + parsed manifest
	raw1 := `{"schema":1,"package_name":"cn.furzl.app","latest_version_code":4,"min_supported_version_code":3}`
	sig1 := "BASE64SIG_V1"
	if err := os.WriteFile(manifestFile, []byte(raw1+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sigFile, []byte(sig1+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	rec2 := httptest.NewRecorder()
	h.Get(rec2, httptest.NewRequest(http.MethodGet, "/api/v1/app/release", nil))
	env.Data.Configured = false
	if err := json.Unmarshal(rec2.Body.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal v1: %v", err)
	}
	if !env.Data.Configured || env.Data.ManifestJSON != raw1 || env.Data.SignatureB64 != sig1 {
		t.Fatalf("unexpected v1 payload: %+v", env.Data)
	}
	if int(env.Data.Manifest["min_supported_version_code"].(float64)) != 3 {
		t.Fatalf("unexpected manifest object: %+v", env.Data.Manifest)
	}

	// 3. Hot reload when file changes on disk (without restarting handler)
	raw2 := `{"schema":1,"package_name":"cn.furzl.app","latest_version_code":5,"min_supported_version_code":4}`
	sig2 := "BASE64SIG_V2_LONGER"
	if err := os.WriteFile(manifestFile, []byte(raw2), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sigFile, []byte(sig2), 0o600); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(manifestFile, future, future)
	_ = os.Chtimes(sigFile, future, future)

	rec3 := httptest.NewRecorder()
	h.Get(rec3, httptest.NewRequest(http.MethodGet, "/api/v1/app/release", nil))
	if err := json.Unmarshal(rec3.Body.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal v2: %v", err)
	}
	if env.Data.ManifestJSON != raw2 || env.Data.SignatureB64 != sig2 || int(env.Data.Manifest["latest_version_code"].(float64)) != 5 {
		t.Fatalf("hot reload failed: %+v", env.Data)
	}
}

func TestAppReleaseRejectsNonObjectJSON(t *testing.T) {
	h := &apprelease.Handler{
		InlineManifest:  `[1, 2, 3]`,
		InlineSignature: "SIG",
	}
	rec := httptest.NewRecorder()
	h.Get(rec, httptest.NewRequest(http.MethodGet, "/api/v1/app/release", nil))
	var env struct {
		Data struct {
			Configured bool `json:"configured"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &env)
	if env.Data.Configured {
		t.Fatalf("array JSON must not be accepted as manifest")
	}
}
