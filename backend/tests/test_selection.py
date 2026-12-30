"""Only synthetic accounts on a migrated, isolated loopback test database."""

import asyncio
import os
import uuid
from unittest.mock import AsyncMock, Mock
from urllib.parse import urlsplit

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from redis.asyncio import Redis
from redis.asyncio.client import PubSub
from redis.exceptions import RedisError
from sqlalchemy import delete
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api import deps
from app.api.deps import get_current_user
from app.api.v1.endpoints import preselection
from app.core.config import settings
from app.core.database import get_db
from app.core.redis import get_redis
from app.core.security import is_encrypted_secret
from app.models.preselection import CourseSelection
from app.models.user import User
from app.schemas.selection import SelectionWrite
from app.services import selection

LOCAL = {"localhost", "127.0.0.1", "::1"}
TERM = "2098-2"
URL = "/educlient/preselection/selection/" + TERM
ROW = {
    "code": "00101",
    "group": "(2098-2099-2)-00101-02",
    "course": "模拟课程甲",
    "teacher": "模拟教师",
    "time": "周五第 3-4 节",
    "location": "模拟教室",
    "credits": "2.00",
    "capacity": "50",
    "taken": "62",
    "state": "待筛选",
}
SNAPSHOT = {
    "term": TERM,
    "firstRound": True,
    "complete": True,
    "identity": "missing",
    "rows": [ROW],
}


def _body(owner):
    return {
        "owner_id": str(owner),
        "base_revision": 0,
        "confirmed": True,
        "selection": SNAPSHOT,
    }


def test_reject_incomplete_conflicting_or_unexpected_fields():
    valid = _body(uuid.uuid4())
    assert SelectionWrite.model_validate(valid).selection.model_dump() == SNAPSHOT
    for patch in [
        {"complete": False},
        {"identity": "conflict"},
        {"rows": [ROW, ROW]},
        {"rows": [ROW] * 61},
        {"rows": [{**ROW, "action": "enroll"}]},
        {"rows": [{**ROW, "state": "可选"}]},
        {"rows": [{**ROW, "code": "101"}]},
        {"rows": [{**ROW, "group": "(2098-2099-1)-00101-02"}]},
        {"rows": [{**ROW, "teacher": "<script>"}]},
        {"rows": [{**ROW, "capacity": "NaN"}]},
        {"rows": [{**ROW, "time": "周一\n周三"}]},
        {"student": "test"},
        {"cookie": "test"},
    ]:
        with pytest.raises(ValidationError):
            SelectionWrite.model_validate({**valid, "selection": {**SNAPSHOT, **patch}})
    for patch in [{"confirmed": 1}, {"confirmed": False}, {"base_revision": -1}, {"id": 1}]:
        with pytest.raises(ValidationError):
            SelectionWrite.model_validate({**valid, **patch})


@pytest_asyncio.fixture
async def site():
    if os.environ.get("MEAL_TEST_LOCAL_DB") != "1":
        pytest.skip("requires migrated local PostgreSQL")
    assert make_url(settings.database_url).host in LOCAL
    # A listener holding the only connection during a wait would starve the second device.
    engine = create_async_engine(settings.database_url, pool_size=1, max_overflow=0, pool_timeout=2)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    accounts = []
    for role in ("member", "admin"):
        name = uuid.uuid4().hex
        accounts.append(
            User(
                username=name,
                email=name + "@example.test",
                display_name="模拟账号",
                hashed_password="test",
                status="active",
                is_active=True,
                role=role,
            )
        )
    async with sessions() as db:
        db.add_all(accounts)
        await db.commit()
    ids = [u.id for u in accounts]

    async def request_db():
        async with sessions() as session:
            yield session

    app = FastAPI()
    app.include_router(preselection.router)
    app.dependency_overrides[get_db] = request_db
    current = [accounts[0]]
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api:
            assert (await api.get(URL)).status_code == 401
            app.dependency_overrides[get_current_user] = lambda: current[0]
            yield app, api, accounts, current, sessions
    finally:
        async with sessions() as db:
            await db.execute(delete(User).where(User.id.in_(ids)))
            await db.commit()
        await engine.dispose()


