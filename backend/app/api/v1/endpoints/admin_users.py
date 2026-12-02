"""管理端：用户审批、角色、状态。"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import false, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_permission_dep
from app.api.response import ok, parse_uuid
from app.core.database import get_db
from app.models.third_party import UserThirdParty
from app.models.user import User
from app.schemas.auth import UserOut
from app.services import auth as auth_service
from app.services import avatar as avatar_service
from app.services.auth import AuthError
from app.services.audit import audit_admin_mutation


def _serialize_user(user: User) -> dict:
    """序列化管理端用户输出，并将头像对象 Key 转为公开访问 URL。"""
    data = UserOut.model_validate(user).model_dump(mode="json")
    data["avatar_url"] = avatar_service.get_avatar_public_url(user)
    return data

router = APIRouter(
    prefix="/admin/users",
    tags=["admin"],
    dependencies=[Depends(require_permission_dep("user.approve")), Depends(audit_admin_mutation)],
)

ALLOWED_ROLES = {"member", "photographer", "moderator", "admin"}
ALLOWED_STATUSES = {"active", "disabled"}


def _build_user_search_filter(q: str | None):
    if not q or not q.strip():
        return None
    raw = q.strip()
    if raw.startswith("#"):
        uid_str = raw[1:].strip()
        return User.uid == int(uid_str) if uid_str.isdigit() else false()

    stripped = raw.lstrip("@").strip()
    escaped_raw = raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    escaped_stripped = stripped.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

    clauses = [User.email.ilike(f"%{escaped_raw}%", escape="\\")]
    if stripped:
        clauses.extend([
            User.username.ilike(f"%{escaped_stripped}%", escape="\\"),
            User.display_name.ilike(f"%{escaped_stripped}%", escape="\\"),
            User.phone_e164.ilike(f"%{escaped_stripped}%", escape="\\"),
        ])
        if stripped.isdigit():
            clauses.append(User.uid == int(stripped))
        try:
            clauses.append(User.id == uuid.UUID(stripped))
        except ValueError:
            pass
    return or_(*clauses)


@router.get("/")
async def list_users(
    page: int = Query(1, ge=1),
    page_size: int = Query(8, ge=1, le=100),
    q: str | None = Query(default=None, max_length=128),
    db: AsyncSession = Depends(get_db),
):
    search_filter = _build_user_search_filter(q)
    count_stmt = select(func.count()).select_from(User)
    list_stmt = select(User)
    if search_filter is not None:
        count_stmt = count_stmt.where(search_filter)
        list_stmt = list_stmt.where(search_filter)

    total = (await db.scalar(count_stmt)) or 0
    users = (
        await db.scalars(
            list_stmt
            .order_by(User.uid.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()
    return ok({
        "items": [_serialize_user(u) for u in users],
        "total": total,
        "page": page,
        "page_size": page_size,
    })


@router.get("/pending")
async def pending_users(
    q: str | None = Query(default=None, max_length=128),
    db: AsyncSession = Depends(get_db),
):
    search_filter = _build_user_search_filter(q)
    stmt = select(User).where(User.status == "pending")
    if search_filter is not None:
        stmt = stmt.where(search_filter)
    users = (
        await db.scalars(stmt.order_by(User.created_at.asc()))
    ).all()
    return ok({"items": [_serialize_user(u) for u in users]})


@router.get("/{user_id}")
async def get_user(user_id: str, db: AsyncSession = Depends(get_db)):
    user = await db.get(User, parse_uuid(user_id))
    if user is None:
        raise HTTPException(status_code=404, detail={"code": "USER_NOT_FOUND", "message": "用户不存在"})
    bindings = (
        await db.scalars(
            select(UserThirdParty)
            .where(UserThirdParty.user_id == user.id)
            .order_by(UserThirdParty.created_at.asc())
        )
    ).all()
    payload = _serialize_user(user)
    payload["third_party_bindings"] = [
        {
            "id": str(b.id),
            "provider": b.provider,
            "provider_user_id": b.provider_user_id,
            "unionid": b.unionid,
            "nickname": (b.raw_profile or {}).get("nickname") or (b.raw_profile or {}).get("username"),
            "avatar_url": (b.raw_profile or {}).get("avatar_url"),
            "created_at": b.created_at.isoformat() if b.created_at else None,
        }
        for b in bindings
    ]
    return ok(payload)


@router.post("/{user_id}/approve")
async def approve_user(user_id: str, db: AsyncSession = Depends(get_db)):
    try:
        user = await auth_service.approve_user(db, parse_uuid(user_id))
    except AuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message})
    return ok(_serialize_user(user))


@router.post("/{user_id}/reject")
async def reject_user(user_id: str, db: AsyncSession = Depends(get_db)):
    try:
        user = await auth_service.reject_user(db, parse_uuid(user_id))
    except AuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message})
    return ok(_serialize_user(user))


class RolePatchRequest(BaseModel):
    role: str = Field(pattern="^(member|photographer|moderator|admin|super_admin)$")


class StatusPatchRequest(BaseModel):
    status: str = Field(pattern="^(active|disabled)$")


@router.patch("/{user_id}/role")
async def set_role(
    user_id: str,
    body: RolePatchRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    target = await db.scalar(select(User).where(User.id == parse_uuid(user_id)).with_for_update())
    if target is None:
        raise HTTPException(status_code=404, detail={"code": "USER_NOT_FOUND", "message": "用户不存在"})

    # 只有管理员能调整角色；审核员不能借此自我提权或管理其他审核员/管理员
    if current_user.role not in ("admin", "super_admin"):
        raise HTTPException(
            status_code=403,
            detail={"code": "FORBIDDEN", "message": "只有管理员可以修改用户角色"},
        )

    if target.status == "pending":
        raise HTTPException(status_code=409, detail={"code": "PENDING_APPROVAL", "message": "待审批账号请通过审批流程处理"})

    # 不能修改自己（防止误操作锁定自己）
    if target.id == current_user.id:
        raise HTTPException(status_code=400, detail={"code": "SELF_CHANGE", "message": "不能修改自己的角色"})

    protected_roles = {"admin", "super_admin", "moderator"}
    if body.role in protected_roles and current_user.role != "super_admin":
        raise HTTPException(
            status_code=403,
            detail={"code": "FORBIDDEN", "message": "只有超级管理员可以授予管理员或审核员角色"},
        )
    if target.role in protected_roles and current_user.role != "super_admin":
        raise HTTPException(
            status_code=403,
            detail={"code": "FORBIDDEN", "message": "只有超级管理员可以修改管理员或审核员角色"},
        )

    target.role = body.role
    await db.commit()
    await db.refresh(target)
    return ok(_serialize_user(target))


@router.patch("/{user_id}/status")
async def set_status(
    user_id: str,
    body: StatusPatchRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    target = await db.scalar(select(User).where(User.id == parse_uuid(user_id)).with_for_update())
    if target is None:
        raise HTTPException(status_code=404, detail={"code": "USER_NOT_FOUND", "message": "用户不存在"})

    if current_user.role not in ("admin", "super_admin"):
        raise HTTPException(
            status_code=403,
            detail={"code": "FORBIDDEN", "message": "只有管理员可以修改用户状态"},
        )

    if target.status == "pending":
        raise HTTPException(status_code=409, detail={"code": "PENDING_APPROVAL", "message": "待审批账号请通过审批流程处理"})

    # 不能禁用自己
    if target.id == current_user.id:
        raise HTTPException(status_code=400, detail={"code": "SELF_CHANGE", "message": "不能修改自己的状态"})

    if target.role in {"moderator", "admin", "super_admin"} and current_user.role != "super_admin":
        raise HTTPException(status_code=403, detail={"code": "FORBIDDEN", "message": "只有超级管理员可以修改管理员或审核员的状态"})

    # 不能禁用 super_admin
    if target.role == "super_admin" and body.status == "disabled":
        raise HTTPException(status_code=403, detail={"code": "FORBIDDEN", "message": "不能禁用超级管理员"})
    target.status = body.status
    target.is_active = body.status == "active"

    # 禁用时撤销全部会话（强制下线）
    if body.status == "disabled":
        await auth_service.revoke_all_sessions(db, target.id)
    else:
        await db.commit()

    await db.refresh(target)
    return ok(_serialize_user(target))
