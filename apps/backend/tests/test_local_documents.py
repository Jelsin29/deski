"""Documents and their lifetime, over the real application and database."""

import asyncio
import sqlite3
from contextlib import closing

import pytest

from app.api.v1.contracts import HistoryMessage
from app.db.documents import DocumentStore
from app.db.history import create_chat
from app.db.schema import APPLICATION_ID, SCHEMA_V1
from app.db.sqlite import Database
from app.services import StorageUnavailable
from app.services.documents import Document, LocalDocuments, UnknownDocument

DOCUMENTS = "/api/v1/documents"
CHAT_NOT_FOUND = (404, b'{"detail":"Chat not found"}')
DOCUMENT_UNAVAILABLE = (503, b'{"detail":"Document service unavailable"}')
INVALID = (422, b'{"detail":"Invalid request"}')
PAYLOAD = {"document_name": " ../notes.txt ", "content": " Straße %_ \x00\n"}


def upload(client, name="notes.txt", content="body"):
    response = client.post(DOCUMENTS, json={"document_name": name, "content": content})
    assert response.status_code == 200
    return response.json()


def lookup(database_path):
    return LocalDocuments(DocumentStore(Database(database_path)))


def resolve(database_path, *document_ids):
    return asyncio.run(lookup(database_path).resolve(list(document_ids)))


def user_message(message_id, content, attached, created_at="2026-11-10T09:00:00Z"):
    return HistoryMessage(
        message_id=message_id,
        role="user",
        content=content,
        created_at=created_at,
        documents=[
            {"document_id": item["document_id"], "document_name": item["document_name"]}
            for item in attached
        ],
    )


def start_chat(database_path, chat_id, message):
    with Database(database_path).transaction(write=True) as connection:
        create_chat(connection, chat_id, message)


def assert_unknown(database_path, document_id):
    with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
        resolve(database_path, document_id)


def response_pair(response):
    return response.status_code, response.content


# --- uploading --------------------------------------------------------------


def test_upload_answers_with_the_id_and_the_name_only(local_client):
    saved = local_client.post(DOCUMENTS, json=PAYLOAD)

    assert saved.status_code == 200
    assert set(saved.json()) == {"document_id", "document_name"}
    assert saved.json()["document_name"] == PAYLOAD["document_name"]


def test_upload_stores_name_and_text_verbatim(local_client, database_path):
    document_id = local_client.post(DOCUMENTS, json=PAYLOAD).json()["document_id"]

    (stored,) = resolve(database_path, document_id)

    assert (stored.document_name, stored.content) == (
        PAYLOAD["document_name"],
        PAYLOAD["content"],
    )


def test_every_upload_gets_its_own_id(local_client):
    ids = {upload(local_client)["document_id"] for _ in range(3)}

    assert len(ids) == 3


def test_a_duplicate_document_id_keeps_the_original_record(database_path):
    database = Database(database_path)
    database.initialize()
    store = DocumentStore(database)
    original = Document("fixed-id", "original", "original text")
    store.insert(original)

    with pytest.raises(StorageUnavailable):
        store.insert(Document("fixed-id", "replacement", "replacement text"))

    assert store.fetch(("fixed-id",)) == {"fixed-id": original}


INVALID_UPLOADS = {
    "empty-object": {},
    "unknown-field": {**PAYLOAD, "path": "/host/secret"},
    "blank-content": {**PAYLOAD, "content": " "},
    "content-too-long": {**PAYLOAD, "content": "x" * 1_000_001},
    "null-content": {**PAYLOAD, "content": None},
    "name-too-long": {**PAYLOAD, "document_name": "x" * 256},
    "numeric-name": {**PAYLOAD, "document_name": 7},
}


@pytest.mark.parametrize("payload", INVALID_UPLOADS.values(), ids=INVALID_UPLOADS)
def test_invalid_upload_is_rejected_and_stores_nothing(
    local_client, database_path, payload
):
    stored = database_path.read_bytes()

    response = local_client.post(DOCUMENTS, json=payload)

    assert response_pair(response) == INVALID
    assert database_path.read_bytes() == stored


def test_malformed_upload_json_is_rejected_and_stores_nothing(
    local_client, database_path
):
    stored = database_path.read_bytes()

    response = local_client.post(
        DOCUMENTS, content="{", headers={"Content-Type": "application/json"}
    )

    assert response_pair(response) == INVALID
    assert database_path.read_bytes() == stored


