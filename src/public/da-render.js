// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 💰 Алерты донатов: общая чистая логика (одна правда на всех).
 *
 * Кто импортирует:
 *   • сервер (src/bot/donatealerts.js — выбор алерта по сумме, нормализация);
 *   • панель (app.js — вкладки вариации, вероятности, «Вид», шрифты, превью анимации);
 *   • оверлей (overlay.html — стиль текста, тайминги, анимации, озвучка);
 *   • scripts/selftest.js.
 * На верхнем уровне — ни одного обращения к document/window: только чистые функции.
 *
 * Что здесь:
 *   выбор алерта (приоритет точности + вес «редко/средне/часто» + «случайные»
 *   варианты + «не повторять подряд»), таблица вероятностей для панели,
 *   генератор композиций «Вид» (картинка сверху/снизу/слева/справа/фоном),
 *   оценка размера шрифта под коробку, стиль текста (CSS), анимации входа/выхода
 *   (кадры Web Animations), тайминги объектов (задержка/длительность текста),
 *   текст озвучки.
 */

// ---------- перечисления ----------
export const DA_MATCH_OPS = ['any', 'from', 'to', 'range', 'eq', 'random'];
/** Частоты как у DonationAlerts: редко / средне / часто → вес. */
export const DA_WEIGHT_PRESETS = Object.freeze({ rare: 1, mid: 3, often: 6 });
export const DA_WEIGHT_DEFAULT = 3; // «средне»: у всех одинаковый вес = прежний равный рандом
export const DA_LAYOUT_KINDS = ['top', 'bottom', 'left', 'right', 'back'];
export const DA_ANIM_TYPES = ['none', 'fade', 'slide', 'zoom-in', 'zoom-out', 'bounce', 'shake', 'flip'];
export const DA_ANIM_DIRS = ['left', 'right', 'top', 'bottom'];
export const DA_ALIGNS = ['', 'left', 'center', 'right'];
export const DA_TTS_ENGINES = ['browser', 'silero'];
export const DA_TTS_TEMPLATE_DEFAULT = '{username} пишет: {message}';
export const DA_TITLE_TEMPLATE_DEFAULT = '{username} - {amount}!';
/** Тень текста «как было» (CSS оверлея до стилизатора): 0 2px 10px rgba(0,0,0,.85). */
export const DA_SHADOW_DEFAULT = Object.freeze({ x: 0, y: 2, blur: 10, color: 'rgba(0,0,0,.85)' });
/** Озвучка держит алерт не дольше, чем +60 сек к его длительности. */
export const DA_TTS_HOLD_MAX_MS = 60_000;

