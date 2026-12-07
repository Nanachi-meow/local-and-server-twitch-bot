// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 💰 Алерты донатов: перехват донатов (хук DonaTimer.addDonation → onDonation)
 * и проигрывание на оверлее (kind 'donate-alert') + опциональное дублирование в чат.
 *
 * Модель (settings.donateAlerts):
 *   { alerts: [...], presets: [...] }
 * Алерт:  { id, name, enabled, match: { op, from, to, eq }, layout: [...],
 *           durationSec, fadeSec, chatEnabled, chatTemplate }
 * Элементы layout — те же объекты, что в других редакторах раскладки:
 *   text (токены {user}/{amount}/{message}) / image (вкл. gif) / video / sound / backdrop.
 *
 * Правила сумм: any=всегда, from=сумма≥from, to=сумма≤to, range=from..to, eq=ровно.
 * Приоритет: точные (eq, range) бьют «от/до»; среди равноприоритетных — случайный выбор.
 * Ни одного подходящего включённого алерта → тихо (таймер донатона работает как раньше).
 */

export const MATCH_OPS = ['any', 'from', 'to', 'range', 'eq'];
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

/** Подходит ли сумма под правило.
 *  from: amount ≥ from (пусто → 0); to: amount ≤ to (пусто → ∞);
 *  range: from ≤ amount ≤ to; eq: строго равно; any: всегда. Мусорный op → false. */
export function matchAmount(match = {}, amountRub = 0) {
  const amount = Number(amountRub);
  if (!Number.isFinite(amount)) return false;
  const op = String(match?.op || 'any');
  if (op === 'any') return true;
  if (op === 'from') return amount >= numOr(match?.from, 0);
  if (op === 'to') return amount <= numOr(match?.to, Number.POSITIVE_INFINITY);
  if (op === 'range') {
    return amount >= numOr(match?.from, 0) && amount <= numOr(match?.to, Number.POSITIVE_INFINITY);
  }
  if (op === 'eq') {
    const eq = Number(match?.eq);
    return Number.isFinite(eq) && amount === eq;
  }
  return false;
}

/** Приоритет точности: eq/range (2) > from/to (1) > any (0). */
export function alertPriority(alert) {
  const op = String(alert?.match?.op || 'any');
  if (op === 'eq' || op === 'range') return 2;
  if (op === 'from' || op === 'to') return 1;
  return 0;
}

/** Выбор алерта под донат: включённые + подходящие; из самого точного приоритета —
 *  случайный (rand инжектится для тестов). Ничего не подошло → null. */
export function pickAlert(alerts = [], amountRub = 0, rand = Math.random) {
  if (!Array.isArray(alerts)) return null;
  const pool = [];
  for (const a of alerts) {
    if (!a || a.enabled === false) continue;
    try {
      if (matchAmount(a.match, amountRub)) pool.push(a);
    } catch { /* кривой алерт не должен ломать выбор остальных */ }
  }
  if (!pool.length) return null;
  const top = Math.max(...pool.map(alertPriority));
  const best = pool.filter((a) => alertPriority(a) === top);
  if (best.length === 1) return best[0];
  const pickRand = typeof rand === 'function' ? rand : Math.random;
  let r = Number(pickRand());
  if (!Number.isFinite(r)) r = 0;
  r = Math.max(0, Math.min(0.999999, r));
  return best[Math.floor(r * best.length)];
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
  };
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
 *  (overlay.push передаётся снаружи): каждый шаг в try/catch, падение шага не роняет остальные. */
export class DonateAlerts {
  constructor({ settings, overlay, logs, say } = {}) {
    this.settings = settings; // живой объект настроек (settings.donateAlerts)
    this.overlay = overlay;
    this.logs = logs;
    this.say = say; // async (text) => {} — отправка в чат жила в index.js (helix.sendMessage)
  }

  cfg() { return this.settings?.donateAlerts ?? {}; }

  /** Донат по факту (хук donaTimer.onDonation). Подбирает алерт по сумме. */
  handle({ amount, name = '', message = '', channel = null } = {}) {
    try {
      const alerts = Array.isArray(this.cfg().alerts) ? this.cfg().alerts : [];
      const rub = Number(amount) || 0;
      const alert = pickAlert(alerts, rub);
      if (!alert) return { ok: false, reason: 'no-match' }; // тишина — не ошибка
      return this.fire(alert, { amount: rub, name, message, channel });
    } catch (e) {
      return { ok: false, reason: 'error', error: String(e?.message || e) };
    }
  }

  /** Запуск конкретного алерта (тест кнопки — тот же путь, бот не различает). */
  fire(alert, { amount = 0, name = '', message = '', channel = null } = {}) {
    const user = String(name || 'кто-то');
    const amountStr = fmtRub(Number(amount) || 0);
    let pushed = false;
    // Тумблер «алерты донатов на /overlay» (карточка «Виджеты на оверлее»):
    // false — в оверлей не пушим, но чат-дубли и лог живут своей жизнью.
    // Поля нет у тех, кто сохранял настройки до его появления — прежнее
    // поведение: показываем. settings — живой объект, тумблер применяется
    // к следующему донату без пересоздания движка.
    if (this.cfg().enabled !== false) {
      try {
        this.overlay?.push?.({
          kind: 'donate-alert',
          channel,
          user,
          amount: amountStr,
          message: String(message || ''),
          layout: Array.isArray(alert?.layout) ? alert.layout : [],
          durationSec: Number(alert?.durationSec) || 8,
          fadeSec: Number(alert?.fadeSec) || 0.6,
          alertName: String(alert?.name || ''),
        });
        pushed = true;
      } catch { /* оверлей не должен ронять чат/лог и наоборот */ }
    }
    if (alert?.chatEnabled === true) {
      try {
        const text = fillTokens(alert.chatTemplate, { user, amount: amountStr, message: String(message || '') }).slice(0, 480);
        if (text.trim()) Promise.resolve(this.say?.(text)).catch(() => {});
      } catch { /* чат недоступен — алерт всё равно показан */ }
    }
    try {
      this.logs?.events?.push?.({
        kind: 'алерт-доната',
        channel: channel ?? null,
        text: `💰 Алерт «${alert?.name || '?'}»${pushed ? ' ушёл в оверлей' : ' НЕ ушёл в оверлей'}: ${user} — ${amountStr}₽`,
      });
    } catch { /* лог не критичен */ }
    return { ok: pushed, alertId: alert?.id ?? null, alertName: alert?.name ?? '' };
  }

  /** Тест из панели: конкретный алерт, та же дорожка, что живой донат. */
  test({ alertId = '', amount = 0 } = {}) {
    try {
      const alerts = Array.isArray(this.cfg().alerts) ? this.cfg().alerts : [];
      const alert = alerts.find((a) => String(a?.id) === String(alertId));
      if (!alert) return { error: 'Алерт не найден — возможно, удалён. Обнови панель (F5).' };
      const template = JSON.parse(JSON.stringify(alert)); // снимок: тест не меняет настройки
      return this.fire(template, {
        amount: Number(amount) || 100,
        name: 'ТестовыйЗритель',
        message: 'тестовый донат — проверка алерта',
      });
    } catch (e) {
      return { error: String(e?.message || e) };
    }
  }
}
