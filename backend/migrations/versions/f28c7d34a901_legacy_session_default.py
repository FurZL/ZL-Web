"""Allow old application instances to insert sessions during rollout."""

import sqlalchemy as sa
from alembic import op

revision = "f28c7d34a901"
down_revision = "d34a81e7b9c2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("user_sessions", "family_id", server_default=sa.text("gen_random_uuid()"))


def downgrade() -> None:
    op.alter_column("user_sessions", "family_id", server_default=None)
