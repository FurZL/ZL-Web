"""认证端点。

注册：校验邮箱 + 手机验证码 → 创建 pending 用户 → 等待审批。
登录：查库校验 → 签发 Access + Refresh 令牌。
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_client_ip, get_current_user, rate_limit
from app.api.response import error_to_http, ok
from app.api.v1.endpoints.captcha import check_verification_token
from app.core.config import settings
from app.core.database import get_db
from app.core.security import hash_password, verify_password
from app.models.user import User, UserSession
from app.schemas.auth import (
    LoginRequest,
    OtpRequest,
    PasswordChangeRequest,
    PasswordForgotRequest,
    PasswordResetRequest,
    RefreshRequest,
    RegisterRequest,
)
from app.services import auth as auth_service
from app.services import avatar as avatar_service
from app.services import site_setting
from app.services.auth import AuthError
from app.services.otp import OtpError, send_otp, verify_otp

router = APIRouter(prefix="/auth", tags=["auth"])
logger = logging.getLogger(__name__)


def _check_cookie_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if not origin:
        referer = request.headers.get("referer", "")
        parsed = urlsplit(referer)
        origin = f"{parsed.scheme}://{parsed.netloc}" if parsed.scheme and parsed.netloc else ""
    if origin not in settings.cors_origins:
        raise HTTPException(status_code=403, detail={"code": "CSRF_ORIGIN_INVALID", "message": "请求来源不受信任"})


def _wants_body_refresh(request: Request) -> bool:
    """仅允许受信任的原生 App 来源（如 Capacitor https://app.furzl.cn）使用显式 body 刷新令牌。"""
    if request.headers.get("x-auth-transport", "").strip().lower() != "body":
        return False
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    allowed = {o.strip().rstrip("/") for o in settings.native_origins}
    return bool(origin and origin in allowed)


def _set_refresh_cookie(response: Response, refresh_token: str) -> None:
    response.set_cookie(
        key=settings.auth_cookie_name,
        value=refresh_token,
        max_age=settings.refresh_token_ttl_days * 24 * 3600,
        path=f"{settings.api_v1_prefix}/auth",
        httponly=True,
        secure=settings.auth_cookie_secure or settings.is_production,
        samesite=settings.auth_cookie_samesite,
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key=settings.auth_cookie_name,
        path=f"{settings.api_v1_prefix}/auth",
        secure=settings.auth_cookie_secure or settings.is_production,
        httponly=True,
        samesite=settings.auth_cookie_samesite,
    )


@router.post("/verify/email")
async def send_email_code(
    body: OtpRequest,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("otp", 10, 60)),
):
    if not await check_verification_token(body.verification_token or ""):
        raise HTTPException(status_code=400, detail={"code": "CAPTCHA_REQUIRED", "message": "请先完成人机验证"})
    try:
        result = await send_otp(db, target=body.target, purpose=body.purpose)
    except OtpError as exc:
        raise error_to_http(exc)
    except Exception:
        logger.exception("发送重置验证码失败")
        raise HTTPException(status_code=500, detail={"code": "SEND_FAILED", "message": "验证码发送失败"})
    return ok(result)


@router.post("/verify/phone")
async def send_phone_code(
    body: OtpRequest,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("otp", 10, 60)),
):
    if not await check_verification_token(body.verification_token or ""):
        raise HTTPException(status_code=400, detail={"code": "CAPTCHA_REQUIRED", "message": "请先完成人机验证"})
    try:
        result = await send_otp(db, target=body.target, purpose=body.purpose)
    except OtpError as exc:
        raise error_to_http(exc)
    except Exception:
        logger.exception("发送重置验证码失败")
        raise HTTPException(status_code=500, detail={"code": "SEND_FAILED", "message": "验证码发送失败"})
    return ok(result)


@router.get("/check-username")
async def check_username(
    username: str = Query(..., min_length=3, max_length=64),
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("check_username", 20, 60)),
):
    cleaned = username.strip()
    if len(cleaned) < 3:
        raise HTTPException(
            status_code=422,
            detail={"code": "USERNAME_INVALID", "message": "用户名至少需要 3 个字符"},
        )
    available = await auth_service.is_username_available(db, cleaned)
    return ok({"available": available, "message": "用户名可用" if available else "用户名已被占用"})


@router.post("/register")
async def register(
    body: RegisterRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    reg_cfg = await site_setting.get_registration_config(db)

    if not body.terms_accepted or not body.privacy_accepted:
        raise HTTPException(
            status_code=422,
            detail={"code": "LEGAL_CONSENT_REQUIRED", "message": "请先阅读并同意用户协议和隐私政策"},
        )

    if body.password != body.password_confirm:
        raise HTTPException(
            status_code=422,
            detail={"code": "PASSWORD_MISMATCH", "message": "两次输入的密码不一致"},
        )

    # 检查注册是否已关闭
    if not reg_cfg.get("registration_enabled", True):
        raise HTTPException(
            status_code=403,
            detail={"code": "REGISTRATION_CLOSED", "message": "当前暂不开放注册，请关注公告"},
        )

    email_verified = False
    phone_verified = False
    # 根据配置决定是否校验邮箱验证码
    if reg_cfg.get("require_email_verification", True):
        try:
            await verify_otp(db, target=body.email, purpose="register", code=body.email_code)
            email_verified = True
        except OtpError as exc:
            raise error_to_http(exc)

    # 根据配置决定是否校验手机验证码
    if reg_cfg.get("require_phone_verification", True):
        try:
            await verify_otp(db, target=body.phone, purpose="register", code=body.phone_code)
            phone_verified = True
        except OtpError as exc:
            raise error_to_http(exc)

    try:
        await auth_service.register_user(
            db,
            username=body.username,
            display_name=body.display_name,
            email=body.email,
            phone=body.phone,
            password=body.password,
            applied_role=body.applied_role,
            application_reason=body.application_reason,
            application_portfolio=body.application_portfolio,
            terms_version=body.terms_version,
            privacy_version=body.privacy_version,
            register_ip=get_client_ip(request),
            email_verified=email_verified,
            phone_verified=phone_verified,
        )
    except AuthError as exc:
        raise error_to_http(exc)

    return ok({"status": "pending", "message": "注册成功，等待管理员审批"})


@router.post("/login")
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("login", 10, 60)),
):
    if request.headers.get("origin"):
        _check_cookie_origin(request)
    if not await check_verification_token(body.verification_token or ""):
        raise HTTPException(status_code=400, detail={"code": "CAPTCHA_REQUIRED", "message": "请先完成人机验证"})
    try:
        result = await auth_service.login(
            db,
            account=body.account,
            password=body.password,
            client_ip=get_client_ip(request),
            user_agent=request.headers.get("user-agent"),
        )
    except AuthError as exc:
        raise error_to_http(exc)
    if result.get("mfa_required"):
        return ok(result)
    if not _wants_body_refresh(request):
        _set_refresh_cookie(response, result.pop("refresh_token"))
    return ok(result)


