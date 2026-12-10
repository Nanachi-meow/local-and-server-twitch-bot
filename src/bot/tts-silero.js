// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🗣 Озвучка чата Twitch через @silero_voice_bot (Telegram).
 *
 * Порт идеи TTV-Chat-2-Silero-Telegram-Bot (MIT, Python/Pyrogram) на JS:
 * ПОЛЬЗОВАТЕЛЬСКИЙ аккаунт Telegram (юзербот, не бот!) шлёт боту Silero
 * «<голос> <текст>», ждёт ответное аудио и отдаёт его странице /tts (OBS).
 *
 * Правила проекта:
 *  • из коробки ВЫКЛЮЧЕНО (settings.ttsSilero.enabled=false) — ни одного запроса;
 *  • GramJS (npm `telegram`) — НЕОБЯЗАТЕЛЬНАЯ зависимость: ставится кнопкой из
 *    панели, грузится только динамическим import() при использовании фичи.
 *    Без неё бот работает как раньше;
 *  • секреты (api_id, api_hash, строка сессии) — ТОЛЬКО data/tts-silero.json,
 *    не в settings.json, не в GET /api/settings, не в логах. Панель видит лишь
 *    «подключено как @ник / не подключено»;
 *  • очередь строго последовательная: один запрос к Silero в полёте, таймаут
 *    ответа, FloodWait → подождать и повторить один раз.
 *
 * Чистые функции (фильтр, числа → слова, команда !voice, кэш, npm-команда)
 * экспортируются — их гоняет scripts/selftest.js без сети.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { DATA_DIR, ROOT, loadJson, saveJson } from '../store.js';

// ---------------------------------------------------------------------------
// Константы и дефолты
// ---------------------------------------------------------------------------

/** Пин версии GramJS: ровно эту ставит кнопка «Установить» (проверено вручную). */
export const TTS_GRAMJS_VERSION = '2.26.22';

/** Аргументы npm — КОНСТАНТА: никакого пользовательского ввода в команде. */
export const TTS_NPM_ARGS = Object.freeze([
  'install', `telegram@${TTS_GRAMJS_VERSION}`,
  '--no-save', '--no-package-lock', '--ignore-scripts', '--omit=dev',
]);

/** Аргументы удаления — тоже КОНСТАНТА. У бота нет своих зависимостей, поэтому npm заодно
 *  чистит и зависимости GramJS (всё в node_modules ставилось только кнопкой «Установить»). */
export const TTS_NPM_UNINSTALL_ARGS = Object.freeze([
  'uninstall', 'telegram', '--no-save', '--no-package-lock', '--ignore-scripts',
]);

export const TTS_INSTALL_TIMEOUT_MS = 5 * 60_000;
export const TTS_LOGIN_STEP_TIMEOUT_MS = 5 * 60_000; // сколько ждём код/пароль от панели
export const TTS_QUEUE_MAX = 30;                      // больше — новые сообщения отбрасываются
export const TTS_FLOOD_MAX_WAIT_SEC = 300;            // FloodWait дольше — не ждём, пропускаем
export const TTS_CACHE_MAX_FILES = 40;
export const TTS_CACHE_MAX_BYTES = 25 * 1024 * 1024;
export const TTS_CACHE_MAX_AGE_MS = 6 * 3600_000;
export const TTS_AUDIO_MAX_BYTES = 10 * 1024 * 1024;  // одно аудио больше — не берём

/** Дефолты секции settings.ttsSilero (голоса — из config.json исходного проекта). */
export const TTS_SILERO_DEFAULTS = Object.freeze({
  enabled: false,
  targetBot: 'silero_voice_bot',
  voices: ['bandit', 'arthas', 'catgirl', 'anubarak', 'rexxar', 'geralt'],
  defaultVoice: 'bandit',
  maxLength: 350,
  ignoreEnglish: true,
  ignoreCommands: true,
  blacklistUsers: ['streamelements', 'nightbot'],
  blacklistPhrases: ['https://'],
  responseTimeoutSec: 45,
  volume: 70,
  trigger: '',          // команда-префикс: '' — озвучивать все сообщения; '!tts' — только «!tts текст»
  access: 'everyone',   // кого озвучивать: everyone | sub | vip | mod (и выше; стример — всегда)
  cooldownSec: 0,       // пауза между озвучками одного зрителя, сек (0 — без паузы)
  voiceCommands: ['!voice', '!голос'], // команды выбора голоса (первая — в подсказках)
  voiceAccess: 'everyone',             // кто может выбирать себе голос
  source: 'chat',       // что озвучивать: chat — сообщения чата | reward — текст награды за баллы | both
  rewardName: '',       // название награды канала (поле ввода текста у награды обязательно)
  engine: 'silero',     // кто озвучивает: silero — Silero → /tts | vtspog — VTS P.O.G. своим голосом | silero_pog — голос Silero, играет VTS P.O.G.
  pogUrl: 'http://127.0.0.1:3800', // локальный API VTS P.O.G.
  pogTts: '',           // движок P.O.G. ('' — какой выбран в самой программе)
  pogVoice: '',         // голос P.O.G. ('' — по умолчанию движка)
});

/** Кто озвучивает. */
export const TTS_ENGINES = ['silero', 'vtspog', 'silero_pog'];
/** Команда бота Silero «присылай mp3» (P.O.G. принимает только mp3/wav, а по умолчанию приходит ogg). */
export const SILERO_MP3_COMMAND = '/mp3';

/** Тело POST /pog64: аудио в base64 с data-URI префиксом (mp3 / wav). Другие форматы — null. */
export function pog64Body(buf, ext, user = '') {
  const mime = ext === 'mp3' ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : null;
  if (!mime || !Buffer.isBuffer(buf)) return null;
  return { user: String(user || ''), data: `data:${mime};base64,${buf.toString('base64')}` };
}
/** Движки VTS P.O.G. (параметр tts= у /pog); '' — не переопределять. */
export const POG_TTS_ENGINES = ['', 'amazon', 'monster', 'SE', 'animalese', 'windows', 'tiktok', 'SAM', 'elevenlabs', 'random'];
export const POG_TIMEOUT_MS = 5000;

/**
 * Адрес API VTS P.O.G.: только http и только этот компьютер (localhost/127.0.0.1/[::1]) —
 * бот не должен стучаться по произвольным адресам из настроек. Кривой — null.
 */
export function normalizePogUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? '').trim()); } catch { return null; }
  if (u.protocol !== 'http:') return null;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return null;
  if (u.username || u.password) return null;
  return `http://${u.hostname}${u.port ? `:${u.port}` : ''}`;
}

/** URL запроса озвучки: /pog?text=&user=&tts=&voice= (пустые параметры не шлём). */
export function pogRequestUrl(base, { text, user = '', tts = '', voice = '' }) {
  const b = normalizePogUrl(base);
  if (!b) return null;
  const q = new URLSearchParams({ text: String(text ?? '') });
  if (user) q.set('user', String(user));
  if (tts && POG_TTS_ENGINES.includes(tts)) q.set('tts', tts);
  if (voice) q.set('voice', String(voice).slice(0, 80));
  return `${b}/pog?${q.toString().replace(/\+/g, '%20')}`; // пробел — %20, а не «+» (не все серверы понимают +)
}

export const TTS_SOURCES = Object.freeze(['chat', 'reward', 'both']);

/** Эта редемпция — награда озвучки? (режим reward/both и название совпало без учёта регистра) */
export function ttsRewardMatches(cfg, rewardTitle) {
  if (cfg?.source !== 'reward' && cfg?.source !== 'both') return false;
  const want = String(cfg?.rewardName ?? '').trim().toLowerCase();
  return Boolean(want) && String(rewardTitle ?? '').trim().toLowerCase() === want;
}

/** Команды выбора голоса из настроек: нижний регистр, без пробелов; пусто → дефолт. */
export function ttsVoiceCommandNames(cfg) {
  const list = normalizeTextList(cfg?.voiceCommands ?? [], { lower: true, maxItems: 5, maxLen: 32 })
    .filter((x) => !/\s/.test(x));
  return list.length ? list : ['!voice', '!голос'];
}

