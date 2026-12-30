"""个人空间端点：私有相册（本人鉴权）。"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.response import error_to_http, ok, parse_uuid
from app.core.database import get_db
from app.models.user import User
from app.providers.factory import get_storage_provider
from app.schemas.image import (
    ProfileExternalImageCreateRequest,
    ProfileUploadCompleteRequest,
    ProfileUploadIntentRequest,
)
from app.schemas.profile_layout import ProfileImageDisplayPatch, ProfileTheme
from app.services import avatar as avatar_service
from app.services import profile_image as profile_image_service
from app.services import profile_layout as profile_layout_service
from app.services import profile_media, third_party_auth
from app.services.image import ImageError

router = APIRouter(prefix="/profile", tags=["profile"])


@router.get("/media/{image_id}/{variant}")
async def profile_media_content(
    image_id: uuid.UUID, variant: str, ticket: str,
    db: AsyncSession = Depends(get_db),
):
    bucket, key, mime = await profile_media.resolve_media(db, image_id, variant, ticket)
    data = await get_storage_provider().get_object_bytes(bucket, key)
    if mime == "application/octet-stream":
        from io import BytesIO

        from PIL import Image as PillowImage

        def _detect_mime(raw: bytes) -> str | None:
            with PillowImage.open(BytesIO(raw)) as image:
                return PillowImage.MIME.get(image.format)

        try:
            detected = await asyncio.to_thread(_detect_mime, data)
            if detected:
                mime = detected
        except (OSError, ValueError):
            raise HTTPException(status_code=404, detail="图片不可用")
    return Response(content=data, media_type=mime, headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    })


@router.get("/me")
async def get_me(user: User = Depends(get_current_user)):
    return ok({
        "id": str(user.id),
        "username": user.username,
        "display_name": user.display_name,
        "email": user.email,
        "bio": user.bio or "",
        "avatar_url": avatar_service.get_avatar_public_url(user),
        "custom_avatar_url": avatar_service.get_custom_avatar_public_url(user),
        "vds_uid": getattr(user, "vds_uid", None),
        "vds_nickname": getattr(user, "vds_nickname", None),
        "vds_username": getattr(user, "vds_username", None),
        "vds_avatar_url": getattr(user, "vds_avatar_url", None),
        "use_vds_nickname": bool(getattr(user, "use_vds_nickname", False)),
        "use_vds_avatar": bool(getattr(user, "use_vds_avatar", False)),
        "role": user.role,
        "status": user.status,
    })


@router.get("/me/third-party")
async def my_third_party_bindings(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    bindings = await third_party_auth.list_bindings(db, user)
    return ok({"items": bindings})


@router.delete("/me/third-party/{provider}")
async def delete_my_third_party_binding(
    provider: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if provider not in third_party_auth.SUPPORTED_PROVIDERS:
        raise HTTPException(
            status_code=400,
            detail={"code": "OAUTH_PROVIDER_UNSUPPORTED", "message": "暂不支持该登录方式"},
        )
    await third_party_auth.unbind_provider(db, user, provider)
    return ok({"message": "已解绑"})


def _is_valid_avatar_url(value: str) -> bool:
    """校验头像地址：仅允许 https://、http://、站内相对路径 / 或 public/avatars/ 前缀。"""
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        return False
    if value.startswith("public/avatars/"):
        return ".." not in value.split("/")
    if value.startswith("/"):
        return not value.startswith("//") and not value.startswith("/\\")
    lowered = value.lower()
    if lowered.startswith(("https://", "http://")):
        parsed = urlsplit(value)
        return parsed.scheme.lower() in ("http", "https") and bool(parsed.netloc)
    return False


class ProfileUpdateRequest(BaseModel):
    display_name: str | None = None
    bio: str | None = None
    avatar_url: str | None = None
    use_vds_avatar: bool | None = None
    use_vds_nickname: bool | None = None


