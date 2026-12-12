"""The composed application over a real profile database."""

import os
import sqlite3
import stat
import sys
from contextlib import closing
from pathlib import Path
from shutil import copy2
from types import SimpleNamespace

import pytest

from app.api.v1.contracts import HistoryMessage
from app.db.history import append_message, create_chat
from app.db.schema import APPLICATION_ID, SCHEMA_V1, SCHEMA_V2, VERSION
from app.db.sqlite import Database, profile_database_path

SETTINGS = "/api/v1/settings"
CHATS = "/api/v1/chats"
DEFAULT_SETTINGS = {"provider": "openai", "model": "gpt-5"}
SETTINGS_UNAVAILABLE = (503, {"detail": "Settings service unavailable"})
HISTORY_UNAVAILABLE = (503, {"detail": "History service unavailable"})
CHAT_NOT_FOUND = (404, {"detail": "Chat not found"})
INVALID_REQUEST = (422, {"detail": "Invalid request"})
STARTUP_DIAGNOSIS = (
    "Profile database initialization failed; check that the profile data "
    "directory is owned by the current user and permits owner-only access, "
    "and that no unexpected file occupies the database location."
)
posix_only = pytest.mark.skipif(os.name != "posix", reason="POSIX permissions")


def outcome(response):
    return response.status_code, response.json()


# --- settings ---------------------------------------------------------------


def test_a_new_profile_starts_with_default_settings(local_client):
    assert outcome(local_client.get(SETTINGS)) == (200, DEFAULT_SETTINGS)


def test_patching_the_provider_keeps_the_model(local_client):
    response = local_client.patch(SETTINGS, json={"provider": "anthropic"})

    assert outcome(response) == (200, {"provider": "anthropic", "model": "gpt-5"})


def test_patching_the_model_keeps_the_provider_and_the_exact_text(local_client):
    response = local_client.patch(SETTINGS, json={"model": " custom model "})

    assert outcome(response) == (
        200,
        {"provider": "openai", "model": " custom model "},
    )


@pytest.mark.parametrize(
    "patch",
    [{}, {"provider": None}, {"model": " "}, {"model": "m", "api_key": "synthetic"}],
    ids=["empty", "null-provider", "blank-model", "unknown-field"],
)
def test_an_invalid_patch_is_rejected_and_settings_stay_as_they_were(
    local_client, patch
):
    response = local_client.patch(SETTINGS, json=patch)

    assert outcome(response) == INVALID_REQUEST
    assert outcome(local_client.get(SETTINGS)) == (200, DEFAULT_SETTINGS)


def test_settings_survive_a_restart(open_client):
    chosen = {"provider": "anthropic", "model": "custom"}
    open_client().patch(SETTINGS, json=chosen)

    restarted = open_client()

    assert outcome(restarted.get(SETTINGS)) == (200, chosen)


def legacy_v2_profile(database_path, *, settings=None):
    database_path.parent.mkdir(mode=0o700)
    database_path.touch(mode=0o600)
    with closing(sqlite3.connect(database_path)) as connection, connection:
        for statement in SCHEMA_V2:
            connection.execute(statement)
        if settings is not None:
            connection.execute("UPDATE settings SET provider = ?, model = ?", settings)
        connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        connection.execute("PRAGMA user_version = 2")


def test_a_v2_profile_is_upgraded_keeping_its_settings(open_client, database_path):
    legacy_v2_profile(database_path, settings=("anthropic", "legacy"))

    client = open_client()

    assert outcome(client.get(SETTINGS)) == (
        200,
        {"provider": "anthropic", "model": "legacy"},
    )


def test_an_upgraded_profile_accepts_the_newest_provider(open_client, database_path):
    legacy_v2_profile(database_path)
    client = open_client()

    response = client.patch(SETTINGS, json={"provider": "deepseek", "model": "flash"})

    assert outcome(response) == (200, {"provider": "deepseek", "model": "flash"})


