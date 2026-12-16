@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [Rayfolio] 正在启动后台自愈守护服务并打开工作台...
".venv\Scripts\python.exe" app.py --bg
