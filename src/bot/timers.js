// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import { isSourceOnly } from './shared-chat.js';
import { renderTemplate, fmtDuration } from './render.js';

/** Как таймер пишет в чат: обычное сообщение бота или цветной анонс Twitch. */
export const TIMER_STYLES = ['text', 'announce'];
/** Цвета анонса, которые принимает Twitch (/chat/announcements). */
export const ANNOUNCE_COLORS = ['primary', 'blue', 'green', 'orange', 'purple'];
/**
 * Несколько сообщений в одном таймере:
 *   chain  — цепочка: при срабатывании все сообщения подряд, с паузой перед каждым следующим;
 *   rotate — по очереди: каждое срабатывание — следующее сообщение по кругу.
 */
export const TIMER_ORDERS = ['chain', 'rotate'];
export const TIMER_MAX_STEPS = 10;

/** Сообщения таймера. Старые таймеры (только text/style/color) — одно сообщение. */
export function timerSteps(t) {
  const steps = Array.isArray(t?.steps) ? t.steps.filter((s) => s && String(s.text || '').trim()) : [];
  if (steps.length) return steps.slice(0, TIMER_MAX_STEPS);
  return String(t?.text || '').trim() ? [{ text: t.text, style: t.style, color: t.color, delaySec: 0 }] : [];
}

/** Нормализация таймера из PUT панели (белые списки, лимиты). text/style/color = первое сообщение. */
export function normalizeTimer(t, i = 0) {
  const raw = Array.isArray(t?.steps) && t.steps.length
    ? t.steps
    : [{ text: t?.text, style: t?.style, color: t?.color, delaySec: 0 }];
  const steps = raw.slice(0, 50)
    .map((s) => ({
      text: String(s?.text || '').trim().slice(0, 400),
      style: TIMER_STYLES.includes(s?.style) ? s.style : 'text',
      color: ANNOUNCE_COLORS.includes(s?.color) ? s.color : 'primary',
      delaySec: Math.max(1, Math.min(3600, Math.round(Number(s?.delaySec)) || 30)),
    }))
    .filter((s) => s.text)
    .slice(0, TIMER_MAX_STEPS); // пустые выкидываем ДО лимита
  if (steps[0]) steps[0].delaySec = 0; // первое — сразу при срабатывании
  return {
    id: String(t?.id || `t${Date.now()}-${i}`),
    name: String(t?.name || '').trim().slice(0, 40),
    text: steps[0]?.text ?? '',
    style: steps[0]?.style ?? 'text',
    color: steps[0]?.color ?? 'primary',
    steps,
    order: TIMER_ORDERS.includes(t?.order) ? t.order : 'chain',
    intervalMinutes: Math.max(1, Math.min(720, Number(t?.intervalMinutes) || 5)),
    minMessages: Math.max(1, Math.min(1000, Number(t?.minMessages) || 5)),
    mode: ['time', 'messages', 'and', 'or'].includes(t?.mode) ? t.mode : 'time',
    enabled: t?.enabled !== false,
  };
}

/**
 * Периодические сообщения (таймеры). Режимы срабатывания:
 *   time     — раз в N минут (как раньше);
 *   messages — после N сообщений в чате канала;
 *   and      — И время, И сообщения;
 *   or       — ИЛИ время, ИЛИ сообщения.
 * Счётчик сообщений и таймстамп последнего выхода ведутся для каждого канала
 * отдельно; сообщения самого бота не считаются.
 */
export class TimerRunner {
  constructor({ helix, auth, logs, settings, channels }) {
    this.helix = helix;
    this.auth = auth;
    this.logs = logs;
    this.settings = settings; // живой объект настроек из index.js
    this.channels = channels;
    this._last = new Map(); // `${timerId}:${channelId}` -> ts последнего выхода
    this._msgSince = new Map(); // `${timerId}:${channelId}` -> сообщений с последнего выхода
    this._rot = new Map(); // `${timerId}:${channelId}` -> индекс следующего сообщения (режим «по очереди»)
    this._chains = new Map(); // `${timerId}:${channelId}` -> { cancelled } — идущая цепочка
    this._timer = null;
    // пауза между сообщениями цепочки (подменяется в тестах)
    this.sleepFn = (ms) => new Promise((r) => { const h = setTimeout(r, ms); h.unref?.(); });
  }