def test_an_upgraded_profile_is_stamped_with_the_current_version(
    open_client, database_path
):
    legacy_v2_profile(database_path)
    open_client()

    with closing(sqlite3.connect(database_path)) as connection:
        assert connection.execute("PRAGMA user_version").fetchone() == (VERSION,)


def legacy_v1_profile(database_path, *, extra=None):
    database_path.parent.mkdir(mode=0o700)
    database_path.touch(mode=0o600)
    with closing(sqlite3.connect(database_path)) as connection, connection:
        for statement in SCHEMA_V1:
            connection.execute(statement)
        if extra is not None:
            connection.execute(extra)
        connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        connection.execute("PRAGMA user_version = 1")


def stored_version(database_path):
    with closing(sqlite3.connect(database_path)) as connection:
        return connection.execute("PRAGMA user_version").fetchone()[0]


def test_every_shipped_version_has_exactly_one_upgrade_step():
    assert set(Database._STEPS) == set(range(1, VERSION))


def test_a_v1_profile_is_upgraded_to_the_current_version(open_client, database_path):
    legacy_v1_profile(database_path)

    client = open_client()

    assert outcome(client.get(SETTINGS)) == (200, DEFAULT_SETTINGS)
    assert stored_version(database_path) == VERSION


def test_a_profile_newer_than_this_build_is_refused_untouched(
    open_client, database_path
):
    legacy_v2_profile(database_path)
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute(f"PRAGMA user_version = {VERSION + 1}")
    stored = database_path.read_bytes()

    client = open_client()

    assert outcome(client.get(SETTINGS)) == SETTINGS_UNAVAILABLE
    assert database_path.read_bytes() == stored


def test_a_v1_profile_with_a_mismatching_schema_stays_v1_untouched(
    open_client, database_path
):
    legacy_v1_profile(database_path, extra="CREATE TABLE stray (value TEXT)")
    stored = database_path.read_bytes()

    client = open_client()

    assert outcome(client.get(SETTINGS)) == SETTINGS_UNAVAILABLE
    assert stored_version(database_path) == 1
    assert database_path.read_bytes() == stored


def test_a_failing_step_rolls_the_whole_upgrade_back(
    open_client, database_path, monkeypatch
):
    legacy_v1_profile(database_path)
    stored = database_path.read_bytes()

    def broken(connection):
        raise sqlite3.OperationalError("step failed")

    monkeypatch.setitem(Database._STEPS, 2, broken)

    client = open_client()

    assert outcome(client.get(SETTINGS)) == SETTINGS_UNAVAILABLE
    assert stored_version(database_path) == 1
    assert database_path.read_bytes() == stored


def test_a_step_that_does_not_advance_the_version_fails_instead_of_looping(
    open_client, database_path, monkeypatch
):
    legacy_v1_profile(database_path)
    stored = database_path.read_bytes()

    def forgets_to_stamp(connection):
        pass

    monkeypatch.setitem(Database._STEPS, 1, forgets_to_stamp)

    client = open_client()

    assert outcome(client.get(SETTINGS)) == SETTINGS_UNAVAILABLE
    assert stored_version(database_path) == 1
    assert database_path.read_bytes() == stored


# --- history ----------------------------------------------------------------


@pytest.fixture
def stored_chats(database_path, local_client):
    """Chat "keep" holds one message; chat "remove" holds a question and answer."""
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
    with Database(database_path).transaction(write=True) as connection:
        create_chat(connection, "keep", other)
        create_chat(connection, "remove", question)
        append_message(connection, "remove", answer)
    return SimpleNamespace(question=question, answer=answer, other=other)


def test_a_new_profile_has_no_chats(local_client):
    assert outcome(local_client.get(CHATS)) == (200, [])


@pytest.mark.parametrize(("method", "suffix"), [("GET", "/messages"), ("DELETE", "")])
def test_an_unknown_chat_is_not_found(local_client, method, suffix):
    response = local_client.request(method, f"{CHATS}/missing{suffix}")

    assert outcome(response) == CHAT_NOT_FOUND


