"""第三方登录（QQ / VDS）业务服务。"""

from __future__ import annotations

import json
import re
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.redis import redis
from app.core.security import (
    decrypt_secret,
    encrypt_secret,
    hash_password,
    hash_token,
    password_needs_rehash,
)
from app.models.audit import AuditLog
from app.models.third_party import UserThirdParty
from app.models.user import User, UserSession
from app.providers.qq import OAuthError, QqOAuthProvider
from app.providers.vds import VdsOAuthProvider
from app.services import auth as auth_service
from app.services import otp as otp_service
from app.services import site_setting
from app.services.audit_chain import seal_audit_log_async
from app.utils import mask_ip

OAUTH_STATE_TTL_SECONDS = 600
OAUTH_PENDING_TTL_SECONDS = 600
APP_STATE_PREFIX = "app_"
SUPPORTED_PROVIDERS = {"qq", "vds"}
PROVIDER_LABELS = {"qq": "QQ", "vds": "VDS 账户"}


def _oauth_token_aad(user_id: uuid.UUID, provider: str, field: str) -> bytes:
    """将第三方令牌密文与归属用户、渠道与字段名强绑定，防止跨行密文替换攻击。"""
    return f"third_party:{user_id}:{provider}:{field}".encode()


def encrypt_third_party_token(
    value: str | None, *, user_id: uuid.UUID, provider: str, field: str
) -> str | None:
    return encrypt_secret(value, aad=_oauth_token_aad(user_id, provider, field))


def decrypt_third_party_token(
    value: str | None, *, user_id: uuid.UUID, provider: str, field: str
) -> str | None:
    return decrypt_secret(value, aad=_oauth_token_aad(user_id, provider, field))


def _state_key(token: str) -> str:
    return f"oauth:state:{token}"


def _pending_key(token: str) -> str:
    return f"oauth:pending:{token}"


def _new_opaque_token() -> str:
    return secrets.token_urlsafe(32)


def _now() -> datetime:
    return datetime.now(UTC)


def _expires_at(seconds: str | int | None) -> datetime | None:
    if seconds is None:
        return None
    try:
        return _now() + timedelta(seconds=int(seconds))
    except (TypeError, ValueError):
        return None


async def _save_oauth_state(state: str, payload: dict) -> None:
    await redis.set(
        _state_key(state),
        json.dumps(payload, ensure_ascii=False),
        ex=OAUTH_STATE_TTL_SECONDS,
    )


async def take_oauth_state(state: str) -> dict | None:
    raw = await redis.getdel(_state_key(state))
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


async def save_pending_oauth(
    token: str,
    *,
    provider: str,
    provider_user_id: str,
    unionid: str | None,
    nickname: str,
    avatar_url: str | None,
    return_to: str | None = None,
    extra: dict | None = None,
) -> None:
    payload: dict = {
        "provider": provider,
        "provider_user_id": provider_user_id,
        "unionid": unionid,
        "nickname": nickname,
        "avatar_url": avatar_url,
        "return_to": return_to,
    }
    if extra:
        payload.update(extra)
    await redis.set(
        _pending_key(token),
        json.dumps(payload, ensure_ascii=False),
        ex=OAUTH_PENDING_TTL_SECONDS,
    )


async def peek_pending_oauth(token: str) -> dict | None:
    raw = await redis.get(_pending_key(token))
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


async def take_pending_oauth(token: str) -> dict | None:
    raw = await redis.getdel(_pending_key(token))
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


def _get_provider(provider: str) -> QqOAuthProvider | VdsOAuthProvider:
    if provider == "qq":
        return QqOAuthProvider()
    if provider == "vds":
        return VdsOAuthProvider()
    raise OAuthError("OAUTH_PROVIDER_UNSUPPORTED", "暂不支持该登录方式", 400)


