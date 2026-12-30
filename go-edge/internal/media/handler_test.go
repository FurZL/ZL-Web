package media_test

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	edgecrypto "github.com/FurZL/ZL-Web/go-edge/internal/crypto"
	"github.com/FurZL/ZL-Web/go-edge/internal/media"
)

const (
	testSecret  = "unit-test-master-secret-key-32bytes!"
	testOwnerID = "11111111-2222-3333-4444-555555555555"
	testImageID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
)

func signTestJWT(t *testing.T, key []byte, alg string, claims map[string]any) string {
	t.Helper()
	hdrBytes, _ := json.Marshal(map[string]string{"alg": alg, "typ": "JWT"})
	payBytes, _ := json.Marshal(claims)
	input := base64.RawURLEncoding.EncodeToString(hdrBytes) + "." + base64.RawURLEncoding.EncodeToString(payBytes)
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(input))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return input + "." + sig
}

type fakeRepo struct {
	rec *media.Record
	err error
}

func (r *fakeRepo) FindMediaRecord(_ context.Context, _ string) (*media.Record, error) {
	if r.err != nil {
		return nil, r.err
	}
	return r.rec, nil
}

type fakeCOS struct {
	lastBucket string
	lastKey    string
	payload    []byte
	err        error
}

func (f *fakeCOS) OpenStream(_ context.Context, bucket, objectKey string) (*cos.Stream, error) {
	f.lastBucket = bucket
	f.lastKey = objectKey
	if f.err != nil {
		return nil, f.err
	}
	return &cos.Stream{
		Body:          io.NopCloser(bytes.NewReader(f.payload)),
		ContentLength: int64(len(f.payload)),
	}, nil
}

func newBaseRecord() *media.Record {
	mime := "image/jpeg"
	size := int64(1024)
	return &media.Record{
		OwnerID:          testOwnerID,
		IsDisplayable:    true,
		UserStatus:       "active",
		UserIsActive:     true,
		Bucket:           "test-bucket",
		ObjectKey:        "private/profiles/" + testOwnerID + "/tok123",
		Visibility:       "private",
		MimeType:         &mime,
		SizeBytes:        &size,
		ProcessingStatus: "ready",
		HasLayout:        true,
		LayoutIsPublic:   true,
		PublishedBlocks:  []byte(`[{"id":"blk1","type":"featured_photo","span":12,"props":{"object_key":"private/profiles/` + testOwnerID + `/tok123"}}]`),
		LayoutTheme:      []byte(`{}`),
	}
}

