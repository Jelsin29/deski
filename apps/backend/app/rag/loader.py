"""Normalize uploaded document text before chunking.

The HTTP boundary accepts document text, never a filesystem path: the desktop
reads the file and sends its content. Nothing here opens files, and
``document_name`` stays a label. Bounds mirror ``api/v1/contracts.py`` so an
indexing call cannot accept text the API would reject.
"""

from dataclasses import dataclass

MAX_DOCUMENT_NAME = 255
MAX_CONTENT = 1_000_000
MAX_ID = 128


class DocumentRejected(ValueError):
    """Raised when document text cannot be indexed as supplied."""


@dataclass(frozen=True, slots=True)
class LoadedDocument:
    """Document text ready for chunking."""

    document_id: str
    document_name: str
    text: str


def _require(value: object, field: str, limit: int) -> str:
    if not isinstance(value, str):
        raise DocumentRejected(f"{field} must be a string")
    if not value.strip():
        raise DocumentRejected(f"{field} must not be blank")
    if len(value) > limit:
        raise DocumentRejected(f"{field} must be at most {limit} characters")
    return value


def load_document(document_id: str, document_name: str, content: str) -> LoadedDocument:
    """Validate and normalize one document's text.

    Line endings become ``\n`` and a leading byte-order mark is dropped so the
    same file indexes identically on Windows and macOS. Content is otherwise
    preserved: no trimming, lowercasing or whitespace collapsing, because the
    stored chunk text is what later reaches the model.
    """
    identifier = _require(document_id, "document_id", MAX_ID)
    name = _require(document_name, "document_name", MAX_DOCUMENT_NAME)
    text = _require(content, "content", MAX_CONTENT)

    normalized = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    if not normalized.strip():
        raise DocumentRejected("content must not be blank")

    return LoadedDocument(document_id=identifier, document_name=name, text=normalized)
