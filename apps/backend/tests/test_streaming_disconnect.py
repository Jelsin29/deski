"""A client that goes away must release the provider and persist nothing."""

import asyncio

import httpx
import pytest

from app.api.v1 import contracts, dependencies
from app.main import create_app

STREAM_PATH = "/api/v1/chat/stream"
START_FRAME = b'event: start\ndata: {"chat_id":"c"}\n\n'
# These bound how long a hung test may take; a healthy run never waits for them.
HANG_GUARD_SECONDS = 2


class AsgiClient:
    """The client side of one ASGI request: sends its body, then waits to be told."""

    def __init__(self, *, body=b'{"message":"hello"}', headers=(), spec_version="2.4"):
        self.body = body
        self.disconnect = asyncio.Event()
        self.sent = []
        self._delivered = False
        self.scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": spec_version},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": STREAM_PATH,
            "raw_path": STREAM_PATH.encode(),
            "query_string": b"",
            "headers": [(b"content-type", b"application/json"), *headers],
            "server": ("test", 80),
            "client": ("test", 123),
            "root_path": "",
        }

    async def receive(self):
        if not self._delivered:
            self._delivered = True
            return {"type": "http.request", "body": self.body}
        await self.disconnect.wait()
        return {"type": "http.disconnect"}

    async def send(self, message):
        self.sent.append(message)

    def call(self, application):
        return asyncio.create_task(application(self.scope, self.receive, self.send))

    @property
    def status(self):
        return self.sent[0]["status"] if self.sent else None

    @property
    def response_body(self):
        return b"".join(message.get("body", b"") for message in self.sent)


class StalledChat:
    """A chat service whose stream starts, then waits forever for its provider."""

    def __init__(self):
        self.waiting = asyncio.Event()
        self.closed = asyncio.Event()

    async def open(self, payload):
        async def produce():
            try:
                yield contracts.StreamStart(data={"chat_id": "c"})
                self.waiting.set()
                await asyncio.Future()
            finally:
                # Cleanup that awaits must still finish once the request is gone.
                await asyncio.sleep(0)
                self.closed.set()

        return produce()


@pytest.fixture
def stalled_chat(override):
    chat = StalledChat()
    override(dependencies.get_chat_service, chat)
    return chat


def test_a_client_disconnect_closes_the_upstream_stream(app, stalled_chat):
    async def scenario():
        client = AsgiClient(spec_version="2.3")
        request = client.call(app)
        await asyncio.wait_for(stalled_chat.waiting.wait(), HANG_GUARD_SECONDS)

        client.disconnect.set()
        await asyncio.wait_for(request, HANG_GUARD_SECONDS)

        return client

    client = asyncio.run(scenario())

    assert stalled_chat.closed.is_set()
    assert client.status == 200
    assert client.response_body == START_FRAME


def test_cancelling_the_request_closes_the_upstream_stream(app, stalled_chat):
    async def scenario():
        client = AsgiClient(spec_version="2.3")
        request = client.call(app)
        await asyncio.wait_for(stalled_chat.waiting.wait(), HANG_GUARD_SECONDS)

        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(request, HANG_GUARD_SECONDS)

        return client

    client = asyncio.run(scenario())

    assert stalled_chat.closed.is_set()
    assert client.response_body == START_FRAME


class StalledProvider:
    """A provider endpoint that stalls, optionally after sending one delta."""

    def __init__(self, *, send_delta):
        self.send_delta = send_delta
        self.waiting = asyncio.Event()
        self.closed = asyncio.Event()

    def transport(self):
        return httpx.MockTransport(self._respond)

    async def _respond(self, request):
        if not self.send_delta:
            try:
                self.waiting.set()
                await asyncio.Future()
            finally:
                self.closed.set()
        return httpx.Response(
            200,
            stream=self._body(),
            headers={"content-type": "text/event-stream"},
        )

    def _body(self):
        provider = self

        class Body(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
                provider.waiting.set()
                await asyncio.Future()

            async def aclose(self):
                provider.closed.set()

        return Body()


async def disconnect_while_provider_stalls(
    provider, database_path, profile_token, provider_key
):
    """Run one stream through the real app and drop the client mid-flight."""
    application = create_app(
        database_path=database_path,
        profile_token=profile_token,
        provider_transport=provider.transport(),
    )
    bearer = {"Authorization": f"Bearer {profile_token}"}
    async with application.router.lifespan_context(application):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=application),
            base_url="http://test",
            headers=bearer,
        ) as api:
            (
                await api.put("/api/v1/tokens/openai", json={"api_key": provider_key})
            ).raise_for_status()
            client = AsgiClient(
                headers=[(b"authorization", bearer["Authorization"].encode())]
            )
            request = client.call(application)
            await asyncio.wait_for(provider.waiting.wait(), HANG_GUARD_SECONDS)

            client.disconnect.set()
            await asyncio.wait_for(request, HANG_GUARD_SECONDS)

            return client, await api.get("/api/v1/chats")


def test_a_disconnect_while_the_provider_stalls_mid_stream_closes_it_and_saves_nothing(
    database_path, profile_token, provider_key
):
    provider = StalledProvider(send_delta=True)

    client, chats = asyncio.run(
        disconnect_while_provider_stalls(
            provider, database_path, profile_token, provider_key
        )
    )

    assert provider.closed.is_set()
    assert client.status == 200
    assert client.response_body.startswith(b'event: start\ndata: {"chat_id":')
    assert client.response_body.endswith(b'event: delta\ndata: {"text":"partial"}\n\n')
    assert (chats.status_code, chats.json()) == (200, [])


def test_a_disconnect_before_the_provider_answers_closes_it_and_sends_nothing(
    database_path, profile_token, provider_key
):
    provider = StalledProvider(send_delta=False)

    client, chats = asyncio.run(
        disconnect_while_provider_stalls(
            provider, database_path, profile_token, provider_key
        )
    )

    assert provider.closed.is_set()
    assert client.sent == []
    assert (chats.status_code, chats.json()) == (200, [])
