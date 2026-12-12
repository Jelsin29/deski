"""Shared transport and SSE handling for outbound chat adapters."""

import asyncio
import json
import re
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import (
    AbstractAsyncContextManager,
    AsyncExitStack,
    aclosing,
    asynccontextmanager,
)
from dataclasses import dataclass
from time import monotonic
from urllib.parse import urlsplit

import httpx

from app.core.credentials import is_bearer_credential


@dataclass(frozen=True)
class Budgets:
    """Seconds allowed for each phase of one outbound provider call.

    Intentional for interactive chat: httpx's defaults (5s per read) expire
    legitimate completions, so every call gets a finite connect, per-read
    inactivity (read), write, pool and overall operation budget. Failures stay
    generic and requests are never retried automatically (a retry would
    re-spend provider credit on an operation the caller may not want repeated).
    """

    connect: float = 10.0
    read: float = 60.0
    write: float = 30.0
    pool: float = 10.0
    operation: float = 300.0


DEFAULT_BUDGETS = Budgets()
MAX_COMPLETION_BYTES = 2 * 1024 * 1024
MAX_SSE_EVENT_CHARS = 1_048_576

# Bounded failure categories: fixed details without upstream bodies or
# credentials. Everything outside these categories stays generic.


class ProviderError(RuntimeError):
    """An upstream request or response failed without provider details."""

    def __init__(self) -> None:
        super().__init__("Provider request failed")


class ProviderAuthError(ProviderError):
    """The provider rejected the credential (upstream 401 or 403)."""


class ProviderRateLimitError(ProviderError):
    """The provider rate-limited the request (upstream 429)."""


class ProviderTimeoutError(ProviderError):
    """The provider did not respond within the intentional budgets."""


def classify_status(status_code: int) -> ProviderError:
    """Map an upstream HTTP status to its bounded failure category."""

    if status_code in (401, 403):
        return ProviderAuthError()
    if status_code == 429:
        return ProviderRateLimitError()
    return ProviderError()


def classify_exception(error: BaseException) -> ProviderError:
    """Map a transport exception to its bounded failure category."""

    if isinstance(error, httpx.TimeoutException):
        return ProviderTimeoutError()
    return ProviderError()


def transport_timeouts(budgets: Budgets) -> httpx.Timeout:
    """Explicit connect, per-read inactivity, write and pool budgets."""

    return httpx.Timeout(
        connect=budgets.connect,
        read=budgets.read,
        write=budgets.write,
        pool=budgets.pool,
    )


class BoundedDeltas:
    """Enforce inactivity and overall budgets on a delta stream.

    Deliberately transport-independent so the same bounded policy holds for any
    transport, including test doubles that ignore httpx timeouts: a pause longer
    than the read budget, or a stream longer than the operation budget, fails
    safely as ProviderError instead of waiting forever.
    """

    def __init__(
        self, stream: AsyncIterator[str], *, idle: float, budget: float
    ) -> None:
        self._stream = stream
        self._idle = idle
        self._budget = budget
        self._deadline: float | None = None

    def __aiter__(self) -> "BoundedDeltas":
        return self

    async def __anext__(self) -> str:
        if self._deadline is None:
            self._deadline = monotonic() + self._budget
        remaining = self._deadline - monotonic()
        if remaining <= 0:
            raise ProviderTimeoutError()
        try:
            async with asyncio.timeout(min(self._idle, remaining)):
                return await self._stream.__anext__()
        except TimeoutError:
            # Raise outside the handler so the failure stays context-free.
            pass
        raise ProviderTimeoutError()


def _https_url(value: str) -> httpx.URL | None:
    if any(char.isspace() or ord(char) < 32 for char in value):
        return None
    if any(char in value for char in "?#\\"):
        return None
    try:
        parts = urlsplit(value)
        url = httpx.URL(value)
    except (ValueError, httpx.InvalidURL):
        return None
    if url.scheme == "https" and url.host and "@" not in parts.netloc:
        return url
    return None


def endpoint(value: str) -> httpx.URL:
    url = _https_url(value)
    if url is None:
        raise ValueError("Invalid provider endpoint")
    return url


def optional_text(value: object) -> str:
    """Return a delta string, treating None as empty and rejecting other types."""

    if value is None:
        return ""
    if not isinstance(value, str):
        raise ProviderError()
    return value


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
        if len(pending) > MAX_SSE_EVENT_CHARS:
            raise ProviderError()
    if pending:
        yield pending


async def data_events(response: httpx.Response) -> AsyncIterator[str]:
    data: list[str] = []
    event_chars = 0
    async for line in _sse_lines(response.aiter_text()):
        if line:
            field, _, value = line.partition(":")
            if field == "data":
                piece = value.removeprefix(" ")
                event_chars += len(piece)
                if event_chars > MAX_SSE_EVENT_CHARS:
                    raise ProviderError()
                data.append(piece)
            continue
        if data:
            yield "\n".join(data)
            data.clear()
            event_chars = 0


@asynccontextmanager
async def request_response(
    *,
    endpoint: httpx.URL,
    transport: httpx.AsyncBaseTransport | None,
    budgets: Budgets,
    credential: str,
    headers: Mapping[str, str],
    body: Mapping[str, object],
) -> AsyncIterator[httpx.Response]:
    if not is_bearer_credential(credential):
        raise ProviderError()
    async with AsyncExitStack() as stack:
        client = await stack.enter_async_context(
            httpx.AsyncClient(
                transport=transport,
                trust_env=False,
                follow_redirects=False,
                timeout=transport_timeouts(budgets),
            )
        )
        try:
            response = await stack.enter_async_context(
                client.stream("POST", endpoint, headers=headers, json=body)
            )
        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as error:
            response = None
            failure = classify_exception(error)
        if response is None:
            raise failure
        if not response.is_success:
            raise classify_status(response.status_code)
        yield response


async def _read_bounded(response: httpx.Response, max_bytes: int) -> bytes:
    body = bytearray()
    async for chunk in response.aiter_bytes():
        if len(body) + len(chunk) > max_bytes:
            raise ProviderError()
        body.extend(chunk)
    return bytes(body)


async def complete_text(
    response_context: AbstractAsyncContextManager[httpx.Response],
    extract: Callable[[object], str],
    budgets: Budgets,
) -> str:
    """Read one non-streaming response and extract its text within the budget."""

    try:
        async with (
            asyncio.timeout(budgets.operation),
            response_context as response,
        ):
            try:
                body = await _read_bounded(response, MAX_COMPLETION_BYTES)
                return extract(json.loads(body))
            except (httpx.HTTPError, ValueError, RecursionError):
                pass
            raise ProviderError()
    except TimeoutError:
        # Raise outside the handler so the failure stays context-free.
        pass
    raise ProviderTimeoutError()


@asynccontextmanager
async def stream_response(
    response_context: AbstractAsyncContextManager[httpx.Response],
    deltas: Callable[[httpx.Response], AsyncIterator[str]],
    budgets: Budgets,
) -> AsyncIterator[AsyncIterator[str]]:
    async with response_context as response:
        media_type = response.headers.get("content-type", "").partition(";")[0]
        if media_type.strip().lower() != "text/event-stream":
            raise ProviderError()
        async with aclosing(deltas(response)) as stream:
            yield BoundedDeltas(
                stream,
                idle=budgets.read,
                budget=budgets.operation,
            )
