"""WebAuthn / Passkeys 与可选管理员 MFA / 恢复码单元测试。"""

from __future__ import annotations

import uuid
from types import SimpleNamespace

import pytest
from starlette.requests import Request
from starlette.responses import Response

from app.api.v1.endpoints.passkeys import _deliver_session_tokens
from app.core.config import settings
from app.models.passkey import UserPasskey, UserRecoveryCode
from app.models.user import User
from app.services import passkey as passkey_service
from app.services.passkey import PasskeyError


class _FakeRedis:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    async def set(self, key: str, value: str, ex: int | None = None) -> None:
        self.store[key] = value

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def getdel(self, key: str) -> str | None:
        return self.store.pop(key, None)


def test_webauthn_origins_and_rp_id(monkeypatch):
    origins = passkey_service.allowed_webauthn_origins()
    assert "https://www.furzl.cn" in origins
    assert "android:apk-key-hash:zMaoNYqRtWXaXTeajJjozQ741XNmkiidnp68U13CGxI" in origins

    monkeypatch.setattr(settings, "app_env", "development")
    assert passkey_service.resolve_rp_id("http://localhost:5173") == "localhost"
    monkeypatch.setattr(settings, "app_env", "production")
    assert passkey_service.resolve_rp_id("http://localhost:5173") == settings.webauthn_rp_id
    assert settings.admin_require_mfa is False


def test_passkey_deliver_session_tokens_isolation():
    native_req = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/v1/auth/passkeys/login/verify",
            "headers": [
                (b"origin", b"https://app.furzl.cn"),
                (b"x-auth-transport", b"body"),
            ],
        }
    )
    web_req = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/v1/auth/passkeys/login/verify",
            "headers": [
                (b"origin", b"https://www.furzl.cn"),
                (b"x-auth-transport", b"body"),
            ],
        }
    )

    native_res = _deliver_session_tokens(
        native_req, Response(), {"access_token": "acc", "refresh_token": "ref1"}
    )
    assert native_res["refresh_token"] == "ref1"

    web_resp = Response()
    web_res = _deliver_session_tokens(
        web_req, web_resp, {"access_token": "acc", "refresh_token": "ref2"}
    )
    assert "refresh_token" not in web_res
    assert "set-cookie" in web_resp.headers


