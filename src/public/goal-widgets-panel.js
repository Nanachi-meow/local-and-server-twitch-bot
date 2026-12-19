// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/* 🎯 Сборы → карточка «🧩 Свои виджеты» (+ «💸 не только донаты» и выбор виджета рамки оверлея).
 * Классический скрипт ПОСЛЕ app.js: пользуется его $, esc, api, toast, putSettings.
 * Запросы — через api() (CSRF-гард панели); сырой fetch — только загрузка файлов
 * (байты телом, как у остальных редакторов). Вся разметка карточки — здесь. */
(function () {
  'use strict';
  const card = document.getElementById('gcw-card');
  if (!card) return;

  const css = document.createElement('style');
  css.textContent = `
    .gcw-item { display: flex; flex-direction: column; gap: 6px; }
    .gcw-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .gcw-head b { font-size: 15px; }
    .gcw-head .hint { margin: 0; }
    .gcw-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .gcw-actions .act { padding: 5px 10px; font-size: 13px; }
    .gcw-form { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin: 6px 0; }
    .gcw-form label { display: inline-flex; align-items: center; gap: 6px; }
    .gcw-err { color: var(--warn); font-size: 13px; }
    .gcw-rates input[type=number] { width: 90px; }
    .gcw-drop { border: 2px dashed var(--line); border-radius: 10px; padding: 10px; text-align: center; color: var(--muted); font-size: 13px; }
    .gcw-drop.on { border-color: var(--accent); color: var(--text); }
  `;
  document.head.appendChild(css);

  const MB = 1048576;
  const OK_EXT = ['html', 'css', 'js', 'mjs', 'json', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'webm', 'mp3', 'ogg', 'wav', 'woff2', 'woff', 'ttf', 'otf'];
  const IMG_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'];
  const ext = (n) => String(n).split('.').pop().toLowerCase();
  let st = null;            // последний /api/goal-widgets
  let media = null;         // картинки overlay-media/ для полей «картинка»
  let busy = false;
  const openForms = new Set();

  card.innerHTML = `
    <h2>🧩 Свои виджеты</h2>
    <p class="hint">Виджет сбора можно написать самой (или попросить ИИ): обычная HTML-страница с CSS/JS, данные цели и события донатов приходят через <code>GoalWidget</code>. Страница живёт в песочнице: панель и настройки бота ей недоступны. В инструкции — всё API, пример «колба с жидкостью» и готовый промпт для ИИ.</p>
    <div class="rp-row" style="margin-bottom:8px">
      <a class="act" href="/docs/goal-widget" target="_blank" rel="noopener" title="откроется в новой вкладке">📖 Инструкция</a>
      <a class="act" href="/docs/goal-widget/example.html" download title="пример — один .html, его можно править в любом редакторе">⬇ скачать пример</a>
      <button class="act ghost" id="gcw-install-example" title="поставить пример как свой виджет «example» — сразу посмотреть в demo">✨ поставить пример</button>
      <button class="act" id="gcw-up-files" title="один .html (станет index.html) или несколько файлов сразу: index.html + картинки/звуки/шрифты">⬆ загрузить файлы</button>
      <button class="act ghost" id="gcw-up-dir" title="папка целиком (index.html в корне папки, вложенные папки сохраняются)">📁 загрузить папку</button>
      <input type="file" id="gcw-files" class="hidden" multiple />
      <input type="file" id="gcw-dir" class="hidden" webkitdirectory multiple />
    </div>
    <div class="gcw-drop" id="gcw-drop">…или перетащи сюда .html / файлы виджета</div>
    <p class="hint" id="gcw-limits"></p>
    <div id="gcw-list"></div>
    <div class="evcard">
      <label class="hint">рамка «🎯 сбор» на общем оверлее показывает
        <select id="gcw-overlay" style="min-width:220px"></select></label>
      <p class="hint">Только рамка общего оверлея <code>/overlay</code>. Отдельный источник <code>/goal</code> — всегда встроенный виджет, свой — по ссылке <code>/goal/w/имя/</code>.</p>
    </div>
    <div class="evcard gcw-rates">
      <h3>💸 Не только донаты</h3>
      <p class="hint">Пусть в цель по умолчанию идут и другие поддержки — по курсу в ₽. 0 = выключено (из коробки всё 0). В истории цели они подписаны своим источником.</p>
      <div class="gcw-form">
        <label title="подписка, продление, подарочная подписка; тир 2 — ×2, тир 3 — ×5; «подарок сообществу» — за каждую подписку">⭐ за подписку (тир 1), ₽ <input type="number" id="gcw-rate-sub" min="0" step="1" /></label>
        <label title="считаются сообщения чата с чиром (битсы приходят вместе с сообщением)">✨ за 100 битсов, ₽ <input type="number" id="gcw-rate-bits" min="0" step="1" /></label>
        <label title="любая награда за баллы канала: её стоимость; работает только после «Вход как стример»">🪙 за 1000 баллов канала, ₽ <input type="number" id="gcw-rate-points" min="0" step="1" /></label>
        <button class="act" id="gcw-rates-save">Сохранить</button>
      </div>
    </div>`;

  const $c = (sel) => card.querySelector(sel);

  async function load() {
    st = await api('/api/goal-widgets');
    render();
  }

  function fieldInput(name, f, v, files) {
    const attr = `data-gcw-key="${esc(f.key)}" data-gcw-type="${esc(f.type)}"`;
    switch (f.type) {
      case 'color': return `<input type="color" ${attr} value="${esc(v)}" />`;
      case 'text': return `<input type="text" ${attr} maxlength="${f.maxLength ?? 200}" value="${esc(v)}" style="width:220px" />`;
      case 'number': return `<input type="number" ${attr} min="${f.min}" max="${f.max}"${f.step ? ` step="${f.step}"` : ''} value="${esc(v)}" style="width:90px" />${f.unit ? ` ${esc(f.unit)}` : ''}`;
      case 'range': return `<input type="range" ${attr} min="${f.min}" max="${f.max}" step="${f.step ?? 1}" value="${esc(v)}" style="width:120px" /> <span data-gcw-val="${esc(f.key)}">${esc(v)}${f.unit ? esc(f.unit) : ''}</span>`;
      case 'checkbox': return `<input type="checkbox" ${attr}${v ? ' checked' : ''} />`;
      case 'select': return `<select ${attr}>${f.options.map((o) => `<option value="${esc(o.value)}"${o.value === v ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
      case 'image': {
        const own = files.filter((p) => IMG_EXT.includes(ext(p)));
        const med = (media ?? []).map((m) => `/media/${m}`);
        const opts = [['', '— нет —'], ...own.map((p) => [p, `📦 ${p}`]), ...med.map((m) => [m, `🖼 ${m.slice(7)}`])];
        if (v && !opts.some(([ov]) => ov === v)) opts.push([v, v]);
        return `<select ${attr} style="max-width:260px">${opts.map(([ov, ol]) => `<option value="${esc(ov)}"${ov === v ? ' selected' : ''}>${esc(ol)}</option>`).join('')}</select>`;
      }
      default: return '';
    }
  }

  function itemHtml(w) {
    const url = `${location.origin}/goal/w/${w.name}/`;
    const form = w.fields.length
      ? `<details class="gcw-settings" data-name="${esc(w.name)}"${openForms.has(w.name) ? ' open' : ''}><summary class="hint">⚙ настройки виджета (${w.fields.length})</summary>
          <div class="gcw-form">${w.fields.map((f) => `<label class="hint" title="${esc(f.hint ?? '')}">${f.type === 'checkbox' ? fieldInput(w.name, f, w.values[f.key], w.files) + ' ' + esc(f.label) : `${esc(f.label)} ${fieldInput(w.name, f, w.values[f.key], w.files)}`}</label>`).join('')}</div>
          <div class="gcw-actions"><button class="act gcw-save">💾 Сохранить настройки</button><button class="act ghost gcw-defaults" title="вернуть значения по умолчанию из объявления виджета">↺ по умолчанию</button></div>
        </details>`
      : '<p class="hint keep">Настроек не объявлено (блок <code>goal-widget-settings</code> в index.html — см. инструкцию).</p>';
    return `
      <div class="evcard gcw-item" data-name="${esc(w.name)}">
        <div class="gcw-head"><b>🧩 ${esc(w.name)}</b>${w.title ? `<span class="hint">«${esc(w.title)}»</span>` : ''}<span class="hint">${w.files.length} файл(ов), ${(w.size / MB).toFixed(2)} МБ</span>${st.overlayWidget === w.name ? '<span class="chip">на общем оверлее</span>' : ''}</div>
        <div class="gcw-actions">
          <a class="act" href="${esc(url)}" target="_blank" rel="noopener" title="живой виджет (как в OBS)">открыть</a>
          <a class="act" href="${esc(url)}?demo=1" target="_blank" rel="noopener" title="фейковые донаты каждые ~3 секунды, большой донат и закрытие цели — без сервера">demo</a>
          <button class="act ghost gcw-copy" title="${esc(url)} — в OBS: Браузер-источник, фон прозрачный">🔗 OBS-ссылка</button>
          <button class="act ghost gcw-replace" title="загрузить новые файлы под этим же именем (настройки сохранятся)">⬆ заменить</button>
          <button class="act ghost gcw-rename">✎ имя</button>
          <button class="act ghost gcw-del" title="удалить виджет вместе с файлами">🗑</button>
        </div>
        ${w.errors.length ? `<div class="gcw-err">⚠ объявление настроек: ${w.errors.map(esc).join('; ')}</div>` : ''}
        ${form}
      </div>`;
  }

  function render() {
    if (!st) return;
    const L = st.limits;
    $c('#gcw-limits').textContent = `Лимиты: файл до ${L.fileBytes / MB} МБ, виджет до ${L.widgetBytes / MB} МБ, до ${L.widgets} виджетов. Типы: ${OK_EXT.join(' ')}.`;
    $c('#gcw-list').innerHTML = st.widgets.length ? st.widgets.map(itemHtml).join('') : '<p class="hint keep">Своих виджетов пока нет.</p>';
    const sel = $c('#gcw-overlay');
    sel.innerHTML = `<option value="">встроенный виджет (редактор дизайна выше)</option>${st.widgets.map((w) => `<option value="${esc(w.name)}"${w.name === st.overlayWidget ? ' selected' : ''}>🧩 ${esc(w.name)}</option>`).join('')}`;
    if (document.activeElement?.closest?.('.gcw-rates') == null) {
      $c('#gcw-rate-sub').value = st.rates.subRub || 0;
      $c('#gcw-rate-bits').value = st.rates.bitsRubPer100 || 0;
      $c('#gcw-rate-points').value = st.rates.pointsRubPer1000 || 0;
    }
  }

  // ---------- загрузка ----------
  function suggestName(raw) {
    const s = String(raw ?? '').replace(/\.[a-z0-9]{1,5}$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    return s || 'widget';
  }

  /** Файлы → [{file, rel}] + пропущенные; один .html без index.html становится index.html. */
  function planUpload(files, fromDir) {
    const entries = [];
    const skipped = [];
    for (const f of files) {
      let rel = fromDir && f.webkitRelativePath ? f.webkitRelativePath.split('/').slice(1).join('/') : f.name;
      if (/\.htm$/i.test(rel)) rel += 'l';
      if (!rel || rel.split('/').some((p) => !p || p.startsWith('.')) || !OK_EXT.includes(ext(rel))) { skipped.push(rel || f.name); continue; }
      entries.push({ file: f, rel });
    }
    if (!entries.some((e) => e.rel === 'index.html')) {
      const top = entries.filter((e) => /\.html$/i.test(e.rel) && !e.rel.includes('/'));
      if (top.length === 1) top[0].rel = 'index.html';
    }
    return { entries, skipped };
  }

  async function upload(files, { fromDir = false, name = null } = {}) {
    if (busy || !files?.length) return;
    const list = [...files];
    const { entries, skipped } = planUpload(list, fromDir);
    if (!entries.some((e) => e.rel === 'index.html')) {
      toast('Нужен index.html (или ровно один .html — он станет index.html)', true);
      return;
    }
    const big = entries.find((e) => e.file.size > st.limits.fileBytes);
    if (big) { toast(`«${big.rel}» больше ${st.limits.fileBytes / MB} МБ`, true); return; }
    const base = fromDir && list[0]?.webkitRelativePath ? list[0].webkitRelativePath.split('/')[0] : (entries.find((e) => e.rel === 'index.html')?.file.name ?? '');
    let wname = name;
    if (!wname) {
      wname = prompt('Имя виджета (латиница, цифры, «-» и «_»): будет в адресе /goal/w/имя/', suggestName(base === 'index.html' ? 'widget' : base));
      if (!wname) return;
      wname = wname.trim().toLowerCase();
    }
    busy = true;
    let token = null;
    try {
      try {
        token = (await api('/api/goal-widgets/begin', { method: 'POST', body: JSON.stringify({ name: wname, replace: Boolean(name) }) })).token;
      } catch (e) {
        if (!/заменить\?$/.test(e.message) || !confirm(`${e.message}\nФайлы заменятся целиком, настройки останутся.`)) throw e;
        token = (await api('/api/goal-widgets/begin', { method: 'POST', body: JSON.stringify({ name: wname, replace: true }) })).token;
      }
      let n = 0;
      for (const e of entries) {
        n += 1;
        toast(`⬆ ${n}/${entries.length}: ${e.rel}`);
        // сырые байты телом — как загрузка медиа у остальных редакторов (CSRF-гард: тот же origin)
        const r = await fetch(`/api/goal-widgets/file?token=${encodeURIComponent(token)}&path=${encodeURIComponent(e.rel)}`, { method: 'POST', body: e.file });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      }
      const res = await api('/api/goal-widgets/commit', { method: 'POST', body: JSON.stringify({ token }) });
      token = null;
      st = res;
      render();
      toast(`✅ Виджет «${res.widget.name}» загружен${skipped.length ? `; пропущено (не тот тип/скрытые): ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? '…' : ''}` : ''}`, skipped.length > 0);
    } catch (e) {
      if (token) api('/api/goal-widgets/abort', { method: 'POST', body: JSON.stringify({ token }) }).catch(() => {});
      toast(`Загрузка: ${e.message}`, true);
    } finally {
      busy = false;
    }
  }

  let replaceName = null;
  $c('#gcw-up-files').addEventListener('click', () => { replaceName = null; $c('#gcw-files').click(); });
  $c('#gcw-up-dir').addEventListener('click', () => { replaceName = null; $c('#gcw-dir').click(); });
  $c('#gcw-files').addEventListener('change', (e) => { const f = e.target.files; upload(f, { name: replaceName }).finally(() => { e.target.value = ''; }); });
  $c('#gcw-dir').addEventListener('change', (e) => { const f = e.target.files; upload(f, { fromDir: true, name: replaceName }).finally(() => { e.target.value = ''; }); });
  const drop = $c('#gcw-drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('on'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('on'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('on'); upload(e.dataTransfer?.files); });

  $c('#gcw-install-example').addEventListener('click', async () => {
    try {
      let res;
      try { res = await api('/api/goal-widgets/install-example', { method: 'POST', body: JSON.stringify({ name: 'example' }) }); } catch (e) {
        if (!/заменить\?$/.test(e.message) || !confirm(`${e.message}\nПример поставится заново.`)) throw e;
        res = await api('/api/goal-widgets/install-example', { method: 'POST', body: JSON.stringify({ name: 'example', replace: true }) });
      }
      st = res;
      render();
      toast('✨ Пример «example» поставлен — жми «demo»');
    } catch (e) { toast(e.message, true); }
  });

  // ---------- действия карточек ----------
  function readForm(box) {
    const values = {};
    for (const el of box.querySelectorAll('[data-gcw-key]')) {
      const t = el.dataset.gcwType;
      values[el.dataset.gcwKey] = t === 'checkbox' ? el.checked : (t === 'number' || t === 'range') ? Number(el.value) : el.value;
    }
    return values;
  }
  $c('#gcw-list').addEventListener('input', (e) => {
    const k = e.target.dataset?.gcwKey;
    if (k && e.target.type === 'range') {
      const span = e.target.parentElement.querySelector(`[data-gcw-val="${CSS.escape(k)}"]`);
      if (span) span.textContent = e.target.value;
    }
  });
  $c('#gcw-list').addEventListener('toggle', (e) => {
    const d = e.target.closest?.('.gcw-settings');
    if (!d) return;
    if (d.open) {
      openForms.add(d.dataset.name);
      // картинки overlay-media для полей «картинка» — один раз, по первому раскрытию
      if (media === null && d.querySelector('[data-gcw-type="image"]')) {
        api('/api/media').then((r) => { media = (r.files ?? []).filter((f) => IMG_EXT.includes(ext(f))); render(); }).catch(() => { media = []; });
      }
    } else openForms.delete(d.dataset.name);
  }, true);
  $c('#gcw-list').addEventListener('click', async (e) => {
    const item = e.target.closest('.gcw-item');
    if (!item) return;
    const name = item.dataset.name;
    const w = st.widgets.find((x) => x.name === name);
    try {
      if (e.target.closest('.gcw-copy')) {
        const url = `${location.origin}/goal/w/${name}/`;
        try { await navigator.clipboard.writeText(url); toast('Скопировано ✅ — вставь в OBS как Браузер-источник'); } catch { prompt('Скопируй ссылку:', url); }
      } else if (e.target.closest('.gcw-replace')) {
        replaceName = name;
        $c('#gcw-files').click();
      } else if (e.target.closest('.gcw-rename')) {
        const to = prompt('Новое имя (латиница, цифры, «-» и «_»). Старая OBS-ссылка перестанет работать.', name);
        if (!to || to.trim().toLowerCase() === name) return;
        st = await api('/api/goal-widgets/rename', { method: 'POST', body: JSON.stringify({ from: name, to: to.trim().toLowerCase() }) });
        render();
        toast('Переименовано ✅');
      } else if (e.target.closest('.gcw-del')) {
        if (!confirm(`Удалить виджет «${name}» со всеми файлами?`)) return;
        st = await api('/api/goal-widgets/delete', { method: 'POST', body: JSON.stringify({ name }) });
        render();
        toast('Удалено');
      } else if (e.target.closest('.gcw-save')) {
        const box = item.querySelector('.gcw-settings');
        await putSettings({ donationGoals: { customWidgets: { [name]: readForm(box) } } });
        await load();
        toast('Настройки виджета сохранены ✅ — открытые виджеты обновятся сами');
      } else if (e.target.closest('.gcw-defaults')) {
        const defs = Object.fromEntries((w?.fields ?? []).map((f) => [f.key, f.default]));
        await putSettings({ donationGoals: { customWidgets: { [name]: defs } } });
        await load();
        toast('Вернула значения по умолчанию');
      }
    } catch (err) { toast(err.message, true); }
  });

  $c('#gcw-overlay').addEventListener('change', async (e) => {
    try {
      await putSettings({ donationGoals: { overlayWidget: e.target.value } });
      await load();
      toast(e.target.value ? `Рамка оверлея показывает «${e.target.value}»` : 'Рамка оверлея — встроенный виджет');
    } catch (err) { toast(err.message, true); }
  });

  $c('#gcw-rates-save').addEventListener('click', async () => {
    try {
      await putSettings({ donationGoals: { rates: {
        subRub: Number($c('#gcw-rate-sub').value) || 0,
        bitsRubPer100: Number($c('#gcw-rate-bits').value) || 0,
        pointsRubPer1000: Number($c('#gcw-rate-points').value) || 0,
      } } });
      await load();
      toast('Курсы сохранены ✅');
    } catch (err) { toast(err.message, true); }
  });

  document.querySelector('[data-subtab="events-goals"]')?.addEventListener('click', () => { load().catch((e) => toast(`Свои виджеты: ${e.message}`, true)); });
  load().catch(() => {});
})();
