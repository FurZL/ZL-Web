"""从学校公开静态页面同步本科选课通知。不接收校方账户、会话或任意文件地址。"""

import asyncio
import re
import unicodedata
from datetime import date
from urllib.parse import parse_qsl, urljoin, urlsplit

import httpx
from lxml import etree, html

from app.services.preselection_archive import MAX_ARCHIVE_BYTES
from app.services.preselection_sheet import MAX_SHEET_BYTES

_HOME = "https://jwc.zstu.edu.cn/"
_COLLEGE = "https://jsjxy.zstu.edu.cn/"
_PUBLIC_LIST = _COLLEGE + "rcpy1/bksjy.htm"
_NOTICE = re.compile(r"https://(?:jwc|jsjxy)\.zstu\.edu\.cn/info/[0-9]+/[0-9]+\.html?")
_LIST = re.compile(r"https://jwc\.zstu\.edu\.cn/(?:[\w-]+/)*(?:[\w-]+\.html?)?", re.ASCII)
_DOWNLOAD = _HOME + "system/_content/download.jsp"
_TERM = re.compile(
    r"(?<![0-9])(20[0-9]{2})[-—–~至/](20[0-9]{2})"
    r"(?:学年(?:度)?第?([一二12])学期|[-—–/]([12])(?![0-9])(?:学期)?)"
)
_COURSE_FILE = re.compile(
    r"[^/\\]{0,80}课[程表]信息表(?:[0-9]{1,2}\.[0-9]{1,2})?(?:\((?:暂定|更新|修订|最终|新版|第|版|[0-9])"
    r"[0-9年月日.版-]*\))?"
)
_DATE = re.compile(r"(20[0-9]{2})[年./-]([0-9]{1,2})[月./-]([0-9]{1,2})")
_ROUND = re.compile(
    r"^(?:[一二三四五六七八九十0-9]+[、.])?"
    r"(?:第(?:[一二三四五六七八九十]|[1-9]\d?)(?:轮|次|阶段)|预选|正选|补选|退选|退补选|选课时间)"
    r"(?![^:，。]{0,12}(?:结束后|开始前|完成后))"
)
_TIME = re.compile(
    r"[0-9]{1,2}月[0-9]{1,2}日|[0-9]{1,2}:[0-9]{2}|"
    r"第[一二三四五六0-9]+(?:[-—~至][一二三四五六0-9]+)?周|另行通知|时间待定"
)
_PAGE_BYTES = 2 * 1024 * 1024


class SourceError(ValueError):
    """可向用户展示的错误，不包含请求参数、响应内容或底层异常。"""


class _Restricted(SourceError):
    """教务处列表限制校外访问。"""


def validate_notice_url(url: str) -> str:
    if len(url) > 512 or not _NOTICE.fullmatch(url):
        raise SourceError("请使用教务处或计算机学院的 HTTPS 通知原文链接。")
    return url


def _validate_download(url: str) -> str:
    if len(url) > 512 or not re.fullmatch(re.escape(_DOWNLOAD) + r"\?[A-Za-z0-9.=&]+", url):
        raise SourceError("课程信息表链接不是教务处的公开下载地址。")
    pairs = parse_qsl(urlsplit(url).query, keep_blank_values=True)
    args = dict(pairs)
    if (
        len(pairs) != 3
        or args.get("urltype") != "news.DownloadAttachUrl"
        or not args.get("owner", "").isdigit()
        or not args.get("wbfileid", "").isdigit()
    ):
        raise SourceError("课程信息表下载参数不完整或不受支持。")
    return url


