"""Allow DeepSeek in persisted provider settings."""

import sqlite3

revision = "0002_deepseek_provider"
down_revision = "0001_initial_deski_schema"


def upgrade(conn: sqlite3.Connection) -> None:
    with conn:
        conn.execute("ALTER TABLE settings RENAME TO settings_v2")
        conn.execute(
            "CREATE TABLE settings ("
            "singleton INTEGER PRIMARY KEY CHECK (singleton = 1), "
            "provider TEXT NOT NULL CHECK ("
            "provider IN ('openai', 'anthropic', 'deepseek')), "
            "model TEXT NOT NULL)"
        )
        conn.execute("INSERT INTO settings SELECT * FROM settings_v2")
        conn.execute("DROP TABLE settings_v2")


def downgrade(conn: sqlite3.Connection) -> None:
    with conn:
        conn.execute("ALTER TABLE settings RENAME TO settings_v3")
        conn.execute(
            "CREATE TABLE settings ("
            "singleton INTEGER PRIMARY KEY CHECK (singleton = 1), "
            "provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic')), "
            "model TEXT NOT NULL)"
        )
        conn.execute("INSERT INTO settings SELECT * FROM settings_v3")
        conn.execute("DROP TABLE settings_v3")
