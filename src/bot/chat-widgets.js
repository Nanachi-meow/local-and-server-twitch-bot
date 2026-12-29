// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 💬 СВОИ чат-виджеты: HTML / CSS / JS / Поля — как в редакторе StreamElements.
 *
 * Хранение: data/chat-widgets/<имя>/
 *   html.html, style.css, script.js — три вкладки кода;
 *   fields.json — объявление полей в формате SE ({ ключ: {type, label, value, …} });
 *   data.json   — значения полей, выставленные в панели (как вкладка DATA у SE);
 *   assets/…    — картинки/звуки/шрифты/доп. css/js, по адресу assets/<файл>.
 *
 * Страница /chatw/<имя>/ собирается на лету: {{поля}} подставляются во все три
 * вкладки, сверху — стартовые данные, jQuery (как у SE) и клиент
 * /chat-widget-api.js (window.ChatWidget + совместимость с SE: onWidgetLoad,
 * onEventReceived, onSessionUpdate, SE_API).
 *
 * Безопасность — как у своих виджетов сбора (goal-widgets.js):
 *   • страница и файлы — с `Content-Security-Policy: sandbox allow-scripts`:
 *     непрозрачный origin, ответы /api/* недоступны (нет CORS), изменяющие
 *     запросы режет CSRF-гард server.js, навигация/попапы/формы запрещены;
 *   • события виджет получает только из read-only SSE /chatw/feed (CORS *):
 *     сообщения чата и алерты — то, что и так видно на стриме. Никаких токенов:
 *     channel.apiToken у SE-совместимости всегда пустой;
 *   • пути ассетов — через safeWidgetRelPath (без «..», скрытых, симлинков).
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DATA_DIR, ROOT, PUBLIC_DIR } from '../store.js';
import {
  isValidWidgetName, suggestWidgetName, safeWidgetRelPath, widgetFileType, jsonForScript, walkWidgetFiles,
} from './goal-widgets.js';
import { goalDocsPageHtml } from './goal-docs.js';

export { isValidWidgetName, suggestWidgetName };

export const CHAT_WIDGETS_DIR = path.join(DATA_DIR, 'chat-widgets');
export const CHAT_WIDGET_TEMPLATES_DIR = path.join(ROOT, 'docs', 'chat-widget-templates');
export const CHAT_WIDGET_DOC_MD = path.join(ROOT, 'docs', 'custom-chat-widget.md');
export const CHAT_WIDGET_CSP = 'sandbox allow-scripts';
export const JQUERY_FILE = 'vendor/jquery-3.7.1.min.js';
export const CHAT_WIDGET_LIMITS = Object.freeze({
  codeBytes: 512 * 1024,          // одна вкладка кода (html/css/js)
  fieldsBytes: 256 * 1024,        // fields.json
  dataBytes: 256 * 1024,          // data.json
  assetBytes: 10 * 1024 * 1024,   // один файл ассета
  widgetBytes: 50 * 1024 * 1024,  // все ассеты виджета
  assets: 200,                    // файлов ассетов
  widgets: 30,                    // виджетов всего
  fields: 200,                    // полей в объявлении
});

/** Файлы вкладок. */
export const CHAT_WIDGET_FILES = Object.freeze({ html: 'html.html', css: 'style.css', js: 'script.js', fields: 'fields.json', data: 'data.json' });

/** Шаблоны «＋ новый»: папки docs/chat-widget-templates/<id>/ с теми же файлами. */
export const CHAT_WIDGET_TEMPLATES = Object.freeze([
  { id: 'bubbles', label: '🫧 Пузыри (наш API: ChatWidget.on)' },
  { id: 'se-classic', label: '📜 Классика в стиле StreamElements (onEventReceived)' },
  { id: 'blank', label: '📄 Пустой' },
]);

const fail = (msg, status = 400) => {
  const e = new Error(msg);
  e.status = status;
  return e;
};
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);

// ---------------- поля (формат StreamElements) ----------------
export const SE_FIELD_TYPES = Object.freeze([
  'text', 'textarea', 'checkbox', 'colorpicker', 'number', 'slider', 'dropdown',
  'image-input', 'video-input', 'sound-input', 'googleFont', 'fontpicker', 'button', 'hidden',
]);
const FIELD_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MEDIA_TYPES = new Set(['image-input', 'video-input', 'sound-input']);
const finiteOr = (v, d) => {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

/** Значение медиа-поля: http(s)-адрес, /media/… бота или assets/… виджета; мусор → ''. */
export function sanitizeMediaValue(v) {
  const s = cleanText(v, 2000).trim();
  if (!s) return '';
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
  if (/^\/media\/[^\s"'<>]+$/.test(s) && !s.includes('..')) return s;
  const rel = safeWidgetRelPath(s);
  return rel && rel.startsWith('assets/') ? rel : '';
}

/** Одно значение против поля (мусор → undefined: берётся значение по умолчанию). */
function coerceFieldValue(f, v) {
  if (v === undefined || v === null) return undefined;
  switch (f.type) {
    case 'checkbox':
      if (typeof v === 'boolean') return v;
      if (v === 'true' || v === 'false') return v === 'true';
      return undefined;
    case 'number':
    case 'slider': {
      const n = finiteOr(v, NaN);
      if (!Number.isFinite(n)) return undefined;
      return Math.max(f.min ?? -1e12, Math.min(f.max ?? 1e12, n));
    }
    case 'dropdown':
      return f.options.some((o) => o.value === String(v)) ? String(v) : undefined;
    case 'image-input':
    case 'video-input':
    case 'sound-input':
      if (f.multiple) return Array.isArray(v) ? v.slice(0, 50).map(sanitizeMediaValue).filter(Boolean) : undefined;
      return typeof v === 'string' ? sanitizeMediaValue(v) : undefined;
    case 'googleFont':
    case 'fontpicker':
      return typeof v === 'string' ? cleanText(v, 100).replace(/[^\p{L}\p{N} _-]/gu, '').trim() : undefined;
    case 'colorpicker':
      return typeof v === 'string' ? cleanText(v, 100).replace(/[<>{};]/g, '').trim() : undefined;
    case 'button':
      return undefined; // кнопка: значение — подпись из объявления
    case 'hidden':
      if (typeof v === 'string') return cleanText(v, 5000);
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'boolean') return v;
      return undefined;
    default: // text / textarea
      if (typeof v === 'string') return cleanText(v, 5000);
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      return undefined;
  }
}

/** Одно поле объявления → нормальная форма (неизвестный тип — text, как у SE). */
function normalizeSeField(key, raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const type = SE_FIELD_TYPES.includes(r.type) ? r.type : 'text';
  const f = { key, type, label: cleanText(r.label, 120) || key };
  if (r.group !== undefined && r.group !== null && r.group !== '') f.group = cleanText(r.group, 80);
  if (type === 'number' || type === 'slider') {
    let min = finiteOr(r.min, type === 'slider' ? 0 : undefined);
    let max = finiteOr(r.max, type === 'slider' ? 100 : undefined);
    if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];
    if (min !== undefined) f.min = min;
    if (max !== undefined) f.max = max;
    const step = finiteOr(r.step, 0);
    if (step > 0) f.step = step;
  }
  if (type === 'dropdown') {
    const src = r.options && typeof r.options === 'object' ? r.options : {};
    // SE: {"значение": "Подпись"}; заодно принимаем массив [{value,label}] / ["a","b"]
    const list = Array.isArray(src)
      ? src.map((o) => (o && typeof o === 'object' ? [o.value, o.label ?? o.value] : [o, o]))
      : Object.entries(src);
    const seen = new Set();
    f.options = list.slice(0, 200)
      .map(([v, l]) => ({ value: cleanText(v, 200), label: cleanText(l, 120) || cleanText(v, 120) }))
      .filter((o) => o.value !== '' && !seen.has(o.value) && seen.add(o.value));
  }
  if (MEDIA_TYPES.has(type) && r.multiple === true) f.multiple = true;
  // значение по умолчанию — через ту же коэрсию (для dropdown — первый вариант)
  const dflt = coerceFieldValue(f, r.value);
  if (dflt !== undefined) f.value = dflt;
  else if (type === 'checkbox') f.value = false;
  else if (type === 'number' || type === 'slider') f.value = Math.max(f.min ?? -1e12, Math.min(f.max ?? 1e12, 0));
  else if (type === 'dropdown') f.value = f.options[0]?.value ?? '';
  else if (MEDIA_TYPES.has(type) && f.multiple) f.value = [];
  else if (type === 'button') f.value = cleanText(r.value, 200);
  else f.value = '';
  return f;
}

/**
 * fields.json (текст) → { fields: [...] (порядок объявления), errors }.
 * Пусто — без полей и без ошибок. Не JSON — ошибка с текстом парсера.
 */
export function parseSeFields(text) {
  const s = String(text ?? '').trim();
  if (!s) return { fields: [], errors: [] };
  let obj;
  try { obj = JSON.parse(s); } catch (e) { return { fields: [], errors: [`Поля — не JSON: ${cleanText(e.message, 160)}`] }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { fields: [], errors: ['Поля: нужен объект { "ключ": { "type": …, "label": …, "value": … } }'] };
  const fields = [];
  const errors = [];
  for (const [key, raw] of Object.entries(obj)) {
    if (fields.length >= CHAT_WIDGET_LIMITS.fields) { errors.push(`полей больше ${CHAT_WIDGET_LIMITS.fields} — лишние отброшены`); break; }
    if (!FIELD_KEY_RE.test(key) || BAD_KEYS.has(key)) { errors.push(`ключ «${cleanText(key, 40)}»: латиница/цифры/_, до 64 символов`); continue; }
    if (raw?.type !== undefined && !SE_FIELD_TYPES.includes(raw.type)) errors.push(`«${key}»: тип «${cleanText(raw.type, 30)}» неизвестен — показан как text`);
    const f = normalizeSeField(key, raw);
    if (f.type === 'dropdown' && !f.options.length) errors.push(`«${key}»: у dropdown нет вариантов (options)`);
    fields.push(f);
  }
  return { fields, errors };
}

/** fieldData для виджета: по каждому полю — сохранённое значение или значение по умолчанию. */
export function buildFieldData(fields, data) {
  const src = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const out = {};
  for (const f of Array.isArray(fields) ? fields : []) {
    const v = Object.prototype.hasOwnProperty.call(src, f.key) && f.type !== 'button' ? coerceFieldValue(f, src[f.key]) : undefined;
    out[f.key] = v === undefined ? (Array.isArray(f.value) ? [...f.value] : f.value) : v;
  }
  return out;
}

/** Что хранить в data.json: только известные ключи, без кнопок, после коэрсии. */
export function sanitizeFieldValues(fields, data) {
  const all = buildFieldData(fields, data);
  for (const f of fields) if (f.type === 'button') delete all[f.key];
  return all;
}

const placeholderValue = (v) => (Array.isArray(v) ? v.join(',') : v === undefined || v === null ? '' : String(v));
/**
 * Подстановка {{ключ}} и {ключ} (как у SE: «в HTML/CSS/JS») — только для ОБЪЯВЛЕННЫХ
 * ключей; всё остальное в фигурных скобках остаётся как было.
 */
export function substitutePlaceholders(code, fieldData) {
  const fd = fieldData && typeof fieldData === 'object' ? fieldData : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(fd, k);
  return String(code ?? '')
    .replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (m, k) => (has(k) ? placeholderValue(fd[k]) : m))
    .replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => (has(k) ? placeholderValue(fd[k]) : m));
}

