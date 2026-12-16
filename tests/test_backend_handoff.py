"""Offline delivery checks. Never launch tools, modify the clipboard or contact a model."""

import base64
import json
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from backend import db
from backend.main import app
from backend.services import handoff as h


PAPER = "abc123456789fed"
URL = f"/api/papers/{PAPER}/handoff"
SPEC = "\n\n".join(f"## {title}\n内容 {n}" for n, title in enumerate(h.SECTIONS))


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("RAYFOLIO_DB_PATH", str(tmp_path / "test.db"))
    monkeypatch.setenv("RAYFOLIO_LIBRARY_DIR", str(tmp_path))
    monkeypatch.setattr(db, "PROJECT_ROOT", tmp_path)
    paper = SimpleNamespace(id=PAPER, title="研究论文", fileName="Test paper.pdf")
    monkeypatch.setattr(h.paper_service, "get_paper", lambda *_: paper)
    monkeypatch.setattr(h.paper_service, "get_paper_pdf_path", lambda *_: tmp_path / "test.pdf")
    monkeypatch.setattr(h.Config, "from_env", lambda: h.Config(api_key="dummy", provider="openai"))
    chat = Mock(return_value=SimpleNamespace(content=SPEC))
    monkeypatch.setattr(h.LLM, "chat", chat)
    popen, clipboard = Mock(), Mock()
    monkeypatch.setattr(h, "subprocess", SimpleNamespace(
        Popen=popen, run=clipboard, SubprocessError=Exception
    ))
    monkeypatch.setattr(h.shutil, "which", lambda name: name + ("" if "." in name else ".exe"))
    with TestClient(app) as client:
        db.create_chat_session("s", "当前会话", "model", paper_id=PAPER)
        yield SimpleNamespace(client=client, chat=chat, launch=popen, clipboard=clipboard,
                              root=tmp_path, paper=paper)


def turn(key, question="实验设计", reply="对比实验", paper=PAPER, skill=None):
    db.add_chat_message(key+"u", "s", "user", question, paper_id=paper)
    db.add_chat_message(key+"a", "s", "assistant", reply, paper_id=paper, skill_id=skill)


def test_delivery_context_rules_and_repeat(env):
    turn("1", "生成核心技术路线与模块拆解", "原方案", skill="tech_roadmap")
    turn("2", "算法对比", "设计方案")
    turn("3", "定稿用 30 条样本", "确认")
    turn("4", "无关实验", "其他论文", paper="other")
    turn("5", "另一条", "截断*(已停止生成)*")
    body = {"sessionId": "s", "target": "codex", "outputRoot": "测试 & 工作区"}
    response = env.client.post(URL, json=body)
    assert response.status_code == 200, response.text
    data = response.json()
    folder = env.root / "测试 & 工作区" / "Test-paper-abc123456789"
    task = folder / ".rayfolio" / "TASK_SPEC.md"
    assert data["launched"] and Path(data["taskPath"]) == task
    assert SPEC in task.read_text("utf8")
    turns = json.loads(env.chat.call_args.kwargs["messages"][1]["content"])["discussion"]
    assert [t["assistant"] for t in turns] == ["原方案", "设计方案", "确认"]
    cmd = env.launch.call_args.args[0]
    assert cmd[:3] == ["wt.exe", "-d", str(folder)]
    script = base64.b64decode(cmd[-1]).decode("utf-16-le")
    assert data["taskPath"] in script and data["runId"] in script
    assert env.launch.call_args.kwargs["shell"] is False
    assert env.launch.call_args.kwargs["cwd"] == folder
    env.clipboard.assert_not_called()
    for path in (folder / "AGENTS.md", folder / ".antigravity/rules.md"):
        assert ".rayfolio/TASK_SPEC.md" in path.read_text("utf8")
        path.write_text("自定义配置\n" + path.read_text("utf8"), "utf8")
    assert env.client.post(URL, json=body).status_code == 200
    for path in (folder / "AGENTS.md", folder / ".antigravity/rules.md"):
        contents = path.read_text("utf8")
        assert contents.startswith("自定义配置") and contents.count("rayfolio:begin") == 1


