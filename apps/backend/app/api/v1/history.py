from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Response
from pydantic import TypeAdapter

from app.api.v1.contracts import ChatSummary, ErrorResponse, HistoryMessage, OpaqueId
from app.api.v1.dependencies import HistoryService, get_history_service
from app.services import StorageUnavailable
from app.services.history import ChatNotFound

router = APIRouter(
    tags=["history"],
    responses={503: {"model": ErrorResponse}},
)
History = Annotated[HistoryService, Depends(get_history_service)]
ChatId = Annotated[OpaqueId, Path()]


@contextmanager
def history_errors() -> Iterator[None]:
    try:
        yield
    except ChatNotFound:
        raise HTTPException(404, "Chat not found") from None
    except StorageUnavailable:
        raise HTTPException(503, "History service unavailable") from None


@router.get("/chats", response_model=list[ChatSummary])
async def list_chats(service: History) -> list[ChatSummary]:
    with history_errors():
        items = TypeAdapter(list[ChatSummary]).validate_python(
            await service.list_chats()
        )
    return sorted(items, key=lambda item: item.updated_at, reverse=True)


@router.get(
    "/chats/{chat_id}/messages",
    response_model=list[HistoryMessage],
    responses={404: {"model": ErrorResponse}},
)
async def messages(chat_id: ChatId, service: History) -> list[HistoryMessage]:
    with history_errors():
        items = TypeAdapter(list[HistoryMessage]).validate_python(
            await service.messages(chat_id)
        )
    return sorted(items, key=lambda item: item.created_at)


@router.delete(
    "/chats/{chat_id}", status_code=204, responses={404: {"model": ErrorResponse}}
)
async def delete_chat(chat_id: ChatId, service: History) -> Response:
    with history_errors():
        await service.delete(chat_id)
    return Response(status_code=204)
