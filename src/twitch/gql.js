// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// JS (Node 20+, ESM) — src/twitch/gql.js
// Внутренний (неофициальный) GraphQL Twitch: gql.twitch.tv/gql.
// Публичного Helix-эндпоинта для баллов канала нет, дорога одна — GQL с OAuth-токеном
// бота. Twitch не даёт этот API сторонним приложениям (401 «Authorization token is
// invalid» при любой комбинации client-id), поэтому все сбойные ответы уезжают
// аккуратным { error } — панель честно показывает отказ вместо падения.

const GQL_URL = 'https://gql.twitch.tv/gql';
const GQL_TIMEOUT_MS = 15_000;

/** Логин канала: только [a-z0-9_] — вычищаем всё, что могло бы сломать строку GQL. */
export function sanitizeChannelLogin(raw) {
  return String(raw ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 25);
}

/** Текст ввода награды: трим, без управляющих символов, максимум 500 (лимит поля Twitch). */
export function sanitizeRewardText(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

/** Тело запроса баланса: raw-запрос user(login) → channel → self → communityPoints → balance.
 *  Схема проверена живым запросом (анонимно она отдаёт null — нужен токен бота). */
export function buildPointsBalancePayload({ channelLogin }) {
  const login = sanitizeChannelLogin(channelLogin);
  return {
    query: `query{user(login:"${login}"){id channel{self{communityPoints{balance}}}}}`,
  };
}

/** Извлекает баланс из ответа GQL → число | null. null (аноним/нет данных) ≠ 0. */
export function parsePointsBalance(json) {
  const raw = json?.data?.user?.channel?.self?.communityPoints?.balance;
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** Тело мутации списания награды (raw-запрос с переменными; текст уже санитизирован). */
export function buildRedeemPayload({ channelId, rewardId, inputText }) {
  const ch = String(channelId ?? '').replace(/[^0-9]/g, '');
  const rw = String(rewardId ?? '').replace(/[^0-9a-fA-F-]/g, '');
  return {
    operationName: 'RedeemCustomReward',
    query: 'mutation RedeemCustomReward($input: RedeemCustomRewardInput!){ redeemCustomReward(input: $input){ status } }',
    variables: { input: { channelId: ch, rewardId: rw, textInput: sanitizeRewardText(inputText) } },
  };
}

/** Поиск награды из списка Helix по введённому названию: регистр и пробелы не важны, мусор → null. */
export function findRewardByName(rewards, name) {
  const want = String(name ?? '').trim().toLowerCase();
  if (!want) return null;
  const list = Array.isArray(rewards) ? rewards : [];
  return list.find((r) => r && String(r.title ?? '').trim().toLowerCase() === want) ?? null;
}

/**
 * Планировщик траты: ВСЕ проверки до похода в Twitch, без побочных эффектов.
 * → { ok: true, reward: {id,title,cost}, text } либо { error }.
 * balance = null/не число → отказ: вслепую баллы не списываем.
 */
export function planRedeem({ rewards, rewardName, text, balance }) {
  const want = String(rewardName ?? '').trim();
  if (!want) return { error: 'Набери название награды' };
  const reward = findRewardByName(rewards, want);
  if (!reward) return { error: `Награда «${want}» не найдена на канале — сверь название с Twitch` };
  if (reward.is_enabled === false) return { error: `Награда «${reward.title}» сейчас выключена на канале` };
  const needsInput = Boolean(reward.is_user_input_required);
  const clean = sanitizeRewardText(text);
  if (needsInput && !clean) return { error: `Награде «${reward.title}» нужен текст — заполни поле «текст»` };
  const have = Number(balance);
  // null/undefined — отдельно: Number(null) давал бы 0 и «не хватает баллов» вместо честного «неизвестен»
  if (balance === null || balance === undefined || !Number.isFinite(have)) {
    return { error: 'Баланс бота неизвестен — Twitch не отдал его, списание отменено' };
  }
  const cost = Math.max(0, Math.round(Number(reward.cost) || 0));
  if (cost > have) return { error: `Не хватает баллов: у бота ${have}, а «${reward.title}» стоит ${cost}` };
  return { ok: true, reward: { id: reward.id, title: String(reward.title), cost }, text: needsInput ? clean : '' };
}

/** Человеческий текст HTTP-ошибки GQL (обиднее всего — 401: Twitch не пускает сторонние токены). */
function gqlHttpError(status) {
  if (status === 401) return 'Twitch не принимает токен бота во внутреннем GraphQL (нужен токен официального клиента) — API не даёт';
  if (status === 403) return 'Twitch запретил запрос (403) — API не даёт';
  if (status === 429) return 'Twitch просит притормозить (лимит частоты GraphQL)';
  return `Twitch GraphQL ответил ${status}`;
}

/** POST gql.twitch.tv/gql с таймаутом; сеть/HTTP/GraphQL-ошибки → { error }, не исключение. */
async function gqlPost({ clientId, accessToken, payload }) {
  try {
    const res = await fetch(GQL_URL, {
      method: 'POST',
      headers: {
        'Client-Id': clientId,
        Authorization: `OAuth ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(GQL_TIMEOUT_MS),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { error: gqlHttpError(res.status) };
    if (json?.errors?.length) return { error: `Twitch отклонил запрос: ${json.errors[0].message}` };
    return { json };
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      return { error: `Twitch не ответил за ${GQL_TIMEOUT_MS / 1000} сек` };
    }
    return { error: `Сеть недоступна: ${e?.cause?.message || e?.message || 'неизвестно'}` };
  }
}

/** Баланс баллов канала Twitch у залогиненного бота на канале → { balance } | { error }. */
export async function fetchChannelPointsBalance({ clientId, accessToken, channelLogin }) {
  const login = sanitizeChannelLogin(channelLogin);
  if (!login) return { error: 'Канал не указан' };
  if (!accessToken) return { error: 'Бот не авторизован — войдите через панель' };
  const r = await gqlPost({
    clientId,
    accessToken,
    payload: buildPointsBalancePayload({ channelLogin: login }),
  });
  if (r.error) return r;
  const balance = parsePointsBalance(r.json);
  if (balance === null) return { error: 'Twitch не отдал баланс бота по этому каналу (неофициальный API)' };
  return { balance, channel: login };
}

/** Списание награды баллами канала от имени бота → { ok: true } | { error }. */
export async function redeemCustomReward({ clientId, accessToken, channelId, rewardId, inputText }) {
  if (!channelId || !rewardId) return { error: 'Не хватает данных для списания (канал или награда)' };
  if (!accessToken) return { error: 'Бот не авторизован — войдите через панель' };
  const r = await gqlPost({
    clientId,
    accessToken,
    payload: buildRedeemPayload({ channelId, rewardId, inputText }),
  });
  if (r.error) return r;
  if (!r.json?.data?.redeemCustomReward) {
    return { error: 'Twitch не подтвердил списание награды' };
  }
  return { ok: true };
}
