@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-ui-tests.ps1" %*
exit /b %ERRORLEVEL%