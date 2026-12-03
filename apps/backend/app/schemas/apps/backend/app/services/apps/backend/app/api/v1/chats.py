from fastapi import APIRouter

from app.schemas.chat import (
    ChatCreateRequest,
    ChatCreateResponse,
    ChatDeleteResponse,
    ChatDetailResponse,
    ChatListResponse,
)
from app.services.chat_service import chat_service

router = APIRouter(tags=["chats"])


@router.post("/chat", response_model=ChatCreateResponse)
async def post_chat(payload: ChatCreateRequest) -> ChatCreateResponse:
    return chat_service.create_or_append_chat(payload)


@router.get("/chats", response_model=ChatListResponse)
async def get_chats() -> ChatListResponse:
    return chat_service.list_chats()


@router.get("/chats/{chat_id}", response_model=ChatDetailResponse)
async def get_chat_by_id(chat_id: str) -> ChatDetailResponse:
    return chat_service.get_chat(chat_id)


@router.delete("/chats/{chat_id}", response_model=ChatDeleteResponse)
async def delete_chat_by_id(chat_id: str) -> ChatDeleteResponse:
    return chat_service.delete_chat(chat_id)
