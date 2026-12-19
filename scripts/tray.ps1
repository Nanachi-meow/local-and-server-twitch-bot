# Бот в трее (его запускает start-bot.bat).
# Иконка у часов — бот работает, пока она там. Окно с логами можно закрыть: бот останется.
# Правый клик: открыть панель / показать логи / перезапустить / выключить. Двойной клик — панель.
# Обновление (update.bat) ставит флаг data\.restart-after-update и замок data\.update-lock,
# останавливает node — трей ждёт конец обновления и запускает бота заново сам.
param([switch]$NoBrowser, [switch]$NoConsole)
$ErrorActionPreference = 'Continue'
$botDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $botDir
$dataDir = Join-Path $botDir 'data'
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
$logFile = Join-Path $dataDir 'console.log'
$flag = Join-Path $dataDir '.restart-after-update'
$lock = Join-Path $dataDir '.update-lock'
$pidFile = Join-Path $dataDir '.tray.pid'

$port = 8080
try { $p = (Get-Content (Join-Path $botDir 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json).port; if ($p) { $port = [int]$p } } catch {}
$panelUrl = "http://localhost:$port"

function Show-Console {
  $title = 'Twitch-бот — логи (окно можно закрыть, бот останется в трее)'
  $cmd = "chcp 65001 > `$null; [Console]::OutputEncoding = [Text.Encoding]::UTF8; `$host.UI.RawUI.WindowTitle = '$title'; " +
    "Write-Host 'Бот работает в трее (иконка у часов). Это окно — только логи, его можно закрыть.' -ForegroundColor Cyan; " +
    "Get-Content -LiteralPath '$logFile' -Encoding UTF8 -Tail 300 -Wait"
  Start-Process powershell -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $cmd) | Out-Null
}

# второй запуск, когда трей уже есть: просто показать логи и панель
$mutex = New-Object System.Threading.Mutex($false, 'Local\TwitchBotTray_' + ($botDir.ToLower() -replace '[^a-z0-9]', '_'))
if (-not $mutex.WaitOne(0)) {
  Show-Console
  if (-not $NoBrowser) { Start-Process $panelUrl }
  exit 0
}
Set-Content -Path $pidFile -Value $PID -Encoding ASCII

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# лог: начинаем заново, только если разросся (> 5 МБ)
if ((Test-Path $logFile) -and (Get-Item $logFile).Length -gt 5MB) { Remove-Item $logFile -Force -ErrorAction SilentlyContinue }
if (-not (Test-Path $logFile)) { Set-Content -Path $logFile -Value '' -Encoding UTF8 }

$script:bot = $null
$script:wanted = 'run'   # run | restart | stop
$script:waitingUpdate = $false

function Write-Log([string]$text) {
  try { Add-Content -LiteralPath $logFile -Value $text -Encoding UTF8 } catch {}
}

function Start-Bot {
  Write-Log ("`r`n===== " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' запуск бота =====')
  # cmd /c — чтобы stdout/stderr node дописывались в лог (кодировка как есть, UTF-8)
  $script:bot = Start-Process cmd -ArgumentList @('/d', '/c', "node src\index.js >> `"$logFile`" 2>&1") `
    -WorkingDirectory $botDir -WindowStyle Hidden -PassThru
  $script:wanted = 'run'
}

function Stop-Bot {
  if (-not $script:bot -or $script:bot.HasExited) { return }
  # сначала по-хорошему: бот сохранит всё и выйдет сам
  try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/api/actions/shutdown" -TimeoutSec 5 -ContentType 'application/json' -Body '{}' | Out-Null } catch {}
  if (-not $script:bot.WaitForExit(15000)) {
    & taskkill /PID $script:bot.Id /T /F | Out-Null
  }
}

# иконка: фиолетовый кружок с «T» (без ярко-синего)
$bmp = New-Object System.Drawing.Bitmap 32, 32
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAliasGridFit'
$g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(145, 70, 255))), 1, 1, 30, 30)
$font = New-Object System.Drawing.Font('Segoe UI', 15, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = 'Center'; $sf.LineAlignment = 'Center'
$g.DrawString('T', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF(0, 0, 32, 32)), $sf)
$g.Dispose()
$icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon
$tray.Text = 'Twitch-бот: работает'
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miPanel = $menu.Items.Add('🌐 Открыть панель')
$miLogs = $menu.Items.Add('📜 Показать логи')
[void]$menu.Items.Add('-')
$miStart = $menu.Items.Add('▶ Запустить бота')
$miRestart = $menu.Items.Add('🔄 Перезапустить бота')
[void]$menu.Items.Add('-')
$miExit = $menu.Items.Add('⏹ Выключить бота')
$miStart.Visible = $false
$tray.ContextMenuStrip = $menu

$miPanel.add_Click({ Start-Process $panelUrl })
$tray.add_DoubleClick({ Start-Process $panelUrl })
$miLogs.add_Click({ Show-Console })
$miStart.add_Click({ Start-Bot; $miStart.Visible = $false; $tray.Text = 'Twitch-бот: работает' })
$miRestart.add_Click({ $script:wanted = 'restart'; $tray.Text = 'Twitch-бот: перезапуск…'; Stop-Bot })
$miExit.add_Click({
  $script:wanted = 'stop'
  $tray.Text = 'Twitch-бот: выключаюсь…'
  Stop-Bot
  $tray.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})

# раз в секунду: жив ли бот, не идёт ли обновление
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$timer.add_Tick({
  if (-not $script:bot -or -not $script:bot.HasExited) { return }
  if ($script:wanted -eq 'stop') { return }
  if (Test-Path $flag) {
    if (Test-Path $lock) {
      if (-not $script:waitingUpdate) { $script:waitingUpdate = $true; $tray.Text = 'Twitch-бот: жду обновление…' }
      return
    }
    Remove-Item $flag -Force -ErrorAction SilentlyContinue
    $script:waitingUpdate = $false
    Write-Log 'Обновление закончилось — перезапускаю бота 🔄'
    Start-Bot; $tray.Text = 'Twitch-бот: работает'
    $tray.ShowBalloonTip(4000, 'Twitch-бот', 'Обновился и перезапустился ✅', 'Info')
    return
  }
  if ($script:wanted -eq 'restart') { Start-Bot; $tray.Text = 'Twitch-бот: работает'; return }
  # упал или вышел сам — не перезапускаем вслепую, даём кнопку
  $code = $script:bot.ExitCode
  $script:bot = $null
  $miStart.Visible = $true
  $tray.Text = 'Twitch-бот: остановлен'
  $tray.ShowBalloonTip(6000, 'Twitch-бот остановился', "Код выхода $code. Логи — «📜 Показать логи», запуск — «▶ Запустить бота».", 'Warning')
})

Start-Bot
$timer.Start()
if (-not $NoConsole) { Show-Console }
if (-not $NoBrowser) { Start-Sleep -Seconds 2; Start-Process $panelUrl }

try {
  [System.Windows.Forms.Application]::Run()
} finally {
  $timer.Stop()
  $tray.Visible = $false
  $tray.Dispose()
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  $mutex.ReleaseMutex()
}