/** Уровни доступа озвучки: значение → вес (как у команд). */
export const TTS_ACCESS_LEVELS = Object.freeze({ everyone: 0, sub: 1, vip: 2, mod: 3 });

/** Уровень зрителя по сообщению EventSub (бейджи; стример — по id канала). */
export function ttsUserLevel(event) {
  if (event?.chatter_user_id && String(event.chatter_user_id) === String(event?.broadcaster_user_id ?? '')) return 4;
  const sets = new Set((Array.isArray(event?.badges) ? event.badges : []).map((b) => b?.set_id));
  if (sets.has('broadcaster')) return 4;
  if (sets.has('moderator')) return 3;
  if (sets.has('vip')) return 2;
  if (sets.has('subscriber') || sets.has('founder')) return 1;
  return 0;
}

/** Нормализация команды-префикса: обрезка краёв, ≤32 символа, без пробелов внутри. '' — выключено. */
export function normalizeTtsTrigger(v) {
  const t = String(v ?? '').trim();
  if (!t) return '';
  if (/\s/.test(t) || t.length > 32) return null; // мусор — пусть мердж оставит прежнее
  return t;
}

/**
 * Гейт сообщения до фильтров: доступ, команда-префикс, кулдаун.
 * {@return string|null} — текст для озвучки (префикс срезан) или null (не озвучивать).
 * lastAt — Map логин → время последней озвучки (кулдаун отмечается здесь же).
 */
export function ttsGate(event, cfg = {}, { now = Date.now(), lastAt = null } = {}) {
  const need = TTS_ACCESS_LEVELS[cfg.access] ?? 0;
  if (ttsUserLevel(event) < need) return null;
  let text = String(event?.message?.text ?? '').trim();
  const trig = normalizeTtsTrigger(cfg.trigger) || '';
  if (trig) {
    const head = text.slice(0, trig.length).toLowerCase();
    const after = text.slice(trig.length, trig.length + 1);
    if (head !== trig.toLowerCase() || (after && !/\s/.test(after))) return null;
    text = text.slice(trig.length).trim();
    if (!text) return null;
  }
  const cd = Math.max(0, Number(cfg.cooldownSec) || 0);
  const login = String(event?.chatter_user_login ?? '').toLowerCase();
  if (cd && lastAt && login) {
    const last = lastAt.get(login) ?? 0;
    if (now - last < cd * 1000) return null;
  }
  return text;
}

/** Свежая копия дефолтов (массивы не делятся между объектами настроек). */
export function ttsSileroDefaults() {
  return structuredClone({ ...TTS_SILERO_DEFAULTS });
}

// ---------------------------------------------------------------------------
// Числа → русские слова
// ---------------------------------------------------------------------------

const RU_ONES_M = ['', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
const RU_ONES_F = ['', 'одна', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять'];
const RU_TEENS = ['десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const RU_TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const RU_HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
// [род (f — женский), формы «1 / 2–4 / 5+»] для разрядов 10^3, 10^6, 10^9, 10^12
const RU_SCALES = [
  null,
  { f: true, forms: ['тысяча', 'тысячи', 'тысяч'] },
  { f: false, forms: ['миллион', 'миллиона', 'миллионов'] },
  { f: false, forms: ['миллиард', 'миллиарда', 'миллиардов'] },
  { f: false, forms: ['триллион', 'триллиона', 'триллионов'] },
];

/** Форма слова по числу: 1 тысяча / 2 тысячи / 5 тысяч (11–14 — всегда «5+»). */
function ruPluralForm(n, forms) {
  const m100 = n % 100;
  const m10 = n % 10;
  if (m100 >= 11 && m100 <= 14) return forms[2];
  if (m10 === 1) return forms[0];
  if (m10 >= 2 && m10 <= 4) return forms[1];
  return forms[2];
}

/** Тройка цифр 0..999 словами (f — женский род для единиц: «одна», «две»). */
function ruTriplet(n, f) {
  const out = [];
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h) out.push(RU_HUNDREDS[h]);
  if (rest >= 10 && rest <= 19) out.push(RU_TEENS[rest - 10]);
  else {
    const t = Math.floor(rest / 10);
    const o = rest % 10;
    if (t) out.push(RU_TENS[t]);
    if (o) out.push((f ? RU_ONES_F : RU_ONES_M)[o]);
  }
  return out.join(' ');
}

/**
 * Целое число → слова по-русски (мужской род): 21 → «двадцать один»,
 * -5 → «минус пять», 2_000_000_000 → «два миллиарда». Поддержка до
 * 999 триллионов (|n| < 10^15). Принимает number, bigint или строку цифр.
 * Не целое/вне диапазона → null (вызывающий оставит цифры как есть).
 */
export function numToWordsRu(input) {
  let big;
  try {
    if (typeof input === 'bigint') big = input;
    else if (typeof input === 'number') {
      if (!Number.isSafeInteger(input)) return null;
      big = BigInt(input);
    } else {
      const s = String(input ?? '').trim();
      if (!/^-?\d+$/.test(s)) return null;
      big = BigInt(s);
    }
  } catch { return null; }
  const neg = big < 0n;
  if (neg) big = -big;
  if (big >= 10n ** 15n) return null;
  if (big === 0n) return neg ? 'минус ноль' : 'ноль';
  const parts = [];
  let scale = 0;
  while (big > 0n) {
    const tri = Number(big % 1000n);
    big /= 1000n;
    if (tri) {
      const sc = RU_SCALES[scale];
      const words = ruTriplet(tri, sc?.f === true);
      parts.unshift(sc ? `${words} ${ruPluralForm(tri, sc.forms)}` : words);
    }
    scale += 1;
  }
  return (neg ? 'минус ' : '') + parts.join(' ');
}

/**
 * Все целые в тексте → слова. Как в исходнике: число сразу после буквы «v»
 * (v2, V8) не трогаем. Минус — только если перед ним не буква/цифра
 * («5-6» → «пять-шесть», «-5» → «минус пять»). Слишком длинные числа
 * (≥ 16 цифр) остаются цифрами.
 */
export function replaceNumbersRu(text) {
  const src = String(text ?? '');
  return src.replace(/-?\d+/g, (m, offset) => {
    const before = offset > 0 ? src[offset - 1] : '';
    let digits = m;
    let prefix = '';
    if (m.startsWith('-')) {
      if (/[\p{L}\p{N}]/u.test(before)) { prefix = '-'; digits = m.slice(1); } // дефис между словами — не минус
    } else if (before === 'v' || before === 'V') {
      return m; // v2, V8 — как в исходнике, не трогаем
    }
    const w = numToWordsRu(digits);
    return w === null ? m : prefix + w;
  });
}

// ---------------------------------------------------------------------------
// Нормализация настроек (нужна и мерджу, и рантайму)
// ---------------------------------------------------------------------------

const VOICE_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

/** Имя голоса: нижний регистр, буквы/цифры/_/-, до 32 символов; мусор → ''. */
export function normalizeVoiceName(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return VOICE_RE.test(s) ? s : '';
}

/** Список голосов: из массива или строки «a, b\nc»; уникальные, до 50. */
export function normalizeVoiceList(v) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[,\n;]+/);
  const out = [];
  for (const x of raw) {
    const n = normalizeVoiceName(x);
    if (n && !out.includes(n)) out.push(n);
    if (out.length >= 50) break;
  }
  return out;
}

