// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import { isSourceOnly } from './shared-chat.js';
import { COMMANDS_FILE, SETTINGS_FILE, loadJson, saveJson } from '../store.js';
import { renderTemplate, fmtDuration, humanizeSince } from './render.js';
import { HelixError } from '../twitch/helix.js';
import { overlay } from './alerts.js';
import { formatQuote, QUOTE_DROPS_DEFAULTS } from './quotes.js';
import { THEME_DEFAULTS } from './chatwidget.js';
import { fetchChannelPointsBalance } from '../twitch/gql.js';
import { channelRewards, formatRewardsList, redeemBotPoints } from './botredeem.js';
import { AGENT_DEFAULTS, parseCategoryAliases, resolveCategoryAlias, pickCategory, sanitizeTitle } from './agent.js';
import { MODULE_WRITER_DEFAULTS } from './module-writer.js';
import { ttsSileroDefaults } from './tts-silero.js';
import { GOAL_CHAT_TEMPLATE_DEFAULT } from './goals.js';
import {
  DEFAULT_CMD_PREFIX, CMD_PREFIX_MAX, prefixError, defaultCmdPrefix, cmdPrefixOf, cmdTriggerOf,
  triggerConflicts, stripCmdPrefix, normalizeTriggerText, collapseMessage, matchTrigger, triggerHead, splitNameArg,
} from './cmd-prefix.js';

export {
  DEFAULT_CMD_PREFIX, CMD_PREFIX_MAX, prefixError, defaultCmdPrefix, cmdPrefixOf, cmdTriggerOf,
  triggerConflicts, stripCmdPrefix, normalizeTriggerText, collapseMessage, matchTrigger, triggerHead, splitNameArg,
};

export const LEVELS = { everyone: 0, sub: 1, vip: 2, mod: 3, broadcaster: 4 };

/** Сколько крутится колесо на оверлее (overlay.html: DUR 5200 мс) + запас — «после остановки». */
export const WHEEL_SPIN_MS = 5600;

/**
 * Текст результата рулетки в чат. chat — settings.wheel.chat; mode — 'reward' | 'command'.
 * Пустой шаблон — прежние тексты (награда: «@ник, 🎡 приз», команда: «🎡 Ник крутил(а) колесо → приз»).
 * Переменные: {user} — имя, {login} — логин, {label} — что выпало. → строка | null (сообщение выключено).
 */
export function wheelResultText(chat, mode, { user = '', login = '', label = '' } = {}) {
  if (chat?.enabled === false) return null;
  const tpl = String(chat?.template ?? '').trim();
  if (!tpl) return mode === 'reward' ? `@${login}, 🎡 ${label}` : `🎡 ${user} крутил(а) колесо → ${label}`;
  return tpl.replaceAll('{user}', user).replaceAll('{login}', login).replaceAll('{label}', label).slice(0, 480);
}

export const RESERVED = new Set([
  'commands', 'help', 'so', 'pin', 'unpin', 'announce', 'uptime', 'game', 'title',
  'followage', 'addcmd', 'editcmd', 'delcmd', 'bot',
  'колесо', 'мем', 'цитата', 'сказать', 'сцена', 'сцены',
  'ср', 'песня', 'очередь', 'скип', 'музыка', 'модеры', 'ботбаллы', 'опрос', 'ставка', 'фоллоу',
]);

const NAME_RE = /^!?[A-Za-zА-Яа-яЁё0-9_\-]{1,32}$/;

/** Ник, для которого существует скрытая команда !ботбаллы (хозяйка бота). */
const BOT_POINTS_OWNER = 'krolik_nya';
/** Скрытая проверка доступа автора бота на канале: пишется целиком, независимо от общего префикса. */
const OWNER_CHECK_TRIGGER = '!!тест';

/** Скрытые встроенные: не светятся в списках (builtinInfo → панель) и не отключаются настройками. */
export const HIDDEN_BUILTINS = new Set(['ботбаллы']);

/** Новые встроенные, которые приходят выключенными: включаются галочкой в панели
 *  (settings.builtins.enabled). Старые встроенные по-прежнему включены, пока их не выключили. */
export const DEFAULT_OFF_BUILTINS = new Set(['опрос', 'ставка']);

/** Twitch-лимиты опросов и ставок (Helix /polls, /predictions). */
export const POLL_LIMITS = { title: 60, choice: 25, minChoices: 2, maxChoices: 5, minSec: 15, maxSec: 1800 };
export const PREDICTION_LIMITS = { title: 45, choice: 25, minChoices: 2, maxChoices: 10, minSec: 30, maxSec: 1800 };

/** 90 → «1 мин 30 с», 120 → «2 мин», 45 → «45 с». */
export function fmtVoteTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return [m ? `${m} мин` : '', s ? `${s} с` : ''].filter(Boolean).join(' ') || '0 с';
}

/**
 * Разбор «[время] Вопрос | вариант | вариант…» для !опрос и !ставка.
 * Время — первым словом: «90», «90с», «2м», «2m», «1м30с». Без времени — defSec.
 * {@return {title, choices, seconds} | {error}}
 */
export function parseVoteArgs(args, limits, defSec = 120) {
  let words = (Array.isArray(args) ? args : []).map(String);
  let seconds = defSec;
  const m = /^(?:(\d{1,4})(?:м|m|мин|min))?(?:(\d{1,4})(?:с|s|сек|sec)?)?$/i.exec(words[0] ?? '');
  if (words.length > 1 && m && (m[1] || m[2])) {
    seconds = Number(m[1] || 0) * 60 + Number(m[2] || 0);
    words = words.slice(1);
  }
  const parts = words.join(' ').split('|').map((x) => x.trim());
  const title = parts.shift() || '';
  const choices = parts.filter(Boolean);
  if (!title) return { error: 'нет вопроса' };
  if (title.length > limits.title) return { error: `вопрос длиннее ${limits.title} символов` };
  if (choices.length < limits.minChoices) return { error: `нужно хотя бы ${limits.minChoices} варианта через |` };
  if (choices.length > limits.maxChoices) return { error: `вариантов больше ${limits.maxChoices}` };
  const long = choices.find((c) => c.length > limits.choice);
  if (long) return { error: `вариант «${long.slice(0, 30)}…» длиннее ${limits.choice} символов` };
  if (seconds < limits.minSec || seconds > limits.maxSec) {
    return { error: `время от ${limits.minSec} с до ${limits.maxSec / 60} мин` };
  }
  return { title, choices, seconds };
}

/** Старый дефолт шаблона !so (до объединения с автошатаутами) — для миграции. */
export const OLD_SO_TEMPLATE = 'Залетайте поддержать {target}: twitch.tv/{target_login} ❤️';
export const ASO_DEFAULT_TEMPLATE = 'Стример {target} у нас в чате! Поддержим: twitch.tv/{target_login} ❤️';
export { ASO_RAID_TEMPLATE } from './events.js';
import { ASO_RAID_TEMPLATE } from './events.js';

/**
 * Текст !so: тот же, что у автошатаута — личный текст человека из списка
 * автошатаутов, иначе «текст по умолчанию» автошатаутов (запрос хозяйки:
 * один текст на оба шатаута; отдельного шаблона !so больше нет).
 */
export function soTemplateFor(settings, login) {
  const want = String(login ?? '').trim().toLowerCase().replace(/^@/, '');
  const aso = settings?.autoShoutouts ?? {};
  const entry = (Array.isArray(aso.users) ? aso.users : []).find((u) => String(u?.login ?? '').toLowerCase() === want);
  const own = entry?.textOff ? '' : String(entry?.text || '').trim(); // «свой текст» выключен → дефолт
  return own || String(aso.defaultTemplate || '').trim() || ASO_DEFAULT_TEMPLATE;
}

/**
 * Миграция: свой шаблон !so (менялся) переезжает в дефолт автошатаутов, если тот
 * пуст или стоит заводской. Иначе null — ничего не трогаем.
 */
export function soMigratedTemplate(stored) {
  const so = String(stored?.so?.template ?? '').trim();
  if (!so || so === OLD_SO_TEMPLATE) return null;
  const aso = String(stored?.autoShoutouts?.defaultTemplate ?? '').trim();
  if (aso && aso !== ASO_DEFAULT_TEMPLATE) return null;
  return so.slice(0, 400);
}

/** Гейт скрытой команды !ботбаллы: ник строго хозяйки (регистр неважен, @ и пробелы срезаются). */
export function botPointsOwner(login) {
  return String(login ?? '').trim().replace(/^@/, '').toLowerCase() === BOT_POINTS_OWNER;
}

/** Роль доступа «фоловеры»: по бейджам не видна — проверяется запросом к Twitch (см. isFollower). */
export const FOLLOWER = 'follower';

/** Допустимое значение уровня/роли доступа (уровни иерархии + «фоловеры»). */
export function isAccessRole(r) {
  return LEVELS[r] !== undefined || r === FOLLOWER;
}

/** Встроенные, у которых первый аргумент — ник: при ответе на сообщение без аргумента цель = автор. */
export const TARGET_BUILTINS = new Set(['so', 'followage', 'фоллоу']);

/** Данные ответа из EventSub (message.reply) → { login, name, userId, messageId } | null. */
export function normalizeReplyTo(r) {
  if (!r || typeof r !== 'object') return null;
  const login = String(r.login ?? r.parent_user_login ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!login) return null;
  return {
    login,
    name: String(r.name ?? r.parent_user_name ?? login).trim() || login,
    userId: String(r.userId ?? r.parent_user_id ?? ''),
    messageId: String(r.messageId ?? r.parent_message_id ?? ''),
    text: String(r.text ?? r.parent_message_body ?? '').slice(0, 500),
  };
}

/** Срезать «@автор » в начале ответа (Twitch добавляет его к тексту reply); регистр/логин/ник не важны. */
export function stripReplyMention(collapsed, reply) {
  const msg = String(collapsed ?? '');
  if (!reply || !msg.startsWith('@')) return msg;
  const sp = msg.indexOf(' ');
  const first = (sp < 0 ? msg : msg.slice(0, sp)).slice(1).toLowerCase();
  if (first !== reply.login && first !== String(reply.name).toLowerCase()) return msg;
  return sp < 0 ? '' : msg.slice(sp + 1);
}

/** Цель команды: явный «@ник» > автор сообщения, на которое ответили > первый аргумент (старое поведение). */
export function targetFromArgs(args = [], reply = null) {
  const a0 = String(args[0] ?? '');
  if (a0.startsWith('@') && a0.length > 1) return a0.slice(1);
  if (reply?.login) return reply.name || reply.login;
  return a0.replace(/^@/, '');
}

const FOLLOW_TTL_OK = 10 * 60_000; // фоловер — кешируем 10 минут
const FOLLOW_TTL_NO = 60_000; // не фоловер / ошибка API — 60 секунд
const FOLLOW_WARN_EVERY = 3_600_000; // предупреждение про сбой проверки — не чаще раза в час

export function levelValue(level) {
  return LEVELS[level] ?? 0;
}

export function userLevel(badges = [], userId, broadcasterId) {
  if (userId && broadcasterId && String(userId) === String(broadcasterId)) return 'broadcaster';
  const sets = new Set((badges || []).map((b) => b.set_id || b.setId || b.id));
  if (sets.has('broadcaster')) return 'broadcaster';
  if (sets.has('moderator') || sets.has('lead_moderator')) return 'mod';
  if (sets.has('vip')) return 'vip';
  if (sets.has('subscriber') || sets.has('founder')) return 'sub';
  return 'everyone';
}

/** 🔨 наказание вызвавшему: нет / мут / бан / «рулетка» (шанс бана, иначе мут). Пустое → null (поля нет). */
export const PUNISH_MAX_SEC = 1_209_600; // таймаут Twitch: максимум 2 недели
export function normalizePunish(p) {
  const kind = ['timeout', 'ban', 'roulette'].includes(p?.kind) ? p.kind : null;
  if (!kind) return null;
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.round(Number(v)) : d);
  const min = Math.max(1, Math.min(PUNISH_MAX_SEC, num(p.min, 60)));
  const max = Math.max(min, Math.min(PUNISH_MAX_SEC, num(p.max, min)));
  const out = { kind };
  if (kind !== 'ban') { out.min = min; out.max = max; }
  if (kind === 'roulette') out.banChance = Math.max(0, Math.min(100, num(p.banChance, 10)));
  if (p.mods === true) out.mods = true; // трогать и модеров (только токеном стримера; бан снимает модерку)
  return out;
}

/** Решить, что выдать: { ban:true } | { seconds } (rnd — для тестов). */
export function rollPunish(p, rnd = Math.random) {
  if (!p) return null;
  if (p.kind === 'ban') return { ban: true };
  if (p.kind === 'roulette' && rnd() * 100 < (p.banChance ?? 0)) return { ban: true };
  const min = p.min ?? 60;
  const max = Math.max(min, p.max ?? min);
  return { seconds: min + Math.floor(rnd() * (max - min + 1)) };
}

/** «5 мин», «1 ч 30 мин», «навсегда» — для {duration}. */
export function fmtPunish(r) {
  if (!r) return '';
  if (r.ban) return 'навсегда';
  let s = Math.max(1, Math.round(r.seconds || 0));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const parts = [];
  if (d) parts.push(`${d} дн`);
  if (h) parts.push(`${h} ч`);
  if (m) parts.push(`${m} мин`);
  if (s && !d) parts.push(`${s} сек`);
  return parts.slice(0, 2).join(' ');
}

function defaultCommands() {
  return [
    {
      name: 'social',
      response: 'Все ссылки — в описании канала! Апни стримеру лайк, если было весело {user}',
      level: 'everyone',
      cooldown: 10,
      enabled: true,
      count: 0,
    },
  ];
}

/**
 * Движок команд: встроенные + кастомные (data/commands.json).
 * Мультиканальный: каждое сообщение несёт broadcasterId канала, ответ уходит в тот же канал.
 */
