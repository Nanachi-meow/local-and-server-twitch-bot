// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 💰 Алерты донатов: перехват донатов (хук DonaTimer.addDonation → onDonation)
 * и проигрывание на оверлее (kind 'donate-alert') + опциональное дублирование в чат.
 *
 * Модель (settings.donateAlerts):
 *   { alerts: [...], presets: [...] }
 * Алерт:  { id, name, enabled, match: { op, from, to, eq }, layout: [...],
 *           durationSec, fadeSec, chatEnabled, chatTemplate,
 *           group, weight, textDelaySec, textDurationSec, tts: {...}, compose: { kind, box } }
 * Элементы layout — те же объекты, что в других редакторах раскладки:
 *   text (токены {user}/{username}/{amount}/{message}) / image (вкл. gif) / video / sound / backdrop.
 *   У текста — роль (title/message), стиль шрифта, фон, перенос/подгон; у всех — anim { in, out }.
 *
 * Правила сумм: any=всегда, from=сумма≥from, to=сумма≤to, range=from..to, eq=ровно,
 * random=«случайный вариант» (соревнуется с подошедшими по сумме весом частоты).
 * Приоритет: точные (eq, range) бьют «от/до»; среди равноприоритетных — взвешенный
 * рандом (вес «редко/средне/часто», у всех по умолчанию «средне» = прежний равный).
 * Ни одного подходящего включённого алерта → тихо (таймер донатона работает как раньше).
 *
 * Миграция: новых полей у старых алертов нет — normalizeAlert/normalizeLayout дают
 * дефолты, которые повторяют прежнее поведение (вес «средне», текст сразу и до конца,
 * без анимаций и озвучки, жирный шрифт с прежней тенью). Рендер оверлея тоже терпит
 * отсутствие полей (settings.json со старыми алертами не переписывается при старте).
 */

import {
  DA_MATCH_OPS, matchAmount, alertPriority, pickAlert, daWeight, daVars, daTtsText,
  daNormalizeTts, daNormalizeAnim, daColor, DA_ALIGNS, DA_LAYOUT_KINDS,
} from '../public/da-render.js';
import { ttsPrepareText, ttsAllowedVoices, ttsDefaultVoice, buildSileroRequest, normalizeVoiceName } from './tts-silero.js';

// выбор по сумме/весу живёт в общем модуле (панель считает по нему вероятности) —
// здесь реэкспорт под прежними именами
export { matchAmount, alertPriority, pickAlert };

export const MATCH_OPS = DA_MATCH_OPS;
export const DA_EL_TYPES = ['text', 'image', 'video', 'sound', 'backdrop'];

/** Whitelist медиа алертов (имена файлов overlay-media/, отдаётся /media/<имя>). */
export const DA_MEDIA_EXT = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'],
  audio: ['mp3', 'ogg', 'wav', 'm4a', 'flac'],
  video: ['mp4', 'webm', 'mov', 'm4v', 'ogv'],
};

export const IMPORT_MAX_BYTES = 512 * 1024;

/** Лимит байт импорта (UTF-8) — обмен файлом/ссылкой до 512 КБ. */
export function importBytesFit(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8') <= IMPORT_MAX_BYTES;
}

/** Тип файла по расширению: 'image' | 'audio' | 'video' | null (не из whitelist). */
export function fileKind(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  for (const [kind, list] of Object.entries(DA_MEDIA_EXT)) {
    if (list.includes(ext)) return kind;
  }
  return null;
}

/** Разрешён ли файл для элемента алерта (строгий whitelist: без exe/текста/скриптов и путей). */
export function mediaAllowed(name) {
  const s = String(name ?? '');
  if (!s || /[\\/]/.test(s)) return false;
  return fileKind(s) !== null;
}

/** Число или дефолт (пустая строка/null — «не задано», не 0). */
function numOr(v, dflt) {
  if (v === null || v === undefined || v === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

/** Число с клампом. */
function num(v, min, max, dflt) {
  const n = numOr(v, dflt);
  return Math.max(min, Math.min(max, n));
}

/** Сумма ₽ → короткая строка без хвостовых нулей (150 → «150», 99.5 → «99.5»). */
export function fmtRub(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 100) / 100);
}

