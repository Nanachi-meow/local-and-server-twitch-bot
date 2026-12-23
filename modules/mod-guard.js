// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * mod-guard — модер снял модерку сам с себя (/unmod свой_ник) → бот возвращает её.
 *
 * Как понимаем «сам с себя»: Twitch шлёт событие channel.moderate с action 'unmod',
 * где moderator_user_id — КТО снял, unmod.user_id — С КОГО сняли. Совпали — значит сам.
 * Если модерку снял стример (или другой человек), модуль ничего не делает.
 *
 * Не вышло вернуть сразу (чаще всего он заблокировал стримера — Twitch тогда не даёт
 * назначить его модером) → модуль запоминает его и пробует снова, когда он пишет
 * в чат; паузы между попытками растут: 1, 2, 5, 10, 20, потом раз в 30 минут.
 * Вернули руками — из списка ждущих убирается.
 *
 * Что нужно:
 *   • «Вход как стример» в панели. После включения модуля — ПОВТОРНЫЙ вход: модуль
 *     просит права на чтение событий модерации и на выдачу модерки (channel:manage:moderators).
 *   • Работает только на канале залогиненного стримера.
 *
 * Честно про «главного модера» (Lead Moderator): у Twitch нет публичного API, чтобы
 * назначить главного модера, поэтому бот возвращает только обычную модерку —
 * роль главного стример возвращает руками (модуль напоминает об этом в логе).
 */

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

/** Понятная причина, почему Twitch не дал вернуть модерку (по тексту ошибки Helix). */
export function whyNotRemodded(error) {
  const e = String(error ?? '');
  if (/\b401\b|unauthori|scope|token|не залогинен/i.test(e)) return 'не хватает прав — нужен повторный «Вход как стример»';
  if (/already/i.test(e)) return 'он уже снова модер';
  if (/\bvip\b|\b422\b/i.test(e)) return 'он VIP — Twitch не даёт модерку VIP, сначала сними VIP';
  if (/banned|ban/i.test(e)) return 'он в бане/таймауте на канале';
  if (/cannot be added|block/i.test(e)) return 'Twitch не разрешает: скорее всего он заблокировал тебя (или ты его) — блок через API не обойти, вернуть модерку можно только когда он разблокирует';
  return 'неизвестная причина';
}

export default {
  name: 'mod-guard',
  description: '🛡 модер снял модерку сам с себя — бот возвращает её обратно',
  enabled: false,

  // доп. событие Twitch (подписка токеном стримера, только пока модуль включён)
  twitchEvents: ['channel.moderate'],
  // право выдать модерку обратно (просится при «Входе как стример», только пока модуль включён)
  broadcasterScopes: ['channel:manage:moderators'],

  settings: {
    писатьВЧат: true,
    текст: '@{user}, модерку так просто не сдать 😼 вернула обратно',
    исключения: '', // ники через запятую: им снимать с себя модерку можно
    вернутьПриСообщении: true, // не вышло вернуть сразу (блок и т.п.) → запомнить и пробовать снова, когда он напишет в чат
  },
  settingsMeta: {
    писатьВЧат: { label: 'писать в чат, когда модерка возвращена', type: 'bool' },
    текст: { label: 'текст в чат', hint: '{user} — ник модера' },
    исключения: { label: 'кому можно уйти с модерки', hint: 'ники через запятую — их модуль не возвращает' },
    вернутьПриСообщении: { label: 'не вышло вернуть — запомнить и вернуть, когда он напишет в чат', type: 'bool' },
  },

  events: {
    async moderate(ev, api) {
      // модерку вернули руками (или стример выдал заново) — из «ждущих» убираем
      if (ev?.action === 'mod') {
        const id = ev?.mod?.user_id;
        const wait = { ...(api.store?.get(WAIT_KEY, {}) ?? {}) };
        if (id != null && wait[id]) { delete wait[id]; api.store.set(WAIT_KEY, wait); }
        return;
      }
      if (ev?.action !== 'unmod') return;
      const target = ev?.unmod ?? {};
      // только «сам с себя»: снявший и снятый — один и тот же человек
      if (!sameId(ev.moderator_user_id, target.user_id)) return;
      const login = String(target.user_login || ev.moderator_user_login || '').toLowerCase();
      const name = String(target.user_name || ev.moderator_user_name || login);
      if (isExcluded(api, login)) {
        api.log(`🛡 @${login} сам снял с себя модерку — в исключениях, не возвращаю`);
        return;
      }
      await remod(api, {
        userId: String(target.user_id), login, name,
        broadcasterId: String(ev.broadcaster_user_id), channel: ev.broadcaster_user_login,
      }, 'unmod');
    },

    // запомненный беглец написал в чат → пробуем вернуть; паузы между попытками растут 1→2→5→10→20→30 мин
    async 'chat.message'(m, api) {
      if (api.settings?.вернутьПриСообщении === false) return;
      const id = m?.chatter_user_id;
      const wait = api.store?.get(WAIT_KEY, {}) ?? {};
      const w = id != null ? wait[id] : null;
      if (!w || !sameId(w.broadcasterId, m?.broadcaster_user_id)) return;
      if (isExcluded(api, w.login)) { const c = { ...wait }; delete c[id]; api.store.set(WAIT_KEY, c); return; }
      const now = Date.now();
      if (now - (Number(w.lastTry) || 0) < retryDelay(w.tries)) return;
      api.store.set(WAIT_KEY, { ...wait, [id]: { ...w, lastTry: now } });
      await remod(api, { ...w, name: m?.chatter_user_name || w.name }, 'chat');
    },
  },
};