@router.put("/me")
async def update_me(
    body: ProfileUpdateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if body.display_name is not None:
        name = body.display_name.strip()
        if not name or len(name) > 64:
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_NAME", "message": "昵称不能为空且不超过 64 字"},
            )
        user.display_name = name
        if getattr(user, "vds_nickname", None) and name != getattr(user, "vds_nickname", None):
            user.use_vds_nickname = False
    if body.bio is not None:
        user.bio = body.bio[:500] or None
    if body.avatar_url is not None:
        avatar = body.avatar_url.strip()
        if not avatar:
            user.avatar_url = None
        else:
            if len(avatar) > 500 or not _is_valid_avatar_url(avatar):
                raise HTTPException(
                    status_code=400,
                    detail={"code": "INVALID_AVATAR_URL", "message": "头像地址格式无效"},
                )
            user.avatar_url = avatar
            user.use_vds_avatar = False
    if body.use_vds_avatar is not None:
        if body.use_vds_avatar and not getattr(user, "vds_avatar_url", None):
            raise HTTPException(
                status_code=400,
                detail={"code": "NO_VDS_AVATAR", "message": "当前账号尚未保存可用的 VDS 头像"},
            )
        user.use_vds_avatar = bool(body.use_vds_avatar)
    if body.use_vds_nickname is not None:
        user.use_vds_nickname = bool(body.use_vds_nickname)

    await db.commit()
    await db.refresh(user)
    return ok({
        "id": str(user.id),
        "username": user.username,
        "display_name": user.display_name,
        "email": user.email,
        "bio": user.bio or "",
        "avatar_url": avatar_service.get_avatar_public_url(user),
        "custom_avatar_url": avatar_service.get_custom_avatar_public_url(user),
        "vds_uid": getattr(user, "vds_uid", None),
        "vds_nickname": getattr(user, "vds_nickname", None),
        "vds_username": getattr(user, "vds_username", None),
        "vds_avatar_url": getattr(user, "vds_avatar_url", None),
        "use_vds_nickname": bool(getattr(user, "use_vds_nickname", False)),
        "use_vds_avatar": bool(getattr(user, "use_vds_avatar", False)),
        "role": user.role,
        "status": user.status,
    })


class AvatarUploadIntentRequest(BaseModel):
    filename: str = Field(default="avatar", max_length=255)
    mime_type: str = Field(default="image/png", max_length=64)
    size_bytes: int = Field(default=0, ge=0)


class AvatarUploadCompleteRequest(BaseModel):
    object_key: str
    bucket: str = ""


@router.post("/me/avatar/upload-intent")
async def avatar_upload_intent(
    body: AvatarUploadIntentRequest,
    user: User = Depends(get_current_user),
):
    try:
        intent = await avatar_service.create_avatar_upload_intent(
            user=user,
            filename=body.filename,
            mime_type=body.mime_type,
            size_bytes=body.size_bytes,
        )
    except ImageError as exc:
        raise error_to_http(exc)
    return ok(intent)