def test_fallback_and_missing_agent(env, monkeypatch):
    turn("1")
    monkeypatch.setattr(h.shutil, "which", lambda name: None if name == "wt.exe" else name)
    response = env.client.post(URL, json={"target": "codex"})
    assert response.json()["launched"]
    assert env.launch.call_args.args[0][:5] == ["cmd.exe", "/d", "/c", "start", ""]
    monkeypatch.setattr(h, "_agent_executable", lambda *_: None)
    response = env.client.post(URL, json={"target": "codex"})
    assert not response.json()["launched"] and Path(response.json()["taskPath"]).is_file()
    assert env.launch.call_count == 1


def test_handoff_uses_custom_codex_path_and_handles_invalid_path(env):
    turn("1")
    directory = env.root / "本地 O'Neil & Tools"
    directory.mkdir()
    executable = directory / "codex.cmd"
    executable.touch()
    body = {"target": "codex", "agentPath": f'"{executable}"'}
    result = env.client.post(URL, json=body).json()
    assert result["launched"]
    command = base64.b64decode(env.launch.call_args.args[0][-1]).decode("utf-16-le")
    assert str(executable).replace("'", "''") in command
    assert result["taskPath"] in command and result["runId"] in command
    result = env.client.post(URL, json={**body, "agentPath": str(directory)}).json()
    assert not result["launched"] and Path(result["taskPath"]).is_file()
    env.launch.assert_called_once()


def test_antigravity_and_clipboard(env):
    turn("1")
    result = env.client.post(URL, json={"target": "antigravity"}).json()
    assert env.launch.call_args.args[0] == ["antigravity.exe", result["workspaceDir"]]
    clipboard_command = env.clipboard.call_args.args[0][-1]
    payload = clipboard_command.split("FromBase64String('", 1)[1].split("'", 1)[0]
    assert base64.b64decode(payload).decode("utf-8") == result["agentPrompt"]
    assert result["taskPath"] in result["agentPrompt"] and result["runId"] in result["agentPrompt"]
    env.clipboard.side_effect = OSError()
    result = env.client.post(URL, json={"target": "antigravity"}).json()
    assert "剪贴板写入失败" in result["status"]


def test_failures_do_not_dispatch(env):
    post = env.client.post
    body = {"target": "codex"}
    assert post(URL, json={"target": "other"}).status_code == 422
    assert post(URL, headers={"Origin": "https://example.org"}, json=body).status_code == 403
    assert post(URL, json=body).status_code == 409
    turn("1", paper="wrong")
    assert post(URL, json=body).status_code == 409
    turn("2")
    env.chat.return_value.content = "缺少必要章节"
    assert post(URL, json=body).status_code == 502
    env.launch.assert_not_called()
    assert not (env.root / "workspace_experiments").exists()


def test_event_loop_and_duplicate_launch(env):
    from concurrent.futures import ThreadPoolExecutor

    turn("1")
    started, finish = threading.Event(), threading.Event()

    def slow_model(**kwargs):
        started.set()
        assert finish.wait(5)
        return SimpleNamespace(content=SPEC)

    env.chat.side_effect = slow_model
    with ThreadPoolExecutor(1) as worker:
        future = worker.submit(env.client.post, URL, json={"target": "codex"})
        try:
            assert started.wait(3)
            assert env.client.get("/api/health").status_code == 200
            assert env.client.post(URL, json={"target": "codex"}).status_code == 409
        finally:
            finish.set()
        assert future.result().status_code == 200
    env.launch.assert_called_once()


def test_legacy_citations_and_another_sessions_roadmap(env):
    db.create_chat_session("old", "旧方案", "model", paper_id=PAPER)
    db.add_chat_message("old1", "old", "user", "生成核心技术路线与模块拆解")
    db.add_chat_message("old2", "old", "assistant", "技术路线", citations=[{"paperId": PAPER}])
    turn("recent", "Baseline 对比实验", "最终实验", skill="repro_experiment_design")
    db.add_chat_message("bad1", "s", "user", "实验")
    db.add_chat_message("bad2", "s", "assistant", "混合内容",
                        citations=[{"paperId": PAPER}, {"paperId": "other"}])
    result = env.client.post(URL, json={"target": "codex", "sessionId": "s"})
    assert result.status_code == 200
    material = json.loads(env.chat.call_args.kwargs["messages"][1]["content"])
    assert [t["assistant"] for t in material["discussion"]] == ["技术路线", "最终实验"]


