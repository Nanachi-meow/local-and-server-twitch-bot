// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🧹 follower-cleaner — чистка фолловеров-ботов (волны накрученных фоллоу).
 *
 * Как работает:
 *   1. Грузит весь список фолловеров канала (Helix /channels/followers) и данные
 *      их аккаунтов (/users: когда создан, аватарка, описание).
 *   2. Фильтры: когда зафолловил, когда создан аккаунт, «создан и сразу зафолловил»,
 *      ник по шаблону, стандартная аватарка, пустое описание.
 *   3. Удаление: БЛОК и сразу РАЗБЛОК (PUT + DELETE /users/blocks). Блок снимает фоллоу,
 *      разблок нужен, чтобы человек мог зафолловить снова. Другого способа убрать
 *      фолловера у Twitch нет.
 *
 * Удаление БЕЗВОЗВРАТНО — вернуть фоллоу не может даже Twitch. Поэтому:
 *   • сначала предпросмотр «кого удалим», потом подтверждение числом;
 *   • сабы, модеры, VIP, сам стример и ники из «исключений» не трогаются никогда;
 *   • список удалённых пишется в data/module-store/follower-cleaner.json (выгрузка — кнопкой).
 *
 * Интерфейс: страница /m/follower-cleaner (ссылка — в карточке модуля в панели).
 * Нужен «Вход как стример»; после включения модуля — повторный вход (права на чтение
 * фолловеров/сабов/модеров и на блок).
 *
 * Накрученных ЗРИТЕЛЕЙ (онлайн) так не убрать — только фолловеров.
 */
import crypto from 'node:crypto';

export const BLOCK_PATH = '/users/blocks';
const PAGE_SIZE = 100;
const MAX_FOLLOWERS = 200_000;  // предохранитель от бесконечной пагинации
const MAX_REMOVED_LOG = 50_000; // столько записей «кого удалили» держим в хранилище
const PREVIEW_ROWS = 1000;      // строк в таблице предпросмотра

/** Ключ, без которого страницы-действия не работают: чужой сайт не может прочитать нашу страницу и узнать его. */
const PAGE_KEY = crypto.randomBytes(18).toString('hex');

const DEFAULT_AVATAR_RE = /user-default-pictures/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = (v) => {
  const n = typeof v === 'number' ? v : Date.parse(String(v ?? ''));
  return Number.isFinite(n) ? n : null;
};

/** Разбор фильтра из query (строка JSON) → нормализованный объект; мусор отбрасывается. */
export function parseFilter(raw) {
  let f = raw;
  if (typeof raw === 'string') {
    try { f = JSON.parse(raw); } catch { f = {}; }
  }
  if (!f || typeof f !== 'object' || Array.isArray(f)) f = {};
  const out = {};
  for (const k of ['followedFrom', 'followedTo', 'createdFrom', 'createdTo']) {
    const v = ts(f[k]);
    if (v !== null) out[k] = v;
  }
  const gap = Number(f.gapMaxMin);
  if (Number.isFinite(gap) && gap >= 0 && f.gapMaxMin !== '' && f.gapMaxMin !== null) out.gapMaxMin = Math.min(gap, 525_600);
  const name = String(f.name ?? '').trim().slice(0, 200);
  if (name) out.name = name;
  if (f.defaultAvatar === true) out.defaultAvatar = true;
  if (f.emptyBio === true) out.emptyBio = true;
  return out;
}

/** Задан ли хоть один фильтр: «удалить всех подряд» без условий не даём. */
export function filterIsEmpty(f) {
  return Object.keys(f ?? {}).length === 0;
}

/** Ник по шаблону: регулярка без учёта регистра; кривая регулярка → ищем как обычный текст. */
export function nameMatcher(pattern) {
  if (!pattern) return () => true;
  let re;
  try { re = new RegExp(pattern, 'i'); } catch { re = null; }
  if (re) return (s) => re.test(String(s ?? ''));
  const low = pattern.toLowerCase();
  return (s) => String(s ?? '').toLowerCase().includes(low);
}

/** Стандартная аватарка Twitch (нет данных об аккаунте — считаем, что не знаем, → false). */
export function hasDefaultAvatar(u) {
  if (u.profile_image_url === undefined) return false;
  return !u.profile_image_url || DEFAULT_AVATAR_RE.test(u.profile_image_url);
}

