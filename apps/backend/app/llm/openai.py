"""Outbound text-only OpenAI-compatible Chat Completions adapter."""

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


def _choice(payload: object) -> dict | None:
    if isinstance(payload, dict) and "error" not in payload:
        choices = payload.get("choices")
        if isinstance(choices, list):
            if not choices:
                return None
            if isinstance(choices[0], dict):
                return choices[0]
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
        async with request_response(
            endpoint=self._endpoint,
            transport=self._transport,
            headers={"Authorization": f"Bearer {credential}"},
            body={
                "model": model,
                "messages": [dict(message) for message in messages],
                "stream": stream,
            },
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
                    choice = _choice(response.json())
                    message = choice.get("message") if choice is not None else None
                    if isinstance(message, dict) and isinstance(
                        message.get("content"), str
                    ):
                        return message["content"]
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
