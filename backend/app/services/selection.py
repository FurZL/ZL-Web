"""Private latest school results. Redis transports wakeups only, never course data."""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from uuid import UUID

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import decrypt_secret, encrypt_secret, is_encrypted_secret
from app.models.preselection import CourseSelection
from app.models.user import User
from app.schemas.selection import SelectionSnapshot

_DOMAIN = "aead:course_selections:v1"
_WAIT_SECONDS = 15
_REDIS_TIMEOUT = 1
_FALLBACK_SECONDS = 2
_MAX_USER_WAITERS = 4
_MAX_TOTAL_WAITERS = 120
WAITER_RETRY_SECONDS = 5

_active_waiters: dict[UUID, int] = {}
_total_waiters = 0


class RevisionConflict(Exception):
    pass


class TooManyWaiters(Exception):
    pass


@asynccontextmanager
async def _waiter_slot(owner: UUID):
    global _total_waiters
    current = _active_waiters.get(owner, 0)
    if current >= _MAX_USER_WAITERS or _total_waiters >= _MAX_TOTAL_WAITERS:
        raise TooManyWaiters
    _active_waiters[owner] = current + 1
    _total_waiters += 1
    try:
        yield
    finally:
        _total_waiters -= 1
        remaining = _active_waiters.get(owner, 0) - 1
        if remaining > 0:
            _active_waiters[owner] = remaining
        else:
            _active_waiters.pop(owner, None)


def _aad(row: CourseSelection) -> bytes:
    return f"course_selections:{row.user_id}:{row.term}:{row.revision}".encode()


def _topic(owner: UUID, term: str) -> str:
    return f"course-selection:{owner.hex}:{term}"


def _read(row: CourseSelection | None) -> SelectionSnapshot | None:
    if row is None or row.snapshot is None:
        return None
    if not is_encrypted_secret(row.snapshot):
        raise ValueError("Invalid selection snapshot")
    raw = decrypt_secret(row.snapshot, aad=_aad(row), domain=_DOMAIN)
    return SelectionSnapshot.model_validate_json(raw)


def _result(owner: UUID, term: str, row: CourseSelection | None) -> dict:
    return {
        "owner_id": str(owner),
        "term": term,
        "revision": row.revision if row else 0,
        "synced_at": row.synced_at.astimezone(UTC).isoformat() if row and row.synced_at else None,
        "selection": _read(row),
    }


async def _wait(db: AsyncSession, redis: Redis, owner: UUID, term: str, after: int) -> None:
    # 身份认证已读库。等待 Redis 前归还连接，避免长连接占用数据库池。
    await db.commit()
    try:
        async with redis.pubsub() as events:
            async with asyncio.timeout(_REDIS_TIMEOUT):
                await events.subscribe(_topic(owner, term))
                ack = await events.get_message(timeout=_REDIS_TIMEOUT)
                if not ack or ack["type"] != "subscribe":
                    raise TimeoutError
            # 先确认订阅，再对照持久版本。二者之间提交的变化不会被漏掉。
            revision = await db.scalar(
                select(CourseSelection.revision).where(
                    CourseSelection.user_id == owner, CourseSelection.term == term
                )
            )
            await db.commit()
            if (revision or 0) == after:
                await events.get_message(ignore_subscribe_messages=True, timeout=_WAIT_SECONDS)
    except (RedisError, OSError):
        # Redis 不可用时仍以数据库为准。限制重连频率，避免故障期间忙循环。
        await asyncio.sleep(_FALLBACK_SECONDS)


async def read(
    db: AsyncSession, redis: Redis, owner: UUID, term: str, after: int | None
) -> dict:
    if after is not None:
        async with _waiter_slot(owner):
            await _wait(db, redis, owner, term, after)
        # 等待期间账号可能已被冻结或注销。
        user = await db.get(User, owner, populate_existing=True)
        if not user or not user.is_active or user.status != "active":
            raise PermissionError
    row = await db.get(CourseSelection, (owner, term), populate_existing=True)
    return _result(owner, term, row)


async def replace(
    db: AsyncSession,
    redis: Redis,
    owner: UUID,
    term: str,
    base: int,
    selection: SelectionSnapshot | None,
) -> dict:
    # 首次写入及删除空记录时也要串行。删除只保留版本，不留课程或绑定信息。
    await db.execute(select(User.id).where(User.id == owner).with_for_update())
    row = await db.get(CourseSelection, (owner, term), populate_existing=True)
    if base != (row.revision if row else 0):
        raise RevisionConflict
    if row is None:
        row = CourseSelection(user_id=owner, term=term)
        db.add(row)
    row.revision = base + 1
    row.snapshot = (
        encrypt_secret(selection.model_dump_json(), aad=_aad(row), domain=_DOMAIN)
        if selection is not None
        else None
    )
    row.synced_at = datetime.now(UTC) if selection is not None else None
    result = _result(owner, term, row)
    await db.commit()
    try:
        async with asyncio.timeout(_REDIS_TIMEOUT):
            await redis.publish(_topic(owner, term), str(result["revision"]))
    except (RedisError, OSError):
        # 提交已成功，通知丢失时读端会在等待结束后重新读库。
        pass
    return result
