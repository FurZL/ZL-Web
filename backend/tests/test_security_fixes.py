import asyncio
import json
import os
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Request
from pydantic import ValidationError
from sqlalchemy.dialects import postgresql

from app.api.deps import rate_limit
from app.api.v1.endpoints import auth as auth_endpoints
from app.core.config import Settings, settings
from app.core.security import hash_code, hash_target, hash_token, verify_password
from app.models.event import Event
from app.models.user import User, UserSession, VerificationChallenge
from app.services import audit as audit_service
from app.services import auth as auth_service
from app.services import event as event_service
from app.services import otp as otp_service
from app.services import third_party_auth


def _make_request(
    *,
    client: tuple[str, int] | None = ("127.0.0.1", 12345),
    headers: list[tuple[bytes, bytes]] | None = None,
    method: str = "POST",
) -> Request:
    async def _dummy_endpoint():
        return None

    scope = {
        "type": "http",
        "method": method,
        "path": "/test",
        "headers": headers or [],
        "client": client,
        "endpoint": _dummy_endpoint,
    }
    return Request(scope)


def test_rate_limit_uses_get_client_ip(monkeypatch):
    seen_keys: list[str] = []

    class _FakePipe:
        def incr(self, key: str):
            seen_keys.append(key)

        def expire(self, key: str, ttl: int):
            pass

        async def execute(self):
            return [1, True]

    class _FakeRedis:
        @asynccontextmanager
        async def pipeline(self, transaction: bool = True):
            yield _FakePipe()

    monkeypatch.setattr("app.api.deps.redis", _FakeRedis())

    dep = rate_limit("test_scope", 5, 60)

    async def exercise():
        req_proxied = _make_request(
            client=("127.0.0.1", 9000),
            headers=[(b"x-real-ip", b"203.0.113.42")],
        )
        await dep(req_proxied)

        req_no_client = _make_request(client=None)
        await dep(req_no_client)

    asyncio.run(exercise())
    assert len(seen_keys) == 2
    assert seen_keys[0].startswith("ratelimit:test_scope:203.0.113.42:")
    assert seen_keys[1].startswith("ratelimit:test_scope:unknown:")


def test_forgot_password_requires_captcha(monkeypatch):
    async def _always_false(_token: str) -> bool:
        return False

    async def _always_true(_token: str) -> bool:
        return True

    called_with: list[tuple[str, str]] = []

    async def _fake_send_otp(_db, *, target: str, purpose: str):
        called_with.append((target, purpose))
        return {"sent": True, "channel": "email", "expires_in": 600}

    monkeypatch.setattr(auth_endpoints, "send_otp", _fake_send_otp)

    async def exercise():
        monkeypatch.setattr(auth_endpoints, "check_verification_token", _always_false)
        body_missing = auth_endpoints._PasswordForgotBody(target="user@example.com")
        with pytest.raises(HTTPException) as exc:
            await auth_endpoints.forgot_password(body=body_missing, db=None)  # type: ignore[arg-type]
        assert exc.value.status_code == 400
        assert exc.value.detail["code"] == "CAPTCHA_REQUIRED"

        monkeypatch.setattr(auth_endpoints, "check_verification_token", _always_true)
        body_ok = auth_endpoints._PasswordForgotBody(
            target="user@example.com",
            verification_token="valid-token",
        )
        resp = await auth_endpoints.forgot_password(body=body_ok, db=None)  # type: ignore[arg-type]
        assert resp["success"] is True
        assert resp["data"]["sent"] is True

    asyncio.run(exercise())
    assert called_with == [("user@example.com", "reset")]


def test_reset_password_generic_error_no_404_enumeration(monkeypatch):
    async def _find_none(_db, _account: str):
        return None

    monkeypatch.setattr(auth_service, "_find_by_account", _find_none)

    async def exercise():
        with pytest.raises(auth_service.AuthError) as exc:
            await auth_service.reset_password(
                None,  # type: ignore[arg-type]
                target="nonexistent@example.com",
                new_password="NewPassword123",
            )
        assert exc.value.status_code == 400
        assert exc.value.code == "RESET_FAILED"

    asyncio.run(exercise())


def test_reset_password_uses_find_by_account_and_revokes_sessions(monkeypatch):
    user = User(
        id=uuid.uuid4(),
        username="alice",
        display_name="Alice",
        email="alice@example.com",
        hashed_password="old",
        status="active",
        is_active=True,
        role="member",
    )
    found_accounts: list[str] = []
    revoked_users: list[uuid.UUID] = []
    committed = False

    async def _fake_find(_db, account: str):
        found_accounts.append(account)
        return user

    async def _fake_revoke(_db, user_id: uuid.UUID, **_kwargs):
        revoked_users.append(user_id)

    class _FakeDb:
        async def commit(self):
            nonlocal committed
            committed = True

    monkeypatch.setattr(auth_service, "_find_by_account", _fake_find)
    monkeypatch.setattr(auth_service, "revoke_all_sessions", _fake_revoke)

    async def exercise():
        await auth_service.reset_password(
            _FakeDb(),  # type: ignore[arg-type]
            target="Alice@Example.com",
            new_password="NewPassword123",
        )

    asyncio.run(exercise())
    assert found_accounts == ["Alice@Example.com"]
    assert committed is True
    assert revoked_users == [user.id]
    assert verify_password("NewPassword123", user.hashed_password)