async def _read(url: str, limit: int) -> bytes:
    # 各跳独立请求，避免把首页的 Set-Cookie 转发给通知或附件。
    try:
        async with (
            asyncio.timeout(25),
            httpx.AsyncClient(
                trust_env=False,
                follow_redirects=False,
                timeout=httpx.Timeout(12, connect=6),
                headers={"Accept-Encoding": "identity"},
            ) as client,
            client.stream("GET", url) as response,
        ):
            if response.status_code in (401, 403, 483):
                raise _Restricted(
                    f"校方资源限制访问（HTTP {response.status_code}），请查看原文或由管理员补录。"
                )
            if response.status_code != 200:
                raise SourceError("校方资源未正常返回，请稍后重试。")
            if response.headers.get("content-encoding", "identity").lower() != "identity":
                raise SourceError("校方响应使用了不支持的压缩方式。")
            if (
                limit in (MAX_SHEET_BYTES, MAX_ARCHIVE_BYTES)
                and "html" in response.headers.get("content-type", "").lower()
            ):
                raise SourceError("教务处返回了网页，请核对原通知的附件。")
            size = response.headers.get("content-length")
            if size and (not size.isdigit() or len(size) > 12 or int(size) > limit):
                raise SourceError("校方文件过大，超出同步限制。")
            data = bytearray()
            async for chunk in response.aiter_bytes():
                if len(data) + len(chunk) > limit:
                    raise SourceError("校方文件过大，超出同步限制。")
                data.extend(chunk)
            return bytes(data)
    except (TimeoutError, httpx.TimeoutException) as exc:
        raise SourceError("访问教务处超时，请稍后重试。") from exc
    except (OSError, httpx.HTTPError, httpx.InvalidURL) as exc:
        raise SourceError("暂时无法连接教务处，请稍后重试。") from exc


async def download_sheet(url: str, *, archive: bool = False) -> bytes:
    data = await _read(_validate_download(url), MAX_ARCHIVE_BYTES if archive else MAX_SHEET_BYTES)
    if not data.startswith(b"PK\x03\x04"):
        if archive:
            raise SourceError("校方返回的内容不是 ZIP 选课附件。")
        if not data.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
            raise SourceError("校方返回的内容不是 Excel 课程信息表。")
    return data


async def _page(url: str):
    raw = await _read(url, _PAGE_BYTES)
    try:
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("gb18030")
        root = html.document_fromstring(text, parser=html.HTMLParser(no_network=True))
    except (ValueError, etree.LxmlError) as exc:
        raise SourceError("无法读取校方通知页面。") from exc
    for node in root.xpath("//script|//style|//noscript"):
        node.drop_tree()
    if root.xpath('//input[translate(@type,"PASSWORD","password")="password"]'):
        raise SourceError("校方页面需要登录，无法公开同步。")
    return root


def _compact(text: str) -> str:
    return "".join(unicodedata.normalize("NFKC", text).split())


def _term(text: str) -> str:
    terms = _TERM.findall(_compact(text))
    if len(terms) == 1:
        year, end, half, short = terms[0]
        if int(end) == int(year) + 1:
            return year + ("-1" if (half or short) in ("1", "一") else "-2")
    return ""


def _is_notice(title: str) -> bool:
    text = _compact(title)
    return bool(
        len(text) <= 180
        and _term(text)
        and "选课" in text
        and "通知" in text
        and not re.search("研究生|博士|硕士|重修|选课结果|操作手册|选课名单|选课记录表", text)
    )


def notice_term(title: str) -> str:
    if not _is_notice(title):
        raise SourceError("请核对本科选课通知标题，需写明完整学年和第一或第二学期。")
    return _term(title)


def _date(text: str) -> str:
    match = _DATE.search(_compact(text))
    if match:
        try:
            return date(*map(int, match.groups())).isoformat()
        except ValueError:
            pass
    return ""


def _links(root, url):
    for anchor in root.xpath("//a[@href]"):
        try:
            target = urljoin(url, anchor.get("href").strip())
        except ValueError:
            continue
        labels = [anchor.get("title", "").strip(), anchor.text_content().strip()]
        yield anchor, target, labels


async def _latest(url: str) -> tuple[str, str, str]:
    if len(url) > 512:
        raise SourceError("通知地址过长，请核对原文。")
    if _NOTICE.fullmatch(url):
        return url, "", ""
    college = url == _PUBLIC_LIST
    if not college and not _LIST.fullmatch(url):
        raise SourceError("通知列表仅支持教务处的 HTTPS 静态页面。")
    today = date.today()
    academic_year = today.year if today.month >= 9 else today.year - 1
    for depth in range(2):
        root = await _page(url)
        candidates = {}
        listing = ""
        for anchor, target, labels in _links(root, url):
            if _NOTICE.fullmatch(target) and target.startswith(_COLLEGE if college else _HOME):
                title = next((label for label in labels if _is_notice(label)), "")
                if title:
                    # 学院列表可能连续多年只保留一条旧的转发，不当作本期通知。
                    if college and int(_term(title)[:4]) < academic_year:
                        continue
                    parent = anchor.getparent()
                    row = parent.text_content() if parent is not None else ""
                    published = _date(row) if len(row) < 250 else ""
                    candidates[target] = max(
                        candidates.get(target, ("", "")), (published, _term(title))
                    )
            elif _LIST.fullmatch(target) and target != url and not listing:
                if any(
                    _compact(label) in ("通知公告", "教务通知", "学生通知", "选课通知")
                    or (_compact(label) == "更多" and "tz" in target)
                    for label in labels
                ):
                    listing = target
        if candidates:
            latest = max(candidates.values())
            matches = [link for link, info in candidates.items() if info == latest]
            if len(matches) != 1:
                raise SourceError("存在多条同期选课通知，请指定原文链接。")
            return matches[0], latest[0], latest[1]
        if college or depth or not listing:
            break
        url = listing
    raise SourceError("未找到标明学年和学期的本科选课通知，请指定原文链接。")


