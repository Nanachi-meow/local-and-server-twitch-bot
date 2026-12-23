// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import { isSourceOnly } from './shared-chat.js';
import { loadJson, saveJson } from '../store.js';
import { QUOTES_FILE } from '../store.js';

/**
 * Цитаты канала: массив { id, text, by, at } в data/quotes.json.
 * Номера автоинкрементные и не переиспользуются после удаления.
 * Без таймеров и start(): правки редки, поэтому сохраняются сразу
 * (флаг _dirty + saveNow, запись write-through).
 */
/** Автор цитаты: ник/имя без @, до 40 символов, одной строкой. */
export function cleanAuthor(a) {
  return String(a ?? '').replace(/[\r\n]+/g, ' ').trim().replace(/^@+/, '').slice(0, 40);
}

/** Строка цитаты для чата: «Цитата #N: текст — автор» (без автора — как раньше). */
export function formatQuote(item) {
  return `Цитата #${item.id}: ${item.text}${item.author ? ` — ${item.author}` : ''}`;
}

export class QuotesManager {
  constructor({ logs = null, dataFile = QUOTES_FILE } = {}) {
    this.logs = logs;
    this.dataFile = dataFile;
    const stored = loadJson(this.dataFile, []);
    this.store = (Array.isArray(stored) ? stored : [])
      .map((q) => ({
        id: Math.floor(Number(q?.id) || 0),
        text: String(q?.text || '').trim().slice(0, 300),
        by: String(q?.by || '').toLowerCase().replace(/^@/, ''),
        at: Math.floor(Number(q?.at) || 0),
        author: cleanAuthor(q?.author),
      }))
      .filter((q) => q.id > 0 && q.text);
    this._nextId = this.store.reduce((m, q) => Math.max(m, q.id), 0) + 1;
    this._dirty = false;
  }

  /** Добавить цитату (текст до 300 символов). Возвращает запись или null для пустого текста. */
  add(login, text, author = '') {
    const t = String(text || '').trim().slice(0, 300);
    if (!t) return null;
    const item = {
      id: this._nextId++,
      text: t,
      by: String(login || '').toLowerCase().replace(/^@/, ''),
      at: Date.now(),
      author: cleanAuthor(author), // кто СКАЗАЛ (by — кто добавил); пусто = не указан
    };
    this.store.push(item);
    this._dirty = true;
    this.saveNow(); // автосейв без таймеров: пишем сразу
    return item;
  }

  /** Случайная цитата или null, если хранилище пустое. */
  random() {
    if (!this.store.length) return null;
    return this.store[Math.floor(Math.random() * this.store.length)];
  }

  byId(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return null;
    return this.store.find((q) => q.id === n) ?? null;
  }

  /** Поиск по подстроке без учёта регистра, не больше 5 результатов. */
  search(q) {
    const needle = String(q || '').trim().toLowerCase();
    if (!needle) return [];
    return this.store.filter((item) => item.text.toLowerCase().includes(needle)
      || item.author.toLowerCase().replace(/^@/, '') === needle.replace(/^@/, '')).slice(0, 5);
  }

  /** Удалить по номеру: возвращает удалённую запись или null. */
  remove(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) return null;
    const idx = this.store.findIndex((item) => item.id === n);
    if (idx < 0) return null;
    const [removed] = this.store.splice(idx, 1);
    this._dirty = true;
    this.saveNow();
    return removed;
  }

  /** Список для панели: по возрастанию номера, курсор afterId, лимит. */
  list({ limit = 50, afterId = 0 } = {}) {
    const after = Math.floor(Number(afterId)) || 0;
    const n = Math.max(1, Math.min(500, Math.floor(Number(limit)) || 50));
    return this.store.filter((item) => item.id > after).slice(0, n);
  }

  saveNow() {
    if (!this._dirty) return;
    try {
      saveJson(this.dataFile, this.store);
      this._dirty = false;
    } catch (e) {
      // критик: молчаливый срыв записи (EBUSY/EPERM) терял цитаты — теперь видно в панели.
      // _dirty не гасим: следующий saveNow попробует снова.
      this.logs?.system?.push?.({ level: 'error', message: `не записались цитаты на диск: ${e?.message ?? e}` });
    }
  }

  stop() {
    this.saveNow();
  }
}

