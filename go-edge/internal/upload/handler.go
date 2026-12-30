package upload

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/FurZL/ZL-Web/go-edge/internal/auth"
	"github.com/FurZL/ZL-Web/go-edge/internal/cos"
	"github.com/FurZL/ZL-Web/go-edge/internal/httpx"
)

const maxJSONBodyBytes = 64 << 10 // 64 KiB cap for JSON metadata payloads

// Handler serves gallery and private profile upload-intent and upload-complete
// endpoints with parallel COS HEAD + Range magic verification.
type Handler struct {
	Access                   *auth.AccessVerifier
	Repo                     Repository
	Storage                  cos.UploadStorage
	StorageProvider          string
	UploadMaxBytes           int64
	CompressedUploadMaxBytes int64
	PrivateURLTTLSeconds     int
	DisplayMaxPx             int
	ThumbMaxPx               int
	ImageMaxPixels           int64
	OnGalleryUploaded        func()
	Now                      func() time.Time
}

type galleryIntentReq struct {
	Filename         string `json:"filename"`
	MimeType         string `json:"mime_type"`
	SizeBytes        int64  `json:"size_bytes"`
	Purpose          string `json:"purpose"`
	Lossless         bool   `json:"lossless"`
	ThumbSizeBytes   *int64 `json:"thumb_size_bytes"`
	DisplaySizeBytes *int64 `json:"display_size_bytes"`
}

type galleryCompleteReq struct {
	Bucket          string   `json:"bucket"`
	ObjectKey       string   `json:"object_key"`
	Purpose         string   `json:"purpose"`
	OriginalName    *string  `json:"original_name"`
	Description     *string  `json:"description"`
	Tags            []string `json:"tags"`
	Lossless        bool     `json:"lossless"`
	ClientProcessed bool     `json:"client_processed"`
	Width           *int     `json:"width"`
	Height          *int     `json:"height"`
}

type profileIntentReq struct {
	Filename       string `json:"filename"`
	MimeType       string `json:"mime_type"`
	SizeBytes      int64  `json:"size_bytes"`
	Lossless       bool   `json:"lossless"`
	ThumbSizeBytes *int64 `json:"thumb_size_bytes"`
}

type profileCompleteReq struct {
	Bucket          string  `json:"bucket"`
	ObjectKey       string  `json:"object_key"`
	OriginalName    *string `json:"original_name"`
	Description     *string `json:"description"`
	Lossless        bool    `json:"lossless"`
	ClientProcessed bool    `json:"client_processed"`
	Width           *int    `json:"width"`
	Height          *int    `json:"height"`
}

func (h *Handler) now() time.Time {
	if h.Now != nil {
		return h.Now().UTC()
	}
	return time.Now().UTC()
}

func (h *Handler) storageProviderName() string {
	if strings.TrimSpace(h.StorageProvider) != "" {
		return h.StorageProvider
	}
	return "cos"
}

func (h *Handler) uploadMaxBytes() int64 {
	if h.UploadMaxBytes > 0 {
		return h.UploadMaxBytes
	}
	return 52_428_800
}

func (h *Handler) compressedUploadMaxBytes() int64 {
	if h.CompressedUploadMaxBytes > 0 {
		return h.CompressedUploadMaxBytes
	}
	return 15_728_640
}

func (h *Handler) presignTTL() int {
	if h.PrivateURLTTLSeconds > 0 {
		return h.PrivateURLTTLSeconds
	}
	return 900
}

func (h *Handler) displayMaxPx() int {
	if h.DisplayMaxPx > 0 {
		return h.DisplayMaxPx
	}
	return 2000
}

func (h *Handler) thumbMaxPx() int {
	if h.ThumbMaxPx > 0 {
		return h.ThumbMaxPx
	}
	return 800
}

func (h *Handler) maxPixels() int64 {
	if h.ImageMaxPixels > 0 {
		return h.ImageMaxPixels
	}
	return 40_000_000
}

