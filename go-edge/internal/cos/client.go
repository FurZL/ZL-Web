// Package cos implements a zero-CGO streaming Tencent Cloud COS V5 GET client.
package cos

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ErrNotFound signals that COS returned 404 or 403 for the requested key.
var ErrNotFound = errors.New("cos object not found")

// Stream represents an open streaming GET response from COS.
type Stream struct {
	Body          io.ReadCloser
	ContentLength int64
	ContentType   string
}

// Fetcher opens a streaming read of a COS object.
type Fetcher interface {
	OpenStream(ctx context.Context, bucket, objectKey string) (*Stream, error)
}

// ObjectHead holds metadata returned by a COS HEAD request.
type ObjectHead struct {
	Exists      bool
	SizeBytes   int64
	ContentType string
}

// ObjectStore supports bounded downloads and signed uploads for background workers.
type ObjectStore interface {
	GetBytes(ctx context.Context, bucket, objectKey string, maxBytes int64) ([]byte, error)
	PutBytes(ctx context.Context, bucket, objectKey string, data []byte, contentType string) error
}

// UploadStorage supports presigned direct PUTs, HEAD verification, and Range
// header sniffing for client-compressed upload endpoints.
type UploadStorage interface {
	DefaultBucket() string
	PublicURL(bucket, objectKey string) string
	PresignPut(bucket, objectKey, contentType string, expiresIn int) (string, error)
	HeadObject(ctx context.Context, bucket, objectKey string) (ObjectHead, error)
	GetHeadBytes(ctx context.Context, bucket, objectKey string, maxBytes int) ([]byte, error)
}

// Client performs signed COS V5 HTTPS streaming GET requests.
type Client struct {
	SecretID   string
	SecretKey  string
	Region     string
	Bucket     string
	DevPrefix  string
	PublicBase string
	HTTPClient *http.Client
	Now        func() time.Time
	// EndpointOverride allows tests to direct requests to an httptest.Server.
	EndpointOverride string
}

// NewClient constructs a pooled HTTPS streaming COS client.
func NewClient(secretID, secretKey, region, bucket, devPrefix string) *Client {
	transport := &http.Transport{
		MaxIdleConns:        32,
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     60 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second,
	}
	return &Client{
		SecretID:   strings.TrimSpace(secretID),
		SecretKey:  strings.TrimSpace(secretKey),
		Region:     strings.TrimSpace(region),
		Bucket:     strings.TrimSpace(bucket),
		DevPrefix:  strings.Trim(strings.TrimSpace(devPrefix), "/"),
		HTTPClient: &http.Client{Transport: transport},
		Now:        time.Now,
	}
}

// Configured reports whether minimum COS credentials are available.
func (c *Client) Configured() bool {
	return c != nil && c.SecretID != "" && c.SecretKey != "" && c.Region != "" && c.Bucket != ""
}

// PhysicalKey applies COS_DEV_PREFIX identically to backend/app/providers/storage/cos.py.
func (c *Client) PhysicalKey(logicalKey string) string {
	cleaned := strings.TrimLeft(logicalKey, "/")
	if c.DevPrefix == "" {
		return cleaned
	}
	return c.DevPrefix + "/" + cleaned
}

// PublicURL builds the public CDN or COS URL matching
// backend/app/providers/storage/cos.py:CosStorageProvider.public_url().
func (c *Client) PublicURL(bucket, objectKey string) string {
	physKey := c.PhysicalKey(objectKey)
	base := strings.TrimRight(strings.TrimSpace(c.PublicBase), "/")
	if base != "" && !strings.Contains(base, "example.com") {
		return base + "/" + physKey
	}
	resolvedBucket := strings.TrimSpace(bucket)
	if resolvedBucket == "" {
		resolvedBucket = c.Bucket
	}
	return fmt.Sprintf("https://%s.cos.%s.myqcloud.com/%s", resolvedBucket, c.Region, physKey)
}

