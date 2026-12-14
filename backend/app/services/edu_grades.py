"""教务成绩快照字段级 AEAD 加密服务（AES-256-GCM + HKDF-SHA512 独立域密钥 + AAD）。

- `edu_grade_snapshots.grades` 保持 JSONB 列类型，新写入统一封装为：
  `{"__enc": "v1", "ciphertext": "enc:v1:<base64url>"}`；
- AAD 绑定 `user_id + school_binding`，防止跨账号密文替换或篡改；
- 读取时透明兼容历史明文数组，实现零锁表、零停机平滑升级。
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

from app.core.security import decrypt_secret, encrypt_secret, is_encrypted_secret

_EDU_GRADES_DOMAIN = "aead:edu_grades:v1"
_ENC_KEY = "__enc"
_ENC_VER = "v1"
_CT_KEY = "ciphertext"


def _grade_aad(user_id: UUID, school_binding: str) -> bytes:
    return f"edu_grade_snapshots:{user_id}:{school_binding}:grades".encode()


def is_encrypted_grade_payload(stored: Any) -> bool:
    return (
        isinstance(stored, dict)
        and stored.get(_ENC_KEY) == _ENC_VER
        and is_encrypted_secret(stored.get(_CT_KEY))
    )


def encrypt_grade_rows(
    rows: list[dict[str, str]],
    *,
    user_id: UUID,
    school_binding: str,
) -> dict[str, str]:
    serialized = json.dumps(rows, ensure_ascii=False, separators=(",", ":"))
    ciphertext = encrypt_secret(
        serialized,
        aad=_grade_aad(user_id, school_binding),
        domain=_EDU_GRADES_DOMAIN,
    )
    assert isinstance(ciphertext, str)
    return {_ENC_KEY: _ENC_VER, _CT_KEY: ciphertext}


def decrypt_grade_rows(
    stored: Any,
    *,
    user_id: UUID,
    school_binding: str,
) -> list[dict[str, str]]:
    if stored is None:
        return []
    if isinstance(stored, list):
        return stored
    if is_encrypted_grade_payload(stored):
        plaintext = decrypt_secret(
            stored[_CT_KEY],
            aad=_grade_aad(user_id, school_binding),
            domain=_EDU_GRADES_DOMAIN,
        )
        if not plaintext:
            return []
        parsed = json.loads(plaintext)
        if not isinstance(parsed, list):
            raise ValueError("Invalid decrypted grade snapshot payload")
        return parsed
    raise ValueError("Unsupported grade snapshot storage format")
