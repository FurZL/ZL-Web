"""WebAuthn / Passkeys 端点：设备管理、成员一键免密登录与可选管理员 MFA 二次验证。"""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_client_ip, get_current_user, rate_limit
from app.api.response import error_to_http, ok
from app.api.v1.endpoints.auth import _check_cookie_origin, _set_refresh_cookie, _wants_body_refresh
from app.core.database import get_db
from app.core.security import verify_password
from app.models.user import User
from app.services import passkey as passkey_service
from app.services.passkey import PasskeyError

router = APIRouter(prefix="/auth/passkeys", tags=["passkeys"])


class PasskeyRegisterVerifyRequest(BaseModel):
    challenge_id: str = Field(..., min_length=8, max_length=128)
    credential: dict[str, Any] | str
    device_name: str | None = Field(default=None, max_length=64)
    transports: list[str] | None = None


class PasskeyRenameRequest(BaseModel):
    device_name: str = Field(..., min_length=1, max_length=64)


class PasskeyLoginOptionsRequest(BaseModel):
    account: str | None = Field(default=None, max_length=128)


class PasskeyLoginVerifyRequest(BaseModel):
    challenge_id: str = Field(..., min_length=8, max_length=128)
    credential: dict[str, Any] | str


class MfaOptionsRequest(BaseModel):
    mfa_token: str = Field(..., min_length=8, max_length=128)


class MfaVerifyRequest(BaseModel):
    mfa_token: str = Field(..., min_length=8, max_length=128)
    challenge_id: str = Field(..., min_length=8, max_length=128)
    credential: dict[str, Any] | str


class MfaRecoveryRequest(BaseModel):
    mfa_token: str = Field(..., min_length=8, max_length=128)
    recovery_code: str = Field(..., min_length=4, max_length=32)


class RecoveryRegenerateRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)


def _deliver_session_tokens(request: Request, response: Response, result: dict) -> dict:
    if not _wants_body_refresh(request) and result.get("refresh_token"):
        _set_refresh_cookie(response, result.pop("refresh_token"))
    return result


@router.get("")
async def list_my_passkeys(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return ok(await passkey_service.list_passkeys(db, user))


@router.post("/register/options")
async def register_options(
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_reg", 15, 60)),
):
    try:
        data = await passkey_service.begin_registration(
            db, user, origin=request.headers.get("origin")
        )
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok(data)


@router.post("/register/verify")
async def register_verify(
    body: PasskeyRegisterVerifyRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_reg", 15, 60)),
):
    try:
        data = await passkey_service.finish_registration(
            db,
            user,
            challenge_id=body.challenge_id,
            credential=body.credential,
            device_name=body.device_name,
            transports=body.transports,
        )
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok(data)


@router.patch("/{passkey_id}")
async def rename_my_passkey(
    passkey_id: uuid.UUID,
    body: PasskeyRenameRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        data = await passkey_service.rename_passkey(db, user, passkey_id, body.device_name)
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok(data)


@router.delete("/{passkey_id}")
async def delete_my_passkey(
    passkey_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        await passkey_service.delete_passkey(db, user, passkey_id)
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok({"message": "已移除该通行密钥"})


@router.post("/recovery-codes/regenerate")
async def regenerate_recovery_codes(
    body: RecoveryRegenerateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_recovery", 5, 60)),
):
    if not verify_password(body.current_password, user.hashed_password):
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_CURRENT_PASSWORD", "message": "当前密码错误"},
        )
    codes = await passkey_service.regenerate_recovery_codes(db, user)
    return ok({"recovery_codes": codes})


@router.post("/login/options")
async def login_options(
    body: PasskeyLoginOptionsRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_login", 20, 60)),
):
    if request.headers.get("origin"):
        _check_cookie_origin(request)
    data = await passkey_service.begin_login(
        db,
        account=body.account,
        origin=request.headers.get("origin"),
    )
    return ok(data)


@router.post("/login/verify")
async def login_verify(
    body: PasskeyLoginVerifyRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_login", 20, 60)),
):
    if request.headers.get("origin"):
        _check_cookie_origin(request)
    try:
        result = await passkey_service.finish_login(
            db,
            challenge_id=body.challenge_id,
            credential=body.credential,
            client_ip=get_client_ip(request),
            user_agent=request.headers.get("user-agent"),
        )
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok(_deliver_session_tokens(request, response, result))


@router.post("/mfa/options")
async def mfa_options(
    body: MfaOptionsRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_mfa", 15, 60)),
):
    if request.headers.get("origin"):
        _check_cookie_origin(request)
    try:
        data = await passkey_service.begin_mfa_passkey(
            db,
            mfa_token=body.mfa_token,
            origin=request.headers.get("origin"),
        )
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok(data)


@router.post("/mfa/verify")
async def mfa_verify(
    body: MfaVerifyRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_mfa", 15, 60)),
):
    if request.headers.get("origin"):
        _check_cookie_origin(request)
    try:
        result = await passkey_service.finish_mfa_passkey(
            db,
            mfa_token=body.mfa_token,
            challenge_id=body.challenge_id,
            credential=body.credential,
        )
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok(_deliver_session_tokens(request, response, result))


@router.post("/mfa/recovery")
async def mfa_recovery(
    body: MfaRecoveryRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(rate_limit("passkey_mfa", 10, 60)),
):
    if request.headers.get("origin"):
        _check_cookie_origin(request)
    try:
        result = await passkey_service.finish_mfa_recovery(
            db,
            mfa_token=body.mfa_token,
            recovery_code=body.recovery_code,
        )
    except PasskeyError as exc:
        raise error_to_http(exc)
    return ok(_deliver_session_tokens(request, response, result))
