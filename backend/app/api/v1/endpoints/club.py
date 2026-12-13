"""社团介绍与公开统计端点。"""

from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import rate_limit, require_permission_dep
from app.api.response import ok
from app.core.database import get_db
from app.core.redis import redis
from app.models.event import Event
from app.models.image import Image
from app.models.user import User
from app.services import site_setting
from app.services.audit import audit_admin_mutation

router = APIRouter(prefix="/club", tags=["club"])
logger = logging.getLogger(__name__)

_STATS_CACHE_KEY = "club:stats:v1"
_STATS_CACHE_TTL = 60


class ClubIntroUpdate(BaseModel):
    title: str = Field(default="关于我们", min_length=1, max_length=120)
    content: str = Field(min_length=1, max_length=10000)


class ClubStatsOut(BaseModel):
    members: int
    events: int
    images: int


@router.get("/intro")
async def get_intro(
    response: Response,
    _: None = Depends(rate_limit("club_public", 60, 60)),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "public, max-age=60"
    return ok(await site_setting.get_club_intro(db))


@router.get("/stats")
async def get_stats(
    response: Response,
    _: None = Depends(rate_limit("club_public", 60, 60)),
    db: AsyncSession = Depends(get_db),
):
    """公开社团聚合统计：仅返回脱敏总数，走短时效缓存防刷库。"""
    response.headers["Cache-Control"] = f"public, max-age={_STATS_CACHE_TTL}"
    try:
        cached = await redis.get(_STATS_CACHE_KEY)
        if cached:
            return ok(ClubStatsOut.model_validate(json.loads(cached)).model_dump())
    except Exception as exc:
        logger.debug("club stats cache read failed: %s", exc)

    counts = (
        await db.execute(
            select(
                select(func.count()).select_from(User).where(User.status == "active").scalar_subquery(),
                select(func.count()).select_from(Event).where(Event.status == "published").scalar_subquery(),
                select(func.count())
                .select_from(Image)
                .where(Image.is_public.is_(True), Image.moderation_status == "approved")
                .scalar_subquery(),
            )
        )
    ).one()
    payload = ClubStatsOut(
        members=int(counts[0] or 0),
        events=int(counts[1] or 0),
        images=int(counts[2] or 0),
    ).model_dump()

    try:
        await redis.set(_STATS_CACHE_KEY, json.dumps(payload), ex=_STATS_CACHE_TTL)
    except Exception as exc:
        logger.debug("club stats cache write failed: %s", exc)
    return ok(payload)


@router.put("/intro", dependencies=[Depends(audit_admin_mutation)])
async def update_intro(
    body: ClubIntroUpdate,
    user: User = Depends(require_permission_dep("site_config.manage")),
    db: AsyncSession = Depends(get_db),
):
    result = await site_setting.upsert_setting(
        db,
        key="club_intro",
        value={"title": body.title.strip(), "content": body.content},
        category="club",
        is_public=True,
        updated_by=user.id,
    )
    return ok(result)
