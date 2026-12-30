"""选课中心公开目录与本人私密记录。选退课由用户设备连接学校。"""

import asyncio
import re
from datetime import UTC, date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
    UploadFile,
)
from pydantic import BaseModel, ConfigDict, Field, field_validator
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.api.deps import get_current_user, require_permission_dep, user_rate_limit
from app.api.response import ok
from app.core.database import get_db
from app.core.redis import get_redis
from app.models.audit import AuditLog
from app.models.preselection import CourseCatalog, CoursePlan, CourseSync
from app.models.user import User
from app.schemas.selection import TERM, SelectionRevision, SelectionWrite
from app.services import preselection as service
from app.services import selection
from app.services.audit_chain import clear_audit_chain_tip, seal_audit_log_async
from app.services.course_center import round_window
from app.services.preselection_archive import MAX_ARCHIVE_BYTES
from app.services.preselection_sheet import MAX_SHEET_BYTES, SheetError
from app.services.preselection_source import SourceError, notice_term, validate_notice_url
from app.utils import mask_ip


def _private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(dependencies=[Depends(_private)])
members = APIRouter(prefix="/educlient/preselection", tags=["educlient"])
admin = APIRouter(prefix="/admin/preselection", tags=["admin"])
Member = Annotated[User, Depends(get_current_user)]
Operator = Annotated[User, Depends(require_permission_dep("site_config.manage"))]
Db = Annotated[AsyncSession, Depends(get_db)]
_TERM = r"^20[0-9]{2}-[12]$"
_HEX = r"^[0-9a-f]{64}$"
Term = Annotated[str, Path(pattern=_TERM)]
SelectionTerm = Annotated[str, Path(pattern=TERM)]
Notifications = Annotated[Redis, Depends(get_redis)]


def _error(message: str, status: int = 422) -> HTTPException:
    code = "PRESELECTION_CONFLICT" if status == 409 else "PRESELECTION_INVALID"
    return HTTPException(status, detail={"code": code, "message": message})


class PlanWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner_id: UUID
    base_revision: int = Field(ge=0, strict=True)
    catalog_revision: int = Field(ge=1, strict=True)
    course_ids: list[Annotated[str, Field(pattern=_HEX)]] = Field(max_length=60)

    @field_validator("course_ids")
    @classmethod
    def unique(cls, ids: list[str]) -> list[str]:
        if len(ids) != len(set(ids)):
            raise ValueError("不能重复加入同一教学班。")
        return ids


class SyncRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(default="", max_length=256)


@members.get("/notices")
async def notices(user: Member, db: Db):
    state = await db.get(CourseSync, "zstu")
    rows = await db.scalars(
        select(CourseCatalog)
        .options(defer(CourseCatalog.courses))
        .order_by(CourseCatalog.term.desc())
    )
    now = datetime.now(UTC)
    items = [
        {**service.summary(row), **round_window(row.notice.get("rounds", []), now)}
        for row in rows
    ]
    active = [item["term"] for item in items if item["phase"] == "open"]
    preferred = active[0] if len(active) == 1 else None
    return ok(
        {
            "items": items,
            "active_term": preferred,
            "as_of": now.isoformat(),
            "sync_note": state.note,
            "checked_at": state.checked_at,
        }
    )


@members.get("/catalog/{term}")
async def catalog(term: Term, request: Request, response: Response, user: Member, db: Db):
    row = await db.get(CourseCatalog, term)
    if not row:
        raise _error("该学期尚无选课通知。", 404)
    digest_short = (row.digest or "")[:12]
    etag = f'W/"cat-{term}-r{row.revision}-{digest_short}"'
    response.headers["ETag"] = etag
    inm = request.headers.get("if-none-match", "")
    if inm:
        norm = etag.removeprefix("W/")
        for candidate in inm.split(","):
            cand = candidate.strip()
            if cand == "*" or cand.removeprefix("W/") == norm:
                return Response(
                    status_code=304,
                    headers={"Cache-Control": "private, no-store", "ETag": etag},
                )
    return ok({"notice": service.summary(row), "courses": row.courses})


@members.get("/plan/{term}")
async def read_plan(term: Term, user: Member, db: Db):
    return ok(service.plan_result(user.id, term, await db.get(CoursePlan, (user.id, term))))


@members.put("/plan/{term}")
async def write_plan(term: Term, body: PlanWrite, user: Member, db: Db):
    if user.id != body.owner_id:
        raise _error("小站账号已变化，请重新加载预选。", 403)
    try:
        return ok(
            await service.save_plan(
                db,
                user.id,
                term,
                body.base_revision,
                body.catalog_revision,
                body.course_ids,
            )
        )
    except service.Conflict as exc:
        raise _error(str(exc), 409) from exc


@members.get("/selection/{term}")
async def read_selection(
    term: SelectionTerm,
    user: Member,
    db: Db,
    redis: Notifications,
    after: Annotated[int | None, Query(ge=0)] = None,
    _: None = Depends(user_rate_limit("selection_read", 60, 60)),
):
    try:
        return ok(await selection.read(db, redis, user.id, term, after))
    except selection.TooManyWaiters as exc:
        raise HTTPException(
            429,
            detail={"code": "RATE_LIMITED", "message": "同步连接过多，请稍后再试"},
            headers={"Retry-After": str(selection.WAITER_RETRY_SECONDS)},
        ) from exc
    except PermissionError as exc:
        raise HTTPException(
            401, detail={"code": "INVALID_TOKEN", "message": "账号不可用"}
        ) from exc