export class CommandEngine {
  constructor({ helix, auth, logs, settings, state, channels = null }) {
    this.helix = helix;
    this.auth = auth;
    this.logs = logs;
    this.settings = settings; // живой объект настроек (index.js)
    this.state = state;
    this.channels = channels; // реестр каналов: { get(id), loginOf(id) }
    this.ctx = { broadcasterId: null, channel: '' }; // запасной контекст для тестов/панели
    this.custom = (loadJson(COMMANDS_FILE, null) ?? defaultCommands()).map((c) => this.normalizeCommand(c));
    this._cool = new Map();
    this._dirty = false;
    this._editorsCache = new Map(); // broadcasterId → { at, list: user_id[] }: редакторы канала, кеш 10 мин
    this._moderatorsCache = new Map(); // broadcasterId → { at, list }: моды меняются редко, кеш 60с
    this._trigVer = 0; // версия списка кастомных (upsert/remove) — для кеша триггеров
    this._trigIndex = null; // { px, ver, len, heads: первое слово триггера → [команды, длинные первыми] }
    this._followCache = new Map(); // `${broadcasterId}:${userId}` → { ok, until }
    this._followWarnAt = 0;
  }

  // ---------------- префиксы и триггеры ----------------

  /** Общий префикс (settings.commands.defaultPrefix; нет/мусор → «!»). */
  get px() {
    return defaultCmdPrefix(this.settings);
  }

  /** Как в чате вызывается команда заказа музыки (с общим префиксом и переименованием). */
  get songTrigger() {
    return `${this.px}${String(this.settings?.songs?.commandName || 'ср').toLowerCase().replace(/^!/, '')}`;
  }

  /** Имена, занятые встроенными (кастомную так не назвать) — для живой проверки в панели. */
  reservedNames() {
    return [...RESERVED];
  }

  /** Триггер кастомной команды (её префикс или общий + имя). */
  triggerOf(cmd) {
    return cmdTriggerOf(cmd, this.px);
  }

  /**
   * Кастомная команда по началу (схлопнутого) сообщения: триггер может быть из нескольких слов
   * («бот обнять», «!б у кто»). Индекс — по первому слову триггера, кандидаты от длинного к короткому:
   * из подходящих побеждает самый длинный. Кеш: версия списка + общий префикс.
   * {@return { cmd, rest } | null} rest — текст после триггера (аргументы).
   */
  matchCustom(collapsed, { includeDisabled = false } = {}) {
    const px = this.px;
    let idx = this._trigIndex;
    if (!idx || idx.px !== px || idx.ver !== this._trigVer || idx.len !== this.custom.length) {
      const heads = new Map();
      for (const c of this.custom) {
        if (!c.name) continue;
        const t = cmdTriggerOf(c, px);
        const h = triggerHead(t);
        if (!heads.has(h)) heads.set(h, []);
        heads.get(h).push({ t, c });
      }
      // длинные первыми; при равной длине — порядок списка (как раньше find())
      for (const list of heads.values()) list.sort((a, b) => b.t.length - a.t.length);
      idx = this._trigIndex = { px, ver: this._trigVer, len: this.custom.length, heads };
    }
    const msg = String(collapsed ?? '');
    const sp = msg.indexOf(' ');
    const head = (sp < 0 ? msg : msg.slice(0, sp)).toLowerCase();
    for (const { t, c } of idx.heads.get(head) ?? []) {
      if (!includeDisabled && c.enabled === false) continue;
      const rest = matchTrigger(msg, t);
      if (rest !== null) return { cmd: c, rest };
    }
    return null;
  }

  /** Кастомная команда по тому, как её назвали в чате: триггер, «!имя», «<префикс>имя» или просто имя. */
  resolveCustom(token) {
    const t = collapseMessage(token).toLowerCase();
    if (!t) return null;
    const byTrigger = this.matchCustom(t, { includeDisabled: true });
    if (byTrigger && byTrigger.rest === '') return byTrigger.cmd;
    const name = stripCmdPrefix(t, this.px);
    return this.custom.find((c) => c.name === name) ?? null;
  }

  setContext(ctx) {
    Object.assign(this.ctx, ctx);
  }

  setChannels(channels) {
    this.channels = channels;
  }

  setModules(modules) {
    this.modules = modules;
  }

  setQuotes(quotes) {
    this.quotes = quotes;
  }

  setObs(obs) {
    this.obs = obs;
  }

  setSongs(songs) {
    this.songs = songs;
  }

  /** «Вход как стример»: токен+клиент для эндпоинтов, доступных только владельцу канала (!модеры). */
  setBroadcaster(broadcasterAuth, broadcasterHelix) {
    this.broadcasterAuth = broadcasterAuth;
    this.broadcasterHelix = broadcasterHelix;
  }

  // ---------------- хранилище ----------------

  list() {
    return this.custom;
  }

  /** Схема команды: mode (text|variants|roll), needsTarget, rollMin/rollMax, ranges[], chance. Легаси type/action конвертируются. */
  normalizeCommand(cmd) {
    const legacyType = cmd?.type;
    const mode = ['text', 'variants', 'roll'].includes(cmd?.mode)
      ? cmd.mode
      : (legacyType === 'random' ? 'variants' : 'text'); // старые: rp и text -> текст, random -> варианты
    const chance = (cmd?.chance === undefined || cmd?.chance === null || cmd?.chance === '')
      ? 100
      : Math.max(0, Math.min(100, Number.isFinite(Number(cmd.chance)) ? Number(cmd.chance) : 100));
    const rollMin = Number.isFinite(Number(cmd?.rollMin)) ? Number(cmd.rollMin) : 0;
    const rollMax = Number.isFinite(Number(cmd?.rollMax)) ? Number(cmd.rollMax) : 100;
    return {
      name: String(cmd?.name || ''),
      mode,
      allow: [...new Set((Array.isArray(cmd?.allow) ? cmd.allow : [])
        .map((r) => String(r).toLowerCase())
        .filter((r) => isAccessRole(r) && r !== 'broadcaster'))], // строгий набор ролей; пустой = старое правило «уровень и выше»
      // ответ-одиночка (и заглушка для рандом-числа); старое РП-«действие» переезжает сюда
      response: String(cmd?.response || cmd?.action || '').trim().slice(0, 480),
      variants: (Array.isArray(cmd?.variants) ? cmd.variants : [])
        .map((v) => String(v || '').trim().slice(0, 480))
        .filter(Boolean)
        .slice(0, 20),
      rollMin: Math.max(0, Math.min(1_000_000, rollMin)),
      rollMax: Math.max(rollMin, Math.min(1_000_000, Math.max(0, rollMax))),
      ranges: (Array.isArray(cmd?.ranges) ? cmd.ranges : [])
        .map((r) => ({
          from: Math.max(0, Math.min(1_000_000, Math.floor(Number(r?.from) || 0))),
          to: Math.max(0, Math.min(1_000_000, Math.floor(Number(r?.to) || 0))),
          text: String(r?.text || '').trim().slice(0, 480),
        }))
        .filter((r) => r.text && r.to >= r.from)
        .slice(0, 20),
      chance,
      needsTarget: Boolean(cmd?.needsTarget),
      level: (LEVELS[cmd?.level] || cmd?.level === FOLLOWER) ? cmd.level : 'everyone',
      cooldown: Math.max(0, Math.min(3600, Number(cmd?.cooldown) || 0)),
      enabled: cmd?.enabled !== false,
      count: Number(cmd?.count) || 0,
      // свой префикс: только если задан и годный; нет поля = общий префикс (старые команды не меняются)
      ...(typeof cmd?.prefix === 'string' && !prefixError(cmd.prefix) ? { prefix: cmd.prefix } : {}),
      // ответ реплаем на сообщение зрителя: только если включён (нет поля = выкл, старые команды как были)
      ...(cmd?.reply === true ? { reply: true } : {}),
      // 🔗 общий чат: false — команду не вызывают зрители чужих каналов сессии (нет поля = вызывают, как раньше)
      ...(cmd?.fromShared === false ? { fromShared: false } : {}),
      // 🔨 наказание вызвавшему: только если задано (нет поля = обычная команда)
      ...(normalizePunish(cmd?.punish) ? { punish: normalizePunish(cmd.punish) } : {}),
    };
  }

  validateCustom(cmd) {
    const name = String(cmd?.name || '').toLowerCase().replace(/^!/, '');
    if (!NAME_RE.test(`!${name}`)) return { error: 'Имя команды: 1–32 символа, буквы/цифры/_/- (без пробелов)' };
    if (RESERVED.has(name)) return { error: `Имя "${this.px}${name}" зарезервировано за встроенной командой` };
    if (cmd?.prefix !== undefined && cmd?.prefix !== null) {
      const pErr = prefixError(cmd.prefix);
      if (pErr) return { error: pErr };
    }
    let value;
    try {
      value = this.normalizeCommand(cmd);
      value.name = name;
    } catch {
      return { error: 'Команда заполнена криво' };
    }
    if (value.mode === 'variants' && !value.variants.length) {
      return { error: 'Режиму «несколько вариантов» нужен хотя бы один вариант' };
    }
    if (value.mode === 'roll' && !value.response) {
      return { error: 'Режиму «рандом-число» нужен текст-заглушка для чисел вне диапазонов (используй {roll})' };
    }
    if (value.mode === 'text' && !value.response) {
      return { error: 'Нужен текст ответа' };
    }
    return { value };
  }

  upsert(cmd) {
    const check = this.validateCustom(cmd);
    if (check.error) throw new Error(check.error);
    const value = check.value;
    const existing = this.custom.findIndex((c) => c.name === value.name);
    // префикс: поля нет в запросе → остаётся прежний (чат !editcmd, старые клиенты);
    // prefix: null → сброс на общий; строка → свой
    const resetPrefix = Object.prototype.hasOwnProperty.call(cmd ?? {}, 'prefix') && (cmd.prefix === null || cmd.prefix === undefined);
    let next;
    if (existing >= 0) {
      value.count = value.count || this.custom[existing].count || 0; // счётчик не теряется при сохранении из панели
      next = { ...this.custom[existing], ...value };
    } else next = { ...value };
    if (resetPrefix) delete next.prefix;
    // reply: явное false/null в запросе выключает; поля нет — остаётся прежнее
    if (Object.prototype.hasOwnProperty.call(cmd ?? {}, 'reply') && cmd.reply !== true) delete next.reply;
    // fromShared: явное true/null в запросе возвращает «вызывают из общего чата»; поля нет — остаётся прежнее
    if (Object.prototype.hasOwnProperty.call(cmd ?? {}, 'fromShared') && cmd.fromShared !== false) delete next.fromShared;
    // punish: явное «нет» (null/пусто) в запросе снимает наказание; поля нет — остаётся прежнее
    if (Object.prototype.hasOwnProperty.call(cmd ?? {}, 'punish') && !normalizePunish(cmd.punish)) delete next.punish;
    // уникальность триггера: две кастомные не могут вызываться одним и тем же словом
    const px = this.px;
    const trigger = cmdTriggerOf(next, px);
    const clash = this.custom.find((c) => c.name !== next.name && cmdTriggerOf(c, px) === trigger);
    if (clash) throw new Error(`Триггер «${trigger}» уже занят командой «${clash.name}»`);
    const pxN = normalizeTriggerText(px);
    if (trigger.startsWith(pxN) && RESERVED.has(trigger.slice(pxN.length))) {
      throw new Error(`Триггер «${trigger}» занят встроенной командой`);
    }
    if (existing >= 0) this.custom[existing] = next;
    else this.custom.push(next);
    this._trigVer += 1;
    this.save();
    return next;
  }

  remove(name) {
    const key = String(name || '').toLowerCase().replace(/^!/, '');
    const idx = this.custom.findIndex((c) => c.name === key);
    if (idx < 0) throw new Error(`Команда "${this.px}${key}" не найдена`);
    const [removed] = this.custom.splice(idx, 1);
    this._trigVer += 1;
    this.save();
    return removed;
  }

  save() {
    saveJson(COMMANDS_FILE, this.custom);
    this._dirty = false;
  }

  flushCounters() {
    // критик: ошибка файловой системы не должна ронять бота
    if (!this.custom.some((c) => c.count > 0)) return;
    try { saveJson(COMMANDS_FILE, this.custom); } catch {}
    // критик: кулдаун-карта растёт вечно — подметаем протухшие (макс. кулдаун 3600с)
    const cut = Date.now() - 3_600_000;
    for (const [k, ts] of this._cool) if (ts < cut) this._cool.delete(k);
    const now = Date.now();
    for (const [k, v] of this._followCache) if (v.until < now) this._followCache.delete(k);
  }

  /**
   * Решение по доступу без сети: true / false / 'follow' (нужна проверка фоллоу через Twitch).
   * allow (набор ролей) сильнее level (иерархия). Владелец канала может всё. Пустой allow = действует level.
   * «фоловеры» как уровень: между «все» и «сабы» — саб/вип/мод/стример проходят без проверки.
   * «фоловеры» в наборе ролей: пускает любого, кто фолловит (в т.ч. с бейджами).
   */
  accessDecision(cmd, userRole, { builtinName = null } = {}) {
    if (userRole === 'broadcaster') return true;
    // скрытые: единственная проверка — гейт по нику, уже пройден в handleChatMessage
    if (builtinName && HIDDEN_BUILTINS.has(builtinName)) return true;
    let level;
    let allow = null;
    if (builtinName) {
      const b = this.builtins[builtinName] ?? {};
      const ov = this.settings?.builtins?.access?.[builtinName] ?? {};
      level = (isAccessRole(ov.level) && ov.level) ? ov.level : (b.level ?? 'everyone');
      allow = Array.isArray(ov.allow) ? ov.allow : null;
    } else {
      level = cmd?.level ?? 'everyone';
      allow = Array.isArray(cmd?.allow) ? cmd.allow : null;
    }
    if (allow?.length) {
      const set = allow.map(String);
      if (set.includes(userRole)) return true;
      return set.includes(FOLLOWER) ? 'follow' : false;
    }
    if (level === FOLLOWER) return userRole === 'everyone' ? 'follow' : true;
    return levelValue(userRole) >= levelValue(level);
  }

  /** Можно ли (boolean или Promise<boolean> — только когда нужна проверка фоллоу). */
  canUse(cmd, userRole, opts = {}, session = null) {
    const d = this.accessDecision(cmd, userRole, opts);
    if (d !== 'follow') return d;
    return this.isFollower(session?.broadcasterId ?? this.ctx.broadcasterId, session?.userId, session?.login);
  }

