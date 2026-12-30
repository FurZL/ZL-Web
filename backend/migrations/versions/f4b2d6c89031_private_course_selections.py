"""Private school selection results per account and term."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "f4b2d6c89031"
down_revision = "8f2c1a9d4e71"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "course_selections",
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("term", sa.String(6), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("snapshot", sa.Text(), nullable=True),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade():
    op.drop_table("course_selections")
