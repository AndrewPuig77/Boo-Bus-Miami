"""Let commute alerts warn about a bus that has stopped moving."""

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None

REPLACE = """
ALTER TABLE alert_log DROP CONSTRAINT alert_log_kind_check,
    ADD CONSTRAINT alert_log_kind_check CHECK (kind IN ({kinds}))
"""


def upgrade() -> None:
    op.execute(REPLACE.format(kinds="'canceled', 'not_tracking', 'not_moving'"))


def downgrade() -> None:
    op.execute("DELETE FROM alert_log WHERE kind = 'not_moving'")
    op.execute(REPLACE.format(kinds="'canceled', 'not_tracking'"))