// GalleryUploadIntent handles POST /api/v1/images/upload-intent.
func (h *Handler) GalleryUploadIntent(w http.ResponseWriter, r *http.Request) {
	user, ok := h.authenticate(w, r, true)
	if !ok {
		return
	}
	var body galleryIntentReq
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if body.Filename == "" || body.MimeType == "" || body.SizeBytes <= 0 {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "上传参数不完整")
		return
	}
	purpose := body.Purpose
	if purpose == "" {
		purpose = "gallery"
	}
	h.handleIntent(w, user, purpose, body.MimeType, body.SizeBytes, body.Lossless, body.ThumbSizeBytes, body.DisplaySizeBytes)
}

// ProfileUploadIntent handles POST /api/v1/profile/me/images/upload-intent.
func (h *Handler) ProfileUploadIntent(w http.ResponseWriter, r *http.Request) {
	user, ok := h.authenticate(w, r, false)
	if !ok {
		return
	}
	var body profileIntentReq
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if body.Filename == "" || body.MimeType == "" || body.SizeBytes <= 0 {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "上传参数不完整")
		return
	}
	h.handleIntent(w, user, "profile", body.MimeType, body.SizeBytes, body.Lossless, body.ThumbSizeBytes, nil)
}

func (h *Handler) handleIntent(
	w http.ResponseWriter,
	user *UserInfo,
	purpose string,
	rawMime string,
	sizeBytes int64,
	lossless bool,
	thumbSizeBytes *int64,
	displaySizeBytes *int64,
) {
	mime := strings.ToLower(strings.TrimSpace(rawMime))
	if !IsAllowedMIME(mime) {
		httpx.WriteDetailError(w, http.StatusBadRequest, "UNSUPPORTED_TYPE", "仅支持 JPG / PNG / WebP / GIF / AVIF 图片")
		return
	}

	maxBytes, ok := h.resolveUploadLimit(w, user.Role, lossless)
	if !ok {
		return
	}
	if sizeBytes <= 0 || sizeBytes > maxBytes {
		limitMB := maxBytes / 1024 / 1024
		if limitMB < 1 {
			limitMB = 1
		}
		httpx.WriteDetailError(w, http.StatusBadRequest, "FILE_TOO_LARGE", fmt.Sprintf("文件大小超限（最大 %dMB）", limitMB))
		return
	}

	if thumbSizeBytes != nil && (*thumbSizeBytes <= 0 || *thumbSizeBytes > ThumbDerivativeMaxBytes) {
		httpx.WriteDetailError(w, http.StatusBadRequest, "FILE_TOO_LARGE", "缩略图体积超限（最大 2MB）")
		return
	}
	if displaySizeBytes != nil && (*displaySizeBytes <= 0 || *displaySizeBytes > DisplayDerivativeMaxBytes) {
		httpx.WriteDetailError(w, http.StatusBadRequest, "FILE_TOO_LARGE", "展示图体积超限（最大 8MB）")
		return
	}

	objectKey, visibility, err := h.generateObjectKey(purpose, user.ID)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusBadRequest, "INVALID_PURPOSE", err.Error())
		return
	}

	bucket := h.Storage.DefaultBucket()
	ttl := h.presignTTL()
	uploadURL, err := h.Storage.PresignPut(bucket, objectKey, mime, ttl)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "生成上传凭证失败")
		return
	}

	resp := map[string]any{
		"storage_provider": h.storageProviderName(),
		"bucket":           bucket,
		"object_key":       objectKey,
		"visibility":       visibility,
		"upload_url":       uploadURL,
		"expires_in":       ttl,
		"cache_control":    cacheControlForVisibility(visibility),
	}

	if thumbSizeBytes != nil && (purpose == "gallery" || purpose == "profile") {
		var thumbKey string
		if purpose == "gallery" {
			thumbKey, err = cos.DeriveThumbKey(objectKey, h.thumbMaxPx())
		} else {
			thumbKey, err = cos.DeriveProfileThumbKey(objectKey, h.thumbMaxPx())
		}
		if err == nil {
			if thumbURL, err := h.Storage.PresignPut(bucket, thumbKey, "image/webp", ttl); err == nil {
				resp["thumb_object_key"] = thumbKey
				resp["thumb_upload_url"] = thumbURL
			}
		}
	}

	if displaySizeBytes != nil && purpose == "gallery" {
		if displayKey, err := cos.DeriveDisplayKey(objectKey, h.displayMaxPx()); err == nil {
			if displayURL, err := h.Storage.PresignPut(bucket, displayKey, "image/webp", ttl); err == nil {
				resp["display_object_key"] = displayKey
				resp["display_upload_url"] = displayURL
			}
		}
	}

	httpx.WriteOK(w, http.StatusOK, resp)
}