  /**
   * Фолловит ли зритель канал: Helix GET /channels/followers (токен бота, скоуп moderator:read:followers;
   * Twitch отдаёт это только модератору канала). Кеш: да — 10 мин, нет/ошибка — 60 с.
   * Ошибка API → не пускаем + одно предупреждение в лог раз в час. Тест из панели (__panel__) в API не ходит.
   */
  async isFollower(broadcasterId, userId, login = '') {
    if (login === '__panel__' || String(userId ?? '') === '0') return true;
    if (!broadcasterId || !userId) return false;
    if (String(broadcasterId) === String(userId)) return true;
    const key = `${broadcasterId}:${userId}`;
    const hit = this._followCache.get(key);
    const now = Date.now();
    if (hit && hit.until > now) return hit.ok;
    let ok = false;
    try {
      ok = Boolean(await this.helix.getFollower({ broadcasterId, userId }));
    } catch (e) {
      ok = false;
      if (now - this._followWarnAt > FOLLOW_WARN_EVERY) {
        this._followWarnAt = now;
        const hint = (e?.status === 401 || e?.status === 403)
          ? 'бот должен быть модератором канала (/mod имя_бота), а вход бота — со скоупом moderator:read:followers (перезайди, если вход старый)'
          : 'Twitch временно не ответил';
        this.logs?.system?.push?.({
          level: 'warn',
          message: `Доступ «фоловеры»: не удалось проверить фоллоу — команда не пускает зрителя. ${hint} (${e?.message ?? 'ошибка'})`,
        });
      }
    }
    this._followCache.set(key, { ok, until: now + (ok ? FOLLOW_TTL_OK : FOLLOW_TTL_NO) });
    return ok;
  }

  // ---------------- обработка сообщений чата ----------------

  /** Обработка сообщения чата. */
  async handleChatMessage({ broadcasterId, userId, login, displayName, text, badges, messageId = null, replyTo = null, fromShared = false } = {}) {
    this.state.counters.messagesSeen = (this.state.counters.messagesSeen || 0) + 1;
    // сообщение нормализуется: края обрезаны, серии пробелов → один пробел (регистр — у аргументов).
    // Ответ (reply) на чужое сообщение: Twitch приклеивает в начало «@автор » — срезаем, иначе
    // «!обнять», отправленное ответом, не совпало бы с триггером
    const reply = normalizeReplyTo(replyTo);
    const msg = stripReplyMention(collapseMessage(text), reply);
    const px = this.px;
    const pxN = normalizeTriggerText(px);
    // кастомные проверяются первыми (у каждой свой префикс, триггер может быть из нескольких слов),
    // встроенные и модульные — по общему префиксу. Быстрый выход для обычных сообщений:
    // первое слово не начало триггера кастомной и сообщение не начинается с общего префикса → не команда
    // скрытая «!!тест» автора бота: есть ли у неё доступ к командам на этом канале.
    // Для всех остальных — обычное сообщение; в общем чате с чужого канала не отвечаем
    if (!fromShared && msg.toLowerCase() === OWNER_CHECK_TRIGGER && botPointsOwner(login)) {
      const bId0 = broadcasterId ?? this.ctx.broadcasterId;
      const why = this.ownerAccessProblem(bId0);
      await this.say({ broadcasterId: bId0, channel: this.channels?.loginOf(bId0) ?? this.ctx.channel, messageId: messageId ? String(messageId) : null, sourceKey: 'cmd:!!тест' },
        why ? `нет — ${why}` : 'да ✅', { reply: true, sourceOnly: true });
      return true;
    }
    const hit = this.matchCustom(msg);
    const custom = hit?.cmd ?? null;
    const startsPx = !custom && (pxN === '' || msg.slice(0, pxN.length).toLowerCase() === pxN);
    if (!custom && !startsPx) return false;
    // 🔗 своя команда с выключенным «срабатывает из общего чата»: зрители чужих каналов сессии её не вызывают
    if (custom && fromShared && custom.fromShared === false) return false;
    if (login === this.auth.tokens?.login) return false; // свои сообщения не обрабатываем
    const bId = broadcasterId ?? this.ctx.broadcasterId;
    const channelLogin = this.channels?.loginOf(bId) ?? this.ctx.channel;
    let name;
    let args;
    if (custom) {
      name = custom.name;
      args = hit.rest ? hit.rest.split(' ') : [];
    } else {
      const parts = msg.slice(pxN.length).split(' ');
      name = (parts[0] || '').toLowerCase();
      args = parts.slice(1);
    }
    if (!name) return false;

    // скрытая !ботбаллы: для всех, кроме хозяйки, команды не существует —
    // тот же молчаливый путь, что у любой неизвестной команды
    if (!custom && name === 'ботбаллы' && !botPointsOwner(login)) return false;

    // команда музыки может быть переименована в панели (settings.songs.commandName) — синоним «ср»
    const songCmd = String(this.settings?.songs?.commandName || 'ср').toLowerCase().replace(/^!/, '');
    const lookup = name !== 'ср' && name === songCmd ? 'ср' : name;
    // порядок: кастомная (панель) > модульная > встроенная. Модуль может перекрыть
    // встроенную своей версией (запрос хозяйки); скрытые встроенные не перекрываются.
    // (при пустом общем префиксе любое первое слово сверяется со списком имён — без сборки builtins)
    this._builtinNames ??= new Set(Object.keys(this.builtins));
    const modCmd = (!custom && this.modules && !HIDDEN_BUILTINS.has(lookup)) ? this.modules.findCommand(name) : null;
    const builtin = (!custom && !modCmd && this._builtinNames.has(lookup) && this.builtinEnabled(lookup)) ? this.builtins[lookup] : null;
    const cmd = custom ?? builtin ?? modCmd;
    if (!cmd) return false;

    const userLevelName = userLevel(badges, userId, bId);
    const session = {
      broadcasterId: bId,
      channel: channelLogin,
      userId,
      login,
      displayName: displayName || login,
      level: userLevelName, // уровень вызвавшего — для субкоманд со своей проверкой прав (!цитата добавить, !ставка открыть)
      messageId: messageId ? String(messageId) : null, // id сообщения зрителя — для ответа реплаем
      replyTo: reply, // команда отправлена ответом на сообщение: { login, name, userId, messageId } | null
      // 🔗 общий чат: ключ галочки «только на своём канале» (settings.sharedChat.sourceOnly['cmd:<имя>'])
      sourceKey: `cmd:${custom ? custom.name : (builtin ? lookup : name)}`,
    };
    // доступ: без сети в обычном случае; запрос к Twitch — только когда нужна проверка «фоловеры»
    let access = this.accessDecision(cmd, userLevelName, { builtinName: builtin ? lookup : null });
    // !опрос / !ставка: кроме уровня из панели пускают ещё редакторов канала и автора бота (см. channelToolsExtra)
    if (access === false && builtin?.editorsToo && await this.channelToolsExtra(bId, userId, login)) access = true;
    if (access === false) return false; // молча игнорируем тех, кому нельзя
    if (access === 'follow' && !(await this.isFollower(bId, userId, login))) return false;

    // кулдаун (кастомные и модульные команды)
    if ((custom || modCmd) && (cmd.cooldown ?? 0) > 0) {
      const key = custom ? `${bId}:${custom.name}:${userId}` : `${bId}:mod:${name}:${userId}`;
      const last = this._cool.get(key) || 0;
      if (Date.now() - last < cmd.cooldown * 1000) return false;
      this._cool.set(key, Date.now());
    }

    this.state.counters.commandsRun = (this.state.counters.commandsRun || 0) + 1;

    if (custom || modCmd) {
      // команда-функция модуля: async (session, args, api) => {} — полный доступ к API
      if (modCmd?.type === 'function') {
        const api = this.modules?.apiFor(modCmd.source, {
          broadcaster_user_id: session.broadcasterId,
          chatter_user_id: session.userId,
          chatter_user_login: session.login,
          chatter_user_name: session.displayName,
          __sourceKey: session.sourceKey, // галочка «только свой канал» этой команды действует и на api.say
        });
        try {
          await modCmd.fn(session, args, api);
        } catch (e) {
          // @логин маскируется sanitize при записи в diag-файл; аргументы — обрезкой
          const argsLine = String(args.join(' ')).trim().slice(0, 80);
          this.logs?.system?.push?.({
            level: 'error',
            message: `Команда «${px}${name}» (модуль «${modCmd.source}») от @${session.login}${argsLine ? ` (args: ${argsLine})` : ''}: ${e.message}`,
            err: e,
          });
          await this.say(session, `Ошибка в команде модуля: ${e.message}`.slice(0, 400));
        }
        return true;
      }
      if (custom) {
        custom.count = (custom.count || 0) + 1;
        this._dirty = true;
      }

      // условие активации: команда про второго пользователя — без @ник только подсказка
      const selfName = session.displayName || session.login;
      const sayOpts = custom?.reply ? { reply: true } : {}; // ↩ ответ реплаем на сообщение зрителя
      // цель: явный @ник сильнее; иначе автор сообщения, на которое ответили; иначе первый аргумент (как раньше)
      const rawTarget = targetFromArgs(args, reply);
      if (cmd.needsTarget && !rawTarget) {
        const how = custom ? this.triggerOf(custom) : `${px}${name}`;
        await this.say(session, `укажи ник: ${how} @ник`, sayOpts);
        return true;
      }

      // шанс срабатывания (для любого режима): не повезло — молчим (кулдаун уже списан)
      const chance = Math.max(0, Math.min(100, Number(cmd.chance ?? 100)));
      if (Math.random() * 100 >= chance) return true;

      const vars = await this.templateVars({ session, args });
      vars.target = rawTarget || selfName; // без аргумента действие на самого себя
      vars.target_login = vars.target.toLowerCase();

      const mode = cmd.mode || 'text';
      let text = '';
      if (mode === 'variants') {
        const list = (cmd.variants || []).filter(Boolean);
        text = list[Math.floor(Math.random() * list.length)] || cmd.response || '';
      } else if (mode === 'roll') {
        const min = Math.max(0, Number(cmd.rollMin ?? 0) || 0);
        const max = Math.max(min, Number(cmd.rollMax ?? 100) || 100);
        const roll = min + Math.floor(Math.random() * (max - min + 1));
        const range = (cmd.ranges || []).find((r) => roll >= r.from && roll <= r.to);
        text = range?.text || cmd.response || '';
        vars.roll = roll;
      } else {
        text = cmd.response || '';
      }
      // 🔨 наказание вызвавшему (мут/бан/рулетка): стримера и модеров не трогаем
      const pun = custom?.punish ? rollPunish(custom.punish) : null;
      // стримера Twitch не даёт наказать никогда; модеров — только если включено «и модеров тоже»
      const lvl = session.level || 'everyone';
      const immune = pun && (lvl === 'broadcaster' || (lvl === 'mod' && custom.punish.mods !== true));
      vars.duration = pun ? (immune ? (lvl === 'broadcaster' ? 'ничего (стримера нельзя)' : 'ничего (модеров не трогаю)') : fmtPunish(pun)) : '';
      await this.say(session, renderTemplate(text, vars), sayOpts);
      if (pun && !immune) await this.punish(session, pun, custom.name);
    } else {
      try {
        // встроенные с ником-целью (!so, !followage): ответ на сообщение без аргумента = цель — его автор
        const runArgs = (reply && !args.length && TARGET_BUILTINS.has(lookup)) ? [`@${reply.login}`] : args;
        await builtin.run(session, runArgs);
      } catch (e) {
        // упавшая встроенная команда раньше уходила молча в humanizeError — теперь ещё и в лог со стеком
        const argsLine = String(args.join(' ')).trim().slice(0, 80);
        this.logs?.system?.push?.({
          level: 'error',
          message: `Встроенная команда «${px}${lookup}» от @${session.login}${argsLine ? ` (args: ${argsLine})` : ''}: ${e.message}`,
          err: e,
        });
        await this.say(session, this.humanizeError(e));
      }
    }
    return true;
  }

  // ---------------- переменные шаблонов ----------------

  async templateVars({ session, args = [], targetLogin = null, extra = {} }) {
    const target = targetLogin ?? (args[0] ? args[0].replace(/^@/, '') : '');
    let vars = {
      user: session.displayName || session.login,
      target,
      target_login: target.toLowerCase(),
      args: args.join(' '),
      channel: session.channel,
      count: 0,
      ...extra,
    };
    try {
      const stream = await this.helix.getStreamByLogin(session.channel);
      vars.uptime = stream ? fmtDuration(Date.now() - Date.parse(stream.started_at)) : 'оффлайн';
      vars.game = stream ? stream.game_name : '—';
      vars.title = stream ? stream.title : '—';
    } catch {
      vars.uptime = '?';
      vars.game = '?';
      vars.title = '?';
    }
    return vars;
  }

  // ---------------- отправка ----------------

  /**
   * Сменить категорию или название канала из чата (!game / !title с аргументом, мод+).
   * Twitch меняет их только токеном самого стримера: нужен «Вход как стример» в панели
   * именно этого канала (со скоупом channel:manage:broadcast). Возвращает строку для чата.
   */
  async setChannelInfo(session, { category, title } = {}) {
    const bc = this.broadcasterAuth?.tokens;
    if (!this.broadcasterHelix || !bc?.userId || String(bc.userId) !== String(session.broadcasterId)) {
      return 'Сменить могу только с «Входом как стример» в панели бота на этом канале 🤷';
    }
    const scopes = Array.isArray(bc.scopes) ? bc.scopes : [];
    if (scopes.length && !scopes.includes('channel:manage:broadcast')) return 'Стримеру нужно перевойти в панели (нет права на смену категории/названия)';
    const fail = (e) => {
      const code = e instanceof HelixError ? e.status : 0;
      this.logs?.system?.push?.({ level: 'warn', message: `!game/!title: Twitch не принял (${e?.message ?? e})` });
      return code === 401 || code === 403 ? 'Twitch не пустил — стримеру нужно перевойти в панели' : 'Twitch не принял изменение 🤷';
    };
    if (title !== undefined) {
      const t = sanitizeTitle(title);
      if (!t) return 'Пустое название 🤷';
      try { await this.broadcasterHelix.call('PATCH', '/channels', { query: { broadcaster_id: String(session.broadcasterId) }, body: { title: t } }); }
      catch (e) { return fail(e); }
      this.helix?._streamCache?.delete?.(String(session.channel ?? '').toLowerCase());
      return `Название: ${t} ✅`;
    }
    const name = String(category ?? '').trim().slice(0, 100);
    if (!name) return 'Укажи категорию 🤷';
    const lookup = resolveCategoryAlias(name, parseCategoryAliases(this.settings?.agent?.categoryAliases)) ?? name;
    let game = null;
    try {
      const exact = await this.helix.call('GET', '/games', { query: { name: lookup } });
      game = exact?.data?.[0]?.id ? exact.data[0] : null;
      if (!game) {
        const found = await this.helix.call('GET', '/search/categories', { query: { query: lookup, first: '10' } });
        const pick = pickCategory(lookup, found?.data ?? []);
        if (!pick.game) {
          return pick.options.length
            ? `Точной категории «${name}» нет, похожие: ${pick.options.map((g) => g.name).join(' · ')}`.slice(0, 400)
            : `Категорию «${name}» на Twitch не нашла 🤷`;
        }
        game = pick.game;
      }
    } catch (e) {
      this.logs?.system?.push?.({ level: 'warn', message: `!game: поиск категории не ответил (${e?.message ?? e})` });
      return 'Twitch не ответил на поиск категории, попробуй ещё раз';
    }
    try { await this.broadcasterHelix.call('PATCH', '/channels', { query: { broadcaster_id: String(session.broadcasterId) }, body: { game_id: String(game.id) } }); }
    catch (e) { return fail(e); }
    this.helix?._streamCache?.delete?.(String(session.channel ?? '').toLowerCase());
    return `Категория: ${game.name} ✅`;
  }

