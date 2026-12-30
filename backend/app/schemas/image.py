"""图片 / 上传相关 Schema。"""

from __future__ import annotations

from pydantic import BaseModel, Field


class UploadIntentRequest(BaseModel):
    filename: str
    mime_type: str
    size_bytes: int = Field(gt=0)
    purpose: str = "gallery"  # gallery / profile / schedule
    lossless: bool = False
    thumb_size_bytes: int | None = Field(default=None, gt=0)
    display_size_bytes: int | None = Field(default=None, gt=0)


class UploadCompleteRequest(BaseModel):
    bucket: str
    object_key: str
    purpose: str = "gallery"
    original_name: str | None = None
    description: str | None = None
    tags: list[str] = Field(default_factory=list)
    lossless: bool = False
    client_processed: bool = False
    width: int | None = Field(default=None, ge=1, le=32768)
    height: int | None = Field(default=None, ge=1, le=32768)


class ProfileUploadIntentRequest(BaseModel):
    filename: str
    mime_type: str
    size_bytes: int = Field(gt=0)
    lossless: bool = False
    thumb_size_bytes: int | None = Field(default=None, gt=0)


class ProfileUploadCompleteRequest(BaseModel):
    bucket: str
    object_key: str
    original_name: str | None = None
    description: str | None = None
    lossless: bool = False
    client_processed: bool = False
    width: int | None = Field(default=None, ge=1, le=32768)
    height: int | None = Field(default=None, ge=1, le=32768)


class ExternalImageCreateRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=1000)
    original_name: str | None = Field(default=None, max_length=255)
    description: str | None = Field(default=None, max_length=1000)
    tags: list[str] = Field(default_factory=list, max_length=20)


class ProfileExternalImageCreateRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=1000)
    original_name: str | None = Field(default=None, max_length=255)
    description: str | None = Field(default=None, max_length=1000)