async def build_authorize_url(
    provider: str,
    *,
    mode: str = "login",
    user: User | None = None,
    return_to: str | None = None,
    client_type: str = "web",
) -> str:
    provider_instance = _get_provider(provider)
    if not provider_instance.configured:
        label = PROVIDER_LABELS.get(provider, provider)
        raise OAuthError(
            f"OAUTH_{provider.upper()}_UNAVAILABLE",
            f"{label} 登录暂未配置",
            status_code=503,
        )

    raw_state = _new_opaque_token()
    state = f"{APP_STATE_PREFIX}{raw_state}" if client_type == "app" else raw_state
    payload: dict[str, str | None] = {
        "mode": mode,
        "provider": provider,
        "return_to": return_to,
        "client_type": "app" if client_type == "app" else "web",
    }
    if user is not None:
        payload["user_id"] = str(user.id)

    if isinstance(provider_instance, VdsOAuthProvider):
        verifier, challenge = VdsOAuthProvider.generate_pkce()
        payload["code_verifier"] = verifier
        await _save_oauth_state(state, payload)
        return provider_instance.build_authorize_url(state, challenge)

    await _save_oauth_state(state, payload)
    return provider_instance.build_authorize_url(state)


async def _find_binding(
    db: AsyncSession,
    provider: str,
    provider_user_id: str,
    unionid: str | None,
) -> UserThirdParty | None:
    conditions = [
        and_(
            UserThirdParty.provider == provider,
            UserThirdParty.provider_user_id == provider_user_id,
        )
    ]
    if unionid:
        conditions.append(
            and_(
                UserThirdParty.provider == provider,
                UserThirdParty.unionid == unionid,
            )
        )
    rows = (
        await db.scalars(
            select(UserThirdParty).where(or_(*conditions)).order_by(UserThirdParty.created_at)
        )
    ).all()
    if rows:
        return rows[0]
    return None


async def _issue_tokens(db: AsyncSession, user: User) -> dict:
    access_token = auth_service.create_access_token(user.id, user.role)
    refresh_token = auth_service._create_refresh_token()
    db.add(
        UserSession(
            user_id=user.id,
            refresh_token_hash=hash_token(refresh_token),
            expires_at=_now() + timedelta(days=settings.refresh_token_ttl_days),
        )
    )
    await db.commit()
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": settings.access_token_ttl_minutes * 60,
        "refresh_token": refresh_token,
    }


async def _write_oauth_audit(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    action: str,
    provider: str,
    provider_user_id: str,
    client_ip: str | None,
    extra: dict | None = None,
) -> None:
    meta = {"provider": provider, "provider_user_id": provider_user_id}
    if extra:
        meta.update(extra)
    row = AuditLog(
        actor_user_id=user_id,
        action=action,
        target_type="user",
        target_id=str(user_id),
        ip_masked=mask_ip(client_ip) if client_ip else None,
        metadata_json=meta,
    )
    await seal_audit_log_async(db, row)


def _sync_vds_user_fields(user: User, profile: dict) -> None:
    """更新用户保存的 VDS 原始资料（绝不未经同意覆盖用户自定义的 display_name 或 avatar_url）。"""
    uid = profile.get("provider_user_id")
    if uid and not user.vds_uid:
        user.vds_uid = str(uid)[:128]
    vds_nickname = profile.get("vds_nickname")
    if vds_nickname:
        user.vds_nickname = str(vds_nickname)[:128]
    vds_username = profile.get("vds_username")
    if vds_username:
        user.vds_username = str(vds_username)[:128]
    vds_avatar = profile.get("vds_avatar_url") or profile.get("avatar_url")
    if vds_avatar:
        user.vds_avatar_url = str(vds_avatar)[:500]


async def _match_vds_contacts(
    db: AsyncSession,
    *,
    email: str | None,
    email_verified: bool,
    phone: str | None,
    phone_verified: bool,
) -> tuple[str, User | None]:
    """仅用已验证的联系方式匹配本站已验证账号，并检测双联系方式冲突。"""
    email_user: User | None = None
    phone_user: User | None = None
    if email and email_verified:
        email_user = await db.scalar(
            select(User).where(
                User.email == email,
                User.email_verified_at.is_not(None),
            )
        )
    if phone and phone_verified:
        phone_user = await db.scalar(
            select(User).where(
                User.phone_e164 == phone,
                User.phone_verified_at.is_not(None),
            )
        )
    if email_user is not None and phone_user is not None and email_user.id != phone_user.id:
        return "conflict", None
    matched = email_user or phone_user
    if matched is not None:
        return "matched", matched
    return "none", None


