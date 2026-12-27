"""外部图片 URL 校验、公开图库与个人私有相册外链创建与删除测试。"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.models.image import Image, ProfileImage, StoredObject
from app.services import admin_image as admin_image_service
from app.services import image as image_service
from app.services import profile_image as profile_image_service
from app.services.image import ImageError, validate_external_image_url
from app.services.profile_media import media_url


@pytest.mark.parametrize(
    "valid_url",
    [
        "https://cdn.example.com/photos/fursuit-01.jpg",
        "https://images.unsplash.com/photo-123456?auto=format&fit=crop&w=1200",
        "https://static.furzl.cn/gallery/demo.webp",
    ],
)
def test_validate_external_image_url_accepts_public_https(valid_url: str):
    assert validate_external_image_url(f"  {valid_url}  ") == valid_url


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "http://cdn.example.com/a.jpg",
        "javascript:alert(1)",
        "data:image/png;base64,iVBORw0KGgo=",
        "https://user:pass@cdn.example.com/a.jpg",
        "https://localhost/a.jpg",
        "https://127.0.0.1/a.jpg",
        "https://169.254.169.254/latest/meta-data/",
        "https://192.168.1.10/a.png",
        "https://10.0.0.5/a.png",
        "https://[::1]/a.png",
        "https://service.internal/a.png",
        "https://cdn.example.com/evil.svg",
        "https://cdn.example.com/page.html",
        "https://cdn.example.com/a b.jpg",
        "https://cdn.example.com/" + "a" * 1000,
    ],
)
def test_validate_external_image_url_rejects_unsafe(bad_url: str):
    with pytest.raises(ImageError):
        validate_external_image_url(bad_url)


def test_media_url_returns_external_url_directly():
    img = ProfileImage(
        id=uuid.uuid4(),
        owner_id=uuid.uuid4(),
        stored_object_id=uuid.uuid4(),
        original_name="ext",
    )
    stored = StoredObject(
        id=img.stored_object_id,
        provider="external",
        bucket="external",
        object_key="https://cdn.example.com/pic.webp",
        visibility="private",
        processing_status="ready",
    )
    assert media_url(img, "thumb", "owner", stored=stored) == "https://cdn.example.com/pic.webp"
    assert media_url(img, "original", "public", stored=stored) == "https://cdn.example.com/pic.webp"


@pytest.mark.asyncio
async def test_image_to_dict_and_delete_skip_cos_for_external():
    uid = uuid.uuid4()
    stored = StoredObject(
        id=uuid.uuid4(),
        provider="external",
        bucket="external",
        object_key="https://cdn.example.com/gallery/01.jpg",
        visibility="public",
        processing_status="ready",
        created_by=uid,
    )
    image = Image(
        id=uuid.uuid4(),
        stored_object_id=stored.id,
        original_name="MDEuanBn",
        uploader_id=uid,
        tags="日常,校园",
        description="外链测试",
        moderation_status="approved",
        is_public=True,
    )
    uploader = SimpleNamespace(display_name="测试摄影师", avatar_url=None)
    fake_db = SimpleNamespace(
        get=AsyncMock(side_effect=[image, stored]),
        delete=AsyncMock(),
        commit=AsyncMock(),
    )

    data = await image_service._image_to_dict(fake_db, image, stored=stored, uploader=uploader)
    assert data["url"] == "https://cdn.example.com/gallery/01.jpg"
    assert data["display_url"] == "https://cdn.example.com/gallery/01.jpg"
    assert data["thumb_url"] == "https://cdn.example.com/gallery/01.jpg"
    assert data["processing_status"] == "ready"

    mock_storage = SimpleNamespace(delete_object=AsyncMock())
    with patch("app.providers.factory.get_storage_provider", return_value=mock_storage):
        await admin_image_service.delete_image(fake_db, image.id)

    mock_storage.delete_object.assert_not_awaited()
    assert fake_db.delete.await_count == 2
    fake_db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_delete_external_profile_image_skips_cos():
    uid = uuid.uuid4()
    user = SimpleNamespace(id=uid)
    stored = StoredObject(
        id=uuid.uuid4(),
        provider="external",
        bucket="external",
        object_key="https://cdn.example.com/private/02.png",
        visibility="private",
        processing_status="ready",
        created_by=uid,
    )
    pimg = ProfileImage(
        id=uuid.uuid4(),
        owner_id=uid,
        stored_object_id=stored.id,
        original_name="MDIucG5n",
    )
    fake_db = SimpleNamespace(
        get=AsyncMock(side_effect=[pimg, stored, None]),
        delete=AsyncMock(),
        commit=AsyncMock(),
    )
    mock_storage = SimpleNamespace(delete_object=AsyncMock())
    with patch("app.services.profile_image.get_storage_provider", return_value=mock_storage):
        await profile_image_service.delete_profile_image(fake_db, user=user, image_id=pimg.id)

    mock_storage.delete_object.assert_not_awaited()
    assert fake_db.delete.await_count == 2
    fake_db.commit.assert_awaited_once()
