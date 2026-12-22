"""Keep explicit GTFS wheelchair access flags. NULL means unknown."""

from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE stops ADD COLUMN wheelchair boolean")
    op.execute("ALTER TABLE trips ADD COLUMN wheelchair boolean")
    op.execute("ALTER TABLE feed_versions ADD COLUMN access_imported boolean DEFAULT false")


def downgrade() -> None:
    op.execute("ALTER TABLE trips DROP COLUMN wheelchair")
    op.execute("ALTER TABLE stops DROP COLUMN wheelchair")
    op.execute("ALTER TABLE feed_versions DROP COLUMN access_imported")
