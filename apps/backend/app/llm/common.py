"""Shared transport and SSE handling for outbound chat adapters."""

import re
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import (
    AbstractAsyncContextManager,
    AsyncExitStack,
    aclosing,
    asynccontextmanager,
)
from urllib.parse import urlsplit

import httpx


class ProviderError(RuntimeError):
    """An upstream request or response failed without provider details."""

    def __init__(self) -> None:
        super().__init__("Provider request failed")


def endpoint(value: str) -> httpx.URL:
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
        # SSE treats only CR, LF, and CRLF as line breaks.
        for boundary in re.finditer(r"\r\n?|\n", chunk):
            yield pending + chunk[start : boundary.start()]
            pending = ""
            start = boundary.end()
        pending += chunk[start:]
    if pending:
        yield pending


async def data_events(response: httpx.Response) -> AsyncIterator[str]:
    data: list[str] = []
    async for line in _sse_lines(response.aiter_text()):
        if line:
            field, _, value = line.partition(":")
            if field == "data":
                data.append(value.removeprefix(" "))
            continue
        if data:
            yield "\n".join(data)
            data.clear()


@asynccontextmanager
async def request_response(
    *,
    endpoint: httpx.URL,
    transport: httpx.AsyncBaseTransport | None,
    headers: Mapping[str, str],
    body: Mapping[str, object],
) -> AsyncIterator[httpx.Response]:
    async with AsyncExitStack() as stack:
        client = await stack.enter_async_context(
            httpx.AsyncClient(
                transport=transport, trust_env=False, follow_redirects=False
            )
        )
        try:
            response = await stack.enter_async_context(
                client.stream("POST", endpoint, headers=headers, json=body)
            )
        except (httpx.HTTPError, httpx.InvalidURL, ValueError):
            response = None
        if response is None or not response.is_success:
            raise ProviderError()
        yield response


@asynccontextmanager
async def stream_response(
    response_context: AbstractAsyncContextManager[httpx.Response],
    deltas: Callable[[httpx.Response], AsyncIterator[str]],
) -> AsyncIterator[AsyncIterator[str]]:
    async with response_context as response:
        media_type = response.headers.get("content-type", "").partition(";")[0]
        if media_type.strip().lower() != "text/event-stream":
            raise ProviderError()
        async with aclosing(deltas(response)) as stream:
            yield stream
