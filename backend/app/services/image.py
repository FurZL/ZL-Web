"""图片服务：上传意图、上传完成、列表。

上传流程（架构文档 4.3）：
1. 前端申请 upload-intent，后端校验权限/MIME/大小，签发随机 Object Key + 预签名 URL。
2. 前端直接 PUT 到 COS。
3. 前端 upload-complete，后端 HEAD 复核对象，写入 StoredObject + Image 元数据。

数据库只存 bucket + object_key，公开 URL 由后端动态生成，不存固定 CDN 域名。
"""

from __future__ import annotations

import base64
import ipaddress
import re
import secrets
import uuid
from datetime import UTC, datetime
from urllib.parse import urlparse

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.permissions import has_permission
from app.models.image import Image, StoredObject
from app.models.user import User
from app.providers.factory import get_storage_provider
from app.services import image_processing

# 派生图客户端直传大小上限（防滥用预签名接口塞入超大文件）
THUMB_DERIVATIVE_MAX_BYTES = 2 * 1024 * 1024
DISPLAY_DERIVATIVE_MAX_BYTES = 8 * 1024 * 1024

# 图片类型白名单（拒绝 SVG/HTML/脚本/压缩包等高风险类型）
ALLOWED_MIME = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/avif",
}

FORBIDDEN_EXTERNAL_EXTENSIONS = (
    ".svg",
    ".svgz",
    ".html",
    ".htm",
    ".xhtml",
    ".js",
    ".mjs",
    ".xml",
)

EXTERNAL_PROVIDER = "external"


def is_external_stored_object(stored: StoredObject | None) -> bool:
    return stored is not None and stored.provider == EXTERNAL_PROVIDER


def validate_external_image_url(raw_url: str) -> str:
    """校验外部图片 URL：仅允许公网 HTTPS，禁止内网地址、凭据、控制字符及高风险脚本/SVG 扩展名。"""
    url = (raw_url or "").strip()
    if not url or len(url) > 1000:
        raise ImageError("INVALID_URL", "请输入有效的图片链接（不超过 1000 个字符）")
    if any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise ImageError("INVALID_URL", "图片链接不能包含空格或控制字符")

    parsed = urlparse(url)
    if parsed.scheme.lower() != "https":
        raise ImageError("INVALID_URL", "外部图片仅支持 HTTPS 链接")
    if parsed.username or parsed.password:
        raise ImageError("INVALID_URL", "图片链接不能包含账号凭据")

    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or "." not in host:
        raise ImageError("INVALID_URL", "图片链接域名无效")
    if host in ("localhost", "localhost.localdomain") or host.endswith((".local", ".internal", ".localhost")):
        raise ImageError("INVALID_URL", "不允许使用本地或内网地址")

    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None and not ip.is_global:
        raise ImageError("INVALID_URL", "不允许使用私网或保留 IP 地址")

    path_lower = (parsed.path or "").lower()
    if any(path_lower.endswith(ext) for ext in FORBIDDEN_EXTERNAL_EXTENSIONS):
        raise ImageError("UNSUPPORTED_TYPE", "不支持 SVG 或网页脚本类链接，请提供常见位图图片 URL")

    return url


def derive_name_from_url(url: str) -> str:
    parsed = urlparse(url)
    segment = (parsed.path or "").rsplit("/", 1)[-1].strip()
    return segment[:200] if segment else "外部图片"


def sanitize_filename(filename: str) -> str:
    """格式化上传文件名：清理危险字符后以 base64 编码存储，避免明文泄露。"""
    name = filename.replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r'[<>:"|?*\x00-\x1f]', "", name).strip()
    name = re.sub(r"\s+", " ", name)
    if not name:
        name = "未命名图片"
    return base64.b64encode(name.encode("utf-8")).decode("ascii")


class ImageError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(message)


def _new_key_prefix(purpose: str, user_id: uuid.UUID) -> str:
    now = datetime.now(UTC)
    if purpose == "gallery":
        return f"public/gallery/original/{now.year:04d}/{now.month:02d}"
    if purpose == "profile":
        return f"private/profiles/{user_id}"
    raise ImageError("INVALID_PURPOSE", f"不支持的用途: {purpose}")


def _generate_object_key(purpose: str, user_id: uuid.UUID) -> tuple[str, str]:
    """返回 (object_key, visibility)。"""
    prefix = _new_key_prefix(purpose, user_id)
    token = secrets.token_hex(16)
    key = f"{prefix}/{token}"
    visibility = "public" if purpose == "gallery" else "private"
    return key, visibility


