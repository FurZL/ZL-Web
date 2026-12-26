"""从教务系统可见文字中提取选课通知。详情和下载地址只供当前浏览器会话使用。"""

import re
from datetime import date
from urllib.parse import unquote

from lxml import html

from app.services import preselection_archive as archive
from app.services import preselection_source as source
from app.services.preselection_source import SourceError

ORIGIN = "https://jwglxt-443.webvpn.zstu.edu.cn"
HOME = ORIGIN + "/jwglxt/xtgl/index_initMenu.html?jsdm=xs"
_DETAIL = re.compile(r"/jwglxt/xtgl/xwck_ckXw\.html\?xwbh=[0-9A-F]{32}&doType=save")
_DOWNLOAD = re.compile(
    rf"(?:\.\./ftp/|(?:{re.escape(ORIGIN)})?/jwglxt/ftp/)"
    r"([0-9a-fA-F]{256})\?filename=((?:[a-zA-Z0-9_.()-]|%[0-9a-fA-F]{2}){1,540})"
)
_OTHER = re.compile(
    r"结果|选课处理|选课名|年级|[0-9]级|重修|研究生|博士|硕士|名单|记录表|操作手册|校际|跨校|体育|公示"
)
_SELECTION = re.compile(
    r"选课(?:及选教材)?(?:安排|工作安排|时间|的?通知|\.{2,}|$)|(?:第[一二三四五六1-6]+轮|开学初)选课"
)
_PRIVATE = re.compile(r"发布人|发布时间|浏览人数|https?://|/jwglxt/|xwbh=|webvpn\.", re.I)
_DATE = r"(20[0-9]{2}\s*-\s*[0-9]{1,2}\s*-\s*[0-9]{1,2})(?![0-9])"


def _term(*labels: str) -> str:
    # 标题和可见文本可能截断在不同位置。任一能确认是安排即可，但两处的学期必须一致。
    texts = [source._compact(label) for label in labels]
    if any(_OTHER.search(text) for text in texts) or not any(
        _SELECTION.search(text) for text in texts
    ):
        return ""
    terms = {term for text in texts if (term := source._term(text))}
    return terms.pop() if len(terms) == 1 else ""


def latest_notice(links: list[dict[str, str]]) -> tuple[str, str, str]:
    """先选最新学期，同期按实际发布日期选择。标题可能截断，日期可能紧贴标题。"""
    today = date.today()
    year = today.year if today.month >= 9 else today.year - 1
    candidates = set()
    for link in links:
        path = link.get("href", "").removeprefix(ORIGIN)
        if not _DETAIL.fullmatch(path):
            continue
        text, title = link.get("text", "").strip(), link.get("title", "")
        stamp = re.search(_DATE + r"$", text)
        if not stamp:
            continue
        term = _term(title, text[: stamp.start()])
        published = source._date(stamp[1])
        if term and int(term[:4]) >= year and published[:4] >= term[:4]:
            candidates.add((term, published, ORIGIN + path))
    if not candidates:
        raise SourceError("教务首页没有可核实的近期本科选课通知。")
    term, published, url = max(candidates)
    if sum(row[:2] == (term, published) for row in candidates) > 1:
        raise SourceError("教务首页有多条同日同学期的选课通知，请人工核对。")
    return url, term, published


def _attachment(links: list[dict[str, str]], term: str) -> tuple[str, str]:
    candidates = set()
    for link in links:
        name = link.get("text", "").strip() or link.get("title", "").strip()
        stem, _, ext = name.rpartition(".")
        if ext.lower() not in ("zip", "xls", "xlsx") or len(name) > 180:
            continue
        if re.search(r"[/\\:%?#&\x00-\x1f]", name):
            continue
        clean = archive._compact(stem).replace("课表信息表", "课程信息表")
        label = archive._TERM.sub("", clean)
        if not archive._MAIN.fullmatch(label) and not (
            ext.lower() == "zip" and label in ("附件", "选课附件")
        ):
            continue
        if re.search(r"学年|20[0-9]{2}[-~至]20[0-9]{2}", clean) and source._term(clean) != term:
            raise SourceError("教务附件与选课通知的学期不一致。")
        match = _DOWNLOAD.fullmatch(link.get("href", ""))
        if not match or unquote(match[2]) != name:
            raise SourceError("教务附件的下载地址或文件名不符，请人工核对。")
        candidates.add((name, ORIGIN + "/jwglxt/ftp/" + match[1] + "?filename=" + match[2]))
    if len(candidates) > 1:
        raise SourceError("教务通知有多份候选附件，请人工核对。")
    return next(iter(candidates), ("", ""))


def parse_detail(
    url: str, headings: list[str], paragraphs: list[str], links: list[dict[str, str]]
) -> tuple[dict, str]:
    """不把校内链接、发布人或其余正文带到公开通知中。"""
    if not url.startswith(ORIGIN) or not _DETAIL.fullmatch(url[len(ORIGIN) :]):
        raise SourceError("请核对教务通知详情地址。")
    titles = {
        text.strip()
        for text in headings
        if not _PRIVATE.search(text) and _term(text) and source._is_notice(text)
    }
    dates = {
        source._date(match[1])
        for text in headings
        if (match := re.search(r"发布时间\s*[:：]\s*" + _DATE, text))
    }
    if len(titles) != 1 or len(dates) != 1 or "" in dates:
        raise SourceError("无法核实教务选课通知标题或发布日期。")
    title = titles.pop()
    term = source.notice_term(title)
    name, download_url = _attachment(links, term)
    root = html.Element("div")
    for line in paragraphs:
        paragraph = html.Element("p")
        try:
            paragraph.text = line
        except ValueError:
            raise SourceError("无法读取教务通知正文。") from None
        root.append(paragraph)
    return {
        "title": title,
        "term": term,
        "url": "",
        "published_on": dates.pop(),
        "rounds": [line for line in source._rounds(root) if not _PRIVATE.search(line)],
        "attachment": name,
        "attachment_url": "",
    }, download_url
