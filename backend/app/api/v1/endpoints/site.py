"""站点公开信息端点（页脚、法律、公开配置、注册设置）。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.response import ok
from app.core.database import get_db
from app.services import site_setting
from app.services.schedule_config import get_schedule_config

router = APIRouter(prefix="/site", tags=["site"])


@router.get("/public-config")
async def public_config(response: Response, db: AsyncSession = Depends(get_db)):
    response.headers["Cache-Control"] = "public, max-age=30, stale-while-revalidate=60"
    cfg = await site_setting.get_public_config(db)
    reg = await site_setting.get_registration_config(db)
    oauth_cfg = await site_setting.get_oauth_config(db)
    cfg["registration_config"] = reg
    cfg["schedule_config"] = (await get_schedule_config(db)).model_dump()
    cfg["oauth_config"] = {
        "enabled": bool(oauth_cfg.get("enabled")),
        "qq_enabled": bool(oauth_cfg.get("qq_enabled")),
        "vds_enabled": bool(oauth_cfg.get("vds_enabled")),
    }
    cfg["snow_config"] = await site_setting.get_snow_config(db)
    return ok(cfg)


@router.get("/footer")
async def footer(response: Response, db: AsyncSession = Depends(get_db)):
    response.headers["Cache-Control"] = "public, max-age=30, stale-while-revalidate=60"
    return ok(await site_setting.get_footer_config(db))


@router.get("/legal")
async def legal(response: Response, db: AsyncSession = Depends(get_db)):
    response.headers["Cache-Control"] = "public, max-age=30, stale-while-revalidate=60"
    return ok(await site_setting.get_legal_config(db))
