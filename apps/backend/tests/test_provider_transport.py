"""Transport behavior every provider adapter shares, checked against both."""

import asyncio
import json
from collections.abc import Callable
from dataclasses import dataclass

import httpx
import pytest

from app.llm.anthropic import AnthropicChatAdapter
from app.llm.common import (
    MAX_COMPLETION_BYTES,
    MAX_SSE_EVENT_CHARS,
    Budgets,
    ProviderAuthError,
    ProviderError,
    ProviderRateLimitError,
    ProviderTimeoutError,
)
from app.llm.openai import OpenAIChatAdapter

MESSAGES = [{"role": "user", "content": "Hello"}]
SAFE_MESSAGE = "^Provider request failed$"
STALL_BUDGET = 0.001


@dataclass(frozen=True)
class Provider:
    """What differs between providers on the wire."""

    name: str
    adapter: type
    credential: str
    completion: dict
    delta_json: Callable[[str], str]
    end_json: str

    def call(self, **overrides):
        return {
            "model": "fixture-model",
            "messages": MESSAGES,
            "credential": self.credential,
        } | overrides

    def event(self, payload, *, ending=b"\r\n"):
        return b"data: " + payload.encode() + ending * 2

    def delta(self, text="Hi", *, ending=b"\r\n"):
        return self.event(self.delta_json(text), ending=ending)

    def end(self):
        return self.event(self.end_json, ending=b"\n")


OPENAI = Provider(
    name="openai",
    adapter=OpenAIChatAdapter,
    credential="fixture-key",
    completion={"choices": [{"message": {"content": "Hi"}}]},
    delta_json=lambda text: json.dumps(
        {"choices": [{"delta": {"content": text}}]}, ensure_ascii=False
    ),
    end_json="[DONE]",
)
ANTHROPIC = Provider(
    name="anthropic",
    adapter=AnthropicChatAdapter,
    credential="sk-ant-fixture",
    completion={"content": [{"type": "text", "text": "Hi"}]},
    delta_json=lambda text: json.dumps(
        {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}},
        ensure_ascii=False,
    ),
    end_json=json.dumps({"type": "message_stop"}),
)


@pytest.fixture(params=[OPENAI, ANTHROPIC], ids=lambda provider: provider.name)
def provider(request):
    return request.param


class Upstream:
    """A fake provider endpoint that records every request it receives."""

    def __init__(self, reply):
        self.reply = reply
        self.requests = []

    def __call__(self, request):
        self.requests.append(request)
        return self.reply(request)


class FixtureStream(httpx.AsyncByteStream):
    """A response body that yields ``chunks`` and then optionally never ends."""

    def __init__(self, chunks, *, stall=False):
        self.chunks = chunks
        self.stall = stall
        self.stalled = asyncio.Event()
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk
        if self.stall:
            self.stalled.set()
            await asyncio.Future()

    async def aclose(self):
        self.closed = True


def adapter_for(provider, reply, **options):
    upstream = Upstream(reply)
    adapter = provider.adapter(transport=httpx.MockTransport(upstream), **options)
    return adapter, upstream


def event_stream(body, *, content_type="text/event-stream"):
    return lambda request: httpx.Response(
        200, headers={"Content-Type": content_type}, stream=body
    )


async def collect(adapter, call):
    async with adapter.stream(**call) as deltas:
        return [text async for text in deltas]


def run_completion(adapter, call):
    return asyncio.run(adapter.complete(**call))


def run_stream(adapter, call):
    return asyncio.run(asyncio.wait_for(collect(adapter, call), 5))


OPERATIONS = pytest.mark.parametrize(
    "run", [run_completion, run_stream], ids=["completion", "stream"]
)


def test_failure_categories_are_provider_errors_with_a_fixed_message():
    for category in (ProviderAuthError, ProviderRateLimitError, ProviderTimeoutError):
        assert issubclass(category, ProviderError)
        assert category().args == ("Provider request failed",)


# --- failures reported by status and transport ------------------------------


