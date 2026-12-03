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


def test_document_persists_and_survives_chat_deletion(path):
    with client_for(path) as client:
        first = post(client)
        second = post(client, {**PAYLOAD, "content": "Other"})
        assert first.status_code == second.status_code == 200
        documents = [first.json(), second.json()]
        ids = [body["document_id"] for body in documents]
        assert len(set(ids)) == 2
        for body, document_id in zip(documents, ids, strict=True):
            assert 1 <= len(document_id) <= 128 and document_id.strip()
            assert body == {
                "document_id": document_id,
                "document_name": PAYLOAD["document_name"],
            }
        message = HistoryMessage(
            message_id="first",
            role="user",
            content="question",
            created_at="2026-11-10T09:00:00Z",
            documents=documents,
        )
        with Database(path).transaction(write=True) as connection:
            create_chat(connection, "chat", message)
        response = client.delete("/api/v1/chats/chat", headers=AUTH)
        assert (response.status_code, response.content) == (204, b"")
    with client_for(path) as client:
        lookup = client.app.state.document_lookup
        requested = [ids[1], ids[0], ids[1]]
        records = run(lookup.resolve(requested))
        assert [record.document_id for record in records] == requested
        assert [record.content for record in records] == [
            "Other",
            PAYLOAD["content"],
            "Other",
        ]
        assert all(
            record.document_name == PAYLOAD["document_name"] for record in records
        )
        assert run(lookup.search([ids[1]], "STRASSE")) == []
        assert run(lookup.search(requested, "STRASSE %_")) == [records[1]]
        assert run(lookup.search([], "Other")) == []
        with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
            run(lookup.resolve([ids[0], "' OR 1=1 --"]))
        response = client.get("/api/v1/chats/chat/messages", headers=AUTH)
        assert (response.status_code, response.content) == (
            404,
            b'{"detail":"Chat not found"}',
        )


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
