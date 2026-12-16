"""Virtual folders for organizing papers without relocating PDF files."""

from __future__ import annotations

import sqlite3
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator

from backend import db
from backend.services import paper_service


class PaperFolder(BaseModel):
    id: str
    name: str
    paperIds: list[str] = Field(default_factory=list)


class FolderName(BaseModel):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class MovePaper(BaseModel):
    folderId: str | None


def _list_folders(conn, library_name: str) -> list[PaperFolder]:
    rows = conn.execute(
        """SELECT f.id, f.name, i.paper_id FROM paper_folders f
           LEFT JOIN paper_folder_items i ON i.folder_id = f.id
           WHERE f.library_name = ? ORDER BY f.name, f.id""",
        (library_name,),
    )
    folders: dict[str, PaperFolder] = {}
    for row in rows:
        folder_id = row["id"]
        if folder_id not in folders:
            folders[folder_id] = PaperFolder(id=folder_id, name=row["name"])
        if row["paper_id"]:
            folders[folder_id].paperIds.append(row["paper_id"])
    return list(folders.values())


def list_folders(library_name: str) -> list[PaperFolder]:
    with db.get_conn() as conn:
        return _list_folders(conn, library_name)


def folder_paper_ids(library_name: str, folder_id: str) -> set[str]:
    with db.get_conn() as conn:
        rows = conn.execute(
            """SELECT i.paper_id FROM paper_folders f
               LEFT JOIN paper_folder_items i ON i.folder_id = f.id
               WHERE f.library_name = ? AND f.id = ?""",
            (library_name, folder_id),
        ).fetchall()
    if not rows:
        raise HTTPException(404, "所选文献文件夹已不存在，请重新选择。")
    return {row["paper_id"] for row in rows if row["paper_id"]}


def assign_folder_import(library_name: str, name: str, paper_id: str) -> None:
    with db.get_conn() as conn:
        conn.execute(
            """INSERT INTO paper_folders (id, library_name, name) VALUES (?, ?, ?)
               ON CONFLICT (library_name, name) DO NOTHING""",
            (uuid4().hex, library_name, name),
        )
        conn.execute(
            """INSERT INTO paper_folder_items (library_name, paper_id, folder_id)
               SELECT library_name, ?, id FROM paper_folders WHERE library_name = ? AND name = ?
               ON CONFLICT (library_name, paper_id) DO UPDATE SET folder_id = excluded.folder_id""",
            (paper_id, library_name, name),
        )


def save_folder(library_name: str, name: str, folder_id: str | None = None) -> list[PaperFolder]:
    try:
        with db.get_conn() as conn:
            if folder_id is None:
                conn.execute(
                    "INSERT INTO paper_folders (id, library_name, name) VALUES (?, ?, ?)",
                    (uuid4().hex, library_name, name),
                )
            else:
                updated = conn.execute(
                    "UPDATE paper_folders SET name = ? WHERE library_name = ? AND id = ?",
                    (name, library_name, folder_id),
                )
                if not updated.rowcount:
                    raise HTTPException(404, "找不到该文献文件夹。")
            return _list_folders(conn, library_name)
    except sqlite3.IntegrityError as exc:
        if exc.sqlite_errorcode == sqlite3.SQLITE_CONSTRAINT_UNIQUE:
            raise HTTPException(409, "已有同名文献文件夹。") from exc
        raise


def delete_folder(library_name: str, folder_id: str) -> list[PaperFolder]:
    with db.get_conn() as conn:
        deleted = conn.execute(
            "DELETE FROM paper_folders WHERE library_name = ? AND id = ?",
            (library_name, folder_id),
        )
        if not deleted.rowcount:
            raise HTTPException(404, "找不到该文献文件夹。")
        return _list_folders(conn, library_name)


def move_paper(library_name: str, paper_id: str, folder_id: str | None) -> list[PaperFolder]:
    paper = paper_service.get_paper(paper_id, library_name)
    with db.get_conn() as conn:
        if folder_id is None:
            conn.execute(
                "DELETE FROM paper_folder_items WHERE library_name = ? AND paper_id = ?",
                (library_name, paper.id),
            )
        else:
            moved = conn.execute(
                """INSERT INTO paper_folder_items (library_name, paper_id, folder_id)
                   SELECT library_name, ?, id FROM paper_folders WHERE library_name = ? AND id = ?
                   ON CONFLICT (library_name, paper_id) DO UPDATE SET folder_id = excluded.folder_id""",
                (paper.id, library_name, folder_id),
            )
            if not moved.rowcount:
                raise HTTPException(404, "找不到目标文献文件夹。")
        return _list_folders(conn, library_name)
