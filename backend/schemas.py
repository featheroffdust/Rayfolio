"""Pydantic schemas for Rayfolio V0.1 API."""

from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field

PaperIndexStatus = Literal["unindexed", "indexing", "ready", "failed"]


class PaperOut(BaseModel):
    id: str
    title: str
    fileName: str
    authors: str = ""
    year: str = ""
    tags: list[str] = Field(default_factory=list)
    notes: str = ""
    pageCount: int = 0
    sizeBytes: int = 0
    indexStatus: PaperIndexStatus = "unindexed"
    chunkCount: int = 0
    indexError: str = ""
    lastOpenedPage: int = 1
    addedAt: str = ""
    updatedAt: str = ""


class PaperUpdateRequest(BaseModel):
    libraryName: str = "medlib"
    title: str | None = None
    authors: str | None = None
    year: str | None = None
    tags: list[str] | str | None = None
    notes: str | None = None
    lastOpenedPage: int | None = None


class PaperIndexStatusOut(BaseModel):
    paperId: str
    indexStatus: PaperIndexStatus
    chunkCount: int = 0
    indexError: str = ""
    embedModel: str = ""


class CitationOut(BaseModel):
    paperId: str
    paperTitle: str
    page: int
    chunkId: int = 0
    score: float = 0.0
    snippet: str


class PaperSearchRequest(BaseModel):
    query: str
    paperId: str | None = None
    libraryName: str = "medlib"
    topK: int = Field(default=5, ge=1, le=15)


class PaperSearchResponse(BaseModel):
    query: str
    indexStatus: PaperIndexStatus | Literal["library"]
    results: list[CitationOut] = Field(default_factory=list)


class ModelOptionOut(BaseModel):
    id: str
    label: str


class ModelStatusOut(BaseModel):
    configured: bool
    provider: str
    baseUrl: str
    defaultModel: str
    availableModels: list[ModelOptionOut]
    embedModel: str
    embedCached: bool
    embedLoaded: bool


class SelectedContextIn(BaseModel):
    paperId: str = ""
    paperTitle: str = ""
    page: int = 0
    source: Literal["pdf", "chat"] = "pdf"
    sourceMessageId: str | None = None
    text: str


class ChatMessageOut(BaseModel):
    skillId: str | None = None
    paperId: str | None = None
    id: str
    role: Literal["user", "assistant"]
    content: str
    createdAt: str
    selectedContext: SelectedContextIn | None = None
    citations: list[CitationOut] = Field(default_factory=list)


class ChatSessionSummaryOut(BaseModel):
    id: str
    title: str
    paperId: str | None = None
    folderId: str | None = None
    libraryName: str = "medlib"
    model: str
    createdAt: str
    updatedAt: str


class ChatSessionDetailOut(ChatSessionSummaryOut):
    messages: list[ChatMessageOut] = Field(default_factory=list)


class CreateSessionRequest(BaseModel):
    title: str = "新研究对话"
    paperId: str | None = None
    folderId: str | None = None
    libraryName: str = "medlib"
    model: str | None = None


class UpdateSessionRequest(BaseModel):
    title: str | None = None
    folderId: str | None = None


class ChatFolderCreateRequest(BaseModel):
    name: str


class ChatFolderOut(BaseModel):
    id: str
    name: str
    sessionCount: int = 0
    createdAt: str
    updatedAt: str


class ChatStreamRequest(BaseModel):
    fusionPaperId: str | None = None
    fusionPaperIds: list[str] = Field(default_factory=list)
    sessionId: str | None = None
    paperId: str | None = None
    libraryName: str = "medlib"
    scope: Literal["paper", "folder", "library"] = "paper"
    folderId: str | None = None
    message: str
    model: str | None = None
    proposalModel: Literal["deepseek-flash", "deepseek-v4-pro"] | None = None
    skill_id: str | None = None
    skillId: str | None = None
    selectedContext: SelectedContextIn | None = None
    topK: int = Field(default=5, ge=1, le=24)


class TranslateStreamRequest(BaseModel):
    text: str
    paperTitle: str = ""
    page: int = 1
    model: str | None = None


class WorkspaceStatePayload(BaseModel):
    openPaperIds: list[str] = Field(default_factory=list)
    activePaperId: str | None = None
    paperPages: dict[str, int] = Field(default_factory=dict)
    activeSessionId: str | None = None


AnnotationKind = Literal[
    "highlight",
    "underline",
    "strikethrough",
    "sticky",
    "ink",
    "free_highlight",
]


class NormalizedRect(BaseModel):
    x: float
    y: float
    w: float
    h: float


class StrokePayload(BaseModel):
    points: list[tuple[float, float]] = Field(default_factory=list)
    widthRatio: float = 0.0035


class AnnotationCreateRequest(BaseModel):
    title: str = ""
    id: str | None = None
    paperId: str
    libraryName: str = "medlib"
    page: int = Field(default=1, ge=1)
    kind: AnnotationKind = "highlight"
    color: str = "#FACC15"
    selectedText: str = ""
    note: str = ""
    rects: list[NormalizedRect] = Field(default_factory=list)
    strokes: StrokePayload | None = None


class AnnotationUpdateRequest(BaseModel):
    title: str | None = None
    note: str | None = None
    color: str | None = None
    kind: AnnotationKind | None = None


class AnnotationOut(BaseModel):
    title: str = ""
    id: str
    paperId: str
    paperTitle: str = ""
    page: int
    kind: AnnotationKind = "highlight"
    color: str = "#FACC15"
    selectedText: str = ""
    note: str = ""
    rects: list[NormalizedRect] = Field(default_factory=list)
    strokes: StrokePayload | None = None
    createdAt: str


class PaperOutlineItemOut(BaseModel):
    level: int = 1
    title: str
    page: int
    rect: NormalizedRect | None = None


TranslationJobState = Literal["idle", "running", "paused", "failed", "done"]


class TranslationJobOut(BaseModel):
    paperId: str
    title: str = ""
    model: str = ""
    status: TranslationJobState = "idle"
    totalPages: int = 0
    completedPages: int = 0
    totalBlocks: int = 0
    translatedBlocks: int = 0
    percent: float = 0.0
    currentPages: list[int] = Field(default_factory=list)
    failedPages: list[int] = Field(default_factory=list)
    lastError: str = ""
    retryNotice: str = ""
    updatedAt: str = ""


class TranslationStatusOut(TranslationJobOut):
    activeJob: TranslationJobOut | None = None
