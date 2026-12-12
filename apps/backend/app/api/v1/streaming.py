"""POST SSE transport; no provider or persistence implementation."""

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager, suppress
from typing import Annotated

from anyio import CancelScope, create_task_group
from fastapi import APIRouter, Depends, HTTPException
from pydantic import TypeAdapter
from starlette.responses import StreamingResponse

from app.api.v1.contracts import (
    ChatRequest,
    ChatStreamEvent,
    ErrorResponse,
    StreamDone,
    StreamError,
    StreamStart,
)
from app.api.v1.dependencies import ChatService, chat_http_errors, get_chat_service

router = APIRouter()
validator = TypeAdapter(ChatStreamEvent)


async def close(upstream):
    with CancelScope(shield=True):
        with suppress(Exception):
            await upstream.aclose()


async def pull(upstream):
    # Isolate producer cleanup from Starlette's level-cancelled disconnect scope.
    task = asyncio.create_task(anext(upstream))
    try:
        return await asyncio.shield(task)
    finally:
        if not task.done():
            task.cancel()
            with CancelScope(shield=True):
                with suppress(asyncio.CancelledError, Exception):
                    await task


def frame(event: ChatStreamEvent) -> str:
    return f"event: {event.event}\ndata: {event.data.model_dump_json()}\n\n"


@asynccontextmanager
async def opened(service: ChatService, payload: ChatRequest):
    """Yield the open upstream and its validated first event; always close it."""
    upstream = None
    try:
        try:
            with chat_http_errors():
                upstream = await service.open(payload)
                first = validator.validate_python(await pull(upstream))
        except HTTPException:
            # Known failures were already mapped by chat_http_errors.
            raise
        except Exception:
            # Anything else, including an invalid first event, stays generic.
            first = None
        if not isinstance(first, StreamStart):
            raise HTTPException(503, "Chat service unavailable")
        yield upstream, first
    finally:
        if upstream is not None:
            await close(upstream)


class EventStreamResponse(StreamingResponse):
    def __init__(self, service: ChatService, payload: ChatRequest):
        self.service = service
        self.payload = payload
        # The real body exists only once the upstream is open; see __call__.
        super().__init__(
            (),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache"},
        )

    async def __call__(self, scope, receive, send):
        failure = None
        # Monitor receive even before response headers and on ASGI 2.4+, where
        # watching for send failures alone cannot interrupt a stalled provider.
        async with create_task_group() as group:

            async def disconnect():
                await self.listen_for_disconnect(receive)
                group.cancel_scope.cancel()

            group.start_soon(disconnect)
            try:
                async with opened(self.service, self.payload) as (upstream, first):
                    self.body_iterator = self.frames(upstream, first)
                    with suppress(OSError):
                        await self.stream_response(send)
            except HTTPException as error:
                failure = error
            finally:
                group.cancel_scope.cancel()
        if failure is not None:
            raise failure

    async def frames(
        self, upstream: AsyncGenerator[ChatStreamEvent, None], first: StreamStart
    ) -> AsyncGenerator[str, None]:
        yield frame(first)
        try:
            while True:
                event = validator.validate_python(await pull(upstream))
                if isinstance(event, (StreamStart, StreamError)):
                    break
                yield frame(event)
                if isinstance(event, StreamDone):
                    return
        except Exception:
            pass
        yield frame(StreamError(data={"detail": "Chat stream failed"}))


@router.post(
    "/chat/stream",
    tags=["chat"],
    response_class=EventStreamResponse,
    status_code=200,
    response_model=ChatStreamEvent,
    responses={
        200: {
            "content": {
                "text/event-stream": {
                    "schema": {
                        "oneOf": [
                            {"$ref": f"#/components/schemas/Stream{kind}"}
                            for kind in ("Start", "Delta", "Done", "Error")
                        ],
                    }
                }
            }
        },
        404: {"model": ErrorResponse},
        503: {"model": ErrorResponse},
    },
    description=(
        "POST SSE: start, delta*, done or error. Schema describes decoded events."
    ),
)
async def stream_chat(
    payload: ChatRequest,
    service: Annotated[ChatService, Depends(get_chat_service)],
) -> EventStreamResponse:
    return EventStreamResponse(service, payload)