/** Список логинов/фраз из массива или строки через запятую/перевод строки. */
export function normalizeTextList(v, { lower = false, stripAt = false, maxItems = 200, maxLen = 100 } = {}) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[,\n]+/);
  const out = [];
  for (const x of raw) {
    let s = String(x ?? '').trim();
    if (stripAt) s = s.replace(/^@+/, '');
    if (lower) s = s.toLowerCase();
    s = s.slice(0, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Ник бота-синтезатора в Telegram: 4–32 латиница/цифры/_, «@» в начале срезается. Мусор → ''. */
export function normalizeTargetBot(v) {
  const s = String(v ?? '').trim().replace(/^@/, '');
  return /^[A-Za-z0-9_]{4,32}$/.test(s) ? s : '';
}

/** Доступные голоса из настроек (пусто → дефолтный набор). */
export function ttsAllowedVoices(cfg) {
  const list = normalizeVoiceList(cfg?.voices ?? []);
  return list.length ? list : [...TTS_SILERO_DEFAULTS.voices];
}

/** Голос по умолчанию: настроенный, если он в списке; иначе первый из списка. */
export function ttsDefaultVoice(cfg) {
  const allowed = ttsAllowedVoices(cfg);
  const want = normalizeVoiceName(cfg?.defaultVoice);
  return want && allowed.includes(want) ? want : allowed[0];
}

// ---------------------------------------------------------------------------
// Фильтр и подготовка текста
// ---------------------------------------------------------------------------

/**
 * Можно ли озвучивать сообщение (проверки по ИСХОДНОМУ тексту): ЧС ников,
 * команды (/ или !), ЧС фраз (подстрока без учёта регистра), пустота.
 */
export function ttsFilterMessage(login, message, cfg = {}) {
  const msg = String(message ?? '').trim();
  if (!msg) return false;
  const user = String(login ?? '').trim().toLowerCase().replace(/^@/, '');
  const users = normalizeTextList(cfg.blacklistUsers ?? [], { lower: true, stripAt: true });
  if (user && users.includes(user)) return false;
  if (cfg.ignoreCommands !== false && /^[/!]/.test(msg)) return false;
  const low = msg.toLowerCase();
  const phrases = normalizeTextList(cfg.blacklistPhrases ?? [], { lower: true });
  if (phrases.some((p) => low.includes(p))) return false;
  return true;
}

/**
 * Текст сообщения → то, что уйдёт синтезатору (без голоса), или null.
 * Порядок как в исходнике: @упоминания долой → (опц.) английские слова и
 * латиница долой → длина → числа словами → нужна хоть одна буква/цифра.
 */
export function ttsPrepareText(login, raw, cfg = {}) {
  const original = String(raw ?? '');
  if (!ttsFilterMessage(login, original, cfg)) return null;
  let text = original.replace(/@[A-Za-z0-9_]+/g, '');
  if (cfg.ignoreEnglish !== false) {
    text = text.replace(/\b[a-zA-Z][a-zA-Z0-9_]*/g, '').replace(/[a-zA-Z]/g, '');
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const maxLen = Math.max(10, Math.min(1000, Math.round(Number(cfg.maxLength) || TTS_SILERO_DEFAULTS.maxLength)));
  if (text.length > maxLen) return null;
  text = replaceNumbersRu(text).replace(/\s+/g, ' ').trim();
  if (!/[а-яА-ЯёЁ0-9a-zA-Z]/.test(text)) return null;
  return text;
}

/** Запрос к Silero: «<голос> <текст>». */
export function buildSileroRequest(voice, text) {
  return `${voice} ${text}`;
}

// ---------------------------------------------------------------------------
// Команда !voice / !голос
// ---------------------------------------------------------------------------

const VOICE_ACTIONS = {
  set: 'set', 'выбрать': 'set', 'поставить': 'set',
  list: 'list', 'список': 'list',
  current: 'current', 'текущий': 'current', 'мой': 'current',
  reset: 'reset', 'сброс': 'reset', 'сбросить': 'reset',
};

/** «!voice set geralt» → { action:'set', value:'geralt' }; не команда → null. */
export function parseVoiceCommand(message, names = ['!voice', '!голос']) {
  const parts = String(message ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const head = parts[0].toLowerCase();
  if (!names.includes(head)) return null;
  if (parts.length === 1) return { action: 'help', value: null };
  const action = VOICE_ACTIONS[parts[1].toLowerCase()];
  if (!action) return { action: 'help', value: null };
  if (action === 'set') return { action, value: String(parts[2] ?? '').trim().toLowerCase() };
  return { action, value: null };
}

/** Голос зрителя: сохранённый (если ещё разрешён) или по умолчанию. */
export function ttsVoiceForUser(login, cfg, store) {
  const def = ttsDefaultVoice(cfg);
  const user = String(login ?? '').toLowerCase();
  const saved = user ? store?.get?.(user) : null;
  if (saved && ttsAllowedVoices(cfg).includes(saved)) return { voice: saved, source: 'user' };
  return { voice: def, source: 'default' };
}

/**
 * Обработка !voice: { handled, reply }. handled=false — это не команда голоса.
 * ЧС-ник получает handled=true без ответа (как в исходнике).
 * store: { get(login), set(login, voice), reset(login) }.
 */
export function handleVoiceCommand(login, message, cfg, store, { level = 0 } = {}) {
  const names = ttsVoiceCommandNames(cfg);
  const parsed = parseVoiceCommand(message, names);
  if (!parsed) return { handled: false, reply: null };
  if (level < (TTS_ACCESS_LEVELS[cfg?.voiceAccess] ?? 0)) return { handled: true, reply: null }; // нет доступа — молча
  const vc = names[0];
  const user = String(login ?? '').toLowerCase().replace(/^@/, '');
  const blocked = normalizeTextList(cfg?.blacklistUsers ?? [], { lower: true, stripAt: true });
  if (!user || blocked.includes(user)) return { handled: true, reply: null };
  const allowed = ttsAllowedVoices(cfg);
  const def = ttsDefaultVoice(cfg);
  const { action, value } = parsed;
  if (action === 'list') return { handled: true, reply: `голоса: ${allowed.join(', ')}` };
  if (action === 'current') {
    const cur = ttsVoiceForUser(user, cfg, store);
    return { handled: true, reply: cur.source === 'user' ? `твой голос — ${cur.voice}` : `твой голос — ${cur.voice} (по умолчанию)` };
  }
  if (action === 'set') {
    if (!value) return { handled: true, reply: `как выбрать: ${vc} set <голос>. Список — ${vc} list` };
    if (!allowed.includes(value)) return { handled: true, reply: `голоса «${value.slice(0, 32)}» нет. Список — ${vc} list` };
    const ok = store?.set?.(user, value) !== false;
    return { handled: true, reply: ok ? `голос теперь ${value}` : `не смогла сохранить голос, остаётся ${def}` };
  }
  if (action === 'reset') {
    store?.reset?.(user);
    return { handled: true, reply: `голос сброшен на ${def}` };
  }
  return { handled: true, reply: `команды: ${vc} list | ${vc} current | ${vc} set <голос> | ${vc} reset` };
}

// ---------------------------------------------------------------------------
// Аудио-кэш: имена, типы, вытеснение
// ---------------------------------------------------------------------------

export const TTS_AUDIO_TYPES = Object.freeze({
  ogg: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4',
});

const AUDIO_ID_RE = /^\d{13}-[a-z0-9]{8}\.(ogg|mp3|m4a|wav|mp4)$/;

/** Строгая проверка id файла для /tts/audio/<id>: никаких путей, точек-точек, слэшей. */
export function isValidTtsAudioId(id) {
  return typeof id === 'string' && AUDIO_ID_RE.test(id);
}

/** Новый id файла кэша. */
export function newTtsAudioId(ext, now = Date.now()) {
  return `${String(Math.max(0, Math.floor(now))).padStart(13, '0').slice(-13)}-${randomBytes(4).toString('hex')}.${ext}`;
}

/** Тип аудио по сигнатуре байтов (заголовкам Telegram не верим слепо); mime — подсказка для ftyp. */
export function sniffTtsAudioExt(buf, mime = '') {
  if (!buf || buf.length < 12) return null;
  const head4 = buf.subarray(0, 4).toString('latin1');
  if (head4 === 'OggS') return 'ogg';
  if (head4 === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WAVE') return 'wav';
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp') return /^video\//i.test(String(mime)) ? 'mp4' : 'm4a';
  if (buf.subarray(0, 3).toString('latin1') === 'ID3') return 'mp3';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  return null;
}

/**
 * Что удалить из кэша: files = [{ name, size, mtimeMs }]. Сначала всё старше
 * maxAgeMs, затем самые старые, пока не влезем в maxFiles/maxBytes.
 */
export function pickTtsCacheEvictions(files, { maxFiles = TTS_CACHE_MAX_FILES, maxBytes = TTS_CACHE_MAX_BYTES, maxAgeMs = TTS_CACHE_MAX_AGE_MS, now = Date.now() } = {}) {
  const sorted = [...(files ?? [])].sort((a, b) => (a.mtimeMs - b.mtimeMs) || String(a.name).localeCompare(String(b.name)));
  const drop = new Set();
  for (const f of sorted) if (now - f.mtimeMs > maxAgeMs) drop.add(f.name);
  let keep = sorted.filter((f) => !drop.has(f.name));
  let total = keep.reduce((s, f) => s + (Number(f.size) || 0), 0);
  while (keep.length && (keep.length > maxFiles || total > maxBytes)) {
    const f = keep.shift();
    drop.add(f.name);
    total -= Number(f.size) || 0;
  }
  return sorted.filter((f) => drop.has(f.name)).map((f) => f.name);
}

// ---------------------------------------------------------------------------
// npm, ошибки Telegram, FloodWait
// ---------------------------------------------------------------------------

/** Команда установки GramJS: на Windows npm.cmd + shell:true (иначе Node не запустит .cmd). */
export function npmInstallSpec(platform = process.platform, args = TTS_NPM_ARGS) {
  const win = platform === 'win32';
  return { cmd: win ? 'npm.cmd' : 'npm', args: [...args], shell: win };
}

/** Строка из вывода npm без личного: домашняя папка → ~, длинные токены → ***. */
export function sanitizeInstallOutput(text, home = os.homedir()) {
  let s = String(text ?? '');
  if (home) s = s.split(home).join('~');
  return s
    .replace(/(authToken|_auth|token|password)([=:]\s*)\S+/gi, '$1$2***')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '***')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-400);
}

/** Секунды FloodWait из ошибки GramJS (FloodWaitError.seconds или FLOOD_WAIT_X); нет — null. */
export function floodWaitSeconds(e) {
  if (!e) return null;
  const code = String(e.errorMessage ?? e.message ?? '');
  if (Number.isFinite(e.seconds) && /FLOOD/i.test(code + (e.constructor?.name ?? ''))) return Math.max(0, Math.round(e.seconds));
  const m = code.match(/FLOOD(?:_PREMIUM)?_WAIT_(\d+)/i) ?? code.match(/wait of (\d+) seconds/i);
  return m ? Number(m[1]) : null;
}

/** Ошибка Telegram → человеческий русский текст (без номеров/кодов-секретов). */
export function humanizeTgError(e) {
  const code = String(e?.errorMessage ?? e?.message ?? e ?? '').trim();
  const flood = floodWaitSeconds(e);
  if (flood !== null) return `Telegram просит подождать ${flood} сек (лимит запросов)`;
  const map = [
    [/PHONE_NUMBER_INVALID/, 'Номер не принят — формат +79991234567'],
    [/PHONE_NUMBER_BANNED/, 'Этот номер заблокирован в Telegram'],
    [/PHONE_NUMBER_UNOCCUPIED/, 'На этот номер нет аккаунта Telegram — сначала зарегистрируй его в приложении'],
    [/PHONE_CODE_INVALID/, 'Код неверный — введи ещё раз'],
    [/PHONE_CODE_EXPIRED/, 'Код истёк — начни вход заново'],
    [/PHONE_CODE_EMPTY|Code is empty/, 'Код не введён'],
    [/PASSWORD_HASH_INVALID/, 'Пароль 2FA неверный — введи ещё раз'],
    [/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/, 'api_id / api_hash не приняты Telegram — проверь их на my.telegram.org'],
    [/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/, 'Сессия Telegram больше не действует — войди заново'],
    [/USERNAME_NOT_OCCUPIED|USERNAME_INVALID|No user has/, 'Бот-синтезатор с таким ником не найден'],
    [/YOU_BLOCKED_USER|USER_IS_BLOCKED/, 'Бот-синтезатор заблокирован в этом аккаунте — разблокируй его в Telegram'],
    [/AUTH_USER_CANCEL/, 'Вход отменён'],
    [/TIMEOUT|timed? ?out/i, 'Telegram не ответил вовремя — проверь интернет'],
  ];
  for (const [re, text] of map) if (re.test(code)) return text;
  return `Ошибка Telegram: ${code.replace(/\+?\d{7,}/g, '***').slice(0, 120) || 'неизвестная'}`;
}

/** Ошибки, при которых вход стоит повторить (неверный код/пароль) — ждём новый ввод. */
export function isRetryableLoginError(e) {
  return /PHONE_CODE_INVALID|PASSWORD_HASH_INVALID/.test(String(e?.errorMessage ?? e?.message ?? ''));
}

/** Валидация формы входа; ошибка → текст, ок → null. */
export function validateLoginInput({ apiId, apiHash, phone } = {}) {
  if (!/^\d{3,12}$/.test(String(apiId ?? '').trim())) return 'api_id — это число из my.telegram.org';
  if (!/^[a-f0-9]{32}$/i.test(String(apiHash ?? '').trim())) return 'api_hash — 32 символа из my.telegram.org';
  if (!/^\+?\d{7,16}$/.test(String(phone ?? '').replace(/[\s()-]/g, ''))) return 'Телефон — в формате +79991234567';
  return null;
}

/** Ответ Silero — аудио? (voice / audio / кружок / документ audio/*). */
export function isSileroAudioMessage(msg) {
  if (!msg) return false;
  if (msg.voice || msg.audio || msg.videoNote) return true;
  const mime = String(msg.document?.mimeType ?? '');
  return /^audio\//i.test(mime);
}

// ---------------------------------------------------------------------------
// Хранилища в data/
// ---------------------------------------------------------------------------

/** Выбор голоса зрителями: data/tts-voices.json { login: voice } (до 5000 записей). */
export class TtsVoiceStore {
  constructor({ file = path.join(DATA_DIR, 'tts-voices.json') } = {}) {
    this.file = file;
    const raw = loadJson(file, {}) ?? {};
    this.map = new Map();
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw)) {
        const voice = normalizeVoiceName(v);
        const login = String(k).toLowerCase();
        if (voice && /^[a-z0-9_]{1,25}$/.test(login)) this.map.set(login, voice);
      }
    }
  }
  get(login) { return this.map.get(String(login ?? '').toLowerCase()) ?? null; }
  set(login, voice) {
    const key = String(login ?? '').toLowerCase();
    const v = normalizeVoiceName(voice);
    if (!/^[a-z0-9_]{1,25}$/.test(key) || !v) return false;
    this.map.delete(key);
    this.map.set(key, v);
    while (this.map.size > 5000) this.map.delete(this.map.keys().next().value);
    return this._save();
  }
  reset(login) {
    if (this.map.delete(String(login ?? '').toLowerCase())) return this._save();
    return true;
  }
  _save() {
    try { saveJson(this.file, Object.fromEntries(this.map)); return true; } catch { return false; }
  }
}

