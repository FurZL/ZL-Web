"""add SHA3-256 tamper-evident hash chain columns to audit_logs"""

import sqlalchemy as sa
from alembic import op

revision = "e9c3b7a14f52"
down_revision = "d4f8c2a19e30"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("audit_logs", sa.Column("chain_seq", sa.BigInteger(), nullable=True))
    op.add_column("audit_logs", sa.Column("prev_hash", sa.String(64), nullable=True))
    op.add_column("audit_logs", sa.Column("entry_hash", sa.String(64), nullable=True))
    op.create_index("ix_audit_logs_chain_seq", "audit_logs", ["chain_seq"], unique=True)
    op.create_index("ix_audit_logs_entry_hash", "audit_logs", ["entry_hash"])


def downgrade():
    op.drop_index("ix_audit_logs_entry_hash", table_name="audit_logs")
    op.drop_index("ix_audit_logs_chain_seq", table_name="audit_logs")
    op.drop_column("audit_logs", "entry_hash")
    op.drop_column("audit_logs", "prev_hash")
    op.drop_column("audit_logs", "chain_seq")
