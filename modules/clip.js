// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🎬 Клипы командой из чата.
 *
 *   !клип название               → последние 30 с эфира (длина по умолчанию — настройка)
 *   !клип 20с название           → последние 20 с (5–60 с — ограничение Twitch)
 *   !клип 45s название           → то же по-английски
 *   !клип -10м название          → момент 10 минут назад (из записи стрима, VOD)
 *   !клип 1ч назад 30с название  → 30 с, заканчивающиеся 1 час назад
 *   !клип 1h30m ago 15s название → по-английски: ago / back
 *
 * Время: ч/h/час, м/m/мин/min, с/s/сек/sec; можно слитно: 1м30с, 1h30m. Голое число — секунды.
 * Первое время без «-»/«назад» — длина клипа; с «-» или со словом «назад/ago/back» — насколько назад.
 *
 * Нужен вход «как стример» (панель → Подключение) со скоупами clips:edit
 * (клип с эфира) и channel:manage:clips (клип из записи). Клипать можно только свой канал.
 * Клип «из прошлого» работает, если на канале включено сохранение трансляций (VOD).
 */

export const CLIP_MIN = 5;
export const CLIP_MAX = 60;
export const TITLE_MAX = 100;

const UNIT = [
  [/^(ч|час|часа|часов|h|hr|hrs|hour|hours)$/i, 3600],
  [/^(м|мин|минут|минуты|минута|m|min|mins|minute|minutes)$/i, 60],
  [/^(с|сек|секунд|секунды|секунда|s|sec|secs|second|seconds)$/i, 1],
];
const BACK_WORDS = /^(назад|ago|back)$/i;

/** «1м30с» / «1h30m» / «90» / «1,5м» → секунды; не время → null. */
export function parseDuration(token) {
  const s = String(token ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/^\d+(?:[.,]\d+)?$/.test(s)) return Math.round(Number(s.replace(',', '.')) * 10) / 10;
  const re = /(\d+(?:[.,]\d+)?)\s*([a-zа-яё]+)/giy;
  let total = 0;
  let pos = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    const unit = UNIT.find(([r]) => r.test(m[2]));
    if (!unit) return null;
    total += Number(m[1].replace(',', '.')) * unit[1];
    pos = re.lastIndex;
  }
  if (pos !== s.length || pos === 0) return null;
  return Math.round(total * 10) / 10;
}

/**
 * Разбор аргументов команды.
 * → { duration, back, title } | { error }
 * duration — длина клипа (null = по умолчанию), back — сколько секунд назад (0 = сейчас).
 */
export function parseClipArgs(args) {
  const t = (Array.isArray(args) ? args : String(args ?? '').split(/\s+/)).map(String).filter(Boolean);
  let duration = null;
  let back = 0;
  let i = 0;
  let backSet = false;
  while (i < t.length && i < 4) {
    const tok = t[i];
    const neg = tok.startsWith('-') || tok.startsWith('−');
    const sec = parseDuration(neg ? tok.slice(1) : tok);
    if (sec === null) break;
    const nextIsBack = i + 1 < t.length && BACK_WORDS.test(t[i + 1]);
    if (neg || nextIsBack) {
      if (backSet) break;
      back = sec;
      backSet = true;
      i += nextIsBack ? 2 : 1;
    } else {
      if (duration !== null) break;
      duration = sec;
      i += 1;
    }
  }
  const title = t.slice(i).join(' ').trim();
  if (duration !== null && (duration < CLIP_MIN || duration > CLIP_MAX)) {
    return { error: `длина клипа — от ${CLIP_MIN} до ${CLIP_MAX} секунд (ограничение Twitch)` };
  }
  if (back > 7 * 24 * 3600) return { error: 'так далеко назад нельзя — максимум неделя' };
  return { duration, back, title: title.slice(0, TITLE_MAX) };
}

/** «1h2m3s» (длительность VOD в Helix) → секунды. */
export function parseVodDuration(s) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(String(s ?? ''));
  if (!m || !s) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

/**
 * Где должен закончиться клип в записи: секунды от начала VOD.
 * live: запись ещё пишется — её длина ≈ now - created_at; иначе — duration записи.
 * → { offset } | { error }
 */
export function vodOffsetFor({ createdAt, vodDuration, live, now = Date.now(), back, duration }) {
  const len = live ? Math.floor((now - Date.parse(createdAt)) / 1000) : vodDuration;
  if (!Number.isFinite(len) || len <= 0) return { error: 'не удалось узнать длину записи' };
  const offset = Math.floor(len - back);
  if (offset < duration) return { error: 'этот момент раньше начала записи' };
  return { offset };
}

export function fmtSec(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.round(sec % 60);
  return [h && `${h} ч`, m && `${m} мин`, (s || (!h && !m)) && `${s} с`].filter(Boolean).join(' ');
}

const yes = (v) => !/^(нет|no|false|0|off|выкл)$/i.test(String(v ?? '').trim());
const LEVELS = ['everyone', 'sub', 'vip', 'mod'];

let modSettings = {};
let busy = false;
let selfId = null;

async function waitClip(api, id) {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const r = await api.helix.get('/clips', { id });
      if (r?.data?.[0]) return r.data[0];
    } catch { /* повторим */ }
  }
  return null;
}

