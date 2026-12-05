// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// Язык: JavaScript (Node 22, ESM). Файл: src/bot/vod.js — модуль автосохранения «Twitch VOD → YouTube».
// Следит за записями указанного Twitch-канала, скачивает новые (yt-dlp + ffmpeg, внешние, в tools\),
// заливает на YouTube Data API v3 (resumable upload). Из коробки ВЫКЛЮЧЕН: пока settings.vod.enabled
// не включён вручную из панели, планировщик не взводится и ни одного сетевого запроса не выполняется.
// Состояние переживает рестарты: журнал data/vod-journal.json, архив скачанных ID data/vod-archive.txt,
// OAuth-токены YouTube data/vod-yt-tokens.json (секреты — только в data/, в git не попадают).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pipeline, Transform, Readable } from 'node:stream';
import { DATA_DIR, ROOT, loadJson, saveJson } from '../store.js';

// ключевые значения вынесены в константы/функции для самотеста (scripts/selftest.js, без сети)
export const YT_SCOPE = 'https://www.googleapis.com/auth/youtube.upload'; // покрывает videos.insert И thumbnails.set (по доке Google)
export const DAILY_UPLOAD_LIMIT = 6;        // заливок в сутки: поверх квоты (10 000 ед. ÷ 1600 за videos.insert)
export const TOO_LONG_SEC = 12 * 3600;      // длиннее — YouTube не заливаем (лимит самого YouTube — 12ч)
export const JOURNAL_MAX = 50;             // журнал-кольцо: храним последние 50 записей
export const MIN_FREE_BYTES = 5 * 1024 ** 3; // перед скачиванием нужно ≥5 ГБ свободного места

/** Таймаут скачивания VOD (yt-dlp): стримы длинные, но 4 часа на один файл —
 *  разумный потолок; дольше — процесс завис, а не качает (№8). */
export const DOWNLOAD_TIMEOUT_MS = 4 * 3600 * 1000;

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_INIT_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const THUMBNAIL_SET_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true';

// официальные источники бинарников (проверены HEAD-запросами):
// yt-dlp — единственный .exe из github releases; ffmpeg — zip-сборка BtbN (gyan.dev теперь отдаёт
// только .7z, а распаковывать .7z без сторонних утилит нельзя — берём zip с GitHub)
const YT_DLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const FFMPEG_ZIP_URL = 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';

const VOD_JOURNAL_FILE = path.join(DATA_DIR, 'vod-journal.json');
const VOD_ARCHIVE_FILE = path.join(DATA_DIR, 'vod-archive.txt');
const VOD_TOKENS_FILE = path.join(DATA_DIR, 'vod-yt-tokens.json');
const TOOLS_DIR = path.join(ROOT, 'tools');

// ---------------- санитайзеры и гейты (чистые функции — тестируются без сети) ----------------

/** Приватность заливки: unlisted (дефолт) | private | public. Мусор → unlisted. */
export function sanitizePrivacy(v) {
  return ['unlisted', 'private', 'public'].includes(v) ? v : 'unlisted';
}

/** Интервал проверки в часах: мусор/0 → дефолт 6, зажимается в 1…168. */
export function sanitizeIntervalHours(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(168, n)) : 6;
}

/** Лимит часов видео в сутки: мусор → дефолт 6, зажимается в 1…24. */
export function sanitizeDailyHoursLimit(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(24, n)) : 6;
}

/** Логин Twitch-канала: нижний регистр, без @; мусор → пусто (прогон молча пропускается). */
export function sanitizeChannel(v) {
  const s = String(v ?? '').trim().toLowerCase().replace(/^@/, '');
  return /^[a-z0-9_]{2,50}$/.test(s) ? s : '';
}

/** Ключ суток по UTC (YYYY-MM-DD) — дневные лимиты считаем в UTC, как и квоту YouTube. */
export function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function isUploadOk(e) {
  return e?.type === 'ok' && e?.kind === 'upload' && Number.isFinite(Number(e.at));
}

/** Сколько успешных заливок было за текущие сутки UTC (по журналу). */
export function uploadsToday(journal = [], now = Date.now()) {
  const today = dayKey(now);
  return (Array.isArray(journal) ? journal : []).filter((e) => isUploadOk(e) && dayKey(e.at) === today).length;
}

/** Сколько секунд видео уже залито за текущие сутки UTC (по журналу). */
export function secondsUploadedToday(journal = [], now = Date.now()) {
  const today = dayKey(now);
  return (Array.isArray(journal) ? journal : []).reduce((sum, e) => {
    if (isUploadOk(e) && dayKey(e.at) === today) sum += Math.max(0, Number(e.durationSec) || 0);
    return sum;
  }, 0);
}

