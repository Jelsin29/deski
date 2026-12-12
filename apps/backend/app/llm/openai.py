"""Outbound text-only OpenAI-compatible Chat Completions adapter."""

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

DEFAULT_OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions"
# DeepSeek speaks the OpenAI Chat Completions protocol at its own endpoint.
DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions"


def _choice(payload: object) -> dict | None:
    if not isinstance(payload, dict) or "error" in payload:
        raise ProviderError()
    choices = payload.get("choices")
    if not isinstance(choices, list):
        raise ProviderError()
    if not choices:
        return None
    if not isinstance(choices[0], dict):
        raise ProviderError()
    return choices[0]


def _message_content(payload: object) -> str:
    choice = _choice(payload)
    message = choice.get("message") if choice is not None else None
    if isinstance(message, dict) and isinstance(message.get("content"), str):
        return message["content"]
    raise ProviderError()


def _delta_text(event: str) -> str:
    choice = _choice(json.loads(event))
    if choice is None:
        return ""
    delta = choice.get("delta")
    if not isinstance(delta, dict):
        raise ProviderError()
    return optional_text(delta.get("content"))


async def _deltas(response: httpx.Response) -> AsyncIterator[str]:
    try:
        async for event in data_events(response):
            if event == "[DONE]":
                return
            if text := _delta_text(event):
                yield text
    except (httpx.HTTPError, ValueError, RecursionError):
        pass
    raise ProviderError()


class OpenAIChatAdapter:
    def __init__(
        self,
        *,
        endpoint: str = DEFAULT_OPENAI_ENDPOINT,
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
