"""Synthetic pages exercise official links without contacting the school."""

import httpx
import pytest

from app.services import preselection_source as source

HOME = "https://jwc.zstu.edu.cn/"
LIST = HOME + "tzgg.htm"
NOTICE = HOME + "info/1111/1234.htm"
OTHER = HOME + "info/1111/1235.htm"
COLLEGE = "https://jsjxy.zstu.edu.cn/info/1127/3578.htm"
SHEET = (
    HOME + "system/_content/download.jsp?"
    "urltype=news.DownloadAttachUrl&owner=1391395647&wbfileid=11673441"
)
TITLE = "关于2026-2027学年第二学期课程选课安排的通知"
FILENAME = "2026-2027学年第二学期课程信息表（暂定0621）.xlsx"


@pytest.fixture
def serve(monkeypatch):
    client = httpx.AsyncClient
    requests = []

    def setup(pages):
        def handler(request):
            assert not {"authorization", "cookie", "referer"} & set(request.headers)
            requests.append(str(request.url))
            page = pages[str(request.url)]
            if isinstance(page, Exception):
                raise page
            if isinstance(page, httpx.Response):
                return page
            return httpx.Response(200, content=page, headers={"set-cookie": "foo=bar; Path=/"})

        def mock_client(**options):
            assert options["trust_env"] is False and options["follow_redirects"] is False
            assert options.get("verify", True) is True
            return client(transport=httpx.MockTransport(handler), **options)

        monkeypatch.setattr(source.httpx, "AsyncClient", mock_client)
        return requests

    return setup


def notice(attachments="", title=TITLE):
    return f"<html><h1>{title}</h1><div>{attachments}</div></html>"


def attachment(name=FILENAME, url=SHEET):
    return f'<a href="{url.replace("&", "&amp;")}">{name}</a>'


async def test_list_detail_and_table_dont_request_unrelated_files(serve):
    calls = serve(
        {
            HOME: '<a href="tzgg.htm">通知公告</a>',
            LIST: f'<ul><li><a href="{OTHER}">{TITLE}</a>2026-11-12</li>'
            f'<li><a href="/info/1111/1234.htm" title="{TITLE}">关于…</a>2026-12-01</li>'
            f'<li><a href="https://example.org/xx.htm">{TITLE}</a>2026-12-10</li>'
            f'<li><a href="{OTHER}">{TITLE.replace("课程", "研究生课程")}</a>2026-12-20</li></ul>',
            NOTICE: f"<h1>{TITLE}</h1><span>发布时间：2026年12月2日</span>"
            "<table><tr><th>轮次</th><th>选课时间</th></tr>"
            "<tr><td>第一轮</td><td>12月4日 12:30 至 12月6日 12:30</td></tr></table>"
            "<p>第二轮选课：12月7日 08:00 至 12月8日 12:00</p>"
            + attachment("选课记录表.xlsx")
            + attachment("课程信息表填写指南.xlsx")
            + attachment("课程信息表操作手册.pdf")
            + attachment(url=SHEET.removeprefix(HOME[:-1])),
        }
    )
    assert await source.fetch_notice() == {
        "title": TITLE,
        "term": "2026-2",
        "published_on": "2026-12-02",
        "url": NOTICE,
        "rounds": [
            "第一轮 12月4日 12:30 至 12月6日 12:30",
            "第二轮选课：12月7日 08:00 至 12月8日 12:00",
        ],
        "attachment": FILENAME,
        "attachment_url": SHEET,
    }
    assert calls == [HOME, LIST, NOTICE]


async def test_college_repost_and_duplicate_links(serve):
    title = TITLE.replace("2026-2027", "2024—2025").replace("第二", "第一")
    name = "2024-2025学年第一学期课程信息表（暂定0621）.xlsx"
    serve({COLLEGE: notice(attachment(name) * 2, title).encode("gb18030")})
    result = await source.fetch_notice(COLLEGE)
    assert result["term"] == "2024-1" and result["attachment"] == name
    assert result["published_on"] == "" and result["rounds"] == []


async def test_campus_restriction_checks_public_reposts_without_replaying_old_terms(serve):
    public = "https://jsjxy.zstu.edu.cn/rcpy1/bksjy.htm"
    old = TITLE.replace("2026-2027", "2003-2004")
    current = TITLE.replace("2026-2027", "2098-2099")
    pages = {
        HOME: httpx.Response(483),
        public: f'<a href="../info/1127/3578.htm">{old}</a>',
    }
    calls = serve(pages)
    with pytest.raises(source.SourceError, match="限制访问"):
        await source.fetch_notice()
    assert calls == [HOME, public]
    pages[public] = f'<a href="../info/1127/3578.htm">{current}</a>'
    pages[COLLEGE] = notice(title=current)
    assert (await source.fetch_notice())["term"] == "2098-2"
    assert calls[-3:] == [HOME, public, COLLEGE]


