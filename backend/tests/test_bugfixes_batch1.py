import asyncio
import os
import uuid
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.core.config import settings
from app.core.security import hash_target
from app.models.user import VerificationChallenge
from app.providers.email.smtp import _build_html
from app.providers.qq import QqOAuthError, QqOAuthProvider
from app.services import otp as otp_service
from app.services.meal_times import busy_intervals
from app.services.schedule import parse_weeks


def test_parse_weeks_caps_huge_range():
    assert parse_weeks("1-99999999周") == list(range(1, 54))
    assert parse_weeks("1,2,999周") == [1, 2]


def test_smtp_escapes_html_fields():
    rendered = _build_html(
        subject="<script>alert(1)</script>",
        body_lines=["ok"],
        site_name='<img src=x onerror="alert(1)">',
    )
    assert "<script>" not in rendered
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in rendered
    assert "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;" in rendered


def test_busy_intervals_ignores_out_of_range_lessons():
    window = SimpleNamespace(date_from=date(2026, 9, 1), date_to=date(2026, 9, 1))
    calendar = {"term_start": "2026-09-01", "periods": [("08:00", "08:45"), ("08:55", "09:40")]}
    slots = [{"weekday": 1, "weeks": [1], "lesson_start": 99, "lesson_end": 100}]
    assert busy_intervals(window, [(slots, calendar)], []) == []


def test_qq_exchange_code_wraps_http_error(monkeypatch):
    monkeypatch.setattr(settings, "qq_app_id", "test-app-id")
    monkeypatch.setattr(settings, "qq_app_key", "test-app-key")

    async def boom(*args, **kwargs):
        raise httpx.ConnectError("boom")

    monkeypatch.setattr(httpx.AsyncClient, "get", boom)

    async def exercise():
        with pytest.raises(QqOAuthError) as exc_info:
            await QqOAuthProvider().exchange_code("code-123")
        assert exc_info.value.status_code == 502

    asyncio.run(exercise())


@pytest.mark.skipif(os.environ.get("MEAL_TEST_LOCAL_DB") != "1", reason="requires local PostgreSQL")
def test_send_otp_failure_does_not_leave_cooldown(monkeypatch):
    monkeypatch.setattr(settings, "otp_dev_mode", False)
    fake_provider = SimpleNamespace(send=AsyncMock(side_effect=RuntimeError("smtp down")))
    monkeypatch.setattr("app.providers.factory.get_email_provider", lambda: fake_provider)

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
                        target = f"fail_{uuid.uuid4().hex}@example.test"
                        with pytest.raises(RuntimeError, match="smtp down"):
                            await otp_service.send_otp(db, target, "register")

                        row = await db.scalar(
                            select(VerificationChallenge).where(
                                VerificationChallenge.target_hash == hash_target(target)
                            )
                        )
                        assert row is None
                finally:
                    await outer.rollback()
        finally:
            await engine.dispose()

    asyncio.run(exercise())
