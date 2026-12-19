// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * ⚙ Настройки модуля прямо на его странице (/m/<модуль>/…), синхронно с панелью → 🧩 Модули.
 * Подключение в странице модуля:
 *   <div data-module-settings="имя-модуля"></div>
 *   <script src="/module-settings.js"></script>
 * Меняешь галку/поле — сразу сохраняется (то же хранилище data/modules.json, что у панели).
 * Изменения из панели подтягиваются сами (раз в 5 сек, когда не печатаешь).
 * Событие на элементе после каждого сохранения/подтяжки: 'module-settings' (detail = настройки).
 */
(function () {
  'use strict';
  var CSS = '' +
    '.ms-box{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin:10px 0}' +
    '.ms-box label{display:inline-flex;gap:6px;align-items:center;cursor:pointer;font-size:14px}' +
    '.ms-box input[type=number],.ms-box input[type=text],.ms-box select{padding:5px 8px;border-radius:6px;border:1px solid #4a3a60;background:#241b30;color:inherit;width:110px}' +
    '.ms-box input[type=checkbox]{accent-color:#8b5cf6;width:16px;height:16px}' +
    '.ms-st{font-size:12px;opacity:.7;min-width:80px}' +
    '.ms-i{cursor:help;opacity:.6;font-size:12px}';

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function yes(v) { return !/^(нет|no|false|0|off|выкл|)$/i.test(String(v == null ? '' : v).trim()); }
  function label(key) { return String(key).replace(/_+/g, ' ').replace(/([a-zа-яё0-9])([A-ZА-ЯЁ])/g, '$1 $2').toLowerCase().trim(); }

  function mount(el, name) {
    var current = null;
    var dirtyKey = null; // поле, которое сейчас правят (не перетираем его подтяжкой)
    var st;

    function status(t) { if (st) st.textContent = t; }

    function render(mod) {
      var meta = mod.settingsMeta || {};
      var html = Object.keys(mod.settings || {}).map(function (k) {
        var v = mod.settings[k];
        var mt = meta[k] || {};
        var lab = esc(mt.label || label(k));
        var hint = mt.hint ? ' <span class="ms-i" title="' + esc(mt.hint) + '">ⓘ</span>' : '';
        var type = mt.type || (typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? 'number' : 'text');
        if (type === 'bool') return '<label><input type="checkbox" data-k="' + esc(k) + '" data-t="bool"' + (yes(v) ? ' checked' : '') + '> ' + lab + hint + '</label>';
        if (type === 'select' && Array.isArray(mt.options)) {
          var opts = mt.options.map(function (o) { return '<option value="' + esc(String(o[0])) + '" data-vt="' + typeof o[0] + '"' + (String(o[0]) === String(v) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('');
          return '<label>' + lab + hint + ' <select data-k="' + esc(k) + '" data-t="select">' + opts + '</select></label>';
        }
        return '<label>' + lab + hint + ' <input type="' + (type === 'number' ? 'number' : 'text') + '" data-k="' + esc(k) + '" data-t="' + type + '" value="' + esc(String(v)) + '"></label>';
      }).join('');
      el.innerHTML = '<div class="ms-box">' + (html || '<span class="ms-st">у модуля нет настроек</span>') + '<span class="ms-st"></span></div>';
      st = el.querySelector('.ms-st');
    }

    // подтяжка: обновляем только значения (DOM не пересобираем — фокус и курсор не прыгают)
    function sync(mod) {
      var sameShape = current && JSON.stringify(Object.keys(current.settings || {})) === JSON.stringify(Object.keys(mod.settings || {}));
      if (!sameShape) { current = mod; render(mod); return; }
      current = mod;
      Array.prototype.forEach.call(el.querySelectorAll('[data-k]'), function (inp) {
        var k = inp.dataset.k;
        if (k === dirtyKey || inp === document.activeElement) return;
        var v = mod.settings[k];
        if (inp.dataset.t === 'bool') inp.checked = yes(v);
        else if (String(inp.value) !== String(v)) inp.value = String(v);
      });
    }

    async function load() {
      try {
        var r = await fetch('/api/modules');
        if (!r.ok) throw new Error('HTTP ' + r.status);
        var mod = ((await r.json()).modules || []).find(function (m) { return m.name === name; });
        if (!mod) { el.innerHTML = '<span class="ms-st">модуль ' + esc(name) + ' не найден</span>'; current = null; return; }
        sync(mod);
        el.dispatchEvent(new CustomEvent('module-settings', { detail: mod.settings }));
      } catch (e) { status('нет связи с ботом'); }
    }

    async function save(inp) {
      var k = inp.dataset.k;
      var v;
      if (inp.dataset.t === 'bool') v = inp.checked;
      else if (inp.dataset.t === 'number') { v = Number(inp.value); if (!Number.isFinite(v)) return; }
      else if (inp.dataset.t === 'select') { var vt = (inp.selectedOptions[0] || {}).dataset ? inp.selectedOptions[0].dataset.vt : 'string'; v = vt === 'number' ? Number(inp.value) : vt === 'boolean' ? inp.value === 'true' : inp.value; }
      else v = inp.value;
      var patch = {}; patch[k] = v;
      status('сохраняю…');
      try {
        var r = await fetch('/api/modules', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, settings: patch }) });
        if (!r.ok) throw new Error((await r.json().catch(function () { return {}; })).error || ('HTTP ' + r.status));
        status('сохранено ✓');
        setTimeout(function () { if (st && st.textContent === 'сохранено ✓') status(''); }, 1500);
        if (dirtyKey === k) dirtyKey = null;
        await load();
      } catch (e) { status('не сохранилось: ' + e.message); }
    }

    var timers = {};
    el.addEventListener('change', function (e) {
      var inp = e.target.closest('[data-k]');
      if (inp) { clearTimeout(timers[inp.dataset.k]); save(inp); }
    });
    el.addEventListener('input', function (e) {
      var inp = e.target.closest('[data-k]');
      if (!inp || inp.dataset.t === 'bool' || inp.dataset.t === 'select') return;
      dirtyKey = inp.dataset.k;
      clearTimeout(timers[inp.dataset.k]);
      timers[inp.dataset.k] = setTimeout(function () { save(inp); }, 700);
    });

    load();
    setInterval(function () { if (!document.hidden) load(); }, 5000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
  }

  function init() {
    if (!document.getElementById('ms-css')) {
      var s = document.createElement('style'); s.id = 'ms-css'; s.textContent = CSS; document.head.appendChild(s);
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-module-settings]'), function (el) {
      if (el.dataset.msMounted) return;
      el.dataset.msMounted = '1';
      mount(el, el.dataset.moduleSettings);
    });
  }
  window.ModuleSettings = { init: init };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
