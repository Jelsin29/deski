import sqlite3
from asyncio import run
from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from app.api.v1.contracts import HistoryMessage
from app.db.documents import DocumentStore
from app.db.history import create_chat
from app.db.schema import APPLICATION_ID, SCHEMA_V1
from app.db.sqlite import Database
from app.main import create_app
from app.services import StorageUnavailable
from app.services.documents import Document, UnknownDocument

TOKEN = "synthetic-profile-token-for-local-tests-only"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
PATH = "/api/v1/documents"
UNAVAILABLE = (503, b'{"detail":"Document service unavailable"}')
INVALID = (422, b'{"detail":"Invalid request"}')
PAYLOAD = {"document_name": " ../notes.txt ", "content": " Straße %_ \x00\n"}


@pytest.fixture
def path(tmp_path):
    return tmp_path / "profile" / "deski.sqlite3"


def client_for(path, token=TOKEN):
    return TestClient(create_app(database_path=path, profile_token=token))


def post(client, payload=PAYLOAD, headers=AUTH):
    return client.post(PATH, json=payload, headers=headers)


def test_deleting_the_last_chat_reference_removes_the_document_text(path):
    with client_for(path) as client:
        uploads = [
            post(
                client, {"document_name": "shared.txt", "content": "Straße shared body"}
            ),
            post(client, {"document_name": "solo.txt", "content": "Straße solo body"}),
            post(
                client,
                {"document_name": "unattached.txt", "content": "unattached body"},
            ),
        ]
        assert all(upload.status_code == 200 for upload in uploads)
        shared_id = uploads[0].json()["document_id"]
        solo_id = uploads[1].json()["document_id"]
        unattached_id = uploads[2].json()["document_id"]
        assert len({shared_id, solo_id, unattached_id}) == 3
        assert all(
            set(upload.json()) == {"document_id", "document_name"} for upload in uploads
        )
        with Database(path).transaction(write=True) as connection:
            create_chat(
                connection,
                "first",
                HistoryMessage(
                    message_id="first",
                    role="user",
                    content="question",
                    created_at="2026-11-10T09:00:00Z",
                    documents=[
                        {"document_id": shared_id, "document_name": "shared.txt"},
                        {"document_id": solo_id, "document_name": "solo.txt"},
                    ],
                ),
            )
            create_chat(
                connection,
                "second",
                HistoryMessage(
                    message_id="second",
                    role="user",
                    content="follow-up",
                    created_at="2026-11-10T09:05:00Z",
                    documents=[
                        {"document_id": shared_id, "document_name": "shared.txt"}
                    ],
                ),
            )
        lookup = client.app.state.document_lookup

        # Deleting one of two chats keeps a document another chat still uses.
        response = client.delete("/api/v1/chats/first", headers=AUTH)
        assert (response.status_code, response.content) == (204, b"")
        kept = run(lookup.resolve([shared_id]))[0]
        assert (kept.document_name, kept.content) == (
            "shared.txt",
            "Straße shared body",
        )
        assert run(lookup.search([shared_id], "STRASSE shared")) == [kept]
        # The solo upload had its last stored chat reference deleted with the chat.
        with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
            run(lookup.resolve([solo_id]))
        # An upload never attached to a chat is untouched by chat deletion.
        orphan = run(lookup.resolve([unattached_id]))[0]
        assert (orphan.document_name, orphan.content) == (
            "unattached.txt",
            "unattached body",
        )
        assert run(lookup.resolve([unattached_id, shared_id, unattached_id])) == [
            orphan,
            kept,
            orphan,
        ]
        with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
            run(lookup.resolve([unattached_id, "' OR 1=1 --"]))
        response = client.get("/api/v1/chats/first/messages", headers=AUTH)
        assert (response.status_code, response.content) == (
            404,
            b'{"detail":"Chat not found"}',
        )
        response = client.get("/api/v1/chats/second/messages", headers=AUTH)
        assert (response.status_code, response.json()) == (
            200,
            [
                HistoryMessage(
                    message_id="second",
                    role="user",
                    content="follow-up",
                    created_at="2026-11-10T09:05:00Z",
                    documents=[
                        {"document_id": shared_id, "document_name": "shared.txt"}
                    ],
                ).model_dump(mode="json")
            ],
        )

        # Deleting the final chat removes the last reference and the text with it.
        response = client.delete("/api/v1/chats/second", headers=AUTH)
        assert (response.status_code, response.content) == (204, b"")
        with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
            run(lookup.resolve([shared_id]))
        # A 404 on an already deleted chat must not delete anything else.
        response = client.delete("/api/v1/chats/second", headers=AUTH)
        assert (response.status_code, response.content) == (
            404,
            b'{"detail":"Chat not found"}',
        )
        assert run(lookup.resolve([unattached_id])) == [orphan]


def test_failed_chat_deletion_rolls_back_document_text_removal(path):
    with client_for(path) as client:
        saved = post(client, {"document_name": "notes.txt", "content": "rollback body"})
        assert saved.status_code == 200
        document_id = saved.json()["document_id"]
        message = HistoryMessage(
            message_id="first",
            role="user",
            content="question",
            created_at="2026-11-10T09:00:00Z",
            documents=[{"document_id": document_id, "document_name": "notes.txt"}],
        )
        with Database(path).transaction(write=True) as connection:
            create_chat(connection, "chat", message)
            connection.execute("""
                CREATE TRIGGER reject_document_removal AFTER DELETE ON message_documents
                BEGIN SELECT RAISE(FAIL, 'private storage diagnostic'); END
                """)
        lookup = client.app.state.document_lookup
        response = client.delete("/api/v1/chats/chat", headers=AUTH)
        assert (response.status_code, response.content) == (
            503,
            b'{"detail":"History service unavailable"}',
        )
        # The rolled-back deletion restores chat, message, and document text.
        assert run(lookup.resolve([document_id]))[0].content == "rollback body"
        response = client.get("/api/v1/chats/chat/messages", headers=AUTH)
        assert (response.status_code, response.json()) == (
            200,
            [message.model_dump(mode="json")],
        )
        # Normal last-reference deletion after the trigger is gone is covered by
        # the first test; a follow-up write here would race the aborted
        # statement's lock release, which no product code path ever needs.