def _user_payload(user: User) -> dict:
    return {
        "id": str(user.id),
        "uid": user.uid,
        "username": user.username,
        "display_name": user.display_name,
        "role": user.role,
        "avatar_url": auth_service._get_avatar_url(user),
        "bio": user.bio or "",
        "vds_uid": user.vds_uid,
        "vds_avatar_url": user.vds_avatar_url,
        "use_vds_avatar": bool(user.use_vds_avatar),
        "use_vds_nickname": bool(user.use_vds_nickname),
    }


async def exchange_and_resolve(
    db: AsyncSession,
    *,
    provider: str,
    code: str,
    state: str,
    client_ip: str | None = None,
) -> dict:
    if provider not in SUPPORTED_PROVIDERS:
        raise OAuthError("OAUTH_PROVIDER_UNSUPPORTED", "暂不支持该登录方式", 400)

    state_payload = await take_oauth_state(state)
    if not state_payload or state_payload.get("provider") != provider:
        raise OAuthError("OAUTH_STATE_INVALID", "授权状态无效，请重新发起", 400)

    provider_instance = _get_provider(provider)
    if isinstance(provider_instance, VdsOAuthProvider):
        code_verifier = state_payload.get("code_verifier")
        if not code_verifier or not isinstance(code_verifier, str):
            raise OAuthError("OAUTH_STATE_INVALID", "授权状态无效，请重新发起", 400)
        oauth_profile = await provider_instance.exchange_code(code, code_verifier)
    else:
        oauth_profile = await provider_instance.exchange_code(code)

    mode = state_payload.get("mode", "login")
    provider_user_id = oauth_profile["provider_user_id"]
    unionid = oauth_profile.get("unionid")
    label = PROVIDER_LABELS.get(provider, provider)

    if mode == "bind":
        user_id = state_payload.get("user_id")
        if not user_id:
            raise OAuthError("OAUTH_BIND_FAILED", "绑定会话无效", 400)
        user = await db.get(User, uuid.UUID(user_id))
        if user is None:
            raise OAuthError("OAUTH_USER_NOT_FOUND", "用户不存在", 404)

        existing = await _find_binding(db, provider, provider_user_id, unionid)
        if existing is not None and existing.user_id != user.id:
            raise OAuthError(
                "OAUTH_ALREADY_BOUND",
                f"该 {label} 已绑定其他账号",
                status_code=409,
            )
        user_existing = await db.scalar(
            select(UserThirdParty).where(
                UserThirdParty.user_id == user.id,
                UserThirdParty.provider == provider,
            )
        )
        if user_existing is not None and user_existing.provider_user_id != provider_user_id:
            raise OAuthError(
                "OAUTH_USER_ALREADY_BOUND",
                f"当前账号已绑定其他 {label}，请先解绑后再更换",
                status_code=409,
            )
        enc_access = encrypt_third_party_token(
            oauth_profile.get("access_token"),
            user_id=user.id,
            provider=provider,
            field="access_token",
        )
        enc_refresh = encrypt_third_party_token(
            oauth_profile.get("refresh_token"),
            user_id=user.id,
            provider=provider,
            field="refresh_token",
        )
        if existing is None:
            token_expires_at = _expires_at(oauth_profile.get("expires_in"))
            db.add(
                UserThirdParty(
                    user_id=user.id,
                    provider=provider,
                    provider_user_id=provider_user_id,
                    unionid=unionid,
                    access_token=enc_access,
                    refresh_token=enc_refresh,
                    expires_at=token_expires_at,
                    raw_profile=oauth_profile.get("raw_profile") or {},
                )
            )
        else:
            existing.unionid = unionid
            existing.access_token = enc_access
            existing.refresh_token = enc_refresh
            existing.expires_at = _expires_at(oauth_profile.get("expires_in"))
            existing.raw_profile = oauth_profile.get("raw_profile") or {}
            existing.updated_at = _now()
        if provider == "vds":
            _sync_vds_user_fields(user, oauth_profile)
        await _write_oauth_audit(
            db,
            user_id=user.id,
            action="oauth_bind",
            provider=provider,
            provider_user_id=provider_user_id,
            client_ip=client_ip,
        )
        await db.commit()
        return {
            "bound": True,
            "provider": provider,
            "user": _user_payload(user),
            "return_to": state_payload.get("return_to"),
        }

    # login 模式：已有绑定则直接登录，未绑定时检测已有账号匹配或进入注册流程。
    existing = await _find_binding(db, provider, provider_user_id, unionid)
    if existing is not None:
        user = await db.get(User, existing.user_id)
        if user is None:
            raise OAuthError("OAUTH_USER_NOT_FOUND", "绑定的账号不存在", 404)
        if user.status != "active" or not user.is_active:
            if user.status == "pending":
                raise OAuthError(
                    "PENDING_APPROVAL",
                    "账号尚未通过审批，请耐心等待",
                    status_code=403,
                )
            raise OAuthError("ACCOUNT_DISABLED", "账号已被禁用", 403)
        existing.access_token = encrypt_third_party_token(
            oauth_profile.get("access_token"),
            user_id=user.id,
            provider=provider,
            field="access_token",
        )
        existing.refresh_token = encrypt_third_party_token(
            oauth_profile.get("refresh_token"),
            user_id=user.id,
            provider=provider,
            field="refresh_token",
        )
        existing.expires_at = _expires_at(oauth_profile.get("expires_in"))
        existing.raw_profile = oauth_profile.get("raw_profile") or existing.raw_profile or {}
        existing.updated_at = _now()
        if provider == "vds":
            _sync_vds_user_fields(user, oauth_profile)
        user.last_login_at = _now()
        if client_ip is not None:
            user.last_login_ip = client_ip
        await _write_oauth_audit(
            db,
            user_id=user.id,
            action="oauth_login",
            provider=provider,
            provider_user_id=provider_user_id,
            client_ip=client_ip,
        )
        tokens = await _issue_tokens(db, user)
        return {
            "bound": True,
            "user": _user_payload(user),
            "return_to": state_payload.get("return_to"),
            **tokens,
        }

    oauth_token = _new_opaque_token()
    match_status = "none"
    matched_user: User | None = None
    vds_profile_public: dict | None = None
    extra_pending: dict = {
        "raw_profile": oauth_profile.get("raw_profile") or {},
        "access_token_enc": encrypt_secret(oauth_profile.get("access_token"), aad=b"oauth_pending"),
        "refresh_token_enc": encrypt_secret(oauth_profile.get("refresh_token"), aad=b"oauth_pending"),
        "expires_in": oauth_profile.get("expires_in"),
    }

    if provider == "vds":
        vds_email = oauth_profile.get("email")
        vds_email_verified = bool(oauth_profile.get("email_verified"))
        vds_phone = oauth_profile.get("phone")
        vds_phone_verified = bool(oauth_profile.get("phone_verified"))
        match_status, matched_user = await _match_vds_contacts(
            db,
            email=vds_email,
            email_verified=vds_email_verified,
            phone=vds_phone,
            phone_verified=vds_phone_verified,
        )
        email_taken = await auth_service._email_exists(db, vds_email) if vds_email else False
        phone_taken = await auth_service._phone_exists(db, vds_phone) if vds_phone else False
        extra_pending.update(
            {
                "vds_nickname": oauth_profile.get("vds_nickname"),
                "vds_username": oauth_profile.get("vds_username"),
                "vds_avatar_url": oauth_profile.get("avatar_url"),
                "email": vds_email,
                "email_verified": vds_email_verified,
                "phone": vds_phone,
                "phone_verified": vds_phone_verified,
                "match_status": match_status,
                "matched_user_id": str(matched_user.id) if matched_user else None,
            }
        )
        vds_profile_public = {
            "vds_uid": provider_user_id,
            "vds_nickname": oauth_profile.get("vds_nickname") or oauth_profile["nickname"],
            "vds_username": oauth_profile.get("vds_username"),
            "vds_avatar_url": oauth_profile.get("avatar_url"),
            "email": vds_email,
            "email_verified": vds_email_verified,
            "email_taken": email_taken,
            "phone": vds_phone,
            "phone_verified": vds_phone_verified,
            "phone_taken": phone_taken,
        }

    await save_pending_oauth(
        oauth_token,
        provider=provider,
        provider_user_id=provider_user_id,
        unionid=unionid,
        nickname=oauth_profile["nickname"],
        avatar_url=oauth_profile.get("avatar_url"),
        return_to=state_payload.get("return_to"),
        extra=extra_pending,
    )
    resp: dict = {
        "bound": False,
        "oauth_token": oauth_token,
        "provider": provider,
        "nickname": oauth_profile["nickname"],
        "return_to": state_payload.get("return_to"),
        "match_status": match_status,
    }
    if matched_user is not None:
        resp["matched_account"] = {
            "uid": matched_user.uid,
            "display_name": matched_user.display_name,
            "avatar_url": auth_service._get_avatar_url(matched_user),
        }
    if vds_profile_public is not None:
        resp["vds_profile"] = vds_profile_public
    return resp