async def _replace_selection(
    term: str, body: SelectionRevision, user: User, db: AsyncSession, redis: Redis
):
    if user.id != body.owner_id:
        raise HTTPException(
            403, detail={"code": "SELECTION_OWNER_CHANGED", "message": "小站账号已切换，请重新核验"}
        )
    value = body.selection if isinstance(body, SelectionWrite) else None
    if value is not None and value.term != term:
        raise _error("选课记录与当前学期不一致。")
    try:
        return ok(await selection.replace(db, redis, user.id, term, body.base_revision, value))
    except selection.RevisionConflict as exc:
        raise HTTPException(
            409,
            detail={
                "code": "SELECTION_REVISION_CHANGED",
                "message": "其他设备已更新选课记录，请重新核验",
            },
        ) from exc


@members.put("/selection/{term}")
async def write_selection(
    term: SelectionTerm,
    body: SelectionWrite,
    user: Member,
    db: Db,
    redis: Notifications,
    _: None = Depends(user_rate_limit("selection_write", 30, 60)),
):
    return await _replace_selection(term, body, user, db, redis)


@members.delete("/selection/{term}")
async def delete_selection(
    term: SelectionTerm,
    body: SelectionRevision,
    user: Member,
    db: Db,
    redis: Notifications,
    _: None = Depends(user_rate_limit("selection_write", 30, 60)),
):
    return await _replace_selection(term, body, user, db, redis)


async def _commit(db: Db, request: Request, user: User, action: str, notice: dict | None):
    meta = notice or {}
    event = AuditLog(
        actor_user_id=user.id,
        action="preselection." + action,
        target_type="course_catalog",
        target_id=meta.get("term", "zstu"),
        request_id=getattr(request.state, "request_id", None),
        ip_masked=mask_ip(request.client.host) if request.client else None,
        metadata_json={k: meta[k] for k in ("revision", "course_count") if k in meta},
    )
    await seal_audit_log_async(db, event)
    db.add(event)
    await db.commit()
    clear_audit_chain_tip(db.sync_session)


@admin.post("/sync")
async def sync(body: SyncRequest, request: Request, user: Operator, db: Db):
    try:
        url = validate_notice_url(body.url) if body.url else ""
        result = await service.sync(db, scheduled=False, url=url)
    except SourceError as exc:
        raise _error(str(exc)) from exc
    except service.Conflict as exc:
        raise _error(str(exc), 409) from exc
    await _commit(db, request, user, "sync", result["notice"])
    return ok(result)


async def _upload(
    file: Annotated[UploadFile, File()],
    term: Annotated[str, Form(pattern=_TERM)],
    title: Annotated[str, Form(min_length=1, max_length=180)],
    published_on: Annotated[date, Form()],
    url: Annotated[str, Form(max_length=256)] = "",
    rounds: Annotated[str, Form(max_length=2000)] = "",
) -> service.Draft:
    filename = re.split(r"[/\\]", file.filename or "")[-1].strip()
    if len(filename) > 180 or any(ord(ch) < 32 for ch in filename):
        raise _error("请缩短或修正课程信息表文件名。")
    limit = MAX_ARCHIVE_BYTES if filename.lower().endswith(".zip") else MAX_SHEET_BYTES
    if file.size and file.size > limit:
        raise _error("ZIP 不能超过 50 MiB，单份表格不能超过 12 MiB。", 413)
    try:
        if notice_term(title) != term:
            raise _error("通知标题与所选学期不匹配。")
        meta = {
            "term": term,
            "title": title.strip(),
            "url": validate_notice_url(url) if url else "",
            "published_on": published_on.isoformat(),
            "attachment": filename,
            "attachment_url": "",
            "rounds": [r.strip() for r in rounds.splitlines() if r.strip()],
        }
        data = await file.read(limit + 1)
        return await asyncio.to_thread(service.prepare, meta, data)
    except (SourceError, SheetError) as exc:
        raise _error(str(exc)) from exc
    finally:
        await file.close()


@admin.post("/preview")
async def preview(user: Operator, db: Db, draft: Annotated[service.Draft, Depends(_upload)]):
    term = draft.notice["term"]
    revision = await db.scalar(select(CourseCatalog.revision).where(CourseCatalog.term == term))
    return ok(
        {
            "notice": {**draft.notice, "manual": True, "revision": revision or 0, "updated_at": ""},
            "sample": draft.courses[:3],
            "base_revision": revision or 0,
            "digest": draft.digest,
        }
    )


@admin.post("/publish")
async def publish(
    request: Request,
    user: Operator,
    db: Db,
    base_revision: Annotated[int, Form(ge=0)],
    digest: Annotated[str, Form(pattern=_HEX)],
    draft: Annotated[service.Draft, Depends(_upload)],
):
    if digest != draft.digest:
        raise _error("课程信息或通知已变动，请重新预览。", 409)
    try:
        notice, _ = await service.publish(db, draft, base=base_revision)
    except service.Conflict as exc:
        raise _error(str(exc), 409) from exc
    await _commit(db, request, user, "publish", notice)
    return ok(notice)


router.include_router(members)
router.include_router(admin)
