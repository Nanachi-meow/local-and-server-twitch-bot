// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🎯 Сборы: СВОИ виджеты цели (HTML/CSS/JS хозяйки) — /goal/w/<имя>/.
 *
 * Хранение: data/goal-widgets/<имя>/ (имя [a-z0-9_-]{1,40}), вход — index.html,
 * рядом ассеты (картинки/звуки/шрифты/css/js/json). Лимиты — GOAL_WIDGET_LIMITS.
 *
 * Безопасность (почему так, а не иначе):
 *   • Страницы и файлы /goal/w/… отдаются с заголовком
 *     `Content-Security-Policy: sandbox allow-scripts` — документ живёт в
 *     «непрозрачном» origin (null): скрипты виджета работают, но для браузера это
 *     ЧУЖОЙ сайт. Значит: ответы /api/* он прочитать не может (нет CORS), а любой
 *     изменяющий запрос (POST/PUT/DELETE) приходит с `Origin: null` /
 *     `Sec-Fetch-Site: cross-site` — его режет CSRF-гард сервера (csrfRejectReason).
 *     Навигация верхнего окна, попапы, формы — запрещены песочницей (нет allow-*).
 *   • Данные виджет получает только через read-only адреса /goal/wapi/state и
 *     /goal/wapi/feed (SSE) с `Access-Control-Allow-Origin: *` — GET-only, без
 *     cookies/учёток: EventSource из null-origin к тому же хосту с CORS `*` работает.
 *     Отдают только то, что и так видно на стриме: название/суммы/вехи/последний
 *     донат + значения настроек виджета. Никаких токенов и настроек бота.
 *   • Файлы виджета тоже с CORS `*` — иначе из null-origin не загрузятся
 *     `<script type="module">`, шрифты @font-face и fetch('./data.json').
 *   • Путь к файлу: каждая часть проверяется (safeWidgetRelPath: без «..», без
 *     скрытых, только разрешённые расширения), итог обязан лежать внутри папки
 *     виджета, симлинки не отдаются. `X-Content-Type-Options: nosniff` везде.
 *   • Хост-гейт DNS-rebinding и CSRF-гард server.js работают до этого модуля.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_DIR, ROOT, PUBLIC_DIR } from '../store.js';
import { goalPercent, goalMilestonesCrossed, goalImageName } from '../public/goal-render.js';
import { sanitizeGoalRates } from './goal-sources.js';
import { goalDocsPageHtml } from './goal-docs.js';

export const GOAL_WIDGETS_DIR = path.join(DATA_DIR, 'goal-widgets');
export const GOAL_WIDGET_LIMITS = Object.freeze({
  fileBytes: 5 * 1024 * 1024,     // один файл
  widgetBytes: 30 * 1024 * 1024,  // весь виджет
  widgets: 30,                    // виджетов всего
  files: 300,                     // файлов в виджете
  depth: 5,                       // вложенность папок
  fields: 40,                     // объявленных настроек
});
export const GOAL_WIDGET_CSP = 'sandbox allow-scripts';
export const GOAL_WIDGET_FIELD_TYPES = ['color', 'text', 'number', 'range', 'checkbox', 'select', 'image'];

/** Расширение → Content-Type (только это и отдаётся/принимается). */
export const GOAL_WIDGET_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
});
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);

const NAME_RE = /^[a-z0-9_-]{1,40}$/;
/** Имя виджета: строчная латиница, цифры, _ и -, до 40 символов. */
export function isValidWidgetName(v) {
  return typeof v === 'string' && NAME_RE.test(v);
}

/** Имя из имени файла/папки: «Моя Колба.html» → «moya-kolba» (кириллица — транслитом). */
const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
export function suggestWidgetName(raw) {
  const base = String(raw ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').toLowerCase();
  const s = [...base].map((ch) => (TRANSLIT[ch] ?? ch)).join('')
    .replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  return s || 'widget';
}

/** Тип файла по расширению или null (не отдаём/не принимаем). */
export function widgetFileType(rel) {
  return GOAL_WIDGET_TYPES[path.extname(String(rel ?? '')).toLowerCase()] ?? null;
}

const SEG_RE = /^[\p{L}\p{N}_][\p{L}\p{N}._ ()-]{0,99}$/u;
/**
 * Относительный путь внутри виджета → нормальная форма «img/bg.png» или null.
 * Без «..»/«.», без скрытых и пустых частей, без обратных слэшей/двоеточий/NUL,
 * глубина ≤ 5, расширение — из списка GOAL_WIDGET_TYPES.
 */
export function safeWidgetRelPath(raw) {
  const s = String(raw ?? '');
  if (!s || s.length > 400 || /[\\:\0]/.test(s)) return null;
  const parts = s.split('/');
  if (parts.length > GOAL_WIDGET_LIMITS.depth) return null;
  for (const p of parts) {
    if (!p || p === '.' || p === '..' || p.startsWith('.') || !SEG_RE.test(p) || p.endsWith(' ') || p.endsWith('.')) return null;
  }
  const rel = parts.join('/');
  return widgetFileType(rel) ? rel : null;
}

/** Полный путь файла виджета или null: проверка части пути + «внутри папки» + не симлинк. */
export function resolveWidgetFile(name, relRaw, baseDir = GOAL_WIDGETS_DIR) {
  if (!isValidWidgetName(name)) return null;
  const rel = safeWidgetRelPath(relRaw);
  if (!rel) return null;
  const dir = path.resolve(baseDir, name);
  const full = path.resolve(dir, ...rel.split('/'));
  if (!full.startsWith(dir + path.sep)) return null;
  try {
    // каждый шаг пути — не симлинк (подложенная ссылка наружу не отдаётся)
    let cur = dir;
    if (fs.lstatSync(cur).isSymbolicLink()) return null;
    for (const p of rel.split('/')) {
      cur = path.join(cur, p);
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
    }
    return fs.statSync(full).isFile() ? full : null;
  } catch {
    return null;
  }
}

// ---------------- объявленные настройки виджета ----------------
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
const finite = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null && v !== true && v !== false ? Number(v) : d);

