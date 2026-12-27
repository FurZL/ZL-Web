"""VDS 账户 OAuth 2.0 (PKCE S256) Provider 纯单元测试。"""

from __future__ import annotations

import base64
import hashlib
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app.core.config import settings
from app.core.database import async_session_factory
from app.providers.qq import OAuthError, QqOAuthError
from app.providers.vds import VdsOAuthProvider


def _patch_vds_settings(
    monkeypatch: pytest.MonkeyPatch,
    *,
    app_id: str | None = "vds-client-123",
    app_secret: str | None = "vds-secret-456",
    base_url: str = "https://open-global.vdsentnet.com",
    authorize_url: str = "https://account.vds.pub/authorize",
    redirect_uri: str = "https://www.furzl.cn/oauth/vds",
    scope: str = "openid email phone user:avatar",
) -> None:
    monkeypatch.setattr(settings, "vds_base_url", base_url)
    monkeypatch.setattr(settings, "vds_authorize_url", authorize_url)
    monkeypatch.setattr(settings, "vds_app_id", app_id)
    monkeypatch.setattr(settings, "vds_app_secret", app_secret)
    monkeypatch.setattr(settings, "vds_redirect_uri", redirect_uri)
    monkeypatch.setattr(settings, "vds_scope", scope)


def test_oauth_error_alias_compatibility():
    assert QqOAuthError is OAuthError


def test_generate_pkce_s256():
    verifier, challenge = VdsOAuthProvider.generate_pkce()
    assert len(verifier) >= 43
    assert len(challenge) == 43
    assert "=" not in challenge
    expected = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
    assert challenge == expected

    verifier2, challenge2 = VdsOAuthProvider.generate_pkce()
    assert verifier != verifier2
    assert challenge != challenge2


def test_build_authorize_url_params(monkeypatch: pytest.MonkeyPatch):
    _patch_vds_settings(monkeypatch)
    provider = VdsOAuthProvider()
    assert provider.configured is True

    _, challenge = VdsOAuthProvider.generate_pkce()
    url = provider.build_authorize_url("state-abc", challenge)
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)

    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == (
        "https://account.vds.pub/authorize"
    )
    assert qs["client_id"] == ["vds-client-123"]
    assert qs["redirect_uri"] == ["https://www.furzl.cn/oauth/vds"]
    assert qs["response_type"] == ["code"]
    assert qs["scope"] == ["openid email phone user:avatar"]
    assert qs["state"] == ["state-abc"]
    assert qs["code_challenge"] == [challenge]
    assert qs["code_challenge_method"] == ["S256"]


@pytest.mark.asyncio
async def test_unconfigured_raises_503(monkeypatch: pytest.MonkeyPatch):
    _patch_vds_settings(monkeypatch, app_id=None, app_secret=None)
    provider = VdsOAuthProvider()
    assert provider.configured is False

    with pytest.raises(OAuthError) as exc1:
        provider.build_authorize_url("s", "c")
    assert exc1.value.code == "OAUTH_VDS_UNAVAILABLE"
    assert exc1.value.status_code == 503

    with pytest.raises(OAuthError) as exc2:
        await provider.exchange_code("code", "verifier")
    assert exc2.value.code == "OAUTH_VDS_UNAVAILABLE"
    assert exc2.value.status_code == 503


