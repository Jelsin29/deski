from asyncio import to_thread
from contextlib import asynccontextmanager
from os import getenv
from pathlib import Path
from re import fullmatch

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from httpx import AsyncBaseTransport
from starlette.exceptions import HTTPException

from app.api.v1.contracts import ErrorResponse, Provider
from app.api.v1.dependencies import LocalDocumentHTTPService, LocalTokenHTTPService
from app.api.v1.errors import http_error, unexpected_error, validation_error
from app.api.v1.router import router as api_router
from app.core.logging import get_logger
from app.core.request_limits import BodyLimitMiddleware
from app.db.documents import DocumentStore
from app.db.history import HistoryStore
from app.db.settings import SettingsStore
from app.db.sqlite import Database, profile_database_path
from app.llm.anthropic import AnthropicChatAdapter
from app.llm.openai import OpenAIChatAdapter
from app.services import StorageUnavailable
from app.services.chat import LocalChat
from app.services.credentials import ProviderCredentials
from app.services.documents import LocalDocuments
from app.services.history import LocalHistory
from app.services.settings import LocalSettings

logger = get_logger("main")


def create_app(
    *,
    database_path: Path | None = None,
    profile_token: str | None = None,
    provider_transport: AsyncBaseTransport | None = None,
) -> FastAPI:
    providers = {
        Provider.openai: OpenAIChatAdapter(transport=provider_transport),
        Provider.anthropic: AnthropicChatAdapter(transport=provider_transport),
        Provider.deepseek: OpenAIChatAdapter(
            endpoint="https://api.deepseek.com/chat/completions",
            transport=provider_transport,
        ),
    }
    credentials = {provider: ProviderCredentials() for provider in Provider}

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        try:
            database = Database(database_path or profile_database_path())
            await to_thread(database.initialize)
        except (OSError, RuntimeError, StorageUnavailable):
            # Storage failure must not turn a liveness probe into readiness.
            # Diagnose without echoing the profile path, tokens, or provider
            # text; storage bodies stay the documented 503 contract.
            logger.warning(
                "Profile database initialization failed; check that the "
                "profile data directory is owned by the current user and "
                "permits owner-only access, and that no unexpected file "
                "occupies the database location."
            )
            yield
            return

        documents = LocalDocuments(DocumentStore(database))
        turns = HistoryStore(database)
        history = LocalHistory(turns)
        settings = LocalSettings(SettingsStore(database))
        application.state.chat_service = LocalChat(
            history=history,
            turns=turns,
            settings=settings,
            documents=documents,
            credentials=credentials,
            providers=providers,
        )
        application.state.document_lookup = documents
        application.state.document_service = LocalDocumentHTTPService(documents)
        application.state.history_service = history
        application.state.settings_service = settings
        try:
            yield
        finally:
            del application.state.chat_service
            del application.state.document_service
            del application.state.document_lookup
            del application.state.history_service
            del application.state.settings_service

    application = FastAPI(
        title="Deski backend",
        version="0.1.0",
        lifespan=lifespan,
        responses={422: {"model": ErrorResponse}, 500: {"model": ErrorResponse}},
        exception_handlers={
            RequestValidationError: validation_error,
            HTTPException: http_error,
            Exception: unexpected_error,
        },
    )
    application.add_middleware(BodyLimitMiddleware)
    application.state.profile_token = (
        profile_token
        if profile_token and fullmatch(r"[A-Za-z0-9_-]{43,}", profile_token)
        else None
    )
    application.state.provider_credentials = credentials
    application.state.token_service = LocalTokenHTTPService(credentials)
    application.include_router(api_router, prefix="/api/v1")
    return application


app = create_app(profile_token=getenv("DESKI_PROFILE_TOKEN"))
