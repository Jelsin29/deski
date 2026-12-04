import asyncio
import json

import httpx
import pytest

from app.llm.anthropic import AnthropicChatAdapter
from app.llm.common import ProviderError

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
