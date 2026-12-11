import importlib
import runpy
import sqlite3
from dataclasses import replace
from pathlib import Path

from app.db.schema import APPLICATION_ID, VERSION


def test_schema_entrypoint_creates_versioned_database(tmp_path):
    backend = Path(__file__).resolve().parents[1]
    env = runpy.run_path(str(backend / "alembic/env.py"))
    database = tmp_path / "deski.sqlite3"

    env["apply_schema"](str(database))

    with sqlite3.connect(database) as conn:
        assert conn.execute("PRAGMA application_id").fetchone() == (APPLICATION_ID,)
        assert conn.execute("PRAGMA user_version").fetchone() == (VERSION,)
        assert conn.execute("SELECT provider, model FROM settings").fetchone() == (
            "openai",
            "gpt-5",
        )


def test_initial_migration_creates_and_removes_schema():
    migration = runpy.run_path(
        str(
            Path(__file__).resolve().parents[1]
            / "alembic/versions/0001_initial_deski_schema.py"
        )
    )
    with sqlite3.connect(":memory:") as conn:
        migration["upgrade"](conn)
        table_query = "SELECT name FROM sqlite_master WHERE type = 'table'"
        tables = {row[0] for row in conn.execute(table_query)}
        assert {
            "settings",
            "chats",
            "messages",
            "message_documents",
            "documents",
        } <= tables
        assert conn.execute("SELECT provider, model FROM settings").fetchone() == (
            "openai",
            "gpt-5",
        )
        assert conn.execute("PRAGMA foreign_keys").fetchone() == (1,)

        migration["downgrade"](conn)
        assert conn.execute(table_query).fetchall() == []


def test_deepseek_migration_preserves_existing_settings():
    backend = Path(__file__).resolve().parents[1]
    initial = runpy.run_path(
        str(backend / "alembic/versions/0001_initial_deski_schema.py")
    )
    deepseek = runpy.run_path(
        str(backend / "alembic/versions/0002_deepseek_provider.py")
    )
    with sqlite3.connect(":memory:") as conn:
        initial["upgrade"](conn)
        conn.execute("UPDATE settings SET provider = 'anthropic', model = 'legacy'")
        deepseek["upgrade"](conn)
        assert conn.execute("SELECT provider, model FROM settings").fetchone() == (
            "anthropic",
            "legacy",
        )
        conn.execute(
            "UPDATE settings SET provider = 'deepseek', model = 'deepseek-flash'"
        )
        conn.execute("UPDATE settings SET provider = 'openai', model = 'gpt-5'")
        deepseek["downgrade"](conn)
        assert conn.execute("SELECT provider, model FROM settings").fetchone() == (
            "openai",
            "gpt-5",
        )


def test_running_the_schema_script_applies_it_to_the_configured_database(
    tmp_path, monkeypatch
):
    app_config = importlib.import_module("app.core.config")
    database = tmp_path / "script.sqlite3"
    monkeypatch.setattr(
        app_config, "config", replace(app_config.config, db_path=str(database))
    )
    backend = Path(__file__).resolve().parents[1]

    runpy.run_path(str(backend / "alembic/env.py"), run_name="__main__")

    with sqlite3.connect(database) as conn:
        assert conn.execute("PRAGMA user_version").fetchone() == (VERSION,)
