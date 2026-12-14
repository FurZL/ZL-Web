"""幂等加密存量第三方 OAuth 令牌（AES-256-GCM + AAD）。

用法：
    python scripts/encrypt_third_party_tokens.py
"""

from __future__ import annotations

import asyncio

from sqlalchemy import select

from app.core.database import async_session_factory
from app.core.security import is_encrypted_secret
from app.models.third_party import UserThirdParty
from app.services.third_party_auth import encrypt_third_party_token


async def run() -> None:
    total = 0
    encrypted_rows = 0
    async with async_session_factory() as db:
        rows = (await db.scalars(select(UserThirdParty))).all()
        total = len(rows)
        for row in rows:
            changed = False
            if row.access_token and not is_encrypted_secret(row.access_token):
                row.access_token = encrypt_third_party_token(
                    row.access_token,
                    user_id=row.user_id,
                    provider=row.provider,
                    field="access_token",
                )
                changed = True
            if row.refresh_token and not is_encrypted_secret(row.refresh_token):
                row.refresh_token = encrypt_third_party_token(
                    row.refresh_token,
                    user_id=row.user_id,
                    provider=row.provider,
                    field="refresh_token",
                )
                changed = True
            if changed:
                encrypted_rows += 1
        if encrypted_rows:
            await db.commit()
    print(f"ENCRYPT_THIRD_PARTY_DONE total={total} upgraded={encrypted_rows}")


if __name__ == "__main__":
    asyncio.run(run())
