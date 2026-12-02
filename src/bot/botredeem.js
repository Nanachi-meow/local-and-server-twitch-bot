// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// JS (Node 20+, ESM) — src/bot/botredeem.js
// Трата баллов канала Twitch от имени бота: ОДИН путь для кнопки панели
// (case 'botredeem' в index.js) и скрытой команды !ботбаллы (bot/commands.js).
// Список наград — Helix токеном «Входа как стример» (видит только владелец канала),
// баланс и списание — внутренний GraphQL Твича токеном бота (twitch/gql.js).

import { fetchChannelPointsBalance, redeemCustomReward, planRedeem } from '../twitch/gql.js';

/** Список наград канала (Helix GET /channel_points/custom_rewards, токен стримера). */
export async function channelRewards(broadcasterHelix, channelId) {
  const json = await broadcasterHelix.call('GET', '/channel_points/custom_rewards', {
    query: { broadcaster_id: channelId },
  });
  return Array.isArray(json?.data) ? json.data : [];
}

/** Список наград строкой для чата: «Награда1 — 100 · Награда2 — 500» (подрезка 480). */
export function formatRewardsList(rewards) {
  return (Array.isArray(rewards) ? rewards : [])
    .filter((r) => r && String(r.title ?? '').trim())
    .map((r) => `${String(r.title).trim()} — ${Math.max(0, Math.round(Number(r.cost) || 0))}`)
    .join(' · ')
    .slice(0, 480);
}

/**
 * Полный путь траты баллов бота: список наград → баланс → план (все проверки
 * до похода в Twitch) → мутация списания → баланс после.
 * → { ok: true, reward: {id,title,cost}, balanceAfter: number|null } | { error }.
 */
export async function redeemBotPoints({ clientId, accessToken, channelLogin, channelId, rewardsHelix, rewardName, text }) {
  if (!accessToken) return { error: 'Бот не авторизован — войдите через панель' };
  let rewards;
  try {
    rewards = await channelRewards(rewardsHelix, channelId);
  } catch (e) {
    return { error: `Списание отменено: список наград не получен (${e.message})` };
  }
  // баланс ДО списания: неизвестен или не хватает — даже не пробуем
  const bal = await fetchChannelPointsBalance({ clientId, accessToken, channelLogin });
  if (bal.error) return { error: `Списание отменено: ${bal.error}` };
  const plan = planRedeem({ rewards, rewardName, text, balance: bal.balance });
  if (plan.error) return { error: plan.error };
  // списание — мутация внутреннего GraphQL от имени бота
  const r = await redeemCustomReward({
    clientId,
    accessToken,
    channelId,
    rewardId: plan.reward.id,
    inputText: plan.text,
  });
  if (r.error) return { error: r.error };
  const after = await fetchChannelPointsBalance({ clientId, accessToken, channelLogin });
  return { ok: true, reward: plan.reward, balanceAfter: after.error ? null : after.balance };
}