/** Значение картинки: '' | «/media/<файл>» (overlay-media) | путь к картинке внутри виджета. */
export function sanitizeWidgetImage(v, files = null) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (s.startsWith('/media/')) {
    const n = goalImageName(s.slice('/media/'.length));
    return n && n === s.slice('/media/'.length) ? s : null;
  }
  const rel = safeWidgetRelPath(s);
  if (!rel || !IMAGE_EXTS.has(path.extname(rel).toLowerCase())) return null;
  if (Array.isArray(files) && !files.includes(rel)) return null;
  return rel;
}

/** Одно поле объявления → нормальная форма или строка-ошибка. */
function normalizeField(raw) {
  if (!raw || typeof raw !== 'object') return 'поле — не объект';
  const key = String(raw.key ?? '');
  if (!KEY_RE.test(key) || BAD_KEYS.has(key)) return `ключ «${cleanText(key, 40)}»: латиница/цифры/_ , до 40 символов`;
  const type = String(raw.type ?? '');
  if (!GOAL_WIDGET_FIELD_TYPES.includes(type)) return `«${key}»: неизвестный тип «${cleanText(type, 20)}» (есть: ${GOAL_WIDGET_FIELD_TYPES.join('/')})`;
  const f = { key, type, label: cleanText(raw.label, 80) || key };
  if (raw.hint) f.hint = cleanText(raw.hint, 200);
  switch (type) {
    case 'color':
      f.default = COLOR_RE.test(String(raw.default ?? '')) ? String(raw.default).toLowerCase() : '#ffffff';
      break;
    case 'text':
      f.maxLength = Math.max(1, Math.min(1000, Math.floor(finite(raw.maxLength, 200))));
      f.default = cleanText(raw.default, f.maxLength);
      break;
    case 'number':
    case 'range': {
      let min = finite(raw.min, type === 'range' ? 0 : -1e9);
      let max = finite(raw.max, type === 'range' ? 100 : 1e9);
      if (min > max) [min, max] = [max, min];
      f.min = min;
      f.max = max;
      const step = finite(raw.step, type === 'range' ? 1 : 0);
      if (step > 0) f.step = step;
      f.default = Math.max(min, Math.min(max, finite(raw.default, Math.max(min, Math.min(max, 0)))));
      if (raw.unit) f.unit = cleanText(raw.unit, 12);
      break;
    }
    case 'checkbox':
      f.default = raw.default === true;
      break;
    case 'select': {
      const seen = new Set();
      f.options = (Array.isArray(raw.options) ? raw.options : []).slice(0, 50).map((o) => (o && typeof o === 'object'
        ? { value: cleanText(o.value, 100), label: cleanText(o.label ?? o.value, 80) }
        : { value: cleanText(o, 100), label: cleanText(o, 80) }))
        .filter((o) => o.value !== '' && !seen.has(o.value) && seen.add(o.value));
      if (!f.options.length) return `«${key}»: у select нет вариантов (options)`;
      f.default = f.options.some((o) => o.value === String(raw.default)) ? String(raw.default) : f.options[0].value;
      break;
    }
    case 'image':
      f.default = sanitizeWidgetImage(raw.default) ?? '';
      break;
    default:
      break;
  }
  return f;
}