def test_deleting_a_legacy_chat_keeps_its_unstored_attachment_snapshot_rule(path):
    path.parent.mkdir(mode=0o700)
    path.touch(mode=0o600)
    message = HistoryMessage(
        message_id="first",
        role="user",
        content="legacy",
        created_at="2026-11-10T09:00:00Z",
        documents=[{"document_id": "legacy-id", "document_name": "original"}],
    )
    with closing(sqlite3.connect(path)) as connection, connection:
        for statement in SCHEMA_V1:
            connection.execute(statement)
        connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        connection.execute("PRAGMA user_version = 1")
        create_chat(connection, "legacy", message)
    with client_for(path) as client:
        response = client.delete("/api/v1/chats/legacy", headers=AUTH)
        assert (response.status_code, response.content) == (204, b"")
        # Legacy references without stored text are neither converted nor restored.
        with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
            run(client.app.state.document_lookup.resolve(["legacy-id"]))
        response = client.get("/api/v1/chats/legacy/messages", headers=AUTH)
        assert (response.status_code, response.content) == (
            404,
            b'{"detail":"Chat not found"}',
        )
        assert client.get("/api/v1/chats", headers=AUTH).json() == []


def test_duplicate_document_id_preserves_original_record(path):
    database = Database(path)
    database.initialize()
    store = DocumentStore(database)
    original = Document("fixed-id", "original", "original text")
    store.insert(original)

    with pytest.raises(StorageUnavailable):
        store.insert(Document("fixed-id", "replacement", "replacement text"))

    assert store.fetch(("fixed-id",)) == {"fixed-id": original}


def test_rejected_documents_do_not_touch_database(path):
    with client_for(path) as client:
        before = path.read_bytes()
        for headers in (
            {},
            {"Authorization": "Bearer wrong"},
            list(AUTH.items()) * 2,
        ):
            response = post(client, headers=headers)
            assert (response.status_code, response.content) == (
                401,
                b'{"detail":"Profile authorization required"}',
            )
            assert response.headers["WWW-Authenticate"] == "Bearer"
            assert path.read_bytes() == before
        for payload in (
            {},
            {**PAYLOAD, "path": "/host/secret"},
            {**PAYLOAD, "content": " "},
            {**PAYLOAD, "content": "x" * 1_000_001},
            {**PAYLOAD, "content": None},
            {**PAYLOAD, "document_name": "x" * 256},
            {**PAYLOAD, "document_name": 7},
        ):
            response = post(client, payload)
            assert (response.status_code, response.content) == INVALID
            assert path.read_bytes() == before
        response = client.post(
            PATH, content="{", headers={**AUTH, "Content-Type": "application/json"}
        )
        assert (response.status_code, response.content) == INVALID
        assert path.read_bytes() == before


def test_documents_fail_closed_without_configuration_or_storage(path):
    with client_for(path, token=None) as client:
        before = path.read_bytes()
        response = post(client)
        assert (response.status_code, response.content) == UNAVAILABLE
        assert path.read_bytes() == before
    with client_for(path) as client:
        saved = path.rename(path.with_suffix(".saved"))
        before = saved.read_bytes()
        response = post(client)
        assert (response.status_code, response.content) == UNAVAILABLE
        assert not path.exists() and saved.read_bytes() == before
        response = client.get("/api/v1/health")
        assert (response.status_code, response.content) == (200, b'{"status":"ok"}')


@pytest.mark.parametrize("valid_schema", [True, False])
def test_v1_migration_preserves_prior_profile_or_rejects_unchanged(path, valid_schema):
    path.parent.mkdir(mode=0o700)
    path.touch(mode=0o600)
    message = HistoryMessage(
        message_id="first",
        role="user",
        content="legacy",
        created_at="2026-11-10T09:00:00Z",
        documents=[{"document_id": " legacy id ", "document_name": "original"}],
    )
    with closing(sqlite3.connect(path)) as connection, connection:
        for statement in SCHEMA_V1:
            connection.execute(statement)
        connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        connection.execute("PRAGMA user_version = 1")
        connection.execute(
            "UPDATE settings SET provider = 'anthropic', model = 'old model'"
        )
        create_chat(connection, "legacy", message)
        if not valid_schema:
            connection.execute("DROP INDEX messages_by_chat")
    before = path.read_bytes()
    with client_for(path) as client:
        response = client.get("/api/v1/settings", headers=AUTH)
        if not valid_schema:
            assert (response.status_code, response.content) == (
                503,
                b'{"detail":"Settings service unavailable"}',
            )
            response = post(client)
            assert (response.status_code, response.content) == UNAVAILABLE
            assert path.read_bytes() == before
        else:
            assert (response.status_code, response.json()) == (
                200,
                {"provider": "anthropic", "model": "old model"},
            )
            response = client.get("/api/v1/chats/legacy/messages", headers=AUTH)
            assert (response.status_code, response.json()) == (
                200,
                [message.model_dump(mode="json")],
            )
            with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
                run(client.app.state.document_lookup.resolve([" legacy id "]))
            assert post(client).status_code == 200
        response = client.get("/api/v1/health")
        assert (response.status_code, response.content) == (200, b'{"status":"ok"}')
