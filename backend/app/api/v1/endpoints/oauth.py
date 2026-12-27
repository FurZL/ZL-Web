"""第三方登录端点：发起授权、回调解析、账号绑定。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_client_ip, get_current_user, rate_limit
from app.api.response import error_to_http, ok
from app.api.v1.endpoints.auth import _set_refresh_cookie, _wants_body_refresh
from app.api.v1.endpoints.captcha import check_verification_token
from app.core.config import settings
from app.core.database import get_db
from app.models.user import User
from app.providers.qq import OAuthError
from app.services import site_setting
from app.services import third_party_auth as oauth_service

router = APIRouter(prefix="/auth/oauth", tags=["oauth"])


class OauthStartRequest(BaseModel):
    verification_token: str | None = None
    return_to: str | None = Field(default=None, max_length=256)


class OauthBindRequest(BaseModel):
    oauth_token: str
    account: str = ""
    password: str
    use_matched_account: bool = False
    verification_token: str | None = None


class OauthVdsRegisterRequest(BaseModel):
    oauth_token: str
    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=8, max_length=128)
    password_confirm: str = Field(default="")
    use_vds_nickname: bool = False
    display_name: str = Field(default="", max_length=64)
    use_vds_avatar: bool = False
    email: str = Field(default="")
    email_code: str = Field(default="")
    phone: str = Field(default="")
    phone_code: str = Field(default="")
    applied_role: str | None = Field(default=None)
    application_reason: str | None = None
    application_portfolio: str | None = None
    terms_accepted: bool = False
    privacy_accepted: bool = False
    terms_version: str = Field(default="", max_length=32)
    privacy_version: str = Field(default="", max_length=32)


def _validate_return_to(value: str | None) -> str | None:
    if not value:
        return None
    if not value.startswith("/") or value.startswith("//"):
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_RETURN_TO", "message": "返回地址无效"},
        )
    return value


def _resolve_client_type(request: Request) -> str:
    """仅当 Origin 命中受信任的原生 App 来源时标记为 app，以便网页回调页经 furzl:// 唤回。"""
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    allowed = {o.strip().rstrip("/") for o in settings.native_origins}
    return "app" if origin and origin in allowed else "web"


def _attach_oauth_refresh(request: Request, response: Response, result: dict) -> None:
    refresh_token = result.pop("refresh_token", None)
    if not refresh_token:
        return
    _set_refresh_cookie(response, refresh_token)
    if _wants_body_refresh(request):
        result["refresh_token"] = refresh_token


@router.get("/providers")
async def providers_public(db: AsyncSession = Depends(get_db)):
    cfg = await site_setting.get_oauth_config(db)
    enabled = bool(cfg.get("enabled"))
    return ok(
        {
            "providers": [
                {
                    "id": "qq",
                    "enabled": bool(enabled and cfg.get("qq_enabled")),
                },
                {
                    "id": "vds",
                    "enabled": bool(enabled and cfg.get("vds_enabled")),
                },
            ],
            "frontend_base_url": settings.oauth_frontend_base_url,
        }
    )


