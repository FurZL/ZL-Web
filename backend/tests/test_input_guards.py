"""输入安全守卫单元测试：动态页面 URL 校验、图片上传大小/桶校验、个人头像 URL 校验。"""

from __future__ import annotations

import asyncio
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException

from app.api.v1.endpoints.profile import ProfileUpdateRequest, _is_valid_avatar_url, update_me
from app.core.config import settings
from app.models.image import StoredObject
from app.services import image as image_service
from app.services import page as page_service
from app.services.image import ImageError
from app.services.page import PageError, is_safe_url, validate_schema_urls


# ---------- 1. 动态页面 schema_json URL 守卫 ----------


@pytest.mark.parametrize(
    "url",
    [
        "https://example.com/events",
        "http://localhost:5173/gallery?page=1#top",
        "/events",
        "/p/welcome-2026?ref=nav",
        "",
        "   ",
    ],
)
def test_page_is_safe_url_allows_valid_urls(url: str):
    assert is_safe_url(url) is True


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "JAVASCRIPT:alert(1)",
        "  javascript:alert(1)",
        "java\tscript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
        "//evil.example.com/phish",
        "/\\evil.example.com/phish",
        "https:alert(1)",
        "http:///no-host",
        "events/no-leading-slash",
    ],
)
def test_page_is_safe_url_rejects_dangerous_urls(url: str):
    assert is_safe_url(url) is False


def test_validate_schema_urls_accepts_safe_blocks():
    schema = {
        "title": "迎新活动",
        "blocks": [
            {"type": "hero", "props": {"title": "Hi", "image": "https://img.example.com/hero.png"}},
            {"type": "image", "props": {"src": "/static/poster.webp"}},
            {"type": "button", "props": {"label": "报名", "url": "/events/123"}},
        ],
    }
    validate_schema_urls(schema)


@pytest.mark.parametrize(
    "bad_block",
    [
        {"type": "button", "props": {"label": "点我", "url": "javascript:alert(1)"}},
        {"type": "hero", "props": {"image": "data:image/svg+xml,<svg onload=alert(1)/>"}},
        {"type": "image", "props": {"src": "//evil.example/x.png"}},
        {"type": "gallery", "props": {"items": [{"href": "vbscript:msgbox(1)"}]}},
    ],
)
def test_validate_schema_urls_rejects_unsafe_blocks(bad_block: dict):
    schema = {"blocks": [bad_block]}
    with pytest.raises(PageError) as exc:
        validate_schema_urls(schema)
    assert exc.value.code == "INVALID_URL"
    assert exc.value.status_code == 400


def test_page_service_create_and_update_reject_unsafe_url(monkeypatch):
    async def exercise():
        db = MagicMock()
        db.scalars = AsyncMock(return_value=SimpleNamespace(first=lambda: None))
        db.get = AsyncMock(return_value=SimpleNamespace(id=uuid.uuid4(), schema_json={}))

        bad_schema = {"blocks": [{"type": "button", "props": {"url": "javascript:alert(1)"}}]}

        with pytest.raises(PageError) as exc_create:
            await page_service.create_page(
                db, slug="bad-page", title="Bad", schema_json=bad_schema
            )
        assert exc_create.value.code == "INVALID_URL"

        with pytest.raises(PageError) as exc_update:
            await page_service.update_page(db, uuid.uuid4(), schema_json=bad_schema)
        assert exc_update.value.code == "INVALID_URL"

    asyncio.run(exercise())


# ---------- 2. 图片 complete_upload 桶与大小守卫 ----------


