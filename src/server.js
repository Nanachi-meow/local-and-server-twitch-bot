// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import { buildSharedChatSources } from './bot/shared-chat.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR, ROOT, DATA_DIR } from './store.js';
import crypto from 'node:crypto';
import { overlay } from './bot/alerts.js';
import { httpRequest } from './bot/proxy.js';
import { validateImportSchema, importBytesFit, IMPORT_MAX_BYTES } from './bot/donatealerts.js';
import { DONATION_WEBHOOK_PATH } from './bot/donatimer.js';
import { stripDaTokensForPanel } from './bot/settings-merge.js';
import { isValidTtsAudioId, TTS_AUDIO_TYPES } from './bot/tts-silero.js';
import { diagLog } from './bot/diag.js';
// 🎯 свои виджеты сбора (/goal/w/…, read-only /goal/wapi/…, /api/goal-widgets/…) и инструкция /docs/goal-widget
import { handleGoalWidgetHttp } from './bot/goal-widgets.js';
import { handleChatWidgetHttp } from './bot/chat-widgets.js';
import { loadChangelog } from './bot/changelog.js';

const STATIC = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  '/overlay': { file: 'overlay.html', type: 'text/html; charset=utf-8' },
  '/dtimer': { file: 'overlay.html', type: 'text/html; charset=utf-8' }, // отдельная страница «только таймер донатона»
  '/wod': { file: 'overlay.html', type: 'text/html; charset=utf-8' }, // отдельная страница «только слово дня»
  '/donate': { file: 'overlay.html', type: 'text/html; charset=utf-8' }, // 💰 отдельная страница «только алерты донатов»
  '/chat': { file: 'chat.html', type: 'text/html; charset=utf-8' }, // отдельная страница «чат-виджет» (сообщения поверх стрима)
  '/tts': { file: 'tts.html', type: 'text/html; charset=utf-8' },
  '/goal': { file: 'goal.html', type: 'text/html; charset=utf-8' }, // 🎯 отдельная страница «сбор» (виджет цели донатов; она же рамка общего оверлея)
  '/goal-render.js': { file: 'goal-render.js', type: 'text/javascript; charset=utf-8' }, // 🎯 общий рендер виджета цели (страница /goal + редактор панели) // 🗣 отдельная страница «озвучка чата Silero» (только звук, своя аудиодорожка в OBS)
  '/sr-player.js': { file: 'sr-player.js', type: 'text/javascript; charset=utf-8' }, // надпись «сейчас играет» в оверлее
  '/editor-engine.js': { file: 'editor-engine.js', type: 'text/javascript; charset=utf-8' }, // движок редакторов раскладки (как у плеера музыки)
  '/module-settings.js': { file: 'module-settings.js', type: 'text/javascript; charset=utf-8' }, // ⚙ настройки модуля на его странице (синхронно с панелью)
  '/da-render.js': { file: 'da-render.js', type: 'text/javascript; charset=utf-8' }, // 💰 общая логика алертов донатов (оверлей + панель + сервер)
};

/** Папка кастомизируемого плеера музыки (страница /music) — см. player/README.md. */
const PLAYER_DIR = path.join(ROOT, 'player');
const PLAYER_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif',
};

/** Папка с медиа-файлами для алертов (звуки/картинки). Файлы отдаются на /media/<имя>. */
const MEDIA_DIR = path.join(ROOT, 'overlay-media');
const MEDIA_EXT = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.ogv': 'video/ogg',
  '.gif': 'image/gif', '.apng': 'image/apng', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
};

const ANNOUNCE_COLORS = ['primary', 'blue', 'green', 'orange', 'purple'];

/** Роут /emoteimg: только эти CDN-хосты (Twitch-эмоты + 7TV + BTTV); всё прочее — отказ. */
export const EMOTE_HOSTS = new Set(['static-cdn.jtvnw.net', 'cdn.7tv.app', 'cdn.betterttv.net']);
const EMOTE_MAX_BYTES = 1024 * 1024; // 1 МБ на картинку — больше в оверлее не нужно

/**
 * DNS-rebinding защита (№12): сервер слушает только 127.0.0.1, но удалённая
 * страница может зарезолвить СВОЙ домен на 127.0.0.1 и прийти с чужим Host.
 * Легальны только Host: localhost | 127.0.0.1 | [::1] (порт — любой).
 */
export function isAllowedHost(raw) {
  const host = String(raw ?? '').trim().toLowerCase();
  if (!host) return false;
  let name = host;
  if (name.startsWith('[')) {
    // IPv6-литерал: [::1] или [::1]:8080 — имя до закрывающей скобки
    const end = name.indexOf(']');
    if (end === -1) return false;
    name = name.slice(0, end + 1);
  } else if (name.includes(':')) {
    // localhost:8080 — срезаем порт (обычный IPv4/имя не содержит «:»)
    name = name.slice(0, name.indexOf(':'));
  }
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]';
}

/**
 * CSRF-защита панели и API: любая чужая веб-страница в браузере хозяйки может
 * слать «простые» POST/PUT на 127.0.0.1 (форма, fetch no-cors) — Host при этом
 * честный (localhost), гейт DNS-rebinding такие запросы не ловит.
 * Правило: изменяющий запрос (всё, кроме GET/HEAD/OPTIONS) и GET-роуты с
 * побочными эффектами (CSRF_GET_ROUTES) — только со СВОЕЙ страницы:
 *   • есть Origin → он обязан совпасть с http://<Host> (Host уже из белого списка);
 *   • есть Sec-Fetch-Site → только same-origin или none (адресная строка/закладка).
 * Нет ни того, ни другого (curl, OBS, скрипты, вебхуки сервисов) — пропускаем:
 * так ходят не-браузеры, а браузеры эти заголовки на чужих запросах ставят всегда.
 * OAuth-колбэки (/auth/callback и т.п.) намеренно НЕ в списке: на них приходит
 * редирект С ЧУЖОГО сайта (Twitch/Google/DA), их защищает одноразовый state.
 */
