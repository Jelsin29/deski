import sqlite3

from app.db.sqlite import Database
from app.services import StorageUnavailable
from app.services.documents import Document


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
