import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api.v1.endpoints.auth import router
from app.core.config import settings
from app.core.database import get_db
from app.core.security import hash_password, hash_token, verify_password
from app.models.user import User, UserSession
from app.services.auth import create_access_token


@pytest.mark.skipif(os.environ.get("MEAL_TEST_LOCAL_DB") != "1", reason="requires local PostgreSQL")
def test_change_password_checks_credentials_and_revokes_only_own_sessions():
    async def exercise():
        assert make_url(settings.database_url).host in {"localhost", "127.0.0.1", "::1"}
        engine = create_async_engine(settings.database_url)
        try:
            async with engine.connect() as connection:
                outer = await connection.begin()
                try:
                    async with AsyncSession(bind=connection, expire_on_commit=False, join_transaction_mode="create_savepoint") as db:
                        uid, other_id = uuid.uuid4(), uuid.uuid4()
                        user = User(id=uid, username=f"change-{uid}", display_name="test", email=f"{uid}@example.test", hashed_password=hash_password("OldPass123"), status="active", is_active=True, role="member")
                        other = User(id=other_id, username=f"change-{other_id}", display_name="other", email=f"{other_id}@example.test", hashed_password=hash_password("OtherPass123"), status="active", is_active=True, role="member")
                        expires = datetime.now(timezone.utc) + timedelta(days=1)
                        own_session = UserSession(user_id=uid, refresh_token_hash=hash_token("own-token"), expires_at=expires)
                        other_session = UserSession(user_id=other_id, refresh_token_hash=hash_token("other-token"), expires_at=expires)
                        db.add_all([user, other, own_session, other_session])
                        await db.commit()

                        app = FastAPI()
                        app.include_router(router)
                        app.dependency_overrides[get_db] = lambda: db
                        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                            path = "/auth/password/change"
                            body = {"current_password": "OldPass123", "new_password": "NewPass123", "new_password_confirm": "NewPass123"}
                            assert (await client.post(path, json=body)).status_code == 401
                            client.headers["Authorization"] = f"Bearer {create_access_token(uid, 'member')}"
                            wrong = await client.post(path, json={**body, "current_password": "WrongPass123"})
                            assert wrong.status_code == 400
                            assert wrong.json()["detail"]["code"] == "INVALID_CURRENT_PASSWORD"
                            assert (await client.post(path, json={**body, "new_password_confirm": "Mismatch123"})).status_code == 422
                            assert (await client.post(path, json={**body, "new_password": "weakpass", "new_password_confirm": "weakpass"})).status_code == 422
                            assert (await client.post(path, json={**body, "new_password": "OldPass123", "new_password_confirm": "OldPass123"})).status_code == 400
                            await db.refresh(user)
                            await db.refresh(own_session)
                            assert verify_password("OldPass123", user.hashed_password)
                            assert own_session.revoked_at is None

                            response = await client.post(path, json=body)
                            assert response.status_code == 200
                            assert "max-age=0" in response.headers["set-cookie"].lower()
                            await db.refresh(user)
                            await db.refresh(own_session)
                            await db.refresh(other_session)
                            assert verify_password("NewPass123", user.hashed_password)
                            assert not verify_password("OldPass123", user.hashed_password)
                            assert own_session.revoked_at is not None
                            assert other_session.revoked_at is None
                            assert (await client.get("/auth/me")).status_code == 200
                finally:
                    await outer.rollback()
        finally:
            await engine.dispose()
    asyncio.run(exercise())
