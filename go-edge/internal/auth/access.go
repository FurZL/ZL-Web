// Package auth verifies HS256 access tokens identically to
// backend/app/services/auth.py:decode_access_token() and backend/app/api/deps.py.
package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"

	edgecrypto "github.com/FurZL/ZL-Web/go-edge/internal/crypto"
)

var (
	// ErrInvalidToken indicates a malformed, expired, or wrong-purpose JWT.
	ErrInvalidToken = errors.New("invalid access token")
	uuidRegex       = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

type jwtHeader struct {
	Alg string `json:"alg"`
}

// AccessVerifier verifies Bearer access tokens with HKDF domain key ("jwt:access")
// plus dual-track fallback to raw SECRET_KEY and optional legacy cutoff.
type AccessVerifier struct {
	domainKey                []byte
	legacyKey                []byte
	legacyIssuedBeforeCutoff int64
	accessTTLSeconds         int64
	Now                      func() time.Time
}

// NewAccessVerifier constructs a verifier from the shared master SECRET_KEY.
func NewAccessVerifier(masterSecret string, legacyCutoff int64, accessTTLMinutes int) (*AccessVerifier, error) {
	subkey, err := edgecrypto.DeriveSubkey(masterSecret, "jwt:access", 32)
	if err != nil {
		return nil, err
	}
	if accessTTLMinutes <= 0 {
		accessTTLMinutes = 15
	}
	return &AccessVerifier{
		domainKey:                subkey,
		legacyKey:                []byte(masterSecret),
		legacyIssuedBeforeCutoff: legacyCutoff,
		accessTTLSeconds:         int64(accessTTLMinutes) * 60,
		Now:                      time.Now,
	}, nil
}

// Decode verifies token signature, expiry, purpose, and returns canonical lowercase user UUID.
func (v *AccessVerifier) Decode(token string) (string, error) {
	if v == nil || token == "" {
		return "", ErrInvalidToken
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "", ErrInvalidToken
	}

	hdrBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", ErrInvalidToken
	}
	var hdr jwtHeader
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil || hdr.Alg != "HS256" {
		return "", ErrInvalidToken
	}

	sigBytes, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sigBytes) != sha256.Size {
		return "", ErrInvalidToken
	}

	signingInput := parts[0] + "." + parts[1]
	if !verifyHS256(signingInput, sigBytes, v.domainKey) && !verifyHS256(signingInput, sigBytes, v.legacyKey) {
		return "", ErrInvalidToken
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", ErrInvalidToken
	}
	var raw map[string]any
	if err := json.Unmarshal(payloadBytes, &raw); err != nil || raw == nil {
		return "", ErrInvalidToken
	}

	sub, ok := raw["sub"].(string)
	if !ok || !uuidRegex.MatchString(sub) {
		return "", ErrInvalidToken
	}
	exp, ok := asInt64(raw["exp"])
	if !ok {
		return "", ErrInvalidToken
	}

	nowFn := v.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn().Unix()
	if now > exp {
		return "", ErrInvalidToken
	}

	purposeVal, hasPurpose := raw["purpose"]
	if p, ok := purposeVal.(string); !ok || p != "access" {
		// Legacy grayscale fallback matching backend/app/services/auth.py.
		iat, hasIat := asInt64(raw["iat"])
		legacyOK := !hasPurpose &&
			v.legacyIssuedBeforeCutoff > 0 &&
			hasIat &&
			iat <= v.legacyIssuedBeforeCutoff &&
			iat < exp &&
			exp <= iat+v.accessTTLSeconds &&
			now <= v.legacyIssuedBeforeCutoff+v.accessTTLSeconds
		if !legacyOK {
			return "", ErrInvalidToken
		}
	}

	return strings.ToLower(sub), nil
}

// ParseBearer extracts the token from an Authorization: Bearer <token> header.
func ParseBearer(authHeader string) (string, bool) {
	if authHeader == "" {
		return "", false
	}
	parts := strings.SplitN(strings.TrimSpace(authHeader), " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", false
	}
	tok := strings.TrimSpace(parts[1])
	if tok == "" {
		return "", false
	}
	return tok, true
}

func verifyHS256(signingInput string, sig, key []byte) bool {
	if len(key) == 0 {
		return false
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(signingInput))
	return hmac.Equal(mac.Sum(nil), sig)
}

func asInt64(v any) (int64, bool) {
	f, ok := v.(float64)
	if !ok {
		return 0, false
	}
	i := int64(f)
	if float64(i) != f {
		return 0, false
	}
	return i, true
}
