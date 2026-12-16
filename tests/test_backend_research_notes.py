"""Offline tests for notebook generation and retry handling."""
from types import SimpleNamespace
from typing import get_args
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from backend import db
from backend.main import app
from backend.routers import research_notes as notes
from backend.skills.note_skills import NOTE_SKILLS, NoteCommand

URL = "/api/research-notes"


@pytest.fixture
def notebook(tmp_path, monkeypatch):
    monkeypatch.setenv("RAYFOLIO_DB_PATH", str(tmp_path / "notes.db"))
    monkeypatch.setenv("RAYFOLIO_LIBRARY_DIR", str(tmp_path))
    monkeypatch.setattr(db, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(notes.Config, "from_env", lambda: notes.Config(api_key="dummy", provider="openai"))
    model = Mock()
    monkeypatch.setattr(notes, "LLM", model)
    with TestClient(app) as client:
        ids = [client.post(URL, json={"title": title, "body": title * 2000}).json()["id"]
               for title in ["项目甲", "项目乙"]]
        yield client, model, dict(noteIds=ids, model="deepseek-v4-pro", instructions="用于组会")


@pytest.mark.parametrize("command", get_args(NoteCommand))
def test_skill(notebook, command):
    client, model, payload = notebook
    assert len({s.id for s in NOTE_SKILLS.values()}) == len(get_args(NoteCommand))
    assert len({s.system_prompt for s in NOTE_SKILLS.values()}) == len(get_args(NoteCommand))
    model.return_value.chat.return_value = SimpleNamespace(content="完整报告", finish_reason="stop")
    response = client.post(URL + "/organize", json={**payload, "command": command})
    assert response.json() == {"title": "项目甲 · " + command, "body": "完整报告"}
    system, user = model.return_value.chat.call_args.kwargs["messages"]
    assert system == {"role": "system", "content": NOTE_SKILLS[command].system_prompt}
    assert all(item in user["content"] for item in ("项目甲", "项目乙", "用于组会"))
    assert model.call_args.kwargs["model"] == payload["model"]
    assert len(client.get(URL).json()) == 2


@pytest.mark.parametrize("reason,partial", [("length", "半篇"), ("stop", None)])
def test_retry(notebook, reason, partial):
    client, model, payload = notebook
    model.return_value.chat.side_effect = [
        SimpleNamespace(content=partial, finish_reason=reason, reasoning_content="内部思考"),
        SimpleNamespace(content="完整草稿", finish_reason="stop"),
    ]
    response = client.post(URL + "/organize", json={**payload, "command": "汇报方案"})
    assert response.json()["body"] == "完整草稿"
    assert [call.kwargs["max_tokens"] for call in model.call_args_list] == [16384, 32768]
    assert "内部思考" not in str(model.return_value.chat.call_args)


@pytest.mark.parametrize("result,status,hint", [
    (SimpleNamespace(content="", finish_reason="stop"), 502, "未返回正文"),
    (SimpleNamespace(content="片段", finish_reason="length"), 502, "截断"),
    (TimeoutError("private"), 504, "超时"),
    (RuntimeError("private"), 502, "服务调用失败"),
])
def test_errors(notebook, result, status, hint):
    client, model, payload = notebook
    model.return_value.chat.side_effect = [result, result]
    response = client.post(URL + "/organize", json={**payload, "command": "总结报告"})
    assert response.status_code == status
    assert hint in response.json()["detail"] and "private" not in response.text
    assert model.return_value.chat.call_count == (1 if isinstance(result, Exception) else 2)
