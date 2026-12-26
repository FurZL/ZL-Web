"""按学期发布教务目录。只接受来自校方附件或管理员核对的教学班。"""

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import decrypt_secret, encrypt_secret, is_encrypted_secret
from app.models.preselection import CourseCatalog, CoursePlan, CourseSync
from app.models.user import User
from app.services import preselection_source as source
from app.services.preselection_archive import extract_course_sheet
from app.services.preselection_sheet import SheetError, parse_course_sheet

_INTERVAL = timedelta(hours=6)
_LEASE = timedelta(minutes=3)
_DOMAIN = "aead:course_plans:v1"


class Conflict(ValueError):
    """数据已变动，调用方需要重新获取。"""


def _hash(data) -> str:
    raw = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


@dataclass
class Draft:
    notice: dict
    courses: list[dict]

    @property
    def digest(self) -> str:
        return _hash([self.notice, [r["id"] for r in self.courses]])


def prepare(meta: dict, data: bytes | None, warning: str = "") -> Draft:
    sheet_name = ""
    if data is None:
        rows, warnings = [], [warning]
    else:
        content, sheet_name = extract_course_sheet(
            data, meta["attachment"], expected_term=meta["term"]
        )
        rows, warnings = parse_course_sheet(content, sheet_name, expected_term=meta["term"])
    for row in rows:
        # 更换教师、教学班、周次等都会生成新 ID，禁止按课号静默移植预选。
        row["id"] = _hash([meta["term"], row])
    notice = {
        **meta,
        "course_count": len(rows),
        "warnings": warnings,
        "sheet_name": sheet_name,
        "retained_from": "",
    }
    return Draft(notice, rows)


def summary(row: CourseCatalog) -> dict:
    return {
        **row.notice,
        "manual": row.manual,
        "revision": row.revision,
        "updated_at": row.updated_at.astimezone(UTC).isoformat(),
    }


