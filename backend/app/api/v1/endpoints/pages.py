"""动态页面端点：公开读取 + 管理 CRUD + 版本回滚。"""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_permission_dep
from app.api.response import error_to_http, ok, parse_uuid
from app.core.database import get_db
from app.models.user import User
from app.services import page as page_service
from app.services.audit import audit_admin_mutation
from app.services.page import PageError

router = APIRouter(prefix="/pages", tags=["pages"])


class PageCreateRequest(BaseModel):
    slug: str = Field(min_length=1, max_length=128, pattern=r"^[a-z0-9\-]+$")
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    page_schema: dict = Field(default_factory=dict)
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    seo_title: str | None = None
    seo_description: str | None = None


class PagePatchRequest(BaseModel):
    title: str | None = None
    description: str | None = None
    page_schema: dict | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    seo_title: str | None = None
    seo_description: str | None = None
    change_summary: str | None = None


# ---------- 公开 ----------

@router.get("/{slug}")
async def get_page(slug: str, response: Response, db: AsyncSession = Depends(get_db)):
    """公开：仅返回已发布且在有效期内的页面。"""
    try:
        result = await page_service.get_published_page(db, slug)
    except PageError as exc:
        raise error_to_http(exc)
    response.headers["Cache-Control"] = "public, max-age=30, stale-while-revalidate=60"
    return ok(result)


# ---------- 管理（需 page.publish 权限） ----------

@router.get("/admin/list")
async def list_pages(
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await page_service.list_pages(db)
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.post("/admin", dependencies=[Depends(audit_admin_mutation)])
async def create_page(
    body: PageCreateRequest,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await page_service.create_page(
            db,
            slug=body.slug,
            title=body.title,
            schema_json=body.page_schema,
            description=body.description,
            starts_at=body.starts_at,
            ends_at=body.ends_at,
            seo_title=body.seo_title,
            seo_description=body.seo_description,
            user=user,
        )
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.get("/admin/{page_id}")
async def get_page_detail(
    page_id: str,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await page_service.get_page(db, parse_uuid(page_id))
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.put("/admin/{page_id}", dependencies=[Depends(audit_admin_mutation)])
async def update_page(
    page_id: str,
    body: PagePatchRequest,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    kwargs = body.model_dump(exclude_unset=True)
    change_summary = kwargs.pop("change_summary", None)
    if "page_schema" in kwargs:
        kwargs["schema_json"] = kwargs.pop("page_schema")
    try:
        result = await page_service.update_page(
            db, parse_uuid(page_id), user=user, change_summary=change_summary, **kwargs
        )
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.post("/admin/{page_id}/publish", dependencies=[Depends(audit_admin_mutation)])
async def publish_page(
    page_id: str,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await page_service.publish_page(db, parse_uuid(page_id), user)
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.post("/admin/{page_id}/unpublish", dependencies=[Depends(audit_admin_mutation)])
async def unpublish_page(
    page_id: str,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await page_service.unpublish_page(db, parse_uuid(page_id), user)
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.delete("/admin/{page_id}", dependencies=[Depends(audit_admin_mutation)])
async def delete_page(
    page_id: str,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        await page_service.delete_page(db, parse_uuid(page_id))
    except PageError as exc:
        raise error_to_http(exc)
    return ok({"message": "已删除"})


@router.get("/admin/{page_id}/versions")
async def list_versions(
    page_id: str,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await page_service.list_versions(db, parse_uuid(page_id))
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)


@router.post("/admin/{page_id}/rollback/{version_id}", dependencies=[Depends(audit_admin_mutation)])
async def rollback_page(
    page_id: str,
    version_id: str,
    user: User = Depends(require_permission_dep("page.publish")),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await page_service.rollback_page(
            db, parse_uuid(page_id), parse_uuid(version_id), user
        )
    except PageError as exc:
        raise error_to_http(exc)
    return ok(result)