/** Подходит ли фолловер под фильтр (все заданные условия сразу — «И»). */
export function matchFollower(u, f, nameTest = nameMatcher(f?.name)) {
  const followed = ts(u.followed_at);
  const created = ts(u.created_at);
  if (f.followedFrom != null && (followed === null || followed < f.followedFrom)) return false;
  if (f.followedTo != null && (followed === null || followed > f.followedTo)) return false;
  if (f.createdFrom != null && (created === null || created < f.createdFrom)) return false;
  if (f.createdTo != null && (created === null || created > f.createdTo)) return false;
  if (f.gapMaxMin != null) {
    if (followed === null || created === null) return false;
    const gapMin = (followed - created) / 60_000;
    if (gapMin < 0 || gapMin > f.gapMaxMin) return false;
  }
  if (f.name && !nameTest(u.user_login) && !nameTest(u.user_name)) return false;
  if (f.defaultAvatar && !hasDefaultAvatar(u)) return false;
  if (f.emptyBio && String(u.description ?? '').trim()) return false;
  return true;
}

/** Ники-исключения из настройки: «@Vasya, petya» → Set(['vasya','petya']). */
export function parseExceptions(s) {
  return new Set(String(s ?? '').split(/[\s,;]+/).map((x) => x.replace(/^@/, '').trim().toLowerCase()).filter(Boolean));
}

/** Почему этого фолловера трогать нельзя (null — можно). */
export function protectReason(u, st, exceptions) {
  const id = String(u.user_id);
  if (st.broadcasterId && id === String(st.broadcasterId)) return 'стример';
  if (st.subs.has(id)) return 'саб';
  if (st.mods.has(id)) return 'модер';
  if (st.vips.has(id)) return 'VIP';
  if (exceptions.has(String(u.user_login ?? '').toLowerCase())) return 'исключение';
  return null;
}

/** Отбор: кто подходит и кого из них защищаем. skip — id, снятые галочкой в таблице. */
export function selectTargets(st, f, exceptions, skip = new Set()) {
  const nameTest = nameMatcher(f.name);
  const targets = [];
  const protectedHits = {};
  for (const u of st.followers) {
    if (!matchFollower(u, f, nameTest)) continue;
    const why = protectReason(u, st, exceptions);
    if (why) { protectedHits[why] = (protectedHits[why] ?? 0) + 1; continue; }
    if (skip.has(String(u.user_id))) continue;
    targets.push(u);
  }
  return { targets, protectedHits };
}

