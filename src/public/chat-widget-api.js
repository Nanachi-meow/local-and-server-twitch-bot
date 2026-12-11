// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 💬 ChatWidget — клиент СВОИХ чат-виджетов (/chatw/<имя>/). Бот подключает его сам.
 *
 * Наш API:
 *   ChatWidget.on('load',       (d) => …)  — {settings, channel} (после выполнения кода виджета)
 *   ChatWidget.on('message',    (m) => …)  — сообщение: {id, user, login, userId, color, role,
 *                                            sub, badges, isAction, text, parts, html, emotes, reply, bits, test}
 *   ChatWidget.on('delete',     (d) => …)  — {id}: модер удалил сообщение
 *   ChatWidget.on('clear-user', (d) => …)  — {userId, login}: бан/таймаут — убрать сообщения юзера
 *   ChatWidget.on('clear',      ()  => …)  — чат очищен (/clear)
 *   ChatWidget.on('follow' | 'sub' | 'raid' | 'cheer' | 'tip', (e) => …) — алерты бота
 *   ChatWidget.on('button',     (b) => …)  — {field, value}: нажата кнопка-поле в панели
 *   ChatWidget.on('status',     (s) => …)  — {connected, enabled}
 *   ChatWidget.settings — значения полей; ChatWidget.escape(s); ChatWidget.renderParts(parts, el)
 *
 * Совместимость со StreamElements: события window 'onWidgetLoad', 'onEventReceived',
 * 'onSessionUpdate' в их формате и объект SE_API (store — в памяти страницы).
 *
 * ?demo=1 — поток тестовых сообщений и алертов (без живого чата), ?preview=1 — режим
 * редактора (SE_API.getOverlayStatus().isEditorMode = true).
 *
 * Страница в песочнице (origin null): данные — только из read-only /chatw/feed (SSE).
 */
