// Package crypto provides cryptographic primitives strictly matching
// backend/app/core/security.py (HKDF-SHA512 domain separation).
package crypto

import (
	"crypto/hkdf"
	"crypto/sha512"
)

var hkdfSalt = []byte("furry-zjut:hkdf:v1")

// DeriveSubkey derives a domain-separated subkey using HKDF-SHA512, matching
// Python backend/app/core/security.py:derive_subkey(domain, length).
func DeriveSubkey(masterSecret, domain string, length int) ([]byte, error) {
	return hkdf.Key(
		sha512.New,
		[]byte(masterSecret),
		hkdfSalt,
		"furry-zjut:"+domain,
		length,
	)
}