// GalleryUploadComplete handles POST /api/v1/images/upload-complete.
func (h *Handler) GalleryUploadComplete(w http.ResponseWriter, r *http.Request) {
	user, ok := h.authenticate(w, r, true)
	if !ok {
		return
	}
	var body galleryCompleteReq
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if body.ObjectKey == "" {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "缺少 object_key")
		return
	}
	if !validDims(body.Width, body.Height) {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "图片尺寸参数无效")
		return
	}

	purpose := body.Purpose
	if purpose == "" {
		purpose = "gallery"
	}
	var validPrefix string
	switch purpose {
	case "gallery":
		validPrefix = "public/gallery/original/"
	case "profile":
		validPrefix = fmt.Sprintf("private/profiles/%s/", user.ID)
	default:
		httpx.WriteDetailError(w, http.StatusBadRequest, "INVALID_PURPOSE", "不支持的用途: "+purpose)
		return
	}
	if !strings.HasPrefix(body.ObjectKey, validPrefix) || strings.Contains(body.ObjectKey, "..") {
		httpx.WriteDetailError(w, http.StatusBadRequest, "INVALID_KEY", "无效的对象 Key")
		return
	}

	maxBytes, ok := h.resolveUploadLimit(w, user.Role, body.Lossless)
	if !ok {
		return
	}

	bucket := h.Storage.DefaultBucket()
	verifyCtx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	ver, httpStatus, errCode, errMsg := h.verifyUploadedObjects(
		verifyCtx,
		bucket,
		body.ObjectKey,
		purpose,
		maxBytes,
		body.ClientProcessed && purpose == "gallery",
		body.Width,
		body.Height,
	)
	cancel()
	if httpStatus != 0 {
		httpx.WriteDetailError(w, httpStatus, errCode, errMsg)
		return
	}

	origName := lastSegment(body.ObjectKey)
	if body.OriginalName != nil && *body.OriginalName != "" {
		origName = *body.OriginalName
	}
	sanitizedName := SanitizeFilename(origName)

	cleanTags := make([]string, 0, len(body.Tags))
	for _, t := range body.Tags {
		if trimmed := strings.TrimSpace(t); trimmed != "" {
			cleanTags = append(cleanTags, trimmed)
		}
	}
	var tagStr *string
	if len(cleanTags) > 0 {
		joined := strings.Join(cleanTags, ",")
		tagStr = &joined
	}

	visibility := "private"
	modStatus := "pending"
	isPublic := false
	if purpose == "gallery" {
		visibility = "public"
		modStatus = "approved"
		isPublic = true
	}
	procStatus := "pending"
	var storedW, storedH *int
	if ver.derivativesReady {
		procStatus = "ready"
		storedW = body.Width
		storedH = body.Height
	}

	var mimePtr *string
	if ver.mainMIME != "" {
		m := ver.mainMIME
		mimePtr = &m
	}

	dbCtx, cancelDB := context.WithTimeout(r.Context(), 5*time.Second)
	rec, err := h.Repo.CreateGalleryImage(dbCtx, CreateGalleryParams{
		UserID:           user.ID,
		Provider:         h.storageProviderName(),
		Bucket:           bucket,
		ObjectKey:        body.ObjectKey,
		Visibility:       visibility,
		MimeType:         mimePtr,
		SizeBytes:        ver.mainSize,
		ProcessingStatus: procStatus,
		OriginalNameB64:  sanitizedName,
		Tags:             tagStr,
		Description:      body.Description,
		Width:            storedW,
		Height:           storedH,
		ModerationStatus: modStatus,
		IsPublic:         isPublic,
		EnqueueJob:       purpose == "gallery" && !ver.derivativesReady,
	})
	cancelDB()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存图片元数据失败")
		return
	}

	if purpose == "gallery" && h.OnGalleryUploaded != nil {
		h.OnGalleryUploaded()
	}

	var displayURL, thumbURL any
	if ver.derivativesReady {
		if dk, err := cos.DeriveDisplayKey(body.ObjectKey, h.displayMaxPx()); err == nil {
			displayURL = h.Storage.PublicURL(bucket, dk)
		}
		if tk, err := cos.DeriveThumbKey(body.ObjectKey, h.thumbMaxPx()); err == nil {
			thumbURL = h.Storage.PublicURL(bucket, tk)
		}
	}

	title := "未命名"
	if body.Description != nil && *body.Description != "" {
		title = *body.Description
	}
	var avatarURL any
	if user.AvatarURL != nil && *user.AvatarURL != "" {
		if strings.HasPrefix(*user.AvatarURL, "public/avatars/") {
			avatarURL = h.Storage.PublicURL(bucket, *user.AvatarURL)
		} else {
			avatarURL = *user.AvatarURL
		}
	}

	httpx.WriteOK(w, http.StatusOK, map[string]any{
		"id":                  rec.ImageID,
		"url":                 h.Storage.PublicURL(bucket, body.ObjectKey),
		"display_url":         displayURL,
		"thumb_url":           thumbURL,
		"object_key":          body.ObjectKey,
		"original_name":       sanitizedName,
		"title":               title,
		"description":         body.Description,
		"tags":                cleanTags,
		"photographer":        user.DisplayName,
		"photographer_avatar": avatarURL,
		"moderation_status":   modStatus,
		"is_public":           isPublic,
		"width":               storedW,
		"height":              storedH,
		"uploaded_at":         rec.CreatedAt.UTC().Format("2006-01-02T15:04:05.999999+00:00"),
		"processing_status":   procStatus,
	})
}

