"""Compose loader, chunker, embedder and vector store into two operations.

Services call this module, never the parts directly: indexing and retrieval each
have to keep the four stages in step, and splitting that across call sites is how
a store ends up holding vectors from one model and queries from another.

The pipeline owns no transport and no persistence of its own. It depends on the
``Chunker``, ``Embedder`` and ``VectorStore`` protocols, so a caller can swap any
stage, and tests can run the real control flow without a model or a database.
"""

from collections.abc import Sequence
from dataclasses import dataclass

from app.rag.chunker import Chunker, RecursiveTextChunker
from app.rag.embedding import Embedder
from app.rag.loader import LoadedDocument, load_document
from app.rag.vectordb import SearchHit, VectorStore

DEFAULT_SEARCH_LIMIT = 5


@dataclass(frozen=True, slots=True)
class IndexedDocument:
    """Result of indexing one document."""

    document_id: str
    chunk_count: int


class RagPipeline:
    """Index documents and retrieve the passages closest to a question."""

    def __init__(
        self,
        embedder: Embedder,
        store: VectorStore,
        chunker: Chunker | None = None,
    ) -> None:
        self._embedder = embedder
        self._store = store
        self._chunker = chunker if chunker is not None else RecursiveTextChunker()

    async def index(self, document: LoadedDocument) -> IndexedDocument:
        """Replace a document's chunks in the store.

        Prepare the replacement before deleting old chunks so a failed embedding
        leaves the existing index intact. Remove the old chunks as a group to
        avoid leaving a stale tail when the replacement has fewer chunks.
        """
        chunks = self._chunker.split(document)
        if not chunks:
            await self._store.delete_document(document.document_id)
            return IndexedDocument(document.document_id, 0)

        vectors = await self._embedder.embed_documents([chunk.text for chunk in chunks])
        if len(vectors) != len(chunks):
            raise ValueError("Embedder returned a different number of vectors")

        await self._store.delete_document(document.document_id)
        await self._store.upsert(chunks, vectors)
        return IndexedDocument(document.document_id, len(chunks))

    async def index_text(
        self, document_id: str, document_name: str, content: str
    ) -> IndexedDocument:
        """Validate raw upload text, then index it."""
        return await self.index(load_document(document_id, document_name, content))

    async def search(
        self,
        question: str,
        limit: int = DEFAULT_SEARCH_LIMIT,
        document_ids: Sequence[str] | None = None,
    ) -> list[SearchHit]:
        """Return the passages closest to ``question``, best match first.

        ``document_ids`` scopes the search to the documents attached to a
        message. An empty sequence means no document was attached, which is not
        the same as searching everything, so it returns nothing rather than
        pulling in unrelated uploads.
        """
        if not question.strip():
            raise ValueError("Question must not be blank")
        if document_ids is not None and len(document_ids) == 0:
            return []

        vector = await self._embedder.embed_query(question)
        hits = await self._store.query(vector, limit, document_ids)
        return sorted(hits, key=lambda hit: hit.score, reverse=True)

    async def forget(self, document_id: str) -> None:
        """Drop one document's vectors, for example when a chat is deleted."""
        await self._store.delete_document(document_id)
