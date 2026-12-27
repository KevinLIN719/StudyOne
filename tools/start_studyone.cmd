@echo off
chcp 65001 >nul
setlocal EnableExtensions

for %%I in ("%~dp0..") do set "ROOT=%%~fI"
cd /d "%ROOT%"

set "PORT=%PAPERPRISM_PORT%"
if "%PORT%"=="" set "PORT=8765"
set "URL=http://127.0.0.1:%PORT%"
set "HEALTH=%URL%/api/health"

title StudyOne (%URL%)

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri '%HEALTH%' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 (
    echo StudyOne 已在运行，正在打开浏览器: %URL%
    start "" "%URL%"
    exit /b 0
)

set "PY_EXE="
if exist "%ROOT%\.venv\Scripts\python.exe" (
    set "PY_EXE=%ROOT%\.venv\Scripts\python.exe"
) else (
    for /f "delims=" %%I in ('where python 2^>nul') do (
        if not defined PY_EXE set "PY_EXE=%%I"
    )
)
if not defined PY_EXE if exist "%USERPROFILE%\miniconda3\python.exe" (
    set "PY_EXE=%USERPROFILE%\miniconda3\python.exe"
)
if not defined PY_EXE (
    echo [错误] 未找到可用的 Python 环境。请确认已安装 Python 并加入 PATH。
    pause
    exit /b 1
)

echo 正在启动 StudyOne 服务 (%URL%) ...
echo 使用 Python: %PY_EXE%
echo 提示: 保持此窗口开启以维持服务运行；关闭窗口或按 Ctrl+C 即可停止服务。
echo.

start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 400; try { $r = Invoke-WebRequest -UseBasicParsing -Uri '%HEALTH%' -TimeoutSec 1; if ($r.StatusCode -eq 200) { Start-Process '%URL%'; break } } catch {} }"

"%PY_EXE%" "%ROOT%\server.py"
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [提示] StudyOne 服务已退出，退出码: %EXIT_CODE%
    pause
)
exit /b %EXIT_CODE%
