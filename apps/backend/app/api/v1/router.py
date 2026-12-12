from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Response

from app.api.v1.contracts import (
    ChatRequest,
    ChatResponse,
    DocumentRequest,
    DocumentResponse,
    ErrorResponse,
    OpaqueId,
    SettingsPatch,
    SettingsResponse,
)
from app.api.v1.dependencies import (
    ChatService,
    DocumentService,
    SettingsService,
    chat_http_errors,
    get_chat_service,
    get_document_service,
    get_settings_service,
    storage_errors,
)
from app.api.v1.health import router as health_router
from app.api.v1.history import router as history_router
from app.api.v1.streaming import router as streaming_router
from app.api.v1.tokens import router as token_router
from app.services.documents import DocumentAttached, DocumentNotFound

router = APIRouter()
router.include_router(health_router)
router.include_router(history_router)
router.include_router(token_router)
router.include_router(streaming_router)

# Describe unavailable integrations without adding a shared runtime error handler.
services = APIRouter(responses={503: {"model": ErrorResponse}})


@services.post(
    "/chat",
    tags=["chat"],
    response_model=ChatResponse,
    responses={404: {"model": ErrorResponse}},
)
async def chat(
    payload: ChatRequest, service: Annotated[ChatService, Depends(get_chat_service)]
) -> ChatResponse:
    with chat_http_errors():
        return await service.send(payload)


@services.post("/documents", tags=["documents"], response_model=DocumentResponse)
async def documents(
    payload: DocumentRequest,
    service: Annotated[DocumentService, Depends(get_document_service)],
) -> DocumentResponse:
    with storage_errors("Document service unavailable"):
        document_id = await service.create(payload.document_name, payload.content)
    return DocumentResponse(
        document_id=document_id, document_name=payload.document_name
    )


@services.delete(
    "/documents/{document_id}",
    tags=["documents"],
    status_code=204,
    responses={404: {"model": ErrorResponse}, 409: {"model": ErrorResponse}},
)
async def delete_document(
    document_id: Annotated[OpaqueId, Path()],
    service: Annotated[DocumentService, Depends(get_document_service)],
) -> Response:
    with storage_errors("Document service unavailable"):
        try:
            await service.delete(document_id)
        except DocumentNotFound:
            raise HTTPException(404, "Document not found") from None
        except DocumentAttached:
            raise HTTPException(409, "Document is attached to a chat") from None
    return Response(status_code=204)


@services.get("/settings", tags=["settings"], response_model=SettingsResponse)
async def settings(
    service: Annotated[SettingsService, Depends(get_settings_service)],
) -> SettingsResponse:
    with storage_errors("Settings service unavailable"):
        return await service.get()


@services.patch("/settings", tags=["settings"], response_model=SettingsResponse)
async def update_settings(
    payload: SettingsPatch,
    service: Annotated[SettingsService, Depends(get_settings_service)],
) -> SettingsResponse:
    with storage_errors("Settings service unavailable"):
        return await service.update(payload)


router.include_router(services)
