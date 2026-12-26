"""Per-term catalog, private enrollment plans, and synchronization status."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql as pg

revision = "3d41f907a621"
down_revision = "e9c3b7a14f52"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "course_catalogs",
        sa.Column("term", sa.String(6), primary_key=True),
        sa.Column("notice", pg.JSONB(), nullable=False),
        sa.Column("courses", pg.JSONB(), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("manual", sa.Boolean(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "course_plans",
        sa.Column(
            "user_id", pg.UUID(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("term", sa.String(6), primary_key=True),
        sa.Column("snapshot", sa.Text(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "course_sync",
        sa.Column("source", sa.String(16), primary_key=True),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("checked_at", sa.DateTime(timezone=True)),
        sa.Column("note", sa.Text(), nullable=False),
    )
    op.execute("INSERT INTO course_sync (source, note) VALUES ('zstu', '尚未检查校方通知。')")


def downgrade() -> None:
    op.drop_table("course_sync")
    op.drop_table("course_plans")
    op.drop_table("course_catalogs")
