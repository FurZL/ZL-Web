"""add user register_ip and last_login_ip

Revision ID: b9d5f3a21c04
Revises: a8c4e2f19b03
Create Date: 2026-12-02 17:12:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b9d5f3a21c04"
down_revision: Union[str, None] = "a8c4e2f19b03"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("register_ip", sa.String(length=64), nullable=True))
    op.add_column("users", sa.Column("last_login_ip", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "last_login_ip")
    op.drop_column("users", "register_ip")
