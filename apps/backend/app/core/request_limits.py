"""Bound request bodies at the HTTP boundary."""

from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.profile_token import has_valid_bearer

# A valid request may carry a 1,000,000-character document. JSON escaping can
# expand one character to 12 bytes (an astral character written as a \uXXXX
# surrogate pair), and the 255-character name is bounded the same way, so the
# worst valid body is about 12 MB plus envelope overhead. 16 MiB covers it.
MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024


class BodyLimitMiddleware:
    """Reject unauthenticated or oversized bodies before buffering them.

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
        checked_auth = False
        received = 0

        async def limited_receive() -> Message:
            nonlocal checked_auth, received
            if not checked_auth:
                checked_auth = True
                token = getattr(scope["app"].state, "profile_token", None)
                if token is not None:
                    auth_headers = [
                        value.decode("latin-1")
                        for name, value in scope.get("headers", ())
                        if name.lower() == b"authorization"
                    ]
                    if not has_valid_bearer(auth_headers, token):
                        raise HTTPException(
                            401,
                            "Profile authorization required",
                            headers={"WWW-Authenticate": "Bearer"},
                        )
            message = await receive()
            received += len(message.get("body", b""))
            if received > self.max_body_bytes:
                raise HTTPException(413, "Request too large")
            return message

        await self.app(scope, limited_receive, send)
