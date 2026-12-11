"""Bootstrap entrypoint for the Deski profile database.

`app.db.sqlite.Database.initialize` is the single migration authority: it owns
schema creation, v1/v2 runtime migrations, identity checks, and owner-only
permission checks. This entrypoint only delegates to it, so a manual bootstrap
cannot diverge from the runtime schema or weaken storage privacy.
"""

from __future__ import annotations

from pathlib import Path

from app.db.sqlite import Database, profile_database_path
from app.services import StorageUnavailable


def apply_schema(db_file: str | None = None) -> None:
    """Create or migrate a Deski profile database in place.

    Defaults to the runtime profile database location; an explicit ``db_file``
    targets an alternate database for tests and tooling.
    """
    target = Path(db_file) if db_file is not None else profile_database_path()
    Database(target).initialize()


if __name__ == "__main__":
    try:
        apply_schema()
    except StorageUnavailable:
        raise SystemExit(
            "Profile database initialization failed; check that the profile "
            "data directory is owned by the current user and permits "
            "owner-only access."
        ) from None