/** Число или дефолт (пустая строка/null — «не задано», не 0). */
function numOr(v, dflt) {
  if (v === null || v === undefined || v === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}
function clamp(v, min, max, dflt) {
  return Math.max(min, Math.min(max, numOr(v, dflt)));
}

// ---------- выбор алерта ----------

/** Подходит ли сумма под правило.
 *  from: amount ≥ from (пусто → 0); to: amount ≤ to (пусто → ∞);
 *  range: from ≤ amount ≤ to; eq: строго равно; any/random: всегда. Мусорный op → false. */
export function matchAmount(match = {}, amountRub = 0) {
  const amount = Number(amountRub);
  if (!Number.isFinite(amount)) return false;
  const op = String(match?.op || 'any');
  if (op === 'any' || op === 'random') return true;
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

/** Приоритет точности: eq/range (2) > from/to (1) > any (0). «Случайный» — вне лестницы (-1). */
export function alertPriority(alert) {
  const op = String(alert?.match?.op || 'any');
  if (op === 'eq' || op === 'range') return 2;
  if (op === 'from' || op === 'to') return 1;
  if (op === 'random') return -1;
  return 0;
}

/** Вес варианта: 'rare'/'mid'/'often' или число 0.1..100; мусор/нет поля → «средне» (3). */
export function daWeight(v) {
  if (typeof v === 'string' && DA_WEIGHT_PRESETS[v] !== undefined) return DA_WEIGHT_PRESETS[v];
  const n = numOr(v, null);
  if (n === null || !(n > 0)) return DA_WEIGHT_DEFAULT;
  return Math.round(Math.max(0.1, Math.min(100, n)) * 10) / 10;
}

/** Вес → имя пресета ('rare'|'mid'|'often') или 'custom'. */
export function daWeightName(w) {
  const n = daWeight(w);
  for (const [name, val] of Object.entries(DA_WEIGHT_PRESETS)) if (val === n) return name;
  return 'custom';
}

/**
 * Кандидаты на донат: включённые алерты с подходящей суммой из САМОГО точного
 * приоритета (как было) + все включённые «случайные» варианты (они соревнуются
 * с подошедшими по сумме весом своей частоты — как в DonationAlerts).
 * Порядок — как в списке настроек.
 */
export function daCandidates(alerts = [], amountRub = 0) {
  if (!Array.isArray(alerts)) return [];
  if (!Number.isFinite(Number(amountRub))) return [];
  const matched = [];
  const randoms = [];
  for (const a of alerts) {
    if (!a || typeof a !== 'object' || a.enabled === false) continue;
    try {
      if (String(a.match?.op) === 'random') randoms.push(a);
      else if (matchAmount(a.match, amountRub)) matched.push(a);
    } catch { /* кривой алерт не должен ломать выбор остальных */ }
  }
  let best = [];
  if (matched.length) {
    const top = Math.max(...matched.map(alertPriority));
    best = matched.filter((a) => alertPriority(a) === top);
  }
  const set = new Set([...best, ...randoms]);
  return alerts.filter((a) => set.has(a));
}

/** Кандидаты после правила «не повторять подряд» (последний выпавший выбывает, если есть другие). */
function daPool(alerts, amountRub, { lastId = null, noRepeat = false } = {}) {
  const cands = daCandidates(alerts, amountRub);
  if (noRepeat && lastId !== null && lastId !== undefined && cands.length > 1) {
    const rest = cands.filter((a) => String(a.id) !== String(lastId));
    if (rest.length) return rest;
  }
  return cands;
}

/** Взвешенный выбор: r∈[0,1) → элемент по накопленным весам (rand инжектится для тестов). */
export function daWeightedPick(items = [], weightOf = (x) => daWeight(x?.weight), rand = Math.random) {
  if (!Array.isArray(items) || !items.length) return null;
  if (items.length === 1) return items[0];
  const ws = items.map((x) => Math.max(0, Number(weightOf(x)) || 0));
  const total = ws.reduce((s, w) => s + w, 0);
  let r = Number(typeof rand === 'function' ? rand() : Math.random());
  if (!Number.isFinite(r)) r = 0;
  r = Math.max(0, Math.min(0.999999, r));
  if (!(total > 0)) return items[Math.floor(r * items.length)];
  const target = r * total;
  let acc = 0;
  for (let i = 0; i < items.length; i++) {
    acc += ws[i];
    if (target < acc) return items[i];
  }
  return items[items.length - 1];
}

/** Выбор алерта под донат. Ничего не подошло → null. Один кандидат — он и есть (как раньше). */
export function pickAlert(alerts = [], amountRub = 0, rand = Math.random, opts = {}) {
  const pool = daPool(alerts, amountRub, opts);
  if (!pool.length) return null;
  if (pool.length === 1) return pool[0];
  return daWeightedPick(pool, (a) => daWeight(a?.weight), rand);
}

/** Таблица вероятностей для панели: [{ id, name, p }] (p — доля 0..1, сумма = 1). */
export function daProbabilities(alerts = [], amountRub = 0, opts = {}) {
  const pool = daPool(alerts, amountRub, opts);
  if (!pool.length) return [];
  const ws = pool.map((a) => daWeight(a?.weight));
  const total = ws.reduce((s, w) => s + w, 0) || 1;
  return pool.map((a, i) => ({ id: a.id, name: String(a.name || 'Алерт'), p: ws[i] / total }));
}

/** «при 500 ₽: A 30% · B 50% · C 20%» (проценты округлены, сумма может дать 99/101). */
export function daProbText(rows = [], amountRub = 0) {
  const sum = fmtAmount(amountRub);
  if (!rows.length) return `при ${sum} ₽: тишина — ни один включённый алерт не подходит`;
  return `при ${sum} ₽: ${rows.map((r) => `${r.name} ${Math.round(r.p * 100)}%`).join(' · ')}`;
}

function fmtAmount(v) {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0';
}

// ---------- токены ----------

/** Переменные шаблонов: {user} и {username} — одно и то же (ник), {amount}, {message}. */
export function daVars({ user = '', amount = '', message = '' } = {}) {
  const u = String(user ?? '');
  return { user: u, username: u, amount: String(amount ?? ''), message: String(message ?? '') };
}

/** Подстановка токенов {имя}; неизвестные убираются. */
export function daFill(template = '', vars = {}) {
  return String(template ?? '')
    .replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

/** Обрезка сообщения доната до maxLen символов (0 — без лимита), с «…». */
export function daClipMessage(msg = '', maxLen = 0) {
  const chars = Array.from(String(msg ?? ''));
  const n = Math.round(Number(maxLen) || 0);
  if (n <= 0 || chars.length <= n) return chars.join('');
  return `${chars.slice(0, Math.max(1, n - 1)).join('')}…`;
}

// ---------- озвучка ----------

/** Нормализация блока озвучки алерта; нет поля (старые алерты) → выключено. */
export function daNormalizeTts(raw) {
  const t = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  return {
    enabled: t.enabled === true,
    engine: DA_TTS_ENGINES.includes(String(t.engine)) ? String(t.engine) : 'browser',
    template: String(t.template ?? DA_TTS_TEMPLATE_DEFAULT).replace(/[\r\n]+/g, ' ').slice(0, 200) || DA_TTS_TEMPLATE_DEFAULT,
    voice: String(t.voice ?? '').slice(0, 120),
    rate: Math.round(clamp(t.rate, 0.5, 2, 1) * 10) / 10,
    volume: Math.round(clamp(t.volume, 0, 100, 100)),
  };
}

/** Текст озвучки: шаблон с токенами; шаблон про {message}, а сообщения нет → '' (молчим). */
export function daTtsText(template, vars = {}, maxLen = 300) {
  const tpl = String(template || DA_TTS_TEMPLATE_DEFAULT);
  if (/\{message\}/.test(tpl) && !String(vars.message ?? '').trim()) return '';
  const text = daFill(tpl, vars).replace(/\s+/g, ' ').trim();
  return Array.from(text).slice(0, Math.max(1, maxLen)).join('');
}

/** Когда снимать алерт с озвучкой: не раньше длительности, не раньше конца речи
 *  (+0.4 сек хвост) и не позже длительности + 60 сек. ttsEndMs=null — речи нет/не ждём. */
export function daAlertHoldMs(durationMs, ttsEndMs = null) {
  const d = Math.max(0, Number(durationMs) || 0);
  if (ttsEndMs === null || ttsEndMs === undefined || !Number.isFinite(Number(ttsEndMs))) return d;
  return Math.min(d + DA_TTS_HOLD_MAX_MS, Math.max(d, Number(ttsEndMs) + 400));
}

// ---------- тайминги ----------

/**
 * Когда объект показывается/прячется (мс от старта алерта). Тексты — после
 * «задержки текста» и до «длительности текста» (0 — до конца алерта);
 * картинка/видео/подложка/звук — весь алерт. hideMs=null — «до конца алерта»
 * (конец может отодвинуть озвучка).
 */
export function daObjTimeline(o, alert = {}) {
  const total = Math.max(0, Number(alert.durationSec) || 0) * 1000;
  if (o?.type !== 'text') return { showMs: 0, hideMs: null };
  const delay = Math.max(0, Number(alert.textDelaySec) || 0) * 1000;
  const showMs = total > 0 ? Math.min(delay, total) : delay;
  const durMs = Math.max(0, Number(alert.textDurationSec) || 0) * 1000;
  if (!durMs) return { showMs, hideMs: null };
  const hideMs = showMs + durMs;
  return { showMs, hideMs: total > 0 && hideMs >= total ? null : hideMs };
}

// ---------- анимации ----------

/** Нормализация одной анимации { type, dir, dur, delay }; нет/мусор → none. */
export function daAnimSpec(raw) {
  const a = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  return {
    type: DA_ANIM_TYPES.includes(String(a.type)) ? String(a.type) : 'none',
    dir: DA_ANIM_DIRS.includes(String(a.dir)) ? String(a.dir) : 'left',
    dur: Math.round(clamp(a.dur, 0.1, 5, 0.6) * 10) / 10,
    delay: Math.round(clamp(a.delay, 0, 30, 0) * 10) / 10,
  };
}

/** Пара входа/выхода объекта. */
export function daNormalizeAnim(raw) {
  const a = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  return { in: daAnimSpec(a.in), out: daAnimSpec(a.out) };
}

/**
 * Кадры Web Animations для входа (phase 'in') или выхода ('out' — те же кадры
 * задом наперёд). base — { rotate, opacity } объекта: кадры сохраняют его
 * поворот и прозрачность (анимация не «перетирает» свойства объекта).
 * none → [] (анимации нет).
 */
export function daAnimFrames(spec, phase = 'in', base = {}) {
  const s = daAnimSpec(spec);
  if (s.type === 'none') return [];
  const rot = Number(base.rotate) || 0;
  const op = Math.max(0, Math.min(1, numOr(base.opacity, 100) / 100));
  const R = rot ? ` rotate(${rot}deg)` : '';
  const tf = (t) => `${t}${R}`.trim() || 'none';
  const slideFrom = { left: 'translateX(-120%)', right: 'translateX(120%)', top: 'translateY(-120%)', bottom: 'translateY(120%)' }[s.dir];
  let frames;
  switch (s.type) {
    case 'fade':
      frames = [{ opacity: 0, transform: tf('') }, { opacity: op, transform: tf('') }];
      break;
    case 'slide':
      frames = [{ opacity: 0, transform: tf(slideFrom) }, { opacity: op, transform: tf('translate(0, 0)') }];
      break;
    case 'zoom-in':
      frames = [{ opacity: 0, transform: tf('scale(0.3)') }, { opacity: op, transform: tf('scale(1)') }];
      break;
    case 'zoom-out':
      frames = [{ opacity: 0, transform: tf('scale(1.7)') }, { opacity: op, transform: tf('scale(1)') }];
      break;
    case 'bounce':
      frames = [
        { offset: 0, opacity: 0, transform: tf('translateY(-60%) scale(0.9)') },
        { offset: 0.5, opacity: op, transform: tf('translateY(0) scale(1)') },
        { offset: 0.7, opacity: op, transform: tf('translateY(-18%) scale(1)') },
        { offset: 0.85, opacity: op, transform: tf('translateY(0) scale(1)') },
        { offset: 0.93, opacity: op, transform: tf('translateY(-6%) scale(1)') },
        { offset: 1, opacity: op, transform: tf('translateY(0) scale(1)') },
      ];
      break;
    case 'shake':
      frames = [
        { offset: 0, opacity: 0, transform: tf('translateX(0)') },
        { offset: 0.15, opacity: op, transform: tf('translateX(-6%)') },
        { offset: 0.3, opacity: op, transform: tf('translateX(6%)') },
        { offset: 0.45, opacity: op, transform: tf('translateX(-5%)') },
        { offset: 0.6, opacity: op, transform: tf('translateX(5%)') },
        { offset: 0.75, opacity: op, transform: tf('translateX(-3%)') },
        { offset: 0.9, opacity: op, transform: tf('translateX(3%)') },
        { offset: 1, opacity: op, transform: tf('translateX(0)') },
      ];
      break;
    case 'flip':
      frames = [
        { opacity: 0, transform: tf('perspective(800px) rotateY(90deg)') },
        { opacity: op, transform: tf('perspective(800px) rotateY(0deg)') },
      ];
      break;
    default:
      return [];
  }
  if (phase !== 'out') return frames;
  return frames.slice().reverse().map((f) => (f.offset === undefined ? { ...f } : { ...f, offset: Math.round((1 - f.offset) * 1000) / 1000 }));
}

/** Параметры el.animate(): вход — fill backwards (до старта скрыт), выход — forwards (после — скрыт). */
export function daAnimTiming(spec, phase = 'in') {
  const s = daAnimSpec(spec);
  return {
    duration: Math.round(s.dur * 1000),
    delay: phase === 'out' ? 0 : Math.round(s.delay * 1000),
    easing: s.type === 'bounce' || s.type === 'shake' ? 'linear' : (phase === 'out' ? 'ease-in' : 'ease-out'),
    fill: phase === 'out' ? 'forwards' : 'backwards',
  };
}

/** Момент старта выхода (мс от старта алерта): выход кончается к hideMs; delay выхода — «уйти раньше». */
export function daExitStartMs(spec, hideMs, showMs = 0) {
  const s = daAnimSpec(spec);
  if (s.type === 'none') return Math.max(showMs, Number(hideMs) || 0);
  return Math.max(showMs, (Number(hideMs) || 0) - s.dur * 1000 - s.delay * 1000);
}

// ---------- стиль текста ----------

/** Цвет: hex/rgb(a)/имя или ''. */
export function daColor(v) {
  const s = String(v ?? '').trim().slice(0, 40);
  return /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*)?\)|[a-z]+)$/i.test(s) ? s : '';
}

