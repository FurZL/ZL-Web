"""VDS 账户 OAuth 2.0 (PKCE S256) Provider。"""

from __future__ import annotations

import base64
import hashlib
import secrets
from urllib.parse import urlencode

import httpx

from app.core.config import settings
from app.providers.qq import OAuthError

_RAW_PROFILE_FIELDS = (
    "sub",
    "nickname",
    "name",
    "username",
    "email",
    "email_verified",
    "phone",
    "phone_verified",
    "phone_number",
    "phone_number_verified",
    "avatar_url",
    "iss",
)


class VdsOAuthProvider:
    @property
    def configured(self) -> bool:
        return bool(settings.vds_app_id and settings.vds_app_secret)

    @property
    def _base_url(self) -> str:
        return settings.vds_base_url.rstrip("/")

    @staticmethod
    def generate_pkce() -> tuple[str, str]:
        verifier = secrets.token_urlsafe(48)
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
            .rstrip(b"=")
            .decode("ascii")
        )
        return verifier, challenge

    def build_authorize_url(self, state: str, code_challenge: str) -> str:
        if not self.configured:
            raise OAuthError(
                "OAUTH_VDS_UNAVAILABLE",
                "VDS 账户登录暂未配置",
                status_code=503,
            )
        query = urlencode(
            {
                "client_id": settings.vds_app_id,
                "redirect_uri": settings.vds_redirect_uri,
                "response_type": "code",
                "scope": settings.vds_scope,
                "state": state,
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
            }
        )
        return f"{settings.vds_authorize_url.rstrip('/')}?{query}"

    async def exchange_code(self, code: str, code_verifier: str) -> dict:
        if not self.configured:
            raise OAuthError(
                "OAUTH_VDS_UNAVAILABLE",
                "VDS 账户登录暂未配置",
                status_code=503,
            )

        token_url = f"{self._base_url}/api/proxy/account/sso/token"
        userinfo_url = f"{self._base_url}/api/proxy/account/sso/userinfo"

        try:
            async with httpx.AsyncClient(timeout=10) as client:
                token_resp = await client.post(
                    token_url,
                    data={
                        "grant_type": "authorization_code",
                        "code": code,
                        "redirect_uri": settings.vds_redirect_uri,
                        "client_id": settings.vds_app_id,
                        "client_secret": settings.vds_app_secret,
                        "code_verifier": code_verifier,
                    },
                )
                try:
                    token_data = token_resp.json()
                except ValueError:
                    token_data = {}

                if token_resp.status_code != 200 or not isinstance(token_data, dict):
                    detail = (
                        token_data.get("error_description")
                        or token_data.get("error")
                        if isinstance(token_data, dict)
                        else None
                    ) or "获取 VDS 令牌失败"
                    status = 401 if token_resp.status_code in (400, 401) else 502
                    raise OAuthError("VDS_TOKEN_FAILED", str(detail), status_code=status)

                if "error" in token_data:
                    description = token_data.get("error_description") or token_data.get("error") or "授权码无效"
                    raise OAuthError("VDS_TOKEN_FAILED", str(description), status_code=401)

                access_token = token_data.get("access_token")
                if not access_token:
                    raise OAuthError("VDS_TOKEN_FAILED", "获取 VDS 令牌失败", status_code=502)

                user_resp = await client.get(
                    userinfo_url,
                    headers={"Authorization": f"Bearer {access_token}"},
                )
                try:
                    info = user_resp.json()
                except ValueError:
                    info = {}

                if user_resp.status_code != 200 or not isinstance(info, dict):
                    status = 401 if user_resp.status_code == 401 else 502
                    raise OAuthError("VDS_USERINFO_FAILED", "获取 VDS 账户信息失败", status_code=status)
        except httpx.HTTPError as exc:
            raise OAuthError("VDS_NETWORK_ERROR", "连接 VDS 认证服务失败", status_code=502) from exc

        raw_sub = info.get("sub")
        provider_user_id = str(raw_sub).strip() if raw_sub is not None else ""
        if not provider_user_id:
            raise OAuthError("VDS_USERINFO_FAILED", "获取 VDS 身份标识失败", status_code=502)

        vds_nickname_raw = info.get("name") or info.get("nickname")
        vds_nickname = str(vds_nickname_raw).strip()[:128] if vds_nickname_raw else None
        vds_username_raw = info.get("username") or info.get("preferred_username")
        vds_username = str(vds_username_raw).strip()[:128] if vds_username_raw else None

        email_raw = info.get("email")
        email = str(email_raw).strip().lower() if email_raw else None
        if email and ("@" not in email or len(email) > 255):
            email = None
        email_verified = bool(email and info.get("email_verified") is True)

        phone_raw = info.get("phone_number") or info.get("phone")
        phone: str | None = None
        if phone_raw:
            from app.services.auth import _normalize_phone

            normalized = _normalize_phone(str(phone_raw))
            phone = normalized[:32] if normalized else None
        phone_verified = bool(
            phone
            and (
                info.get("phone_number_verified") is True
                or info.get("phone_verified") is True
            )
        )

        nickname_raw = (
            info.get("nickname")
            or info.get("name")
            or info.get("username")
            or email
            or f"VDS用户({provider_user_id})"
        )
        nickname = str(nickname_raw).strip() or f"VDS用户({provider_user_id})"

        avatar_raw = info.get("avatar_url") or info.get("picture")
        avatar_url: str | None = None
        if isinstance(avatar_raw, str):
            candidate = avatar_raw.strip()
            if (
                candidate
                and len(candidate) <= 500
                and candidate.lower().startswith(("https://", "http://"))
                and not any(ord(c) < 32 or ord(c) == 127 for c in candidate)
            ):
                avatar_url = candidate

        sanitized_profile = {k: info.get(k) for k in _RAW_PROFILE_FIELDS if k in info}

        return {
            "provider_user_id": provider_user_id,
            "unionid": None,
            "nickname": nickname,
            "vds_nickname": vds_nickname,
            "vds_username": vds_username,
            "email": email,
            "email_verified": email_verified,
            "phone": phone,
            "phone_verified": phone_verified,
            "avatar_url": avatar_url,
            "access_token": access_token,
            "refresh_token": token_data.get("refresh_token"),
            "expires_in": token_data.get("expires_in"),
            "raw_profile": sanitized_profile,
        }
