import asyncio
import sys

import pytest

from app.rag.chunker import Chunk
from app.rag.vectordb import (
    ChromaVectorStore,
    VectorStoreUnavailable,
    parse_query_result,
)


def result(documents, metadatas, distances):
    return {
        "documents": [documents],
        "metadatas": [metadatas],
        "distances": [distances],
    }


def metadata(document_id="d_7", document_name="notlar.md", position=0):
    return {
        "document_id": document_id,
        "document_name": document_name,
        "position": position,
    }


def test_parse_query_result_converts_cosine_distance_to_similarity():
    hits = parse_query_result(result(["govde"], [metadata()], [0.25]))

    assert len(hits) == 1
    assert hits[0].score == pytest.approx(0.75)
    assert hits[0].chunk.text == "govde"
    assert hits[0].chunk.document_id == "d_7"
    assert hits[0].chunk.position == 0


def test_parse_query_result_handles_an_empty_response():
    assert parse_query_result({}) == []
    assert parse_query_result(result([], [], [])) == []


def test_parse_query_result_skips_rows_with_unusable_metadata():
    hits = parse_query_result(
        result(
            ["iyi", "kayip-isim", "kayip-pozisyon", "metadata-degil"],
            [
                metadata(),
                {"document_id": "d_8", "position": 1},
                metadata(position="ikinci"),
                "sozluk-degil",
            ],
            [0.1, 0.2, 0.3, 0.4],
        )
    )

    assert [hit.chunk.text for hit in hits] == ["iyi"]


def test_parse_query_result_skips_rows_whose_text_is_missing():
    hits = parse_query_result(result([None], [metadata()], [0.1]))

    assert hits == []


def test_parse_query_result_defaults_score_when_distance_is_absent():
    hits = parse_query_result({"documents": [["govde"]], "metadatas": [[metadata()]]})

    assert len(hits) == 1
    assert hits[0].score == 0.0


def test_query_rejects_a_non_positive_limit():
    store = ChromaVectorStore(directory="unused")

    with pytest.raises(ValueError):
        asyncio.run(store.query([0.1, 0.2], 0))


class FakeCollection:
    """Records calls and returns a canned query result."""

    def __init__(self, fail_on=None):
        self.calls = []
        self.fail_on = fail_on
        self.query_result = result(["govde"], [metadata()], [0.5])

    def _record(self, name, **kwargs):
        self.calls.append((name, kwargs))
        if self.fail_on == name:
            raise RuntimeError("chroma patladi")

    def upsert(self, **kwargs):
        self._record("upsert", **kwargs)

    def query(self, **kwargs):
        self._record("query", **kwargs)
        return self.query_result

    def delete(self, **kwargs):
        self._record("delete", **kwargs)


class FakeChroma:
    """Stands in for the optional ``chromadb`` package."""

    def __init__(self, collection):
        self.collection = collection
        self.clients = []
        self.opened = []

    def PersistentClient(self, path):  # noqa: N802 - mirrors the chromadb API
        self.clients.append(path)
        return self

    def get_or_create_collection(self, name, metadata):
        self.opened.append((name, metadata))
        return self.collection


@pytest.fixture
def chroma(monkeypatch):
    fake = FakeChroma(FakeCollection())
    monkeypatch.setitem(sys.modules, "chromadb", fake)
    return fake


def chunks(count=2):
    return [
        Chunk("d_7", "notlar.md", position, f"govde {position}")
        for position in range(count)
    ]


def test_pruning_matches_only_the_obsolete_tail_of_the_document(chroma):
    store = ChromaVectorStore(directory="unused")

    asyncio.run(store.delete_document("d_7", from_position=2))

    assert chroma.collection.calls == [
        (
            "delete",
            {"where": {"$and": [{"document_id": "d_7"}, {"position": {"$gte": 2}}]}},
        )
    ]


def test_the_collection_is_opened_once_with_cosine_space(chroma):
    store = ChromaVectorStore(directory="/tmp/index", collection_name="koleksiyon")

    async def use_twice():
        await store.delete_document("d_7")
        await store.delete_document("d_8")

    asyncio.run(use_twice())

    assert chroma.clients == ["/tmp/index"]
    assert chroma.opened == [("koleksiyon", {"hnsw:space": "cosine"})]