def test_handoff_accepts_existing_plan_with_cross_paper_citations(env):
    db.add_chat_message("q", "s", "user", "生成交叉结合仿真技术方案", paper_id=PAPER)
    db.add_chat_message("a", "s", "assistant", "已完成的仿真技术方案", paper_id=PAPER,
                        citations=[{"paperId": PAPER}, {"paperId": "reference"}])
    turn("followup", "其他问题", "后续回答")
    response = env.client.post(URL, json={"target": "codex", "sessionId": "s", "assistantMessageId": "a"})
    assert response.status_code == 200, response.text
    material = json.loads(env.chat.call_args.kwargs["messages"][1]["content"])
    assert [t["assistant"] for t in material["discussion"]] == ["已完成的仿真技术方案"]
    assert env.client.post(URL, json={"target": "codex", "sessionId": "s", "assistantMessageId": "q"}).status_code == 409
    env.launch.assert_called_once()


def test_launch_error_leaves_spec(env):
    turn("1")
    env.launch.side_effect = OSError()
    response = env.client.post(URL, json={"target": "antigravity"})
    assert response.status_code == 200
    assert not response.json()["launched"]
    assert SPEC in Path(response.json()["taskPath"]).read_text("utf8")
    env.clipboard.assert_not_called()


def test_mcp_stdio_roundtrip(env):
    import asyncio
    import pymupdf
    import tomlkit
    from PIL import Image
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((50, 50), "Test architecture and feedback")
        pdf.save(env.root / "test.pdf")
    turn("one")
    delivery = env.client.post(URL, json={"target": "codex"}).json()
    folder = Path(delivery["workspaceDir"])
    config = tomlkit.parse((folder / ".codex/config.toml").read_text("utf8")).unwrap()["mcp_servers"]["rayfolio"]
    assert config == json.loads((folder / ".agents/mcp_config.json").read_text("utf8"))["mcpServers"]["rayfolio"]
    Image.new("RGB", (8, 8), "blue").save(folder / "figure.png")

    async def check():
        async with stdio_client(StdioServerParameters(**config)) as streams:
            async with ClientSession(*streams) as client:
                await client.initialize()
                assert len((await client.list_tools()).tools) == 6
                for name, args, expected in [
                    ("read_task", {}, "任务目标"),
                    ("search_paper", {"query": "architecture"}, "[p.1]"),
                    ("read_page", {"page": 1}, "feedback"),
                    ("log_progress", {"message": "test run"}, "已回填"),
                    ("report_metrics", {"method": "baseline", "metrics": {"accuracy": .7}}, "已回填"),
                    ("submit_chart", {"title": "test", "relative_path": "figure.png"}, "已回填"),
                ]:
                    reply = await client.call_tool(name, args)
                    assert not reply.isError and expected in reply.content[0].text
                assert (await client.call_tool("submit_chart", {"title": "bad", "relative_path": "../figure.png"})).isError

    asyncio.run(check())
    url = f"/api/papers/{PAPER}/experiments"
    data = env.client.get(url).json()
    assert data["selected"] == delivery["runId"]
    chart, metrics, log = data["events"]
    assert metrics["metrics"] == {"accuracy": .7} and log["label"] == "test run"
    image_url = url + "/charts/" + str(chart["id"])
    assert env.client.get(image_url).content == (folder / "figure.png").read_bytes()
    assert env.client.get(image_url.replace(PAPER, "other")).status_code == 404
    assert env.client.get(url.replace(PAPER, "other"), params={"run": data["selected"]}).status_code == 404
    assert env.client.post(URL, json={"target": "codex"}).status_code == 200
    assert env.client.get(url).json()["events"] == []
    assert env.client.get(url, params={"run": data["selected"]}).json()["events"] == data["events"]


def test_handoff_normalizes_headings_and_repairs_only_missing(env):
    turn("1")
    draft = "\n\n".join(f"### **{i}. {title}**\n正文{i}" for i, title in enumerate(h.SECTIONS[:-1], 1))
    env.chat.side_effect = [SimpleNamespace(content=draft), SimpleNamespace(content="## 运行与验证命令\npytest")]
    result = env.client.post(URL, json={"target": "codex"})
    assert result.status_code == 200, result.text
    spec = Path(result.json()["taskPath"]).read_text("utf8")
    assert "正文1" in spec and "## 运行验证命令\npytest" in spec
    env.launch.assert_called_once()