@pytest.mark.asyncio
async def test_exchange_code_success(monkeypatch: pytest.MonkeyPatch):
    _patch_vds_settings(monkeypatch)
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/proxy/account/sso/token":
            captured["token_method"] = request.method
            captured["token_ct"] = request.headers.get("content-type", "")
            captured["token_body"] = parse_qs(request.content.decode("utf-8"))
            return httpx.Response(
                200,
                json={
                    "access_token": "tok-xyz",
                    "token_type": "Bearer",
                    "expires_in": 3600,
                    "refresh_token": "ref-xyz",
                    "scope": "openid email phone user:avatar",
                    "requestId": "req-1",
                },
            )
        if request.url.path == "/api/proxy/account/sso/userinfo":
            captured["userinfo_auth"] = request.headers.get("authorization")
            return httpx.Response(
                200,
                json={
                    "sub": "vds-user-99",
                    "nickname": "JellyFox",
                    "name": "Fox",
                    "username": "jellyfox",
                    "email": "fox@example.com",
                    "email_verified": True,
                    "phone_number": "+8613800138000",
                    "phone_number_verified": True,
                    "avatar_url": "https://cdn.example.com/a.png",
                    "iss": "https://open-global.vdsentnet.com",
                    "requestId": "req-2",
                    "extra_internal_field": "should-not-leak",
                },
            )
        raise AssertionError(f"Unexpected URL: {request.url}")

    transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    def mock_client(*args, **kwargs):
        kwargs["transport"] = transport
        return orig_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", mock_client)

    profile = await VdsOAuthProvider().exchange_code("auth-code-1", "pkce-verifier-1")

    assert captured["token_method"] == "POST"
    assert "application/x-www-form-urlencoded" in captured["token_ct"]
    assert captured["token_body"] == {
        "grant_type": ["authorization_code"],
        "code": ["auth-code-1"],
        "redirect_uri": ["https://www.furzl.cn/oauth/vds"],
        "client_id": ["vds-client-123"],
        "client_secret": ["vds-secret-456"],
        "code_verifier": ["pkce-verifier-1"],
    }
    assert captured["userinfo_auth"] == "Bearer tok-xyz"

    assert profile["provider_user_id"] == "vds-user-99"
    assert profile["unionid"] is None
    assert profile["nickname"] == "JellyFox"
    assert profile["avatar_url"] == "https://cdn.example.com/a.png"
    assert profile["access_token"] == "tok-xyz"
    assert profile["refresh_token"] == "ref-xyz"
    assert profile["expires_in"] == 3600
    assert profile["raw_profile"] == {
        "sub": "vds-user-99",
        "nickname": "JellyFox",
        "name": "Fox",
        "username": "jellyfox",
        "email": "fox@example.com",
        "email_verified": True,
        "phone_number": "+8613800138000",
        "phone_number_verified": True,
        "avatar_url": "https://cdn.example.com/a.png",
        "iss": "https://open-global.vdsentnet.com",
    }