async def test_account_term_conflicts_encryption_and_delete(site, monkeypatch):
    app, api, accounts, current, sessions = site
    events = Mock()
    events.publish = AsyncMock()
    app.dependency_overrides[get_redis] = lambda: events
    owner = accounts[0].id
    body = _body(owner)
    assert (await api.get(URL)).json()["data"]["revision"] == 0
    assert (await api.get(URL, params={"after": -1})).status_code == 422
    assert (await api.put(URL[:-1] + "1", json=body)).status_code == 422
    assert (await api.put(URL, json={**body, "confirmed": False})).status_code == 422
    saved = await api.put(URL, json=body)
    assert saved.status_code == 200 and saved.headers["cache-control"] == "private, no-store"
    data = saved.json()["data"]
    assert data["revision"] == 1 and data["synced_at"] and data["selection"] == SNAPSHOT
    events.publish.assert_awaited_once_with(selection._topic(owner, TERM), "1")
    async with sessions() as db:
        row = await db.get(CourseSelection, (owner, TERM))
        assert is_encrypted_secret(row.snapshot) and ROW["course"] not in row.snapshot
        for change in [{"revision": 2}, {"term": "2098-1"}, {"user_id": accounts[1].id}]:
            values = {"user_id": owner, "term": TERM, "revision": 1, "snapshot": row.snapshot}
            with pytest.raises(ValueError):
                selection._read(CourseSelection(**{**values, **change}))
    assert (await api.get(URL[:-1] + "1")).json()["data"]["selection"] is None
    stale = await api.put(URL, json=body)
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "SELECTION_REVISION_CHANGED"
    remove = {"owner_id": str(owner), "base_revision": 1}
    current[0] = accounts[1]
    assert (await api.get(URL)).json()["data"]["selection"] is None
    assert (await api.put(URL, json=body)).status_code == 403
    assert (await api.request("DELETE", URL, json=remove)).status_code == 403
    current[0] = accounts[0]
    # A Redis outage must not lose a committed write or keep serving a stale snapshot.
    events.pubsub.side_effect = RedisError()
    events.publish.side_effect = RedisError()
    monkeypatch.setattr(selection, "_FALLBACK_SECONDS", 0)
    assert (await api.get(URL, params={"after": 0})).json()["data"] == data
    removed = (await api.request("DELETE", URL, json=remove)).json()["data"]
    assert removed["revision"] == 2 and removed["selection"] is removed["synced_at"] is None
    assert (await api.request("DELETE", URL, json=remove)).status_code == 409
    assert (await api.put(URL, json={**body, "base_revision": 1})).status_code == 409
    assert (await api.get(URL, params={"after": 1})).json()["data"] == removed
    async with sessions() as db:
        assert (await db.get(CourseSelection, (owner, TERM))).snapshot is None


@pytest.mark.skipif(
    os.environ.get("MEAL_TEST_LOCAL_REDIS") != "1", reason="requires isolated local Redis"
)
async def test_cross_device_wakeup_with_one_database_connection(site, monkeypatch):
    app, api, accounts, _, sessions = site
    assert urlsplit(settings.redis_url).hostname in LOCAL
    waiting = asyncio.Event()
    original = PubSub.get_message

    async def observe_wait(pubsub, *args, **kwargs):
        if kwargs.get("timeout") == selection._WAIT_SECONDS:
            assert sessions.kw["bind"].pool.checkedout() == 0
            waiting.set()
        return await original(pubsub, *args, **kwargs)

    monkeypatch.setattr(PubSub, "get_message", observe_wait)
    async with Redis.from_url(settings.redis_url, decode_responses=True) as redis:
        app.dependency_overrides[get_redis] = lambda: redis
        reader = asyncio.create_task(api.get(URL, params={"after": 0}))
        try:
            await asyncio.wait_for(waiting.wait(), timeout=4)
            writer = await api.put(URL, json=_body(accounts[0].id))
            assert writer.status_code == 200
            received = await asyncio.wait_for(reader, timeout=4)
            assert received.json()["data"] == writer.json()["data"]
            # A revision changed before subscription must be returned without a second publish.
            again = await asyncio.wait_for(api.get(URL, params={"after": 0}), timeout=4)
            assert again.json()["data"] == writer.json()["data"]
        finally:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)


class _FakePipeline:
    def __init__(self, counts: dict[str, int], fail: bool):
        self._counts = counts
        self._fail = fail
        self._key = ""

    async def __aenter__(self):
        if self._fail:
            raise RedisError("redis unavailable")
        return self

    async def __aexit__(self, *args):
        return False

    def incr(self, key: str):
        self._key = key

    def expire(self, key: str, ttl: int):
        return None

    async def execute(self):
        if self._fail:
            raise RedisError("redis unavailable")
        self._counts[self._key] = self._counts.get(self._key, 0) + 1
        return [self._counts[self._key], True]


class _FakeRedis:
    def __init__(self):
        self.counts: dict[str, int] = {}
        self.fail = False
        self.publish = AsyncMock()

    def pipeline(self, transaction: bool = True):
        return _FakePipeline(self.counts, self.fail)