const DECL_RE = /<script\b[^>]*\bid\s*=\s*["']?goal-widget-settings["']?[^>]*>([\s\S]*?)<\/script\s*>/i;
/**
 * Блок `<script type="application/json" id="goal-widget-settings">{"fields":[…]}</script>`
 * из HTML виджета → { fields, errors }. Нет блока — пустой список без ошибок.
 * Битые поля пропускаются с человеческой ошибкой, дубли ключей — тоже.
 */
export function parseWidgetSettingsDecl(html) {
  const m = DECL_RE.exec(String(html ?? ''));
  if (!m) return { fields: [], errors: [] };
  let decl;
  try { decl = JSON.parse(m[1]); } catch (e) { return { fields: [], errors: [`блок настроек — не JSON: ${cleanText(e.message, 120)}`] }; }
  const list = Array.isArray(decl) ? decl : Array.isArray(decl?.fields) ? decl.fields : null;
  if (!list) return { fields: [], errors: ['в блоке настроек нет массива "fields"'] };
  const fields = [];
  const errors = [];
  const keys = new Set();
  for (const raw of list) {
    if (fields.length >= GOAL_WIDGET_LIMITS.fields) { errors.push(`настроек больше ${GOAL_WIDGET_LIMITS.fields} — лишние отброшены`); break; }
    const f = normalizeField(raw);
    if (typeof f === 'string') { errors.push(f); continue; }
    if (keys.has(f.key)) { errors.push(`ключ «${f.key}» повторяется — оставлен первый`); continue; }
    keys.add(f.key);
    fields.push(f);
  }
  return { fields, errors };
}

/** Значение одного поля (мусор → undefined, вызывающий берёт default). */
function coerceValue(f, v, files) {
  if (v === undefined || v === null) return undefined;
  switch (f.type) {
    case 'color': return COLOR_RE.test(String(v)) ? String(v).toLowerCase() : undefined;
    case 'text': return typeof v === 'string' || typeof v === 'number' ? cleanText(v, f.maxLength ?? 200) : undefined;
    case 'number':
    case 'range': {
      const n = finite(v, NaN);
      return Number.isFinite(n) ? Math.max(f.min, Math.min(f.max, n)) : undefined;
    }
    case 'checkbox': return typeof v === 'boolean' ? v : undefined;
    case 'select': return f.options.some((o) => o.value === String(v)) ? String(v) : undefined;
    case 'image': return sanitizeWidgetImage(v, files) ?? undefined;
    default: return undefined;
  }
}

/** Сохранённые значения настроек против объявления: только известные ключи, клампы, мусор → default. */
export function sanitizeWidgetValues(fields, raw, files = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const f of Array.isArray(fields) ? fields : []) {
    const v = Object.prototype.hasOwnProperty.call(src, f.key) ? coerceValue(f, src[f.key], files) : undefined;
    out[f.key] = v === undefined ? f.default : v;
  }
  return out;
}

/** Адрес файла виджета (для картинок из настроек): /goal/w/<имя>/<путь>. */
export function widgetAssetUrl(name, rel) {
  return `/goal/w/${name}/${String(rel).split('/').map(encodeURIComponent).join('/')}`;
}

/** Значения для GoalWidget.settings: картинки виджета — абсолютными адресами. */
export function widgetSettingsForClient(name, fields, values) {
  const v = sanitizeWidgetValues(fields, values);
  for (const f of fields) {
    if (f.type === 'image' && v[f.key] && !String(v[f.key]).startsWith('/media/')) v[f.key] = widgetAssetUrl(name, v[f.key]);
  }
  return v;
}

// ---------------- данные для виджета ----------------
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
/**
 * Цель → данные GoalWidget (событие update). Та же форма, что строит демо-режим
 * клиента (goal-widget-api.js). milestones — вехи дизайна внутри цели (≥ цели — не веха).
 */
export function buildGoalWidgetData(goal, { milestones = [], now = Date.now(), lastDonation = null, defaultGoalId = null, enabled = true } = {}) {
  if (!goal) return null;
  const target = round2(goal.target);
  const collected = round2(goal.collected);
  const percent = target > 0 ? round2((collected / target) * 100) : 0;
  const ms = (Array.isArray(milestones) ? milestones : [])
    .filter((m) => Number(m?.amount) > 0 && (!(target > 0) || Number(m.amount) < target))
    .map((m) => ({ amount: round2(m.amount), label: String(m.label ?? ''), reached: collected >= Number(m.amount) }));
  const next = ms.find((m) => !m.reached) ?? null;
  const endAt = goal.endAt ?? null;
  return {
    goalId: String(goal.id ?? ''),
    title: String(goal.title ?? ''),
    collected,
    target,
    percent,
    percentClamped: Math.max(0, Math.min(100, percent)),
    percentFloor: goalPercent(collected, target),
    currency: '₽',
    remainingSec: endAt ? Math.max(0, Math.floor((endAt - now) / 1000)) : null,
    startAt: goal.startAt ?? null,
    endAt,
    endedAt: goal.endedAt ?? null,
    active: goal.active === true,
    enabled: enabled === true,
    isDefault: Boolean(defaultGoalId) && goal.id === defaultGoalId,
    reached: target > 0 && collected >= target,
    milestones: ms,
    nextMilestone: next ? { amount: next.amount, label: next.label, left: round2(next.amount - collected) } : null,
    lastDonation: lastDonation ? {
      user: String(lastDonation.user ?? ''), amount: round2(lastDonation.amount), message: String(lastDonation.message ?? ''), source: lastDonation.source ?? 'donation',
    } : null,
    serverNow: now,
  };
}

// ---------------- папка виджетов: список, метаданные ----------------
/** Все файлы виджета (относительные пути), без симлинков/скрытых/чужих расширений. */
export function walkWidgetFiles(dir) {
  const out = [];
  let size = 0;
  const walk = (abs, rel, depth) => {
    if (depth > GOAL_WIDGET_LIMITS.depth || out.length > GOAL_WIDGET_LIMITS.files) return;
    let list = [];
    try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(abs, e.name), r, depth + 1);
      else if (e.isFile() && safeWidgetRelPath(r)) {
        out.push(r);
        try { size += fs.statSync(path.join(abs, e.name)).size; } catch { /* пропал на ходу */ }
      }
    }
  };
  walk(dir, '', 1);
  return { files: out.sort(), size };
}

