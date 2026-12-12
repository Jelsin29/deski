"""Outbound text-only OpenAI-compatible Chat Completions adapter."""

import json
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager

import httpx

from app.llm.common import (
    ProviderError,
    complete_text,
    data_events,
    request_response,
    stream_response,
)
from app.llm.common import (
    endpoint as validate_endpoint,
)


def _choice(payload: object) -> dict | None:
    if isinstance(payload, dict) and "error" not in payload:
        choices = payload.get("choices")
        if isinstance(choices, list):
            if not choices:
                return None
            if isinstance(choices[0], dict):
                return choices[0]
    raise ProviderError()


def _message_content(payload: object) -> str:
    choice = _choice(payload)
    message = choice.get("message") if choice is not None else None
    if isinstance(message, dict) and isinstance(message.get("content"), str):
        return message["content"]
    raise ProviderError()


async def _deltas(response: httpx.Response) -> AsyncIterator[str]:
    try:
        async for event in data_events(response):
            if event == "[DONE]":
                return
            choice = _choice(json.loads(event))
            if choice is None:
                continue
            delta = choice.get("delta")
            if not isinstance(delta, dict):
                raise ProviderError()
            content = delta.get("content")
            if content is not None and not isinstance(content, str):
                raise ProviderError()
            if content:
                yield content
    except (httpx.HTTPError, ValueError, RecursionError):
        pass
    raise ProviderError()


class OpenAIChatAdapter:
    def __init__(
        self,
        *,
        endpoint: str = "https://api.openai.com/v1/chat/completions",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._endpoint = validate_endpoint(endpoint)
        self._transport = transport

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
            credential=credential,
            headers={"Authorization": f"Bearer {credential}"},
            body={
                "model": model,
                "messages": [dict(message) for message in messages],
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
            _message_content,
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
        ) as deltas:
            yield deltas
