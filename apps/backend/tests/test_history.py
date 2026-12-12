"""History routes over fake services, and the history service over a real store."""

import asyncio

import pytest

from app.api.v1.contracts import HistoryMessage
from app.api.v1.dependencies import get_history_service
from app.db.history import HistoryStore, append_message, create_chat
from app.db.sqlite import Database
from app.services.history import ChatNotFound, LocalHistory

SUMMARY = {
    "chat_id": "c",
    "title": "",
    "created_at": "2026-11-10T09:00:00Z",
    "updated_at": "2026-11-10T09:30:00Z",
}
USER_MESSAGE = {
    "message_id": "m1",
    "role": "user",
    "content": "Question",
    "created_at": "2026-11-10T09:29:00Z",
    "documents": [{"document_id": "d7", "document_name": "notlar.md"}],
}


class History:
    def __init__(self, chats=(), messages=()):
        self._chats = list(chats)
        self._messages = list(messages)

    async def list_chats(self):
        return self._chats

    async def messages(self, chat_id):
        return self._messages

    async def delete(self, chat_id):
        return None


# --- HTTP mapping -----------------------------------------------------------


@pytest.mark.parametrize(
    ("method", "path"),
    [("GET", "/chats"), ("GET", "/chats/c/messages"), ("DELETE", "/chats/c")],
    ids=["list", "messages", "delete"],
)
def test_unwired_history_is_unavailable(api, method, path):
    response = api(method, f"/api/v1{path}")

    assert response.status_code == 503
    assert response.json() == {"detail": "History service unavailable"}


def test_chats_are_listed_with_utc_timestamps(api, override):
    chats = [
        SUMMARY
        | {
            "created_at": "2026-11-10T09:00:00-05:00",
            "updated_at": "2026-11-10T11:30:00+02:00",
        }
    ]
    override(get_history_service, History(chats=chats))

    response = api("GET", "/api/v1/chats")

    assert (response.status_code, response.json()) == (
        200,
        [
            SUMMARY
            | {
                "created_at": "2026-11-10T14:00:00Z",
                "updated_at": "2026-11-10T09:30:00Z",
            }
        ],
    )


def test_chat_title_may_use_all_eighty_characters(api, override):
    override(get_history_service, History(chats=[SUMMARY | {"title": "t" * 80}]))

    response = api("GET", "/api/v1/chats")

    assert response.json()[0]["title"] == "t" * 80


def test_messages_are_returned_with_their_documents(api, override):
    override(get_history_service, History(messages=[USER_MESSAGE]))

    response = api("GET", "/api/v1/chats/c42/messages")

    assert (response.status_code, response.json()) == (200, [USER_MESSAGE])


@pytest.mark.parametrize("path", ["/api/v1/chats", "/api/v1/chats/c42/messages"])
def test_empty_history_is_an_empty_list(api, override, path):
    override(get_history_service, History())

    response = api("GET", path)

    assert (response.status_code, response.json()) == (200, [])


def test_deleting_a_chat_answers_without_a_body(api, override):
    override(get_history_service, History())

    response = api("DELETE", "/api/v1/chats/c42")

    assert response.status_code == 204
    assert response.content == b""
    assert "content-type" not in response.headers


@pytest.mark.parametrize(("method", "suffix"), [("GET", "/messages"), ("DELETE", "")])
def test_missing_chat_is_not_found(api, override, failing_service, method, suffix):
    override(get_history_service, failing_service(ChatNotFound()))

    response = api(method, f"/api/v1/chats/missing{suffix}")

    assert (response.status_code, response.json()) == (
        404,
        {"detail": "Chat not found"},
    )


@pytest.mark.parametrize(("method", "suffix"), [("GET", "/messages"), ("DELETE", "")])
def test_overlong_chat_id_is_rejected_before_reaching_the_service(
    api, override, unreachable_service, method, suffix
):
    override(get_history_service, unreachable_service)

    response = api(method, f"/api/v1/chats/{'x' * 129}{suffix}")

    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid request"}


INVALID_SUMMARIES = {
    "title-too-long": SUMMARY | {"title": "t" * 81},
    "naive-timestamp": SUMMARY | {"updated_at": "2026-11-10T09:30:00"},
    "blank-chat-id": SUMMARY | {"chat_id": " "},
    "null-created-at": SUMMARY | {"created_at": None},
    "missing-created-at": {k: v for k, v in SUMMARY.items() if k != "created_at"},
}


@pytest.mark.parametrize(
    "summary", INVALID_SUMMARIES.values(), ids=INVALID_SUMMARIES.keys()
)
def test_invalid_stored_history_becomes_a_safe_server_error(api, override, summary):
    override(get_history_service, History(chats=[summary]))

    response = api("GET", "/api/v1/chats")

    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


# --- history service over the real store ------------------------------------


def message(message_id, created_at):
    return HistoryMessage(
        message_id=message_id,
        role="user",
        content="text",
        created_at=created_at,
        documents=[],
    )


@pytest.fixture
def database(database_path):
    database = Database(database_path)
    database.initialize()
    return database


@pytest.fixture
def history(database):
    return LocalHistory(HistoryStore(database))


def test_chats_are_listed_most_recently_updated_first(database, history):
    with database.transaction(write=True) as connection:
        for chat_id, updated_at in [
            ("middle", "2026-11-10T11:30:00+02:00"),
            ("oldest", "2026-11-10T09:29:00Z"),
            ("newest", "2026-11-10T10:00:00Z"),
        ]:
            create_chat(connection, chat_id, message(chat_id, updated_at))

    chats = asyncio.run(history.list_chats())

    assert [chat.chat_id for chat in chats] == ["newest", "middle", "oldest"]


def test_messages_are_returned_oldest_first_whatever_the_insertion_order(
    database, history
):
    with database.transaction(write=True) as connection:
        create_chat(connection, "c1", message("second", "2026-11-10T10:00:00Z"))
        append_message(connection, "c1", message("first", "2026-11-10T11:30:00+02:00"))

    messages = asyncio.run(history.messages("c1"))

    assert [item.message_id for item in messages] == ["first", "second"]


def test_a_chat_without_messages_is_empty_not_missing(database, history):
    with database.transaction(write=True) as connection:
        create_chat(connection, "empty", message("only", "2026-11-10T10:00:00Z"))
        connection.execute("DELETE FROM messages WHERE chat_id = 'empty'")

    assert asyncio.run(history.messages("empty")) == []


def test_an_unknown_chat_is_missing(history):
    with pytest.raises(ChatNotFound):
        asyncio.run(history.messages("missing"))