@pytest.mark.asyncio
async def test_passkey_register_and_login_flow(monkeypatch):
    fake_redis = _FakeRedis()
    monkeypatch.setattr(passkey_service, "redis", fake_redis)

    uid = uuid.uuid4()
    admin_user = User(
        id=uid,
        uid=1,
        username="reca",
        display_name="瑞卡",
        email="reca@example.test",
        hashed_password="x",
        role="admin",
        status="active",
        is_active=True,
    )
    saved_passkeys: list[UserPasskey] = []
    saved_codes: list[UserRecoveryCode] = []

    class _Scalars:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return list(self._rows)

    class _FakeDb:
        async def scalars(self, stmt):
            if "user_recovery_codes" in str(stmt).lower():
                return _Scalars(saved_codes)
            return _Scalars(saved_passkeys)

        async def delete(self, obj):
            if obj in saved_codes:
                saved_codes.remove(obj)
            elif obj in saved_passkeys:
                saved_passkeys.remove(obj)

        async def scalar(self, stmt):
            text = str(stmt)
            if "count(" in text.lower() and "user_recovery_codes" in text.lower():
                return sum(1 for c in saved_codes if c.used_at is None)
            if "user_passkeys" in text.lower():
                return saved_passkeys[0] if saved_passkeys else None
            return None

        async def get(self, model, pk):
            if model is User and pk == uid:
                return admin_user
            return None

        def add(self, obj):
            if isinstance(obj, UserPasskey):
                obj.id = uuid.uuid4()
                saved_passkeys.append(obj)
            elif isinstance(obj, UserRecoveryCode):
                obj.id = uuid.uuid4()
                saved_codes.append(obj)

        async def commit(self):
            return None

        async def refresh(self, _obj):
            return None

    db = _FakeDb()

    # 1. 注册挑战与完成（管理员首次绑定自动生成 8 个一次性恢复码）
    reg_opts = await passkey_service.begin_registration(db, admin_user, origin="https://www.furzl.cn")
    assert reg_opts["challenge_id"]
    assert reg_opts["options"]["rp"]["id"] == settings.webauthn_rp_id

    monkeypatch.setattr(
        passkey_service.webauthn,
        "verify_registration_response",
        lambda **_kw: SimpleNamespace(
            credential_id=b"cred-bytes-001",
            credential_public_key=b"cose-pub-001",
            sign_count=1,
            aaguid="00000000-0000-0000-0000-000000000000",
            credential_backed_up=True,
            credential_device_type="multi_device",
        ),
    )

    reg_res = await passkey_service.finish_registration(
        db,
        admin_user,
        challenge_id=reg_opts["challenge_id"],
        credential={"id": "Y3JlZC1ieXRlcy0wMDE"},
        device_name="测试设备",
        transports=["internal"],
    )
    assert reg_res["passkey"]["device_name"] == "测试设备"
    assert len(reg_res["recovery_codes"]) == passkey_service.RECOVERY_CODE_COUNT
    assert len(saved_passkeys) == 1

    # 2. 免密登录挑战与完成（amr=["webauthn"]，挑战一次性消费）
    login_opts = await passkey_service.begin_login(db, origin="https://www.furzl.cn")
    monkeypatch.setattr(
        passkey_service.webauthn,
        "verify_authentication_response",
        lambda **_kw: SimpleNamespace(new_sign_count=2),
    )

    login_res = await passkey_service.finish_login(
        db,
        challenge_id=login_opts["challenge_id"],
        credential={"id": saved_passkeys[0].credential_id},
        client_ip="127.0.0.1",
        user_agent="pytest",
    )
    assert login_res["amr"] == ["webauthn"]
    assert login_res["user"]["username"] == "reca"
    assert saved_passkeys[0].sign_count == 2

    # 同一 challenge_id 重放必须被拦截
    with pytest.raises(PasskeyError, match="过期"):
        await passkey_service.finish_login(
            db,
            challenge_id=login_opts["challenge_id"],
            credential={"id": saved_passkeys[0].credential_id},
        )


@pytest.mark.asyncio
async def test_mfa_recovery_code_one_time_consumption(monkeypatch):
    fake_redis = _FakeRedis()
    monkeypatch.setattr(passkey_service, "redis", fake_redis)

    uid = uuid.uuid4()
    admin_user = User(
        id=uid,
        uid=1,
        username="reca",
        display_name="瑞卡",
        email="reca@example.test",
        hashed_password="x",
        role="admin",
        status="active",
        is_active=True,
    )
    code_plain = "ABCD-2345"
    code_row = UserRecoveryCode(
        id=uuid.uuid4(),
        user_id=uid,
        code_hash=passkey_service._hash_recovery_code(code_plain),
        used_at=None,
    )

    class _Scalars:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return list(self._rows)

    class _FakeDb:
        async def scalars(self, _stmt):
            return _Scalars([code_row] if code_row.used_at is None else [])

        async def get(self, model, pk):
            return admin_user if model is User and pk == uid else None

        def add(self, _obj):
            return None

        async def commit(self):
            return None

    db = _FakeDb()
    mfa_token = await passkey_service.create_pending_mfa(user_id=uid, client_ip="127.0.0.1")

    with pytest.raises(PasskeyError, match="无效"):
        await passkey_service.finish_mfa_recovery(
            db, mfa_token=mfa_token, recovery_code="ZZZZ-9999"
        )

    res = await passkey_service.finish_mfa_recovery(
        db, mfa_token=mfa_token, recovery_code="abcd 2345"
    )
    assert res["amr"] == ["pwd", "recovery"]
    assert code_row.used_at is not None

    # 同一 mfa_token 已被消费，再次使用必须失败
    with pytest.raises(PasskeyError, match="过期"):
        await passkey_service.finish_mfa_recovery(
            db, mfa_token=mfa_token, recovery_code=code_plain
        )
