"""Store chunk vectors and answer nearest-neighbour queries.

This is the only part of the pipeline that keeps state on disk, and it keeps it
in its own Chroma directory rather than the application database: vectors are a
rebuildable index, not a system of record. Deleting the directory costs a
re-index, never user data.
"""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol

from app.rag.chunker import Chunk

DEFAULT_COLLECTION = "deski-documents"
# Cosine keeps scores comparable across chunks of very different lengths.
DISTANCE_SPACE = "cosine"


class VectorStoreUnavailable(RuntimeError):
    """Raised when the vector store cannot be opened or queried."""


@dataclass(frozen=True, slots=True)
class SearchHit:
    """One retrieved chunk and how close it was to the query."""

    chunk: Chunk
    score: float


class VectorStore(Protocol):
    async def upsert(
        self, chunks: Sequence[Chunk], vectors: Sequence[Sequence[float]]
    ) -> None: ...

    async def query(
        self,
        vector: Sequence[float],
        limit: int,
        document_ids: Sequence[str] | None = None,
    ) -> list[SearchHit]: ...

    async def delete_document(
        self, document_id: str, *, from_position: int | None = None
    ) -> None: ...


class ChromaVectorStore:
    """Vector store backed by a persistent local Chroma collection.

    Writes use ``upsert`` keyed by ``Chunk.chunk_id``, so re-indexing an edited
    document overwrites its chunks instead of leaving stale copies that would
    compete for retrieval slots. Chroma's client is synchronous, so every call
    runs in a worker thread.
    """

    def __init__(
        self, directory: str, collection_name: str = DEFAULT_COLLECTION
    ) -> None:
        self._directory = directory
        self._collection_name = collection_name
        self._collection: Any | None = None
        self._lock = asyncio.Lock()

    async def _ensure_collection(self) -> Any:
        if self._collection is not None:
            return self._collection
        async with self._lock:
            if self._collection is not None:
                return self._collection
            try:
                self._collection = await asyncio.to_thread(self._open)
            except Exception as error:  # noqa: BLE001 - reported as unavailable
                raise VectorStoreUnavailable(
                    "Could not open the vector store"
                ) from error
        return self._collection

    def _open(self) -> Any:
        import chromadb

        client = chromadb.PersistentClient(path=self._directory)
        return client.get_or_create_collection(
            name=self._collection_name,
            metadata={"hnsw:space": DISTANCE_SPACE},
        )

    async def upsert(
        self, chunks: Sequence[Chunk], vectors: Sequence[Sequence[float]]
    ) -> None:
        if len(chunks) != len(vectors):
            raise ValueError("Each chunk needs exactly one vector")
        if not chunks:
            return
        collection = await self._ensure_collection()
        payload = {
            "ids": [chunk.chunk_id for chunk in chunks],
            "embeddings": [list(vector) for vector in vectors],
            "documents": [chunk.text for chunk in chunks],
            "metadatas": [
                {
                    "document_id": chunk.document_id,
                    "document_name": chunk.document_name,
                    "position": chunk.position,
                }
                for chunk in chunks
            ],
        }
        try:
            await asyncio.to_thread(lambda: collection.upsert(**payload))
        except Exception as error:  # noqa: BLE001 - reported as unavailable
            raise VectorStoreUnavailable("Could not store vectors") from error

    async def query(
        self,
        vector: Sequence[float],
        limit: int,
        document_ids: Sequence[str] | None = None,
    ) -> list[SearchHit]:
        if limit <= 0:
            raise ValueError("limit must be positive")
        collection = await self._ensure_collection()

        options: dict[str, Any] = {
            "query_embeddings": [list(vector)],
            "n_results": limit,
            "include": ["documents", "metadatas", "distances"],
        }
        if document_ids:
            # Restricting to the documents attached to a message keeps unrelated
            # uploads out of the answer.
            options["where"] = {"document_id": {"$in": list(document_ids)}}

        try:
            result = await asyncio.to_thread(lambda: collection.query(**options))
        except Exception as error:  # noqa: BLE001 - reported as unavailable
            raise VectorStoreUnavailable("Could not query vectors") from error
        return parse_query_result(result)

    async def delete_document(
        self, document_id: str, *, from_position: int | None = None
    ) -> None:
        collection = await self._ensure_collection()
        where: dict[str, Any] = {"document_id": document_id}
        if from_position is not None:
            where = {"$and": [where, {"position": {"$gte": from_position}}]}
        try:
            await asyncio.to_thread(lambda: collection.delete(where=where))
        except Exception as error:  # noqa: BLE001 - reported as unavailable
            raise VectorStoreUnavailable("Could not delete vectors") from error


def _first_row(result: dict[str, Any], key: str, count: int) -> list[Any]:
    rows = result.get(key) or []
    if not rows:
        return [None] * count
    return list(rows[0])


def parse_query_result(result: dict[str, Any]) -> list[SearchHit]:
    """Convert one Chroma query response into hits, newest API shape tolerated.

    Chroma returns a list per query; only one query is ever sent. A cosine
    distance of 0 means identical, so similarity is ``1 - distance``. Rows with
    unusable metadata are skipped rather than guessed at: a wrong document label
    would be quoted back to the user as a source.
    """
    documents = list((result.get("documents") or [[]])[0])
    count = len(documents)
    metadatas = _first_row(result, "metadatas", count)
    distances = _first_row(result, "distances", count)

    hits: list[SearchHit] = []
    for text, metadata, distance in zip(documents, metadatas, distances, strict=False):
        if not isinstance(text, str) or not isinstance(metadata, dict):
            continue
        document_id = metadata.get("document_id")
        document_name = metadata.get("document_name")
        position = metadata.get("position")
        if not isinstance(document_id, str) or not isinstance(document_name, str):
            continue
        if not isinstance(position, int):
            continue
        score = 1.0 - float(distance) if distance is not None else 0.0
        hits.append(
            SearchHit(
                chunk=Chunk(
                    document_id=document_id,
                    document_name=document_name,
                    position=position,
                    text=text,
                ),
                score=score,
            )
        )
    return hits
