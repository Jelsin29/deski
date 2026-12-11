"""Bound request bodies at the HTTP boundary."""

from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# A valid request may carry a 1,000,000-character document. JSON escaping can
# expand one character to 12 bytes (an astral character written as a \uXXXX
# surrogate pair), and the 255-character name is bounded the same way, so the
# worst valid body is about 12 MB plus envelope overhead. 16 MiB covers it.
MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024


class BodyLimitMiddleware:
    """Raise 413 once a request streams more than ``max_body_bytes``.

    The error surfaces where the route reads the body, so each route's own
    error policy builds the response. Content-Length is not trusted: bytes
    are counted as they arrive.
    """

    def __init__(self, app: ASGIApp, max_body_bytes: int = MAX_REQUEST_BODY_BYTES):
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > self.max_body_bytes:
                raise HTTPException(413, "Request too large")
            return message

        await self.app(scope, limited_receive, send)