def test_chats_are_listed_most_recently_updated_first(local_client, stored_chats):
    chats = local_client.get(CHATS).json()

    assert [chat["chat_id"] for chat in chats] == ["remove", "keep"]


def test_a_chat_title_is_cut_to_eighty_characters(local_client, stored_chats):
    chats = local_client.get(CHATS).json()

    assert {chat["title"] for chat in chats} == {"Q" * 80}


def test_chat_timestamps_are_reported_in_utc(local_client, stored_chats):
    (remove, keep) = local_client.get(CHATS).json()

    assert (remove["created_at"], remove["updated_at"]) == (
        "2026-11-10T07:00:00Z",
        "2026-11-10T08:00:00Z",
    )
    assert (keep["created_at"], keep["updated_at"]) == (
        "2026-11-10T07:00:00Z",
        "2026-11-10T07:00:00Z",
    )


def test_messages_come_back_in_order_with_their_documents(local_client, stored_chats):
    response = local_client.get(f"{CHATS}/remove/messages")

    assert outcome(response) == (
        200,
        [
            stored_chats.question.model_dump(mode="json"),
            stored_chats.answer.model_dump(mode="json"),
        ],
    )


def test_an_overlong_chat_id_is_rejected_and_nothing_is_deleted(
    local_client, stored_chats
):
    response = local_client.delete(f"{CHATS}/{'x' * 129}")

    assert outcome(response) == INVALID_REQUEST
    assert [chat["chat_id"] for chat in local_client.get(CHATS).json()] == [
        "remove",
        "keep",
    ]


def test_deleting_a_chat_answers_without_a_body(local_client, stored_chats):
    response = local_client.delete(f"{CHATS}/remove")

    assert (response.status_code, response.content) == (204, b"")
    assert "content-type" not in response.headers


def test_a_deleted_chat_is_gone(local_client, stored_chats):
    local_client.delete(f"{CHATS}/remove")

    assert outcome(local_client.get(f"{CHATS}/remove/messages")) == CHAT_NOT_FOUND
    assert [chat["chat_id"] for chat in local_client.get(CHATS).json()] == ["keep"]


def test_deleting_a_chat_leaves_the_others_untouched(local_client, stored_chats):
    local_client.delete(f"{CHATS}/remove")

    response = local_client.get(f"{CHATS}/keep/messages")

    assert outcome(response) == (200, [stored_chats.other.model_dump(mode="json")])


def test_a_deleted_chat_id_can_be_reused_without_old_messages_or_attachments(
    local_client, database_path, stored_chats
):
    local_client.delete(f"{CHATS}/remove")
    reused = stored_chats.question.model_copy(update={"documents": []})
    with Database(database_path).transaction(write=True) as connection:
        create_chat(connection, "remove", reused)

    response = local_client.get(f"{CHATS}/remove/messages")

    assert outcome(response) == (200, [reused.model_dump(mode="json")])


def test_a_rolled_back_write_preserves_existing_history(local_client, database_path):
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

    assert [chat["chat_id"] for chat in local_client.get(CHATS).json()] == ["keep"]
    assert outcome(local_client.get(f"{CHATS}/keep/messages")) == (
        200,
        [message.model_dump(mode="json")],
    )


# --- storage that cannot be used --------------------------------------------


@pytest.fixture
def directory_in_place_of_database(database_path):
    database_path.mkdir(parents=True)


def test_startup_survives_unusable_storage_and_health_stays_up(
    directory_in_place_of_database, open_client
):
    client = open_client()

    assert outcome(client.get("/api/v1/health")) == (200, {"status": "ok"})


@pytest.mark.parametrize(
    ("path", "unavailable"),
    [("chats", HISTORY_UNAVAILABLE), ("settings", SETTINGS_UNAVAILABLE)],
)
def test_unusable_storage_makes_its_services_unavailable(
    directory_in_place_of_database, open_client, path, unavailable
):
    client = open_client()

    assert outcome(client.get(f"/api/v1/{path}")) == unavailable


