"""Add VDS profile fields and preferences to users table.

Revision ID: 8f2c1a9d4e71
Revises: 3d41f907a621
Create Date: 2026-12-27 22:15:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "8f2c1a9d4e71"
down_revision: Union[str, Sequence[str], None] = "3d41f907a621"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("vds_uid", sa.String(length=128), nullable=True))
    op.add_column("users", sa.Column("vds_nickname", sa.String(length=128), nullable=True))
    op.add_column("users", sa.Column("vds_username", sa.String(length=128), nullable=True))
    op.add_column("users", sa.Column("vds_avatar_url", sa.String(length=500), nullable=True))
    op.add_column(
        "users",
        sa.Column(
            "use_vds_nickname",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "users",
        sa.Column(
            "use_vds_avatar",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.create_index("ix_users_vds_uid", "users", ["vds_uid"], unique=True)
    # 回填存量已通过审批活跃用户的邮箱/手机验证时间，避免误判为未验证联系方式
    op.execute(
        sa.text(
            "UPDATE users SET email_verified_at = created_at "
            "WHERE status = 'active' AND email IS NOT NULL AND email <> '' AND email_verified_at IS NULL"
        )
    )
    op.execute(
        sa.text(
            "UPDATE users SET phone_verified_at = created_at "
            "WHERE status = 'active' AND phone_e164 IS NOT NULL AND phone_e164 <> '' AND phone_verified_at IS NULL"
        )
    )


def downgrade() -> None:
    op.drop_index("ix_users_vds_uid", table_name="users")
    op.drop_column("users", "use_vds_avatar")
    op.drop_column("users", "use_vds_nickname")
    op.drop_column("users", "vds_avatar_url")
    op.drop_column("users", "vds_username")
    op.drop_column("users", "vds_nickname")
    op.drop_column("users", "vds_uid")
