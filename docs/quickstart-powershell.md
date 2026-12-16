# Rayfolio V0.1 启动与测试指南（Windows PowerShell）

## 1. 环境前置说明
- Python 虚拟环境：`C:\path\to\Rayfolio\.venv`（Python 3.10+）
- 模型配置：根目录 `.env`（不提交至 Git），使用 DeepSeek API（`deepseek-flash`）与本机已缓存的 `BAAI/bge-m3`（位于 `~/.cache/huggingface/hub/models--BAAI--bge-m3`，离线直接复用）。
- Node.js 环境：Node.js 20+（已安装于 `miniconda3`）。

---

## 2. 一键启动工作台（推荐）

在 Windows PowerShell 中执行：

```powershell
Set-Location C:\path\to\Rayfolio
powershell -ExecutionPolicy Bypass -File .\start-workbench.ps1
```

启动后在浏览器访问：http://127.0.0.1:5173/

---

## 3. 双终端手动启动（开发调试）

> 注意：若此前有旧版未带 `--reload` 的 `uvicorn` 终端窗口仍在运行，请先关闭旧窗口；当前默认后端端口已设为 `127.0.0.1:8008` 并启用 `--reload`。

**终端 1 — 启动 FastAPI 后端：**

```powershell
Set-Location C:\path\to\Rayfolio
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8008 --reload
```

**终端 2 — 启动 React + Vite 前端：**

```powershell
$env:Path = "$env:USERPROFILE\miniconda3;$env:USERPROFILE\miniconda3\Library\bin;$env:USERPROFILE\miniconda3\Scripts;" + $env:Path
Set-Location C:\path\to\Rayfolio\frontend
npm run dev
```

访问地址：http://127.0.0.1:5173/

---

## 4. Notability 风格论文精读快捷键速查

在中间 PDF 阅读区（非输入框焦点时）：

| 快捷键 | 工具 / 动作 | 用法说明 |
| :--- | :--- | :--- |
| `V` / `Esc` | 选择文本模式 | 划选原文弹出双排菜单（5 色荧光圆点、下划线、AI 解释、带入提问、添加批注）；点击已高亮句子可一键换色、转下划线或删除 |
| `H` | 文本荧光笔 | 划选文字松开鼠标**立即按当前颜色高亮** |
| `U` | 文本下划线 | 划选文字松开鼠标**立即按当前颜色画下划线** |
| `S` | 文本删除线 | 划选文字松开鼠标立即添加删除线 |
| `M` | 自由荧光涂抹 | 在架构图、公式或表格上自由涂抹荧光带（**按住 `Shift` 自动拉成水平/直线**） |
| `P` | 手写钢笔 | 二次贝塞尔平滑手写圈画（支持 3 档粗细 + 深墨黑，**按住 `Shift` 画直线**） |
| `N` | 页内便签 | 点击页面任意位置贴上可折叠学术便签 |
| `E` | 整笔橡皮擦 | 划过任意手写笔迹、荧光涂抹、高亮或下划线**触碰即整笔擦除** |
| `Ctrl + Z` / `Ctrl + Y` | 撤销 / 重做 | 撤销或重做最近的标注与擦除操作 |

---

## 5. 运行测试与原有入口回归验证

### 5.1 后端单元测试与既有模块回归测试
```powershell
Set-Location C:\path\to\Rayfolio
.\.venv\Scripts\python.exe -m pytest tests/test_backend_annotations.py tests/test_backend_rag_chat.py tests/test_backend_papers.py tests/test_tools.py tests/test_session.py tests/test_litellm.py -q
```

### 5.2 前端 TypeScript 类型检查与生产构建
```powershell
$env:Path = "$env:USERPROFILE\miniconda3;$env:USERPROFILE\miniconda3\Library\bin;$env:USERPROFILE\miniconda3\Scripts;" + $env:Path
Set-Location C:\path\to\Rayfolio\frontend
npm run build
```

### 5.3 原有 Streamlit 入口兼容性启动（保留未破坏）
```powershell
Set-Location C:\path\to\Rayfolio
.\.venv\Scripts\streamlit.exe run app.py
```
