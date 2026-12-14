"""widen third-party OAuth token columns to TEXT for AES-256-GCM AEAD ciphertext"""

import sqlalchemy as sa
from alembic import op

revision = "c7a1e9b42d18"
down_revision = "88e5c3214afd"
branch_labels = None
depends_on = None


def upgrade():
    # PostgreSQL 中 VARCHAR(512) -> TEXT 为纯元数据变更，不重写表、零停机
    op.alter_column(
        "user_third_parties",
        "access_token",
        existing_type=sa.String(512),
        type_=sa.Text(),
        existing_nullable=True,
    )
    op.alter_column(
        "user_third_parties",
        "refresh_token",
        existing_type=sa.String(512),
        type_=sa.Text(),
        existing_nullable=True,
    )


def downgrade():
    op.alter_column(
        "user_third_parties",
        "access_token",
        existing_type=sa.Text(),
        type_=sa.String(512),
        existing_nullable=True,
    )
    op.alter_column(
        "user_third_parties",
        "refresh_token",
        existing_type=sa.Text(),
        type_=sa.String(512),
        existing_nullable=True,
    )
