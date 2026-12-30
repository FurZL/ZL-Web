"""本机 PostgreSQL 回滚测试。所有学校数据均合成，不接触校方服务。"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from io import BytesIO
from os import environ
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, MockTransport, Response
from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api.deps import get_current_user
from app.api.v1.endpoints import preselection
from app.core.config import settings
from app.core.database import get_db
from app.models.audit import AuditLog
from app.models.preselection import CoursePlan, CourseSync
from app.models.user import User
from app.services import preselection as service
from app.services import preselection_source as source
from app.workers import preselection as worker

pytestmark = pytest.mark.skipif(
    environ.get("MEAL_TEST_LOCAL_DB") != "1", reason="requires migrated local PostgreSQL"
)
ADMIN = "/admin/preselection"
VIEW = "/educlient/preselection"
TERM = "2098-2"
PLAN = VIEW + "/plan/" + TERM
CATALOG = VIEW + "/catalog/" + TERM
META = {
    "term": TERM,
    "title": "关于2098-2099学年第二学期选课的通知",
    "published_on": "2098-12-03",
    "url": "https://jwc.zstu.edu.cn/info/123/456.htm",
    "rounds": "第一轮 12月4日 9:00 至 12月5日 9:00",
}


def sheet(group="01"):
    workbook = Workbook()
    workbook.active.append(["课程代码", "课程名称", "教学班", "上课时间", "上课地点"])
    workbook.active.append(["001", "示例课", group, "星期一第1-2节{1-16周}", "模拟教室"])
    workbook.active.append(["002", "待排课", "03", "待定", ""])
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


@pytest_asyncio.fixture
async def site():
    assert make_url(settings.database_url).host in {"localhost", "127.0.0.1", "::1"}
    engine = create_async_engine(settings.database_url)
    try:
        async with engine.connect() as conn:
            outer = await conn.begin()
            try:
                async with AsyncSession(
                    conn, join_transaction_mode="create_savepoint", expire_on_commit=False
                ) as db:
                    app = FastAPI()
                    app.include_router(preselection.router)
                    accounts = []
                    for role in ("admin", "member", "member"):
                        name = uuid.uuid4().hex
                        accounts.append(
                            User(
                                username=name,
                                email=name + "@example.test",
                                display_name="测试",
                                hashed_password="test",
                                status="active",
                                is_active=True,
                                role=role,
                            )
                        )
                    db.add_all(accounts)
                    await db.flush()
                    app.dependency_overrides[get_db] = lambda: db
                    current = [accounts[0]]
                    async with AsyncClient(
                        transport=ASGITransport(app=app), base_url="http://test"
                    ) as client:
                        assert (await client.get(PLAN)).status_code == 401
                        app.dependency_overrides[get_current_user] = lambda: current[0]
                        yield client, db, accounts, current
            finally:
                await outer.rollback()
    finally:
        await engine.dispose()


async def upload(client, action="preview", group="01", **kwargs):
    return await client.post(
        ADMIN + "/" + action,
        data={**META, **kwargs},
        files={"file": ("课程信息表.xlsx", sheet(group))},
    )


async def publish(client, group="01"):
    preview = await upload(client, group=group)
    assert preview.status_code == 200, preview.text
    data = preview.json()["data"]
    body = {key: data[key] for key in ("base_revision", "digest")}
    result = await upload(client, "publish", group, **body)
    assert result.status_code == 200, result.text
    return result.json()["data"]


async def test_preview_publication_guard_and_audit(site):
    client, db, accounts, current = site
    current[0] = accounts[1]
    assert (await upload(client)).status_code == 403
    assert (await client.post(ADMIN + "/sync", json={})).status_code == 403
    current[0] = accounts[0]
    assert (await upload(client, term="2098-1")).status_code == 422
    assert (await upload(client, url="https://example.com/")).status_code == 422
    assert (await upload(client, url=META["url"] + "?ticket=secret")).status_code == 422
    private_notice = await upload(client, url="")
    assert private_notice.json()["data"]["notice"]["url"] == ""
    assert (await client.post(ADMIN + "/sync", json={"url": "http://localhost"})).status_code == 422
    result = await upload(client)
    assert result.status_code == 200, result.text
    preview = result.json()["data"]
    assert preview["notice"]["course_count"] == len(preview["sample"]) == 2
    assert preview["sample"][1]["warning"]
    assert (await client.get(CATALOG)).status_code == 404
    params = {"base_revision": 0, "digest": preview["digest"]}
    assert (await upload(client, "publish", "changed", **params)).status_code == 409
    assert (await upload(client, "publish", rounds="不同", **params)).status_code == 409
    assert (await upload(client, "publish", **params)).status_code == 200
    assert (await upload(client, "publish", **params)).status_code == 409
    audit = (
        await db.scalars(select(AuditLog).where(AuditLog.actor_user_id == accounts[0].id))
    ).one()
    assert audit.entry_hash and audit.action == "preselection.publish"
    assert audit.metadata_json == {"revision": 1, "course_count": 2}
    current[0] = accounts[2]
    data = await client.get(VIEW + "/notices")
    assert data.headers["cache-control"] == "private, no-store"
    assert "courses" not in data.json()["data"]["items"][0]
    assert "active_term" in data.json()["data"] and data.json()["data"]["as_of"]
    item = data.json()["data"]["items"][0]
    assert item["term"] == TERM and item["course_count"] == 2
    assert "courses" not in item and "selection" not in item and "phase" in item


async def test_private_plan_concurrent_edit_and_stale_entries(site):
    client, db, accounts, current = site
    assert (await publish(client))["revision"] == 1
    current[0] = accounts[1]
    catalog = (await client.get(CATALOG)).json()["data"]
    first, second = [r["id"] for r in catalog["courses"]]
    body = dict(
        owner_id=str(current[0].id), base_revision=0, catalog_revision=1, course_ids=[first]
    )
    assert (await client.put(PLAN, json={**body, "course_ids": [first, first]})).status_code == 422
    assert (await client.put(PLAN, json={**body, "course_ids": ["0" * 64]})).status_code == 409
    assert (await client.put(PLAN, json={**body, "courses": []})).status_code == 422
    saved = await client.put(PLAN, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.headers["cache-control"] == "private, no-store"
    assert saved.json()["data"]["course_ids"] == [first]
    assert saved.json()["data"]["revision"] == 1
    assert (await client.put(PLAN, json=body)).status_code == 409
    raw = await db.get(CoursePlan, (current[0].id, TERM))
    assert raw.snapshot.startswith("enc:v1:") and first not in raw.snapshot
    assert (await client.get(VIEW + "/plan/2098-1")).json()["data"]["courses"] == []
    current[0] = accounts[2]
    assert (await client.get(PLAN)).json()["data"]["courses"] == []
    assert (await client.put(PLAN, json=body)).status_code == 403
    current[0] = accounts[0]
    assert (await publish(client, "changed"))["revision"] == 2
    current[0] = accounts[1]
    body.update(base_revision=1, course_ids=[first, second])
    assert (await client.put(PLAN, json=body)).status_code == 409
    assert (await client.get(PLAN)).json()["data"] == saved.json()["data"]
    body.update(catalog_revision=2)
    kept = await client.put(PLAN, json=body)
    assert kept.json()["data"]["courses"][0]["group"] == "01"
    body.update(base_revision=2, course_ids=[])
    assert (await client.put(PLAN, json=body)).json()["data"]["revision"] == 3
    body.update(base_revision=3, course_ids=[first])
    assert (await client.put(PLAN, json=body)).status_code == 409


async def test_periodic_sync_idempotence_and_failure_retention(site, monkeypatch):
    client, db, accounts, current = site
    meta = {
        **META,
        "rounds": [META["rounds"]],
        "attachment": "课程信息表.xlsx",
        "attachment_url": "https://jwc.zstu.edu.cn/synthetic",
    }
    calls = []

    async def mock_notice(url):
        calls.append(url)
        return dict(meta)

    async def mock_sheet(url, *, archive):
        assert not archive
        assert url == meta["attachment_url"]
        return sheet()

    async def blocked(*args, **kwargs):
        raise source.SourceError("校方网络不可用。")

    monkeypatch.setattr(source, "fetch_notice", mock_notice)
    monkeypatch.setattr(source, "download_sheet", mock_sheet)
    state = await db.get(CourseSync, "zstu")
    state.checked_at = state.started_at = None
    await db.flush()
    result = await service.sync(db, scheduled=True)
    await db.commit()
    assert result["notice"]["course_count"] == 2
    assert await service.sync(db, scheduled=True) is None
    assert calls == [settings.preselection_index_url]

    async def check():
        res = await client.post(ADMIN + "/sync", json={})
        assert res.status_code == 200, res.text
        return res.json()["data"]

    assert (await check())["notice"]["revision"] == 1
    monkeypatch.setattr(source, "download_sheet", blocked)
    assert "保留" in (await check())["note"]
    assert (await client.get(CATALOG)).json()["data"]["notice"]["course_count"] == 2
    meta["term"] = "2098-1"
    assert (await check())["notice"]["course_count"] == 0
    meta["term"] = TERM
    monkeypatch.setattr(source, "download_sheet", mock_sheet)
    assert (await publish(client, "manual"))["revision"] == 2
    assert "管理员" in (await check())["note"]
    monkeypatch.setattr(source, "fetch_notice", blocked)
    assert (await check())["notice"] is None
    assert (await client.get(CATALOG)).json()["data"]["courses"][0]["group"] == "manual"
    latest = (await client.get(VIEW + "/notices")).json()["data"]
    assert latest["checked_at"] and latest["sync_note"] == "校方网络不可用。"


@pytest.mark.parametrize("manual", [False, True])
async def test_followup_notice_keeps_directory_and_source(site, monkeypatch, manual):
    client, *_ = site
    meta = {**META, "rounds": [], "attachment": "课程信息表.xlsx", "attachment_url": "test"}

    async def notice(url):
        return dict(meta)

    async def download(url, *, archive):
        assert not archive
        return sheet("automatic")

    monkeypatch.setattr(source, "fetch_notice", notice)
    monkeypatch.setattr(source, "download_sheet", download)

    async def sync():
        return (await client.post(ADMIN + "/sync", json={})).json()["data"]["notice"]

    if manual:
        await publish(client, "manual")
    else:
        await sync()
    old = (await client.get(CATALOG)).json()["data"]
    meta.update(
        published_on="2099-02-01",
        url="https://jwc.zstu.edu.cn/info/123/500.htm",
        rounds=["第三轮 开学第二周"],
        attachment="",
        attachment_url="",
    )
    newer = await sync()
    assert newer["rounds"] == meta["rounds"] and newer["url"] == meta["url"]
    assert newer["retained_from"] == META["url"]
    assert newer["manual"] is manual
    assert await sync() == newer
    assert (await client.get(CATALOG)).json()["data"]["courses"] == old["courses"]
    meta.update(published_on="", attachment="更新课程信息表.xlsx", attachment_url="test")
    restored = await sync()
    assert restored["published_on"] == "2099-02-01"
    assert bool(restored["retained_from"]) is manual
    meta.update(published_on="2098-11-02", url=META["url"])
    assert await sync() == restored


async def test_sync_claim_blocks_duplicate_and_expires(site, monkeypatch):
    client, db, *_ = site
    state = await db.get(CourseSync, "zstu")
    state.started_at = datetime.now(UTC)
    state.checked_at = None
    await db.flush()
    calls = []

    async def notice(url):
        calls.append(url)
        raise source.SourceError("本次无法读取。")

    monkeypatch.setattr(source, "fetch_notice", notice)
    assert await service.sync(db, scheduled=True) is None
    assert (await client.post(ADMIN + "/sync", json={})).status_code == 409
    assert not calls
    state.started_at -= timedelta(minutes=5)
    await db.flush()
    assert (await service.sync(db, scheduled=True))["notice"] is None
    assert len(calls) == 1 and state.started_at is None


async def test_worker_follows_configuration_and_stops(monkeypatch):
    started, stopped = asyncio.Event(), asyncio.Event()

    async def poll():
        try:
            started.set()
            await asyncio.Event().wait()
        finally:
            stopped.set()

    monkeypatch.setattr(worker, "_poll", poll)
    monkeypatch.setattr(settings, "app_env", "development")
    monkeypatch.setattr(settings, "preselection_sync_enabled", None)
    async with worker.preselection_worker():
        await asyncio.sleep(0)
        assert not started.is_set()
    monkeypatch.setattr(settings, "preselection_sync_enabled", True)
    async with worker.preselection_worker():
        await asyncio.wait_for(started.wait(), 1)
    assert stopped.is_set()


async def test_dedicated_collector_reuses_lease_and_keeps_last_good_catalog(site):
    client, db, *_ = site
    state = await db.get(CourseSync, "zstu")
    state.started_at = state.checked_at = None
    await db.flush()
    metadata = {
        **META,
        "url": "",
        "attachment_url": "",
        "attachment": "课程信息表.xlsx",
        "rounds": [],
    }
    calls = []

    async def collect():
        calls.append(1)
        if len(calls) > 1:
            raise source.SourceError("授权已过期")
        return service.prepare(metadata, sheet())

    first = await service.sync(db, scheduled=True, collect=collect)
    await db.commit()
    assert first["notice"]["course_count"] == 2
    assert await service.sync(db, scheduled=True, collect=collect) is None
    assert len(calls) == 1
    state.checked_at -= timedelta(hours=7)
    await db.flush()
    assert await service.sync(db, scheduled=True, collect=collect) == {
        "notice": None,
        "note": "授权已过期",
    }
    await db.commit()
    assert len(calls) == 2 and state.started_at is None
    assert (await client.get(CATALOG)).json()["data"]["notice"] == first["notice"]


async def test_zip_from_list_to_catalog_and_manual_upload(site, monkeypatch):
    client, db, *_ = site
    state = await db.get(CourseSync, "zstu")
    state.started_at = state.checked_at = None
    await db.flush()
    packaged = BytesIO()
    filename = "附件3：2098-2099学年第二学期课程信息表（暂定1225）.xlsx"
    with ZipFile(packaged, "w", ZIP_DEFLATED) as archive:
        archive.writestr("附件1-本科生选课记录表.xlsx", b"ignored")
        archive.writestr("附件2-操作手册.pdf", b"ignored")
        archive.writestr("附件/" + filename, sheet())
        archive.writestr("附件7-校际选修课程信息汇总表.xls", b"ignored")

    target = (
        "https://jwc.zstu.edu.cn/system/_content/download.jsp?"
        "urltype=news.DownloadAttachUrl&owner=1&wbfileid=2"
    )
    pages = {
        settings.preselection_index_url: f'<a href="{META["url"]}">{META["title"]}</a>'.encode(),
        META["url"]: (
            f"<h1>{META['title']}</h1><p>日期：{META['published_on']}</p>"
            f'<p>{META["rounds"]}</p><a href="{target}">附件.zip</a>'
        ).encode(),
        target: packaged.getvalue(),
    }
    requests = []

    def handle(request):
        assert "cookie" not in request.headers and "authorization" not in request.headers
        url = str(request.url)
        requests.append(url)
        return Response(200, content=pages[url])

    monkeypatch.setattr(
        source.httpx, "AsyncClient", lambda **kw: AsyncClient(transport=MockTransport(handle), **kw)
    )
    result = await service.sync(db, scheduled=True)
    await db.commit()
    assert requests == list(pages)
    assert result["notice"]["course_count"] == 2
    assert result["notice"]["sheet_name"] == filename
    assert result["notice"]["rounds"] == [META["rounds"]]
    assert (await client.get(CATALOG)).json()["data"]["courses"][0]["code"] == "001"
    body = {**META, "url": ""}
    files = {"file": ("附件.zip", packaged.getvalue())}
    preview = await client.post(ADMIN + "/preview", data=body, files=files)
    assert preview.status_code == 200, preview.text
    data = preview.json()["data"]
    assert data["notice"]["sheet_name"] == filename
    body.update(base_revision=data["base_revision"], digest=data["digest"])
    posted = await client.post(ADMIN + "/publish", data=body, files=files)
    assert posted.status_code == 200
    assert posted.json()["data"]["manual"] and not posted.json()["data"]["url"]
