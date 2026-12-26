"""在服务器专用浏览器内检查通知。默认只读，--once 或 --watch 才会更新小站目录。"""

import argparse
import asyncio
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import async_session_factory, engine  # noqa: E402
from app.services.preselection import Conflict, sync  # noqa: E402
from app.services.preselection_portal import LoginRequired, collect  # noqa: E402
from app.services.preselection_portal_html import HOME  # noqa: E402
from app.services.preselection_source import SourceError  # noqa: E402


def private_profile(folder: Path) -> Path:
    """不接管已有浏览器目录，也不在仓库里保存认证现场。"""
    repo = Path(__file__).resolve().parents[2]
    if not folder.is_absolute() or folder.is_symlink() or folder.resolve().is_relative_to(repo):
        raise SourceError("请使用代码仓库外的独立绝对路径。")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = folder.stat()
    if os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise SourceError("浏览器目录须由运行用户独占，权限设为 0700。")
    mark = folder / ".zl-preselection"
    if not any(folder.iterdir()):
        mark.touch(mode=0o600, exist_ok=False)
    if not mark.is_file() or mark.is_symlink():
        raise SourceError("请为教务同步新建空目录，禁止使用日常浏览器目录。")
    return folder


async def run(page, *, once: bool, watch: bool) -> int:
    if not (once or watch):
        async with asyncio.timeout(75):
            draft = await collect(page)
        print(
            f"{draft.notice['term']} · {len(draft.notice['rounds'])} 轮 · "
            f"{len(draft.courses)} 个教学班 · 未发布"
        )
        for warning in draft.notice["warnings"]:
            print(warning)
        return 0 if draft.courses else 1

    expired = False

    async def fetch():
        nonlocal expired
        try:
            return await collect(page)
        except LoginRequired:
            expired = True
            raise

    while True:
        async with async_session_factory() as db:
            result = await sync(db, scheduled=watch, collect=fetch)
            await db.commit()
        if result:
            print(result["note"], flush=True)
        if expired:
            return 3
        if not watch:
            return 0 if result and result["notice"] else 2
        # sync 内的数据库锁和上次检查时间保证多进程每 6 小时至多检查一次。
        await asyncio.sleep(15 * 60)


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", required=True, type=Path, help="本机专用浏览器目录")
    parser.add_argument("--login", action="store_true", help="打开窗口供管理员本人登录")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--once", action="store_true", help="立即检查并发布一次")
    modes.add_argument("--watch", action="store_true", help="保留浏览器并定时同步")
    args = parser.parse_args()
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        print("请安装后端 webvpn 可选依赖及 Chromium。")
        return 2
    if os.name == "posix" and os.getuid() == 0:
        print("请使用独立的非 root 账户运行专用浏览器。")
        return 2
    folder = private_profile(args.profile)
    async with async_playwright() as browser:
        context = await browser.chromium.launch_persistent_context(
            folder,
            headless=not args.login,
            chromium_sandbox=True,
            accept_downloads=False,
            service_workers="block",
        )
        try:
            page = await context.new_page()
            if args.login:
                await page.goto(HOME, wait_until="domcontentloaded", timeout=30_000)
                await asyncio.to_thread(
                    input, "请在校方窗口本人登录，确认可见选课通知后回到这里按回车。"
                )
            return await run(page, once=args.once, watch=args.watch)
        finally:
            await context.close()
            await engine.dispose()


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except (SourceError, Conflict) as exc:
        print(str(exc))
        sys.exit(3 if isinstance(exc, LoginRequired) else 2)
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception as exc:
        print(f"同步未完成（{type(exc).__name__}），请检查运行环境和授权。")
        sys.exit(2)