def test_third_party_auth_uses_atomic_getdel(monkeypatch):
    store: dict[str, str] = {}
    getdel_calls: list[str] = []

    class _AtomicRedisOnly:
        async def getdel(self, key: str):
            getdel_calls.append(key)
            return store.pop(key, None)

    monkeypatch.setattr(third_party_auth, "redis", _AtomicRedisOnly())

    async def exercise():
        store["oauth:state:s1"] = json.dumps({"provider": "qq"})
        store["oauth:pending:p1"] = json.dumps({"provider": "vds", "provider_user_id": "u1"})

        state_data = await third_party_auth.take_oauth_state("s1")
        assert state_data == {"provider": "qq"}
        assert await third_party_auth.take_oauth_state("s1") is None

        pending_data = await third_party_auth.take_pending_oauth("p1")
        assert pending_data == {"provider": "vds", "provider_user_id": "u1"}
        assert await third_party_auth.take_pending_oauth("p1") is None

    asyncio.run(exercise())
    assert getdel_calls == [
        "oauth:state:s1",
        "oauth:state:s1",
        "oauth:pending:p1",
        "oauth:pending:p1",
    ]


def test_verify_otp_locks_challenge_with_for_update():
    captured_stmts = []
    challenge = VerificationChallenge(
        target_hash=hash_target("user@example.com"),
        purpose="reset",
        channel="email",
        code_hash=hash_code("123456"),
        provider="dev",
        status="pending",
        attempts=0,
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
    )

    class _FakeScalarsResult:
        def first(self):
            return challenge

    class _FakeDb:
        async def scalars(self, stmt):
            captured_stmts.append(stmt)
            return _FakeScalarsResult()

        async def commit(self):
            pass

    async def exercise():
        await otp_service.verify_otp(
            _FakeDb(),  # type: ignore[arg-type]
            target="user@example.com",
            purpose="reset",
            code="123456",
        )

    asyncio.run(exercise())
    assert len(captured_stmts) == 1
    sql = str(captured_stmts[0].compile(dialect=postgresql.dialect()))
    assert "FOR UPDATE" in sql
    assert challenge.status == "consumed"


def test_config_rejects_insecure_production_defaults():
    with pytest.raises(ValidationError):
        Settings(app_env="production", secret_key="replace-me", otp_dev_mode=False)

    with pytest.raises(ValidationError):
        Settings(app_env="production", secret_key="strong-prod-secret", otp_dev_mode=True)

    prod_ok = Settings(app_env="production", secret_key="strong-prod-secret", otp_dev_mode=False)
    assert prod_ok.is_production is True

    dev_ok = Settings(app_env="development", secret_key="replace-me", otp_dev_mode=True)
    assert dev_ok.is_production is False


def test_audit_admin_mutation_uses_get_client_ip():
    async def exercise():
        sync_session = SimpleNamespace(info={})
        fake_db = SimpleNamespace(sync_session=sync_session)
        fake_user = SimpleNamespace(id=uuid.uuid4())

        # Avoid SQLAlchemy event.listen failing on SimpleNamespace by patching event
        orig_listen = audit_service.event.listen
        orig_remove = audit_service.event.remove
        audit_service.event.listen = lambda *a, **kw: None
        audit_service.event.remove = lambda *a, **kw: None
        try:
            req_proxied = _make_request(
                client=("127.0.0.1", 8080),
                headers=[(b"x-real-ip", b"198.51.100.77")],
                method="POST",
            )
            gen = audit_service.audit_admin_mutation(req_proxied, fake_user, fake_db)
            await anext(gen)
            assert sync_session.info["admin_audit"]["ip_masked"] == "198.51.*.*"
            await gen.aclose()

            req_no_client = _make_request(client=None, method="POST")
            gen2 = audit_service.audit_admin_mutation(req_no_client, fake_user, fake_db)
            await anext(gen2)
            assert sync_session.info["admin_audit"]["ip_masked"] is None
            await gen2.aclose()
        finally:
            audit_service.event.listen = orig_listen
            audit_service.event.remove = orig_remove

    asyncio.run(exercise())


