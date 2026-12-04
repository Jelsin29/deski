"""Turn text into vectors so similarity becomes arithmetic.

Queries and documents are embedded through separate methods on purpose. Qwen3
embedding models are trained with an instruction prefix on the query side only;
embedding a question the same way as a passage measurably weakens retrieval.
Callers therefore cannot accidentally use one for the other.
"""

import asyncio
from collections.abc import Sequence
from typing import Protocol

DEFAULT_MODEL = "Qwen/Qwen3-Embedding-0.6B"
QUERY_PROMPT = "query"


class EmbeddingUnavailable(RuntimeError):
    """Raised when the embedding backend cannot be loaded or used."""


class Embedder(Protocol):
    @property
    def dimensions(self) -> int: ...

    async def embed_documents(self, texts: Sequence[str]) -> list[list[float]]: ...

    async def embed_query(self, text: str) -> list[float]: ...


class Qwen3Embedder:
    """Embedder backed by a local ``sentence-transformers`` Qwen3 model.

    The model is loaded on first use rather than in ``__init__`` so constructing
    the pipeline never blocks application startup or a test collection. Encoding
    is CPU-bound and releases no event loop time, so every call is moved to a
    worker thread: embedding inside the loop would stall unrelated requests.

    Vectors are L2-normalized, which lets a vector store compare them with a
    plain dot product and keeps cosine scores in a predictable range.
    """

    def __init__(self, model_name: str = DEFAULT_MODEL, batch_size: int = 16) -> None:
        if batch_size <= 0:
            raise ValueError("batch_size must be positive")
        self._model_name = model_name
        self._batch_size = batch_size
        self._model: object | None = None
        self._dimensions: int | None = None
        self._lock = asyncio.Lock()

    @property
    def dimensions(self) -> int:
        if self._dimensions is None:
            raise EmbeddingUnavailable(
                "Embedding dimensions are unknown until the model is loaded"
            )
        return self._dimensions

    async def _ensure_model(self) -> object:
        if self._model is not None:
            return self._model
        # Concurrent first requests must not each load the model.
        async with self._lock:
            if self._model is not None:
                return self._model
            try:
                self._model = await asyncio.to_thread(self._load)
            except Exception as error:  # noqa: BLE001 - reported as unavailable
                raise EmbeddingUnavailable(
                    f"Could not load embedding model {self._model_name}"
                ) from error
        return self._model

    def _load(self) -> object:
        from sentence_transformers import SentenceTransformer

        model = SentenceTransformer(self._model_name)
        self._dimensions = model.get_sentence_embedding_dimension()
        return model

    async def embed_documents(self, texts: Sequence[str]) -> list[list[float]]:
        if not texts:
            return []
        model = await self._ensure_model()
        return await asyncio.to_thread(self._encode, model, list(texts), None)

    async def embed_query(self, text: str) -> list[float]:
        if not text.strip():
            raise ValueError("Query text must not be blank")
        model = await self._ensure_model()
        vectors = await asyncio.to_thread(self._encode, model, [text], QUERY_PROMPT)
        return vectors[0]

    def _encode(
        self, model: object, texts: list[str], prompt_name: str | None
    ) -> list[list[float]]:
        options: dict[str, object] = {
            "batch_size": self._batch_size,
            "normalize_embeddings": True,
            "convert_to_numpy": True,
        }
        if prompt_name is not None:
            options["prompt_name"] = prompt_name
        try:
            vectors = model.encode(texts, **options)  # type: ignore[attr-defined]
        except Exception as error:  # noqa: BLE001 - reported as unavailable
            raise EmbeddingUnavailable("Embedding call failed") from error
        return [[float(value) for value in vector] for vector in vectors]
