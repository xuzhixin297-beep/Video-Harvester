@echo off
setlocal
cd /d "%~dp0"
title Video Harvester

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [x] 没有找到 Node.js。
  echo     请先装 Node.js 22 或更高版本，装完关掉这个窗口重新双击：
  echo     https://npmmirror.com/mirrors/node/latest-v22.x/
  echo.
  pause
  exit /b 1
)

if not exist "web\dist\index.html" (
  echo [i] Web 面板还没构建，这次只用浏览器扩展抓视频。
  echo     想用面板：npm install ^&^& npm run build:web
  echo.
)

echo 正在启动 Video Harvester ...（首次运行会先下载 yt-dlp 与 ffmpeg，约 150 MB）
echo.
node service\cli.mjs %*

echo.
echo 服务已退出。按任意键关闭窗口。
pause >nul
