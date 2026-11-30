"""Retrieval stages: load, chunk and embed document text.

Each stage is exported as a protocol alongside its implementation, so callers
can substitute one without importing a backend.
"""

from app.rag.chunker import Chunk, Chunker, RecursiveTextChunker
from app.rag.embedding import Embedder, EmbeddingUnavailable, Qwen3Embedder
from app.rag.loader import DocumentRejected, LoadedDocument, load_document

__all__ = [
    "Chunk",
    "Chunker",
    "DocumentRejected",
    "Embedder",
    "EmbeddingUnavailable",
    "LoadedDocument",
    "Qwen3Embedder",
    "RecursiveTextChunker",
    "load_document",
]
