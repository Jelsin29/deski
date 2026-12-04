from __future__ import annotations

import sqlite3
from contextlib import closing
from pathlib import Path

from app.core.config import config
from app.db.schema import APPLICATION_ID, SCHEMA, VERSION


def apply_schema(db_file: str | None = None) -> None:
    target = Path(db_file or config.db_path)
    with closing(sqlite3.connect(target)) as conn, conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        for statement in SCHEMA:
            conn.execute(statement)
        conn.execute(f"PRAGMA user_version = {VERSION}")


if __name__ == "__main__":
    apply_schema()
