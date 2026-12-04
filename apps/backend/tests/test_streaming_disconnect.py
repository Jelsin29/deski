import asyncio
import json

import httpx
import pytest
from test_local_chat import PROVIDER_KEY, TOKEN

from app.api.v1 import contracts, dependencies
from app.main import app, create_app


@pytest.mark.parametrize("disconnect", [True, False])
def test_live_disconnect_and_cancellation_close_upstream(disconnect):
    async def run():
        started = asyncio.Event()
        waiting = asyncio.Event()
        closed = asyncio.Event()
        sent = []

        class Service:
            async def open(self, payload):
                async def produce():
                    try:
                        yield contracts.StreamStart(data={"chat_id": "c"})
                        waiting.set()
                        await asyncio.Event().wait()
                    finally:
                        await asyncio.sleep(0)
                        closed.set()

                return produce()

        getter = getattr(dependencies, "get_chat_stream_service", None)
        if getter:
            app.dependency_overrides[getter] = lambda: Service()
        body = json.dumps({"message": "Hi"}).encode()
        delivered = False

        async def receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": body}
            await started.wait()
            await waiting.wait()
            if disconnect:
                return {"type": "http.disconnect"}
            await asyncio.Event().wait()

        async def send(message):
            sent.append(message)
            if message["type"] == "http.response.body" and message.get("body"):
                started.set()

        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/api/v1/chat/stream",
            "raw_path": b"/api/v1/chat/stream",
            "query_string": b"",
            "headers": [(b"content-type", b"application/json")],
            "server": ("test", 80),
            "client": ("test", 123),
            "root_path": "",
        }
        task = asyncio.create_task(app(scope, receive, send))
        try:
            if not disconnect:
                await asyncio.wait_for(waiting.wait(), 1)
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await asyncio.wait_for(task, 1)
            else:
                await asyncio.wait_for(task, 1)
            assert closed.is_set()
            assert sent[0]["status"] == 200
            assert b"".join(m.get("body", b"") for m in sent) == (
                b'event: start\ndata: {"chat_id":"c"}\n\n'
            )
        finally:
            if not task.done():
                task.cancel()
            app.dependency_overrides.clear()

    asyncio.run(run())


@pytest.mark.parametrize("during_headers", [True, False])
def test_local_chat_disconnect_closes_provider_without_persisting(
    tmp_path, during_headers
):
    async def run():
        waiting = asyncio.Event()
        closed = asyncio.Event()
        sent = []

        class ProviderStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
                waiting.set()
                await asyncio.Event().wait()

            async def aclose(self):
                closed.set()

        async def provider(request):
            if during_headers:
                try:
                    waiting.set()
                    await asyncio.Event().wait()
                finally:
                    closed.set()
            return httpx.Response(
                200,
                stream=ProviderStream(),
                headers={"content-type": "text/event-stream"},
            )

        application = create_app(
            database_path=tmp_path / "profile" / "deski.sqlite3",
            profile_token=TOKEN,
            provider_transport=httpx.MockTransport(provider),
        )
        async with application.router.lifespan_context(application):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=application),
                base_url="http://test",
                headers={"Authorization": f"Bearer {TOKEN}"},
            ) as client:
                (
                    await client.put(
                        "/api/v1/tokens/openai", json={"api_key": PROVIDER_KEY}
                    )
                ).raise_for_status()
                delivered = False

                async def receive():
                    nonlocal delivered
                    if not delivered:
                        delivered = True
                        return {"type": "http.request", "body": b'{"message":"hello"}'}
                    await waiting.wait()
                    return {"type": "http.disconnect"}

                async def send(message):
                    sent.append(message)

                scope = {
                    "type": "http",
                    "asgi": {"version": "3.0", "spec_version": "2.4"},
                    "http_version": "1.1",
                    "method": "POST",
                    "scheme": "http",
                    "path": "/api/v1/chat/stream",
                    "raw_path": b"/api/v1/chat/stream",
                    "query_string": b"",
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"authorization", f"Bearer {TOKEN}".encode()),
                    ],
                    "server": ("test", 80),
                    "client": ("test", 123),
                    "root_path": "",
                }
                await asyncio.wait_for(application(scope, receive, send), 2)
                assert closed.is_set()
                if during_headers:
                    assert sent == []
                else:
                    assert sent[0]["status"] == 200
                    bodies = b"".join(message.get("body", b"") for message in sent)
                    assert bodies.startswith(b'event: start\ndata: {"chat_id":')
                    assert bodies.endswith(
                        b'event: delta\ndata: {"text":"partial"}\n\n'
                    )
                response = await client.get("/api/v1/chats")
                assert (response.status_code, response.json()) == (200, [])

    asyncio.run(run())
