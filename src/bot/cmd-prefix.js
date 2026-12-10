// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.

/**
 * Префиксы команд: чистые помощники без зависимостей (движок команд + мердж настроек).
 *
 *  • settings.commands.defaultPrefix — общий префикс: им вызываются встроенные,
 *    модульные и кастомные команды без своего префикса. Из коробки «!».
 *  • cmd.prefix у кастомной команды: нет поля/null → общий префикс;
 *    '' → без префикса (срабатывает на первое слово сообщения); иначе — свой.
 *  • Префикс: 0–20 символов. Пробелы можно внутри и в конце («!б у», «бот » → «бот обнять»),
 *    нельзя в начале, нельзя целиком из пробелов, нельзя табы/переводы строк. '' = «без префикса».
 *  • Сравнение идёт по нормализованному тексту: края обрезаны, серии пробелов → один пробел,
 *    нижний регистр. Команда срабатывает, если сообщение начинается с триггера и дальше
 *    конец сообщения или пробел; из нескольких подходящих побеждает самый длинный триггер.
 */

export const DEFAULT_CMD_PREFIX = '!';
export const CMD_PREFIX_MAX = 20;

/** Ошибка префикса (строка) или null, если префикс годный. '' — годный («без префикса»). */
export function prefixError(p) {
  if (typeof p !== 'string') return 'Префикс должен быть строкой';
  if (p.length > CMD_PREFIX_MAX) return `Префикс — не длиннее ${CMD_PREFIX_MAX} символов`;
  if (/[^\S ]/.test(p)) return 'В префиксе нельзя табы и переводы строк — только обычные пробелы';
  if (p.startsWith(' ')) return 'Префикс не может начинаться с пробела';
  return null;
}

/** Нормализация для сравнения: серии пробелов → один пробел, нижний регистр (края НЕ режем: «бот » важен). */
export function normalizeTriggerText(s) {
  return String(s ?? '').replace(/\s+/g, ' ').toLowerCase();
}

/** Нормализация входящего сообщения: края обрезаны, серии пробелов → один (регистр сохраняется — для аргументов). */
export function collapseMessage(text) {
  return String(text ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * Начинается ли (схлопнутое) сообщение с триггера: совпадение без учёта регистра
 * и после триггера — конец сообщения или пробел. {@return string|null} остаток (аргументы) или null.
 */
export function matchTrigger(collapsed, trigger) {
  const t = String(trigger ?? '');
  if (!t) return null;
  const msg = String(collapsed ?? '');
  if (msg.length < t.length || msg.slice(0, t.length).toLowerCase() !== t) return null;
  if (t.endsWith(' ')) return msg.slice(t.length);
  const next = msg.charAt(t.length);
  if (next !== '' && next !== ' ') return null;
  return msg.slice(t.length + 1);
}

/** Первое слово триггера — ключ индекса быстрого поиска. */
export function triggerHead(trigger) {
  return String(trigger ?? '').split(' ')[0];
}

/** Общий префикс из живых настроек; мусор/нет секции → «!» (старое поведение). */
export function defaultCmdPrefix(settings) {
  const p = settings?.commands?.defaultPrefix;
  return typeof p === 'string' && !prefixError(p) ? p : DEFAULT_CMD_PREFIX;
}

/** Эффективный префикс кастомной команды: свой (если валидный) или общий. */
export function cmdPrefixOf(cmd, defPrefix = DEFAULT_CMD_PREFIX) {
  const own = cmd?.prefix;
  return typeof own === 'string' && !prefixError(own) ? own : defPrefix;
}

/** Триггер кастомной команды — первое слово сообщения, которое её вызывает (нижний регистр). */
export function cmdTriggerOf(cmd, defPrefix = DEFAULT_CMD_PREFIX) {
  return normalizeTriggerText(`${cmdPrefixOf(cmd, defPrefix)}${String(cmd?.name ?? '')}`);
}

/**
 * Конфликты триггеров в списке кастомных команд при данном общем префиксе.
 * {@return Array<{ trigger: string, names: string[] }>} — пусто, если все триггеры уникальны.
 */
export function triggerConflicts(list, defPrefix = DEFAULT_CMD_PREFIX) {
  const by = new Map();
  for (const c of Array.isArray(list) ? list : []) {
    if (!c?.name) continue;
    const t = cmdTriggerOf(c, defPrefix);
    if (!by.has(t)) by.set(t, []);
    by.get(t).push(String(c.name));
  }
  return [...by.entries()].filter(([, names]) => names.length > 1).map(([trigger, names]) => ({ trigger, names }));
}

/**
 * Имя из аргумента чат-команд (!addcmd/!editcmd/!delcmd): срезаем общий префикс,
 * а для совместимости — и старый «!» (`!addcmd !имя` работает при любом префиксе).
 */
export function stripCmdPrefix(token, defPrefix = DEFAULT_CMD_PREFIX) {
  let s = String(token ?? '').trim().toLowerCase();
  const px = normalizeTriggerText(defPrefix);
  if (px && s.startsWith(px) && s.length > px.length) s = s.slice(px.length);
  else if (s.startsWith('!')) s = s.slice(1);
  return s.trim();
}

/**
 * Имя команды + остаток из аргументов !addcmd/!editcmd/!delcmd (префикс может быть с пробелами:
 * «бот новая текст» при общем «бот »). {@return { name, rest }}
 */
export function splitNameArg(argsText, defPrefix = DEFAULT_CMD_PREFIX) {
  let t = collapseMessage(argsText);
  const px = normalizeTriggerText(defPrefix);
  if (px && t.length > px.length && t.slice(0, px.length).toLowerCase() === px) t = t.slice(px.length);
  else if (t.startsWith('!')) t = t.slice(1);
  t = t.trim();
  const sp = t.indexOf(' ');
  return sp < 0 ? { name: t.toLowerCase(), rest: '' } : { name: t.slice(0, sp).toLowerCase(), rest: t.slice(sp + 1) };
}
