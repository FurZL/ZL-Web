import asyncio
import os
import uuid

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api.v1.endpoints.auth import router as auth_router
from app.core.config import settings
from app.core.database import get_db
from app.core.security import hash_password
from app.models.user import User
from app.schemas.auth import UserOut
from app.services.auth import create_access_token


@pytest.mark.skipif(os.environ.get("MEAL_TEST_LOCAL_DB") != "1", reason="requires local PostgreSQL")
def test_user_uid_auto_increments_and_serializes():
    async def exercise():
        assert make_url(settings.database_url).host in {"localhost", "127.0.0.1", "::1"}
        engine = create_async_engine(settings.database_url)
        try:
            async with engine.connect() as connection:
                outer = await connection.begin()
                try:
                    async with AsyncSession(
                        bind=connection,
                        expire_on_commit=False,
                        join_transaction_mode="create_savepoint",
                    ) as db:
                        u1_id, u2_id = uuid.uuid4(), uuid.uuid4()
                        u1 = User(
                            id=u1_id,
                            username=f"uid1-{u1_id}",
                            display_name="first",
                            email=f"{u1_id}@example.test",
                            hashed_password=hash_password("Pass1234"),
                            status="active",
                            is_active=True,
                            role="member",
                        )
                        db.add(u1)
                        await db.flush()
                        await db.refresh(u1)

                        u2 = User(
                            id=u2_id,
                            username=f"uid2-{u2_id}",
                            display_name="second",
                            email=f"{u2_id}@example.test",
                            hashed_password=hash_password("Pass1234"),
                            status="active",
                            is_active=True,
                            role="member",
                        )
                        db.add(u2)
                        await db.commit()
                        await db.refresh(u2)

                        assert isinstance(u1.uid, int) and u1.uid >= 1
                        assert u2.uid == u1.uid + 1

                        dumped = UserOut.model_validate(u1).model_dump(mode="json")
                        assert dumped["uid"] == u1.uid

                        app = FastAPI()
                        app.include_router(auth_router)
                        app.dependency_overrides[get_db] = lambda: db
                        async with AsyncClient(
                            transport=ASGITransport(app=app),
                            base_url="http://test",
                        ) as client:
                            token = create_access_token(u1_id, "member")
                            me_resp = await client.get(
                                "/auth/me",
                                headers={"Authorization": f"Bearer {token}"},
                            )
                            assert me_resp.status_code == 200
                            assert me_resp.json()["data"]["uid"] == u1.uid
                finally:
                    await outer.rollback()
        finally:
            await engine.dispose()

    asyncio.run(exercise())
