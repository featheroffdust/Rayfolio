"""FastAPI application entrypoint for Rayfolio V0.1.

Binds strictly to localhost (127.0.0.1) by default.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parents[1] / ".env", override=True)
except ImportError:
    pass

from backend import db
from backend.routers import annotations, chat, papers, research_notes, workspace


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    yield


app = FastAPI(
    title="Rayfolio V0.1 API",
    version="0.1.0",
    lifespan=lifespan,
)

app.state.workbench_origins = [
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:4173",
    "http://localhost:4173",
    "http://127.0.0.1:8008",
    "http://localhost:8008",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=app.state.workbench_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(papers.router)
app.include_router(workspace.router)
app.include_router(chat.router)
app.include_router(annotations.router)
app.include_router(research_notes.router)


@app.get("/api/health")
def api_health() -> dict[str, str]:
    return {"status": "ok", "version": "0.1.0"}


_FRONTEND_DIST = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if (_FRONTEND_DIST / "index.html").is_file():
    app.mount(
        "/",
        StaticFiles(directory=str(_FRONTEND_DIST), html=True),
        name="frontend_static",
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.main:app", host="127.0.0.1", port=8008, reload=True)