  /** Мут/бан вызвавшего команду (от имени бота: нужна модерка и moderator:manage:banned_users). */
  async punish(session, pun, cmdName) {
    const what = pun.ban ? 'бан' : `мут на ${fmtPunish(pun)}`;
    // модера бот (сам модер) наказать не может — только от имени стримера («Вход как стример»)
    const isMod = session.level === 'mod';
    const bc = this.broadcasterAuth?.tokens;
    const useBc = isMod && this.broadcasterHelix && bc?.userId && String(bc.userId) === String(session.broadcasterId);
    if (isMod && !useBc) {
      this.logs?.system?.push?.({ level: 'warn', message: `Команда «${this.px}${cmdName}»: ${what} модеру @${session.login} не вышел — модеров можно наказывать только через «Вход как стример» в панели` });
      return false;
    }
    const helix = useBc ? this.broadcasterHelix : this.helix;
    const modId = useBc ? bc.userId : this.auth.tokens?.userId;
    if (!modId || !session?.userId) return false;
    try {
      await helix.call('POST', '/moderation/bans', {
        query: { broadcaster_id: session.broadcasterId, moderator_id: modId },
        body: { data: { user_id: String(session.userId), reason: `команда ${this.px}${cmdName}`, ...(pun.ban ? {} : { duration: pun.seconds }) } },
      });
      return true;
    } catch (e) {
      const st = e?.status;
      const why = (st === 401 || st === 403 || /scope|forbidden|unauthorized/i.test(e?.message || ''))
        ? (useBc ? 'перелогинься как стример в панели (нужно право на баны)' : 'боту нужна модерка на канале и перелогин бота в панели')
        : (/already banned/i.test(e?.message || '') ? 'уже в бане' : e.message);
      this.logs?.system?.push?.({ level: 'warn', message: `Команда «${this.px}${cmdName}»: ${what} @${session.login} не вышел — ${why}` });
      return false;
    }
  }

  async say(session, text, { pin = false, reply = false, sourceOnly } = {}) {
    if (!text || !session?.broadcasterId) return;
    await this.helix.sendMessage({
      broadcasterId: session.broadcasterId,
      senderId: this.auth.tokens?.userId,
      text,
      pin,
      // общий чат: явный флаг сильнее галочки команды в панели
      sourceOnly: sourceOnly ?? isSourceOnly(this.settings, session.sourceKey),
      // реплай — только если есть id исходного сообщения (тест из панели шлёт обычным сообщением)
      ...(reply && session.messageId ? { replyParentMessageId: session.messageId } : {}),
    });
  }

  humanizeError(e) {
    if (e instanceof HelixError) {
      if (e.status === 429) return 'Слишком часто — Twitch просит притормозить (шатаут можно раз в 2 минуты, закреп — тоже ограничен)';
      if (e.status === 403) return 'Бот должен быть модератором канала, чтобы это делать (напиши: /mod ' + (this.auth.tokens?.login || 'имя_бота') + ')';
      return `Twitch ответил: ${e.message}`;
    }
    return `Ошибка: ${e.message}`;
  }

  // ---------------- опросы и ставки (!опрос, !ставка) ----------------

  /**
   * Дополнительный доступ к !опрос / !ставка сверх уровня из панели:
   *  • редакторы канала (Helix GET /channels/editors, токен стримера, кеш 10 мин);
   *  • автор бота (BOT_POINTS_OWNER) — по просьбе автора, на любом канале, где команды включены.
   * Это открыто написано в подписи команды и в ДОКУМЕНТАЦИЯ.md: стример видит, кого пускает.
   */
  /** Почему у автора бота нет полного доступа к командам канала (null — всё есть). */
  ownerAccessProblem(broadcasterId) {
    const bc = this.broadcasterAuth?.tokens;
    if (!this.broadcasterHelix || !bc?.userId || String(bc.userId) !== String(broadcasterId ?? '')) return 'стример не вошёл «Входом как стример» (категория/название, опросы не сработают)';
    const scopes = Array.isArray(bc.scopes) ? bc.scopes : [];
    if (scopes.length && !scopes.includes('channel:manage:broadcast')) return 'стримеру нужно перевойти (нет права на категорию/название)';
    return null;
  }

  /** !game/!title с аргументом, добавление/удаление цитат: мод+ или редактор канала / автор бота. */
  async canManageChannel(session) {
    if (levelValue(session?.level || 'everyone') >= levelValue('mod')) return true;
    return this.channelToolsExtra(session?.broadcasterId, session?.userId, session?.login);
  }

  async channelToolsExtra(broadcasterId, userId, login) {
    if (botPointsOwner(login)) return true;
    const list = await this.channelEditors(broadcasterId);
    return list.includes(String(userId ?? ''));
  }

  /** user_id редакторов канала; без «Входа как стример» или скоупа — пустой список. */
  async channelEditors(broadcasterId) {
    const key = String(broadcasterId || '');
    const bc = this.broadcasterAuth?.tokens;
    if (!key || !bc?.userId || String(bc.userId) !== key) return [];
    if (!(Array.isArray(bc.scopes) ? bc.scopes : []).includes('channel:read:editors')) return [];
    const cached = this._editorsCache.get(key);
    if (cached && Date.now() - cached.at < 600_000) return cached.list;
    try {
      const json = await this.broadcasterHelix.call('GET', '/channels/editors', { query: { broadcaster_id: key } });
      const list = (json?.data ?? []).map((e) => String(e.user_id || '')).filter(Boolean);
      this._editorsCache.set(key, { at: Date.now(), list });
      return list;
    } catch {
      return [];
    }
  }

  /** Клиент для опросов/ставок: только токен стримера этого канала с нужным скоупом. {helix}|{error} */
  channelToolsClient(broadcasterId, scope) {
    const bc = this.broadcasterAuth?.tokens;
    if (!this.broadcasterHelix || !bc?.userId) return { error: 'Нужен «Вход как стример» в панели — опросы и ставки Twitch создаёт только от имени стримера' };
    if (String(bc.userId) !== String(broadcasterId)) return { error: 'Опросы и ставки работают только на канале залогиненного стримера' };
    if (!(Array.isArray(bc.scopes) ? bc.scopes : []).includes(scope)) {
      return { error: 'Нужен повторный «Вход как стример» в панели (добавлен доступ к опросам и ставкам)' };
    }
    return { helix: this.broadcasterHelix };
  }

  /** Ошибка Twitch для опросов/ставок → текст в чат. */
  voteError(e) {
    if (e instanceof HelixError) {
      if (e.status === 401) return 'Twitch не принял токен стримера — нужен повторный «Вход как стример»';
      if (e.status === 403) return 'Twitch не разрешил: опросы и ставки есть только у компаньонов и партнёров';
      if (e.status === 429) return 'Слишком часто — Twitch просит притормозить';
      return `Twitch ответил: ${e.message}`;
    }
    return `Ошибка: ${e.message}`;
  }

  // ---------------- модераторы канала (!модеры) ----------------

  /** Список логинов модов канала с кешем 60с. {@return {list: string[], error: string|null}} */
  async channelModerators(broadcasterId) {
    const key = String(broadcasterId || '');
    const cached = this._moderatorsCache.get(key);
    if (cached && Date.now() - cached.at < 60_000) return { list: cached.list, error: null };
    const res = await this._fetchModerators(key);
    // ошибки не кешируем: после перевхода/выдачи мода список должен подхватиться сразу
    if (!res.error) this._moderatorsCache.set(key, { at: Date.now(), list: res.list });
    return res;
  }

  /** Helix GET /moderation/moderators (все страницы по 100). */
  async _listModerators(helixClient, broadcasterId) {
    const all = [];
    let after = null;
    for (let page = 0; page < 5; page += 1) {
      const json = await helixClient.call('GET', '/moderation/moderators', {
        query: { broadcaster_id: broadcasterId, first: 100, ...(after ? { after } : {}) },
      });
      all.push(...(json?.data ?? []));
      after = json?.pagination?.cursor ?? null;
      if (!after) break;
    }
    return all.map((m) => String(m.user_login || '')).filter(Boolean);
  }

  /** Путь 1 — токен стримера («Вход как стример»): сам владелец всегда видит модов своего канала.
   *  Путь 2 — токен бота: работает, если бот сам модератор канала (нужен скоуп в его входе). */
  async _fetchModerators(broadcasterId) {
    if (!broadcasterId) return { list: [], error: 'Канал не определён — где искать модов?' };
    const bcTokens = this.broadcasterAuth?.tokens;
    if (bcTokens?.userId && String(bcTokens.userId) === broadcasterId) {
      const scopes = Array.isArray(bcTokens.scopes) ? bcTokens.scopes : [];
      if (!scopes.includes('moderator:read:moderators')) {
        return { list: [], error: 'Список модов скрыт: нужен повторный «Вход как стример» в панели (добавлен доступ к модераторам канала)' };
      }
      try {
        return { list: await this._listModerators(this.broadcasterHelix, broadcasterId), error: null };
      } catch { /* токен неожиданно не прошёл — пробуем путь бота ниже */ }
    }
    const botScopes = Array.isArray(this.auth?.tokens?.scopes) ? this.auth.tokens.scopes : [];
    if (!botScopes.includes('moderator:read:moderators')) {
      return { list: [], error: 'Список модов скрыт: нужен повторный «Вход как стример» либо повторный вход бота (нет доступа к модераторам канала)' };
    }
    try {
      return { list: await this._listModerators(this.helix, broadcasterId), error: null };
    } catch (e) {
      if (e?.status === 401 || e?.status === 403) {
        return { list: [], error: 'Не вышло: стример не залогинен, а бот не модератор этого канала' };
      }
      return { list: [], error: `Twitch не отдал список модов: ${e?.message ?? 'неизвестная ошибка'}` };
    }
  }

  // ---------------- кручение колеса (общая логика для команды и награды) ----------------

  /** Текст результата рулетки в чат (шаблон из настроек или прежний текст). null — писать не надо. */
  wheelResultText(mode, vars) {
    return wheelResultText(this.settings?.wheel?.chat, mode, vars);
  }

  /** Выбрать сектор по весам. Возвращает { picked, index, sectors } или null. */
  pickWheel() {
    const cfg = this.settings?.wheel ?? {};
    const items = (Array.isArray(cfg.items) ? cfg.items : [])
      .filter((x) => x && String(x.label || '').trim() && Number(x.weight) > 0);
    if (!items.length) return null;
    const total = items.reduce((s, x) => s + Number(x.weight), 0);
    let roll = Math.random() * total;
    let picked = items[items.length - 1];
    let index = items.length - 1;
    for (const [i, it] of items.entries()) {
      roll -= Number(it.weight);
      if (roll <= 0) { picked = it; index = i; break; }
    }
    const colorPalette = ['#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ec4899', '#14b8a6', '#a855f7'];
    const sectors = items.map((it, idx) => ({ label: it.label, weight: Number(it.weight), color: it.color || colorPalette[idx % colorPalette.length] }));
    return { picked, index, sectors };
  }

  /** Кулдаун на юзера (общий для команды/награды). true = можно. */
  wheelCooldownOk(key) {
    const cfg = this.settings?.wheel ?? {};
    const cd = Math.max(0, Math.min(3600, Number(cfg.cooldown) || 0));
    const k = `${key}:wheel`;
    const last = engine._cool.get(k) || 0;
    if (cd && Date.now() - last < cd * 1000) return false;
    if (cd) engine._cool.set(k, Date.now());
    return true;
  }

  // ---------------- встроенные команды ----------------

  /** Встроенная команда включена? (settings.builtins.disabled — список выключенных имён) */
  builtinEnabled(name) {
    if (HIDDEN_BUILTINS.has(String(name))) return true; // скрытые работают всегда — выключить нельзя
    const list = this.settings?.builtins?.disabled;
    const off = Array.isArray(list) && list.map(String).includes(String(name));
    if (DEFAULT_OFF_BUILTINS.has(String(name))) {
      const on = this.settings?.builtins?.enabled;
      return !off && Array.isArray(on) && on.map(String).includes(String(name));
    }
    return !off;
  }

