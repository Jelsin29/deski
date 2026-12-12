from collections.abc import AsyncGenerator, Iterator
from contextlib import contextmanager
from secrets import compare_digest
from typing import Protocol

from fastapi import HTTPException, Request

from app.api.v1.contracts import (
    ChatRequest,
    ChatResponse,
    ChatStreamEvent,
    ChatSummary,
    HistoryMessage,
    Provider,
    SettingsPatch,
    SettingsResponse,
    TokenRequest,
    TokenResponse,
)
from app.core.credentials import is_bearer_credential
from app.llm.common import (
    ProviderAuthError,
    ProviderError,
    ProviderRateLimitError,
    ProviderTimeoutError,
)
from app.services import StorageUnavailable
from app.services.chat import ChatUnavailable, CredentialUnavailable
from app.services.credentials import ProviderCredentials
from app.services.documents import DocumentsTooLarge, UnknownDocument
from app.services.history import ChatNotFound


class ChatService(Protocol):
    async def send(self, payload: ChatRequest) -> ChatResponse: ...

    # Validate all document IDs before mutation; acquire before HTTP 200.
    # Producer: start, delta*, done|error; release resources in finally.
    async def open(
        self, payload: ChatRequest
    ) -> AsyncGenerator[ChatStreamEvent, None]: ...


class HistoryService(Protocol):
    async def list_chats(self) -> list[ChatSummary]: ...

    async def messages(self, chat_id: str) -> list[HistoryMessage]: ...

    async def delete(self, chat_id: str) -> None: ...


class DocumentService(Protocol):
    async def create(self, document_name: str, content: str) -> str: ...

    async def delete(self, document_id: str) -> None: ...


class SettingsService(Protocol):
    async def get(self) -> SettingsResponse: ...

    async def update(self, payload: SettingsPatch) -> SettingsResponse: ...


class TokenService(Protocol):
    async def status(self) -> list[TokenResponse]: ...

    async def configure(
        self, provider: Provider, payload: TokenRequest
    ) -> TokenResponse: ...


@contextmanager
def storage_errors(detail: str) -> Iterator[None]:
    try:
        yield
    except StorageUnavailable:
        raise HTTPException(503, detail) from None


@contextmanager
def chat_http_errors():
    try:
        yield
    except ChatNotFound:
        raise HTTPException(404, "Chat not found") from None
    except UnknownDocument:
        raise HTTPException(422, "Unknown document ID") from None
    except DocumentsTooLarge:
        raise HTTPException(422, "Attached documents are too large") from None
    except CredentialUnavailable:
        # Missing credentials are safe and actionable; upstream failures are not.
        raise HTTPException(503, "Provider credential not configured") from None
    except ProviderAuthError:
        raise HTTPException(503, "Provider credential rejected") from None
    except ProviderRateLimitError:
        raise HTTPException(503, "Provider rate limited") from None
    except ProviderTimeoutError:
        raise HTTPException(503, "Provider timed out") from None
    except (ChatUnavailable, ProviderError, StorageUnavailable):
        raise HTTPException(503, "Chat service unavailable") from None


def require_profile_access(request: Request, unavailable: str) -> None:
    token = getattr(request.app.state, "profile_token", None)
    if token is None:
        raise HTTPException(503, unavailable)
    headers = request.headers.getlist("authorization")
    authorization = headers[0] if len(headers) == 1 else ""
    scheme, _, credential = authorization.partition(" ")
    if scheme.lower() != "bearer" or not compare_digest(
        credential.encode(), token.encode()
    ):
        raise HTTPException(
            401,
            "Profile authorization required",
            headers={"WWW-Authenticate": "Bearer"},
        )


def service_from_state(request: Request, name: str, unavailable: str):
    service = getattr(request.app.state, name, None)
    if service is None:
        raise HTTPException(503, unavailable)
    require_profile_access(request, unavailable)
    return service


def get_chat_service(request: Request) -> ChatService:
    return service_from_state(request, "chat_service", "Chat service unavailable")


def get_history_service(request: Request) -> HistoryService:
    return service_from_state(request, "history_service", "History service unavailable")


def get_document_service(request: Request) -> DocumentService:
    return service_from_state(
        request, "document_service", "Document service unavailable"
    )


def get_settings_service(request: Request) -> SettingsService:
    return service_from_state(
        request, "settings_service", "Settings service unavailable"
    )


class LocalTokenHTTPService:
    def __init__(self, credentials: dict[Provider, ProviderCredentials]) -> None:
        self._credentials = credentials

    async def status(self) -> list[TokenResponse]:
        return [
            TokenResponse(provider=provider, configured=store.current() is not None)
            for provider, store in self._credentials.items()
        ]

    async def configure(
        self, provider: Provider, payload: TokenRequest
    ) -> TokenResponse:
        credential = payload.api_key.get_secret_value()
        if not is_bearer_credential(credential):
            raise HTTPException(422, "Token request failed")
        self._credentials[provider].replace(credential)
        return TokenResponse(provider=provider, configured=True)


def get_token_service(request: Request) -> TokenService:
    require_profile_access(request, "Token service unavailable")
    return request.app.state.token_service