// OpenStream initiates a signed HTTPS GET to COS and returns the live response stream.
func (c *Client) OpenStream(ctx context.Context, bucket, objectKey string) (*Stream, error) {
	if !c.Configured() && c.EndpointOverride == "" {
		return nil, errors.New("cos client not configured")
	}
	resolvedBucket := bucket
	if resolvedBucket == "" {
		resolvedBucket = c.Bucket
	}
	physKey := c.PhysicalKey(objectKey)
	uriPath := "/" + physKey

	host := fmt.Sprintf("%s.cos.%s.myqcloud.com", resolvedBucket, c.Region)
	rawURL := "https://" + host + encodePathSegments(uriPath)
	if c.EndpointOverride != "" {
		rawURL = strings.TrimRight(c.EndpointOverride, "/") + encodePathSegments(uriPath)
		if u, err := url.Parse(rawURL); err == nil && u.Host != "" {
			host = u.Host
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Host = host

	nowFn := c.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn().Unix()
	keyTime := fmt.Sprintf("%d;%d", now-60, now+600)
	if c.SecretID != "" && c.SecretKey != "" {
		req.Header.Set("Authorization", SignGet(c.SecretID, c.SecretKey, host, uriPath, keyTime))
	}

	httpClient := c.HTTPClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusForbidden {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		return nil, ErrNotFound
	}
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
		return nil, fmt.Errorf("cos unexpected status %d", resp.StatusCode)
	}

	return &Stream{
		Body:          resp.Body,
		ContentLength: resp.ContentLength,
		ContentType:   resp.Header.Get("Content-Type"),
	}, nil
}

// GetBytes downloads an object up to maxBytes (rejecting oversized payloads).
func (c *Client) GetBytes(ctx context.Context, bucket, objectKey string, maxBytes int64) ([]byte, error) {
	stream, err := c.OpenStream(ctx, bucket, objectKey)
	if err != nil {
		return nil, err
	}
	defer func() { _ = stream.Body.Close() }()

	if maxBytes <= 0 {
		maxBytes = 52_428_800
	}
	if stream.ContentLength > maxBytes {
		return nil, fmt.Errorf("cos object exceeds maxBytes (%d > %d)", stream.ContentLength, maxBytes)
	}
	data, err := io.ReadAll(io.LimitReader(stream.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("cos object exceeds maxBytes (%d)", maxBytes)
	}
	return data, nil
}

// PutBytes uploads a derived object with Tencent Cloud COS V5 signature and the
// same Cache-Control policy as backend/app/providers/storage/cos.py.
func (c *Client) PutBytes(ctx context.Context, bucket, objectKey string, data []byte, contentType string) error {
	if !c.Configured() && c.EndpointOverride == "" {
		return errors.New("cos client not configured")
	}
	resolvedBucket := bucket
	if resolvedBucket == "" {
		resolvedBucket = c.Bucket
	}
	physKey := c.PhysicalKey(objectKey)
	uriPath := "/" + physKey

	host := fmt.Sprintf("%s.cos.%s.myqcloud.com", resolvedBucket, c.Region)
	rawURL := "https://" + host + encodePathSegments(uriPath)
	if c.EndpointOverride != "" {
		rawURL = strings.TrimRight(c.EndpointOverride, "/") + encodePathSegments(uriPath)
		if u, err := url.Parse(rawURL); err == nil && u.Host != "" {
			host = u.Host
		}
	}

	cacheControl := "public, max-age=31536000, immutable"
	if strings.HasPrefix(strings.TrimLeft(objectKey, "/"), "private/") {
		cacheControl = "private, no-store"
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, rawURL, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Host = host
	req.ContentLength = int64(len(data))
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Cache-Control", cacheControl)

	nowFn := c.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn().Unix()
	keyTime := fmt.Sprintf("%d;%d", now-60, now+600)
	if c.SecretID != "" && c.SecretKey != "" {
		req.Header.Set("Authorization", SignRequest(
			c.SecretID,
			c.SecretKey,
			http.MethodPut,
			uriPath,
			map[string]string{
				"host":           host,
				"content-length": strconv.Itoa(len(data)),
				"content-type":   contentType,
				"cache-control":  cacheControl,
			},
			keyTime,
		))
	}

	httpClient := c.HTTPClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("cos put unexpected status %d", resp.StatusCode)
	}
	return nil
}

// DefaultBucket returns the configured COS bucket name.
func (c *Client) DefaultBucket() string {
	if c == nil {
		return ""
	}
	return c.Bucket
}

// PresignPut generates a Tencent Cloud COS V5 presigned PUT URL signing
// Content-Type and Host, byte-for-byte compatible with qcloud_cos
// CosS3Client.get_presigned_url(Method="PUT", Headers={"Content-Type": ...}).
func (c *Client) PresignPut(bucket, objectKey, contentType string, expiresIn int) (string, error) {
	if !c.Configured() && c.EndpointOverride == "" {
		return "", errors.New("cos client not configured")
	}
	resolvedBucket := strings.TrimSpace(bucket)
	if resolvedBucket == "" {
		resolvedBucket = c.Bucket
	}
	if expiresIn <= 0 {
		expiresIn = 900
	}

	physKey := c.PhysicalKey(objectKey)
	uriPath := "/" + physKey
	host := fmt.Sprintf("%s.cos.%s.myqcloud.com", resolvedBucket, c.Region)
	baseURL := fmt.Sprintf("https://%s%s", host, encodePathSegments(uriPath))
	if c.EndpointOverride != "" {
		baseURL = strings.TrimRight(c.EndpointOverride, "/") + encodePathSegments(uriPath)
		if u, err := url.Parse(baseURL); err == nil && u.Host != "" {
			host = u.Host
		}
	}

	nowFn := c.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn().Unix()
	keyTime := fmt.Sprintf("%d;%d", now-60, now+int64(expiresIn))

	authStr := SignRequest(
		c.SecretID,
		c.SecretKey,
		http.MethodPut,
		uriPath,
		map[string]string{
			"content-type": contentType,
			"host":         host,
		},
		keyTime,
	)
	// Query-string form encodes ';' as '%3B' identical to qcloud_cos.
	queryAuth := strings.ReplaceAll(authStr, ";", "%3B")
	return baseURL + "?" + queryAuth, nil
}

// HeadObject performs a signed COS V5 HEAD request to verify existence and size.
func (c *Client) HeadObject(ctx context.Context, bucket, objectKey string) (ObjectHead, error) {
	if !c.Configured() && c.EndpointOverride == "" {
		return ObjectHead{}, errors.New("cos client not configured")
	}
	resolvedBucket := strings.TrimSpace(bucket)
	if resolvedBucket == "" {
		resolvedBucket = c.Bucket
	}

	physKey := c.PhysicalKey(objectKey)
	uriPath := "/" + physKey
	host := fmt.Sprintf("%s.cos.%s.myqcloud.com", resolvedBucket, c.Region)
	rawURL := fmt.Sprintf("https://%s%s", host, encodePathSegments(uriPath))
	if c.EndpointOverride != "" {
		rawURL = strings.TrimRight(c.EndpointOverride, "/") + encodePathSegments(uriPath)
		if u, err := url.Parse(rawURL); err == nil && u.Host != "" {
			host = u.Host
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodHead, rawURL, nil)
	if err != nil {
		return ObjectHead{}, err
	}
	req.Host = host

	nowFn := c.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn().Unix()
	keyTime := fmt.Sprintf("%d;%d", now-60, now+300)
	if c.SecretID != "" && c.SecretKey != "" {
		req.Header.Set("Authorization", SignRequest(
			c.SecretID,
			c.SecretKey,
			http.MethodHead,
			uriPath,
			map[string]string{"host": strings.ToLower(host)},
			keyTime,
		))
	}

	httpClient := c.HTTPClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return ObjectHead{}, err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusForbidden {
		return ObjectHead{Exists: false}, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ObjectHead{}, fmt.Errorf("cos head unexpected status %d", resp.StatusCode)
	}
	size := resp.ContentLength
	if size < 0 {
		if parsed, err := strconv.ParseInt(strings.TrimSpace(resp.Header.Get("Content-Length")), 10, 64); err == nil {
			size = parsed
		}
	}
	return ObjectHead{
		Exists:      true,
		SizeBytes:   size,
		ContentType: strings.TrimSpace(resp.Header.Get("Content-Type")),
	}, nil
}

// GetHeadBytes fetches at most the first maxBytes of a COS object using a
// Range GET request for magic-byte MIME verification without downloading the body.
func (c *Client) GetHeadBytes(ctx context.Context, bucket, objectKey string, maxBytes int) ([]byte, error) {
	if !c.Configured() && c.EndpointOverride == "" {
		return nil, errors.New("cos client not configured")
	}
	if maxBytes <= 0 {
		maxBytes = 512
	}
	resolvedBucket := strings.TrimSpace(bucket)
	if resolvedBucket == "" {
		resolvedBucket = c.Bucket
	}

	physKey := c.PhysicalKey(objectKey)
	uriPath := "/" + physKey
	host := fmt.Sprintf("%s.cos.%s.myqcloud.com", resolvedBucket, c.Region)
	rawURL := fmt.Sprintf("https://%s%s", host, encodePathSegments(uriPath))
	if c.EndpointOverride != "" {
		rawURL = strings.TrimRight(c.EndpointOverride, "/") + encodePathSegments(uriPath)
		if u, err := url.Parse(rawURL); err == nil && u.Host != "" {
			host = u.Host
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Host = host
	req.Header.Set("Range", fmt.Sprintf("bytes=0-%d", maxBytes-1))

	nowFn := c.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn().Unix()
	keyTime := fmt.Sprintf("%d;%d", now-60, now+300)
	if c.SecretID != "" && c.SecretKey != "" {
		req.Header.Set("Authorization", SignGet(c.SecretID, c.SecretKey, host, uriPath, keyTime))
	}

	httpClient := c.HTTPClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		return nil, ErrNotFound
	}
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		return nil, fmt.Errorf("cos range get unexpected status %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, int64(maxBytes)))
}

// SignGet computes the Tencent Cloud COS XML API V5 Authorization header
// (q-sign-algorithm=sha1) for a GET request signing the Host header.
func SignGet(secretID, secretKey, host, uriPathname, keyTime string) string {
	return SignRequest(secretID, secretKey, http.MethodGet, uriPathname, map[string]string{
		"host": strings.ToLower(host),
	}, keyTime)
}

// SignRequest computes the Tencent Cloud COS XML API V5 Authorization header
// for any HTTP method and signed header map, matching qcloud_cos CosS3Auth.
func SignRequest(secretID, secretKey, method, uriPathname string, headers map[string]string, keyTime string) string {
	signKey := hmacSHA1Hex(secretKey, keyTime)

	type kv struct{ k, v string }
	pairs := make([]kv, 0, len(headers))
	for k, v := range headers {
		pairs = append(pairs, kv{
			k: strings.ToLower(cosURIEncode(k)),
			v: cosURIEncode(v),
		})
	}
	sort.Slice(pairs, func(i, j int) bool { return pairs[i].k < pairs[j].k })

	headerKeys := make([]string, len(pairs))
	headerKVs := make([]string, len(pairs))
	for i, p := range pairs {
		headerKeys[i] = p.k
		headerKVs[i] = p.k + "=" + p.v
	}
	headerList := strings.Join(headerKeys, ";")
	httpHeaders := strings.Join(headerKVs, "&")

	httpString := strings.ToLower(method) + "\n" + uriPathname + "\n\n" + httpHeaders + "\n"
	sum := sha1.Sum([]byte(httpString))
	stringToSign := "sha1\n" + keyTime + "\n" + hex.EncodeToString(sum[:]) + "\n"
	signature := hmacSHA1Hex(signKey, stringToSign)

	return fmt.Sprintf(
		"q-sign-algorithm=sha1&q-ak=%s&q-sign-time=%s&q-key-time=%s&q-header-list=%s&q-url-param-list=&q-signature=%s",
		secretID, keyTime, keyTime, headerList, signature,
	)
}

func hmacSHA1Hex(key, msg string) string {
	mac := hmac.New(sha1.New, []byte(key))
	_, _ = mac.Write([]byte(msg))
	return hex.EncodeToString(mac.Sum(nil))
}

// cosURIEncode implements RFC 3986 percent-encoding (uppercase hex, matching
// qcloud_cos urllib.parse.quote(s, '-_.~')).
func cosURIEncode(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') ||
			ch == '-' || ch == '_' || ch == '.' || ch == '~' {
			b.WriteByte(ch)
		} else {
			fmt.Fprintf(&b, "%%%02X", ch)
		}
	}
	return b.String()
}

func encodePathSegments(uriPath string) string {
	parts := strings.Split(uriPath, "/")
	for i, part := range parts {
		parts[i] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}