@router.post("/me/avatar/upload-complete")
async def avatar_upload_complete(
    body: AvatarUploadCompleteRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await avatar_service.complete_avatar_upload(
            db, user=user, object_key=body.object_key, bucket=body.bucket
        )
    except ImageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.delete("/me/avatar")
async def avatar_delete(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await avatar_service.delete_avatar(db, user=user)
    return ok({"avatar_url": None})


@router.get("/me/images")
async def my_images(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await profile_image_service.list_my_profile_images(db, user)
    return ok(result)


@router.get("/me/layout")
async def get_my_layout(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return ok(await profile_layout_service.get_layout_payload(db, user))


@router.put("/me/layout")
async def put_my_layout(
    body: Any = Body(...),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await profile_layout_service.put_layout(db, user, body)
    except profile_layout_service.ProfileLayoutError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.post("/me/layout/publish")
async def publish_my_layout(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await profile_layout_service.publish_layout(db, user)
    except profile_layout_service.ProfileLayoutError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.post("/me/layout/discard")
async def discard_my_layout(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return ok(await profile_layout_service.discard_layout(db, user))


@router.put("/me/theme")
async def put_my_theme(
    body: Any = Body(...),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        theme = ProfileTheme.model_validate(body)
    except ValidationError:
        raise HTTPException(
            status_code=422,
            detail={"code": "PROFILE_THEME_INVALID", "message": "主题配置格式无效"},
        )
    try:
        result = await profile_layout_service.put_theme(db, user, theme.model_dump())
    except profile_layout_service.ProfileLayoutError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.get("/me/media")
async def get_my_profile_media(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return ok(await profile_layout_service.get_media_options(db, user))


@router.patch("/me/images/{image_id}")
async def patch_profile_image_displayable(
    image_id: str,
    body: ProfileImageDisplayPatch,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        parsed_image_id = uuid.UUID(image_id)
    except ValueError:
        raise HTTPException(
            status_code=404,
            detail={"code": "PROFILE_IMAGE_NOT_FOUND", "message": "图片不存在"},
        )
    try:
        result = await profile_layout_service.set_image_displayable(
            db, user, parsed_image_id, body.is_displayable
        )
    except profile_layout_service.ProfileLayoutError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.post("/me/images/upload-intent")
async def upload_intent(
    body: ProfileUploadIntentRequest,
    user: User = Depends(get_current_user),
):
    try:
        intent = await profile_image_service.create_profile_upload_intent(
            user=user,
            filename=body.filename,
            mime_type=body.mime_type,
            size_bytes=body.size_bytes,
            lossless=body.lossless,
            thumb_size_bytes=body.thumb_size_bytes,
        )
    except ImageError as exc:
        raise error_to_http(exc)
    return ok(intent)


@router.post("/me/images/upload-complete")
async def upload_complete(
    body: ProfileUploadCompleteRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        image = await profile_image_service.complete_profile_upload(
            db,
            user=user,
            object_key=body.object_key,
            bucket=body.bucket,
            original_name=body.original_name or body.object_key.rsplit("/", 1)[-1],
            description=body.description,
            lossless=body.lossless,
            client_processed=body.client_processed,
            width=body.width,
            height=body.height,
        )
    except ImageError as exc:
        raise error_to_http(exc)
    return ok({"id": str(image.id), "original_name": image.original_name})


@router.post("/me/images/from-url")
async def upload_profile_from_url(
    body: ProfileExternalImageCreateRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        image = await profile_image_service.create_external_profile_image(
            db,
            user=user,
            url=body.url,
            original_name=body.original_name,
            description=body.description,
        )
    except ImageError as exc:
        raise error_to_http(exc)
    return ok({"id": str(image.id), "original_name": image.original_name})


@router.get("/me/images/{image_id}/url")
async def image_signed_url(
    image_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await profile_image_service.get_profile_image_signed_url(
            db, user=user, image_id=parse_uuid(image_id)
        )
    except ImageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.delete("/me/images/{image_id}")
async def delete_image(
    image_id: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        await profile_image_service.delete_profile_image(
            db, user=user, image_id=parse_uuid(image_id)
        )
    except ImageError as exc:
        raise error_to_http(exc)
    return ok({"message": "已删除"})


@router.get("/members")
async def list_members(
    limit: int = Query(default=5, ge=1, le=20),
    db: AsyncSession = Depends(get_db),
):
    """公开成员展示列表（排除 uid=1 初始管理员，随机抽取最多 limit 位 active 用户）。"""
    from sqlalchemy import func, select

    users = (
        await db.scalars(
            select(User)
            .where(User.status == "active", User.uid != 1)
            .order_by(func.random())
            .limit(limit)
        )
    ).all()
    return ok({"items": [
        {
            "id": str(u.id),
            "uid": u.uid,
            "username": u.username,
            "display_name": u.display_name,
            "role": u.role,
            "bio": u.bio or "",
            "avatar_url": avatar_service.get_avatar_public_url(u),
        }
        for u in users
    ]})


@router.get("/by-username/{username}")
async def public_profile_by_username(username: str, db: AsyncSession = Depends(get_db)):
    """按用户名返回公开基础资料（头像、昵称、简介），不依赖主页是否公开。"""
    from sqlalchemy import select

    u = await db.scalar(
        select(User).where(
            User.username == username,
            User.status == "active",
            User.is_active.is_(True),
        )
    )
    if u is None:
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "用户不存在"})
    return ok({
        "id": str(u.id),
        "username": u.username,
        "display_name": u.display_name,
        "avatar_url": avatar_service.get_avatar_public_url(u),
        "bio": u.bio or "",
    })


@router.get("/{username}/page")
async def get_public_profile_page(username: str, db: AsyncSession = Depends(get_db)):
    try:
        result = await profile_layout_service.get_public_page_payload(db, username)
    except profile_layout_service.ProfileLayoutError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.get("/{user_id}")
async def public_profile(user_id: str, db: AsyncSession = Depends(get_db)):
    uid = parse_uuid(user_id)
    u = await db.get(User, uid)
    if u is None:
        raise HTTPException(status_code=404, detail={"code": "NOT_FOUND", "message": "用户不存在"})
    # 公开资料不泄露 email/手机号等隐私
    return ok(
        {
            "id": str(u.id),
            "username": u.username,
            "display_name": u.display_name,
            "role": u.role,
        }
    )