(function () {
  'use strict';
  if (window.ChatWidget && window.ChatWidget.__bot) return;

  var boot = window.__CHAT_WIDGET_BOOT__ || {};
  var params = new URLSearchParams(location.search);
  var DEMO = params.get('demo') === '1';
  var EDITOR = params.get('preview') === '1';
  var fieldData = boot.fieldData && typeof boot.fieldData === 'object' ? boot.fieldData : {};
  var session = boot.session && typeof boot.session === 'object' ? boot.session : {};
  var handlers = {};
  var loaded = false;
  var queue = [];
  var status = { connected: false, enabled: false };

  function emit(type, data) {
    var list = (handlers[type] || []).slice();
    for (var i = 0; i < list.length; i++) {
      try { list[i](data); } catch (e) { if (window.console) console.error('[ChatWidget] обработчик «' + type + '» упал:', e); }
    }
  }
  function seDispatch(name, detail) {
    try { window.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) { if (window.console) console.error('[ChatWidget] ' + name + ':', e); }
  }

  /** Событие от бота: { n: {type, data}, se: {listener, event} } — оба мира. */
  function deliver(pair) {
    if (!loaded) { queue.push(pair); return; }
    if (pair && pair.n && pair.n.type) emit(pair.n.type, pair.n.data);
    if (pair && pair.se && pair.se.listener) seDispatch('onEventReceived', { listener: pair.se.listener, event: pair.se.event });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function emoteUrl(part, size) {
    if (part && part.url) return part.url;
    var s = size === 1 ? '1.0' : size === 4 ? '3.0' : '2.0';
    return 'https://static-cdn.jtvnw.net/emoticons/v2/' + encodeURIComponent(String(part && part.id || '')) + '/default/dark/' + s;
  }

  /** Части сообщения → DOM (текст — textContent, смайлы — <img class="emote">). */
  function renderParts(parts, el) {
    var target = el || document.createDocumentFragment();
    var list = Array.isArray(parts) ? parts : [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p && p.type === 'emote' && (p.url || p.id)) {
        var img = document.createElement('img');
        img.className = 'emote';
        img.alt = p.name || '';
        img.title = p.name || '';
        img.src = emoteUrl(p, 2);
        target.appendChild(img);
      } else {
        target.appendChild(document.createTextNode(String(p && p.text != null ? p.text : '')));
      }
    }
    return target;
  }

  // ---------- SE_API ----------
  var store = {};
  var CHEER_RE = /(^|\s)(cheer|biblethump|cheerwhal|corgo|uni|showlove|party|seemsgood|pride|kappa|frankerz|heyguys|dansgame|elegiggle|trihard|kreygasm|4head|swiftrage|notlikethis|failfish|vohiyo|pjsalt|mrdestructoid|bday|ripcheer|shamrock|streamlabs|muxy|holidaycheer|goal|anon|charity)\d+(?=\s|$)/gi;
  window.SE_API = {
    store: {
      get: function (key) { return Promise.resolve(Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null); },
      set: function (key, value) {
        store[key] = value;
        deliver({ n: null, se: { listener: 'kvstore:update', event: { data: { key: 'customWidget.' + key, value: value } } } });
      },
    },
    counters: { get: function (name) { return Promise.resolve({ id: String(name), count: 0, counter: String(name), value: 0 }); } },
    sanitize: function (o) { return Promise.resolve({ skip: false, result: { message: String(o && o.message || '') } }); },
    cheerFilter: function (message) { return Promise.resolve(String(message || '').replace(CHEER_RE, '$1').replace(/\s{2,}/g, ' ').trim()); },
    getOverlayStatus: function () { return Promise.resolve({ isEditorMode: EDITOR, muted: false }); },
    setField: function (key, value) { fieldData[key] = value; },
    resumeQueue: function () {},
  };

  window.ChatWidget = {
    __bot: true,
    name: boot.name || '',
    settings: fieldData,
    channel: boot.channel || {},
    demo: DEMO,
    editor: EDITOR,
    on: function (type, fn) {
      if (typeof fn !== 'function') return;
      (handlers[type] = handlers[type] || []).push(fn);
      if (type === 'status') { try { fn(status); } catch (e) { /* пусть автор разбирается */ } }
    },
    off: function (type, fn) {
      handlers[type] = (handlers[type] || []).filter(function (f) { return f !== fn; });
    },
    escape: escapeHtml,
    renderParts: renderParts,
    emoteUrl: emoteUrl,
    get status() { return { connected: status.connected, enabled: status.enabled }; },
  };

  // ---------- лента ----------
  var es = null;
  var delay = 2000;
  var timer = null;
  function setStatus(patch) {
    var changed = false;
    for (var k in patch) if (status[k] !== patch[k]) { status[k] = patch[k]; changed = true; }
    if (changed && loaded) emit('status', { connected: status.connected, enabled: status.enabled });
  }
  function connect() {
    clearTimeout(timer);
    if (!boot.feed || typeof EventSource === 'undefined') return;
    try { es = new EventSource(boot.feed); } catch (e) { schedule(); return; }
    es.onopen = function () { delay = 2000; setStatus({ connected: true }); };
    es.onerror = function () { try { es.close(); } catch (e) { /* уже */ } setStatus({ connected: false }); schedule(); };
    es.onmessage = function (m) {
      var msg;
      try { msg = JSON.parse(m.data); } catch (e) { return; }
      if (!msg) return;
      if (msg.t === 'hello') setStatus({ enabled: msg.enabled === true });
      else if (msg.t === 'ev') deliver({ n: msg.n, se: msg.se });
      else if (msg.t === 'session' && msg.session) { session = msg.session; if (loaded) seDispatch('onSessionUpdate', { session: session }); }
      else if (msg.t === 'reload') location.reload();
    };
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, 30000);
  }

  // ---------- демо ----------
  var demoI = 0;
  function demoTick() {
    var i = demoI++;
    fetch('/chatw/demo?i=' + i).then(function (r) { return r.json(); }).then(function (list) {
      if (Array.isArray(list)) list.forEach(deliver);
    }).catch(function () { /* бот перезапускается — следующий тик */ });
  }

  function start() {
    loaded = true;
    // как у SE: onWidgetLoad — после выполнения кода виджета
    seDispatch('onWidgetLoad', {
      channel: boot.channel || {}, fieldData: fieldData, session: { data: session, settings: {} },
      recents: [], currency: boot.currency || { code: 'RUB', name: 'Российский рубль', symbol: '₽' },
      overlay: { isEditorMode: EDITOR, muted: false },
    });
    emit('load', { settings: fieldData, channel: boot.channel || {} });
    var q = queue.splice(0);
    for (var i = 0; i < q.length; i++) deliver(q[i]);
    connect();
    if (DEMO) { setTimeout(demoTick, 400); setInterval(demoTick, 2200); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(start, 0); });
  else setTimeout(start, 0);
})();
