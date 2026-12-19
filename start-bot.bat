@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Бот садится в трей (иконка у часов) и открывает окно с логами — его можно закрыть.
rem Выключить: правый клик по иконке → «Выключить бота».
start "" powershell -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\tray.ps1" %*
