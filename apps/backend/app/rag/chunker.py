"""Split document text into retrievable chunks.

Chunking is the first retrieval decision: a chunk is the smallest unit that can
be returned to the model, so it must stay small enough to be selective and large
enough to remain meaningful on its own. Overlap keeps a sentence that straddles a
boundary readable in at least one chunk.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Protocol

from app.rag.loader import LoadedDocument

DEFAULT_CHUNK_SIZE = 800
DEFAULT_CHUNK_OVERLAP = 120

# Coarse separators first: keeping paragraphs and lines intact produces chunks
# that read as prose, and the character split is only a last resort.
SEPARATORS = ("\n\n", "\n", ". ", " ", "")


@dataclass(frozen=True, slots=True)
class Chunk:
    """One retrievable span of a document."""

    document_id: str
    document_name: str
    position: int
    text: str

    @property
    def chunk_id(self) -> str:
        """Stable identifier, so re-indexing replaces rather than duplicates."""
        return f"{self.document_id}:{self.position}"


class Chunker(Protocol):
    def split(self, document: LoadedDocument) -> list[Chunk]:
        """Return this document's chunks at consecutive positions starting at zero."""
        ...


class RecursiveTextChunker:
    """Chunker backed by ``langchain-text-splitters``.

    The splitter is built once per instance and reused; it holds no per-document
    state. Construction imports the dependency lazily so importing this module
    stays cheap for callers that inject their own chunker.
    """

    def __init__(
        self,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
        chunk_overlap: int = DEFAULT_CHUNK_OVERLAP,
        separators: Iterable[str] = SEPARATORS,
    ) -> None:
        if chunk_size <= 0:
            raise ValueError("chunk_size must be positive")
        if not 0 <= chunk_overlap < chunk_size:
            raise ValueError("chunk_overlap must be smaller than chunk_size")

        from langchain_text_splitters import RecursiveCharacterTextSplitter

        self._splitter = RecursiveCharacterTextSplitter(
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
            separators=list(separators),
            keep_separator=True,
        )

    def split(self, document: LoadedDocument) -> list[Chunk]:
        pieces = self._splitter.split_text(document.text)
        return build_chunks(document, pieces)


def build_chunks(document: LoadedDocument, pieces: Iterable[str]) -> list[Chunk]:
    """Attach document identity and ordering to raw split text.

    Blank pieces are dropped: an empty chunk cannot be embedded meaningfully and
    would still occupy a retrieval slot. Positions are assigned after that filter
    so they stay contiguous.
    """
    chunks: list[Chunk] = []
    for piece in pieces:
        if not piece.strip():
            continue
        chunks.append(
            Chunk(
                document_id=document.document_id,
                document_name=document.document_name,
                position=len(chunks),
                text=piece,
            )
        )
    return chunks
