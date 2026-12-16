# Rayfolio V0.1 架构与模块复用说明

## 1. 产品定位
Rayfolio V0.1 是面向研究生的本地优先 AI 论文阅读与科研工作台，采用参考 Zotero、Cursor 与 NotebookLM 的全屏三栏桌面 IDE 布局，结合 Notability 风格 PDF 精读标注能力、本地 `BAAI/bge-m3` 语义检索与 DeepSeek 流式学术问答。

## 2. 目录与分层职责

- **核心复用层（`corecoder/`、`rayfolio/`、`app.py`）**
  - 原样保留 CLI Agent、工具系统、测试及原 Streamlit 入口 `app.py`。
  - 复用 `corecoder.config.Config` 与 `corecoder.llm.LLM` / `LiteLLM` 进行 `.env` 读取与 OpenAI 兼容流式调用。
  - 复用 `corecoder.tools.paper_library` 维护 `.rayfolio_library/<library>/catalog.json` 元数据目录。
  - 复用 `corecoder.tools.paper_index` 与 `paper_library_langchain` 存储单篇页级索引（`.rayfolio_index/`）与多论文 FAISS 向量库。
- **FastAPI 后端层（`backend/`，默认监听 `127.0.0.1:8008`）**
  - `backend/db.py`：在 `.rayfolio_library/workbench.db` 维护新增业务状态（`paper_states`、`chat_sessions`、`chat_messages`、`annotations`、`workspace_state`），不迁移或破坏既有论文与向量库。
  - `backend/services/paper_service.py`：同步 `papers/*.pdf`、提取页数与学术标题、提取 PDF 一二级章节大纲、回填文本归一化坐标，并强制校验文件路径位于 `papers/` 目录内。
  - `backend/services/rag_service.py`：解析本机 Hugging Face 缓存快照目录离线加载 `BAAI/bge-m3` 单例（零重复下载、单份内存权重共享），支持后台分批索引构建、实时进度更新与单篇/全库余弦检索。
  - `backend/services/chat_service.py`：构建带论文检索证据与 PDF 划词选区上下文的多轮 Prompt，输出 `text/event-stream` SSE 流式响应，并在前端中断时同步停止上游生成。
  - `backend/routers/`：`papers.py`、`chat.py`、`annotations.py`、`workspace.py`。
- **React 工作台前端（`frontend/`，默认监听 `127.0.0.1:5173`）**
  - `src/components/layout/`：三栏可拖拽/可折叠 IDE 容器 `WorkspaceLayout`、顶部标题栏 `TopTitleBar`、左侧文献管理栏 `LeftSidebar`。
  - `src/components/pdf/`：多标签页 `PdfWorkspace`、翻页缩放全文搜索 `PdfToolbar`、Notability 风格精读工具栏 `NotabilityToolbar`、真实 PDF.js 阅读器 `PdfReader` 及缩放锁定的页面矢量叠加层 `PdfPageMarkupOverlay`。
  - `src/components/chat/` & `annotations/` & `experiments/`：右侧 Research Agent（对话 / 技术方案 / 批注）流式 Markdown + KaTeX 公式 + 代码块 + 内联页码引用跳页，以及底部可折叠实验控制台（明确标注 V0.1 仿真未接入）。

## 3. 安全与隐私边界
1. **API Key 零暴露**：前端不保存、不读取明文密钥，`GET /api/models/status` 仅返回布尔配置状态与默认模型名。
2. **仅本地监听**：FastAPI（`127.0.0.1:8008`）与 Vite（`127.0.0.1:5173`）默认均仅绑定本机回环地址。
3. **文件访问白名单**：PDF 上传对文件名做严格清洗与 `%PDF-` 魔数校验；文件读取强制校验 `resolved_path.is_relative_to(PAPERS_DIR.resolve())`，阻断任意路径读取。
