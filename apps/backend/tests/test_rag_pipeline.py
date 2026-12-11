import asyncio

import pytest

from app.rag.chunker import Chunk, build_chunks
from app.rag.loader import load_document
from app.rag.pipeline import RagPipeline
from app.rag.vectordb import SearchHit


class PipeChunker:
    """Splits on a marker, so chunk boundaries are explicit in each test."""

    def split(self, document):
        return build_chunks(document, document.text.split("|"))


class FakeEmbedder:
    def __init__(self, vectors=None):
        self.document_batches = []
        self.queries = []
        self._vectors = vectors

    @property
    def dimensions(self):
        return 3

    async def embed_documents(self, texts):
        self.document_batches.append(list(texts))
        if self._vectors is not None:
            return self._vectors
        return [[float(len(text)), 0.0, 0.0] for text in texts]

    async def embed_query(self, text):
        self.queries.append(text)
        return [1.0, 0.0, 0.0]


class FakeStore:
    def __init__(self, hits=None):
        self.calls = []
        self.stored = []
        self._hits = hits or []

    async def upsert(self, chunks, vectors):
        self.calls.append(("upsert", len(chunks)))
        self.stored = list(
            zip([chunk.chunk_id for chunk in chunks], vectors, strict=False)
        )

    async def query(self, vector, limit, document_ids=None):
        self.calls.append(("query", limit, tuple(document_ids or ())))
        return list(self._hits)

    async def delete_document(self, document_id, *, from_position=None):
        if from_position is None:
            self.calls.append(("delete", document_id))
        else:
            self.calls.append(("prune", document_id, from_position))


def document(text="bir|iki|uc"):
    return load_document("d_7", "notlar.md", text)


def hit(text, score, position=0):
    return SearchHit(chunk=Chunk("d_7", "notlar.md", position, text), score=score)


def test_index_chunks_embeds_and_stores():
    embedder, store = FakeEmbedder(), FakeStore()
    pipeline = RagPipeline(embedder, store, PipeChunker())

    indexed = asyncio.run(pipeline.index(document()))

    assert indexed.document_id == "d_7"
    assert indexed.chunk_count == 3
    assert embedder.document_batches == [["bir", "iki", "uc"]]
    assert [chunk_id for chunk_id, _ in store.stored] == [
        "d_7:0",
        "d_7:1",
        "d_7:2",
    ]


def test_index_writes_replacement_before_pruning_obsolete_tail():
    store = FakeStore()
    pipeline = RagPipeline(FakeEmbedder(), store, PipeChunker())
    asyncio.run(pipeline.index(document()))
    store.calls.clear()

    asyncio.run(pipeline.index(document("replacement")))

    assert store.calls == [("upsert", 1), ("prune", "d_7", 1)]


def test_index_does_not_delete_any_chunks_when_the_store_rejects_the_write():
    class FailingStore(FakeStore):
        async def upsert(self, chunks, vectors):
            raise RuntimeError("write failed")

    store = FailingStore()
    pipeline = RagPipeline(FakeEmbedder(), store, PipeChunker())

    with pytest.raises(RuntimeError, match="^write failed$"):
        asyncio.run(pipeline.index(document()))

    assert store.calls == []


def test_index_without_usable_chunks_still_clears_the_document():
    class EmptyChunker:
        def split(self, document):
            return []

    store = FakeStore()
    pipeline = RagPipeline(FakeEmbedder(), store, EmptyChunker())

    indexed = asyncio.run(pipeline.index(document()))

    assert indexed.chunk_count == 0
    assert store.calls == [("delete", "d_7")]


def test_index_leaves_existing_vectors_intact_when_embedding_fails():
    class FailingEmbedder(FakeEmbedder):
        async def embed_documents(self, texts):
            raise RuntimeError("embedding unavailable")

    store = FakeStore()
    original = RagPipeline(FakeEmbedder(), store, PipeChunker())
    asyncio.run(original.index(document()))
    store.calls.clear()
    replacement = RagPipeline(FailingEmbedder(), store, PipeChunker())

    with pytest.raises(RuntimeError, match="^embedding unavailable$"):
        asyncio.run(replacement.index(document("new text")))

    assert store.calls == []


def test_index_rejects_an_embedder_that_returns_the_wrong_count():
    embedder = FakeEmbedder(vectors=[[1.0, 0.0, 0.0]])
    store = FakeStore()
    pipeline = RagPipeline(embedder, store, PipeChunker())

    with pytest.raises(ValueError):
        asyncio.run(pipeline.index(document()))

    assert ("upsert", 3) not in store.calls


def test_index_text_validates_before_indexing():
    from app.rag.loader import DocumentRejected

    pipeline = RagPipeline(FakeEmbedder(), FakeStore(), PipeChunker())

    with pytest.raises(DocumentRejected):
        asyncio.run(pipeline.index_text("d_7", "notlar.md", "   "))


def test_search_returns_best_match_first():
    store = FakeStore([hit("uzak", 0.1, 0), hit("yakin", 0.9, 1)])
    pipeline = RagPipeline(FakeEmbedder(), store, PipeChunker())

    hits = asyncio.run(pipeline.search("soru"))

    assert [found.chunk.text for found in hits] == ["yakin", "uzak"]


def test_search_scopes_the_query_to_the_attached_documents():
    store = FakeStore([hit("govde", 0.5)])
    pipeline = RagPipeline(FakeEmbedder(), store, PipeChunker())

    asyncio.run(pipeline.search("soru", limit=3, document_ids=["d_7", "d_8"]))

    assert store.calls == [("query", 3, ("d_7", "d_8"))]


def test_search_with_no_attached_documents_does_not_reach_the_store():
    embedder, store = FakeEmbedder(), FakeStore([hit("govde", 0.5)])
    pipeline = RagPipeline(embedder, store, PipeChunker())

    # An empty attachment list means "nothing was attached", which must not
    # widen into a search across every uploaded document.
    assert asyncio.run(pipeline.search("soru", document_ids=[])) == []
    assert store.calls == []
    assert embedder.queries == []


def test_search_without_a_document_filter_searches_everything():
    store = FakeStore([hit("govde", 0.5)])
    pipeline = RagPipeline(FakeEmbedder(), store, PipeChunker())

    asyncio.run(pipeline.search("soru", limit=2))

    assert store.calls == [("query", 2, ())]


@pytest.mark.parametrize("question", ["", "   ", "\n\t"])
def test_search_rejects_a_blank_question(question):
    pipeline = RagPipeline(FakeEmbedder(), FakeStore(), PipeChunker())

    with pytest.raises(ValueError):
        asyncio.run(pipeline.search(question))


def test_forget_delegates_to_the_store():
    store = FakeStore()
    pipeline = RagPipeline(FakeEmbedder(), store, PipeChunker())

    asyncio.run(pipeline.forget("d_9"))

    assert store.calls == [("delete", "d_9")]
