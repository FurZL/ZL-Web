package cos_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
)

func TestPhysicalKeyWithAndWithoutPrefix(t *testing.T) {
	c1 := cos.NewClient("id", "key", "ap-shanghai", "bucket-1", "")
	if got := c1.PhysicalKey("private/profiles/u1/tok"); got != "private/profiles/u1/tok" {
		t.Fatalf("unexpected key without prefix: %q", got)
	}
	c2 := cos.NewClient("id", "key", "ap-shanghai", "bucket-1", "/dev-alice/")
	if got := c2.PhysicalKey("private/profiles/u1/tok"); got != "dev-alice/private/profiles/u1/tok" {
		t.Fatalf("unexpected key with prefix: %q", got)
	}
}

func TestSignGetDeterministicFormat(t *testing.T) {
	auth := cos.SignGet(
		"AKIDtest123",
		"SECRETtest456",
		"mybucket-1250000000.cos.ap-shanghai.myqcloud.com",
		"/private/profiles/abc/file.jpg",
		"1700000000;1700000600",
	)
	for _, want := range []string{
		"q-sign-algorithm=sha1",
		"q-ak=AKIDtest123",
		"q-sign-time=1700000000;1700000600",
		"q-key-time=1700000000;1700000600",
		"q-header-list=host",
		"q-url-param-list=",
		"q-signature=",
	} {
		if !strings.Contains(auth, want) {
			t.Fatalf("missing %q in %q", want, auth)
		}
	}
}

func TestOpenStreamAnd404Mapping(t *testing.T) {
	var seenAuth, seenPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		seenPath = r.URL.Path
		if strings.HasSuffix(r.URL.Path, "missing") {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("streamed-image-bytes"))
	}))
	defer srv.Close()

	c := cos.NewClient("AKIDtest", "SECRETtest", "ap-shanghai", "bkt", "dev")
	c.EndpointOverride = srv.URL
	c.Now = func() time.Time { return time.Unix(1700000100, 0) }

	stream, err := c.OpenStream(context.Background(), "bkt", "private/profiles/u1/img1")
	if err != nil {
		t.Fatalf("OpenStream failed: %v", err)
	}
	defer stream.Body.Close()
	body, _ := io.ReadAll(stream.Body)
	if string(body) != "streamed-image-bytes" {
		t.Fatalf("unexpected body: %q", string(body))
	}
	if seenPath != "/dev/private/profiles/u1/img1" {
		t.Fatalf("unexpected path: %q", seenPath)
	}
	if !strings.HasPrefix(seenAuth, "q-sign-algorithm=sha1&q-ak=AKIDtest&") {
		t.Fatalf("unexpected auth header: %q", seenAuth)
	}

	if _, err := c.OpenStream(context.Background(), "bkt", "private/profiles/u1/missing"); err != cos.ErrNotFound {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}

func TestPutBytesSignsHeadersAndCacheControl(t *testing.T) {
	var seenMethod, seenCT, seenCC, seenAuth string
	var seenBody []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenMethod = r.Method
		seenCT = r.Header.Get("Content-Type")
		seenCC = r.Header.Get("Cache-Control")
		seenAuth = r.Header.Get("Authorization")
		seenBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	c := cos.NewClient("AKIDtest", "SECRETtest", "ap-shanghai", "bkt", "")
	c.EndpointOverride = srv.URL
	c.Now = func() time.Time { return time.Unix(1700000100, 0) }

	if err := c.PutBytes(context.Background(), "bkt", "public/gallery/derived/2026/12/a/thumb_800.webp", []byte("webp1"), "image/webp"); err != nil {
		t.Fatalf("public PutBytes failed: %v", err)
	}
	if seenMethod != http.MethodPut || seenCT != "image/webp" || seenCC != "public, max-age=31536000, immutable" || string(seenBody) != "webp1" {
		t.Fatalf("unexpected public put: method=%s ct=%s cc=%s body=%q", seenMethod, seenCT, seenCC, string(seenBody))
	}
	if !strings.Contains(seenAuth, "q-header-list=cache-control;content-length;content-type;host") {
		t.Fatalf("unexpected put auth header list: %q", seenAuth)
	}

	if err := c.PutBytes(context.Background(), "bkt", "private/profiles/u1/thumb_800/a.webp", []byte("webp2"), "image/webp"); err != nil {
		t.Fatalf("private PutBytes failed: %v", err)
	}
	if seenCC != "private, no-store" {
		t.Fatalf("private object must use private, no-store, got %q", seenCC)
	}
}

func TestPresignPutHeadAndGetHeadBytes(t *testing.T) {
	var seenRange, seenMethod string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenMethod = r.Method
		seenRange = r.Header.Get("Range")
		if r.Method == http.MethodHead {
			w.Header().Set("Content-Type", "image/webp")
			w.Header().Set("Content-Length", "12345")
			w.WriteHeader(http.StatusOK)
			return
		}
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write([]byte("RIFF\x24\x00\x00\x00WEBPextra"))
	}))
	defer srv.Close()

	c := cos.NewClient("AKIDTEST", "KEYTEST", "ap-shanghai", "my-bucket-123", "")
	c.Now = func() time.Time { return time.Unix(1798652415, 0) }

	// Official qcloud_cos parity check for fixed timestamp 1798652415 (keyTime 1798652355;1798653315)
	presigned, err := c.PresignPut("my-bucket-123", "public/gallery/original/2026/12/tok", "image/webp", 900)
	if err != nil {
		t.Fatalf("PresignPut failed: %v", err)
	}
	wantExact := "https://my-bucket-123.cos.ap-shanghai.myqcloud.com/public/gallery/original/2026/12/tok?q-sign-algorithm=sha1&q-ak=AKIDTEST&q-sign-time=1798652355%3B1798653315&q-key-time=1798652355%3B1798653315&q-header-list=content-type%3Bhost&q-url-param-list=&q-signature=2e686d4dfc90d741d743f4d84b513bddf7c131c2"
	if presigned != wantExact {
		t.Fatalf("PresignPut mismatch against official qcloud_cos:\n got: %s\nwant: %s", presigned, wantExact)
	}

	c.EndpointOverride = srv.URL
	head, err := c.HeadObject(context.Background(), "my-bucket-123", "public/gallery/original/2026/12/tok")
	if err != nil || !head.Exists || head.SizeBytes != 12345 || head.ContentType != "image/webp" || seenMethod != http.MethodHead {
		t.Fatalf("HeadObject mismatch: head=%+v err=%v method=%s", head, err, seenMethod)
	}

	raw, err := c.GetHeadBytes(context.Background(), "my-bucket-123", "public/gallery/original/2026/12/tok", 12)
	if err != nil || string(raw) != "RIFF\x24\x00\x00\x00WEBP" || seenRange != "bytes=0-11" {
		t.Fatalf("GetHeadBytes mismatch: raw=%q range=%q err=%v", string(raw), seenRange, err)
	}
}
