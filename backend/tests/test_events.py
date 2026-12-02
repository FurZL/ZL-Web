import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api.v1.endpoints.events import router
from app.core.config import settings
from app.core.database import get_db
from app.core.security import hash_password
from app.models.event import Event, EventRegistration
from app.models.user import User
from app.services.auth import create_access_token


@pytest.mark.skipif(os.environ.get("MEAL_TEST_LOCAL_DB") != "1", reason="requires local PostgreSQL")
def test_events_public_read_and_optional_auth():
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
                        uid = uuid.uuid4()
                        pub_id = uuid.uuid4()
                        draft_id = uuid.uuid4()
                        now = datetime.now(timezone.utc)

                        user = User(
                            id=uid,
                            username=f"event-{uid}",
                            display_name="event-member",
                            email=f"{uid}@example.test",
                            hashed_password=hash_password("Pass1234"),
                            status="active",
                            is_active=True,
                            role="member",
                        )
                        pub_event = Event(
                            id=pub_id,
                            title="Public Event",
                            starts_at=now + timedelta(days=1),
                            ends_at=now + timedelta(days=2),
                            status="published",
                        )
                        draft_event = Event(
                            id=draft_id,
                            title="Draft Event",
                            starts_at=now + timedelta(days=1),
                            ends_at=now + timedelta(days=2),
                            status="draft",
                        )
                        reg = EventRegistration(
                            event_id=pub_id,
                            user_id=uid,
                            status="registered",
                            idempotency_key=f"k-{uid}",
                        )
                        db.add_all([user, pub_event, draft_event, reg])
                        await db.commit()

                        app = FastAPI()
                        app.include_router(router)
                        app.dependency_overrides[get_db] = lambda: db

                        async with AsyncClient(
                            transport=ASGITransport(app=app),
                            base_url="http://test",
                        ) as client:
                            # 1. 未登录可查看公开活动列表，不返回草稿，my_status 为 None
                            anon_list = await client.get("/events/")
                            assert anon_list.status_code == 200
                            items = anon_list.json()["data"]["items"]
                            pub_item = next((i for i in items if i["id"] == str(pub_id)), None)
                            assert pub_item is not None
                            assert pub_item["my_status"] is None
                            assert all(i["id"] != str(draft_id) for i in items)

                            # 2. 未登录可查看公开活动详情，草稿仍返回 404
                            anon_detail = await client.get(f"/events/{pub_id}")
                            assert anon_detail.status_code == 200
                            assert anon_detail.json()["data"]["my_registration"] is None
                            assert (await client.get(f"/events/{draft_id}")).status_code == 404

                            # 3. 携带无效/过期 Bearer Token 仍返回 401（便于前端触发刷新）
                            invalid_resp = await client.get(
                                "/events/",
                                headers={"Authorization": "Bearer invalid-token"},
                            )
                            assert invalid_resp.status_code == 401

                            # 4. 有效登录后返回自己的报名状态
                            token = create_access_token(uid, "member")
                            auth_headers = {"Authorization": f"Bearer {token}"}
                            auth_list = await client.get("/events/", headers=auth_headers)
                            assert auth_list.status_code == 200
                            auth_item = next(
                                i for i in auth_list.json()["data"]["items"] if i["id"] == str(pub_id)
                            )
                            assert auth_item["my_status"] == "registered"

                            auth_detail = await client.get(
                                f"/events/{pub_id}", headers=auth_headers
                            )
                            assert auth_detail.status_code == 200
                            assert auth_detail.json()["data"]["my_registration"]["status"] == "registered"

                            # 5. 报名操作未登录仍返回 401
                            reg_resp = await client.post(f"/events/{pub_id}/register", json={})
                            assert reg_resp.status_code == 401
                finally:
                    await outer.rollback()
        finally:
            await engine.dispose()

    import asyncio

    asyncio.run(exercise())