/** '#rrggbb' + прозрачность 0..100 → 'rgba(r,g,b,a)'. */
export function daRgba(hex, alphaPct = 100) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return '';
  const n = parseInt(m[1], 16);
  const a = Math.round(Math.max(0, Math.min(100, Number(alphaPct) || 0))) / 100;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** 'rgba(r,g,b,a)' / '#rrggbb' → { hex, alpha 0..100 } (для полей «цвет + прозрачность»). */
export function daParseColor(v, dfltHex = '#000000') {
  const s = String(v ?? '').trim();
  const h = /^#([0-9a-f]{6})$/i.exec(s);
  if (h) return { hex: `#${h[1].toLowerCase()}`, alpha: 100 };
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(s);
  if (m) {
    const c = (x) => Math.max(0, Math.min(255, Math.round(Number(x)))).toString(16).padStart(2, '0');
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(m[4])));
    return { hex: `#${c(m[1])}${c(m[2])}${c(m[3])}`, alpha: Math.round(a * 100) };
  }
  return { hex: dfltHex, alpha: s ? 100 : 0 };
}

/**
 * CSS текстового объекта. k — масштаб сцены. Возвращает два набора свойств
 * (camelCase, ключи как у element.style): box — коробке (фон сообщения,
 * выравнивание), text — строке текста (шрифт, цвет/градиент, обводка, тень,
 * свечение). Нет полей (старые алерты) → ровно прежний вид: жирный 700,
 * тень 0 2px 10px, выравнивание не трогаем.
 */
