"""VDS 账户 OAuth 2.0 (PKCE S256) Provider 纯单元测试。"""

from __future__ import annotations

import base64
import hashlib
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app.core.config import settings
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