def test_event_register_idempotency_key_scoped_to_event_and_user():
    event_id = uuid.uuid4()
    user_id = uuid.uuid4()
    fake_event = Event(
        id=event_id,
        title="Test Event",
        starts_at=datetime.now(timezone.utc) + timedelta(days=1),
        ends_at=datetime.now(timezone.utc) + timedelta(days=1, hours=2),
        capacity=10,
        status="published",
    )
    fake_user = SimpleNamespace(id=user_id)
    captured_scalars_sql: list[str] = []
    scalar_calls = 0

    class _EmptyScalarsResult:
        def first(self):
            return None

    class _FakeDb:
        async def scalar(self, _stmt):
            nonlocal scalar_calls
            scalar_calls += 1
            if scalar_calls == 1:
                return fake_event
            return 0

        async def scalars(self, stmt):
            captured_scalars_sql.append(str(stmt.compile(dialect=postgresql.dialect())))
            return _EmptyScalarsResult()

        def add(self, obj):
            if getattr(obj, "id", None) is None:
                obj.id = uuid.uuid4()

        async def commit(self):
            pass

        async def refresh(self, _obj):
            pass

    async def exercise():
        await event_service.register(
            _FakeDb(),  # type: ignore[arg-type]
            event_id,
            fake_user,  # type: ignore[arg-type]
            idempotency_key="shared-client-key",
        )

    asyncio.run(exercise())
    assert len(captured_scalars_sql) >= 1
    idempotency_sql = captured_scalars_sql[0]
    assert "event_registrations.idempotency_key" in idempotency_sql
    assert "event_registrations.event_id" in idempotency_sql
    assert "event_registrations.user_id" in idempotency_sql


def test_refresh_tokens_rejects_inactive_user():
    user_id = uuid.uuid4()
    session_row = UserSession(
        user_id=user_id,
        family_id=uuid.uuid4(),
        refresh_token_hash=hash_token("raw-refresh-token"),
        expires_at=datetime.now(timezone.utc) + timedelta(days=7),
        revoked_at=None,
    )
    inactive_user = User(
        id=user_id,
        username="disabled_user",
        display_name="Disabled",
        hashed_password="x",
        status="active",
        is_active=False,
        role="member",
    )

    class _FakeDb:
        async def scalar(self, _stmt):
            return session_row

        async def execute(self, _stmt):
            return None

        async def get(self, model, _pk):
            if model is User:
                return inactive_user
            return None

    async def exercise():
        with pytest.raises(auth_service.AuthError) as exc_info:
            await auth_service.refresh_tokens(_FakeDb(), "raw-refresh-token")  # type: ignore[arg-type]
        assert exc_info.value.code == "ACCOUNT_DISABLED"
        assert exc_info.value.status_code == 403

    asyncio.run(exercise())


def test_oauth_bind_with_credentials_locks_after_five_failures(monkeypatch):
    store: dict[str, str] = {}
    oauth_token = "tok_test_123"
    pending_key = f"oauth:pending:{oauth_token}"
    fail_key = f"oauth:bind_fail:{oauth_token}"
    store[pending_key] = json.dumps(
        {
            "provider": "qq",
            "provider_user_id": "qq-12345",
            "unionid": None,
            "nickname": "Tester",
            "avatar_url": None,
            "return_to": None,
        }
    )

    class _FakeRedis:
        async def get(self, key: str):
            return store.get(key)

        async def getdel(self, key: str):
            return store.pop(key, None)

        async def incr(self, key: str):
            val = int(store.get(key, "0")) + 1
            store[key] = str(val)
            return val

        async def expire(self, _key: str, _ttl: int):
            return True

        async def delete(self, *keys: str):
            for key in keys:
                store.pop(key, None)

    active_user = User(
        id=uuid.uuid4(),
        username="alice",
        display_name="Alice",
        hashed_password="hashed",
        status="active",
        is_active=True,
        role="member",
    )

    async def _fake_find(_db, _account: str):
        return active_user

    monkeypatch.setattr(third_party_auth, "redis", _FakeRedis())
    monkeypatch.setattr(auth_service, "_find_by_account", _fake_find)
    monkeypatch.setattr(auth_service, "verify_password", lambda _p, _h: False)

    async def exercise():
        for _ in range(4):
            with pytest.raises(third_party_auth.OAuthError) as exc_info:
                await third_party_auth.bind_with_credentials(
                    SimpleNamespace(),  # type: ignore[arg-type]
                    oauth_token=oauth_token,
                    account="alice",
                    password="wrong",
                )
            assert exc_info.value.code == "INVALID_CREDENTIALS"
            assert pending_key in store

        with pytest.raises(third_party_auth.OAuthError) as exc_info:
            await third_party_auth.bind_with_credentials(
                SimpleNamespace(),  # type: ignore[arg-type]
                oauth_token=oauth_token,
                account="alice",
                password="wrong",
            )
        assert exc_info.value.code == "OAUTH_PENDING_EXPIRED"
        assert pending_key not in store
        assert fail_key not in store

    asyncio.run(exercise())
