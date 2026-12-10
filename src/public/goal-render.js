// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🎯 Сборы (цели донатов): общий рендер виджета цели.
 *
 * Один ES-модуль на всех — без второй правды:
 *   • страница /goal (goal.html: отдельный OBS-источник и рамка общего оверлея);
 *   • панель (сцена EditorEngine редактора дизайна + мини-превью пресетов);
 *   • сервер (src/bot/goals.js — нормализация дизайна) и selftest.
 * На верхнем уровне — ни одного обращения к document/window: всё, что трогает
 * DOM, живёт внутри функций и зовётся только в браузере.
 *
 * Дизайн = сцена объектов (как у таймера донатона/слова дня): зона виджета w×h,
 * объекты {id,type,x,y,w,h,opacity,z,visible,rotate,…} в координатах зоны.
 * Типы: indicator (полоса/вертикальная/круг/заливка картинкой — вид и стиль
 * в свойствах), title / progress / time / bounds (тексты со своими шрифтами),
 * backdrop (подложка), image (картинка-декор). Тексты и индикатор — по одному
 * на виджет (скрываются галкой «видимый»), подложек и картинок — сколько угодно.
 */

// ---------- перечисления ----------
export const GOAL_OBJ_TYPES = ['indicator', 'title', 'progress', 'time', 'bounds', 'backdrop', 'image'];
export const GOAL_SINGLE_TYPES = ['indicator', 'title', 'progress', 'time', 'bounds'];
export const GOAL_TEXT_TYPES = ['title', 'progress', 'time', 'bounds'];
export const GOAL_KINDS = ['bar', 'vbar', 'circle', 'image'];
export const GOAL_PROGRESS_FORMATS = ['amount', 'percent', 'amountPercent', 'full'];
export const GOAL_FILL_MODES = ['solid', 'gradient'];
export const GOAL_IMAGE_DIRS = ['up', 'down', 'right', 'left', 'circle'];
export const GOAL_ALIGNS = ['left', 'center', 'right'];
export const GOAL_MILESTONES_MAX = 20;
export const GOAL_OBJECTS_MAX = 30;
const IMAGE_EXT = ['png', 'apng', 'webp', 'gif', 'jpg', 'jpeg', 'svg'];

