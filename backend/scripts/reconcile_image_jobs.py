"""Find or enqueue unfinished images missing durable jobs during worker cutover."""

from __future__ import annotations

import argparse
import asyncio
import sys

sys.path.insert(0, ".")

from sqlalchemy import text

from app.core.database import async_session_factory, engine

_CANDIDATES = """
    SELECT 'gallery' AS kind, i.id AS image_id
    FROM images i JOIN stored_objects s ON s.id = i.stored_object_id
    WHERE s.processing_status IN ('pending', 'processing')
      AND s.visibility = 'public' AND s.deleted_at IS NULL
    UNION ALL
    SELECT 'profile' AS kind, i.id AS image_id
    FROM profile_images i JOIN stored_objects s ON s.id = i.stored_object_id
    WHERE s.processing_status IN ('pending', 'processing')
      AND s.visibility = 'private' AND s.deleted_at IS NULL
"""


async def reconcile(db, *, apply: bool) -> int:
    if apply:
        result = await db.execute(text(f"""
            INSERT INTO image_processing_jobs (id, kind, image_id, status, attempts)
            SELECT gen_random_uuid(), c.kind, c.image_id, 'pending', 0
            FROM ({_CANDIDATES}) c
            ON CONFLICT (kind, image_id) DO NOTHING
        """))
        return result.rowcount
    result = await db.execute(text(f"""
        SELECT count(*) FROM ({_CANDIDATES}) c
        WHERE NOT EXISTS (
            SELECT 1 FROM image_processing_jobs j
            WHERE j.kind = c.kind AND j.image_id = c.image_id
        )
    """))
    return result.scalar_one()


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Insert missing jobs")
    parser.add_argument(
        "--old-workers-stopped", action="store_true", help="Confirm old workers have fully stopped"
    )
    args = parser.parse_args()
    if args.apply and not args.old_workers_stopped:
        parser.error("--apply requires --old-workers-stopped")
    try:
        async with async_session_factory() as db:
            count = await reconcile(db, apply=args.apply)
            if args.apply:
                await db.commit()
            print(f"{'Inserted' if args.apply else 'Missing'} image jobs: {count}")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
