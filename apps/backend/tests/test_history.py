import pytest
from fastapi import HTTPException
from test_contracts import request

from app.api.v1.dependencies import get_history_service
from app.main import app


@pytest.fixture(autouse=True)
def overrides():
    yield
    app.dependency_overrides.clear()


def test_history_contract():
    calls = []
    chats = [
        {
            "chat_id": "old",
            "title": "",
            "created_at": "2026-11-10T09:00:00-05:00",
            "updated_at": "2026-11-10T09:29:00Z",
        },
        {
            "chat_id": "new",
            "title": "t" * 80,
            "created_at": "2026-11-10T09:30:00+02:00",
            "updated_at": "2026-11-10T11:30:00+02:00",
        },
    ]
    messages = [
        {
            "message_id": "m2",
            "role": "assistant",
            "content": "Reply",
            "created_at": "2026-11-10T09:30:00Z",
            "documents": [],
        },
        {
            "message_id": "m1",
            "role": "user",
            "content": "Question",
            "created_at": "2026-11-10T09:29:00Z",
            "documents": [{"document_id": "d7", "document_name": "notlar.md"}],
        },
    ]

    class History:
        async def list_chats(self):
            return chats

        async def messages(self, chat_id):
            calls.append(("messages", chat_id))
            if chat_id == "missing":
                raise HTTPException(404, "Chat not found")
            return messages

        async def delete(self, chat_id):
            calls.append(("delete", chat_id))
            if chat_id == "missing":
                raise HTTPException(404, "Chat not found")

    app.dependency_overrides[get_history_service] = lambda: History()
    response = request("GET", "/chats")
    assert response.status_code == 200
    assert response.json() == [
        dict(chats[0], created_at="2026-11-10T14:00:00Z"),
        dict(
            chats[1],
            created_at="2026-11-10T07:30:00Z",
            updated_at="2026-11-10T09:30:00Z",
        ),
    ]
    response = request("GET", "/chats/c42/messages")
    assert response.status_code == 200
    assert response.json() == messages
    response = request("DELETE", "/chats/c42")
    assert response.status_code == 204
    assert response.content == b""
    assert "content-type" not in response.headers
    assert calls == [("messages", "c42"), ("delete", "c42")]
    for method, suffix in [("GET", "/messages"), ("DELETE", "")]:
        response = request(method, f"/chats/missing{suffix}")
        assert response.status_code == 404
        assert response.json() == {"detail": "Chat not found"}
        before = calls.copy()
        response = request(method, f"/chats/{'x' * 129}{suffix}")
        assert response.status_code == 422
        assert response.json() == {"detail": "Invalid request"}
        assert calls == before
    chats.clear()
    messages.clear()
    assert request("GET", "/chats").json() == []
    assert request("GET", "/chats/c42/messages").json() == []


@pytest.mark.parametrize(
    "patch",
    [
        {"title": "t" * 81},
        {"updated_at": "2026-11-10T09:30:00"},
        {"chat_id": " "},
        {"created_at": None},
    ],
)
def test_invalid_history_response_is_safe(patch):
    from test_errors import request as safe_request

    class History:
        async def list_chats(self):
            return [
                dict(
                    chat_id="c",
                    title="",
                    created_at="2026-11-10T09:00:00Z",
                    updated_at="2026-11-10T09:30:00Z",
                )
                | patch
            ]

    app.dependency_overrides[get_history_service] = lambda: History()
    response = safe_request("GET", "/api/v1/chats")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


def test_chat_summary_requires_created_at():
    from test_errors import request as safe_request

    class History:
        async def list_chats(self):
            return [{"chat_id": "c", "title": "", "updated_at": "2026-11-10T09:30:00Z"}]

    app.dependency_overrides[get_history_service] = lambda: History()
    response = safe_request("GET", "/api/v1/chats")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


def test_history_unwired():
    for method, path in [
        ("GET", "/chats"),
        ("GET", "/chats/c/messages"),
        ("DELETE", "/chats/c"),
    ]:
        response = request(method, path)
        assert response.status_code == 503
        assert response.json() == {"detail": "History service unavailable"}


def test_local_history_lists_most_recently_updated_chat_first():
    from asyncio import run
    from unittest.mock import Mock

    from app.services.history import HistoryRepository, LocalHistory

    repository = Mock(spec=HistoryRepository)
    repository.list_chats.return_value = [
        {
            "chat_id": chat_id,
            "title": "",
            "created_at": "2026-11-10T00:00:00Z",
            "updated_at": updated_at,
        }
        for chat_id, updated_at in [
            ("old", "2026-11-10T09:29:00Z"),
            ("new", "2026-11-10T11:30:00+02:00"),
            ("newest", "2026-11-10T10:00:00Z"),
        ]
    ]

    chats = run(LocalHistory(repository).list_chats())

    assert [chat.chat_id for chat in chats] == ["newest", "new", "old"]


def test_local_history_returns_messages_oldest_first():
    from asyncio import run
    from unittest.mock import Mock

    from app.services.history import HistoryRepository, LocalHistory

    repository = Mock(spec=HistoryRepository)
    repository.messages.return_value = [
        {
            "message_id": message_id,
            "role": "user",
            "content": "text",
            "created_at": created_at,
            "documents": [],
        }
        for message_id, created_at in [
            ("second", "2026-11-10T10:00:00Z"),
            ("first", "2026-11-10T11:30:00+02:00"),
        ]
    ]

    messages = run(LocalHistory(repository).messages("c1"))

    assert [message.message_id for message in messages] == ["first", "second"]
