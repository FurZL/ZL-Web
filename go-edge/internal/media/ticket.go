// Package media serves streaming private profile media (/api/v1/profile/media/{id}/{variant})
// with strict HKDF JWT ticket verification, PostgreSQL ownership/layout checks,
// and 32 KiB zero-buffering COS streaming.
package media

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"

	edgecrypto "github.com/FurZL/ZL-Web/go-edge/internal/crypto"
)

// ErrInvalidTicket indicates an invalid, expired, or mismatched media ticket.
var ErrInvalidTicket = errors.New("invalid media ticket")

// TicketClaims holds the verified claims of a profile_media JWT.
type TicketClaims struct {
	Sub     string `json:"sub"`
	Image   string `json:"image"`
	Variant string `json:"variant"`
	Scope   string `json:"scope"`
	Purpose string `json:"purpose"`
	Iat     *int64 `json:"iat"`
	Exp     *int64 `json:"exp"`
}

type jwtHeader struct {
	Alg string `json:"alg"`
}

// Verifier verifies HS256 profile_media tickets using the HKDF-SHA512 derived
// domain key ("jwt:profile_media") with dual-track fallback to raw SECRET_KEY,
// matching backend/app/services/profile_media.py.
type Verifier struct {
	domainKey []byte
	legacyKey []byte
	Now       func() time.Time
}

// NewVerifier derives the HKDF domain key once from masterSecret.
func NewVerifier(masterSecret string) (*Verifier, error) {
	subkey, err := edgecrypto.DeriveSubkey(masterSecret, "jwt:profile_media", 32)
	if err != nil {
		return nil, err
	}
	return &Verifier{
		domainKey: subkey,
		legacyKey: []byte(masterSecret),
		Now:       time.Now,
	}, nil
}

// Verify checks signature, algorithm, timestamps, and claim binding against
// the requested (imageID, variant).
func (v *Verifier) Verify(ticket, imageID, variant string) (*TicketClaims, error) {
	if v == nil || ticket == "" || (variant != "thumb" && variant != "original") {
		return nil, ErrInvalidTicket
	}
	parts := strings.Split(ticket, ".")
	if len(parts) != 3 {
		return nil, ErrInvalidTicket
	}

	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, ErrInvalidTicket
	}
	var hdr jwtHeader
	if err := json.Unmarshal(headerBytes, &hdr); err != nil || hdr.Alg != "HS256" {
		return nil, ErrInvalidTicket
	}

	sigBytes, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(sigBytes) != sha256.Size {
		return nil, ErrInvalidTicket
	}

	signingInput := parts[0] + "." + parts[1]
	if !verifyHS256(signingInput, sigBytes, v.domainKey) && !verifyHS256(signingInput, sigBytes, v.legacyKey) {
		return nil, ErrInvalidTicket
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, ErrInvalidTicket
	}
	var claims TicketClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return nil, ErrInvalidTicket
	}

	if claims.Sub == "" || claims.Iat == nil || claims.Exp == nil {
		return nil, ErrInvalidTicket
	}
	nowFn := v.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	if nowFn().Unix() > *claims.Exp {
		return nil, ErrInvalidTicket
	}
	if claims.Purpose != "profile_media" ||
		claims.Image != imageID ||
		claims.Variant != variant ||
		(claims.Scope != "owner" && claims.Scope != "public") {
		return nil, ErrInvalidTicket
	}

	return &claims, nil
}

func verifyHS256(signingInput string, sig, key []byte) bool {
	if len(key) == 0 {
		return false
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(signingInput))
	return hmac.Equal(mac.Sum(nil), sig)
}
