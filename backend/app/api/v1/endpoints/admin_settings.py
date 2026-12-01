"""管理端：网站设置读写与 Provider 测试。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_permission_dep
from app.api.response import ok
from app.core.config import settings
from app.core.database import get_db
from app.models.user import User
from app.providers.factory import (
    get_captcha_provider,
    get_email_provider,
    get_sms_provider,
    get_storage_provider,
)
from app.services import site_setting
from app.services.audit import audit_admin_mutation
from app.providers.qq import QqOAuthProvider
from app.providers.vds import VdsOAuthProvider

router = APIRouter(
    prefix="/admin/settings",
    tags=["admin"],
    dependencies=[Depends(require_permission_dep("site_config.manage")), Depends(audit_admin_mutation)],
)


class SettingUpsert(BaseModel):
    key: str
    value: dict
    category: str | None = None
    is_public: bool = False


@router.get("/")
async def list_settings(db: AsyncSession = Depends(get_db)):
    return ok({"items": await site_setting.list_settings(db)})


@router.put("/")
async def upsert_setting(
    body: SettingUpsert,
    user: User = Depends(require_permission_dep("site_config.manage")),
    db: AsyncSession = Depends(get_db),
):
    if body.key == "schedule_config":
        raise HTTPException(status_code=400, detail={"code": "USE_SCHEDULE_CONFIG", "message": "请使用课表管理接口修改"})
    result = await site_setting.upsert_setting(
        db,
        key=body.key,
        value=body.value,
        category=body.category,
        is_public=body.is_public,
        updated_by=user.id,
    )
    return ok(result)


# ---------- Provider 测试（仅开发/诊断用） ----------

@router.post("/storage/test")
async def test_storage():


    storage = get_storage_provider()
    configured = getattr(storage, "configured", False)
    return ok({"configured": configured, "provider": type(storage).__name__})


@router.post("/email/test")
async def test_email():


    provider = get_email_provider()
    return ok({"provider": type(provider).__name__})


@router.post("/sms/test")
async def test_sms():


    provider = get_sms_provider()
    return ok({"provider": type(provider).__name__})


@router.post("/captcha/test")
async def test_captcha():


    provider = get_captcha_provider()
    return ok({"provider": type(provider).__name__})


@router.post("/oauth-provider/{provider}/test")
async def test_oauth_provider(provider: str):
    if provider == "qq":
        p = QqOAuthProvider()
        return ok(
            {
                "provider": provider,
                "configured": p.configured,
                "redirect_uri": settings.qq_redirect_uri,
            }
        )
    if provider == "vds":
        p = VdsOAuthProvider()
        return ok(
            {
                "provider": provider,
                "configured": p.configured,
                "redirect_uri": settings.vds_redirect_uri,
                "scope": settings.vds_scope,
            }
        )
    return ok({"provider": provider, "configured": False})
