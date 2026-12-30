package upload_test

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/auth"
	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	edgecrypto "github.com/FurZL/ZL-Web/go-edge/internal/crypto"
	"github.com/FurZL/ZL-Web/go-edge/internal/upload"
)

var (
	jpegHead = append([]byte{0xff, 0xd8, 0xff, 0xe0}, make([]byte, 32)...)
	pngHead  = append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, make([]byte, 32)...)
	webpHead = append([]byte("RIFF\x24\x00\x00\x00WEBP"), make([]byte, 32)...)
	htmlHead = []byte("<!DOCTYPE html><script>alert(1)</script>")
)

type fakeUploadStorage struct {
	mu      sync.Mutex
	bucket  string
	objects map[string]struct {
		size  int64
		ctype string
		head  []byte
	}
}

func (f *fakeUploadStorage) DefaultBucket() string { return f.bucket }
func (f *fakeUploadStorage) PublicURL(_, key string) string {
	return "https://img.furzl.cn/" + strings.TrimLeft(key, "/")
}
func (f *fakeUploadStorage) PresignPut(_, key, _ string, _ int) (string, error) {
	return "https://cos.test/" + key + "?q-signature=ok", nil
}
func (f *fakeUploadStorage) HeadObject(_ context.Context, _, key string) (cos.ObjectHead, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	obj, ok := f.objects[key]
	if !ok {
		return cos.ObjectHead{Exists: false}, nil
	}
	return cos.ObjectHead{Exists: true, SizeBytes: obj.size, ContentType: obj.ctype}, nil
}
func (f *fakeUploadStorage) GetHeadBytes(_ context.Context, _, key string, maxBytes int) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	obj, ok := f.objects[key]
	if !ok {
		return nil, cos.ErrNotFound
	}
	if len(obj.head) > maxBytes {
		return obj.head[:maxBytes], nil
	}
	return obj.head, nil
}

type fakeUploadRepo struct {
	mu              sync.Mutex
	users           map[string]*upload.UserInfo
	galleryCreated  []upload.CreateGalleryParams
	profileCreated  []upload.CreateProfileParams
}

func (r *fakeUploadRepo) GetUser(_ context.Context, id string) (*upload.UserInfo, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.users[id], nil
}

func (r *fakeUploadRepo) CreateGalleryImage(_ context.Context, p upload.CreateGalleryParams) (upload.CreatedGalleryRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.galleryCreated = append(r.galleryCreated, p)
	return upload.CreatedGalleryRecord{
		ImageID:   "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		CreatedAt: time.Date(2026, 12, 31, 0, 0, 0, 0, time.UTC),
	}, nil
}

func (r *fakeUploadRepo) CreateProfileImage(_ context.Context, p upload.CreateProfileParams) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.profileCreated = append(r.profileCreated, p)
	return "bbbbbbbb-cccc-dddd-eeee-ffffffffffff", nil
}

