"""客户端压缩上传、无损权限守卫与派生图魔数校验测试。"""

from __future__ import annotations

import asyncio
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.core.config import settings
from app.models.image import Image, ProfileImage, StoredObject
from app.models.image_job import ImageProcessingJob
from app.providers.storage.base import ObjectHead, UploadPresign
from app.services import image as image_service
from app.services import image_processing
from app.services import profile_image as profile_image_service
from app.services.image import ImageError

_JPEG_HEAD = b"\xff\xd8\xff\xe0" + b"\x00" * 32
_PNG_HEAD = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
_GIF_HEAD = b"GIF89a" + b"\x00" * 32
_WEBP_HEAD = b"RIFF\x24\x00\x00\x00WEBP" + b"\x00" * 32
_AVIF_HEAD = b"\x00\x00\x00\x1cftypavif" + b"\x00" * 32
_HTML_HEAD = b"<!DOCTYPE html><script>alert(1)</script>"


class _FakeStorage:
    bucket = "test-bucket"

    def __init__(self, objects: dict[str, tuple[int, str, bytes]] | None = None):
        self.objects = objects or {}
        self.presigned: list[tuple[str, str]] = []

    async def presign_upload(self, bucket, object_key, content_type, max_bytes, expires_in=900):
        self.presigned.append((object_key, content_type))
        return UploadPresign(
            bucket=bucket,
            object_key=object_key,
            url=f"https://cos.test/{object_key}",
            expires_in=expires_in,
        )

    async def head_object(self, bucket, object_key):
        entry = self.objects.get(object_key)
        if entry is None:
            return ObjectHead(exists=False)
        size, content_type, _ = entry
        return ObjectHead(exists=True, size_bytes=size, content_type=content_type)

    async def get_object_head_bytes(self, bucket, object_key, max_bytes=512):
        entry = self.objects.get(object_key)
        if entry is None:
            return b""
        return entry[2][:max_bytes]


def test_sniff_image_mime():
    assert image_service.sniff_image_mime(_JPEG_HEAD) == "image/jpeg"
    assert image_service.sniff_image_mime(_PNG_HEAD) == "image/png"
    assert image_service.sniff_image_mime(_GIF_HEAD) == "image/gif"
    assert image_service.sniff_image_mime(_WEBP_HEAD) == "image/webp"
    assert image_service.sniff_image_mime(_AVIF_HEAD) == "image/avif"
    assert image_service.sniff_image_mime(_HTML_HEAD) is None
    assert image_service.sniff_image_mime(b"<svg xmlns='http://www.w3.org/2000/svg'/>") is None


def test_lossless_upload_permission_enforced_by_role(monkeypatch):
    storage = _FakeStorage()
    monkeypatch.setattr(image_service, "get_storage_provider", lambda: storage)

    member = SimpleNamespace(id=uuid.uuid4(), role="member")
    photographer = SimpleNamespace(id=uuid.uuid4(), role="photographer")
    admin = SimpleNamespace(id=uuid.uuid4(), role="admin")

    async def run():
        # 普通成员申请无损原图 -> 403
        with pytest.raises(ImageError) as exc:
            await profile_image_service.create_profile_upload_intent(
                user=member,
                filename="raw.jpg",
                mime_type="image/jpeg",
                size_bytes=5 * 1024 * 1024,
                lossless=True,
            )
        assert exc.value.status_code == 403
        assert exc.value.code == "LOSSLESS_UPLOAD_FORBIDDEN"

        # 普通成员非无损但超过压缩模式上限（15MB）-> 400 FILE_TOO_LARGE
        with pytest.raises(ImageError) as exc_big:
            await profile_image_service.create_profile_upload_intent(
                user=member,
                filename="huge.jpg",
                mime_type="image/jpeg",
                size_bytes=settings.compressed_upload_max_bytes + 1,
                lossless=False,
            )
        assert exc_big.value.code == "FILE_TOO_LARGE"

        # 摄影师和管理员均可申请无损原图 + 客户端派生图直传 URL
        for privileged in (photographer, admin):
            intent = await image_service.create_upload_intent(
                user=privileged,
                filename="camera.jpg",
                mime_type="image/jpeg",
                size_bytes=20 * 1024 * 1024,
                purpose="gallery",
                lossless=True,
                thumb_size_bytes=25_000,
                display_size_bytes=130_000,
            )
            assert intent["thumb_object_key"] == image_processing.derive_thumb_key(intent["object_key"])
            assert intent["display_object_key"] == image_processing.derive_display_key(intent["object_key"])
            assert intent["thumb_upload_url"].endswith(intent["thumb_object_key"])
            assert intent["display_upload_url"].endswith(intent["display_object_key"])

    asyncio.run(run())


