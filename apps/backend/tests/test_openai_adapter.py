import asyncio
import json

import httpx
import pytest

from app.llm import common
from app.llm.common import (
    ProviderAuthError,
    ProviderError,
    ProviderRateLimitError,
    ProviderTimeoutError,
    _sse_lines,
)
from app.llm.openai import OpenAIChatAdapter

MESSAGES = [{"role": "user", "content": "Hello"}]
CALL = {"model": "fixture-model", "messages": MESSAGES, "credential": "fixture-key"}


def test_error_categories_are_provider_error_subclasses():
    for category in (ProviderAuthError, ProviderRateLimitError, ProviderTimeoutError):
        assert issubclass(category, ProviderError)
        assert category().args == ("Provider request failed",)


def test_completion_posts_explicit_call_data():
    def respond(request):
        assert request.method == "POST"
        assert str(request.url) == "https://api.openai.com/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer fixture-key"
        assert json.loads(request.content) == {
            "model": "fixture-model",
            "messages": MESSAGES,
            "stream": False,
        }
        return httpx.Response(200, json={"choices": [{"message": {"content": "Hi"}}]})

    adapter = OpenAIChatAdapter(transport=httpx.MockTransport(respond))
    assert asyncio.run(adapter.complete(**CALL)) == "Hi"


@pytest.mark.parametrize(
    "url",
    [
        "http://fixture.test/chat",
        "https://[fixture.test/chat",
        "https://fixture-key@fixture.test/chat",
        "https://fixture.test/chat?key=fixture-key",
        "https://fixture.test/chat#fragment",
        "/chat",
        "https://fixture.test/chat?",
        " https://fixture.test/chat",
    ],
)
def test_rejects_unsafe_operator_endpoint(url):
    with pytest.raises(ValueError, match="^Invalid provider endpoint$"):
        OpenAIChatAdapter(endpoint=url)


def test_client_uses_intentional_finite_transport_timeouts(monkeypatch):
    seen = {}
    original = httpx.AsyncClient.__init__

    def remember(self, *args, **kwargs):
        seen.update(kwargs)
        original(self, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "__init__", remember)

    def respond(_):
        return httpx.Response(200, json={"choices": [{"message": {"content": "Hi"}}]})

    adapter = OpenAIChatAdapter(transport=httpx.MockTransport(respond))

    assert asyncio.run(adapter.complete(**CALL)) == "Hi"
    timeouts = seen["timeout"]
    assert (timeouts.connect, timeouts.read, timeouts.write, timeouts.pool) == (
        10.0,
        60.0,
        30.0,
        10.0,
    )


def test_completion_fails_safely_at_operation_budget(monkeypatch):
    monkeypatch.setattr(common, "OPERATION_BUDGET_SECONDS", 0.05, raising=False)

    async def respond(_):
        await asyncio.sleep(0.1)
        return httpx.Response(200, json={"choices": [{"message": {"content": "Hi"}}]})

    adapter = OpenAIChatAdapter(transport=httpx.MockTransport(respond))

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**CALL))

    assert error.value.__context__ is None


@pytest.mark.parametrize(
    ("upstream", "category"),
    [
        (lambda _: httpx.Response(401, text="secret"), ProviderAuthError),
        (lambda _: httpx.Response(403, text="secret"), ProviderAuthError),
        (lambda _: httpx.Response(429, text="secret"), ProviderRateLimitError),
        (
            lambda _: (_ for _ in ()).throw(httpx.ConnectTimeout("secret")),
            ProviderTimeoutError,
        ),
        (
            lambda _: (_ for _ in ()).throw(httpx.ReadTimeout("secret")),
            ProviderTimeoutError,
        ),
        (lambda _: httpx.Response(500, text="secret"), ProviderError),
        (lambda _: httpx.Response(502, text="secret"), ProviderError),
    ],
)
def test_completion_maps_failures_to_bounded_categories(upstream, category):
    adapter = OpenAIChatAdapter(transport=httpx.MockTransport(upstream))

    with pytest.raises(category, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**CALL))

    assert error.value.__context__ is None
    assert "secret" not in str(error.value)


def test_stream_maps_upstream_status_to_bounded_category():
    def respond(_):
        return httpx.Response(429, text="secret", headers={"Location": "x"})

    adapter = OpenAIChatAdapter(transport=httpx.MockTransport(respond))

    async def collect():
        async with adapter.stream(**CALL) as deltas:
            return [text async for text in deltas]

    with pytest.raises(ProviderRateLimitError, match="^Provider request failed$"):
        asyncio.run(collect())


def test_stream_stall_maps_to_timeout_category(monkeypatch):
    monkeypatch.setattr(common, "READ_TIMEOUT_SECONDS", 0.05, raising=False)
    body = FixtureStream([DELTA], wait=True)

    async def collect():
        async with streaming_adapter(body).stream(**CALL) as deltas:
            return [text async for text in deltas]

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(asyncio.wait_for(collect(), 1))

    assert error.value.__context__ is None
    assert body.closed


def test_stream_fails_safely_at_operation_budget(monkeypatch):
    monkeypatch.setattr(common, "OPERATION_BUDGET_SECONDS", 0, raising=False)
    body = FixtureStream([DELTA], wait=True)

    async def collect():
        async with streaming_adapter(body).stream(**CALL) as deltas:
            return [text async for text in deltas]

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(asyncio.wait_for(collect(), 1))

    assert error.value.__context__ is None
    assert body.closed


