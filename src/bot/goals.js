// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🎯 Сборы (цели донатов).
 *
 *   • Целей несколько, одна из них — «по умолчанию»: в неё падает каждый НОВЫЙ донат
 *     (любой источник: webhook / опрос / ручной донат таймера — после того же
 *     дедупа, что у таймера донатона: index.js вешает onDonation на хвост
 *     DonaTimer.addDonation, дубль туда не доходит). Сумма — уже в ₽ (toRub таймера).
 *   • Донат засчитывается, только если сборы включены (settings.donationGoals.enabled),
 *     цель запущена (active) и сейчас внутри её окна startAt…endAt.
 *   • Прогресс и список целей — в data/goals.json (как data/donatimer.json),
 *     настройки и дизайн виджета — в settings.donationGoals (мердж-слой).
 *   • Каждое изменение уходит в оверлей SSE-событием kind:'goal' (страница /goal).
 *
 * Выключено (enabled:false, из коробки) — onDonation ничего не делает и ничего не пишет.
 */
import { overlay } from './alerts.js';
import { normalizeGoalDesign, fmtRub, goalMilestonesCrossed } from '../public/goal-render.js';
// «не только донаты» (сабы/битсы/баллы по курсу) и свои виджеты (/goal/w/<имя>/)
import { GOAL_SOURCES, goalGainFromTwitch } from './goal-sources.js';
import { goalWidgetFeed, overlayWidgetName } from './goal-widgets.js';

