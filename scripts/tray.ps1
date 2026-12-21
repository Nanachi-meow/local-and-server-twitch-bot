# Бот в трее (его запускает start-bot.bat).
# Иконка у часов — бот работает, пока она там. Окно с логами можно закрыть: бот останется.
# Правый клик: открыть панель / показать логи / перезапустить / выключить. Двойной клик — панель.
# Обновление (update.bat) ставит флаг data\.restart-after-update и замок data\.update-lock,
# останавливает node — трей ждёт конец обновления и запускает бота заново сам.
# Бот, запущенный НЕ из трея (node src\index.js, другой скрипт), поднимает трей сам
# с -Adopt <pid> (src\tray-hook.js) или пишет pid в data\.tray-adopt — трей берёт его под присмотр.
param([switch]$NoBrowser, [switch]$NoConsole, [int]$Adopt = 0)
$ErrorActionPreference = 'Continue'
$botDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $botDir
$dataDir = Join-Path $botDir 'data'
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
$logFile = Join-Path $dataDir 'console.log'
$flag = Join-Path $dataDir '.restart-after-update'
$lock = Join-Path $dataDir '.update-lock'
$pidFile = Join-Path $dataDir '.tray.pid'
$adoptFile = Join-Path $dataDir '.tray-adopt'
$env:BOT_TRAY = '1'   # node, запущенный отсюда, знает, что он уже в трее

$port = 8080
try { $p = (Get-Content (Join-Path $botDir 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json).port; if ($p) { $port = [int]$p } } catch {}
$panelUrl = "http://localhost:$port"

function Show-Console {
  $title = 'Twitch-бот — логи (окно можно закрыть, бот останется в трее)'
  $cmd = "chcp 65001 > `$null; [Console]::OutputEncoding = [Text.Encoding]::UTF8; `$host.UI.RawUI.WindowTitle = '$title'; " +
    "`$host.UI.RawUI.BackgroundColor = 'Black'; `$host.UI.RawUI.ForegroundColor = 'Gray'; Clear-Host; " +
    "Write-Host 'Бот работает в трее (иконка у часов). Это окно — только логи, его можно закрыть.' -ForegroundColor Magenta; " +
    "Get-Content -LiteralPath '$logFile' -Encoding UTF8 -Tail 300 -Wait"
  Start-Process powershell -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $cmd) | Out-Null
}

# второй запуск, когда трей уже есть: просто показать логи и панель
# имя считаем заранее: в New-Object T($false, 'a' + $b) запятая сильнее плюса — уходило 3 аргумента
$mutexName = 'Local\TwitchBotTray_' + ($botDir.ToLower() -replace '[^a-z0-9]', '_')
$mutex = [System.Threading.Mutex]::new($false, $mutexName)
if (-not $mutex.WaitOne(0)) {
  if ($Adopt -gt 0) { exit 0 }   # трей уже есть — он сам подхватит бота через .tray-adopt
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
$script:exitAt = $null    # когда бот неожиданно вышел (ждём: вдруг его перезапускают снаружи)

function Write-Log([string]$text) {
  try { Add-Content -LiteralPath $logFile -Value $text -Encoding UTF8 } catch {}
}

# взять под присмотр уже запущенный node (не наш)
function Adopt-Bot([int]$botPid) {
  try {
    $p = Get-Process -Id $botPid -ErrorAction Stop
    if ($p.ProcessName -ne 'node') { return $false }
    $script:bot = $p
    $script:wanted = 'run'
    $script:exitAt = $null
    Write-Log ("===== " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + " трей подхватил бота (pid $botPid) =====")
    return $true
  } catch { return $false }
}

function Start-Bot {
  Write-Log ("`r`n===== " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' запуск бота =====')
  # cmd /c — чтобы stdout/stderr node дописывались в лог (кодировка как есть, UTF-8)
  $script:bot = Start-Process cmd -ArgumentList @('/d', '/c', "node src\index.js >> `"$logFile`" 2>&1") `
    -WorkingDirectory $botDir -WindowStyle Hidden -PassThru
  $script:wanted = 'run'
  $script:exitAt = $null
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
  # бот перезапущен снаружи (другой скрипт/вручную) — подхватываем новый процесс
  if (Test-Path $adoptFile) {
    $ap = 0
    try { $ap = [int](Get-Content -LiteralPath $adoptFile -Raw).Trim() } catch {}
    $mine = $script:bot -and -not $script:bot.HasExited
    if (-not $mine -and $ap -gt 0 -and $script:wanted -ne 'stop' -and (Adopt-Bot $ap)) {
      $miStart.Visible = $false
      $tray.Text = 'Twitch-бот: работает'
    }
    Remove-Item $adoptFile -Force -ErrorAction SilentlyContinue
  }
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
  # вышел сам — сначала 8 сек ждём: вдруг его перезапускает другой скрипт (тогда подхватим)
  if (-not $script:exitAt) { $script:exitAt = Get-Date; return }
  if (((Get-Date) - $script:exitAt).TotalSeconds -lt 8) { return }
  $script:exitAt = $null
  # упал или вышел сам — не перезапускаем вслепую, даём кнопку
  $code = '?'
  try { $code = $script:bot.ExitCode } catch {}
  $script:bot = $null
  $miStart.Visible = $true
  $tray.Text = 'Twitch-бот: остановлен'
  $tray.ShowBalloonTip(6000, 'Twitch-бот остановился', "Код выхода $code. Логи — «📜 Показать логи», запуск — «▶ Запустить бота».", 'Warning')
})

if ($Adopt -gt 0 -and (Adopt-Bot $Adopt)) {
  Remove-Item $adoptFile -Force -ErrorAction SilentlyContinue
} else {
  Start-Bot
}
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
