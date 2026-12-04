"""Retrieval pipeline: load, chunk, embed and search document text.

``RagPipeline`` is the entry point for services; the stage protocols are exported
so callers can substitute an implementation without importing a backend.
"""

from app.rag.chunker import Chunk, Chunker, RecursiveTextChunker
from app.rag.embedding import Embedder, EmbeddingUnavailable, Qwen3Embedder
from app.rag.loader import DocumentRejected, LoadedDocument, load_document
from app.rag.pipeline import IndexedDocument, RagPipeline
from app.rag.vectordb import (
    ChromaVectorStore,
    SearchHit,
    VectorStore,
    VectorStoreUnavailable,
)

__all__ = [
    "Chunk",
    "Chunker",
    "ChromaVectorStore",
    "DocumentRejected",
    "Embedder",
    "EmbeddingUnavailable",
    "IndexedDocument",
    "LoadedDocument",
    "Qwen3Embedder",
    "RagPipeline",
    "RecursiveTextChunker",
    "SearchHit",
    "VectorStore",
    "VectorStoreUnavailable",
    "load_document",
]