def test_complete_upload_ignores_client_bucket_and_enforces_max_bytes(monkeypatch):
    user_id = uuid.uuid4()
    user = SimpleNamespace(id=user_id)
    object_key = f"private/profiles/{user_id}/deadbeef"

    class FakeStorage:
        bucket = "trusted-server-bucket"

        def __init__(self, head_result):
            self._head_result = head_result
            self.head_calls: list[tuple[str, str]] = []

        async def head_object(self, bucket: str, key: str):
            self.head_calls.append((bucket, key))
            return self._head_result

    async def exercise():
        monkeypatch.setattr(settings, "upload_max_bytes", 1024)

        # 1) 超过 upload_max_bytes 必须被拒绝，且 head_object 必须使用 storage.bucket
        oversized_storage = FakeStorage(SimpleNamespace(exists=True, size_bytes=2048))
        monkeypatch.setattr(image_service, "get_storage_provider", lambda: oversized_storage)

        db = MagicMock()
        db.add = MagicMock()
        db.flush = AsyncMock()
        db.commit = AsyncMock()
        db.refresh = AsyncMock()

        with pytest.raises(ImageError) as exc_big:
            await image_service.complete_upload(
                db,
                user=user,
                object_key=object_key,
                bucket="attacker-bucket",
                original_name="big.png",
                purpose="profile",
            )
        assert exc_big.value.code == "FILE_TOO_LARGE"
        assert oversized_storage.head_calls == [("trusted-server-bucket", object_key)]

        # 2) size_bytes == 0 或 None 也应被拒绝
        empty_storage = FakeStorage(SimpleNamespace(exists=True, size_bytes=0))
        monkeypatch.setattr(image_service, "get_storage_provider", lambda: empty_storage)
        with pytest.raises(ImageError) as exc_zero:
            await image_service.complete_upload(
                db,
                user=user,
                object_key=object_key,
                bucket="attacker-bucket",
                original_name="empty.png",
                purpose="profile",
            )
        assert exc_zero.value.code == "FILE_TOO_LARGE"

        # 3) 合法大小应成功，且 StoredObject.bucket 为 storage.bucket 而非客户端传入的 bucket
        ok_storage = FakeStorage(SimpleNamespace(exists=True, size_bytes=512))
        monkeypatch.setattr(image_service, "get_storage_provider", lambda: ok_storage)

        added_objects = []
        db_ok = MagicMock()
        db_ok.add = lambda obj: added_objects.append(obj)
        db_ok.flush = AsyncMock()
        db_ok.commit = AsyncMock()
        db_ok.refresh = AsyncMock()

        await image_service.complete_upload(
            db_ok,
            user=user,
            object_key=object_key,
            bucket="attacker-bucket",
            original_name="ok.png",
            purpose="profile",
        )
        assert ok_storage.head_calls == [("trusted-server-bucket", object_key)]
        stored = next(o for o in added_objects if isinstance(o, StoredObject))
        assert stored.bucket == "trusted-server-bucket"
        assert stored.size_bytes == 512

    asyncio.run(exercise())


# ---------- 3. PUT /profile/me avatar_url 守卫 ----------


@pytest.mark.parametrize(
    "avatar",
    [
        "https://img.example.com/avatar.png",
        "http://localhost:5173/avatar.jpg",
        "/assets/default-avatar.png",
        "public/avatars/1234/abcd",
    ],
)
def test_profile_is_valid_avatar_url_allows_safe_values(avatar: str):
    assert _is_valid_avatar_url(avatar) is True


@pytest.mark.parametrize(
    "avatar",
    [
        "javascript:alert(1)",
        "data:image/svg+xml,<svg onload=alert(1)/>",
        "vbscript:msgbox(1)",
        "//evil.example.com/a.png",
        "/\\evil.example.com/a.png",
        "public/avatars/../private/secret",
        "ftp://example.com/a.png",
        "avatars/no-prefix.png",
        "https://",
        "https://img.example.com/\x00a.png",
    ],
)
def test_profile_is_valid_avatar_url_rejects_unsafe_values(avatar: str):
    assert _is_valid_avatar_url(avatar) is False


def test_update_me_validates_avatar_url(monkeypatch):
    async def exercise():
        monkeypatch.setattr(
            "app.api.v1.endpoints.profile.avatar_service.get_avatar_public_url",
            lambda u: u.avatar_url,
        )
        user = SimpleNamespace(
            id=uuid.uuid4(),
            username="tester",
            display_name="Tester",
            email="t@example.com",
            bio="",
            avatar_url=None,
            role="member",
            status="active",
        )
        db = MagicMock()
        db.commit = AsyncMock()
        db.refresh = AsyncMock()

        # 非法 avatar_url 应返回 400
        with pytest.raises(HTTPException) as exc:
            await update_me(
                ProfileUpdateRequest(avatar_url="javascript:alert(1)"),
                user=user,
                db=db,
            )
        assert exc.value.status_code == 400
        assert exc.value.detail["code"] == "INVALID_AVATAR_URL"
        assert user.avatar_url is None

        # 合法 avatar_url 应更新成功
        res = await update_me(
            ProfileUpdateRequest(avatar_url="public/avatars/u1/img1"),
            user=user,
            db=db,
        )
        assert user.avatar_url == "public/avatars/u1/img1"
        assert res["data"]["avatar_url"] == "public/avatars/u1/img1"

        # 空字符串应清空 avatar_url
        res_clear = await update_me(
            ProfileUpdateRequest(avatar_url="   "),
            user=user,
            db=db,
        )
        assert user.avatar_url is None
        assert res_clear["data"]["avatar_url"] is None

    asyncio.run(exercise())
