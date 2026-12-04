from sqlite3 import Connection, IntegrityError
from typing import Any

from app.api.v1.contracts import HistoryMessage
from app.db.sqlite import Database
from app.services import StorageUnavailable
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


class HistoryStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def list_chats(self) -> list[dict[str, Any]]:
        with self.database.transaction() as connection:
            rows = connection.execute("SELECT * FROM chats ORDER BY rowid")
            return [dict(row) for row in rows]

    def messages(self, chat_id: str) -> list[dict[str, Any]] | None:
        with self.database.transaction() as connection:
            chat = connection.execute(
                "SELECT 1 FROM chats WHERE chat_id = ?", (chat_id,)
            ).fetchone()
            if chat is None:
                return None
            messages = {
                row["message_id"]: dict(row, documents=[])
                for row in connection.execute(
                    """
                    SELECT message_id, role, content, created_at FROM messages
                    WHERE chat_id = ? ORDER BY rowid
                    """,
                    (chat_id,),
                )
            }
            for row in connection.execute(
                """
                SELECT d.message_id, d.document_id, d.document_name
                FROM message_documents AS d JOIN messages AS m USING (message_id)
                WHERE m.chat_id = ? ORDER BY d.position
                """,
                (chat_id,),
            ):
                messages[row["message_id"]]["documents"].append(
                    {
                        "document_id": row["document_id"],
                        "document_name": row["document_name"],
                    }
                )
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
                if new_chat:
                    create_chat(connection, chat_id, user)
                else:
                    chat = connection.execute(
                        "SELECT 1 FROM chats WHERE chat_id = ?", (chat_id,)
                    ).fetchone()
                    if chat is None:
                        raise ChatNotFound
                    append_message(connection, chat_id, user)
                append_message(connection, chat_id, assistant)
        except IntegrityError:
            raise StorageUnavailable from None

    def delete(self, chat_id: str) -> bool:
        try:
            with self.database.transaction(write=True) as connection:
                cursor = connection.execute(
                    "DELETE FROM chats WHERE chat_id = ?", (chat_id,)
                )
                return cursor.rowcount == 1
        except IntegrityError:
            raise StorageUnavailable from None
