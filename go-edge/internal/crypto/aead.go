package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"strings"
)

const (
	encV1Prefix    = "enc:v1:"
	aeadNonceBytes = 12
)

var (
	// ErrInvalidCiphertext indicates a malformed or tampered enc:v1 payload.
	ErrInvalidCiphertext = errors.New("invalid encrypted secret payload")
)

// IsEncryptedSecret reports whether stored carries the enc:v1: version prefix.
func IsEncryptedSecret(stored string) bool {
	return strings.HasPrefix(stored, encV1Prefix)
}

// EncryptSecret encrypts plaintext with AES-256-GCM + AAD using an HKDF-SHA512
// domain subkey, outputting the exact "enc:v1:<urlsafe_b64(nonce||ct||tag)>"
// format produced by backend/app/core/security.py:encrypt_secret().
func EncryptSecret(masterSecret, domain, plaintext string, aad []byte) (string, error) {
	if plaintext == "" || IsEncryptedSecret(plaintext) {
		return plaintext, nil
	}
	key, err := DeriveSubkey(masterSecret, domain, 32)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, aeadNonceBytes)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, []byte(plaintext), aad)
	// Match Python base64.urlsafe_b64encode (includes "=" padding).
	return encV1Prefix + base64.URLEncoding.EncodeToString(sealed), nil
}

// DecryptSecret decrypts an "enc:v1:" payload using AES-256-GCM + AAD, matching
// backend/app/core/security.py:decrypt_secret().
func DecryptSecret(masterSecret, domain, stored string, aad []byte) (string, error) {
	if !IsEncryptedSecret(stored) {
		return "", ErrInvalidCiphertext
	}
	b64Part := stored[len(encV1Prefix):]
	raw, err := base64.URLEncoding.DecodeString(b64Part)
	if err != nil {
		// Accept unpadded URL-safe base64 defensively too.
		raw, err = base64.RawURLEncoding.DecodeString(b64Part)
		if err != nil {
			return "", ErrInvalidCiphertext
		}
	}
	if len(raw) <= aeadNonceBytes {
		return "", ErrInvalidCiphertext
	}
	key, err := DeriveSubkey(masterSecret, domain, 32)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	pt, err := gcm.Open(nil, raw[:aeadNonceBytes], raw[aeadNonceBytes:], aad)
	if err != nil {
		return "", ErrInvalidCiphertext
	}
	return string(pt), nil
}
