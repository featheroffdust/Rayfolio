# Rayfolio
**Read. Think. Reproduce.**  
读懂论文，启发思考，复现实验。

![Rayfolio 功能演示：双语阅读、点击引用核对原文、将对比实验方案交付编码 Agent](docs/rayfolio-demo.gif)

Rayfolio 是一个在本机运行的论文研究工作台。你可以把一组 PDF 整理成专题文件夹，核对模型回答中的原文依据，再把讨论整理为研究笔记或可交付的实验方案。

[上传文件清单](docs/github-files.txt) · [编码 Agent 交付说明](docs/agent-handoff.md) · [MIT 许可证](LICENSE)

## 项目来源

Rayfolio 基于 Pepper66 的 [researchMind](https://github.com/Pepper66/researchMind) 二次开发，沿用其论文检索和 Agent 基础，在此基础上扩展了浏览器工作台、PDF 批注与双语翻译、研究笔记和实验方案交付。感谢 Pepper66 的开源工作。

## 从论文到实验

1. **整理文献**　在 Papers 中导入 PDF 或整个文件夹，按研究主题归类。
2. **对照阅读**　通过目录跳转到章节，选中文字进行批注或翻译。全文翻译完成后可切换原版、双语和译文。
3. **查证回答**　在 Research Agent 中选择当前论文、文件夹或全库。索引就绪后提问，点击引用页码回到原文核对。
4. **整理思路**　将有用的对话存入研究笔记，整理成综述、实验报告或汇报方案。方法融合支持选择多篇参考论文。
5. **交付实验**　在技术方案中确认算法、数据、基线和指标，选择 Codex 或 Antigravity。工作台将规格书写入实验目录的 `.rayfolio/TASK_SPEC.md`。启动外部工具需要本机已安装并配置相应客户端。规格书生成成功不代表实验已完成。

## Windows 快速启动

推荐 Python 3.11、Node.js 22 LTS 和 npm。在项目根目录打开 PowerShell，首次运行以下命令。

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-paper.txt fastapi uvicorn python-multipart
npm ci --prefix frontend
```

首次配置时，在项目根目录将 [`.env.example`](.env.example) 复制为 `.env`。如果已有 `.env`，直接编辑现有文件。

```powershell
Copy-Item -LiteralPath .env.example -Destination .env
```

打开 `.env`，将 `OPENAI_API_KEY` 填成你的 API 密钥，并按模型服务商提供的配置填写 `OPENAI_BASE_URL` 和模型名称。真实密钥只填入本地 `.env`。

双击 **启动Rayfolio.bat**，或从 PowerShell 执行以下命令。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start-workbench.ps1
```

访问 [工作台](http://127.0.0.1:5173/) 和 [后端接口文档](http://127.0.0.1:8008/docs)。首次建立向量索引可能需要下载 BGE-M3 模型。扫描版论文如需 OCR，请另行安装 Tesseract 和相应语言包。

## 前端字体

仓库不包含本地 TTF 文件。如需使用本地字体，请在项目根目录下创建 `font/` 目录，按下表中的文件名放入字体，然后启动前端或重新构建。

| 文件名 | 用途 |
| --- | --- |
| [AnthropicSerifWebText.ttf](https://github.com/LyaQanYi/anthropic-fonts/blob/main/fonts/AnthropicSerifWebText.ttf) | PDF 阅读器侧边栏使用的 Anthropic Serif Web Text，可从左侧链接获取。 |
| `NotoSansSC-Light.ttf` | 中文备用字体。系统未安装 Noto Sans SC 时，前端会尝试加载此文件。 |

界面的英文和数字默认使用在线加载的 Inter。缺少本地字体时，浏览器会使用备用字体。

## 验证与排查

- 导入一篇带文字层的 PDF，确认能打开、翻页和定位章节。待索引就绪，询问“论文使用了哪些评估指标？”，核对引用页。
- 页面打不开时，查看两个启动窗口中的错误，检查 5173 和 8008 端口是否被占用。
- 阅读正常但问答失败时，检查 API 地址、密钥和模型权限。修改配置后重启后端。
- 前端类型检查可运行 `npm run lint --prefix frontend`。生产构建可运行 `npm run build --prefix frontend`。

## 代码结构

| 路径 | 职责 |
| --- | --- |
| `frontend/` | React、TypeScript、Vite 工作台及 PDF 阅读器 |
| `backend/` | FastAPI 接口、文献检索、翻译、对话与实验交付 |
| `rayfolio/`、`corecoder/` | Python 入口及底层 Agent 工具 |
| `app.py` | 可选的 Streamlit 界面 |
| `tests/`、`docs/` | 测试与开发文档 |

## 隐私与发布

论文和索引保存在本机。调用远程模型时，相关论文片段、问题或笔记可能发送给模型服务商。处理保密材料前请确认服务和权限。运行生成的实验代码前请审阅命令、依赖和输出目录。

公开发布前请对照 [GitHub 文件清单](docs/github-files.txt) 检查提交内容。不要提交密钥、私人论文、数据库、向量索引、实验产物或虚拟环境。清单未包含本地 TTF 字体，缺少这些字体时浏览器会使用备用字体。
