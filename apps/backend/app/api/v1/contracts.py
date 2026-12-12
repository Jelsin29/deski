"""HTTP contracts: the shared domain models plus the API-only request shapes."""

from pydantic import BaseModel, Field, SecretStr, field_validator

from app.domain import (
    MAX_ASSISTANT_CHARS,
    AssistantMessage,
    ChatRequest,
    ChatResponse,
    ChatStreamEvent,
    ChatSummary,
    DocumentContent,
    DocumentName,
    DocumentResponse,
    HistoryMessage,
    ModelName,
    NonblankMessage,
    OpaqueId,
    Provider,
    RequestModel,
    SettingsPatch,
    SettingsResponse,
    StreamDelta,
    StreamDone,
    StreamError,
    StreamStart,
)

__all__ = [
    "MAX_ASSISTANT_CHARS",
    "AssistantMessage",
    "ChatRequest",
    "ChatResponse",
    "ChatStreamEvent",
    "ChatSummary",
    "DocumentContent",
    "DocumentName",
    "DocumentRequest",
    "DocumentResponse",
    "ErrorResponse",
    "HistoryMessage",
    "ModelName",
    "NonblankMessage",
    "OpaqueId",
    "Provider",
    "RequestModel",
    "SettingsPatch",
    "SettingsResponse",
    "StreamDelta",
    "StreamDone",
    "StreamError",
    "StreamStart",
    "TokenRequest",
    "TokenResponse",
]


class DocumentRequest(RequestModel):
    document_name: DocumentName
    content: DocumentContent


class TokenRequest(RequestModel):
    api_key: SecretStr = Field(min_length=1, max_length=4096)

    @field_validator("api_key")
    @classmethod
    def require_nonblank_key(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().strip():
            raise ValueError("Credential must not be blank")
        return value


class TokenResponse(BaseModel):
    provider: Provider
    configured: bool


class ErrorResponse(BaseModel):
    detail: str
