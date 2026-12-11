import asyncio
import json

import httpx
import pytest

from app.llm import common
from app.llm.anthropic import AnthropicChatAdapter
from app.llm.common import (
    ProviderAuthError,
    ProviderError,
    ProviderRateLimitError,
    ProviderTimeoutError,
)

CALL = {
    "model": "claude-fixture",
    "messages": [
        {"role": "system", "content": "Be concise."},
        {"role": "user", "content": "Hello"},
    ],
    "credential": "sk-ant-fixture",
}


def test_completion_sends_messages_contract_and_joins_text_blocks():
    def respond(request):
        assert str(request.url) == "https://api.anthropic.com/v1/messages"
        assert request.headers["x-api-key"] == "sk-ant-fixture"
        assert request.headers["anthropic-version"] == "2023-06-01"
        assert json.loads(request.content) == {
            "model": "claude-fixture",
            "max_tokens": 4096,
            "messages": [{"role": "user", "content": "Hello"}],
            "system": "Be concise.",
            "stream": False,
        }
        return httpx.Response(
            200,
            json={
                "content": [
                    {"type": "text", "text": "Hi"},
                    {"type": "text", "text": "!"},
                ]
            },
        )

    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))
    assert asyncio.run(adapter.complete(**CALL)) == "Hi!"


class FixtureStream(httpx.AsyncByteStream):
    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


def test_stream_yields_text_deltas_and_closes_at_message_stop():
    body = FixtureStream(
        [
            b": keepalive\r\n\r\n",
            b'data: {"type":"content_block_delta",'
            b'"delta":{"type":"text_delta","text":"Hi"}}\r\n\r\n',
            b'data: {"type":"message_stop"}\r\n\r\n',
        ]
    )

    def respond(request):
        assert json.loads(request.content)["stream"] is True
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=body
        )

    async def collect():
        adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))
        async with adapter.stream(**CALL) as deltas:
            return [text async for text in deltas]

    assert asyncio.run(collect()) == ["Hi"]
    assert body.closed


@pytest.mark.parametrize("failure", ["invalid-key", "upstream-error", "bad-payload"])
def test_rejects_invalid_credentials_and_upstream_failures(failure):
    requests = []

    def respond(request):
        requests.append(request)
        if failure == "upstream-error":
            return httpx.Response(503, text="secret diagnostic")
        return httpx.Response(200, json={"content": "wrong shape"})

    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))
    credential = (
        "invalid credential" if failure == "invalid-key" else CALL["credential"]
    )
    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**{**CALL, "credential": credential}))
    assert error.value.__context__ is None
    assert len(requests) == (0 if failure == "invalid-key" else 1)


class StalledStream(httpx.AsyncByteStream):
    def __init__(self, tail):
        self.tail = tail
        self.closed = False

    async def __aiter__(self):
        yield self.tail
        await asyncio.Future()

    async def aclose(self):
        self.closed = True


def test_completion_fails_safely_at_operation_budget(monkeypatch):
    monkeypatch.setattr(common, "OPERATION_BUDGET_SECONDS", 0.05, raising=False)

    async def respond(_):
        await asyncio.sleep(0.1)
        return httpx.Response(200, json={"content": [{"type": "text", "text": "Hi"}]})

    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**CALL))

    assert error.value.__context__ is None


def test_stream_fails_safely_when_reads_stall(monkeypatch):
    monkeypatch.setattr(common, "READ_TIMEOUT_SECONDS", 0.05, raising=False)
    body = StalledStream(
        b'data: {"type":"content_block_delta",'
        b'"delta":{"type":"text_delta","text":"Hi"}}\r\n\r\n'
    )

    def respond(_):
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, stream=body
        )

    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))

    async def collect():
        async with adapter.stream(**CALL) as deltas:
            return [text async for text in deltas]

    with pytest.raises(ProviderError, match="^Provider request failed$") as error:
        asyncio.run(asyncio.wait_for(collect(), 1))

    assert error.value.__context__ is None
    assert body.closed