/** Шрифты полей googleFont → ссылки Google Fonts (как SE подгружает выбранный шрифт). */
export function googleFontLinks(fields, fieldData) {
  const fams = new Set();
  for (const f of fields ?? []) {
    if (f.type !== 'googleFont') continue;
    const v = String(fieldData?.[f.key] ?? '').trim();
    if (v && /^[\p{L}\p{N} _-]{1,100}$/u.test(v)) fams.add(v);
  }
  return [...fams].slice(0, 10).map((f) => `<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=${encodeURIComponent(f).replace(/%20/g, '+')}:400,700&display=swap">`).join('');
}

/** Код внутри <style>/<script>: закрывающий тег не должен закончить блок раньше времени. */
const guardTag = (code, tag) => String(code ?? '').replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1');

/**
 * Сборка страницы виджета. boot — стартовые данные клиента (fieldData, channel, session…).
 * Порядок как у SE: стили в <head>, HTML в <body>, JS — последним; onWidgetLoad клиент
 * шлёт ПОСЛЕ выполнения JS виджета (на DOMContentLoaded).
 */
export function composeChatWidgetPage({ html = '', css = '', js = '', fields = [], fieldData = {}, boot = {}, title = '' } = {}) {
  const sub = (s) => substitutePlaceholders(s, fieldData);
  return '<!DOCTYPE html>\n<html><head><meta charset="utf-8">'
    + `<title>${String(title || boot.name || 'chat widget').replace(/[<>&"]/g, '')}</title>`
    + `<script>window.__CHAT_WIDGET_BOOT__=${jsonForScript(boot)};</script>`
    + `<script src="/${JQUERY_FILE}"></script>`
    + '<script src="/chat-widget-api.js"></script>'
    + googleFontLinks(fields, fieldData)
    + '<style>html,body{background:transparent;margin:0}</style>'
    + `<style>\n${guardTag(sub(css), 'style')}\n</style>`
    + `</head><body>\n${sub(html)}\n`
    + `<script>\n${guardTag(sub(js), 'script')}\n</script>\n</body></html>`;
}

// ---------------- папка виджета ----------------
const widgetDir = (name, base = CHAT_WIDGETS_DIR) => path.join(base, name);

function readText(file, limit) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > limit) return '';
    return fs.readFileSync(file, 'utf8');
  } catch { return ''; }
}

function writeAtomic(file, content) {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

export function chatWidgetExists(name, base = CHAT_WIDGETS_DIR) {
  if (!isValidWidgetName(name)) return false;
  try {
    const st = fs.lstatSync(widgetDir(name, base));
    return st.isDirectory() && !st.isSymbolicLink();
  } catch { return false; }
}

export function listChatWidgetNames(base = CHAT_WIDGETS_DIR) {
  try {
    return fs.readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && isValidWidgetName(e.name))
      .map((e) => e.name).sort();
  } catch { return []; }
}

/** Ассеты виджета: [{path:'assets/…', size}], суммарный размер. */
export function listChatWidgetAssets(name, base = CHAT_WIDGETS_DIR) {
  const dir = path.join(widgetDir(name, base), 'assets');
  const { files } = walkWidgetFiles(dir);
  let size = 0;
  const out = files.map((rel) => {
    let s = 0;
    try { s = fs.statSync(path.join(dir, ...rel.split('/'))).size; } catch { /* пропал */ }
    size += s;
    return { path: `assets/${rel}`, size: s };
  });
  return { assets: out, size };
}

/** Всё о виджете: код, поля, значения, ассеты. null — нет такого. */
export function readChatWidget(name, base = CHAT_WIDGETS_DIR) {
  if (!chatWidgetExists(name, base)) return null;
  const dir = widgetDir(name, base);
  const F = CHAT_WIDGET_FILES;
  const html = readText(path.join(dir, F.html), CHAT_WIDGET_LIMITS.codeBytes);
  const css = readText(path.join(dir, F.css), CHAT_WIDGET_LIMITS.codeBytes);
  const js = readText(path.join(dir, F.js), CHAT_WIDGET_LIMITS.codeBytes);
  const fieldsText = readText(path.join(dir, F.fields), CHAT_WIDGET_LIMITS.fieldsBytes);
  let data = {};
  try { const d = JSON.parse(readText(path.join(dir, F.data), CHAT_WIDGET_LIMITS.dataBytes) || '{}'); if (d && typeof d === 'object' && !Array.isArray(d)) data = d; } catch { /* битый — пусто */ }
  const { fields, errors } = parseSeFields(fieldsText);
  const fieldData = buildFieldData(fields, data);
  const { assets, size } = listChatWidgetAssets(name, base);
  const title = String(fieldData.widgetName ?? '').trim() || name;
  return { name, title, html, css, js, fieldsText, fields, errors, data: sanitizeFieldValues(fields, data), fieldData, assets, size };
}

