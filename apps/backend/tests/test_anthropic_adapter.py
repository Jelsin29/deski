"""The Anthropic Messages wire format; shared transport rules live elsewhere."""

import asyncio
import json

import httpx
import pytest

from app.llm.anthropic import AnthropicChatAdapter
from app.llm.common import ProviderError

MESSAGES = [{"role": "user", "content": "Hello"}]
CALL = {"model": "claude-fixture", "messages": MESSAGES, "credential": "sk-ant-fixture"}
SAFE_MESSAGE = "^Provider request failed$"


def adapter_answering(response):
    requests = []

    def respond(request):
        requests.append(request)
        return response

    return AnthropicChatAdapter(transport=httpx.MockTransport(respond)), requests


def complete(payload, **call):
    response = (
        httpx.Response(200, content=payload)
        if isinstance(payload, bytes)
        else httpx.Response(200, json=payload)
    )
    adapter, _ = adapter_answering(response)
    return asyncio.run(adapter.complete(**{**CALL, **call}))


def stream_of(*events):
    body = "".join(f"data: {event}\r\n\r\n" for event in events)
    adapter, _ = adapter_answering(
        httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=body.encode()
        )
    )

    return asyncio.run(collect(adapter))


async def collect(adapter):
    async with adapter.stream(**CALL) as deltas:
        return [text async for text in deltas]


def delta(text_delta):
    return json.dumps({"type": "content_block_delta", "delta": text_delta})


STOP = json.dumps({"type": "message_stop"})


def test_a_completion_posts_the_messages_contract():
    adapter, requests = adapter_answering(
        httpx.Response(200, json={"content": [{"type": "text", "text": "Hi"}]})
    )

    asyncio.run(adapter.complete(**CALL))

    (request,) = requests
    assert str(request.url) == "https://api.anthropic.com/v1/messages"
    assert request.headers["x-api-key"] == "sk-ant-fixture"
    assert request.headers["anthropic-version"] == "2023-06-01"
    assert json.loads(request.content) == {
        "model": "claude-fixture",
        "max_tokens": 4096,
        "messages": MESSAGES,
        "stream": False,
    }


def test_a_stream_request_asks_for_streaming_with_the_api_key():
    adapter, requests = adapter_answering(
        httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=f"data: {STOP}\n\n".encode(),
        )
    )

    asyncio.run(collect(adapter))

    (request,) = requests
    assert json.loads(request.content)["stream"] is True
    assert request.headers["x-api-key"] == "sk-ant-fixture"


def test_text_blocks_of_a_completion_are_joined():
    payload = {
        "content": [{"type": "text", "text": "Hi"}, {"type": "text", "text": "!"}]
    }

    assert complete(payload) == "Hi!"


def test_non_text_blocks_of_a_completion_are_ignored():
    payload = {
        "content": [{"type": "tool_use", "id": "t1"}, {"type": "text", "text": "Hi"}]
    }

    assert complete(payload) == "Hi"


@pytest.mark.parametrize(
    "payload",
    [
        ["not", "an", "object"],
        {"error": {"type": "overloaded"}, "content": []},
        {"content": "wrong shape"},
        {"content": ["not-a-block"]},
        {"content": [{"type": "text", "text": 5}]},
        b"{not json",
    ],
    ids=[
        "not-an-object",
        "error-field",
        "content-not-a-list",
        "block-not-an-object",
        "text-not-a-string",
        "not-json",
    ],
)
def test_a_malformed_completion_is_a_generic_failure(payload):
    with pytest.raises(ProviderError, match=SAFE_MESSAGE):
        complete(payload)


def test_assistant_messages_are_forwarded_unchanged():
    adapter, requests = adapter_answering(httpx.Response(200, json={"content": []}))
    messages = [{"role": "assistant", "content": "Earlier"}]

    reply = asyncio.run(adapter.complete(**{**CALL, "messages": messages}))

    assert reply == ""
    assert json.loads(requests[0].content)["messages"] == messages


def test_an_unknown_message_role_is_refused_before_any_request():
    adapter, requests = adapter_answering(httpx.Response(200, json={"content": []}))

    with pytest.raises(ProviderError):
        asyncio.run(
            adapter.complete(**{**CALL, "messages": [{"role": "tool", "content": "x"}]})
        )

    assert requests == []


def test_a_stream_skips_events_that_carry_no_text():
    events = [
        json.dumps({"type": "ping"}),
        delta({"type": "input_json_delta", "partial_json": "{}"}),
        delta({"type": "text_delta", "text": None}),
        delta({"type": "text_delta", "text": ""}),
        delta({"type": "text_delta", "text": "Hi"}),
        STOP,
    ]

    assert stream_of(*events) == ["Hi"]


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
    ids=[
        "not-an-object",
        "error-field",
        "delta-not-an-object",
        "text-not-a-string",
        "not-json",
        "ends-without-message-stop",
    ],
)
def test_a_malformed_or_unterminated_stream_is_a_generic_failure(events):
    with pytest.raises(ProviderError, match=SAFE_MESSAGE):
        stream_of(*events)