@pytest.mark.parametrize("result", [302, 429, 200, None])
def test_completion_failures_are_safe_and_never_follow_redirects(result, caplog):
    requests = []

    def respond(request):
        requests.append(str(request.url))
        if result is None:
            raise httpx.ConnectError("fixture-key")
        return httpx.Response(
            result,
            text="fixture-key",
            headers={"Location": "https://other.test/chat"},
        )

    endpoint = "https://fixture.test/v1/chat/completions"
    adapter = OpenAIChatAdapter(
        endpoint=endpoint, transport=httpx.MockTransport(respond)
    )
    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**CALL))
    assert error.value.__context__ is None
    assert requests == [endpoint]
    assert "fixture-key" not in caplog.text


@pytest.mark.parametrize(
    "payload",
    [
        [],
        {"error": "fixture diagnostic", "choices": [{"message": {"content": "Hi"}}]},
        {"choices": "not a list"},
        {"choices": [None]},
        {"choices": []},
        {"choices": [{"message": {"content": 42}}]},
    ],
)
def test_completion_rejects_payloads_without_usable_text(payload):
    adapter = OpenAIChatAdapter(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=payload))
    )

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**CALL))

    assert error.value.__context__ is None


def test_invalid_credential_never_reaches_transport():
    def respond(request):
        pytest.fail("Invalid credentials must be rejected before sending a request")

    adapter = OpenAIChatAdapter(transport=httpx.MockTransport(respond))

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**{**CALL, "credential": "invalid credential"}))

    assert error.value.__context__ is None


class FixtureStream(httpx.AsyncByteStream):
    def __init__(self, chunks, *, wait=False):
        self.chunks = chunks
        self.wait = wait
        self.waiting = asyncio.Event()
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk
        if self.wait:
            self.waiting.set()
            await asyncio.Future()

    async def aclose(self):
        self.closed = True


DELTA = b'data: {"choices":[{"delta":{"content":"Hi"}}]}\r\n\r\n'


def streaming_adapter(body, *, content_type="text/event-stream"):
    def respond(request):
        assert json.loads(request.content)["stream"] is True
        assert request.headers["Authorization"] == "Bearer fixture-key"
        return httpx.Response(200, headers={"Content-Type": content_type}, stream=body)

    return OpenAIChatAdapter(transport=httpx.MockTransport(respond))


def test_stream_frames_events_and_closes_at_done():
    body = FixtureStream(
        [
            b": keepalive\r\n\r\n",
            b'data: {"choices":[],"usage":{"total_tokens":1}}\r\n\r\n',
            b'data: {"choices":[{"delta":{"role":"assistant"}}]}\r\n\r\n',
            DELTA[:12],
            DELTA[12:],
            b'data: {"choices":[\ndata: {"delta":{"content":" there"}}]}\n\n',
            b"data: [DONE]\n\ndata: fixture-key\n\n",
        ],
        wait=True,
    )

    async def collect():
        async with streaming_adapter(body).stream(**CALL) as deltas:
            return [text async for text in deltas]

    assert asyncio.run(collect()) == ["Hi", " there"]
    assert body.closed
    assert not body.waiting.is_set()


@pytest.mark.parametrize("ending", [b"\n", b"\r", b"\r\n"])
def test_stream_preserves_unicode_separators_inside_json(ending):
    text = "first\u2028second\u2029third"
    frame = (
        b"data: "
        + json.dumps(
            {"choices": [{"delta": {"content": text}}]}, ensure_ascii=False
        ).encode()
    )
    wire = ending.join((frame, b"", b"data: [DONE]", b"", b""))
    body = FixtureStream([bytes([byte]) for byte in wire])

    async def collect():
        async with streaming_adapter(body).stream(**CALL) as deltas:
            return [delta async for delta in deltas]

    assert asyncio.run(collect()) == [text]
    assert body.closed


@pytest.mark.parametrize(
    ("chunks", "content_type"),
    [
        ([DELTA], "text/event-stream"),
        ([b"data: fixture-key\n\n"], "text/event-stream"),
        ([b'data: {"choices":[{"delta":null}]}\n\n'], "text/event-stream"),
        ([b"data: [DONE]"], "text/event-stream"),
        ([b'data: {"choices":[{"delta":{"content":42}}]}\n\n'], "text/event-stream"),
        ([DELTA], "application/json"),
    ],
)
def test_stream_protocol_failure_closes_safely(chunks, content_type):
    body = FixtureStream(chunks)

    async def collect():
        async with streaming_adapter(body, content_type=content_type).stream(
            **CALL
        ) as deltas:
            return [text async for text in deltas]

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(collect())
    assert error.value.__context__ is None
    assert body.closed


def test_sse_line_splitter_preserves_split_crlf_and_unterminated_tail():
    async def chunks():
        # HTTPX filters empty text chunks; exercise the splitter's iterator contract.
        for chunk in ("first\r", "", "\nsecond", "\nlast"):
            yield chunk

    async def collect():
        return [line async for line in _sse_lines(chunks())]

    assert asyncio.run(collect()) == ["first", "second", "last"]


def test_stream_early_exit_closes():
    body = FixtureStream([DELTA], wait=True)

    async def consume():
        async with streaming_adapter(body).stream(**CALL) as deltas:
            assert await anext(deltas) == "Hi"
        assert body.closed

    asyncio.run(consume())


def test_stream_cancellation_propagates_and_closes():
    async def cancel():
        body = FixtureStream([DELTA], wait=True)

        async def consume():
            async with streaming_adapter(body).stream(**CALL) as deltas:
                assert await anext(deltas) == "Hi"
                await anext(deltas)

        task = asyncio.create_task(consume())
        await body.waiting.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert body.closed

    asyncio.run(cancel())
