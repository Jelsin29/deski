"""POST /chat/stream transport over a fake chat service."""

import pytest

from app.api.v1.contracts import (
    StreamDelta,
    StreamDone,
    StreamError,
    StreamStart,
)
from app.api.v1.dependencies import get_chat_service
from app.services.chat import ChatUnavailable, CredentialUnavailable
from app.services.documents import UnknownDocument
from app.services.history import ChatNotFound

STREAM = "/api/v1/chat/stream"
START = 'event: start\ndata: {"chat_id":"c"}\n\n'
STREAM_FAILED = 'event: error\ndata: {"detail":"Chat stream failed"}\n\n'


def start(chat_id="c"):
    return StreamStart(data={"chat_id": chat_id})


def delta(text):
    return StreamDelta(data={"text": text})


def done(message_id="m"):
    return StreamDone(data={"message_id": message_id})


class StreamingChat:
    """Opens a stream of ``events``; an exception among them is raised there."""

    def __init__(self, events=(), *, open_failure=None):
        self.events = list(events)
        self.open_failure = open_failure
        self.received = []
        self.closed = False

    async def open(self, payload):
        self.received.append(payload.model_dump())
        if self.open_failure is not None:
            raise self.open_failure

        async def produce():
            try:
                for event in self.events:
                    if isinstance(event, Exception):
                        raise event
                    yield event
            finally:
                self.closed = True

        return produce()


def test_unwired_stream_service_is_unavailable(api):
    response = api("POST", STREAM, json={"message": "Hello"})

    assert response.status_code == 503
    assert response.json() == {"detail": "Chat service unavailable"}


def test_events_are_framed_as_server_sent_events(api, override):
    text = 'Merha\n\nevent: done\r\n"\\'
    service = StreamingChat([start("c_42"), delta(text), done("m_9")])
    override(get_chat_service, service)

    response = api("POST", STREAM, json={"message": "Hi"})

    assert response.status_code == 200
    assert response.headers["content-type"] == "text/event-stream; charset=utf-8"
    assert response.text == (
        'event: start\ndata: {"chat_id":"c_42"}\n\n'
        'event: delta\ndata: {"text":"Merha\\n\\nevent: done\\r\\n\\"\\\\"}\n\n'
        'event: done\ndata: {"message_id":"m_9"}\n\n'
    )


def test_stream_ends_at_done_without_reading_further(api, override):
    service = StreamingChat([start(), done(), RuntimeError("must not be read")])
    override(get_chat_service, service)

    response = api("POST", STREAM, json={"message": "Hi"})

    assert response.text == START + 'event: done\ndata: {"message_id":"m"}\n\n'
    assert service.closed


def test_request_reaches_the_service_with_its_defaults(api, override):
    service = StreamingChat([start(), done()])
    override(get_chat_service, service)

    api("POST", STREAM, json={"message": "Hi", "document_ids": ["d_7"]})

    assert service.received == [
        {"message": "Hi", "chat_id": None, "document_ids": ["d_7"]}
    ]


@pytest.mark.parametrize(
    ("failure", "status", "detail"),
    [
        (UnknownDocument(), 422, "Unknown document ID"),
        (ChatNotFound(), 404, "Chat not found"),
        (
            CredentialUnavailable(),
            503,
            "Provider credential not configured",
        ),
        (ChatUnavailable(), 503, "Chat service unavailable"),
        (RuntimeError("secret"), 503, "Chat service unavailable"),
    ],
    ids=[
        "unknown-document",
        "chat-not-found",
        "credential-missing",
        "chat-unavailable",
        "unexpected-exception",
    ],
)
def test_failure_while_opening_answers_before_any_200(
    api, override, failure, status, detail
):
    override(get_chat_service, StreamingChat(open_failure=failure))

    response = api("POST", STREAM, json={"message": "Hi"})

    assert (response.status_code, response.json()) == (status, {"detail": detail})


@pytest.mark.parametrize(
    ("first", "status", "detail"),
    [
        (UnknownDocument(), 422, "Unknown document ID"),
        (
            {"event": "delta", "data": {"text": "secret"}},
            503,
            "Chat service unavailable",
        ),
        (None, 503, "Chat service unavailable"),
    ],
    ids=["known-failure", "first-event-is-not-start", "no-events"],
)
def test_failure_before_the_first_event_never_commits_a_200(
    api, override, first, status, detail
):
    service = StreamingChat([] if first is None else [first])
    override(get_chat_service, service)

    response = api("POST", STREAM, json={"message": "Hi"})

    assert (response.status_code, response.json()) == (status, {"detail": detail})
    assert service.closed


AFTER_START = {
    "exception": [RuntimeError("secret")],
    "second-start": [start("secret")],
    "no-more-events": [],
    "upstream-error-event": [StreamError(data={"detail": "secret"}), done()],
    "invalid-event": [{"event": "delta", "data": {"text": 123}}],
}


@pytest.mark.parametrize("rest", AFTER_START.values(), ids=AFTER_START.keys())
def test_failure_after_start_ends_with_a_safe_error_event(api, override, rest):
    service = StreamingChat([start(), *rest])
    override(get_chat_service, service)

    response = api("POST", STREAM, json={"message": "Hi"})

    assert response.status_code == 200
    assert response.text == START + STREAM_FAILED
    assert service.closed


@pytest.mark.parametrize("rest", AFTER_START.values(), ids=AFTER_START.keys())
def test_failure_after_start_is_never_logged(api, override, deski_logs, rest):
    override(get_chat_service, StreamingChat([start(), *rest]))

    api("POST", STREAM, json={"message": "Hi"})

    assert "secret" not in deski_logs.text
