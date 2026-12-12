from asyncio import run
from unittest.mock import Mock

import pytest

from app.services.documents import Document, DocumentRepository, LocalDocuments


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