  get builtins() {
    const engine = this;
    return {
      commands: {
        level: 'everyone', label: 'список команд', desc: 'все команды списком',
        async run(session) {
          // как вызывать в чате: кастомные — своим триггером, встроенные и модульные — общим префиксом
          const px = engine.px;
          const names = engine.custom.filter((c) => c.enabled !== false).map((c) => engine.triggerOf(c));
          const modNames = (engine.modules?.commandNames() ?? []).map((n) => `${px}${n}`);
          const songCmd = String(engine.settings?.songs?.commandName || 'ср').toLowerCase().replace(/^!/, '');
          const base = ['so', 'uptime', 'game', 'followage', songCmd]
            .filter((n) => engine.builtinEnabled(n))
            .map((n) => `${px}${n}`);
          const all = [...base, ...names, ...modNames].join(', ');
          await engine.say(session, `Команды: ${all}`.slice(0, 480));
        },
      },
      help: {
        level: 'everyone', label: 'список команд', desc: 'то же, что !commands',
        async run(session, args) { return engine.builtins.commands.run(session, args); },
      },
      uptime: {
        level: 'everyone', label: 'сколько стрим идёт', desc: 'сколько идёт стрим',
        async run(session, args) {
          const vars = await engine.templateVars({ session, args });
          await engine.say(session, vars.uptime === 'оффлайн'
            ? `@${vars.user}, канал сейчас оффлайн 💤`
            : `Стрим идёт уже ${vars.uptime} ⏱`);
        },
      },
      game: {
        level: 'everyone', label: 'что стримится · !game <категория> — сменить (мод+)', desc: 'что сейчас стримится; моды: сменить категорию',
        async run(session, args) {
          if (args.length && await engine.canManageChannel(session)) {
            await engine.say(session, await engine.setChannelInfo(session, { category: args.join(' ') }));
            return;
          }
          const vars = await engine.templateVars({ session, args });
          await engine.say(session, `Сейчас стримится: ${vars.game} | ${vars.title}`);
        },
      },
      title: {
        level: 'everyone', label: 'название стрима · !title <текст> — сменить (мод+)', desc: 'название стрима; моды: сменить название',
        async run(session, args) {
          if (args.length && await engine.canManageChannel(session)) {
            await engine.say(session, await engine.setChannelInfo(session, { title: args.join(' ') }));
            return;
          }
          const vars = await engine.templateVars({ session, args });
          await engine.say(session, `Название стрима: ${vars.title}`);
        },
      },
      so: {
        level: 'mod', label: 'шатаут: !so <ник> (мод+)', desc: 'шатаут стримера',
        async run(session, args) {
          const target = (args[0] || '').replace(/^@/, '');
          if (!target) { await engine.say(session, `Использование: ${engine.px}so <ник стримера>`); return; }
          const user = await engine.helix.getUserByLogin(target);
          if (!user) { await engine.say(session, `Не нашла на Twitch пользователя "${target}" 🤷`); return; }
          try {
            await engine.helix.shoutout({
              fromId: session.broadcasterId,
              toUserId: user.id,
              moderatorId: engine.auth.tokens?.userId,
            });
          } catch (e) {
            await engine.say(session, engine.humanizeError(e));
            return;
          }
          const vars = await engine.templateVars({
            session, args, targetLogin: user.login, extra: { target: user.display_name },
          });
          const template = soTemplateFor(engine.settings, user.login); // общий текст с автошатаутами
          const rendered = renderTemplate(template, vars);
          // оверлей-виджет шатаута: аватарка/баннер + текст (аватар и баннер отдаёт Helix, gif тоже покажется)
          overlay.push({
            kind: 'shoutout',
            channel: session.channel,
            login: user.login,
            user: user.display_name,
            avatar: String(user.profile_image_url || ''),
            banner: String(user.offline_image_url || ''),
            text: rendered,
          });
          await engine.say(session, rendered);
        },
      },
      pin: {
        level: 'mod', label: 'закрепить: !pin <текст> (мод+)', desc: 'закрепить текст',
        async run(session, args) {
          const text = args.join(' ').trim();
          if (!text) { await engine.say(session, `Использование: ${engine.px}pin <текст> — закреплю на 20 минут`); return; }
          try {
            await engine.say(session, text, { pin: true });
          } catch (e) {
            await engine.say(session, engine.humanizeError(e));
          }
        },
      },
      unpin: {
        level: 'mod', label: 'снять закреп (мод+)', desc: 'снять закреп',
        async run(session) {
          try {
            const pinned = await engine.helix.getPinned({
              broadcasterId: session.broadcasterId,
              moderatorId: engine.auth.tokens?.userId,
            });
            if (!pinned?.message_id) { await engine.say(session, 'Сейчас ничего не закреплено'); return; }
            await engine.helix.unpinMessage({
              broadcasterId: session.broadcasterId,
              moderatorId: engine.auth.tokens?.userId,
              messageId: pinned.message_id,
            });
            await engine.say(session, 'Закреп снят ✅');
          } catch (e) {
            await engine.say(session, engine.humanizeError(e));
          }
        },
      },
      announce: {
        level: 'mod', label: 'анонс: !announce <цвет> <текст> (мод+)', desc: 'цветной анонс',
        async run(session, args) {
          const colors = ['blue', 'green', 'orange', 'purple', 'primary'];
          let color = engine.settings.announceColor || 'purple';
          if (args[0] && colors.includes(args[0].toLowerCase())) {
            color = args.shift().toLowerCase();
          }
          const text = args.join(' ').trim();
          if (!text) { await engine.say(session, `Использование: ${engine.px}announce [цвет: blue|green|orange|purple|primary] <текст>`); return; }
          try {
            await engine.helix.announce({
              broadcasterId: session.broadcasterId,
              moderatorId: engine.auth.tokens?.userId,
              text,
              color,
            });
          } catch (e) {
            await engine.say(session, engine.humanizeError(e));
          }
        },
      },
      followage: {
        level: 'everyone', label: 'сколько ты с нами: !followage [ник]', desc: 'сколько ты с нами (точно, до часов)',
        async run(session, args) {
          const targetLogin = (args[0] || session.login).replace(/^@/, '');
          const user = await engine.helix.getUserByLogin(targetLogin);
          if (!user) { await engine.say(session, `Не нашла пользователя "${targetLogin}" 🤷`); return; }
          const follower = await engine.helix.getFollower({
            broadcasterId: session.broadcasterId,
            userId: user.id,
          });
          if (!follower) {
            await engine.say(session, `${user.display_name} ещё не фолловит канал — самое время! 💜`);
            return;
          }
          await engine.say(session, `${user.display_name} с нами уже ${humanizeSince(follower.followed_at)}! 💜`);
        },
      },
      // русский синоним !followage — отдельная строка в панели (можно выключить/дать доступ отдельно)
      фоллоу: {
        level: 'everyone', label: 'сколько ты с нами: !фоллоу [ник]', desc: 'то же, что !followage',
        run(session, args) { return engine.builtins.followage.run(session, args); },
      },

      // ---------- баллы канала removed: награды Twitch не позволяют перекидывать очки программно ----------
      // ---------- колесо (бесплатное: просто случайный исход в оверлей) ----------
      колесо: {
        level: 'everyone', label: 'колесо: !колесо — случайный исход', desc: 'крутить колесо',
        async run(session) {
          const cfg = engine.settings?.wheel ?? {};
          if (cfg.mode === 'off') return;
          if (cfg.mode !== 'command') {
            if (cfg.rewardName) {
              await engine.say(session, `Колесо крутится наградой канала «${cfg.rewardName}» 🎡`);
            }
            return;
          }
          if (cfg.enabled === false) { await engine.say(session, 'Колесо сейчас выключено 🙅'); return; }
          const items = (Array.isArray(cfg.items) ? cfg.items : [])
            .filter((x) => x && String(x.label || '').trim() && Number(x.weight) > 0);
          if (!items.length) { await engine.say(session, 'Колесо не настроено: нет вариантов с весом 🤷'); return; }
          const cd = Math.max(0, Math.min(3600, Number(cfg.cooldown) || 0));
          const key = `${session.broadcasterId}:wheel:${session.userId}`;
          const last = engine._cool.get(key) || 0;
          if (cd && Date.now() - last < cd * 1000) {
            const left = Math.ceil((cd * 1000 - (Date.now() - last)) / 1000);
            await engine.say(session, `@${session.login}, охлади пыл — следующее вращение через ${left} сек`);
            return;
          }
          if (cd) engine._cool.set(key, Date.now());
          const who = session.displayName || session.login;
          const spin = engine.pickWheel();
          if (!spin) { await engine.say(session, 'Колесо не настроено: нет вариантов с весом 🤷'); return; }
          overlay.push({
            kind: 'wheel',
            channel: null,
            user: who,
            text: `${who}: ${spin.picked.label}`,
            label: spin.picked.label,
            index: spin.index,
            sectors: spin.sectors,
          });
          const text = engine.wheelResultText('command', { user: who, login: session.login, label: spin.picked.label });
          if (text) {
            const send = () => (typeof engine.wheelSay === 'function'
              ? engine.wheelSay(session.broadcasterId, text)
              : engine.say(session, text));
            // «после остановки колеса»: не спойлерим результат, пока колесо крутится на оверлее
            if (engine.settings?.wheel?.chat?.afterSpin) setTimeout(() => { Promise.resolve(send()).catch(() => {}); }, WHEEL_SPIN_MS);
            else await send();
          }
        },
      },

      // ---------- мем-алерты (бесплатные) ----------
      мем: {
        level: 'everyone', label: 'мем-алерт: !мем [название]', desc: 'показать мем',
        async run(session, args) {
          const cfg = engine.settings?.memShop ?? {};
          if (cfg.enabled === false) { await engine.say(session, 'Мем-алерты сейчас выключены 🙅'); return; }
          const items = (Array.isArray(cfg.items) ? cfg.items : [])
            .filter((x) => x && x.enabled !== false && String(x.name || '').trim());
          const wanted = String(args[0] ?? '').trim().toLowerCase();
          const item = wanted ? items.find((x) => String(x.name).toLowerCase() === wanted) : null;
          if (!item) {
            const names = items.map((x) => x.name);
            await engine.say(session, `Мемы: ${names.slice(0, 8).join(' · ') || 'пока пусто — заполни data/settings.json'}. Показать: ${engine.px}мем название 🎬`.slice(0, 480));
            return;
          }
          const cd = Math.max(0, Math.min(3600, Number(cfg.cooldown) || 0));
          const key = `${session.broadcasterId}:meme:${session.userId}`;
          const last = engine._cool.get(key) || 0;
          if (cd && Date.now() - last < cd * 1000) {
            const left = Math.ceil((cd * 1000 - (Date.now() - last)) / 1000);
            await engine.say(session, `@${session.login}, мемы не чаще — подожди ${left} сек`);
            return;
          }
          if (cd) engine._cool.set(key, Date.now());
          const who = session.displayName || session.login;
          overlay.push({
            kind: 'meme',
            channel: null,
            user: who,
            text: String(item.text || 'мем 🎉').replaceAll('{user}', who),
            sound: String(item.sound || ''),
          });
          engine.logs?.events?.push?.({ text: `${who} показал(а) мем «${item.name}»` });
          await engine.say(session, `🎬 @${session.login}, мем «${item.name}» полетел в оверлей!`);
        },
      },

      // ---------- говорилка: TTS-фраза в оверлей (бесплатно) ----------
      сказать: {
        level: 'everyone', label: 'TTS-озвучка: !сказать <текст>', desc: 'озвучить текст',
        async run(session, args) {
          const cfg = {
            enabled: true,
            cooldown: 60, // сек между фразами одного зрителя
            blocked: [], // запрещённые слова (по подстроке, без учёта регистра)
            ...(engine.settings?.say ?? {}),
          };
          const text = args.join(' ').trim();
          if (!cfg.enabled) { await engine.say(session, 'Говорилка сейчас выключена 🙅'); return; }
          if (!text) { await engine.say(session, `Использование: ${engine.px}сказать <текст> — озвучу на стриме 🔊`); return; }
          if (text.length > 200) {
            await engine.say(session, `@${session.login}, текст слишком длинный — максимум 200 символов (у тебя ${text.length})`);
            return;
          }
          const lower = text.toLowerCase();
          const bad = (Array.isArray(cfg.blocked) ? cfg.blocked : []).find((w) => w && lower.includes(String(w).toLowerCase()));
          if (bad) {
            await engine.say(session, `@${session.login}, тут запрещённое слово — скажи что-нибудь другое 🤫`);
            return;
          }
          const cd = Math.max(0, Math.min(3600, Number(cfg.cooldown) || 0));
          const key = `${session.broadcasterId}:say:${session.userId}`;
          const last = engine._cool.get(key) || 0;
          if (cd && Date.now() - last < cd * 1000) {
            const left = Math.ceil((cd * 1000 - (Date.now() - last)) / 1000);
            await engine.say(session, `@${session.login}, охлади пыл — следующая фраза через ${left} сек`);
            return;
          }
          if (cd) engine._cool.set(key, Date.now());
          const who = session.displayName || session.login;
          overlay.push({ kind: 'meme', channel: null, user: who, text: `🗣 ${who}: ${text}`, sound: '' });
          await engine.say(session, `🔊 @${session.login}, озвучено`);
        },
      },

      // ---------- музыка: заказы YouTube (бесплатные; за баллы канала — отдельной фазой) ----------
      ср: {
        level: 'everyone', label: 'заказ музыки: !ср <ссылка>', desc: 'заказать песню',
        async run(session, args) {
          if (!engine.songs) { await engine.say(session, 'Плеер не настроен'); return; }
          const cfg = engine.songs.cfg();
          if (!cfg.enabled) { await engine.say(session, 'Музыка сейчас выключена 🎵❌'); return; }
          // способ приёма заказов: редирект только при чистом 'reward';
          // 'command' и 'both' ('наградой и командой') пускают команду дальше
          if (cfg.requestMode === 'reward') {
            const rn = cfg.rewardName || 'заказать песню';
            await engine.say(session, `Заказы музыки — через награду канала «${rn}» за баллы 🎵`);
            return;
          }
          if (!args[0]) {
            const st = engine.songs.state();
            if (!st.current) { await engine.say(session, `Сейчас ничего не играет. Заказ: ${engine.songTrigger} <ссылка на YouTube> 🎵`); return; }
            const q = st.queue.length;
            let line = `🎵 Сейчас: ${st.current.title}`;
            line += q ? ` · в очереди: ${q}` : ' · очередь пустая';
            line += st.paused ? ' · на паузе' : '';
            await engine.say(session, line.slice(0, 480));
            return;
          }
          // кому можно заказывать (стример — всегда; роли/фолловеры/личный список)
          const { requestAllowed } = await import('./songs.js');
          const gate = await requestAllowed(cfg, {
            level: session.level, login: session.login, userId: session.userId,
            broadcasterId: session.broadcasterId, helix: engine.helix,
          });
          if (!gate.ok) {
            const names = { everyone: 'все', sub: 'сабы', vip: 'випы', follower: 'фолловеры', mod: 'моды', broadcaster: 'стример' };
            const roles = (Array.isArray(cfg.allow) ? cfg.allow : []).map((r) => names[r] ?? r).join(', ');
            await engine.say(session, `Заказывать музыку могут: ${roles || 'все'} 🎵`);
            return;
          }
          // кулдаун на юзера между заказами
          const left = engine.songs.orderCooldownLeft(session.login);
          if (left > 0) {
            await engine.say(session, `@${session.login}, следующий заказ через ${left} сек ⏳`);
            return;
          }
          const { parseVideoId } = await import('./songs.js');
          const videoId = parseVideoId(args[0]);
          if (!videoId) { await engine.say(session, `@${session.login}, это не похоже на ссылку YouTube. Пример: ${engine.songTrigger} https://youtu.be/dQw4w9WgXcQ`); return; }
          const r = await engine.songs.add({ videoId, by: session.login, byName: session.displayName });
          if (r.error) {
            if (!r.silent) await engine.say(session, `@${session.login}, ${r.error}`);
            return;
          }
          const pos = r.position === 0 ? 'включаю сейчас! 🎵' : `в очереди на ${r.position}-м месте`;
          await engine.say(session, `🎵 ${r.song.title} — ${pos}`.slice(0, 480));
        },
      },
      песня: {
        level: 'everyone', label: 'то же, что !ср', desc: 'то же, что !ср',
        async run(session, args) { return engine.builtins['ср'].run(session, args); },
      },
      очередь: {
        level: 'everyone', label: 'очередь музыки', desc: 'очередь заказов',
        async run(session) {
          if (!engine.songs) { await engine.say(session, 'Плеер не настроен'); return; }
          const st = engine.songs.state();
          if (!st.queue.length) { await engine.say(session, `Очередь пустая — заказывай: ${engine.songTrigger} <ссылка> 🎵`); return; }
          const list = st.queue.slice(0, 4).map((s, i) => `${i + 1}. ${s.title}`).join(' | ');
          await engine.say(session, `🎵 Очередь (${st.queue.length}): ${list}`.slice(0, 480));
        },
      },
      скип: {
        level: 'mod', label: 'пропустить трек (мод+)', desc: 'скипнуть трек',
        async run(session) {
          if (!engine.songs) { await engine.say(session, 'Плеер не настроен'); return; }
          const r = engine.songs.skip();
          if (r.error) { await engine.say(session, r.error); return; }
          const nextTitle = r.next ? '' : ' (очередь пустая)';
          await engine.say(session, `⏭ Трек скипнут${nextTitle}`);
        },
      },
      музыка: {
        level: 'everyone', label: 'управление: !музыка пауза|прод|стоп (мод+)', desc: 'пауза/стоп музыки',
        async run(session, args) {
          if (!engine.songs) { await engine.say(session, 'Плеер не настроен'); return; }
          const sub = String(args[0] || '').toLowerCase();
          if (!['пауза', 'прод', 'стоп'].includes(sub)) {
            await engine.say(session, `Управление: ${engine.songTrigger} <ссылка> — заказ · ${engine.px}очередь · ${engine.px}скип / ${engine.px}музыка (или ${engine.px}плеер) пауза|прод|стоп (мод+)`);
            return;
          }
          if (levelValue(session.level || 'everyone') < LEVELS.mod) { await engine.say(session, 'Управлять музыкой могут только моды 🛡'); return; }
          const r = engine.songs.control(sub === 'прод' ? 'resume' : sub === 'пауза' ? 'pause' : 'stop');
          if (r.error) { await engine.say(session, r.error); return; }
          await engine.say(session, sub === 'пауза' ? '⏸ Музыка на паузе' : sub === 'прод' ? '▶️ Продолжаем' : '⏹ Музыка остановлена, очередь очищена');
        },
      },
      // запасное имя управления: если настройкой songs.commandName забрали «музыка» у заказа,
      // управление плеером остаётся доступным через !плеер
      плеер: {
        level: 'everyone', label: 'управление: !плеер пауза|прод|стоп (мод+)', desc: 'то же, что !музыка',
        async run(session, args) { return engine.builtins['музыка'].run(session, args); },
      },

      // ---------- цитаты канала ----------
      цитата: {
        level: 'everyone', label: 'цитата: !цитата [N] · поиск · добавить [@автор] (мод+, можно ответом на сообщение) · удалить (мод+)', desc: 'цитаты канала',
        async run(session, args) {
          if (!engine.quotes) { await engine.say(session, 'Цитаты не настроены'); return; }
          const q = engine.quotes;
          const fmt = formatQuote;
          const sub = String(args[0] || '').toLowerCase();
          // добавлять/удалять: мод+, редакторы канала и автор бота (как !опрос); остальным — без сети
          const wantsEdit = sub === 'добавить' || sub === 'удалить' || (!args[0] && session.replyTo?.text);
          const isMod = wantsEdit ? await engine.canManageChannel(session) : levelValue(session.level || 'everyone') >= levelValue('mod');

          // мод/стример ответил на сообщение просто «!цитата» — сохраняем то сообщение (как «добавить»)
          if (!args[0] && isMod && session.replyTo?.text) {
            const rep = session.replyTo;
            const item = q.add(session.login, String(rep.text).trim(), rep.name || rep.login);
            if (item) { await engine.say(session, `Цитата #${item.id} добавлена ✅ (автор: ${item.author})`); return; }
          }
          if (!args[0]) { // случайная
            const item = q.random();
            await engine.say(session, item
              ? fmt(item)
              : `Пока ни одной цитаты 🤷 Моды добавляют: ответом на сообщение ${engine.px}цитата или ${engine.px}цитата добавить <текст>`);
            return;
          }
          if (/^(?:#|№)?\d+$/.test(String(args[0]))) { // по номеру: !цитата 5 / #5 / №5
            const n = Number(String(args[0]).replace(/^(?:#|№)/, ''));
            const item = q.byId(n);
            await engine.say(session, item ? fmt(item) : `Цитаты #${n} нет 🤷`);
            return;
          }
          if (sub === 'поиск') {
            const query = args.slice(1).join(' ').trim();
            if (!query) { await engine.say(session, `Использование: ${engine.px}цитата поиск <текст>`); return; }
            const found = q.search(query).slice(0, 3);
            await engine.say(session, found.length
              ? found.map(fmt).join(' · ').slice(0, 480)
              : `По запросу «${query}» ничего не нашла 🤷`);
            return;
          }
          if (sub === 'добавить') {
            if (!isMod) { await engine.say(session, 'Добавлять цитаты могут только модераторы 🤷'); return; }
            // автор: «!цитата добавить @ник текст», или команда ответом на сообщение —
            // тогда автор = тот, кому ответили, а без текста берётся само его сообщение
            let rest = args.slice(1);
            let author = '';
            if (/^@\S+/.test(String(rest[0] || ''))) { author = String(rest[0]).replace(/^@+/, ''); rest = rest.slice(1); }
            let text = rest.join(' ').trim();
            const rep = session.replyTo;
            if (!author && rep) author = rep.name || rep.login;
            if (!text && rep?.text) text = String(rep.text).trim();
            if (!text) { await engine.say(session, `Использование: ${engine.px}цитата добавить [@автор] <текст> — или ответом на сообщение: ${engine.px}цитата добавить`); return; }
            const item = q.add(session.login, text, author);
            await engine.say(session, `Цитата #${item.id} добавлена ✅${item.author ? ` (автор: ${item.author})` : ''}`);
            return;
          }
          if (sub === 'удалить') {
            if (!isMod) { await engine.say(session, 'Удалять цитаты могут только модераторы 🤷'); return; }
            const target = String(args[1] || '');
            if (!/^\d+$/.test(target)) { await engine.say(session, `Использование: ${engine.px}цитата удалить N`); return; }
            const item = q.remove(Number(target));
            await engine.say(session, item ? `Цитата #${item.id} удалена 🗑` : `Цитаты #${target} нет 🤷`);
            return;
          }
          await engine.say(session, `Использование: ${engine.px}цитата [N] · ${engine.px}цитата поиск <текст> · ${engine.px}цитата добавить [@автор] <текст> (мод+) · ${engine.px}цитата удалить N (мод+)`);
        },
      },

      // ---------- OBS: сцены и источники ----------
      сцена: {
        level: 'mod', label: 'сменить сцену OBS: !сцена <имя> (мод+)', desc: 'сменить сцену OBS',
        async run(session, args) {
          if (!engine.obs) { await engine.say(session, 'OBS-интеграция не настроена'); return; }
          const name = args.join(' ').trim();
          if (!name) {
            let hint = `Использование: ${engine.px}сцена <имя сцены>`;
            try {
              const list = await engine.obs.getSceneList();
              if (list.scenes.length) hint += ` — доступные: ${list.scenes.join(', ')}`;
            } catch { /* OBS недоступен — подсказка и так понятна */ }
            await engine.say(session, hint.slice(0, 480));
            return;
          }
          try {
            await engine.obs.setCurrentProgramScene(name);
            await engine.say(session, `🎬 Сцена переключена: ${name}`);
          } catch (e) {
            let hint = `@${session.login}, не вышло: ${e.message}`;
            try {
              const list = await engine.obs.getSceneList();
              if (list.scenes.length) hint += ` — есть сцены: ${list.scenes.join(', ')}`;
            } catch { /* второй отказ OBS не должен глушить первый ответ */ }
            await engine.say(session, hint.slice(0, 480));
          }
        },
      },
      сцены: {
        level: 'mod', label: 'список сцен OBS (мод+)', desc: 'сцены OBS списком',
        async run(session) {
          if (!engine.obs) { await engine.say(session, 'OBS-интеграция не настроена'); return; }
          try {
            const list = await engine.obs.getSceneList();
            if (!list.scenes.length) { await engine.say(session, 'В OBS нет ни одной сцены 🤷'); return; }
            await engine.say(session, `🎬 Сцены OBS: ${list.scenes.join(', ')}${list.current ? ` — сейчас: ${list.current}` : ''}`.slice(0, 480));
          } catch (e) {
            await engine.say(session, `@${session.login}, не вышло: ${e.message}`);
          }
        },
      },
      addcmd: {
        level: 'mod', label: 'добавить: !addcmd !имя <ответ> (мод+)', desc: 'создать команду',
        async run(session, args) {
          // имя: «!имя», «<общий префикс>имя» (префикс может быть с пробелами) или просто «имя»;
          // новая команда — с общим префиксом
          const { name, rest } = splitNameArg(args.join(' '), engine.px);
          const response = rest.trim();
          if (!name || !response) { await engine.say(session, `Использование: ${engine.px}addcmd ${engine.px}имя <текст ответа>. Пример: ${engine.px}addcmd ${engine.px}соцсети Все ссылки в шапке!`); return; }
          try {
            const saved = engine.upsert({ name, response, level: 'everyone', cooldown: 5 });
            await engine.say(session, `Команда ${engine.triggerOf(saved)} добавлена ✅`);
          } catch (e) {
            await engine.say(session, e.message);
          }
        },
      },
      editcmd: {
        level: 'mod', label: 'изменить: !editcmd !имя <новый ответ> (мод+)', desc: 'изменить команду',
        async run(session, args) {
          // команда — по её триггеру (может быть из нескольких слов) или по имени
          const argText = args.join(' ');
          const byTrig = engine.matchCustom(argText, { includeDisabled: true });
          const split = splitNameArg(argText, engine.px);
          const name = byTrig ? engine.triggerOf(byTrig.cmd) : split.name;
          const response = (byTrig ? byTrig.rest : split.rest).trim();
          if (!name || !response) { await engine.say(session, `Использование: ${engine.px}editcmd ${engine.px}имя <новый текст ответа>`); return; }
          const existing = byTrig?.cmd ?? engine.resolveCustom(split.name);
          if (!existing) { await engine.say(session, `Команды ${name} нет — добавь сначала через ${engine.px}addcmd`); return; }
          try {
            const saved = engine.upsert({ ...existing, response });
            await engine.say(session, `Команда ${engine.triggerOf(saved)} обновлена ✅`);
          } catch (e) {
            await engine.say(session, e.message);
          }
        },
      },
      delcmd: {
        level: 'mod', label: 'удалить: !delcmd !имя (мод+)', desc: 'удалить команду',
        async run(session, args) {
          const argText = args.join(' ');
          const name = argText.trim().toLowerCase();
          if (!name) { await engine.say(session, `Использование: ${engine.px}delcmd ${engine.px}имя`); return; }
          try {
            const byTrig = engine.matchCustom(argText, { includeDisabled: true });
            const found = byTrig?.cmd ?? engine.resolveCustom(name) ?? engine.resolveCustom(splitNameArg(argText, engine.px).name);
            engine.remove(found ? found.name : splitNameArg(argText, engine.px).name);
            await engine.say(session, `Команда ${name} удалена 🗑`);
          } catch (e) {
            await engine.say(session, e.message);
          }
        },
      },
      bot: {
        level: 'everyone', label: 'кто я', desc: 'кто такой бот',
        async run(session) {
          await engine.say(session, 'Я локальный бот, работаю с ПК стримера. Ссылка на проект — https://github.com/Nanachi-meow/local-and-server-twitch-bot');
        },
      },
      модеры: {
        level: 'mod', label: 'пинг всех модов: !модеры (мод+)', desc: 'список модераторов канала',
        async run(session) {
          const res = await engine.channelModerators(session.broadcasterId);
          if (res.error) { await engine.say(session, res.error); return; }
          if (!res.list.length) { await engine.say(session, 'На канале нет модераторов'); return; }
          const names = res.list.map((l) => `@${l}`).join(' ');
          await engine.say(session, `Моды канала: ${names}`.slice(0, 480));
        },
      },

      // ---------- опросы и ставки Twitch (токен стримера; выключены, пока не включат в панели) ----------
      опрос: {
        level: 'mod', editorsToo: true,
        label: 'опрос: !опрос [время] вопрос | вариант | вариант (мод+)',
        desc: 'опрос Twitch: создать, !опрос стоп, !опрос отмена',
        async run(session, args) {
          const px = engine.px;
          const c = engine.channelToolsClient(session.broadcasterId, 'channel:manage:polls');
          if (c.error) { await engine.say(session, c.error); return; }
          const bId = String(session.broadcasterId);
          const sub = String(args[0] ?? '').toLowerCase();
          try {
            if (sub === 'стоп' || sub === 'отмена') {
              const json = await c.helix.call('GET', '/polls', { query: { broadcaster_id: bId, first: 1 } });
              const poll = json?.data?.[0];
              if (!poll || poll.status !== 'ACTIVE') { await engine.say(session, 'Сейчас нет активного опроса'); return; }
              // TERMINATED — итоги видны зрителям; ARCHIVED — опрос просто убирается
              const status = sub === 'стоп' ? 'TERMINATED' : 'ARCHIVED';
              await c.helix.call('PATCH', '/polls', { body: { broadcaster_id: bId, id: poll.id, status } });
              if (sub === 'отмена') { await engine.say(session, 'Опрос отменён'); return; }
              const top = [...(poll.choices ?? [])].sort((a, b) => (b.votes || 0) - (a.votes || 0));
              const line = top.map((ch) => `${ch.title}: ${ch.votes || 0}`).join(', ');
              await engine.say(session, `Опрос завершён. ${line}`.slice(0, 480));
              return;
            }
            const p = parseVoteArgs(args, POLL_LIMITS, 120);
            if (p.error) {
              await engine.say(session, `Не вышло: ${p.error}. Пример: ${px}опрос 2м Что играем? | Хоррор | Инди | Ритм`);
              return;
            }
            await c.helix.call('POST', '/polls', {
              body: { broadcaster_id: bId, title: p.title, choices: p.choices.map((t) => ({ title: t })), duration: p.seconds },
            });
            await engine.say(session, `Опрос запущен на ${fmtVoteTime(p.seconds)}: ${p.title}`.slice(0, 480));
          } catch (e) {
            await engine.say(session, engine.voteError(e));
          }
        },
      },
      ставка: {
        level: 'mod', editorsToo: true,
        label: 'ставка: !ставка [время] вопрос | исход | исход (мод+)',
        desc: 'ставка Twitch: создать, !ставка закрыть, !ставка итог <номер>, !ставка отмена',
        async run(session, args) {
          const px = engine.px;
          const c = engine.channelToolsClient(session.broadcasterId, 'channel:manage:predictions');
          if (c.error) { await engine.say(session, c.error); return; }
          const bId = String(session.broadcasterId);
          const sub = String(args[0] ?? '').toLowerCase();
          try {
            if (['закрыть', 'итог', 'отмена'].includes(sub)) {
              const json = await c.helix.call('GET', '/predictions', { query: { broadcaster_id: bId, first: 1 } });
              const pr = json?.data?.[0];
              if (!pr || !['ACTIVE', 'LOCKED'].includes(pr.status)) { await engine.say(session, 'Сейчас нет открытой ставки'); return; }
              const outcomes = pr.outcomes ?? [];
              if (sub === 'закрыть') {
                if (pr.status === 'LOCKED') { await engine.say(session, 'Приём ставок уже закрыт'); return; }
                await c.helix.call('PATCH', '/predictions', { body: { broadcaster_id: bId, id: pr.id, status: 'LOCKED' } });
                await engine.say(session, `Приём ставок закрыт. Итог: ${px}ставка итог <номер>`);
                return;
              }
              if (sub === 'отмена') {
                await c.helix.call('PATCH', '/predictions', { body: { broadcaster_id: bId, id: pr.id, status: 'CANCELED' } });
                await engine.say(session, 'Ставка отменена, баллы вернутся зрителям');
                return;
              }
              // итог: номер исхода (1..N) или его название
              const want = args.slice(1).join(' ').trim();
              const n = Number(want);
              const win = (Number.isInteger(n) && n >= 1 && n <= outcomes.length)
                ? outcomes[n - 1]
                : outcomes.find((o) => String(o.title).toLowerCase() === want.toLowerCase());
              if (!win) {
                const list = outcomes.map((o, i) => `${i + 1}) ${o.title}`).join(' ');
                await engine.say(session, `Какой исход победил? ${px}ставка итог <номер>: ${list}`.slice(0, 480));
                return;
              }
              await c.helix.call('PATCH', '/predictions', {
                body: { broadcaster_id: bId, id: pr.id, status: 'RESOLVED', winning_outcome_id: win.id },
              });
              await engine.say(session, `Ставка завершена, победил исход «${win.title}» 🎉`.slice(0, 480));
              return;
            }
            const p = parseVoteArgs(args, PREDICTION_LIMITS, 120);
            if (p.error) {
              await engine.say(session, `Не вышло: ${p.error}. Пример: ${px}ставка 1м Пройдём босса? | Да | Нет`);
              return;
            }
            await c.helix.call('POST', '/predictions', {
              body: { broadcaster_id: bId, title: p.title, outcomes: p.choices.map((t) => ({ title: t })), prediction_window: p.seconds },
            });
            await engine.say(session, `Ставки открыты на ${fmtVoteTime(p.seconds)}: ${p.title}`.slice(0, 480));
          } catch (e) {
            await engine.say(session, engine.voteError(e));
          }
        },
      },

      // ---------- скрытая команда: баллы канала Twitch у бота (только хозяйка) ----------
      // Гейт по нику — в handleChatMessage: для всех остальных команды «не существует».
      // Не светится в панели (builtinInfo режет скрытые) и в !commands, не отключается.
      ботбаллы: {
        level: 'everyone', hidden: true, label: 'баллы канала у бота', desc: 'баллы и награды канала у бота',
        async run(session, args) {
          // список наград и трата — только на канале залогиненного стримера (тот же путь, что кнопка панели)
          if (!engine.broadcasterHelix || !engine.broadcasterAuth?.tokens?.userId) {
            await engine.say(session, 'Нужен «Вход как стример» — список наград канала отдаёт только владелец канала');
            return;
          }
          if (String(session.broadcasterId) !== String(engine.broadcasterAuth.tokens.userId)) {
            await engine.say(session, 'Награды доступны только на канале самого стримера');
            return;
          }
          const clientId = engine.auth?.clientId;
          const accessToken = engine.auth?.tokens?.accessToken;
          if (!clientId || !accessToken) {
            await engine.say(session, 'Бот не авторизован — войдите через панель');
            return;
          }
          try {
            if (!args.length) {
              // баланс: внутренний GraphQL может отказать стороннему токену — честно об этом
              const bal = await fetchChannelPointsBalance({ clientId, accessToken, channelLogin: session.channel });
              const head = bal.error
                ? `Twitch не даёт боту узнавать баланс (${bal.error})`
                : `У бота ${bal.balance} балл(ов) канала`;
              const rewards = await channelRewards(engine.broadcasterHelix, session.broadcasterId);
              const list = formatRewardsList(rewards);
              await engine.say(session, `💰 ${head}. Награды: ${list || 'на канале пока нет наград'}`.slice(0, 480));
              return;
            }
            // !ботбаллы <название награды> [текст] — потратить баллы бота (общий путь с кнопкой панели)
            const r = await redeemBotPoints({
              clientId,
              accessToken,
              channelLogin: session.channel,
              channelId: session.broadcasterId,
              rewardsHelix: engine.broadcasterHelix,
              rewardName: args[0],
              text: args.slice(1).join(' '),
            });
            if (r.error) { await engine.say(session, r.error.slice(0, 480)); return; }
            const left = Number.isFinite(r.balanceAfter) ? ` — осталось ${r.balanceAfter}` : '';
            await engine.say(session, `🎁 Награда «${r.reward.title}» активирована, потрачено ${r.reward.cost} балл(ов)${left}`.slice(0, 480));
          } catch (e) {
            await engine.say(session, `Не вышло потратить баллы: ${e.message}`.slice(0, 480));
          }
        },
      },
    };
  }

  builtinInfo() {
    const px = this.px;
    return Object.entries(this.builtins)
      .filter(([name]) => !HIDDEN_BUILTINS.has(name)) // скрытые не светятся даже в списке панели
      .map(([name, b]) => {
      const ov = this.settings?.builtins?.access?.[name] ?? {};
      // «!» в подписях — как вызывать сейчас (общий префикс); name остаётся ключом «!имя» для настроек панели
      const withPx = (t) => String(t ?? '').replace(/!(?=[A-Za-zА-Яа-яЁё])/g, px);
      return {
        name: `!${name}`,
        trigger: `${px}${name}`,
        level: (isAccessRole(ov.level) && ov.level) ? ov.level : b.level,
        allow: Array.isArray(ov.allow) ? ov.allow : [],
        label: withPx(b.label),
        desc: withPx(b.desc || b.label),
        enabled: this.builtinEnabled(name),
        builtin: true,
      };
    });
  }
}

/** Нормализация настроек TTS-озвучки оверлея: enabled булево, rate 0.5–2, volume 0–1, имя голоса до 80 символов. */
export function normalizeTts(t = {}) {
  const rate = Number(t?.rate);
  const volume = Number(t?.volume);
  return {
    enabled: Boolean(t?.enabled),
    rate: Number.isFinite(rate) ? Math.max(0.5, Math.min(2, rate)) : 1,
    volume: Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1,
    voiceName: String(t?.voiceName ?? '').trim().slice(0, 80),
  };
}

/**
 * Слияние TTS-патча из панели с текущим значением и нормализация.
 * Частичный патч (только volume) не затирает остальные поля — в т.ч. voiceName
 * («фантомный» голос, которого нет в списке браузера, должен переживать сохранение).
 * Мусорный патч (не объект) не меняет текущее значение.
 */
export function mergeTts(cur = {}, patch = {}) {
  const merged = patch && typeof patch === 'object'
    ? { ...(cur ?? {}), ...patch }
    : { ...(cur ?? {}) };
  return normalizeTts(merged);
}

/** Нормализация настроек списка событий оверлея (alerts.eventList): вкл + размер 1–20. */
export function normalizeEventList(e = {}) {
  const size = Number(e?.size);
  return {
    enabled: Boolean(e?.enabled),
    size: Number.isFinite(size) ? Math.max(1, Math.min(20, Math.floor(size))) : 5,
  };
}

/**
 * Слияние eventList-патча из панели с текущим значением (по образцу mergeTts):
 * частичный патч (только enabled) не затирает size, мусорный патч не меняет ничего.
 */
export function mergeEventList(cur = {}, patch = {}) {
  const merged = patch && typeof patch === 'object'
    ? { ...(cur ?? {}), ...patch }
    : { ...(cur ?? {}) };
  return normalizeEventList(merged);
}

export function loadSettings() {
  const stored = loadJson(SETTINGS_FILE, {}) ?? {};
  const events = {};
  const defaults = {
    follow: { enabled: true, mode: 'chat', color: 'purple', pin: false, template: '💜 {user} зафолловил(а) канал — добро пожаловать в семью!' },
    raid: { enabled: true, mode: 'chat', color: 'purple', pin: false, template: '🚀 РЕЙД от {user}! {viewers} зрителей с нами — располагайтесь ❤️' },
    sub: { enabled: true, mode: 'chat', color: 'purple', pin: false, template: '🎉 {user} оформил(а) подписку! Спасибо за поддержку!' },
    resub: { enabled: true, mode: 'chat', color: 'purple', pin: false, template: '💜 {user} продлил(а) подписку — уже {months} мес. с нами! Спасибо!' },
    subgift: { enabled: true, mode: 'chat', color: 'purple', pin: false, template: '🎁 {user} дарит подписку → {recipient}! Щедрость уровня бог!' },
  };
  for (const [kind, def] of Object.entries(defaults)) {
    events[kind] = { ...def, ...(stored.events?.[kind] ?? {}) };
  }
  return {
    events,
    so: { template: 'Залетайте поддержать {target}: twitch.tv/{target_login} ❤️', ...(stored.so ?? {}) },
    announceColor: stored.announceColor || 'purple',
    autoShoutouts: {
      enabled: true,
      cooldownMinutes: 240,
      countSharedChat: false, // писавшие из чата другого канала (общий чат) — не триггерят
      onRaid: false, // шатаут рейдеру (новое — выкл по умолчанию)
      raidMinViewers: 1, // рейды меньше — без шатаута
      raidTemplate: ASO_RAID_TEMPLATE,
      defaultTemplate: ASO_DEFAULT_TEMPLATE,
      users: [],
      // миграция: !so раньше жил своим шаблоном. Если его меняли, а дефолт
      // автошатаутов — нет, свой текст !so переезжает в общий дефолт
      ...(stored.autoShoutouts ?? {}),
      ...(soMigratedTemplate(stored) ? { defaultTemplate: soMigratedTemplate(stored) } : {}),
    },
    // оверлей-виджет автошатаута: аватарка + текст, раскладка как у плеера музыки
    shoutoutOverlay: {
      v: 1,
      enabled: true,     // тумблер «плашка шатаута на /overlay» (карточка «Виджеты на оверлее»); выкл — шатауты в чате живут
      duration: 10,       // сколько висит плашка, сек
      objects: [],        // пусто = дефолт: аватар сверху, текст ниже
      ...(stored.shoutoutOverlay ?? {}),
    },
    // «Слово дня»: слово выбирается само — самое частое в чате; раскладка редактором
    wordOfDay: {
      enabled: false,
      objects: [],        // v2: объекты (надпись/слово/счётчик/подложка/картинки); пусто = дефолт-карточка
      ignoredUsers: '',   // ники-игнор (через запятую/;): их сообщения не участвуют в гонке за слово дня
      ignoredWords: '',   // слова-игнор (через запятую/;): эти слова не считаются
      ignoreLatin: false,    // слова с латинскими буквами не считаются
      ignoreCyrillic: false, // слова с кириллицей не считаются
      announce: false,            // писать в чат «новое слово дня», когда слово сменилось
      announceAfterWords: 10,     // …но только после первых N слов за стрим
      announceMinCount: 5,        // …и только когда само слово написали ≥ N раз
      announceText: 'Новое слово дня: {word} 🏆',
      ...(stored.wordOfDay ?? {}),
    },
    // 🗂 раскладка общего оверлея: КОГДА СЕКЦИИ НЕТ — НЕ СОЗИДАЁТСЯ (страница /overlay
    // живёт старой вёрсткой; рождается первым «💾 Сохранить раскладку» редактора).
    // Поэтому не через всегда-дефолтное поле: иначе сейв любой секции тихо активировал бы раскладку.
    ...(stored.overlayLayout ? { overlayLayout: stored.overlayLayout } : {}),
    // 🗂 именованные раскладки общего оверлея (список «сохранить как…»)
    overlayLayoutPresets: Array.isArray(stored.overlayLayoutPresets) ? stored.overlayLayoutPresets : [],
    autoPin: {
      enabled: true,
      mode: 'stream', // 'stream' = до конца стрима, '20' = 20 минут
      template: 'Добро пожаловать на стрим! 🎮 Правила: без спама и токсичности vibes. Соцсети — в шапке канала 💜',
      ...(stored.autoPin ?? {}),
    },
    // 📖 случайные цитаты в чат (с автором): выкл по умолчанию
    quoteDrops: { ...QUOTE_DROPS_DEFAULTS, ...(stored.quoteDrops ?? {}) },
    timers: {
      enabled: true,
      onlyWhenLive: true, // писать периодические сообщения только в эфире
      items: [
        // пример — по умолчанию выключен, чтобы не спамить без спроса
        { id: 'sample-social', name: 'Соцсети', text: 'Подпишись на соцсети стримера — ссылки в шапке канала 💜', intervalMinutes: 15, minMessages: 5, mode: 'time', enabled: false },
      ],
      ...(stored.timers ?? {}),
    },
    alerts: {
      enabled: true,
      follow: { enabled: true, template: '💜 {user} зафолловил(а) канал!', sound: '', soundVolume: 85, media: '', duration: 5 },
      sub: { enabled: true, template: '🎉 {user} оформил(а) подписку!', sound: '', soundVolume: 85, media: '', duration: 6 },
      resub: { enabled: true, template: '💖 {user} продлил(а) подписку — уже {months} мес.!', sound: '', soundVolume: 85, media: '', duration: 6 },
      subgift: { enabled: true, template: '🎁 {user} дарит подписку → {recipient}!', sound: '', soundVolume: 85, media: '', duration: 6 },
      raid: { enabled: true, template: '🚀 РЕЙД от {user}! {viewers} зрителей с нами!', sound: '', soundVolume: 85, media: '', duration: 7 },
      meme: { enabled: true, duration: 6 },
      wheel: { enabled: true, duration: 5 },
      eventList: { enabled: false, size: 5 }, // список последних событий в углу оверлея
      tts: { enabled: false, rate: 1, volume: 1, voiceName: '' },
      ...(stored.alerts ?? {}),
    },
    redemptions: {
      // из коробки выключено (правило: новое — off, пользователь включает сам).
      // У тех, кто уже сохранял настройки, секция лежит в файле целиком — их галки не меняются
      enabled: false,
      cooldown: 30, // сек между overlay-алертами одного зрителя (лог ведётся всегда)
      mappings: [
        { rewardName: 'заказать песню', action: 'song', enabled: false },
        { rewardName: 'мем', action: 'meme', enabled: false },
        { rewardName: 'колесо', action: 'wheel', enabled: false },
        { rewardName: 'говорить', action: 'say', enabled: false },
      ],
      ...(stored.redemptions ?? {}),
    },
    wheel: {
      enabled: false, // включается в панели первым делом — из коробки молчит
      mode: 'reward', // 'reward' (наградой канала — главное) | 'command' (!колесо) | 'off'
      rewardName: 'колесо', // название награды-запуска
      cooldown: 60, // сек между вращениями одного юзера
      // сообщение в чат с результатом: от бота или от стримера, свой текст, можно после остановки колеса
      chat: { enabled: true, from: 'bot', template: '', afterSpin: false },
      items: [
        { label: '💥 мимо', weight: 50 },
        { label: '🎊 приз', weight: 25 },
        { label: '✨ супер-приз', weight: 15 },
        { label: '💎 ДЖЕКПОТ', weight: 10 },
      ],
      overlay: {  // раскладка виджета-рулетки (1920×1080, редактор в панели)
        x: 760, y: 340, size: 400,      // центр и диаметр колеса, px сцены
        arrowAngle: 180,                // угол стрелки вокруг колеса: 0=лево, 90=верх, 180=право, 270=низ
        duration: 8,                    // сколько висит результат после остановки, сек
        spinSound: '',                  // файл из overlay-media (тик при вращении)
        winnerTemplate: '🏆 {user} → {label}',
      },
      ...(stored.wheel ?? {}),
    },
    memShop: {
      enabled: true,
      cooldown: 30, // сек между мемами одного зрителя (критик: без капа — спам алертами/TTS)
      items: [
        { name: 'ричка', text: '🐭 {user} запустил РИЧКУ!', sound: '', enabled: true },
        { name: 'жаба', text: '🐸 {user} напустил жабу в чат!', sound: '', enabled: true },
        { name: 'кринж', text: '😬 {user} устраивает сеанс кринжа', sound: '', enabled: true },
        { name: 'пирамида', text: '🔺 {user} построил пирамиду!', sound: '', enabled: true },
      ],
      ...(stored.memShop ?? {}),
    },
    obs: {
      enabled: false,     // OBS-интеграция (obs-websocket 5)
      host: '127.0.0.1',  // где стоит OBS (почти всегда локально)
      port: 4455,         // порт WebSocket-сервера OBS
      password: '',       // пароль из «Настройки WebSocket-сервера» OBS (хранится локально)
      ...(stored.obs ?? {}),
    },
    say: {
      enabled: true,
      cooldown: 60,   // сек между фразами одного зрителя
      blocked: ['спам', 'реклама'], // запрещённые слова (подстрока) — заполняет стример
      ...(stored.say ?? {}),
    },
    // ⌨ команды: общий префикс — им вызываются встроенные, модульные и кастомные без своего префикса.
    // '' = без префикса (первое слово сообщения). Мусор в файле → «!» (defaultCmdPrefix)
    commands: {
      defaultPrefix: DEFAULT_CMD_PREFIX,
      ...(stored.commands && typeof stored.commands === 'object' ? stored.commands : {}),
    },
    builtins: {
      disabled: [], // имена выключенных встроенных команд (панель: вкладка «Команды → Встроенные»)
      enabled: [], // включённые из DEFAULT_OFF_BUILTINS (новые команды приходят выключенными)
      access: {}, // доступ встроенных: { [имя]: { level?, allow: [роли] } } — сильнее дефолтного level
      ...(stored.builtins ?? {}),
    },
    // ⏱ таймер донатона: сколько стриму осталось (донаты добавляют время)
    donaTimer: {
      enabled: false,        // включается в панели (Оверлеи → Таймер донатона)
      hideOnOverlay: false,  // не показывать виджет на общем оверлее /overlay (страница /dtimer остаётся живой)
      baseMinutes: 120,      // стартовое время, мин (0..999999 часов)
      baseSeconds: 0,       // стартовое время, сек (сверх минут: 1ч 30м 30с = 90 мин + 30 сек)
      pricePerMinute: 30,   // legacy ₽ за минуту (переходный период; писатель панели шлёт только hour-цену)
      // pricePerHour НЕ дефолтится: до первого сохранения секции его нет, и геттер
      // pricePerHourOf() читает legacy-цену (30₽/мин ≡ 1800₽/час) — иначе дефолт
      // затёр бы чужую цену за минуту в живых настройках
      label: 'стрим закончится через',
      footer: 'продлить стрим: {price}₽ за час',
      accent: '#ff5a4d',
      ...(stored.donaTimer ?? {}),
    },
    // источники донатов (мульти): donatex / da (DonationAlerts) / donatepay
    donations: {
      donatex: { enabled: false, token: '', webhookSecret: '' },
      da: { enabled: false, token: '', webhookSecret: '' },
      donatepay: { enabled: false, token: '', webhookSecret: '' },
      ...(stored.donations ?? {}),
    },
    // 💰 алерты донатов (События → Подвкладка «Донаты»): активируются только
    // созданием первого алерта — пустые списки = прежнее поведение, без флагов
    donateAlerts: {
      enabled: true,  // глобальный тумблер виджета «алерты донатов на /overlay»; выкл — донаты проходят тихо, чат-дубли живут
      noRepeat: false, // «не повторять подряд»: тот же вариант дважды подряд не выпадает (если есть другие)
      alerts: [],  // [{ id, name, enabled, match, layout, durationSec, fadeSec, chatEnabled, chatTemplate, group, weight, textDelaySec, textDurationSec, tts, compose }]
      presets: [], // [{ id, name, layout }] — заготовки раскладок
      ...(stored.donateAlerts ?? {}),
    },
    // 🎯 сборы (События → подвкладка «🎯 Сборы»): из коробки выключены — донаты в цели
    // не идут. Здесь только настройки и дизайн виджета /goal; сами цели и прогресс —
    // в data/goals.json (GoalsManager). design {} = стартовая раскладка (normalizeGoalDesign)
    donationGoals: {
      enabled: false,
      chatOnReach: false, // строка в чат, когда донат закрыл цель
      chatTemplate: GOAL_CHAT_TEMPLATE_DEFAULT,
      design: {},
      ...(stored.donationGoals ?? {}),
    },
    // 💬 чат-виджет: сообщения чата поверх стрима (страница /chat; редактор: Оверлеи → Чат-виджет)
    chatWidget: {
      enabled: false,       // из коробки выключен — включается в панели
      limit: 15,           // сколько сообщений держать на экране
      hideAfter: 999,      // скрыть сообщение через N сек (999 = никогда)
      hideCommands: true,  // не показывать команды (сообщения с !)
      ignoredUsers: '',    // ники-игнор через запятую
      roleColors: true,    // красить чип юзера по роли (стример/мод/vip)
      showPronouns: false, // местоимения из pronouns.alejo.io (внешний API, по умолчанию выключено)
      showReplies: false,  // цитата над сообщением-ответом
      bttv: false,         // смайлы BetterTTV (внешний сайт, по умолчанию выключено)
      notices: {},         // уведомления строкой в чате: { follow, raid, sub, resub, subgift, cheer, tip }
      customEnabled: false, // 💬 свои чат-виджеты (/chatw/<имя>/): лента сообщений — только когда включено
      overlayCustom: '',    // свой виджет в рамке 💬 общего оверлея ('' = встроенный /chat)
      theme: { ...THEME_DEFAULTS }, // дизайн (конструктор + импорт/экспорт; спека: docs/CHAT-THEME-SPEC.md)
      ...(stored.chatWidget ?? {}),
    },
    songs: (() => {
      const s = {
        enabled: false, // включается в панели — из коробки музыка молчит
        maxLenSec: 600,  // длиннее — не принимаем
        perUser: 2,      // максимум треков юзера в очереди подряд
        volume: 60,      // громкость плеера (0–100) — применяется в /music
        nowTemplate: '♪ {title} — заказал {by}', // что показывать на оверлее
        requestsOverPlaylist: true, // заказы зрителей играют раньше треков плейлиста стримера (нет — чередуются)
        requestMode: 'command', // 'command' (через !ср) | 'reward' (наградой за баллы) | 'both' (наградой и командой)
        rewardName: '',        // название награды-заказа (для requestMode='reward')
        commandCooldown: 0,    // сек между заказами одного зрителя (0 = без кулдауна)
        commandName: 'ср',     // имя команды заказа — меняется в панели (синоним «ср»)
        refundOnReject: true,  // возвращать баллы, если трек не подошёл (чс/длина/просмотры/доступ)
        refundOnLimit: true,   // возвращать баллы при исчерпанном лимите юзера
        minViews: 0,           // минимум просмотров у трека (0 = не проверять)
        allow: [],             // кому можно заказывать: everyone/sub/vip/follower/mod/broadcaster (пусто = все)
        allowUsers: [],        // персональный белый список ников
        blacklist: [],         // чёрный список треков: [{ id, title }]
        playerCfg: {           // раскладка-оверлей OBS-плеера (редактор: Музыка → «📐 Раскладка»)
          v: 2,                 // v2 = объекты: видео/строка/подложка/свои картинки, всё в px сцены 1920×1080
          objects: [],           // пусто = редактор/OBS-страница строят дефолт (микро-экран + строка ниже)
        },
        ...(stored.songs ?? {}),
      };
      delete s.userMaxLengthSec; // миграция: лимит «суммарной длины» заменён на perUser (штук подряд)
      return s;
    })(),
    // 📣 уведомления об обновлениях: GitHub-релизы против package.json. Из коробки
    // ВЫКЛЮЧЕНО — автопериод не взводится; ручной чек из панели доступен всегда.
    updates: {
      enabled: false,
      ...(stored.updates ?? {}),
    },
    // 🗣 озвучка чата через @silero_voice_bot (Telegram-юзербот). Из коробки ВЫКЛЮЧЕНА:
    // ни GramJS, ни сети, пока не включат тумблер. Секреты Telegram здесь НЕ живут —
    // только в data/tts-silero.json (см. src/bot/tts-silero.js)
    ttsSilero: {
      ...ttsSileroDefaults(),
      ...(stored.ttsSilero ?? {}),
    },
    // 💾 автосохранение VOD: Twitch → YouTube (из коробки выключено — планировщик не стартует,
    // ни одного сетевого запроса модуля нет, пока тумблер не включат в панели)
    vod: {
      enabled: false,        // главный тумблер (подвкладка «💾 Сохранение VOD»)
      channel: '',          // логин Twitch-канала для наблюдения
      privacy: 'unlisted',  // приватность заливок: unlisted | private | public
      intervalHours: 6,      // как часто проверять новые VOD
      downloadDir: '',      // пусто = data/vod-downloads
      dailyHoursLimit: 6,    // мягкий предохранитель поверх квоты YouTube: суммарно часов в сутки
      deleteAfterUpload: true, // удалять файл после успешной заливки
      clientId: '',         // OAuth-приложение Google (юзер создаёт сам — инструкция в панели)
      clientSecret: '',
      ...(stored.vod ?? {}),
    },
    proxy: (() => {
      const p = {
        enabled: false, // не настроен — все запросы напрямую
        url: '',        // http://127.0.0.1:8080 (только http-прокси)
        type: 'http',   // способ: http | socks5 | singbox | xray
        core: { binaryPath: '', subUrl: '', subLink: '', subName: '' }, // локальные ядра + юрл-подписка
        ...(stored.proxy ?? {}),
      };
      p.core = { binaryPath: '', subUrl: '', subLink: '', subName: '', ...(stored.proxy?.core ?? {}) };
      return p;
    })(),
    // 🤖 ИИ-агент чата (этап 1: серверное ядро; UI — следующий этап). Из коробки
    // ВЫКЛЮЧЕН и без ключа: фича мертва, пока не включат тумблер и не вставят ключ.
    // Счётчики (tokens*/requests*) — рантайм-данные, панелью не пишутся; mcpToken
    // генерит бот при старте (внешние MCP-клиенты), панель его не перезапишет.
    agent: (() => {
      const a = { ...AGENT_DEFAULTS, ...(stored.agent ?? {}) };
      a.users = {
        ...AGENT_DEFAULTS.users,
        ...(stored.agent?.users ?? {}),
        list: Array.isArray(stored.agent?.users?.list)
          ? stored.agent.users.list.map((u) => String(u ?? '').toLowerCase())
          : [],
      };
      // 🧬 генератор модулей (этап 3): свой слой выключенности поверх агента —
      // даже при включённом агенте из коробки молчит; ключи пустые → фолбэк на агента
      const w = stored.agent?.moduleWriter ?? {};
      a.moduleWriter = {
        ...MODULE_WRITER_DEFAULTS,
        ...w,
        users: {
          ...MODULE_WRITER_DEFAULTS.users,
          ...(w.users ?? {}),
          list: Array.isArray(w.users?.list)
            ? w.users.list.map((u) => String(u ?? '').toLowerCase())
            : [],
        },
      };
      return a;
    })(),
  };
}