async def _lock(db: AsyncSession) -> CourseSync:
    # 由迁移预置。所有目录写入（包括同一学期的首次创建）串行，网络与解析不持锁。
    return (
        await db.scalars(
            select(CourseSync)
            .where(CourseSync.source == "zstu")
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).one()


async def publish(db: AsyncSession, draft: Draft, *, base: int | None = None) -> tuple[dict, str]:
    manual = base is not None
    if manual:
        await _lock(db)
    term = draft.notice["term"]
    row = await db.get(CourseCatalog, term)
    if manual and base != (row.revision if row else 0):
        raise Conflict("目录已更新，请重新预览后再发布。")
    if row and not manual:
        old, new = row.notice, draft.notice
        if not new["published_on"] and new["url"] == old["url"]:
            new["published_on"] = old["published_on"]
        if old["published_on"] > new["published_on"]:
            return summary(row), "原通知的日期较新，已保留。"
        if row.manual or (old["course_count"] and not draft.courses):
            # 后续轮次可能只公布时间。更新通知，保留原课程、附件出处和人工保护标记。
            fields = ("title", "url", "published_on", "rounds")
            if row.manual and new["published_on"] <= old["published_on"]:
                return summary(row), "该学期已有管理员核对的目录，已保留。"
            if all(old[k] == new[k] for k in fields):
                return summary(row), new["warnings"][0] + " 已保留原目录。"
            if not new["published_on"] and old["url"] != new["url"]:
                return summary(row), "无法确定新通知日期，已保留原目录。"
            retained = {
                **old,
                **{k: new[k] for k in fields},
                "retained_from": old["retained_from"] or old["url"] or "教务系统通知",
            }
            draft = Draft(retained, row.courses)
            manual = row.manual
    digest = draft.digest
    if row and row.digest == digest and row.manual == manual:
        return summary(row), "通知和课程目录没有变化。"
    if row is None:
        row = CourseCatalog(term=term, revision=0)
        db.add(row)
    row.notice = draft.notice
    row.courses = draft.courses
    row.digest = digest
    row.manual = manual
    row.revision += 1
    row.updated_at = datetime.now(UTC)
    if draft.notice["retained_from"]:
        return summary(row), "轮次通知已更新，保留此前的课程目录，请核对校方原文。"
    return summary(row), (
        "选课通知与课程目录已更新。"
        if draft.courses
        else "通知已更新。" + draft.notice["warnings"][0]
    )


async def fetch_catalog(url: str) -> Draft:
    meta = await source.fetch_notice(url)
    if not meta["attachment_url"]:
        return prepare(meta, None, "未找到课程信息表，请由管理员补传。")
    try:
        data = await source.download_sheet(
            meta["attachment_url"], archive=meta["attachment"].lower().endswith(".zip")
        )
        return await asyncio.to_thread(prepare, meta, data)
    except (SheetError, source.SourceError) as exc:
        return prepare(meta, None, str(exc))


async def sync(
    db: AsyncSession,
    *,
    scheduled: bool,
    url: str = "",
    collect: Callable[[], Awaitable[Draft]] | None = None,
) -> dict | None:
    """短事务认领检查，完成后由调用方将结果和管理审计一并提交。"""
    state = await _lock(db)
    now = datetime.now(UTC)
    if scheduled and state.checked_at and now - state.checked_at < _INTERVAL:
        return None
    if state.started_at and now - state.started_at < _LEASE:
        if scheduled:
            return None
        raise Conflict("另一次同步正在进行，请稍后刷新。")
    state.started_at = now
    await db.commit()
    result = None
    try:
        async with asyncio.timeout(75):
            if collect is None:
                draft = await fetch_catalog(url or settings.preselection_index_url)
            else:
                draft = await collect()
    except (source.SourceError, TimeoutError) as exc:
        note = str(exc) if isinstance(exc, source.SourceError) else "同步超时，请稍后再试。"
        draft = None
    state = await _lock(db)
    if state.started_at != now:
        raise Conflict("本次检查已过期，请刷新页面。")
    if draft:
        result, note = await publish(db, draft)
    state.started_at = None
    state.checked_at = datetime.now(UTC)
    state.note = note
    return {"notice": result, "note": note}


def _aad(row: CoursePlan) -> bytes:
    return f"course_plans:{row.user_id}:{row.term}:{row.revision}".encode()


def _courses(row: CoursePlan | None) -> list[dict]:
    if not row:
        return []
    if not is_encrypted_secret(row.snapshot):
        raise ValueError("Invalid plan snapshot")
    return json.loads(decrypt_secret(row.snapshot, aad=_aad(row), domain=_DOMAIN))


def plan_result(user_id: UUID, term: str, row: CoursePlan | None) -> dict:
    courses = _courses(row)
    return {
        "owner_id": str(user_id),
        "term": term,
        "revision": row.revision if row else 0,
        "courses": courses,
        "course_ids": [r["id"] for r in courses],
        "updated_at": row.updated_at.astimezone(UTC).isoformat() if row else None,
    }


async def save_plan(
    db: AsyncSession,
    user_id: UUID,
    term: str,
    base: int,
    catalog_revision: int,
    ids: list[str],
) -> dict:
    await db.execute(select(User.id).where(User.id == user_id).with_for_update())
    row = await db.get(CoursePlan, (user_id, term))
    if (row.revision if row else 0) != base:
        raise Conflict("其他设备已更新预选，请重新加载后再保存。")
    catalog = await db.get(CourseCatalog, term, with_for_update={"read": True})
    if not catalog or catalog_revision != catalog.revision:
        raise Conflict("课程目录已更新，请刷新并核对教学班。")
    # 已撤下的班级仅可由原持有人保留或移除。客户端不能提供课程正文。
    available = {r["id"]: r for r in _courses(row)}
    available.update((r["id"], r) for r in catalog.courses)
    if any(key not in available for key in ids):
        raise Conflict("部分教学班不在本学期目录中，请重新核对。")
    if row is None:
        row = CoursePlan(user_id=user_id, term=term)
        db.add(row)
    row.revision = base + 1
    row.updated_at = datetime.now(UTC)
    row.snapshot = encrypt_secret(
        json.dumps([available[key] for key in ids], ensure_ascii=False),
        aad=_aad(row),
        domain=_DOMAIN,
    )
    await db.commit()
    return plan_result(user_id, term, row)
