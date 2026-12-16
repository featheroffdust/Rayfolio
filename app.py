"""Rayfolio dual-mode entrypoint with auto-healing service supervisor:

1. `python app.py` (or `python app.py --bg`)
   Launches & supervises FastAPI (127.0.0.1:8008) + React/Vite three-column
   workbench (http://127.0.0.1:5173/), auto-restarting either service if it
   ever exits unexpectedly.

2. `streamlit run app.py`
   Preserves the legacy Streamlit UI, synced with `.env` (`deepseek-flash`)
   and offline local `BAAI/bge-m3` model cache.
"""

from __future__ import annotations

import sys

_INVOKED_BY_STREAMLIT = "streamlit" in sys.modules

import argparse
import os
import shutil
import socket
import subprocess
import time
import webbrowser
from pathlib import Path

from corecoder.branding import data_directory, rayfolio_env

PROJECT_ROOT = Path(__file__).resolve().parent
RUNTIME_DIR = data_directory(PROJECT_ROOT, "library")
PID_FILE = RUNTIME_DIR / "workbench_supervisor.pid"
LOG_FILE = RUNTIME_DIR / "workbench_supervisor.log"

try:
    from dotenv import load_dotenv

    load_dotenv(PROJECT_ROOT / ".env", override=True)
except ImportError:
    pass


# ---------------------------------------------------------------------------
# Mode 1: `python app.py` -> Auto-Healing V0.1 Workbench Launcher & Supervisor
# ---------------------------------------------------------------------------


def _is_port_open(host: str, port: int, timeout: float = 1.2) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _build_node_env() -> tuple[str | None, str | None, dict[str, str]]:
    env = os.environ.copy()
    home = Path.home()
    candidates = [
        home / "miniconda3",
        home / "miniconda3" / "Library" / "bin",
        home / "miniconda3" / "Scripts",
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "nodejs",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "nodejs",
    ]
    extra_paths = [str(p) for p in candidates if p.is_dir()]
    if extra_paths:
        env["PATH"] = os.pathsep.join(extra_paths + [env.get("PATH", "")])

    node_exe = shutil.which("node.exe", path=env.get("PATH")) or shutil.which(
        "node", path=env.get("PATH")
    )
    npm_exe = shutil.which("npm.cmd", path=env.get("PATH")) or shutil.which(
        "npm", path=env.get("PATH")
    )
    return node_exe, npm_exe, env


def _resolve_backend_python() -> str:
    venv_py = (
        PROJECT_ROOT / ".venv" / "Scripts" / "python.exe"
        if os.name == "nt"
        else PROJECT_ROOT / ".venv" / "bin" / "python"
    )
    return str(venv_py) if venv_py.is_file() else sys.executable