def _rounds(root) -> list[str]:
    rounds = []
    previous = ""
    for br in root.xpath("//br"):
        br.tail = "\n" + (br.tail or "")
    for node in root.xpath("//p[not(ancestor::tr)]|//tr|//li[not(p)]|//div[not(div|p|table|ul)]"):
        # 校方编辑器会把一个日期拆成多个 span，仅表格列之间需要添加空格。
        cells = node.xpath("./td|./th") if node.tag == "tr" else []
        text = (
            " ".join(cell.text_content().strip() for cell in cells)
            if cells
            else node.text_content()
        )
        for line in re.split(r"[\n。；;]+", text):
            line = " ".join(line.split())
            if not line:
                continue
            if _ROUND.match(_compact(line)):
                previous = ""
            elif previous:
                line = previous + " " + line
            else:
                continue
            previous = ""
            if len(line) <= 180 and (_TIME.search(_compact(line)) or _date(line)):
                if line not in rounds:
                    rounds.append(line)
                    if len(rounds) == 12:
                        return rounds
            elif len(line) <= 24:
                previous = line
    return rounds


def _sheet(root, url: str, term: str) -> tuple[str, str]:
    sheets = {}
    archives = {}
    for _, target, labels in _links(root, url):
        for label in labels:
            stem, _, ext = _compact(label).lower().rpartition(".")
            if ext not in ("xls", "xlsx", "zip"):
                continue
            name = _TERM.sub("", stem).removesuffix("()").strip("_-")
            if re.search("校际|体育|跨校|重修|选课记录|学生名单|板块课", name):
                continue
            if not _COURSE_FILE.fullmatch(name) and not (
                ext == "zip" and name in ("附件", "选课附件")
            ):
                continue
            options = archives if ext == "zip" else sheets
            options[target] = label
            break
    candidates = sheets or archives
    if not candidates:
        return "", ""
    if len(candidates) > 1:
        raise SourceError("通知中有多份候选课程信息表或附件，请由管理员核实并补传。")
    link, label = next(iter(candidates.items()))
    name = _compact(label)
    if re.search(r"学年|20[0-9]{2}[-—–~至/]20[0-9]{2}", name) and _term(name) != term:
        raise SourceError("课程信息表与通知的学期不一致，请核对原文。")
    return label, _validate_download(link)


async def fetch_notice(index_url: str = _HOME) -> dict:
    try:
        url, published, listed_term = await _latest(index_url)
    except _Restricted:
        if index_url != _HOME:
            raise
        try:
            url, published, listed_term = await _latest(_PUBLIC_LIST)
        except SourceError as exc:
            raise SourceError(
                "教务处限制访问，学院公开栏目暂无可核实的本学年通知，请由管理员补录。"
            ) from exc
    root = await _page(validate_notice_url(url))
    headings = root.xpath("//h1|//h2|//h3|//*[@class='title']") + root.xpath("//title")
    title = next(
        (node.text_content().strip() for node in headings if _is_notice(node.text_content())), ""
    )
    term = notice_term(title)
    if listed_term and term != listed_term:
        raise SourceError("校方通知列表和原文的学期不一致，请核对原文。")
    meta = re.search(
        r"(?:发布日期|发布时间|发文日期|日期)[:：]?\s*([0-9年月日./-]+)",
        _compact(root.text_content())[:1200],
    )
    attachment, link = _sheet(root, url, term)
    return {
        "term": term,
        "title": title,
        "url": url,
        "published_on": (_date(meta[1]) if meta else "") or published,
        "rounds": _rounds(root),
        "attachment": attachment,
        "attachment_url": link,
    }
