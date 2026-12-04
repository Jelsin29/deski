"""Outbound text-only Anthropic Messages API adapter."""

import json
import re
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import AsyncExitStack, aclosing, asynccontextmanager
from urllib.parse import urlsplit

import httpx

from app.llm.openai import ProviderError
from app.services.credentials import is_bearer_credential

DEFAULT_ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages"
DEFAULT_ANTHROPIC_VERSION = "2023-06-01"
DEFAULT_MAX_TOKENS = 4096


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
            raw_event = "\n".join(data)
            data.clear()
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
        self._endpoint = _endpoint(endpoint)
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
                        headers={
                            "x-api-key": credential,
                            "anthropic-version": self._api_version,
                            "content-type": "application/json",
                        },
                        json=body,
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
                return _extract_text_blocks(response.json())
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