const metaCache = new Map(); // name → { mtime, meta }
/** Объявленные настройки и файлы виджета (кэш по mtime index.html). null — виджета нет. */
export function readWidgetMeta(name, baseDir = GOAL_WIDGETS_DIR) {
  if (!isValidWidgetName(name)) return null;
  const dir = path.join(baseDir, name);
  const index = path.join(dir, 'index.html');
  let st;
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) return null;
    st = fs.statSync(index);
    if (!st.isFile()) return null;
  } catch { return null; }
  const key = `${baseDir}|${name}`;
  const hit = metaCache.get(key);
  if (hit && hit.mtime === st.mtimeMs && hit.at > Date.now() - 5_000) return hit.meta;
  let html = '';
  try { html = st.size <= GOAL_WIDGET_LIMITS.fileBytes ? fs.readFileSync(index, 'utf8') : ''; } catch { /* нет — пусто */ }
  const decl = parseWidgetSettingsDecl(html);
  const { files, size } = walkWidgetFiles(dir);
  const title = (/<title[^>]*>([^<]{0,120})<\/title>/i.exec(html)?.[1] ?? '').trim();
  const meta = { name, title, fields: decl.fields, errors: decl.errors, files, size, mtime: st.mtimeMs };
  metaCache.set(key, { mtime: st.mtimeMs, at: Date.now(), meta });
  return meta;
}

export function listWidgetNames(baseDir = GOAL_WIDGETS_DIR) {
  try {
    return fs.readdirSync(baseDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && isValidWidgetName(e.name) && fs.existsSync(path.join(baseDir, e.name, 'index.html')))
      .map((e) => e.name).sort();
  } catch { return []; }
}

/** Имя своего виджета для рамки 🎯 общего оверлея: '' — встроенный (и если виджета уже нет). */
export function overlayWidgetName(cfg, baseDir = GOAL_WIDGETS_DIR) {
  const n = cfg?.overlayWidget;
  return isValidWidgetName(n) && readWidgetMeta(n, baseDir) ? n : '';
}

/** Настройки виджета для клиента: значения из settings.donationGoals.customWidgets[имя]. */
export function widgetClientSettings(cfg, name, baseDir = GOAL_WIDGETS_DIR) {
  const meta = readWidgetMeta(name, baseDir);
  if (!meta) return {};
  return widgetSettingsForClient(name, meta.fields, cfg?.customWidgets?.[name]);
}

// ---------------- merge-слой (settings-merge.js → mergeDonationGoals) ----------------
/**
 * Свои виджеты и курсы в settings.donationGoals:
 *   customWidgets: { <имя>: {ключ: значение} | null (удалить) } — по именам, значения
 *     проходят объявление виджета с диска (sanitizeWidgetValues);
 *   overlayWidget: '' | <имя> — что показывает рамка 🎯 общего оверлея;
 *   rates: { subRub, bitsRubPer100, pointsRubPer1000 } — 0 = выкл.
 * Незнакомые ключи не трогаются; readMeta — подмена для самотеста.
 */
export function mergeGoalWidgetSettings(cur, a, { readMeta = (n) => readWidgetMeta(n) } = {}) {
  if (!a || typeof a !== 'object') return;
  if (a.rates !== undefined && a.rates !== null && typeof a.rates === 'object') {
    cur.rates = sanitizeGoalRates({ ...(cur.rates ?? {}), ...a.rates });
  }
  if (a.overlayWidget !== undefined) cur.overlayWidget = isValidWidgetName(a.overlayWidget) ? a.overlayWidget : '';
  if (a.customWidgets && typeof a.customWidgets === 'object' && !Array.isArray(a.customWidgets)) {
    const next = { ...(cur.customWidgets && typeof cur.customWidgets === 'object' ? cur.customWidgets : {}) };
    for (const [k, v] of Object.entries(a.customWidgets).slice(0, GOAL_WIDGET_LIMITS.widgets * 2)) {
      if (!isValidWidgetName(k)) continue;
      if (v === null) { delete next[k]; continue; }
      if (typeof v !== 'object' || Array.isArray(v)) continue;
      const meta = readMeta(k);
      if (!meta) continue; // виджета нет на диске — значения не к чему привязать
      next[k] = sanitizeWidgetValues(meta.fields, v, meta.files);
    }
    cur.customWidgets = next;
  }
}

