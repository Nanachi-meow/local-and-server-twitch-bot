// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🎯 GoalWidget — клиент для СВОИХ виджетов сбора (/goal/w/<имя>/).
 * Подключается сам (бот вставляет <script src="/goal-widget-api.js"> в index.html
 * виджета), можно и руками. Классический скрипт без зависимостей.
 *
 *   GoalWidget.on('update',    (d) => …)  — данные цели (сразу при подключении и на каждое изменение)
 *   GoalWidget.on('donation',  (e) => …)  — поступление в ЭТУ цель: {user, amount, message, delta, source}
 *   GoalWidget.on('milestone', (m) => …)  — пройдена веха {amount, label}
 *   GoalWidget.on('reached',   (r) => …)  — цель собрана {amount, test}
 *   GoalWidget.on('settings',  (s) => …)  — хозяйка поменяла настройки виджета в панели
 *   GoalWidget.on('status',    (s) => …)  — {connected, enabled, hasGoal}
 *   GoalWidget.settings — значения объявленных настроек; GoalWidget.format(n) — «12 345,5»
 *   ?demo=1 — демо без сервера (фейковые донаты), ?goal=<id> — конкретная цель.
 *
 * Страница виджета живёт в песочнице (origin null): данные идут только через
 * read-only /goal/wapi/feed (SSE, CORS *). Панель бота отсюда недоступна — так задумано.
 */
