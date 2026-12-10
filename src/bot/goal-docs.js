// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 📖 Инструкция «свой виджет сбора»: одна правда — docs/custom-goal-widget.md.
 * Страница /docs/goal-widget = этот markdown через крошечный встроенный md→html
 * (ровно то подмножество, что в инструкции: заголовки, абзацы, списки, цитаты,
 * таблицы, блоки кода, `код`, **жирный**, ссылки). Кнопка «⬇ .md» отдаёт тот же файл.
 * Блок кода с языком `prompt` — «промпт для ИИ» (выделен, своя кнопка копирования).
 */

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Якорь заголовка: кириллица остаётся, пробелы → «-», прочее выкидывается. */
export function mdSlug(text) {
  return String(text ?? '').toLowerCase().replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'razdel';
}

/** Инлайн: экранирование, `код`, **жирный**, [текст](адрес) — только http(s)/относительные/#якорь. */
export function mdInline(src) {
  return String(src ?? '').split(/(`[^`\n]+`)/g).map((part) => {
    if (/^`[^`\n]+`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`;
    return esc(part)
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, text, href) => {
        const h = href.replace(/&amp;/g, '&');
        if (!/^(https?:\/\/|\/(?!\/)|#)/i.test(h)) return text;
        const ext = /^https?:/i.test(h);
        return `<a href="${esc(h)}"${ext ? ' target="_blank" rel="noopener noreferrer"' : ''}>${text}</a>`;
      });
  }).join('');
}

/** Markdown (подмножество) → { html, toc:[{level,id,text}] }. */
export function mdToHtml(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const toc = [];
  const ids = new Set();
  let i = 0;
  const isBlockStart = (l) => /^(#{1,4})\s/.test(l) || /^```/.test(l) || /^\s*([-*]|\d+\.)\s/.test(l) || /^>\s?/.test(l) || /^\|/.test(l) || /^-{3,}\s*$/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^```\s*([\w-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] || '';
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++; // закрывающая
      const cls = lang === 'prompt' ? ' class="ai-prompt"' : lang ? ` class="lang-${esc(lang)}"` : '';
      out.push(`<pre${cls}><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      let id = mdSlug(h[2]);
      while (ids.has(id)) id += '-2';
      ids.add(id);
      if (level === 2 || level === 3) toc.push({ level, id, text: h[2].replace(/`/g, '') });
      out.push(`<h${level} id="${esc(id)}">${mdInline(h[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^-{3,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${mdToHtml(buf.join('\n')).html}</blockquote>`);
      continue;
    }
    if (/^\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => mdInline(c.trim().replace(/\\\|/g, '|')));
      const hasHead = rows.length > 1 && /^\|?\s*:?-{2,}/.test(rows[1]);
      const head = hasHead ? `<thead><tr>${cells(rows[0]).map((c) => `<th>${c}</th>`).join('')}</tr></thead>` : '';
      const body = (hasHead ? rows.slice(2) : rows).map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
      out.push(`<div class="tbl"><table>${head}<tbody>${body}</tbody></table></div>`);
      continue;
    }
    const li = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (li) {
      const ordered = /\d/.test(li[1]);
      const items = [];
      while (i < lines.length) {
        const m = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (m && /\d/.test(m[1]) === ordered) { items.push(m[2]); i++; continue; }
        // продолжение пункта — строка с отступом
        if (items.length && /^\s{2,}\S/.test(lines[i]) && !m) { items[items.length - 1] += ` ${lines[i].trim()}`; i++; continue; }
        break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((t) => `<li>${mdInline(t)}</li>`).join('')}</${tag}>`);
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) buf.push(lines[i++].trim());
    if (!buf.length) { buf.push(lines[i++].trim()); }
    out.push(`<p>${mdInline(buf.join(' '))}</p>`);
  }
  return { html: out.join('\n'), toc };
}

/** Страница инструкции: тёмная как панель, печать — светлая, без кнопок, код переносится. */
export function goalDocsPageHtml(md) {
  const { html, toc } = mdToHtml(md);
  const title = (/^#\s+(.+)$/m.exec(String(md ?? ''))?.[1] ?? 'Свой виджет сбора').replace(/[`*]/g, '');
  const tocHtml = toc.length ? `<nav class="toc no-print"><b>Содержание</b>${toc.map((t) => `<a class="l${t.level}" href="#${esc(t.id)}">${esc(t.text)}</a>`).join('')}</nav>` : '';
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root { --bg:#0e0e10; --card:#18181b; --card2:#1f1f23; --line:#2e2e35; --text:#efeff1; --muted:#9ca3af; --accent:#9146ff; --accent2:#772ce8; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.6 "Segoe UI", system-ui, -apple-system, Arial, sans-serif; }
  a { color: #c4b5fd; } a:hover { color: #ddd6fe; }
  .bar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 22px; background: rgba(24,24,27,.92); border-bottom: 1px solid var(--line); backdrop-filter: blur(6px); }
  .bar .ttl { font-weight: 700; margin-right: auto; }
  .btn { background: var(--accent); color: #fff; border: none; border-radius: 8px; padding: 7px 14px; font: inherit; font-size: 14px; cursor: pointer; text-decoration: none; display: inline-block; }
  .btn:hover { background: var(--accent2); color: #fff; }
  .btn.ghost { background: transparent; border: 1px solid var(--line); color: var(--text); }
  .btn.ghost:hover { border-color: var(--accent); }
  .wrap { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 24px; max-width: 1180px; margin: 0 auto; padding: 22px; }
  .toc { position: sticky; top: 64px; align-self: start; max-height: calc(100vh - 80px); overflow: auto; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px; font-size: 13px; }
  .toc b { display: block; margin-bottom: 6px; }
  .toc a { display: block; color: var(--muted); text-decoration: none; padding: 2px 0; }
  .toc a.l3 { padding-left: 12px; }
  .toc a:hover { color: var(--text); }
  main { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 8px 28px 28px; min-width: 0; }
  h1 { font-size: 26px; margin: 18px 0 8px; } h2 { font-size: 20px; margin: 30px 0 8px; padding-top: 8px; border-top: 1px solid var(--line); }
  h3 { font-size: 16px; margin: 20px 0 6px; } h4 { font-size: 15px; margin: 16px 0 4px; color: var(--muted); }
  p, li { color: #e4e4e7; } li { margin: 3px 0; }
  code { font: 13px/1.5 Consolas, "Cascadia Mono", monospace; background: #26262c; border-radius: 4px; padding: 1px 5px; }
  pre { position: relative; background: #101012; border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; overflow: auto; }
  pre code { background: none; padding: 0; white-space: pre; display: block; }
  pre.ai-prompt { border-color: #6d28d9; background: #151020; }
  pre.ai-prompt::before { content: "🤖 промпт для ИИ"; display: block; font: 600 12px/1 "Segoe UI", sans-serif; color: #c4b5fd; margin-bottom: 8px; }
  pre.ai-prompt code { white-space: pre-wrap; }
  .copy { position: absolute; top: 6px; right: 6px; background: var(--card2); color: var(--text); border: 1px solid var(--line); border-radius: 6px; padding: 3px 9px; font: 12px "Segoe UI", sans-serif; cursor: pointer; opacity: .85; }
  .copy:hover { border-color: var(--accent); opacity: 1; }
  pre.ai-prompt .copy { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
  blockquote { margin: 12px 0; padding: 4px 14px; border-left: 3px solid #a78bfa; background: #1c1826; border-radius: 0 8px 8px 0; }
  .tbl { overflow: auto; } table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 14px; }
  th, td { border: 1px solid var(--line); padding: 6px 9px; text-align: left; vertical-align: top; } th { background: var(--card2); }
  hr { border: none; border-top: 1px solid var(--line); margin: 20px 0; }
  .toast { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%); background: var(--card2); border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px; opacity: 0; transition: opacity .2s; pointer-events: none; }
  .toast.on { opacity: 1; }
  @media (max-width: 860px) { .wrap { grid-template-columns: 1fr; } .toc { position: static; max-height: none; } }
  @media print {
    body { background: #fff; color: #111; font-size: 11pt; }
    .no-print, .copy, .bar, .toc, .toast { display: none !important; }
    .wrap { display: block; padding: 0; max-width: none; }
    main { border: none; padding: 0; background: #fff; }
    p, li, td, th { color: #111; } h4 { color: #444; } a { color: #111; }
    h2 { border-top-color: #ccc; break-after: avoid; } h3 { break-after: avoid; }
    code { background: #f1f1f4; color: #111; }
    pre, pre.ai-prompt { background: #f7f7f9; border-color: #ccc; break-inside: avoid; }
    pre code, pre.ai-prompt code { white-space: pre-wrap; word-break: break-word; color: #111; }
    pre.ai-prompt::before { color: #444; }
    blockquote { background: #f5f3ff; border-left-color: #7c3aed; }
    th { background: #f1f1f4; } th, td { border-color: #ccc; }
  }
</style>
</head>
<body>
<div class="bar no-print">
  <span class="ttl">📖 ${esc(title)}</span>
  <a class="btn" href="/docs/goal-widget/example.html" download>⬇ скачать пример</a>
  <a class="btn ghost" href="/docs/goal-widget.md" download>⬇ скачать инструкцию (.md)</a>
  <button class="btn ghost" id="print" type="button">🖨 сохранить в PDF</button>
</div>
<div class="wrap">
${tocHtml}
<main>
${html}
</main>
</div>
<div class="toast" id="toast"></div>
<script>
  (function () {
    var toast = document.getElementById('toast');
    var tt = null;
    function say(t) { toast.textContent = t; toast.classList.add('on'); clearTimeout(tt); tt = setTimeout(function () { toast.classList.remove('on'); }, 1600); }
    function copyText(text) {
      if (navigator.clipboard && window.isSecureContext !== false) {
        return navigator.clipboard.writeText(text).catch(function () { return fallback(text); });
      }
      return Promise.resolve(fallback(text));
    }
    function fallback(text) {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) { /* пусть выделится */ }
      ta.remove();
    }
    document.querySelectorAll('main pre').forEach(function (pre) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'copy';
      b.textContent = pre.classList.contains('ai-prompt') ? '📋 копировать промпт' : '📋 копировать';
      b.addEventListener('click', function () {
        copyText(pre.querySelector('code').textContent).then(function () { say('Скопировано ✅'); });
      });
      pre.appendChild(b);
    });
    document.getElementById('print').addEventListener('click', function () { window.print(); });
  })();
</script>
</body>
</html>`;
}
