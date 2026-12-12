"""The OpenAI-compatible wire format; shared transport rules live elsewhere."""

import asyncio
import json

import httpx
import pytest

from app.llm.common import ProviderError
from app.llm.openai import OpenAIChatAdapter

MESSAGES = [{"role": "user", "content": "Hello"}]
CALL = {"model": "fixture-model", "messages": MESSAGES, "credential": "fixture-key"}
SAFE_MESSAGE = "^Provider request failed$"


def adapter_answering(response):
    requests = []

    def respond(request):
        requests.append(request)
        return response

    return OpenAIChatAdapter(transport=httpx.MockTransport(respond)), requests


def complete(payload):
    adapter, _ = adapter_answering(httpx.Response(200, json=payload))
    return asyncio.run(adapter.complete(**CALL))


def stream_of(*frames):
    adapter, _ = adapter_answering(
        httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content="".join(frames).encode(),
        )
    )

    return asyncio.run(collect(adapter))


async def collect(adapter):
    async with adapter.stream(**CALL) as deltas:
        return [text async for text in deltas]


def frame(payload):
    return f"data: {json.dumps(payload)}\r\n\r\n"


DONE = "data: [DONE]\n\n"


def test_a_completion_is_posted_to_the_chat_completions_endpoint():
    adapter, requests = adapter_answering(
        httpx.Response(200, json={"choices": [{"message": {"content": "Hi"}}]})
    )

    reply = asyncio.run(adapter.complete(**CALL))

    (request,) = requests
    assert reply == "Hi"
    assert (request.method, str(request.url)) == (
        "POST",
        "https://api.openai.com/v1/chat/completions",
    )
    assert request.headers["Authorization"] == "Bearer fixture-key"
    assert json.loads(request.content) == {
        "model": "fixture-model",
        "messages": MESSAGES,
        "stream": False,
    }


def test_a_stream_request_asks_for_streaming_with_the_bearer_credential():
    adapter, requests = adapter_answering(
        httpx.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content=DONE.encode(),
        )
    )

    asyncio.run(collect(adapter))

    (request,) = requests
    assert json.loads(request.content)["stream"] is True
    assert request.headers["Authorization"] == "Bearer fixture-key"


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
    ids=[
        "plain-http",
        "malformed-host",
        "credentials-in-url",
        "query",
        "fragment",
        "relative",
        "empty-query",
        "leading-space",
    ],
)
def test_an_unsafe_operator_endpoint_is_refused(url):
    with pytest.raises(ValueError, match="^Invalid provider endpoint$"):
        OpenAIChatAdapter(endpoint=url)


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
    ids=[
        "not-an-object",
        "error-field",
        "choices-not-a-list",
        "choice-not-an-object",
        "no-choices",
        "content-not-text",
    ],
)
def test_a_completion_without_usable_text_is_a_generic_failure(payload):
    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        complete(payload)

    assert error.value.__context__ is None


def test_a_stream_yields_only_the_text_of_each_event():
    deltas = stream_of(
        frame({"choices": [], "usage": {"total_tokens": 1}}),
        frame({"choices": [{"delta": {"role": "assistant"}}]}),
        frame({"choices": [{"delta": {"content": ""}}]}),
        frame({"choices": [{"delta": {"content": "Hi"}}]}),
        DONE,
    )

    assert deltas == ["Hi"]


def test_one_json_event_may_span_several_data_lines():
    spanning = 'data: {"choices":[\ndata: {"delta":{"content":" there"}}]}\n\n'

    assert stream_of(spanning, DONE) == [" there"]


@pytest.mark.parametrize(
    "payload",
    [
        {"choices": [{"delta": None}]},
        {"choices": [{"delta": {"content": 42}}]},
        {"choices": "not a list"},
        {"error": "fixture diagnostic"},
    ],
    ids=["delta-null", "content-not-text", "choices-not-a-list", "error-field"],
)
def test_a_malformed_stream_event_is_a_generic_failure(payload):
    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        stream_of(frame(payload), DONE)

    assert error.value.__context__ is None
