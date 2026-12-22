# Обновление бота с GitHub (для установок из zip; git-клоны обновляются через git pull)
# Запуск: update.bat (или powershell -ExecutionPolicy Bypass -File update.ps1)
# Параметры: -Force — обновиться, даже если версии совпадают
param(
  [string]$Repo = 'Nanachi-meow/local-and-server-twitch-bot',
  [string]$Branch = 'main',
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$botDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# ---------- какая версия у нас и на GitHub ----------
$localVersion = '?'
try {
  $localVersion = (Get-Content (Join-Path $botDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
} catch {}
$remoteVersion = $null
try {
  $remoteVersion = (Invoke-RestMethod "https://raw.githubusercontent.com/$Repo/$Branch/package.json" -TimeoutSec 15).version
} catch {
  Write-Host "Не удалось узнать версию с GitHub ($($_.Exception.Message)) — попробую всё равно." -ForegroundColor Yellow
}
Write-Host "У тебя: v$localVersion | на GitHub: v$(if ($remoteVersion) { $remoteVersion } else { '?' })"
if (-not $Force -and $remoteVersion -and $remoteVersion -eq $localVersion) {
  Write-Host 'Обновлений нет — у тебя уже свежая версия ✅' -ForegroundColor Green
  exit 0
}

# ---------- чистка устаревших файлов ----------
# Никогда не трогаем личное: сессии, токены, настройки, медиа, свои модули, плеер.
$protectedDirs = @('data', 'overlay-media', 'modules', 'player', 'node_modules', '.git')
$protectedFiles = @('config.json')

function Test-Protected([string]$rel) {
  $top = ($rel -split '[\\/]')[0]
  return ($protectedDirs -contains $top) -or ($protectedFiles -contains $rel)
}

# Удаляет хлам по манифесту update-removed.txt (если путь существует).
function Remove-StaleByList([string]$listPath, [string]$root) {
  if (-not (Test-Path $listPath)) { return }
  Get-Content $listPath -Encoding UTF8 | ForEach-Object {
    $rel = $_.Trim()
    if (-not $rel -or $rel.StartsWith('#')) { return }
    if (Test-Protected $rel) { return }
    $target = Join-Path $root $rel
    if (Test-Path $target) {
      Remove-Item $target -Recurse -Force -ErrorAction SilentlyContinue
      Write-Host "  Удалил устаревшее: $rel" -ForegroundColor DarkGray
    }
  }
}

# ---------- останавливаем бота, если он запущен из этой папки ----------
# $windowed — бот под треем start-bot.bat: трей сам дождётся конца обновления и
# перезапустит бота (флаг + замок в data\). Иначе — запустим start-bot.bat заново.
$running = @()
$windowed = @()
try {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
    $cl = $_.CommandLine
    if (-not $cl) { return }
    if ($cl.ToLower().Contains($botDir.ToLower())) { $running += $_; return }
    if ($cl -like '*src\index.js*') {
      $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ParentProcessId)" -ErrorAction SilentlyContinue
      if ($parent -and $parent.CommandLine -and $parent.CommandLine.ToLower().Contains($botDir.ToLower())) {
        $running += $_
      }
    }
  }
} catch {}
# бот, запущенный прошлыми версиями update.ps1 «скрыто» (node src\index.js без пути и без
# живого родителя), по командной строке не узнать — ищем node, который слушает порт панели
try {
  $port = 8080
  try { $cfgPort = (Get-Content (Join-Path $botDir 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json).port; if ($cfgPort) { $port = [int]$cfgPort } } catch {}
  Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | ForEach-Object {
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" -ErrorAction SilentlyContinue
    if ($owner -and $owner.Name -eq 'node.exe' -and $owner.CommandLine -like '*src\index.js*' -and -not ($running | Where-Object { $_.ProcessId -eq $owner.ProcessId })) {
      $running += $owner
    }
  }
} catch {}

$dataDir = Join-Path $botDir 'data'
# трей жив? (pid в data\.tray.pid, и это действительно наш tray.ps1)
try {
  $trayPid = [int](Get-Content (Join-Path $dataDir '.tray.pid') -ErrorAction Stop | Select-Object -First 1)
  $trayProc = Get-CimInstance Win32_Process -Filter "ProcessId=$trayPid" -ErrorAction SilentlyContinue
  if ($trayProc -and $trayProc.CommandLine -like '*tray.ps1*' -and $running) { $windowed = $running }
} catch {}
$restartFlag = Join-Path $dataDir '.restart-after-update'
$updateLock = Join-Path $dataDir '.update-lock'
if ($windowed) {
  New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
  Set-Content -Path $updateLock -Value 'updating' -Encoding UTF8
  Set-Content -Path $restartFlag -Value 'restart' -Encoding UTF8
}
# что бы ни случилось дальше — замок снимаем, иначе окно бота будет ждать
trap { if ($updateLock) { Remove-Item $updateLock -Force -ErrorAction SilentlyContinue }; break }

function Restart-Bot {
  if ($windowed) {
    Remove-Item $updateLock -Force -ErrorAction SilentlyContinue
    Write-Host 'Бот перезапустится сам (иконка в трее). Панель: http://localhost:8080' -ForegroundColor Cyan
  } elseif ($running) {
    Start-Process -FilePath (Join-Path $botDir 'start-bot.bat') -ArgumentList '-NoBrowser' -WorkingDirectory $botDir
    Write-Host 'Бот запущен обратно (иконка в трее). Панель: http://localhost:8080' -ForegroundColor Cyan
  }
}

if ($running) {
  Write-Host 'Останавливаю бота на время обновления…'
  $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}

# ---------- обновление ----------
if (Test-Path (Join-Path $botDir '.git')) {
  # это git-клон — обновляемся напрямую
  Write-Host 'Это git-клон: делаю git pull…'
  git -C $botDir pull --ff-only
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'git pull не прошёл — скачаю zip поверх (данные не тронутся).' -ForegroundColor Yellow
  } else {
    Remove-StaleByList (Join-Path $botDir 'update-removed.txt') $botDir
    Write-Host 'Готово ✅ (данные в data/ и config.json не затронуты — они под gitignore)' -ForegroundColor Green
    Restart-Bot
    exit 0
  }
}

# zip-путь: качаем ветку и накладываем поверх (свои файлы не в архиве — уцелеют)
$tmp = Join-Path $env:TEMP ("twitch-bot-update-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp | Out-Null
$zip = Join-Path $tmp 'bot.zip'
$url = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
Write-Host "Скачиваю $url …"
Invoke-WebRequest -Uri $url -OutFile $zip -TimeoutSec 120
Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp 'unpacked') -Force
$inner = Get-ChildItem (Join-Path $tmp 'unpacked') -Directory | Select-Object -First 1
if (-not $inner) { throw 'В архиве не нашёл папку с ботом' }

# ---------- встроенные модули, которые юзер правил сам: не затираем ----------
# data\builtin-modules.json — хэши модулей из прошлой поставки. Файл в modules\ отличается
# и от прошлой поставки, и от новой → его правили руками: оставляем как есть, а новую
# версию кладём в modules\_новые\ (бот грузит только .js прямо в modules\, подпапки — нет).
# Записи ещё нет (первое обновление с этой проверкой): у git-клона спрашиваем git,
# иначе правку не угадать — сохраняем копию в modules\_копии\ и ставим новую версию.
$modHashFile = Join-Path $dataDir 'builtin-modules.json'
$oldHashes = @{}
try {
  $j = Get-Content $modHashFile -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json
  $j.PSObject.Properties | ForEach-Object { $oldHashes[$_.Name] = [string]$_.Value }
} catch {}
$isGit = Test-Path (Join-Path $botDir '.git')
$newHashes = [ordered]@{}
$keptEdited = @()
$backedUp = @()
$newModDir = Join-Path $inner.FullName 'modules'
if (Test-Path $newModDir) {
  foreach ($f in @(Get-ChildItem $newModDir -File -Filter '*.js')) {
    $name = $f.Name
    $newHash = (Get-FileHash $f.FullName -Algorithm SHA256).Hash
    $newHashes[$name] = $newHash
    $local = Join-Path (Join-Path $botDir 'modules') $name
    if (-not (Test-Path $local)) { continue }
    $localHash = (Get-FileHash $local -Algorithm SHA256).Hash
    if ($localHash -eq $newHash) { continue }
    $edited = $null
    if ($oldHashes.ContainsKey($name)) {
      $edited = ($localHash -ne $oldHashes[$name])
    } elseif ($isGit) {
      try {
        git -C $botDir diff --quiet HEAD -- "modules/$name" 2>$null
        if ($LASTEXITCODE -eq 1) { $edited = $true } elseif ($LASTEXITCODE -eq 0) { $edited = $false }
      } catch {}
    }
    if ($edited -eq $true) {
      $dst = Join-Path (Join-Path $botDir 'modules') '_новые'
      New-Item -ItemType Directory -Path $dst -Force | Out-Null
      Copy-Item $f.FullName (Join-Path $dst $name) -Force
      Remove-Item $f.FullName -Force   # убираем из поставки — Copy-Item ниже его не затрёт
      $keptEdited += $name
    } elseif ($edited -eq $null) {
      $dst = Join-Path (Join-Path $botDir 'modules') '_копии'
      New-Item -ItemType Directory -Path $dst -Force | Out-Null
      Copy-Item $local (Join-Path $dst $name) -Force
      $backedUp += $name
    }
  }
}

Write-Host 'Накладываю файлы поверх текущей установки…'
Copy-Item -Path (Join-Path $inner.FullName '*') -Destination $botDir -Recurse -Force

# запоминаем хэши этой поставки — по ним следующее обновление узнает ручные правки
if ($newHashes.Count) {
  try {
    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
    ($newHashes | ConvertTo-Json) | Set-Content -Path $modHashFile -Encoding UTF8
  } catch {}
}
if ($keptEdited) {
  Write-Host "Твои правки встроенных модулей не тронуты: $($keptEdited -join ', '). Новые версии лежат в modules\_новые\" -ForegroundColor Yellow
}
if ($backedUp) {
  Write-Host "Встроенные модули обновлены, прежние копии на всякий случай в modules\_копии\: $($backedUp -join ', ')" -ForegroundColor DarkGray
}

# ---------- чистка лишнего (которого больше нет в поставке) ----------
Remove-StaleByList (Join-Path $inner.FullName 'update-removed.txt') $botDir

# src/ — код бота: если файл там не из новой поставки (переименован/выпилен) — удаляем.
# Свои файлы юзера там быть не должны: модули — modules/, данные — data/.
$newSrcFiles = Get-ChildItem (Join-Path $inner.FullName 'src') -Recurse -File -ErrorAction SilentlyContinue |
  ForEach-Object { $_.FullName.Substring($inner.FullName.Length + 1) }
$srcDir = Join-Path $botDir 'src'
if ((Test-Path $srcDir) -and $newSrcFiles) {
  Get-ChildItem $srcDir -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($botDir.Length + 1)
    if ($newSrcFiles -notcontains $rel) {
      Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue
      Write-Host "  Удалил устаревшее: $rel" -ForegroundColor DarkGray
    }
  }
  Get-ChildItem $srcDir -Recurse -Directory | Sort-Object { $_.FullName.Length } -Descending |
    Where-Object { -not (Get-ChildItem $_.FullName -Recurse -File) } |
    Remove-Item -Force -ErrorAction SilentlyContinue
}

Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

$newVersion = '?'
try { $newVersion = (Get-Content (Join-Path $botDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
Write-Host "Обновлено: v$localVersion → v$newVersion ✅" -ForegroundColor Green
Write-Host 'Твои данные целы: config.json, data/ (токены, настройки, баллы, цитаты), overlay-media/ — не тронуты.'

if ($running) {
  Restart-Bot
} else {
  Write-Host 'Бот не был запущен — запусти его как обычно (start-bot.bat или node src\index.js).' -ForegroundColor Cyan
}
