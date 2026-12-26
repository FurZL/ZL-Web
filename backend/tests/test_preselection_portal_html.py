"""合成教务首页和可见正文，不访问浏览器或校方网络。"""

from datetime import date
from urllib.parse import quote

import pytest

from app.services import preselection_portal_html as portal
from app.services.preselection_source import SourceError

PATH = "/jwglxt/xtgl/xwck_ckXw.html?xwbh=" + "AB12" * 8 + "&doType=save"
URL = portal.ORIGIN + PATH
TITLE = "关于2026-2027学年第二学期选课及选教材安排的通知"
STAMP = "发布人：示例发布人 发布时间：2026-12-25 14:57:09 浏览人数：99"
HEADINGS = [TITLE, STAMP]
TOKEN = "ab34" * 64
FILE = "../ftp/" + TOKEN + "?filename=" + quote("附件.zip")


@pytest.fixture(autouse=True)
def fixed_day(monkeypatch):
    class FixedDay(date):
        @classmethod
        def today(cls):
            return cls(2027, 1, 3)

    monkeypatch.setattr(portal, "date", FixedDay)


def listing(title=TITLE, href=PATH, day="2026-12-25"):
    short = title.removesuffix("的通知") + "..."
    return {"href": href, "title": short, "text": "【置顶】 【通知】 " + short + "\n" + day}


def detail(links, headings=HEADINGS, paragraphs=()):
    return portal.parse_detail(URL, headings, list(paragraphs), links)


def test_pinned_and_more_recent_results_do_not_displace_notice():
    other = PATH.replace("AB12", "CD34")
    entries = [
        listing("关于2025-2026学年第二学期选课安排的通知", other, "2026-12-31"),
        listing("关于2026-2027学年第二学期第一轮选课处理结果的通知", other, "2026-12-29"),
        listing("关于2026-2027学年第二学期第一轮选课处理...", other, "2026-12-29"),
        listing("关于2026-2027学年第二学期重修选课安排的通知", other, "2026-12-30"),
        listing(TITLE, other, "2026-12-20"),
        listing(),
        listing(href=URL),
    ]
    assert portal.latest_notice(entries) == (URL, "2026-2", "2026-12-25")
    later = listing("关于2026-2027学年第二学期第二轮选课的通知", other, "2027-01-02")
    assert portal.latest_notice([*entries, later]) == (
        portal.ORIGIN + other,
        "2026-2",
        "2027-01-02",
    )


def test_latest_semester_beats_newer_old_term_and_truncated_non_notices():
    other = PATH.replace("AB12", "CD34")
    entries = [
        listing("关于2026-2027学年第一学期开学初选课的通知", other, "2026-12-30"),
        listing("关于2026-2027学年第二学期第一轮选课处理结...", other, "2026-12-29"),
        listing("关于2026-2027学年第二学期2025级选课名...", other, "2026-12-31"),
        listing("关于2026-2027学年第二学期各年级选课名单的通知", other, "2027-01-01"),
        listing(day="2026 -\n 12\t- 25"),
    ]
    assert portal.latest_notice(entries) == (URL, "2026-2", "2026-12-25")
    assert portal.latest_notice(entries[:1]) == (portal.ORIGIN + other, "2026-1", "2026-12-30")
    with pytest.raises(SourceError):
        portal.latest_notice(entries[1:4])


@pytest.mark.parametrize(
    "title", ["关于2026-2027学年第二学期选课及选教材安排...", "第二轮选课安排2026-2027-2"]
)
def test_visible_label_is_separated_before_term_matching(title):
    row = {"href": PATH, "text": "【通知】" + title + "2026-12-25", "title": ""}
    assert portal.latest_notice([row]) == (URL, "2026-2", "2026-12-25")


@pytest.mark.parametrize(
    "href",
    [
        URL + "&doType=save",
        URL + "&xwbh=private",
        URL + "#private",
        URL.replace("https:", "http:"),
        URL.replace("edu.cn", "edu.cn.other.test"),
        PATH.replace("AB12", "ab12"),
        PATH.replace("AB12", "123"),
        PATH.replace("/xtgl/", "/xtgl/../xtgl/"),
        PATH.replace("save", "delete"),
        PATH,
    ],
)
def test_only_exact_detail_paths(href):
    if href != PATH:
        with pytest.raises(SourceError):
            portal.latest_notice([listing(href=href)])
    with pytest.raises(SourceError) as failure:
        portal.parse_detail(href, HEADINGS, [], [])
    assert "private" not in str(failure.value) and "AB12" not in str(failure.value)


