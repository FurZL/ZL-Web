import asyncio
import os
import uuid

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api.deps import get_current_user
from app.api.v1.endpoints import grade_snapshot
from app.core.config import settings
from app.core.database import get_db
from app.models.edu_grades import EduGradeSnapshot
from app.models.user import User
from app.services.edu_grades import is_encrypted_grade_payload


@pytest.mark.skipif(
    os.environ.get("MEAL_TEST_LOCAL_DB") != "1", reason="requires migrated local PostgreSQL"
)
def test_private_snapshot_ownership_and_atomic_replace():
    async def exercise():
        assert make_url(settings.database_url).host in {"localhost", "127.0.0.1", "::1"}
        engine = create_async_engine(settings.database_url)
        try:
            async with engine.connect() as conn:
                outer = await conn.begin()
                try:
                    async with AsyncSession(
                        conn, join_transaction_mode="create_savepoint", expire_on_commit=False
                    ) as db:
                        app = FastAPI()
                        app.include_router(grade_snapshot.router)
                        accounts = []
                        for _ in range(2):
                            name = uuid.uuid4().hex
                            accounts.append(
                                User(
                                    username=name,
                                    email=name + "@example.test",
                                    display_name="测试",
                                    hashed_password="test",
                                    status="active",
                                    is_active=True,
                                )
                            )
                        db.add_all(accounts)
                        await db.flush()
                        current = accounts[0]
                        app.dependency_overrides[get_current_user] = lambda: current
                        app.dependency_overrides[get_db] = lambda: db
                        url = "/educlient/grade-snapshot"
                        row = dict(
                            year="2025",
                            semester="一",
                            course_code="C1",
                            course_name="模拟课",
                            credits="1",
                            score="0",
                            grade_point="0",
                        )
                        body = dict(
                            owner_id=str(current.id),
                            base_revision=0,
                            school_binding="a" * 64,
                            grades=[row],
                        )
                        async with AsyncClient(
                            transport=ASGITransport(app=app), base_url="http://test"
                        ) as api:
                            assert (await api.get(url)).json()["data"]["synced_at"] is None
                            saved = await api.put(url, json=body)
                            assert (
                                saved.status_code == 200 and saved.json()["data"]["revision"] == 1
                            )
                            assert saved.headers["cache-control"] == "private, no-store"
                            raw_snap = await db.get(EduGradeSnapshot, current.id)
                            assert raw_snap is not None
                            assert is_encrypted_grade_payload(raw_snap.grades)
                            assert "模拟课" not in str(raw_snap.grades)
                            assert (await api.put(url, json=body)).status_code == 409
                            assert (
                                await api.put(
                                    url,
                                    json={**body, "base_revision": 1, "school_binding": "b" * 64},
                                )
                            ).status_code == 409
                            assert (
                                await api.put(
                                    url, json={**body, "grades": [{"unrecognized": "field"}]}
                                )
                            ).status_code == 422
                            current = accounts[1]
                            assert (await api.put(url, json=body)).status_code == 403
                            assert (await api.get(url)).json()["data"]["grades"] == []
                            current = accounts[0]
                            cached = (await api.get(url)).json()["data"]
                            assert cached["grades"] == [row] and "school_binding" not in cached
                            empty = await api.put(
                                url, json={**body, "base_revision": 1, "grades": []}
                            )
                            assert (
                                empty.json()["data"]["grades"] == []
                                and empty.json()["data"]["revision"] == 2
                            )
                finally:
                    await outer.rollback()
        finally:
            await engine.dispose()

    asyncio.run(exercise())
