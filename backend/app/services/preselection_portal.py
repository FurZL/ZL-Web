"""读取校方授权的专用浏览器，只有通知摘要和教学班会进入目录。"""

import asyncio
from base64 import b64decode

from app.services import preselection_portal_html as portal
from app.services.preselection import Draft, prepare
from app.services.preselection_archive import MAX_ARCHIVE_BYTES
from app.services.preselection_sheet import MAX_SHEET_BYTES, SheetError
from app.services.preselection_source import SourceError

_LOGIN = "无法确认教务授权，已停止检查。请管理员在专用浏览器核对登录和访问权限。"
_NEWS = 'a[href*="/jwglxt/xtgl/xwck_ckXw.html?"]'
_LINKS = """nodes => nodes.filter(a => a.getClientRects().length).slice(0, 500).map(a => ({
    href: a.getAttribute("href"), title: a.title, text: a.innerText
}))"""

# 原文用 target=_blank，下载可能落到新标签。只取经过来源校验的同源附件，
# 禁止跳转和浏览器缓存，按流限制解压后的响应大小，不导出 Cookie 或页面正文。
_FILE = """async ({url, limit}) => {
    if (new URL(url).origin !== location.origin) return null;
    const response = await fetch(url, {mode: "same-origin", credentials: "same-origin",
        redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(25000)});
    if (response.type === "opaqueredirect" || response.status === 401 ||
        response.status === 403) return "login";
    if (response.status !== 200 || !response.body) return null;
    if (/html/i.test(response.headers.get("content-type") || "")) return "login";
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    try {
        if (Number(response.headers.get("content-length")) > limit) return "large";
        for (;;) {
            const {value, done} = await reader.read();
            if (done) break;
            size += value.length;
            if (size > limit) return "large";
            parts.push(value);
        }
        const file = new FileReader();
        return await new Promise((resolve, reject) => {
            file.onerror = () => reject(new Error("attachment"));
            file.onload = () => resolve(file.result.split(",")[1]);
            file.readAsDataURL(new Blob(parts));
        });
    } finally {
        await reader.cancel();
    }
}"""


class LoginRequired(SourceError):
    """必须由管理员重新认证，停止轮询。"""


async def _visit(page, url: str, selector: str):
    response = await page.goto(url, wait_until="domcontentloaded", timeout=15_000)
    if (
        page.url.split("?")[0] != url.split("?")[0]
        or (response and response.status in (401, 403))
        or await page.locator('input[type="password"]:visible').count()
    ):
        raise LoginRequired(_LOGIN)
    if not response or response.status != 200:
        raise SourceError("教务页面未正常返回，保留原目录。")
    if url != portal.HOME and page.url != url:
        raise SourceError("教务通知地址已变化，请核对来源。")
    await page.locator(selector).first.wait_for(state="visible", timeout=10_000)


async def _collect(page) -> Draft:
    await _visit(page, portal.HOME, _NEWS)
    links = await page.locator(_NEWS).evaluate_all(_LINKS)
    url, term, published = portal.latest_notice(links)
    await _visit(page, url, "h5")
    headings = await page.locator("h3:visible, h5:visible").all_inner_texts()
    paragraphs = await page.locator("p:visible, tr:visible, li:visible").all_inner_texts()
    links = await page.locator("a[href]").evaluate_all(_LINKS)
    meta, download = portal.parse_detail(url, headings, paragraphs, links)
    if term != meta["term"] or published != meta["published_on"]:
        raise SourceError("教务首页与通知详情的学期或日期不一致，保留原目录。")
    if not download:
        return prepare(meta, None, "本轮教务通知未找到课程信息表，请核对原文。")
    limit = MAX_ARCHIVE_BYTES if meta["attachment"].lower().endswith(".zip") else MAX_SHEET_BYTES
    encoded = await page.evaluate(_FILE, {"url": download, "limit": limit})
    if encoded == "login":
        raise LoginRequired(_LOGIN)
    if encoded == "large":
        raise SourceError("教务附件超出大小限制，保留原目录。")
    if not encoded:
        raise SourceError("教务附件下载失败，请核对授权及原通知。")
    data = b64decode(encoded, validate=True)
    if len(data) > limit:
        raise SourceError("教务附件超出大小限制，保留原目录。")
    return await asyncio.to_thread(prepare, meta, data)


async def collect(page) -> Draft:
    """浏览器错误可能带有本次下载链接，不能写进检查记录或日志。"""
    try:
        return await _collect(page)
    except SourceError:
        raise
    except SheetError as exc:
        raise SourceError(str(exc)) from None
    except Exception:
        raise SourceError("教务页面或附件暂时无法读取，请检查专用浏览器和登录状态。") from None