const WAIT_KEY = 'ждут';     // { userId: { login, name, broadcasterId, channel, since, lastTry } }
const RETRY_MIN = [1, 2, 5, 10, 20, 30]; // пауза после 1-й, 2-й, … неудачи; дальше — раз в 30 минут

/** Сколько ждать до следующей попытки после tries неудач (мс). */
export function retryDelay(tries) {
  const n = Math.max(1, Number(tries) || 1);
  return RETRY_MIN[Math.min(n, RETRY_MIN.length) - 1] * 60_000;
}

const minutes = (ms) => `${Math.round(ms / 60_000)} мин`;

function isExcluded(api, login) {
  const skip = String(api.settings?.исключения ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  return Boolean(login) && skip.includes(String(login).toLowerCase());
}

/** Выдать модерку обратно. Не вышло — запомнить (если включено), вышло/уже модер — забыть. */
async function remod(api, w, why) {
  const r = await api.broadcaster.helix.post('/moderation/moderators', undefined, {
    broadcaster_id: w.broadcasterId,
    user_id: w.userId,
  }).catch((e) => ({ error: e?.message ?? String(e) }));
  const wait = { ...(api.store?.get(WAIT_KEY, {}) ?? {}) };
  if (r?.error) {
    const reason = whyNotRemodded(r.error);
    if (/уже снова модер/.test(reason)) {
      if (wait[w.userId]) { delete wait[w.userId]; api.store.set(WAIT_KEY, wait); }
      if (why === 'unmod') api.log(`🛡 @${w.login} сам снял с себя модерку, но он уже снова модер`);
      return;
    }
    const keep = api.settings?.вернутьПриСообщении !== false;
    if (keep && api.store) {
      const tries = (Number(wait[w.userId]?.tries) || 0) + 1;
      wait[w.userId] = { login: w.login, name: w.name, broadcasterId: w.broadcasterId, channel: w.channel, since: wait[w.userId]?.since ?? Date.now(), lastTry: Date.now(), tries, userId: w.userId };
      api.store.set(WAIT_KEY, wait);
    }
    if (why === 'unmod') {
      api.log(`🛡 @${w.login} сам снял с себя модерку, вернуть не вышло — ${reason} (Twitch: ${r.error})${keep ? '. Запомнила: попробую снова, когда он напишет в чат' : ''}`, 'warn');
    } else {
      const next = retryDelay(wait[w.userId]?.tries);
      api.log(`🛡 @${w.login} написал в чат — модерку всё ещё не вернуть: ${reason}. Следующая попытка — на его сообщении не раньше чем через ${minutes(next)}`, 'warn');
    }
    return;
  }
  if (wait[w.userId]) { delete wait[w.userId]; api.store.set(WAIT_KEY, wait); }
  // событие не говорит, был ли он главным модером, а API Twitch эту роль не выдаёт — честно пишем
  api.log(`🛡 @${w.login} ${why === 'chat' ? 'вернулся в чат' : 'сам снял с себя модерку'} — вернула обычную модерку. Если он был главным модером, эту роль верни руками (API Twitch её не выдаёт)`);
  if (api.settings?.писатьВЧат !== false) {
    const text = String(api.settings?.текст || '').replace(/\{user\}/g, w.name).trim();
    if (text) await api.say(text.slice(0, 480), { channel: w.channel });
  }
}
