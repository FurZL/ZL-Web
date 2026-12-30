"""个人空间私有相册服务。

与公开 Gallery 的差异（架构文档 3.3 / 4.1）：
- 私有图存 private/profiles/{user_id}/ 前缀，仅本人可见。
- 下载不直接给公开 URL，而是后端鉴权后签发短时效签名 URL。
- 上传意图/完成复用 image_service 的校验，但落库到 ProfileImage 表。
"""

from __future__ import annotations

import logging
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.image import ProfileImage, StoredObject
from app.models.profile_layout import ProfileLayout
from app.models.user import User
from app.providers.factory import get_storage_provider
from app.services.image import (
    EXTERNAL_PROVIDER,
    ImageError,
    create_upload_intent,
    derive_name_from_url,
    is_external_stored_object,
    resolve_upload_limit,
    sanitize_filename,
    sniff_stored_image_mime,
    validate_external_image_url,
    verify_client_derivatives,
)
from app.services.profile_media import media_url

logger = logging.getLogger(__name__)


def _remove_media_references(blocks: list[dict], object_key: str) -> list[dict]:
    cleaned: list[dict] = []
    for block in blocks:
        props = dict(block.get("props") or {})
        if block.get("type") == "featured_photo":
            if props.get("object_key") == object_key:
                continue
        elif block.get("type") == "photo_wall":
            keys = [key for key in props.get("object_keys", []) if key != object_key]
            if not keys:
                continue
            props["object_keys"] = keys
        cleaned.append({**block, "props": props})
    return cleaned


async def _purge_layout_references(
    db: AsyncSession, user: User, object_key: str
) -> None:
    layout = await db.get(ProfileLayout, user.id)
    if layout is None:
        return
    layout.draft_blocks = _remove_media_references(layout.draft_blocks or [], object_key)
    if layout.published_blocks is not None:
        layout.published_blocks = _remove_media_references(
            layout.published_blocks, object_key
        )
    if (layout.theme or {}).get("background_key") == object_key:
        layout.theme = {**layout.theme, "background_key": None}


async def create_profile_upload_intent(
    *,
    user: User,
    filename: str,
    mime_type: str,
    size_bytes: int,
    lossless: bool = False,
    thumb_size_bytes: int | None = None,
) -> dict:
    return await create_upload_intent(
        user=user,
        filename=filename,
        mime_type=mime_type,
        size_bytes=size_bytes,
        purpose="profile",
        lossless=lossless,
        thumb_size_bytes=thumb_size_bytes,
    )


async def complete_profile_upload(
    db: AsyncSession,
    *,
    user: User,
    object_key: str,
    bucket: str,
    original_name: str,
    description: str | None = None,
    lossless: bool = False,
    client_processed: bool = False,
    width: int | None = None,
    height: int | None = None,
) -> ProfileImage:
    # 前缀校验：private/profiles/{user_id}/
    valid_prefix = f"private/profiles/{user.id}/"
    if not object_key.startswith(valid_prefix):
        raise ImageError("INVALID_KEY", "无效的对象 Key")

    max_bytes = resolve_upload_limit(user, lossless=lossless)

    storage = get_storage_provider()
    if bucket and bucket != storage.bucket:
        raise ImageError("INVALID_BUCKET", "无效的存储桶")
    target_bucket = bucket or storage.bucket
    head = await storage.head_object(target_bucket, object_key)
    if not head.exists:
        raise ImageError("OBJECT_NOT_FOUND", "对象不存在，请重新上传")
    if head.size_bytes is None or head.size_bytes <= 0 or head.size_bytes > max_bytes:
        raise ImageError("FILE_TOO_LARGE", "图片大小无效或超过上传限制")

    detected_mime = await sniff_stored_image_mime(storage, target_bucket, object_key)

    ready_from_client = False
    if client_processed:
        ready_from_client = await verify_client_derivatives(
            storage,
            bucket=target_bucket,
            object_key=object_key,
            purpose="profile",
            width=width,
            height=height,
        )

    stored = StoredObject(
        provider=settings.storage_provider,
        bucket=target_bucket,
        object_key=object_key,
        visibility="private",
        mime_type=detected_mime or head.content_type,
        size_bytes=head.size_bytes,
        processing_status="ready" if ready_from_client else "pending",
        created_by=user.id,
    )
    db.add(stored)
    await db.flush()

    image = ProfileImage(
        owner_id=user.id,
        stored_object_id=stored.id,
        original_name=sanitize_filename(original_name),
        description=description,
        width=width if ready_from_client else None,
        height=height if ready_from_client else None,
    )
    db.add(image)
    await db.flush()
    if not ready_from_client:
        from app.models.image_job import ImageProcessingJob
        db.add(ImageProcessingJob(kind="profile", image_id=image.id))
    await db.commit()
    await db.refresh(image)

    return image


