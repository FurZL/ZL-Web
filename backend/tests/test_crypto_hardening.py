"""密码学加固测试：HKDF-SHA512 域分离、AES-256-GCM/AAD、盲索引、双轨兼容与重哈希。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest
from argon2 import PasswordHasher

from app.core.config import settings
from app.core.security import (
    decrypt_secret,
    derive_subkey,
    encrypt_secret,
    hash_code,
    hash_code_legacy,
    hash_password,
    hash_target,
    hash_token,
    hash_token_legacy,
    is_encrypted_secret,
    password_needs_rehash,
    target_hash_candidates,
    token_hash_candidates,
    verify_code_hash,
    verify_password,
)
from app.services.auth import create_access_token, decode_access_token
from app.services.edu_grades import (
    decrypt_grade_rows,
    encrypt_grade_rows,
    is_encrypted_grade_payload,
)
from app.services.third_party_auth import decrypt_third_party_token, encrypt_third_party_token


def test_hkdf_domain_separation_and_master_binding(monkeypatch):
    k_access = derive_subkey("jwt:access")
    k_media = derive_subkey("jwt:profile_media")
    k_oauth = derive_subkey("aead:oauth_token:v1")
    k_otp = derive_subkey("hmac:otp_code")

    assert len(k_access) == 32
    assert len({k_access, k_media, k_oauth, k_otp}) == 4
    assert derive_subkey("jwt:access") == k_access

    monkeypatch.setattr(settings, "secret_key", "another-master-secret-for-test")
    assert derive_subkey("jwt:access") != k_access


def test_aead_oauth_token_encryption_aad_and_legacy_passthrough():
    uid = uuid.uuid4()
    other_uid = uuid.uuid4()
    plain = "vds_live_access_token_example_123456"

    enc1 = encrypt_third_party_token(plain, user_id=uid, provider="vds", field="access_token")
    enc2 = encrypt_third_party_token(plain, user_id=uid, provider="vds", field="access_token")
    assert enc1 is not None and enc2 is not None
    assert is_encrypted_secret(enc1)
    assert enc1 != enc2  # 每次随机 96-bit nonce
    assert plain not in enc1

    # 幂等保护：对已加密值再次加密不会二次套壳
    enc_again = encrypt_third_party_token(
        enc1, user_id=uid, provider="vds", field="access_token"
    )
    assert enc_again == enc1

    # 正常解密
    dec = decrypt_third_party_token(
        enc1, user_id=uid, provider="vds", field="access_token"
    )
    assert dec == plain

    # AAD 防跨账号、跨渠道、跨字段密文替换
    with pytest.raises(ValueError):
        decrypt_third_party_token(enc1, user_id=other_uid, provider="vds", field="access_token")
    with pytest.raises(ValueError):
        decrypt_third_party_token(enc1, user_id=uid, provider="qq", field="access_token")
    with pytest.raises(ValueError):
        decrypt_third_party_token(enc1, user_id=uid, provider="vds", field="refresh_token")

    # 篡改密文认证标签拦截
    tampered = enc1[:-2] + ("AA" if not enc1.endswith("AA") else "BB")
    with pytest.raises(ValueError):
        decrypt_third_party_token(tampered, user_id=uid, provider="vds", field="access_token")

    # 存量未加密明文零中断双轨兼容读取
    legacy_dec = decrypt_third_party_token(
        "legacy_plain_token", user_id=uid, provider="qq", field="access_token"
    )
    assert legacy_dec == "legacy_plain_token"
    assert encrypt_secret(None, aad=b"x") is None
    assert decrypt_secret(None, aad=b"x") is None


def test_blind_index_and_dual_track_token_otp_hashes():
    raw_refresh = "refresh-token-sample-xyz"
    h_new, h_legacy = token_hash_candidates(raw_refresh)
    assert h_new == hash_token(raw_refresh)
    assert h_legacy == hash_token_legacy(raw_refresh)
    assert h_new != h_legacy
    assert len(h_new) == 64

    phone = "+8613800138000"
    t_new, t_legacy = target_hash_candidates(phone)
    assert t_new == hash_target(phone)
    assert t_legacy == hash_token_legacy(phone)
    assert t_new != t_legacy
    assert t_new != hash_token(phone)

    code = "482913"
    assert hash_code(code) != hash_code_legacy(code)
    assert verify_code_hash(hash_code(code), code) is True
    assert verify_code_hash(hash_code_legacy(code), code) is True
    assert verify_code_hash(hash_code(code), "000000") is False


def test_access_jwt_domain_isolation_and_legacy_fallback():
    uid = uuid.uuid4()
    token = create_access_token(uid, "member")

    # 新签发的 Access Token 不能被旧主密钥或媒体子密钥直接解码
    with pytest.raises(jwt.InvalidSignatureError):
        jwt.decode(token, settings.secret_key, algorithms=["HS256"])
    with pytest.raises(jwt.InvalidSignatureError):
        jwt.decode(token, derive_subkey("jwt:profile_media"), algorithms=["HS256"])

    decoded = decode_access_token(token)
    assert decoded["sub"] == str(uid)
    assert decoded["role"] == "member"

    # 发布过渡期兼容：旧主密钥签发的未过期 Access Token 仍可平滑解码
    now = datetime.now(UTC)
    legacy_token = jwt.encode(
        {
            "sub": str(uid),
            "role": "member",
            "purpose": "access",
            "iat": now,
            "exp": now + timedelta(minutes=5),
        },
        settings.secret_key,
        algorithm="HS256",
    )
    assert decode_access_token(legacy_token)["sub"] == str(uid)


def test_argon2_rehash_detection():
    # 旧版弱参数 Argon2id 或遗留 bcrypt 前缀均应触发透明重哈希
    weak_argon2 = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash("SecretPass123")
    assert verify_password("SecretPass123", weak_argon2) is True
    assert password_needs_rehash(weak_argon2) is True
    assert password_needs_rehash("$2b$12$placeholderlegacybcrypthashstring") is True

    fresh_argon2 = hash_password("SecretPass123")
    assert verify_password("SecretPass123", fresh_argon2) is True
    assert password_needs_rehash(fresh_argon2) is False


def test_edu_grade_snapshot_aead_encryption_domain_and_aad():
    uid = uuid.uuid4()
    other_uid = uuid.uuid4()
    binding = "a" * 64
    other_binding = "b" * 64
    rows = [
        {
            "year": "2025-2026",
            "semester": "1",
            "course_code": "CS101",
            "course_name": "密码学导论",
            "credits": "3.0",
            "score": "96",
            "grade_point": "4.6",
        }
    ]

    enc1 = encrypt_grade_rows(rows, user_id=uid, school_binding=binding)
    enc2 = encrypt_grade_rows(rows, user_id=uid, school_binding=binding)
    assert is_encrypted_grade_payload(enc1)
    assert enc1["__enc"] == "v1"
    assert enc1["ciphertext"] != enc2["ciphertext"]
    assert "密码学导论" not in enc1["ciphertext"]
    assert "96" not in enc1["ciphertext"]

    # 正常解密
    assert decrypt_grade_rows(enc1, user_id=uid, school_binding=binding) == rows

    # 独立 HKDF 域密钥隔离（不可用 OAuth 令牌域密钥解密）
    assert derive_subkey("aead:edu_grades:v1") != derive_subkey("aead:oauth_token:v1")
    with pytest.raises(ValueError):
        decrypt_secret(
            enc1["ciphertext"],
            aad=f"edu_grade_snapshots:{uid}:{binding}:grades".encode(),
            domain="aead:oauth_token:v1",
        )

    # AAD 防跨账号、防篡改 school_binding 密文替换
    with pytest.raises(ValueError):
        decrypt_grade_rows(enc1, user_id=other_uid, school_binding=binding)
    with pytest.raises(ValueError):
        decrypt_grade_rows(enc1, user_id=uid, school_binding=other_binding)

    # 兼容存量明文列表双轨读取
    assert decrypt_grade_rows(rows, user_id=uid, school_binding=binding) == rows
    assert decrypt_grade_rows(None, user_id=uid, school_binding=binding) == []
