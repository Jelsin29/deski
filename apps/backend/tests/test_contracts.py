"""HTTP mapping of the chat, document and settings routes over fake services."""

import pytest

from app.api.v1.contracts import ChatResponse, SettingsResponse
from app.api.v1.dependencies import (
    get_chat_service,
    get_document_service,
    get_settings_service,
)

REPLY = {"chat_id": "conversation", "message_id": "message-1", "message": "Reply"}
INVALID_REQUEST = {"detail": "Invalid request"}


class RecordingChat:
    def __init__(self):
        self.received = []

    async def send(self, payload):
        self.received.append(payload.model_dump())
        return ChatResponse(**REPLY)


class RecordingDocuments:
    def __init__(self):
        self.received = []

    async def create(self, document_name, content):
        self.received.append({"document_name": document_name, "content": content})
        return "doc"


class EchoingSettings:
    """Answers with the settings a patch would produce from the initial ones."""

    async def get(self):
        return SettingsResponse(provider="openai", model="initial")

    async def update(self, payload):
        return SettingsResponse(
            provider=payload.provider or "openai", model=payload.model or "initial"
        )


@pytest.mark.parametrize(
    ("method", "path", "body", "detail"),
    [
        ("POST", "/chat", {"message": "Hello"}, "Chat service unavailable"),
        (
            "POST",
            "/documents",
            {"document_name": "Notes", "content": "Text"},
            "Document service unavailable",
        ),
        ("GET", "/settings", None, "Settings service unavailable"),
        ("PATCH", "/settings", {"model": "new"}, "Settings service unavailable"),
    ],
    ids=["chat", "documents", "settings-get", "settings-patch"],
)
def test_unwired_service_is_unavailable(api, method, path, body, detail):
    response = api(method, f"/api/v1{path}", json=body)

    assert response.status_code == 503
    assert response.json() == {"detail": detail}


# --- chat -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("body", "delegated"),
    [
        (
            {"message": "Hi"},
            {"message": "Hi", "chat_id": None, "document_ids": []},
        ),
        (
            {"message": "Hi", "chat_id": "old"},
            {"message": "Hi", "chat_id": "old", "document_ids": []},
        ),
        (
            {"message": "Hi", "document_ids": ["d7", "d8"]},
            {"message": "Hi", "chat_id": None, "document_ids": ["d7", "d8"]},
        ),
    ],
    ids=["new-chat", "existing-chat", "attached-documents"],
)
def test_chat_delegates_the_request_and_returns_the_reply(
    api, override, body, delegated
):
    service = RecordingChat()
    override(get_chat_service, service)

    response = api("POST", "/api/v1/chat", json=body)

    assert (response.status_code, response.json()) == (200, REPLY)
    assert service.received == [delegated]


@pytest.mark.parametrize("message_id", ["m", "m" * 128])
def test_chat_accepts_message_ids_within_the_opaque_id_bounds(
    api, override, failing_service, message_id
):
    override(get_chat_service, failing_service(REPLY | {"message_id": message_id}))

    response = api("POST", "/api/v1/chat", json={"message": "Hi"})

    assert (response.status_code, response.json()["message_id"]) == (200, message_id)


INVALID_CHAT_RESPONSES = {
    "empty-message-id": REPLY | {"message_id": ""},
    "message-id-too-long": REPLY | {"message_id": "m" * 129},
    "message-id-missing": {"chat_id": "chat", "message": "private-reply"},
    "message-id-null": REPLY | {"message_id": None, "message": "private-reply"},
    "message-id-not-a-string": REPLY | {"message_id": 42, "message": "private-reply"},
    "message-id-blank": REPLY | {"message_id": "   ", "message": "private-reply"},
}


@pytest.mark.parametrize(
    "invalid", INVALID_CHAT_RESPONSES.values(), ids=INVALID_CHAT_RESPONSES.keys()
)
def test_chat_turns_an_invalid_service_response_into_a_safe_server_error(
    api, override, failing_service, invalid
):
    override(get_chat_service, failing_service(invalid))

    response = api("POST", "/api/v1/chat", json={"message": "Hello"})

    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}
    assert response.headers["content-type"] == "application/json"