def test_upload_is_unavailable_while_storage_is_missing_and_health_stays_up(
    local_client, database_path
):
    saved = database_path.rename(database_path.with_suffix(".saved"))
    stored = saved.read_bytes()

    response = local_client.post(DOCUMENTS, json=PAYLOAD)
    health = local_client.get("/api/v1/health")

    assert response_pair(response) == DOCUMENT_UNAVAILABLE
    assert not database_path.exists() and saved.read_bytes() == stored
    assert response_pair(health) == (200, b'{"status":"ok"}')


# --- a document lives while some chat references it -------------------------


@pytest.fixture
def referenced(local_client, database_path):
    """Chat "first" attaches shared and solo; chat "second" attaches shared."""
    shared = upload(local_client, "shared.txt", "Straße shared body")
    solo = upload(local_client, "solo.txt", "Straße solo body")
    unattached = upload(local_client, "unattached.txt", "unattached body")
    start_chat(database_path, "first", user_message("m1", "question", [shared, solo]))
    start_chat(
        database_path,
        "second",
        user_message("m2", "follow-up", [shared], "2026-11-10T09:05:00Z"),
    )
    return {"shared": shared, "solo": solo, "unattached": unattached}


def test_deleting_a_chat_keeps_a_document_another_chat_still_uses(
    local_client, database_path, referenced
):
    local_client.delete("/api/v1/chats/first")

    (kept,) = resolve(database_path, referenced["shared"]["document_id"])

    assert (kept.document_name, kept.content) == ("shared.txt", "Straße shared body")


def test_deleting_the_last_chat_reference_removes_the_document_text(
    local_client, database_path, referenced
):
    local_client.delete("/api/v1/chats/first")

    assert_unknown(database_path, referenced["solo"]["document_id"])


def test_deleting_the_final_chat_removes_the_shared_document_text(
    local_client, database_path, referenced
):
    local_client.delete("/api/v1/chats/first")
    local_client.delete("/api/v1/chats/second")

    assert_unknown(database_path, referenced["shared"]["document_id"])


def test_an_upload_never_attached_to_a_chat_survives_chat_deletion(
    local_client, database_path, referenced
):
    local_client.delete("/api/v1/chats/first")
    local_client.delete("/api/v1/chats/second")

    (orphan,) = resolve(database_path, referenced["unattached"]["document_id"])

    assert (orphan.document_name, orphan.content) == (
        "unattached.txt",
        "unattached body",
    )


def test_deleting_a_chat_that_no_longer_exists_deletes_nothing_else(
    local_client, database_path, referenced
):
    local_client.delete("/api/v1/chats/first")
    local_client.delete("/api/v1/chats/second")

    again = local_client.delete("/api/v1/chats/second")

    assert response_pair(again) == CHAT_NOT_FOUND
    assert len(resolve(database_path, referenced["unattached"]["document_id"])) == 1


def test_deleting_a_chat_leaves_the_other_chat_readable(local_client, referenced):
    local_client.delete("/api/v1/chats/first")

    gone = local_client.get("/api/v1/chats/first/messages")
    kept = local_client.get("/api/v1/chats/second/messages")

    assert response_pair(gone) == CHAT_NOT_FOUND
    assert (kept.status_code, kept.json()) == (
        200,
        [
            user_message(
                "m2", "follow-up", [referenced["shared"]], "2026-11-10T09:05:00Z"
            ).model_dump(mode="json")
        ],
    )


def test_a_failed_chat_deletion_restores_chat_message_and_document_text(
    local_client, database_path
):
    saved = upload(local_client, "notes.txt", "rollback body")
    message = user_message("first", "question", [saved])
    start_chat(database_path, "chat", message)
    with Database(database_path).transaction(write=True) as connection:
        connection.execute("""
            CREATE TRIGGER reject_document_removal AFTER DELETE ON message_documents
            BEGIN SELECT RAISE(FAIL, 'private storage diagnostic'); END
            """)

    deletion = local_client.delete("/api/v1/chats/chat")
    history = local_client.get("/api/v1/chats/chat/messages")

    assert response_pair(deletion) == (
        503,
        b'{"detail":"History service unavailable"}',
    )
    assert (history.status_code, history.json()) == (
        200,
        [message.model_dump(mode="json")],
    )
    assert resolve(database_path, saved["document_id"])[0].content == "rollback body"


# --- deleting a document directly --------------------------------------------


def delete_document(client, document_id):
    return client.delete(f"{DOCUMENTS}/{document_id}")


def test_deleting_an_unattached_upload_removes_its_text(
    local_client, database_path, referenced
):
    unattached = referenced["unattached"]["document_id"]

    response = delete_document(local_client, unattached)

    assert response_pair(response) == (204, b"")
    assert_unknown(database_path, unattached)


