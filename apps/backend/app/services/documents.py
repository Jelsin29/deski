from asyncio import to_thread
from collections.abc import Callable, Mapping, Sequence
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
    def __init__(
        self,
        repository: DocumentRepository,
        new_id: Callable[[], str] = lambda: uuid4().hex,
    ) -> None:
        self.repository = repository
        self.new_id = new_id

    async def create(self, document_name: str, content: str) -> str:
        document = Document(self.new_id(), document_name, content)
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
