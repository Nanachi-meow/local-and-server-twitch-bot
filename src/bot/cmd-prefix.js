// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.

/**
 * Префиксы команд: чистые помощники без зависимостей (движок команд + мердж настроек).
 *
 *  • settings.commands.defaultPrefix — общий префикс: им вызываются встроенные,
 *    модульные и кастомные команды без своего префикса. Из коробки «!».
 *  • cmd.prefix у кастомной команды: нет поля/null → общий префикс;
 *    '' → без префикса (срабатывает на первое слово сообщения); иначе — свой.
 *  • Префикс: 0–5 символов без пробелов. '' = «без префикса».
 */

export const DEFAULT_CMD_PREFIX = '!';
export const CMD_PREFIX_MAX = 5;

/** Ошибка префикса (строка) или null, если префикс годный. '' — годный («без префикса»). */
export function prefixError(p) {
  if (typeof p !== 'string') return 'Префикс должен быть строкой';
  if (p.length > CMD_PREFIX_MAX) return `Префикс — не длиннее ${CMD_PREFIX_MAX} символов`;
  if (/\s/.test(p)) return 'В префиксе не может быть пробелов';
  return null;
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
  return `${cmdPrefixOf(cmd, defPrefix)}${String(cmd?.name ?? '')}`.toLowerCase();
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
  const px = String(defPrefix ?? '').toLowerCase();
  if (px && s.startsWith(px) && s.length > px.length) s = s.slice(px.length);
  else if (s.startsWith('!')) s = s.slice(1);
  return s;
}