func serveRequest(h *media.Handler, imageID, variant, ticket string) *httptest.ResponseRecorder {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/profile/media/{image_id}/{variant}", h.Serve)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/profile/media/"+imageID+"/"+variant+"?ticket="+ticket, nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func TestOwnerAndPublicStreamingAndSecurityGuards(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	verifier, err := media.NewVerifier(testSecret)
	if err != nil {
		t.Fatal(err)
	}
	verifier.Now = func() time.Time { return now }
	subkey, err := edgecrypto.DeriveSubkey(testSecret, "jwt:profile_media", 32)
	if err != nil {
		t.Fatal(err)
	}

	makeTicket := func(key []byte, scope, variant string, exp int64) string {
		return signTestJWT(t, key, "HS256", map[string]any{
			"sub":     testOwnerID,
			"image":   testImageID,
			"variant": variant,
			"scope":   scope,
			"purpose": "profile_media",
			"iat":     now.Unix() - 10,
			"exp":     exp,
		})
	}

	// 1. Owner original streaming succeeds with strict no-store headers
	fc := &fakeCOS{payload: []byte("\xff\xd8\xff\xe0jpeg-bytes")}
	h := &media.Handler{Verifier: verifier, Repo: &fakeRepo{rec: newBaseRecord()}, COS: fc}
	rec := serveRequest(h, testImageID, "original", makeTicket(subkey, "owner", "original", now.Unix()+600))
	if rec.Code != http.StatusOK {
		t.Fatalf("owner original expected 200, got %d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Content-Type") != "image/jpeg" ||
		rec.Header().Get("Cache-Control") != "private, no-store" ||
		rec.Header().Get("X-Content-Type-Options") != "nosniff" ||
		rec.Header().Get("Referrer-Policy") != "no-referrer" ||
		!bytes.Equal(rec.Body.Bytes(), fc.payload) {
		t.Fatalf("unexpected headers/body: %v %q", rec.Header(), rec.Body.String())
	}

	// 2. Thumb variant derives thumb_800/{token}.webp and returns image/webp
	fcThumb := &fakeCOS{payload: []byte("RIFFxxxxWEBPVP8 ")}
	hThumb := &media.Handler{Verifier: verifier, Repo: &fakeRepo{rec: newBaseRecord()}, COS: fcThumb, ThumbMaxPx: 800}
	recT := serveRequest(hThumb, testImageID, "thumb", makeTicket(subkey, "public", "thumb", now.Unix()+600))
	if recT.Code != http.StatusOK || recT.Header().Get("Content-Type") != "image/webp" {
		t.Fatalf("public thumb failed: code=%d ct=%q", recT.Code, recT.Header().Get("Content-Type"))
	}
	if fcThumb.lastKey != "private/profiles/"+testOwnerID+"/thumb_800/tok123.webp" {
		t.Fatalf("wrong thumb key: %q", fcThumb.lastKey)
	}

	// 3. Dual-track legacy raw SECRET_KEY ticket still works
	recLegacy := serveRequest(h, testImageID, "original", makeTicket([]byte(testSecret), "owner", "original", now.Unix()+600))
	if recLegacy.Code != http.StatusOK {
		t.Fatalf("legacy ticket expected 200, got %d", recLegacy.Code)
	}

	// 4. Expired ticket rejected
	recExp := serveRequest(h, testImageID, "original", makeTicket(subkey, "owner", "original", now.Unix()-1))
	if recExp.Code != http.StatusNotFound {
		t.Fatalf("expired ticket expected 404, got %d", recExp.Code)
	}

	// 5. alg:none forgery rejected
	noneTok := signTestJWT(t, subkey, "none", map[string]any{
		"sub": testOwnerID, "image": testImageID, "variant": "original",
		"scope": "owner", "purpose": "profile_media", "iat": now.Unix(), "exp": now.Unix() + 600,
	})
	if serveRequest(h, testImageID, "original", noneTok).Code != http.StatusNotFound {
		t.Fatalf("alg:none must be rejected")
	}

	// 6. Public scope blocked when image is not displayable or not referenced in published_blocks
	unpubRec := newBaseRecord()
	unpubRec.PublishedBlocks = []byte(`[{"id":"blk1","type":"bio","span":12,"props":{"text":"hi"}}]`)
	hUnpub := &media.Handler{Verifier: verifier, Repo: &fakeRepo{rec: unpubRec}, COS: fc}
	if serveRequest(hUnpub, testImageID, "original", makeTicket(subkey, "public", "original", now.Unix()+600)).Code != http.StatusNotFound {
		t.Fatalf("unreferenced public photo must return 404")
	}

	// 7. Public scope allowed when referenced via theme.background_key
	bgRec := newBaseRecord()
	bgRec.PublishedBlocks = []byte(`[{"id":"blk1","type":"bio","span":12,"props":{"text":"hi"}}]`)
	bgRec.LayoutTheme = []byte(`{"background_key":"private/profiles/` + testOwnerID + `/tok123"}`)
	hBG := &media.Handler{Verifier: verifier, Repo: &fakeRepo{rec: bgRec}, COS: fc}
	if serveRequest(hBG, testImageID, "original", makeTicket(subkey, "public", "original", now.Unix()+600)).Code != http.StatusOK {
		t.Fatalf("theme.background_key photo should return 200")
	}

	// 8. Inactive user or deleted object rejected even for owner ticket
	deletedRec := newBaseRecord()
	delAt := now
	deletedRec.DeletedAt = &delAt
	hDel := &media.Handler{Verifier: verifier, Repo: &fakeRepo{rec: deletedRec}, COS: fc}
	if serveRequest(hDel, testImageID, "original", makeTicket(subkey, "owner", "original", now.Unix()+600)).Code != http.StatusNotFound {
		t.Fatalf("deleted object must return 404")
	}

	// 9. Unknown DB MIME sniffs first 512B: allows PNG, rejects HTML XSS
	unknownMime := "application/octet-stream"
	pngRec := newBaseRecord()
	pngRec.MimeType = &unknownMime
	pngBytes := append([]byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}, bytes.Repeat([]byte("A"), 700)...)
	hPNG := &media.Handler{Verifier: verifier, Repo: &fakeRepo{rec: pngRec}, COS: &fakeCOS{payload: pngBytes}}
	resPNG := serveRequest(hPNG, testImageID, "original", makeTicket(subkey, "owner", "original", now.Unix()+600))
	if resPNG.Code != http.StatusOK || resPNG.Header().Get("Content-Type") != "image/png" || !bytes.Equal(resPNG.Body.Bytes(), pngBytes) {
		t.Fatalf("sniffed PNG streaming failed: code=%d ct=%q len=%d", resPNG.Code, resPNG.Header().Get("Content-Type"), resPNG.Body.Len())
	}

	hHTML := &media.Handler{Verifier: verifier, Repo: &fakeRepo{rec: pngRec}, COS: &fakeCOS{payload: []byte("<html><script>alert(1)</script></html>")}}
	if serveRequest(hHTML, testImageID, "original", makeTicket(subkey, "owner", "original", now.Unix()+600)).Code != http.StatusNotFound {
		t.Fatalf("HTML disguised as octet-stream must be rejected with 404")
	}
}