(function () {
  'use strict';
  if (window.GoalWidget) return;

  var boot = window.__GOAL_WIDGET_BOOT__ || {};
  var params = new URLSearchParams(location.search);
  var DEMO = params.get('demo') === '1';
  var GOAL = (params.get('goal') || '').slice(0, 40);
  var OVFRAME = params.get('ovframe') === '1';
  var nameFromPath = (/^\/goal\/w\/([a-z0-9_-]{1,40})\//.exec(location.pathname) || [])[1] || '';
  var NAME = boot.name || nameFromPath;
  var EVENTS = ['update', 'donation', 'milestone', 'reached', 'settings', 'status'];
  var handlers = {};
  EVENTS.forEach(function (e) { handlers[e] = []; });
  var last = null;       // последние данные update
  var status = { connected: false, enabled: true, hasGoal: false };
  var clockOffset = 0;   // часы бота минус часы страницы

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  /** «12 345» / «99,5» / «1 000,25»: группы — неразрывный пробел, копейки — если есть. */
  function format(n, opts) {
    var v = round2(n);
    var digits = opts && Number.isFinite(opts.digits) ? opts.digits : null;
    var abs = Math.abs(v);
    var int = Math.floor(abs);
    var frac = digits === null ? Math.round((abs - int) * 100) : Math.round((abs - int) * Math.pow(10, digits));
    var s = String(int).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    var fs = '';
    if (digits === null) fs = frac ? ',' + String(frac).padStart(2, '0').replace(/0$/, '') : '';
    else if (digits > 0) fs = ',' + String(frac).padStart(digits, '0');
    return (v < 0 ? '−' : '') + s + fs;
  }

  function emit(ev, payload) {
    (handlers[ev] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (e) { console.error('[GoalWidget] ошибка в обработчике «' + ev + '»:', e); }
    });
  }

  function setStatus(patch) {
    var changed = false;
    Object.keys(patch).forEach(function (k) { if (status[k] !== patch[k]) { status[k] = patch[k]; changed = true; } });
    if (!changed) return;
    // сборы выключены или цели нет — виджет прячется сам (GoalWidget.autoHide = false — не прятать)
    if (api.autoHide !== false) document.documentElement.style.visibility = status.enabled && status.hasGoal ? '' : 'hidden';
    emit('status', Object.assign({}, status));
  }

  function applySettings(s) {
    var obj = s && typeof s === 'object' ? s : {};
    Object.keys(api.settings).forEach(function (k) { if (!(k in obj)) delete api.settings[k]; });
    Object.keys(obj).forEach(function (k) { api.settings[k] = obj[k]; });
  }

  function update(data) {
    if (!data) { last = null; api.data = null; setStatus({ hasGoal: false }); return; }
    if (Number.isFinite(Number(data.serverNow))) clockOffset = Number(data.serverNow) - Date.now();
    last = data;
    api.data = data;
    setStatus({ hasGoal: true });
    emit('update', data);
  }

  /**
   * Данные цели — та же форма, что у сервера (src/bot/goal-widgets.js → buildGoalWidgetData).
   * Здесь — для демо-режима.
   */
  function build(goal, milestones, lastDonation, now) {
    var target = round2(goal.target);
    var collected = round2(goal.collected);
    var percent = target > 0 ? round2((collected / target) * 100) : 0;
    var ms = (milestones || []).filter(function (m) { return m.amount > 0 && (!(target > 0) || m.amount < target); })
      .map(function (m) { return { amount: round2(m.amount), label: String(m.label || ''), reached: collected >= m.amount }; });
    var next = ms.filter(function (m) { return !m.reached; })[0] || null;
    var endAt = goal.endAt || null;
    return {
      goalId: String(goal.id || ''),
      title: String(goal.title || ''),
      collected: collected,
      target: target,
      percent: percent,
      percentClamped: Math.max(0, Math.min(100, percent)),
      percentFloor: target > 0 && collected > 0 ? Math.floor((collected * 100) / target + 1e-9) : 0,
      currency: '₽',
      remainingSec: endAt ? Math.max(0, Math.floor((endAt - now) / 1000)) : null,
      startAt: goal.startAt || null,
      endAt: endAt,
      endedAt: goal.endedAt || null,
      active: goal.active === true,
      enabled: true,
      isDefault: true,
      reached: target > 0 && collected >= target,
      milestones: ms,
      nextMilestone: next ? { amount: next.amount, label: next.label, left: round2(next.amount - collected) } : null,
      lastDonation: lastDonation ? { user: lastDonation.user, amount: round2(lastDonation.amount), message: lastDonation.message || '', source: lastDonation.source || 'donation' } : null,
      serverNow: now,
    };
  }

  // ---------- живой режим: SSE /goal/wapi/feed ----------
  var es = null;
  var retryMs = 2000;
  var retryTimer = null;
  function connect() {
    clearTimeout(retryTimer);
    try { if (es) es.close(); } catch (e) { /* уже закрыт */ }
    var q = '?w=' + encodeURIComponent(NAME) + (GOAL ? '&goal=' + encodeURIComponent(GOAL) : '');
    es = new EventSource('/goal/wapi/feed' + q);
    es.onopen = function () { retryMs = 2000; setStatus({ connected: true }); };
    es.onerror = function () {
      setStatus({ connected: false });
      // EventSource сам переподключается, пока не CLOSED; CLOSED — пробуем сами с паузой
      if (es.readyState === 2) {
        retryTimer = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 30000);
      }
    };
    es.onmessage = function (m) {
      var msg;
      try { msg = JSON.parse(m.data); } catch (e) { return; }
      handle(msg);
    };
  }

  function handle(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'init' || msg.type === 'update') {
      if (msg.type === 'init') { applySettings(msg.settings); emit('settings', api.settings); }
      // рамка 🎯 общего оверлея: хозяйка выбрала другой виджет (или встроенный) — уходим туда
      if (OVFRAME && typeof msg.overlayWidget === 'string' && msg.overlayWidget !== NAME) {
        location.replace(/^[a-z0-9_-]{1,40}$/.test(msg.overlayWidget) ? '/goal/w/' + msg.overlayWidget + '/?ovframe=1' : '/goal');
        return;
      }
      setStatus({ enabled: msg.enabled !== false });
      update(msg.data || null);
      return;
    }
    if (msg.type === 'settings') { applySettings(msg.settings); emit('settings', api.settings); return; }
    if (msg.data) { last = msg.data; api.data = msg.data; }
    if (msg.type === 'donation' && msg.donation) emit('donation', msg.donation);
    else if (msg.type === 'milestone' && msg.milestone) emit('milestone', msg.milestone);
    else if (msg.type === 'reached') emit('reached', msg.reached || { amount: last ? last.target : 0, test: false });
  }

  // ---------- демо: фейковые донаты раз в несколько секунд, без сервера ----------
  var DEMO_NAMES = ['Котик_Мурзик', 'Аноним', 'nyan_cat', 'Добрый_Волк', 'Лиса', 'Zefir', 'Пельмешка', 'Gamer_2007'];
  var DEMO_MSGS = ['Держи на микрофон!', '', 'Ты лучшая ❤', 'на чай ☕', '', 'Удачи в сборе!', 'ГОООЛ', ''];
  function runDemo() {
    var milestones = [{ amount: 2500, label: 'Четверть' }, { amount: 5000, label: 'Полпути' }, { amount: 7500, label: 'Почти!' }];
    var goal = { id: 'demo', title: 'Демо: на новый микрофон', target: 10000, collected: 1200, active: true, startAt: Date.now(), endAt: Date.now() + 2 * 3600 * 1000 };
    var lastDon = null;
    var tick = 0;
    var resetAt = 0;
    setStatus({ connected: true, enabled: true });
    update(build(goal, milestones, null, Date.now()));
    setInterval(function () {
      var now = Date.now();
      if (resetAt) {
        if (now < resetAt) return;
        resetAt = 0;
        goal.collected = 800;
        update(build(goal, milestones, lastDon, now));
        return;
      }
      tick += 1;
      var big = tick % 5 === 0;
      var amount = big ? Math.round(goal.target * (0.18 + Math.random() * 0.12) / 10) * 10 : [50, 100, 150, 200, 300, 500, 777, 1000][Math.floor(Math.random() * 8)];
      var before = goal.collected;
      goal.collected = round2(before + amount);
      lastDon = { user: DEMO_NAMES[Math.floor(Math.random() * DEMO_NAMES.length)], amount: amount, message: big ? 'КРУПНЫЙ ДОНАТ 💥' : DEMO_MSGS[Math.floor(Math.random() * DEMO_MSGS.length)], source: 'donation' };
      var d = build(goal, milestones, lastDon, now);
      update(d);
      emit('donation', { user: lastDon.user, amount: amount, message: lastDon.message, delta: amount, source: 'donation' });
      milestones.forEach(function (m) { if (before < m.amount && goal.collected >= m.amount) emit('milestone', { amount: m.amount, label: m.label }); });
      if (before < goal.target && goal.collected >= goal.target) {
        emit('reached', { amount: goal.target, test: true });
        resetAt = now + 7000; // покрасоваться и начать заново
      }
    }, 3200);
  }

  var api = {
    version: 1,
    name: NAME,
    demo: DEMO,
    goal: GOAL || null,
    data: null,
    settings: {},
    autoHide: true,
    /** Подписка. 'update' с уже пришедшими данными — вызывается сразу (асинхронно). */
    on: function (ev, fn) {
      if (!handlers[ev] || typeof fn !== 'function') { console.warn('[GoalWidget] нет такого события: ' + ev + ' (есть: ' + EVENTS.join(', ') + ')'); return api; }
      handlers[ev].push(fn);
      if (ev === 'update' && last) { var d = last; setTimeout(function () { try { fn(d); } catch (e) { console.error(e); } }, 0); }
      if (ev === 'settings' && Object.keys(api.settings).length) { setTimeout(function () { try { fn(api.settings); } catch (e) { console.error(e); } }, 0); }
      return api;
    },
    off: function (ev, fn) {
      if (handlers[ev]) handlers[ev] = handlers[ev].filter(function (f) { return f !== fn; });
      return api;
    },
    format: format,
    /** «12 345 ₽» */
    formatRub: function (n) { return format(n) + ' ₽'; },
    /** Секунд до конца сбора прямо сейчас (с поправкой на часы бота) или null. */
    remainingSec: function () {
      if (!last || !last.endAt) return null;
      return Math.max(0, Math.floor((last.endAt - (Date.now() + clockOffset)) / 1000));
    },
    status: function () { return Object.assign({}, status); },
    _build: build, // для самотеста: форма данных демо = форма сервера
  };

  // настройки: от сервера (вставлены в страницу) или — если страницы открыта не через бота — значения по умолчанию из объявления
  applySettings(boot.settings || {});
  if (!boot.settings) {
    var readDecl = function () {
      try {
        var el = document.getElementById('goal-widget-settings');
        var decl = el ? JSON.parse(el.textContent) : null;
        var list = decl && (Array.isArray(decl) ? decl : decl.fields);
        if (Array.isArray(list)) list.forEach(function (f) { if (f && f.key && !(f.key in api.settings)) api.settings[f.key] = f.default; });
      } catch (e) { /* битое объявление — без настроек */ }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', readDecl); else readDecl();
  }

  window.GoalWidget = api;
  if (DEMO) {
    // демо стартует после загрузки страницы: обработчики автора уже повешены
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', runDemo); else setTimeout(runDemo, 0);
  } else {
    connect();
  }
})();