export const CSRF_GET_ROUTES = new Set([
  '/auth/bot', // старт OAuth бота: новый state + уход на Twitch
  '/auth/broadcaster', // старт «Входа как стример»
  '/api/vod/auth', // старт подключения YouTube
  '/api/donations/da/auth', // старт DA + сетевая проба кредов
]);
const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Причина отказа (строка) или null — запрос свой/не из браузера. Чистая функция (самотест). */
export function csrfRejectReason({ method, route, headers } = {}) {
  const m = String(method ?? 'GET').toUpperCase();
  if (CSRF_SAFE_METHODS.has(m) && !CSRF_GET_ROUTES.has(String(route ?? ''))) return null;
  const h = headers ?? {};
  const origin = h.origin;
  if (origin !== undefined) {
    const own = `http://${String(h.host ?? '').trim().toLowerCase()}`;
    if (String(origin).trim().toLowerCase() !== own) return `чужой Origin (${String(origin).slice(0, 80)})`;
  }
  const site = h['sec-fetch-site'];
  if (site !== undefined) {
    const v = String(site).trim().toLowerCase();
    if (v !== 'same-origin' && v !== 'none') return `Sec-Fetch-Site: ${v.slice(0, 20)}`;
  }
  return null;
}

/** Отказы CSRF — в diag не чаще раза в минуту (иначе вредная вкладка зальёт файл). */
let csrfLastLogAt = 0;
let csrfSuppressed = 0;
function csrfLog(route, method, reason) {
  const now = Date.now();
  if (now - csrfLastLogAt < 60_000) { csrfSuppressed += 1; return; }
  const extra = csrfSuppressed ? ` (+ ещё ${csrfSuppressed} отказ(ов) за минуту)` : '';
  csrfLastLogAt = now;
  csrfSuppressed = 0;
  diagLog('warn', `🛡 CSRF: отклонён ${method} ${String(route).slice(0, 80)} — ${reason}${extra}`);
}

const AVATAR_LOGIN_RE = /^[a-zA-Z0-9_]{2,25}$/;

/** Санитайз логина для /api/avatar: только латиница/цифры/подчёркивание, 2–25 символов, lowercase.
 *  Всё прочее (пути, кириллица, пробелы, длина) → null → тихий 404. */
export function sanitizeAvatarLogin(raw) {
  const s = String(raw ?? '').trim();
  return AVATAR_LOGIN_RE.test(s) ? s.toLowerCase() : null;
}

/** Кеш login → profile_image_url (до рестарта): аватары практически не меняются,
 *  а редиректы браузеры толком не кешируют. Неудачи не оседают — хелик может ожить после логина бота. */
const AVATAR_URL_CACHE = new Map();

/** Логика /api/avatar без HTTP (для самотеста): по санитайзнутому логину даёт CDN-URL аватара или null.
 *  Хелик подменяется объектом с getUserByLogin — метод-подмена, сеть не трогаем. */
export async function resolveAvatarUrl({ helix }, login, kind = 'avatar') {
  if (!login) return null;
  // kind=banner — офлайн-баннер канала (его же берёт оверлей-виджет шатаута как «баннер»)
  const field = kind === 'banner' ? 'offline_image_url' : 'profile_image_url';
  const key = `${field}:${login}`;
  const hit = AVATAR_URL_CACHE.get(key);
  if (hit) return hit;
  const user = helix?.getUserByLogin ? await helix.getUserByLogin(login).catch(() => null) : null;
  const raw = user?.[field];
  const url = typeof raw === 'string' && raw.startsWith('https://') ? raw : null;
  if (url) AVATAR_URL_CACHE.set(key, url);
  return url;
}