async function clipCommand(session, args, api) {
  const reply = (text) => api.say(`@${session.displayName} ${text}`, { channel: session.channel });
  if (busy) return reply('⏳ клип уже делается, секунду');
  const p = parseClipArgs(args);
  if (p.error) return reply(`❌ ${p.error}. Пример: !клип 30с название, !клип -10м название`);
  const st = api.settings || {};
  modSettings = st;
  const duration = p.duration ?? Math.max(CLIP_MIN, Math.min(CLIP_MAX, Number(st.длинаПоУмолчанию) || 30));
  let title = p.title;
  if (!title) {
    if (yes(st.названиеОбязательно ?? 'да')) return reply('❌ нужно название: !клип [время] название');
    title = String(st.названиеПоУмолчанию || 'клип от {user}').replace(/\{user\}/g, session.displayName).slice(0, TITLE_MAX);
  }

  busy = true;
  try {
    const bc = api.broadcaster.helix;
    if (!selfId) {
      const me = await bc.get('/users', {});
      selfId = me?.data?.[0]?.id ?? null;
    }
    if (!selfId || String(selfId) !== String(session.broadcasterId)) {
      return reply('❌ клипы можно делать только на канале стримера, который вошёл в панели');
    }
    const q = (o) => '?' + new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
    let created;
    if (!p.back) {
      const r = await bc.post('/clips' + q({ broadcaster_id: selfId, title, duration }));
      created = r?.data?.[0];
    } else {
      const s = await bc.get('/streams', { user_id: selfId });
      const live = Boolean(s?.data?.[0]);
      const v = await bc.get('/videos', { user_id: selfId, type: 'archive', first: 1 });
      const vod = v?.data?.[0];
      if (!vod) return reply('❌ нет записи стрима — включи сохранение трансляций (VOD) в настройках Twitch');
      const o = vodOffsetFor({ createdAt: vod.created_at, vodDuration: parseVodDuration(vod.duration), live, back: p.back, duration });
      if (o.error) return reply(`❌ ${o.error}`);
      const r = await bc.post('/videos/clips' + q({ editor_id: selfId, broadcaster_id: selfId, vod_id: vod.id, vod_offset: o.offset, duration, title }));
      created = r?.data?.[0];
    }
    if (!created?.id) return reply('❌ Twitch не вернул клип');
    const when = p.back ? ` (${fmtSec(p.back)} назад)` : '';
    const ok = await waitClip(api, created.id);
    const url = ok?.url || `https://clips.twitch.tv/${created.id}`;
    if (ok) return reply(`🎬 «${title}» — ${fmtSec(duration)}${when}: ${url}`);
    return reply(`🎬 клип отправлен, но Twitch пока его не подтвердил (может не создаться): ${url}`);
  } catch (e) {
    const msg = String(e?.message || e);
    api.log(`клип: ${msg.slice(0, 200)}`, 'error');
    if (/404|not.*live|broadcasting/i.test(msg)) return reply('❌ стрим не в эфире — клип с эфира сейчас не сделать (попробуй с «-время»)');
    if (/scope|401|403|unauthor/i.test(msg)) return reply('❌ нет прав: перезайди «как стример» в панели (нужны clips:edit и channel:manage:clips)');
    if (/не выполнен|вход/i.test(msg)) return reply('❌ в панели не выполнен вход «как стример»');
    return reply('❌ не получилось сделать клип, подробности в логе панели');
  } finally {
    busy = false;
  }
}

// доступ и кулдаун берутся из настроек модуля при каждом вызове
Object.defineProperty(clipCommand, 'level', {
  get: () => (LEVELS.includes(String(modSettings.доступ)) ? String(modSettings.доступ) : 'mod'),
});
Object.defineProperty(clipCommand, 'cooldown', {
  get: () => Math.max(0, Math.min(3600, Number(modSettings.кулдаун ?? 30) || 0)),
});

export default {
  name: 'clip',
  description: '🎬 !клип [длина] [-сколько назад] название — клип с эфира или из записи',
  enabled: false,
  settings: {
    доступ: 'mod', // everyone | sub | vip | mod
    кулдаун: 30, // секунд
    длинаПоУмолчанию: 30, // секунд, 5–60
    названиеОбязательно: true, // старые 'да' / 'нет' из data/modules.json тоже понимаются
    названиеПоУмолчанию: 'клип от {user}', // если название необязательно и не указано
  },
  // подписи и виды полей в панели
  settingsMeta: {
    доступ: {
      label: 'кто может',
      options: [['everyone', 'все'], ['sub', 'сабы и выше'], ['vip', 'випы и выше'], ['mod', 'модеры и выше']],
    },
    кулдаун: { label: 'кулдаун, сек' },
    длинаПоУмолчанию: { label: 'длина по умолчанию, сек', hint: 'от 5 до 60 секунд' },
    названиеОбязательно: { label: 'название обязательно', type: 'bool' },
    названиеПоУмолчанию: { label: 'название по умолчанию', hint: '{user} — кто сделал клип; используется, если название необязательно' },
  },
  async start(api) {
    modSettings = api.settings || {};
    selfId = null;
  },
  async stop() {
    busy = false;
  },
  events: {
    // подхватываем правки настроек из панели (доступ/кулдаун читаются до вызова команды)
    'tick': async (_, api) => { modSettings = api.settings || {}; },
  },
  commands: {
    'клип': clipCommand,
    'clip': clipCommand,
  },
};