// ProfileUploadComplete handles POST /api/v1/profile/me/images/upload-complete.
func (h *Handler) ProfileUploadComplete(w http.ResponseWriter, r *http.Request) {
	user, ok := h.authenticate(w, r, false)
	if !ok {
		return
	}
	var body profileCompleteReq
	if !decodeJSONBody(w, r, &body) {
		return
	}
	if body.ObjectKey == "" {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "缺少 object_key")
		return
	}
	if !validDims(body.Width, body.Height) {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "图片尺寸参数无效")
		return
	}

	validPrefix := fmt.Sprintf("private/profiles/%s/", user.ID)
	if !strings.HasPrefix(body.ObjectKey, validPrefix) || strings.Contains(body.ObjectKey, "..") {
		httpx.WriteDetailError(w, http.StatusBadRequest, "INVALID_KEY", "无效的对象 Key")
		return
	}

	maxBytes, ok := h.resolveUploadLimit(w, user.Role, body.Lossless)
	if !ok {
		return
	}

	defaultBucket := h.Storage.DefaultBucket()
	if body.Bucket != "" && body.Bucket != defaultBucket {
		httpx.WriteDetailError(w, http.StatusBadRequest, "INVALID_BUCKET", "无效的存储桶")
		return
	}
	targetBucket := defaultBucket

	verifyCtx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	ver, httpStatus, errCode, errMsg := h.verifyUploadedObjects(
		verifyCtx,
		targetBucket,
		body.ObjectKey,
		"profile",
		maxBytes,
		body.ClientProcessed,
		body.Width,
		body.Height,
	)
	cancel()
	if httpStatus != 0 {
		httpx.WriteDetailError(w, httpStatus, errCode, errMsg)
		return
	}

	origName := lastSegment(body.ObjectKey)
	if body.OriginalName != nil && *body.OriginalName != "" {
		origName = *body.OriginalName
	}
	sanitizedName := SanitizeFilename(origName)

	procStatus := "pending"
	var storedW, storedH *int
	if ver.derivativesReady {
		procStatus = "ready"
		storedW = body.Width
		storedH = body.Height
	}
	var mimePtr *string
	if ver.mainMIME != "" {
		m := ver.mainMIME
		mimePtr = &m
	}

	dbCtx, cancelDB := context.WithTimeout(r.Context(), 5*time.Second)
	imageID, err := h.Repo.CreateProfileImage(dbCtx, CreateProfileParams{
		UserID:           user.ID,
		Provider:         h.storageProviderName(),
		Bucket:           targetBucket,
		ObjectKey:        body.ObjectKey,
		MimeType:         mimePtr,
		SizeBytes:        ver.mainSize,
		ProcessingStatus: procStatus,
		OriginalNameB64:  sanitizedName,
		Description:      body.Description,
		Width:            storedW,
		Height:           storedH,
		EnqueueJob:       !ver.derivativesReady,
	})
	cancelDB()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存私有图片失败")
		return
	}

	httpx.WriteOK(w, http.StatusOK, map[string]any{
		"id":            imageID,
		"original_name": sanitizedName,
	})
}