export function daTextCss(o = {}, k = 1) {
  const box = {};
  const text = {};
  const bg = daColor(o.bg);
  if (bg) box.backgroundColor = bg;
  const align = DA_ALIGNS.includes(String(o.align ?? '')) ? String(o.align ?? '') : '';
  if (align) {
    text.textAlign = align;
    box.justifyContent = align === 'left' ? 'flex-start' : (align === 'right' ? 'flex-end' : 'center');
  }
  text.fontWeight = String(Math.round(clamp(o.fontWeight, 100, 900, 700) / 100) * 100);
  if (o.italic === true) text.fontStyle = 'italic';
  const ls = numOr(o.letterSpacing, 0);
  if (ls) text.letterSpacing = `${Math.round(ls * k * 100) / 100}px`;
  const lh = numOr(o.lineHeight, 0);
  if (lh > 0) text.lineHeight = String(Math.max(0.6, Math.min(3, lh)));
  if (o.wrap === false) {
    text.whiteSpace = 'nowrap';
    text.overflow = 'hidden';
    text.textOverflow = 'ellipsis';
  }
  const c1 = daColor(o.color) || '#ffffff';
  const c2 = daColor(o.color2);
  const gradient = o.gradient === true && Boolean(c2);
  if (gradient) {
    const ang = Math.round(numOr(o.gradientAngle, 90));
    text.backgroundImage = `linear-gradient(${ang}deg, ${c1}, ${c2})`;
    text.webkitBackgroundClip = 'text';
    text.backgroundClip = 'text';
    text.color = 'transparent';
    text.webkitTextFillColor = 'transparent';
  } else {
    text.color = c1;
  }
  const sw = Math.max(0, Math.min(20, numOr(o.strokeWidth, 0)));
  if (sw > 0) {
    text.webkitTextStroke = `${Math.round(sw * k * 100) / 100}px ${daColor(o.strokeColor) || '#000000'}`;
    text.paintOrder = 'stroke fill';
  }
  const shadows = [];
  const sOn = o.shadow !== false;
  if (sOn) {
    const sx = numOr(o.shadowX, DA_SHADOW_DEFAULT.x);
    const sy = numOr(o.shadowY, DA_SHADOW_DEFAULT.y);
    const sb = Math.max(0, numOr(o.shadowBlur, DA_SHADOW_DEFAULT.blur));
    const scol = daColor(o.shadowColor) || DA_SHADOW_DEFAULT.color;
    shadows.push([sx * k, sy * k, sb * k, scol]);
  }
  const glow = Math.max(0, Math.min(60, numOr(o.glow, 0)));
  if (glow > 0) {
    const gcol = daColor(o.glowColor) || c1;
    shadows.push([0, 0, glow * k, gcol], [0, 0, glow * 2 * k, gcol]);
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  if (gradient) {
    // у прозрачной заливки text-shadow просвечивает сквозь буквы — тень фильтром
    if (shadows.length) text.filter = shadows.map(([x, y, b, c]) => `drop-shadow(${r2(x)}px ${r2(y)}px ${r2(b / 2)}px ${c})`).join(' ');
  } else {
    text.textShadow = shadows.length ? shadows.map(([x, y, b, c]) => `${r2(x)}px ${r2(y)}px ${r2(b)}px ${c}`).join(', ') : 'none';
  }
  return { box, text };
}

// ---------- подгон шрифта под коробку ----------

/**
 * Оценка размера шрифта, при котором текст влезает в коробку w×h (без DOM:
 * средняя ширина символа charW·size, высота строки lineHeight·size). Старт —
 * заданный размер, шаг вниз до minSize. В браузере результат доводится
 * измерением (scrollHeight), здесь — стартовая догадка и правило selftest.
 */
export function daFitFontSize({ text = '', fontSize = 48, minSize = 12, w = 300, h = 100, lineHeight = 1.2, charW = 0.56, wrap = true } = {}) {
  const max = Math.max(1, Math.round(Number(fontSize) || 48));
  const min = Math.max(1, Math.min(max, Math.round(Number(minSize) || 12)));
  const W = Math.max(1, Number(w) || 1);
  const H = Math.max(1, Number(h) || 1);
  const lh = Number(lineHeight) > 0 ? Number(lineHeight) : 1.2;
  const paras = String(text ?? '').split('\n').map((p) => Array.from(p).length);
  const fits = (s) => {
    const cw = s * charW;
    if (!wrap) return Math.max(0, ...paras) * cw <= W && paras.length * s * lh <= H;
    const perLine = Math.max(1, Math.floor(W / cw));
    const lines = paras.reduce((n, len) => n + Math.max(1, Math.ceil(len / perLine)), 0);
    return lines * s * lh <= H;
  };
  for (let s = max; s > min; s--) if (fits(s)) return s;
  return min;
}

// ---------- композиции «Вид» ----------

/** Роли объектов сцены для «Вида»: медиа (картинка/видео), заголовок, сообщение, подложка (индексы или -1). */
export function daComposeRoles(objects = []) {
  const list = Array.isArray(objects) ? objects : [];
  const idx = (pred) => list.findIndex((o) => o && pred(o));
  const media = idx((o) => (o.type === 'image' || o.type === 'video') && o.visible !== false);
  const backdrop = idx((o) => o.type === 'backdrop' && o.visible !== false);
  let title = idx((o) => o.type === 'text' && o.role === 'title');
  let message = idx((o) => o.type === 'text' && o.role === 'message');
  if (message < 0) message = list.findIndex((o, i) => o?.type === 'text' && i !== title && o.role !== 'title' && /\{message\}/.test(String(o.text ?? '')));
  if (title < 0) title = list.findIndex((o, i) => o?.type === 'text' && i !== message && o.role !== 'message');
  return { media, title, message, backdrop };
}

/** Рамка композиции: подложка → сохранённая рамка → контур объектов-ролей → центр 1100×600. */
export function daComposeBox(objects = [], saved = null) {
  const list = Array.isArray(objects) ? objects : [];
  const r = daComposeRoles(list);
  const rect = (o) => ({ x: Math.round(Number(o.x) || 0), y: Math.round(Number(o.y) || 0), w: Math.max(20, Math.round(Number(o.w) || 0)), h: Math.max(20, Math.round(Number(o.h) || 0)) });
  if (r.backdrop >= 0) return rect(list[r.backdrop]);
  if (saved && Number(saved.w) >= 100 && Number(saved.h) >= 100) return rect(saved);
  const ids = [r.media, r.title, r.message].filter((i) => i >= 0);
  if (ids.length) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of ids) {
      const o = rect(list[i]);
      x0 = Math.min(x0, o.x); y0 = Math.min(y0, o.y);
      x1 = Math.max(x1, o.x + o.w); y1 = Math.max(y1, o.y + o.h);
    }
    if (x1 - x0 >= 300 && y1 - y0 >= 200) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  return { x: 410, y: 240, w: 1100, h: 600 };
}

