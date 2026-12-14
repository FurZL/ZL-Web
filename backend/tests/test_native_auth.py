"""原生 App（Capacitor）显式 body refresh 通道隔离测试。"""

from __future__ import annotations

import pytest
from starlette.requests import Request
from starlette.responses import Response

from app.api.v1.endpoints.app_release import get_app_release
from app.api.v1.endpoints.auth import _wants_body_refresh, check_username
from app.api.v1.endpoints.oauth import _attach_oauth_refresh, _resolve_client_type
from app.core.config import settings
from app.services import auth as auth_service
from app.services import third_party_auth as oauth_service


def _make_request(headers: dict[str, str]) -> Request:
    raw = [(k.lower().encode(), v.encode()) for k, v in headers.items()]
    return Request({"type": "http", "method": "POST", "path": "/api/v1/auth/login", "headers": raw})


def test_native_origin_with_body_header_is_allowed():
    req = _make_request({"Origin": "https://app.furzl.cn", "X-Auth-Transport": "body"})
    assert _wants_body_refresh(req) is True
    assert "https://app.furzl.cn" in settings.cors_origins


def test_web_origin_cannot_request_body_refresh():
    req = _make_request({"Origin": "https://www.furzl.cn", "X-Auth-Transport": "body"})
    assert _wants_body_refresh(req) is False


def test_native_origin_without_header_stays_cookie_mode():
    req = _make_request({"Origin": "https://app.furzl.cn"})
    assert _wants_body_refresh(req) is False


@pytest.mark.parametrize("origin", ["", "https://evil.example", "http://app.furzl.cn.evil.com"])
def test_untrusted_origin_rejected_for_body_refresh(origin: str):
    headers = {"X-Auth-Transport": "body"}
    if origin:
        headers["Origin"] = origin
    req = _make_request(headers)
    assert _wants_body_refresh(req) is False


@pytest.mark.asyncio
async def test_check_username_returns_availability(monkeypatch):
    async def fake_available(_db, username: str) -> bool:
        return username != "taken_user"

    monkeypatch.setattr(auth_service, "is_username_available", fake_available)
    res_ok = await check_username(username="fresh_fox", db=None)  # type: ignore[arg-type]
    assert res_ok["success"] is True
    assert res_ok["data"]["available"] is True

    res_taken = await check_username(username="taken_user", db=None)  # type: ignore[arg-type]
    assert res_taken["success"] is True
    assert res_taken["data"]["available"] is False


def test_oauth_resolve_client_type_and_refresh_isolation():
    native_req = _make_request({"Origin": "https://app.furzl.cn", "X-Auth-Transport": "body"})
    web_req = _make_request({"Origin": "https://www.furzl.cn", "X-Auth-Transport": "body"})

    assert _resolve_client_type(native_req) == "app"
    assert _resolve_client_type(web_req) == "web"

    native_result = {"bound": True, "access_token": "acc", "refresh_token": "ref_native"}
    native_resp = Response()
    _attach_oauth_refresh(native_req, native_resp, native_result)
    assert native_result["refresh_token"] == "ref_native"
    assert "set-cookie" in native_resp.headers

    web_result = {"bound": True, "access_token": "acc", "refresh_token": "ref_web"}
    web_resp = Response()
    _attach_oauth_refresh(web_req, web_resp, web_result)
    assert "refresh_token" not in web_result
    assert "set-cookie" in web_resp.headers


@pytest.mark.asyncio
async def test_oauth_build_authorize_url_tags_app_state(monkeypatch):
    saved: list[tuple[str, dict]] = []

    class FakeProvider:
        configured = True

        def build_authorize_url(self, state: str) -> str:
            return f"https://example.oauth/authorize?state={state}"

    async def fake_save_state(state: str, payload: dict) -> None:
        saved.append((state, payload))

    monkeypatch.setattr(oauth_service, "_get_provider", lambda _p: FakeProvider())
    monkeypatch.setattr(oauth_service, "_save_oauth_state", fake_save_state)

    app_url = await oauth_service.build_authorize_url("qq", client_type="app", return_to="/profile")
    web_url = await oauth_service.build_authorize_url("qq", client_type="web", return_to="/profile")

    assert saved[0][0].startswith(oauth_service.APP_STATE_PREFIX)
    assert saved[0][1]["client_type"] == "app"
    assert f"state={saved[0][0]}" in app_url

    assert not saved[1][0].startswith(oauth_service.APP_STATE_PREFIX)
    assert saved[1][1]["client_type"] == "web"
    assert f"state={saved[1][0]}" in web_url


@pytest.mark.asyncio
async def test_app_release_endpoint_reads_signed_manifest(monkeypatch, tmp_path):
    manifest_file = tmp_path / "release.json"
    sig_file = tmp_path / "release.sig"
    payload = '{"package_name":"cn.furzl.app","latest_version_code":2}'
    manifest_file.write_text(payload, encoding="utf-8")
    sig_file.write_text("BASE64_MLDSA65_SIG", encoding="utf-8")

    monkeypatch.setattr(settings, "app_release_manifest_json", "")
    monkeypatch.setattr(settings, "app_release_signature_b64", "")
    monkeypatch.setattr(settings, "app_release_manifest_file", str(manifest_file))
    monkeypatch.setattr(settings, "app_release_signature_file", str(sig_file))

    res = await get_app_release()
    assert res["success"] is True
    assert res["data"]["configured"] is True
    assert res["data"]["algorithm"] == "ML-DSA-65"
    assert res["data"]["signature_b64"] == "BASE64_MLDSA65_SIG"
    assert res["data"]["manifest"]["latest_version_code"] == 2

    manifest_file.unlink()
    res_empty = await get_app_release()
    assert res_empty["success"] is True
    assert res_empty["data"]["configured"] is False
