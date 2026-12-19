# Запуск бота в окне консоли (его зовёт start-bot.bat).
# Скрипт целиком читается в память при старте — update.ps1 может спокойно
# перезаписать файлы бота, пока окно открыто.
# Если бота остановило обновление (флаг data\.restart-after-update), окно ждёт,
# пока обновление закончится (data\.update-lock), и запускает бота заново — в том же окне.
param([switch]$NoBrowser)
$botDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $botDir
$flag = Join-Path $botDir 'data\.restart-after-update'
$lock = Join-Path $botDir 'data\.update-lock'

Write-Host 'Запускаю бота... Панель откроется сама: http://localhost:8080'
Write-Host 'Остановить бота — закрой это окно (или Ctrl+C).'
if (-not $NoBrowser) {
  Start-Job -ScriptBlock { Start-Sleep 2; Start-Process 'http://localhost:8080' } | Out-Null
}

while ($true) {
  & node src\index.js
  if (-not (Test-Path $flag)) { break }
  Write-Host ''
  Write-Host 'Бота остановило обновление — жду, пока оно закончится…' -ForegroundColor Cyan
  $waited = 0
  while ((Test-Path $lock) -and $waited -lt 900) { Start-Sleep -Seconds 1; $waited++ }
  Remove-Item $flag -Force -ErrorAction SilentlyContinue
  Write-Host 'Перезапускаю бота после обновления 🔄' -ForegroundColor Green
}
