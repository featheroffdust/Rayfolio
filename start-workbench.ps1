# Rayfolio V0.1 Windows PowerShell 一键启动脚本
# 默认仅在本地启动 FastAPI (127.0.0.1:8008) 与 Vite 前端工作台 (http://127.0.0.1:5173)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

$VenvPython = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
    Write-Error "未找到虚拟环境 $VenvPython，请先创建并安装 .venv 依赖。"
    exit 1
}

# 自动补充 miniconda3 Node.js 路径（若当前会话尚未加载）
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    $CondaRoot = Join-Path $env:USERPROFILE "miniconda3"
    if (Test-Path (Join-Path $CondaRoot "node.exe")) {
        $env:Path = "$CondaRoot;$CondaRoot\Library\bin;$CondaRoot\Scripts;" + $env:Path
    }
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Error "未检测到 Node.js / npm，请先安装 Node.js LTS。"
    exit 1
}

Write-Host "[1/2] 正在启动 Rayfolio FastAPI 后端 (http://127.0.0.1:8008) ..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "Set-Location '$ProjectRoot'; & '$VenvPython' -m uvicorn backend.main:app --host 127.0.0.1 --port 8008 --reload"
)

Write-Host "[2/2] 正在启动 Rayfolio React 前端工作台 (http://127.0.0.1:5173) ..." -ForegroundColor Cyan
$FrontendDir = Join-Path $ProjectRoot "frontend"
$NodePathExport = $env:Path
Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "`$env:Path = '$NodePathExport'; Set-Location '$FrontendDir'; npm run dev"
)

Write-Host ""
Write-Host "Rayfolio V0.1 已启动，请在浏览器访问: http://127.0.0.1:5173/" -ForegroundColor Green
