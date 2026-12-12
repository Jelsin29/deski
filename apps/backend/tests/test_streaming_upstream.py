"""The upstream stream is closed exactly once on every exit path."""

import asyncio

import pytest
from asgi_client import HANG_GUARD_SECONDS, AsgiClient

from app.api.v1 import contracts, dependencies

STREAM = "/api/v1/chat/stream"
START = contracts.StreamStart(data={"chat_id": "c"})
DELTA = contracts.StreamDelta(data={"text": "t"})
DONE = contracts.StreamDone(data={"message_id": "m"})
ERROR = contracts.StreamError(data={"detail": "x"})


class CountingUpstream:
    """An upstream that counts pulls and closes; ``None`` stalls forever."""

    def __init__(self, events):
        self.events = list(events)
        self.pulls = 0
        self.closes = 0
        self.stalled = asyncio.Event()

    def __aiter__(self):
        return self

    async def __anext__(self):
        self.pulls += 1
        if not self.events:
            raise StopAsyncIteration
        event = self.events.pop(0)
        if event is None:
            self.stalled.set()
            await asyncio.Future()
        return event

    async def aclose(self):
        self.closes += 1


class Chat:
    def __init__(self, upstream):
        self.upstream = upstream

    async def open(self, payload):
        return self.upstream


@pytest.fixture
def serve(api, override):
    def run(events):
        upstream = CountingUpstream(events)
        override(dependencies.get_chat_service, Chat(upstream))
        return upstream, api("POST", STREAM, json={"message": "hi"})

    return run


def test_a_finished_stream_closes_the_upstream_once_and_is_not_pulled_again(serve):
    upstream, response = serve([START, DELTA, DONE, DELTA])

    assert response.status_code == 200
    assert (upstream.pulls, upstream.closes) == (3, 1)


def test_an_error_event_closes_the_upstream_once(serve):
    upstream, response = serve([START, DELTA, ERROR, DELTA])

    assert response.status_code == 200
    assert (upstream.pulls, upstream.closes) == (3, 1)


def test_a_failed_first_event_closes_the_upstream_once(serve):
    upstream, response = serve([DELTA])

    assert response.status_code == 503
    assert response.json() == {"detail": "Chat service unavailable"}
    assert (upstream.pulls, upstream.closes) == (1, 1)


def test_a_disconnect_mid_stream_closes_the_upstream_once(app, override):
    upstream = CountingUpstream([START, None])
    override(dependencies.get_chat_service, Chat(upstream))

    async def scenario():
        client = AsgiClient()
        request = client.call(app)
        await asyncio.wait_for(upstream.stalled.wait(), HANG_GUARD_SECONDS)
        client.disconnect.set()
        await asyncio.wait_for(request, HANG_GUARD_SECONDS)

    asyncio.run(scenario())

    assert (upstream.pulls, upstream.closes) == (2, 1)
