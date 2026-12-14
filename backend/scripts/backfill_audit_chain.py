"""幂等回填存量审计日志的 SHA3-256 哈希链并即时验证全链完整性。

用法：
    PYTHONPATH=. python scripts/backfill_audit_chain.py
"""

from __future__ import annotations

import asyncio

from sqlalchemy import func, select

from app.core.database import async_session_factory
from app.models.audit import AuditLog
from app.services.audit_chain import (
    GENESIS_HASH,
    compute_audit_entry_hash,
    verify_audit_chain,
)


async def run() -> None:
    async with async_session_factory() as db:
        bind = db.sync_session.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            await db.execute(
                select(func.pg_advisory_xact_lock(func.hashtext("furry_zjut_audit_hash_chain")))
            )

        last = (
            await db.execute(
                select(AuditLog.chain_seq, AuditLog.entry_hash)
                .where(AuditLog.chain_seq.is_not(None))
                .order_by(AuditLog.chain_seq.desc())
                .limit(1)
            )
        ).first()
        next_seq = int(last[0]) + 1 if last else 1
        prev_hash = str(last[1]) if last and last[1] else GENESIS_HASH

        unchained = (
            await db.scalars(
                select(AuditLog)
                .where(AuditLog.chain_seq.is_(None))
                .order_by(AuditLog.created_at.asc(), AuditLog.id.asc())
            )
        ).all()

        for row in unchained:
            row.chain_seq = next_seq
            row.prev_hash = prev_hash
            row.entry_hash = compute_audit_entry_hash(
                row,
                chain_seq=next_seq,
                prev_hash=prev_hash,
            )
            prev_hash = row.entry_hash
            next_seq += 1

        if unchained:
            await db.commit()

        result = await verify_audit_chain(db)
        print(
            f"BACKFILL_AUDIT_CHAIN_DONE chained_new={len(unchained)} "
            f"valid={result['valid']} total={result['total_records']} "
            f"head_seq={result['head_seq']}"
        )
        if not result["valid"]:
            raise RuntimeError(f"Audit chain verification failed: {result}")


if __name__ == "__main__":
    asyncio.run(run())
