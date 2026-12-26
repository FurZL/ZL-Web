"""可选 Chromium 验收。所有响应由进程内合成，不连接真实学校或用户浏览器。"""

import asyncio
import os
import sys
from io import BytesIO
from urllib.parse import quote
from zipfile import ZipFile

import pytest
from openpyxl import Workbook

from app.services import preselection_portal as collector
from app.services.preselection_portal_html import HOME, ORIGIN
from app.services.preselection_source import SourceError
from scripts import sync_preselection_webvpn as worker
from scripts.sync_preselection_webvpn import private_profile

PATH = "/jwglxt/xtgl/xwck_ckXw.html?xwbh=" + "1234ABCD" * 4 + "&doType=save"
TOKEN = "aa55" * 64
FILE = TOKEN + "?filename=" + quote("附件.zip")
TARGET = ORIGIN + "/jwglxt/ftp/" + FILE
TITLE = "关于2098-2099学年第二学期选课及选教材安排"
INDEX = f'<a href="{PATH}" title="{TITLE}...">【置顶】【通知】{TITLE}...<br>2098-12-25</a>'
NOTICE = (
    f"<h3>{TITLE}的通知</h3><h5>发布时间：2098-12-25 14:57:09</h5>"
    "<p>1.第一轮选课：2098年12月28日13:00—2099年1月4日13:00；</p>"
    "<p>2.第二轮选课及选教材：2099年1月12日12:30—2099年1月15日16:00；</p>"
    "<p>3.第三轮选课：下学期开学第1-2周（具体时间将另行通知）。</p>"
    f'<a target="_blank" href="../ftp/{FILE}">附件.zip</a>'
)


def fake_zip():
    book = Workbook()
    book.active.append(
        ["课程代码", "课程名称", "教学班", "上课时间", "教学地点", "教学班容量", "选课标记"]
    )
    book.active.append(["A01", "示例", "01", "星期一第1-2,6-7节{1-8周}", "教学楼", 0, "可选"])
    book.active.append(["B01", "停开", "01", "", "", 20, "不可选"])
    table, data = BytesIO(), BytesIO()
    book.save(table)
    with ZipFile(data, "w") as archive:
        archive.writestr("附件/附件2.选课记录表.xlsx", b"ignore")
        archive.writestr("附件/附件4.2098-2099-2课表信息表12.25（暂定）.xlsx", table.getvalue())
    return data.getvalue()


async def test_watcher_stops_on_expired_session(monkeypatch):
    calls = []

    class Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def commit(self):
            calls.append("commit")

    async def expired(page):
        calls.append("collect")
        raise collector.LoginRequired("登录失效")

    async def sync(db, *, scheduled, collect):
        assert scheduled
        with pytest.raises(collector.LoginRequired):
            await collect()
        return {"notice": None, "note": "登录失效"}

    monkeypatch.setattr(worker, "async_session_factory", Session)
    monkeypatch.setattr(worker, "collect", expired)
    monkeypatch.setattr(worker, "sync", sync)
    assert await asyncio.wait_for(worker.run(None, once=False, watch=True), 2) == 3
    assert calls == ["collect", "commit"]


def test_profile_rejects_existing_unmarked_directory(tmp_path):
    root = private_profile(tmp_path / "portal")
    assert private_profile(root) == root
    (tmp_path / "existing").mkdir(mode=0o700)
    (tmp_path / "existing" / "unrelated").touch()
    with pytest.raises(SourceError):
        private_profile(tmp_path / "existing")


async def exercise(playwright, binary):
    pages = {HOME: INDEX, ORIGIN + PATH: NOTICE, TARGET: fake_zip()}
    visited = []

    async def serve(route):
        url = route.request.url
        if route.request.resource_type == "image":
            await route.abort()
            return
        visited.append(url)
        body = pages.get(url)
        if body is None:
            await route.abort()
        elif body == 302:
            await route.fulfill(status=302, headers={"Location": "https://other.invalid/"})
        elif isinstance(body, int):
            await route.fulfill(status=body)
        elif isinstance(body, bytes):
            await route.fulfill(body=body, content_type="application/zip")
        else:
            await route.fulfill(body=body, content_type="text/html; charset=utf-8")

    async with playwright() as pw:
        browser = await pw.chromium.launch(executable_path=binary, headless=True)
        context = await browser.new_context(service_workers="block")
        await context.route("**/*", serve)
        page = await context.new_page()
        try:
            draft = await collector.collect(page)
            assert visited == list(pages)
            assert draft.notice["url"] == draft.notice["attachment_url"] == ""
            assert len(draft.notice["rounds"]) == 3 and TOKEN not in str(draft)
            assert len(draft.courses) == 1 and draft.courses[0]["capacity"] == 0
            assert len(draft.courses[0]["slots"]) == 2
            for failure in (401, 403, 302, 500, "<p>拒绝</p>", b"broken"):
                pages[TARGET] = failure
                error = collector.LoginRequired if failure in (401, 403, 302) else SourceError
                with pytest.raises(error) as problem:
                    await collector.collect(page)
                assert TOKEN not in str(problem.value)
                assert visited[-1] == TARGET
            pages[ORIGIN + PATH] = NOTICE.replace("2098-12-25", "2098-12-22")
            with pytest.raises(SourceError, match="日期"):
                await collector.collect(page)
            assert visited[-1] == ORIGIN + PATH
            pages[HOME] = '<input type="password">'
            with pytest.raises(collector.LoginRequired):
                await collector.collect(page)
            assert visited[-1] == HOME
        finally:
            await browser.close()


def test_offline_portal_to_catalog():
    binary = os.getenv("ZL_TEST_CHROMIUM")
    if not binary:
        pytest.skip("Set ZL_TEST_CHROMIUM to run the offline WebVPN browser test")
    api = pytest.importorskip("playwright.async_api")
    factory = asyncio.ProactorEventLoop if sys.platform == "win32" else None
    with asyncio.Runner(loop_factory=factory) as runner:
        runner.run(exercise(api.async_playwright, binary))