def test_deleting_an_unknown_document_is_not_found(local_client):
    response = delete_document(local_client, "missing")

    assert response_pair(response) == (404, b'{"detail":"Document not found"}')


def test_deleting_a_document_twice_is_not_found_the_second_time(local_client):
    saved = upload(local_client, "notes.txt", "body")
    delete_document(local_client, saved["document_id"])

    again = delete_document(local_client, saved["document_id"])

    assert response_pair(again) == (404, b'{"detail":"Document not found"}')


def test_a_document_a_chat_references_is_kept_and_reported_as_attached(
    local_client, database_path, referenced
):
    response = delete_document(local_client, referenced["solo"]["document_id"])

    assert response_pair(response) == (
        409,
        b'{"detail":"Document is attached to a chat"}',
    )
    assert resolve(database_path, referenced["solo"]["document_id"])[0].content == (
        "Straße solo body"
    )


def test_deleting_one_document_leaves_the_others(
    local_client, database_path, referenced
):
    delete_document(local_client, referenced["unattached"]["document_id"])

    assert len(resolve(database_path, referenced["shared"]["document_id"])) == 1


def test_a_failed_document_deletion_keeps_its_text(local_client, database_path):
    saved = upload(local_client, "notes.txt", "rollback body")
    with Database(database_path).transaction(write=True) as connection:
        connection.execute("""
            CREATE TRIGGER reject_document_delete BEFORE DELETE ON documents
            BEGIN SELECT RAISE(FAIL, 'private storage diagnostic'); END
            """)

    response = delete_document(local_client, saved["document_id"])

    assert response_pair(response) == DOCUMENT_UNAVAILABLE
    assert resolve(database_path, saved["document_id"])[0].content == "rollback body"


# --- profiles written by earlier versions -----------------------------------


def legacy_v1_profile(path, message, *, with_index=True):
    path.parent.mkdir(mode=0o700)
    path.touch(mode=0o600)
    with closing(sqlite3.connect(path)) as connection, connection:
        for statement in SCHEMA_V1:
            connection.execute(statement)
        connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        connection.execute("PRAGMA user_version = 1")
        connection.execute(
            "UPDATE settings SET provider = 'anthropic', model = 'old model'"
        )
        create_chat(connection, "legacy", message)
        if not with_index:
            connection.execute("DROP INDEX messages_by_chat")


LEGACY_MESSAGE = user_message(
    "first", "legacy", [{"document_id": " legacy id ", "document_name": "original"}]
)


def test_a_valid_v1_profile_keeps_settings_and_history_after_migration(
    open_client, database_path
):
    legacy_v1_profile(database_path, LEGACY_MESSAGE)

    client = open_client()

    settings = client.get("/api/v1/settings")
    history = client.get("/api/v1/chats/legacy/messages")
    assert (settings.status_code, settings.json()) == (
        200,
        {"provider": "anthropic", "model": "old model"},
    )
    assert (history.status_code, history.json()) == (
        200,
        [LEGACY_MESSAGE.model_dump(mode="json")],
    )


def test_a_migrated_v1_profile_accepts_uploads_but_has_no_text_for_old_references(
    open_client, database_path
):
    legacy_v1_profile(database_path, LEGACY_MESSAGE)

    client = open_client()

    assert_unknown(database_path, " legacy id ")
    assert client.post(DOCUMENTS, json=PAYLOAD).status_code == 200


def test_deleting_a_legacy_chat_neither_converts_nor_restores_its_attachments(
    open_client, database_path
):
    legacy_v1_profile(database_path, LEGACY_MESSAGE)
    client = open_client()

    deletion = client.delete("/api/v1/chats/legacy")

    assert response_pair(deletion) == (204, b"")
    assert response_pair(client.get("/api/v1/chats/legacy/messages")) == CHAT_NOT_FOUND
    assert client.get("/api/v1/chats").json() == []


def test_a_v1_profile_with_an_unexpected_schema_is_rejected_unchanged(
    open_client, database_path
):
    legacy_v1_profile(database_path, LEGACY_MESSAGE, with_index=False)
    stored = database_path.read_bytes()

    client = open_client()

    settings = client.get("/api/v1/settings")
    upload_response = client.post(DOCUMENTS, json=PAYLOAD)
    health = client.get("/api/v1/health")
    assert response_pair(settings) == (
        503,
        b'{"detail":"Settings service unavailable"}',
    )
    assert response_pair(upload_response) == DOCUMENT_UNAVAILABLE
    assert response_pair(health) == (200, b'{"status":"ok"}')
    assert database_path.read_bytes() == stored
