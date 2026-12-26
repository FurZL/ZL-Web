"""只读试跑选课来源和附件解析，不启动定时器、不写数据库、不保留下载文件。"""

import argparse
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import settings  # noqa: E402
from app.services.preselection import fetch_catalog  # noqa: E402
from app.services.preselection_source import SourceError  # noqa: E402


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--url",
        default=settings.preselection_index_url,
        help="限定的学校公开列表或原文 URL，禁止粘贴个人登录链接",
    )
    args = parser.parse_args()
    try:
        async with asyncio.timeout(75):
            result = await fetch_catalog(args.url)
    except SourceError as exc:
        print(f"通知不可用 · {exc}")
        return 2
    except TimeoutError:
        print("检查超时，请核对服务器网络。")
        return 2
    info = result.notice
    print(f"{info['term']} · {info['title']} · {len(info['rounds'])} 条时间说明")
    print(f"通知原文  {info['url']}")
    if info["attachment_url"]:
        print(f"附件  {info['attachment']}  {info['attachment_url']}")
    if info["sheet_name"]:
        print(f"课程表  {info['sheet_name']} · {len(result.courses)} 个教学班")
    for note in info["warnings"]:
        print(f"提示  {note}")
    return 0 if result.courses else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
