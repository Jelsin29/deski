from asyncio import run
from unittest.mock import Mock

import pytest

from app.services.documents import (
    Document,
    DocumentRepository,
    LocalDocuments,
    UnknownDocument,
)


@pytest.fixture
def documents():
    repository = Mock(spec=DocumentRepository)
    return repository, LocalDocuments(repository)


def test_resolve_uses_exact_ids_preserving_order_and_duplicates(documents):
    repository, service = documents
    a = Document(" A ", "Alpha", "first")
    b = Document("a", "Beta", "second")
    repository.fetch.return_value = {a.document_id: a, b.document_id: b}
    assert run(service.resolve(["a", " A ", "a"])) == [b, a, b]
    repository.fetch.assert_called_once_with(("a", " A "))
    assert run(service.resolve([])) == []
    assert repository.fetch.call_count == 1


def test_search_validates_the_whole_selection_even_if_query_is_blank(documents):
    repository, service = documents
    repository.fetch.return_value = {"a": Document("a", "name", "matches")}
    with pytest.raises(UnknownDocument, match="^Unknown document ID$"):
        run(service.search(["a", "private missing ID"], " "))
    repository.fetch.assert_called_once_with(("a", "private missing ID"))
    repository.insert.assert_not_called()


def test_search_matches_literal_content_not_labels_or_unselected_docs(documents):
    repository, service = documents
    match = Document("a", "name", "Straße %_")
    label = Document("b", "STRASSE %_", "not found")
    repository.fetch.return_value = {
        "a": match,
        "b": label,
        "c": Document("c", "unselected", match.content),
    }
    assert run(service.search(["b", "a", "a"], "STRASSE %_")) == [match, match]
    assert run(service.search(["a"], " \t ")) == []
    assert run(service.search(["b"], "%_")) == []
    assert run(service.search([], "STRASSE")) == []