def test_the_collection_is_opened_once_across_concurrent_calls(chroma):
    store = ChromaVectorStore(directory="/tmp/index")

    async def use_together():
        await asyncio.gather(*(store.delete_document(f"d_{n}") for n in range(3)))

    asyncio.run(use_together())

    assert len(chroma.opened) == 1
    assert len(chroma.collection.calls) == 3


def test_an_unavailable_backend_is_reported_as_unavailable(monkeypatch):
    monkeypatch.setitem(sys.modules, "chromadb", None)
    store = ChromaVectorStore(directory="/tmp/index")

    with pytest.raises(VectorStoreUnavailable, match="open the vector store"):
        asyncio.run(store.delete_document("d_7"))


def test_upsert_stores_chunks_keyed_by_chunk_id(chroma):
    store = ChromaVectorStore(directory="/tmp/index")

    asyncio.run(store.upsert(chunks(), [(0.1, 0.2), (0.3, 0.4)]))

    assert chroma.collection.calls == [
        (
            "upsert",
            {
                "ids": ["d_7:0", "d_7:1"],
                "embeddings": [[0.1, 0.2], [0.3, 0.4]],
                "documents": ["govde 0", "govde 1"],
                "metadatas": [
                    {"document_id": "d_7", "document_name": "notlar.md", "position": 0},
                    {"document_id": "d_7", "document_name": "notlar.md", "position": 1},
                ],
            },
        )
    ]


def test_upsert_rejects_mismatched_vectors_without_opening_the_store(chroma):
    store = ChromaVectorStore(directory="/tmp/index")

    with pytest.raises(ValueError, match="exactly one vector"):
        asyncio.run(store.upsert(chunks(2), [(0.1, 0.2)]))

    assert chroma.opened == []


def test_upsert_of_nothing_never_opens_the_store(chroma):
    store = ChromaVectorStore(directory="/tmp/index")

    asyncio.run(store.upsert([], []))

    assert chroma.opened == []


def test_a_failing_upsert_is_reported_as_unavailable(chroma):
    chroma.collection.fail_on = "upsert"
    store = ChromaVectorStore(directory="/tmp/index")

    with pytest.raises(VectorStoreUnavailable, match="store vectors"):
        asyncio.run(store.upsert(chunks(1), [(0.1, 0.2)]))


def test_query_returns_parsed_hits_across_all_documents(chroma):
    store = ChromaVectorStore(directory="/tmp/index")

    hits = asyncio.run(store.query((0.1, 0.2), 3))

    assert [(hit.chunk.text, hit.score) for hit in hits] == [("govde", 0.5)]
    assert chroma.collection.calls == [
        (
            "query",
            {
                "query_embeddings": [[0.1, 0.2]],
                "n_results": 3,
                "include": ["documents", "metadatas", "distances"],
            },
        )
    ]


def test_query_can_be_restricted_to_documents(chroma):
    store = ChromaVectorStore(directory="/tmp/index")

    asyncio.run(store.query([0.1], 1, document_ids=["d_7", "d_8"]))

    options = chroma.collection.calls[0][1]
    assert options["where"] == {"document_id": {"$in": ["d_7", "d_8"]}}


def test_a_failing_query_is_reported_as_unavailable(chroma):
    chroma.collection.fail_on = "query"
    store = ChromaVectorStore(directory="/tmp/index")

    with pytest.raises(VectorStoreUnavailable, match="query vectors"):
        asyncio.run(store.query([0.1], 1))


def test_delete_document_removes_only_that_documents_vectors(chroma):
    store = ChromaVectorStore(directory="/tmp/index")

    asyncio.run(store.delete_document("d_7"))

    assert chroma.collection.calls == [("delete", {"where": {"document_id": "d_7"}})]


def test_a_failing_delete_is_reported_as_unavailable(chroma):
    chroma.collection.fail_on = "delete"
    store = ChromaVectorStore(directory="/tmp/index")

    with pytest.raises(VectorStoreUnavailable, match="delete vectors"):
        asyncio.run(store.delete_document("d_7"))