export const GOALS_MAX = 50;
export const GOAL_HISTORY_MAX = 200;
export const GOAL_TARGET_MAX = 100_000_000;
export const GOAL_CHAT_TEMPLATE_DEFAULT = '🎯 Сбор «{title}» закрыт: {collected} из {target} ₽! Спасибо всем, кто помог ❤️';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Метка времени: число мс или ISO-строка → мс; пусто/мусор → null. */
export function goalTs(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** Поля цели из панели → { fields } или { error } (человеческий текст). */
export function sanitizeGoalFields(raw = {}) {
  const title = String(raw?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!title) return { error: 'Нужно название цели' };
  const target = round2(raw?.target);
  if (!(target > 0)) return { error: 'Сумма цели должна быть больше нуля' };
  if (target > GOAL_TARGET_MAX) return { error: `Сумма цели — не больше ${fmtRub(GOAL_TARGET_MAX)} ₽` };
  const startAt = goalTs(raw?.startAt);
  const endAt = goalTs(raw?.endAt);
  if (startAt && endAt && endAt <= startAt) return { error: 'Конец сбора раньше начала — проверь даты' };
  return { fields: { title, target, startAt, endAt } };
}

/** Принимает ли цель донат в момент now: запущена и внутри окна startAt…endAt. */
export function goalAcceptsAt(goal, now) {
  if (!goal || goal.active !== true) return false;
  if (goal.startAt && now < goal.startAt) return false;
  if (goal.endAt && now >= goal.endAt) return false;
  return true;
}

/** Изменить собранное на delta (сумма не уходит ниже нуля) + запись в историю (кап 200). */
export function applyGoalDelta(goal, delta, { source = 'manual', user = '', at = Date.now() } = {}) {
  const before = round2(goal.collected);
  const after = Math.max(0, round2(before + Number(delta || 0)));
  const real = round2(after - before);
  if (!real) return { before, after: before, delta: 0 };
  goal.collected = after;
  const entry = { at, delta: real, source };
  if (user) entry.user = String(user).slice(0, 40);
  goal.history = [...(Array.isArray(goal.history) ? goal.history : []), entry].slice(-GOAL_HISTORY_MAX);
  return { before, after, delta: real };
}

/** Донат → цель: только положительная сумма и только если цель его принимает. null — мимо.
 *  source — donation (по умолчанию) или sub/bits/points (курс из настроек сборов). */
export function applyDonationToGoal(goal, { amount, user = '', at = Date.now(), source = 'donation' } = {}) {
  const rub = round2(amount);
  if (!(rub > 0) || !goalAcceptsAt(goal, at)) return null;
  return applyGoalDelta(goal, rub, { source: GOAL_SOURCES.includes(source) ? source : 'donation', user, at });
}

/** Какие вехи (и сама цель) пересечены ростом before → after — одна функция с виджетом. */
export const milestonesCrossed = goalMilestonesCrossed;

/** Шаблон чата «цель собрана»: {title} {collected} {target}. */
export function renderGoalChat(template, goal) {
  return String(template || GOAL_CHAT_TEMPLATE_DEFAULT)
    .replaceAll('{title}', String(goal?.title ?? ''))
    .replaceAll('{collected}', fmtRub(goal?.collected).replace(/ /g, ' '))
    .replaceAll('{target}', fmtRub(goal?.target).replace(/ /g, ' '))
    .slice(0, 480);
}

/** Сводка цели для виджета/SSE: всё, кроме истории. */
export function goalSummary(g) {
  return {
    id: g.id, title: g.title, target: g.target, collected: g.collected,
    startAt: g.startAt ?? null, endAt: g.endAt ?? null, active: g.active === true,
    createdAt: g.createdAt ?? null, endedAt: g.endedAt ?? null,
  };
}

/** Цель из файла → нормальная форма (битые записи отбрасываются). */
function normalizeStoredGoal(g) {
  if (!g || typeof g !== 'object' || !g.id) return null;
  return {
    id: String(g.id).slice(0, 40),
    title: String(g.title ?? '').slice(0, 80) || 'Сбор',
    target: round2(g.target) > 0 ? round2(g.target) : 1,
    collected: Math.max(0, round2(g.collected)),
    startAt: goalTs(g.startAt),
    endAt: goalTs(g.endAt),
    active: g.active === true,
    createdAt: goalTs(g.createdAt) ?? Date.now(),
    endedAt: goalTs(g.endedAt),
    history: (Array.isArray(g.history) ? g.history : [])
      .filter((h) => h && Number.isFinite(Number(h.delta)))
      .map((h) => ({ at: goalTs(h.at) ?? 0, delta: round2(h.delta), source: GOAL_SOURCES.includes(h.source) ? h.source : 'manual', ...(h.user ? { user: String(h.user).slice(0, 40) } : {}) }))
      .slice(-GOAL_HISTORY_MAX),
  };
}

const fail = (msg) => {
  const e = new Error(msg);
  e.status = 400;
  return e;
};

export class GoalsManager {
  /**
   * settings — живой объект (settings.donationGoals), say(text) — сообщение бота
   * в основной канал (как дубли донат-алертов), push — шина оверлея (тестам — мок).
   */
  constructor({ settings, logs = null, say = null, now = () => Date.now(), push = null } = {}) {
    this.settings = settings;
    this.logs = logs;
    this.say = say;
    this.now = now;
    this._push = push ?? ((p) => overlay.push(p));
    this._last = new Map(); // goalId → последний донат {user, amount, message, source, at} (для своих виджетов; в память)
    this._load();
  }

  cfg() { return this.settings?.donationGoals ?? {}; }
  design() { return normalizeGoalDesign(this.cfg().design); }

  // ---------- хранение (data/goals.json пишет index.js) ----------
  _load(stored = {}) {
    const goals = (Array.isArray(stored?.goals) ? stored.goals : []).map(normalizeStoredGoal).filter(Boolean).slice(0, GOALS_MAX);
    this._state = {
      goals,
      defaultGoalId: goals.some((g) => g.id === stored?.defaultGoalId) ? String(stored.defaultGoalId) : null,
    };
  }
  _store() { return { defaultGoalId: this._state.defaultGoalId, goals: this._state.goals }; }
  setStoreSave(fn) { this._save = fn; }
  saveNow() { try { this._save?.(); } catch { /* диск — не причина ронять донаты */ } }

  list() { return this._state.goals; }
  get(id) { return this._state.goals.find((g) => g.id === String(id ?? '')) ?? null; }
  _need(id) {
    const g = this.get(id);
    if (!g) throw fail('Нет такой цели — обнови список');
    return g;
  }
  defaultGoal() { return this.get(this._state.defaultGoalId); }

  // ---------- управление из панели ----------
  create(raw) {
    const r = sanitizeGoalFields(raw);
    if (r.error) throw fail(r.error);
    if (this._state.goals.length >= GOALS_MAX) throw fail(`Целей максимум ${GOALS_MAX} — удали старые`);
    const now = this.now();
    const goal = {
      id: `g${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      ...r.fields, collected: 0, active: false, createdAt: now, endedAt: null, history: [],
    };
    this._state.goals.push(goal);
    if (!this._state.defaultGoalId) this._state.defaultGoalId = goal.id; // первая цель — сразу по умолчанию
    this._changed();
    return goal;
  }

  update(id, raw) {
    const g = this._need(id);
    const r = sanitizeGoalFields(raw);
    if (r.error) throw fail(r.error);
    Object.assign(g, r.fields);
    this._changed();
    return g;
  }

  remove(id) {
    const g = this._need(id);
    this._state.goals = this._state.goals.filter((x) => x !== g);
    // удалили цель по умолчанию — честно «не выбрана» (панель это показывает), без тихой подмены
    if (this._state.defaultGoalId === g.id) this._state.defaultGoalId = null;
    this._changed();
  }

  /** ▶ запустить: active; startAt — сейчас (запланированный в будущем старт не трогаем). */
  start(id) {
    const g = this._need(id);
    const now = this.now();
    g.active = true;
    g.endedAt = null;
    if (!(g.startAt && g.startAt > now)) g.startAt = now;
    if (g.endAt && g.endAt <= now) g.endAt = null; // прошедший конец снят — иначе запуск ничего бы не дал
    this._changed();
    return g;
  }

  /** ■ закончить: донаты больше не идут, отметка завершения для виджета. */
  stop(id) {
    const g = this._need(id);
    g.active = false;
    g.endedAt = this.now();
    this._changed();
    return g;
  }

  setDefault(id) {
    if (id === null || id === '' || id === undefined) this._state.defaultGoalId = null;
    else this._state.defaultGoalId = this._need(id).id;
    this._changed();
  }

  /** Ручная правка ±N ₽ (источник manual). */
  adjust(id, delta, user = '') {
    const g = this._need(id);
    const n = round2(delta);
    if (!n) throw fail('Сумма правки — не ноль');
    if (Math.abs(n) > GOAL_TARGET_MAX) throw fail('Слишком большая правка');
    const r = applyGoalDelta(g, n, { source: 'manual', user, at: this.now() });
    this._afterGrowth(g, r, { chat: false });
    return g;
  }

  /** «Выставить» собранное ровно value ₽ (разница — ручной записью в истории). */
  setCollected(id, value) {
    const g = this._need(id);
    const v = round2(value);
    if (!(v >= 0) || v > GOAL_TARGET_MAX) throw fail('Сумма — от 0');
    const r = applyGoalDelta(g, v - round2(g.collected), { source: 'manual', at: this.now() });
    this._afterGrowth(g, r, { chat: false });
    return g;
  }

  // ---------- донат ----------
  /** Хвост DonaTimer.addDonation (после дедупа): {amount (₽), name, message}. → результат или null. */
  onDonation({ amount, name = '', message = '' } = {}) {
    return this._income({ amount, user: name, message, source: 'donation' });
  }

  /**
   * EventSub-событие основного канала (index.js → onSubEvent): сабы/битсы/баллы по
   * курсам settings.donationGoals.rates. Курс 0 (из коробки) — ничего не делает.
   */
  onTwitchEvent(type, event, mainChannelId) {
    if (this.cfg().enabled !== true || !mainChannelId) return null;
    if (String(event?.broadcaster_user_id ?? '') !== String(mainChannelId)) return null;
    const gain = goalGainFromTwitch(type, event, this.cfg().rates);
    if (!gain) return null;
    return this._income({ amount: gain.amount, user: gain.user, message: gain.detail, source: gain.source });
  }

  /** Поступление в цель по умолчанию (донат или саб/битсы/баллы по курсу). */
  _income({ amount, user = '', message = '', source = 'donation' }) {
    if (this.cfg().enabled !== true) return null;
    const g = this.defaultGoal();
    if (!g) return null;
    const at = this.now();
    const r = applyDonationToGoal(g, { amount, user, at, source });
    if (!r || !r.delta) return null;
    const tag = source === 'donation' ? '' : ` (${source === 'sub' ? 'подписка' : source === 'bits' ? 'битсы' : 'баллы'})`;
    this.logs?.events?.push?.({ kind: 'сбор', channel: null, text: `🎯 +${fmtRub(r.delta)} ₽${tag} в «${g.title}» (${fmtRub(g.collected)} / ${fmtRub(g.target)} ₽)` });
    const msg = String(message ?? '').slice(0, 300);
    this._last.set(g.id, { user: String(user ?? '').slice(0, 40), amount: round2(amount), message: msg, source, at });
    this._afterGrowth(g, r, { chat: true, gain: { source, user: String(user ?? '').slice(0, 40), amount: round2(amount), message: msg } });
    return r;
  }

  /** Последнее поступление цели: из памяти, после рестарта — из истории (без сообщения). */
  lastIncome(g) {
    const m = this._last.get(g?.id);
    if (m) return m;
    const h = [...(g?.history ?? [])].reverse().find((x) => x.source !== 'manual' && x.delta > 0);
    return h ? { user: h.user ?? '', amount: h.delta, message: '', source: h.source, at: h.at } : null;
  }

  /** Сохранение + пуш; рост → праздник на виджете, цель закрыта донатом → строка в чат (если включено). */
  _afterGrowth(g, r, { chat, gain = null }) {
    this.saveNow();
    const crossed = r.delta > 0 && g.id === this._state.defaultGoalId
      ? milestonesCrossed(r.before, r.after, this.design().milestones, g.target) : [];
    // gain — для реакции встроенного виджета и событий своих виджетов (donation/milestone/reached)
    const growth = { gain: { goalId: g.id, before: r.before, after: r.after, delta: r.delta, source: gain?.source ?? 'manual', user: gain?.user ?? '', amount: gain?.amount ?? r.delta, message: gain?.message ?? '' } };
    this.push(crossed.length ? { celebrate: crossed, goalId: g.id, ...growth } : growth);
    if (chat && crossed.some((c) => c.kind === 'goal') && this.cfg().chatOnReach === true) {
      try { this.say?.(renderGoalChat(this.cfg().chatTemplate, g))?.catch?.(() => {}); } catch { /* чат — не причина ронять сбор */ }
    }
  }

  _changed() {
    this.saveNow();
    this.push();
  }

  // ---------- состояние ----------
  /** Для виджета (/api/goal/widget и SSE): без истории. */
  widgetState() {
    return {
      enabled: this.cfg().enabled === true,
      design: this.design(),
      defaultGoalId: this._state.defaultGoalId,
      goals: this._state.goals.map(goalSummary),
      serverNow: this.now(),
      // рамка 🎯 общего оверлея: '' — встроенный виджет, иначе имя своего (только существующий)
      overlayWidget: overlayWidgetName(this.cfg()),
    };
  }

  /** Для панели (/api/goals): с историей и настройками строки в чат. */
  panelState() {
    const c = this.cfg();
    return {
      ...this.widgetState(),
      goals: this._state.goals,
      chatOnReach: c.chatOnReach === true,
      chatTemplate: String(c.chatTemplate || GOAL_CHAT_TEMPLATE_DEFAULT),
    };
  }

  /** SSE в оверлей: kind 'goal' (страница /goal выбирает свою цель сама). */
  push(extra = {}) {
    try { this._push({ kind: 'goal', ...this.widgetState(), ...extra }); } catch { /* оверлей — не причина ронять сбор */ }
    try { goalWidgetFeed.broadcast(this, extra); } catch { /* свои виджеты — тоже не причина */ }
  }

  /** 🎉 Тест празднования на живом виджете (кнопка редактора). */
  testCelebrate() {
    this.push({ celebrate: [{ kind: 'goal', amount: 0, label: '' }], goalId: this._state.defaultGoalId, test: true });
  }
}