/** Секреты Telegram: data/tts-silero.json { apiId, apiHash, session, account }. Наружу — только status(). */
export class TtsSecretsStore {
  constructor({ file = path.join(DATA_DIR, 'tts-silero.json') } = {}) {
    this.file = file;
    const raw = loadJson(file, null);
    this.data = raw && typeof raw === 'object' ? raw : {};
  }
  get hasSession() { return Boolean(this.data.session && this.data.apiId && this.data.apiHash); }
  save(next) {
    this.data = { ...next };
    saveJson(this.file, this.data);
  }
  clear() {
    this.data = {};
    try { fs.rmSync(this.file, { force: true }); } catch {}
  }
  /** Срез без секретов. */
  status() {
    return { saved: this.hasSession, account: this.data.account ? String(this.data.account) : null };
  }
}

// ---------------------------------------------------------------------------
// Рантайм
// ---------------------------------------------------------------------------

/** Версия установленного GramJS из node_modules бота (без импорта модуля); нет — null. */
export function installedGramVersion(root = ROOT) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'telegram', 'package.json'), 'utf8'));
    return typeof pkg?.version === 'string' ? pkg.version : null;
  } catch { return null; }
}

/**
 * Загрузка GramJS (CJS-пакет) из ESM. Проверено на telegram@2.26.22:
 * import('telegram') отдаёт TelegramClient/Api/Logger; подпапки без exports-карты,
 * поэтому 'telegram/sessions' (импорт папки) в ESM НЕ работает — только
 * 'telegram/sessions/index.js' и 'telegram/events/index.js'.
 */
