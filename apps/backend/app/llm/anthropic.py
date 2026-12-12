"""Outbound text-only Anthropic Messages API adapter."""

import json
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager

import httpx

from app.llm.common import (
    DEFAULT_BUDGETS,
    Budgets,
    ProviderError,
    complete_text,
    data_events,
    optional_text,
    request_response,
    stream_response,
)
from app.llm.common import (
    endpoint as validate_endpoint,
)

DEFAULT_ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages"
ANTHROPIC_VERSION = "2023-06-01"
MAX_TOKENS = 4096


def _extract_text_blocks(payload: object) -> str:
    if not isinstance(payload, dict) or "error" in payload:
        raise ProviderError()
    content = payload.get("content")
    if not isinstance(content, list):
        raise ProviderError()
    parts: list[str] = []
    for block in content:
        if not isinstance(block, dict):
            raise ProviderError()
        if block.get("type") == "text":
            text = block.get("text")
            if not isinstance(text, str):
                raise ProviderError()
            parts.append(text)
    return "".join(parts)


def _format_messages(messages: Sequence[Mapping[str, str]]) -> list[dict[str, str]]:
    formatted: list[dict[str, str]] = []
    for message in messages:
        role = message.get("role", "")
        if role not in ("user", "assistant"):
            raise ProviderError()
        formatted.append({"role": role, "content": message.get("content", "")})
    return formatted


def _delta_text(payload: object) -> str | None:
    """Text of one stream event; None marks the end of the message."""

    if not isinstance(payload, dict) or "error" in payload:
        raise ProviderError()
    match payload.get("type"):
        case "message_stop":
            return None
        case "content_block_delta":
            delta = payload.get("delta")
            if not isinstance(delta, dict):
                raise ProviderError()
            if delta.get("type") == "text_delta":
                return optional_text(delta.get("text"))
    return ""


async def _deltas(response: httpx.Response) -> AsyncIterator[str]:
    try:
        async for raw_event in data_events(response):
            text = _delta_text(json.loads(raw_event))
            if text is None:
                return
            if text:
                yield text
    except (httpx.HTTPError, ValueError, RecursionError):
        pass
    raise ProviderError()


class AnthropicChatAdapter:
    def __init__(
        self,
        *,
        endpoint: str = DEFAULT_ANTHROPIC_ENDPOINT,
        transport: httpx.AsyncBaseTransport | None = None,
        budgets: Budgets = DEFAULT_BUDGETS,
    ) -> None:
        self._endpoint = validate_endpoint(endpoint)
        self._transport = transport
        self._budgets = budgets

    def _request(
        self,
        *,
        model: str,
        messages: Sequence[Mapping[str, str]],
        credential: str,
        stream: bool,
    ) -> AbstractAsyncContextManager[httpx.Response]:
        return request_response(
            endpoint=self._endpoint,
            transport=self._transport,
            budgets=self._budgets,
            credential=credential,
            headers={
                "x-api-key": credential,
                "anthropic-version": ANTHROPIC_VERSION,
                "content-type": "application/json",
            },
            body={
                "model": model,
                "max_tokens": MAX_TOKENS,
                "messages": _format_messages(messages),
                "stream": stream,
            },
        )

    async def complete(
        self, *, model: str, messages: Sequence[Mapping[str, str]], credential: str
    ) -> str:
        return await complete_text(
            self._request(
                model=model, messages=messages, credential=credential, stream=False
            ),
            _extract_text_blocks,
            self._budgets,
        )

    @asynccontextmanager
    async def stream(
        self, *, model: str, messages: Sequence[Mapping[str, str]], credential: str
    ) -> AsyncIterator[AsyncIterator[str]]:
        async with stream_response(
            self._request(
                model=model, messages=messages, credential=credential, stream=True
            ),
            _deltas,
            self._budgets,
        ) as deltas:
            yield deltas