@OPERATIONS
@pytest.mark.parametrize(
    ("status", "category"),
    [
        (401, ProviderAuthError),
        (403, ProviderAuthError),
        (429, ProviderRateLimitError),
        (500, ProviderError),
        (502, ProviderError),
    ],
)
def test_an_upstream_status_maps_to_its_bounded_category(
    provider, run, status, category
):
    adapter, _ = adapter_for(provider, lambda _: httpx.Response(status, text="secret"))

    with pytest.raises(category, match=SAFE_MESSAGE) as error:
        run(adapter, provider.call())

    assert type(error.value) is category
    assert error.value.__context__ is None
    assert "secret" not in str(error.value)


@pytest.mark.parametrize(
    "failure", [httpx.ConnectTimeout, httpx.ReadTimeout], ids=lambda f: f.__name__
)
def test_a_transport_timeout_maps_to_the_timeout_category(provider, failure):
    def time_out(_):
        raise failure("secret")

    adapter, _ = adapter_for(provider, time_out)

    with pytest.raises(ProviderTimeoutError, match=SAFE_MESSAGE) as error:
        run_completion(adapter, provider.call())

    assert error.value.__context__ is None


def test_a_connection_failure_is_generic_and_never_leaks_the_credential(
    provider, deski_logs
):
    def refuse(_):
        raise httpx.ConnectError(provider.credential)

    adapter, _ = adapter_for(provider, refuse)

    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        run_completion(adapter, provider.call())

    assert type(error.value) is ProviderError
    assert error.value.__context__ is None
    assert provider.credential not in deski_logs.text


def test_a_redirect_is_never_followed_and_the_configured_endpoint_is_used(provider):
    endpoint = "https://fixture.test/v1/chat/completions"
    adapter, upstream = adapter_for(
        provider,
        lambda _: httpx.Response(302, headers={"Location": "https://other.test/chat"}),
        endpoint=endpoint,
    )

    with pytest.raises(ProviderError, match=SAFE_MESSAGE):
        run_completion(adapter, provider.call())

    assert [str(request.url) for request in upstream.requests] == [endpoint]


def test_a_reply_that_is_not_json_is_a_generic_failure(provider):
    adapter, _ = adapter_for(
        provider, lambda _: httpx.Response(200, text=provider.credential)
    )

    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        run_completion(adapter, provider.call())

    assert error.value.__context__ is None


@OPERATIONS
def test_an_invalid_credential_is_rejected_before_any_request(provider, run):
    adapter, upstream = adapter_for(
        provider, lambda _: httpx.Response(200, json=provider.completion)
    )

    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        run(adapter, provider.call(credential="invalid credential"))

    assert error.value.__context__ is None
    assert upstream.requests == []


# --- time budgets -----------------------------------------------------------


def test_a_completion_that_never_arrives_fails_at_the_operation_budget(provider):

    async def never_answers(_):
        await asyncio.Future()

    adapter, _ = adapter_for(
        provider, never_answers, budgets=Budgets(operation=STALL_BUDGET)
    )

    with pytest.raises(ProviderTimeoutError, match=SAFE_MESSAGE) as error:
        run_completion(adapter, provider.call())

    assert error.value.__context__ is None


def test_a_stream_that_stalls_fails_at_the_read_budget_and_is_closed(provider):
    body = FixtureStream([], stall=True)
    adapter, _ = adapter_for(
        provider, event_stream(body), budgets=Budgets(read=STALL_BUDGET)
    )

    with pytest.raises(ProviderTimeoutError, match=SAFE_MESSAGE) as error:
        run_stream(adapter, provider.call())

    assert error.value.__context__ is None
    assert body.closed


def test_a_stream_beyond_the_operation_budget_fails_and_is_closed(provider):
    body = FixtureStream([provider.delta()], stall=True)
    adapter, _ = adapter_for(provider, event_stream(body), budgets=Budgets(operation=0))

    with pytest.raises(ProviderTimeoutError, match=SAFE_MESSAGE) as error:
        run_stream(adapter, provider.call())

    assert error.value.__context__ is None
    assert body.closed