  start() {
    if (this._timer) return;
    // тик раз в 20 секунд — точности по минутам более чем достаточно
    this._timer = setInterval(() => this.tick().catch(() => {}), 20_000);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    for (const c of this._chains.values()) c.cancelled = true; // недосланные хвосты цепочек — отмена
    this._chains.clear();
  }

  /** После запуска/перенастройки бот считает, что всё уже «стрельнуло» — первый выход через полный интервал. */
  touchAll() {
    const now = Date.now();
    for (const t of this._items()) {
      for (const ch of this.channels?.list() ?? []) {
        const key = `${t.id}:${ch.id}`;
        this._last.set(key, now);
        this._msgSince.set(key, 0);
      }
    }
  }

  /** Сообщение чата: копим счётчики таймеров этого канала. Свои сообщения не считаем. */
  noteChat(event) {
    const chId = String(event?.broadcaster_user_id || '');
    const who = String(event?.chatter_user_id || '');
    if (!chId) return;
    if (who && who === String(this.auth?.tokens?.userId || '')) return;
    for (const t of this.settings?.timers?.items ?? []) {
      if (t?.enabled === false) continue; // выключенные не копим (после включения — с нуля)
      const key = `${t.id}:${chId}`;
      this._msgSince.set(key, (this._msgSince.get(key) || 0) + 1);
    }
  }

  _items() {
    const cfg = this.settings?.timers;
    if (!cfg?.enabled) return [];
    return (cfg.items || []).filter(
      (t) => t.enabled !== false && t.text && Number(t.intervalMinutes) >= 1,
    );
  }

  /** Выполнено ли условие выхода конкретного таймера в конкретном канале. */
  _shouldFire({ t, key, now }) {
    const mode = t.mode || 'time';
    const need = Math.max(1, Number(t.minMessages) || 1);
    const msgs = this._msgSince.get(key) || 0;
    if (mode === 'messages') return msgs >= need;
    const interval = Math.max(1, Number(t.intervalMinutes) || 5) * 60_000;
    const byTime = now - (this._last.get(key) || 0) >= interval;
    if (mode === 'and') return byTime && msgs >= need;
    if (mode === 'or') return byTime || msgs >= need;
    return byTime; // 'time'
  }

  async tick() {
    const items = this._items();
    if (!items.length || !this.channels?.list().length) return;
    const cfg = this.settings?.timers ?? {};
    const onlyLive = cfg.onlyWhenLive !== false;
    const now = Date.now();
    for (const ch of this.channels.list()) {
      for (const t of items) {
        const key = `${t.id}:${ch.id}`;
        // первого касания ещё не было — арминг: ждём полного интервала/порога
        if (!this._last.has(key)) {
          this._last.set(key, now);
          this._msgSince.set(key, 0);
          continue;
        }
        if (this._chains.has(key)) continue; // прошлая цепочка ещё идёт — не наслаиваем
        if (!this._shouldFire({ t, key, now })) continue;
        if (onlyLive) {
          const stream = await this.helix.getStreamByLogin(ch.login).catch(() => null);
          if (!stream) continue; // канал оффлайн — молчим, счётчики не сбрасываем
        }
        this._last.set(key, now); // фиксируем ДО отправки — не плодим дублей при ошибке
        this._msgSince.set(key, 0);
        await this.fireOne(ch, t);
      }
    }
  }

  async _vars(ch) {
    const vars = {
      channel: ch.login,
      user: 'таймер',
      target: '',
      target_login: '',
      args: '',
    };
    try {
      const stream = await this.helix.getStreamByLogin(ch.login);
      vars.uptime = stream ? fmtDuration(Date.now() - Date.parse(stream.started_at)) : 'оффлайн';
      vars.game = stream ? stream.game_name : '—';
      vars.title = stream ? stream.title : '—';
    } catch {}
    return vars;
  }

