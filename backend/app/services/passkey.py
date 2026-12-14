"""WebAuthn / Passkeys 业务服务（成员一键免密登录 + 可选管理员 MFA 与应急恢复码）。"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

import webauthn
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.exceptions import (
    InvalidAuthenticationResponse,
    InvalidRegistrationResponse,
)
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.core.config import settings
from app.core.redis import redis
from app.core.security import constant_time_equal, derive_subkey, hash_token
from app.models.passkey import UserPasskey, UserRecoveryCode
from app.models.user import User, UserSession
from app.services import auth as auth_service

PASSKEY_CHALLENGE_TTL_SECONDS = 300
MFA_PENDING_TTL_SECONDS = 300
MAX_PASSKEYS_PER_USER = 10
RECOVERY_CODE_COUNT = 8


class PasskeyError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(message)


def _now() -> datetime:
    return datetime.now(UTC)


def _reg_key(challenge_id: str) -> str:
    return f"passkey:reg:{challenge_id}"


def _auth_key(challenge_id: str) -> str:
    return f"passkey:auth:{challenge_id}"


def _mfa_key(mfa_token: str) -> str:
    return f"passkey:mfa:{mfa_token}"


def _hash_recovery_code(raw_code: str) -> str:
    normalized = raw_code.strip().upper().replace("-", "").replace(" ", "")
    key = derive_subkey("hmac:recovery_code")
    return hmac.new(key, normalized.encode(), hashlib.sha256).hexdigest()


def _generate_recovery_code() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    part1 = "".join(secrets.choice(alphabet) for _ in range(4))
    part2 = "".join(secrets.choice(alphabet) for _ in range(4))
    return f"{part1}-{part2}"


def resolve_rp_id(origin: str | None) -> str:
    """解析 RP ID：生产固定为 settings.webauthn_rp_id；本地开发环境兼容 localhost。"""
    if not settings.is_production and origin:
        host = (urlsplit(origin).hostname or "").lower()
        if host in {"localhost", "127.0.0.1"}:
            return host
    return settings.webauthn_rp_id


def allowed_webauthn_origins() -> list[str]:
    """允许的 WebAuthn Origin 列表（含 Web 正式源、本地开发源及 Android APK 签名哈希源）。"""
    origins: list[str] = []
    for raw in [
        *settings.cors_origins,
        *(o.strip() for o in settings.webauthn_extra_origins.split(",") if o.strip()),
    ]:
        cleaned = raw.strip().rstrip("/")
        if cleaned and cleaned not in origins:
            origins.append(cleaned)
    return origins


async def user_has_passkeys(db: AsyncSession, user_id: uuid.UUID) -> bool:
    count = await db.scalar(
        select(func.count()).select_from(UserPasskey).where(UserPasskey.user_id == user_id)
    )
    return bool(count and count > 0)


async def create_pending_mfa(
    *,
    user_id: uuid.UUID,
    client_ip: str | None = None,
    user_agent: str | None = None,
) -> str:
    token = secrets.token_urlsafe(32)
    await redis.set(
        _mfa_key(token),
        json.dumps(
            {
                "user_id": str(user_id),
                "client_ip": client_ip,
                "user_agent": user_agent,
            }
        ),
        ex=MFA_PENDING_TTL_SECONDS,
    )
    return token


async def _peek_pending_mfa(mfa_token: str) -> dict | None:
    raw = await redis.get(_mfa_key(mfa_token))
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


async def _take_pending_mfa(mfa_token: str) -> dict | None:
    raw = await redis.getdel(_mfa_key(mfa_token))
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None


def _serialize_passkey(row: UserPasskey) -> dict:
    return {
        "id": str(row.id),
        "device_name": row.device_name,
        "aaguid": row.aaguid,
        "transports": row.transports or [],
        "backup_eligible": row.backup_eligible,
        "backup_state": row.backup_state,
        "last_used_at": row.last_used_at.isoformat() if row.last_used_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


async def _issue_session_for_user(
    db: AsyncSession,
    user: User,
    *,
    amr: list[str],
    client_ip: str | None = None,
    user_agent: str | None = None,
) -> dict:
    from app.utils import mask_ip

    user.last_login_at = _now()
    if client_ip is not None:
        user.last_login_ip = client_ip
    ip_masked = mask_ip(client_ip) if client_ip else None

    access_token = auth_service.create_access_token(user.id, user.role, amr=amr)
    refresh_token = auth_service._create_refresh_token()
    db.add(
        UserSession(
            user_id=user.id,
            refresh_token_hash=hash_token(refresh_token),
            ip_hash_or_masked=ip_masked,
            user_agent_summary=(user_agent or "")[:255],
            expires_at=_now() + timedelta(days=settings.refresh_token_ttl_days),
        )
    )
    await db.commit()
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": settings.access_token_ttl_minutes * 60,
        "refresh_token": refresh_token,
        "amr": amr,
        "user": {
            "id": str(user.id),
            "uid": user.uid,
            "username": user.username,
            "display_name": user.display_name,
            "role": user.role,
            "avatar_url": auth_service._get_avatar_url(user),
            "bio": user.bio or "",
        },
    }


async def _create_recovery_codes_for_user(db: AsyncSession, user_id: uuid.UUID) -> list[str]:
    existing = (
        await db.scalars(select(UserRecoveryCode).where(UserRecoveryCode.user_id == user_id))
    ).all()
    for row in existing:
        await db.delete(row)

    plain_codes: list[str] = []
    for _ in range(RECOVERY_CODE_COUNT):
        code = _generate_recovery_code()
        plain_codes.append(code)
        db.add(UserRecoveryCode(user_id=user_id, code_hash=_hash_recovery_code(code)))
    return plain_codes


def _to_descriptors(rows: list[UserPasskey]) -> list[PublicKeyCredentialDescriptor]:
    descriptors: list[PublicKeyCredentialDescriptor] = []
    for row in rows:
        valid_transports: list[AuthenticatorTransport] = []
        for t in row.transports or []:
            try:
                valid_transports.append(AuthenticatorTransport(t))
            except ValueError:
                continue
        descriptors.append(
            PublicKeyCredentialDescriptor(
                id=base64url_to_bytes(row.credential_id),
                transports=valid_transports or None,
            )
        )
    return descriptors


async def list_passkeys(db: AsyncSession, user: User) -> dict:
    rows = (
        await db.scalars(
            select(UserPasskey)
            .where(UserPasskey.user_id == user.id)
            .order_by(UserPasskey.created_at.desc())
        )
    ).all()
    remaining_codes = await db.scalar(
        select(func.count())
        .select_from(UserRecoveryCode)
        .where(UserRecoveryCode.user_id == user.id, UserRecoveryCode.used_at.is_(None))
    )
    return {
        "items": [_serialize_passkey(r) for r in rows],
        "recovery_codes_remaining": int(remaining_codes or 0),
        "admin_require_mfa": settings.admin_require_mfa,
    }


async def begin_registration(
    db: AsyncSession,
    user: User,
    *,
    origin: str | None = None,
) -> dict:
    existing = (
        await db.scalars(select(UserPasskey).where(UserPasskey.user_id == user.id))
    ).all()
    if len(existing) >= MAX_PASSKEYS_PER_USER:
        raise PasskeyError(
            "PASSKEY_LIMIT_REACHED",
            f"每个账号最多绑定 {MAX_PASSKEYS_PER_USER} 个通行密钥，请先移除不常用设备",
            400,
        )

    rp_id = resolve_rp_id(origin)
    challenge = secrets.token_bytes(32)
    options = webauthn.generate_registration_options(
        rp_id=rp_id,
        rp_name=settings.webauthn_rp_name,
        user_id=user.id.bytes,
        user_name=user.username,
        user_display_name=user.display_name or user.username,
        challenge=challenge,
        timeout=120_000,
        exclude_credentials=_to_descriptors(existing) or None,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.PREFERRED,
            user_verification=UserVerificationRequirement.PREFERRED,
        ),
    )

    challenge_id = secrets.token_urlsafe(24)
    await redis.set(
        _reg_key(challenge_id),
        json.dumps(
            {
                "challenge": bytes_to_base64url(challenge),
                "user_id": str(user.id),
                "rp_id": rp_id,
            }
        ),
        ex=PASSKEY_CHALLENGE_TTL_SECONDS,
    )
    return {
        "challenge_id": challenge_id,
        "options": json.loads(webauthn.options_to_json(options)),
    }


async def finish_registration(
    db: AsyncSession,
    user: User,
    *,
    challenge_id: str,
    credential: dict | str,
    device_name: str | None = None,
    transports: list[str] | None = None,
) -> dict:
    raw_state = await redis.getdel(_reg_key(challenge_id))
    if not raw_state:
        raise PasskeyError("PASSKEY_CHALLENGE_EXPIRED", "绑定请求已过期，请重新发起", 400)

    state = json.loads(raw_state)
    if state.get("user_id") != str(user.id):
        raise PasskeyError("PASSKEY_CHALLENGE_INVALID", "绑定请求与当前账号不匹配", 403)

    expected_challenge = base64url_to_bytes(state["challenge"])
    expected_rp_id = state["rp_id"]
    try:
        verified = webauthn.verify_registration_response(
            credential=credential,
            expected_challenge=expected_challenge,
            expected_rp_id=expected_rp_id,
            expected_origin=allowed_webauthn_origins(),
            require_user_verification=False,
        )
    except InvalidRegistrationResponse as exc:
        raise PasskeyError("PASSKEY_VERIFY_FAILED", f"通行密钥校验失败：{exc}", 400) from exc
    except Exception as exc:
        raise PasskeyError("PASSKEY_VERIFY_FAILED", "通行密钥格式无效，请重试", 400) from exc

    cred_id_b64 = bytes_to_base64url(verified.credential_id)
    dup = await db.scalar(
        select(UserPasskey).where(UserPasskey.credential_id == cred_id_b64)
    )
    if dup is not None:
        raise PasskeyError("PASSKEY_ALREADY_REGISTERED", "该通行密钥已绑定过账号", 409)

    clean_name = (device_name or "").strip()[:64] or "我的通行密钥"
    clean_transports = [str(t)[:24] for t in (transports or []) if isinstance(t, str)][:6]

    row = UserPasskey(
        user_id=user.id,
        credential_id=cred_id_b64,
        public_key=bytes_to_base64url(verified.credential_public_key),
        sign_count=verified.sign_count,
        aaguid=str(verified.aaguid) if verified.aaguid else None,
        transports=clean_transports,
        backup_eligible=bool(verified.credential_backed_up or verified.credential_device_type),
        backup_state=bool(verified.credential_backed_up),
        device_name=clean_name,
    )
    db.add(row)

    # 管理员首次绑定时顺便签发一组一次性应急恢复码（仅返回这一次，方便未来开启 MFA 兜底）
    recovery_codes: list[str] | None = None
    if user.role in {"admin", "super_admin"}:
        existing_codes = await db.scalar(
            select(func.count())
            .select_from(UserRecoveryCode)
            .where(UserRecoveryCode.user_id == user.id, UserRecoveryCode.used_at.is_(None))
        )
        if not existing_codes:
            recovery_codes = await _create_recovery_codes_for_user(db, user.id)

    await db.commit()
    await db.refresh(row)
    result: dict = {"passkey": _serialize_passkey(row)}
    if recovery_codes is not None:
        result["recovery_codes"] = recovery_codes
    return result


async def rename_passkey(
    db: AsyncSession,
    user: User,
    passkey_id: uuid.UUID,
    device_name: str,
) -> dict:
    row = await db.get(UserPasskey, passkey_id)
    if row is None or row.user_id != user.id:
        raise PasskeyError("PASSKEY_NOT_FOUND", "通行密钥不存在", 404)
    clean_name = device_name.strip()[:64]
    if not clean_name:
        raise PasskeyError("INVALID_DEVICE_NAME", "设备名称不能为空", 400)
    row.device_name = clean_name
    await db.commit()
    await db.refresh(row)
    return {"passkey": _serialize_passkey(row)}


async def delete_passkey(
    db: AsyncSession,
    user: User,
    passkey_id: uuid.UUID,
) -> None:
    row = await db.get(UserPasskey, passkey_id)
    if row is None or row.user_id != user.id:
        raise PasskeyError("PASSKEY_NOT_FOUND", "通行密钥不存在", 404)

    if settings.admin_require_mfa and user.role in {"admin", "super_admin"}:
        total = await db.scalar(
            select(func.count()).select_from(UserPasskey).where(UserPasskey.user_id == user.id)
        )
        if (total or 0) <= 1:
            raise PasskeyError(
                "ADMIN_LAST_PASSKEY",
                "已启用管理员强制 MFA，不能移除最后一把通行密钥，请先绑定新设备",
                400,
            )

    await db.delete(row)
    await db.commit()


async def regenerate_recovery_codes(db: AsyncSession, user: User) -> list[str]:
    codes = await _create_recovery_codes_for_user(db, user.id)
    await db.commit()
    return codes


async def begin_login(
    db: AsyncSession,
    *,
    account: str | None = None,
    origin: str | None = None,
) -> dict:
    rp_id = resolve_rp_id(origin)
    allow_creds: list[PublicKeyCredentialDescriptor] | None = None
    if account and account.strip():
        user = await auth_service._find_by_account(db, account)
        if user is not None:
            rows = (
                await db.scalars(select(UserPasskey).where(UserPasskey.user_id == user.id))
            ).all()
            if rows:
                allow_creds = _to_descriptors(rows)

    challenge = secrets.token_bytes(32)
    options = webauthn.generate_authentication_options(
        rp_id=rp_id,
        challenge=challenge,
        timeout=120_000,
        allow_credentials=allow_creds,
        user_verification=UserVerificationRequirement.PREFERRED,
    )
    challenge_id = secrets.token_urlsafe(24)
    await redis.set(
        _auth_key(challenge_id),
        json.dumps(
            {
                "challenge": bytes_to_base64url(challenge),
                "rp_id": rp_id,
                "mode": "login",
            }
        ),
        ex=PASSKEY_CHALLENGE_TTL_SECONDS,
    )
    return {
        "challenge_id": challenge_id,
        "options": json.loads(webauthn.options_to_json(options)),
    }


def _extract_credential_id(credential: dict | str) -> str:
    parsed = json.loads(credential) if isinstance(credential, str) else credential
    raw_id = parsed.get("id") or parsed.get("rawId") or ""
    if not isinstance(raw_id, str) or not raw_id.strip():
        raise PasskeyError("PASSKEY_VERIFY_FAILED", "通行密钥凭证缺少标识", 400)
    return raw_id.strip()


async def finish_login(
    db: AsyncSession,
    *,
    challenge_id: str,
    credential: dict | str,
    client_ip: str | None = None,
    user_agent: str | None = None,
) -> dict:
    raw_state = await redis.getdel(_auth_key(challenge_id))
    if not raw_state:
        raise PasskeyError("PASSKEY_CHALLENGE_EXPIRED", "登录挑战已过期，请重试", 400)

    state = json.loads(raw_state)
    cred_id = _extract_credential_id(credential)
    row = await db.scalar(select(UserPasskey).where(UserPasskey.credential_id == cred_id))
    if row is None:
        raise PasskeyError(
            "PASSKEY_NOT_FOUND",
            "未找到对应的通行密钥，请先登录后在个人空间绑定",
            401,
        )

    user = await db.get(User, row.user_id)
    if user is None:
        raise PasskeyError("PASSKEY_NOT_FOUND", "账号不存在", 401)
    if user.status != "active" or not user.is_active:
        if user.status == "pending":
            raise PasskeyError("PENDING_APPROVAL", "账号尚未通过审批，请耐心等待", 403)
        raise PasskeyError("ACCOUNT_DISABLED", "账号已被禁用", 403)

    try:
        verified = webauthn.verify_authentication_response(
            credential=credential,
            expected_challenge=base64url_to_bytes(state["challenge"]),
            expected_rp_id=state["rp_id"],
            expected_origin=allowed_webauthn_origins(),
            credential_public_key=base64url_to_bytes(row.public_key),
            credential_current_sign_count=row.sign_count,
            require_user_verification=False,
        )
    except InvalidAuthenticationResponse as exc:
        raise PasskeyError("PASSKEY_VERIFY_FAILED", f"通行密钥验证失败：{exc}", 401) from exc
    except Exception as exc:
        raise PasskeyError("PASSKEY_VERIFY_FAILED", "通行密钥验证失败，请重试", 401) from exc

    row.sign_count = verified.new_sign_count
    row.last_used_at = _now()
    return await _issue_session_for_user(
        db,
        user,
        amr=["webauthn"],
        client_ip=client_ip,
        user_agent=user_agent,
    )


async def begin_mfa_passkey(
    db: AsyncSession,
    *,
    mfa_token: str,
    origin: str | None = None,
) -> dict:
    pending = await _peek_pending_mfa(mfa_token)
    if not pending:
        raise PasskeyError("MFA_EXPIRED", "二次验证会话已过期，请重新登录", 400)
    user_id = uuid.UUID(pending["user_id"])
    rows = (
        await db.scalars(select(UserPasskey).where(UserPasskey.user_id == user_id))
    ).all()
    if not rows:
        raise PasskeyError(
            "PASSKEY_NOT_FOUND",
            "该账号未绑定通行密钥，请使用恢复码或联系管理员",
            400,
        )

    rp_id = resolve_rp_id(origin)
    challenge = secrets.token_bytes(32)
    options = webauthn.generate_authentication_options(
        rp_id=rp_id,
        challenge=challenge,
        timeout=120_000,
        allow_credentials=_to_descriptors(rows),
        user_verification=UserVerificationRequirement.PREFERRED,
    )
    challenge_id = secrets.token_urlsafe(24)
    await redis.set(
        _auth_key(challenge_id),
        json.dumps(
            {
                "challenge": bytes_to_base64url(challenge),
                "rp_id": rp_id,
                "mode": "mfa",
                "user_id": str(user_id),
            }
        ),
        ex=PASSKEY_CHALLENGE_TTL_SECONDS,
    )
    return {
        "challenge_id": challenge_id,
        "options": json.loads(webauthn.options_to_json(options)),
    }


async def finish_mfa_passkey(
    db: AsyncSession,
    *,
    mfa_token: str,
    challenge_id: str,
    credential: dict | str,
) -> dict:
    pending = await _peek_pending_mfa(mfa_token)
    if not pending:
        raise PasskeyError("MFA_EXPIRED", "二次验证会话已过期，请重新登录", 400)
    raw_state = await redis.getdel(_auth_key(challenge_id))
    if not raw_state:
        raise PasskeyError("PASSKEY_CHALLENGE_EXPIRED", "验证挑战已过期，请重试", 400)

    state = json.loads(raw_state)
    if state.get("mode") != "mfa" or state.get("user_id") != pending["user_id"]:
        raise PasskeyError("PASSKEY_CHALLENGE_INVALID", "验证会话不匹配", 403)

    cred_id = _extract_credential_id(credential)
    user_id = uuid.UUID(pending["user_id"])
    row = await db.scalar(
        select(UserPasskey).where(
            UserPasskey.credential_id == cred_id,
            UserPasskey.user_id == user_id,
        )
    )
    if row is None:
        raise PasskeyError("PASSKEY_NOT_FOUND", "通行密钥不属于当前账号", 401)

    user = await db.get(User, user_id)
    if user is None or user.status != "active" or not user.is_active:
        raise PasskeyError("ACCOUNT_DISABLED", "账号不可用", 403)

    try:
        verified = webauthn.verify_authentication_response(
            credential=credential,
            expected_challenge=base64url_to_bytes(state["challenge"]),
            expected_rp_id=state["rp_id"],
            expected_origin=allowed_webauthn_origins(),
            credential_public_key=base64url_to_bytes(row.public_key),
            credential_current_sign_count=row.sign_count,
            require_user_verification=False,
        )
    except InvalidAuthenticationResponse as exc:
        raise PasskeyError("PASSKEY_VERIFY_FAILED", f"通行密钥验证失败：{exc}", 401) from exc

    consumed = await _take_pending_mfa(mfa_token)
    if not consumed:
        raise PasskeyError("MFA_EXPIRED", "二次验证会话已过期，请重新登录", 400)

    row.sign_count = verified.new_sign_count
    row.last_used_at = _now()
    return await _issue_session_for_user(
        db,
        user,
        amr=["pwd", "webauthn"],
        client_ip=consumed.get("client_ip"),
        user_agent=consumed.get("user_agent"),
    )


async def finish_mfa_recovery(
    db: AsyncSession,
    *,
    mfa_token: str,
    recovery_code: str,
) -> dict:
    pending = await _peek_pending_mfa(mfa_token)
    if not pending:
        raise PasskeyError("MFA_EXPIRED", "二次验证会话已过期，请重新登录", 400)
    user_id = uuid.UUID(pending["user_id"])
    target_hash = _hash_recovery_code(recovery_code)

    candidates = (
        await db.scalars(
            select(UserRecoveryCode)
            .where(UserRecoveryCode.user_id == user_id, UserRecoveryCode.used_at.is_(None))
            .with_for_update()
        )
    ).all()
    matched = next(
        (row for row in candidates if constant_time_equal(row.code_hash, target_hash)),
        None,
    )
    if matched is None:
        raise PasskeyError("INVALID_RECOVERY_CODE", "恢复码无效或已使用", 401)

    user = await db.get(User, user_id)
    if user is None or user.status != "active" or not user.is_active:
        raise PasskeyError("ACCOUNT_DISABLED", "账号不可用", 403)

    consumed = await _take_pending_mfa(mfa_token)
    if not consumed:
        raise PasskeyError("MFA_EXPIRED", "二次验证会话已过期，请重新登录", 400)

    matched.used_at = _now()
    return await _issue_session_for_user(
        db,
        user,
        amr=["pwd", "recovery"],
        client_ip=consumed.get("client_ip"),
        user_agent=consumed.get("user_agent"),
    )
