import asyncio

import pytest

from app.db.documents import DocumentStore
from app.db.sqlite import Database
from app.services.documents import Document, LocalDocuments, UnknownDocument


@pytest.fixture
def store(database_path):
    database = Database(database_path)
    database.initialize()
    return DocumentStore(database)


@pytest.fixture
def documents(store):
    return LocalDocuments(store)


def test_resolve_matches_exact_ids_preserving_order_and_duplicates(store, documents):
    padded = Document(" A ", "Alpha", "first")
    lowercase = Document("a", "Beta", "second")
    store.insert(padded)
    store.insert(lowercase)

    resolved = asyncio.run(documents.resolve(["a", " A ", "a"]))

    assert resolved == [lowercase, padded, lowercase]


def test_resolving_no_ids_returns_no_documents(documents):
    assert asyncio.run(documents.resolve([])) == []


@pytest.mark.parametrize("unknown_id", ["missing", "' OR 1=1 --"])
def test_one_unknown_id_fails_the_whole_selection(store, documents, unknown_id):
    store.insert(Document("known", "Notes", "text"))

    with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
        asyncio.run(documents.resolve(["known", unknown_id]))


def test_a_created_document_takes_its_id_from_the_injected_generator(store):
    documents = LocalDocuments(store, new_id=lambda: "pinned-id")

    document_id = asyncio.run(documents.create("Notes", "text"))

    assert document_id == "pinned-id"
    assert asyncio.run(documents.resolve(["pinned-id"])) == [
        Document("pinned-id", "Notes", "text")
    ]