/**
 * Гейты ПЕРЕД заливкой. Порядок: (1) 6 заливок за сегодня — квота YouTube API,
 * (2) длина >12ч — «слишком длинное для YouTube», квоту не тратим вовсе,
 * (3) суммарные часы за сегодня — мягкий предохранитель поверх квоты.
 */
export function checkUploadGates({ journal = [], now = Date.now(), durationSec = 0, dailyLimit = DAILY_UPLOAD_LIMIT, dailyHoursLimit = 6 } = {}) {
  const done = uploadsToday(journal, now);
  if (done >= dailyLimit) {
    return { ok: false, reason: 'daily-count', message: `уже ${done} заливок за сегодня при лимите ${dailyLimit} (дневная квота YouTube API)` };
  }
  const secs = Math.max(0, Number(durationSec) || 0);
  if (secs > TOO_LONG_SEC) {
    return { ok: false, reason: 'too-long', message: 'слишком длинное для YouTube (>12ч) — квоту не трачу' };
  }
  const doneSec = secondsUploadedToday(journal, now);
  if ((doneSec + secs) / 3600 > Math.max(1, Number(dailyHoursLimit) || 6)) {
    return { ok: false, reason: 'daily-hours', message: `сегодня уже залито ${(doneSec / 3600).toFixed(1)}ч — с этим видео вылезем за лимит ${Math.max(1, Number(dailyHoursLimit) || 6)}ч в сутки` };
  }
  return { ok: true, remaining: dailyLimit - done };
}

/** Оценка размера VOD по длине ≈ 0.5 МБ на секунду записи (Twitch ~4000-6000 кбит/с). */
export function estimateBytes(durationSec) {
  const s = Math.max(0, Number(durationSec) || 0);
  return Math.round(s * 0.5 * 1024 * 1024);
}

/** Журнал-кольцо: добавляем запись в конец, держим последние JOURNAL_MAX (старые отваливаются). */
export function pushJournalEntry(list = [], entry = {}) {
  return [...(Array.isArray(list) ? list : []), entry].slice(-JOURNAL_MAX);
}

// ---------------- вспомогательные: процессы, сеть, файлы ----------------

/**
 * Убить дерево процессов: на Windows child.kill() не трогает ПОТОМКОВ, а yt-dlp
 * держит живого ffmpeg — без taskkill /T он остаётся сиротой и ест трафик/диск (№8).
 * У ядра прокси (index.js, 'exit'-хук) потомков нет — там достаточно proc.kill().
 */
export function killTree(child) {
  if (!child || typeof child.kill !== 'function') return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
  } catch { /* самый kill не должен ронять остановку модуля */ }
}

/** Запуск внешнего бинарника аргументами (никаких eval-строк): {code, stdout, stderr}.
 *  registry (Set) — реестр живых процессов модуля: добавляется на spawn,
 *  чистится на завершении; stop() проводит по нему killTree (№8). */
function runFile(cmd, args, { timeoutMs = 0, registry = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    if (registry) registry.add(child);
    let out = '';
    let err = '';
    let timer = null;
    const cap = (s, chunk) => (s.length < 200_000 ? s + chunk.toString('utf8') : s);
    const forget = () => { if (registry) registry.delete(child); };
    child.stdout.on('data', (c) => { out = cap(out, c); });
    child.stderr.on('data', (c) => { err = cap(err, c); });
    child.on('error', (e) => { clearTimeout(timer); forget(); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); forget(); resolve({ code: code ?? -1, stdout: out, stderr: err }); });
    if (timeoutMs > 0) timer = setTimeout(() => { try { killTree(child); } catch {} }, timeoutMs);
  });
}

/** Повтор попытки с экспоненциальной паузой (2с/4с/…); permanent-ошибки не ретраятся. */
async function withRetry(fn, tries = 3, onRetry = null) {
  let last;
  for (let i = 0; i < Math.max(1, tries); i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (e?.permanent || i >= tries - 1) break;
      onRetry?.(i + 1, e);
      await new Promise((r) => setTimeout(r, 2000 * 2 ** i));
    }
  }
  throw last;
}

/** Скачивание файла потоком с периодическим прогрессом (проценты, каждые ~10%). */
async function downloadToFile(url, dest, onProgress = null) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const tmp = `${dest}.download`;
  let done = 0;
  let lastPct = -1;
  const counter = new Transform({
    transform(chunk, enc, cb) {
      done += chunk.length;
      if (total && onProgress) {
        const pct = Math.floor((done / total) * 100);
        if (pct - lastPct >= 10) { lastPct = pct; onProgress(pct); }
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
}

/** Поиск файла по имени вглубь (для ffmpeg.exe внутри распакованной папки). */
function findFileDeep(dir, name, depth = 4) {
  let found = null;
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && ent.name.toLowerCase() === name) return full;
      if (ent.isDirectory() && depth > 0) {
        found = findFileDeep(full, name, depth - 1);
        if (found) return found;
      }
    }
  } catch {}
  return found;
}

