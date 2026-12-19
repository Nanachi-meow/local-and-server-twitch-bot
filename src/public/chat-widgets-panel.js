// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/* 💬 Оверлеи → Чат-виджет → карточка «🧩 Свои виджеты чата» и редактор HTML / CSS / JS / Поля.
 * Классический скрипт ПОСЛЕ app.js: пользуется его esc, api, toast, putSettings.
 * Запросы — через api() (CSRF-гард панели); сырой fetch — только загрузка файлов (байты телом). */
(function () {
  'use strict';
  const card = document.getElementById('ccw-card');
  if (!card) return;

  const css = document.createElement('style');
  css.textContent = `
    .ccw-item { display: flex; flex-direction: column; gap: 6px; }
    .ccw-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .ccw-head .hint { margin: 0; }
    .ccw-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .ccw-actions .act { padding: 5px 10px; font-size: 13px; }
    .ccw-err { color: var(--warn); font-size: 13px; white-space: pre-wrap; }
    .ccw-modal { position: fixed; inset: 0; z-index: 9000; background: rgba(0,0,0,.72); display: flex; }
    .ccw-win { margin: 1.5vh 1.5vw; flex: 1; background: var(--card); border: 1px solid var(--line); border-radius: 12px; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .ccw-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--line); }
    .ccw-top .grow { flex: 1; }
    .ccw-tab { background: var(--card2); border: 1px solid var(--line); color: var(--muted); border-radius: 8px; padding: 5px 14px; cursor: pointer; font-weight: 600; }
    .ccw-tab.on { color: var(--text); border-color: var(--accent); background: rgba(145, 70, 255, .18); }
    .ccw-tab .dot { color: var(--warn); }
    .ccw-body { flex: 1; display: flex; gap: 10px; padding: 10px; min-height: 0; }
    .ccw-code { flex: 1.25; display: flex; flex-direction: column; min-width: 0; gap: 6px; }
    .ccw-code textarea { flex: 1; width: 100%; resize: none; font: 13px/1.5 Consolas, 'Cascadia Code', 'Fira Code', monospace; tab-size: 2; background: #121216; color: #e8e6f0; border: 1px solid var(--line); border-radius: 8px; padding: 10px; white-space: pre; overflow: auto; }
    .ccw-side { flex: 1; display: flex; flex-direction: column; gap: 8px; min-width: 0; overflow: auto; }
    .ccw-prev { position: relative; width: 100%; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 8px; border: 1px solid var(--line); flex: none; }
    .ccw-prev.bg-check { background: repeating-conic-gradient(#2a2a30 0% 25%, #1c1c21 0% 50%) 0 0 / 24px 24px; }
    .ccw-prev.bg-dark { background: #101014; } .ccw-prev.bg-light { background: #e9e6ef; } .ccw-prev.bg-green { background: #1f8a3a; }
    .ccw-prev iframe { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; border: 0; transform-origin: 0 0; background: transparent; }
    .ccw-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .ccw-form { display: flex; flex-direction: column; gap: 6px; }
    .ccw-form fieldset { border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px 10px; display: flex; flex-direction: column; gap: 6px; }
    .ccw-form legend { color: var(--muted); font-size: 12px; padding: 0 4px; }
    .ccw-form label { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; }
    .ccw-form label > span.l { min-width: 160px; color: var(--muted); }
    .ccw-form input[type=text], .ccw-form textarea, .ccw-form select { min-width: 200px; flex: 1; }
    .ccw-form input[type=number] { width: 100px; }
    .ccw-form textarea { min-height: 60px; }
    .ccw-assets li { display: flex; gap: 8px; align-items: center; font-size: 13px; }
    .ccw-assets code { user-select: all; }
  `;
  document.head.appendChild(css);

  const KB = 1024;
  const MB = 1048576;
  const TABS = [['html', 'HTML'], ['css', 'CSS'], ['js', 'JS'], ['fields', 'Поля']];
  const ASSET_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'webm', 'mp3', 'ogg', 'wav', 'woff2', 'woff', 'ttf', 'otf', 'css', 'js', 'mjs', 'json'];
  const FONTS = ['Roboto', 'Nunito', 'Montserrat', 'Open Sans', 'Rubik', 'Comfortaa', 'Press Start 2P', 'Pixelify Sans', 'Inter', 'Lato', 'Poppins', 'Fredoka', 'Exo 2', 'Russo One', 'Ubuntu', 'Oswald', 'Caveat', 'Lobster', 'Pacifico', 'Bangers'];
  const ext = (n) => String(n).split('.').pop().toLowerCase();
  let st = null;
  let busy = false;

  card.innerHTML = `
    <h3>🧩 Свои виджеты чата — HTML / CSS / JS</h3>
    <p class="hint">Чат-виджет целиком своим кодом: вкладки <b>HTML / CSS / JS / Поля</b>, как в редакторе StreamElements, с живым превью. Работает и наш API (<code>ChatWidget.on('message', …)</code>), и <b>код SE-виджетов как есть</b>: <code>onWidgetLoad</code>, <code>onEventReceived</code>, <code>{{поля}}</code>, <code>SE_API</code>, jQuery. Купленный SE-виджет: создай «📄 Пустой» и вставь его HTML / CSS / JS / Fields по вкладкам (или «⬆ Импорт» файлами). Страница виджета — в песочнице: панель и токены бота ей недоступны.</p>
    <label class="hint"><input type="checkbox" id="ccw-enabled" /> свои виджеты включены — сообщения чата и алерты идут на страницы <code>/chatw/…</code> (фильтры «прятать команды» и игнор-лист выше действуют и тут)</label>
    <div class="rp-row" style="margin:8px 0">
      <a class="act ghost" href="/docs/chat-widget" target="_blank" rel="noopener">📖 Инструкция</a>
      <select id="ccw-template" style="max-width:320px"></select>
      <button class="act" id="ccw-create">＋ Создать</button>
      <button class="act ghost" id="ccw-import" title="файлы виджета: .html / .css / .js / fields.json / data.json (+ картинки, шрифты, звуки), или экспорт .json этого бота">⬆ Импорт</button>
      <input type="file" id="ccw-import-files" class="hidden" multiple />
    </div>
    <div id="ccw-list"></div>
    <div class="evcard">
      <label class="hint">рамка «💬 чат» на общем оверлее показывает
        <select id="ccw-overlay" style="min-width:220px"></select></label>
      <p class="hint">Только рамка общего оверлея <code>/overlay</code>. Отдельный источник <code>/chat</code> — всегда встроенный виджет; свой — по ссылке <code>/chatw/имя/</code>.</p>
    </div>
    <div class="evcard">
      <b>🧪 Тест своих виджетов</b> <span class="hint">— события уходят на все открытые страницы /chatw/… (даже если выключено)</span>
      <div class="ccw-actions" style="margin-top:6px">
        <button class="act ghost" data-ccw-test="message" data-role="all">сообщение</button>
        <button class="act ghost" data-ccw-test="message" data-role="sub">саб</button>
        <button class="act ghost" data-ccw-test="message" data-role="vip">vip</button>
        <button class="act ghost" data-ccw-test="message" data-role="mod">мод</button>
        <button class="act ghost" data-ccw-test="message" data-role="broadcaster">стример</button>
        <button class="act ghost" data-ccw-test="follow">фоллоу</button>
        <button class="act ghost" data-ccw-test="sub">подписка</button>
        <button class="act ghost" data-ccw-test="resub">продление</button>
        <button class="act ghost" data-ccw-test="subgift">подарок</button>
        <button class="act ghost" data-ccw-test="raid">рейд</button>
        <button class="act ghost" data-ccw-test="cheer">битсы</button>
        <button class="act ghost" data-ccw-test="tip">донат</button>
        <button class="act ghost" data-ccw-test="delete" title="как будто модер удалил последнее тестовое сообщение">🗑 удалить последнее</button>
        <button class="act ghost" data-ccw-test="clear-user" title="как будто автора последнего сообщения забанили">⛔ бан автора</button>
        <button class="act ghost" data-ccw-test="clear">🧹 очистить чат</button>
      </div>
    </div>`;

  const $c = (sel) => card.querySelector(sel);
  const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body ?? {}) });

  async function load() {
    try { st = await api('/api/chat-widgets'); } catch (e) { $c('#ccw-list').innerHTML = `<p class="ccw-err">${esc(e.message)}</p>`; return; }
    render();
  }

  function render() {
    if (!st) return;
    $c('#ccw-enabled').checked = st.enabled;
    const tpl = $c('#ccw-template');
    if (!tpl.options.length) tpl.innerHTML = st.templates.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('');
    $c('#ccw-list').innerHTML = st.widgets.length ? st.widgets.map(itemHtml).join('') : '<p class="hint keep">Своих виджетов пока нет — создай из шаблона.</p>';
    $c('#ccw-overlay').innerHTML = `<option value="">встроенный чат-виджет (конструктор выше)</option>${st.widgets.map((w) => `<option value="${esc(w.name)}"${w.name === st.overlayCustom ? ' selected' : ''}>🧩 ${esc(w.name)}</option>`).join('')}`;
  }

  function itemHtml(w) {
    const url = `${location.origin}/chatw/${w.name}/`;
    return `
      <div class="evcard ccw-item" data-name="${esc(w.name)}">
        <div class="ccw-head"><b>💬 ${esc(w.name)}</b>${w.title && w.title !== w.name ? `<span class="hint">«${esc(w.title)}»</span>` : ''}<span class="hint">${w.assets} файл(ов), ${(w.size / MB).toFixed(2)} МБ</span>${st.overlayCustom === w.name ? '<span class="chip">на общем оверлее</span>' : ''}</div>
        <div class="ccw-actions">
          <button class="act ccw-edit">✏️ Редактор</button>
          <a class="act ghost" href="${esc(url)}" target="_blank" rel="noopener" title="живой виджет (как в OBS)">открыть</a>
          <a class="act ghost" href="${esc(url)}?demo=1" target="_blank" rel="noopener" title="тестовые сообщения и алерты каждые ~2 секунды">demo</a>
          <button class="act ghost ccw-copy" title="${esc(url)} — в OBS: Браузер-источник 1920×1080, фон прозрачный">🔗 OBS-ссылка</button>
          <a class="act ghost" href="/api/chat-widgets/export?name=${encodeURIComponent(w.name)}" download title="код и значения полей одним .json (картинки — отдельно)">⬇ экспорт</a>
          <button class="act ghost ccw-dup">📄 копия</button>
          <button class="act ghost ccw-rename">✎ имя</button>
          <button class="act ghost ccw-del" title="удалить виджет вместе с файлами">🗑</button>
        </div>
        ${w.errors.length ? `<div class="ccw-err">⚠ ${w.errors.map(esc).join('\n⚠ ')}</div>` : ''}
      </div>`;
  }

  function askName(msg, def) {
    const v = prompt(msg, def);
    return v ? v.trim().toLowerCase() : '';
  }
  function suggestName(raw) {
    const s = String(raw ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    return s || 'chat';
  }
  function freeName(base) {
    const names = new Set((st?.widgets ?? []).map((w) => w.name));
    if (!names.has(base)) return base;
    for (let i = 2; i < 100; i++) if (!names.has(`${base}-${i}`)) return `${base}-${i}`;
    return `${base}-${Date.now() % 1000}`;
  }

  // ---------- верхние кнопки ----------
  $c('#ccw-enabled').addEventListener('change', async (e) => {
    try {
      await putSettings({ chatWidget: { customEnabled: e.target.checked } });
      toast(e.target.checked ? 'Свои чат-виджеты включены 💬' : 'Свои чат-виджеты выключены');
    } catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
  });
  $c('#ccw-overlay').addEventListener('change', async (e) => {
    try {
      await putSettings({ chatWidget: { overlayCustom: e.target.value } });
      st.overlayCustom = e.target.value;
      render();
      toast(e.target.value ? `Рамка «💬 чат» общего оверлея: ${e.target.value}` : 'Рамка «💬 чат»: встроенный виджет');
    } catch (err) { toast(err.message, true); }
  });
  $c('#ccw-create').addEventListener('click', async () => {
    const template = $c('#ccw-template').value;
    const name = askName('Имя виджета (латиница, цифры, «-» и «_») — будет в адресе /chatw/имя/', freeName(template === 'blank' ? 'chat' : template));
    if (!name) return;
    try {
      st = await post('/api/chat-widgets/create', { name, template });
      render();
      toast(`✅ Виджет «${name}» создан`);
      openEditor(name);
    } catch (e) { toast(e.message, true); }
  });
  for (const b of card.querySelectorAll('[data-ccw-test]')) {
    b.addEventListener('click', async () => {
      try {
        const r = await post('/api/chat-widgets/test', { kind: b.dataset.ccwTest, role: b.dataset.role });
        toast(r.sent ? `🧪 отправлено (${r.sent} стр.)` : '🧪 открытых страниц /chatw/… нет — открой виджет или превью', !r.sent);
      } catch (e) { toast(e.message, true); }
    });
  }

  // ---------- действия виджета ----------
  $c('#ccw-list').addEventListener('click', async (e) => {
    const item = e.target.closest('.ccw-item');
    if (!item) return;
    const name = item.dataset.name;
    try {
      if (e.target.closest('.ccw-edit')) openEditor(name);
      else if (e.target.closest('.ccw-copy')) {
        const url = `${location.origin}/chatw/${name}/`;
        await navigator.clipboard.writeText(url).catch(() => { prompt('Скопируй ссылку:', url); });
        toast('🔗 Ссылка скопирована — в OBS: Браузер-источник 1920×1080');
      } else if (e.target.closest('.ccw-dup')) {
        const to = askName('Имя копии', freeName(`${name}-copy`));
        if (!to) return;
        st = await post('/api/chat-widgets/duplicate', { from: name, to });
        render();
        toast(`📄 Копия «${to}» готова`);
      } else if (e.target.closest('.ccw-rename')) {
        const to = askName('Новое имя (поменяется адрес — обнови ссылку в OBS)', name);
        if (!to || to === name) return;
        st = await post('/api/chat-widgets/rename', { from: name, to });
        render();
        toast(`✎ Теперь «${to}»`);
      } else if (e.target.closest('.ccw-del')) {
        if (!confirm(`Удалить виджет «${name}» вместе с файлами? Это не отменить.`)) return;
        st = await post('/api/chat-widgets/delete', { name });
        render();
        toast(`🗑 «${name}» удалён`);
      }
    } catch (err) { toast(err.message, true); }
  });

  // ---------- импорт ----------
  $c('#ccw-import').addEventListener('click', () => $c('#ccw-import-files').click());
  $c('#ccw-import-files').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) await importFiles(files);
  });

  const readText = (f) => f.text();
  /** Файлы → код вкладок + ассеты. Экспорт этого бота (.json с format:"chat-widget") — целиком. */
  async function planImport(files) {
    const code = { html: '', css: '', js: '', fields: '', data: '' };
    const assets = [];
    const skipped = [];
    let full = null;
    for (const f of files) {
      const x = ext(f.name);
      const low = f.name.toLowerCase();
      if (x === 'html' || x === 'htm') code.html = await readText(f);
      else if (x === 'css') code.css = await readText(f);
      else if (x === 'js' && !/\//.test(f.name)) code.js = await readText(f);
      else if (x === 'json' || x === 'txt') {
        const t = await readText(f);
        let j = null;
        try { j = JSON.parse(t); } catch { /* не JSON */ }
        if (j && j.format === 'chat-widget') full = j;
        else if (/field/.test(low)) code.fields = t;
        else if (/data/.test(low)) code.data = t;
        else if (j && typeof j === 'object' && Object.values(j).some((v) => v && typeof v === 'object' && 'type' in v)) code.fields = t;
        else if (x === 'json') assets.push(f);
        else skipped.push(f.name);
      } else if (ASSET_EXT.includes(x)) assets.push(f);
      else skipped.push(f.name);
    }
    if (full) Object.assign(code, { html: full.html ?? '', css: full.css ?? '', js: full.js ?? '', fields: full.fields ?? '{}', data: full.data ?? {} });
    return { code, assets, skipped, full };
  }

  async function importFiles(files) {
    if (busy) return;
    const { code, assets, skipped, full } = await planImport(files);
    if (!code.html && !code.css && !code.js) { toast('Нет кода: нужен хотя бы один .html / .css / .js (или экспорт .json этого бота)', true); return; }
    const base = full?.name || files.find((f) => /\.(html?|js)$/i.test(f.name))?.name || 'chat';
    let name = askName('Имя виджета (латиница, цифры, «-» и «_»)', freeName(suggestName(base)));
    if (!name) return;
    busy = true;
    try {
      const body = { name, ...code, fields: code.fields || '{}', data: code.data || {} };
      try {
        st = await post('/api/chat-widgets/import', body);
      } catch (e) {
        if (!/заменить\?$/.test(e.message) || !confirm(`${e.message}\nКод и значения полей заменятся; файлы-ассеты останутся.`)) throw e;
        st = await post('/api/chat-widgets/import', { ...body, replace: true });
      }
      let n = 0;
      for (const f of assets) {
        n += 1;
        toast(`⬆ ${n}/${assets.length}: ${f.name}`);
        await uploadAsset(name, f, `assets/${f.name}`);
      }
      st = await api('/api/chat-widgets');
      render();
      const notes = [];
      if (skipped.length) notes.push(`пропущено: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? '…' : ''}`);
      if (full?.assets?.length) notes.push(`в экспорте упомянуто файлов: ${full.assets.length} — их загрузи в «📦 Файлы» редактора`);
      toast(`✅ Виджет «${name}» импортирован${notes.length ? `; ${notes.join('; ')}` : ''}`, notes.length > 0);
      openEditor(name);
    } catch (e) {
      toast(`Импорт: ${e.message}`, true);
    } finally { busy = false; }
  }

  async function uploadAsset(name, file, rel) {
    if (file.size > (st?.limits?.assetBytes ?? 10 * MB)) throw new Error(`«${file.name}» больше ${(st.limits.assetBytes / MB)} МБ`);
    // сырые байты телом — как загрузка медиа у остальных редакторов (CSRF-гард: тот же origin)
    const r = await fetch(`/api/chat-widgets/asset?name=${encodeURIComponent(name)}&path=${encodeURIComponent(rel)}`, { method: 'POST', body: file });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  // ---------- редактор ----------
  let ed = null; // { name, buf, saved, tab, w, modal }

  function isDirty() { return ed && TABS.some(([k]) => ed.buf[k] !== ed.saved[k]); }

  async function openEditor(name) {
    let w;
    try { w = (await api(`/api/chat-widgets/get?name=${encodeURIComponent(name)}`)).widget; } catch (e) { toast(e.message, true); return; }
    closeEditor(true);
    const buf = { html: w.html, css: w.css, js: w.js, fields: w.fieldsText || '{}' };
    ed = { name, buf, saved: { ...buf }, tab: 'html', w, timer: null };
    const m = document.createElement('div');
    m.className = 'ccw-modal';
    m.innerHTML = `
      <div class="ccw-win" role="dialog" aria-label="редактор чат-виджета">
        <div class="ccw-top">
          <b>✏️ ${esc(name)}</b>
          ${TABS.map(([k, l]) => `<button class="ccw-tab" data-tab="${k}">${l}<span class="dot"></span></button>`).join('')}
          <span class="grow"></span>
          <span class="hint" id="ccw-ed-state"></span>
          <button class="act" id="ccw-ed-save" title="Ctrl+S">💾 Сохранить</button>
          <button class="act ghost" id="ccw-ed-close" title="Esc">✖ Закрыть</button>
        </div>
        <div class="ccw-body">
          <div class="ccw-code">
            <textarea id="ccw-ed-text" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
            <div class="ccw-err" id="ccw-ed-err"></div>
          </div>
          <div class="ccw-side">
            <div class="ccw-prev bg-check" id="ccw-ed-prev"><iframe sandbox="allow-scripts" title="превью"></iframe></div>
            <div class="ccw-bar">
              <label class="hint"><input type="checkbox" id="ccw-ed-demo" checked /> demo-сообщения</label>
              <label class="hint">фон <select id="ccw-ed-bg"><option value="check">шахматка</option><option value="dark">тёмный</option><option value="light">светлый</option><option value="green">зелёный</option></select></label>
              <button class="act ghost" id="ccw-ed-reload" title="перезагрузить превью">⟳</button>
              <span class="hint">превью — сохранённый код, сцена 1920×1080</span>
            </div>
            <details open><summary><b>⚙ Значения полей</b> <span class="hint">— меняются сразу, без правки кода</span></summary><div class="ccw-form" id="ccw-ed-form"></div></details>
            <details><summary><b>📦 Файлы</b> <span class="hint">— картинки, шрифты, звуки: в коде <code>assets/имя</code></span></summary>
              <div class="ccw-bar" style="margin:6px 0"><button class="act ghost" id="ccw-ed-up">⬆ добавить файлы</button><input type="file" id="ccw-ed-files" class="hidden" multiple /></div>
              <ul class="ccw-assets" id="ccw-ed-assets"></ul>
            </details>
          </div>
        </div>
      </div>`;
    document.body.appendChild(m);
    ed.modal = m;
    const q = (s) => m.querySelector(s);
    const ta = q('#ccw-ed-text');

    m.querySelectorAll('.ccw-tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
    ta.addEventListener('input', () => { ed.buf[ed.tab] = ta.value; markTabs(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const s = ta.selectionStart;
        const en = ta.selectionEnd;
        ta.setRangeText('  ', s, en, 'end');
        ed.buf[ed.tab] = ta.value;
        markTabs();
      }
    });
    m.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void saveCode(); }
      if (e.key === 'Escape') { e.preventDefault(); closeEditor(); }
    });
    q('#ccw-ed-save').addEventListener('click', () => void saveCode());
    q('#ccw-ed-close').addEventListener('click', () => closeEditor());
    q('#ccw-ed-demo').addEventListener('change', reloadPreview);
    q('#ccw-ed-reload').addEventListener('click', reloadPreview);
    q('#ccw-ed-bg').addEventListener('change', (e) => { q('#ccw-ed-prev').className = `ccw-prev bg-${e.target.value}`; });
    q('#ccw-ed-up').addEventListener('click', () => q('#ccw-ed-files').click());
    q('#ccw-ed-files').addEventListener('change', async (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      for (const f of files) {
        try { const r = await uploadAsset(ed.name, f, `assets/${f.name}`); ed.w = r.widget; } catch (err) { toast(err.message, true); }
      }
      renderAssets();
      renderForm();
      toast(`📦 Загружено: ${files.length}`);
    });
    q('#ccw-ed-assets').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-del]');
      if (!b || !confirm(`Удалить ${b.dataset.del}?`)) return;
      try { ed.w = (await post('/api/chat-widgets/asset-delete', { name: ed.name, path: b.dataset.del })).widget; renderAssets(); } catch (err) { toast(err.message, true); }
    });
    q('#ccw-ed-form').addEventListener('input', onFormInput);
    q('#ccw-ed-form').addEventListener('change', onFormInput);
    q('#ccw-ed-form').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-button]');
      if (!b) return;
      e.preventDefault();
      try { const r = await post('/api/chat-widgets/button', { name: ed.name, field: b.dataset.button }); toast(r.sent ? '▶ нажато' : 'страница виджета не открыта', !r.sent); } catch (err) { toast(err.message, true); }
    });
    window.addEventListener('resize', fitPreview);
    switchTab('html');
    renderForm();
    renderAssets();
    showErrors(ed.w.errors);
    reloadPreview();
    setTimeout(fitPreview, 0);
    ta.focus();
  }

  function closeEditor(force = false) {
    if (!ed) return;
    if (!force && isDirty() && !confirm('Есть несохранённый код. Закрыть без сохранения?')) return;
    window.removeEventListener('resize', fitPreview);
    clearTimeout(ed.timer);
    ed.modal?.remove();
    ed = null;
    if (typeof editorDirtyOff === 'function') editorDirtyOff('ccw');
  }

  function switchTab(tab) {
    ed.tab = tab;
    const ta = ed.modal.querySelector('#ccw-ed-text');
    ta.value = ed.buf[tab];
    ta.scrollTop = 0;
    markTabs();
  }
  function markTabs() {
    ed.modal.querySelectorAll('.ccw-tab').forEach((b) => {
      b.classList.toggle('on', b.dataset.tab === ed.tab);
      b.querySelector('.dot').textContent = ed.buf[b.dataset.tab] !== ed.saved[b.dataset.tab] ? ' ●' : '';
    });
    ed.modal.querySelector('#ccw-ed-state').textContent = isDirty() ? 'не сохранено' : '';
    // F5 / закрытие вкладки с несохранённым кодом — браузер переспросит (общий механизм панели)
    if (typeof editorDirtyOn === 'function') { if (isDirty()) editorDirtyOn('ccw'); else editorDirtyOff('ccw'); }
  }
  function showErrors(list) {
    ed.modal.querySelector('#ccw-ed-err').textContent = (list ?? []).length ? `⚠ ${list.join('\n⚠ ')}` : '';
  }

  async function saveCode() {
    if (!ed) return;
    const body = { name: ed.name, ...ed.buf };
    try {
      const w = (await post('/api/chat-widgets/save', body)).widget;
      ed.saved = { ...body };
      delete ed.saved.name;
      ed.w = w;
      markTabs();
      showErrors(w.errors);
      renderForm();
      reloadPreview();
      toast('💾 Сохранено — открытые страницы виджета перезагрузятся');
      st = await api('/api/chat-widgets');
      render();
    } catch (e) {
      showErrors([e.message]);
      toast(e.message, true);
    }
  }

  function previewSrc() {
    const demo = ed.modal.querySelector('#ccw-ed-demo').checked;
    return `/chatw/${encodeURIComponent(ed.name)}/?preview=1${demo ? '&demo=1' : ''}&t=${Date.now()}`;
  }
  function reloadPreview() {
    if (!ed) return;
    ed.modal.querySelector('#ccw-ed-prev iframe').src = previewSrc();
    fitPreview();
  }
  function fitPreview() {
    if (!ed) return;
    const box = ed.modal.querySelector('#ccw-ed-prev');
    const k = box.clientWidth / 1920;
    box.querySelector('iframe').style.transform = `scale(${k})`;
  }

  // ---------- форма значений полей ----------
  function fieldControl(f, v) {
    const a = `data-key="${esc(f.key)}" data-type="${esc(f.type)}"`;
    const assets = (ed.w.assets ?? []).map((x) => x.path);
    switch (f.type) {
      case 'checkbox': return `<input type="checkbox" ${a}${v ? ' checked' : ''} />`;
      case 'number': return `<input type="number" ${a}${f.min !== undefined ? ` min="${f.min}"` : ''}${f.max !== undefined ? ` max="${f.max}"` : ''}${f.step ? ` step="${f.step}"` : ' step="any"'} value="${esc(v)}" />`;
      case 'slider': return `<input type="range" ${a} min="${f.min ?? 0}" max="${f.max ?? 100}" step="${f.step ?? 1}" value="${esc(v)}" /> <span data-val="${esc(f.key)}">${esc(v)}</span>`;
      case 'dropdown': return `<select ${a}>${(f.options ?? []).map((o) => `<option value="${esc(o.value)}"${o.value === v ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
      case 'colorpicker': {
        const hex = /^#[0-9a-f]{6}$/i.test(String(v)) ? v : '#000000';
        return `<input type="color" data-color-for="${esc(f.key)}" value="${esc(hex)}" style="width:42px" /> <input type="text" ${a} value="${esc(v)}" placeholder="#ff00aa или rgba(…)" />`;
      }
      case 'textarea': return `<textarea ${a}>${esc(v)}</textarea>`;
      case 'googleFont':
      case 'fontpicker': return `<input type="text" ${a} value="${esc(v)}" list="ccw-fonts" placeholder="название шрифта Google Fonts" />`;
      case 'image-input':
      case 'video-input':
      case 'sound-input': {
        const val = Array.isArray(v) ? v.join('\n') : v;
        const listId = `ccw-assets-${f.key}`;
        const dl = `<datalist id="${esc(listId)}">${assets.map((p) => `<option value="${esc(p)}"></option>`).join('')}</datalist>`;
        return f.multiple
          ? `<textarea ${a} data-multi="1" placeholder="по одному адресу в строке: assets/файл или https://…">${esc(val)}</textarea>`
          : `<input type="text" ${a} value="${esc(val)}" list="${esc(listId)}" placeholder="assets/файл.png или https://…" />${dl}`;
      }
      case 'button': return `<button class="act ghost" data-button="${esc(f.key)}">▶ ${esc(f.label)}</button>`;
      default: return `<input type="text" ${a} value="${esc(v)}" />`;
    }
  }

  function renderForm() {
    const box = ed.modal.querySelector('#ccw-ed-form');
    const fields = (ed.w.fields ?? []).filter((f) => f.type !== 'hidden');
    if (!fields.length) { box.innerHTML = '<p class="hint keep">Полей нет. Объяви их на вкладке «Поля» — формат как в StreamElements (см. инструкцию).</p>'; return; }
    const groups = new Map();
    for (const f of fields) {
      const g = f.group || '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(f);
    }
    const fd = ed.w.fieldData ?? {};
    const row = (f) => (f.type === 'button'
      ? `<label>${fieldControl(f, fd[f.key])}</label>`
      : `<label><span class="l">${esc(f.label)}</span>${fieldControl(f, fd[f.key])}</label>`);
    box.innerHTML = `<datalist id="ccw-fonts">${FONTS.map((x) => `<option value="${esc(x)}"></option>`).join('')}</datalist>`
      + [...groups].map(([g, list]) => (g ? `<fieldset><legend>${esc(g)}</legend>${list.map(row).join('')}</fieldset>` : list.map(row).join(''))).join('');
  }

  function readControl(el) {
    const t = el.dataset.type;
    if (t === 'checkbox') return el.checked;
    if (t === 'number' || t === 'slider') return el.value === '' ? undefined : Number(el.value);
    if (el.dataset.multi) return el.value.split('\n').map((s) => s.trim()).filter(Boolean);
    return el.value;
  }

  function onFormInput(e) {
    const el = e.target;
    if (el.dataset.colorFor) {
      const txt = ed.modal.querySelector(`[data-key="${CSS.escape(el.dataset.colorFor)}"]`);
      if (txt) { txt.value = el.value; scheduleValues(); }
      return;
    }
    if (!el.dataset.key) return;
    if (el.dataset.type === 'slider') { const sp = ed.modal.querySelector(`[data-val="${CSS.escape(el.dataset.key)}"]`); if (sp) sp.textContent = el.value; }
    if (el.dataset.type === 'colorpicker' && /^#[0-9a-f]{6}$/i.test(el.value)) {
      const pick = ed.modal.querySelector(`[data-color-for="${CSS.escape(el.dataset.key)}"]`);
      if (pick) pick.value = el.value;
    }
    // текст — после паузы, галки/списки — сразу
    scheduleValues(e.type === 'change' ? 0 : 600);
  }

  function scheduleValues(ms = 0) {
    clearTimeout(ed.timer);
    ed.timer = setTimeout(saveValues, ms);
  }
  async function saveValues() {
    if (!ed) return;
    const data = {};
    ed.modal.querySelectorAll('#ccw-ed-form [data-key]').forEach((el) => {
      const v = readControl(el);
      if (v !== undefined) data[el.dataset.key] = v;
    });
    try {
      const w = (await post('/api/chat-widgets/save', { name: ed.name, data })).widget;
      ed.w = w;
      ed.modal.querySelector('#ccw-ed-state').textContent = isDirty() ? 'код не сохранён · значения сохранены' : 'значения сохранены';
      reloadPreview();
    } catch (err) { toast(err.message, true); }
  }

  function renderAssets() {
    const ul = ed.modal.querySelector('#ccw-ed-assets');
    const list = ed.w.assets ?? [];
    ul.innerHTML = list.length
      ? list.map((a) => `<li><code>${esc(a.path)}</code><span class="hint">${a.size < MB ? `${Math.ceil(a.size / KB)} КБ` : `${(a.size / MB).toFixed(1)} МБ`}</span><button class="act ghost" data-del="${esc(a.path)}" title="удалить файл">🗑</button></li>`).join('')
      : '<li class="hint">Файлов нет.</li>';
  }

  // карточка — внутри <details> чат-виджета: грузим при первом открытии (и сразу, если открыт)
  const host = card.closest('details');
  if (host && !host.open) host.addEventListener('toggle', function once() { if (host.open) { host.removeEventListener('toggle', once); void load(); } });
  else void load();
})();
