// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🎯 Сборы: «не только донаты» — сабы, битсы и баллы канала по курсу в ₽.
 *
 * Только то, что конвейер EventSub бота уже получает (index.js → onSubEvent):
 *   • channel.chat.notification — sub / resub / sub_gift / community_sub_gift
 *     (тир 1000/2000/3000 → множитель 1/2/5; Prime = тир 1);
 *   • channel.chat.message с полем cheer.bits — битсы (отдельной подписки
 *     channel.cheer у бота нет, но чат-сообщение чира несёт число битсов);
 *   • channel.channel_points_custom_reward_redemption.add — баллы канала
 *     (приходит, только если выполнен «Вход как стример»).
 * Курс 0 = источник выключен (из коробки выключены все). Чистые функции — selftest.
 */

export const GOAL_SOURCES = ['donation', 'manual', 'sub', 'bits', 'points'];
export const GOAL_RATE_MAX = 100_000;
/** Множитель тира подписки: 1000 → 1, 2000 → 2, 3000 → 5 (как цена тира). */
export const GOAL_SUB_TIER_MULT = Object.freeze({ 1000: 1, 2000: 2, 3000: 5 });

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const rate = (v) => {
  const n = round2(v);
  return n > 0 ? Math.min(GOAL_RATE_MAX, n) : 0;
};

/** Курсы из настроек → нормальная форма (мусор/минус → 0 = выключено). */
export function sanitizeGoalRates(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    subRub: rate(r.subRub),                     // ₽ за одну подписку тира 1 (сабы, ресабы, подарки)
    bitsRubPer100: rate(r.bitsRubPer100),       // ₽ за 100 битсов
    pointsRubPer1000: rate(r.pointsRubPer1000), // ₽ за 1000 баллов канала (стоимость награды)
  };
}

/** Тир подписки строкой/числом → множитель (неизвестное — как тир 1). */
export function subTierMult(tier) {
  return GOAL_SUB_TIER_MULT[String(tier ?? '1000')] ?? 1;
}

/**
 * EventSub-событие → вклад в цель { amount (₽), source, user, detail } или null.
 * Курс 0 у источника — null. Чужие уведомления общего чата (shared_chat_*) не
 * считаются: саб в соседнем канале — не наши деньги. Одиночные sub_gift из
 * «подарка сообществу» (есть community_gift_id) пропускаются — их уже посчитал
 * community_sub_gift целиком (иначе подарок засчитался бы дважды).
 */
export function goalGainFromTwitch(type, event, ratesRaw) {
  const rates = sanitizeGoalRates(ratesRaw);
  const e = event && typeof event === 'object' ? event : {};
  if (type === 'channel.chat.notification') {
    if (!rates.subRub) return null;
    const notice = String(e.notice_type ?? '');
    const user = String(e.chatter_user_name || e.chatter_user_login || '').slice(0, 40);
    const one = (tier) => round2(rates.subRub * subTierMult(tier));
    if (notice === 'sub' && e.sub) {
      return { amount: one(e.sub.sub_tier), source: 'sub', user, detail: 'подписка' };
    }
    if (notice === 'resub' && e.resub) {
      return { amount: one(e.resub.sub_tier), source: 'sub', user, detail: 'продление подписки' };
    }
    if (notice === 'sub_gift' && e.sub_gift) {
      if (e.sub_gift.community_gift_id) return null;
      return { amount: one(e.sub_gift.sub_tier), source: 'sub', user, detail: 'подарочная подписка' };
    }
    if (notice === 'community_sub_gift' && e.community_sub_gift) {
      const count = Math.max(0, Math.min(1000, Math.floor(Number(e.community_sub_gift.total ?? e.community_sub_gift.count) || 0)));
      if (!count) return null;
      return { amount: round2(one(e.community_sub_gift.sub_tier) * count), source: 'sub', user, detail: `${count} подарочных подписок` };
    }
    return null;
  }
  if (type === 'channel.chat.message') {
    const bits = Math.floor(Number(e.cheer?.bits) || 0);
    if (!rates.bitsRubPer100 || !(bits > 0)) return null;
    return { amount: round2((bits * rates.bitsRubPer100) / 100), source: 'bits', user: String(e.chatter_user_name || e.chatter_user_login || '').slice(0, 40), detail: `${bits} битсов` };
  }
  if (type === 'channel.channel_points_custom_reward_redemption.add') {
    const cost = Math.floor(Number(e.reward?.cost) || 0);
    if (!rates.pointsRubPer1000 || !(cost > 0)) return null;
    return { amount: round2((cost * rates.pointsRubPer1000) / 1000), source: 'points', user: String(e.user_name || e.user_login || '').slice(0, 40), detail: `${cost} баллов` };
  }
  return null;
}
