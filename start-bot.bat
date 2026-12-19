@echo off
chcp 65001 >nul
title Локальный Twitch-бот
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\run-bot.ps1" %*
pause
