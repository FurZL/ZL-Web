"""审计日志 SHA3-256 防篡改哈希链：串行封签与全链完整性验证。"""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.core.security import constant_time_equal
from app.models.audit import AuditLog

GENESIS_HASH = "0" * 64
_ADVISORY_LOCK_KEY = "furry_zjut_audit_hash_chain"
_TIP_KEY = "_audit_chain_tip"


def _canonical_created_at(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    else:
        dt = dt.astimezone(UTC)
    return dt.isoformat(timespec="microseconds")


def compute_audit_entry_hash(
    row: AuditLog,
    *,
    chain_seq: int,
    prev_hash: str,
) -> str:
    """计算审计记录规范化载荷的 SHA3-256 哈希摘要。"""
    payload = {
        "v": 1,
        "chain_seq": chain_seq,
        "prev_hash": prev_hash,
        "id": str(row.id),
        "actor_user_id": str(row.actor_user_id) if row.actor_user_id else None,
        "action": row.action,
        "target_type": row.target_type,
        "target_id": row.target_id,
        "request_id": row.request_id,
        "ip_masked": row.ip_masked,
        "metadata_json": row.metadata_json or {},
        "created_at": _canonical_created_at(row.created_at),
    }
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha3_256(canonical.encode()).hexdigest()


def _ensure_identity_fields(row: AuditLog) -> None:
    if row.id is None:
        row.id = uuid.uuid4()
    if row.created_at is None:
        row.created_at = datetime.now(UTC)
    elif row.created_at.tzinfo is None:
        row.created_at = row.created_at.replace(tzinfo=UTC)


def seal_audit_log_sync(session: Session, row: AuditLog) -> AuditLog:
    """在同步 SQLAlchemy Session 事务内为新审计行分配序号并计算 SHA3-256 链哈希。"""
    _ensure_identity_fields(row)

    tip = session.info.get(_TIP_KEY)
    if tip is None:
        bind = session.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            session.execute(
                select(func.pg_advisory_xact_lock(func.hashtext(_ADVISORY_LOCK_KEY)))
            )
        last = session.execute(
            select(AuditLog.chain_seq, AuditLog.entry_hash)
            .where(AuditLog.chain_seq.is_not(None))
            .order_by(AuditLog.chain_seq.desc())
            .limit(1)
        ).first()
        next_seq = int(last[0]) + 1 if last else 1
        prev_hash = str(last[1]) if last and last[1] else GENESIS_HASH
    else:
        next_seq = int(tip[0]) + 1
        prev_hash = str(tip[1])

    entry_hash = compute_audit_entry_hash(row, chain_seq=next_seq, prev_hash=prev_hash)
    row.chain_seq = next_seq
    row.prev_hash = prev_hash
    row.entry_hash = entry_hash
    session.info[_TIP_KEY] = (next_seq, entry_hash)
    return row


async def seal_audit_log_async(db: AsyncSession, row: AuditLog) -> AuditLog:
    """在异步 AsyncSession 事务内为直接写入的审计行分配序号并计算 SHA3-256 链哈希。"""
    _ensure_identity_fields(row)

    tip = db.sync_session.info.get(_TIP_KEY)
    if tip is None:
        bind = db.sync_session.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            await db.execute(
                select(func.pg_advisory_xact_lock(func.hashtext(_ADVISORY_LOCK_KEY)))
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
    else:
        next_seq = int(tip[0]) + 1
        prev_hash = str(tip[1])

    entry_hash = compute_audit_entry_hash(row, chain_seq=next_seq, prev_hash=prev_hash)
    row.chain_seq = next_seq
    row.prev_hash = prev_hash
    row.entry_hash = entry_hash
    db.sync_session.info[_TIP_KEY] = (next_seq, entry_hash)
    return row


def clear_audit_chain_tip(session: Session) -> None:
    session.info.pop(_TIP_KEY, None)


async def verify_audit_chain(db: AsyncSession) -> dict:
    """遍历校验 audit_logs 整条 SHA3-256 哈希链的连续性与防篡改完整性。"""
    total_records = int(
        (await db.scalar(select(func.count()).select_from(AuditLog))) or 0
    )
    unchained_records = int(
        (
            await db.scalar(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.chain_seq.is_(None))
            )
        )
        or 0
    )
    rows = (
        await db.scalars(
            select(AuditLog)
            .where(AuditLog.chain_seq.is_not(None))
            .order_by(AuditLog.chain_seq.asc())
        )
    ).all()

    expected_seq = 1
    expected_prev = GENESIS_HASH
    head_seq: int | None = None
    head_hash: str | None = None

    for row in rows:
        if row.chain_seq != expected_seq:
            return {
                "valid": False,
                "algorithm": "SHA3-256",
                "total_records": total_records,
                "chained_records": len(rows),
                "unchained_records": unchained_records,
                "head_seq": head_seq,
                "head_hash": head_hash,
                "broken_at_seq": expected_seq,
                "error": f"序号不连续：期望 #{expected_seq}，实际 #{row.chain_seq}（可能存在删行）",
            }
        if not row.prev_hash or not constant_time_equal(row.prev_hash, expected_prev):
            return {
                "valid": False,
                "algorithm": "SHA3-256",
                "total_records": total_records,
                "chained_records": len(rows),
                "unchained_records": unchained_records,
                "head_seq": head_seq,
                "head_hash": head_hash,
                "broken_at_seq": row.chain_seq,
                "error": f"第 #{row.chain_seq} 条记录前驱哈希断裂",
            }
        recomputed = compute_audit_entry_hash(
            row,
            chain_seq=row.chain_seq,
            prev_hash=row.prev_hash,
        )
        if not row.entry_hash or not constant_time_equal(row.entry_hash, recomputed):
            return {
                "valid": False,
                "algorithm": "SHA3-256",
                "total_records": total_records,
                "chained_records": len(rows),
                "unchained_records": unchained_records,
                "head_seq": head_seq,
                "head_hash": head_hash,
                "broken_at_seq": row.chain_seq,
                "error": f"第 #{row.chain_seq} 条记录 SHA3-256 哈希不匹配（内容疑似被篡改）",
            }
        head_seq = row.chain_seq
        head_hash = row.entry_hash
        expected_prev = row.entry_hash
        expected_seq += 1

    valid = unchained_records == 0
    return {
        "valid": valid,
        "algorithm": "SHA3-256",
        "total_records": total_records,
        "chained_records": len(rows),
        "unchained_records": unchained_records,
        "head_seq": head_seq,
        "head_hash": head_hash,
        "broken_at_seq": None,
        "error": (
            f"存在 {unchained_records} 条未入链的历史记录，请运行回填脚本"
            if unchained_records > 0
            else None
        ),
    }