async def bind_with_credentials(
    db: AsyncSession,
    *,
    oauth_token: str,
    account: str,
    password: str,
    use_matched_account: bool = False,
    expected_provider: str | None = None,
    client_ip: str | None = None,
) -> dict:
    pending = await peek_pending_oauth(oauth_token)
    if not pending:
        raise OAuthError("OAUTH_PENDING_EXPIRED", "授权已过期，请重新发起", 400)
    if expected_provider is not None and pending.get("provider") != expected_provider:
        raise OAuthError("OAUTH_PROVIDER_MISMATCH", "授权方式不匹配，请重新发起", 400)

    user: User | None = None
    if use_matched_account:
        matched_id = pending.get("matched_user_id")
        if not matched_id:
            raise OAuthError("OAUTH_MATCH_NOT_FOUND", "未找到可绑定的匹配账号，请手动输入账号密码", 400)
        try:
            user = await db.get(User, uuid.UUID(str(matched_id)))
        except ValueError:
            user = None
    else:
        user = await auth_service._find_by_account(db, account)

    if user is None or not auth_service.verify_password(password, user.hashed_password):
        fail_key = f"oauth:bind_fail:{oauth_token}"
        fails = await redis.incr(fail_key)
        if fails == 1:
            await redis.expire(fail_key, OAUTH_PENDING_TTL_SECONDS)
        if fails >= 5:
            await take_pending_oauth(oauth_token)
            await redis.delete(fail_key)
            raise OAuthError(
                "OAUTH_PENDING_EXPIRED",
                "尝试次数过多，授权已失效，请重新发起",
                400,
            )
        raise OAuthError(
            "INVALID_CREDENTIALS",
            "密码错误，请重新输入" if use_matched_account else "用户名或密码错误",
            401,
        )
    if user.status != "active" or not user.is_active:
        if user.status == "pending":
            raise OAuthError(
                "PENDING_APPROVAL",
                "账号尚未通过审批，请耐心等待",
                status_code=403,
            )
        raise OAuthError("ACCOUNT_DISABLED", "账号已被禁用", 403)

    existing = await _find_binding(
        db,
        pending["provider"],
        pending["provider_user_id"],
        pending.get("unionid"),
    )
    if existing is not None and existing.user_id != user.id:
        label = PROVIDER_LABELS.get(pending["provider"], pending["provider"])
        raise OAuthError(
            "OAUTH_ALREADY_BOUND",
            f"该 {label} 已绑定其他账号",
            status_code=409,
        )
    user_existing = await db.scalar(
        select(UserThirdParty).where(
            UserThirdParty.user_id == user.id,
            UserThirdParty.provider == pending["provider"],
        )
    )
    if user_existing is not None and user_existing.provider_user_id != pending["provider_user_id"]:
        label = PROVIDER_LABELS.get(pending["provider"], pending["provider"])
        raise OAuthError(
            "OAUTH_USER_ALREADY_BOUND",
            f"该本站账号已绑定其他 {label}，请先在账号设置中解绑",
            status_code=409,
        )

    consumed = await take_pending_oauth(oauth_token)
    if not consumed:
        raise OAuthError("OAUTH_PENDING_EXPIRED", "授权已过期，请重新发起", 400)
    await redis.delete(f"oauth:bind_fail:{oauth_token}")

    raw_access = decrypt_secret(consumed.get("access_token_enc"), aad=b"oauth_pending") or consumed.get("access_token")
    raw_refresh = decrypt_secret(consumed.get("refresh_token_enc"), aad=b"oauth_pending") or consumed.get("refresh_token")
    enc_access = encrypt_third_party_token(
        raw_access,
        user_id=user.id,
        provider=consumed["provider"],
        field="access_token",
    )
    enc_refresh = encrypt_third_party_token(
        raw_refresh,
        user_id=user.id,
        provider=consumed["provider"],
        field="refresh_token",
    )
    if existing is None:
        db.add(
            UserThirdParty(
                user_id=user.id,
                provider=consumed["provider"],
                provider_user_id=consumed["provider_user_id"],
                unionid=consumed.get("unionid"),
                access_token=enc_access,
                refresh_token=enc_refresh,
                expires_at=_expires_at(consumed.get("expires_in")),
                raw_profile=consumed.get("raw_profile") or {},
            )
        )
    else:
        existing.access_token = enc_access
        existing.refresh_token = enc_refresh
        existing.expires_at = _expires_at(consumed.get("expires_in"))
        existing.raw_profile = consumed.get("raw_profile") or existing.raw_profile or {}
        existing.updated_at = _now()

    if consumed["provider"] == "vds":
        _sync_vds_user_fields(user, consumed)

    if password_needs_rehash(user.hashed_password):
        user.hashed_password = hash_password(password)

    user.last_login_at = _now()
    if client_ip is not None:
        user.last_login_ip = client_ip
    await _write_oauth_audit(
        db,
        user_id=user.id,
        action="oauth_bind",
        provider=consumed["provider"],
        provider_user_id=consumed["provider_user_id"],
        client_ip=client_ip,
        extra={"via_matched": use_matched_account},
    )
    try:
        tokens = await _issue_tokens(db, user)
    except IntegrityError as exc:
        await db.rollback()
        label = PROVIDER_LABELS.get(consumed["provider"], consumed["provider"])
        raise OAuthError(
            "OAUTH_ALREADY_BOUND",
            f"该 {label} 已绑定其他账号",
            status_code=409,
        ) from exc
    return {
        "bound": True,
        "user": _user_payload(user),
        "return_to": consumed.get("return_to"),
        **tokens,
    }


