from asyncio import to_thread
from typing import Any, Protocol

from pydantic import TypeAdapter

from app.api.v1.contracts import ChatSummary, HistoryMessage


class ChatNotFound(Exception):
    pass


class HistoryRepository(Protocol):
    def list_chats(self) -> list[dict[str, Any]]: ...

    def messages(self, chat_id: str) -> list[dict[str, Any]] | None: ...

    def delete(self, chat_id: str) -> bool: ...


class LocalHistory:
    def __init__(self, repository: HistoryRepository) -> None:
        self.repository = repository

    async def list_chats(self) -> list[ChatSummary]:
        rows = await to_thread(self.repository.list_chats)
        chats = TypeAdapter(list[ChatSummary]).validate_python(rows)
        return sorted(chats, key=lambda chat: chat.updated_at, reverse=True)

    async def messages(self, chat_id: str) -> list[HistoryMessage]:
        rows = await to_thread(self.repository.messages, chat_id)
        if rows is None:
            raise ChatNotFound
        messages = TypeAdapter(list[HistoryMessage]).validate_python(rows)
        return sorted(messages, key=lambda message: message.created_at)

    async def delete(self, chat_id: str) -> None:
        if not await to_thread(self.repository.delete, chat_id):
            raise ChatNotFound