def sniff_image_mime(head_bytes: bytes) -> str | None:
    """按文件开头魔数识别真实位图格式，拒绝伪装成图片的 HTML/SVG/脚本。"""
    if not head_bytes:
        return None
    if len(head_bytes) >= 3 and head_bytes[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if len(head_bytes) >= 8 and head_bytes[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if len(head_bytes) >= 6 and head_bytes[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if len(head_bytes) >= 12 and head_bytes[:4] == b"RIFF" and head_bytes[8:12] == b"WEBP":
        return "image/webp"
    if len(head_bytes) >= 12 and head_bytes[4:8] == b"ftyp":
        major = head_bytes[8:12]
        compat = head_bytes[12:32]
        if major in (b"avif", b"avis") or (
            major in (b"mif1", b"msf1") and (b"avif" in compat or b"avis" in compat)
        ):
            return "image/avif"
    return None


def resolve_upload_limit(user: User, *, lossless: bool) -> int:
    """校验无损原图权限并返回当前上传模式允许的最大字节数。"""
    role = getattr(user, "role", "member")
    if lossless:
        if not has_permission(role, "image.upload.lossless"):
            raise ImageError("LOSSLESS_UPLOAD_FORBIDDEN", "仅摄影师和管理员可上传无损原图", 403)
        return settings.upload_max_bytes
    return min(settings.upload_max_bytes, settings.compressed_upload_max_bytes)


async def sniff_stored_image_mime(storage, bucket: str, object_key: str) -> str | None:
    """读取对象前 512 字节验证魔数。测试替身未实现该方法时返回 None。"""
    reader = getattr(storage, "get_object_head_bytes", None)
    if not callable(reader):
        return None
    raw = await reader(bucket, object_key, 512)
    if raw is None:
        return None
    detected = sniff_image_mime(raw)
    if detected not in ALLOWED_MIME:
        raise ImageError("UNSUPPORTED_TYPE", "文件内容不是受支持的图片格式", 400)
    return detected


async def verify_client_derivatives(
    storage,
    *,
    bucket: str,
    object_key: str,
    purpose: str,
    width: int | None,
    height: int | None,
) -> bool:
    """校验前端直传的 WebP 派生图是否存在、大小合法且魔数为真实 WebP。"""
    if width is not None and height is not None:
        if width <= 0 or height <= 0 or width * height > settings.image_max_pixels:
            return False
    try:
        if purpose == "gallery":
            required = [
                (image_processing.derive_display_key(object_key), DISPLAY_DERIVATIVE_MAX_BYTES),
                (image_processing.derive_thumb_key(object_key), THUMB_DERIVATIVE_MAX_BYTES),
            ]
        elif purpose == "profile":
            required = [
                (image_processing.derive_profile_thumb_key(object_key), THUMB_DERIVATIVE_MAX_BYTES),
            ]
        else:
            return False
    except ValueError:
        return False

    reader = getattr(storage, "get_object_head_bytes", None)
    for key, max_bytes in required:
        head = await storage.head_object(bucket, key)
        if not head.exists or head.size_bytes is None or head.size_bytes <= 0 or head.size_bytes > max_bytes:
            return False
        if callable(reader):
            raw = await reader(bucket, key, 64)
            if raw is not None and sniff_image_mime(raw) != "image/webp":
                return False
    return True


async def create_upload_intent(
    *,
    user: User,
    filename: str,
    mime_type: str,
    size_bytes: int,
    purpose: str,
    lossless: bool = False,
    thumb_size_bytes: int | None = None,
    display_size_bytes: int | None = None,
) -> dict:
    # MIME 白名单校验（也要防大小写差异）
    mime = mime_type.lower()
    if mime not in ALLOWED_MIME:
        raise ImageError("UNSUPPORTED_TYPE", "仅支持 JPG / PNG / WebP / GIF / AVIF 图片")

    # 权限与大小校验（无损原图仅摄影师与管理员可用）
    max_bytes = resolve_upload_limit(user, lossless=lossless)
    if size_bytes <= 0 or size_bytes > max_bytes:
        limit_mb = max(1, max_bytes // 1024 // 1024)
        raise ImageError("FILE_TOO_LARGE", f"文件大小超限（最大 {limit_mb}MB）")

    if thumb_size_bytes is not None and (thumb_size_bytes <= 0 or thumb_size_bytes > THUMB_DERIVATIVE_MAX_BYTES):
        raise ImageError("FILE_TOO_LARGE", "缩略图体积超限（最大 2MB）")
    if display_size_bytes is not None and (display_size_bytes <= 0 or display_size_bytes > DISPLAY_DERIVATIVE_MAX_BYTES):
        raise ImageError("FILE_TOO_LARGE", "展示图体积超限（最大 8MB）")

    object_key, visibility = _generate_object_key(purpose, user.id)

    storage = get_storage_provider()
    presign = await storage.presign_upload(
        bucket=storage.bucket,
        object_key=object_key,
        content_type=mime,
        max_bytes=size_bytes,
        expires_in=settings.private_url_ttl_seconds,
    )

    result: dict = {
        "storage_provider": settings.storage_provider,
        "bucket": storage.bucket,
        "object_key": object_key,
        "visibility": visibility,
        "upload_url": presign.url,
        "expires_in": presign.expires_in,
        "cache_control": (
            "public, max-age=31536000, immutable"
            if visibility == "public"
            else "private, no-store"
        ),
    }

    if thumb_size_bytes is not None and purpose in ("gallery", "profile"):
        thumb_key = (
            image_processing.derive_thumb_key(object_key)
            if purpose == "gallery"
            else image_processing.derive_profile_thumb_key(object_key)
        )
        thumb_presign = await storage.presign_upload(
            bucket=storage.bucket,
            object_key=thumb_key,
            content_type="image/webp",
            max_bytes=thumb_size_bytes,
            expires_in=settings.private_url_ttl_seconds,
        )
        result["thumb_object_key"] = thumb_key
        result["thumb_upload_url"] = thumb_presign.url

    if display_size_bytes is not None and purpose == "gallery":
        display_key = image_processing.derive_display_key(object_key)
        display_presign = await storage.presign_upload(
            bucket=storage.bucket,
            object_key=display_key,
            content_type="image/webp",
            max_bytes=display_size_bytes,
            expires_in=settings.private_url_ttl_seconds,
        )
        result["display_object_key"] = display_key
        result["display_upload_url"] = display_presign.url

    return result


async def complete_upload(
    db: AsyncSession,
    *,
    user: User,
    object_key: str,
    bucket: str,
    original_name: str,
    purpose: str,
    description: str | None = None,
    tags: list[str] | None = None,
    lossless: bool = False,
    client_processed: bool = False,
    width: int | None = None,
    height: int | None = None,
) -> Image:
    # 前缀校验：object_key 必须位于该用户该用途的前缀下，防止引用别人的对象
    if purpose == "gallery":
        valid_prefix = "public/gallery/original/"
    elif purpose == "profile":
        valid_prefix = f"private/profiles/{user.id}/"
    else:
        raise ImageError("INVALID_PURPOSE", f"不支持的用途: {purpose}")

    if not object_key.startswith(valid_prefix):
        raise ImageError("INVALID_KEY", "无效的对象 Key")

    max_bytes = resolve_upload_limit(user, lossless=lossless)

    storage = get_storage_provider()
    head = await storage.head_object(storage.bucket, object_key)
    if not head.exists:
        raise ImageError("OBJECT_NOT_FOUND", "对象不存在，请重新上传")
    if head.size_bytes is None or head.size_bytes <= 0 or head.size_bytes > max_bytes:
        limit_mb = max(1, max_bytes // 1024 // 1024)
        raise ImageError(
            "FILE_TOO_LARGE",
            f"文件大小超限（最大 {limit_mb}MB）",
        )

    detected_mime = await sniff_stored_image_mime(storage, storage.bucket, object_key)

    ready_from_client = False
    if client_processed and purpose == "gallery":
        ready_from_client = await verify_client_derivatives(
            storage,
            bucket=storage.bucket,
            object_key=object_key,
            purpose=purpose,
            width=width,
            height=height,
        )

    # 创建 StoredObject
    visibility = "public" if purpose == "gallery" else "private"
    stored = StoredObject(
        provider=settings.storage_provider,
        bucket=storage.bucket,
        object_key=object_key,
        visibility=visibility,
        mime_type=detected_mime or getattr(head, "content_type", None),
        size_bytes=head.size_bytes,
        processing_status="ready" if ready_from_client else "pending",
        created_by=user.id,
    )
    db.add(stored)
    await db.flush()

    # 创建 Image
    tag_str = ",".join([t.strip() for t in (tags or []) if t.strip()]) or None
    image = Image(
        stored_object_id=stored.id,
        original_name=sanitize_filename(original_name),
        uploader_id=user.id,
        tags=tag_str,
        description=description,
        width=width if ready_from_client else None,
        height=height if ready_from_client else None,
        # 摄影师/管理员上传公开图片直接发布；普通成员无权上传公开图（权限已在依赖层校验）
        moderation_status="approved" if purpose == "gallery" else "pending",
        is_public=(purpose == "gallery"),
    )
    db.add(image)
    await db.flush()
    if purpose == "gallery" and not ready_from_client:
        from app.models.image_job import ImageProcessingJob
        db.add(ImageProcessingJob(kind="gallery", image_id=image.id))
    await db.commit()
    await db.refresh(image)

    return image


async def create_external_image(
    db: AsyncSession,
    *,
    user: User,
    url: str,
    original_name: str | None = None,
    description: str | None = None,
    tags: list[str] | None = None,
) -> Image:
    normalized_url = validate_external_image_url(url)
    stored = StoredObject(
        provider=EXTERNAL_PROVIDER,
        bucket=EXTERNAL_PROVIDER,
        object_key=normalized_url,
        visibility="public",
        mime_type=None,
        size_bytes=None,
        processing_status="ready",
        created_by=user.id,
    )
    db.add(stored)
    await db.flush()

    tag_str = ",".join([t.strip() for t in (tags or []) if t.strip()]) or None
    image = Image(
        stored_object_id=stored.id,
        original_name=sanitize_filename(original_name or derive_name_from_url(normalized_url)),
        uploader_id=user.id,
        tags=tag_str,
        description=description,
        moderation_status="approved",
        is_public=True,
    )
    db.add(image)
    await db.commit()
    await db.refresh(image)
    return image


async def list_public_images(
    db: AsyncSession,
    page: int = 1,
    page_size: int = 20,
) -> dict:
    page = max(1, page)
    page_size = min(max(1, page_size), 50)

    stmt = (
        select(Image)
        .where(Image.is_public.is_(True), Image.moderation_status == "approved")
        .order_by(Image.created_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    images = (await db.scalars(stmt)).all()

    total = await db.scalar(
        select(func.count()).select_from(Image).where(
            Image.is_public.is_(True), Image.moderation_status == "approved"
        )
    ) or 0

    return {
        "items": await _images_to_dicts(db, list(images)),
        "pagination": {"page": page, "page_size": page_size, "total": int(total)},
    }


def _get_avatar_url(user: User) -> str | None:
    """生成头像公开 URL（避免与 avatar.py 循环导入）。"""
    if not user.avatar_url:
        return None
    if not user.avatar_url.startswith("public/avatars/"):
        return user.avatar_url
    storage = get_storage_provider()
    return storage.public_url(storage.bucket, user.avatar_url)


async def _images_to_dicts(db: AsyncSession, images: list[Image]) -> list[dict]:
    if not images:
        return []
    stored_ids = list({img.stored_object_id for img in images if img.stored_object_id})
    uploader_ids = list({img.uploader_id for img in images if img.uploader_id})
    stored_rows = (
        (await db.scalars(select(StoredObject).where(StoredObject.id.in_(stored_ids)))).all()
        if stored_ids
        else []
    )
    uploader_rows = (
        (await db.scalars(select(User).where(User.id.in_(uploader_ids)))).all()
        if uploader_ids
        else []
    )
    stored_map = {s.id: s for s in stored_rows}
    uploader_map = {u.id: u for u in uploader_rows}
    return [
        await _image_to_dict(
            db,
            img,
            stored=stored_map.get(img.stored_object_id),
            uploader=uploader_map.get(img.uploader_id),
        )
        for img in images
    ]


async def _image_to_dict(
    db: AsyncSession,
    image: Image,
    *,
    stored: StoredObject | None = None,
    uploader: User | None = None,
) -> dict:
    if stored is None and image.stored_object_id:
        stored = await db.get(StoredObject, image.stored_object_id)
    storage = get_storage_provider()
    if uploader is None and image.uploader_id:
        uploader = await db.get(User, image.uploader_id)

    object_key = stored.object_key if stored else None
    if is_external_stored_object(stored):
        url = object_key
        display_url = object_key
        thumb_url = object_key
    else:
        url = storage.public_url(stored.bucket, object_key) if stored else None

        # 派生图 URL（由 object_key 推导；未处理完成时可能 404，前端可回退原图）
        display_url = thumb_url = None
        if object_key and stored and stored.processing_status == "ready":
            try:
                display_url = storage.public_url(
                    stored.bucket, image_processing.derive_display_key(object_key)
                )
                thumb_url = storage.public_url(
                    stored.bucket, image_processing.derive_thumb_key(object_key)
                )
            except ValueError:
                pass

    return {
        "id": str(image.id),
        "url": url,
        "display_url": display_url,
        "thumb_url": thumb_url,
        "object_key": object_key,
        "original_name": image.original_name,
        "title": image.description or "未命名",
        "description": image.description,
        "tags": [t for t in (image.tags or "").split(",") if t],
        "photographer": uploader.display_name if uploader else "未知",
        "photographer_avatar": _get_avatar_url(uploader) if uploader else None,
        "moderation_status": image.moderation_status,
        "is_public": image.is_public,
        "width": image.width,
        "height": image.height,
        "uploaded_at": image.created_at.isoformat() if image.created_at else None,
        "processing_status": stored.processing_status if stored else None,
    }