async def register_with_vds(
    db: AsyncSession,
    *,
    oauth_token: str,
    username: str,
    password: str,
    password_confirm: str,
    use_vds_nickname: bool,
    display_name: str,
    use_vds_avatar: bool,
    email: str = "",
    email_code: str = "",
    phone: str = "",
    phone_code: str = "",
    applied_role: str | None = None,
    application_reason: str | None = None,
    application_portfolio: str | None = None,
    terms_accepted: bool = False,
    privacy_accepted: bool = False,
    terms_version: str = "",
    privacy_version: str = "",
    client_ip: str | None = None,
) -> dict:
    """使用 VDS 授权完成新用户注册、创建绑定并直接建立本站登录会话。"""
    pending = await peek_pending_oauth(oauth_token)
    if not pending:
        raise OAuthError("OAUTH_PENDING_EXPIRED", "VDS 授权已过期，请重新发起登录", 400)
    if pending.get("provider") != "vds":
        raise OAuthError("OAUTH_PROVIDER_MISMATCH", "授权方式不匹配", 400)

    reg_cfg = await site_setting.get_registration_config(db)
    if not reg_cfg.get("registration_enabled", True):
        raise OAuthError("REGISTRATION_CLOSED", "当前暂不开放注册，请关注公告", 403)

    if not terms_accepted or not privacy_accepted:
        raise OAuthError("LEGAL_CONSENT_REQUIRED", "请先阅读并同意用户协议和隐私政策", 422)

    if password != password_confirm:
        raise OAuthError("PASSWORD_MISMATCH", "两次输入的密码不一致", 422)
    if (
        len(password) < 8
        or len(password) > 128
        or not re.search(r"[A-Z]", password)
        or not re.search(r"[a-z]", password)
        or not re.search(r"[0-9]", password)
    ):
        raise OAuthError("WEAK_PASSWORD", "密码长度需 8-128 位，且包含大写字母、小写字母和数字", 422)

    cleaned_username = username.strip()
    if len(cleaned_username) < 3 or len(cleaned_username) > 64:
        raise OAuthError("INVALID_USERNAME", "用户名长度需为 3-64 个字符", 422)
    if await auth_service._username_exists(db, cleaned_username):
        raise OAuthError("USERNAME_TAKEN", "用户名已被占用", 409)

    if applied_role is not None and applied_role != "photographer":
        raise OAuthError("INVALID_ROLE", "申请角色仅支持 photographer", 422)

    vds_uid = str(pending["provider_user_id"])
    existing_binding = await _find_binding(db, "vds", vds_uid, None)
    if existing_binding is not None:
        raise OAuthError("OAUTH_ALREADY_BOUND", "该 VDS 账户已绑定其他本站账号", 409)

    # 昵称偏好
    vds_nickname = (pending.get("vds_nickname") or pending.get("nickname") or "").strip()
    if use_vds_nickname and vds_nickname:
        final_display_name = vds_nickname[:64]
    else:
        final_display_name = display_name.strip()[:64]
    if not final_display_name:
        raise OAuthError("INVALID_NAME", "请填写本站昵称", 422)

    # 头像偏好（无论是否开启，都保留 vds_avatar_url）
    vds_avatar_url = pending.get("vds_avatar_url") or pending.get("avatar_url")
    final_use_vds_avatar = bool(use_vds_avatar and vds_avatar_url)

    # 联系方式与验证状态校验
    vds_email = (pending.get("email") or "").strip().lower()
    vds_email_verified = bool(pending.get("email_verified"))
    vds_phone = auth_service._normalize_phone(pending.get("phone") or "")
    vds_phone_verified = bool(pending.get("phone_verified"))

    final_email = email.strip().lower()
    final_phone = auth_service._normalize_phone(phone)

    if not final_email and not final_phone:
        raise OAuthError("CONTACT_REQUIRED", "请至少填写并验证手机号或邮箱其中一种联系方式", 422)

    email_verified = False
    if final_email:
        if "@" not in final_email or len(final_email) > 255:
            raise OAuthError("INVALID_EMAIL", "请输入有效的邮箱地址", 422)
        if await auth_service._email_exists(db, final_email):
            raise OAuthError("EMAIL_TAKEN", "该邮箱已被其他账号占用，请更换其他邮箱", 409)
        if final_email == vds_email and vds_email_verified:
            email_verified = True
        else:
            try:
                await otp_service.verify_otp(db, target=final_email, purpose="register", code=email_code)
                email_verified = True
            except otp_service.OtpError as exc:
                raise OAuthError(exc.code, exc.message, 400) from exc

    phone_verified = False
    if final_phone:
        if len(final_phone) < 6 or len(final_phone) > 32:
            raise OAuthError("INVALID_PHONE", "请输入有效的手机号", 422)
        if await auth_service._phone_exists(db, final_phone):
            raise OAuthError("PHONE_TAKEN", "该手机号已被其他账号占用，请更换其他手机号", 409)
        if final_phone == vds_phone and vds_phone_verified:
            phone_verified = True
        else:
            try:
                await otp_service.verify_otp(db, target=final_phone, purpose="register", code=phone_code)
                phone_verified = True
            except otp_service.OtpError as exc:
                raise OAuthError(exc.code, exc.message, 400) from exc

    # 原子消耗 oauth_token，防止并发重复提交注册
    consumed = await take_pending_oauth(oauth_token)
    if not consumed:
        raise OAuthError("OAUTH_PENDING_EXPIRED", "VDS 授权已失效或已提交，请勿重复提交", 409)

    now = _now()
    stored_email = final_email if final_email else f"vds.{uuid.uuid4().hex[:12]}@no-email.local"
    user = User(
        username=cleaned_username,
        display_name=final_display_name,
        email=stored_email,
        email_verified_at=now if (final_email and email_verified) else None,
        phone_e164=final_phone or None,
        phone_verified_at=now if (final_phone and phone_verified) else None,
        hashed_password=hash_password(password),
        role="member",
        status="active",
        is_active=True,
        applied_role=applied_role,
        application_reason=application_reason,
        application_portfolio=application_portfolio,
        terms_version=terms_version.strip()[:32] or None,
        privacy_version=privacy_version.strip()[:32] or None,
        legal_accepted_at=now,
        register_ip=client_ip,
        last_login_at=now,
        last_login_ip=client_ip,
        vds_uid=vds_uid[:128],
        vds_nickname=vds_nickname[:128] if vds_nickname else None,
        vds_username=(consumed.get("vds_username") or "")[:128] or None,
        vds_avatar_url=vds_avatar_url[:500] if vds_avatar_url else None,
        use_vds_nickname=bool(use_vds_nickname and vds_nickname),
        use_vds_avatar=final_use_vds_avatar,
    )
    db.add(user)
    try:
        await db.flush()
        raw_access = decrypt_secret(consumed.get("access_token_enc"), aad=b"oauth_pending") or consumed.get("access_token")
        raw_refresh = decrypt_secret(consumed.get("refresh_token_enc"), aad=b"oauth_pending") or consumed.get("refresh_token")
        enc_access = encrypt_third_party_token(
            raw_access,
            user_id=user.id,
            provider="vds",
            field="access_token",
        )
        enc_refresh = encrypt_third_party_token(
            raw_refresh,
            user_id=user.id,
            provider="vds",
            field="refresh_token",
        )
        db.add(
            UserThirdParty(
                user_id=user.id,
                provider="vds",
                provider_user_id=vds_uid,
                unionid=None,
                access_token=enc_access,
                refresh_token=enc_refresh,
                expires_at=_expires_at(consumed.get("expires_in")),
                raw_profile=consumed.get("raw_profile") or {},
            )
        )
        await _write_oauth_audit(
            db,
            user_id=user.id,
            action="oauth_register",
            provider="vds",
            provider_user_id=vds_uid,
            client_ip=client_ip,
            extra={
                "use_vds_nickname": user.use_vds_nickname,
                "use_vds_avatar": user.use_vds_avatar,
            },
        )
        tokens = await _issue_tokens(db, user)
    except IntegrityError as exc:
        await db.rollback()
        raise OAuthError("ACCOUNT_CONFLICT", "用户名、联系方式或 VDS 账号已被占用，请检查后重试", 409) from exc

    await db.refresh(user)
    return {
        "bound": True,
        "registered": True,
        "user": _user_payload(user),
        "return_to": consumed.get("return_to"),
        **tokens,
    }


async def list_bindings(db: AsyncSession, user: User) -> list[dict]:
    rows = (
        await db.scalars(
            select(UserThirdParty)
            .where(UserThirdParty.user_id == user.id)
            .order_by(UserThirdParty.created_at)
        )
    ).all()
    return [
        {
            "provider": row.provider,
            "provider_user_id": row.provider_user_id,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }
        for row in rows
    ]


async def unbind_provider(db: AsyncSession, user: User, provider: str) -> None:
    rows = (
        await db.scalars(
            select(UserThirdParty).where(
                UserThirdParty.user_id == user.id,
                UserThirdParty.provider == provider,
            )
        )
    ).all()
    for row in rows:
        await db.delete(row)
    if provider == "vds":
        user.vds_uid = None
        user.use_vds_avatar = False
    await db.commit()


async def is_oauth_public_enabled(db: AsyncSession, provider: str | None = None) -> bool:
    from app.services import site_setting

    cfg = await site_setting.get_oauth_config(db)
    if not cfg.get("enabled", False):
        return False
    if provider and provider not in SUPPORTED_PROVIDERS:
        return False
    key = f"{provider}_enabled"
    return bool(cfg.get(key, False))