// ---------------- HTML виджета: загрузчик данных ----------------
/** JSON для вставки в <script>: без «</script>», U+2028/2029. */
export function jsonForScript(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/**
 * Вставка в HTML виджета: стартовые данные (имя, настройки) и — если автор сам не
 * подключил — клиент /goal-widget-api.js. Сразу после <head> (до скриптов автора),
 * без <head> — после <html>, иначе в самое начало.
 */
export function injectWidgetBoot(html, boot) {
  const s = String(html ?? '');
  const hasApi = /<script\b[^>]*\bsrc\s*=\s*["']?[^"'>]*goal-widget-api\.js/i.test(s);
  const tag = `<script>window.__GOAL_WIDGET_BOOT__=${jsonForScript(boot)};</script>${hasApi ? '' : '<script src="/goal-widget-api.js"></script>'}`;
  const head = /<head\b[^>]*>/i.exec(s);
  if (head) return s.slice(0, head.index + head[0].length) + tag + s.slice(head.index + head[0].length);
  const htmlTag = /<html\b[^>]*>/i.exec(s);
  if (htmlTag) return s.slice(0, htmlTag.index + htmlTag[0].length) + tag + s.slice(htmlTag.index + htmlTag[0].length);
  return tag + s;
}

// ---------------- лента своих виджетов (SSE, read-only) ----------------
const FEED_MAX_CLIENTS = 100;
/** Снимок для одного клиента: цель (закреплённая ?goal= или по умолчанию) → данные. */
function feedSnapshot(mgr, c) {
  const cfg = mgr.cfg();
  const enabled = cfg.enabled === true;
  const goal = c.goalId ? mgr.get(c.goalId) : mgr.defaultGoal();
  const data = enabled && goal ? buildGoalWidgetData(goal, {
    milestones: mgr.design().milestones, now: mgr.now(), lastDonation: mgr.lastIncome?.(goal) ?? null,
    defaultGoalId: mgr._state?.defaultGoalId ?? null, enabled,
  }) : null;
  return { data, enabled, overlayWidget: overlayWidgetName(cfg), settings: c.widget ? widgetClientSettings(cfg, c.widget) : {} };
}

export const goalWidgetFeed = {
  clients: new Set(),
  mgr: null,

  _send(c, obj) {
    try { c.res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { this.clients.delete(c); }
  },

  /** Новый клиент: сразу init (настройки + данные), дальше — события broadcast. */
  attach(res, { widget = '', goalId = '' } = {}) {
    if (this.clients.size >= FEED_MAX_CLIENTS) return null;
    const c = { res, widget: isValidWidgetName(widget) ? widget : '', goalId: String(goalId ?? '').slice(0, 40), settingsKey: '' };
    this.clients.add(c);
    if (this.mgr) {
      const s = feedSnapshot(this.mgr, c);
      c.settingsKey = JSON.stringify(s.settings);
      this._send(c, { type: 'init', ...s });
    }
    return c;
  },
  detach(c) { this.clients.delete(c); },

  /** Каждый пуш сборов (GoalsManager.push): update всем, плюс donation/milestone/reached своей цели. */
  broadcast(mgr, extra = {}) {
    this.mgr = mgr;
    if (!this.clients.size) return;
    for (const c of [...this.clients]) {
      const s = feedSnapshot(mgr, c);
      const sk = JSON.stringify(s.settings);
      if (sk !== c.settingsKey) { c.settingsKey = sk; this._send(c, { type: 'settings', settings: s.settings }); }
      this._send(c, { type: 'update', data: s.data, enabled: s.enabled, overlayWidget: s.overlayWidget });
      if (!s.data) continue;
      const gain = extra?.gain;
      if (gain && gain.goalId === s.data.goalId && gain.delta > 0) {
        if (gain.source !== 'manual') {
          this._send(c, { type: 'donation', donation: { user: gain.user, amount: gain.amount, message: gain.message, delta: gain.delta, source: gain.source }, data: s.data });
        }
        for (const x of goalMilestonesCrossed(gain.before, gain.after, mgr.design().milestones, s.data.target)) {
          this._send(c, x.kind === 'goal'
            ? { type: 'reached', reached: { amount: x.amount, test: false }, data: s.data }
            : { type: 'milestone', milestone: { amount: x.amount, label: x.label }, data: s.data });
        }
      }
      if (extra?.test && Array.isArray(extra.celebrate) && (!extra.goalId || extra.goalId === s.data.goalId)) {
        this._send(c, { type: 'reached', reached: { amount: s.data.target, test: true }, data: s.data });
      }
    }
  },
};

// ---------------- загрузка из панели (staging → commit) ----------------
const STAGING_DIR = () => path.join(GOAL_WIDGETS_DIR, '.staging');
const uploads = new Map(); // token → { name, replace, dir, size, files:Set, at }

function pruneUploads() {
  const cut = Date.now() - 30 * 60_000;
  for (const [t, u] of uploads) {
    if (u.at < cut) { try { fs.rmSync(u.dir, { recursive: true, force: true }); } catch { /* ок */ } uploads.delete(t); }
  }
  // хвосты прошлых запусков (бот упал посреди загрузки) — тоже в мусор
  try {
    for (const e of fs.readdirSync(STAGING_DIR(), { withFileTypes: true })) {
      if (uploads.has(e.name)) continue;
      const full = path.join(STAGING_DIR(), e.name);
      if (fs.statSync(full).mtimeMs < cut) fs.rmSync(full, { recursive: true, force: true });
    }
  } catch { /* папки ещё нет */ }
}

const fail = (msg, status = 400) => {
  const e = new Error(msg);
  e.status = status;
  return e;
};

export function beginWidgetUpload({ name, replace = false } = {}) {
  pruneUploads();
  if (!isValidWidgetName(name)) throw fail('Имя виджета: строчная латиница, цифры, «_» и «-», до 40 символов');
  const exists = Boolean(readWidgetMeta(name));
  if (exists && replace !== true) throw fail(`Виджет «${name}» уже есть — заменить?`, 409);
  if (!exists && listWidgetNames().length >= GOAL_WIDGET_LIMITS.widgets) throw fail(`Своих виджетов — не больше ${GOAL_WIDGET_LIMITS.widgets}; удали ненужные`);
  const token = randomBytes(12).toString('hex');
  const dir = path.join(STAGING_DIR(), token);
  fs.mkdirSync(dir, { recursive: true });
  uploads.set(token, { name, replace: exists, dir, size: 0, files: new Set(), at: Date.now() });
  return { token };
}

export function writeWidgetUploadFile(token, relRaw, buf) {
  const u = uploads.get(String(token ?? ''));
  if (!u) throw fail('Загрузка не найдена или устарела — начни заново');
  const rel = safeWidgetRelPath(relRaw);
  if (!rel) throw fail(`Файл «${cleanText(relRaw, 80)}» не подходит: имя без «..»/скрытых частей, типы — ${Object.keys(GOAL_WIDGET_TYPES).join(' ')}`);
  if (buf.length > GOAL_WIDGET_LIMITS.fileBytes) throw fail(`«${rel}» больше ${GOAL_WIDGET_LIMITS.fileBytes / 1048576} МБ`, 413);
  const prev = u.files.has(rel) ? (() => { try { return fs.statSync(path.join(u.dir, ...rel.split('/'))).size; } catch { return 0; } })() : 0;
  if (u.size - prev + buf.length > GOAL_WIDGET_LIMITS.widgetBytes) throw fail(`Виджет больше ${GOAL_WIDGET_LIMITS.widgetBytes / 1048576} МБ`, 413);
  if (!u.files.has(rel) && u.files.size >= GOAL_WIDGET_LIMITS.files) throw fail(`Файлов больше ${GOAL_WIDGET_LIMITS.files}`, 413);
  const full = path.resolve(u.dir, ...rel.split('/'));
  if (!full.startsWith(path.resolve(u.dir) + path.sep)) throw fail('Плохой путь файла');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  u.size += buf.length - prev;
  u.files.add(rel);
  u.at = Date.now();
  return { rel, size: u.size };
}

export function abortWidgetUpload(token) {
  const u = uploads.get(String(token ?? ''));
  if (!u) return;
  uploads.delete(String(token));
  try { fs.rmSync(u.dir, { recursive: true, force: true }); } catch { /* ок */ }
}

/** Готово: нужен index.html; старый виджет (замена) уходит целиком, новый встаёт на место. */
export function commitWidgetUpload(token) {
  const u = uploads.get(String(token ?? ''));
  if (!u) throw fail('Загрузка не найдена или устарела — начни заново');
  if (!u.files.has('index.html')) {
    abortWidgetUpload(token);
    throw fail('Нет index.html в корне виджета — это вход страницы (один .html переименуется в index.html сам)');
  }
  const final = path.join(GOAL_WIDGETS_DIR, u.name);
  const trash = path.join(STAGING_DIR(), `${token}-old`);
  uploads.delete(String(token));
  if (fs.existsSync(final)) fs.renameSync(final, trash);
  fs.renameSync(u.dir, final);
  try { fs.rmSync(trash, { recursive: true, force: true }); } catch { /* ок */ }
  metaCache.delete(`${GOAL_WIDGETS_DIR}|${u.name}`);
  return readWidgetMeta(u.name);
}

export function renameWidget(from, to) {
  if (!isValidWidgetName(from) || !readWidgetMeta(from)) throw fail('Нет такого виджета');
  if (!isValidWidgetName(to)) throw fail('Новое имя: строчная латиница, цифры, «_» и «-», до 40 символов');
  if (from === to) return readWidgetMeta(to);
  if (fs.existsSync(path.join(GOAL_WIDGETS_DIR, to))) throw fail(`Имя «${to}» уже занято`);
  fs.renameSync(path.join(GOAL_WIDGETS_DIR, from), path.join(GOAL_WIDGETS_DIR, to));
  metaCache.delete(`${GOAL_WIDGETS_DIR}|${from}`);
  return readWidgetMeta(to);
}

export function deleteWidget(name) {
  if (!isValidWidgetName(name) || !readWidgetMeta(name)) throw fail('Нет такого виджета');
  fs.rmSync(path.join(GOAL_WIDGETS_DIR, name), { recursive: true, force: true });
  metaCache.delete(`${GOAL_WIDGETS_DIR}|${name}`);
}

// ---------------- пример виджета и инструкция ----------------
export const GOAL_EXAMPLE_DIR = path.join(ROOT, 'docs', 'goal-widget-example');
export const GOAL_DOC_MD = path.join(ROOT, 'docs', 'custom-goal-widget.md');

/** «⬇ поставить пример»: копия docs/goal-widget-example/ как свой виджет. */
export function installExampleWidget(name = 'example', { replace = false } = {}) {
  const { token } = beginWidgetUpload({ name, replace });
  try {
    for (const rel of walkWidgetFiles(GOAL_EXAMPLE_DIR).files) {
      writeWidgetUploadFile(token, rel, fs.readFileSync(path.join(GOAL_EXAMPLE_DIR, ...rel.split('/'))));
    }
    return commitWidgetUpload(token);
  } catch (e) {
    abortWidgetUpload(token);
    throw e;
  }
}

// ---------------- HTTP ----------------
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
const CORS = { 'Access-Control-Allow-Origin': '*' };
const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...SEC, ...headers }); res.end(body); };
const sendJson = (res, code, obj, headers = {}) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', ...headers });

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw fail('Тело запроса слишком большое', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const readJson = async (req) => {
  const b = await readBody(req, 100_000);
  try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch { throw fail('Битый JSON'); }
};

/** Список для панели: имя, заголовок, файлы, размер, объявленные поля, ошибки объявления, значения. */
export function widgetsPanelState(cfg) {
  return {
    widgets: listWidgetNames().map((n) => {
      const m = readWidgetMeta(n);
      return m && { name: n, title: m.title, files: m.files, size: m.size, fields: m.fields, errors: m.errors, values: sanitizeWidgetValues(m.fields, cfg?.customWidgets?.[n], m.files) };
    }).filter(Boolean),
    overlayWidget: overlayWidgetName(cfg),
    rates: sanitizeGoalRates(cfg?.rates),
    limits: GOAL_WIDGET_LIMITS,
  };
}

const cfgOf = (app) => app?.settings?.donationGoals ?? {};
/** Настройки сборов через общий путь сохранения (merge-слой + диск + пуш). */
function saveGoalSettings(app, patch) {
  try { app?.saveSettings?.({ donationGoals: patch }); } catch { /* сохранение настроек — не причина ронять файлы */ }
}

/**
 * Все маршруты своих виджетов и инструкции. true — запрос обслужен.
 * Зовётся из server.js ПОСЛЕ хост-гейта и CSRF-гарда, ДО статики.
 */
export async function handleGoalWidgetHttp(req, res, u, route, app) {
  const method = req.method;

  // рамка 🎯 общего оверлея (iframe с /goal без параметров) → свой виджет, если выбран
  if (route === '/goal' && method === 'GET' && !u.search && String(req.headers['sec-fetch-dest'] ?? '') === 'iframe') {
    const n = overlayWidgetName(cfgOf(app));
    if (!n) return false;
    send(res, 302, '', { Location: `/goal/w/${n}/?ovframe=1` });
    return true;
  }

  // клиент API своих виджетов (подключается автоматически) и панельный модуль
  if ((route === '/goal-widget-api.js' || route === '/goal-widgets-panel.js') && method === 'GET') {
    try {
      send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, route.slice(1))), { 'Content-Type': 'text/javascript; charset=utf-8', ...(route === '/goal-widget-api.js' ? CORS : {}) });
    } catch { send(res, 404, 'not found'); }
    return true;
  }

  // ---------- 📖 инструкция ----------
  if (route === '/docs/goal-widget' && method === 'GET') {
    let md = '';
    try { md = fs.readFileSync(GOAL_DOC_MD, 'utf8'); } catch { md = '# Инструкция не найдена\n\nФайл docs/custom-goal-widget.md пропал — переустанови бота.'; }
    send(res, 200, goalDocsPageHtml(md), { 'Content-Type': 'text/html; charset=utf-8' });
    return true;
  }
  if (route === '/docs/goal-widget.md' && method === 'GET') {
    try {
      send(res, 200, fs.readFileSync(GOAL_DOC_MD), { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="custom-goal-widget.md"' });
    } catch { send(res, 404, 'not found'); }
    return true;
  }
  if (route === '/docs/goal-widget/example.html' && method === 'GET') {
    try {
      send(res, 200, fs.readFileSync(path.join(GOAL_EXAMPLE_DIR, 'index.html')), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': 'attachment; filename="goal-widget-example.html"' });
    } catch { send(res, 404, 'not found'); }
    return true;
  }

  // ---------- read-only данные для своих виджетов (CORS *: страница в песочнице = null-origin) ----------
  if (route === '/goal/wapi/state' || route === '/goal/wapi/feed') {
    if (method === 'OPTIONS') { send(res, 204, '', { ...CORS, 'Access-Control-Allow-Methods': 'GET' }); return true; }
    if (method !== 'GET') { send(res, 405, 'method not allowed', CORS); return true; }
    const mgr = app?.goals;
    if (!mgr) { sendJson(res, 503, { error: 'сборы не готовы' }, CORS); return true; }
    goalWidgetFeed.mgr = mgr;
    const widget = u.searchParams.get('w') || '';
    const goalId = u.searchParams.get('goal') || '';
    if (route === '/goal/wapi/state') {
      sendJson(res, 200, feedSnapshot(mgr, { widget: isValidWidgetName(widget) ? widget : '', goalId: goalId.slice(0, 40) }), CORS);
      return true;
    }
    res.writeHead(200, { ...SEC, ...CORS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    const c = goalWidgetFeed.attach(res, { widget, goalId });
    if (!c) { res.end(); return true; }
    const keep = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* закроется */ } }, 25_000);
    req.on('close', () => { clearInterval(keep); goalWidgetFeed.detach(c); });
    return true;
  }

  // ---------- страницы и файлы своих виджетов ----------
  if (route.startsWith('/goal/w/')) {
    if (method !== 'GET' && method !== 'HEAD') { send(res, 405, 'method not allowed'); return true; }
    const rest = route.slice('/goal/w/'.length);
    const slash = rest.indexOf('/');
    const name = slash === -1 ? rest : rest.slice(0, slash);
    if (!isValidWidgetName(name) || !readWidgetMeta(name)) { send(res, 404, 'нет такого виджета', { 'Content-Type': 'text/plain; charset=utf-8' }); return true; }
    if (slash === -1) { send(res, 301, '', { Location: `/goal/w/${name}/${u.search}` }); return true; }
    let rel = rest.slice(slash + 1) || 'index.html';
    try { rel = rel.split('/').map(decodeURIComponent).join('/'); } catch { send(res, 400, 'bad path'); return true; }
    if (rel.endsWith('/')) rel += 'index.html';
    const full = resolveWidgetFile(name, rel);
    const type = widgetFileType(rel);
    if (!full || !type) { send(res, 404, 'not found', { 'Content-Type': 'text/plain; charset=utf-8' }); return true; }
    const headers = { 'Content-Type': type, 'Content-Security-Policy': GOAL_WIDGET_CSP, 'Referrer-Policy': 'no-referrer', ...CORS };
    try {
      let body = fs.readFileSync(full);
      if (type.startsWith('text/html')) {
        const meta = readWidgetMeta(name);
        body = Buffer.from(injectWidgetBoot(body.toString('utf8'), {
          name, settings: widgetSettingsForClient(name, meta?.fields ?? [], cfgOf(app).customWidgets?.[name]),
        }), 'utf8');
      }
      send(res, 200, method === 'HEAD' ? '' : body, headers);
    } catch { send(res, 404, 'not found'); }
    return true;
  }

  // ---------- панель: управление своими виджетами (CSRF-гард уже пройден) ----------
  if (!route.startsWith('/api/goal-widgets')) return false;
  try {
    if (route === '/api/goal-widgets' && method === 'GET') { sendJson(res, 200, widgetsPanelState(cfgOf(app))); return true; }
    if (route === '/api/goal-widgets/file' && method === 'POST') {
      const buf = await readBody(req, GOAL_WIDGET_LIMITS.fileBytes + 1);
      sendJson(res, 200, writeWidgetUploadFile(u.searchParams.get('token'), u.searchParams.get('path'), buf));
      return true;
    }
    if (method !== 'POST') { sendJson(res, 405, { error: 'method not allowed' }); return true; }
    const body = await readJson(req);
    switch (route) {
      case '/api/goal-widgets/begin': sendJson(res, 200, beginWidgetUpload({ name: body.name, replace: body.replace === true })); return true;
      case '/api/goal-widgets/abort': abortWidgetUpload(body.token); sendJson(res, 200, { ok: true }); return true;
      case '/api/goal-widgets/commit': {
        const meta = commitWidgetUpload(body.token);
        app?.logs?.system?.push?.({ level: 'info', message: `🎯 Свой виджет сбора загружен: ${meta.name} (${meta.files.length} файлов)` });
        saveGoalSettings(app, { customWidgets: { [meta.name]: cfgOf(app).customWidgets?.[meta.name] ?? {} } });
        sendJson(res, 200, { widget: meta, ...widgetsPanelState(cfgOf(app)) });
        return true;
      }
      case '/api/goal-widgets/install-example': {
        const meta = installExampleWidget(isValidWidgetName(body.name) ? body.name : 'example', { replace: body.replace === true });
        saveGoalSettings(app, { customWidgets: { [meta.name]: cfgOf(app).customWidgets?.[meta.name] ?? {} } });
        sendJson(res, 200, { widget: meta, ...widgetsPanelState(cfgOf(app)) });
        return true;
      }
      case '/api/goal-widgets/rename': {
        const from = String(body.from ?? '');
        const to = String(body.to ?? '');
        const values = cfgOf(app).customWidgets?.[from] ?? {};
        renameWidget(from, to);
        saveGoalSettings(app, { customWidgets: { [from]: null, [to]: values }, ...(cfgOf(app).overlayWidget === from ? { overlayWidget: to } : {}) });
        sendJson(res, 200, widgetsPanelState(cfgOf(app)));
        return true;
      }
      case '/api/goal-widgets/delete': {
        const name = String(body.name ?? '');
        deleteWidget(name);
        saveGoalSettings(app, { customWidgets: { [name]: null }, ...(cfgOf(app).overlayWidget === name ? { overlayWidget: '' } : {}) });
        app?.logs?.system?.push?.({ level: 'info', message: `🎯 Свой виджет сбора удалён: ${name}` });
        sendJson(res, 200, widgetsPanelState(cfgOf(app)));
        return true;
      }
      default: sendJson(res, 404, { error: 'нет такого действия' }); return true;
    }
  } catch (e) {
    const status = Number.isInteger(e?.status) ? e.status : 500;
    sendJson(res, status, { error: status === 500 ? `Не получилось: ${cleanText(e?.message, 200)}` : e.message });
    return true;
  }
}
