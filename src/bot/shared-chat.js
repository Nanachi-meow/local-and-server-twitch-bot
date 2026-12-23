// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🔗 Общий чат Twitch (Shared Chat): какие сообщения бота показывать ТОЛЬКО на своём канале.
 *
 * settings.sharedChat.sourceOnly = { '<ключ>': true } — по галочке на каждый источник:
 *   cmd:<имя>      — команда (кастомная, встроенная или модульная; имя без префикса)
 *   timer:<id>     — таймер
 *   event:<вид>    — сообщение о событии (follow, sub, raid…)
 *   mod:<модуль>   — сообщения модуля по умолчанию (api.say/api.pin без явного sourceOnly)
 *   остальное      — ключи из OTHER_SOURCES (слово дня, автошатаут, цитаты…)
 * Анонсы (цветные /announce) Twitch так ограничить не даёт — на них галочка не действует.
 */

export const OTHER_SOURCES = [
  { key: 'wod', label: '📖 Слово дня — «новое слово дня»' },
  { key: 'autoso', label: '📣 Автошатауты' },
  { key: 'autopin', label: '📌 Автозакреп на старте стрима' },
  { key: 'quotes', label: '💬 Цитаты (авто)' },
  { key: 'wheel', label: '🎡 Рулетка — сообщения в чат' },
  { key: 'donations', label: '💰 Донаты — дубль алерта в чат' },
  { key: 'orders', label: '🎁 Награды канала — ответы заказчику' },
  { key: 'tts', label: '🗣 TTS Silero — ответы на !voice' },
  { key: 'agent', label: '🤖 ИИ-агент — ответы в чат' },
  { key: 'modwriter', label: '🧩 ИИ-автор модулей — ответы в чат' },
  { key: 'panel', label: '🖥 Сообщения из панели (написать / закрепить)' },
];

const KEY_RE = /^(?:(?:cmd|timer|event|mod):\S{1,60}|[a-z]{2,20})$/u;

/** Включена ли галочка «только свой канал» у источника. */
export function isSourceOnly(settings, key) {
  if (!key) return false;
  return settings?.sharedChat?.sourceOnly?.[String(key)] === true;
}

/** Мердж из панели: { sourceOnly: { ключ: bool } } — true ставит, false убирает; мусорные ключи мимо. */
export function mergeSharedChat(cur, a) {
  if (!a || typeof a !== 'object') return cur;
  const src = a.sourceOnly;
  if (src && typeof src === 'object' && !Array.isArray(src)) {
    const map = { ...(cur.sourceOnly && typeof cur.sourceOnly === 'object' ? cur.sourceOnly : {}) };
    for (const [k, v] of Object.entries(src)) {
      const key = String(k).slice(0, 70);
      if (!KEY_RE.test(key)) continue;
      if (v === true) map[key] = true; else delete map[key];
    }
    // не даём раздуться: максимум 1000 ключей
    cur.sourceOnly = Object.fromEntries(Object.entries(map).slice(0, 1000));
  }
  return cur;
}

/**
 * Список источников для панели («🔗 Общий чат»): группы с галочками.
 * commands — движок команд (custom + builtinInfo), modules — менеджер модулей, settings — живые настройки.
 */
export function buildSharedChatSources({ commands, modules, settings, eventLabels = {} } = {}) {
  const px = commands?.px ?? '!';
  const groups = [];
  const cmdItems = [];
  for (const c of commands?.list?.() ?? []) {
    if (!c?.name) continue;
    cmdItems.push({ key: `cmd:${c.name}`, label: `${px}${c.name}` });
  }
  for (const b of commands?.builtinInfo?.() ?? []) {
    const name = String(b?.name || '').replace(/^!/, '');
    if (!name || b.enabled === false) continue;
    cmdItems.push({ key: `cmd:${name}`, label: `${b.trigger || px + name} — встроенная` });
  }
  const modList = modules?.list?.() ?? [];
  for (const m of modList) {
    if (!m.enabled) continue;
    for (const n of m.commands ?? []) cmdItems.push({ key: `cmd:${n}`, label: `${px}${n} — модуль «${m.name}»` });
  }
  const seen = new Set();
  groups.push({ title: 'Команды', items: cmdItems.filter((i) => (seen.has(i.key) ? false : seen.add(i.key))) });
  groups.push({
    title: 'Таймеры',
    items: (settings?.timers?.items ?? []).map((t, i) => ({ key: `timer:${t.id}`, label: t.name || String(t.text || '').slice(0, 50) || `таймер ${i + 1}` })),
  });
  groups.push({
    title: 'События (текстом — анонсы Twitch так не ограничить)',
    items: Object.keys(settings?.events ?? {}).map((k) => ({ key: `event:${k}`, label: eventLabels[k] || k })),
  });
  groups.push({ title: 'Другие сообщения бота', items: OTHER_SOURCES.map((o) => ({ ...o })) });
  groups.push({
    title: 'Модули (api.say / api.pin без явного sourceOnly)',
    items: modList.filter((m) => m.enabled).map((m) => ({ key: `mod:${m.name}`, label: `🧩 ${m.name}` })),
  });
  return { groups, sourceOnly: { ...(settings?.sharedChat?.sourceOnly ?? {}) } };
}