def _memory_app(monkeypatch):
    users = [
        User(
            id=uuid.uuid4(),
            username=f"u{i}",
            email=f"u{i}@example.test",
            display_name=f"用户{i}",
            hashed_password="x",
            status="active",
            is_active=True,
            role="member",
        )
        for i in range(3)
    ]
    current = [users[0]]
    fake_redis = _FakeRedis()

    class _FakeDb:
        async def get(self, model, key, **kwargs):
            if model is User:
                return next((u for u in users if u.id == key), None)
            return None

        async def commit(self):
            return None

    fake_db = _FakeDb()

    async def _get_db():
        yield fake_db

    app = FastAPI()
    app.include_router(preselection.router)
    app.dependency_overrides[get_db] = _get_db
    app.dependency_overrides[get_current_user] = lambda: current[0]
    app.dependency_overrides[get_redis] = lambda: fake_redis
    return app, users, current, fake_redis


async def test_selection_concurrent_waiter_cap_and_cleanup(monkeypatch):
    app, users, current, _ = _memory_app(monkeypatch)
    monkeypatch.setattr(selection, "_MAX_USER_WAITERS", 2)
    monkeypatch.setattr(selection, "_MAX_TOTAL_WAITERS", 3)
    entered = 0
    two_waiting = asyncio.Event()
    three_waiting = asyncio.Event()
    release = asyncio.Event()

    async def _fake_wait(db, redis, owner, term, after):
        nonlocal entered
        entered += 1
        if entered >= 2:
            two_waiting.set()
        if entered >= 3:
            three_waiting.set()
        await release.wait()

    monkeypatch.setattr(selection, "_wait", _fake_wait)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api:
        t1 = asyncio.create_task(api.get(URL, params={"after": 0}))
        t2 = asyncio.create_task(api.get(URL, params={"after": 0}))
        try:
            await asyncio.wait_for(two_waiting.wait(), timeout=2)
            # 同一用户超出单用户并发上限立即 429，且不阻塞不带 after 的即时读取。
            third = await api.get(URL, params={"after": 0})
            assert third.status_code == 429
            assert third.json()["detail"]["code"] == "RATE_LIMITED"
            assert third.headers["retry-after"] == str(selection.WAITER_RETRY_SECONDS)
            immediate = await api.get(URL)
            assert immediate.status_code == 200

            # 另一用户仍可占用全局剩余名额，达到全局上限后第三位用户被拒。
            current[0] = users[1]
            t3 = asyncio.create_task(api.get(URL, params={"after": 0}))
            await asyncio.wait_for(three_waiting.wait(), timeout=2)
            current[0] = users[2]
            fourth = await api.get(URL, params={"after": 0})
            assert fourth.status_code == 429
            assert fourth.json()["detail"]["code"] == "RATE_LIMITED"

            # 取消与正常结束均须归还计数，不泄漏并发槽位。
            t1.cancel()
            await asyncio.gather(t1, return_exceptions=True)
            release.set()
            r2, r3 = await asyncio.gather(t2, t3)
            assert r2.status_code == 200 and r3.status_code == 200
        finally:
            release.set()
            for task in (t1, t2):
                if not task.done():
                    task.cancel()
            await asyncio.gather(t1, t2, return_exceptions=True)

        assert selection._total_waiters == 0
        assert selection._active_waiters == {}
        current[0] = users[0]
        assert (await api.get(URL, params={"after": 0})).status_code == 200


async def test_selection_user_rate_limit_isolation_and_fail_open(monkeypatch):
    monkeypatch.setattr(deps.time, "time", lambda: 1_700_000_000.0)
    app, users, current, fake_redis = _memory_app(monkeypatch)
    monkeypatch.setattr(
        selection,
        "replace",
        AsyncMock(
            return_value={
                "owner_id": str(users[0].id),
                "term": TERM,
                "revision": 1,
                "synced_at": None,
                "selection": None,
            }
        ),
    )

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as api:
        # 读取限流 60 次/分钟/用户
        for _ in range(60):
            assert (await api.get(URL)).status_code == 200
        limited = await api.get(URL)
        assert limited.status_code == 429
        assert limited.json()["detail"]["code"] == "RATE_LIMITED"
        assert limited.headers["retry-after"] == "60"

        # 其他登录用户不受影响（避免校园网同 IP 误伤）
        current[0] = users[1]
        assert (await api.get(URL)).status_code == 200

        # Redis 故障时失败开放，不阻断正常读取
        current[0] = users[0]
        fake_redis.fail = True
        assert (await api.get(URL)).status_code == 200
        fake_redis.fail = False

        # PUT 与 DELETE 共享每用户 30 次/分钟写入限流
        write_body = _body(users[0].id)
        del_body = {"owner_id": str(users[0].id), "base_revision": 0}
        for _ in range(29):
            assert (await api.put(URL, json=write_body)).status_code == 200
        assert (await api.request("DELETE", URL, json=del_body)).status_code == 200
        write_limited = await api.request("DELETE", URL, json=del_body)
        assert write_limited.status_code == 429
        assert write_limited.json()["detail"]["code"] == "RATE_LIMITED"
        assert write_limited.headers["retry-after"] == "60"

        current[0] = users[1]
        assert (await api.put(URL, json=_body(users[1].id))).status_code == 200

