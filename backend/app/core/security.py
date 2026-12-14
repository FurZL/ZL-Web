"""安全与密码学核心：HKDF-SHA512 域分离、AEAD 字段加密、Argon2id 密码哈希与盲索引。

- 密码使用 Argon2id（优先）或 bcrypt，支持登录成功后透明重哈希升级；
- 使用 HKDF-SHA512 从主密钥按业务域派生独立子密钥（JWT / 媒体票据 / OTP / 盲索引 / AEAD）；
- 第三方 OAuth 令牌采用 AES-256-GCM + AAD 加密落库（前缀 `enc:v1:`），兼容平滑读取存量明文；
- 验证码与刷新令牌只存带域密钥的 HMAC-SHA256 哈希，并提供双轨兼容候选值以实现零停机过渡。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
from functools import lru_cache

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.core.config import settings

_HKDF_SALT = b"furry-zjut:hkdf:v1"
_ENC_V1_PREFIX = "enc:v1:"
_AEAD_NONCE_BYTES = 12


@lru_cache(maxsize=64)
def _derive_subkey_cached(master_secret: str, domain: str, length: int) -> bytes:
    hkdf = HKDF(
        algorithm=hashes.SHA512(),
        length=length,
        salt=_HKDF_SALT,
        info=f"furry-zjut:{domain}".encode(),
    )
    return hkdf.derive(master_secret.encode("utf-8"))


def derive_subkey(domain: str, length: int = 32) -> bytes:
    """使用 HKDF-SHA512 从主密钥派生指定业务域的独立子密钥。"""
    return _derive_subkey_cached(settings.secret_key, domain, length)


def _get_argon2_hasher():
    try:
        from argon2 import PasswordHasher
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("argon2-cffi 未安装") from exc
    return PasswordHasher()


def _hash_argon2(secret: str) -> str:
    return _get_argon2_hasher().hash(secret)


def _verify_argon2(secret: str, hashed: str) -> bool:
    from argon2.exceptions import VerifyMismatchError

    try:
        return _get_argon2_hasher().verify(hashed, secret)
    except VerifyMismatchError:
        return False


def _hash_bcrypt(secret: str) -> str:
    import bcrypt

    return bcrypt.hashpw(secret.encode(), bcrypt.gensalt()).decode()


def _verify_bcrypt(secret: str, hashed: str) -> bool:
    import bcrypt

    return bcrypt.checkpw(secret.encode(), hashed.encode())


def hash_password(password: str) -> str:
    if settings.password_hash_scheme == "bcrypt":
        return _hash_bcrypt(password)
    return _hash_argon2(password)


def verify_password(password: str, hashed: str) -> bool:
    if hashed.startswith("$2"):
        return _verify_bcrypt(password, hashed)
    return _verify_argon2(password, hashed)


def password_needs_rehash(hashed: str) -> bool:
    """判断已有密码哈希是否需要在登录成功后透明升级为当前 Argon2id 参数。"""
    if settings.password_hash_scheme == "bcrypt":
        return not hashed.startswith("$2")
    if hashed.startswith("$2"):
        return True
    try:
        return _get_argon2_hasher().check_needs_rehash(hashed)
    except Exception:
        return False


def generate_token(nbytes: int = 32) -> str:
    """生成 URL 安全的随机令牌（Refresh Token / CSRF Token 等）。"""
    return secrets.token_urlsafe(nbytes)


def hash_token_legacy(token: str) -> str:
    """旧版无密钥 SHA-256 哈希，仅用于平滑迁移期的双轨兼容读取。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_token(token: str) -> str:
    """刷新令牌带域密钥 HMAC-SHA256 哈希，防止数据库泄露后被冒用或离线碰撞。"""
    key = derive_subkey("hmac:refresh_token")
    return hmac.new(key, token.encode("utf-8"), hashlib.sha256).hexdigest()


def token_hash_candidates(token: str) -> tuple[str, str]:
    """返回新旧两代令牌哈希（优先新 HMAC，兼容平滑过渡期存量 SHA-256 会话）。"""
    return (hash_token(token), hash_token_legacy(token))


def hash_target(target: str) -> str:
    """邮箱/手机号等验证码目标的带域密钥盲索引（Blind Index），防止库泄露后被字典反推手机号。"""
    key = derive_subkey("hmac:otp_target")
    return hmac.new(key, target.encode("utf-8"), hashlib.sha256).hexdigest()


def target_hash_candidates(target: str) -> tuple[str, str]:
    """返回目标盲索引与旧版裸 SHA-256 候选值，保证发布瞬间在途 OTP 与冷却无缝衔接。"""
    return (hash_target(target), hash_token_legacy(target))


def hash_code_legacy(code: str) -> str:
    """旧版直接以主密钥计算的 OTP HMAC，仅用于发布瞬间在途验证码的兼容校验。"""
    return hmac.new(
        settings.secret_key.encode("utf-8"), code.encode("utf-8"), hashlib.sha256
    ).hexdigest()


def hash_code(code: str) -> str:
    """验证码只存哈希，使用 HKDF 派生的独立 OTP 域密钥 HMAC-SHA256。"""
    key = derive_subkey("hmac:otp_code")
    return hmac.new(key, code.encode("utf-8"), hashlib.sha256).hexdigest()


def verify_code_hash(stored_hash: str, code: str) -> bool:
    """常量时间比对验证码哈希（同时兼容新域密钥与发布过渡期旧哈希）。"""
    matched_new = constant_time_equal(stored_hash, hash_code(code))
    matched_legacy = constant_time_equal(stored_hash, hash_code_legacy(code))
    return matched_new or matched_legacy


def is_encrypted_secret(value: str | None) -> bool:
    return isinstance(value, str) and value.startswith(_ENC_V1_PREFIX)


def encrypt_secret(
    plaintext: str | None,
    *,
    aad: bytes,
    domain: str = "aead:oauth_token:v1",
) -> str | None:
    """使用 AES-256-GCM + AAD 加密敏感字段，输出带版本前缀 `enc:v1:`（已加密值幂等返回）。"""
    if plaintext is None or plaintext == "":
        return plaintext
    if is_encrypted_secret(plaintext):
        return plaintext
    key = derive_subkey(domain)
    nonce = os.urandom(_AEAD_NONCE_BYTES)
    ct = AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), aad)
    encoded = base64.urlsafe_b64encode(nonce + ct).decode("ascii")
    return f"{_ENC_V1_PREFIX}{encoded}"


def decrypt_secret(
    stored: str | None,
    *,
    aad: bytes,
    domain: str = "aead:oauth_token:v1",
) -> str | None:
    """解密 `enc:v1:` 字段；非密文前缀按存量明文原样返回，实现零中断双轨兼容。"""
    if stored is None or stored == "":
        return stored
    if not is_encrypted_secret(stored):
        return stored
    raw = base64.urlsafe_b64decode(stored[len(_ENC_V1_PREFIX) :].encode("ascii"))
    if len(raw) <= _AEAD_NONCE_BYTES:
        raise ValueError("Invalid encrypted secret payload")
    nonce = raw[:_AEAD_NONCE_BYTES]
    ct = raw[_AEAD_NONCE_BYTES:]
    key = derive_subkey(domain)
    try:
        pt = AESGCM(key).decrypt(nonce, ct, aad)
    except InvalidTag as exc:
        raise ValueError("Secret authentication failed") from exc
    return pt.decode("utf-8")


def constant_time_equal(a: str, b: str) -> bool:
    return hmac.compare_digest(a, b)