@router.post("/refresh")
async def refresh(
    body: RefreshRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("refresh", 30, 60)),
):
    cookie_token = request.cookies.get(settings.auth_cookie_name)
    if cookie_token:
        _check_cookie_origin(request)
    refresh_token = body.refresh_token or cookie_token
    if not refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "INVALID_REFRESH", "message": "刷新令牌无效"},
        )
    try:
        result = await auth_service.refresh_tokens(db, refresh_token)
    except AuthError as exc:
        raise error_to_http(exc)
    if result.get("mfa_required"):
        return ok(result)
    if not _wants_body_refresh(request):
        _set_refresh_cookie(response, result.pop("refresh_token"))
    return ok(result)


@router.post("/logout")
async def logout(
    body: RefreshRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    cookie_token = request.cookies.get(settings.auth_cookie_name)
    if cookie_token:
        _check_cookie_origin(request)
    refresh_token = body.refresh_token or cookie_token
    if refresh_token:
        await auth_service.revoke_session(db, refresh_token)
    _clear_refresh_cookie(response)
    return ok({"message": "已退出登录"})


@router.post("/logout-all")
async def logout_all(
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await auth_service.revoke_all_sessions(db, user.id)
    _clear_refresh_cookie(response)
    return ok({"message": "已退出所有设备"})


class _PasswordForgotBody(PasswordForgotRequest):
    verification_token: str | None = None


@router.post("/password/forgot")
async def forgot_password(
    body: _PasswordForgotBody,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("otp", 10, 60)),
):
    if not await check_verification_token(body.verification_token or ""):
        raise HTTPException(status_code=400, detail={"code": "CAPTCHA_REQUIRED", "message": "请先完成人机验证"})
    try:
        result = await send_otp(db, target=body.target, purpose="reset")
    except OtpError as exc:
        raise error_to_http(exc)
    except Exception:
        logger.exception("发送重置验证码失败")
        raise HTTPException(status_code=500, detail={"code": "SEND_FAILED", "message": "验证码发送失败"})
    return ok(result)


@router.post("/password/change")
async def change_password(
    body: PasswordChangeRequest,
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("password_change", 10, 60)),
):
    if body.new_password != body.new_password_confirm:
        raise HTTPException(status_code=422, detail={"code": "PASSWORD_MISMATCH", "message": "两次输入的密码不一致"})

    locked_user = await db.scalar(
        select(User).where(User.id == user.id).with_for_update().execution_options(populate_existing=True)
    )
    if locked_user is None or not locked_user.is_active or locked_user.status != "active":
        raise HTTPException(status_code=401, detail={"code": "INVALID_TOKEN", "message": "账号不可用"})
    if not verify_password(body.current_password, locked_user.hashed_password):
        raise HTTPException(status_code=400, detail={"code": "INVALID_CURRENT_PASSWORD", "message": "当前密码不正确"})
    if body.current_password == body.new_password:
        raise HTTPException(status_code=400, detail={"code": "PASSWORD_UNCHANGED", "message": "新密码不能与当前密码相同"})

    locked_user.hashed_password = hash_password(body.new_password)
    await db.execute(
        update(UserSession)
        .where(UserSession.user_id == locked_user.id, UserSession.revoked_at.is_(None))
        .values(revoked_at=datetime.now(UTC))
    )
    await db.commit()
    _clear_refresh_cookie(response)
    return ok({"message": "密码已修改，请重新登录"})


@router.post("/password/reset")
async def reset_password(
    body: PasswordResetRequest,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("reset", 10, 60)),
):
    if body.new_password != body.new_password_confirm:
        raise HTTPException(
            status_code=422,
            detail={"code": "PASSWORD_MISMATCH", "message": "两次输入的密码不一致"},
        )

    try:
        await verify_otp(db, target=body.target, purpose="reset", code=body.code)
        await auth_service.reset_password(db, target=body.target, new_password=body.new_password)
    except (OtpError, AuthError) as exc:
        raise error_to_http(exc)

    return ok({"message": "密码已重置，请使用新密码登录"})


@router.get("/me")
async def me(user: User = Depends(get_current_user)):
    return ok({
        "id": str(user.id),
        "uid": user.uid,
        "username": user.username,
        "display_name": user.display_name,
        "email": user.email,
        "bio": user.bio or "",
        "avatar_url": avatar_service.get_avatar_public_url(user),
        "role": user.role,
        "status": user.status,
    })