export async function loadGramJs() {
  let main;
  try {
    main = await import('telegram');
  } catch (e) {
    const err = new Error('GramJS не установлен — нажми «Установить GramJS» в панели (Настройки → 🗣 TTS)');
    err.code = 'TTS_NO_GRAMJS';
    err.cause = e;
    throw err;
  }
  const sessions = await import('telegram/sessions/index.js');
  const events = await import('telegram/events/index.js');
  const pick = (mod, key) => mod?.[key] ?? mod?.default?.[key];
  const gram = {
    TelegramClient: pick(main, 'TelegramClient'),
    Api: pick(main, 'Api'),
    Logger: pick(main, 'Logger'),
    StringSession: pick(sessions, 'StringSession'),
    NewMessage: pick(events, 'NewMessage'),
  };
  for (const [k, v] of Object.entries(gram)) {
    if (typeof v !== 'function' && typeof v !== 'object') throw new Error(`GramJS: не нашлась часть «${k}» — версия пакета не та?`);
  }
  return gram;
}

export class TtsSilero {
  /**
   * @param {object} o
   * @param {object} o.settings  живые настройки бота (читается settings.ttsSilero)
   * @param {object} o.overlay   шина SSE (push({kind:'tts', url, volume}))
   * @param {Function} o.log     (message, level) → системный лог/diag
   * @param {Function} [o.say]   (broadcasterId, text) → ответ в чат (!voice)
   * @param {string} [o.dataDir] папка data/ (самотест — временная)
   * @param {string} [o.root]    корень бота (node_modules, cwd npm)
   * @param {Function} [o.loadGram] загрузчик GramJS (самотест подменяет)
   * @param {Function} [o.spawnFn] spawn для npm (самотест подменяет)
   */
  constructor({ settings, overlay, log = () => {}, say = null, dataDir = DATA_DIR, root = ROOT, loadGram = loadGramJs, spawnFn = spawn } = {}) {
    this.settings = settings;
    this.overlay = overlay;
    this.log = log;
    this.say = say;
    this.root = root;
    this.loadGram = loadGram;
    this.spawnFn = spawnFn;
    this.cacheDir = path.join(dataDir, 'tts-cache');
    this.voices = new TtsVoiceStore({ file: path.join(dataDir, 'tts-voices.json') });
    this.secrets = new TtsSecretsStore({ file: path.join(dataDir, 'tts-silero.json') });

    this.install = { running: false, lastError: null, lastOk: null, proc: null };
    this.client = null;
    this.connected = false;
    this.connecting = false;
    this.account = this.secrets.data.account ?? null;
    this.lastError = null;
    this.botId = null;
    this.login = null;        // { step, error, seq, waiter, client, cancelled }
    this.queue = [];
    this.working = false;
    this.waiter = null;       // ожидание ответа Silero на текущий запрос
    this.lastResult = null;   // { ok, text, at }
    this.fetchFn = (url, opts) => fetch(url, opts); // VTS P.O.G. (подменяется в тестах)
  }

  get usePog() { return this.cfg.engine === 'vtspog'; }
  /** Голос Silero, но играет VTS P.O.G. (аудио уходит в /pog64). */
  get sileroToPog() { return this.cfg.engine === 'silero_pog'; }