/** Подстановка токенов: {user}, {amount}, {message} — неизвестные убираются. */
export function fillTokens(template = '', vars = {}) {
  return String(template ?? '')
    .replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

/** Очередь алертов донатов: играют по одному, лишние не копятся.
 * Cap (5): сверх — дроп с счётчиком (панель честно предупреждает). */
export class AlertQueue {
  constructor(cap = 5) {
    this.cap = Math.max(1, Math.round(Number(cap) || 5));
    this.items = [];
    this.dropped = 0;
  }
  push(ev) {
    if (this.items.length >= this.cap) {
      this.dropped += 1;
      return false;
    }
    this.items.push(ev);
    return true;
  }
  shift() { return this.items.shift() ?? null; }
  get size() { return this.items.length; }
}

/** Имя медиа-файла: без путей, ≤120, только whitelist. */
function mediaName(v, kind) {
  const name = String(v ?? '').replace(/[\\/]/g, '').trim().slice(0, 120);
  if (!name) return '';
  if (kind && fileKind(name) !== kind) return '';
  return name;
}

/** Цвет: короткая строка, hex или пусто. */
function colorName(v) {
  const s = String(v ?? '').trim().slice(0, 20);
  return /^(#[0-9a-f]{3,8}|rgba?\([\d,. ]+\)|[a-z]+)$/i.test(s) ? s : '';
}

/** Стиль текстового объекта (стилизатор шрифта). Дефолты = прежний вид оверлея:
 *  жирный 700, тень 0 2px 10px rgba(0,0,0,.85), выравнивание не задано, перенос строк. */
export function normalizeTextStyle(o = {}) {
  const role = ['title', 'message'].includes(String(o.role)) ? String(o.role) : '';
  return {
    role,
    fontWeight: Math.round(num(o.fontWeight, 100, 900, 700) / 100) * 100,
    italic: o.italic === true,
    align: DA_ALIGNS.includes(String(o.align ?? '')) ? String(o.align ?? '') : '',
    letterSpacing: Math.round(num(o.letterSpacing, -10, 50, 0) * 10) / 10,
    lineHeight: Math.round(num(o.lineHeight, 0, 3, 0) * 100) / 100, // 0 — «обычная»
    gradient: o.gradient === true,
    color2: daColor(o.color2) || '#ffb454',
    gradientAngle: Math.round(num(o.gradientAngle, 0, 360, 90)),
    strokeWidth: Math.round(num(o.strokeWidth, 0, 20, 0) * 10) / 10,
    strokeColor: daColor(o.strokeColor) || '#000000',
    shadow: o.shadow !== false,
    shadowX: Math.round(num(o.shadowX, -50, 50, 0)),
    shadowY: Math.round(num(o.shadowY, -50, 50, 2)),
    shadowBlur: Math.round(num(o.shadowBlur, 0, 100, 10)),
    shadowColor: daColor(o.shadowColor) || 'rgba(0,0,0,.85)',
    glow: Math.round(num(o.glow, 0, 60, 0)),
    glowColor: daColor(o.glowColor),
    bg: daColor(o.bg), // фон плашки текста (rgba), '' — без фона
    wrap: o.wrap !== false,
    autoFit: o.autoFit === true,
    minFontSize: Math.round(num(o.minFontSize, 8, 200, 14)),
    maxLength: Math.round(num(o.maxLength, 0, 1000, 0)), // 0 — без лимита (только {message})
  };
}

/** Нормализация layout: элементы известных типов, числа зажаты, медиа из whitelist.
 *  'gif' — та же картинка (список image включает gif/apng). */
export function normalizeLayout(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < Math.min(raw.length, 30); i++) {
    const o = raw[i];
    if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
    let type = String(o.type || '');
    if (type === 'gif') type = 'image'; // гиф — это картинка
    if (!DA_EL_TYPES.includes(type)) continue;
    const el = {
      id: String(o.id || `el-${type}-${i}`).slice(0, 48),
      type,
      x: Math.round(num(o.x, -500, 2500, 0)),
      y: Math.round(num(o.y, -500, 2500, 0)),
      w: Math.round(num(o.w, 20, 2500, 300)),
      h: Math.round(num(o.h, 20, 2500, 200)),
      opacity: Math.round(num(o.opacity, 0, 100, 100)),
      z: Math.round(num(o.z, 0, 30, 1)),
      rotate: Math.round(num(o.rotate, -45, 45, 0)),
      radius: Math.round(num(o.radius, 0, 200, 0)),
      borderColor: colorName(o.borderColor),
      borderWidth: Math.round(num(o.borderWidth, 0, 12, 0)),
      visible: o.visible !== false,
    };
    if (type === 'text') {
      el.text = String(o.text ?? '').slice(0, 400);
      el.color = colorName(o.color) || '#ffffff';
      el.fontSize = Math.round(num(o.fontSize, 8, 200, 48));
      el.fontFamily = String(o.fontFamily || '').slice(0, 80);
      Object.assign(el, normalizeTextStyle(o));
    } else if (type === 'backdrop') {
      el.color = colorName(o.color) || '#1a0f0a';
      el.image = mediaName(o.image, 'image');
    } else if (type === 'image') {
      el.image = mediaName(o.image, 'image');
    } else if (type === 'video') {
      el.video = mediaName(o.video, 'video');
      el.volume = Math.round(num(o.volume, 0, 100, 85));
      el.videoSound = o.videoSound !== false; // «звук из видео вкл/выкл»
    } else if (type === 'sound') {
      el.sound = mediaName(o.sound, 'audio');
      el.volume = Math.round(num(o.volume, 0, 100, 80));
    }
    if (type !== 'sound') el.anim = daNormalizeAnim(o.anim); // нет поля → без анимаций (как было)
    out.push(el);
  }
  return out;
}

/** Нормализация алерта; null если это не алерт (нет валидных элементов). */
export function normalizeAlert(raw, { newId = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const layout = normalizeLayout(raw.layout);
  if (!layout.length) return null;
  const m = (raw.match && typeof raw.match === 'object' && !Array.isArray(raw.match)) ? raw.match : {};
  const op = MATCH_OPS.includes(String(m.op)) ? String(m.op) : 'any';
  const nId = newId ? `da-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` : String(raw.id || '').slice(0, 48);
  return {
    id: nId || `da-no-id-${Math.random().toString(36).slice(2, 8)}`,
    name: String(raw.name || '').trim().slice(0, 60) || 'Алерт',
    enabled: raw.enabled !== false,
    match: {
      op,
      from: numOr(m.from, null),
      to: numOr(m.to, null),
      eq: numOr(m.eq, null),
    },
    layout,
    durationSec: Math.round(num(raw.durationSec, 3, 30, 8)),
    fadeSec: Math.round(num(raw.fadeSec, 0.1, 5, 0.6) * 10) / 10,
    chatEnabled: raw.chatEnabled === true,
    chatTemplate: String(raw.chatTemplate ?? '💸 {user} — {amount}₽').slice(0, 200),
    // ↓ новые поля (нет у старых алертов → дефолты = прежнее поведение)
    group: String(raw.group ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40),
    weight: daWeight(raw.weight),
    textDelaySec: Math.round(num(raw.textDelaySec, 0, 30, 0) * 10) / 10,
    textDurationSec: Math.round(num(raw.textDurationSec, 0, 30, 0) * 10) / 10, // 0 — до конца алерта
    tts: daNormalizeTts(raw.tts),
    compose: normalizeCompose(raw.compose),
  };
}

/** Последняя применённая композиция «Вида» (рамка нужна, чтобы повторное применение не «уползало»). */
function normalizeCompose(raw) {
  const c = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const kind = DA_LAYOUT_KINDS.includes(String(c.kind)) ? String(c.kind) : '';
  const b = (c.box && typeof c.box === 'object') ? c.box : null;
  const box = b && Number(b.w) >= 100 && Number(b.h) >= 100
    ? { x: Math.round(num(b.x, -500, 2500, 0)), y: Math.round(num(b.y, -500, 2500, 0)), w: Math.round(num(b.w, 100, 2500, 1100)), h: Math.round(num(b.h, 100, 2500, 600)) }
    : null;
  return { kind, box };
}

/** Нормализация заготовки (снимок раскладки для повторного использования). */
export function normalizePreset(raw, { newId = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const layout = normalizeLayout(raw.layout);
  if (!layout.length) return null;
  const id = newId ? `p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : String(raw.id || '').slice(0, 48);
  return { id: id || `p-no-id`, name: String(raw.name || '').trim().slice(0, 60) || 'Заготовка', layout };
}

/** Список алертов для настроек: валидные, ≤50, уникальные id (дубль получает новый). */
export function sanitizeAlertsList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list.slice(0, 50)) {
    const a = normalizeAlert(raw);
    if (!a) continue;
    if (!a.id || seen.has(a.id)) a.id = `da-${Date.now()}-${out.length}-${Math.random().toString(36).slice(2, 8)}`;
    seen.add(a.id);
    out.push(a);
  }
  return out;
}

/** Список заготовок для настроек: валидные, ≤30, уникальные id. */
export function sanitizePresetsList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list.slice(0, 30)) {
    const p = normalizePreset(raw);
    if (!p) continue;
    if (!p.id || seen.has(p.id)) p.id = `p-${Date.now()}-${out.length}-${Math.random().toString(36).slice(2, 6)}`;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

/** Строгая валидация импорта. Формат наш, публика:
 *   { format: 'twitch-bot-donate-alert',  version: 1, alert: {...} }  — один алерт
 *   { format: 'twitch-bot-donate-alerts', version: 1, alerts: [...] }  — список (экспорт «все»)
 *   голый объект-алерт { name, match, layout } тоже принимается.
 * Всё прочее (мусор, чужая схема, пустой layout) → { error }. */
export function validateImportSchema(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) {
    return { error: 'Структура не похожа на наш формат: нужен объект (один алерт или { alert(s) })' };
  }
  const fmt = String(j.format || '');
  if (fmt && fmt !== 'twitch-bot-donate-alert' && fmt !== 'twitch-bot-donate-alerts') {
    return { error: `Чужая схема «${fmt}» — поддерживается только twitch-bot-donate-alert(s)` };
  }
  const rawList = Array.isArray(j.alerts) ? j.alerts : (j.alert ? [j.alert] : (normalizeAlert(j) ? [j] : null));
  if (!rawList) return { error: 'Не нашла алертов: нужен объект alert или массив alerts с раскладкой' };
  const alerts = [];
  for (const raw of rawList) {
    const a = normalizeAlert(raw, { newId: false });
    if (!a) return { error: 'Алерт не прошёл проверку: layout должен быть непустым списком известных элементов (text/image/video/sound/backdrop)' };
    alerts.push(a);
  }
  if (!alerts.length) return { error: 'Список алертов пуст' };
  if (alerts.length > 50) alerts.length = 50;
  const presets = [];
  if (Array.isArray(j.presets)) {
    for (const raw of j.presets) {
      const p = normalizePreset(raw);
      if (p) presets.push(p);
    }
  }
  return { ok: true, alerts, presets };
}

/** Движок алертов донатов. Ни Twitch, ни оверлей не владеет:
 *  (overlay.push передаётся снаружи): каждый шаг в try/catch, падение шага не роняет остальные.
 *  Очередь показа живёт на странице оверлея (по одному, кап 5); здесь — пауза/пропуск/повтор
 *  командами kind:'donate-alert-ctl' и память «последний алерт» для «🔁 повторить». */
export class DonateAlerts {
  constructor({ settings, overlay, logs, say, tts = null } = {}) {
    this.settings = settings; // живой объект настроек (settings.donateAlerts)
    this.overlay = overlay;
    this.logs = logs;
    this.say = say; // async (text) => {} — отправка в чат жила в index.js (helix.sendMessage)
    this.tts = tts; // 🗣 TtsSilero (необязателен): озвучка сообщения доната голосом Silero
    this.paused = false;     // ⏸ пауза показа (в памяти: рестарт бота снимает паузу)
    this.lastAlertId = null; // для «не повторять подряд»
    this.lastPayload = null; // для «🔁 повторить последний»
    this.seq = 0;
  }

  cfg() { return this.settings?.donateAlerts ?? {}; }

  /** Донат по факту (хук donaTimer.onDonation). Подбирает алерт по сумме. */
  handle({ amount, name = '', message = '', channel = null } = {}) {
    try {
      const alerts = Array.isArray(this.cfg().alerts) ? this.cfg().alerts : [];
      const rub = Number(amount) || 0;
      const alert = pickAlert(alerts, rub, Math.random, { lastId: this.lastAlertId, noRepeat: this.cfg().noRepeat === true });
      if (!alert) return { ok: false, reason: 'no-match' }; // тишина — не ошибка
      this.lastAlertId = alert.id ?? null;
      return this.fire(alert, { amount: rub, name, message, channel });
    } catch (e) {
      return { ok: false, reason: 'error', error: String(e?.message || e) };
    }
  }

  /** Озвучка Silero доступна? (фича включена и Telegram подключён) */
  sileroReady() {
    return Boolean(this.tts && this.tts.connected === true && this.settings?.ttsSilero?.enabled === true);
  }

  /** Блок озвучки для оверлея: null — не озвучиваем. Silero — синтез ставится в очередь
   *  сразу, аудио приходит отдельным событием donate-alert-tts { seq, url }. */
  _ttsFor(alert, vars, seq) {
    const t = daNormalizeTts(alert?.tts);
    if (!t.enabled) return null;
    const text = daTtsText(t.template, vars);
    if (!text) return null;
    if (t.engine === 'browser') return { engine: 'browser', text, voice: t.voice, rate: t.rate, volume: t.volume };
    if (!this.sileroReady()) {
      this._log(`🗣 Озвучка доната пропущена: Silero не подключён (алерт «${alert?.name || '?'}»)`);
      return null;
    }
    const cfg = this.settings?.ttsSilero ?? {};
    const prepared = ttsPrepareText('', text, { ...cfg, blacklistUsers: [], ignoreCommands: false });
    if (!prepared) {
      this._log(`🗣 Озвучка доната пропущена: текст не прошёл фильтры TTS (латиница/длина/ЧС фраз) — алерт «${alert?.name || '?'}»`);
      return null;
    }
    const want = normalizeVoiceName(t.voice);
    const voice = want && ttsAllowedVoices(cfg).includes(want) ? want : ttsDefaultVoice(cfg);
    const volume = t.volume;
    const r = this.tts.enqueue(buildSileroRequest(voice, prepared), {
      onAudio: ({ url }) => {
        if (this.lastPayload?.seq === seq && this.lastPayload.tts) this.lastPayload.tts.url = url; // повтор сыграет готовое
        try { this.overlay?.push?.({ kind: 'donate-alert-tts', seq, url, volume }); } catch { /* оверлей недоступен */ }
      },
      onFail: (error) => {
        try { this.overlay?.push?.({ kind: 'donate-alert-tts', seq, error: String(error || 'не озвучено') }); } catch { /* тихо */ }
      },
    });
    if (!r?.ok) {
      this._log(`🗣 Озвучка доната пропущена: ${r?.error || 'Silero недоступен'}`);
      return null;
    }
    return { engine: 'silero', text, volume, pending: true };
  }

  _log(text) {
    try { this.logs?.events?.push?.({ kind: 'алерт-доната', channel: null, text }); } catch { /* лог не критичен */ }
  }

  /** Запуск конкретного алерта (тест кнопки — тот же путь, бот не различает). */
  fire(alert, { amount = 0, name = '', message = '', channel = null } = {}) {
    const user = String(name || 'кто-то');
    const amountStr = fmtRub(Number(amount) || 0);
    const vars = daVars({ user, amount: amountStr, message: String(message || '') });
    let pushed = false;
    // Тумблер «алерты донатов на /overlay» (карточка «Виджеты на оверлее»):
    // false — в оверлей не пушим, но чат-дубли и лог живут своей жизнью.
    // Поля нет у тех, кто сохранял настройки до его появления — прежнее
    // поведение: показываем. settings — живой объект, тумблер применяется
    // к следующему донату без пересоздания движка.
    if (this.cfg().enabled !== false) {
      try {
        this.seq += 1;
        const seq = `${Date.now().toString(36)}-${this.seq}`;
        const payload = {
          kind: 'donate-alert',
          seq,
          channel,
          user,
          amount: amountStr,
          message: String(message || ''),
          layout: Array.isArray(alert?.layout) ? alert.layout : [],
          durationSec: Number(alert?.durationSec) || 8,
          fadeSec: Number(alert?.fadeSec) || 0.6,
          textDelaySec: Number(alert?.textDelaySec) || 0,
          textDurationSec: Number(alert?.textDurationSec) || 0,
          alertName: String(alert?.name || ''),
          tts: null,
        };
        this.lastPayload = payload; // до синтеза: onAudio дописывает url в этот же объект
        payload.tts = this._ttsFor(alert, vars, seq);
        this.overlay?.push?.(payload);
        pushed = true;
      } catch { /* оверлей не должен ронять чат/лог и наоборот */ }
    }
    if (alert?.chatEnabled === true) {
      try {
        const text = fillTokens(alert.chatTemplate, vars).slice(0, 480);
        if (text.trim()) Promise.resolve(this.say?.(text)).catch(() => {});
      } catch { /* чат недоступен — алерт всё равно показан */ }
    }
    this._log(`💰 Алерт «${alert?.name || '?'}»${pushed ? ' ушёл в оверлей' : ' НЕ ушёл в оверлей'}: ${user} — ${amountStr}₽`);
    return { ok: pushed, alertId: alert?.id ?? null, alertName: alert?.name ?? '' };
  }

  /** Тест из панели: конкретный алерт («тест этого варианта») или случайный как на стриме
   *  (random:true — тот же выбор, что у живого доната). Ник/сумма/сообщение — свои. */
  test({ alertId = '', amount = 0, name = '', message = undefined, random = false } = {}) {
    try {
      const alerts = Array.isArray(this.cfg().alerts) ? this.cfg().alerts : [];
      const rub = Number(amount) || 100;
      const who = String(name || '').trim().slice(0, 40) || 'ТестовыйЗритель';
      // сообщение не передано (старая панель/кнопка без полей) — прежний тестовый текст;
      // пустая строка — честный донат без сообщения
      const msg = message === undefined || message === null ? 'тестовый донат — проверка алерта' : String(message).slice(0, 300);
      let alert;
      if (random) {
        alert = pickAlert(alerts, rub, Math.random, { lastId: this.lastAlertId, noRepeat: this.cfg().noRepeat === true });
        if (!alert) return { error: `При ${fmtRub(rub)} ₽ ни один включённый алерт не подходит — на стриме было бы тихо` };
        this.lastAlertId = alert.id ?? null;
      } else {
        alert = alerts.find((a) => String(a?.id) === String(alertId));
        if (!alert) return { error: 'Алерт не найден — возможно, удалён. Обнови панель (F5).' };
      }
      const template = JSON.parse(JSON.stringify(alert)); // снимок: тест не меняет настройки
      return this.fire(template, { amount: rub, name: who, message: msg });
    } catch (e) {
      return { error: String(e?.message || e) };
    }
  }

  /** Состояние очереди для панели/оверлея. */
  state() {
    return {
      paused: this.paused,
      hasLast: Boolean(this.lastPayload),
      lastName: this.lastPayload?.alertName ?? '',
      lastUser: this.lastPayload?.user ?? '',
      lastAmount: this.lastPayload?.amount ?? '',
    };
  }

  /** Управление показом: pause / resume / skip (снять текущий) / replay (повторить последний). */
  control(op) {
    const o = String(op || '');
    if (!['pause', 'resume', 'skip', 'replay'].includes(o)) return { error: 'Неизвестная команда очереди' };
    if (o === 'replay') {
      if (!this.lastPayload) return { error: 'Повторять нечего — алертов ещё не было (с запуска бота)' };
      if (this.cfg().enabled === false) return { error: 'Алерты донатов скрыты с оверлея — включи галку «показывать алерты на оверлее»' };
      this.seq += 1;
      const copy = JSON.parse(JSON.stringify(this.lastPayload));
      copy.seq = `${Date.now().toString(36)}-${this.seq}`;
      copy.replay = true;
      // Silero: аудио уже синтезировано — играет готовый url; не успело — повтор без голоса
      if (copy.tts?.engine === 'silero') copy.tts = copy.tts.url ? { ...copy.tts, pending: false } : null;
      try { this.overlay?.push?.(copy); } catch { /* оверлей недоступен */ }
      this._log(`🔁 Повтор алерта «${copy.alertName || '?'}»: ${copy.user} — ${copy.amount}₽`);
      return { ok: true, ...this.state() };
    }
    if (o === 'pause') this.paused = true;
    if (o === 'resume') this.paused = false;
    try { this.overlay?.push?.({ kind: 'donate-alert-ctl', op: o }); } catch { /* оверлей недоступен */ }
    return { ok: true, ...this.state() };
  }
}
