"""Tests for the profile database bootstrap entrypoint.

`app.db.sqlite.Database.initialize` is the single migration authority; the
`alembic/env.py` entrypoint must only delegate to it so a manual bootstrap
cannot diverge from the runtime schema, identity, or permission checks.
"""

import importlib
import os
import runpy
import sqlite3
import stat
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.db import sqlite as db_sqlite
from app.db.schema import APPLICATION_ID, VERSION
from app.main import create_app

PROFILE_TOKEN = "synthetic-profile-token-for-local-tests-only"
app_config = importlib.import_module("app.core.config")
ENTRYPOINT = Path(__file__).resolve().parents[1] / "alembic/env.py"
BOOTSTRAP_DIAGNOSIS = (
    "Profile database initialization failed; check that the profile data "
    "directory is owned by the current user and permits owner-only access."
)


def load_entrypoint() -> dict:
    return runpy.run_path(str(ENTRYPOINT))


def database_identity(database: Path) -> tuple[int, int]:
    with sqlite3.connect(database) as connection:
        application = connection.execute("PRAGMA application_id").fetchone()[0]
        version = connection.execute("PRAGMA user_version").fetchone()[0]
    return application, version


def test_entrypoint_creates_versioned_database_and_repeats(tmp_path):
    database = tmp_path / "profile" / "deski.sqlite3"
    database.parent.mkdir(mode=0o700)
    apply_schema = load_entrypoint()["apply_schema"]

    apply_schema(str(database))
    apply_schema(str(database))

    assert database_identity(database) == (APPLICATION_ID, VERSION)


@pytest.mark.skipif(os.name != "posix", reason="POSIX permissions")
def test_entrypoint_created_database_is_owner_private(tmp_path):
    database = tmp_path / "profile" / "deski.sqlite3"
    database.parent.mkdir(mode=0o700)

    load_entrypoint()["apply_schema"](str(database))

    assert stat.S_IMODE(database.stat().st_mode) == 0o600
    assert stat.S_IMODE(database.parent.stat().st_mode) == 0o700


def test_app_serves_entrypoint_created_database(tmp_path):
    database = tmp_path / "profile" / "deski.sqlite3"
    headers = {"Authorization": f"Bearer {PROFILE_TOKEN}"}
    client_arguments = {
        "app": create_app(database_path=database, profile_token=PROFILE_TOKEN),
        "headers": headers,
    }

    load_entrypoint()["apply_schema"](str(database))

    with TestClient(**client_arguments) as client:
        response = client.get("/api/v1/settings")
        assert (response.status_code, response.json()) == (
            200,
            {"provider": "openai", "model": "gpt-5"},
        )
        response = client.post(
            "/api/v1/documents",
            json={"document_name": "notes", "content": "entrypoint proof"},
        )
        assert response.status_code == 200
        document = response.json()
        assert document["document_name"] == "notes" and document["document_id"]
        response = client.patch("/api/v1/settings", json={"model": "carried"})
        assert (response.status_code, response.json()) == (
            200,
            {"provider": "openai", "model": "carried"},
        )

    # A second application instance reopens the same database through the
    # runtime migration authority and reads the persisted change back.
    with TestClient(**client_arguments) as client:
        response = client.get("/api/v1/settings")
        assert (response.status_code, response.json()) == (
            200,
            {"provider": "openai", "model": "carried"},
        )


def test_entrypoint_defaults_to_runtime_profile_path(tmp_path, monkeypatch):
    profile = tmp_path / "profile-root" / "Deski" / "deski.sqlite3"
    config_database = tmp_path / "legacy-config.database"
    monkeypatch.setattr(db_sqlite, "profile_database_path", lambda: profile)
    monkeypatch.setattr(
        app_config, "config", replace(app_config.config, db_path=str(config_database))
    )

    load_entrypoint()["apply_schema"]()

    assert database_identity(profile) == (APPLICATION_ID, VERSION)
    assert not config_database.exists()


def test_entrypoint_script_boots_the_runtime_profile_database(tmp_path, monkeypatch):
    profile = tmp_path / "profile-root" / "Deski" / "deski.sqlite3"
    config_database = tmp_path / "legacy-config.database"
    monkeypatch.setattr(db_sqlite, "profile_database_path", lambda: profile)
    monkeypatch.setattr(
        app_config, "config", replace(app_config.config, db_path=str(config_database))
    )

    runpy.run_path(str(ENTRYPOINT), run_name="__main__")

    assert database_identity(profile) == (APPLICATION_ID, VERSION)
    assert not config_database.exists()


def test_entrypoint_script_fails_safely_without_emitting_the_path(
    tmp_path, monkeypatch
):
    blocker = tmp_path / "blocker"
    blocker.write_bytes(b"not a directory")
    profile = blocker / "Deski" / "deski.sqlite3"
    config_database = tmp_path / "legacy-config.database"
    monkeypatch.setattr(db_sqlite, "profile_database_path", lambda: profile)
    monkeypatch.setattr(
        app_config, "config", replace(app_config.config, db_path=str(config_database))
    )

    with pytest.raises(SystemExit) as exit_info:
        runpy.run_path(str(ENTRYPOINT), run_name="__main__")

    message = str(exit_info.value.code)
    assert message == BOOTSTRAP_DIAGNOSIS
    assert str(blocker) not in message
    assert str(profile) not in message
    assert str(config_database) not in message