  /** Готовое аудио Silero → VTS P.O.G. (POST /pog64). */
  async sendAudioToPog(buf, ext, user = '') {
    const base = normalizePogUrl(this.cfg.pogUrl || TTS_SILERO_DEFAULTS.pogUrl);
    if (!base) return { ok: false, error: 'адрес VTS P.O.G. — только http://127.0.0.1:порт или http://localhost:порт' };
    const body = pog64Body(buf, ext, user);
    if (!body) return { ok: false, error: `P.O.G. принимает mp3/wav, а пришёл ${ext}` };
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), POG_TIMEOUT_MS * 2);
    t.unref?.();
    try {
      const r = await this.fetchFn(`${base}/pog64`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal,
      });
      return r?.ok ? { ok: true } : { ok: false, error: `VTS P.O.G. ответил ${r?.status ?? '—'}` };
    } catch (e) {
      return { ok: false, error: `VTS P.O.G. ${e?.name === 'AbortError' ? 'не ответил за 10 с' : 'не запущен или другой порт'} (${base})` };
    } finally {
      clearTimeout(t);
    }
  }

  /** Попросить Silero присылать mp3 (команда /mp3); ответ бота — текст, ждём до 10 с и не разбираем. */
  async _askMp3() {
    const pending = this._awaitResponse(10_000);
    try { await this._send(SILERO_MP3_COMMAND); } catch (e) { this.waiter?.resolve(null); await pending; throw e; }
    await pending;
    this._mp3Client = this.client;
    this.log('🗣 TTS: попросила Silero присылать mp3 (/mp3) — для VTS P.O.G.', 'info');
  }

  /** Отдать текст программе VTS P.O.G. — озвучит она (своим движком, с ротиком модели). */
  async sendToPog(text, user = '') {
    const cfg = this.cfg;
    const url = pogRequestUrl(cfg.pogUrl || TTS_SILERO_DEFAULTS.pogUrl, { text, user, tts: cfg.pogTts, voice: cfg.pogVoice });
    if (!url) return this._pogResult(false, 'адрес VTS P.O.G. — только http://127.0.0.1:порт или http://localhost:порт');
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), POG_TIMEOUT_MS);
    t.unref?.();
    try {
      const r = await this.fetchFn(url, { signal: ctl.signal });
      if (!r?.ok) return this._pogResult(false, `VTS P.O.G. ответил ${r?.status ?? '—'}`);
      return this._pogResult(true, 'отправлено в VTS P.O.G.');
    } catch (e) {
      const why = e?.name === 'AbortError' ? 'не ответил за 5 с' : 'не запущен или другой порт';
      return this._pogResult(false, `VTS P.O.G. ${why} (${cfg.pogUrl || TTS_SILERO_DEFAULTS.pogUrl})`);
    } finally {
      clearTimeout(t);
    }
  }

  _pogResult(ok, text) {
    this._result(ok, text);
    return ok ? { ok: true } : { ok: false, error: text };
  }

  get cfg() { return this.settings?.ttsSilero ?? TTS_SILERO_DEFAULTS; }

  /** Срез для панели (GET /api/tts/status). БЕЗ секретов: только факты подключения. */
  status() {
    const version = installedGramVersion(this.root);
    return {
      enabled: this.cfg.enabled === true,
      engine: this.usePog ? 'vtspog' : 'silero',
      installed: Boolean(version),
      version,
      wantVersion: TTS_GRAMJS_VERSION,
      installing: this.install.running,
      installKind: this.install.running ? (this.install.kind || 'install') : null,
      installError: this.install.lastError,
      sessionSaved: this.secrets.hasSession,
      connected: this.connected,
      connecting: this.connecting,
      account: this.account,
      lastError: this.lastError,
      login: this.login ? { step: this.login.step, error: this.login.error } : null,
      queue: this.queue.length,
      busy: this.working,
      lastResult: this.lastResult,
    };
  }

  // ---------------- установка GramJS ----------------

  /** npm install telegram@pin в корне бота. Одна установка за раз, таймаут 5 мин. */
  startInstall() {
    return this._runNpm('install');
  }

  /**
   * Удалить GramJS (npm uninstall в корне бота). Сначала отключаемся от Telegram.
   * Сессия в data/tts-silero.json НЕ стирается — после повторной установки вход не нужен
   * (стереть её — кнопка «Выйти из Telegram»).
   */
  async startUninstall() {
    if (this.install.running) return { ok: false, error: 'npm уже работает — дождись окончания' };
    if (!installedGramVersion(this.root)) return { ok: false, error: 'GramJS и так не установлен' };
    this.install.running = true; // занять до отключения, чтобы не стартовала установка
    try { await this.stop(); } catch {}
    this.install.running = false;
    return this._runNpm('uninstall');
  }

  /** Запуск npm (kind: install | uninstall). Одна операция за раз, таймаут 5 мин. */
  _runNpm(kind) {
    if (this.install.running) return { ok: false, error: kind === 'install' ? 'Установка уже идёт' : 'npm уже работает — дождись окончания' };
    const uninstall = kind === 'uninstall';
    const spec = npmInstallSpec(process.platform, uninstall ? TTS_NPM_UNINSTALL_ARGS : TTS_NPM_ARGS);
    this.install.running = true;
    this.install.kind = kind;
    this.install.lastError = null;
    this.log(uninstall
      ? '🗣 TTS: удаляю GramJS — npm uninstall, до 5 минут'
      : `🗣 TTS: ставлю GramJS (telegram@${TTS_GRAMJS_VERSION}) — npm install, до 5 минут`, 'info');
    let out = '';
    const grab = (b) => { out = (out + String(b)).slice(-4000); };
    let proc;
    try {
      proc = this.spawnFn(spec.cmd, spec.args, { cwd: this.root, shell: spec.shell, windowsHide: true, env: process.env });
    } catch (e) {
      this.install.running = false;
      this.install.lastError = `npm не запустился: ${sanitizeInstallOutput(e?.message ?? e)}`;
      this.log(`🗣 TTS: ${this.install.lastError}`, 'error');
      return { ok: false, error: this.install.lastError };
    }
    this.install.proc = proc;
    let done = false;
    const finish = (code, errText) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.install.running = false;
      this.install.proc = null;
      const version = installedGramVersion(this.root);
      const ok = uninstall ? (code === 0 && !version) : (code === 0 && version);
      if (ok) {
        this.install.lastOk = Date.now();
        if (uninstall) this.log('🗣 TTS: GramJS удалён', 'info');
        else {
          this.log(`🗣 TTS: GramJS установлен (telegram@${version})`, 'info');
          this.apply();
        }
      } else {
        const tail = sanitizeInstallOutput(errText || out);
        this.install.lastError = `npm завершился с кодом ${code ?? '—'}${tail ? `: ${tail.slice(-240)}` : ''}`;
        this.log(`🗣 TTS: ${uninstall ? 'удаление' : 'установка'} GramJS не удалась — ${this.install.lastError}`, 'error');
      }
    };
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && proc.pid) spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
        else proc.kill('SIGTERM');
      } catch {}
      finish(null, 'таймаут 5 минут — проверь интернет/прокси и попробуй ещё раз');
    }, TTS_INSTALL_TIMEOUT_MS);
    timer.unref?.();
    proc.stdout?.on('data', grab);
    proc.stderr?.on('data', grab);
    proc.on('error', (e) => finish(null, `npm не запустился (${e?.code ?? e?.message ?? e}) — установлен ли Node.js с npm?`));
    proc.on('close', (code) => finish(code, ''));
    return { ok: true };
  }

  // ---------------- подключение ----------------

  _makeClient(gram, session, apiId, apiHash) {
    const opts = { connectionRetries: 5, autoReconnect: true };
    try { opts.baseLogger = new gram.Logger('error'); } catch {}
    return new gram.TelegramClient(new gram.StringSession(session || ''), Number(apiId), String(apiHash), opts);
  }

  /** Привести рантайм к настройкам: включено + есть сессия → подключиться; выключено → отключиться. */
  apply() {
    if (this.cfg.enabled === true) {
      if (!this.connected && !this.connecting && !this.login && this.secrets.hasSession && installedGramVersion(this.root)) {
        this.connectSaved().catch(() => {});
      }
    } else {
      this.queue.length = 0;
      if (this.client) this._disconnect().catch(() => {});
    }
  }

  /** Подключение сохранённой сессией (старт бота / включение тумблера). */
  async connectSaved() {
    if (!this.secrets.hasSession) return false;
    this.connecting = true;
    this.lastError = null;
    try {
      const gram = await this.loadGram();
      const { apiId, apiHash, session } = this.secrets.data;
      const client = this._makeClient(gram, session, apiId, apiHash);
      await client.connect();
      if (!(await client.checkAuthorization())) {
        try { await client.destroy(); } catch {}
        throw Object.assign(new Error('SESSION_REVOKED'), { errorMessage: 'SESSION_REVOKED' });
      }
      await this._attach(gram, client);
      this.log(`🗣 TTS: Telegram подключён${this.account ? ` (${this.account})` : ''}`, 'info');
      return true;
    } catch (e) {
      this.lastError = e?.code === 'TTS_NO_GRAMJS' ? e.message : humanizeTgError(e);
      this.log(`🗣 TTS: подключение к Telegram не удалось — ${this.lastError}`, 'warn');
      return false;
    } finally {
      this.connecting = false;
    }
  }

  /** Клиент авторизован: узнать аккаунт, найти бота-синтезатора, слушать входящие. */
  async _attach(gram, client) {
    if (this.client && this.client !== client) await this._disconnect().catch(() => {});
    this.client = client;
    const me = await client.getMe();
    this.account = me?.username ? `@${me.username}` : (me?.firstName ? String(me.firstName).slice(0, 40) : 'аккаунт без ника');
    if (this.secrets.data.account !== this.account) {
      try { this.secrets.save({ ...this.secrets.data, account: this.account }); } catch {}
    }
    await this._resolveBot();
    client.addEventHandler((ev) => this._onIncoming(ev), new gram.NewMessage({ incoming: true }));
    this.connected = true;
  }

  async _resolveBot() {
    this.botId = null;
    const target = normalizeTargetBot(this.cfg.targetBot) || TTS_SILERO_DEFAULTS.targetBot;
    try {
      const ent = await this.client.getEntity(target);
      this.botId = ent?.id != null ? String(ent.id) : null;
      this.botName = target;
    } catch (e) {
      this.lastError = `Бот @${target}: ${humanizeTgError(e)}`;
      this.log(`🗣 TTS: ${this.lastError}`, 'warn');
    }
  }

  async _disconnect() {
    const c = this.client;
    this.client = null;
    this.connected = false;
    this.botId = null;
    if (this.waiter) this.waiter.resolve(null);
    if (c) {
      try { await (c.destroy ? c.destroy() : c.disconnect()); } catch {}
    }
  }

  // ---------------- вход из панели ----------------

  _setLoginStep(step, error = null) {
    if (!this.login) return;
    this.login.step = step;
    this.login.error = error;
    this.login.seq += 1;
  }

  /** Обещание, которое GramJS ждёт в колбэке (код/пароль); резолвит follow-up-эндпоинт. */
  _ask(kind) {
    const L = this.login;
    if (!L || L.cancelled) return Promise.reject(new Error('AUTH_USER_CANCEL'));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        L.cancelled = true;
        L.waiter = null;
        L.timeoutHit = true;
        reject(new Error('AUTH_USER_CANCEL'));
      }, TTS_LOGIN_STEP_TIMEOUT_MS);
      t.unref?.();
      L.waiter = {
        kind,
        resolve: (v) => { clearTimeout(t); L.waiter = null; resolve(v); },
        reject: (e) => { clearTimeout(t); L.waiter = null; reject(e); },
      };
      this._setLoginStep(kind, L.pendingError ?? null);
      L.pendingError = null;
    });
  }

  /** Дождаться, пока шаг входа выйдет из «работаю» (sending/checking) — или таймаут. */
  async _waitLoginSettled(ms = 30_000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const L = this.login;
      if (!L || !['sending', 'checking'].includes(L.step)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    return this.status();
  }

  async loginStart({ apiId, apiHash, phone } = {}) {
    const bad = validateLoginInput({ apiId, apiHash, phone });
    if (bad) return { ok: false, error: bad };
    this._cancelLogin();
    let gram;
    try { gram = await this.loadGram(); } catch (e) { return { ok: false, error: e.message }; }
    await this._disconnect().catch(() => {});
    const id = String(apiId).trim();
    const hash = String(apiHash).trim();
    const tel = String(phone).replace(/[\s()-]/g, '');
    const client = this._makeClient(gram, '', id, hash);
    const L = { step: 'sending', error: null, seq: 0, waiter: null, client, cancelled: false, pendingError: null };
    this.login = L;
    this.log('🗣 TTS: вход в Telegram — запрашиваю код', 'info');
    client.start({
      phoneNumber: tel,
      phoneCode: () => this._ask('code'),
      password: () => this._ask('password'),
      onError: (e) => {
        if (L.cancelled || this.login !== L) return true;
        if (isRetryableLoginError(e)) { L.pendingError = humanizeTgError(e); return false; }
        L.lastErr = e;
        return true; // остальное — стоп: GramJS бросит AUTH_USER_CANCEL, текст берём из L.lastErr
      },
    }).then(async () => {
      if (this.login !== L) { try { await client.destroy(); } catch {} return; }
      this._setLoginStep('checking');
      const session = client.session.save();
      this.secrets.save({ apiId: id, apiHash: hash, session, account: null });
      await this._attach(gram, client);
      this.secrets.save({ ...this.secrets.data, account: this.account });
      this.login = null;
      this.lastError = null;
      this.log(`🗣 TTS: вход в Telegram выполнен (${this.account})`, 'info');
      // фича выключена — сессию сохранили, но висеть на связи не будем (включение тумблера подключит)
      if (this.cfg.enabled !== true) await this._disconnect();
    }).catch(async (e) => {
      if (this.login !== L) return;
      const err = L.timeoutHit ? new Error('не дождалась кода/пароля 5 минут — начни вход заново') : (L.lastErr ?? e);
      const text = L.timeoutHit ? `Вход отменён: ${err.message}` : humanizeTgError(err);
      this._setLoginStep('error', text);
      this.log(`🗣 TTS: вход в Telegram не удался — ${text}`, 'warn');
      if (this.client === client) await this._disconnect();
      else { try { await client.destroy(); } catch {} }
    });
    return { ok: true, status: await this._waitLoginSettled() };
  }

  async _submitLoginStep(kind, value) {
    const L = this.login;
    if (!L || !L.waiter || L.waiter.kind !== kind) {
      return { ok: false, error: kind === 'code' ? 'Сейчас код не ждём — начни вход заново' : 'Сейчас пароль не ждём' };
    }
    this._setLoginStep('checking');
    L.waiter.resolve(value);
    return { ok: true, status: await this._waitLoginSettled() };
  }

  loginCode(code) {
    const c = String(code ?? '').replace(/\D/g, '');
    if (c.length < 4 || c.length > 8) return Promise.resolve({ ok: false, error: 'Код — 4–8 цифр из Telegram' });
    return this._submitLoginStep('code', c);
  }

  loginPassword(password) {
    const p = String(password ?? '');
    if (!p || p.length > 256) return Promise.resolve({ ok: false, error: 'Введи пароль 2FA' });
    return this._submitLoginStep('password', p);
  }

  _cancelLogin() {
    const L = this.login;
    if (!L) return;
    L.cancelled = true;
    this.login = null;
    try { L.waiter?.reject(new Error('AUTH_USER_CANCEL')); } catch {}
    try { L.client?.destroy?.(); } catch {}
  }

  /** Выход: завершить сессию в Telegram (по возможности), стереть секреты из data/. */
  async logout() {
    this._cancelLogin();
    const c = this.client;
    if (c && this.connected) {
      try {
        const gram = await this.loadGram();
        await c.invoke(new gram.Api.auth.LogOut());
      } catch { /* сессию в Telegram можно завершить и вручную: Настройки → Устройства */ }
    }
    await this._disconnect();
    this.secrets.clear();
    this.account = null;
    this.lastError = null;
    this.queue.length = 0;
    this.log('🗣 TTS: выход из Telegram — сессия стёрта из data/', 'info');
    return { ok: true };
  }

  // ---------------- чат → очередь ----------------

  /**
   * Сообщение чата Twitch (EventSub channel.chat.message). Вызывается из
   * конвейера index.js через void+catch: сбой здесь не роняет чат.
   */
  async handleChat(event, { botUserId = null } = {}) {
    const cfg = this.cfg;
    if (cfg.enabled !== true) return;
    const login = String(event?.chatter_user_login ?? '').toLowerCase();
    const text = String(event?.message?.text ?? '');
    if (!login || !text) return;
    if (botUserId && String(event?.chatter_user_id ?? '') === String(botUserId)) return; // свои ответы бота не озвучиваем
    // голоса !voice — это голоса Silero; в режиме VTS P.O.G. голос выбирает P.O.G.
    const cmd = this.usePog ? { handled: false } : handleVoiceCommand(login, text, cfg, this.voices, { level: ttsUserLevel(event) });
    if (cmd.handled) {
      if (cmd.reply && this.say) await this.say(String(event?.broadcaster_user_id ?? ''), `@${login} ${cmd.reply}`);
      return;
    }
    if (cfg.source === 'reward') return; // озвучка только наградой: обычный чат не читаем (!voice работает)
    // доступ, команда-префикс («!tts текст» → «текст»), кулдаун зрителя
    this._ttsLastAt ??= new Map();
    const gated = ttsGate(event, cfg, { lastAt: this._ttsLastAt });
    if (gated === null) return;
    const prepared = ttsPrepareText(login, gated, cfg);
    if (!prepared) return;
    if (Number(cfg.cooldownSec) > 0) {
      this._ttsLastAt.set(login, Date.now());
      if (this._ttsLastAt.size > 5000) this._ttsLastAt.clear(); // память не растёт бесконечно
    }
    if (this.usePog) { await this.sendToPog(prepared, login); return; }
    const { voice } = ttsVoiceForUser(login, cfg, this.voices);
    this.enqueue(buildSileroRequest(voice, prepared), { toPog: this.sileroToPog, user: login });
  }

  /**
   * Награда за баллы канала (EventSub channel_points_custom_reward_redemption.add).
   * Озвучивается текст из поля ввода награды голосом зрителя. Доступ, команда и
   * кулдаун чата тут не действуют (их заменяют баллы); ЧС ников/фраз, вырезание
   * латиницы и длина — действуют. {@return {handled, ok, reason?}} — ok:false = баллы
   * стоит вернуть (озвучка выключена/не подключена, текст пуст или отфильтрован, очередь полна).
   */
  handleRedemption(event) {
    const cfg = this.cfg;
    const title = event?.reward?.title ?? event?.reward_name ?? '';
    if (!ttsRewardMatches(cfg, title)) return { handled: false, ok: false };
    if (cfg.enabled !== true) return { handled: true, ok: false, reason: 'озвучка выключена' };
    const login = String(event?.user_login ?? '').toLowerCase();
    const prepared = ttsPrepareText(login, String(event?.user_input ?? ''), { ...cfg, ignoreCommands: false });
    if (!prepared) return { handled: true, ok: false, reason: 'нечего озвучить (пусто или отфильтровано)' };
    if (this.usePog) {
      return this.sendToPog(prepared, login).then((r) => (r.ok ? { handled: true, ok: true } : { handled: true, ok: false, reason: r.error }));
    }
    const { voice } = ttsVoiceForUser(login, cfg, this.voices);
    const r = this.enqueue(buildSileroRequest(voice, prepared), { toPog: this.sileroToPog, user: login });
    return r.ok ? { handled: true, ok: true } : { handled: true, ok: false, reason: r.error };
  }

  /** В очередь; переполнение — новое сообщение отбрасывается (старые уже ждут дольше).
   *  onAudio({ id, url, volume }) — аудио отдаётся заказчику (озвучка доната играет
   *  в своём алерте на /overlay), а НЕ событием kind:'tts' на /tts; onFail(текст) —
   *  синтез не удался. Без хуков — прежний путь (страница /tts). */
  enqueue(request, { test = false, onAudio = null, onFail = null, toPog = false, user = '' } = {}) {
    if (!this.connected) return { ok: false, error: 'Telegram не подключён' };
    if (this.queue.length >= TTS_QUEUE_MAX) return { ok: false, error: 'Очередь озвучки переполнена' };
    this.queue.push({ request, test, onAudio, onFail, toPog: toPog === true && !onAudio, user });
    this._pump();
    return { ok: true, position: this.queue.length };
  }

  /** «▶ Тест» из панели: фраза через весь конвейер (Telegram → Silero → /tts). */
  test(text = '') {
    if (this.usePog) {
      const t = ttsPrepareText('', String(text || 'Проверка связи. Раз, два, три.'), { ...this.cfg, blacklistUsers: [], blacklistPhrases: [], ignoreCommands: false })
        ?? 'проверка связи';
      return this.sendToPog(t, 'тест');
    }
    if (!installedGramVersion(this.root)) return { ok: false, error: 'GramJS не установлен' };
    if (!this.connected && this.cfg.enabled !== true) return { ok: false, error: 'Озвучка выключена — включи тумблер и сохрани' };
    if (!this.connected) return { ok: false, error: this.connecting ? 'Ещё подключаюсь к Telegram — секунду' : 'Telegram не подключён — войди в аккаунт' };
    const t = ttsPrepareText('', String(text || 'Проверка связи. Раз, два, три.'), { ...this.cfg, blacklistUsers: [], blacklistPhrases: [], ignoreCommands: false })
      ?? 'проверка связи';
    return this.enqueue(buildSileroRequest(ttsDefaultVoice(this.cfg), t), { test: true, toPog: this.sileroToPog, user: 'тест' });
  }

  _pump() {
    if (this.working) return;
    this.working = true;
    (async () => {
      try {
        while (this.queue.length) {
          if (!this.connected || !this.client) { this.queue.length = 0; break; }
          const item = this.queue.shift();
          try {
            await this._synthesize(item);
          } catch (e) {
            this._result(false, humanizeTgError(e), item.test);
          }
          if (!item.delivered && typeof item.onFail === 'function') {
            try { item.onFail(this.lastResult?.text || 'не озвучено'); } catch { /* хук заказчика не роняет очередь */ }
          }
        }
      } finally {
        this.working = false;
      }
    })();
  }

  _result(ok, text, test = false) {
    this.lastResult = { ok, text, at: Date.now(), test };
    if (!ok) this.log(`🗣 TTS: ${text}`, 'warn');
  }

  /** Ждать ответ бота: { message } (аудио), { text } (отказ) или null (таймаут/отключение). */
  _awaitResponse(ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { if (this.waiter?.resolve === done) this.waiter = null; resolve(null); }, ms);
      t.unref?.();
      const done = (v) => { clearTimeout(t); if (this.waiter?.resolve === done) this.waiter = null; resolve(v); };
      this.waiter = { resolve: done };
    });
  }

  /** Входящее сообщение Telegram: интересует только личка от бота-синтезатора. */
  _onIncoming(ev) {
    const msg = ev?.message;
    if (!msg || !this.botId) return;
    if (String(msg.senderId ?? '') !== this.botId) return;
    if (ev.isPrivate === false || msg.isPrivate === false) return;
    if (!this.waiter) return; // поздний ответ после таймаута — пропускаем
    if (isSileroAudioMessage(msg)) this.waiter.resolve({ message: msg });
    else if (String(msg.message ?? msg.text ?? '').trim()) this.waiter.resolve({ text: String(msg.message ?? msg.text) });
  }

  async _send(request) {
    const target = this.botName || normalizeTargetBot(this.cfg.targetBot) || TTS_SILERO_DEFAULTS.targetBot;
    try {
      await this.client.sendMessage(target, { message: request });
    } catch (e) {
      const wait = floodWaitSeconds(e);
      if (wait === null || wait > TTS_FLOOD_MAX_WAIT_SEC) throw e;
      this.log(`🗣 TTS: FloodWait ${wait} сек — жду и повторяю один раз`, 'warn');
      await new Promise((r) => setTimeout(r, wait * 1000 + 500));
      if (!this.client) throw new Error('Telegram отключён во время ожидания');
      await this.client.sendMessage(target, { message: request });
    }
  }

  async _synthesize(item) {
    const { request, test } = item;
    if (!this.botId) await this._resolveBot();
    if (!this.botId) { this._result(false, this.lastError || 'Бот-синтезатор не найден', test); return; }
    // голос Silero → VTS P.O.G.: перед первым таким запросом на этом подключении — /mp3
    if (item.toPog && this._mp3Client !== this.client) await this._askMp3();
    const timeoutMs = Math.max(10, Math.min(180, Number(this.cfg.responseTimeoutSec) || 45)) * 1000;
    const pending = this._awaitResponse(timeoutMs); // ждём ДО отправки: быстрый ответ не проскочит
    try {
      await this._send(request);
    } catch (e) {
      this.waiter?.resolve(null);
      await pending;
      throw e;
    }
    const r = await pending;
    if (!r) { this._result(false, `нет ответа от бота за ${timeoutMs / 1000} сек`, test); return; }
    if (r.text) {
      this._result(false, `бот ответил текстом вместо голоса (подписка/лимит?): «${r.text.replace(/\s+/g, ' ').slice(0, 160)}»`, test);
      return;
    }
    const buf = await this.client.downloadMedia(r.message, {});
    if (!Buffer.isBuffer(buf) || !buf.length) { this._result(false, 'аудио не скачалось', test); return; }
    if (buf.length > TTS_AUDIO_MAX_BYTES) { this._result(false, 'аудио больше 10 МБ — пропущено', test); return; }
    const mime = r.message.document?.mimeType ?? '';
    const ext = sniffTtsAudioExt(buf, mime);
    if (!ext) { this._result(false, 'ответ бота — не похожий на аудио файл', test); return; }
    if (item.toPog) {
      if (ext !== 'mp3' && ext !== 'wav') {
        // /mp3 мог оказаться переключателем (выключил mp3) — пробуем ещё раз и повторяем запрос один раз
        if (!item.mp3Retried) {
          item.mp3Retried = true;
          await this._askMp3();
          return this._synthesize(item);
        }
        this._result(false, `Silero прислал ${ext}, а не mp3 — напиши боту /mp3 вручную в Telegram`, test);
        return;
      }
      const sent = await this.sendAudioToPog(buf, ext, item.user);
      if (!sent.ok) { this._result(false, sent.error, test); return; }
      item.delivered = true;
      this._result(true, test ? 'тест: голос Silero отправлен в VTS P.O.G.' : 'озвучено (VTS P.O.G.)', test);
      return;
    }
    const id = this.saveAudio(buf, ext);
    const volume = Math.max(0, Math.min(100, Number(this.cfg.volume ?? 70))) / 100;
    if (typeof item.onAudio === 'function') {
      item.delivered = true;
      try { item.onAudio({ id, url: `/tts/audio/${id}`, volume }); } catch { /* хук заказчика не роняет очередь */ }
      this._result(true, 'озвучено (донат)', test);
      return;
    }
    item.delivered = true;
    this.overlay?.push?.({ kind: 'tts', url: `/tts/audio/${id}`, volume, test: test === true });
    this._result(true, test ? 'тест: аудио получено и отправлено на /tts' : 'озвучено', test);
  }

  // ---------------- кэш аудио ----------------

  saveAudio(buf, ext) {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const id = newTtsAudioId(ext);
    fs.writeFileSync(path.join(this.cacheDir, id), buf);
    this.cleanCache();
    return id;
  }

  cleanCache(opts = {}) {
    let files = [];
    try {
      files = fs.readdirSync(this.cacheDir)
        .filter((n) => isValidTtsAudioId(n))
        .map((name) => {
          const st = fs.statSync(path.join(this.cacheDir, name));
          return { name, size: st.size, mtimeMs: st.mtimeMs };
        });
    } catch { return []; }
    const drop = pickTtsCacheEvictions(files, opts);
    for (const n of drop) { try { fs.rmSync(path.join(this.cacheDir, n), { force: true }); } catch {} }
    return drop;
  }

  /** Путь к файлу кэша по id (строгая проверка) или null. */
  audioPath(id) {
    if (!isValidTtsAudioId(id)) return null;
    const full = path.join(this.cacheDir, id);
    return path.dirname(full) === this.cacheDir && fs.existsSync(full) ? full : null;
  }

  async stop() {
    this._cancelLogin();
    this.queue.length = 0;
    await this._disconnect().catch(() => {});
  }
}