@pytest.mark.parametrize(
    "invalid", INVALID_CHAT_RESPONSES.values(), ids=INVALID_CHAT_RESPONSES.keys()
)
def test_invalid_service_response_is_never_logged(
    api, override, failing_service, deski_logs, invalid
):
    override(get_chat_service, failing_service(invalid))

    api("POST", "/api/v1/chat", json={"message": "Hello"})

    assert "private-reply" not in deski_logs.text


# --- documents --------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "content"),
    [("N", "T"), ("n" * 255, "t" * 1_000_000)],
    ids=["shortest", "longest"],
)
def test_document_is_delegated_and_acknowledged_with_its_id(
    api, override, name, content
):
    service = RecordingDocuments()
    override(get_document_service, service)

    response = api(
        "POST", "/api/v1/documents", json={"document_name": name, "content": content}
    )

    assert (response.status_code, response.json()) == (
        200,
        {"document_id": "doc", "document_name": name},
    )
    assert service.received == [{"document_name": name, "content": content}]


INVALID_DOCUMENTS = {
    "empty-object": {},
    "empty-name": {"document_name": "", "content": "text"},
    "blank-name": {"document_name": " ", "content": "text"},
    "name-too-long": {"document_name": "n" * 256, "content": "text"},
    "empty-content": {"document_name": "Notes", "content": ""},
    "blank-content": {"document_name": "Notes", "content": "\n "},
    "content-too-long": {"document_name": "Notes", "content": "t" * 1_000_001},
    "unknown-field": {"document_name": "Notes", "content": "text", "path": "/x"},
}


@pytest.mark.parametrize(
    "payload", INVALID_DOCUMENTS.values(), ids=INVALID_DOCUMENTS.keys()
)
def test_invalid_document_is_rejected_before_reaching_the_service(
    api, override, unreachable_service, payload
):
    override(get_document_service, unreachable_service)

    response = api("POST", "/api/v1/documents", json=payload)

    assert response.status_code == 422
    assert response.json() == INVALID_REQUEST


# --- settings ---------------------------------------------------------------


def test_settings_are_returned_as_the_service_reports_them(api, override):
    override(get_settings_service, EchoingSettings())

    response = api("GET", "/api/v1/settings")

    assert (response.status_code, response.json()) == (
        200,
        {"provider": "openai", "model": "initial"},
    )


@pytest.mark.parametrize(
    ("patch", "updated"),
    [
        ({"provider": "anthropic"}, {"provider": "anthropic", "model": "initial"}),
        ({"model": "m" * 128}, {"provider": "openai", "model": "m" * 128}),
        (
            {"provider": "deepseek", "model": "x"},
            {"provider": "deepseek", "model": "x"},
        ),
    ],
    ids=["provider-only", "longest-model", "both"],
)
def test_settings_patch_reaches_the_service_and_returns_the_result(
    api, override, patch, updated
):
    override(get_settings_service, EchoingSettings())

    response = api("PATCH", "/api/v1/settings", json=patch)

    assert (response.status_code, response.json()) == (200, updated)


INVALID_PATCHES = {
    "empty": {},
    "null-provider": {"provider": None},
    "unknown-provider": {"provider": "claude"},
    "null-model": {"model": None},
    "empty-model": {"model": ""},
    "blank-model": {"model": " "},
    "model-too-long": {"model": "m" * 129},
    "unknown-field": {"model": "m", "other": "x"},
}


@pytest.mark.parametrize("patch", INVALID_PATCHES.values(), ids=INVALID_PATCHES.keys())
def test_invalid_settings_patch_is_rejected_before_reaching_the_service(
    api, override, unreachable_service, patch
):
    override(get_settings_service, unreachable_service)

    response = api("PATCH", "/api/v1/settings", json=patch)

    assert response.status_code == 422
    assert response.json() == INVALID_REQUEST