// ---------- мелкие валидаторы ----------
const clampNum = (v, min, max, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : dflt;
};
const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
const color = (v, dflt) => (/^#[0-9a-f]{6}$/i.test(String(v ?? '').trim()) ? String(v).trim().toLowerCase() : dflt);
const bool = (v, dflt) => (v === undefined ? dflt : v === true);

/** Имя шрифта уходит в style-атрибут: срезаем всё, что может закрыть атрибут/правило. */
export function goalFontFamily(v) {
  return String(v ?? '').replace(/["<>;{}\\]/g, '').trim().slice(0, 80);
}

/** Имя файла картинки: только базовое имя из overlay-media/ и только картинка. */
export function goalImageName(v) {
  const s = String(v ?? '').replace(/[\\/]/g, '').trim().slice(0, 120);
  if (!s || s.startsWith('.')) return '';
  const ext = s.split('.').pop().toLowerCase();
  return IMAGE_EXT.includes(ext) ? s : '';
}

// ---------- дефолты ----------
const TEXT_DEFAULT = Object.freeze({ fontFamily: '', fontSize: 20, color: '#ffffff', fontWeight: 700, stroke: 0, strokeColor: '#000000', shadow: true, align: 'center' });
const TYPE_DEFAULTS = Object.freeze({
  indicator: { kind: 'bar', radius: 18, borderWidth: 2, borderColor: '#ffffff', trackColor: '#241e2e', fillMode: 'gradient', fillColor: '#8b5cf6', fillColor2: '#ec4899', fillAngle: 90, thickness: 16, imageFull: '', imageEmpty: '', imageDir: 'up', ticks: true },
  title: { ...TEXT_DEFAULT, fontSize: 26 },
  progress: { ...TEXT_DEFAULT, format: 'full' },
  time: { ...TEXT_DEFAULT, fontSize: 16, color: '#d4d4d8', fontWeight: 600 },
  bounds: { ...TEXT_DEFAULT, fontSize: 14, fontWeight: 600, orient: 'h' },
  backdrop: { color: '#0e0b16', radius: 16, borderWidth: 0, borderColor: '#ffffff', image: '' },
  image: { image: '', radius: 0 },
});

/** Стартовая раскладка 600×140: заголовок, полоса с прогрессом внутри, время снизу. */
export function goalDefaultObjects() {
  return [
    { id: 'backdrop-0', type: 'backdrop', x: 0, y: 0, w: 600, h: 140, opacity: 70, z: 1, visible: false },
    { id: 'indicator-0', type: 'indicator', x: 20, y: 46, w: 560, h: 38, z: 2 },
    { id: 'bounds-0', type: 'bounds', x: 20, y: 86, w: 560, h: 20, z: 3, visible: false },
    { id: 'title-0', type: 'title', x: 20, y: 6, w: 560, h: 36, z: 4 },
    { id: 'progress-0', type: 'progress', x: 20, y: 46, w: 560, h: 38, z: 5 },
    { id: 'time-0', type: 'time', x: 20, y: 108, w: 560, h: 26, z: 6 },
  ];
}

/** Объект → нормальная форма (общие поля + поля своего типа; мусор → дефолты типа). */
export function normalizeGoalObject(raw, i = 0) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const type = pick(o.type, GOAL_OBJ_TYPES, 'image');
  const D = TYPE_DEFAULTS[type];
  const base = {
    id: String(o.id || `${type}-${i}`).replace(/[^\w-]/g, '').slice(0, 40) || `${type}-${i}`,
    type,
    x: clampNum(o.x, -500, 2500, 0),
    y: clampNum(o.y, -500, 2500, 0),
    w: clampNum(o.w, 8, 2500, 200),
    h: clampNum(o.h, 8, 2500, 40),
    opacity: clampNum(o.opacity, 0, 100, 100),
    z: clampNum(o.z, 0, 30, 1),
    visible: o.visible !== false,
    rotate: clampNum(o.rotate, -15, 15, 0),
  };
  if (GOAL_TEXT_TYPES.includes(type)) {
    Object.assign(base, {
      fontFamily: o.fontFamily === undefined ? D.fontFamily : goalFontFamily(o.fontFamily),
      fontSize: clampNum(o.fontSize, 8, 160, D.fontSize),
      color: color(o.color, D.color),
      fontWeight: Math.round(clampNum(o.fontWeight, 100, 900, D.fontWeight) / 100) * 100,
      stroke: clampNum(o.stroke, 0, 10, D.stroke),
      strokeColor: color(o.strokeColor, D.strokeColor),
      shadow: bool(o.shadow, D.shadow),
      align: pick(o.align, GOAL_ALIGNS, D.align),
    });
    if (type === 'progress') base.format = pick(o.format, GOAL_PROGRESS_FORMATS, D.format);
    if (type === 'bounds') base.orient = pick(o.orient, ['h', 'v'], D.orient);
  } else if (type === 'indicator') {
    Object.assign(base, {
      kind: pick(o.kind, GOAL_KINDS, D.kind),
      radius: clampNum(o.radius, 0, 500, D.radius),
      borderWidth: clampNum(o.borderWidth, 0, 20, D.borderWidth),
      borderColor: color(o.borderColor, D.borderColor),
      trackColor: color(o.trackColor, D.trackColor),
      fillMode: pick(o.fillMode, GOAL_FILL_MODES, D.fillMode),
      fillColor: color(o.fillColor, D.fillColor),
      fillColor2: color(o.fillColor2, D.fillColor2),
      fillAngle: clampNum(o.fillAngle, 0, 360, D.fillAngle),
      thickness: clampNum(o.thickness, 2, 200, D.thickness),
      imageFull: goalImageName(o.imageFull),
      imageEmpty: goalImageName(o.imageEmpty),
      imageDir: pick(o.imageDir, GOAL_IMAGE_DIRS, D.imageDir),
      ticks: bool(o.ticks, D.ticks),
    });
  } else if (type === 'backdrop') {
    Object.assign(base, {
      color: color(o.color, D.color),
      radius: clampNum(o.radius, 0, 500, D.radius),
      borderWidth: clampNum(o.borderWidth, 0, 20, D.borderWidth),
      borderColor: color(o.borderColor, D.borderColor),
      image: goalImageName(o.image),
    });
  } else {
    Object.assign(base, { image: goalImageName(o.image), radius: clampNum(o.radius, 0, 500, D.radius) });
  }
  return base;
}

/** Вехи: сумма > 0, подпись ≤ 40, по возрастанию, без повторов сумм, потолок 20. */
export function normalizeGoalMilestones(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((m) => ({ amount: Math.round((Number(m?.amount) || 0) * 100) / 100, label: String(m?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) }))
    .filter((m) => m.amount > 0 && m.amount <= 1e9 && !seen.has(m.amount) && seen.add(m.amount))
    .sort((a, b) => a.amount - b.amount)
    .slice(0, GOAL_MILESTONES_MAX);
}

/**
 * Любой мусор → полный валидный дизайн. Пустой/нет объектов — стартовая раскладка.
 * Одиночные объекты (индикатор и тексты) — ровно по одному: дубли отброшены,
 * пропавший возвращается из дефолтов скрытым (не удаляются — только прячутся).
 */
export function normalizeGoalDesign(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const src = Array.isArray(d.objects) && d.objects.length ? d.objects : goalDefaultObjects();
  const seenSingle = new Set();
  const seenId = new Set();
  const objects = [];
  for (const [i, r] of src.entries()) {
    if (!r || !GOAL_OBJ_TYPES.includes(r.type)) continue;
    if (GOAL_SINGLE_TYPES.includes(r.type)) {
      if (seenSingle.has(r.type)) continue;
      seenSingle.add(r.type);
    }
    const o = normalizeGoalObject(r, i);
    while (seenId.has(o.id)) o.id = `${o.type}-${i}-${seenId.size}`;
    seenId.add(o.id);
    objects.push(o);
    if (objects.length >= GOAL_OBJECTS_MAX) break;
  }
  for (const def of goalDefaultObjects()) {
    if (!GOAL_SINGLE_TYPES.includes(def.type) || seenSingle.has(def.type)) continue;
    const o = normalizeGoalObject({ ...def, visible: false }, objects.length);
    while (seenId.has(o.id)) o.id = `${o.id}-x`;
    seenId.add(o.id);
    objects.push(o);
  }
  return {
    v: 2,
    w: clampNum(d.w, 120, 1920, 600),
    h: clampNum(d.h, 60, 1080, 140),
    objects,
    milestones: normalizeGoalMilestones(d.milestones),
    celebrate: bool(d.celebrate, true),
  };
}

// ---------- чистая арифметика и тексты ----------

/** Доля заполнения 0..1 (перебор цели дальше края не рисуется). */
export function goalFraction(collected, target) {
  const t = Number(target);
  const c = Number(collected);
  if (!(t > 0) || !Number.isFinite(c) || c <= 0) return 0;
  return Math.min(1, c / t);
}

/** Процент для текста: целый вниз, перебор честно > 100 (собрали 120% — так и пишем). */
export function goalPercent(collected, target) {
  const t = Number(target);
  const c = Number(collected);
  if (!(t > 0) || !Number.isFinite(c) || c <= 0) return 0;
  return Math.floor((c * 100) / t + 1e-9);
}

/** Рубли «5 000» / «99,50»: группы через неразрывный пробел, копейки — только если есть. */
export function fmtRub(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  const abs = Math.abs(v);
  const int = Math.floor(abs);
  const kop = Math.round((abs - int) * 100);
  const s = String(int).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${v < 0 ? '−' : ''}${s}${kop ? `,${String(kop).padStart(2, '0')}` : ''}`;
}

/** Текст прогресса: amount «5 000 / 10 000 ₽», percent «50%»,
 *  amountPercent «5 000 ₽ (50%)», full «5 000 / 10 000 ₽ (50%)». */
export function formatGoalProgress(format, collected, target) {
  const p = goalPercent(collected, target);
  const c = fmtRub(collected);
  const t = fmtRub(target);
  switch (format) {
    case 'amount': return `${c} / ${t} ₽`;
    case 'percent': return `${p}%`;
    case 'amountPercent': return `${c} ₽ (${p}%)`;
    default: return `${c} / ${t} ₽ (${p}%)`;
  }
}

/** Остаток времени: «осталось 2 д 3 ч», «осталось 3 ч 15 мин», «осталось 12 мин». */
export function formatTimeLeft(ms) {
  if (!(Number(ms) > 0)) return 'время вышло';
  const min = Math.floor(Number(ms) / 60_000);
  if (min < 1) return 'осталось < 1 мин';
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d) return `осталось ${d} д${h ? ` ${h} ч` : ''}`;
  if (h) return `осталось ${h} ч${m ? ` ${m} мин` : ''}`;
  return `осталось ${m} мин`;
}

/** Строка времени: пусто — конца нет (строка скрыта); завершённый сбор говорит об
 *  этом прямо; запущенный с будущим стартом — «старт через …». */
export function goalTimeText(goal, now = Date.now()) {
  if (!goal) return '';
  if (goal.active !== true && goal.endedAt) return 'сбор завершён';
  if (goal.active === true && goal.startAt && goal.startAt > now) return `старт через ${formatTimeLeft(goal.startAt - now).replace(/^осталось /, '')}`;
  if (!goal.endAt) return '';
  return formatTimeLeft(goal.endAt - now);
}

/** Обрезка заливки: clip-path по направлению либо маска conic-gradient «по кругу».
 *  dir: up (снизу вверх) | down (сверху вниз) | right (слева направо) | left (справа налево) | circle. */
export function goalFillClip(dir, frac, radius = 0) {
  const f = Math.max(0, Math.min(1, Number(frac) || 0));
  const p = Math.round((1 - f) * 100000) / 1000;
  const r = Number(radius) > 0 ? ` round ${Math.round(Number(radius) * 100) / 100}px` : '';
  switch (dir) {
    case 'circle': {
      const deg = Math.round(f * 360 * 100) / 100;
      return { clipPath: 'none', mask: `conic-gradient(#000 ${deg}deg, transparent ${deg}deg)` };
    }
    case 'down': return { clipPath: `inset(0 0 ${p}% 0${r})`, mask: 'none' };
    case 'right': return { clipPath: `inset(0 ${p}% 0 0${r})`, mask: 'none' };
    case 'left': return { clipPath: `inset(0 0 0 ${p}%${r})`, mask: 'none' };
    default: return { clipPath: `inset(${p}% 0 0 0${r})`, mask: 'none' };
  }
}

/** Фон заливки: цвет или линейный градиент двух цветов под углом. */
export function goalFillBackground(o) {
  return o.fillMode === 'gradient' ? `linear-gradient(${o.fillAngle}deg, ${o.fillColor}, ${o.fillColor2})` : o.fillColor;
}

/** CSS текста: размер (×k), цвет, жирность, обводка, тень, выравнивание. */
export function goalFontCss(o, k = 1) {
  const parts = [`font-size:${Math.round(o.fontSize * k * 100) / 100}px`, `color:${o.color}`, `font-weight:${o.fontWeight}`,
    `justify-content:${o.align === 'left' ? 'flex-start' : o.align === 'right' ? 'flex-end' : 'center'}`, `text-align:${o.align}`];
  if (o.fontFamily) parts.push(`font-family:${o.fontFamily}`);
  if (o.stroke > 0) parts.push(`-webkit-text-stroke:${Math.round(o.stroke * k * 100) / 100}px ${o.strokeColor}`, 'paint-order:stroke fill');
  parts.push(`text-shadow:${o.shadow ? `0 ${Math.round(2 * k * 10) / 10}px ${Math.round(6 * k * 10) / 10}px rgba(0,0,0,.85)` : 'none'}`);
  return parts.join(';');
}

/** Какие вехи (и сама цель) пересечены ростом before → after. Веха ≥ цели — не веха, а цель. */
export function goalMilestonesCrossed(before, after, milestones, target) {
  const out = [];
  if (!(Number(after) > Number(before))) return out;
  const t = Number(target) || 0;
  for (const m of Array.isArray(milestones) ? milestones : []) {
    const a = Number(m?.amount);
    if (a > 0 && (!(t > 0) || a < t) && before < a && after >= a) out.push({ kind: 'milestone', amount: a, label: String(m?.label ?? '') });
  }
  if (t > 0 && before < t && after >= t) out.push({ kind: 'goal', amount: t, label: '' });
  return out;
}

// ---------- пресеты ----------
// Пресет — раскладка объектов (только стиль и места): вехи и тумблер празднования
// у хозяйки свои и пресетом не трогаются.
const T = (type, x, y, w, h, z, extra = {}) => ({ id: `${type}-0`, type, x, y, w, h, z, ...extra });
export const GOAL_PRESETS = Object.freeze([
  { id: 'violet', name: 'Фиолетовая полоса', w: 600, h: 140, objects: goalDefaultObjects() },
  { id: 'neon', name: 'Неон', w: 600, h: 140, objects: [
    T('backdrop', 0, 0, 600, 140, 1, { visible: false }),
    T('indicator', 20, 50, 560, 22, 2, { radius: 11, borderWidth: 0, trackColor: '#1a1022', fillColor: '#ec4899', fillColor2: '#f97316' }),
    T('bounds', 20, 76, 560, 20, 3),
    T('title', 20, 8, 560, 36, 4, { color: '#fbcfe8' }),
    T('progress', 20, 96, 560, 26, 5, { format: 'amountPercent' }),
    T('time', 20, 118, 560, 22, 6, { visible: false }),
  ] },
  { id: 'gold', name: 'Золото', w: 600, h: 150, objects: [
    T('backdrop', 0, 0, 600, 150, 1, { color: '#120d05', radius: 12, borderWidth: 2, borderColor: '#b45309' }),
    T('indicator', 24, 52, 552, 40, 2, { radius: 6, borderColor: '#fbbf24', trackColor: '#2b2112', fillColor: '#f59e0b', fillColor2: '#fde047' }),
    T('bounds', 24, 94, 552, 18, 3, { visible: false }),
    T('title', 24, 10, 552, 36, 4, { color: '#fde68a' }),
    T('progress', 24, 52, 552, 40, 5, { color: '#1c1306', shadow: false }),
    T('time', 24, 116, 552, 24, 6, { color: '#fcd34d' }),
  ] },
  { id: 'minimal', name: 'Минимал', w: 600, h: 80, objects: [
    T('backdrop', 0, 0, 600, 80, 1, { visible: false }),
    T('indicator', 10, 50, 580, 10, 2, { radius: 5, borderWidth: 0, trackColor: '#3f3f46', fillMode: 'solid', fillColor: '#f4f4f5', ticks: false }),
    T('bounds', 10, 62, 580, 16, 3, { visible: false }),
    T('title', 10, 10, 420, 32, 4, { fontSize: 22, fontWeight: 600, align: 'left' }),
    T('progress', 430, 10, 160, 32, 5, { format: 'percent', align: 'right' }),
    T('time', 10, 62, 580, 18, 6, { visible: false }),
  ] },
  { id: 'thermo', name: 'Термометр', w: 280, h: 340, objects: [
    T('backdrop', 0, 0, 280, 340, 1, { visible: false }),
    T('indicator', 120, 48, 40, 230, 2, { kind: 'vbar', radius: 20, borderWidth: 3, trackColor: '#2a1a1a', fillColor: '#ef4444', fillColor2: '#f59e0b', fillAngle: 0 }),
    T('bounds', 30, 48, 82, 230, 3, { orient: 'v', align: 'right' }),
    T('title', 10, 6, 260, 36, 4, { fontSize: 24 }),
    T('progress', 10, 284, 260, 28, 5, { format: 'amount' }),
    T('time', 10, 312, 260, 24, 6),
  ] },
  { id: 'column', name: 'Мятная колонна', w: 240, h: 320, objects: [
    T('backdrop', 0, 0, 240, 320, 1, { visible: false }),
    T('indicator', 80, 46, 80, 230, 2, { kind: 'vbar', radius: 10, borderWidth: 0, trackColor: '#10201c', fillMode: 'solid', fillColor: '#34d399' }),
    T('bounds', 0, 46, 72, 230, 3, { visible: false, orient: 'v' }),
    T('title', 10, 6, 220, 34, 4, { fontSize: 22 }),
    T('progress', 80, 46, 80, 230, 5, { format: 'percent', color: '#052e22', shadow: false, fontSize: 22 }),
    T('time', 10, 286, 220, 26, 6),
  ] },
  { id: 'ring', name: 'Кольцо', w: 260, h: 300, objects: [
    T('backdrop', 0, 0, 260, 300, 1, { visible: false }),
    T('indicator', 30, 10, 200, 200, 2, { kind: 'circle', thickness: 16, borderWidth: 0, trackColor: '#2a2333' }),
    T('bounds', 30, 214, 200, 18, 3, { visible: false }),
    T('title', 10, 216, 240, 36, 4, { fontSize: 22 }),
    T('progress', 30, 10, 200, 200, 5, { format: 'percent', fontSize: 40 }),
    T('time', 10, 256, 240, 26, 6),
  ] },
  { id: 'ring-mint', name: 'Мятное кольцо', w: 240, h: 280, objects: [
    T('backdrop', 0, 0, 240, 280, 1, { color: '#06110f', radius: 24 }),
    T('indicator', 30, 40, 180, 180, 2, { kind: 'circle', thickness: 22, borderWidth: 0, trackColor: '#13302c', fillMode: 'solid', fillColor: '#2dd4bf' }),
    T('bounds', 30, 224, 180, 18, 3, { visible: false }),
    T('title', 10, 6, 220, 30, 4, { fontSize: 20 }),
    T('progress', 30, 40, 180, 180, 5, { format: 'amountPercent', fontSize: 16 }),
    T('time', 10, 236, 220, 30, 6, { fontSize: 15 }),
  ] },
]);

/** Применить пресет: зона и объекты — из пресета; вехи и празднование — свои.
 *  Картинка-заливка индикатора переживает пресет, если пресет — тоже «картинка». */
export function applyGoalPreset(current, preset) {
  const cur = normalizeGoalDesign(current);
  return normalizeGoalDesign({
    w: preset?.w, h: preset?.h,
    objects: JSON.parse(JSON.stringify(preset?.objects ?? [])),
    milestones: cur.milestones,
    celebrate: cur.celebrate,
  });
}

// ---------- разметка ----------
const escHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const mediaUrl = (name) => `/media/${encodeURIComponent(name)}`;
const px = (v) => `${Math.round(v * 100) / 100}px`;
let gwUid = 0;

/** Стили виджета: общие для /goal и сцены панели (всё под .gw-* — соседей не задевают). */
export const GOAL_WIDGET_CSS = `
.gw{position:relative;font-family:'Segoe UI',Arial,sans-serif;color:#fff}
.gw *,.gw-o *{box-sizing:border-box}
.gw-o{position:absolute;box-sizing:border-box}
.gw-text{position:absolute;inset:0;display:flex;align-items:center;line-height:1.15;white-space:nowrap;overflow:visible}
.gw-text.gw-bv{flex-direction:column;justify-content:space-between !important;align-items:stretch}
.gw-text.gw-bh{justify-content:space-between !important}
.gw-box{position:absolute;inset:0;background-size:100% 100%;background-position:center}
.gw-ind{position:absolute;inset:0}
.gw-track,.gw-fill,.gw-border{position:absolute;inset:0}
.gw-border{pointer-events:none;z-index:2}
.gw-tick{position:absolute;z-index:3}
.gw-tick i{position:absolute;background:rgba(255,255,255,.6)}
.gw-tick span{position:absolute;white-space:nowrap;color:#fff;text-shadow:0 1px 3px #000;opacity:.75;font-weight:600}
.gw-tick.on i{background:#fff}
.gw-tick.on span{opacity:1;font-weight:800}
.gw-circle{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)}
.gw-circle svg{width:100%;height:100%;display:block;overflow:visible}
.gw-img-empty,.gw-img-full{position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:fill}
.gw-img-missing{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;border:2px dashed rgba(255,255,255,.35);border-radius:10px;padding:6px;font-size:12px;opacity:.8;text-align:center;white-space:normal}
.gw-muted{opacity:.45;font-style:italic}
.gw.gw-pulse{animation:gw-pulse .7s ease 3}
@keyframes gw-pulse{0%,100%{transform:scale(1)}45%{transform:scale(1.045)}}
.gw-confetti{position:absolute;inset:0;pointer-events:none;overflow:visible;z-index:60}
.gw-confetti b{position:absolute;top:45%;width:8px;height:12px;border-radius:2px;opacity:0;animation:gw-conf 1.7s cubic-bezier(.2,.7,.4,1) forwards}
@keyframes gw-conf{0%{opacity:1;transform:translate(0,0) rotate(0deg)}100%{opacity:0;transform:translate(var(--dx),var(--dy)) rotate(var(--rot))}}
.gw-cel{position:absolute;left:50%;top:0;transform:translate(-50%,-60%) scale(.6);opacity:0;padding:4px 12px;border-radius:999px;background:rgba(14,11,22,.85);font-weight:800;font-size:16px;white-space:nowrap;z-index:61;transition:opacity .25s ease,transform .25s ease;pointer-events:none}
.gw-cel.on{opacity:1;transform:translate(-50%,-60%) scale(1)}
`;

function ticksHtml(o, ctx, vertical) {
  const target = Number(ctx.goal?.target) || 0;
  const list = (ctx.milestones ?? []).filter((m) => m.amount < target);
  if (!o.ticks || !(target > 0) || !list.length) return '';
  const k = ctx.k ?? 1;
  const fs = px(12 * k);
  return list.map((m) => {
    const pos = Math.round((m.amount / target) * 10000) / 100;
    const label = escHtml(m.label || fmtRub(m.amount));
    return vertical
      ? `<div class="gw-tick" data-g="tick" data-amt="${m.amount}" style="left:0;right:0;bottom:${pos}%;height:0"><i style="left:0;right:0;top:-1px;height:2px"></i><span style="left:100%;top:50%;transform:translateY(-50%);margin-left:${px(6 * k)};font-size:${fs}">${label}</span></div>`
      : `<div class="gw-tick" data-g="tick" data-amt="${m.amount}" style="top:0;bottom:0;left:${pos}%;width:0"><i style="top:0;bottom:0;left:-1px;width:2px"></i><span style="top:100%;left:50%;transform:translateX(-50%);margin-top:${px(3 * k)};font-size:${fs}">${label}</span></div>`;
  }).join('');
}

function indicatorHtml(o, ctx) {
  const k = ctx.k ?? 1;
  if (o.kind === 'bar' || o.kind === 'vbar') {
    const vertical = o.kind === 'vbar';
    const r = `border-radius:${px(o.radius * k)}`;
    const border = o.borderWidth ? `border:${px(o.borderWidth * k)} solid ${o.borderColor}` : '';
    return `<div class="gw-ind">`
      + `<div class="gw-track" style="${r};background:${o.trackColor}"></div>`
      + `<div class="gw-fill" data-g="fill" data-dir="${vertical ? 'up' : 'right'}" data-r="${o.radius * k}" style="${r};background:${goalFillBackground(o)}"></div>`
      + ticksHtml(o, ctx, vertical)
      + `<div class="gw-border" style="${r};${border}"></div>`
      + '</div>';
  }
  if (o.kind === 'circle') {
    const uid = `gwg${++gwUid}`;
    const side = Math.max(8, Math.min(o.w, o.h));
    const sw = Math.max(1, Math.min(45, (o.thickness * 100) / side));
    const rr = Math.max(1, 50 - sw / 2);
    const circ = Math.round(2 * Math.PI * rr * 1000) / 1000;
    const stroke = o.fillMode === 'gradient' ? `url(#${uid})` : o.fillColor;
    const grad = o.fillMode === 'gradient'
      ? `<defs><linearGradient id="${uid}" gradientTransform="rotate(${o.fillAngle - 90} .5 .5)"><stop offset="0" stop-color="${o.fillColor}"/><stop offset="1" stop-color="${o.fillColor2}"/></linearGradient></defs>` : '';
    const ring = o.borderWidth
      ? `<circle cx="50" cy="50" r="${Math.min(50, 50 + (o.borderWidth * 50) / side)}" fill="none" stroke="${o.borderColor}" stroke-width="${(o.borderWidth * 100) / side}"/>` : '';
    return `<div class="gw-circle" style="width:${px(side * k)};height:${px(side * k)}"><svg viewBox="0 0 100 100">${grad}`
      + `<circle cx="50" cy="50" r="${rr}" fill="none" stroke="${o.trackColor}" stroke-width="${sw}"/>`
      + `<circle data-g="arc" data-circ="${circ}" cx="50" cy="50" r="${rr}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="${o.radius > 0 ? 'round' : 'butt'}" stroke-dasharray="${circ}" stroke-dashoffset="${circ}" transform="rotate(-90 50 50)"/>`
      + `${ring}</svg></div>`;
  }
  // image: две картинки стопкой — «пустая» снизу, «полная» сверху под обрезкой/маской.
  // Обе растянуты на рамку объекта (как картинки других редакторов) — обрезка
  // считается от рамки и совпадает с картинкой; PNG-прозрачность (бутылка, сердце) честная.
  if (!o.imageFull) {
    return ctx.preview ? '<div class="gw-img-missing">🖼 выбери картинку «полная» в свойствах — без неё заливке нечего показывать</div>' : '';
  }
  const emptyStyle = o.imageEmpty ? '' : ' style="filter:grayscale(1) brightness(.45);opacity:.75"';
  return `<img class="gw-img-empty" alt="" src="${escHtml(mediaUrl(o.imageEmpty || o.imageFull))}"${emptyStyle}>`
    + `<img class="gw-img-full" alt="" data-g="fill" data-dir="${o.imageDir}" data-r="0" src="${escHtml(mediaUrl(o.imageFull))}">`;
}

/**
 * Внутренности объекта (строка; позицию/размер/прозрачность ставит вызвавший:
 * движок панели или goalSceneHtml). ctx = { goal, milestones, k, now, preview }.
 * Тексты прогресса и заливку потом ставит goalApplyProgress.
 */
export function goalObjInner(o, ctx = {}) {
  const k = ctx.k ?? 1;
  const goal = ctx.goal;
  switch (o.type) {
    case 'indicator': return indicatorHtml(o, ctx);
    case 'title': return `<div class="gw-text" style="${goalFontCss(o, k)}">${escHtml(goal?.title ?? '')}</div>`;
    case 'progress': return `<div class="gw-text" data-g="progress" data-fmt="${o.format}" style="${goalFontCss(o, k)}"></div>`;
    case 'time': {
      const t = goalTimeText(goal, ctx.now ?? Date.now());
      if (!t && !ctx.preview) return '';
      return `<div class="gw-text${t ? '' : ' gw-muted'}" data-g="time" style="${goalFontCss(o, k)}">${escHtml(t || 'без даты конца — на стриме скрыто')}</div>`;
    }
    case 'bounds': {
      const top = `${fmtRub(goal?.target)} ₽`;
      return o.orient === 'v'
        ? `<div class="gw-text gw-bv" style="${goalFontCss(o, k)}"><span>${top}</span><span>0</span></div>`
        : `<div class="gw-text gw-bh" style="${goalFontCss(o, k)}"><span>0</span><span>${top}</span></div>`;
    }
    case 'backdrop': {
      const bg = o.image ? `background-image:url(${escHtml(mediaUrl(o.image))})` : `background:${o.color}`;
      const border = o.borderWidth ? `;border:${px(o.borderWidth * k)} solid ${o.borderColor}` : '';
      return `<div class="gw-box" style="${bg};border-radius:${px(o.radius * k)}${border}"></div>`;
    }
    default:
      return o.image
        ? `<div class="gw-box" style="background-image:url(${escHtml(mediaUrl(o.image))});border-radius:${px(o.radius * k)}"></div>`
        : (ctx.preview ? '<div class="gw-img-missing">🖼 нет картинки</div>' : '');
  }
}

/** Весь виджет строкой (страница /goal и мини-превью пресетов): зона w×h × k. */
export function goalSceneHtml(design, goal, opts = {}) {
  if (!goal) return '';
  const d = normalizeGoalDesign(design);
  const k = Number(opts.k) > 0 ? Number(opts.k) : 1;
  const ctx = { goal, milestones: d.milestones, k, now: opts.now ?? Date.now(), preview: opts.preview === true };
  const list = [...d.objects].sort((a, b) => a.z - b.z).filter((o) => o.visible !== false);
  return `<div class="gw" style="width:${px(d.w * k)};height:${px(d.h * k)}">`
    + list.map((o) => `<div class="gw-o gw-o-${o.type}" style="left:${px(o.x * k)};top:${px(o.y * k)};width:${px(o.w * k)};height:${px(o.h * k)};opacity:${o.opacity / 100};z-index:${o.z}${o.rotate ? `;transform:rotate(${o.rotate}deg)` : ''}">${goalObjInner(o, ctx)}</div>`).join('')
    + '<div class="gw-cel" data-g="cel"></div></div>';
}

/** Поставить показанную сумму (анимация роста зовёт каждый кадр): заливка, тексты, вехи. */
export function goalApplyProgress(root, goal, shownCollected) {
  if (!root || !goal) return;
  const target = Number(goal.target) || 0;
  const f = goalFraction(shownCollected, target);
  for (const el of root.querySelectorAll('[data-g="progress"]')) {
    const t = formatGoalProgress(el.dataset.fmt, shownCollected, target);
    if (el.textContent !== t) el.textContent = t;
  }
  for (const el of root.querySelectorAll('[data-g="fill"]')) {
    const c = goalFillClip(el.dataset.dir, f, Number(el.dataset.r) || 0);
    el.style.clipPath = c.clipPath;
    el.style.webkitMaskImage = c.mask;
    el.style.maskImage = c.mask;
  }
  for (const el of root.querySelectorAll('[data-g="arc"]')) {
    const circ = Number(el.dataset.circ) || 0;
    el.setAttribute('stroke-dashoffset', String(Math.round(circ * (1 - f) * 1000) / 1000));
    el.setAttribute('stroke-opacity', f > 0 ? '1' : '0');
  }
  for (const el of root.querySelectorAll('[data-g="tick"]')) {
    el.classList.toggle('on', Number(shownCollected) >= Number(el.dataset.amt));
  }
}

/** Празднование: пульс + конфетти + плашка «🎉 …» на ~2.5 сек (без звука). */
export function goalCelebrate(gw, label = '🎉 Цель собрана!') {
  if (!gw?.classList) return;
  gw.classList.remove('gw-pulse');
  void gw.offsetWidth; // перезапуск анимации, если праздник подряд
  gw.classList.add('gw-pulse');
  let cel = gw.querySelector('[data-g="cel"]');
  if (!cel) {
    cel = document.createElement('div');
    cel.className = 'gw-cel';
    cel.dataset.g = 'cel';
    gw.appendChild(cel);
  }
  cel.textContent = label;
  cel.classList.add('on');
  const box = document.createElement('div');
  box.className = 'gw-confetti';
  const colors = ['#8b5cf6', '#ec4899', '#f59e0b', '#fde047', '#34d399', '#f97316', '#ffffff'];
  for (let i = 0; i < 28; i++) {
    const b = document.createElement('b');
    b.style.left = `${10 + Math.random() * 80}%`;
    b.style.background = colors[i % colors.length];
    b.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 260)}px`);
    b.style.setProperty('--dy', `${Math.round(-60 - Math.random() * 140)}px`);
    b.style.setProperty('--rot', `${Math.round(Math.random() * 720 - 360)}deg`);
    b.style.animationDelay = `${Math.round(Math.random() * 250)}ms`;
    box.appendChild(b);
  }
  gw.appendChild(box);
  setTimeout(() => {
    box.remove();
    cel.classList.remove('on');
    gw.classList.remove('gw-pulse');
  }, 2600);
}

/** Подпись праздника по событию сервера ({kind:'goal'|'milestone', label, amount}). */
export function goalCelebrateLabel(c) {
  if (!c) return '';
  if (c.kind === 'goal') return '🎉 Цель собрана!';
  return `🏁 ${c.label || `${fmtRub(c.amount)} ₽`}`;
}
