"""Models shared by the HTTP routes, services and storage; no HTTP or SQL imports."""

from datetime import UTC
from enum import StrEnum
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

NonblankMessage = Annotated[
    str, StringConstraints(min_length=1, max_length=10000, pattern=r"\S")
]
# Assistant replies keep the nonblank rule at a larger cap than user input.
MAX_ASSISTANT_CHARS = 100_000
AssistantMessage = Annotated[
    str,
    StringConstraints(min_length=1, max_length=MAX_ASSISTANT_CHARS, pattern=r"\S"),
]
OpaqueId = Annotated[
    str, StringConstraints(min_length=1, max_length=128, pattern=r"\S")
]
DocumentName = Annotated[
    str, StringConstraints(min_length=1, max_length=255, pattern=r"\S")
]
DocumentContent = Annotated[
    str, StringConstraints(min_length=1, max_length=1000000, pattern=r"\S")
]
ModelName = Annotated[
    str, StringConstraints(min_length=1, max_length=128, pattern=r"\S")
]


# Attachments are resolved once per listed ID, so both bounds cap prompt size.
MAX_DOCUMENT_IDS = 10
MAX_ATTACHED_CHARS = 1_000_000
# Characters of stored history replayed to the provider per turn, newest first.
HISTORY_CHAR_BUDGET = 200_000


class RequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ChatRequest(RequestModel):
    message: NonblankMessage
    chat_id: OpaqueId | None = None
    document_ids: list[OpaqueId] = Field(
        default_factory=list, max_length=MAX_DOCUMENT_IDS
    )


class ChatResponse(BaseModel):
    chat_id: OpaqueId
    message_id: OpaqueId
    message: AssistantMessage


class StreamStartData(RequestModel):
    chat_id: OpaqueId


class StreamDeltaData(RequestModel):
    text: str = Field(strict=True, max_length=MAX_ASSISTANT_CHARS)


class StreamDoneData(RequestModel):
    message_id: OpaqueId


class StreamErrorData(RequestModel):
    detail: str = Field(strict=True, max_length=10000)


class StreamStart(RequestModel):
    event: Literal["start"] = "start"
    data: StreamStartData


class StreamDelta(RequestModel):
    event: Literal["delta"] = "delta"
    data: StreamDeltaData


class StreamDone(RequestModel):
    event: Literal["done"] = "done"
    data: StreamDoneData


class StreamError(RequestModel):
    event: Literal["error"] = "error"
    data: StreamErrorData


ChatStreamEvent = Annotated[
    StreamStart | StreamDelta | StreamDone | StreamError, Field(discriminator="event")
]


class DocumentResponse(BaseModel):
    document_id: OpaqueId
    document_name: DocumentName


class HistoryTimestamp(BaseModel):
    @field_validator("updated_at", "created_at", check_fields=False)
    @classmethod
    def normalize_utc(cls, value: AwareDatetime) -> AwareDatetime:
        return value.astimezone(UTC)


class ChatSummary(HistoryTimestamp):
    chat_id: OpaqueId
    title: str = Field(max_length=80)
    created_at: AwareDatetime
    updated_at: AwareDatetime


class HistoryMessage(HistoryTimestamp):
    message_id: OpaqueId
    role: Literal["user", "assistant"]
    content: AssistantMessage
    created_at: AwareDatetime
    documents: list[DocumentResponse]


class Provider(StrEnum):
    """Supported chat provider identifiers."""

    openai = "openai"
    anthropic = "anthropic"
    deepseek = "deepseek"


class SettingsResponse(BaseModel):
    provider: Provider
    model: ModelName


def settings_patch_schema(schema: dict[str, Any]) -> None:
    # None represents omission internally; explicit null fails runtime validation.
    # Adjust only JSON Schema to preserve existing validation-error contracts.
    schema["minProperties"] = 1
    for field in schema["properties"].values():
        variants = field.pop("anyOf")
        field.update(next(item for item in variants if item != {"type": "null"}))
        field.pop("default", None)


class SettingsPatch(RequestModel):
    model_config = ConfigDict(json_schema_extra=settings_patch_schema)

    provider: Provider | None = None
    model: ModelName | None = None

    @model_validator(mode="after")
    def require_nonempty_patch(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("Settings patch must contain provider or model")
        if any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("Settings patch fields must not be null")
        return self
