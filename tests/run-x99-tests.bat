@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-x99-tests.ps1" %*
exit /b %ERRORLEVEL%