@pytest.mark.asyncio
async def test_exchange_code_token_failure(monkeypatch: pytest.MonkeyPatch):
    _patch_vds_settings(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={"error": "invalid_grant", "error_description": "授权码已过期"},
        )

    transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    def mock_client(*args, **kwargs):
        kwargs["transport"] = transport
        return orig_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", mock_client)

    with pytest.raises(OAuthError) as exc:
        await VdsOAuthProvider().exchange_code("bad-code", "verifier")
    assert exc.value.code == "VDS_TOKEN_FAILED"
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_exchange_code_missing_sub(monkeypatch: pytest.MonkeyPatch):
    _patch_vds_settings(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/proxy/account/sso/token":
            return httpx.Response(200, json={"access_token": "tok-xyz"})
        return httpx.Response(200, json={"nickname": "NoSub"})

    transport = httpx.MockTransport(handler)
    orig_async_client = httpx.AsyncClient

    def mock_client(*args, **kwargs):
        kwargs["transport"] = transport
        return orig_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", mock_client)

    with pytest.raises(OAuthError) as exc:
        await VdsOAuthProvider().exchange_code("ok-code", "verifier")
    assert exc.value.code == "VDS_USERINFO_FAILED"
    assert exc.value.status_code == 502


class _FakeRedis:
    def __init__(self) -> None:
        self.store: dict[str, str] = {}

    async def set(self, key: str, value: str, ex: int | None = None) -> None:
        self.store[key] = value

    async def get(self, key: str) -> str | None:
        return self.store.get(key)

    async def getdel(self, key: str) -> str | None:
        return self.store.pop(key, None)

    async def incr(self, key: str) -> int:
        val = int(self.store.get(key, "0")) + 1
        self.store[key] = str(val)
        return val

    async def expire(self, key: str, ttl: int) -> None:
        return None

    async def delete(self, key: str) -> None:
        self.store.pop(key, None)


@pytest.mark.asyncio
async def test_vds_matching_conflict_bind_register_and_avatar_toggle(
    monkeypatch: pytest.MonkeyPatch,
):
    """端到端验证 VDS 匹配、冲突暂停、密码验证绑定、辅助注册、防重放与 VDS 头像切换。"""
    import uuid
    from datetime import UTC, datetime

    from sqlalchemy import delete

    from app.core.database import async_session_factory
    from app.core.security import hash_password
    from app.models.audit import AuditLog
    from app.models.third_party import UserThirdParty
    from app.models.user import User, UserSession
    from app.services import avatar as avatar_service
    from app.services import third_party_auth as oauth_service

    fake_redis = _FakeRedis()
    monkeypatch.setattr(oauth_service, "redis", fake_redis)
    _patch_vds_settings(monkeypatch)

    suffix = uuid.uuid4().hex[:8]
    u1_email = f"vds_u1_{suffix}@example.com"
    u2_phone = f"+86139{int(suffix[:6], 16) % 100000000:08d}"
    u3_email = f"vds_u3_{suffix}@example.com"
    vds_sub_match = f"vds-sub-match-{suffix}"
    vds_sub_new = f"vds-sub-new-{suffix}"
    created_user_ids: list[uuid.UUID] = []

    async def _mock_exchange(profile_payload: dict):
        async def _fake(self, code: str, verifier: str) -> dict:
            return dict(profile_payload)

        monkeypatch.setattr(VdsOAuthProvider, "exchange_code", _fake)

    async with async_session_factory() as db:
        now = datetime.now(UTC)
        u1 = User(
            username=f"vds_u1_{suffix}",
            display_name="已有账号一",
            email=u1_email,
            email_verified_at=now,
            hashed_password=hash_password("PassWord123"),
            role="member",
            status="active",
            is_active=True,
            avatar_url="https://cdn.example.com/custom-u1.png",
        )
        u2 = User(
            username=f"vds_u2_{suffix}",
            display_name="已有账号二",
            email=f"vds_u2_{suffix}@example.com",
            email_verified_at=now,
            phone_e164=u2_phone,
            phone_verified_at=now,
            hashed_password=hash_password("PassWord123"),
            role="member",
            status="active",
            is_active=True,
        )
        db.add_all([u1, u2])
        await db.commit()
        await db.refresh(u1)
        await db.refresh(u2)
        created_user_ids.extend([u1.id, u2.id])

        try:
            # 1) 未验证邮箱不得匹配已有账号
            await _mock_exchange(
                {
                    "provider_user_id": vds_sub_match,
                    "unionid": None,
                    "nickname": "VDS狐狸",
                    "vds_nickname": "VDS狐狸",
                    "vds_username": f"vdsfox_{suffix}",
                    "email": u1_email,
                    "email_verified": False,
                    "phone": None,
                    "phone_verified": False,
                    "avatar_url": "https://cdn.example.com/vds-a.png",
                    "access_token": "tok-1",
                    "refresh_token": "ref-1",
                    "expires_in": 3600,
                    "raw_profile": {"sub": vds_sub_match},
                }
            )
            await oauth_service._save_oauth_state(
                "st-unverified",
                {"mode": "login", "provider": "vds", "code_verifier": "v1"},
            )
            res_unverified = await oauth_service.exchange_and_resolve(
                db, provider="vds", code="c1", state="st-unverified", client_ip="127.0.0.1"
            )
            assert res_unverified["bound"] is False
            assert res_unverified["match_status"] == "none"
            assert "matched_account" not in res_unverified

            # 2) 邮箱与手机号分别匹配不同账号 -> conflict
            await _mock_exchange(
                {
                    "provider_user_id": vds_sub_match,
                    "unionid": None,
                    "nickname": "VDS狐狸",
                    "vds_nickname": "VDS狐狸",
                    "vds_username": f"vdsfox_{suffix}",
                    "email": u1_email,
                    "email_verified": True,
                    "phone": u2_phone,
                    "phone_verified": True,
                    "avatar_url": "https://cdn.example.com/vds-a.png",
                    "access_token": "tok-2",
                    "refresh_token": "ref-2",
                    "expires_in": 3600,
                    "raw_profile": {"sub": vds_sub_match},
                }
            )
            await oauth_service._save_oauth_state(
                "st-conflict",
                {"mode": "login", "provider": "vds", "code_verifier": "v2"},
            )
            res_conflict = await oauth_service.exchange_and_resolve(
                db, provider="vds", code="c2", state="st-conflict", client_ip="127.0.0.1"
            )
            assert res_conflict["match_status"] == "conflict"
            assert "matched_account" not in res_conflict

            # 3) 仅已验证邮箱匹配 u1 -> matched（仅返回脱敏摘要）
            await _mock_exchange(
                {
                    "provider_user_id": vds_sub_match,
                    "unionid": None,
                    "nickname": "VDS狐狸",
                    "vds_nickname": "VDS狐狸",
                    "vds_username": f"vdsfox_{suffix}",
                    "email": u1_email,
                    "email_verified": True,
                    "phone": None,
                    "phone_verified": False,
                    "avatar_url": "https://cdn.example.com/vds-a.png",
                    "access_token": "tok-3",
                    "refresh_token": "ref-3",
                    "expires_in": 3600,
                    "raw_profile": {"sub": vds_sub_match},
                }
            )
            await oauth_service._save_oauth_state(
                "st-match",
                {"mode": "login", "provider": "vds", "code_verifier": "v3"},
            )
            res_match = await oauth_service.exchange_and_resolve(
                db, provider="vds", code="c3", state="st-match", client_ip="127.0.0.1"
            )
            assert res_match["match_status"] == "matched"
            assert res_match["matched_account"]["uid"] == u1.uid
            assert res_match["matched_account"]["display_name"] == "已有账号一"
            assert "email" not in res_match["matched_account"]

            # B-1 密码错误拒绝
            with pytest.raises(OAuthError) as bad_pwd:
                await oauth_service.bind_with_credentials(
                    db,
                    oauth_token=res_match["oauth_token"],
                    account="",
                    password="WrongPassword9",
                    use_matched_account=True,
                    expected_provider="vds",
                    client_ip="127.0.0.1",
                )
            assert bad_pwd.value.status_code == 401

            # B-1 密码正确完成绑定且不覆盖自定义昵称和头像
            res_bound = await oauth_service.bind_with_credentials(
                db,
                oauth_token=res_match["oauth_token"],
                account="",
                password="PassWord123",
                use_matched_account=True,
                expected_provider="vds",
                client_ip="127.0.0.1",
            )
            assert res_bound["bound"] is True
            assert res_bound["user"]["display_name"] == "已有账号一"
            assert res_bound["user"]["avatar_url"] == "https://cdn.example.com/custom-u1.png"
            await db.refresh(u1)
            assert u1.vds_uid == vds_sub_match
            assert u1.vds_avatar_url == "https://cdn.example.com/vds-a.png"
            assert u1.use_vds_avatar is False

            # 4) 情况 A：已绑定再次登录直接建立会话，更新 VDS 头像地址但不覆盖自定义头像
            await _mock_exchange(
                {
                    "provider_user_id": vds_sub_match,
                    "unionid": None,
                    "nickname": "VDS新名字",
                    "vds_nickname": "VDS新名字",
                    "vds_username": f"vdsfox_{suffix}",
                    "email": u1_email,
                    "email_verified": True,
                    "phone": None,
                    "phone_verified": False,
                    "avatar_url": "https://cdn.example.com/vds-b.png",
                    "access_token": "tok-4",
                    "refresh_token": "ref-4",
                    "expires_in": 3600,
                    "raw_profile": {"sub": vds_sub_match},
                }
            )
            await oauth_service._save_oauth_state(
                "st-case-a",
                {"mode": "login", "provider": "vds", "code_verifier": "v4"},
            )
            res_case_a = await oauth_service.exchange_and_resolve(
                db, provider="vds", code="c4", state="st-case-a", client_ip="127.0.0.1"
            )
            assert res_case_a["bound"] is True
            assert res_case_a["access_token"]
            await db.refresh(u1)
            assert u1.display_name == "已有账号一"
            assert u1.vds_avatar_url == "https://cdn.example.com/vds-b.png"
            assert avatar_service.get_avatar_public_url(u1) == "https://cdn.example.com/custom-u1.png"

            # 个人资料切换 use_vds_avatar
            u1.use_vds_avatar = True
            assert avatar_service.get_avatar_public_url(u1) == "https://cdn.example.com/vds-b.png"
            u1.use_vds_avatar = False
            assert avatar_service.get_avatar_public_url(u1) == "https://cdn.example.com/custom-u1.png"
            assert u1.vds_avatar_url == "https://cdn.example.com/vds-b.png"

            # 5) 情况 C：VDS 辅助注册 + 防重复提交
            await _mock_exchange(
                {
                    "provider_user_id": vds_sub_new,
                    "unionid": None,
                    "nickname": "新VDS成员",
                    "vds_nickname": "新VDS成员",
                    "vds_username": f"newvds_{suffix}",
                    "email": u3_email,
                    "email_verified": True,
                    "phone": None,
                    "phone_verified": False,
                    "avatar_url": "https://cdn.example.com/vds-new.png",
                    "access_token": "tok-5",
                    "refresh_token": "ref-5",
                    "expires_in": 3600,
                    "raw_profile": {"sub": vds_sub_new},
                }
            )
            await oauth_service._save_oauth_state(
                "st-new",
                {"mode": "login", "provider": "vds", "code_verifier": "v5"},
            )
            res_new = await oauth_service.exchange_and_resolve(
                db, provider="vds", code="c5", state="st-new", client_ip="127.0.0.1"
            )
            assert res_new["bound"] is False
            assert res_new["match_status"] == "none"

            reg_res = await oauth_service.register_with_vds(
                db,
                oauth_token=res_new["oauth_token"],
                username=f"vds_new_{suffix}",
                password="NewPassWord1",
                password_confirm="NewPassWord1",
                use_vds_nickname=False,
                display_name="自定义昵称",
                use_vds_avatar=False,
                email=u3_email,
                terms_accepted=True,
                privacy_accepted=True,
                terms_version="2026-12-10",
                privacy_version="2026-12-10",
                client_ip="127.0.0.1",
            )
            assert reg_res["bound"] is True
            assert reg_res["registered"] is True
            assert reg_res["user"]["display_name"] == "自定义昵称"
            assert reg_res["user"]["avatar_url"] is None
            assert reg_res["user"]["vds_avatar_url"] == "https://cdn.example.com/vds-new.png"
            new_uid = uuid.UUID(reg_res["user"]["id"])
            created_user_ids.append(new_uid)

            # 重复提交同一个 oauth_token 必须拒绝
            with pytest.raises(OAuthError) as dup_exc:
                await oauth_service.register_with_vds(
                    db,
                    oauth_token=res_new["oauth_token"],
                    username=f"vds_new2_{suffix}",
                    password="NewPassWord1",
                    password_confirm="NewPassWord1",
                    use_vds_nickname=True,
                    display_name="",
                    use_vds_avatar=True,
                    email=u3_email,
                    terms_accepted=True,
                    privacy_accepted=True,
                    client_ip="127.0.0.1",
                )
            assert dup_exc.value.code == "OAUTH_PENDING_EXPIRED"
        finally:
            await db.rollback()
            if created_user_ids:
                await db.execute(delete(AuditLog).where(AuditLog.actor_user_id.in_(created_user_ids)))
                await db.execute(delete(UserSession).where(UserSession.user_id.in_(created_user_ids)))
                await db.execute(delete(UserThirdParty).where(UserThirdParty.user_id.in_(created_user_ids)))
                await db.execute(delete(User).where(User.id.in_(created_user_ids)))
                await db.commit()