def test_unusable_storage_is_left_as_it_was(
    directory_in_place_of_database, open_client, database_path
):
    open_client().get(SETTINGS)

    assert not list(database_path.iterdir())


def test_startup_failure_is_diagnosed_once(
    directory_in_place_of_database, open_client, deski_logs
):
    open_client()

    startup = [r.getMessage() for r in deski_logs.records if r.name == "deski.main"]
    assert startup == [STARTUP_DIAGNOSIS]


def test_startup_diagnosis_leaks_no_path_file_name_or_token(
    directory_in_place_of_database,
    open_client,
    database_path,
    profile_token,
    deski_logs,
):
    open_client()

    for private in (str(database_path), database_path.name, profile_token):
        assert private not in deski_logs.text


def test_startup_does_not_overwrite_an_unclaimed_database(open_client, database_path):
    database_path.parent.mkdir(mode=0o700)
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("CREATE TABLE unrelated (value TEXT)")
        with connection:
            connection.execute("INSERT INTO unrelated VALUES ('keep')")
    database_path.chmod(0o600)
    stored = database_path.read_bytes()

    client = open_client()

    assert outcome(client.get(SETTINGS)) == SETTINGS_UNAVAILABLE
    assert database_path.read_bytes() == stored


def test_startup_cannot_create_a_database_under_a_file(open_client, database_path):
    database_path.parent.write_bytes(b"keep this file")

    client = open_client()

    assert outcome(client.get(SETTINGS)) == SETTINGS_UNAVAILABLE
    assert database_path.parent.read_bytes() == b"keep this file"


def test_a_missing_settings_row_is_unavailable(local_client, database_path):
    with Database(database_path).transaction(write=True) as connection:
        connection.execute("DELETE FROM settings")

    assert outcome(local_client.get(SETTINGS)) == SETTINGS_UNAVAILABLE


def test_a_patch_never_recreates_a_missing_settings_row(local_client, database_path):
    with Database(database_path).transaction(write=True) as connection:
        connection.execute("DELETE FROM settings")
    stored = database_path.read_bytes()

    response = local_client.patch(SETTINGS, json={"model": "rejected"})

    assert outcome(response) == SETTINGS_UNAVAILABLE
    assert database_path.read_bytes() == stored


@pytest.mark.parametrize(
    ("method", "path", "body", "unavailable"),
    [
        ("GET", CHATS, None, HISTORY_UNAVAILABLE),
        ("GET", f"{CHATS}/example/messages", None, HISTORY_UNAVAILABLE),
        ("DELETE", f"{CHATS}/example", None, HISTORY_UNAVAILABLE),
        ("GET", SETTINGS, None, SETTINGS_UNAVAILABLE),
        ("PATCH", SETTINGS, {"model": "new"}, SETTINGS_UNAVAILABLE),
    ],
    ids=["list", "messages", "delete", "settings", "update-settings"],
)
def test_a_database_removed_while_running_is_unavailable_and_not_recreated(
    local_client, database_path, method, path, body, unavailable
):
    database_path.rename(database_path.with_suffix(".saved"))

    response = local_client.request(method, path, json=body)

    assert outcome(response) == unavailable
    assert not database_path.exists()


# --- unsafe or foreign database files ---------------------------------------


def group_readable_directory(database_path):
    database_path.parent.chmod(0o755)


def symlinked_directory(database_path):
    real = database_path.parent.with_name("real-profile")
    database_path.parent.rename(real)
    database_path.parent.symlink_to(real, target_is_directory=True)


def hard_linked_file(database_path):
    os.link(database_path, database_path.with_name("alias.sqlite3"))


def group_readable_file(database_path):
    database_path.chmod(0o644)


UNSAFE_STATES = {
    "group-readable-directory": group_readable_directory,
    "symlinked-directory": symlinked_directory,
    "hard-linked-file": hard_linked_file,
    "group-readable-file": group_readable_file,
}


