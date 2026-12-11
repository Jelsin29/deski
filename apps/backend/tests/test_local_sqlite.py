import logging
import os
import sqlite3
import stat
from asyncio import run
from contextlib import closing
from shutil import copy2
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.api.v1.contracts import HistoryMessage
from app.db import sqlite
from app.db.history import append_message, create_chat
from app.db.schema import APPLICATION_ID, SCHEMA_V2, VERSION
from app.db.sqlite import Database, profile_database_path
from app.main import create_app
from app.services.history import ChatNotFound, HistoryRepository, LocalHistory

PROFILE_TOKEN = "synthetic-profile-token-for-local-tests-only"
STARTUP_DIAGNOSIS = (
    "Profile database initialization failed; check that the profile data "
    "directory is owned by the current user and permits owner-only access, "
    "and that no unexpected file occupies the database location."
)


class RecordingHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(record.getMessage())


@pytest.fixture
def database_path(tmp_path):
    return tmp_path / "profile" / "deski.sqlite3"


def profile_client(database_path, **kwargs):
    return TestClient(
        create_app(database_path=database_path, profile_token=PROFILE_TOKEN),
        headers={"Authorization": f"Bearer {PROFILE_TOKEN}"},
        **kwargs,
    )


@pytest.fixture
def local_client(database_path):
    with profile_client(database_path) as client:
        yield client


def test_unconfigured_profile_denies_access(database_path):
    with TestClient(create_app(database_path=database_path)) as client:
        response = client.get(
            "/api/v1/settings", headers={"Authorization": f"Bearer {PROFILE_TOKEN}"}
        )
        assert (response.status_code, response.json()) == (
            503,
            {"detail": "Settings service unavailable"},
        )
        response = client.get("/api/v1/health")
        assert (response.status_code, response.json()) == (200, {"status": "ok"})


def test_history_distinguishes_empty_chat_from_missing_chat():
    repository = Mock(spec=HistoryRepository)
    repository.messages.side_effect = [[], None]
    service = LocalHistory(repository)
    assert run(service.messages("empty")) == []
    with pytest.raises(ChatNotFound):
        run(service.messages("missing"))


def test_empty_history_and_missing_chat(local_client):
    response = local_client.get("/api/v1/chats")
    assert (response.status_code, response.json()) == (200, [])
    for method, suffix in [("GET", "/messages"), ("DELETE", "")]:
        response = local_client.request(method, f"/api/v1/chats/missing{suffix}")
        assert (response.status_code, response.json()) == (
            404,
            {"detail": "Chat not found"},
        )
    assert local_client.get("/api/v1/chats").json() == []


def test_settings_patch_preserves_omitted_fields(local_client):
    path = "/api/v1/settings"
    response = local_client.get(path)
    assert (response.status_code, response.json()) == (
        200,
        {"provider": "openai", "model": "gpt-5"},
    )
    response = local_client.patch(path, json={"provider": "anthropic"})
    assert (response.status_code, response.json()) == (
        200,
        {"provider": "anthropic", "model": "gpt-5"},
    )
    response = local_client.patch(path, json={"model": " custom model "})
    expected = {"provider": "anthropic", "model": " custom model "}
    assert (response.status_code, response.json()) == (200, expected)
    for invalid in ({}, {"provider": None}, {"model": " "}, {"api_key": "synthetic"}):
        response = local_client.patch(path, json=invalid)
        assert (response.status_code, response.json()) == (
            422,
            {"detail": "Invalid request"},
        )
        response = local_client.get(path)
        assert (response.status_code, response.json()) == (200, expected)