type verificationResult struct {
	mainSize         int64
	mainMIME         string
	derivativesReady bool
}

type derivSpec struct {
	key      string
	maxBytes int64
}

// verifyUploadedObjects executes COS HEAD and Range 0-511 magic checks
// concurrently in parallel goroutines so upload-complete finishes in ~1 RTT.
func (h *Handler) verifyUploadedObjects(
	ctx context.Context,
	bucket, objectKey, purpose string,
	maxBytes int64,
	checkDerivatives bool,
	width, height *int,
) (verificationResult, int, string, string) {
	var mainHead cos.ObjectHead
	var mainHeadErr error
	var mainMagicBytes []byte
	var mainMagicErr error

	var derivSpecs []derivSpec
	dimsOK := true
	if width != nil && height != nil {
		if int64(*width)*int64(*height) > h.maxPixels() {
			dimsOK = false
		}
	}
	if checkDerivatives && dimsOK {
		if purpose == "gallery" {
			dk, err1 := cos.DeriveDisplayKey(objectKey, h.displayMaxPx())
			tk, err2 := cos.DeriveThumbKey(objectKey, h.thumbMaxPx())
			if err1 == nil && err2 == nil {
				derivSpecs = []derivSpec{
					{key: dk, maxBytes: DisplayDerivativeMaxBytes},
					{key: tk, maxBytes: ThumbDerivativeMaxBytes},
				}
			}
		} else if purpose == "profile" {
			if tk, err := cos.DeriveProfileThumbKey(objectKey, h.thumbMaxPx()); err == nil {
				derivSpecs = []derivSpec{
					{key: tk, maxBytes: ThumbDerivativeMaxBytes},
				}
			}
		}
	}

	type derivOutcome struct {
		head     cos.ObjectHead
		headErr  error
		magic    []byte
		magicErr error
	}
	derivResults := make([]derivOutcome, len(derivSpecs))

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		mainHead, mainHeadErr = h.Storage.HeadObject(ctx, bucket, objectKey)
	}()
	go func() {
		defer wg.Done()
		mainMagicBytes, mainMagicErr = h.Storage.GetHeadBytes(ctx, bucket, objectKey, 512)
	}()

	for i, spec := range derivSpecs {
		idx := i
		sp := spec
		wg.Add(2)
		go func() {
			defer wg.Done()
			derivResults[idx].head, derivResults[idx].headErr = h.Storage.HeadObject(ctx, bucket, sp.key)
		}()
		go func() {
			defer wg.Done()
			derivResults[idx].magic, derivResults[idx].magicErr = h.Storage.GetHeadBytes(ctx, bucket, sp.key, 64)
		}()
	}
	wg.Wait()

	if mainHeadErr != nil {
		return verificationResult{}, http.StatusBadGateway, "STORAGE_ERROR", "校验对象存储文件失败，请稍后重试"
	}
	if !mainHead.Exists {
		return verificationResult{}, http.StatusBadRequest, "OBJECT_NOT_FOUND", "对象不存在，请重新上传"
	}
	if mainHead.SizeBytes <= 0 || mainHead.SizeBytes > maxBytes {
		limitMB := maxBytes / 1024 / 1024
		if limitMB < 1 {
			limitMB = 1
		}
		return verificationResult{}, http.StatusBadRequest, "FILE_TOO_LARGE", fmt.Sprintf("文件大小超限（最大 %dMB）", limitMB)
	}

	detectedMIME := mainHead.ContentType
	if mainMagicErr == nil && mainMagicBytes != nil {
		m, ok := SniffImageMIME(mainMagicBytes)
		if !ok {
			return verificationResult{}, http.StatusBadRequest, "UNSUPPORTED_TYPE", "文件内容不是受支持的图片格式"
		}
		detectedMIME = m
	} else if mainMagicErr != nil && !errors.Is(mainMagicErr, cos.ErrNotFound) {
		return verificationResult{}, http.StatusBadGateway, "STORAGE_ERROR", "校验图片内容失败，请稍后重试"
	} else if errors.Is(mainMagicErr, cos.ErrNotFound) {
		return verificationResult{}, http.StatusBadRequest, "OBJECT_NOT_FOUND", "对象不存在，请重新上传"
	}

	derivativesReady := checkDerivatives && dimsOK && len(derivSpecs) > 0
	if derivativesReady {
		for i, spec := range derivSpecs {
			out := derivResults[i]
			if out.headErr != nil || !out.head.Exists || out.head.SizeBytes <= 0 || out.head.SizeBytes > spec.maxBytes {
				derivativesReady = false
				break
			}
			if out.magicErr != nil || out.magic == nil {
				derivativesReady = false
				break
			}
			if dm, ok := SniffImageMIME(out.magic); !ok || dm != "image/webp" {
				derivativesReady = false
				break
			}
		}
	}

	return verificationResult{
		mainSize:         mainHead.SizeBytes,
		mainMIME:         detectedMIME,
		derivativesReady: derivativesReady,
	}, 0, "", ""
}