/** Дефолты settings.quoteDrops: бот сам вкидывает случайную цитату в чат. */
export const QUOTE_DROPS_DEFAULTS = { enabled: false, minMinutes: 30, maxMinutes: 90, minMessages: 10, onlyWhenLive: true };

/** Нормализация секции quoteDrops (мердж из панели). */
export function mergeQuoteDrops(cur, a) {
  if (!a || typeof a !== 'object') return cur;
  const num = (v, min, max, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : d; };
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.onlyWhenLive !== undefined) cur.onlyWhenLive = Boolean(a.onlyWhenLive);
  if (a.minMinutes !== undefined) cur.minMinutes = num(a.minMinutes, 1, 1440, 30);
  if (a.maxMinutes !== undefined) cur.maxMinutes = num(a.maxMinutes, 1, 1440, 90);
  if (a.minMessages !== undefined) cur.minMessages = num(a.minMessages, 0, 10_000, 10);
  if (Number(cur.maxMinutes) < Number(cur.minMinutes)) [cur.minMinutes, cur.maxMinutes] = [cur.maxMinutes, cur.minMinutes];
  return cur;
}

/**
 * Случайные цитаты в чат: через случайное время из [minMinutes, maxMinutes] бот пишет
 * «Цитата #N: текст — автор» в основной канал. Пока в чате с прошлого раза меньше
 * minMessages сообщений — ждёт (в мёртвый чат не пишет). Одна и та же цитата подряд не выпадает.
 * deps: { quotes, settings (живой), channels, live, helix, auth, logs, random?, now? }
 */
export class QuoteDropRunner {
  constructor({ quotes, settings, channels, live = null, helix, auth, logs, random = Math.random, now = Date.now }) {
    Object.assign(this, { quotes, settings, channels, live, helix, auth, logs, random, now });
    this._due = 0;
    this._msgs = 0;
    this._lastId = 0;
    this._timer = null;
  }

  cfg() { return { ...QUOTE_DROPS_DEFAULTS, ...(this.settings?.quoteDrops ?? {}) }; }

  _plan() {
    const c = this.cfg();
    const lo = Math.max(1, Number(c.minMinutes) || 30);
    const hi = Math.max(lo, Number(c.maxMinutes) || lo);
    this._due = this.now() + (lo + this.random() * (hi - lo)) * 60_000;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this.tick().catch(() => {}), 20_000);
    this._timer.unref?.();
  }

  stop() { if (this._timer) clearInterval(this._timer); this._timer = null; }

  /** Сообщение чата основного канала (не бота) — копим счётчик активности. */
  noteChat(event) {
    const main = this.channels?.list?.()[0];
    if (!main || String(event?.broadcaster_user_id || '') !== String(main.id)) return;
    if (String(event?.chatter_user_id || '') === String(this.auth?.tokens?.userId || '')) return;
    this._msgs++;
  }

  async tick() {
    const c = this.cfg();
    if (!c.enabled) { this._due = 0; return false; }
    if (!this._due) { this._plan(); this._msgs = 0; return false; } // только включили / старт — ждём полный интервал
    if (this.now() < this._due) return false;
    if (this._msgs < (Number(c.minMessages) || 0)) return false;
    const ch = this.channels?.list?.()[0];
    if (!ch) return false;
    if (c.onlyWhenLive && this.live && !this.live.isLive(ch.id)) return false;
    const all = Array.isArray(this.quotes?.store) ? this.quotes.store : [];
    if (!all.length) { this._plan(); return false; }
    const pool = all.length > 1 ? all.filter((q) => q.id !== this._lastId) : all;
    const item = pool[Math.floor(this.random() * pool.length)];
    this._lastId = item.id;
    this._plan();
    this._msgs = 0;
    const text = formatQuote(item).slice(0, 480);
    try {
      await this.helix.sendMessage({ broadcasterId: ch.id, senderId: this.auth?.tokens?.userId, text, sourceOnly: isSourceOnly(this.settings, 'quotes') });
      this.logs?.events?.push?.({ kind: 'цитата', channel: ch.login, text });
      return true;
    } catch (e) {
      this.logs?.system?.push?.({ level: 'error', message: `Случайная цитата не отправлена: ${e.message}` });
      return false;
    }
  }
}