def test_v2_profile_upgrades_without_losing_settings(database_path):
    database_path.parent.mkdir(mode=0o700)
    database_path.touch(mode=0o600)
    with closing(sqlite3.connect(database_path)) as connection, connection:
        for statement in SCHEMA_V2:
            connection.execute(statement)
        connection.execute(
            "UPDATE settings SET provider = 'anthropic', model = 'legacy'"
        )
        connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        connection.execute("PRAGMA user_version = 2")

    Database(database_path).initialize()

    with profile_client(database_path) as client:
        assert client.get("/api/v1/settings").json() == {
            "provider": "anthropic",
            "model": "legacy",
        }
        response = client.patch(
            "/api/v1/settings", json={"provider": "deepseek", "model": "deepseek-flash"}
        )
        assert (response.status_code, response.json()) == (
            200,
            {"provider": "deepseek", "model": "deepseek-flash"},
        )
    with closing(sqlite3.connect(database_path)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (VERSION,)


def test_history_lists_and_deletes_persisted_chats(local_client, database_path):
    question = HistoryMessage(
        message_id="first",
        role="user",
        content="Q" * 81,
        created_at="2026-11-10T09:00:00+02:00",
        documents=[{"document_id": "d1", "document_name": "notes.md"}],
    )
    answer = HistoryMessage(
        message_id="second",
        role="assistant",
        content="Answer",
        created_at="2026-11-10T08:00:00Z",
        documents=[],
    )
    other = question.model_copy(update={"message_id": "other"})
    database = Database(database_path)
    with database.transaction(write=True) as connection:
        create_chat(connection, "keep", other)
        create_chat(connection, "remove", question)
        append_message(connection, "remove", answer)

    chats_path = "/api/v1/chats"
    messages_path = f"{chats_path}/remove/messages"
    response = local_client.get(chats_path)
    assert (response.status_code, response.json()) == (
        200,
        [
            {
                "chat_id": "remove",
                "title": "Q" * 80,
                "created_at": "2026-11-10T07:00:00Z",
                "updated_at": "2026-11-10T08:00:00Z",
            },
            {
                "chat_id": "keep",
                "title": "Q" * 80,
                "created_at": "2026-11-10T07:00:00Z",
                "updated_at": "2026-11-10T07:00:00Z",
            },
        ],
    )
    chats = response.json()
    expected = [message.model_dump(mode="json") for message in (question, answer)]
    response = local_client.get(messages_path)
    assert (response.status_code, response.json()) == (200, expected)
    response = local_client.delete(f"{chats_path}/{'x' * 129}")
    assert (response.status_code, response.json()) == (
        422,
        {"detail": "Invalid request"},
    )
    assert local_client.get(chats_path).json() == chats
    assert local_client.get(messages_path).json() == expected

    settings_path = "/api/v1/settings"
    settings = local_client.get(settings_path).json()
    del local_client.headers["Authorization"]
    for authorization in (None, "Bearer wrong", "Bearer", f"Basic {PROFILE_TOKEN}"):
        headers = {} if authorization is None else {"Authorization": authorization}
        for method, path, body in (
            ("GET", chats_path, None),
            ("GET", messages_path, None),
            ("DELETE", f"{chats_path}/remove", None),
            ("GET", settings_path, None),
            ("PATCH", settings_path, {"model": "rejected"}),
        ):
            response = local_client.request(method, path, headers=headers, json=body)
            assert (response.status_code, response.content) == (
                401,
                b'{"detail":"Profile authorization required"}',
            )
            assert response.headers["WWW-Authenticate"] == "Bearer"

    local_client.headers["Authorization"] = f"Bearer {PROFILE_TOKEN}"
    assert local_client.get(chats_path).json() == chats
    assert local_client.get(messages_path).json() == expected
    assert local_client.get(settings_path).json() == settings

    response = local_client.delete(f"{chats_path}/remove")
    assert (response.status_code, response.content) == (204, b"")
    assert "content-type" not in response.headers
    response = local_client.get(messages_path)
    assert (response.status_code, response.json()) == (
        404,
        {"detail": "Chat not found"},
    )
    assert local_client.get(chats_path).json() == chats[1:]
    assert local_client.get(f"{chats_path}/keep/messages").json() == [
        other.model_dump(mode="json")
    ]

    # Reusing the identifiers proves that no old messages or attachments survived.
    with database.transaction(write=True) as connection:
        create_chat(connection, "remove", question.model_copy(update={"documents": []}))
        append_message(connection, "remove", answer)
    expected[0]["documents"] = []
    assert local_client.get(messages_path).json() == expected


def test_settings_survive_restart(database_path):
    path = "/api/v1/settings"
    expected = {"provider": "anthropic", "model": "custom"}
    with profile_client(database_path) as client:
        response = client.patch(path, json=expected)
        assert (response.status_code, response.json()) == (200, expected)
    with profile_client(database_path) as client:
        response = client.get(path)
        assert (response.status_code, response.json()) == (200, expected)


def test_storage_failure_keeps_health_and_errors_safe(database_path):
    database_path.mkdir(parents=True)
    startup_logger = logging.getLogger("deski.main")
    recorder = RecordingHandler()
    startup_logger.addHandler(recorder)
    try:
        with profile_client(database_path) as client:
            response = client.get("/api/v1/health")
            assert (response.status_code, response.json()) == (200, {"status": "ok"})
            for path, service in [("chats", "History"), ("settings", "Settings")]:
                response = client.get(f"/api/v1/{path}")
                assert (response.status_code, response.json()) == (
                    503,
                    {"detail": f"{service} service unavailable"},
                )
            assert not list(database_path.iterdir())
    finally:
        startup_logger.removeHandler(recorder)

    assert recorder.messages == [STARTUP_DIAGNOSIS]
    # The diagnosis must stay safe: no profile path, file name, or bearer.
    assert str(database_path) not in recorder.messages[0]
    assert database_path.name not in recorder.messages[0]
    assert PROFILE_TOKEN not in recorder.messages[0]


@pytest.mark.parametrize(
    ("platform", "os_name", "env_key", "env_path", "expected"),
    [
        ("darwin", "posix", "XDG_DATA_HOME", "absolute", "Library/Application Support"),
        ("win32", "nt", "LOCALAPPDATA", "absolute", "custom"),
        ("win32", "nt", "LOCALAPPDATA", None, "AppData/Local"),
        ("linux", "posix", "XDG_DATA_HOME", "absolute", "custom"),
        ("linux", "posix", "XDG_DATA_HOME", "relative", ".local/share"),
    ],
)
def test_profile_database_path_selection(
    tmp_path, monkeypatch, platform, os_name, env_key, env_path, expected
):
    home = tmp_path / "home"
    custom = tmp_path / "custom"
    env = {}
    if env_path is not None:
        env[env_key] = str(custom) if env_path == "absolute" else env_path
    monkeypatch.setattr(sqlite, "sys", SimpleNamespace(platform=platform))
    monkeypatch.setattr(sqlite, "os", SimpleNamespace(name=os_name, environ=env))
    monkeypatch.setattr(sqlite.Path, "home", classmethod(lambda cls: home))

    root = custom if expected == "custom" else home / expected
    assert profile_database_path() == root / "Deski" / "deski.sqlite3"


@pytest.mark.parametrize(
    ("target", "mode", "links"),
    [
        ("directory", stat.S_IFLNK | 0o700, 1),
        ("directory", stat.S_IFDIR | 0o755, 1),
        ("file", stat.S_IFREG | 0o600, 2),
        ("file", stat.S_IFREG | 0o644, 1),
    ],
)
def test_settings_reject_unsafe_database_metadata(
    local_client, database_path, monkeypatch, target, mode, links
):
    path = "/api/v1/settings"
    before = database_path.read_bytes()
    target_path = database_path if target == "file" else database_path.parent
    real_lstat = sqlite.Path.lstat
    owner = database_path.parent.stat().st_uid

    def lstat(path):
        if path == target_path:
            return SimpleNamespace(st_mode=mode, st_nlink=links, st_uid=owner)
        if path == database_path.parent:
            return SimpleNamespace(st_mode=stat.S_IFDIR | 0o700, st_uid=owner)
        return real_lstat(path)

    with monkeypatch.context() as platform:
        platform.setattr(
            sqlite, "os", SimpleNamespace(name="posix", getuid=lambda: owner)
        )
        platform.setattr(sqlite.Path, "lstat", lstat)
        response = local_client.patch(path, json={"model": "rejected"})

    assert (response.status_code, response.content) == (
        503,
        b'{"detail":"Settings service unavailable"}',
    )
    assert database_path.read_bytes() == before
    assert local_client.get(path).json() == {"provider": "openai", "model": "gpt-5"}


def test_startup_does_not_overwrite_unclaimed_database(database_path):
    database_path.parent.mkdir(mode=0o700)
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("CREATE TABLE unrelated (value TEXT)")
        with connection:
            connection.execute("INSERT INTO unrelated VALUES ('keep')")
    database_path.chmod(0o600)
    before = database_path.read_bytes()

    with profile_client(database_path) as client:
        response = client.get("/api/v1/settings")
        assert (response.status_code, response.content) == (
            503,
            b'{"detail":"Settings service unavailable"}',
        )
        assert client.get("/api/v1/health").json() == {"status": "ok"}

    assert database_path.read_bytes() == before


def test_startup_cannot_create_database_under_file(database_path):
    parent = database_path.parent
    parent.write_bytes(b"keep this file")

    with profile_client(database_path) as client:
        response = client.get("/api/v1/settings")
        assert (response.status_code, response.content) == (
            503,
            b'{"detail":"Settings service unavailable"}',
        )
        assert client.get("/api/v1/health").json() == {"status": "ok"}

    assert parent.read_bytes() == b"keep this file"


def test_missing_settings_row_is_unavailable_and_patch_does_not_recreate_it(
    local_client, database_path
):
    with Database(database_path).transaction(write=True) as connection:
        connection.execute("DELETE FROM settings")
    before = database_path.read_bytes()
    path = "/api/v1/settings"

    for response in (
        local_client.get(path),
        local_client.patch(path, json={"model": "rejected"}),
        local_client.get(path),
    ):
        assert (response.status_code, response.content) == (
            503,
            b'{"detail":"Settings service unavailable"}',
        )
    assert database_path.read_bytes() == before


def test_runtime_storage_failure_does_not_recreate_database(
    local_client, database_path
):
    database_path.rename(database_path.with_suffix(".saved"))
    for method, path, body, service in [
        ("GET", "chats", None, "History"),
        ("GET", "chats/example/messages", None, "History"),
        ("DELETE", "chats/example", None, "History"),
        ("GET", "settings", None, "Settings"),
        ("PATCH", "settings", {"model": "new"}, "Settings"),
    ]:
        response = local_client.request(method, f"/api/v1/{path}", json=body)
        assert (response.status_code, response.json()) == (
            503,
            {"detail": f"{service} service unavailable"},
        )
    assert not database_path.exists()


@pytest.mark.parametrize("identity_field", ["application_id", "user_version"])
def test_requests_reject_replacement_database(
    local_client, database_path, identity_field
):
    settings_path = "/api/v1/settings"
    expected = {"provider": "openai", "model": "original"}
    response = local_client.patch(settings_path, json={"model": "original"})
    assert (response.status_code, response.json()) == (200, expected)
    original = database_path.rename(database_path.with_suffix(".saved"))
    copy2(original, database_path)
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute(f"PRAGMA {identity_field} = 0")
    original_bytes = original.read_bytes()
    replacement_bytes = database_path.read_bytes()

    results = []
    for method, body in [("GET", None), ("PATCH", {"model": "replacement"})]:
        response = local_client.request(method, settings_path, json=body)
        results.append((response.status_code, response.json()))
    assert results == [(503, {"detail": "Settings service unavailable"})] * 2
    assert database_path.read_bytes() == replacement_bytes
    assert original.read_bytes() == original_bytes
    database_path.rename(database_path.with_suffix(".rejected"))
    original.rename(database_path)
    response = local_client.get(settings_path)
    assert (response.status_code, response.json()) == (200, expected)


def test_rejected_cascade_preserves_history_and_document_references(database_path):
    with profile_client(database_path, raise_server_exceptions=False) as client:
        message = HistoryMessage(
            message_id="first",
            role="user",
            content="Keep this",
            created_at="2026-11-10T09:00:00Z",
            documents=[{"document_id": "d1", "document_name": "notes.md"}],
        )
        with Database(database_path).transaction(write=True) as connection:
            create_chat(connection, "keep", message)
            connection.execute("""
                CREATE TRIGGER reject_document_removal AFTER DELETE ON message_documents
                BEGIN SELECT RAISE(FAIL, 'private storage diagnostic'); END
                """)
        chats = client.get("/api/v1/chats").json()
        assert [chat["chat_id"] for chat in chats] == ["keep"]

        response = client.delete("/api/v1/chats/keep")
        assert (response.status_code, response.content) == (
            503,
            b'{"detail":"History service unavailable"}',
        )
        response = client.get("/api/v1/chats")
        assert (response.status_code, response.json()) == (200, chats)
        response = client.get("/api/v1/chats/keep/messages")
        assert (response.status_code, response.json()) == (
            200,
            [message.model_dump(mode="json")],
        )


@pytest.mark.skipif(os.name != "posix", reason="POSIX permissions")
def test_profile_file_and_directory_are_private(local_client, database_path):
    assert stat.S_IMODE(database_path.stat().st_mode) == 0o600
    assert stat.S_IMODE(database_path.parent.stat().st_mode) == 0o700


def test_write_transaction_rolls_back_and_preserves_existing_history(
    local_client, database_path
):
    message = HistoryMessage(
        message_id="first",
        role="user",
        content="Original",
        created_at="2026-11-10T09:00:00Z",
        documents=[],
    )
    database = Database(database_path)
    with database.transaction(write=True) as connection:
        create_chat(connection, "keep", message)
    with pytest.raises(sqlite3.IntegrityError):
        with database.transaction(write=True) as connection:
            create_chat(connection, "rollback", message)
    response = local_client.get("/api/v1/chats")
    assert (response.status_code, [chat["chat_id"] for chat in response.json()]) == (
        200,
        ["keep"],
    )
    response = local_client.get("/api/v1/chats/keep/messages")
    assert (response.status_code, response.json()) == (
        200,
        [message.model_dump(mode="json")],
    )


def test_composed_app_preserves_token_path_guards(local_client):
    del local_client.headers["Authorization"]
    response = local_client.put("/api/v1/tokens/openai/", json={"api_key": "synthetic"})
    assert (response.status_code, response.json()) == (
        400,
        {"detail": "Invalid token path"},
    )
    assert "location" not in response.headers
    response = local_client.put(
        "/api/v1/tokens/openai",
        content="{",
        headers={"Content-Type": "application/json"},
    )
    assert (response.status_code, response.json()) == (
        422,
        {"detail": "Invalid token request"},
    )