func signToken(t *testing.T, secret, userID string, exp int64) string {
	t.Helper()
	subkey, err := edgecrypto.DeriveSubkey(secret, "jwt:access", 32)
	if err != nil {
		t.Fatalf("derive key: %v", err)
	}
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	pb, _ := json.Marshal(map[string]any{"sub": userID, "exp": exp, "purpose": "access"})
	payload := base64.RawURLEncoding.EncodeToString(pb)
	in := hdr + "." + payload
	mac := hmac.New(sha256.New, subkey)
	_, _ = mac.Write([]byte(in))
	return in + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func TestMagicSniffAndSanitizeFilename(t *testing.T) {
	if m, ok := upload.SniffImageMIME(jpegHead); !ok || m != "image/jpeg" {
		t.Fatalf("jpeg sniff failed: %q %v", m, ok)
	}
	if m, ok := upload.SniffImageMIME(webpHead); !ok || m != "image/webp" {
		t.Fatalf("webp sniff failed: %q %v", m, ok)
	}
	if _, ok := upload.SniffImageMIME(htmlHead); ok {
		t.Fatalf("html must be rejected")
	}
	got := upload.SanitizeFilename(`C:\fakepath\2026  photo?.jpg`)
	dec, _ := base64.StdEncoding.DecodeString(got)
	if string(dec) != "2026 photo.jpg" {
		t.Fatalf("unexpected sanitized name: %q", string(dec))
	}
}

func TestUploadRBACAndConcurrentDerivativeVerification(t *testing.T) {
	const secret = "upload-test-secret"
	now := time.Date(2026, 12, 31, 0, 0, 0, 0, time.UTC)
	verifier, err := auth.NewAccessVerifier(secret, 0, 15)
	if err != nil {
		t.Fatalf("verifier: %v", err)
	}
	verifier.Now = func() time.Time { return now }

	memberID := "11111111-1111-1111-1111-111111111111"
	photoID := "22222222-2222-2222-2222-222222222222"
	memberTok := signToken(t, secret, memberID, now.Add(10*time.Minute).Unix())
	photoTok := signToken(t, secret, photoID, now.Add(10*time.Minute).Unix())

	repo := &fakeUploadRepo{
		users: map[string]*upload.UserInfo{
			memberID: {ID: memberID, Role: "member", DisplayName: "普通成员", Status: "active", IsActive: true},
			photoID:  {ID: photoID, Role: "photographer", DisplayName: "摄影师", Status: "active", IsActive: true},
		},
	}

	galleryObj := "public/gallery/original/2026/12/tok123"
	galleryDisp, _ := cos.DeriveDisplayKey(galleryObj, 2000)
	galleryThumb, _ := cos.DeriveThumbKey(galleryObj, 800)
	profObj := "private/profiles/" + memberID + "/ptok1"
	profThumb, _ := cos.DeriveProfileThumbKey(profObj, 800)

	storage := &fakeUploadStorage{
		bucket: "test-bucket",
		objects: map[string]struct {
			size  int64
			ctype string
			head  []byte
		}{
			galleryObj:   {size: 800_000, ctype: "image/jpeg", head: jpegHead},
			galleryDisp:  {size: 130_000, ctype: "image/webp", head: webpHead},
			galleryThumb: {size: 24_000, ctype: "image/webp", head: webpHead},
			profObj:      {size: 400_000, ctype: "image/png", head: pngHead},
			profThumb:    {size: 20_000, ctype: "image/webp", head: webpHead},
		},
	}

	var invalidated atomic.Int32
	h := &upload.Handler{
		Access:                   verifier,
		Repo:                     repo,
		Storage:                  storage,
		UploadMaxBytes:           50 << 20,
		CompressedUploadMaxBytes: 15 << 20,
		DisplayMaxPx:             2000,
		ThumbMaxPx:               800,
		OnGalleryUploaded:        func() { invalidated.Add(1) },
		Now:                      func() time.Time { return now },
	}

	// 1. Member attempting lossless profile upload -> 403 LOSSLESS_UPLOAD_FORBIDDEN
	req403 := httptest.NewRequest(http.MethodPost, "/api/v1/profile/me/images/upload-intent",
		bytes.NewBufferString(`{"filename":"a.jpg","mime_type":"image/jpeg","size_bytes":1000,"lossless":true}`))
	req403.Header.Set("Authorization", "Bearer "+memberTok)
	rec403 := httptest.NewRecorder()
	h.ProfileUploadIntent(rec403, req403)
	if rec403.Code != http.StatusForbidden || !strings.Contains(rec403.Body.String(), "LOSSLESS_UPLOAD_FORBIDDEN") {
		t.Fatalf("expected 403 LOSSLESS_UPLOAD_FORBIDDEN, got %d: %s", rec403.Code, rec403.Body.String())
	}

	// 2. Member attempting gallery upload-intent -> 403 FORBIDDEN
	reqG403 := httptest.NewRequest(http.MethodPost, "/api/v1/images/upload-intent",
		bytes.NewBufferString(`{"filename":"a.jpg","mime_type":"image/jpeg","size_bytes":1000}`))
	reqG403.Header.Set("Authorization", "Bearer "+memberTok)
	recG403 := httptest.NewRecorder()
	h.GalleryUploadIntent(recG403, reqG403)
	if recG403.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for member gallery upload, got %d", recG403.Code)
	}

	// 3. Photographer lossless gallery upload-intent with derivative sizes -> 200 + 3 presigned URLs
	reqIntent := httptest.NewRequest(http.MethodPost, "/api/v1/images/upload-intent",
		bytes.NewBufferString(`{"filename":"cam.jpg","mime_type":"image/jpeg","size_bytes":25000000,"lossless":true,"thumb_size_bytes":24000,"display_size_bytes":130000}`))
	reqIntent.Header.Set("Authorization", "Bearer "+photoTok)
	recIntent := httptest.NewRecorder()
	h.GalleryUploadIntent(recIntent, reqIntent)
	if recIntent.Code != http.StatusOK {
		t.Fatalf("expected 200 gallery intent, got %d: %s", recIntent.Code, recIntent.Body.String())
	}
	var intentOut struct {
		Data map[string]any `json:"data"`
	}
	_ = json.Unmarshal(recIntent.Body.Bytes(), &intentOut)
	if intentOut.Data["thumb_upload_url"] == nil || intentOut.Data["display_upload_url"] == nil {
		t.Fatalf("expected thumb & display presigned URLs: %+v", intentOut.Data)
	}

	// 4. Photographer gallery upload-complete (client_processed=true) -> ready, no job, busts cache!
	reqDone := httptest.NewRequest(http.MethodPost, "/api/v1/images/upload-complete",
		bytes.NewBufferString(`{"bucket":"test-bucket","object_key":"`+galleryObj+`","original_name":"cam.jpg","description":"活动返图","tags":["校园","毛毛"],"client_processed":true,"width":2560,"height":1920}`))
	reqDone.Header.Set("Authorization", "Bearer "+photoTok)
	recDone := httptest.NewRecorder()
	h.GalleryUploadComplete(recDone, reqDone)
	if recDone.Code != http.StatusOK {
		t.Fatalf("expected 200 gallery complete, got %d: %s", recDone.Code, recDone.Body.String())
	}
	if len(repo.galleryCreated) != 1 || repo.galleryCreated[0].ProcessingStatus != "ready" || repo.galleryCreated[0].EnqueueJob {
		t.Fatalf("expected ready without enqueuing job: %+v", repo.galleryCreated)
	}
	if invalidated.Load() != 1 {
		t.Fatalf("expected gallery cache invalidation callback to fire")
	}

	// 5. Member profile upload-complete (client_processed=true) -> ready without job
	reqProf := httptest.NewRequest(http.MethodPost, "/api/v1/profile/me/images/upload-complete",
		bytes.NewBufferString(`{"bucket":"test-bucket","object_key":"`+profObj+`","original_name":"me.png","client_processed":true,"width":1920,"height":1080}`))
	reqProf.Header.Set("Authorization", "Bearer "+memberTok)
	recProf := httptest.NewRecorder()
	h.ProfileUploadComplete(recProf, reqProf)
	if recProf.Code != http.StatusOK {
		t.Fatalf("expected 200 profile complete, got %d: %s", recProf.Code, recProf.Body.String())
	}
	if len(repo.profileCreated) != 1 || repo.profileCreated[0].ProcessingStatus != "ready" || repo.profileCreated[0].EnqueueJob {
		t.Fatalf("expected profile ready without job: %+v", repo.profileCreated)
	}

	// 6. Disguised HTML derivative -> graceful fallback to pending + enqueue job
	storage.objects[profThumb] = struct {
		size  int64
		ctype string
		head  []byte
	}{size: 200, ctype: "image/webp", head: htmlHead}
	reqFall := httptest.NewRequest(http.MethodPost, "/api/v1/profile/me/images/upload-complete",
		bytes.NewBufferString(`{"bucket":"test-bucket","object_key":"`+profObj+`","original_name":"me.png","client_processed":true,"width":1920,"height":1080}`))
	reqFall.Header.Set("Authorization", "Bearer "+memberTok)
	recFall := httptest.NewRecorder()
	h.ProfileUploadComplete(recFall, reqFall)
	if recFall.Code != http.StatusOK || repo.profileCreated[1].ProcessingStatus != "pending" || !repo.profileCreated[1].EnqueueJob {
		t.Fatalf("expected graceful fallback to pending + enqueue job, code=%d created=%+v", recFall.Code, repo.profileCreated[1])
	}

	// 7. Disguised HTML main object -> 400 UNSUPPORTED_TYPE
	storage.objects[profObj] = struct {
		size  int64
		ctype string
		head  []byte
	}{size: 200, ctype: "image/png", head: htmlHead}
	reqBad := httptest.NewRequest(http.MethodPost, "/api/v1/profile/me/images/upload-complete",
		bytes.NewBufferString(`{"bucket":"test-bucket","object_key":"`+profObj+`","original_name":"evil.png"}`))
	reqBad.Header.Set("Authorization", "Bearer "+memberTok)
	recBad := httptest.NewRecorder()
	h.ProfileUploadComplete(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest || !strings.Contains(recBad.Body.String(), "UNSUPPORTED_TYPE") {
		t.Fatalf("expected 400 UNSUPPORTED_TYPE for disguised main object, got %d: %s", recBad.Code, recBad.Body.String())
	}
}
