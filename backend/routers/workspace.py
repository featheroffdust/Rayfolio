"""Workspace state persistence routes (restores open tabs & active paper across reloads)."""

from __future__ import annotations

from fastapi import APIRouter

from backend import db
from backend.schemas import WorkspaceStatePayload

router = APIRouter(prefix="/api/workspace", tags=["workspace"])

_STATE_KEY = "workbench_ui_state"


@router.get("/state", response_model=WorkspaceStatePayload)
def api_get_workspace_state() -> WorkspaceStatePayload:
    saved = db.get_workspace_value(_STATE_KEY)
    if not isinstance(saved, dict):
        return WorkspaceStatePayload()
    return WorkspaceStatePayload(**saved)


@router.put("/state", response_model=WorkspaceStatePayload)
def api_put_workspace_state(payload: WorkspaceStatePayload) -> WorkspaceStatePayload:
    db.set_workspace_value(_STATE_KEY, payload.model_dump())
    return payload
