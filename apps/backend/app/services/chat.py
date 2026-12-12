from asyncio import to_thread
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Mapping
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import UTC, datetime
from json import dumps
from typing import Protocol
from uuid import uuid4

from anyio.lowlevel import checkpoint
from pydantic import ValidationError

from app.domain import (
    HISTORY_CHAR_BUDGET,
    MAX_ASSISTANT_CHARS,
    ChatRequest,
    ChatResponse,
    ChatStreamEvent,
    HistoryMessage,
    Provider,
    StreamDelta,
    StreamDone,
    StreamStart,
)
from app.services.credentials import ProviderCredentials
from app.services.documents import Document, LocalDocuments
from app.services.history import LocalHistory
from app.services.settings import LocalSettings


class ChatUnavailable(Exception):
    """Chat cannot safely proceed; details stay generic to the client."""


class CredentialUnavailable(ChatUnavailable):
    """The selected provider has no configured credential; safe to act on."""


class ChatProvider(Protocol):
    async def complete(
        self, *, model: str, messages: list[dict[str, str]], credential: str
    ) -> str: ...

    def stream(
        self, *, model: str, messages: list[dict[str, str]], credential: str
    ) -> AbstractAsyncContextManager[AsyncIterator[str]]: ...


class TurnStore(Protocol):
    def save_turn(
        self,
        chat_id: str,
        new_chat: bool,
        user: HistoryMessage,
        assistant: HistoryMessage,
    ) -> None: ...


@dataclass(frozen=True)
class PreparedTurn:
    chat_id: str
    new_chat: bool
    request: ChatRequest
    documents: list[Document]
    messages: list[dict[str, str]]
    model: str
    provider: Provider


def _with_attachments(message: str, documents: list[Document]) -> str:
    if not documents:
        return message
    attachments = [
        {"document_name": document.document_name, "content": document.content}
        for document in documents
    ]
    return (
        message
        + "\n\nAttached documents (JSON):\n"
        + dumps(attachments, ensure_ascii=False)
    )


def recent_history(
    history: list[HistoryMessage], budget: int = HISTORY_CHAR_BUDGET
) -> list[HistoryMessage]:
    """Return the newest messages, oldest first, whose content fits ``budget``.

    Messages are taken from the newest backwards and the first one that does not
    fit ends the window, so the result is always a contiguous recent suffix. A
    single message larger than the budget is dropped whole, never truncated
    mid-text, and so is everything older than it. The window never opens with
    an assistant reply, because providers expect the conversation to start
    with a user turn.
    """
    used = 0
    start = len(history)
    while start > 0 and used + len(history[start - 1].content) <= budget:
        start -= 1
        used += len(history[start].content)
    while start < len(history) and history[start].role == "assistant":
        start += 1
    return history[start:]


def _history_messages(history: list[HistoryMessage]) -> list[dict[str, str]]:
    # LocalHistory already returns messages in chronological order.
    return [
        {"role": item.role, "content": item.content} for item in recent_history(history)
    ]


def _turn_messages(
    history: list[HistoryMessage], message: str, documents: list[Document]
) -> list[dict[str, str]]:
    user = {"role": "user", "content": _with_attachments(message, documents)}
    return [*_history_messages(history), user]


class LocalChat:
    def __init__(
        self,
        *,
        history: LocalHistory,
        turns: TurnStore,
        settings: LocalSettings,
        documents: LocalDocuments,
        credentials: Mapping[Provider, ProviderCredentials],
        providers: Mapping[Provider, ChatProvider],
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        new_id: Callable[[], str] = lambda: uuid4().hex,
    ) -> None:
        self.history = history
        self.turns = turns
        self.settings = settings
        self.documents = documents
        self.credentials = credentials
        self.providers = providers
        self.now = now
        self.new_id = new_id

    async def prepare(self, payload: ChatRequest) -> PreparedTurn:
        documents = await self.documents.resolve(payload.document_ids)
        history = (
            await self.history.messages(payload.chat_id)
            if payload.chat_id is not None
            else []
        )
        settings = await self.settings.get()
        return PreparedTurn(
            chat_id=payload.chat_id or self.new_id(),
            new_chat=payload.chat_id is None,
            request=payload,
            documents=documents,
            messages=_turn_messages(history, payload.message, documents),
            model=settings.model,
            provider=settings.provider,
        )

    def credential(self, provider: Provider) -> str:
        value = self.credentials[provider].current()
        if value is None:
            raise CredentialUnavailable
        return value

    async def finish(self, turn: PreparedTurn, content: str) -> ChatResponse:
        try:
            result = ChatResponse(
                chat_id=turn.chat_id, message_id=self.new_id(), message=content
            )
        except ValidationError:
            raise ChatUnavailable from None
        timestamp = self.now()
        user = HistoryMessage(
            message_id=self.new_id(),
            role="user",
            content=turn.request.message,
            created_at=timestamp,
            documents=[
                {
                    "document_id": document.document_id,
                    "document_name": document.document_name,
                }
                for document in turn.documents
            ],
        )
        assistant = HistoryMessage(
            message_id=result.message_id,
            role="assistant",
            content=result.message,
            created_at=timestamp,
            documents=[],
        )
        # Deliver pending cancellation before handing the complete turn to SQLite.
        await checkpoint()
        await to_thread(
            self.turns.save_turn,
            turn.chat_id,
            turn.new_chat,
            user,
            assistant,
        )
        return result

    async def send(self, payload: ChatRequest) -> ChatResponse:
        turn = await self.prepare(payload)
        content = await self.providers[turn.provider].complete(
            model=turn.model,
            messages=turn.messages,
            credential=self.credential(turn.provider),
        )
        return await self.finish(turn, content)

    async def open(self, payload: ChatRequest) -> AsyncGenerator[ChatStreamEvent, None]:
        turn = await self.prepare(payload)
        return self.produce(turn)

    async def produce(
        self, turn: PreparedTurn
    ) -> AsyncGenerator[ChatStreamEvent, None]:
        reply = ""
        async with self.providers[turn.provider].stream(
            model=turn.model,
            messages=turn.messages,
            credential=self.credential(turn.provider),
        ) as deltas:
            yield StreamStart(data={"chat_id": turn.chat_id})
            async for delta in deltas:
                if len(reply) + len(delta) > MAX_ASSISTANT_CHARS:
                    raise ChatUnavailable
                reply += delta
                yield StreamDelta(data={"text": delta})
        result = await self.finish(turn, reply)
        yield StreamDone(data={"message_id": result.message_id})