async def test_special_elective_sheet_cannot_override_main_zip(serve):
    other = SHEET.replace("11673441", "123")
    serve({NOTICE: notice(attachment("附件.zip") + attachment("校际选修课程信息表.xlsx", other))})
    data = await source.fetch_notice(NOTICE)
    assert data["attachment"] == "附件.zip" and data["attachment_url"] == SHEET


async def test_missing_table_is_not_false_import(serve):
    serve(
        {
            NOTICE: notice(
                "<p>第一轮选课<br>12月6日 18:00 至 12月7日 12:00</p>" + attachment("选课申请表.xls")
            )
        }
    )
    data = await source.fetch_notice(NOTICE)
    assert data["attachment"] == data["attachment_url"] == ""
    assert data["rounds"] == ["第一轮选课 12月6日 18:00 至 12月7日 12:00"]


@pytest.mark.parametrize(
    "name",
    [
        "附件.zip",
        "选课附件.ZIP",
        "2026-2027-2选课附件.zip",
        "2026-2027-2课程信息表（暂定1210）.zip",
        "课程信息表（2026-2027-2）.zip",
        "2026-2027-2课程信息表.xlsx",
        "附件4.2026-2027-2课表信息表12.25（暂定）.xlsx",
    ],
)
async def test_compact_term_and_unique_archive(serve, name):
    title = "关于2026-2027-2学期课程选课的通知"
    calls = serve(
        {NOTICE: notice(attachment("操作手册.zip", SHEET + "1") + attachment(name) * 2, title)}
    )
    found = await source.fetch_notice(NOTICE)
    assert found["term"] == "2026-2"
    assert (found["attachment"], found["attachment_url"]) == (name, SHEET)
    assert calls == [NOTICE]


async def test_direct_excel_preferred_over_even_multiple_archives(serve):
    serve(
        {
            NOTICE: notice(
                attachment("选课附件.zip", SHEET + "1")
                + attachment()
                + attachment("附件.zip", SHEET + "2")
            )
        }
    )
    found = await source.fetch_notice(NOTICE)
    assert (found["attachment"], found["attachment_url"]) == (FILENAME, SHEET)


@pytest.mark.parametrize(
    "links",
    [
        attachment("附件.zip") + attachment("选课附件.zip", SHEET + "1"),
        attachment("附件.zip", "https://other.test/file.zip"),
        attachment("附件.zip", SHEET + "&token=hidden"),
        attachment("2026-2027-1课程信息表.zip"),
        attachment("2026-2027-3课程信息表.xlsx"),
    ],
)
async def test_archive_ambiguity_bad_source_or_wrong_term(serve, links):
    calls = serve({NOTICE: notice(links)})
    with pytest.raises(source.SourceError):
        await source.fetch_notice(NOTICE)
    assert calls == [NOTICE]


async def test_irrelevant_archives_are_ignored(serve):
    links = attachment("个人选课记录附件.zip") + attachment("课程信息表操作手册.zip")
    serve({NOTICE: notice(links)})
    assert (await source.fetch_notice(NOTICE))["attachment"] == ""


async def test_rounds_keep_pending_dates_and_exclude_faculty_deadlines(serve):
    serve(
        {
            COLLEGE: notice(
                "<p>一、选课时间安排</p>"
                "<p><span>第一轮选课：</span><span>2026</span>年<span>12</span>月2日至12月7日；</p>"
                "<p>第二轮选课及选教材：12月10日中午13时至12月12日中午13时；</p>"
                "<p>1、部分课程第二轮选课12月11日暂停退课。</p>"
                "<p>第三轮选课：下学期开学第<span>1-2</span>周（具体时间另行通知）。</p>"
                "<p>3. 第一轮选课结束后，请各学院于2026年12月8日前完成停开课申请。</p>"
            )
        }
    )
    assert (await source.fetch_notice(COLLEGE))["rounds"] == [
        "第一轮选课：2026年12月2日至12月7日",
        "第二轮选课及选教材：12月10日中午13时至12月12日中午13时",
        "第三轮选课：下学期开学第1-2周（具体时间另行通知）",
    ]


@pytest.mark.parametrize(
    "body",
    [
        notice(title="关于选课的通知"),
        notice(title=TITLE.replace("2027", "2029")),
        notice(title=TITLE.replace("第二", "暑假")),
        notice(attachment() + attachment("课程信息表.xls", SHEET + "1")),
        notice(attachment(FILENAME.replace("第二", "第一"))),
        notice(attachment(url="https://unrelated.test/file.xlsx")),
        notice('<input type="password">'),
    ],
)
async def test_stop_on_invalid_term_or_ambiguous_sheet(serve, body):
    serve({NOTICE: body})
    with pytest.raises(source.SourceError):
        await source.fetch_notice(NOTICE)