/** Прямоугольник с пропорцией aspect (w/h), вписанный в регион по центру. */
function fitAspect(reg, aspect) {
  const a = aspect > 0 ? aspect : 4 / 3;
  let w = reg.w;
  let h = w / a;
  if (h > reg.h) { h = reg.h; w = h * a; }
  return { x: Math.round(reg.x + (reg.w - w) / 2), y: Math.round(reg.y + (reg.h - h) / 2), w: Math.round(w), h: Math.round(h) };
}
const R = (x, y, w, h) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });

/** Регионы композиции внутри рамки: { media, title, message } (media=null, если медиа нет). */
export function daComposeRegions(kind, box, hasMedia = true) {
  const B = R(box.x, box.y, box.w, box.h);
  const p = Math.round(Math.min(B.w, B.h) * 0.04);
  const i = R(B.x + p, B.y + p, B.w - 2 * p, B.h - 2 * p);
  if (!hasMedia) {
    return { media: null, title: R(i.x, i.y + i.h * 0.15, i.w, i.h * 0.35), message: R(i.x, i.y + i.h * 0.52, i.w, i.h * 0.33) };
  }
  switch (DA_LAYOUT_KINDS.includes(kind) ? kind : 'top') {
    case 'bottom':
      return { title: R(i.x, i.y, i.w, i.h * 0.18), message: R(i.x, i.y + i.h * 0.18, i.w, i.h * 0.2), media: R(i.x, i.y + i.h * 0.4, i.w, i.h * 0.6) };
    case 'left':
      return { media: R(i.x, i.y, i.w * 0.42, i.h), title: R(i.x + i.w * 0.45, i.y + i.h * 0.18, i.w * 0.55, i.h * 0.3), message: R(i.x + i.w * 0.45, i.y + i.h * 0.5, i.w * 0.55, i.h * 0.32) };
    case 'right':
      return { media: R(i.x + i.w * 0.58, i.y, i.w * 0.42, i.h), title: R(i.x, i.y + i.h * 0.18, i.w * 0.55, i.h * 0.3), message: R(i.x, i.y + i.h * 0.5, i.w * 0.55, i.h * 0.32) };
    case 'back':
      return { media: B, title: R(i.x, i.y + i.h * 0.28, i.w, i.h * 0.22), message: R(i.x, i.y + i.h * 0.52, i.w, i.h * 0.24) };
    default: // top: картинка сверху, текст снизу
      return { media: R(i.x, i.y, i.w, i.h * 0.6), title: R(i.x, i.y + i.h * 0.62, i.w, i.h * 0.18), message: R(i.x, i.y + i.h * 0.8, i.w, i.h * 0.2) };
  }
}