def _terminate_process_tree(proc: subprocess.Popen | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    else:
        proc.terminate()


def _stop_detached_supervisor() -> bool:
    if not PID_FILE.is_file():
        return False
    try:
        pid = int(PID_FILE.read_text(encoding="utf-8").strip())
    except ValueError:
        PID_FILE.unlink(missing_ok=True)
        return False

    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    else:
        try:
            os.kill(pid, 15)
        except OSError:
            pass
    PID_FILE.unlink(missing_ok=True)
    return True


def _spawn_backend(
    backend_python: str,
    host: str,
    port: int,
    env: dict[str, str],
    log_handle=None,
) -> subprocess.Popen:
    kwargs: dict = {
        "cwd": str(PROJECT_ROOT),
        "env": env,
    }
    if log_handle is not None:
        kwargs["stdin"] = subprocess.DEVNULL
        kwargs["stdout"] = log_handle
        kwargs["stderr"] = log_handle
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    return subprocess.Popen(
        [
            backend_python,
            "-m",
            "uvicorn",
            "backend.main:app",
            "--host",
            host,
            "--port",
            str(port),
        ],
        **kwargs,
    )


def _spawn_frontend(
    node_exe: str | None,
    npm_exe: str | None,
    frontend_dir: Path,
    host: str,
    port: int,
    env: dict[str, str],
    log_handle=None,
) -> subprocess.Popen:
    vite_js = frontend_dir / "node_modules" / "vite" / "bin" / "vite.js"
    if node_exe and vite_js.is_file():
        # Run vite.js directly via node.exe to avoid cmd.exe batch wrapper crashes on Windows
        cmd = [node_exe, str(vite_js), "--host", host, "--port", str(port)]
    elif npm_exe:
        cmd = [
            npm_exe,
            "run",
            "dev",
            "--",
            "--host",
            host,
            "--port",
            str(port),
        ]
    else:
        raise RuntimeError("未找到 node 或 npm 可执行文件。")

    kwargs: dict = {
        "cwd": str(frontend_dir),
        "env": env,
    }
    if log_handle is not None:
        kwargs["stdin"] = subprocess.DEVNULL
        kwargs["stdout"] = log_handle
        kwargs["stderr"] = log_handle
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    return subprocess.Popen(cmd, **kwargs)


def _launch_v01_workbench(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Launch & supervise Rayfolio V0.1 FastAPI + React Workbench."
    )
    parser.add_argument(
        "--backend-port", type=int, default=8008, help="FastAPI port (default: 8008)"
    )
    parser.add_argument(
        "--frontend-port", type=int, default=5173, help="Vite port (default: 5173)"
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not automatically open the web browser",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify environment & active services then exit immediately",
    )
    parser.add_argument(
        "--bg",
        action="store_true",
        help="Run auto-healing supervisor as an OS-detached background daemon",
    )
    parser.add_argument(
        "--stop",
        action="store_true",
        help="Stop the background detached supervisor",
    )
    parser.add_argument(
        "--restart",
        action="store_true",
        help="Restart background services cleanly",
    )
    parser.add_argument(
        "--supervisor-worker",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    args = parser.parse_args(argv)

    host = "127.0.0.1"
    frontend_url = f"http://{host}:{args.frontend_port}/"
    backend_url = f"http://{host}:{args.backend_port}/api/health"
    frontend_dir = PROJECT_ROOT / "frontend"

    node_exe, npm_exe, child_env = _build_node_env()
    backend_python = _resolve_backend_python()

    if args.stop:
        stopped = _stop_detached_supervisor()
        print(
            "[Rayfolio] 已停止后台守护服务。"
            if stopped
            else "[Rayfolio] 当前无记录在案的后台守护进程。"
        )
        return 0

    if args.restart:
        _stop_detached_supervisor()
        time.sleep(0.8)

    backend_up = _is_port_open(host, args.backend_port)
    frontend_up = _is_port_open(host, args.frontend_port)

    if args.check:
        print(f"PROJECT_ROOT: {PROJECT_ROOT}")
        print(f"Launcher Python: {sys.executable}")
        print(f"Backend Python (.venv): {backend_python}")
        print(f"node: {node_exe or 'NOT FOUND'}")
        print(f"npm: {npm_exe or 'NOT FOUND'}")
        print(f"Backend ({host}:{args.backend_port}) running: {backend_up}")
        print(f"Frontend ({host}:{args.frontend_port}) running: {frontend_up}")
        return 0 if (node_exe or npm_exe or frontend_up) else 1

    if not (frontend_dir / "node_modules").is_dir() and npm_exe:
        print("[Rayfolio] 首次运行，正在安装前端依赖 (npm install)...")
        subprocess.run(
            [npm_exe, "install"],
            cwd=str(frontend_dir),
            env=child_env,
            check=True,
        )

    # Detached OS background mode: survives terminal / IDE session restarts
    if args.bg or args.restart:
        if backend_up and frontend_up and not args.restart:
            print(f"[Rayfolio] 前后端服务已在运行：{frontend_url}")
            if not args.no_browser:
                webbrowser.open(frontend_url)
            return 0

        RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
        creationflags = 0
        if os.name == "nt":
            creationflags = (
                subprocess.DETACHED_PROCESS
                | subprocess.CREATE_NEW_PROCESS_GROUP
                | subprocess.CREATE_NO_WINDOW
            )
        worker_proc = subprocess.Popen(
            [
                backend_python,
                str(Path(__file__).resolve()),
                "--supervisor-worker",
                "--backend-port",
                str(args.backend_port),
                "--frontend-port",
                str(args.frontend_port),
                "--no-browser",
            ],
            cwd=str(PROJECT_ROOT),
            env=child_env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
            close_fds=True,
        )
        PID_FILE.write_text(str(worker_proc.pid), encoding="utf-8")

        deadline = time.time() + 20.0
        while time.time() < deadline:
            if _is_port_open(host, args.backend_port) and _is_port_open(
                host, args.frontend_port
            ):
                break
            time.sleep(0.35)

        b_ok = _is_port_open(host, args.backend_port)
        f_ok = _is_port_open(host, args.frontend_port)
        print(
            f"[Rayfolio] 后台自愈守护已启动 (PID={worker_proc.pid}) | "
            f"Backend={b_ok} ({host}:{args.backend_port}) | Frontend={f_ok} ({frontend_url})"
        )
        if not args.no_browser and f_ok:
            webbrowser.open(frontend_url)
        return 0 if (b_ok and f_ok) else 1

    # Foreground or Detached Supervisor Worker Loop (auto-restarts crashed children)
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    log_handle = (
        open(LOG_FILE, "a", encoding="utf-8", buffering=1)
        if args.supervisor_worker
        else None
    )

    backend_proc: subprocess.Popen | None = None
    frontend_proc: subprocess.Popen | None = None

    try:
        if not backend_up:
            if not args.supervisor_worker:
                print(f"[Rayfolio] 正在启动 FastAPI 后端 ({host}:{args.backend_port})...")
            backend_proc = _spawn_backend(
                backend_python, host, args.backend_port, child_env, log_handle
            )
        elif not args.supervisor_worker:
            print(f"[Rayfolio] 检测到 FastAPI 后端已在 {host}:{args.backend_port} 运行。")

        if not frontend_up:
            if not args.supervisor_worker:
                print(f"[Rayfolio] 正在启动 React 三栏前端 ({frontend_url})...")
            frontend_proc = _spawn_frontend(
                node_exe,
                npm_exe,
                frontend_dir,
                host,
                args.frontend_port,
                child_env,
                log_handle,
            )
        elif not args.supervisor_worker:
            print(f"[Rayfolio] 检测到 React 前端已在 {frontend_url} 运行。")

        deadline = time.time() + 20.0
        while time.time() < deadline:
            if _is_port_open(host, args.backend_port) and _is_port_open(
                host, args.frontend_port
            ):
                break
            time.sleep(0.35)

        if not args.supervisor_worker:
            print("\n" + "=" * 62)
            print("  Rayfolio V0.1 三栏科研工作台已就绪（自带进程崩溃自愈守护）")
            print(f"  网页地址: {frontend_url}")
            print(f"  单端口备用地址: http://{host}:{args.backend_port}/")
            print(f"  后端健康检查: {backend_url}")
            print("  (如需打开旧版保留的 Streamlit 页面，请运行: streamlit run app.py)")
            if backend_proc or frontend_proc:
                print("  按 Ctrl+C 可停止本次启动的服务。")
            print("=" * 62 + "\n")

            if not args.no_browser:
                webbrowser.open(frontend_url)

            if backend_proc is None and frontend_proc is None:
                return 0

        # Auto-healing watchdog: keep both ports alive continuously
        while True:
            time.sleep(1.5)
            if backend_proc is not None and backend_proc.poll() is not None:
                msg = f"[{time.strftime('%H:%M:%S')}] FastAPI 进程退出 (code={backend_proc.returncode})，正在自动拉起...\n"
                if log_handle:
                    log_handle.write(msg)
                else:
                    print(msg.strip())
                if not _is_port_open(host, args.backend_port):
                    backend_proc = _spawn_backend(
                        backend_python, host, args.backend_port, child_env, log_handle
                    )
                else:
                    backend_proc = None
            elif backend_proc is None and args.supervisor_worker and not _is_port_open(host, args.backend_port):
                backend_proc = _spawn_backend(
                    backend_python, host, args.backend_port, child_env, log_handle
                )

            if frontend_proc is not None and frontend_proc.poll() is not None:
                msg = f"[{time.strftime('%H:%M:%S')}] Vite 前端进程退出 (code={frontend_proc.returncode})，正在自动拉起...\n"
                if log_handle:
                    log_handle.write(msg)
                else:
                    print(msg.strip())
                if not _is_port_open(host, args.frontend_port):
                    frontend_proc = _spawn_frontend(
                        node_exe,
                        npm_exe,
                        frontend_dir,
                        host,
                        args.frontend_port,
                        child_env,
                        log_handle,
                    )
                else:
                    frontend_proc = None
            elif frontend_proc is None and args.supervisor_worker and not _is_port_open(host, args.frontend_port):
                frontend_proc = _spawn_frontend(
                    node_exe,
                    npm_exe,
                    frontend_dir,
                    host,
                    args.frontend_port,
                    child_env,
                    log_handle,
                )
    except KeyboardInterrupt:
        if not args.supervisor_worker:
            print("\n[Rayfolio] 正在停止服务...")
        return 0
    finally:
        _terminate_process_tree(backend_proc)
        _terminate_process_tree(frontend_proc)
        if log_handle:
            log_handle.close()


# ---------------------------------------------------------------------------
# Mode 2: `streamlit run app.py` -> Legacy Streamlit UI (Offline BGE-M3 Synced)
# ---------------------------------------------------------------------------


def _patch_offline_embeddings_for_streamlit() -> None:
    """Reuse offline cached BGE-M3 singleton in Streamlit when available."""
    try:
        from corecoder.tools import paper_library_langchain
        from backend.services import rag_service

        def _offline_aware_embeddings():
            model = rag_service.get_shared_embed_model()
            return rag_service._SharedLangChainEmbeddings(model)

        paper_library_langchain.get_embeddings = _offline_aware_embeddings
    except Exception:
        pass


def _run_legacy_streamlit_ui() -> None:
    import streamlit as st
    from corecoder.llm import LLM
    from corecoder.config import Config
    from corecoder.tools.paper_library_langchain import (
        AddPaperToLibraryTool,
        SearchPaperLibraryTool,
    )
    from corecoder.tools.paper_library import (
        AddPaperRecordTool,
        ExportPaperLibraryTool,
        ListPaperLibraryTool,
        UpdatePaperMetadataTool,
    )

    _patch_offline_embeddings_for_streamlit()

    paper_dir = PROJECT_ROOT / "papers"
    paper_dir.mkdir(exist_ok=True)

    st.set_page_config(page_title="Rayfolio", layout="wide")

    st.info(
        "当前为保留的旧版 Streamlit 入口。新版三栏科研工作台请访问 http://127.0.0.1:5173/ "
        "（在终端运行 `python app.py` 可一键启动并自动打开新版网页）。"
    )

    st.title("Rayfolio")
    st.write("A lightweight multi-paper RAG assistant with paper library management.")

    library_name = st.sidebar.text_input("Library name", value="medlib")
    default_answer_model = (
        rayfolio_env("ANSWER_MODEL")
        or rayfolio_env("MODEL")
        or "gpt-4o"
    )
    if st.session_state.get("_default_answer_model") != default_answer_model:
        st.session_state["_default_answer_model"] = default_answer_model
        st.session_state["answer_model"] = default_answer_model

    answer_model = st.sidebar.text_input(
        "Answer model",
        key="answer_model",
    )

    st.sidebar.header("Upload Paper")
    uploaded_file = st.sidebar.file_uploader("Upload PDF", type=["pdf"])

    if uploaded_file is not None:
        save_path = paper_dir / uploaded_file.name
        with open(save_path, "wb") as f:
            f.write(uploaded_file.getbuffer())

        st.sidebar.success(f"Uploaded: {save_path.name}")

        title = st.sidebar.text_input("Title", value=save_path.stem)
        authors = st.sidebar.text_input("Authors", value="")
        year = st.sidebar.text_input("Year", value="")
        tags = st.sidebar.text_input("Tags", value="")
        notes = st.sidebar.text_area("Notes", value="", height=80)

        if st.sidebar.button("Add to Vector Library"):
            with st.spinner("Building BGE-M3 embeddings and adding paper to library..."):
                tool = AddPaperToLibraryTool()
                result = tool.execute(
                    file_path=str(save_path),
                    library_name=library_name,
                )
                AddPaperRecordTool().execute(
                    file_path=str(save_path),
                    library_name=library_name,
                    title=title,
                    authors=authors,
                    year=year,
                    tags=tags,
                    notes=notes,
                )
            st.sidebar.success("Done")
            st.sidebar.text(result)

        if st.sidebar.button("Save Metadata Only"):
            result = AddPaperRecordTool().execute(
                file_path=str(save_path),
                library_name=library_name,
                title=title,
                authors=authors,
                year=year,
                tags=tags,
                notes=notes,
            )
            st.sidebar.success("Metadata saved")
            st.sidebar.text(result)

    st.sidebar.header("Library Management")
    catalog_query = st.sidebar.text_input("Filter papers", value="")
    catalog = ListPaperLibraryTool().execute(
        library_name=library_name, query=catalog_query, limit=30
    )
    st.sidebar.text_area("Catalog", value=catalog, height=240)

    with st.sidebar.expander("Update metadata"):
        paper_id = st.text_input("Paper ID prefix", value="")
        new_title = st.text_input("New title", value="")
        new_authors = st.text_input("New authors", value="")
        new_year = st.text_input("New year", value="")
        new_tags = st.text_input("New tags", value="")
        new_notes = st.text_area("New notes", value="", height=80)
        if st.button("Update Paper Metadata"):
            result = UpdatePaperMetadataTool().execute(
                paper_id=paper_id,
                library_name=library_name,
                title=new_title or None,
                authors=new_authors or None,
                year=new_year or None,
                tags=new_tags or None,
                notes=new_notes or None,
            )
            st.text(result)

    with st.sidebar.expander("Export catalog"):
        export_format = st.selectbox("Format", ["json", "csv"])
        export_path = st.text_input(
            "Output path", value=f"papers/{library_name}_catalog.{export_format}"
        )
        if st.button("Export Catalog"):
            result = ExportPaperLibraryTool().execute(
                library_name=library_name,
                output_path=export_path,
                format=export_format,
            )
            st.text(result)

    st.header("Ask Your Paper Library")

    query = st.text_area(
        "Question",
        value="Compare SAM and MedSAM in terms of research problem, method, dataset, and limitations.",
        height=120,
    )

    top_k = st.slider("Top-k retrieved chunks", 1, 10, 5)

    if st.button("Search + Generate Answer"):
        with st.spinner("Searching paper library..."):
            search_tool = SearchPaperLibraryTool()
            evidence = search_tool.execute(
                query=query,
                library_name=library_name,
                top_k=top_k,
            )

        st.subheader("Retrieved Evidence")
        st.text_area("Evidence", value=evidence, height=350)

        with st.spinner("Generating answer..."):
            config = Config.from_env()
            llm = LLM(
                model=answer_model,
                api_key=config.api_key,
                base_url=config.base_url,
                temperature=0.2,
                max_tokens=3000,
            )

            prompt = f"""
You are Rayfolio, a research paper assistant.

Answer the user's question based only on the retrieved evidence.

User question:
{query}

Retrieved evidence:
{evidence}

Please provide a clear, structured answer in Chinese.
"""

            resp = llm.chat(
                messages=[{"role": "user", "content": prompt}],
                tools=[],
            )

        st.subheader("Generated Answer")
        st.markdown(resp.content)

    if st.button("Generate Research Review"):
        search_queries = [
            query,
            f"{query} method",
            f"{query} limitation",
            f"{query} experiment",
            f"{query} future work",
        ]

        all_evidence = []

        with st.spinner("Retrieving related evidence from paper library..."):
            search_tool = SearchPaperLibraryTool()
            for q in search_queries:
                result = search_tool.execute(
                    query=q,
                    library_name=library_name,
                    top_k=top_k,
                )
                all_evidence.append(f"## Query: {q}\n{result}")

        evidence = "\n\n".join(all_evidence)

        st.subheader("Retrieved Evidence")
        st.text_area("Evidence", value=evidence, height=350)

        with st.spinner("Generating research review..."):
            config = Config.from_env()
            llm = LLM(
                model=answer_model,
                api_key=config.api_key,
                base_url=config.base_url,
                temperature=0.2,
                max_tokens=4000,
            )

            prompt = f"""
You are Rayfolio, a research assistant for academic literature review.

The user is studying the following topic:
{query}

Below are retrieved chunks from a multi-paper RAG library:
{evidence}

Please write a structured Chinese research review with the following sections:

1. 研究背景
2. 代表性方法
3. 方法分类
4. 主要差异
5. 当前不足
6. 可能的研究机会
7. 可以写进论文 Related Work 的简短版本

要求：
- 不要编造未在证据中出现的论文名称。
- 如果证据不足，请明确说明。
- 语言要像研究生论文/论文 related work。
"""

            resp = llm.chat(
                messages=[{"role": "user", "content": prompt}],
                tools=[],
            )

        st.subheader("Research Review")
        st.markdown(resp.content)


if _INVOKED_BY_STREAMLIT:
    _run_legacy_streamlit_ui()
elif __name__ == "__main__":
    raise SystemExit(_launch_v01_workbench())