async def create_external_profile_image(
    db: AsyncSession,
    *,
    user: User,
    url: str,
    original_name: str | None = None,
    description: str | None = None,
) -> ProfileImage:
    normalized_url = validate_external_image_url(url)
    stored = StoredObject(
        provider=EXTERNAL_PROVIDER,
        bucket=EXTERNAL_PROVIDER,
        object_key=normalized_url,
        visibility="private",
        mime_type=None,
        size_bytes=None,
        processing_status="ready",
        created_by=user.id,
    )
    db.add(stored)
    await db.flush()

    image = ProfileImage(
        owner_id=user.id,
        stored_object_id=stored.id,
        original_name=sanitize_filename(original_name or derive_name_from_url(normalized_url)),
        description=description,
    )
    db.add(image)
    await db.commit()
    await db.refresh(image)
    return image


async def list_my_profile_images(
    db: AsyncSession, user: User
) -> dict:
    stmt = (
        select(ProfileImage)
        .where(ProfileImage.owner_id == user.id)
        .order_by(ProfileImage.created_at.desc())
    )
    images = (await db.scalars(stmt)).all()
    stored_ids = list({img.stored_object_id for img in images if img.stored_object_id})
    stored_rows = (
        (await db.scalars(select(StoredObject).where(StoredObject.id.in_(stored_ids)))).all()
        if stored_ids
        else []
    )
    stored_map = {s.id: s for s in stored_rows}

    items = []
    for img in images:
        stored = stored_map.get(img.stored_object_id)
        if stored is None:
            continue

        # 私有内容不公开，前端展示时签发短时效签名 URL
        thumb_url = None
        if stored.processing_status == "ready":
            try:
                thumb_url = media_url(img, "thumb", "owner", stored=stored)
            except Exception:
                logger.warning("生成缩略图签名 URL 失败 key=%s", stored.object_key, exc_info=True)
                thumb_url = None

        items.append({
            "id": str(img.id),
            "original_name": img.original_name,
            "title": img.description or "未命名",
            "description": img.description,
            "width": img.width,
            "height": img.height,
            "created_at": img.created_at.isoformat() if img.created_at else None,
            "processing_status": stored.processing_status if stored else None,
            "thumb_url": thumb_url,
        })
    return {"items": items, "total": len(items)}


async def get_profile_image_signed_url(
    db: AsyncSession, *, user: User, image_id: uuid.UUID
) -> dict:
    image = await db.get(ProfileImage, image_id)
    if image is None or image.owner_id != user.id:
        raise ImageError("NOT_FOUND", "图片不存在", 404)

    stored = await db.get(StoredObject, image.stored_object_id)
    if stored is None:
        raise ImageError("NOT_FOUND", "对象不存在", 404)

    url = media_url(image, "original", "owner", stored=stored)
    return {"url": url, "expires_in": settings.private_url_ttl_seconds}


async def delete_profile_image(
    db: AsyncSession, *, user: User, image_id: uuid.UUID
) -> None:
    image = await db.get(ProfileImage, image_id)
    if image is None or image.owner_id != user.id:
        raise ImageError("NOT_FOUND", "图片不存在", 404)

    stored = await db.get(StoredObject, image.stored_object_id)
    if stored:
        if not is_external_stored_object(stored):
            storage = get_storage_provider()
            try:
                await storage.delete_object(stored.bucket, stored.object_key)
                # 同步删除缩略图，避免孤儿对象
                if stored.processing_status == "ready":
                    from app.services.image_processing import derive_profile_thumb_key

                    thumb_key = derive_profile_thumb_key(stored.object_key)
                    await storage.delete_object(stored.bucket, thumb_key)
            except Exception:
                logger.warning("删除私有缩略图失败 key=%s", stored.object_key, exc_info=True)
        await _purge_layout_references(db, user, stored.object_key)
        await db.delete(stored)
    await db.delete(image)
    await db.commit()
