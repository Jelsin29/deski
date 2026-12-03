from datetime import datetime, timezone
from uuid import uuid4

from fastapi import HTTPException

from app.schemas.chat import (
    ChatCreateRequest,
    ChatCreateResponse,
    ChatDeleteResponse,
    ChatDetailResponse,
    ChatListResponse,
    ChatMessage,
    ChatSummary,
)


class ChatService:
    def __init__(self) -> None:
        self._chats: dict[str, dict] = {}

    def _now(self) -> datetime:
        return datetime.now(timezone.utc)

    def _build_title(self, message: str) -> str:
        cleaned = " ".join(message.strip().split())
        return cleaned[:48] + ("..." if len(cleaned) > 48 else "")

    def create_or_append_chat(self, payload: ChatCreateRequest) -> ChatCreateResponse:
        now = self._now()
        chat_id = payload.chat_id or f"c_{uuid4().hex[:8]}"

        if chat_id not in self._chats:
            self._chats[chat_id] = {
                "id": chat_id,
                "title": self._build_title(payload.message),
                "messages": [],
                "updated_at": now,
            }

        chat = self._chats[chat_id]
        user_msg = ChatMessage(
            id=f"m_{uuid4().hex[:8]}",
            role="user",
            content=payload.message,
            created_at=now,
        )
        chat["messages"].append(user_msg)

        doc_note = f" [{len(payload.document_ids)} doküman bağlı]" if payload.document_ids else ""
        reply_text = f"Mesajınız alındı{doc_note}: {payload.message}"
        assistant_msg = ChatMessage(
            id=f"m_{uuid4().hex[:8]}",
            role="assistant",
            content=reply_text,
            created_at=self._now(),
        )
        chat["messages"].append(assistant_msg)
        chat["updated_at"] = assistant_msg.created_at

        return ChatCreateResponse(
            chat_id=chat_id,
            message_id=assistant_msg.id,
            reply=reply_text,
        )

    def list_chats(self) -> ChatListResponse:
        summaries = [
            ChatSummary(
                id=chat["id"],
                title=chat["title"],
                updated_at=chat["updated_at"],
            )
            for chat in self._chats.values()
        ]
        summaries.sort(key=lambda item: item.updated_at, reverse=True)
        return ChatListResponse(chats=summaries)

    def get_chat(self, chat_id: str) -> ChatDetailResponse:
        chat = self._chats.get(chat_id)
        if not chat:
            raise HTTPException(status_code=404, detail="Sohbet bulunamadı")

        return ChatDetailResponse(
            id=chat["id"],
            title=chat["title"],
            messages=chat["messages"],
            updated_at=chat["updated_at"],
        )

    def delete_chat(self, chat_id: str) -> ChatDeleteResponse:
        if chat_id not in self._chats:
            raise HTTPException(status_code=404, detail="Sohbet bulunamadı")

        del self._chats[chat_id]
        return ChatDeleteResponse(deleted=True, chat_id=chat_id)


chat_service = ChatService()