/** Распаковка zip без сторонних утилит: PowerShell Expand-Archive (пути — через env, без склейки строк). */
function extractZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Expand-Archive -LiteralPath $env:VOD_ZIP -DestinationPath $env:VOD_TOOLS -Force'], {
      windowsHide: true,
      env: { ...process.env, VOD_ZIP: zipPath, VOD_TOOLS: destDir },
    });
    let err = '';
    child.stderr.on('data', (c) => { err += c.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Expand-Archive: код ${code} ${err.slice(0, 200)}`))));
  });
}

/** Разбор ошибки Google API: {msg, reason}. */
async function googleError(res, fallback) {
  let msg = `${fallback} (HTTP ${res.status})`;
  let reason = null;
  try {
    const j = await res.json();
    reason = j?.error?.errors?.[0]?.reason ?? j?.error?.details?.[0]?.reason ?? null;
    if (j?.error?.message) msg = j.error.message;
    if (j?.error_description) msg = j.error_description;
  } catch {}
  return { msg, reason };
}

// ---------------- сам модуль ----------------

export class VodAutoSave {
  constructor({ logs, settings, files = {}, toolsDir = TOOLS_DIR } = {}) {
    this.logs = logs;          // системный лог панели
    this.settings = settings;  // живой объект настроек (секция settings.vod)
    this.journalFile = files.journalFile ?? VOD_JOURNAL_FILE;
    this.archiveFile = files.archiveFile ?? VOD_ARCHIVE_FILE;
    this.tokensFile = files.tokensFile ?? VOD_TOKENS_FILE;
    this.toolsDir = toolsDir;
    this._timer = null;
    this._intervalMs = null;
    this._running = false;
    this._stopFlag = false;
    this._downloading = null;
    this._pendingState = null;
    this._warnedTooLong = new Set();
    this._children = new Set(); // живые процессы yt-dlp/ffmpeg — гасятся в stop() (№8)
    this.nextCheckAt = null;
    /** @type {{accessToken, refreshToken, expiresAt, channelTitle}|null} */
    this.tokens = null;
    this.status = 'none'; // none | ok | error
    this.lastError = null;
  }

  get cfg() {
    if (this.settings && !this.settings.vod) this.settings.vod = {};
    return this.settings?.vod ?? {};
  }

  /** Включён ли модуль (главное правило: из коробки — нет). */
  enabled() {
    return this.settings?.vod?.enabled === true;
  }

  /** Старт без сети: журнал, токены, тихая проверка бинарников (без загрузки). */
  load() {
    this.tokens = loadJson(this.tokensFile, null);
    if (this.tokens) this.status = 'ok';
    this.selfCheckBinaries();
    return this;
  }

  // ---------- журнал ----------

  journal() {
    // кэш по mtime файла: /api/state спрашивает раз в 2с, а полный readFileSync+parse
    // нужен только когда журнал реально менялся (запись лога меняет mtime) (№10)
    let mtime = -1;
    try { mtime = fs.statSync(this.journalFile).mtimeMs; } catch { mtime = -1; }
    if (this._journalCache && this._journalCache.mtime === mtime) {
      return this._journalCache.list;
    }
    const list = loadJson(this.journalFile, []);
    this._journalCache = { mtime, list: Array.isArray(list) ? list : [] };
    return this._journalCache.list;
  }

  /** Запись в журнал (кольцо ≤50) + дублирование в системный лог панели. */
  log(type, message, extra = {}) {
    const entry = { at: Date.now(), type, message: String(message).slice(0, 400), ...extra };
    saveJson(this.journalFile, pushJournalEntry(this.journal(), entry));
    try { this.logs?.system?.push?.({ level: type === 'ok' ? 'info' : type, message: `[VOD] ${entry.message}` }); } catch {}
    return entry;
  }

  // ---------- архив скачанных ID (yt-dlp --download-archive) ----------

  archivedIds() {
    try {
      return fs.readFileSync(this.archiveFile, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim().split(/\s+/).pop())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  archiveHas(id) {
    return this.archivedIds().includes(String(id));
  }

  /** Записать ID скачанного VOD («twitch <id>» — формат yt-dlp), повторно не добавляется. */
  archiveAdd(id) {
    const key = String(id);
    if (this.archiveHas(key)) return false;
    fs.mkdirSync(path.dirname(this.archiveFile), { recursive: true });
    fs.appendFileSync(this.archiveFile, `twitch ${key}\n`);
    return true;
  }

  // ---------- бинарники (yt-dlp + ffmpeg, внешние, в tools\ — вне репозитория) ----------

  findYtDlp() {
    return path.join(this.toolsDir, 'yt-dlp.exe');
  }

  findFfmpeg() {
    return this._ffmpegPath ??= findFileDeep(this.toolsDir, 'ffmpeg.exe');
  }

  /**
   * Тихая проверка наличия бинарников: ничего не скачивает и не обновляет принудительно.
   * Рекурсивный обход tools\ дорог, а /api/state зовёт это раз в 2с — кэш на 60с
   * внутри экземпляра (ensureBinaries/установка сбрасывают его принудительно) (№10).
   */
  selfCheckBinaries(ttlMs = 60_000) {
    const now = Date.now();
    if (this._binsCache && ttlMs > 0 && now - this._binsCache.at < ttlMs) {
      this.binaries = this._binsCache.value;
      return { ...this.binaries };
    }
    this._ffmpegPath = null;
    this._binsCache = null;
    this.binaries = {
      ytDlp: fs.existsSync(this.findYtDlp()),
      ffmpeg: Boolean(this.findFfmpeg()),
    };
    this._binsCache = { at: now, value: { ...this.binaries } };
    return { ...this.binaries };
  }

  /** Бинарники к запуску: недостающие докачиваются (с прогрессом в журнал). */
  async ensureBinaries() {
    if (this._downloading) return this._downloading; // параллельные прогоны ждут одну загрузку
    const hasYt = fs.existsSync(this.findYtDlp());
    this._ffmpegPath = null;
    this._binsCache = null; // свежая проверка после загрузки — не из кэша (№10)
    const hasFf = Boolean(this.findFfmpeg());
    this.binaries = { ytDlp: hasYt, ffmpeg: hasFf };
    if (hasYt && hasFf) return { ...this.binaries };
    this._downloading = this.#installBinaries(hasYt, hasFf);
    try {
      return await this._downloading;
    } finally {
      this._downloading = null;
    }
  }

  async #installBinaries(hasYt, hasFf) {
    fs.mkdirSync(this.toolsDir, { recursive: true });
    if (!hasYt) {
      this.log('info', 'yt-dlp не найден — качаю официальный .exe с GitHub (~23 МБ)');
      await downloadToFile(YT_DLP_URL, this.findYtDlp(), (pct) => { if (pct % 50 === 0) this.log('info', `yt-dlp: скачано ${pct}%`); });
      this.log('ok', `yt-dlp скачан: tools${path.sep}${path.basename(this.findYtDlp())}`);
    }
    if (!hasFf) {
      const zip = path.join(this.toolsDir, 'ffmpeg.zip');
      this.log('info', 'ffmpeg не найден — качаю сборку BtbN GPL с GitHub (~200 МБ, нужно для склейки mp4)');
      await downloadToFile(FFMPEG_ZIP_URL, zip, (pct) => { if (pct % 25 === 0) this.log('info', `ffmpeg: скачано ${pct}%`); });
      this.log('info', 'ffmpeg: распаковываю архив');
      await extractZip(zip, this.toolsDir);
      try { fs.rmSync(zip, { force: true }); } catch {}
      this._ffmpegPath = null;
      if (!this.findFfmpeg()) throw new Error('ffmpeg.exe не появился после распаковки архива');
      this.log('ok', `ffmpeg готов: ${path.relative(ROOT, this.findFfmpeg())}`);
    }
    return this.selfCheckBinaries();
  }

  // ---------- OAuth YouTube (Google, по образцу src/twitch/auth.js) ----------

  hasCredentials() {
    return Boolean(String(this.cfg.clientId || '').trim() && String(this.cfg.clientSecret || '').trim());
  }

  redirectUri(port) {
    return `http://localhost:${port}/api/vod/oauth/callback`;
  }

  beginAuth(port) {
    const state = randomUUID();
    this._pendingState = state;
    const params = new URLSearchParams({
      client_id: String(this.cfg.clientId || '').trim(),
      redirect_uri: this.redirectUri(port),
      response_type: 'code',
      scope: YT_SCOPE,
      access_type: 'offline', // нужен refresh-токен
      prompt: 'consent',      // refresh-токен выдаётся даже при повторном входе
      state,
    });
    return `${AUTHORIZE_URL}?${params.toString()}`;
  }

  checkState(state) {
    return this._pendingState !== null && state === this._pendingState;
  }

  persistTokens() {
    if (this.tokens) {
      try { fs.mkdirSync(path.dirname(this.tokensFile), { recursive: true }); } catch {}
      saveJson(this.tokensFile, this.tokens);
    }
  }

  loadTokens() {
    this.tokens = loadJson(this.tokensFile, null);
    if (this.tokens) this.status = 'ok';
    return this.tokens;
  }

  disconnect() {
    this.tokens = null;
    this.status = 'none';
    this.lastError = null;
    try { fs.rmSync(this.tokensFile, { force: true }); } catch {}
  }

  async exchangeCode(code, port) {
    const body = new URLSearchParams({
      client_id: String(this.cfg.clientId || '').trim(),
      client_secret: String(this.cfg.clientSecret || '').trim(),
      code,
      grant_type: 'authorization_code',
      redirect_uri: this.redirectUri(port),
    });
    const res = await fetch(TOKEN_URL, { method: 'POST', body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      this.status = 'error';
      this.lastError = json.error_description || json.error || `HTTP ${res.status}`;
      throw new Error(`Google не обменял код на токен: ${this.lastError}`);
    }
    this.#applyTokens(json);
    // заодно узнаём имя канала (и проверяем, что YouTube-канал у аккаунта есть)
    try {
      const r = await fetch(CHANNELS_URL, { headers: { Authorization: `Bearer ${this.tokens.accessToken}` } });
      const j = await r.json().catch(() => ({}));
      if (r.ok) this.tokens.channelTitle = j?.items?.[0]?.snippet?.title ?? null;
      else this.log('warn', `YouTube-канал не найден у этого Google-аккаунта (${j?.error?.errors?.[0]?.reason ?? `HTTP ${r.status}`}) — возможно, к аккаунту не привязан канал`);
    } catch {}
    this.persistTokens();
    this.status = 'ok';
    return this.tokens;
  }

  async refresh() {
    if (!this.tokens?.refreshToken) {
      this.status = 'error';
      throw new Error('Нет refresh-токена Google — нажми «Подключить YouTube» в панели');
    }
    const body = new URLSearchParams({
      client_id: String(this.cfg.clientId || '').trim(),
      client_secret: String(this.cfg.clientSecret || '').trim(),
      grant_type: 'refresh_token',
      refresh_token: this.tokens.refreshToken,
    });
    const res = await fetch(TOKEN_URL, { method: 'POST', body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      this.status = 'error';
      this.lastError = json.error_description || json.error || `HTTP ${res.status}`;
      // приложение в статусе Testing в Google отзывает токены ~раз в 7 дней — честная подсказка
      const hint = /invalid_grant|expired|revoked/i.test(String(json.error ?? json.error_description ?? ''))
        ? '. Похоже, приложение Google в статусе Testing: подключение живёт ~7 дней — нажми «Подключить YouTube» заново (перевод приложения в In production продлевает токен)'
        : '';
      const e = new Error(`Не удалось обновить токен Google: ${this.lastError}${hint}`);
      e.permanent = true;
      throw e;
    }
    this.#applyTokens(json);
    this.persistTokens();
    return this.tokens;
  }

  #applyTokens(json) {
    this.tokens = {
      ...this.tokens,
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? this.tokens?.refreshToken ?? null,
      expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000,
    };
    this.status = 'ok';
    this.lastError = null;
  }

  /** Актуальный access-токен (обновляет, если истекает <2 минут). */
  async ensureValid() {
    if (!this.tokens && !this.loadTokens()) throw new Error('YouTube не подключён — нажми «Подключить» на подвкладке 💾 Сохранение VOD');
    if (this.tokens.expiresAt - Date.now() < 120_000) await this.refresh();
    return this.tokens.accessToken;
  }

  // ---------- планировщик ----------

  /** Взвести таймер (только если модуль включён). Образец цикла — watchdog в twitch/eventsub.js. */
  start() {
    if (!this.enabled()) return false;
    if (this._timer) return true;
    this._intervalMs = sanitizeIntervalHours(this.cfg.intervalHours) * 3_600_000;
    this.nextCheckAt = Date.now() + this._intervalMs;
    this._timer = setInterval(() => {
      this.runCheck('расписание').catch((e) => this.log('error', `Прогон упал: ${e.message}`));
    }, this._intervalMs);
    this._timer.unref?.();
    return true;
  }

  /** Погасить таймеры и УБИТЬ активные процессы скачивания: на Windows дети не
   *  умирают с родителем — без этого закрытие бота посредине прогона оставляло
   *  осиротевший yt-dlp с живым ffmpeg (№8). Идущие этапы после этого корректно
   *  завершатся по close у детишек. */
  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this._intervalMs = null;
    this.nextCheckAt = null;
    this._stopFlag = true;
    for (const child of this._children) killTree(child);
    this._children.clear();
  }

  /** Синхронизация планировщика с настройками (после сохранения подвкладки). Включение = сразу прогон. */
  apply() {
    const on = this.enabled();
    if (!on) {
      this.stop();
      return { started: false };
    }
    const ms = sanitizeIntervalHours(this.cfg.intervalHours) * 3_600_000;
    if (this._timer && this._intervalMs === ms) return { started: false, already: true };
    this.stop();
    this.start();
    void this.runCheck('модуль включён'); // первая проверка — сразу после включения тумблера
    return { started: true };
  }

  /** Один прогон «проверить канал»: найти новые VOD → скачать → залить. Сетевые запросы — только здесь. */
  async runCheck(reason = 'расписание') {
    if (!this.enabled()) return { skipped: true, reason: 'выключен' };
    if (this._running) {
      this.log('warn', 'Прогон уже идёт — повторный не запускаю');
      return { skipped: true, reason: 'уже идёт' };
    }
    this._running = true;
    this._stopFlag = false;
    try {
      await this.#cycle(reason);
    } catch (e) {
      this.log('error', `Прогон упал: ${e.message}`);
    } finally {
      this._running = false;
      if (this._timer) this.nextCheckAt = Date.now() + this._intervalMs;
    }
    return { ok: true };
  }

  downloadDir() {
    const custom = String(this.cfg.downloadDir || '').trim();
    const dir = custom || path.join(DATA_DIR, 'vod-downloads');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Свободное место: нужно ~5 ГБ (или оценка размера VOD, если она больше). */
  diskHasSpace(dir, durationSec) {
    try {
      const st = fs.statfsSync(dir);
      const avail = Number(st.bavail) * Number(st.bsize);
      return avail >= Math.max(MIN_FREE_BYTES, estimateBytes(durationSec));
    } catch {
      return true; // не смогли спросить у ОС — не блокируем
    }
  }

  async #cycle(reason) {
    const channel = sanitizeChannel(this.cfg.channel);
    if (!channel) {
      this.log('warn', 'Не указан Twitch-канал для наблюдения — заполните поле на подвкладке 💾 Сохранение VOD');
      return;
    }
    this.log('info', `Проверяю новые VOD @${channel} (${reason})`);

    try {
      const bins = await this.ensureBinaries();
      if (!bins.ytDlp || !bins.ffmpeg) throw new Error('yt-dlp/ffmpeg недоступны');
    } catch (e) {
      this.log('error', `Бинарники недоступны: ${e.message} — прогон прерван`);
      return;
    }
    if (this._stopFlag || !this.enabled()) return;

    // 1) обнаружение: список записей канала (только метаданные, --download-archive отсеет дубликаты)
    const channelUrl = `https://www.twitch.tv/${channel}/videos?filter=archive`;
    let entries;
    try {
      entries = await this.listVods(channelUrl);
    } catch (e) {
      this.log('error', `Не удалось получить список VOD @${channel}: ${e.message}`);
      return;
    }
    const have = new Set(this.archivedIds());
    const fresh = entries.filter((v) => !have.has(String(v.id)));
    this.log('info', `Записей у канала: ${entries.length}, из них новых: ${fresh.length}`);
    if (!fresh.length) return;

    const dir = this.downloadDir();
    const dailyHoursLimit = sanitizeDailyHoursLimit(this.cfg.dailyHoursLimit);

    for (const vodEntry of fresh) {
      if (this._stopFlag || !this.enabled()) {
        this.log('info', 'Тумблер выключили — остаток перенесётся на следующий прогон');
        return;
      }
      const id = String(vodEntry.id);
      const dur = Math.max(0, Math.round(Number(vodEntry.duration) || 0));

      // 2) гейты до скачивания (квоту и трафик не тратим зря)
      const gate = checkUploadGates({ journal: this.journal(), now: Date.now(), durationSec: dur, dailyHoursLimit });
      if (!gate.ok) {
        if (gate.reason === 'too-long') {
          if (!this._warnedTooLong.has(id)) {
            this._warnedTooLong.add(id);
            this.log('warn', `VOD ${id}: ${gate.message}`, { vodId: id });
          }
        } else {
          this.log('warn', `VOD ${id}: ${gate.message} — откладываю до следующего дня`, { vodId: id });
          return; // суточные лимиты — на остальные VOD тоже не хватит
        }
        continue;
      }
      if (!this.diskHasSpace(dir, dur)) {
        this.log('warn', `VOD ${id}: на диске меньше ~5 ГБ свободного места — скип`, { vodId: id });
        continue;
      }

      // 3) скачивание (ретраи с экспоненциальной паузой, макс 3)
      let files;
      try {
        files = await withRetry(
          () => this.downloadVod(id, dir),
          3,
          (n, e) => this.log('warn', `Скачивание VOD ${id}: попытка ${n} не удалась (${e.message}) — повторяю`, { vodId: id }),
        );
      } catch (e) {
        if (/404|not found|unavailable|невозможно|удалён/i.test(e.message)) {
          this.log('error', `VOD ${id}: истёк/удалён у Twitch — пропускаю`, { vodId: id });
        } else {
          this.log('error', `VOD ${id}: скачивание не удалось после 3 попыток — ${e.message}`, { vodId: id });
        }
        continue;
      }
      this.log('ok', `VOD ${id} скачан (${files.videoName})`, { vodId: id });

      // 4) повторные гейты по факту (длина могла быть неизвестна из плейлиста)
      const dur2 = Math.max(0, Math.round(Number(files.infoObj?.duration) || dur));
      const gate2 = checkUploadGates({ journal: this.journal(), now: Date.now(), durationSec: dur2, dailyHoursLimit });
      if (!gate2.ok) {
        this.log('warn', `VOD ${id}: ${gate2.message} — файл оставлен на диске`, { vodId: id });
        continue;
      }

      // 5) заливка на YouTube (resumable) + превью
      try {
        const ytId = await withRetry(
          () => this.uploadOne(files),
          3,
          (n, e) => this.log('warn', `Заливка VOD ${id}: попытка ${n} не удалась (${e.message})`, { vodId: id }),
        );
        this.log('ok', `VOD ${id} залит на YouTube: https://youtu.be/${ytId}`, { vodId: id, kind: 'upload', durationSec: dur2 });
        if (this.cfg.deleteAfterUpload !== false && files.video) {
          try {
            fs.rmSync(files.video, { force: true });
            this.log('info', `Файл удалён после заливки: ${files.videoName}`, { vodId: id });
          } catch {}
        }
      } catch (e) {
        this.log('error', `VOD ${id}: заливка не удалась — ${e.message}`, { vodId: id });
      }
    }
  }

  /** Список VOD канала (Twitch-архив): yt-dlp --flat-playlist --print-json, без скачивания. */
  async listVods(channelUrl) {
    const { code, stdout, stderr } = await runFile(this.findYtDlp(), [
      '--flat-playlist', '--print-json', '--no-warnings', '--no-progress',
      channelUrl,
    ], { timeoutMs: 120_000, registry: this._children });
    if (code !== 0) throw new Error(stderr.trim().split('\n').slice(-1)[0] || `yt-dlp упал (код ${code})`);
    const entries = [];
    for (const line of stdout.split('\n')) {
      const s = line.trim();
      if (!s.startsWith('{')) continue;
      try {
        const j = JSON.parse(s);
        if (j?.id) entries.push({ id: String(j.id), title: String(j.title ?? ''), duration: Number(j.duration) || 0 });
      } catch {}
    }
    if (!entries.length) throw new Error('yt-dlp не вернул ни одной записи');
    return entries;
  }

  /** Скачивание одного VOD по ID: аргументами (не строкой), дубликаты отсекает --download-archive. */
  async downloadVod(id, dir) {
    const out = path.join(dir, '%(id)s.%(ext)s');
    const { code, stderr } = await runFile(this.findYtDlp(), [
      `https://www.twitch.tv/videos/${id}`,
      '--download-archive', this.archiveFile,
      '-f', 'best',
      '--merge-output-format', 'mp4',
      '--postprocessor-args', 'ffmpeg:-movflags +faststart',
      '--write-info-json',
      '--write-thumbnail',
      '--no-progress',
      '-o', out,
    ], { timeoutMs: DOWNLOAD_TIMEOUT_MS, registry: this._children }); // 4ч потолок, сироты гасятся в stop() (№8)
    const needle = String(id);
    const base = (n) => fs.readdirSync(dir).filter((f) => f.startsWith(`${needle}.${n}`));
    const videoName = base('mp4')[0] ?? base('mkv')[0] ?? null;

    if (code !== 0) {
      const msg = stderr.trim().split('\n').slice(-1)[0] || `yt-dlp упал (код ${code})`;
      if (/404|not found|unavailable/i.test(msg)) {
        const e = new Error(msg);
        e.permanent = true;
        throw e;
      }
      throw new Error(msg);
    }
    if (!videoName) {
      const e = new Error('файл не появился после скачивания');
      e.permanent = true;
      throw e;
    }

    let infoObj = null;
    try { infoObj = JSON.parse(fs.readFileSync(path.join(dir, `${needle}.info.json`), 'utf8')); } catch {}
    const thumbName = fs.readdirSync(dir).find((f) => f.startsWith(`${needle}.`) && /\.(jpe?g|png|webp)$/i.test(f)) ?? null;
    return {
      video: path.join(dir, videoName),
      videoName,
      thumb: thumbName ? path.join(dir, thumbName) : null,
      infoObj,
    };
  }

  // ---------- заливка на YouTube (YouTube Data API v3, resumable) ----------

  async uploadOne(files) {
    const token = await this.ensureValid();
    const info = files.infoObj ?? {};
    const id = String(info.id ?? path.basename(files.video, path.extname(files.video)));

    const dateStr = /^\d{8}$/.test(String(info.upload_date ?? ''))
      ? `${info.upload_date.slice(6, 8)}.${info.upload_date.slice(4, 6)}.${info.upload_date.slice(0, 4)}`
      : new Date().toLocaleDateString('ru-RU');
    const size = fs.statSync(files.video).size;
    const meta = {
      snippet: {
        title: `${info.title ?? 'Запись стрима'} — ${dateStr}`.slice(0, 100),
        description: `Оригинал: https://www.twitch.tv/videos/${id}\n\nЗапись стрима, сохранённая автоматически ботом с Twitch. Права принадлежат автору канала.`,
        categoryId: '20', // Gaming
      },
      status: {
        privacyStatus: sanitizePrivacy(this.cfg.privacy),
        selfDeclaredMadeForKids: false,
      },
    };

    // шаг 1: открыть resumable-сессию (метаданные), Google отдаст Location
    const init = await fetch(UPLOAD_INIT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(size),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify(meta),
    });
    const sessionUrl = init.headers.get('location');
    if (!init.ok || !sessionUrl) {
      const { msg, reason } = await googleError(init, 'не удалось открыть заливку');
      throw makeUploadError(init.status, reason, msg);
    }

    // шаг 2: PUT файла в сессию (resumable protocol, один кусок на весь файл)
    const up = await fetch(sessionUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) },
      body: fs.createReadStream(files.video),
      duplex: 'half',
    });
    if (!up.ok) {
      const { msg, reason } = await responseErrorAgain(up, 'заливка прервана');
      throw makeUploadError(up.status, reason, msg);
    }
    const uploaded = await up.json().catch(() => ({}));
    const ytId = uploaded.id;
    if (!ytId) throw new Error('YouTube не вернул id залитого видео');

    // шаг 3: превью из метаданных yt-dlp (thumbnails.set)
    if (files.thumb) {
      try {
        await this.setThumbnail(ytId, files.thumb);
      } catch (e) {
        this.log('warn', `Превью для ${ytId} не поставилось: ${e.message} (видео залито — не страшно)`);
      }
    }
    return ytId;
  }

  async setThumbnail(ytId, thumbPath) {
    const token = await this.ensureValid();
    const ext = path.extname(thumbPath).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'application/octet-stream' : 'image/jpeg';
    const body = fs.readFileSync(thumbPath);
    const res = await fetch(`${THUMBNAIL_SET_URL}?videoId=${encodeURIComponent(ytId)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': mime },
      body,
    });
    if (!res.ok) {
      const { msg, reason } = await googleError(res, 'thumbnail.set не прошёл');
      throw new Error(`${reason ?? ''} ${msg}`.trim());
    }
  }

  // ---------- состояние для /api/state ----------

  state() {
    const bins = this.selfCheckBinaries();
    return {
      enabled: this.enabled(),
      channel: sanitizeChannel(this.cfg.channel),
      status: this.status,
      connected: Boolean(this.tokens),
      channelTitle: this.tokens?.channelTitle ?? null,
      tokenExpiresAt: this.tokens?.expiresAt ?? null,
      connectedLogin: null,
      nextCheckAt: this.enabled() ? this.nextCheckAt : null,
      running: this._running,
      binaries: { ytDlp: Boolean(bins.ytDlp), ffmpeg: Boolean(bins.ffmpeg) },
      journal: [...this.journal()].slice(-10), // на экране — последние 10, старые сверху
    };
  }
}

/** Повторный разбор ошибки уже потреблённого ответа (после up.json() могли недочитать). */
async function responseErrorAgain(res, fallback) {
  try {
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      return { msg: j?.error?.message ?? fallback, reason: j?.error?.errors?.[0]?.reason ?? null };
    } catch {
      return { msg: text.slice(0, 200) || fallback, reason: null };
    }
  } catch {
    return { msg: `${fallback} (HTTP ${res.status})`, reason: null };
  }
}

/** Ошибки заливки: 403 с quota/uploadLimit получают человеко-подсказки и не ретраятся. */
function makeUploadError(status, reason, msg) {
  const e = new Error(msg);
  if (status === 403) {
    e.permanent = true;
    if (reason === 'quotaExceeded') {
      e.message = 'дневная квота YouTube API исчерпана (10 000 ед. ≈ 6 видео в сутки) — продолжим в следующий раз';
    } else if (reason === 'uploadLimitExceeded' || reason === 'forbidden' || !reason) {
      e.message = `YouTube отказал (403${reason ? ` ${reason}` : ''}): ${msg}. Чаще всего это лимит неверифицированного аккаунта — видео длиннее 15 минут не принимаются: подтверди аккаунт по SMS (youtube.com → Настройки → Подтверждение аккаунта)`;
    }
  }
  return e;
}