const byteLen = (s) => Buffer.byteLength(String(s ?? ''), 'utf8');

/**
 * Запись вкладок (любой поднабор): html/css/js — строки, fields — текст JSON
 * (должен разбираться), data — объект значений (санитизируется по полям).
 */
export function saveChatWidget(name, patch = {}, base = CHAT_WIDGETS_DIR) {
  if (!chatWidgetExists(name, base)) throw fail('Нет такого виджета', 404);
  const dir = widgetDir(name, base);
  const F = CHAT_WIDGET_FILES;
  for (const k of ['html', 'css', 'js']) {
    if (patch[k] === undefined) continue;
    if (typeof patch[k] !== 'string') throw fail(`${k.toUpperCase()}: нужна строка`);
    if (byteLen(patch[k]) > CHAT_WIDGET_LIMITS.codeBytes) throw fail(`${k.toUpperCase()} больше ${CHAT_WIDGET_LIMITS.codeBytes / 1024} КБ`, 413);
  }
  let fieldsText;
  if (patch.fields !== undefined) {
    fieldsText = typeof patch.fields === 'string' ? patch.fields : JSON.stringify(patch.fields ?? {}, null, 2);
    if (byteLen(fieldsText) > CHAT_WIDGET_LIMITS.fieldsBytes) throw fail(`Поля больше ${CHAT_WIDGET_LIMITS.fieldsBytes / 1024} КБ`, 413);
    const p = parseSeFields(fieldsText);
    if (p.errors.some((e) => e.startsWith('Поля — не JSON') || e.startsWith('Поля: нужен объект'))) throw fail(p.errors[0]);
  }
  for (const k of ['html', 'css', 'js']) if (patch[k] !== undefined) writeAtomic(path.join(dir, F[k]), patch[k]);
  if (fieldsText !== undefined) writeAtomic(path.join(dir, F.fields), fieldsText);
  // значения — против СВЕЖИХ полей (если поля менялись в этом же сохранении)
  if (patch.data !== undefined || fieldsText !== undefined) {
    const cur = readChatWidget(name, base);
    const src = patch.data !== undefined && patch.data && typeof patch.data === 'object' && !Array.isArray(patch.data) ? { ...cur.data, ...patch.data } : cur.data;
    const vals = sanitizeFieldValues(cur.fields, src);
    const txt = JSON.stringify(vals, null, 2);
    if (byteLen(txt) > CHAT_WIDGET_LIMITS.dataBytes) throw fail('Значения полей слишком большие', 413);
    writeAtomic(path.join(dir, F.data), txt);
  }
  return readChatWidget(name, base);
}

/** Новый виджет: из шаблона или из готового кода (импорт). */
export function createChatWidget(name, { template = '', code = null, replace = false } = {}, base = CHAT_WIDGETS_DIR) {
  if (!isValidWidgetName(name)) throw fail('Имя виджета: строчная латиница, цифры, «_» и «-», до 40 символов');
  const exists = chatWidgetExists(name, base);
  if (exists && replace !== true) throw fail(`Виджет «${name}» уже есть — заменить?`, 409);
  if (!exists && listChatWidgetNames(base).length >= CHAT_WIDGET_LIMITS.widgets) throw fail(`Своих чат-виджетов — не больше ${CHAT_WIDGET_LIMITS.widgets}; удали ненужные`);
  let src = code;
  if (!src) {
    const tpl = CHAT_WIDGET_TEMPLATES.find((t) => t.id === template) ?? CHAT_WIDGET_TEMPLATES[0];
    const tdir = path.join(CHAT_WIDGET_TEMPLATES_DIR, tpl.id);
    const rd = (f) => readText(path.join(tdir, f), CHAT_WIDGET_LIMITS.codeBytes);
    const F = CHAT_WIDGET_FILES;
    let data = {};
    try { data = JSON.parse(rd(F.data) || '{}'); } catch { /* шаблон без значений */ }
    src = { html: rd(F.html), css: rd(F.css), js: rd(F.js), fields: rd(F.fields) || '{}', data };
  }
  const dir = widgetDir(name, base);
  fs.mkdirSync(base, { recursive: true });
  if (!exists) {
    fs.mkdirSync(dir);
    for (const f of Object.values(CHAT_WIDGET_FILES)) fs.writeFileSync(path.join(dir, f), f.endsWith('.json') ? '{}' : '');
  }
  try {
    return saveChatWidget(name, {
      html: String(src.html ?? ''), css: String(src.css ?? ''), js: String(src.js ?? ''),
      fields: typeof src.fields === 'string' ? (src.fields.trim() || '{}') : JSON.stringify(src.fields ?? {}, null, 2),
      data: src.data && typeof src.data === 'object' ? src.data : {},
    }, base);
  } catch (e) {
    if (!exists) fs.rmSync(dir, { recursive: true, force: true }); // новый и битый — не оставляем огрызок
    throw e;
  }
}

export function renameChatWidget(from, to, base = CHAT_WIDGETS_DIR) {
  if (!chatWidgetExists(from, base)) throw fail('Нет такого виджета', 404);
  if (!isValidWidgetName(to)) throw fail('Новое имя: строчная латиница, цифры, «_» и «-», до 40 символов');
  if (from === to) return readChatWidget(to, base);
  if (fs.existsSync(widgetDir(to, base))) throw fail(`Имя «${to}» уже занято`);
  fs.renameSync(widgetDir(from, base), widgetDir(to, base));
  return readChatWidget(to, base);
}

export function duplicateChatWidget(from, to, base = CHAT_WIDGETS_DIR) {
  if (!chatWidgetExists(from, base)) throw fail('Нет такого виджета', 404);
  if (!isValidWidgetName(to)) throw fail('Имя копии: строчная латиница, цифры, «_» и «-», до 40 символов');
  if (fs.existsSync(widgetDir(to, base))) throw fail(`Имя «${to}» уже занято`);
  if (listChatWidgetNames(base).length >= CHAT_WIDGET_LIMITS.widgets) throw fail(`Своих чат-виджетов — не больше ${CHAT_WIDGET_LIMITS.widgets}`);
  fs.cpSync(widgetDir(from, base), widgetDir(to, base), { recursive: true, verbatimSymlinks: true, filter: (s) => !fs.lstatSync(s).isSymbolicLink() });
  return readChatWidget(to, base);
}

export function deleteChatWidget(name, base = CHAT_WIDGETS_DIR) {
  if (!chatWidgetExists(name, base)) throw fail('Нет такого виджета', 404);
  fs.rmSync(widgetDir(name, base), { recursive: true, force: true });
}

/** Ассет: путь «assets/…» (или просто «файл.png» — ляжет в assets/). */
export function normalizeAssetPath(raw) {
  let s = String(raw ?? '').replace(/^\/+/, '');
  if (!s.startsWith('assets/')) s = `assets/${s}`;
  const rel = safeWidgetRelPath(s);
  if (!rel || /\.html?$/i.test(rel)) return null; // html в ассетах не нужен: страница одна
  return rel;
}

