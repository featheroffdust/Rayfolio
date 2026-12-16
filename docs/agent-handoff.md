# 在 Rayfolio 交付实验方案

在项目根目录运行 `启动Rayfolio.bat`，打开工作台。新安装 CLI 后应重新启动后端，使它能读到更新后的 PATH。可在 PowerShell 分别用 `Get-Command codex`、`Get-Command wt.exe` 和 `Get-Command antigravity` 检查工具。

1. 打开一篇论文，在「技术方案」里生成实验设计。回到对话补充最终约束，例如固定种子与样本数量，等回答结束。
2. 在「收入文件夹」旁或「技术方案」底部点击「交付编码 Agent」。首次选目标后设置根目录，之后可用旁边的设置按钮更改。路径保存在当前浏览器。默认根目录为项目下的 `workspace_experiments`，每篇论文按文件名和论文 ID 前 12 位分目录。
3. 选择 Codex CLI 时，Rayfolio 将启动指令传给 Windows Terminal 中的 PowerShell。没有 Windows Terminal 时用 cmd 启动 PowerShell。首次登录、目录信任和命令审批由本地 CLI 处理。
4. 选择反重力时，Rayfolio 打开工程并覆盖系统剪贴板中的文本。在 Antigravity 对话框中粘贴并发送启动指令，无需复制方案正文。
5. 在右下角核对路径与启动状态。展开 Rayfolio 底部的「运行日志」或「结果图表」，查看 Agent 主动提交的内容。展开时每 3 秒刷新，可按交付批次回看。终端的完整输出仍保留在本地 Agent 中。

## MCP 双向联动

安装项目的 requirements-paper.txt 后重新交付一次。每次交付生成项目级的 `.codex/config.toml` 和 `.agents/mcp_config.json`，只更新名为 rayfolio 的服务，其他 MCP 服务保留。配置使用 Rayfolio 虚拟环境的绝对路径和本地标准输入输出，不需要开放额外端口。请勿将机器相关配置提交到共享仓库。若 Agent 提示信任或审批，先核对路径。

在 Codex 中用 `/mcp` 检查 rayfolio。若 Antigravity IDE 未读取工作区配置，在其 MCP 设置中从 `.agents/mcp_config.json` 合并 rayfolio 条目后刷新。切换工程或再次交付后请重连，已运行的 MCP 进程仍绑定原批次。

| 工具 | 用途 |
| --- | --- |
| `read_task()` | 读取本次交付的定稿快照 |
| `search_paper(query)` | 按原文字词查找最多 10 个带页码的片段 |
| `read_page(page)` | 读取指定页的 PDF 文本层，第一页为 1 |
| `log_progress(message)` | 回填执行进度、命令或失败信息 |
| `report_metrics(method, metrics)` | 回填方法名和实测数值字典 |
| `submit_chart(title, relative_path)` | 从工程内提交不超过 5 MiB、1600 万像素的 PNG |

方案快照、日志、指标和 PNG 保存在本地工作台数据库中。工具返回的论文片段会进入所选 Agent 的上下文。仅在允许向该 Agent 提供论文内容时启用。可以让 Agent 先读取方案和第 1 页，再用 log_progress 回报已核对的论文标题，验证两端连通。

## 数据和文件

交付会把当前论文的标题、选取的技术方案、实验讨论及相关引用文本发给后端已配置的模型。当前会话优先，缺少的方案可从同一论文的其他会话补齐。不要在讨论中放入密钥。

- `.rayfolio/TASK_SPEC.md` 包含目标、伪代码、合成数据、基线矩阵、输出文件和验证命令。重复交付会更新此文件。
- `AGENTS.md` 与 `.antigravity/rules.md` 包含技术栈和任务入口。现有规则中 Rayfolio 标记以外的内容会保留。
- 默认采用 Python 3.10+、venv、NumPy、pandas、Matplotlib 和 pytest，定稿明确指定的技术栈优先。

## 本地验证

在项目根目录运行以下离线测试。测试只向临时目录写入合成数据，模型、启动进程和剪贴板均由测试替身提供。

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_backend_handoff.py -q
npm --prefix frontend run lint
```

实际交付会调用配置的模型并请求启动目标工具。可用一篇测试论文核对两个入口，检查三个文件及终端工作目录。再次交付时，确认规则文件只包含一份 Rayfolio 配置。若找不到命令，规格书仍保存在提示路径。