/** Фоллоу по дням (UTC-дата → сколько) — чтобы глазами увидеть «волну». */
export function followsPerDay(followers) {
  const m = new Map();
  for (const u of followers) {
    const t = ts(u.followed_at);
    if (t === null) continue;
    const d = new Date(t).toISOString().slice(0, 10);
    m.set(d, (m.get(d) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

const errText = (e) => String(e?.message ?? e ?? 'ошибка').slice(0, 300);
const needRelogin = (e) => /401|403|scope|unauthor|forbidden|missing/i.test(`${e?.status ?? ''} ${errText(e)}`);

/** Ответ api.broadcaster.helix: { error } (стример не вошёл) → исключение, чтобы обработка была одна. */
function unwrap(res) {
  if (res && typeof res === 'object' && typeof res.error === 'string' && !Array.isArray(res.data)) throw new Error(res.error);
  return res;
}

/** Все страницы Helix-списка. onPage(count) — прогресс. */
async function fetchAll(api, path, query, onPage, limit = MAX_FOLLOWERS) {
  const out = [];
  let after;
  for (let guard = 0; guard < 5000; guard += 1) {
    const res = unwrap(await api.broadcaster.helix.get(path, { ...query, first: PAGE_SIZE, after }));
    const data = Array.isArray(res?.data) ? res.data : [];
    out.push(...data);
    onPage?.(out.length, res?.total);
    after = res?.pagination?.cursor;
    if (!after || !data.length || out.length >= limit) break;
  }
  return out;
}

function freshState() {
  return {
    phase: 'idle',          // idle | loading | ready | removing | error
    error: '',
    warnings: [],
    loaded: 0,
    total: 0,
    loadedAt: 0,
    broadcasterId: '',
    broadcasterLogin: '',
    followers: [],
    subs: new Set(),
    mods: new Set(),
    vips: new Set(),
    queue: null,            // { total, done, failed, stuck, stop }
  };
}

let st = freshState();
let runId = 0; // растёт при stop(): фоновые циклы прошлой жизни сами выходят

/** Загрузка фолловеров + данных аккаунтов + защищённых (сабы/моды/VIP). */
export async function loadAll(api, state = st, myRun = runId) {
  const alive = () => myRun === runId;
  Object.assign(state, freshState(), { phase: 'loading' });
  try {
    const me = unwrap(await api.broadcaster.helix.get('/users', {}));
    const user = me?.data?.[0];
    if (!user?.id) throw new Error('не получилось узнать аккаунт стримера — сделай «Вход как стример» в панели');
    state.broadcasterId = String(user.id);
    state.broadcasterLogin = String(user.login ?? '');
    const bid = state.broadcasterId;

    const follows = await fetchAll(api, '/channels/followers', { broadcaster_id: bid }, (n, total) => {
      state.loaded = n;
      if (Number.isFinite(total)) state.total = total;
    });
    if (!alive()) return state;

    // данные аккаунтов пачками по 100
    const info = new Map();
    for (let i = 0; i < follows.length; i += PAGE_SIZE) {
      if (!alive()) return state;
      const ids = follows.slice(i, i + PAGE_SIZE).map((f) => f.user_id);
      const res = unwrap(await api.broadcaster.helix.get('/users', { id: ids }));
      for (const u of res?.data ?? []) info.set(String(u.id), u);
    }
    state.followers = follows.map((f) => {
      const u = info.get(String(f.user_id));
      return {
        user_id: String(f.user_id),
        user_login: f.user_login,
        user_name: f.user_name,
        followed_at: f.followed_at,
        // аккаунт удалён/забанен Twitch — /users его не отдаёт: данных нет
        created_at: u?.created_at ?? null,
        profile_image_url: u ? (u.profile_image_url ?? '') : undefined,
        description: u?.description ?? '',
        gone: !u,
      };
    });

    // защищённые: ошибка любого списка — предупреждение, а не провал
    const tryList = async (label, path, query, setTo) => {
      try {
        const list = await fetchAll(api, path, query);
        for (const x of list) setTo.add(String(x.user_id));
      } catch (e) {
        state.warnings.push(`${label}: ${errText(e)}${needRelogin(e) ? ' — перезайди «как стример»' : ''}`);
      }
    };
    await tryList('сабы', '/subscriptions', { broadcaster_id: bid }, state.subs);
    await tryList('модеры', '/moderation/moderators', { broadcaster_id: bid }, state.mods);
    await tryList('VIP', '/channels/vips', { broadcaster_id: bid }, state.vips);

    if (!alive()) return state;
    state.loaded = state.followers.length;
    state.total = state.followers.length;
    state.loadedAt = Date.now();
    state.phase = 'ready';
  } catch (e) {
    if (!alive()) return state;
    state.phase = 'error';
    state.error = errText(e) + (needRelogin(e) ? ' — нужен повторный «Вход как стример» (модуль просит новые права)' : '');
    api.log?.(`загрузка: ${state.error}`, 'error');
  }
  return state;
}

/** Блок + разблок одного юзера. → 'ok' | 'stuck' (заблокирован, разблок не прошёл) | бросает (блок не прошёл). */
export async function removeOne(api, userId, { gapMs = 250, sleepFn = sleep } = {}) {
  unwrap(await api.broadcaster.helix.put(BLOCK_PATH, undefined, { target_user_id: userId }));
  await sleepFn(gapMs);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      unwrap(await api.broadcaster.helix.del(BLOCK_PATH, { target_user_id: userId }));
      return 'ok';
    } catch {
      await sleepFn(1000 * (attempt + 1));
    }
  }
  return 'stuck';
}

/** Фоновая очередь удаления. */
export async function runQueue(api, targets, state = st, { pauseMs = 300, sleepFn = sleep, myRun = runId } = {}) {
  const q = { total: targets.length, done: 0, failed: 0, stuck: 0, stop: false, lastError: '' };
  state.queue = q;
  state.phase = 'removing';
  const log = api.store?.get?.('removed', []) ?? [];
  const stuckList = api.store?.get?.('stuck', []) ?? [];
  const gone = new Set();
  for (const u of targets) {
    if (q.stop || myRun !== runId) break;
    try {
      const r = await removeOne(api, u.user_id, { sleepFn });
      if (r === 'stuck') {
        q.stuck += 1;
        stuckList.push({ id: u.user_id, login: u.user_login });
      }
      q.done += 1;
      gone.add(u.user_id);
      log.push({ id: u.user_id, login: u.user_login, followed_at: u.followed_at, created_at: u.created_at, at: new Date().toISOString() });
    } catch (e) {
      q.failed += 1;
      q.lastError = errText(e);
      if (needRelogin(e)) { q.lastError += ' — перезайди «как стример»'; q.stop = true; }
    }
    await sleepFn(pauseMs);
  }
  state.followers = state.followers.filter((u) => !gone.has(u.user_id));
  api.store?.set?.('removed', log.slice(-MAX_REMOVED_LOG));
  api.store?.set?.('stuck', stuckList);
  api.store?.save?.();
  if (myRun === runId) state.phase = 'ready';
  api.log?.(`удалено фолловеров: ${q.done} из ${q.total}${q.failed ? `, ошибок ${q.failed}` : ''}${q.stuck ? `, застряли в блоке ${q.stuck}` : ''}`, q.failed || q.stuck ? 'warn' : 'info');
  return q;
}

/** Повторный разблок тех, у кого он не прошёл. */
export async function unblockStuck(api, { sleepFn = sleep } = {}) {
  const list = api.store?.get?.('stuck', []) ?? [];
  const left = [];
  for (const s of list) {
    try { unwrap(await api.broadcaster.helix.del(BLOCK_PATH, { target_user_id: s.id })); } catch { left.push(s); }
    await sleepFn(200);
  }
  api.store?.set?.('stuck', left);
  api.store?.save?.();
  return { fixed: list.length - left.length, left: left.length };
}

const pickRow = (u) => ({
  id: u.user_id, login: u.user_login, name: u.user_name, followed_at: u.followed_at, created_at: u.created_at,
  defaultAvatar: hasDefaultAvatar(u),
  bio: String(u.description ?? '').slice(0, 80), gone: Boolean(u.gone),
});

const statusJson = (api) => ({
  phase: st.phase, error: st.error, warnings: st.warnings, loaded: st.loaded, total: st.total, loadedAt: st.loadedAt,
  broadcaster: st.broadcasterLogin, followers: st.followers.length,
  protectedCount: { subs: st.subs.size, mods: st.mods.size, vips: st.vips.size },
  queue: st.queue ? { total: st.queue.total, done: st.queue.done, failed: st.queue.failed, stuck: st.queue.stuck, lastError: st.queue.lastError, stopping: st.queue.stop } : null,
  removedTotal: (api.store?.get?.('removed', []) ?? []).length,
  stuck: (api.store?.get?.('stuck', []) ?? []).length,
});

const denied = { status: 403, json: { error: 'нет ключа страницы — открой /m/follower-cleaner заново' } };
const keyOk = (req) => String(req?.query?.k ?? '') === PAGE_KEY;
const skipSet = (s) => new Set(String(s ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d{1,20}$/.test(x)));

/** Страницы-действия (вынесены для тестов). */
export const handlers = {
  status: async (req, api) => (keyOk(req) ? { json: statusJson(api) } : denied),

  load: async (req, api) => {
    if (!keyOk(req)) return denied;
    if (st.phase === 'loading' || st.phase === 'removing') return { status: 409, json: { error: 'уже идёт загрузка или удаление' } };
    loadAll(api).catch(() => {});
    return { json: { ok: true } };
  },

  days: async (req, api) => (keyOk(req) ? { json: { days: followsPerDay(st.followers) } } : denied),

  preview: async (req, api) => {
    if (!keyOk(req)) return denied;
    if (st.phase !== 'ready') return { status: 409, json: { error: 'сначала загрузи фолловеров' } };
    const f = parseFilter(req.query.f);
    if (filterIsEmpty(f)) return { status: 400, json: { error: 'задай хотя бы один фильтр' } };
    const { targets, protectedHits } = selectTargets(st, f, parseExceptions(api.settings?.исключения));
    return { json: { count: targets.length, protectedHits, rows: targets.slice(0, PREVIEW_ROWS).map(pickRow), filter: f } };
  },

  remove: async (req, api) => {
    if (!keyOk(req)) return denied;
    if (st.phase !== 'ready') return { status: 409, json: { error: st.phase === 'removing' ? 'удаление уже идёт' : 'сначала загрузи фолловеров' } };
    const f = parseFilter(req.query.f);
    if (filterIsEmpty(f)) return { status: 400, json: { error: 'задай хотя бы один фильтр' } };
    const { targets } = selectTargets(st, f, parseExceptions(api.settings?.исключения), skipSet(req.query.skip));
    const expect = Number(req.query.expect);
    // защита от рассинхрона: удаляем ровно столько, сколько юзер видел и подтвердил
    if (!Number.isInteger(expect) || expect !== targets.length) {
      return { status: 409, json: { error: `список изменился (сейчас ${targets.length}, подтверждено ${req.query.expect}) — нажми «Показать» ещё раз` } };
    }
    if (!targets.length) return { status: 400, json: { error: 'некого удалять' } };
    const pauseMs = Math.max(100, Math.min(5000, Number(api.settings?.паузаМс ?? 300) || 300));
    runQueue(api, targets, st, { pauseMs }).catch((e) => { st.phase = 'ready'; api.log?.(`удаление: ${errText(e)}`, 'error'); });
    return { json: { ok: true, total: targets.length } };
  },

  stop: async (req) => {
    if (!keyOk(req)) return denied;
    if (st.queue) st.queue.stop = true;
    return { json: { ok: true } };
  },

  unstuck: async (req, api) => {
    if (!keyOk(req)) return denied;
    return { json: await unblockStuck(api) };
  },

  export: async (req, api) => {
    if (!keyOk(req)) return { status: 403, text: 'нет ключа страницы' };
    const log = api.store?.get?.('removed', []) ?? [];
    const lines = ['ник;id;зафолловил;аккаунт создан;удалён', ...log.map((r) => [r.login, r.id, r.followed_at ?? '', r.created_at ?? '', r.at].join(';'))];
    return { text: lines.join('\n') };
  },
};

/** Для тестов: подменить состояние. */
export function _setState(next) { st = Object.assign(freshState(), next); return st; }
export function _getState() { return st; }
export const _pageKey = () => PAGE_KEY;

// ---------------- страница ----------------

function pageHtml() {
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><title>🧹 Чистка фолловеров</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#17141f; --card:#211d2c; --line:#352f45; --text:#ece8f5; --dim:#a59fb8; --acc:#a56cf0; --ok:#3fd18b; --bad:#f0597a; --warn:#f0b35a; }
  * { box-sizing: border-box; }
  body { margin:0; padding:20px; font:14px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--text); }
  h1 { font-size:20px; margin:0 0 4px; }
  .dim { color:var(--dim); }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin:12px 0; }
  .card h2 { font-size:15px; margin:0 0 10px; }
  button { background:var(--acc); color:#fff; border:0; border-radius:7px; padding:7px 14px; font:inherit; cursor:pointer; }
  button.ghost { background:transparent; border:1px solid var(--line); color:var(--text); }
  button.danger { background:var(--bad); }
  button:disabled { opacity:.45; cursor:default; }
  input, select { background:#120f19; color:var(--text); border:1px solid var(--line); border-radius:6px; padding:5px 8px; font:inherit; }
  .grid { display:grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap:10px 18px; }
  .grid label { display:flex; flex-direction:column; gap:3px; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .chk { flex-direction:row !important; align-items:center; gap:8px !important; }
  .bars { display:flex; align-items:flex-end; gap:1px; height:90px; overflow-x:auto; padding-bottom:2px; }
  .bar { min-width:6px; flex:1 0 6px; background:var(--acc); border-radius:2px 2px 0 0; cursor:pointer; opacity:.8; }
  .bar:hover, .bar.spike { opacity:1; }
  .bar.spike { background:var(--warn); }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:4px 6px; border-bottom:1px solid var(--line); white-space:nowrap; }
  td.bio { white-space:normal; color:var(--dim); max-width:260px; }
  .tablewrap { max-height:420px; overflow:auto; }
  .msg { margin-top:8px; }
  .err { color:var(--bad); } .ok { color:var(--ok); } .warn { color:var(--warn); }
  progress { width:100%; height:14px; accent-color: var(--acc); }
  code { background:#120f19; padding:1px 5px; border-radius:4px; }
</style></head><body>
<h1>🧹 Чистка фолловеров</h1>
<div class="dim">Удаляет фолловеров-ботов: блок и сразу разблок. <b class="warn">Безвозвратно</b> — вернуть фоллоу не может даже Twitch. Сабы, модеры, VIP и исключения из настроек модуля не трогаются никогда.</div>

<div class="card">
  <h2>1. Загрузка</h2>
  <div class="row"><button id="load">Загрузить фолловеров</button><span id="st" class="dim"></span></div>
  <div id="warns" class="msg warn"></div>
</div>

<div class="card" id="daysCard" hidden>
  <h2>Фоллоу по дням <span class="dim">(жёлтые — всплески; клик по столбику — подставить этот день в фильтр)</span></h2>
  <div class="bars" id="bars"></div>
  <div class="dim" id="barInfo"></div>
</div>

<div class="card" id="filterCard" hidden>
  <h2>2. Фильтры <span class="dim">(все условия вместе; пустое поле — не учитывается)</span></h2>
  <div class="grid">
    <label>Зафолловил с <input type="datetime-local" id="fFrom"></label>
    <label>Зафолловил по <input type="datetime-local" id="fTo"></label>
    <label>Аккаунт создан с <input type="datetime-local" id="cFrom"></label>
    <label>Аккаунт создан по <input type="datetime-local" id="cTo"></label>
    <label>Зафолловил не позже чем через … минут после создания аккаунта <input type="number" min="0" id="gap" placeholder="например 60"></label>
    <label>Ник (текст или регулярка) <input id="name" placeholder="например ^[a-z]+\\d{4,}$"></label>
    <label class="chk"><input type="checkbox" id="defAva"> стандартная аватарка</label>
    <label class="chk"><input type="checkbox" id="noBio"> пустое описание профиля</label>
  </div>
  <div class="row" style="margin-top:12px"><button id="preview">Показать, кого удалим</button><span id="pvInfo"></span></div>
</div>

<div class="card" id="resCard" hidden>
  <h2>3. Кого удалим <span class="dim">(сними галочку — этого не тронем)</span></h2>
  <div class="tablewrap"><table><thead><tr><th><input type="checkbox" id="all" checked></th><th>ник</th><th>зафолловил</th><th>аккаунт создан</th><th>через</th><th>ава</th><th>описание</th></tr></thead><tbody id="rows"></tbody></table></div>
  <div id="more" class="dim msg"></div>
  <div class="row" style="margin-top:12px"><button class="danger" id="remove">Удалить</button><span id="rmInfo"></span></div>
</div>

<div class="card" id="qCard" hidden>
  <h2>Удаление</h2>
  <progress id="prog" value="0" max="1"></progress>
  <div class="row msg"><span id="qInfo"></span><button class="ghost" id="stop">Остановить</button></div>
</div>

<div class="card">
  <h2>Журнал</h2>
  <div class="row"><span id="logInfo" class="dim"></span>
    <button class="ghost" id="exp">Скачать список удалённых (CSV)</button>
    <button class="ghost" id="unstuck" hidden>Разблокировать застрявших</button></div>
</div>

<script>
const K = ${JSON.stringify(PAGE_KEY)};
const $ = (id) => document.getElementById(id);
const api = async (page, params = {}) => {
  const q = new URLSearchParams({ k: K, ...params });
  const r = await fetch('/m/follower-cleaner/' + page + '?' + q);
  const j = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
  if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
};
const fmt = (s) => s ? new Date(s).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const gapText = (a, b) => {
  if (!a || !b) return '—';
  const m = (Date.parse(a) - Date.parse(b)) / 60000;
  if (m < 60) return Math.round(m) + ' мин';
  if (m < 2880) return Math.round(m / 60) + ' ч';
  return Math.round(m / 1440) + ' дн';
};
const localVal = (id) => { const v = $(id).value; return v ? new Date(v).toISOString() : undefined; };
const toLocalInput = (d) => { const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000); return z.toISOString().slice(0, 16); };
let lastPreview = null;
let timer = null;

function filter() {
  const f = { followedFrom: localVal('fFrom'), followedTo: localVal('fTo'), createdFrom: localVal('cFrom'), createdTo: localVal('cTo') };
  if ($('gap').value !== '') f.gapMaxMin = Number($('gap').value);
  if ($('name').value.trim()) f.name = $('name').value.trim();
  if ($('defAva').checked) f.defaultAvatar = true;
  if ($('noBio').checked) f.emptyBio = true;
  return f;
}

async function refresh() {
  let s;
  try { s = await api('status'); } catch (e) { $('st').textContent = e.message; $('st').className = 'err'; return; }
  const busy = s.phase === 'loading' || s.phase === 'removing';
  $('load').disabled = busy;
  $('load').textContent = s.loadedAt ? 'Загрузить заново' : 'Загрузить фолловеров';
  $('st').className = s.phase === 'error' ? 'err' : 'dim';
  $('st').textContent = s.phase === 'loading' ? ('загружаю… ' + s.loaded + (s.total ? ' из ' + s.total : ''))
    : s.phase === 'error' ? s.error
    : s.loadedAt ? ('фолловеров: ' + s.followers + ' · канал ' + s.broadcaster + ' · защищены: сабов ' + s.protectedCount.subs + ', модеров ' + s.protectedCount.mods + ', VIP ' + s.protectedCount.vips + ' · загружено ' + fmt(s.loadedAt))
    : '';
  $('warns').textContent = (s.warnings || []).map((w) => '⚠ ' + w).join('  ');
  $('filterCard').hidden = !s.loadedAt;
  $('daysCard').hidden = !s.loadedAt;
  $('logInfo').textContent = 'удалено за всё время: ' + s.removedTotal + (s.stuck ? ' · застряли в блоке: ' + s.stuck : '');
  $('unstuck').hidden = !s.stuck;
  if (s.queue) {
    $('qCard').hidden = false;
    $('prog').max = Math.max(1, s.queue.total);
    $('prog').value = s.queue.done + s.queue.failed;
    $('qInfo').textContent = 'удалено ' + s.queue.done + ' из ' + s.queue.total + (s.queue.failed ? ' · ошибок ' + s.queue.failed : '') + (s.queue.stuck ? ' · застряли в блоке ' + s.queue.stuck : '') + (s.queue.lastError ? ' · ' + s.queue.lastError : '') + (s.phase === 'removing' ? '' : ' · готово');
    $('stop').hidden = s.phase !== 'removing';
  }
  if (busy) { clearTimeout(timer); timer = setTimeout(refresh, 1000); }
  if (s.phase === 'ready' && !$('daysCard').dataset.done) { $('daysCard').dataset.done = '1'; drawDays(); }
  return s;
}

async function drawDays() {
  const { days } = await api('days');
  const bars = $('bars');
  bars.textContent = '';
  if (!days.length) return;
  const vals = days.map((d) => d[1]).sort((a, b) => a - b);
  const median = vals[Math.floor(vals.length / 2)] || 1;
  const max = vals[vals.length - 1] || 1;
  for (const [day, n] of days) {
    const b = document.createElement('div');
    b.className = 'bar' + (n >= Math.max(10, median * 5) ? ' spike' : '');
    b.style.height = Math.max(2, Math.round((n / max) * 88)) + 'px';
    b.title = day + ': ' + n;
    b.onmouseenter = () => { $('barInfo').textContent = day + ' — фоллоу: ' + n; };
    b.onclick = () => {
      const start = new Date(day + 'T00:00:00Z');
      $('fFrom').value = toLocalInput(start);
      $('fTo').value = toLocalInput(new Date(start.getTime() + 86400000 - 60000));
      $('barInfo').textContent = 'в фильтр подставлен день ' + day + ' (' + n + ' фоллоу)';
    };
    bars.appendChild(b);
  }
}

$('load').onclick = async () => {
  try { await api('load'); $('daysCard').dataset.done = ''; $('resCard').hidden = true; } catch (e) { alert(e.message); }
  refresh();
};

$('preview').onclick = async () => {
  $('pvInfo').textContent = '';
  try {
    const p = await api('preview', { f: JSON.stringify(filter()) });
    lastPreview = p;
    const tb = $('rows');
    tb.textContent = '';
    for (const r of p.rows) {
      const tr = document.createElement('tr');
      const cells = [null, r.login + (r.name && r.name.toLowerCase() !== r.login ? ' (' + r.name + ')' : '') + (r.gone ? ' · аккаунт удалён' : ''),
        fmt(r.followed_at), fmt(r.created_at), gapText(r.followed_at, r.created_at), r.defaultAvatar ? 'станд.' : '', r.bio];
      cells.forEach((c, i) => {
        const td = document.createElement('td');
        if (i === 0) { const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = true; cb.dataset.id = r.id; td.appendChild(cb); }
        else td.textContent = c;
        if (i === 6) td.className = 'bio';
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    }
    const prot = Object.entries(p.protectedHits || {}).map(([k, v]) => k + ': ' + v).join(', ');
    $('pvInfo').textContent = 'подходит: ' + p.count + (prot ? ' · не тронем (защищены): ' + prot : '');
    $('more').textContent = p.count > p.rows.length ? ('в таблице первые ' + p.rows.length + ' из ' + p.count + ' — удалятся все ' + p.count + ', кроме снятых галочкой') : '';
    $('resCard').hidden = p.count === 0;
    $('all').checked = true;
  } catch (e) { $('pvInfo').textContent = e.message; $('pvInfo').className = 'err'; return; }
  $('pvInfo').className = '';
};

$('all').onchange = () => { for (const cb of $('rows').querySelectorAll('input[type=checkbox]')) cb.checked = $('all').checked; };

$('remove').onclick = async () => {
  if (!lastPreview) return;
  const skip = [...$('rows').querySelectorAll('input[type=checkbox]')].filter((cb) => !cb.checked).map((cb) => cb.dataset.id);
  const n = lastPreview.count - skip.length;
  if (n <= 0) { alert('никто не выбран'); return; }
  const typed = prompt('Удалить ' + n + ' фолловеров БЕЗВОЗВРАТНО?\\nНапиши число ' + n + ', чтобы подтвердить:');
  if (typed === null) return;
  if (String(typed).trim() !== String(n)) { alert('Число не совпало — ничего не удалено'); return; }
  try {
    await api('remove', { f: JSON.stringify(lastPreview.filter), expect: String(n), skip: skip.join(',') });
    $('resCard').hidden = true;
    lastPreview = null;
    $('rmInfo').textContent = '';
  } catch (e) { $('rmInfo').textContent = e.message; $('rmInfo').className = 'err'; }
  refresh();
};

$('stop').onclick = async () => { try { await api('stop'); } catch (e) { alert(e.message); } refresh(); };
$('unstuck').onclick = async () => { try { const r = await api('unstuck'); alert('разблокировано: ' + r.fixed + (r.left ? ', не вышло: ' + r.left : '')); } catch (e) { alert(e.message); } refresh(); };
$('exp').onclick = async () => {
  const r = await fetch('/m/follower-cleaner/export?k=' + K);
  const blob = new Blob(['\\ufeff' + await r.text()], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'удалённые-фолловеры.csv';
  a.click();
};
refresh();
</script></body></html>`;
}

export default {
  name: 'follower-cleaner',
  description: '🧹 чистка фолловеров-ботов: фильтры по дате фоллоу/создания, нику, аватарке → блок+разблок. Страница — ссылка ниже',
  enabled: false,

  // права «Входа как стример» (просятся, только пока модуль включён)
  broadcasterScopes: [
    'moderator:read:followers', // список фолловеров
    'user:manage:blocked_users', // блок/разблок — так Twitch снимает фоллоу
    'channel:read:subscriptions', // сабов не трогаем
    'moderation:read', // модеров не трогаем
  ],

  settings: {
    исключения: '', // ники через запятую — их не трогаем никогда
    паузаМс: 300,   // пауза между удалениями (лимиты Twitch)
  },
  settingsMeta: {
    исключения: { label: 'кого не трогать никогда', hint: 'ники через запятую (сабы, модеры и VIP защищены и так)' },
    паузаМс: { label: 'пауза между удалениями, мс', hint: '100–5000; меньше — быстрее, но легче словить лимит Twitch', type: 'number' },
  },

  async start() {},
  async stop() {
    // выключили модуль / перезагрузка: фоновые циклы выходят, данные в памяти — сбрасываем
    runId += 1;
    if (st.queue) st.queue.stop = true;
    st = freshState();
  },

  pages: {
    '': () => ({ html: pageHtml() }),
    status: (req, api) => handlers.status(req, api),
    load: (req, api) => handlers.load(req, api),
    days: (req, api) => handlers.days(req, api),
    preview: (req, api) => handlers.preview(req, api),
    remove: (req, api) => handlers.remove(req, api),
    stop: (req, api) => handlers.stop(req, api),
    unstuck: (req, api) => handlers.unstuck(req, api),
    export: (req, api) => handlers.export(req, api),
  },
};
