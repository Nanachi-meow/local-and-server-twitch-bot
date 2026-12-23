// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * mod-guard — модер снял модерку сам с себя (/unmod свой_ник) → бот возвращает её.
 *
 * Как понимаем «сам с себя»: Twitch шлёт событие channel.moderate с action 'unmod',
 * где moderator_user_id — КТО снял, unmod.user_id — С КОГО сняли. Совпали — значит сам.
 * Если модерку снял стример (или другой человек), модуль ничего не делает.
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
  },
  settingsMeta: {
    писатьВЧат: { label: 'писать в чат, когда модерка возвращена', type: 'bool' },
    текст: { label: 'текст в чат', hint: '{user} — ник модера' },
    исключения: { label: 'кому можно уйти с модерки', hint: 'ники через запятую — их модуль не возвращает' },
  },

  events: {
    async moderate(ev, api) {
      if (ev?.action !== 'unmod') return;
      const target = ev?.unmod ?? {};
      // только «сам с себя»: снявший и снятый — один и тот же человек
      if (!sameId(ev.moderator_user_id, target.user_id)) return;
      const login = String(target.user_login || ev.moderator_user_login || '').toLowerCase();
      const name = String(target.user_name || ev.moderator_user_name || login);

      const skip = String(api.settings?.исключения ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
      if (login && skip.includes(login)) {
        api.log(`🛡 @${login} сам снял с себя модерку — в исключениях, не возвращаю`);
        return;
      }

      const r = await api.broadcaster.helix.post('/moderation/moderators', undefined, {
        broadcaster_id: ev.broadcaster_user_id,
        user_id: target.user_id,
      }).catch((e) => ({ error: e?.message ?? String(e) }));
      if (r?.error) {
        api.log(`🛡 @${login} сам снял с себя модерку, вернуть не вышло — ${whyNotRemodded(r.error)} (Twitch: ${r.error})`, 'warn');
        return;
      }
      // событие не говорит, был ли он главным модером, а API Twitch эту роль не выдаёт — честно пишем
      api.log(`🛡 @${login} сам снял с себя модерку — вернула обычную модерку. Если он был главным модером, эту роль верни руками (API Twitch её не выдаёт)`);
      if (api.settings?.писатьВЧат !== false) {
        const text = String(api.settings?.текст || '').replace(/\{user\}/g, name).trim();
        if (text) await api.say(text.slice(0, 480), { channel: ev.broadcaster_user_login });
      }
    },
  },
};