def test_an_oversized_completion_response_fails_without_buffering_all(provider):
    oversized = b"x" * (MAX_COMPLETION_BYTES + 1)
    adapter, _ = adapter_for(provider, lambda _: httpx.Response(200, content=oversized))

    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        run_completion(adapter, provider.call())

    assert error.value.__context__ is None


def test_an_oversized_sse_line_fails_and_closes_the_stream(provider):
    body = FixtureStream([b"data: " + b"x" * MAX_SSE_EVENT_CHARS])
    adapter, _ = adapter_for(provider, event_stream(body))

    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        run_stream(adapter, provider.call())

    assert error.value.__context__ is None
    assert body.closed


def test_an_oversized_multiline_sse_event_fails_and_closes_the_stream(provider):
    line = b"data: " + b"x" * (MAX_SSE_EVENT_CHARS // 2 + 1) + b"\n"
    body = FixtureStream([line, line])
    adapter, _ = adapter_for(provider, event_stream(body))

    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        run_stream(adapter, provider.call())

    assert error.value.__context__ is None
    assert body.closed


# --- streaming --------------------------------------------------------------


def test_a_stream_yields_text_deltas_and_closes_at_its_terminator(provider):
    first = provider.delta("Hi")
    body = FixtureStream(
        [
            b": keepalive\r\n\r\n",
            first[:12],
            first[12:],
            provider.delta(" there"),
            provider.end(),
            b"data: after-the-end\n\n",
        ],
        stall=True,
    )
    adapter, _ = adapter_for(provider, event_stream(body))

    deltas = run_stream(adapter, provider.call())

    assert deltas == ["Hi", " there"]
    assert body.closed
    assert not body.stalled.is_set()


@pytest.mark.parametrize("ending", [b"\n", b"\r", b"\r\n"], ids=["lf", "cr", "crlf"])
def test_unicode_line_separators_inside_json_do_not_split_events(provider, ending):
    text = "first\u2028second\u2029third"
    wire = provider.delta(text, ending=ending) + provider.event(
        provider.end_json, ending=ending
    )
    body = FixtureStream([bytes([byte]) for byte in wire])
    adapter, _ = adapter_for(provider, event_stream(body))

    assert run_stream(adapter, provider.call()) == [text]
    assert body.closed


PROTOCOL_FAILURES = {
    "no-terminator": (lambda p: [p.delta()], "text/event-stream"),
    "unterminated-final-event": (lambda p: [p.end()[:-2]], "text/event-stream"),
    "data-is-not-json": (lambda p: [b"data: fixture-key\n\n"], "text/event-stream"),
    "not-an-event-stream": (lambda p: [p.delta(), p.end()], "application/json"),
}


@pytest.mark.parametrize(
    ("chunks", "content_type"), PROTOCOL_FAILURES.values(), ids=PROTOCOL_FAILURES
)
def test_a_protocol_violation_fails_generically_and_closes_the_stream(
    provider, chunks, content_type
):
    body = FixtureStream(chunks(provider))
    adapter, _ = adapter_for(provider, event_stream(body, content_type=content_type))

    with pytest.raises(ProviderError, match=SAFE_MESSAGE) as error:
        run_stream(adapter, provider.call())

    assert error.value.__context__ is None
    assert body.closed


def test_leaving_a_stream_early_closes_the_upstream_body(provider):
    body = FixtureStream([provider.delta()], stall=True)
    adapter, _ = adapter_for(provider, event_stream(body))

    async def leave_after_first_delta():
        async with adapter.stream(**provider.call()) as deltas:
            assert await anext(deltas) == "Hi"
        return body.closed

    assert asyncio.run(leave_after_first_delta())


def test_cancelling_a_stalled_stream_propagates_and_closes_the_upstream_body(provider):
    body = FixtureStream([provider.delta()], stall=True)
    adapter, _ = adapter_for(provider, event_stream(body))

    async def cancel_while_waiting():
        async def consume():
            async with adapter.stream(**provider.call()) as deltas:
                await anext(deltas)
                await anext(deltas)

        task = asyncio.create_task(consume())
        await body.stalled.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(cancel_while_waiting())

    assert body.closed
