"""Model configuration status, session persistence, and streaming chat routes."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse

from backend.schemas import (
    ChatFolderCreateRequest,
    ChatFolderOut,
    ChatSessionDetailOut,
    ChatSessionSummaryOut,
    ChatStreamRequest,
    CreateSessionRequest,
    ModelStatusOut,
    TranslateStreamRequest,
    UpdateSessionRequest,
)
from backend.services import chat_service

router = APIRouter(prefix="/api", tags=["chat"])


@router.get("/models/status", response_model=ModelStatusOut)
def api_get_model_status() -> ModelStatusOut:
    return chat_service.get_model_status()


@router.get("/sessions", response_model=list[ChatSessionSummaryOut])
def api_list_sessions(
    paper_id: str | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
) -> list[ChatSessionSummaryOut]:
    return chat_service.list_sessions(paper_id=paper_id, limit=limit)


@router.post("/sessions", response_model=ChatSessionDetailOut)
def api_create_session(payload: CreateSessionRequest) -> ChatSessionDetailOut:
    return chat_service.create_session(payload)


@router.get("/sessions/{session_id}", response_model=ChatSessionDetailOut)
def api_get_session(session_id: str) -> ChatSessionDetailOut:
    return chat_service.get_session_detail(session_id)


@router.patch("/sessions/{session_id}", response_model=ChatSessionSummaryOut)
def api_update_session(
    session_id: str, payload: UpdateSessionRequest
) -> ChatSessionSummaryOut:
    return chat_service.update_session(session_id, payload)


@router.get("/chat-folders", response_model=list[ChatFolderOut])
def api_list_chat_folders() -> list[ChatFolderOut]:
    return chat_service.list_folders()


@router.post("/chat-folders", response_model=ChatFolderOut)
def api_create_chat_folder(payload: ChatFolderCreateRequest) -> ChatFolderOut:
    return chat_service.create_folder(payload)


@router.delete("/chat-folders/{folder_id}")
def api_delete_chat_folder(folder_id: str) -> dict[str, str]:
    return chat_service.delete_folder(folder_id)


@router.post("/sessions/{session_id}/clear", response_model=ChatSessionDetailOut)
def api_clear_session(session_id: str) -> ChatSessionDetailOut:
    return chat_service.clear_session(session_id)


@router.delete("/sessions/{session_id}")
def api_delete_session(session_id: str) -> dict[str, str]:
    return chat_service.delete_session(session_id)


@router.post("/chat/stream")
async def api_chat_stream(payload: ChatStreamRequest, request: Request):
    generator = chat_service.stream_chat_sse(
        req=payload,
        is_client_disconnected=request.is_disconnected,
    )
    return StreamingResponse(
        generator,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/translate/stream")
async def api_translate_stream(payload: TranslateStreamRequest, request: Request):
    generator = chat_service.stream_translate_sse(
        req=payload,
        is_client_disconnected=request.is_disconnected,
    )
    return StreamingResponse(
        generator,
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