@posix_only
@pytest.mark.parametrize("make_unsafe", UNSAFE_STATES.values(), ids=UNSAFE_STATES)
@pytest.mark.parametrize(
    ("method", "body"), [("GET", None), ("PATCH", {"model": "rejected"})]
)
def test_settings_refuse_a_database_that_is_no_longer_private(
    local_client, database_path, make_unsafe, method, body
):
    stored = database_path.read_bytes()
    make_unsafe(database_path)

    response = local_client.request(method, SETTINGS, json=body)

    assert outcome(response) == SETTINGS_UNAVAILABLE
    assert database_path.read_bytes() == stored


@posix_only
def test_the_profile_file_and_directory_are_private(local_client, database_path):
    assert stat.S_IMODE(database_path.stat().st_mode) == 0o600
    assert stat.S_IMODE(database_path.parent.stat().st_mode) == 0o700


@pytest.mark.parametrize("identity_field", ["application_id", "user_version"])
@pytest.mark.parametrize(
    ("method", "body"), [("GET", None), ("PATCH", {"model": "replacement"})]
)
def test_a_replacement_database_is_refused(
    local_client, database_path, identity_field, method, body
):
    original = database_path.rename(database_path.with_suffix(".saved"))
    copy2(original, database_path)
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute(f"PRAGMA {identity_field} = 0")
    original_bytes = original.read_bytes()
    replacement_bytes = database_path.read_bytes()

    response = local_client.request(method, SETTINGS, json=body)

    assert outcome(response) == SETTINGS_UNAVAILABLE
    assert database_path.read_bytes() == replacement_bytes
    assert original.read_bytes() == original_bytes


# --- where the profile lives ------------------------------------------------


HOME = Path("/profile-home")
CUSTOM = Path("/custom-root")


def profile_path(**inputs):
    inputs = {"platform": "linux", "os_name": "posix", "environ": {}} | inputs
    return profile_database_path(home=HOME, **inputs)


def expected_path(root):
    return root / "Deski" / "deski.sqlite3"


def test_macos_keeps_the_profile_in_application_support():
    assert profile_path(platform="darwin") == expected_path(
        HOME / "Library" / "Application Support"
    )


def test_linux_honors_an_absolute_xdg_data_home():
    assert profile_path(environ={"XDG_DATA_HOME": str(CUSTOM)}) == expected_path(CUSTOM)


@pytest.mark.parametrize("xdg", [None, "relative"], ids=["unset", "relative"])
def test_linux_falls_back_to_the_home_data_directory(xdg):
    environ = {} if xdg is None else {"XDG_DATA_HOME": xdg}

    assert profile_path(environ=environ) == expected_path(HOME / ".local" / "share")


def test_windows_honors_localappdata():
    environ = {"LOCALAPPDATA": str(CUSTOM)}

    assert profile_path(platform="win32", os_name="nt", environ=environ) == (
        expected_path(CUSTOM)
    )


def test_windows_falls_back_to_the_home_appdata_directory():
    assert profile_path(platform="win32", os_name="nt") == expected_path(
        HOME / "AppData" / "Local"
    )


def test_the_profile_defaults_to_the_running_platform_and_user_home():
    assert profile_database_path() == profile_database_path(
        platform=sys.platform,
        os_name=os.name,
        environ=os.environ,
        home=Path.home(),
    )


def test_the_composed_app_still_guards_token_paths(local_client):
    trailing_slash = local_client.put(
        "/api/v1/tokens/openai/", json={"api_key": "synthetic"}
    )
    malformed = local_client.put(
        "/api/v1/tokens/openai",
        content="{",
        headers={"Content-Type": "application/json"},
    )

    assert outcome(trailing_slash) == (400, {"detail": "Invalid token path"})
    assert "location" not in trailing_slash.headers
    assert outcome(malformed) == (422, {"detail": "Invalid token request"})