/** allowlist: https + хост из списка (для самотеста чистой функцией). */
export function emoteUrlAllowed(raw) {
  try {
    const u = new URL(String(raw ?? ''));
    return u.protocol === 'https:' && EMOTE_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

/** Тип картинки по magic-байтам (upstream-заголовкам не всегда верим). */
function sniffImageType(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  const head = buf.subarray(0, 256).toString('latin1').trimStart();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return 'image/svg+xml';
  return null;
}

/** Дисковый кеш картинок смайлов: data/emote-cache/<sha1(url)>. Раз скачанный смайл больше не ходит в сеть. */
export const EMOTE_CACHE_DIR = () => path.join(DATA_DIR, 'emote-cache');
const EMOTE_CACHE_MAX_FILES = 5000; // ~ десятки МБ; дальше просто не кладём новые
let emoteCacheCount = -1;
const emoteInflight = new Map(); // url → Promise<Buffer|null>: один смайл в чате 10 раз подряд — одно скачивание

export function emoteCachePath(url, dir = EMOTE_CACHE_DIR()) {
  return path.join(dir, crypto.createHash('sha1').update(String(url)).digest('hex'));
}

function emoteCacheRead(url) {
  try { return fs.readFileSync(emoteCachePath(url)); } catch { return null; }
}

function emoteCacheWrite(url, body) {
  try {
    const dir = EMOTE_CACHE_DIR();
    if (emoteCacheCount < 0) { try { emoteCacheCount = fs.readdirSync(dir).length; } catch { emoteCacheCount = 0; } }
    if (emoteCacheCount >= EMOTE_CACHE_MAX_FILES) return;
    fs.mkdirSync(dir, { recursive: true });
    const file = emoteCachePath(url, dir);
    fs.writeFileSync(`${file}.tmp`, body);
    fs.renameSync(`${file}.tmp`, file);
    emoteCacheCount += 1;
  } catch { /* диск недоступен — просто без кеша */ }
}

/** GET /emoteimg?u=<urlencode> — картинка смайла: сперва дисковый кеш, иначе через httpRequest бота
 *  (учитывает прокси юзера) и в кеш. 7TV страница /chat берёт сразу отсюда (CDN 7TV у нас режется),
 *  Twitch-эмоты — напрямую, сюда только при ошибке. */
async function handleEmoteImg(u, res, { app }) {
  const raw = u.searchParams.get('u') || '';
  if (String(raw).length > 500) { sendJson(res, 400, { error: 'слишком длинный url' }); return; }
  if (!emoteUrlAllowed(raw)) { sendJson(res, 403, { error: 'хост не в белом списке смайлов' }); return; }
  const cached = emoteCacheRead(raw);
  const cachedType = cached && sniffImageType(cached);
  if (cachedType) {
    send(res, 200, cached, { 'Content-Type': cachedType, 'Cache-Control': 'public, max-age=604800' });
    return;
  }
  let job = emoteInflight.get(raw);
  if (!job) {
    job = (async () => {
      const r = await httpRequest(raw, { proxy: app.settings?.proxy, timeoutMs: 10_000, binary: true });
      if (r.status !== 200) return null;
      const body = Buffer.isBuffer(r.body) ? r.body : Buffer.from(String(r.body ?? ''));
      if (!body.length || body.length > EMOTE_MAX_BYTES || !sniffImageType(body)) return null;
      emoteCacheWrite(raw, body);
      return body;
    })().catch(() => null).finally(() => emoteInflight.delete(raw));
    emoteInflight.set(raw, job);
  }
  const body = await job;
  if (!body) { send(res, 502, 'emote fetch failed'); return; }
  send(res, 200, body, { 'Content-Type': sniffImageType(body), 'Cache-Control': 'public, max-age=604800' });
}

/** Свои значки ролей чат-виджета: data/chat-icons/<sha1>.<ext>. Имя — хеш содержимого, тип — по байтам. */
export const CHAT_ICONS_DIR = () => path.join(DATA_DIR, 'chat-icons');
const CHAT_ICON_MAX_BYTES = 512 * 1024;
const CHAT_ICONS_MAX = 200;
const CHAT_ICON_EXT = { 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/jpeg': 'jpg' }; // svg не берём: в нём бывают скрипты

export function saveChatIcon(base64, dir = CHAT_ICONS_DIR()) {
  const body = Buffer.from(String(base64 ?? '').replace(/^data:[^,]*,/, ''), 'base64');
  if (!body.length) throw Object.assign(new Error('Файл пустой'), { status: 400 });
  if (body.length > CHAT_ICON_MAX_BYTES) throw Object.assign(new Error('Значок больше 512 КБ'), { status: 413 });
  const ext = CHAT_ICON_EXT[sniffImageType(body)];
  if (!ext) throw Object.assign(new Error('Нужна картинка png, gif, webp или jpg'), { status: 400 });
  const name = `${crypto.createHash('sha1').update(body).digest('hex')}.${ext}`;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    if (fs.readdirSync(dir).length >= CHAT_ICONS_MAX) throw Object.assign(new Error(`Значков уже ${CHAT_ICONS_MAX} — почисти папку data/chat-icons`), { status: 400 });
    fs.writeFileSync(file, body);
  }
  return `file:${name}`;
}

function send(res, code, body, headers = {}) {
  res.writeHead(code, headers);
  res.end(body);
}

function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
}

function redirect(res, to) {
  send(res, 302, '', { Location: to });
}

async function readJsonBody(req, limit = 100_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const e = new Error('Тело запроса слишком большое');
      e.status = 413; // раньше улетало в общий catch как 500 (№18)
      throw e;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Сырое тело (для проверки подписи webhook: HMAC считается от байтов как есть). */
async function readRawBody(req, limit = 100_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const e = new Error('Тело запроса слишком большое');
      e.status = 413;
      throw e;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Локальный HTTP-сервер: раздаёт панель и JSON-API. Слушает только 127.0.0.1. */
export function createHttpServer({ app }) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) return;
      // у ошибки может стоять честный HTTP-статус (413 у oversize-тел, 400 у
      // неизвестных op) — раньше всё сваливалось в 500 (№18)
      const status = Number.isInteger(e?.status) && e.status >= 400 && e.status < 500 ? e.status : 500;
      sendJson(res, status, { error: e.message });
    });
  });

  async function handle(req, res) {
    const u = new URL(req.url, `http://127.0.0.1:${app.port}`);
    const route = `${u.pathname}`;

    // DNS-rebinding (№12): слушаем 127.0.0.1, но удалённая страница может
    // резолвить свой домен сюда — требуем Host из локального белого списка.
    // /overlay/feed (SSE для OBS) — исключение: браузерный источник OBS ходит
    // с localhost, но держим отдельный маршрут без гейта, как договорились.
    if (route !== '/overlay/feed' && !isAllowedHost(req.headers.host)) {
      send(res, 403, 'forbidden');
      return;
    }

    // CSRF: изменяющие запросы и GET с побочными эффектами — только со своей
    // страницы (Origin/Sec-Fetch-Site); не-браузерные клиенты без этих заголовков
    // проходят (csrfRejectReason). Панель/оверлеи/плеер ходят same-origin.
    const csrf = csrfRejectReason({ method: req.method, route, headers: req.headers });
    if (csrf) {
      csrfLog(route, req.method, csrf);
      sendJson(res, 403, { error: 'Запрос отклонён: он пришёл с чужой страницы (защита от CSRF). Действия с ботом — только из панели на этом же адресе.' });
      return;
    }

    // 🎯 свои виджеты сбора: песочница + CORS только на read-only данные (см. goal-widgets.js)
    if (await handleGoalWidgetHttp(req, res, u, route, app)) return;
    // 💬 свои чат-виджеты: та же схема (песочница, read-only лента /chatw/feed) — см. chat-widgets.js
    if (await handleChatWidgetHttp(req, res, u, route, app)) return;

    // ---------- статика ----------
    const st = STATIC[route];
    if (st && req.method === 'GET') {
      try {
        const body = fs.readFileSync(path.join(PUBLIC_DIR, st.file));
        send(res, 200, body, { 'Content-Type': st.type, 'Cache-Control': 'no-store' });
      } catch {
        send(res, 404, 'not found');
      }
      return;
    }

    // ---------- плеер музыки: всё из папки player/ (/music и /music/<файл>) ----------
    if (route === '/music' || route.startsWith('/music/')) {
      if (req.method !== 'GET') { send(res, 405, 'method not allowed'); return; }
      const rel = route === '/music' ? 'index.html' : path.basename(decodeURIComponent(route.slice('/music/'.length)));
      const type = PLAYER_TYPES[path.extname(rel).toLowerCase()];
      const full = path.join(PLAYER_DIR, rel);
      if (!type || !fs.existsSync(full)) { send(res, 404, 'not found'); return; }
      try {
        send(res, 200, fs.readFileSync(full), { 'Content-Type': type, 'Cache-Control': 'no-store' });
      } catch {
        send(res, 404, 'not found');
      }
      return;
    }

    // ---------- медиа-файлы алертов: /media/<имя> из папки overlay-media ----------
    if (route.startsWith('/media/') && req.method === 'GET') {
      const name = path.basename(decodeURIComponent(route.slice('/media/'.length)));
      const ext = path.extname(name).toLowerCase();
      const type = MEDIA_EXT[ext];
      const full = path.join(MEDIA_DIR, name);
      if (!type || !fs.existsSync(full)) {
        send(res, 404, 'not found');
        return;
      }
      try {
        const body = fs.readFileSync(full);
        send(res, 200, body, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      } catch {
        send(res, 404, 'not found');
      }
      return;
    }

    // ---------- 🗣 аудио озвучки Silero: /tts/audio/<id> из data/tts-cache ----------
    // id строго «<13 цифр>-<8 hex>.<ext>» — никаких путей/точек-точек (isValidTtsAudioId)
    if (route.startsWith('/tts/audio/') && req.method === 'GET') {
      const id = route.slice('/tts/audio/'.length);
      const full = isValidTtsAudioId(id) ? app.ttsSilero?.audioPath(id) : null;
      if (!full) { send(res, 404, 'not found'); return; }
      try {
        send(res, 200, fs.readFileSync(full), { 'Content-Type': TTS_AUDIO_TYPES[path.extname(id).slice(1)], 'Cache-Control': 'no-store' });
      } catch {
        send(res, 404, 'not found');
      }
      return;
    }

    if (route === '/api/media' && req.method === 'GET') {
      let files = [];
      try {
        files = fs.readdirSync(MEDIA_DIR)
          .filter((f) => MEDIA_EXT[path.extname(f).toLowerCase()])
          .sort();
      } catch {}
      sendJson(res, 200, { files });
      return;
    }

    // ---------- файлы алертов: загрузка прямо из панели (overlay-media/) ----------
    if (route === '/api/media/upload' && req.method === 'POST') {
      const u2 = u.searchParams.get('name') || '';
      const name = path.basename(u2).slice(0, 120);
      const type = MEDIA_EXT[path.extname(name).toLowerCase()];
      if (!name || !type) {
        sendJson(res, 400, { error: 'Не знаю такой тип файла. Поддержка: mp3/wav/ogg/flac/m4a, mp4/webm/mov/m4v/ogv, gif/apng/png/webp/jpg/svg' });
        return;
      }
      // сырые байты; видео бывают тяжёлыми — лимит 64 МБ
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 64 * 1024 * 1024) { sendJson(res, 413, { error: 'Файл больше 64 МБ' }); return; }
        chunks.push(chunk);
      }
      if (!chunks.length) { sendJson(res, 400, { error: 'Пустой файл' }); return; }
      try { fs.mkdirSync(MEDIA_DIR, { recursive: true }); } catch {}
      try {
        fs.writeFileSync(path.join(MEDIA_DIR, name), Buffer.concat(chunks));
        app.logs.system.push({ level: 'info', message: `Файл алертов загружен: ${name}` });
        sendJson(res, 200, { ok: true, name });
      } catch (e) {
        sendJson(res, 500, { error: `Не смогла записать файл: ${e.message}` });
      }
      return;
    }

    if (route === '/api/media' && req.method === 'DELETE') {
      const name = path.basename(u.searchParams.get('name') || '').slice(0, 120);
      const full = path.join(MEDIA_DIR, name);
      if (!name || !MEDIA_EXT[path.extname(name).toLowerCase()] || !fs.existsSync(full)) {
        sendJson(res, 404, { error: 'Нет такого файла' });
        return;
      }
      try {
        fs.unlinkSync(full);
        app.logs.system.push({ level: 'info', message: `Файл алертов удалён: ${name}` });
        sendJson(res, 200, { ok: true });
      } catch {
        sendJson(res, 500, { error: 'Не смогла удалить файл' });
      }
      return;
    }

    // ---------- оверлей: поток событий (SSE) ----------
    if (route === '/overlay/feed' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      overlay.clients.add(res);
      res.write(': welcome\n\n');
      const keep = setInterval(() => {
        try { res.write(': ping\n\n'); } catch {}
      }, 25_000);
      req.on('close', () => {
        clearInterval(keep);
        overlay.clients.delete(res);
      });
      return;
    }

    // ---------- OAuth ----------
    if (route === '/auth/bot' && req.method === 'GET') {
      if (!app.isConfigured()) {
        redirect(res, '/#err:' + encodeURIComponent('Сначала заполни настройки приложения'));
        return;
      }
      redirect(res, app.auth.beginAuth(app.port));
      return;
    }

    if (route === '/auth/callback' && req.method === 'GET') {
      const error = u.searchParams.get('error_description') || u.searchParams.get('error');
      if (error) {
        redirect(res, '/#err:' + encodeURIComponent(error));
        return;
      }
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      if (!code || !app.auth.checkState(state)) {
        redirect(res, '/#err:' + encodeURIComponent('Неверный state — начни вход заново'));
        return;
      }
      try {
        await app.auth.exchangeCode(code, app.port);
        app.logSystem(`Вход выполнен: ${app.auth.tokens.login}`, 'info');
        await app.startRuntime();
        redirect(res, '/#ok');
      } catch (e) {
        app.logSystem(`Ошибка входа: ${e.message}`, 'error');
        redirect(res, '/#err:' + encodeURIComponent(e.message));
      }
      return;
    }

    // ---------- OAuth «Вход как стример» (награды канала) ----------
    if (route === '/auth/broadcaster' && req.method === 'GET') {
      if (!app.isConfigured()) {
        redirect(res, '/#err:' + encodeURIComponent('Сначала заполни настройки приложения'));
        return;
      }
      redirect(res, app.broadcaster.beginAuth(app.port));
      return;
    }

    if (route === '/auth/broadcaster/callback' && req.method === 'GET') {
      const error = u.searchParams.get('error_description') || u.searchParams.get('error');
      if (error) {
        redirect(res, '/#err:' + encodeURIComponent(error));
        return;
      }
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      if (!code || !app.broadcaster.checkState(state)) {
        redirect(res, '/#err:' + encodeURIComponent('Неверный state — начни вход стримера заново'));
        return;
      }
      try {
        await app.broadcaster.exchangeCode(code, app.port);
        app.logSystem(`Вход как стример выполнен: ${app.broadcaster.tokens.login}`, 'info');
        if (app.state.running) await app.stopRuntime(); // пересобрать подписки: + награды канала
        await app.startRuntime();
        redirect(res, '/#ok:broadcaster');
      } catch (e) {
        app.logSystem(`Ошибка входа стримера: ${e.message}`, 'error');
        redirect(res, '/#err:' + encodeURIComponent(e.message));
      }
      return;
    }

    // ---------- OAuth «💾 Сохранение VOD» (YouTube Data API) ----------
    if (route === '/api/vod/auth' && req.method === 'GET') {
      if (!app.vod.hasCredentials()) {
        redirect(res, '/#voder:' + encodeURIComponent('Сначала заполни Client ID и Client Secret (Google Cloud) и нажми «Сохранить ID/Secret»'));
        return;
      }
      redirect(res, app.vod.beginAuth(app.port));
      return;
    }

    if (route === '/api/vod/oauth/callback' && req.method === 'GET') {
      const error = u.searchParams.get('error_description') || u.searchParams.get('error');
      if (error) {
        app.logSystem(`Подключение YouTube не выполнено: ${error}`, 'warn');
        redirect(res, '/#voder:' + encodeURIComponent(error));
        return;
      }
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      if (!code || !app.vod.checkState(state)) {
        redirect(res, '/#voder:' + encodeURIComponent('Неверный state — начни подключение YouTube заново'));
        return;
      }
      try {
        await app.vod.exchangeCode(code, app.port);
        app.logSystem(`YouTube подключён: ${app.vod.tokens?.channelTitle ?? 'канал'}`, 'info');
        redirect(res, '/#vodok');
      } catch (e) {
        app.logSystem(`Ошибка подключения YouTube: ${e.message}`, 'error');
        redirect(res, '/#voder:' + encodeURIComponent(e.message));
      }
      return;
    }

    // ---------- OAuth «💰 DonationAlerts» (полный OAuth 2.0: старые API-ключи не работают) ----------
    if (route === '/api/donations/da/auth' && req.method === 'GET') {
      if (!app.donaTimer.daHasCredentials()) {
        redirect(res, '/#daerr:' + encodeURIComponent('Сначала заполни Client ID и Client Secret (кабинет donationalerts.com → приложения) и нажми «💾 Сохранить» карточки'));
        return;
      }
      // PRE-FLIGHT: креды проверяем ДО ухода на чужой сайт — раньше invalid_client уносил
      // на authorize DA с сырой ошибкой. Сеть/таймаут не блокируют ({ok:true}, как раньше).
      const probe = await app.donaTimer.daProbeCredentials(app.port);
      if (!probe.ok) {
        app.logSystem(`DonationAlerts: креды приложения не приняты (проба перед подключением) — ${probe.error}`, 'warn');
        redirect(res, '/#daerr:' + encodeURIComponent(probe.error));
        return;
      }
      redirect(res, app.donaTimer.beginDaAuth(app.port));
      return;
    }

    if (route === '/api/donations/da/callback' && req.method === 'GET') {
      const error = u.searchParams.get('error_description') || u.searchParams.get('error');
      if (error) {
        app.logSystem(`Подключение DonationAlerts не выполнено: ${error}`, 'warn');
        redirect(res, '/#daerr:' + encodeURIComponent(error));
        return;
      }
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      if (!code || !app.donaTimer.checkDaState(state)) {
        redirect(res, '/#daerr:' + encodeURIComponent('Неверный state — начни подключение DonationAlerts заново'));
        return;
      }
      try {
        const t = await app.donaTimer.daExchangeCode(code, app.port);
        app.logSystem(`DonationAlerts подключён${t?.userLogin ? `: ${t.userLogin}` : ''}`, 'info');
        redirect(res, '/#daok');
      } catch (e) {
        app.logSystem(`Ошибка подключения DonationAlerts: ${e.message}`, 'error');
        redirect(res, '/#daerr:' + encodeURIComponent(e.message));
      }
      return;
    }

    // ---------- смайлы: /emoteimg?u=<url> — прокси-фолбэк для страницы /chat ----------
    if (route === '/emoteimg' && req.method === 'GET') {
      await handleEmoteImg(u, res, { app });
      return;
    }

    // ---------- свои значки ролей чат-виджета ----------
    if (route.startsWith('/chat-icon/') && req.method === 'GET') {
      const name = route.slice('/chat-icon/'.length);
      let body = null;
      if (/^[0-9a-f]{40}\.(png|gif|webp|jpg)$/.test(name)) { try { body = fs.readFileSync(path.join(CHAT_ICONS_DIR(), name)); } catch { /* нет такого */ } }
      const type = body && sniffImageType(body);
      if (!type) { send(res, 404, 'нет такого значка', { 'Content-Type': 'text/plain; charset=utf-8' }); return; }
      send(res, 200, body, { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' });
      return;
    }
    if (route === '/api/chat-icon' && req.method === 'POST') {
      const body = await readJsonBody(req, 720_000);
      sendJson(res, 200, { icon: saveChatIcon(body?.data) });
      return;
    }

    // ---------- API ----------
    if (route === '/api/state' && req.method === 'GET') {
      sendJson(res, 200, app.apiState());
      return;
    }

    // ---------- 📰 «Что нового»: CHANGELOG.md разобранный по версиям ----------
    if (route === '/api/changelog' && req.method === 'GET') {
      sendJson(res, 200, { entries: loadChangelog() });
      return;
    }

    // ---------- 💜 аватарка твич-стримера для карточек «Благодарностей»: 302 на CDN-картинку.
    // Мусор/юзер не найден/хелик недоступен (бот не залогинен) → тихий 404 без тела:
    // панель скрывает битую <img> через onerror, наружу ошибку не палит ----------
    if (route === '/api/avatar' && req.method === 'GET') {
      const login = sanitizeAvatarLogin(u.searchParams.get('login'));
      const kind = u.searchParams.get('kind') === 'banner' ? 'banner' : 'avatar';
      const url = login ? await resolveAvatarUrl(app, login, kind) : null;
      if (url) send(res, 302, '', { Location: url, 'Cache-Control': 'public, max-age=86400' });
      else send(res, 404, '');
      return;
    }

    // ---------- 🤖 журнал агента: хвост до 50 записей по кнопке/открытию вкладки ----------
    // Тяжёлее /api/state — панель дёргает его только при открытии вкладки «Агент»
    // и по кнопке «Обновить журнал», НЕ в poll(). seq = позиция с конца (для undoAt).
    if (route === '/api/agent/journal' && req.method === 'GET') {
      const limit = Math.max(1, Math.min(100, Number(u.searchParams.get('limit')) || 50));
      sendJson(res, 200, { entries: app.agentJournalTail(limit) });
      return;
    }

    // ---------- 🤖 MCP: реестр инструментов бота (JSON-RPC 2.0, Streamable HTTP) ----------
    // Авторизация: Bearer = settings.agent.mcpToken (генерится ботом при старте).
    // Ответы — всегда JSON-RPC (и ошибки); уведомления (без id) — 202 без тела.
    // Хост-гейт DNS-rebinding (выше) действует и здесь: только локальные Host.
    if (route === '/mcp') {
      if (req.method !== 'POST') { send(res, 405, 'method not allowed'); return; }
      try {
        const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
        const body = await readJsonBody(req, 500_000);
        const r = await app.mcp.handleRpc(body, { token });
        if (r.status === 202) { send(res, 202, '', { 'Content-Type': 'application/json' }); return; }
        sendJson(res, r.status, r.body);
      } catch (e) {
        // битое тело/JSON — честная JSON-RPC ошибка вместо пустого 500
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: `parse error: ${e?.message ?? e}` } });
      }
      return;
    }

    if (route === '/api/logs' && req.method === 'GET') {
      const chatAfter = Number(u.searchParams.get('chat') || 0) || 0;
      const eventsAfter = Number(u.searchParams.get('events') || 0) || 0;
      const systemAfter = Number(u.searchParams.get('system') || 0) || 0;
      sendJson(res, 200, {
        chat: app.logs.chat.since(chatAfter).slice(-100),
        events: app.logs.events.since(eventsAfter).slice(-100),
        system: app.logs.system.since(systemAfter).slice(-100),
      });
      return;
    }

    // ---------- 🎯 сборы: состояние для панели (с историей) и для виджета /goal (без) ----------
    if (route === '/api/goals' && req.method === 'GET') {
      sendJson(res, 200, app.goals.panelState());
      return;
    }
    if (route === '/api/goal/widget' && req.method === 'GET') {
      sendJson(res, 200, app.goals.widgetState());
      return;
    }

    if (route === '/api/settings' && req.method === 'GET') {
      // DA OAuth-токены (accessToken/refreshToken/expiresAt) панели не отдаются:
      // секреты только внутри сервера; статус подключения — в /api/state (donaTimer.daOAuth)
      sendJson(res, 200, stripDaTokensForPanel(app.settings));
      return;
    }

    if (route === '/api/settings' && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const r = app.saveSettings(body);
      // warnings (что не применилось) едут рядом с настройками — панель покажет тостом
      sendJson(res, 200, { ...stripDaTokensForPanel(app.settings), ...((r?.warnings?.length ?? 0) ? { warnings: r.warnings } : {}) });
      return;
    }

    // ---------- 🗣 озвучка Silero: установка GramJS, вход в Telegram, тест ----------
    // Секреты (api_hash, сессия, код, пароль) наружу не отдаются: status() — только факты.
    if (route === '/api/tts/status' && req.method === 'GET') {
      sendJson(res, 200, app.ttsSilero.status());
      return;
    }
    if (route === '/api/tts/install' && req.method === 'POST') {
      const r = app.ttsSilero.startInstall(); // команда npm — константа, ввод панели не участвует
      sendJson(res, r.ok ? 200 : 409, { ...r, status: app.ttsSilero.status() });
      return;
    }
    if (route === '/api/tts/uninstall' && req.method === 'POST') {
      const r = await app.ttsSilero.startUninstall(); // команда npm — константа
      sendJson(res, r.ok ? 200 : 409, { ...r, status: app.ttsSilero.status() });
      return;
    }
    if (route === '/api/tts/login/start' && req.method === 'POST') {
      const body = await readJsonBody(req, 4_000);
      const r = await app.ttsSilero.loginStart({ apiId: body?.apiId, apiHash: body?.apiHash, phone: body?.phone });
      sendJson(res, r.ok ? 200 : 400, r);
      return;
    }
    if (route === '/api/tts/login/code' && req.method === 'POST') {
      const body = await readJsonBody(req, 4_000);
      const r = await app.ttsSilero.loginCode(body?.code);
      sendJson(res, r.ok ? 200 : 400, r);
      return;
    }
    if (route === '/api/tts/login/password' && req.method === 'POST') {
      const body = await readJsonBody(req, 4_000);
      const r = await app.ttsSilero.loginPassword(body?.password);
      sendJson(res, r.ok ? 200 : 400, r);
      return;
    }
    if (route === '/api/tts/logout' && req.method === 'POST') {
      sendJson(res, 200, await app.ttsSilero.logout());
      return;
    }
    if (route === '/api/tts/test' && req.method === 'POST') {
      const body = await readJsonBody(req, 4_000);
      const r = await app.ttsSilero.test(String(body?.text ?? '').slice(0, 300)); // VTS P.O.G. — асинхронно
      sendJson(res, r.ok ? 200 : 400, r);
      return;
    }

    if (route === '/api/commands' && req.method === 'GET') {
      // defaultPrefix/reserved — для живой проверки триггеров в редакторе панели
      sendJson(res, 200, {
        custom: app.commands.list(),
        builtins: app.commands.builtinInfo(),
        defaultPrefix: app.commands.px,
        reserved: app.commands.reservedNames?.() ?? [],
      });
      return;
    }

    if (route === '/api/commands' && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const saved = app.commands.upsert(body);
      sendJson(res, 200, { ok: true, command: saved });
      return;
    }

    if (route === '/api/commands' && req.method === 'DELETE') {
      const name = u.searchParams.get('name') || '';
      const removed = app.commands.remove(name);
      sendJson(res, 200, { ok: true, removed });
      return;
    }

    // 🔗 общий чат: источники сообщений бота + галочки «только на своём канале»
    if (route === '/api/shared-chat/sources' && req.method === 'GET') {
      sendJson(res, 200, buildSharedChatSources({ commands: app.commands, modules: app.modules, settings: app.settings }));
      return;
    }

    if (route === '/api/wordofday' && req.method === 'GET') {
      sendJson(res, 200, { wod: app.processor.wodState() });
      return;
    }

    // 🤖 баллы канала Twitch (Channel Points), накопленные ботом: карточка на дашборде.
    // Только чтение; GraphQL Твича может отказать — тогда честный { error } без падения.
    if (route === '/api/bot/points' && req.method === 'GET') {
      try {
        sendJson(res, 200, await app.botPoints());
      } catch (e) {
        sendJson(res, 200, { error: app.humanizeError(e) });
      }
      return;
    }

    if (route === '/api/songs' && req.method === 'GET') {
      sendJson(res, 200, app.songs.state());
      return;
    }

    if (route === '/api/songs' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const op = String(body?.op || '');
      // 'ended' и 'hello' звонит плеер с /music; остальное — панель
      let r;
      if (op === 'ended') r = app.songs.ended(body?.id ? String(body.id) : null);
      else if (op === 'remove') r = app.songs.removeAt(body.index);
      else if (op === 'hello') r = { ok: true };
      else if (op === 'test') r = app.songs.test();
      else if (op === 'blacklist-add') {
        r = await app.songs.blacklistAdd(String(body?.url || ''));
        if (!r.error) app.saveSettings({}); // ЧС живёт в настройках — фиксируем на диск
      }
      else if (op === 'blacklist-remove') {
        r = app.songs.blacklistRemove(String(body?.id || ''));
        if (!r.error) app.saveSettings({});
      }
      else {
        const e = new Error(`Неизвестное действие: ${op || '(пусто)'}`);
        e.status = 400; // раньше падало в общий catch как 500 (№18)
        throw e;
      }
      sendJson(res, 200, r);
      return;
    }

    // сброс входа стримера (карточка «👑 Награды канала»)
    if (route === '/api/broadcaster/logout' && req.method === 'POST') {
      try {
        await app.broadcasterLogout();
        sendJson(res, 200, { ok: true });
      } catch (e) {
        sendJson(res, 400, { error: app.humanizeError(e) });
      }
      return;
    }

    // ---------- цитаты (карточка на вкладке «Команды») ----------
    if (route === '/api/quotes' && req.method === 'GET') {
      const limit = Math.max(1, Math.min(500, Number(u.searchParams.get('limit')) || 100));
      sendJson(res, 200, { quotes: app.quotes.list({ limit }) });
      return;
    }

    if (route === '/api/quotes' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const text = String(body?.text || '').trim();
      if (!text) {
        sendJson(res, 400, { error: 'Пустой текст цитаты' });
        return;
      }
      sendJson(res, 200, { ok: true, quote: app.quotes.add('Панель', text, String(body?.author || '')) });
      return;
    }

    if (route === '/api/quotes' && req.method === 'DELETE') {
      const removed = app.quotes.remove(Number(u.searchParams.get('id')));
      if (!removed) {
        sendJson(res, 404, { error: 'Цитаты с таким номером нет' });
        return;
      }
      sendJson(res, 200, { ok: true, removed });
      return;
    }

    // 🧩 страницы модулей: /m/<модуль> и /m/<модуль>/<страница> (поле pages модуля)
    if (route.startsWith('/m/') && req.method === 'GET') {
      const [, , modName = '', pageName = ''] = route.split('/');
      let r = null;
      try { r = await app.modules?.page?.(decodeURIComponent(modName), decodeURIComponent(pageName), { query: Object.fromEntries(u.searchParams) }); } catch { r = null; }
      if (!r) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('нет такой страницы модуля (или модуль выключен)');
        return;
      }
      res.writeHead(r.status, { 'Content-Type': r.type, 'Cache-Control': 'no-store' });
      res.end(r.body);
      return;
    }

    if (route === '/api/modules' && req.method === 'GET') {
      sendJson(res, 200, { modules: app.modules.list() });
      return;
    }

    // 🧬 модули ИИ «на рассмотрении» (data/module-pending): ПОЛНЫЙ код для панели.
    // Установка/удаление — экшены modulepending-install / modulepending-delete.
    if (route === '/api/modules/pending' && req.method === 'GET') {
      sendJson(res, 200, { pending: app.moduleWriter?.pendingList?.() ?? [] });
      return;
    }

    if (route === '/api/modules' && req.method === 'PUT') {
      const body = await readJsonBody(req);
      const name = String(body?.name || '');
      if (!name) {
        sendJson(res, 400, { error: 'Укажи имя модуля' });
        return;
      }
      if (body?.settings && typeof body.settings === 'object') {
        app.modules.updateSettings(name, body.settings);
      }
      if (body?.enabled !== undefined) {
        app.modules.setEnabled(name, body.enabled !== false);
      }
      sendJson(res, 200, { ok: true, modules: app.modules.list() });
      return;
    }

    if (route === '/api/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      await app.onConfigSaved(body);
      sendJson(res, 200, { ok: true, state: app.apiState() });
      return;
    }

    if (route === '/api/logout' && req.method === 'POST') {
      await app.stopRuntime();
      app.auth.logout();
      app.logSystem('Токены сброшены — войдите заново', 'warn');
      sendJson(res, 200, { ok: true });
      return;
    }

    if (route === '/api/pinned' && req.method === 'GET') {
      sendJson(res, 200, { pinned: await app.getPinned(u.searchParams.get('channel')) });
      return;
    }

    if (route.startsWith('/api/actions/') && req.method === 'POST') {
      const body = await readJsonBody(req);
      const action = route.slice('/api/actions/'.length);
      try {
        const result = await app.runAction(action, body);
        sendJson(res, 200, { ok: true, ...result });
      } catch (e) {
        sendJson(res, e.status || 400, { error: app.humanizeError(e) });
      }
      return;
    }

    // webhook донатов таймера: HMAC-SHA256 подпись проверяется в donatimer.js
    // (секрет из настроек donations[source].webhookSecret; ?source=donatex|da|donatepay;
    // путь — константа DONATION_WEBHOOK_PATH, её же панель показывает юзеру в кабинете сервиса)
    if (route === DONATION_WEBHOOK_PATH && req.method === 'POST') {
      const source = String(u.searchParams.get('source') || 'donatex');
      const signature = String(req.headers['x-hub-signature'] || req.headers['x-donatex-signature'] || req.headers['x-signature'] || '');
      const raw = await readRawBody(req);
      try {
        const result = await app.donaTimer.handleWebhook({ source, rawBody: raw, signature });
        const status = result?.error === 'bad signature' ? 401 : (result?.error === 'timer disabled' ? 403 : 200);
        sendJson(res, status, result);
      } catch (e) {
        sendJson(res, 400, { error: app.humanizeError(e) });
      }
      return;
    }

    // 💰 состояние очереди алертов донатов (пауза, есть ли что повторить): панель и
    // оверлей (после переподключения узнаёт, стоит ли пауза). Только чтение
    if (route === '/api/donatealerts/state' && req.method === 'GET') {
      sendJson(res, 200, app.donateAlerts?.state?.() ?? { paused: false, hasLast: false });
      return;
    }

    // 💰 импорт алертов донатов: файл (data — текст) ИЛИ открытая ссылка (url).
    // Скачивает сервер через httpRequest (учитывает прокси из настроек), лимит
    // 512 КБ, схема строго наша (twitch-bot-donate-alert(s)) — мусор → внятный отказ
    if (route === '/api/donatealerts/import' && req.method === 'POST') {
      const body = await readJsonBody(req, 1_000_000);
      const url = String(body?.url || '').trim();
      let data = body?.data;
      if (url && data) { sendJson(res, 400, { error: 'Или ссылка, или файл — выбери что-то одно' }); return; }
      if (url) {
        let target;
        try { target = new URL(url); } catch { sendJson(res, 400, { error: 'Ссылка не понятная — проверь её' }); return; }
        if (target.protocol !== 'https:' && target.protocol !== 'http:') {
          sendJson(res, 400, { error: 'Поддерживаются только http/https ссылки' });
          return;
        }
        let r;
        try { r = await httpRequest(url, { proxy: app.settings?.proxy, timeoutMs: 15_000, maxBytes: IMPORT_MAX_BYTES }); }
        catch (e) { sendJson(res, 400, { error: `Не смогла скачать по ссылке: ${e.message}` }); return; }
        if (r.status !== 200) { sendJson(res, 400, { error: `По ссылке ответ HTTP ${r.status}` }); return; }
        const contentLength = Number(r.headers?.['content-length']);
        if (Number.isFinite(contentLength) && contentLength > IMPORT_MAX_BYTES) {
          sendJson(res, 413, { error: 'Файл по ссылке больше 512 КБ' });
          return;
        }
        data = String(r.body ?? '');
      }
      const text = String(data ?? '');
      if (!text.trim()) { sendJson(res, 400, { error: 'Пустой импорт' }); return; }
      if (!importBytesFit(text)) { sendJson(res, 413, { error: 'Импорт больше 512 КБ — алерты столько не весят' }); return; }
      let parsed;
      try { parsed = JSON.parse(text); } catch { sendJson(res, 400, { error: 'Это не JSON — проверь файл или ссылку' }); return; }
      const v = validateImportSchema(parsed);
      if (v.error) { sendJson(res, 400, { error: v.error }); return; }
      app.logs.system.push({ level: 'info', message: `Импорт алертов донатов: принят(о) ${v.alerts.length} шт.` });
      sendJson(res, 200, v);
      return;
    }

    if (route === '/api/followage' && req.method === 'GET') {      const user = u.searchParams.get('user') || '';
      try {
        const result = await app.followage(user, u.searchParams.get('channel'));
        sendJson(res, 200, result);
      } catch (e) {
        sendJson(res, 400, { error: app.humanizeError(e) });
      }
      return;
    }

    sendJson(res, 404, { error: 'Не найдено' });
  }

  return server;
}
