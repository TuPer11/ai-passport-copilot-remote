@echo off
setlocal DisableDelayedExpansion
rem This entry point is used both by Task Scheduler and for manual starts.
set "PASSPORT_DEVICE=%~1"
set "PASSPORT_NODE=%~2"
set "PASSPORT_PORT=%~3"
set "PASSPORT_PYTHON=%~4"
if not defined PASSPORT_DEVICE set /p "PASSPORT_DEVICE=AI Passport IPv4 address: "
if not defined PASSPORT_DEVICE exit /b 2
set PASSPORT_DEVICE | "%SystemRoot%\System32\findstr.exe" /r /x "PASSPORT_DEVICE=[0-9][0-9.]*" >nul
if errorlevel 1 (
    echo Enter a valid IPv4 address.
    exit /b 2
)
if not defined PASSPORT_NODE set "PASSPORT_NODE=node.exe"
if not defined PASSPORT_PORT set "PASSPORT_PORT=27183"

if defined PASSPORT_PYTHON (
    "%PASSPORT_NODE%" "%~dp0passport-bridge.cjs" --device-ip "%PASSPORT_DEVICE%" --devtools-port "%PASSPORT_PORT%" --log-file "%LOCALAPPDATA%\AI-Passport\bridge.log" --python "%PASSPORT_PYTHON%"
) else (
    "%PASSPORT_NODE%" "%~dp0passport-bridge.cjs" --device-ip "%PASSPORT_DEVICE%" --devtools-port "%PASSPORT_PORT%" --log-file "%LOCALAPPDATA%\AI-Passport\bridge.log"
)
exit /b %errorlevel%
