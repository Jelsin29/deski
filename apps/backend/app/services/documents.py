from asyncio import to_thread
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol
from uuid import uuid4


@dataclass(frozen=True, slots=True)
class Document:
    document_id: str
    document_name: str
    content: str


class UnknownDocument(Exception):
    def __init__(self) -> None:
        super().__init__("Unknown document ID")


class DocumentRepository(Protocol):
    def insert(self, document: Document) -> None: ...

    def fetch(self, document_ids: tuple[str, ...]) -> Mapping[str, Document]: ...


class LocalDocuments:
    def __init__(self, repository: DocumentRepository) -> None:
        self.repository = repository

    async def create(self, document_name: str, content: str) -> str:
        document = Document(uuid4().hex, document_name, content)
        await to_thread(self.repository.insert, document)
        return document.document_id

    async def resolve(self, document_ids: Sequence[str]) -> list[Document]:
        selection = tuple(document_ids)
        if not selection:
            return []
        unique_ids = tuple(dict.fromkeys(selection))
        records = await to_thread(self.repository.fetch, unique_ids)
        try:
            return [records[document_id] for document_id in selection]
        except KeyError:
            raise UnknownDocument from None

    async def search(self, document_ids: Sequence[str], query: str) -> list[Document]:
        selected = await self.resolve(document_ids)
        if not query.strip():
            return []
        needle = query.casefold()
        return [record for record in selected if needle in record.content.casefold()]
