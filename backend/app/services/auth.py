"""认证服务：注册、登录、刷新令牌轮换、审批。

- 密码 Argon2id 哈希。
- Access Token 短时效 JWT；Refresh Token 不透明、只存哈希、可轮换/撤销。
- 复用检测：旧 Refresh Token 被重放时，撤销整个会话族。
- 注册/审批通过/拒绝均发送邮件通知。
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta

import jwt
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import (
    derive_subkey,
    generate_token,
    hash_password,
    hash_token,
    password_needs_rehash,
    token_hash_candidates,
    verify_password,
)
from app.models.user import User, UserSession


class AuthError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(message)


# ---------- Token ----------

def create_access_token(
    user_id: uuid.UUID,
    role: str,
    *,
    amr: list[str] | None = None,
) -> str:
    now = datetime.now(UTC)
    payload: dict = {
        "sub": str(user_id),
        "role": role,
        "purpose": "access",
        "iat": now,
        "exp": now + timedelta(minutes=settings.access_token_ttl_minutes),
    }
    if amr:
        payload["amr"] = amr
    return jwt.encode(payload, derive_subkey("jwt:access"), algorithm="HS256")


def decode_access_token(token: str) -> dict:
    try:
        payload = jwt.decode(
            token,
            derive_subkey("jwt:access"),
            algorithms=["HS256"],
            options={"require": ["exp", "sub"]},
        )
    except jwt.InvalidSignatureError:
        # 双轨兼容：允许发布过渡期尚未过期的旧主密钥签发 Access Token（最长 15 分钟自然清空）
        payload = jwt.decode(
            token,
            settings.secret_key,
            algorithms=["HS256"],
            options={"require": ["exp", "sub"]},
        )
    if payload.get("purpose") != "access":
        cutoff = settings.legacy_access_token_issued_before
        issued = payload.get("iat")
        expires = payload.get("exp")
        legacy = (
            "purpose" not in payload
            and cutoff > 0
            and type(issued) is int
            and type(expires) is int
            and issued <= cutoff
            and issued < expires <= issued + settings.access_token_ttl_minutes * 60
            and int(datetime.now(UTC).timestamp())
            <= cutoff + settings.access_token_ttl_minutes * 60
        )
        if not legacy:
            raise jwt.InvalidTokenError("Not an access token")
    return payload


def _create_refresh_token() -> str:
    return generate_token()


# ---------- 邮件通知 (fire-and-forget) ----------

def _send_email_notification(to: str, subject: str, template: str, username: str) -> None:
    _logger = logging.getLogger(__name__)

    async def _send() -> None:
        try:
            from app.providers.email.smtp import SmtpEmailProvider
            from app.providers.factory import get_email_provider
            provider = get_email_provider()
            if isinstance(provider, SmtpEmailProvider):
                await provider.send(to=to, subject=subject, template=template, variables={"username": username})
                _logger.info("通知邮件已发送 to=%s template=%s", to, template)
        except Exception:
            _logger.warning("通知邮件发送失败 to=%s template=%s", to, template, exc_info=True)

    try:
        asyncio.get_running_loop().create_task(_send())
    except RuntimeError:
        _logger.debug("当前无运行中的事件循环，跳过异步邮件通知 template=%s", template)


# ---------- 注册 ----------

async def is_username_available(db: AsyncSession, username: str) -> bool:
    """检查用户名是否尚未被注册（用于分步注册第一步预检）。"""
    cleaned = username.strip()
    if len(cleaned) < 3 or len(cleaned) > 64:
        return False
    return not await _username_exists(db, cleaned)


async def register_user(
    db: AsyncSession,
    *,
    username: str,
    display_name: str,
    email: str,
    phone: str,
    password: str,
    applied_role: str | None = None,
    application_reason: str | None = None,
    application_portfolio: str | None = None,
    terms_version: str = "",
    privacy_version: str = "",
    register_ip: str | None = None,
    email_verified: bool = False,
    phone_verified: bool = False,
) -> User:
    email = email.lower().strip() if email else ""
    phone = _normalize_phone(phone) or None
    now = datetime.now(UTC)

    if await _username_exists(db, username):
        raise AuthError("USERNAME_TAKEN", "用户名已被占用")
    if email and await _email_exists(db, email):
        raise AuthError("EMAIL_TAKEN", "邮箱已被注册")
    if phone and await _phone_exists(db, phone):
        raise AuthError("PHONE_TAKEN", "手机号已被注册")

    user = User(
        username=username,
        display_name=display_name,
        email=email,
        email_verified_at=now if (email and email_verified) else None,
        phone_e164=phone,
        phone_verified_at=now if (phone and phone_verified) else None,
        hashed_password=hash_password(password),
        role="member",
        applied_role=applied_role,
        application_reason=application_reason,
        application_portfolio=application_portfolio,
        terms_version=terms_version.strip()[:32] or None,
        privacy_version=privacy_version.strip()[:32] or None,
        legal_accepted_at=datetime.now(UTC),
        register_ip=register_ip,
        status="pending",
        is_active=False,
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise AuthError("ACCOUNT_CONFLICT", "用户名、邮箱或手机号已被注册", 409) from exc
    await db.refresh(user)

    if user.email:
        _send_email_notification(user.email, "注册申请已提交", "register_pending", user.username)

    return user


def _normalize_phone(phone: str) -> str:
    p = phone.strip().replace(" ", "").replace("-", "")
    if not p:
        return ""
    if p.startswith("0086"):
        p = "+86" + p[4:]
    elif p.startswith("86") and len(p) == 13:
        p = "+" + p
    elif not p.startswith("+") and len(p) == 11:
        p = "+86" + p
    return p


async def _username_exists(db: AsyncSession, username: str) -> bool:
    r = await db.scalar(select(User.id).where(User.username == username))
    return r is not None


async def _email_exists(db: AsyncSession, email: str) -> bool:
    if not email:
        return False
    r = await db.scalar(select(User.id).where(User.email == email))
    return r is not None


async def _phone_exists(db: AsyncSession, phone: str) -> bool:
    if not phone:
        return False
    r = await db.scalar(select(User.id).where(User.phone_e164 == phone))
    return r is not None


# ---------- 登录 ----------

def _get_avatar_url(user: User) -> str | None:
    if getattr(user, "use_vds_avatar", False) and getattr(user, "vds_avatar_url", None):
        return user.vds_avatar_url
    if not user.avatar_url:
        return None
    if not user.avatar_url.startswith("public/avatars/"):
        return user.avatar_url
    from app.providers.factory import get_storage_provider
    storage = get_storage_provider()
    return storage.public_url(storage.bucket, user.avatar_url)


async def login(
    db: AsyncSession,
    account: str,
    password: str,
    *,
    device_name: str | None = None,
    ip_masked: str | None = None,
    client_ip: str | None = None,
    user_agent: str | None = None,
) -> dict:
    user = await _find_by_account(db, account)
    if user is None:
        raise AuthError("INVALID_CREDENTIALS", "用户名或密码错误", 401)

    if not verify_password(password, user.hashed_password):
        raise AuthError("INVALID_CREDENTIALS", "用户名或密码错误", 401)

    if user.status != "active" or not user.is_active:
        if user.status == "pending":
            raise AuthError("PENDING_APPROVAL", "账号尚未通过审批，请耐心等待", 403)
        raise AuthError("ACCOUNT_DISABLED", "账号已被禁用", 403)

    if password_needs_rehash(user.hashed_password):
        user.hashed_password = hash_password(password)

    # 仅在显式开启 ADMIN_REQUIRE_MFA=true 且该管理员已绑定 Passkey 时触发二次验证（默认不强制）
    if settings.admin_require_mfa and user.role in {"admin", "super_admin"}:
        from app.services import passkey as passkey_service

        if await passkey_service.user_has_passkeys(db, user.id):
            await db.commit()
            mfa_token = await passkey_service.create_pending_mfa(
                user_id=user.id,
                client_ip=client_ip,
                user_agent=user_agent,
            )
            return {
                "mfa_required": True,
                "mfa_token": mfa_token,
                "user_hint": user.username,
            }

    user.last_login_at = datetime.now(UTC)
    if client_ip is not None:
        user.last_login_ip = client_ip
    if ip_masked is None and client_ip:
        from app.utils import mask_ip
        ip_masked = mask_ip(client_ip)

    access_token = create_access_token(user.id, user.role, amr=["pwd"])
    refresh_token = _create_refresh_token()

    session = UserSession(
        user_id=user.id,
        refresh_token_hash=hash_token(refresh_token),
        device_name=device_name,
        ip_hash_or_masked=ip_masked,
        user_agent_summary=(user_agent or "")[:255],
        expires_at=datetime.now(UTC) + timedelta(days=settings.refresh_token_ttl_days),
    )
    db.add(session)
    await db.commit()

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": settings.access_token_ttl_minutes * 60,
        "refresh_token": refresh_token,
        "user": {
            "id": str(user.id),
            "uid": user.uid,
            "username": user.username,
            "display_name": user.display_name,
            "role": user.role,
            "avatar_url": _get_avatar_url(user),
            "bio": user.bio or "",
        },
    }


async def _find_by_account(db: AsyncSession, account: str) -> User | None:
    account = account.strip()
    if "@" in account:
        return await db.scalar(select(User).where(User.email == account.lower()))
    digits = account.replace("+", "").replace(" ", "")
    if digits.isdigit():
        return await db.scalar(select(User).where(User.phone_e164 == _normalize_phone(account)))
    return await db.scalar(select(User).where(User.username == account))


# ---------- 刷新令牌轮换 ----------

async def refresh_tokens(db: AsyncSession, refresh_token: str) -> dict:
    candidates = token_hash_candidates(refresh_token)
    session = await db.scalar(
        select(UserSession).where(UserSession.refresh_token_hash.in_(candidates))
    )

    if session is None:
        raise AuthError("INVALID_REFRESH", "刷新令牌无效", 401)

    # Serialize all generations in the family, including replay of an older token.
    await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(str(session.family_id), 0))))
    session = await db.scalar(
        select(UserSession).where(UserSession.id == session.id)
        .with_for_update().execution_options(populate_existing=True)
    )

    if session.revoked_at is not None:
        await db.execute(
            update(UserSession)
            .where(UserSession.family_id == session.family_id, UserSession.revoked_at.is_(None))
            .values(revoked_at=datetime.now(UTC))
        )
        await db.commit()
        raise AuthError("INVALID_REFRESH", "刷新令牌无效", 401)

    if session.expires_at < datetime.now(UTC):
        raise AuthError("REFRESH_EXPIRED", "刷新令牌已过期", 401)

    user = await db.get(User, session.user_id)
    if user is None or user.status != "active" or not user.is_active:
        raise AuthError("ACCOUNT_DISABLED", "账号不可用", 403)

    session.revoked_at = datetime.now(UTC)
    new_refresh = _create_refresh_token()
    new_session = UserSession(
        user_id=user.id,
        family_id=session.family_id,
        refresh_token_hash=hash_token(new_refresh),
        device_name=session.device_name,
        ip_hash_or_masked=session.ip_hash_or_masked,
        user_agent_summary=session.user_agent_summary,
        expires_at=datetime.now(UTC) + timedelta(days=settings.refresh_token_ttl_days),
    )
    db.add(new_session)

    access_token = create_access_token(user.id, user.role)
    await db.commit()

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": settings.access_token_ttl_minutes * 60,
        "refresh_token": new_refresh,
    }


# ---------- 登出 ----------

async def revoke_session(db: AsyncSession, refresh_token: str) -> None:
    session = await db.scalar(
        select(UserSession).where(
            UserSession.refresh_token_hash.in_(token_hash_candidates(refresh_token))
        )
    )
    if session and session.revoked_at is None:
        session.revoked_at = datetime.now(UTC)
        await db.commit()


async def revoke_all_sessions(
    db: AsyncSession, user_id: uuid.UUID, *, commit: bool = True
) -> None:
    now = datetime.now(UTC)
    await db.execute(
        update(UserSession)
        .where(
            UserSession.user_id == user_id,
            UserSession.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )
    if commit:
        await db.commit()


async def reset_password(
    db: AsyncSession,
    *,
    target: str,
    new_password: str,
) -> None:
    """按账号查找用户并重置密码，不暴露账号是否存在。"""
    user = await _find_by_account(db, target)
    if user is None:
        raise AuthError("RESET_FAILED", "重置密码失败，请检查账号或验证码", 400)

    user.hashed_password = hash_password(new_password)
    await revoke_all_sessions(db, user.id, commit=False)
    await db.commit()


# ---------- 审批 ----------

async def approve_user(db: AsyncSession, user_id: uuid.UUID) -> User:
    user = await db.scalar(select(User).where(User.id == user_id).with_for_update())
    if user is None:
        raise AuthError("USER_NOT_FOUND", "用户不存在", 404)
    if user.status != "pending":
        raise AuthError("NOT_PENDING", "只有待审批账号可以审批", 409)
    user.status = "active"
    user.is_active = True
    if user.applied_role == "photographer":
        user.role = "photographer"
    await db.commit()
    await db.refresh(user)

    if user.email:
        _send_email_notification(user.email, "账号审批已通过", "account_approved", user.username)

    return user


async def reject_user(db: AsyncSession, user_id: uuid.UUID) -> User:
    user = await db.scalar(select(User).where(User.id == user_id).with_for_update())
    if user is None:
        raise AuthError("USER_NOT_FOUND", "用户不存在", 404)
    if user.status != "pending":
        raise AuthError("NOT_PENDING", "只有待审批账号可以审批", 409)
    user.status = "disabled"
    user.is_active = False
    await db.commit()
    await db.refresh(user)

    if user.email:
        _send_email_notification(user.email, "注册申请结果", "account_rejected", user.username)

    return user
