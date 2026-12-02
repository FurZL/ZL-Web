import asyncio
import os
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api.deps import get_client_ip
from app.core.config import settings
from app.schemas.auth import UserOut
from app.services import auth as auth_service


def test_get_client_ip_trusts_only_loopback_proxy():
    direct_req = SimpleNamespace(
        client=SimpleNamespace(host="203.0.113.10"),
        headers={"x-real-ip": "198.51.100.1", "x-forwarded-for": "198.51.100.2"},
    )
    assert get_client_ip(direct_req) == "203.0.113.10"

    proxy_req = SimpleNamespace(
        client=SimpleNamespace(host="127.0.0.1"),
        headers={"x-real-ip": "198.51.100.1", "x-forwarded-for": "198.51.100.2, 127.0.0.1"},
    )
    assert get_client_ip(proxy_req) == "198.51.100.1"

    xff_only_req = SimpleNamespace(
        client=SimpleNamespace(host="::1"),
        headers={"x-forwarded-for": "2001:db8::1, ::1"},
    )
    assert get_client_ip(xff_only_req) == "2001:db8::1"


@pytest.mark.skipif(os.environ.get("MEAL_TEST_LOCAL_DB") != "1", reason="requires local PostgreSQL")
def test_register_and_login_record_ip_and_timestamp():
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
                        tag = uuid.uuid4().hex[:8]
                        user = await auth_service.register_user(
                            db,
                            username=f"ipuser_{tag}",
                            display_name="IP Tester",
                            email=f"ip_{tag}@example.test",
                            phone="",
                            password="TestPass123",
                            register_ip="198.51.100.25",
                        )
                        assert user.register_ip == "198.51.100.25"
                        assert user.last_login_ip is None
                        assert user.last_login_at is None

                        user.status = "active"
                        user.is_active = True
                        await db.commit()

                        await auth_service.login(
                            db,
                            account=user.username,
                            password="TestPass123",
                            client_ip="203.0.113.99",
                        )
                        await db.refresh(user)
                        assert user.register_ip == "198.51.100.25"
                        assert user.last_login_ip == "203.0.113.99"
                        assert user.last_login_at is not None

                        dumped = UserOut.model_validate(user).model_dump(mode="json")
                        assert dumped["register_ip"] == "198.51.100.25"
                        assert dumped["last_login_ip"] == "203.0.113.99"
                        assert dumped["last_login_at"] is not None
                finally:
                    await outer.rollback()
        finally:
            await engine.dispose()

    asyncio.run(exercise())
