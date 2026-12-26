"""选课通知的定时检查。多进程由数据库的同一行协调。"""

import asyncio
import logging
from contextlib import asynccontextmanager, suppress

from app.core.config import settings
from app.core.database import async_session_factory
from app.services.preselection import sync

logger = logging.getLogger(__name__)


async def _poll():
    while True:
        try:
            async with async_session_factory() as db:
                if await sync(db, scheduled=True) is not None:
                    await db.commit()
        except Exception as exc:
            # 不记录上游响应或带数据库参数的异常正文。
            logger.warning("选课通知检查失败 (%s)", type(exc).__name__)
        await asyncio.sleep(15 * 60)


@asynccontextmanager
async def preselection_worker():
    enabled = settings.preselection_sync_enabled
    if enabled is None:
        enabled = settings.is_production
    task = asyncio.create_task(_poll()) if enabled else None
    try:
        yield
    finally:
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
