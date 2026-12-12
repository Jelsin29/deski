"""LocalChat's injected clock and id source, over a real database."""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from itertools import count

import pytest

from app.db.documents import DocumentStore
from app.db.history import HistoryStore
from app.db.settings import SettingsStore
from app.db.sqlite import Database
from app.domain import ChatRequest, Provider
from app.services.chat import LocalChat
from app.services.credentials import ProviderCredentials
from app.services.documents import LocalDocuments
from app.services.history import LocalHistory
from app.services.settings import LocalSettings

MOMENT = datetime(2026, 11, 10, 9, 30, tzinfo=UTC)


class CannedProvider:
    async def complete(self, *, model, messages, credential):
        return "answer"

    @asynccontextmanager
    async def stream(self, *, model, messages, credential):
        async def deltas():
            yield "an"
            yield "swer"

        yield deltas()


@pytest.fixture
def chat(database_path):
    database = Database(database_path)
    database.initialize()
    turns = HistoryStore(database)
    credentials = {provider: ProviderCredentials() for provider in Provider}
    credentials[Provider.openai].replace("fixture-key")
    ids = count(1)
    return LocalChat(
        history=LocalHistory(turns),
        turns=turns,
        settings=LocalSettings(SettingsStore(database)),
        documents=LocalDocuments(DocumentStore(database)),
        credentials=credentials,
        providers={provider: CannedProvider() for provider in Provider},
        now=lambda: MOMENT,
        new_id=lambda: f"id-{next(ids)}",
    ), LocalHistory(turns)


def test_a_turn_uses_the_injected_ids_and_timestamp(chat):
    service, history = chat

    response = asyncio.run(service.send(ChatRequest(message="question")))
    stored = asyncio.run(history.messages(response.chat_id))

    assert (response.chat_id, response.message_id) == ("id-1", "id-2")
    assert [(m.message_id, m.role, m.created_at) for m in stored] == [
        ("id-3", "user", MOMENT),
        ("id-2", "assistant", MOMENT),
    ]


def test_a_streamed_turn_uses_the_injected_ids(chat):
    service, _ = chat

    async def events():
        return [event async for event in await service.open(ChatRequest(message="q"))]

    start, *_, done = asyncio.run(events())

    assert start.data.chat_id == "id-1"
    assert done.data.message_id == "id-2"


class RecordingTurns:
    """Delegates to the real store and records whether each turn began a chat."""

    def __init__(self, store):
        self.store = store
        self.began_chat = []

    def save_turn(self, chat_id, new_chat, user, assistant):
        self.began_chat.append(new_chat)
        self.store.save_turn(chat_id, new_chat, user, assistant)


@pytest.mark.parametrize("streamed", [False, True])
def test_only_a_turn_without_a_chat_id_creates_a_chat(chat, streamed):
    service, history = chat
    service.turns = recorder = RecordingTurns(service.turns)

    async def turn(payload):
        if streamed:
            return [event async for event in await service.open(payload)]
        return await service.send(payload)

    asyncio.run(turn(ChatRequest(message="first")))
    asyncio.run(turn(ChatRequest(chat_id="id-1", message="second")))

    assert recorder.began_chat == [True, False]
    assert len(asyncio.run(history.messages("id-1"))) == 4
