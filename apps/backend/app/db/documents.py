import sqlite3

from app.db.sqlite import Database
from app.services import StorageUnavailable
from app.services.documents import Document, DocumentAttached, DocumentNotFound


class DocumentStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def insert(self, document: Document) -> None:
        try:
            with self.database.transaction(write=True) as connection:
                connection.execute(
                    "INSERT INTO documents (document_id, document_name, content) "
                    "VALUES (?, ?, ?)",
                    (document.document_id, document.document_name, document.content),
                )
        except sqlite3.IntegrityError:
            raise StorageUnavailable from None

    def delete(self, document_id: str) -> None:
        try:
            with self.database.transaction(write=True) as connection:
                # Existence and references are read in the same write transaction
                # as the DELETE, so a concurrent turn cannot attach in between.
                exists = connection.execute(
                    "SELECT 1 FROM documents WHERE document_id = ?", (document_id,)
                ).fetchone()
                if exists is None:
                    raise DocumentNotFound
                attached = connection.execute(
                    "SELECT 1 FROM message_documents WHERE document_id = ?",
                    (document_id,),
                ).fetchone()
                if attached is not None:
                    raise DocumentAttached
                connection.execute(
                    "DELETE FROM documents WHERE document_id = ?", (document_id,)
                )
        except sqlite3.IntegrityError:
            raise StorageUnavailable from None

    def fetch(self, document_ids: tuple[str, ...]) -> dict[str, Document]:
        records = {}
        with self.database.transaction() as connection:
            # One bound ID per query avoids imposing an additional API count limit.
            for document_id in document_ids:
                row = connection.execute(
                    "SELECT document_id, document_name, content "
                    "FROM documents WHERE document_id = ?",
                    (document_id,),
                ).fetchone()
                if row is not None:
                    records[document_id] = Document(*row)
        return records