@router.post("/{provider}/start")
async def oauth_start(
    provider: str,
    body: OauthStartRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    if not await check_verification_token(body.verification_token or ""):
        raise HTTPException(
            status_code=400,
            detail={"code": "CAPTCHA_REQUIRED", "message": "请先完成人机验证"},
        )
    if not await oauth_service.is_oauth_public_enabled(db, provider):
        raise HTTPException(
            status_code=503,
            detail={"code": "OAUTH_DISABLED", "message": "该第三方登录方式未开启"},
        )

    return_to = _validate_return_to(body.return_to)
    # 公共回调卡片读取/绑定口令需要 return_to，这里拼进 state 由前端在回调页读取。
    try:
        authorize_url = await oauth_service.build_authorize_url(
            provider,
            mode="login",
            user=None,
            return_to=return_to,
            client_type=_resolve_client_type(request),
        )
    except OAuthError as exc:
        raise error_to_http(exc)
    return ok({"authorize_url": authorize_url})


@router.post("/{provider}/bind-start")
async def oauth_bind_start(
    provider: str,
    body: OauthStartRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if not await check_verification_token(body.verification_token or ""):
        raise HTTPException(
            status_code=400,
            detail={"code": "CAPTCHA_REQUIRED", "message": "请先完成人机验证"},
        )
    if not await oauth_service.is_oauth_public_enabled(db, provider):
        raise HTTPException(
            status_code=503,
            detail={"code": "OAUTH_DISABLED", "message": "该第三方登录方式未开启"},
        )
    return_to = _validate_return_to(body.return_to)
    try:
        authorize_url = await oauth_service.build_authorize_url(
            provider,
            mode="bind",
            user=user,
            return_to=return_to,
            client_type=_resolve_client_type(request),
        )
    except OAuthError as exc:
        raise error_to_http(exc)
    return ok({"authorize_url": authorize_url})


@router.get("/{provider}/callback")
async def oauth_callback(
    provider: str,
    request: Request,
    code: str = Query(...),
    state: str = Query(...),
    response: Response = None,
    db: AsyncSession = Depends(get_db),
):
    if provider not in oauth_service.SUPPORTED_PROVIDERS:
        raise HTTPException(
            status_code=400,
            detail={"code": "OAUTH_PROVIDER_UNSUPPORTED", "message": "暂不支持该登录方式"},
        )
    try:
        result = await oauth_service.exchange_and_resolve(
            db,
            provider=provider,
            code=code,
            state=state,
            client_ip=get_client_ip(request),
        )
    except OAuthError as exc:
        raise error_to_http(exc)
    _attach_oauth_refresh(request, response, result)
    return ok(result)


@router.post("/{provider}/bind")
async def oauth_bind(
    provider: str,
    body: OauthBindRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("oauth_bind", 15, 60)),
):
    if provider not in oauth_service.SUPPORTED_PROVIDERS:
        raise HTTPException(
            status_code=400,
            detail={"code": "OAUTH_PROVIDER_UNSUPPORTED", "message": "暂不支持该登录方式"},
        )
    if not await check_verification_token(body.verification_token or ""):
        raise HTTPException(
            status_code=400,
            detail={"code": "CAPTCHA_REQUIRED", "message": "请先完成人机验证"},
        )
    try:
        result = await oauth_service.bind_with_credentials(
            db,
            oauth_token=body.oauth_token,
            account=body.account,
            password=body.password,
            use_matched_account=body.use_matched_account,
            expected_provider=provider,
            client_ip=get_client_ip(request),
        )
    except OAuthError as exc:
        raise error_to_http(exc)
    _attach_oauth_refresh(request, response, result)
    return ok(result)


@router.post("/vds/register")
async def oauth_vds_register(
    body: OauthVdsRegisterRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("oauth_register", 10, 60)),
):
    try:
        result = await oauth_service.register_with_vds(
            db,
            oauth_token=body.oauth_token,
            username=body.username,
            password=body.password,
            password_confirm=body.password_confirm,
            use_vds_nickname=body.use_vds_nickname,
            display_name=body.display_name,
            use_vds_avatar=body.use_vds_avatar,
            email=body.email,
            email_code=body.email_code,
            phone=body.phone,
            phone_code=body.phone_code,
            applied_role=body.applied_role,
            application_reason=body.application_reason,
            application_portfolio=body.application_portfolio,
            terms_accepted=body.terms_accepted,
            privacy_accepted=body.privacy_accepted,
            terms_version=body.terms_version,
            privacy_version=body.privacy_version,
            client_ip=get_client_ip(request),
        )
    except OAuthError as exc:
        raise error_to_http(exc)
    _attach_oauth_refresh(request, response, result)
    return ok(result)