  /** Отправить одно сообщение таймера (обычным текстом или анонсом). */
  async _sendStep(ch, t, step, vars, label = '') {
    const text = renderTemplate(String(step.text || ''), vars).slice(0, 480);
    if (!text) return;
    const announce = step.style === 'announce';
    try {
      if (announce) {
        await this.helix.announce({
          broadcasterId: ch.id,
          moderatorId: this.auth.tokens?.userId,
          text,
          color: ANNOUNCE_COLORS.includes(step.color) ? step.color : 'primary',
        });
      } else {
        await this.helix.sendMessage({
          broadcasterId: ch.id,
          senderId: this.auth.tokens?.userId,
          text,
          sourceOnly: isSourceOnly(this.settings, `timer:${t.id}`),
        });
      }
      this.logs.events.push({
        kind: announce ? 'таймер (анонс)' : 'таймер',
        channel: ch.login,
        text: t.name ? `[${t.name}${label}] ${text}` : text,
      });
    } catch (e) {
      this.logs.system.push({
        level: 'error',
        message: `Таймер «${t.name || t.id}»${label} (#${ch.login})${announce ? ' [анонс — бот должен быть модером канала]' : ''}: ${e.message}`,
      });
    }
  }

  /** Таймер всё ещё включён (между сообщениями цепочки его могли выключить/удалить). */
  _stillOn(id) {
    const cfg = this.settings?.timers;
    if (!cfg?.enabled) return false;
    const t = (cfg.items || []).find((x) => x.id === id);
    return Boolean(t && t.enabled !== false);
  }

  /**
   * Выход таймера. Одно сообщение — как раньше. Несколько: «по очереди» — следующее по кругу;
   * «цепочка» — первое сразу, остальные в фоне, каждое после своей паузы.
   */
  async fireOne(ch, t, { force = false } = {}) {
    const steps = timerSteps(t);
    if (!steps.length) return;
    const key = `${t.id}:${ch.id}`;
    const vars = await this._vars(ch);
    if (steps.length === 1) { await this._sendStep(ch, t, steps[0], vars); return; }
    if (t.order === 'rotate') {
      const i = (this._rot.get(key) || 0) % steps.length;
      this._rot.set(key, (i + 1) % steps.length);
      await this._sendStep(ch, t, steps[i], vars, ` ${i + 1}/${steps.length}`);
      return;
    }
    const prev = this._chains.get(key);
    if (prev) { if (!force) return; prev.cancelled = true; } // тест перезапускает цепочку
    const run = { cancelled: false };
    this._chains.set(key, run);
    await this._sendStep(ch, t, steps[0], vars, ` 1/${steps.length}`);
    const rest = (async () => {
      try {
        for (let i = 1; i < steps.length; i++) {
          await this.sleepFn(Math.max(1, Number(steps[i].delaySec) || 30) * 1000);
          if (run.cancelled || !this._stillOn(t.id)) return;
          await this._sendStep(ch, t, steps[i], vars, ` ${i + 1}/${steps.length}`);
        }
      } finally {
        if (this._chains.get(key) === run) this._chains.delete(key);
      }
    })();
    this._lastChain = rest; // для тестов: дождаться хвоста
  }

  /** Кнопка «Тест»: написать сообщение этого таймера сейчас, в выбранный канал. */
  async test(timerId, channelLogin) {
    const t = (this.settings?.timers?.items || []).find((x) => x.id === timerId);
    if (!t) throw new Error('Таймер не найден');
    const ch = channelLogin ? this.channels.byLogin(channelLogin) : this.channels.list()[0];
    if (!ch) throw new Error('Канал не найден в списке каналов бота');
    const key = `${t.id}:${ch.id}`;
    this._last.set(key, Date.now());
    this._msgSince.set(key, 0);
    await this.fireOne(ch, t, { force: true });
    return { tested: t.id, channel: ch.login };
  }
}