/**
 * «Вид»: раскладывает роли (медиа + заголовок + сообщение + подложка) по
 * композиции kind в рамке box (по умолчанию — daComposeBox). Нет заголовка/
 * сообщения — создаются; медиа не создаётся (пустая картинка светилась бы на
 * стриме) — без медиа текст занимает всю рамку. Прочие объекты (звук, вторые
 * картинки, лишние тексты) не трогаются. Возвращает НОВЫЙ массив (копии) и
 * moved — сдвинулся ли хоть один уже существовавший объект (панель спросит).
 */
export function daComposeLayout(kind, objects = [], { box = null, savedBox = null, now = Date.now() } = {}) {
  const list = (Array.isArray(objects) ? objects : []).map((o) => ({ ...o }));
  const B = box ? R(box.x, box.y, box.w, box.h) : daComposeBox(list, savedBox);
  const roles = daComposeRoles(list);
  const created = [];
  const base = { opacity: 100, rotate: 0, radius: 0, borderColor: '', borderWidth: 0, visible: true, fontFamily: '' };
  if (roles.title < 0) {
    list.push({ ...base, id: `text-${now}-t`, type: 'text', role: 'title', x: 0, y: 0, w: 100, h: 100, z: 4, text: DA_TITLE_TEMPLATE_DEFAULT, color: '#ffd9a0', fontSize: 56 });
    roles.title = list.length - 1;
    created.push(roles.title);
  }
  if (roles.message < 0) {
    list.push({ ...base, id: `text-${now}-m`, type: 'text', role: 'message', x: 0, y: 0, w: 100, h: 100, z: 3, opacity: 90, text: '{message}', color: '#fff5eb', fontSize: 30 });
    roles.message = list.length - 1;
    created.push(roles.message);
  }
  const before = list.map((o) => `${o.x}|${o.y}|${o.w}|${o.h}`);
  const hasMedia = roles.media >= 0;
  const reg = daComposeRegions(kind, B, hasMedia);
  const put = (i, r) => { Object.assign(list[i], { x: r.x, y: r.y, w: r.w, h: r.h }); };
  if (hasMedia) {
    const m = list[roles.media];
    const aspect = (Number(m.w) || 4) / (Number(m.h) || 3);
    put(roles.media, kind === 'back' ? reg.media : fitAspect(reg.media, aspect));
    m.z = 2;
  }
  for (const [role, i] of [['title', roles.title], ['message', roles.message]]) {
    const o = list[i];
    o.role = role;
    put(i, reg[role]);
    o.align = 'center';
    const maxFs = Math.max(12, Math.floor(reg[role].h * 0.7));
    if (!(Number(o.fontSize) > 0) || Number(o.fontSize) > maxFs) o.fontSize = maxFs;
  }
  list[roles.title].z = 4;
  list[roles.message].z = 3;
  if (roles.backdrop >= 0) {
    put(roles.backdrop, B);
    list[roles.backdrop].z = 1;
  }
  const moved = before.some((sig, i) => !created.includes(i) && sig !== `${list[i].x}|${list[i].y}|${list[i].w}|${list[i].h}`);
  return { objects: list, moved, box: B, roles };
}
