"""SQLite storage for Rayfolio V0.1 workbench business state.

Stores UI/workbench state in `.rayfolio_library/workbench.db` without
altering or deleting existing `papers/`, `.rayfolio_library/*/catalog.json`,
or `.rayfolio_index/` data.
"""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from corecoder.branding import data_directory, rayfolio_env

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def get_library_root() -> Path:
    configured = rayfolio_env("LIBRARY_DIR")
    if configured:
        p = Path(configured)
        return p if p.is_absolute() else PROJECT_ROOT / p
    return data_directory(PROJECT_ROOT, "library")


def get_db_path() -> Path:
    custom = rayfolio_env("DB_PATH")
    if custom:
        p = Path(custom)
        return p if p.is_absolute() else PROJECT_ROOT / p
    return get_library_root() / "workbench.db"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def get_conn():
    db_path = get_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS experiment_runs (
                id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, folder TEXT NOT NULL,
                pdf TEXT NOT NULL, spec TEXT NOT NULL, target TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS experiment_paper ON experiment_runs(paper_id);
            CREATE TABLE IF NOT EXISTS experiment_events (
                id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES experiment_runs(id),
                kind TEXT NOT NULL, label TEXT NOT NULL, metrics TEXT, chart BLOB,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS experiment_run ON experiment_events(run_id, id);

            CREATE TABLE IF NOT EXISTS paper_states (
                paper_id TEXT PRIMARY KEY,
                page_count INTEGER NOT NULL DEFAULT 0,
                detected_title TEXT NOT NULL DEFAULT '',
                index_status TEXT NOT NULL DEFAULT 'unindexed',
                chunk_count INTEGER NOT NULL DEFAULT 0,
                index_error TEXT NOT NULL DEFAULT '',
                last_opened_page INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS paper_folders (
                id TEXT PRIMARY KEY,
                library_name TEXT NOT NULL,
                name TEXT NOT NULL COLLATE NOCASE,
                UNIQUE(library_name, name)
            );

            CREATE TABLE IF NOT EXISTS paper_folder_items (
                library_name TEXT NOT NULL,
                paper_id TEXT NOT NULL REFERENCES paper_states(paper_id) ON DELETE CASCADE,
                folder_id TEXT NOT NULL REFERENCES paper_folders(id) ON DELETE CASCADE,
                PRIMARY KEY (library_name, paper_id)
            );
            CREATE INDEX IF NOT EXISTS idx_paper_folder_items_folder ON paper_folder_items(folder_id);

            CREATE TABLE IF NOT EXISTS paper_blocks (
                id TEXT PRIMARY KEY,
                paper_id TEXT NOT NULL,
                page_num INTEGER NOT NULL CHECK(page_num >= 1),
                block_index INTEGER NOT NULL,
                block_type TEXT NOT NULL CHECK(block_type IN
                    ('heading','paragraph','caption','formula_or_noise')),
                text TEXT NOT NULL,
                norm_bbox TEXT NOT NULL,
                UNIQUE(paper_id, page_num, block_index)
            );
            CREATE TABLE IF NOT EXISTS paper_translations (
                block_id TEXT PRIMARY KEY REFERENCES paper_blocks(id) ON DELETE CASCADE,
                paper_id TEXT NOT NULL,
                page_num INTEGER NOT NULL,
                translated_text TEXT NOT NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_translations_paper_page
                ON paper_translations(paper_id, page_num);

            CREATE TABLE IF NOT EXISTS paper_translation_jobs (
                paper_id TEXT PRIMARY KEY,
                library_name TEXT NOT NULL DEFAULT 'medlib',
                title TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'paused',
                current_pages_json TEXT NOT NULL DEFAULT '[]',
                failed_pages_json TEXT NOT NULL DEFAULT '[]',
                last_error TEXT NOT NULL DEFAULT '',
                retry_notice TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS workspace_state (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat_folders (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat_sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                paper_id TEXT,
                folder_id TEXT,
                library_name TEXT NOT NULL DEFAULT 'medlib',
                model TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                selected_text TEXT,
                selected_page INTEGER,
                citations_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS research_notes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                source_kind TEXT NOT NULL CHECK(source_kind IN ('manual','conversation','generated')),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS annotations (
                id TEXT PRIMARY KEY,
                paper_id TEXT NOT NULL,
                page INTEGER NOT NULL,
                kind TEXT NOT NULL DEFAULT 'highlight',
                color TEXT NOT NULL DEFAULT '#FACC15',
                selected_text TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                rects_json TEXT NOT NULL DEFAULT '[]',
                strokes_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            UPDATE paper_states
            SET index_status = 'unindexed'
            WHERE index_status = 'indexing';

            UPDATE paper_translation_jobs
            SET status = 'paused',
                current_pages_json = '[]',
                retry_notice = '',
                last_error = CASE
                    WHEN last_error = '' THEN '服务已重启，已完成区块均已保存，点击「继续」即可续译。'
                    ELSE last_error
                END
            WHERE status = 'running';
            """
        )

        # Backward-compatible column migration for existing workbench.db files
        existing_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(annotations)").fetchall()
        }
        migrations = [
            ("kind", "TEXT NOT NULL DEFAULT 'highlight'"),
            ("color", "TEXT NOT NULL DEFAULT '#FACC15'"),
            ("title", "TEXT NOT NULL DEFAULT ''"),
            ("rects_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("strokes_json", "TEXT NOT NULL DEFAULT '{}'"),
        ]
        for col_name, col_def in migrations:
            if col_name not in existing_cols:
                conn.execute(
                    f"ALTER TABLE annotations ADD COLUMN {col_name} {col_def}"
                )

        if "layout" not in {r["name"] for r in conn.execute("PRAGMA table_info(paper_blocks)")}:
            conn.execute("ALTER TABLE paper_blocks ADD COLUMN layout TEXT")

        session_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(chat_sessions)").fetchall()
        }
        if "folder_id" not in session_cols:
            conn.execute("ALTER TABLE chat_sessions ADD COLUMN folder_id TEXT")

        message_cols = {r["name"] for r in conn.execute("PRAGMA table_info(chat_messages)")}
        for column in ("paper_id", "skill_id"):
            if column not in message_cols:
                conn.execute(f"ALTER TABLE chat_messages ADD COLUMN {column} TEXT")


def get_paper_state(paper_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM paper_states WHERE paper_id = ?", (paper_id,)
        ).fetchone()
        return dict(row) if row else None


def get_all_paper_states() -> dict[str, dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM paper_states").fetchall()
        return {row["paper_id"]: dict(row) for row in rows}


def upsert_paper_state(
    paper_id: str,
    *,
    page_count: int | None = None,
    detected_title: str | None = None,
    index_status: str | None = None,
    chunk_count: int | None = None,
    index_error: str | None = None,
    last_opened_page: int | None = None,
) -> dict[str, Any]:
    existing = get_paper_state(paper_id)
    now = utc_now()
    merged = {
        "paper_id": paper_id,
        "page_count": page_count
        if page_count is not None
        else (existing["page_count"] if existing else 0),
        "detected_title": detected_title
        if detected_title is not None
        else (existing["detected_title"] if existing else ""),
        "index_status": index_status
        if index_status is not None
        else (existing["index_status"] if existing else "unindexed"),
        "chunk_count": chunk_count
        if chunk_count is not None
        else (existing["chunk_count"] if existing else 0),
        "index_error": index_error
        if index_error is not None
        else (existing["index_error"] if existing else ""),
        "last_opened_page": last_opened_page
        if last_opened_page is not None
        else (existing["last_opened_page"] if existing else 1),
        "updated_at": now,
    }
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO paper_states (
                paper_id, page_count, detected_title, index_status,
                chunk_count, index_error, last_opened_page, updated_at
            ) VALUES (
                :paper_id, :page_count, :detected_title, :index_status,
                :chunk_count, :index_error, :last_opened_page, :updated_at
            )
            ON CONFLICT(paper_id) DO UPDATE SET
                page_count = excluded.page_count,
                detected_title = excluded.detected_title,
                index_status = excluded.index_status,
                chunk_count = excluded.chunk_count,
                index_error = excluded.index_error,
                last_opened_page = excluded.last_opened_page,
                updated_at = excluded.updated_at
            """,
            merged,
        )
    return merged


def delete_paper_state(paper_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM paper_translation_jobs WHERE paper_id = ?", (paper_id,))
        conn.execute("DELETE FROM paper_blocks WHERE paper_id = ?", (paper_id,))
        conn.execute("DELETE FROM paper_states WHERE paper_id = ?", (paper_id,))


def get_workspace_value(key: str, default: Any = None) -> Any:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT value_json FROM workspace_state WHERE key = ?", (key,)
        ).fetchone()
        if not row:
            return default
        try:
            return json.loads(row["value_json"])
        except json.JSONDecodeError:
            return default


def set_workspace_value(key: str, value: Any) -> None:
    now = utc_now()
    payload = json.dumps(value, ensure_ascii=False)
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO workspace_state (key, value_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at
            """,
            (key, payload, now),
        )


# ---------------------------------------------------------------------------
# Chat sessions & messages (Stage 4)
# ---------------------------------------------------------------------------


_UNSET = object()


def create_chat_folder(folder_id: str, name: str) -> dict[str, Any]:
    now = utc_now()
    record = {
        "id": folder_id,
        "name": name,
        "created_at": now,
        "updated_at": now,
    }
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO chat_folders (id, name, created_at, updated_at)
            VALUES (:id, :name, :created_at, :updated_at)
            """,
            record,
        )
    return {**record, "session_count": 0}


def list_chat_folders() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT f.*,
                   COUNT(s.id) AS session_count
            FROM chat_folders f
            LEFT JOIN chat_sessions s ON s.folder_id = f.id
            GROUP BY f.id
            ORDER BY f.updated_at DESC, f.created_at DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]


def get_chat_folder(folder_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT f.*,
                   (SELECT COUNT(*) FROM chat_sessions s WHERE s.folder_id = f.id) AS session_count
            FROM chat_folders f
            WHERE f.id = ?
            """,
            (folder_id,),
        ).fetchone()
        return dict(row) if row else None


def delete_chat_folder(folder_id: str) -> bool:
    with get_conn() as conn:
        conn.execute(
            "UPDATE chat_sessions SET folder_id = NULL WHERE folder_id = ?",
            (folder_id,),
        )
        cur = conn.execute(
            "DELETE FROM chat_folders WHERE id = ?", (folder_id,)
        )
        return cur.rowcount > 0


def create_chat_session(
    session_id: str,
    title: str,
    model: str,
    paper_id: str | None = None,
    library_name: str = "medlib",
    folder_id: str | None = None,
) -> dict[str, Any]:
    now = utc_now()
    record = {
        "id": session_id,
        "title": title,
        "paper_id": paper_id,
        "folder_id": folder_id,
        "library_name": library_name,
        "model": model,
        "created_at": now,
        "updated_at": now,
    }
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO chat_sessions (
                id, title, paper_id, folder_id, library_name, model, created_at, updated_at
            ) VALUES (
                :id, :title, :paper_id, :folder_id, :library_name, :model, :created_at, :updated_at
            )
            """,
            record,
        )
    return record


def list_chat_sessions(
    paper_id: str | None = None, limit: int = 30
) -> list[dict[str, Any]]:
    with get_conn() as conn:
        if paper_id:
            rows = conn.execute(
                """
                SELECT * FROM chat_sessions
                WHERE paper_id = ?
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                (paper_id, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM chat_sessions
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]


def get_chat_session(session_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM chat_sessions WHERE id = ?", (session_id,)
        ).fetchone()
        return dict(row) if row else None


def update_chat_session(
    session_id: str,
    *,
    title: str | None = None,
    model: str | None = None,
    paper_id: str | None = None,
    folder_id: Any = _UNSET,
) -> dict[str, Any] | None:
    existing = get_chat_session(session_id)
    if not existing:
        return None
    now = utc_now()
    next_folder_id = (
        existing.get("folder_id") if folder_id is _UNSET else folder_id
    )
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE chat_sessions
            SET title = ?, model = ?, paper_id = ?, folder_id = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                title if title is not None else existing["title"],
                model if model is not None else existing["model"],
                paper_id if paper_id is not None else existing["paper_id"],
                next_folder_id,
                now,
                session_id,
            ),
        )
        if next_folder_id:
            conn.execute(
                "UPDATE chat_folders SET updated_at = ? WHERE id = ?",
                (now, next_folder_id),
            )
    return get_chat_session(session_id)


def list_chat_messages(session_id: str) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM chat_messages
            WHERE session_id = ?
            ORDER BY created_at ASC, rowid ASC
            """,
            (session_id,),
        ).fetchall()
        result: list[dict[str, Any]] = []
        for r in rows:
            item = dict(r)
            try:
                item["citations"] = json.loads(item.get("citations_json") or "[]")
            except json.JSONDecodeError:
                item["citations"] = []
            result.append(item)
        return result


def add_chat_message(
    message_id: str,
    session_id: str,
    role: str,
    content: str,
    selected_text: str | None = None,
    selected_page: int | None = None,
    citations: list[dict[str, Any]] | None = None,
    paper_id: str | None = None,
    skill_id: str | None = None,
) -> dict[str, Any]:
    now = utc_now()
    citations_list = citations or []
    citations_json = json.dumps(citations_list, ensure_ascii=False)
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO chat_messages (
                id, session_id, role, content, selected_text,
                selected_page, citations_json, created_at, paper_id, skill_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                message_id,
                session_id,
                role,
                content,
                selected_text,
                selected_page,
                citations_json,
                now,
                paper_id,
                skill_id,
            ),
        )
        conn.execute(
            "UPDATE chat_sessions SET updated_at = ? WHERE id = ?",
            (now, session_id),
        )
    return {
        "id": message_id,
        "session_id": session_id,
        "role": role,
        "content": content,
        "selected_text": selected_text,
        "selected_page": selected_page,
        "citations": citations_list,
        "paper_id": paper_id,
        "skill_id": skill_id,
        "created_at": now,
    }


def delete_chat_message(message_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM chat_messages WHERE id = ?", (message_id,))


def clear_chat_messages(session_id: str) -> None:
    now = utc_now()
    with get_conn() as conn:
        conn.execute("DELETE FROM chat_messages WHERE session_id = ?", (session_id,))
        conn.execute(
            "UPDATE chat_sessions SET updated_at = ? WHERE id = ?",
            (now, session_id),
        )


def delete_chat_session(session_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM chat_messages WHERE session_id = ?", (session_id,))
        conn.execute("DELETE FROM chat_sessions WHERE id = ?", (session_id,))


# ---------------------------------------------------------------------------
# PDF Annotations (Stage 5)
# ---------------------------------------------------------------------------


def _decode_annotation_row(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    item = dict(row)
    try:
        item["rects"] = json.loads(item.get("rects_json") or "[]")
    except json.JSONDecodeError:
        item["rects"] = []
    try:
        item["strokes"] = json.loads(item.get("strokes_json") or "{}")
    except json.JSONDecodeError:
        item["strokes"] = {}
    item["kind"] = item.get("kind") or "highlight"
    item["color"] = item.get("color") or "#FACC15"
    return item


def create_annotation(
    annotation_id: str,
    paper_id: str,
    page: int,
    selected_text: str = "",
    note: str = "",
    kind: str = "highlight",
    color: str = "#FACC15",
    rects: list[dict[str, float]] | None = None,
    strokes: dict[str, Any] | None = None,
    title: str = "",
) -> dict[str, Any]:
    now = utc_now()
    rects_list = rects or []
    strokes_dict = strokes or {}
    record = {
        "id": annotation_id,
        "paper_id": paper_id,
        "page": max(1, int(page)),
        "kind": kind,
        "color": color,
        "selected_text": selected_text,
        "title": title,
        "note": note,
        "rects_json": json.dumps(rects_list, ensure_ascii=False),
        "strokes_json": json.dumps(strokes_dict, ensure_ascii=False),
        "created_at": now,
    }
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO annotations (
                id, paper_id, page, kind, color,
                selected_text, title, note, rects_json, strokes_json, created_at
            )
            VALUES (
                :id, :paper_id, :page, :kind, :color,
                :selected_text, :title, :note, :rects_json, :strokes_json, :created_at
            )
            """,
            record,
        )
    return _decode_annotation_row(record)


def list_annotations(paper_id: str | None = None) -> list[dict[str, Any]]:
    with get_conn() as conn:
        if paper_id:
            rows = conn.execute(
                """
                SELECT * FROM annotations
                WHERE paper_id = ?
                ORDER BY page ASC, created_at ASC
                """,
                (paper_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM annotations
                ORDER BY created_at DESC
                """,
            ).fetchall()
        return [_decode_annotation_row(r) for r in rows]


def get_annotation(annotation_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM annotations WHERE id = ?", (annotation_id,)
        ).fetchone()
        return _decode_annotation_row(row) if row else None


def update_annotation_fields(
    annotation_id: str,
    *,
    title: str | None = None,
    note: str | None = None,
    color: str | None = None,
    kind: str | None = None,
) -> dict[str, Any] | None:
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE annotations
            SET title = COALESCE(?, title), note = COALESCE(?, note),
                color = COALESCE(?, color), kind = COALESCE(?, kind)
            WHERE id = ?
            """,
            (title, note, color, kind, annotation_id),
        )
    return get_annotation(annotation_id)


def delete_annotation(annotation_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM annotations WHERE id = ?", (annotation_id,)
        )
        return cur.rowcount > 0
