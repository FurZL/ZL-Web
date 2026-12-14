"""幂等回填脚本：将 edu_grade_snapshots.grades 存量明文 JSONB 加密为 AES-256-GCM + AAD 信封。

用法：
    cd backend
    python scripts/encrypt_edu_grades.py
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from sqlalchemy import select

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.core.database import async_session_factory  # noqa: E402
from app.models.edu_grades import EduGradeSnapshot  # noqa: E402
from app.services.edu_grades import (  # noqa: E402
    encrypt_grade_rows,
    is_encrypted_grade_payload,
)


async def main() -> None:
    total = 0
    upgraded = 0
    async with async_session_factory() as db:
        rows = (await db.execute(select(EduGradeSnapshot))).scalars().all()
        for snap in rows:
            total += 1
            if is_encrypted_grade_payload(snap.grades):
                continue
            if not isinstance(snap.grades, list):
                raise RuntimeError(f"Unexpected grades format for user_id={snap.user_id}")
            snap.grades = encrypt_grade_rows(
                snap.grades,
                user_id=snap.user_id,
                school_binding=snap.school_binding,
            )
            upgraded += 1
        if upgraded:
            await db.commit()
    print(f"ENCRYPT_EDU_GRADES_DONE total={total} upgraded={upgraded}")


if __name__ == "__main__":
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    asyncio.run(main())
