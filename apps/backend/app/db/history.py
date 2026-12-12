from sqlite3 import Connection, IntegrityError
from typing import Any

from app.db.sqlite import Database
from app.domain import HistoryMessage
from app.services import StorageUnavailable
from app.services.documents import UnknownDocument
from app.services.history import ChatNotFound


def create_chat(
    connection: Connection, chat_id: str, first_message: HistoryMessage
) -> None:
    timestamp = timestamp_text(first_message)
    connection.execute(
        "INSERT INTO chats VALUES (?, ?, ?, ?)",
        (chat_id, first_message.content[:80], timestamp, timestamp),
    )
    append_message(connection, chat_id, first_message)


def timestamp_text(message: HistoryMessage) -> str:
    # Boundary dates are normalized to UTC; fixed precision preserves text order.
    return message.created_at.isoformat(timespec="microseconds")


def append_message(
    connection: Connection, chat_id: str, message: HistoryMessage
) -> None:
    timestamp = timestamp_text(message)
    connection.execute(
        "INSERT INTO messages VALUES (?, ?, ?, ?, ?)",
        (message.message_id, chat_id, message.role, message.content, timestamp),
    )
    connection.executemany(
        "INSERT INTO message_documents VALUES (?, ?, ?, ?)",
        (
            (message.message_id, index, document.document_id, document.document_name)
            for index, document in enumerate(message.documents)
        ),
    )
    connection.execute(
        "UPDATE chats SET updated_at = max(updated_at, ?) WHERE chat_id = ?",
        (timestamp, chat_id),
    )


def documents_exist(connection: Connection, message: HistoryMessage) -> bool:
    ids = {document.document_id for document in message.documents}
    return all(
        connection.execute(
            "SELECT 1 FROM documents WHERE document_id = ?", (document_id,)
        ).fetchone()
        for document_id in ids
    )


def chat_exists(connection: Connection, chat_id: str) -> bool:
    row = connection.execute(
        "SELECT 1 FROM chats WHERE chat_id = ?", (chat_id,)
    ).fetchone()
    return row is not None


def load_messages(connection: Connection, chat_id: str) -> dict[str, dict[str, Any]]:
    return {
        row["message_id"]: dict(row, documents=[])
        for row in connection.execute(
            """
            SELECT message_id, role, content, created_at FROM messages
            WHERE chat_id = ? ORDER BY rowid
            """,
            (chat_id,),
        )
    }


def attach_documents(
    connection: Connection, chat_id: str, messages: dict[str, dict[str, Any]]
) -> None:
    for row in connection.execute(
        """
        SELECT d.message_id, d.document_id, d.document_name
        FROM message_documents AS d JOIN messages AS m USING (message_id)
        WHERE m.chat_id = ? ORDER BY d.position
        """,
        (chat_id,),
    ):
        messages[row["message_id"]]["documents"].append(
            {"document_id": row["document_id"], "document_name": row["document_name"]}
        )


class HistoryStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def list_chats(self) -> list[dict[str, Any]]:
        with self.database.transaction() as connection:
            rows = connection.execute("SELECT * FROM chats ORDER BY rowid")
            return [dict(row) for row in rows]

    def messages(self, chat_id: str) -> list[dict[str, Any]] | None:
        with self.database.transaction() as connection:
            if not chat_exists(connection, chat_id):
                return None
            messages = load_messages(connection, chat_id)
            attach_documents(connection, chat_id, messages)
            return list(messages.values())

    def save_turn(
        self,
        chat_id: str,
        new_chat: bool,
        user: HistoryMessage,
        assistant: HistoryMessage,
    ) -> None:
        try:
            with self.database.transaction(write=True) as connection:
                # A concurrent chat deletion may have removed a last-reference
                # document after this turn resolved it; this write transaction
                # serializes with that delete, so never save a dangling reference.
                if not documents_exist(connection, user):
                    raise UnknownDocument
                if new_chat:
                    create_chat(connection, chat_id, user)
                else:
                    if not chat_exists(connection, chat_id):
                        raise ChatNotFound
                    append_message(connection, chat_id, user)
                append_message(connection, chat_id, assistant)
        except IntegrityError:
            raise StorageUnavailable from None

    def delete(self, chat_id: str) -> bool:
        try:
            with self.database.transaction(write=True) as connection:
                # Document text lives only while some chat still references it.
                # Materialize this chat's last-reference IDs first: the DELETE
                # cascades away the rows the query reads. Unattached uploads
                # never appear here, and a missing chat (404) deletes nothing.
                last_ids = [
                    row[0]
                    for row in connection.execute(
                        """
                        SELECT DISTINCT md.document_id FROM message_documents AS md
                        JOIN messages AS m USING (message_id)
                        WHERE m.chat_id = ? AND NOT EXISTS (
                            SELECT 1 FROM message_documents AS other
                            JOIN messages AS other_chat USING (message_id)
                            WHERE other.document_id = md.document_id
                            AND other_chat.chat_id != ?
                        )
                        """,
                        (chat_id, chat_id),
                    )
                ]
                cursor = connection.execute(
                    "DELETE FROM chats WHERE chat_id = ?", (chat_id,)
                )
                deleted = cursor.rowcount == 1
                if deleted:
                    connection.executemany(
                        "DELETE FROM documents WHERE document_id = ?",
                        ((document_id,) for document_id in last_ids),
                    )
                return deleted
        except IntegrityError:
            raise StorageUnavailable from None
