"""审计日志 SHA3-256 防篡改哈希链单元测试。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import pytest

from app.models.audit import AuditLog
from app.services.audit_chain import (
    GENESIS_HASH,
    compute_audit_entry_hash,
    verify_audit_chain,
)


def _make_chained_rows(count: int) -> list[AuditLog]:
    rows: list[AuditLog] = []
    prev = GENESIS_HASH
    for seq in range(1, count + 1):
        row = AuditLog(
            id=uuid.uuid4(),
            actor_user_id=uuid.uuid4(),
            action=f"user.action_{seq}",
            target_type="user",
            target_id=str(seq),
            request_id=f"req-{seq}",
            ip_masked="127.0.0.*",
            metadata_json={"before": {"role": "member"}, "after": {"role": "photographer"}},
            created_at=datetime(2026, 12, 14, 9, 0, seq, tzinfo=UTC),
        )
        row.chain_seq = seq
        row.prev_hash = prev
        row.entry_hash = compute_audit_entry_hash(row, chain_seq=seq, prev_hash=prev)
        prev = row.entry_hash
        rows.append(row)
    return rows


class _FakeScalars:
    def __init__(self, rows: list[AuditLog]) -> None:
        self._rows = rows

    def all(self) -> list[AuditLog]:
        return list(self._rows)


class _FakeAuditDb:
    def __init__(self, rows: list[AuditLog]) -> None:
        self._rows = rows

    async def scalar(self, stmt):
        text = str(stmt).lower()
        if "is null" in text:
            return sum(1 for r in self._rows if r.chain_seq is None)
        return len(self._rows)

    async def scalars(self, _stmt):
        chained = [r for r in self._rows if r.chain_seq is not None]
        chained.sort(key=lambda r: r.chain_seq or 0)
        return _FakeScalars(chained)


@pytest.mark.asyncio
async def test_verify_audit_chain_valid_and_detects_tampering():
    rows = _make_chained_rows(4)
    res_ok = await verify_audit_chain(_FakeAuditDb(rows))  # type: ignore[arg-type]
    assert res_ok["valid"] is True
    assert res_ok["algorithm"] == "SHA3-256"
    assert res_ok["total_records"] == 4
    assert res_ok["head_seq"] == 4
    assert res_ok["head_hash"] == rows[-1].entry_hash
    assert res_ok["broken_at_seq"] is None

    # 1. 篡改任意一行内容应立刻被检出
    tampered_rows = _make_chained_rows(4)
    tampered_rows[2].action = "user.tampered"
    res_tampered = await verify_audit_chain(_FakeAuditDb(tampered_rows))  # type: ignore[arg-type]
    assert res_tampered["valid"] is False
    assert res_tampered["broken_at_seq"] == 3

    # 2. 删除中间一行应立刻被序号连续性检出
    deleted_rows = _make_chained_rows(4)
    deleted_rows.pop(1)
    res_deleted = await verify_audit_chain(_FakeAuditDb(deleted_rows))  # type: ignore[arg-type]
    assert res_deleted["valid"] is False
    assert res_deleted["broken_at_seq"] == 2

    # 3. 存在未入链历史行应提示不完整
    unchained = _make_chained_rows(2)
    extra = AuditLog(
        id=uuid.uuid4(),
        action="user.legacy",
        metadata_json={},
        created_at=datetime(2026, 12, 1, 0, 0, 0, tzinfo=UTC),
    )
    unchained.append(extra)
    res_unchained = await verify_audit_chain(_FakeAuditDb(unchained))  # type: ignore[arg-type]
    assert res_unchained["valid"] is False
    assert res_unchained["unchained_records"] == 1
