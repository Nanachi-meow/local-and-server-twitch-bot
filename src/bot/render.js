// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/** Подстановка переменных в текст: {user}, {target}, {uptime}, {random:1-10} и т.д. */
export function renderTemplate(text, vars) {
  return String(text ?? '')
    .replace(/\{random:(\d+)-(\d+)\}/g, (_, a, b) => {
      const lo = Math.max(0, parseInt(a, 10) || 0);
      const hi = Math.max(lo, parseInt(b, 10) || lo);
      return String(lo + Math.floor(Math.random() * (hi - lo + 1)));
    })
    .replace(/\{(\w+)\}/g, (_, key) => (vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ''));
}

/** Русская плюрализация: plural(5, ['день','дня','дней']) => 'дней' */
export function plural(n, forms) {
  const abs = Math.abs(n) % 100;
  const n1 = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (n1 > 1 && n1 < 5) return forms[1];
  if (n1 === 1) return forms[0];
  return forms[2];
}

/** 'ч 2 м 05' → pretty '2 ч 5 м' */
export function fmtDuration(ms) {
  const totalMin = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const minutes = totalMin % 60;
  const parts = [];
  if (days) parts.push(`${days} ${plural(days, ['день', 'дня', 'дней'])}`);
  if (hours) parts.push(`${hours} ${plural(hours, ['час', 'часа', 'часов'])}`);
  if (minutes || !parts.length) parts.push(`${minutes} ${plural(minutes, ['минута', 'минуты', 'минут'])}`);
  return parts.join(' ');
}

/** Возраст фоллоу в человекочитаемом виде. */
/** Сложить к UTC-дате месяцы, не перескакивая конец месяца (31 янв + 1 мес = 28/29 фев). */
function addMonthsUtc(ts, n) {
  const d = new Date(ts);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

/**
 * Сколько прошло с даты — точно по календарю: «1 год 8 месяцев 6 дней 18 часов».
 * Нулевые единицы пропускаются; меньше часа — «меньше часа».
 */
export function humanizeSince(isoString, now = Date.now()) {
  const then = Date.parse(isoString);
  if (Number.isNaN(then)) return 'неизвестно';
  if (now - then < 3_600_000) return 'меньше часа';
  let months = Math.max(0, (new Date(now).getUTCFullYear() - new Date(then).getUTCFullYear()) * 12
    + new Date(now).getUTCMonth() - new Date(then).getUTCMonth());
  while (months > 0 && addMonthsUtc(then, months) > now) months -= 1;
  let rest = now - addMonthsUtc(then, months);
  const days = Math.floor(rest / 86_400_000);
  rest -= days * 86_400_000;
  const hours = Math.floor(rest / 3_600_000);
  const years = Math.floor(months / 12);
  const mon = months % 12;
  const parts = [];
  if (years) parts.push(`${years} ${plural(years, ['год', 'года', 'лет'])}`);
  if (mon) parts.push(`${mon} ${plural(mon, ['месяц', 'месяца', 'месяцев'])}`);
  if (days) parts.push(`${days} ${plural(days, ['день', 'дня', 'дней'])}`);
  if (hours) parts.push(`${hours} ${plural(hours, ['час', 'часа', 'часов'])}`);
  return parts.join(' ') || 'меньше часа';
}
