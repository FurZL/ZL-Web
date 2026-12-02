"""add user sequential short uid

Revision ID: a8c4e2f19b03
Revises: f28c7d34a901
Create Date: 2026-12-02 16:36:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a8c4e2f19b03"
down_revision: Union[str, None] = "f28c7d34a901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("uid", sa.Integer(), nullable=True))
    op.execute("CREATE SEQUENCE IF NOT EXISTS users_uid_seq START WITH 1 INCREMENT BY 1")
    op.execute(
        """
        WITH ordered AS (
            SELECT id, ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) AS rn
            FROM users
        )
        UPDATE users
        SET uid = ordered.rn
        FROM ordered
        WHERE users.id = ordered.id
        """
    )
    op.execute(
        "SELECT setval('users_uid_seq', COALESCE((SELECT MAX(uid) FROM users), 0) + 1, false)"
    )
    op.execute("ALTER TABLE users ALTER COLUMN uid SET DEFAULT nextval('users_uid_seq')")
    op.alter_column("users", "uid", nullable=False)
    op.execute("ALTER SEQUENCE users_uid_seq OWNED BY users.uid")
    op.create_index(op.f("ix_users_uid"), "users", ["uid"], unique=True)


def downgrade() -> None:
    op.drop_index(op.f("ix_users_uid"), table_name="users")
    op.execute("ALTER TABLE users ALTER COLUMN uid DROP DEFAULT")
    op.drop_column("users", "uid")
    op.execute("DROP SEQUENCE IF EXISTS users_uid_seq")