@pytest.mark.parametrize(
    "entries",
    [
        [listing(day="2026-02-30")],
        [listing(day="2024-12-25")],
        [listing(day="")],
        [listing(), listing(href=PATH.replace("AB12", "CD34"))],
        [listing("关于选课安排的通知")],
        [{**listing(), "title": TITLE.replace("第二", "第一")}],
        [{**listing(), "title": "关于2026-2027学年第一学期选课及选..."}],
    ],
)
def test_no_guessing_missing_or_conflicting_list_data(entries):
    with pytest.raises(SourceError):
        portal.latest_notice(entries)


@pytest.mark.parametrize("prefix", ["../ftp/", "/jwglxt/ftp/", portal.ORIGIN + "/jwglxt/ftp/"])
def test_three_rounds_and_private_download_separate_from_notice(prefix):
    lines = [
        "1.第一轮选课： 2026年12月28日（周一）13:00—2027年1月4日（周一）13:00",
        "2.第二轮选课及选教材： 2027年1月12日（周二）12:30—2027年1月15日（周五）16:00",
        "3.第三轮选课：下学期开学第1-2周（具体时间将另行通知）",
    ]
    link = {"href": FILE.replace("../ftp/", prefix), "text": "附件.zip"}
    meta, actual = detail([link, link], paragraphs=[line + "；" for line in lines] + ["其他正文"])
    assert meta == {
        "title": TITLE,
        "term": "2026-2",
        "url": "",
        "published_on": "2026-12-25",
        "rounds": lines,
        "attachment": "附件.zip",
        "attachment_url": "",
    }
    assert actual == FILE.replace("../ftp/", portal.ORIGIN + "/jwglxt/ftp/")


@pytest.mark.parametrize(
    "headings",
    [
        [TITLE],
        [TITLE.replace("选教材安排", "处理结果"), STAMP],
        [TITLE, STAMP.replace("12-25", "12-99")],
        [TITLE, TITLE.replace("第二", "第一"), STAMP],
        [TITLE, STAMP, STAMP.replace("12-25", "12-26")],
    ],
)
def test_detail_requires_one_confirmed_title_and_date(headings):
    with pytest.raises(SourceError) as failure:
        detail([], headings=headings)
    assert "示例发布人" not in str(failure.value)


def test_private_page_text_is_not_promoted_with_rounds_or_title():
    lines = ["第一轮选课：12月25日，点击" + URL, "第二轮选课：12月28日"]
    meta, _ = detail([], paragraphs=lines)
    assert meta["rounds"] == [lines[1]]
    with pytest.raises(SourceError):
        detail([], headings=[TITLE + " " + STAMP])


@pytest.mark.parametrize(
    "bad",
    [
        FILE + "&filename=private",
        FILE + "&session=private",
        FILE + "#private",
        FILE.replace("../ftp/", "https://other.test/jwglxt/ftp/"),
        FILE.replace("../ftp/", portal.ORIGIN + "/jwglxt/xtgl/../ftp/"),
        FILE.replace("../ftp/", "../ftp/../"),
        FILE.replace(TOKEN, TOKEN[:-1]),
        FILE.replace(TOKEN, "z" * 256),
        FILE.replace("filename=", "filename=%2F"),
        FILE.replace("filename=", "file="),
        FILE.replace(quote("附件"), "private"),
    ],
)
def test_untrusted_download_never_returned_or_echoed(bad):
    with pytest.raises(SourceError) as failure:
        detail([{"text": "附件.zip", "href": bad}])
    assert "private" not in str(failure.value) and TOKEN not in str(failure.value)


def test_no_arbitrary_zips_or_ambiguous_downloads():
    unrelated = ["操作手册.zip", "校际选课附件.zip", "选课记录表.xlsx", "任意课程信息表.zip"]
    links = [
        {"text": name, "href": FILE.replace(quote("附件.zip"), quote(name))} for name in unrelated
    ]
    meta, url = detail(links)
    assert meta["attachment"] == url == ""
    first = {"text": "附件.zip", "href": FILE}
    with pytest.raises(SourceError):
        detail([first, {**first, "href": FILE.replace(TOKEN, "0" * 256)}])


def test_excel_filename_and_term_are_verified():
    name = "2026-2027-2课程信息表.xlsx"
    link = {"text": name, "href": FILE.replace(quote("附件.zip"), quote(name))}
    assert detail([link])[0]["attachment"] == name
    wrong = {key: value.replace("2027-2", "2027-1") for key, value in link.items()}
    with pytest.raises(SourceError, match="学期"):
        detail([wrong])
