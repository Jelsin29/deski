"""Outbound text-only OpenAI-compatible Chat Completions adapter."""

import json
import re
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import AsyncExitStack, aclosing, asynccontextmanager
from urllib.parse import urlsplit

import httpx

from app.services.credentials import is_bearer_credential


class ProviderError(RuntimeError):
    """An upstream request or response failed without provider details."""

    def __init__(self) -> None:
        super().__init__("Provider request failed")


def _endpoint(value: str) -> httpx.URL:
    try:
        if not any(char.isspace() or ord(char) < 32 for char in value) and not any(
            char in value for char in "?#\\"
        ):
            parts = urlsplit(value)
            url = httpx.URL(value)
            if url.scheme == "https" and url.host and "@" not in parts.netloc:
                return url
    except (ValueError, httpx.InvalidURL):
        pass
    raise ValueError("Invalid provider endpoint")


def _choice(payload: object) -> dict | None:
    if isinstance(payload, dict) and "error" not in payload:
        choices = payload.get("choices")
        if isinstance(choices, list):
            if not choices:
                return None
            if isinstance(choices[0], dict):
                return choices[0]
    raise ProviderError()


async def _sse_lines(chunks: AsyncIterator[str]) -> AsyncIterator[str]:
    pending = ""
    after_cr = False
    async for chunk in chunks:
        if not chunk:
            continue
        if after_cr:
            chunk = chunk.removeprefix("\n")
        after_cr = chunk.endswith("\r")
        start = 0
        # Unlike str.splitlines(), SSE treats only CR, LF, and CRLF as line breaks.
        for boundary in re.finditer(r"\r\n?|\n", chunk):
            yield pending + chunk[start : boundary.start()]
            pending = ""
            start = boundary.end()
        pending += chunk[start:]
    if pending:
        yield pending


async def _deltas(response: httpx.Response) -> AsyncIterator[str]:
    data: list[str] = []
    try:
        async for line in _sse_lines(response.aiter_text()):
            if line:
                field, _, value = line.partition(":")
                if field == "data":
                    data.append(value.removeprefix(" "))
                continue
            if not data:
                continue
            event = "\n".join(data)
            data.clear()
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
        self._endpoint = _endpoint(endpoint)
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
        async with AsyncExitStack() as stack:
            client = await stack.enter_async_context(
                httpx.AsyncClient(
                    transport=self._transport, trust_env=False, follow_redirects=False
                )
            )
            try:
                response = await stack.enter_async_context(
                    client.stream(
                        "POST",
                        self._endpoint,
                        headers={"Authorization": f"Bearer {credential}"},
                        json={
                            "model": model,
                            "messages": [dict(message) for message in messages],
                            "stream": stream,
                        },
                    )
                )
            except (httpx.HTTPError, httpx.InvalidURL, ValueError):
                response = None
            if response is None or not response.is_success:
                raise ProviderError()
            yield response

    async def complete(
        self, *, model: str, messages: Sequence[Mapping[str, str]], credential: str
    ) -> str:
        async with self._response(
            model=model, messages=messages, credential=credential, stream=False
        ) as response:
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

    @asynccontextmanager
    async def stream(
        self, *, model: str, messages: Sequence[Mapping[str, str]], credential: str
    ) -> AsyncIterator[AsyncIterator[str]]:
        async with self._response(
            model=model, messages=messages, credential=credential, stream=True
        ) as response:
            media_type = response.headers.get("content-type", "").partition(";")[0]
            if media_type.strip().lower() != "text/event-stream":
                raise ProviderError()
            async with aclosing(_deltas(response)) as deltas:
                yield deltas