@pytest.mark.parametrize(
    "url",
    [
        NOTICE + "?session=secret",
        NOTICE + "#token",
        NOTICE.replace("https:", "http:"),
        NOTICE.replace("jwc.", "jwc.zstu.edu.cn@"),
        NOTICE.replace("jwc.", "jwc.bad."),
        COLLEGE.replace("info", "login"),
        COLLEGE.replace("3578", "../3578"),
        SHEET,
    ],
)
async def test_block_non_notice_urls_before_network(serve, url):
    calls = serve({})
    with pytest.raises(source.SourceError):
        source.validate_notice_url(url)
    with pytest.raises(source.SourceError):
        await source.fetch_notice(url)
    assert calls == []


@pytest.mark.parametrize(
    "url",
    [
        NOTICE,
        SHEET.replace("jwc", "jsjxy"),
        SHEET.replace("https", "http"),
        SHEET + "&session=hidden",
        SHEET + "&owner=100",
        SHEET.replace("11673441", "-1"),
        SHEET.replace("download.jsp", "login.jsp"),
        SHEET + "#fragment",
    ],
)
async def test_download_rejects_bad_targets_before_request(serve, url):
    calls = serve({})
    with pytest.raises(source.SourceError):
        await source.download_sheet(url)
    assert calls == []


@pytest.mark.parametrize("payload", [b"PK\x03\x04sheet", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1xls"])
async def test_binary_handoff_to_parser(serve, payload):
    serve({SHEET: payload})
    assert await source.download_sheet(SHEET) == payload


async def test_archive_limit_does_not_raise_excel_limit(serve):
    payload = b"PK\x03\x04" + bytes(12 * 1024 * 1024)
    serve({SHEET: payload})
    with pytest.raises(source.SourceError, match="过大"):
        await source.download_sheet(SHEET)
    assert await source.download_sheet(SHEET, archive=True) == payload


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(200, content=b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1xls"),
        httpx.Response(200, content=b"PK\x03\x04", headers={"Content-Type": "text/html"}),
        httpx.Response(
            200, content=b"PK\x03\x04", headers={"Content-Length": str(50 * 1024 * 1024 + 1)}
        ),
    ],
)
async def test_archive_refuses_non_zip_html_and_oversize(serve, reply):
    serve({SHEET: reply})
    with pytest.raises(source.SourceError):
        await source.download_sheet(SHEET, archive=True)


@pytest.mark.parametrize(
    "value",
    [
        httpx.Response(302, headers={"location": "https://other.example/path"}),
        httpx.Response(483, text="private"),
        httpx.Response(200, text="<html>private</html>"),
        httpx.Response(200, headers={"Content-Type": "text/html"}, content=b"PK\x03\x04"),
        httpx.Response(200, headers={"Content-Length": "12582913"}, content=b"PK\x03\x04"),
        httpx.ConnectTimeout("private"),
    ],
)
async def test_restricted_or_unexpected_response_never_echoes_data(serve, value):
    calls = serve({SHEET: value})
    with pytest.raises(source.SourceError) as exc:
        await source.download_sheet(SHEET)
    assert calls == [SHEET] and "private" not in str(exc.value)


async def test_body_limit_without_content_length(serve):
    async def chunks():
        yield b"PK\x03\x04"
        for _ in range(12):
            yield bytes(1024 * 1024)

    serve({SHEET: httpx.Response(200, content=chunks())})
    with pytest.raises(source.SourceError, match="过大"):
        await source.download_sheet(SHEET)


async def test_no_unbounded_list_traversal(serve):
    calls = serve(
        {HOME: '<a href="tzgg.htm">通知公告</a>', LIST: '<a href="tzgg2.htm">学生通知</a>'}
    )
    with pytest.raises(source.SourceError):
        await source.fetch_notice()
    assert calls == [HOME, LIST]


def test_manual_title_matches_exactly_one_semester():
    assert source.notice_term(TITLE) == "2026-2"
    assert source.notice_term("关于2026—2027学年第一学期选课的通知") == "2026-1"
    assert source.notice_term("关于2026-2027-2课程选课的通知") == "2026-2"
    for title in (
        "关于选课的通知",
        TITLE.replace("选课", "研究生选课"),
        TITLE * 2,
        "关于2026-2027-20课程选课的通知",
        "关于2026-2028-1课程选课的通知",
    ):
        with pytest.raises(source.SourceError):
            source.notice_term(title)


async def test_stop_if_index_and_detail_disagree(serve):
    serve(
        {
            HOME: f'<a href="{NOTICE}">{TITLE}</a>',
            NOTICE: notice(title=TITLE.replace("第二", "第一")),
        }
    )
    with pytest.raises(source.SourceError, match="不一致"):
        await source.fetch_notice()