export function writeChatWidgetAsset(name, relRaw, buf, base = CHAT_WIDGETS_DIR) {
  if (!chatWidgetExists(name, base)) throw fail('Нет такого виджета', 404);
  const rel = normalizeAssetPath(relRaw);
  if (!rel) throw fail(`Файл «${cleanText(relRaw, 80)}» не подходит: имя без «..»/скрытых частей; картинки, звуки, видео webm, шрифты, css/js/json`);
  if (buf.length > CHAT_WIDGET_LIMITS.assetBytes) throw fail(`«${rel}» больше ${CHAT_WIDGET_LIMITS.assetBytes / 1048576} МБ`, 413);
  const { assets, size } = listChatWidgetAssets(name, base);
  const prev = assets.find((a) => a.path === rel);
  if (!prev && assets.length >= CHAT_WIDGET_LIMITS.assets) throw fail(`Файлов больше ${CHAT_WIDGET_LIMITS.assets}`, 413);
  if (size - (prev?.size ?? 0) + buf.length > CHAT_WIDGET_LIMITS.widgetBytes) throw fail(`Файлы виджета больше ${CHAT_WIDGET_LIMITS.widgetBytes / 1048576} МБ`, 413);
  const dir = path.resolve(widgetDir(name, base));
  const full = path.resolve(dir, ...rel.split('/'));
  if (!full.startsWith(dir + path.sep)) throw fail('Плохой путь файла');
  // каждый существующий шаг пути — не симлинк
  let cur = dir;
  for (const p of rel.split('/').slice(0, -1)) {
    cur = path.join(cur, p);
    try { if (fs.lstatSync(cur).isSymbolicLink()) throw fail('Плохой путь файла'); } catch (e) { if (e.status) throw e; }
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  writeAtomic(full, buf);
  return { path: rel, size: buf.length };
}

export function deleteChatWidgetAsset(name, relRaw, base = CHAT_WIDGETS_DIR) {
  const full = resolveChatWidgetFile(name, normalizeAssetPath(relRaw) ?? '', base);
  if (!full) throw fail('Нет такого файла', 404);
  fs.rmSync(full, { force: true });
}

/** Полный путь файла ассета или null (проверка пути, «внутри папки», без симлинков). */
export function resolveChatWidgetFile(name, relRaw, base = CHAT_WIDGETS_DIR) {
  if (!chatWidgetExists(name, base)) return null;
  const rel = safeWidgetRelPath(relRaw);
  if (!rel || !rel.startsWith('assets/')) return null;
  const dir = path.resolve(widgetDir(name, base));
  const full = path.resolve(dir, ...rel.split('/'));
  if (!full.startsWith(dir + path.sep)) return null;
  try {
    let cur = dir;
    for (const p of rel.split('/')) {
      cur = path.join(cur, p);
      if (fs.lstatSync(cur).isSymbolicLink()) return null;
    }
    return fs.statSync(full).isFile() ? full : null;
  } catch { return null; }
}

/** Экспорт одним файлом (без ассетов): формат chat-widget v1 — его же понимает импорт. */
export function exportChatWidget(name, base = CHAT_WIDGETS_DIR) {
  const w = readChatWidget(name, base);
  if (!w) throw fail('Нет такого виджета', 404);
  return { format: 'chat-widget', version: 1, name: w.name, html: w.html, css: w.css, js: w.js, fields: w.fieldsText, data: w.data, assets: w.assets.map((a) => a.path) };
}

// ---------------- события: Twitch → наш формат и формат SE ----------------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ACTION_RE = /^\u0001ACTION ([\s\S]*?)\u0001?$/;

/** Ссылки смайла: Twitch-CDN по id, 7TV — из готового адреса (1x/2x/4x). */
export function emoteUrls(part) {
  if (part?.url) {
    const u = String(part.url);
    const m = /^(.*\/)(\d)x\.(webp|avif|png|gif)$/.exec(u);
    return m ? { 1: `${m[1]}1x.${m[3]}`, 2: `${m[1]}2x.${m[3]}`, 4: `${m[1]}4x.${m[3]}` } : { 1: u, 2: u, 4: u };
  }
  const id = encodeURIComponent(String(part?.id ?? ''));
  const b = `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/`;
  return { 1: `${b}1.0`, 2: `${b}2.0`, 4: `${b}3.0` };
}

/** Части сообщения → HTML (текст экранирован, смайлы — <img class="emote">): renderedText SE. */
export function partsToHtml(parts) {
  return (Array.isArray(parts) ? parts : []).map((p) => {
    if (p?.type === 'emote' && (p.url || p.id)) {
      const u = emoteUrls(p);
      return `<img src="${esc(u[1])}" srcset="${esc(u[1])} 1x, ${esc(u[2])} 2x, ${esc(u[4])} 4x" title="${esc(p.name)}" alt="${esc(p.name)}" class="emote">`;
    }
    return esc(p?.text ?? '');
  }).join('');
}

/** Смайлы с позициями в тексте (индексы — по символам Unicode, end включительно, как в IRC). */
export function emotesWithPositions(parts) {
  const out = [];
  let pos = 0;
  for (const p of Array.isArray(parts) ? parts : []) {
    if (p?.type === 'emote') {
      const name = String(p.name ?? '');
      const len = [...name].length;
      out.push({
        type: p.seven ? '7tv' : p.bttv ? 'bttv' : 'twitch', name, id: String(p.id ?? (p.url ? (/\/emote\/([^/]+)\//.exec(p.url)?.[1] ?? '') : '')),
        gif: false, animated: false, urls: emoteUrls(p), start: pos, end: pos + Math.max(0, len - 1),
      });
      pos += len;
    } else {
      pos += [...String(p?.text ?? '')].length;
    }
  }
  return out;
}

/**
 * Сообщение EventSub (channel.chat.message) → наш формат для виджетов.
 * deps: { buildParts, chatRole, sanitizeHexColor, badgeInfo(set, version) → {url, title} | null }.
 */
export function buildRichMessage(m = {}, { broadcasterId = '', channel = '', deps, now = Date.now(), test = false } = {}) {
  const rawText = String(m?.message?.text ?? '');
  const act = ACTION_RE.exec(rawText);
  const isAction = Boolean(act);
  const text = isAction ? act[1] : rawText;
  let parts = deps.buildParts(m?.message);
  if (isAction) {
    // фрагменты /me у Twitch — уже без обёртки; если вдруг с ней — снимаем
    parts = parts.map((p, i) => {
      if (p?.type !== 'text') return p;
      let t = String(p.text);
      if (i === 0) t = t.replace(/^\u0001ACTION /, '');
      return { ...p, text: t.replace(/\u0001$/, '') };
    }).filter((p) => p.type !== 'text' || p.text !== '');
  }
  const badges = (Array.isArray(m?.badges) ? m.badges : []).slice(0, 10).map((b) => {
    const type = String(b?.set_id ?? b?.setId ?? b?.id ?? '').slice(0, 40);
    const version = String(b?.set_id || b?.setId ? (b?.id ?? '1') : '1').slice(0, 20);
    const info = deps.badgeInfo?.(type, version) ?? null;
    return { type, version, url: info?.url ?? '', description: info?.title ?? type, title: info?.title ?? type, info: String(b?.info ?? '').slice(0, 20) };
  }).filter((b) => b.type);
  const role = deps.chatRole(m, broadcasterId);
  const sub = badges.some((b) => b.type === 'subscriber' || b.type === 'founder');
  const reply = m?.reply && typeof m.reply === 'object' ? {
    id: String(m.reply.parent_message_id ?? ''), user: String(m.reply.parent_user_name ?? ''),
    login: String(m.reply.parent_user_login ?? ''), userId: String(m.reply.parent_user_id ?? ''), text: String(m.reply.parent_message_body ?? '').slice(0, 500),
  } : null;
  return {
    id: String(m?.message_id ?? `t-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 64),
    time: now,
    channel: String(channel || m?.broadcaster_user_login || '').slice(0, 40),
    user: String(m?.chatter_user_name ?? m?.chatter_user_login ?? '').slice(0, 40),
    login: String(m?.chatter_user_login ?? '').toLowerCase().slice(0, 40),
    userId: String(m?.chatter_user_id ?? '').slice(0, 40),
    color: deps.sanitizeHexColor(m?.color),
    role,
    sub,
    badges,
    isAction,
    text: text.slice(0, 1000),
    parts,
    html: partsToHtml(parts),
    emotes: emotesWithPositions(parts),
    reply,
    bits: Math.max(0, Math.floor(Number(m?.cheer?.bits) || 0)),
    highlighted: m?.message_type === 'channel_points_highlighted',
    test: test === true,
  };
}

/** Наше сообщение → событие SE «message» ({ listener, event: { service, data, renderedText } }). */
export function seMessageEvent(msg, { broadcasterId = '' } = {}) {
  const tw = msg.emotes.filter((e) => e.type === 'twitch');
  const byId = new Map();
  for (const e of tw) { if (!byId.has(e.id)) byId.set(e.id, []); byId.get(e.id).push(`${e.start}-${e.end}`); }
  const has = (t) => msg.badges.some((b) => b.type === t);
  const subBadge = msg.badges.find((b) => b.type === 'subscriber' || b.type === 'founder');
  const tags = {
    'badge-info': subBadge?.info ? `subscriber/${subBadge.info}` : '',
    badges: msg.badges.map((b) => `${b.type}/${b.version}`).join(','),
    color: msg.color,
    'display-name': msg.user,
    emotes: [...byId].map(([id, pos]) => `${id}:${pos.join(',')}`).join('/'),
    'first-msg': '0',
    flags: '',
    id: msg.id,
    mod: (has('moderator') || has('lead_moderator')) ? '1' : '0',
    'returning-chatter': '0',
    'room-id': String(broadcasterId),
    subscriber: msg.sub ? '1' : '0',
    'tmi-sent-ts': String(msg.time),
    turbo: has('turbo') ? '1' : '0',
    'user-id': msg.userId,
    'user-type': (has('moderator') || has('lead_moderator')) ? 'mod' : '',
  };
  if (has('vip')) tags.vip = '1';
  if (msg.bits) tags.bits = String(msg.bits);
  if (msg.reply) {
    tags['reply-parent-msg-id'] = msg.reply.id;
    tags['reply-parent-display-name'] = msg.reply.user;
    tags['reply-parent-user-login'] = msg.reply.login;
    tags['reply-parent-user-id'] = msg.reply.userId;
    tags['reply-parent-msg-body'] = msg.reply.text;
  }
  return {
    listener: 'message',
    event: {
      service: 'twitch',
      data: {
        time: msg.time,
        tags,
        nick: msg.login,
        userId: msg.userId,
        displayName: msg.user,
        displayColor: msg.color,
        badges: msg.badges.map((b) => ({ type: b.type, version: b.version, url: b.url, description: b.description })),
        channel: msg.channel,
        text: msg.text,
        isAction: msg.isAction,
        emotes: msg.emotes.map((e) => ({ ...e, urls: { ...e.urls } })),
        msgId: msg.id,
      },
      renderedText: msg.html,
    },
  };
}

/** Пустая session.data (ключи, которые чаще всего читают SE-виджеты). */
export function sessionSkeleton() {
  const latest = (extra = {}) => ({ name: '', amount: 0, message: '', ...extra });
  return {
    'follower-latest': { name: '' },
    'follower-session': { count: 0 }, 'follower-week': { count: 0 }, 'follower-month': { count: 0 }, 'follower-total': { count: 0 }, 'follower-goal': { amount: 0 },
    'subscriber-latest': latest({ tier: '1000', sender: '', gifted: false }),
    'subscriber-new-latest': latest(), 'subscriber-resub-latest': latest(), 'subscriber-gifted-latest': { name: '', amount: 0 },
    'subscriber-session': { count: 0 }, 'subscriber-week': { count: 0 }, 'subscriber-month': { count: 0 }, 'subscriber-total': { count: 0 }, 'subscriber-goal': { amount: 0 },
    'subscriber-new-session': { count: 0 }, 'subscriber-resub-session': { count: 0 }, 'subscriber-gifted-session': { count: 0 }, 'subscriber-points': { amount: 0 },
    'cheer-latest': latest(), 'cheer-session': { amount: 0 }, 'cheer-month': { amount: 0 }, 'cheer-total': { amount: 0 }, 'cheer-count': { count: 0 }, 'cheer-goal': { amount: 0 },
    'tip-latest': latest(), 'tip-session': { amount: 0 }, 'tip-week': { amount: 0 }, 'tip-month': { amount: 0 }, 'tip-total': { amount: 0 }, 'tip-count': { count: 0 }, 'tip-goal': { amount: 0 },
    'raid-latest': { name: '', amount: 0 }, 'host-latest': { name: '', amount: 0 },
    'follower-recent': [], 'subscriber-recent': [], 'cheer-recent': [], 'tip-recent': [], 'raid-recent': [], 'host-recent': [],
    'cheer-session-top-donator': { name: '', amount: 0 }, 'tip-session-top-donator': { name: '', amount: 0 },
    'cheer-session-top-donation': { name: '', amount: 0 }, 'tip-session-top-donation': { name: '', amount: 0 },
  };
}

const parseAmount = (v) => {
  const n = Number(String(v ?? '').replace(/\s| /g, '').replace(',', '.').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/**
 * Событие шины оверлея (алерты бота) → { n: наше событие, se: событие SE } или null.
 * follow / sub / resub / subgift / raid / donate-alert.
 */
export function alertToWidgetEvents(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const user = String(ev.user ?? '').slice(0, 40);
  const tier = Math.max(1, Math.min(3, Math.round(Number(ev.tier) / 1000) || 1)); // 1 | 2 | 3
  const seTier = ev.prime === true ? 'prime' : String(tier * 1000);
  const seLatest = (listener, type, obj) => ({
    listener,
    event: {
      type, name: obj.name, displayName: obj.name, amount: obj.amount ?? 1, message: obj.message ?? '',
      tier: obj.tier ?? '1000', gifted: obj.gifted === true, sender: obj.sender ?? '', bulkGifted: false,
      isCommunityGift: false, playedAsCommunityGift: false, isTest: ev.test === true, avatar: '', providerId: '',
    },
  });
  switch (ev.kind) {
    case 'follow':
      return { n: { type: 'follow', data: { user } }, se: seLatest('follower-latest', 'follower', { name: user }) };
    case 'sub':
      return { n: { type: 'sub', data: { user, months: 1, gifted: false, sender: '', tier } }, se: seLatest('subscriber-latest', 'subscriber', { name: user, amount: 1, tier: seTier }) };
    case 'resub': {
      const months = Math.max(1, Math.floor(Number(ev.months) || 1));
      return { n: { type: 'sub', data: { user, months, gifted: false, sender: '', tier } }, se: seLatest('subscriber-latest', 'subscriber', { name: user, amount: months, tier: seTier }) };
    }
    case 'subgift': {
      const to = String(ev.recipient ?? '').slice(0, 40);
      return { n: { type: 'sub', data: { user: to, months: 1, gifted: true, sender: user, tier } }, se: seLatest('subscriber-latest', 'subscriber', { name: to, amount: 1, gifted: true, sender: user, tier: seTier }) };
    }
    case 'raid': {
      const viewers = Math.max(0, Math.floor(Number(ev.viewers) || 0));
      return { n: { type: 'raid', data: { user, viewers } }, se: seLatest('raid-latest', 'raid', { name: user, amount: viewers }) };
    }
    case 'donate-alert': {
      const amount = parseAmount(ev.amount);
      const message = String(ev.message ?? '').slice(0, 1000);
      return { n: { type: 'tip', data: { user, amount, amountText: String(ev.amount ?? ''), message } }, se: seLatest('tip-latest', 'tip', { name: user, amount, message }) };
    }
    default: return null;
  }
}

/** Битсы из сообщения → события cheer. */
export function cheerEvents(msg) {
  if (!msg?.bits) return null;
  return {
    n: { type: 'cheer', data: { user: msg.user, amount: msg.bits, message: msg.text } },
    se: { listener: 'cheer-latest', event: { type: 'cheer', name: msg.user, displayName: msg.user, amount: msg.bits, message: msg.text, isTest: msg.test === true } },
  };
}

/** Учёт session.data по событию SE (latest/session/recent). */
export function applySessionEvent(data, se) {
  if (!se?.listener || !se.event) return false;
  const e = se.event;
  const recent = (k, item) => { data[k] = [{ ...item, createdAt: new Date().toISOString() }, ...(data[k] ?? [])].slice(0, 25); };
  switch (se.listener) {
    case 'follower-latest':
      data['follower-latest'] = { name: e.name };
      for (const k of ['follower-session', 'follower-week', 'follower-month', 'follower-total']) data[k] = { count: (data[k]?.count ?? 0) + 1 };
      recent('follower-recent', { name: e.name, type: 'follower' });
      return true;
    case 'subscriber-latest':
      data['subscriber-latest'] = { name: e.name, amount: e.amount, tier: e.tier, message: e.message, sender: e.sender, gifted: e.gifted };
      for (const k of ['subscriber-session', 'subscriber-week', 'subscriber-month', 'subscriber-total']) data[k] = { count: (data[k]?.count ?? 0) + 1 };
      if (e.gifted) data['subscriber-gifted-session'] = { count: (data['subscriber-gifted-session']?.count ?? 0) + 1 };
      else if (e.amount > 1) { data['subscriber-resub-latest'] = { name: e.name, amount: e.amount, message: e.message }; data['subscriber-resub-session'] = { count: (data['subscriber-resub-session']?.count ?? 0) + 1 }; }
      else { data['subscriber-new-latest'] = { name: e.name, amount: e.amount, message: e.message }; data['subscriber-new-session'] = { count: (data['subscriber-new-session']?.count ?? 0) + 1 }; }
      recent('subscriber-recent', { name: e.name, type: 'subscriber', tier: e.tier, amount: e.amount });
      return true;
    case 'cheer-latest':
      data['cheer-latest'] = { name: e.name, amount: e.amount, message: e.message };
      for (const k of ['cheer-session', 'cheer-month', 'cheer-total']) data[k] = { amount: (data[k]?.amount ?? 0) + e.amount };
      data['cheer-count'] = { count: (data['cheer-count']?.count ?? 0) + 1 };
      recent('cheer-recent', { name: e.name, type: 'cheer', amount: e.amount });
      return true;
    case 'tip-latest':
      data['tip-latest'] = { name: e.name, amount: e.amount, message: e.message };
      for (const k of ['tip-session', 'tip-week', 'tip-month', 'tip-total']) data[k] = { amount: Math.round(((data[k]?.amount ?? 0) + e.amount) * 100) / 100 };
      data['tip-count'] = { count: (data['tip-count']?.count ?? 0) + 1 };
      if (e.amount >= (data['tip-session-top-donation']?.amount ?? 0)) data['tip-session-top-donation'] = { name: e.name, amount: e.amount };
      recent('tip-recent', { name: e.name, type: 'tip', amount: e.amount });
      return true;
    case 'raid-latest':
      data['raid-latest'] = { name: e.name, amount: e.amount };
      recent('raid-recent', { name: e.name, type: 'raid', amount: e.amount });
      return true;
    default: return false;
  }
}

// ---------------- лента своих виджетов (SSE, read-only) ----------------
const FEED_MAX_CLIENTS = 100;

export const chatWidgetFeed = {
  clients: new Set(),
  session: sessionSkeleton(),
  enabled: () => false,       // index.js: settings.chatWidget.customEnabled
  deps: null,                 // index.js: { buildParts, chatRole, sanitizeHexColor, badgeInfo }
  lastMsg: null,              // для теста «удалить последнее»

  _send(c, obj) {
    try { c.res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { this.clients.delete(c); }
  },
  attach(res, { widget = '' } = {}) {
    if (this.clients.size >= FEED_MAX_CLIENTS) return null;
    const c = { res, widget: isValidWidgetName(widget) ? widget : '' };
    this.clients.add(c);
    this._send(c, { t: 'hello', enabled: this.enabled() === true });
    return c;
  },
  detach(c) { this.clients.delete(c); },

  /** Событие всем (или одному виджету): n — наше, se — SE. force — даже при выключенном модуле (тесты). */
  broadcast({ n = null, se = null } = {}, { widget = '', force = false } = {}) {
    if (!force && this.enabled() !== true) return 0;
    let sessionChanged = false;
    if (se && !(se.event?.isTest) && !n?.data?.test) sessionChanged = applySessionEvent(this.session, se);
    if (!this.clients.size) return 0;
    let sent = 0;
    for (const c of [...this.clients]) {
      if (widget && c.widget !== widget) continue;
      this._send(c, { t: 'ev', n, se });
      if (sessionChanged) this._send(c, { t: 'session', session: this.session });
      sent += 1;
    }
    return sent;
  },

  /** Сообщение чата (уже прошло фильтры чат-виджета). */
  chat(m, broadcasterId, { test = false, force = false } = {}) {
    if (!this.deps) return null;
    const msg = buildRichMessage(m, { broadcasterId, deps: this.deps, test });
    this.lastMsg = { id: msg.id, userId: msg.userId };
    this.broadcast({ n: { type: 'message', data: msg }, se: seMessageEvent(msg, { broadcasterId }) }, { force });
    const ch = cheerEvents(msg);
    if (ch) this.broadcast(ch, { force });
    return msg;
  },
  deleteMessage(id, opts = {}) {
    const msgId = String(id ?? '').slice(0, 64);
    if (!msgId) return;
    this.broadcast({ n: { type: 'delete', data: { id: msgId } }, se: { listener: 'delete-message', event: { msgId } } }, opts);
  },
  clearUser(userId, login = '', opts = {}) {
    const uid = String(userId ?? '').slice(0, 40);
    if (!uid) return;
    this.broadcast({ n: { type: 'clear-user', data: { userId: uid, login: String(login ?? '').slice(0, 40) } }, se: { listener: 'delete-messages', event: { userId: uid } } }, opts);
  },
  clearAll(opts = {}) {
    // у SE отдельного события «очистить всё» нет — шлём только своё
    this.broadcast({ n: { type: 'clear', data: {} }, se: null }, opts);
  },
  /** Алерты бота из шины оверлея. */
  fromOverlay(ev) {
    const pair = alertToWidgetEvents(ev);
    if (pair) this.broadcast(pair);
  },
  /** Кнопка поля «button» из панели → виджету (SE: widget-button). */
  button(widget, field, value) {
    return this.broadcast({
      n: { type: 'button', data: { field, value } },
      se: { listener: 'widget-button', event: { listener: 'widget-button', field, value } },
    }, { widget, force: true });
  },
  /** Виджет пересохранили — его страницы перезагружаются (как SE при правке полей). */
  reload(widget) {
    for (const c of [...this.clients]) if (!widget || c.widget === widget) this._send(c, { t: 'reload' });
  },
  status() {
    const on = this.enabled() === true;
    for (const c of [...this.clients]) this._send(c, { t: 'hello', enabled: on });
  },
};

// ---------------- демо (без сервера событий): готовые пары событий по номеру ----------------
const DEMO_USERS = [
  { user: 'Lunaria', login: 'lunaria', color: '#ff7eb6', badges: [{ set_id: 'subscriber', id: '12', info: '14' }] },
  { user: 'ModCat', login: 'modcat', color: '#3fd18b', badges: [{ set_id: 'moderator', id: '1', info: '' }] },
  { user: 'VipFox', login: 'vipfox', color: '#c58cff', badges: [{ set_id: 'vip', id: '1', info: '' }] },
  { user: 'просто_зритель', login: 'prosto_zritel', color: '', badges: [] },
  { user: 'Streamer', login: 'streamer', color: '#ff9f43', badges: [{ set_id: 'broadcaster', id: '1', info: '' }, { set_id: 'subscriber', id: '0', info: '1' }] },
];
const DEMO_TEXTS = [
  { text: 'привет стрим! Kappa', emote: { id: '25', name: 'Kappa' } },
  { text: 'а это длинное сообщение, чтобы проверить перенос строк: виджет должен красиво переносить текст и не вылезать за край экрана' },
  { text: 'машет всем', action: true },
  { text: 'gg wp <b>это не жирный</b> — HTML из чата не исполняется' },
  { text: 'LUL LUL LUL', emotesAll: { id: '425618', name: 'LUL' } },
];

/** Тестовое сообщение EventSub (роль/текст) — для демо и кнопок теста. */
export function demoEventSubMessage(i = 0, { role = '', text = '', user = '' } = {}) {
  const roleIdx = { sub: 0, mod: 1, vip: 2, all: 3, broadcaster: 4 };
  const u = { ...DEMO_USERS[role && roleIdx[role] !== undefined ? roleIdx[role] : i % DEMO_USERS.length] };
  if (user) { u.user = String(user).slice(0, 40); u.login = u.user.toLowerCase().replace(/[^a-z0-9_]/g, '') || 'test'; }
  const t = text ? { text: String(text).slice(0, 500) } : DEMO_TEXTS[i % DEMO_TEXTS.length];
  const fragments = [];
  if (t.emotesAll) {
    t.text.split(' ').forEach((w, k) => { if (k) fragments.push({ type: 'text', text: ' ' }); fragments.push({ type: 'emote', text: w, emote: { id: t.emotesAll.id } }); });
  } else if (t.emote && t.text.endsWith(t.emote.name)) {
    fragments.push({ type: 'text', text: t.text.slice(0, -t.emote.name.length) }, { type: 'emote', text: t.emote.name, emote: { id: t.emote.id } });
  } else fragments.push({ type: 'text', text: t.text });
  return {
    message_id: `demo-${Date.now().toString(36)}-${i}`,
    chatter_user_id: `9${String(1000 + (i % 50))}`,
    chatter_user_login: u.login,
    chatter_user_name: u.user,
    color: u.color,
    badges: u.badges,
    message: { text: t.action ? `\u0001ACTION ${t.text}\u0001` : t.text, fragments },
    message_type: 'text',
  };
}

/** Пара событий демо по номеру: каждое 7-е — алерт, остальное — сообщения. */
export function demoEvents(i, deps, { broadcasterId = '' } = {}) {
  const k = Math.max(0, Math.floor(Number(i) || 0));
  if (k % 7 === 6) {
    const kinds = [{ kind: 'follow', user: 'NewFollower' }, { kind: 'resub', user: 'Lunaria', months: 14 }, { kind: 'raid', user: 'RaidLeader', viewers: 42 }, { kind: 'donate-alert', user: 'Щедрый', amount: '500 ₽', message: 'на котиков' }];
    const p = alertToWidgetEvents({ ...kinds[Math.floor(k / 7) % kinds.length], test: true });
    p.se.event.isTest = true;
    return [p];
  }
  const msg = buildRichMessage(demoEventSubMessage(k), { broadcasterId, deps, test: true });
  return [{ n: { type: 'message', data: msg }, se: seMessageEvent(msg, { broadcasterId }) }];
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
const readJson = async (req, limit = 2 * 1024 * 1024) => {
  const b = await readBody(req, limit);
  try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch { throw fail('Битый JSON'); }
};

const cfgOf = (app) => app?.settings?.chatWidget ?? {};

/** Имя виджета для рамки 💬 общего оверлея: '' — встроенный чат (и если виджета уже нет). */
export function overlayChatWidgetName(cfg, base = CHAT_WIDGETS_DIR) {
  const n = cfg?.overlayCustom;
  return isValidWidgetName(n) && chatWidgetExists(n, base) ? n : '';
}

/** Список для панели. */
export function chatWidgetsPanelState(cfg, base = CHAT_WIDGETS_DIR) {
  return {
    enabled: cfg?.customEnabled === true,
    overlayCustom: overlayChatWidgetName(cfg, base),
    widgets: listChatWidgetNames(base).map((n) => {
      const w = readChatWidget(n, base);
      return w && { name: n, title: w.title, errors: w.errors, assets: w.assets.length, size: w.size };
    }).filter(Boolean),
    templates: CHAT_WIDGET_TEMPLATES,
    limits: CHAT_WIDGET_LIMITS,
  };
}

/** Стартовые данные страницы: всё, что SE отдаёт в onWidgetLoad (без токенов). */
export function chatWidgetBoot(w, { app = null } = {}) {
  const st = app?.state ?? {};
  const login = String(app?.channels?.list?.()?.[0]?.login ?? st.channels?.[0]?.login ?? '').slice(0, 40);
  return {
    name: w.name,
    feed: `/chatw/feed?w=${encodeURIComponent(w.name)}`,
    fieldData: w.fieldData,
    channel: { username: login, id: String(st.broadcasterId ?? ''), providerId: String(st.broadcasterId ?? ''), avatar: '', apiToken: '' },
    currency: { code: 'RUB', name: 'Российский рубль', symbol: '₽' },
    session: chatWidgetFeed.session,
  };
}

/**
 * Маршруты своих чат-виджетов. true — запрос обслужен.
 * Зовётся из server.js ПОСЛЕ хост-гейта и CSRF-гарда, ДО статики.
 */
export async function handleChatWidgetHttp(req, res, u, route, app) {
  const method = req.method;

  // рамка 💬 общего оверлея (iframe с /chat без параметров) → свой виджет, если выбран
  if (route === '/chat' && method === 'GET' && !u.search && String(req.headers['sec-fetch-dest'] ?? '') === 'iframe') {
    const n = overlayChatWidgetName(cfgOf(app));
    if (!n) return false;
    send(res, 302, '', { Location: `/chatw/${n}/?ovframe=1` });
    return true;
  }

  // клиент API (CORS *: страница в песочнице), jQuery, панельный модуль
  if ((route === '/chat-widget-api.js' || route === `/${JQUERY_FILE}` || route === '/chat-widgets-panel.js') && method === 'GET') {
    try {
      send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, ...route.slice(1).split('/'))), { 'Content-Type': 'text/javascript; charset=utf-8', ...(route === '/chat-widgets-panel.js' ? {} : CORS) });
    } catch { send(res, 404, 'not found'); }
    return true;
  }

  // 📖 инструкция
  if (route === '/docs/chat-widget' && method === 'GET') {
    let md = '';
    try { md = fs.readFileSync(CHAT_WIDGET_DOC_MD, 'utf8'); } catch { md = '# Инструкция не найдена\n\nФайл docs/custom-chat-widget.md пропал — переустанови бота.'; }
    send(res, 200, goalDocsPageHtml(md), { 'Content-Type': 'text/html; charset=utf-8' });
    return true;
  }
  if (route === '/docs/chat-widget.md' && method === 'GET') {
    try {
      send(res, 200, fs.readFileSync(CHAT_WIDGET_DOC_MD), { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="custom-chat-widget.md"' });
    } catch { send(res, 404, 'not found'); }
    return true;
  }

  // read-only: лента событий и демо-события (CORS *)
  if (route === '/chatw/feed' || route === '/chatw/demo') {
    if (method === 'OPTIONS') { send(res, 204, '', { ...CORS, 'Access-Control-Allow-Methods': 'GET' }); return true; }
    if (method !== 'GET') { send(res, 405, 'method not allowed', CORS); return true; }
    if (route === '/chatw/demo') {
      if (!chatWidgetFeed.deps) { sendJson(res, 503, { error: 'не готово' }, CORS); return true; }
      sendJson(res, 200, demoEvents(u.searchParams.get('i'), chatWidgetFeed.deps, { broadcasterId: String(app?.state?.broadcasterId ?? '') }), CORS);
      return true;
    }
    res.writeHead(200, { ...SEC, ...CORS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    const c = chatWidgetFeed.attach(res, { widget: u.searchParams.get('w') || '' });
    if (!c) { res.end(); return true; }
    const keep = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* закроется */ } }, 25_000);
    req.on('close', () => { clearInterval(keep); chatWidgetFeed.detach(c); });
    return true;
  }

  // страница виджета и его ассеты
  if (route.startsWith('/chatw/')) {
    if (method !== 'GET' && method !== 'HEAD') { send(res, 405, 'method not allowed'); return true; }
    const rest = route.slice('/chatw/'.length);
    const slash = rest.indexOf('/');
    const name = slash === -1 ? rest : rest.slice(0, slash);
    if (!chatWidgetExists(name)) { send(res, 404, 'нет такого виджета', { 'Content-Type': 'text/plain; charset=utf-8' }); return true; }
    if (slash === -1) { send(res, 301, '', { Location: `/chatw/${name}/${u.search}` }); return true; }
    let rel = rest.slice(slash + 1);
    try { rel = rel.split('/').map(decodeURIComponent).join('/'); } catch { send(res, 400, 'bad path'); return true; }
    const headers = { 'Content-Security-Policy': CHAT_WIDGET_CSP, 'Referrer-Policy': 'no-referrer', ...CORS };
    if (rel === '' || rel === 'index.html') {
      const w = readChatWidget(name);
      const body = composeChatWidgetPage({ html: w.html, css: w.css, js: w.js, fields: w.fields, fieldData: w.fieldData, boot: chatWidgetBoot(w, { app }), title: w.title });
      send(res, 200, method === 'HEAD' ? '' : body, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      return true;
    }
    const full = resolveChatWidgetFile(name, rel);
    const type = widgetFileType(rel);
    if (!full || !type || type.startsWith('text/html')) { send(res, 404, 'not found', { 'Content-Type': 'text/plain; charset=utf-8' }); return true; }
    try { send(res, 200, method === 'HEAD' ? '' : fs.readFileSync(full), { ...headers, 'Content-Type': type }); } catch { send(res, 404, 'not found'); }
    return true;
  }

  // ---------- панель (CSRF-гард уже пройден) ----------
  if (!route.startsWith('/api/chat-widgets')) return false;
  const log = (message) => { try { app?.logs?.system?.push?.({ level: 'info', message }); } catch { /* лог не важнее дела */ } };
  try {
    if (method === 'GET') {
      if (route === '/api/chat-widgets') { sendJson(res, 200, chatWidgetsPanelState(cfgOf(app))); return true; }
      if (route === '/api/chat-widgets/get') {
        const w = readChatWidget(String(u.searchParams.get('name') ?? ''));
        if (!w) { sendJson(res, 404, { error: 'Нет такого виджета' }); return true; }
        sendJson(res, 200, { widget: w });
        return true;
      }
      if (route === '/api/chat-widgets/export') {
        const name = String(u.searchParams.get('name') ?? '');
        const ex = exportChatWidget(name);
        send(res, 200, JSON.stringify(ex, null, 2), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="chat-widget-${name}.json"` });
        return true;
      }
      sendJson(res, 405, { error: 'method not allowed' });
      return true;
    }
    if (method !== 'POST') { sendJson(res, 405, { error: 'method not allowed' }); return true; }
    if (route === '/api/chat-widgets/asset') {
      const name = String(u.searchParams.get('name') ?? '');
      const buf = await readBody(req, CHAT_WIDGET_LIMITS.assetBytes + 1);
      const r = writeChatWidgetAsset(name, u.searchParams.get('path'), buf);
      chatWidgetFeed.reload(name);
      sendJson(res, 200, { ...r, widget: readChatWidget(name) });
      return true;
    }
    const body = await readJson(req);
    const name = String(body.name ?? '');
    switch (route) {
      case '/api/chat-widgets/create': {
        const w = createChatWidget(name, { template: String(body.template ?? ''), replace: body.replace === true });
        log(`💬 Свой чат-виджет создан: ${w.name}`);
        sendJson(res, 200, { widget: w, ...chatWidgetsPanelState(cfgOf(app)) });
        return true;
      }
      case '/api/chat-widgets/import': {
        const code = { html: body.html ?? '', css: body.css ?? '', js: body.js ?? '', fields: body.fields ?? '{}', data: body.data ?? {} };
        for (const k of ['html', 'css', 'js']) if (typeof code[k] !== 'string') throw fail(`${k.toUpperCase()}: нужна строка`);
        if (typeof code.data === 'string') { try { code.data = JSON.parse(code.data || '{}'); } catch { throw fail('Значения (data) — не JSON'); } }
        const w = createChatWidget(name, { code, replace: body.replace === true });
        chatWidgetFeed.reload(name);
        log(`💬 Свой чат-виджет импортирован: ${w.name}`);
        sendJson(res, 200, { widget: w, ...chatWidgetsPanelState(cfgOf(app)) });
        return true;
      }
      case '/api/chat-widgets/save': {
        const patch = {};
        for (const k of ['html', 'css', 'js', 'fields', 'data']) if (body[k] !== undefined) patch[k] = body[k];
        const w = saveChatWidget(name, patch);
        chatWidgetFeed.reload(name);
        sendJson(res, 200, { widget: w });
        return true;
      }
      case '/api/chat-widgets/rename': {
        const from = String(body.from ?? '');
        const to = String(body.to ?? '');
        renameChatWidget(from, to);
        if (cfgOf(app).overlayCustom === from) app?.saveSettings?.({ chatWidget: { overlayCustom: to } });
        chatWidgetFeed.reload(from);
        sendJson(res, 200, chatWidgetsPanelState(cfgOf(app)));
        return true;
      }
      case '/api/chat-widgets/duplicate': {
        const w = duplicateChatWidget(String(body.from ?? ''), String(body.to ?? ''));
        sendJson(res, 200, { widget: w, ...chatWidgetsPanelState(cfgOf(app)) });
        return true;
      }
      case '/api/chat-widgets/delete': {
        deleteChatWidget(name);
        if (cfgOf(app).overlayCustom === name) app?.saveSettings?.({ chatWidget: { overlayCustom: '' } });
        chatWidgetFeed.reload(name);
        log(`💬 Свой чат-виджет удалён: ${name}`);
        sendJson(res, 200, chatWidgetsPanelState(cfgOf(app)));
        return true;
      }
      case '/api/chat-widgets/asset-delete': {
        deleteChatWidgetAsset(name, body.path);
        chatWidgetFeed.reload(name);
        sendJson(res, 200, { widget: readChatWidget(name) });
        return true;
      }
      case '/api/chat-widgets/button': {
        const w = readChatWidget(name);
        if (!w) throw fail('Нет такого виджета', 404);
        const f = w.fields.find((x) => x.key === String(body.field ?? '') && x.type === 'button');
        if (!f) throw fail('Нет такой кнопки в полях');
        sendJson(res, 200, { ok: true, sent: chatWidgetFeed.button(name, f.key, f.value) });
        return true;
      }
      case '/api/chat-widgets/test': {
        sendJson(res, 200, { ok: true, sent: runChatWidgetTest(body, app) });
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

/** Тесты из панели: сообщение роли, алерты, удаление последнего, очистка. Идут даже при выключенном модуле. */
export function runChatWidgetTest(body = {}, app = null) {
  const widget = isValidWidgetName(body.widget) ? body.widget : '';
  const opts = { widget, force: true };
  const kind = String(body.kind ?? 'message');
  const bc = String(app?.state?.broadcasterId ?? '');
  switch (kind) {
    case 'message': {
      if (!chatWidgetFeed.deps) return 0;
      const m = demoEventSubMessage(Math.floor(Math.random() * 1000), { role: String(body.role ?? 'all'), text: String(body.text ?? ''), user: String(body.user ?? '') });
      const msg = buildRichMessage(m, { broadcasterId: bc, deps: chatWidgetFeed.deps, test: true });
      chatWidgetFeed.lastMsg = { id: msg.id, userId: msg.userId };
      return chatWidgetFeed.broadcast({ n: { type: 'message', data: msg }, se: seMessageEvent(msg, { broadcasterId: bc }) }, opts);
    }
    case 'delete':
      if (!chatWidgetFeed.lastMsg) return 0;
      chatWidgetFeed.deleteMessage(chatWidgetFeed.lastMsg.id, opts);
      return 1;
    case 'clear-user':
      if (!chatWidgetFeed.lastMsg?.userId) return 0;
      chatWidgetFeed.clearUser(chatWidgetFeed.lastMsg.userId, '', opts);
      return 1;
    case 'clear':
      chatWidgetFeed.clearAll(opts);
      return 1;
    case 'cheer': {
      const p = { n: { type: 'cheer', data: { user: 'BitsFan', amount: 100, message: 'Cheer100 держи!', test: true } }, se: { listener: 'cheer-latest', event: { type: 'cheer', name: 'BitsFan', displayName: 'BitsFan', amount: 100, message: 'Cheer100 держи!', isTest: true } } };
      return chatWidgetFeed.broadcast(p, opts);
    }
    default: {
      const map = {
        follow: { kind: 'follow', user: 'NewFollower' },
        sub: { kind: 'sub', user: 'FreshSub' },
        resub: { kind: 'resub', user: 'Lunaria', months: 14 },
        subgift: { kind: 'subgift', user: 'Santa', recipient: 'LuckyOne' },
        raid: { kind: 'raid', user: 'RaidLeader', viewers: 42 },
        tip: { kind: 'donate-alert', user: 'Щедрый', amount: '500 ₽', message: 'на котиков' },
      };
      if (!map[kind]) return 0;
      const p = alertToWidgetEvents({ ...map[kind], test: true });
      p.n.data.test = true;
      return chatWidgetFeed.broadcast(p, opts);
    }
  }
}
