"""Outbound text-only Anthropic Messages API adapter."""

import json
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager

import httpx

from app.llm.common import (
    ProviderError,
    data_events,
    operation_budget,
    request_response,
    stream_response,
)
from app.llm.common import (
    endpoint as validate_endpoint,
)
from app.services.credentials import is_bearer_credential

DEFAULT_ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages"
DEFAULT_ANTHROPIC_VERSION = "2023-06-01"
DEFAULT_MAX_TOKENS = 4096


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


def _format_messages(
    messages: Sequence[Mapping[str, str]],
) -> tuple[str | None, list[dict[str, str]]]:
    system_parts: list[str] = []
    formatted: list[dict[str, str]] = []
    for message in messages:
        role = message.get("role", "")
        content = message.get("content", "")
        if role == "system":
            if content:
                system_parts.append(content)
        elif role in ("user", "assistant"):
            formatted.append({"role": role, "content": content})
        else:
            raise ProviderError()
    system_prompt = "\n\n".join(system_parts) if system_parts else None
    return system_prompt, formatted


async def _deltas(response: httpx.Response) -> AsyncIterator[str]:
    try:
        async for raw_event in data_events(response):
            payload = json.loads(raw_event)
            if not isinstance(payload, dict) or "error" in payload:
                raise ProviderError()
            event_type = payload.get("type")
            if event_type == "message_stop":
                return
            if event_type == "content_block_delta":
                delta = payload.get("delta")
                if not isinstance(delta, dict):
                    raise ProviderError()
                if delta.get("type") == "text_delta":
                    text = delta.get("text")
                    if text is not None and not isinstance(text, str):
                        raise ProviderError()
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
        api_version: str = DEFAULT_ANTHROPIC_VERSION,
        max_tokens: int = DEFAULT_MAX_TOKENS,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._endpoint = validate_endpoint(endpoint)
        self._api_version = api_version
        self._max_tokens = max_tokens
        self._transport = transport

    @asynccontextmanager
    async def _response(
        self,
        *,
        model: str,
        messages: Sequence[Mapping[str, str]],
        credential: str,
        stream: bool,
    ) -> AsyncIterator[httpx.Response]:
        if not is_bearer_credential(credential):
            raise ProviderError()
        system_prompt, formatted_messages = _format_messages(messages)
        body: dict[str, object] = {
            "model": model,
            "max_tokens": self._max_tokens,
            "messages": formatted_messages,
            "stream": stream,
        }
        if system_prompt is not None:
            body["system"] = system_prompt

        async with request_response(
            endpoint=self._endpoint,
            transport=self._transport,
            headers={
                "x-api-key": credential,
                "anthropic-version": self._api_version,
                "content-type": "application/json",
            },
            body=body,
        ) as response:
            yield response

    async def complete(
        self, *, model: str, messages: Sequence[Mapping[str, str]], credential: str
    ) -> str:
        try:
            async with (
                operation_budget(),
                self._response(
                    model=model, messages=messages, credential=credential, stream=False
                ) as response,
            ):
                try:
                    await response.aread()
                    return _extract_text_blocks(response.json())
                except (httpx.HTTPError, ValueError, RecursionError):
                    pass
                raise ProviderError()
        except TimeoutError:
            # Raise outside the handler so the failure stays context-free.
            pass
        raise ProviderError()

    @asynccontextmanager
    async def stream(
        self, *, model: str, messages: Sequence[Mapping[str, str]], credential: str
    ) -> AsyncIterator[AsyncIterator[str]]:
        async with stream_response(
            self._response(
                model=model, messages=messages, credential=credential, stream=True
            ),
            _deltas,
        ) as deltas:
            yield deltas