@pytest.mark.parametrize(
    ("upstream", "category"),
    [
        (lambda _: httpx.Response(401, text="secret"), ProviderAuthError),
        (lambda _: httpx.Response(429, text="secret"), ProviderRateLimitError),
        (
            lambda _: (_ for _ in ()).throw(httpx.ReadTimeout("secret")),
            ProviderTimeoutError,
        ),
        (lambda _: httpx.Response(500, text="secret"), ProviderError),
    ],
)
def test_completion_maps_failures_to_bounded_categories(upstream, category):
    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(upstream))

    with pytest.raises(category, match="^Provider request failed$") as error:
        asyncio.run(adapter.complete(**CALL))

    assert error.value.__context__ is None
    assert "secret" not in str(error.value)


def run_complete(payload, call=CALL):
    def respond(request):
        if isinstance(payload, bytes):
            return httpx.Response(200, content=payload)
        return httpx.Response(200, json=payload)

    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))
    return asyncio.run(adapter.complete(**call))


def test_completion_ignores_non_text_blocks():
    payload = {
        "content": [
            {"type": "tool_use", "id": "t1"},
            {"type": "text", "text": "Hi"},
        ]
    }

    assert run_complete(payload) == "Hi"


@pytest.mark.parametrize(
    "payload",
    [
        ["not", "an", "object"],
        {"error": {"type": "overloaded"}, "content": []},
        {"content": ["not-a-block"]},
        {"content": [{"type": "text", "text": 5}]},
        b"{not json",
    ],
)
def test_completion_rejects_malformed_payloads(payload):
    with pytest.raises(ProviderError, match="^Provider request failed$"):
        run_complete(payload)


def test_empty_system_messages_are_omitted_from_the_request():
    seen = []

    def respond(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"content": []})

    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))
    messages = [
        {"role": "system", "content": ""},
        {"role": "assistant", "content": "Earlier"},
    ]

    assert asyncio.run(adapter.complete(**{**CALL, "messages": messages})) == ""
    assert "system" not in seen[0]
    assert seen[0]["messages"] == [{"role": "assistant", "content": "Earlier"}]


def test_unknown_message_roles_are_rejected_before_any_request():
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"content": []})

    adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))
    messages = [{"role": "tool", "content": "x"}]

    with pytest.raises(ProviderError):
        asyncio.run(adapter.complete(**{**CALL, "messages": messages}))
    assert requests == []


def stream_events(*events):
    body = "".join(f"data: {event}\r\n\r\n" for event in events).encode()

    def respond(request):
        return httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=body
        )

    async def collect():
        adapter = AnthropicChatAdapter(transport=httpx.MockTransport(respond))
        async with adapter.stream(**CALL) as deltas:
            return [text async for text in deltas]

    return asyncio.run(collect())


def delta(text_delta):
    return json.dumps({"type": "content_block_delta", "delta": text_delta})


def test_stream_skips_events_that_carry_no_text():
    events = [
        json.dumps({"type": "ping"}),
        delta({"type": "input_json_delta", "partial_json": "{}"}),
        delta({"type": "text_delta", "text": None}),
        delta({"type": "text_delta", "text": ""}),
        delta({"type": "text_delta", "text": "Hi"}),
        json.dumps({"type": "message_stop"}),
    ]

    assert stream_events(*events) == ["Hi"]


@pytest.mark.parametrize(
    "events",
    [
        ['["not-an-object"]'],
        [json.dumps({"error": {"type": "overloaded_error"}})],
        [json.dumps({"type": "content_block_delta", "delta": "not-an-object"})],
        [delta({"type": "text_delta", "text": 5})],
        ["{not json"],
        [json.dumps({"type": "ping"})],
    ],
)
def test_stream_fails_on_malformed_or_unterminated_events(events):
    with pytest.raises(ProviderError, match="^Provider request failed$"):
        stream_events(*events)