def test_complete_upload_client_processed_skips_worker_and_rejects_disguised_html(monkeypatch):
    user = SimpleNamespace(id=uuid.uuid4(), role="photographer")
    obj_key = "public/gallery/original/2026/12/aabbccddeeff"
    disp_key = image_processing.derive_display_key(obj_key)
    thumb_key = image_processing.derive_thumb_key(obj_key)

    async def run():
        # 1) 客户端主图与 WebP 派生图均魔数合法 -> 直接 ready，不创建 ImageProcessingJob
        storage_ok = _FakeStorage({
            obj_key: (800_000, "image/jpeg", _JPEG_HEAD),
            disp_key: (120_000, "image/webp", _WEBP_HEAD),
            thumb_key: (24_000, "image/webp", _WEBP_HEAD),
        })
        monkeypatch.setattr(image_service, "get_storage_provider", lambda: storage_ok)
        added = []
        db = MagicMock()
        db.add = lambda obj: added.append(obj)
        db.flush = AsyncMock()
        db.commit = AsyncMock()
        db.refresh = AsyncMock()

        img = await image_service.complete_upload(
            db,
            user=user,
            object_key=obj_key,
            bucket="test-bucket",
            original_name="photo.jpg",
            purpose="gallery",
            lossless=False,
            client_processed=True,
            width=2560,
            height=1920,
        )
        stored = next(o for o in added if isinstance(o, StoredObject))
        jobs = [o for o in added if isinstance(o, ImageProcessingJob)]
        assert stored.processing_status == "ready"
        assert stored.mime_type == "image/jpeg"
        assert img.width == 2560 and img.height == 1920
        assert jobs == []

        # 2) 客户端派生图伪装成 HTML -> 自动降级 pending 并入队服务端 Worker 兜底
        storage_bad_deriv = _FakeStorage({
            obj_key: (800_000, "image/jpeg", _JPEG_HEAD),
            disp_key: (120_000, "image/webp", _HTML_HEAD),
            thumb_key: (24_000, "image/webp", _WEBP_HEAD),
        })
        monkeypatch.setattr(image_service, "get_storage_provider", lambda: storage_bad_deriv)
        added2 = []
        db2 = MagicMock()
        db2.add = lambda obj: added2.append(obj)
        db2.flush = AsyncMock()
        db2.commit = AsyncMock()
        db2.refresh = AsyncMock()

        await image_service.complete_upload(
            db2,
            user=user,
            object_key=obj_key,
            bucket="test-bucket",
            original_name="photo.jpg",
            purpose="gallery",
            client_processed=True,
            width=2560,
            height=1920,
        )
        stored2 = next(o for o in added2 if isinstance(o, StoredObject))
        jobs2 = [o for o in added2 if isinstance(o, ImageProcessingJob)]
        assert stored2.processing_status == "pending"
        assert len(jobs2) == 1

        # 3) 主图本身伪装为 HTML -> 直接拒绝 400 UNSUPPORTED_TYPE
        storage_bad_main = _FakeStorage({
            obj_key: (400, "image/jpeg", _HTML_HEAD),
        })
        monkeypatch.setattr(image_service, "get_storage_provider", lambda: storage_bad_main)
        with pytest.raises(ImageError) as exc:
            await image_service.complete_upload(
                db2,
                user=user,
                object_key=obj_key,
                bucket="test-bucket",
                original_name="fake.jpg",
                purpose="gallery",
            )
        assert exc.value.code == "UNSUPPORTED_TYPE"

    asyncio.run(run())


def test_profile_complete_upload_client_processed_and_member_lossless_blocked(monkeypatch):
    member = SimpleNamespace(id=uuid.uuid4(), role="member")
    obj_key = f"private/profiles/{member.id}/11223344"
    thumb_key = image_processing.derive_profile_thumb_key(obj_key)

    async def run():
        storage = _FakeStorage({
            obj_key: (450_000, "image/png", _PNG_HEAD),
            thumb_key: (22_000, "image/webp", _WEBP_HEAD),
        })
        monkeypatch.setattr(profile_image_service, "get_storage_provider", lambda: storage)

        added = []
        db = MagicMock()
        db.add = lambda obj: added.append(obj)
        db.flush = AsyncMock()
        db.commit = AsyncMock()
        db.refresh = AsyncMock()

        # 普通成员强行传 lossless=True -> 403
        with pytest.raises(ImageError) as exc:
            await profile_image_service.complete_profile_upload(
                db,
                user=member,
                object_key=obj_key,
                bucket="test-bucket",
                original_name="pic.png",
                lossless=True,
            )
        assert exc.value.status_code == 403

        # 正常轻度压缩 + 前端缩略图 -> 直接 ready，不入队
        prof = await profile_image_service.complete_profile_upload(
            db,
            user=member,
            object_key=obj_key,
            bucket="test-bucket",
            original_name="pic.png",
            lossless=False,
            client_processed=True,
            width=1920,
            height=1080,
        )
        assert isinstance(prof, ProfileImage)
        stored = next(o for o in added if isinstance(o, StoredObject))
        jobs = [o for o in added if isinstance(o, ImageProcessingJob)]
        assert stored.processing_status == "ready"
        assert stored.mime_type == "image/png"
        assert prof.width == 1920 and prof.height == 1080
        assert jobs == []

    asyncio.run(run())
