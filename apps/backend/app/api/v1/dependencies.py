from collections.abc import AsyncGenerator
from contextlib import contextmanager
from secrets import compare_digest
from typing import Protocol

from fastapi import HTTPException, Request

from app.api.v1.contracts import (
    ChatRequest,
    ChatResponse,
    ChatStreamEvent,
    ChatSummary,
    DocumentRequest,
    DocumentResponse,
    HistoryMessage,
    Provider,
    SettingsPatch,
    SettingsResponse,
    TokenRequest,
    TokenResponse,
)
from app.llm.common import (
    ProviderAuthError,
    ProviderError,
    ProviderRateLimitError,
    ProviderTimeoutError,
)
from app.services import StorageUnavailable
from app.services.chat import ChatUnavailable, CredentialUnavailable, LocalChat
from app.services.credentials import ProviderCredentials, is_bearer_credential
from app.services.documents import LocalDocuments, UnknownDocument
from app.services.history import ChatNotFound


class ChatService(Protocol):
    async def send(self, payload: ChatRequest) -> ChatResponse: ...


class ChatStreamService(Protocol):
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
    async def create(self, payload: DocumentRequest) -> DocumentResponse: ...


class SettingsService(Protocol):
    async def get(self) -> SettingsResponse: ...

    async def update(self, payload: SettingsPatch) -> SettingsResponse: ...


class TokenService(Protocol):
    async def status(self) -> list[TokenResponse]: ...

    async def configure(
        self, provider: Provider, payload: TokenRequest
    ) -> TokenResponse: ...


def local_chat(request: Request) -> LocalChat:
    service = getattr(request.app.state, "chat_service", None)
    unavailable = "Chat service unavailable"
    if service is None:
        raise HTTPException(503, unavailable)
    require_profile_access(request, unavailable)
    return service


def get_chat_service(request: Request) -> ChatService:
    return local_chat(request)


def get_chat_stream_service(request: Request) -> ChatStreamService:
    return local_chat(request)


@contextmanager
def chat_http_errors():
    try:
        yield
    except ChatNotFound:
        raise HTTPException(404, "Chat not found") from None
    except UnknownDocument:
        raise HTTPException(422, "Unknown document ID") from None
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


def get_history_service(request: Request) -> HistoryService:
    service = getattr(request.app.state, "history_service", None)
    unavailable = "History service unavailable"
    if service is None:
        raise HTTPException(503, unavailable)
    require_profile_access(request, unavailable)
    return service


class LocalDocumentHTTPService:
    def __init__(self, documents: LocalDocuments) -> None:
        self.documents = documents

    async def create(self, payload: DocumentRequest) -> DocumentResponse:
        document_id = await self.documents.create(
            payload.document_name, payload.content
        )
        return DocumentResponse(
            document_id=document_id, document_name=payload.document_name
        )


def get_document_service(request: Request) -> DocumentService:
    service = getattr(request.app.state, "document_service", None)
    unavailable = "Document service unavailable"
    if service is None:
        raise HTTPException(503, unavailable)
    require_profile_access(request, unavailable)
    return service


def get_settings_service(request: Request) -> SettingsService:
    service = getattr(request.app.state, "settings_service", None)
    unavailable = "Settings service unavailable"
    if service is None:
        raise HTTPException(503, unavailable)
    require_profile_access(request, unavailable)
    return service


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
