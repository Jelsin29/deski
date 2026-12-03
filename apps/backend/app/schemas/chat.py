from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

Role = Literal["user", "assistant", "system"]


class ChatCreateRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=10000)
    chat_id: str | None = Field(default=None, max_length=128)
    document_ids: list[str] = Field(default_factory=list)


class ChatCreateResponse(BaseModel):
    chat_id: str
    message_id: str
    reply: str


class ChatSummary(BaseModel):
    id: str
    title: str
    updated_at: datetime


class ChatListResponse(BaseModel):
    chats: list[ChatSummary]


class ChatMessage(BaseModel):
    id: str
    role: Role
    content: str
    created_at: datetime


class ChatDetailResponse(BaseModel):
    id: str
    title: str
    messages: list[ChatMessage]
    updated_at: datetime


class ChatDeleteResponse(BaseModel):
    deleted: bool
    chat_id: str
