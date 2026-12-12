"""Request validation shared by POST /chat and POST /chat/stream."""

import pytest

from app.api.v1.contracts import ChatResponse, StreamDone, StreamStart
from app.api.v1.dependencies import get_chat_service

SENTINEL = "sentinel"
JSON = {"content-type": "application/json"}
ENDPOINTS = ["/api/v1/chat", "/api/v1/chat/stream"]
REJECTED = {
    "missing-message": {"json": {}},
    "empty-message": {"json": {"message": ""}},
    "blank-message": {"json": {"message": "  "}},
    "message-too-long": {"json": {"message": "x" * 10001}},
    "message-not-a-string": {"json": {"message": 123}},
    "message-is-an-object": {"json": {"message": {"private": SENTINEL}}},
    "empty-chat-id": {"json": {"message": "Hi", "chat_id": ""}},
    "blank-chat-id": {"json": {"message": "Hi", "chat_id": " "}},
    "chat-id-too-long": {"json": {"message": "Hi", "chat_id": "x" * 129}},
    "unknown-field": {"json": {"message": "Hi", "extra": True}},
    "document-ids-null": {"json": {"message": "Hi", "document_ids": None}},
    "document-ids-not-a-list": {"json": {"message": "Hi", "document_ids": "d7"}},
    "empty-document-id": {"json": {"message": "Hi", "document_ids": [""]}},
    "blank-document-id": {"json": {"message": "Hi", "document_ids": [" "]}},
    "document-id-too-long": {"json": {"message": "Hi", "document_ids": ["x" * 129]}},
    "document-id-not-a-string": {"json": {"message": "Hi", "document_ids": [123]}},
    "too-many-document-ids": {
        "json": {"message": "Hi", "document_ids": [f"d{n}" for n in range(11)]}
    },
    "malformed-json": {"content": '{"message":"' + SENTINEL, "headers": JSON},
}
ACCEPTED = {
    "minimal": {"message": "H"},
    "existing-chat": {"message": "Hi", "chat_id": "old"},
    "explicit-null-chat-id": {"message": "H", "chat_id": None},
    "empty-document-ids": {"message": "Hi", "document_ids": []},
    "size-limits": {
        "message": "x" * 10000,
        "chat_id": "i" * 128,
        "document_ids": ["d7", "x" * 128],
    },
    "ten-document-ids": {
        "message": "Hi",
        "document_ids": [f"d{n}" for n in range(10)],
    },
}


class AcceptingChat:
    async def send(self, payload):
        return ChatResponse(chat_id="c", message_id="m", message="Reply")

    async def open(self, payload):
        async def events():
            yield StreamStart(data={"chat_id": "c"})
            yield StreamDone(data={"message_id": "m"})

        return events()


@pytest.mark.parametrize("endpoint", ENDPOINTS)
@pytest.mark.parametrize("request_options", REJECTED.values(), ids=REJECTED.keys())
def test_invalid_request_is_rejected_before_reaching_the_service(
    api, override, unreachable_service, endpoint, request_options
):
    override(get_chat_service, unreachable_service)

    response = api("POST", endpoint, **request_options)

    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid request"}


@pytest.mark.parametrize("endpoint", ENDPOINTS)
@pytest.mark.parametrize("payload", ACCEPTED.values(), ids=ACCEPTED.keys())
def test_valid_request_at_its_limits_is_accepted(api, override, endpoint, payload):
    override(get_chat_service, AcceptingChat())

    response = api("POST", endpoint, json=payload)

    assert response.status_code == 200


@pytest.mark.parametrize("endpoint", ENDPOINTS)
def test_rejected_request_never_reaches_headers_or_logs(
    api, override, unreachable_service, deski_logs, endpoint
):
    override(get_chat_service, unreachable_service)

    response = api("POST", endpoint, **REJECTED["message-is-an-object"])

    assert SENTINEL not in str(response.headers)
    assert SENTINEL not in deski_logs.text