func (h *Handler) authenticate(w http.ResponseWriter, r *http.Request, requireGalleryUpload bool) (*UserInfo, bool) {
	tok, ok := auth.ParseBearer(r.Header.Get("Authorization"))
	if !ok {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "NOT_AUTHENTICATED", "请先登录")
		return nil, false
	}
	userID, err := h.Access.Decode(tok)
	if err != nil {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "登录已失效，请重新登录")
		return nil, false
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	user, err := h.Repo.GetUser(ctx, userID)
	cancel()
	if err != nil {
		httpx.WriteDetailError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "服务器内部错误")
		return nil, false
	}
	if user == nil || user.Status != "active" || !user.IsActive {
		httpx.WriteDetailError(w, http.StatusUnauthorized, "INVALID_TOKEN", "账号不可用")
		return nil, false
	}
	if requireGalleryUpload && !HasGalleryUploadPermission(user.Role) {
		httpx.WriteDetailError(w, http.StatusForbidden, "FORBIDDEN", "缺少权限: gallery.image.upload.public")
		return nil, false
	}
	return user, true
}

func (h *Handler) resolveUploadLimit(w http.ResponseWriter, role string, lossless bool) (int64, bool) {
	if lossless {
		if !HasLosslessPermission(role) {
			httpx.WriteDetailError(w, http.StatusForbidden, "LOSSLESS_UPLOAD_FORBIDDEN", "仅摄影师和管理员可上传无损原图")
			return 0, false
		}
		return h.uploadMaxBytes(), true
	}
	maxB := h.uploadMaxBytes()
	compB := h.compressedUploadMaxBytes()
	if compB < maxB {
		return compB, true
	}
	return maxB, true
}

func (h *Handler) generateObjectKey(purpose, userID string) (string, string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", "", err
	}
	tok := hex.EncodeToString(raw[:])
	now := h.now()
	switch purpose {
	case "gallery":
		return fmt.Sprintf("public/gallery/original/%04d/%02d/%s", now.Year(), int(now.Month()), tok), "public", nil
	case "profile":
		return fmt.Sprintf("private/profiles/%s/%s", userID, tok), "private", nil
	default:
		return "", "", fmt.Errorf("不支持的用途: %s", purpose)
	}
}

func decodeJSONBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	defer func() { _ = r.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxJSONBodyBytes+1))
	if err != nil {
		httpx.WriteDetailError(w, http.StatusBadRequest, "INVALID_JSON", "无法读取请求体")
		return false
	}
	if len(raw) > maxJSONBodyBytes {
		httpx.WriteDetailError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "请求体过大")
		return false
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		httpx.WriteDetailError(w, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "请求 JSON 格式不正确")
		return false
	}
	return true
}

func validDims(w, h *int) bool {
	if w != nil && (*w < 1 || *w > 32768) {
		return false
	}
	if h != nil && (*h < 1 || *h > 32768) {
		return false
	}
	return true
}

func lastSegment(key string) string {
	if idx := strings.LastIndexByte(key, '/'); idx >= 0 {
		return key[idx+1:]
	}
	return key
}

func cacheControlForVisibility(visibility string) string {
	if visibility == "public" {
		return "public, max-age=31536000, immutable"
	}
	return "private, no-store"
}
