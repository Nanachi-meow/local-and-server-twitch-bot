// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или в частях) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// JS (Node 20+, ESM) — src/bot/module-writer.js
//
// 🧬 ГЕНЕРАТОР МОДУЛЕЙ (система «Агент», этап 3). Хозяйка пишет в чате
// «модуль, сделай команду !погладить кота с рандомным ответом» → ИИ пишет код
// модуля → бот проверяет его (размер, node --check, пробная загрузка в дочернем
// процессе БЕЗ прав: Node permission model) → окно «модуль да / модуль отмена» →
// «да» кладёт модуль НА РАССМОТРЕНИЕ (data/module-pending/<id>.json — код внутри
// JSON, ModuleManager туда не смотрит и ничего не импортирует) → хозяйка читает
// ПОЛНЫЙ код в панели (Агент → 🧬 Модули на рассмотрении) и жмёт «Установить» →
// только тогда файл modules/ai-*.js (выключенным; hot-reload подхватит).
//
// Броня гейтов: settings.agent.moduleWriter выключен ПО УМОЛЧАНИЮ (даже при
// вставленных ключах — глухая тишина); провайдер/модель/ключ пустые → фолбэк
// на основной агент (settings.agent), пусто и там → фича мертва (один warn,
// как у ядра). Своё триггер-слово, свой круг юзеров (дефолт: только стример),
// свой кулдаун 30с и свой семафор _busy — чат-агент не страдает.
//
// Генератору НЕ дают инструменты: в запросе к провайдеру tools отсутствуют
// вообще — только текстовый ответ с кодом. Имя файла считает бот (slug из
// d.name), ИИ его не выбирает.
//
// Пробная загрузка (проверка экспорта) ИСПОЛНЯЕТ топ-левел код модуля, поэтому
// дочерний node стартует с --permission: чтение ФС — только самого черновика,
// запись/дочерние процессы/воркеры/аддоны запрещены движком Node. Сеть permission
// model в Node 22 не режет — её режет преамбула пробы: хук резолва модулей
// (module.registerHooks) не даёт импортировать node:net/http/https/dns/tls/
// child_process/… (и через require, и через process.getBuiltinModule), а
// fetch/WebSocket/EventSource заменены заглушками-отказами. Плюс env только
// SystemRoot, cwd = temp, таймаут-kill деревом. Нет registerHooks (Node < 22.15)
// — пробы не будет: модуль честно отклоняется («обнови Node»).
// ⚠️ Установленный модуль (modules/ai-*.js) — уже обычный модуль бота: при
// загрузке его код исполняется с полными правами, даже если он выключен.
// Поэтому установка — только кнопкой в панели после чтения полного кода.

import { isSourceOnly } from './shared-chat.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DATA_DIR, MODULES_DIR, SETTINGS_FILE, saveJson } from '../store.js';
import {
  AGENT_ANSWER_MAX,
  agentAddTokens,
  agentDailyCap,
  agentDailyCapReached,
  agentDayKey,
  AGENT_CONFIRM_TTL_MS,
  AgentApiError,
  agentErrorText,
  agentUserAllowed,
  buildChatRequest,
  isAgentCancelWord,
  isAgentConfirmWord,
  parseAgentTrigger,
  parseUsage,
  scrubErrorText,
} from './agent.js';
import { killTree } from './vod.js';

/** Дефолты секции settings.agent.moduleWriter (commands.js loadSettings разворачивает их же). */
export const MODULE_WRITER_DEFAULTS = Object.freeze({
  enabled: false,       // из коробки глухо: даже с ключами генератор молчит
  provider: '',         // '' → фолбэк на провайдера основного агента
  model: '',            // '' → модель агента или дефолт пресета
  apiKey: '',           // '' → ключ агента; пусто и там → фича мертва
  baseUrl: '',          // '' → база пресета/агента; провайдеру custom нужен явный (№9)
  triggerWord: 'модуль', // другой префикс, та же механика ядра (список через запятую)
  users: Object.freeze({ streamer: true, mods: false, vips: false, subs: false, followers: false, all: false, list: Object.freeze([]) }),
  maxTokens: 4096,      // потолок ответа модели (длинный код)
  maxModuleKb: 32,      // потолок размера сгенерированного файла
});

export const MODULE_WRITER_COOLDOWN_MS = 30_000;    // не чаще 1 генерации в 30с (бюджет)
export const MODULE_WRITER_API_TIMEOUT_MS = 60_000; // генерация длинная — провайдеру больше времени
export const MODULE_WRITER_CHECK_TIMEOUT_MS = 10_000; // node --check по таймауту
export const MODULE_WRITER_LOAD_TIMEOUT_MS = 15_000;  // пробная загрузка в дочернем процессе
export const MODULE_WRITER_PENDING_TTL_MS = AGENT_CONFIRM_TTL_MS; // окно «модуль да» = 60с
export const MODULE_PENDING_DIR = path.join(DATA_DIR, 'module-pending'); // модули на рассмотрении (вне modules\!)
export const MODULE_PENDING_MAX = 20; // больше — генератор просит разобрать очередь в панели
const PENDING_ID_RE = /^\d{13}-[0-9a-f]{8}$/; // id = имя файла: никаких путей/точек

/**
 * Модули, которые пробе запрещено импортировать (сеть/процессы/обход хуков).
 * node:module — чтобы createRequire не стал обходным путём (хук резолва
 * всё равно ловит и require, но лишняя дверь не нужна).
 */
export const TRIAL_DENIED_BUILTINS = Object.freeze([
  'net', 'http', 'https', 'http2', 'tls', 'dgram', 'dns', 'dns/promises',
  'child_process', 'worker_threads', 'cluster', 'inspector', 'inspector/promises',
  'vm', 'wasi', 'module', 'repl', 'trace_events', 'diagnostics_channel',
]);

/** Флаг permission model: --permission (Node ≥22.13), раньше — --experimental-permission. */
export function trialPermissionFlag() {
  try {
    if (process.allowedNodeEnvironmentFlags?.has?.('--permission')) return '--permission';
  } catch { /* старый Node — ниже фолбэк */ }
  return '--experimental-permission';
}

/**
 * Скрипт пробной загрузки (для node --input-type=module -e). Преамбула ДО
 * импорта черновика: хук резолва режет сетевые/процессные builtin'ы, заглушки
 * fetch/WebSocket/EventSource, обёртка process.getBuiltinModule. Потом импорт,
 * слепок экспорта в stdout и немедленный exit — таймеры модуля не доживают.
 * Коды выхода: 0 — ок, 1 — модуль упал, 2 — экспорт не объект, 4 — нет хуков (старый Node).
 */
export function buildTrialScript(fileUrl) {
  return [
    `const DENY = new Set(${JSON.stringify(TRIAL_DENIED_BUILTINS)});`,
    "const isDenied = (s) => DENY.has(String(s ?? '').replace(/^node:/, ''));",
    "const denied = (what) => { const e = new Error(`пробная загрузка: «${what}» запрещён`); e.code = 'ERR_ACCESS_DENIED'; return e; };",
    "const nodeModule = await import('node:module');",
    "if (typeof nodeModule.registerHooks !== 'function') process.exit(4);",
    'nodeModule.registerHooks({ resolve(spec, ctx, next) { if (isDenied(spec)) throw denied(spec); return next(spec, ctx); } });',
    'const gbm = process.getBuiltinModule;',
    "Object.defineProperty(process, 'getBuiltinModule', { value: (id) => { if (isDenied(id)) throw denied(id); return gbm ? gbm.call(process, id) : undefined; }, writable: false, configurable: false });",
    "for (const k of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest']) Object.defineProperty(globalThis, k, { value: () => { throw denied(k); }, writable: false, configurable: false });",
    `import(${JSON.stringify(String(fileUrl))}).then((m) => {`,
    "  const d = m.default ?? m;",
    "  if (!d || typeof d !== 'object' || Array.isArray(d)) process.exit(2);",
    "  const out = JSON.stringify({ keys: Object.keys(d), name: typeof d.name === 'string' ? d.name : '' });",
    "  process.stdout.write(`${out}\n`, () => process.exit(0));",
    "}).catch((e) => { process.stderr.write(String(e?.code ?? '') + ' ' + String(e?.message ?? e).slice(0, 300), () => process.exit(1)); });",
  ].join('\n');
}

/**
 * Выборка кода из ответа модели: ПЕРВЫЙ блок ```js (или ```javascript).
 * Markdown-мусор вокруг срезается; ```json и прочие языки не берутся.
 * Блока нет → null (честный отказ, а не «поставим что-нибудь»).
 */
export function extractJsCodeBlock(text) {
  const m = String(text ?? '').match(/```(?:js|javascript)\b[ \t]*(?:\r?\n)?([\s\S]*?)(?:\r?\n)?```/i);
  return m ? m[1].trim() : null;
}

/** Имя модуля (от ИИ) → slug имени файла: [a-z0-9-]; пусто/кириллица → 'module'. */
export function slugifyModuleName(name) {
  const slug = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'module';
}

/** Путь хранилища модуля (data/module-store/<name>.json) — тем же правилом имени, что modules.js. */
export function moduleStoreFile(name) {
  const safe = String(name || 'mod').replace(/[^a-zA-Z0-9а-яА-ЯёЁ._-]/g, '_').slice(0, 60) || 'mod';
  return path.join(DATA_DIR, 'module-store', `${safe}.json`);
}

/**
 * Окружение дочерних процессов проверок: экскурс process.env ЗАПРЕЩЁН. PATH для
 * node НЕ нужен — exe запускаем по абсолютному пути (process.execPath); из env
 * оставляем ТОЛЬКО SystemRoot (на Windows без него node не стартует). Секретов
 * тут нет и быть не может: ключи живут в settings, не в env (№1).
 */
function childEnv() {
  const env = {};
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return env;
}

/** Сжатый справочник API модулей (ДОКУМЕНТАЦИЯ.md → «Модули» + суть modules/example.js). */
export function buildModuleWriterSystemPrompt() {
  return [
    'Ты — генератор модулей Twitch-бота (Node 20+, ESM). По просьбе из чата пиши ГОТОВЫЙ код одного модуля.',
    'Справочник API. Модуль — файл с export default {...}:',
    "• name: 'имя-латиницей' (краткое, для панели), description: 'что делает', settings: {ключ: значение} — настройки по умолчанию.",
    "• commands: { 'имя-без-!': ... } — три формы: строка = простой ответ ('факт': '{user}, котики 🐱', работают шаблоны {user}/{uptime}); объект = фан-схема ({ mode:'roll', rollMin:0, rollMax:100, cooldown:5, response:'{user} на {roll}%' }); async-функция = полный API ('профиль': async (session, args, api) => { await api.say('...'); }).",
    "• events: { 'хук': async (ev, api) => {} } — хуки: 'chat.message' (каждое сообщение, return false = перехватить), 'follow', 'raid', 'sub', 'resub', 'subgift', 'chat.notification', 'stream.online', 'stream.offline', 'redemption' (награда канала), 'channel.update' (смена категории/титула: {broadcaster_user_id, title, category_name}), 'donation' (донат {id, source, amount ₽, user, login, message}; api.say() пишет в основной канал), 'tick' (раз в 20 сек).",
    '• async start(api) / async stop(api) — lifecycle; в stop вызови api.store.save().',
    'Объект api (в командах-функциях, хуках, start/stop):',
    "чат: await api.say(текст, {channel}?) — в чат; await api.announce(текст, {color}) — цветной анонс; await api.pin(текст) — закрепить; await api.shoutout(ник) — шатаут Twitch.",
    "данные: api.store.get(ключ, дефолт)/set/delete/all/save — персистентное хранилище (переживает рестарт); api.settings — настройки модуля; api.state.counters/running/channels — состояние бота; api.log(текст) — лог панели; api.stop() — выключить сам модуль.",
    "сеть: await api.helix.get/post/del(путь, query|body) — Twitch Helix токеном бота (await api.helix.get('/users', { login: ник })); api.broadcaster.helix.get/post/del — то же токеном стримера (награды; без входа стримера вернёт {error}); await api.fetch(url, {method, headers, body}) — внешний HTTP → { status, body }.",
    "прочее: api.obs.setScene/getScenes/toggleSource — OBS (без подключения {error}); api.overlay.push(payload) — событие в оверлей; api.setInterval(fn, мс), api.setTimeout(fn, мс) — ТОЛЬКО такие таймеры (обычные запрещены — бот их не вычистит); api.channel — логин канала события (или null).",
    'Правила: не используй require() и импорты кроме node:*; не вставляй адреса и ключи; случайные ответы делай массивом вариантов с рандомным выбором; код цельный и рабочий, без заглушек.',
    'Верни ТОЛЬКО один код-блок ```js ... ``` — без пояснений до и после.',
  ].join('\n');
}

/**
 * 🧬 Генератор модулей. Зависимости — как у ChatAgent (helix/auth/channels для
 * гейтов и чата, journal — общий журнал агента с undo); dir/tempDir/spawner
 * подменяемы для самотеста (БОТ НЕ ДОЛЖЕН писать в настоящий modules\ на тестах).
 */
export class ModuleWriter {
  constructor({
    settings, logs, journal,
    helix = null, auth = null, channels = null, modules = null,
    dir = MODULES_DIR, tempDir = os.tmpdir(), pendingDir = MODULE_PENDING_DIR,
    log = null, fetcher = null, spawner = null, isFollower = null,
  } = {}) {
    this.isFollower = isFollower; // круг «фоловеры»: проверка через Twitch (кэш у движка команд)
    this.settings = settings;
    this.logs = logs;
    this.journal = journal;   // AgentJournal — общий с чат-агентом (undo-кнопка панели)
    this.helix = helix;       // sendMessage — вопросы и отчёты в чат
    this.auth = auth;         // токен бота: отсев собственных сообщений
    this.channels = channels;
    this.modules = modules;   // ModuleManager — авто-выключение установленного модуля (№10)
    this.dir = dir;           // куда ставим модуль (прод: modules\)
    this.tempDir = tempDir;   // черновики проверок (прод: os.tmpdir, НЕ modules)
    this.pendingDir = pendingDir; // модули на рассмотрении (прод: data/module-pending, НЕ modules)
    this.log = log;           // (message, level) — системный лог
    this.fetcher = fetcher;   // тесты подставляют мок; прод — глобальный fetch
    this._spawner = spawner;  // тесты подставляют мок; прод — spawn node:child_process
    this._lastApiAt = 0;      // свой кулдаун 30с (бюджет на длинной генерации)
    this._warnedUnconfigured = false;
    this._capNotifiedDay = ''; // сутки, за которые уже сказали «лимит токенов» (один раз)
    this._busy = false;       // СВОЙ семафор: один модуль в «полёте», чат-агент не страдает
    this._pending = null;     // { at, by, broadcasterId, code, name, kb, keys, checkFile } — окно «модуль да / модуль отмена»
  }

  cfg() {
    if (!this.settings) return { ...MODULE_WRITER_DEFAULTS, users: { ...MODULE_WRITER_DEFAULTS.users, list: [] } };
    this.settings.agent ??= {};
    this.settings.agent.moduleWriter ??= { ...MODULE_WRITER_DEFAULTS, users: { ...MODULE_WRITER_DEFAULTS.users, list: [] } };
    return this.settings.agent.moduleWriter;
  }

  /** Эффективный конфиг провайдера: пустые поля генератора → фолбэк на основной агент. */
  _effCfg() {
    const w = this.cfg();
    const core = this.settings?.agent ?? {};
    return {
      provider: String(w.provider ?? '').trim() || String(core.provider ?? 'deepseek'),
      apiKey: String(w.apiKey ?? '').trim() || String(core.apiKey ?? ''),
      model: String(w.model ?? '').trim() || String(core.model ?? ''),
      baseUrl: String(w.baseUrl ?? '').trim() || String(core.baseUrl ?? ''),
      maxTokens: Math.max(256, Math.min(8192, Math.round(Number(w.maxTokens) || 4096))),
    };
  }

  /** Сконфигурирован ли генератор: ключ (свой или агента) + известный baseUrl (пресет или свой). */
  configured() {
    const eff = this._effCfg();
    const presetUrl = { openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com/v1', qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', grok: 'https://api.x.ai/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/', custom: '' }[eff.provider] ?? '';
    return Boolean(eff.apiKey) && Boolean(String(eff.baseUrl || presetUrl).trim());
  }

  _systemLog(message, level = 'info') {
    try {
      if (typeof this.log === 'function') this.log(message, level);
      else this.logs?.system?.push?.({ level, message });
    } catch { /* лог не должен ронять генератор */ }
  }

  /** Лёгкий срез для /api/state (внутри agent-среза; ключи — только через /api/settings). */
  state() {
    const cfg = this.cfg();
    return {
      enabled: cfg.enabled === true,
      triggerWord: String(cfg.triggerWord ?? ''),
      configured: this.configured(),
      own: Boolean(String(cfg.apiKey ?? '').trim()),
      pending: this.pendingCount(), // модулей ждут рассмотрения в панели
    };
  }

  /**
   * Вход сообщений чата (index.js зовёт рядом с агентом, НЕ дожидаясь).
   * Все гейты внутри; любой сбой ловится — конвейер чата не страдает.
   */
  async handleChat(event) {
    try {
      const cfg = this.cfg();
      if (cfg?.enabled !== true) return; // из коробки глухо — даже с ключами
      const query = parseAgentTrigger(String(event?.message?.text ?? ''), cfg.triggerWord);
      if (!query) return; // не обращение к генератору
      // собственные сообщения (и ответы бота) генератор не триггерит
      const senderId = String(event?.chatter_user_id ?? '');
      const senderLogin = String(event?.chatter_user_login ?? '').toLowerCase();
      if ((this.auth?.tokens?.userId && senderId === String(this.auth.tokens.userId))
        || (this.auth?.tokens?.login && senderLogin === String(this.auth.tokens.login).toLowerCase())) return;
      const broadcasterId = String(event?.broadcaster_user_id ?? '');
      let inCircle = agentUserAllowed(
        { userId: event?.chatter_user_id, login: event?.chatter_user_login, badges: event?.badges ?? [] },
        cfg,
        broadcasterId,
      );
      if (inCircle === 'follow') {
        inCircle = this.isFollower ? await Promise.resolve(this.isFollower(broadcasterId, senderId, senderLogin)).catch(() => false) : false;
      }
      if (inCircle !== true) return; // вне круга — тишина
      // Окно подтверждения (№3): приоритетнее генерации — живое намерение нельзя
      // ни молча затереть новым, ни просмотреть хвостом. Сообщение с триггером:
      //   • «да» (+ «пж»/«спасибо»-хвосты, №12) от автора/стримера → установка
      //   • «отмена» от автора/стримера → дроп окна + черновик вычищен (№13)
      //   • ЛЮБОЙ другой запрос → подсказка «подтверди или отмени», НЕ генерация
      if (this._pending) {
        const p = this._pending;
        if (Date.now() - p.at > MODULE_WRITER_PENDING_TTL_MS) {
          this._dropPending(p, 'TTL', 'окно подтверждения истекло — модуль не установлен');
          // хвост старого намерения («да»/«отмена» после TTL) — не новая заявка
          if (isAgentConfirmWord(query) || isAgentCancelWord(query)) return;
        } else if (p.broadcasterId === broadcasterId) {
          const canDecide = senderLogin === p.by || senderId === broadcasterId;
          if (canDecide && isAgentCancelWord(query)) {
            this._dropPending(p, 'отмена', 'отменён пользователем — модуль не установлен');
            try { await this._say(broadcasterId, `агент: модуль «${p.name}» отменён — черновик удалён, окно закрыто`); } catch { /* чат недоступен — журнал уже знает */ }
            return;
          }
          if (canDecide && isAgentConfirmWord(query)) {
            // «модуль да» = «одобряю НА РАССМОТРЕНИЕ»: код уходит в data/module-pending
            // (ничего не импортируется и не исполняется); установка в modules\ —
            // только кнопкой «Установить» в панели после чтения ПОЛНОГО кода
            this._pending = null;
            try {
              this._savePending(p, senderLogin);
              try { await this._say(broadcasterId, `агент: модуль «${p.name}» отложен на рассмотрение — прочитай полный код и установи в панели: Агент → 🧬 Модули на рассмотрении`); } catch { /* чат недоступен — журнал уже знает */ }
            } catch (e) {
              this._rmDraft(p); // сохранение не удалось — черновик не сиротим (№13)
              this._journalAdd({ tool: 'module_pending', ok: false, user: senderLogin, channel: broadcasterId, args: `pending ${p.name}`, result: `не сохранён: ${agentErrorText(e)}`, undo: null });
              try { await this._say(broadcasterId, `агент: модуль не сохранён — ${agentErrorText(e)}`); } catch { /* чат недоступен */ }
            }
            return;
          }
          // живое окно + другой запрос: подсказка вместо генерации (лечит и гонку
          // поколений, и хвосты-огрызки — новых вызовов провайдера НЕ будет)
          this._journalAdd({ tool: 'module_preview', ok: false, user: senderLogin, channel: broadcasterId, args: query, result: 'живое окно подтверждения: жду «да» или «отмену» прежнего модуля' });
          try { await this._say(broadcasterId, `агент: подтверди или отмени предыдущий модуль «${p.name}» — "${cfg.triggerWord} да" / "${cfg.triggerWord} отмена"`); } catch { /* чат недоступен */ }
          return;
        }
      }
      if (!this.configured()) {
        // включён, но ключа нет ни у генератора, ни у агента: один warn, в чате тишина
        if (!this._warnedUnconfigured) {
          this._warnedUnconfigured = true;
          this._systemLog('🧬 Генератор модулей включён, но ключа нет (ни своего, ни у агента) — пока молчу', 'warn');
        }
        return;
      }
      // суточный потолок токенов — общий с чат-агентом (settings.agent.dailyTokenCap)
      if (agentDailyCapReached(this.settings?.agent ?? {})) {
        const day = agentDayKey();
        if (this._capNotifiedDay !== day) {
          this._capNotifiedDay = day;
          try { await this._say(broadcasterId, 'агент: дневной лимит токенов исчерпан — генератор модулей отдыхает до завтра'); } catch { /* чат недоступен */ }
        }
        return;
      }
      // очередь на рассмотрение полна — новые генерации не тратят токены впустую
      if (this.pendingCount() >= MODULE_PENDING_MAX) {
        try { await this._say(broadcasterId, `агент: на рассмотрении уже ${MODULE_PENDING_MAX} модулей — разбери их в панели (Агент → 🧬 Модули на рассмотрении)`); } catch { /* чат недоступен */ }
        return;
      }
      // свой кулдаун между генерациями: молчаливый игнор (защита бюджета)
      if (Date.now() - this._lastApiAt < MODULE_WRITER_COOLDOWN_MS) return;
      // свой семафор: не более 1 модуля в «полёте»
      if (this._busy) return;
      this._lastApiAt = Date.now();
      this._busy = true;
      try {
        const r = await this._generate(query, broadcasterId);
        const kb = Math.round(r.kb * 10) / 10;
        if (r.ok) {
          this._pending = { at: Date.now(), by: senderLogin, broadcasterId, code: r.code, name: r.name, kb: r.kb, keys: r.keys, checkFile: r.checkFile };
          const what = [r.keys.includes('commands') ? 'commands' : '', r.keys.includes('events') ? 'events' : ''].filter(Boolean).join(', ') || '—';
          // №2: срезка кода (400 симв, scrub вырезает URI/hex) и путь черновика —
          // в журнал, чтобы «да» было осознанным: панель Агент → Журнал показывает код
          this._journalAdd({
            tool: 'module_preview', ok: true, user: senderLogin, channel: broadcasterId, args: query,
            result: `модуль «${r.name}» (${kb} КБ) готов — жду «${cfg.triggerWord} да» (на рассмотрение)`,
            code: scrubErrorText(String(r.code).slice(0, 400)),
            file: r.checkFile,
          });
          try {
            await this._say(broadcasterId, `⚠️ агент: модуль "${r.name}" (${kb} КБ, ключи: ${what}) готов. "${cfg.triggerWord} да" — отложить на рассмотрение (60 сек); установка — только в панели после чтения кода`);
          } catch { /* чат недоступен — намерение живёт по TTL */ }
        } else {
          // отказ: черновик вычищен в _generate (№13), в modules\ ничего не попадает
          this._journalAdd({ tool: 'module_preview', ok: false, user: senderLogin, channel: broadcasterId, args: query, result: `отказ: ${r.reason}` });
          try { await this._say(broadcasterId, `агент: модуль не получился — ${r.reason}`); } catch { /* чат недоступен */ }
        }
      } catch (e) {
        this._journalAdd({ tool: 'module_preview', ok: false, user: senderLogin, channel: broadcasterId, args: query, result: `сбой генерации: ${agentErrorText(e)}` });
        this._systemLog(`🧬 Генератор модулей: провайдер недоступен — ${agentErrorText(e)}`, 'warn');
        try { await this._say(broadcasterId, `генератор модулей недоступен: ${agentErrorText(e)}`); } catch { /* чат недоступен — уже предупредили в лог */ }
      } finally {
        this._busy = false;
      }
    } catch (e) {
      this._systemLog(`🧬 Генератор модулей: сбой обработки — ${e?.message ?? e}`, 'error');
    }
  }

  /**
   * 🧪 Тест из панели (экшен modulewritertest): полный пайплайн от лица
   * стримера, но БЕЗ записи в modules\ и без окна подтверждения — проверка кода
   * + отчёт в панель. Гейты чата обходим (явный клик хозяйки); ключ честный.
   */
  async runTest(text) {
    const query = String(text ?? '').trim().slice(0, 500);
    if (!query) throw new Error('напиши текст запроса');
    // тумблер генератора уважаем и в тесте: выключен — значит выключен (не тратим токены)
    if (this.cfg()?.enabled !== true) throw new Error('генератор модулей выключен — включи его галкой «включён» и сохрани');
    if (!this.configured()) throw new Error('сначала вставь ключ провайдера — свой или ключ агента (panel → 🤖 Агент)');
    if (agentDailyCapReached(this.settings?.agent ?? {})) throw new Error(`суточный лимит токенов (${agentDailyCap(this.settings?.agent ?? {})}) исчерпан — подними его в настройках агента или обнули счётчики`);
    if (this._busy) throw new Error('генератор сейчас занят в чате — повтори через полминуты');
    this._busy = true;
    try {
      const r = await this._generate(query, '');
      if (!r.ok) return `❌ ${r.reason}`;
      const kb = Math.round(r.kb * 10) / 10;
      this._rmDraft(r); // тест: черновик больше не нужен — temp не копит мусор
      return `✅ код прошёл проверки: модуль «${r.name}», ${kb} КБ, экспорт: ${r.keys.join(', ')}. Это тест — файл НЕ установлен и в очередь не попал.\n\n${r.code}`;
    } catch (e) {
      throw new Error(agentErrorText(e));
    } finally {
      this._busy = false;
    }
  }

  /**
   * Пайплайн генерации: промпт → провайдер (БЕЗ tools) → выборка кода →
   * (а) лимит размера → (б) node --check черновика в temp → (в) пробная
   * загрузка изолированным дочерним процессом (env без секретов, cwd во
   * ВРЕМЕННОЙ папке — относительные пути к data/ в нём не работают, №1) →
   * слепок экспорта {keys, name}. Счётчики usage — общий бюджет с агентом.
   * Отказ на любом шаге вычищает свой черновик mw-* из temp (№13): осиротить
   * temp не можем; живой черновик бывает только у окна подтверждения.
   */
  async _generate(query, broadcasterId) {
    void broadcasterId;
    const wcfg = this.cfg();
    const eff = this._effCfg();
    const core = this.settings.agent;
    core.requestsTotal = (Number(core.requestsTotal) || 0) + 1;
    const messages = [
      { role: 'system', content: buildModuleWriterSystemPrompt() }, // константа: текст юзера в system не попадает
      { role: 'user', content: query },
    ];
    // tools НЕ передаём ВООБЩЕ: у генератора нет инструментов, только текст с кодом
    let json;
    try {
      json = await this._chat(eff, messages);
    } finally {
      this._saveSettings(); // счётчики — один сейв на генерацию
    }
    const used = parseUsage(json);
    if (used) {
      agentAddTokens(core, used); // всего / за эфир / за сутки — общий бюджет с агентом
      this._saveSettings();
    }
    const code = extractJsCodeBlock(String(json?.choices?.[0]?.message?.content ?? ''));
    if (!code) return { ok: false, reason: 'модель не вернула код в блоке ```js' };
    // (а) размер: черновик пишем в temp ДО проверок — чтобы отказ был осмысленным
    const maxKb = Math.max(8, Math.min(256, Math.round(Number(wcfg.maxModuleKb) || 32)));
    const bytes = Buffer.byteLength(code, 'utf8');
    const kb = bytes / 1024;
    const tmpDir = fs.mkdtempSync(path.join(this.tempDir, 'mw-'));
    // .mjs: ESM без поиска package.json по родительским папкам (проба читает ТОЛЬКО этот файл)
    const checkFile = path.join(tmpDir, `draft-${Date.now()}.mjs`);
    fs.writeFileSync(checkFile, code, 'utf8');
    // отказ = черновик убран сразу: temp не копит мусор после отказов (№13)
    const fail = (reason) => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp мог уже уйти */ }
      return { ok: false, reason, kb, checkFile };
    };
    if (bytes > maxKb * 1024) return fail(`код ${Math.round(kb)} КБ больше лимита ${maxKb} КБ`);
    // (б) синтаксис: node --check по черновику (путь в temp, НЕ в modules)
    const chk = await this._run(process.execPath, ['--check', checkFile], MODULE_WRITER_CHECK_TIMEOUT_MS);
    if (chk.code !== 0) return fail('синтаксическая ошибка в коде');
    // (в) пробная загрузка в дочернем процессе БЕЗ прав: топ-левел код
    // исполняется, но --permission даёт читать ТОЛЬКО сам черновик (ФС, процессы,
    // воркеры, аддоны — отказ движка), сеть режет преамбула (buildTrialScript).
    // env без секретов, cwd=temp, таймаут-kill деревом
    const script = buildTrialScript(pathToFileURL(checkFile).href);
    const load = await this._run(process.execPath, [
      trialPermissionFlag(), `--allow-fs-read=${checkFile}`,
      '--input-type=module', '-e', script,
    ], MODULE_WRITER_LOAD_TIMEOUT_MS);
    if (load.code !== 0) {
      if (load.code === 4) return fail('для безопасной пробной загрузки нужен Node 22.15 или новее — обнови Node');
      const denied = /ERR_ACCESS_DENIED/.test(String(load.stderr ?? ''));
      const why = load.code === 2
        ? 'экспорт модуля — не объект'
        : (denied ? 'модуль при загрузке лезет к файлам/сети/процессам — так нельзя' : 'модуль падает при загрузке');
      return fail(`${why}${load.stderr ? `: ${String(load.stderr).slice(0, 160)}` : ''}`);
    }
    let parsed;
    try { parsed = JSON.parse(String(load.stdout).trim().split('\n').pop()); } catch { parsed = null; }
    if (!parsed || !Array.isArray(parsed.keys)) return fail('не смогли разобрать экспорт модуля');
    const name = String(parsed.name ?? '').trim().slice(0, 60) || 'module';
    return { ok: true, code, name, keys: parsed.keys.map((k) => String(k).slice(0, 40)), kb, checkFile };
  }

  /** Черновик намерения (mw-<rand>/draft-*.js) — убрать из temp целиком (№13). */
  _rmDraft(p) {
    try { if (p?.checkFile) fs.rmSync(path.dirname(p.checkFile), { recursive: true, force: true }); } catch { /* temp мог уже уйти */ }
  }

  /**
   * Убить живое намерение (TTL / «модуль отмена», №3): окно закрыто, черновик
   * mw-* вычищен из temp (№13), журнал фиксирует причину. Установка не проходит
   * этим путём (у неё свой journal-запись с undo).
   */
  _dropPending(p, args, result) {
    this._pending = null;
    this._rmDraft(p);
    this._journalAdd({ tool: 'module_preview', ok: false, user: p.by, channel: p.broadcasterId, args, result });
  }

  // ═══════════════ МОДУЛИ НА РАССМОТРЕНИИ (data/module-pending) ═══════════════
  //
  // Один модуль — один JSON { id, name, code, kb, keys, by, at, query, channel }:
  // код лежит СТРОКОЙ внутри JSON, .js-файла нет нигде — ModuleManager не может
  // его импортировать, даже если кто-то направит его на эту папку.

  /** «модуль да»: черновик → очередь на рассмотрение (не исполняется). */
  _savePending(p, approvedBy = '') {
    const id = `${Date.now()}-${randomBytes(4).toString('hex')}`;
    const item = {
      id,
      name: String(p.name ?? 'module').slice(0, 60),
      code: String(p.code ?? ''),
      kb: Math.round((Number(p.kb) || 0) * 10) / 10,
      keys: Array.isArray(p.keys) ? p.keys.map((k) => String(k).slice(0, 40)).slice(0, 30) : [],
      by: String(p.by ?? '').slice(0, 40),
      approvedBy: String(approvedBy || p.by || '').slice(0, 40),
      at: Date.now(),
      channel: String(p.broadcasterId ?? '').slice(0, 40),
    };
    fs.mkdirSync(this.pendingDir, { recursive: true });
    saveJson(path.join(this.pendingDir, `${id}.json`), item);
    this._rmDraft(p); // черновик temp больше не нужен — код в очереди (№13)
    this._journalAdd({
      tool: 'module_pending', ok: true, user: item.approvedBy, channel: item.channel,
      args: `pending ${item.name}`,
      result: `модуль «${item.name}» ждёт рассмотрения в панели (не установлен)`,
      code: scrubErrorText(item.code.slice(0, 400)),
    });
    return item;
  }

  _pendingFile(id) {
    const key = String(id ?? '');
    if (!PENDING_ID_RE.test(key)) throw new Error('неверный id модуля');
    return path.join(this.pendingDir, `${key}.json`);
  }

  _readPending(id) {
    const file = this._pendingFile(id);
    let item = null;
    try { item = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { item = null; }
    if (!item || typeof item !== 'object' || typeof item.code !== 'string') throw new Error('модуль на рассмотрении не найден — обнови список');
    return { file, item };
  }

  /** Сколько модулей ждёт рассмотрения (для /api/state: только имена файлов, без чтения). */
  pendingCount() {
    try { return fs.readdirSync(this.pendingDir).filter((f) => f.endsWith('.json') && PENDING_ID_RE.test(f.slice(0, -5))).length; } catch { return 0; }
  }

  /** Список очереди для панели — с ПОЛНЫМ кодом (новые сверху). */
  pendingList() {
    let files = [];
    try { files = fs.readdirSync(this.pendingDir).filter((f) => PENDING_ID_RE.test(f.replace(/\.json$/, '')) && f.endsWith('.json')); } catch { return []; }
    const out = [];
    for (const f of files) {
      try {
        const item = JSON.parse(fs.readFileSync(path.join(this.pendingDir, f), 'utf8'));
        if (!item || typeof item.code !== 'string') continue;
        out.push({
          id: f.replace(/\.json$/, ''),
          name: String(item.name ?? ''),
          code: item.code,
          kb: Number(item.kb) || 0,
          keys: Array.isArray(item.keys) ? item.keys.map(String) : [],
          by: String(item.by ?? ''),
          approvedBy: String(item.approvedBy ?? ''),
          at: Number(item.at) || 0,
        });
      } catch { /* битый файл очереди — пропускаем, не роняем список */ }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** Удалить модуль из очереди (кнопка «Удалить» панели). */
  deletePending(id) {
    const { file, item } = this._readPending(id);
    fs.rmSync(file, { force: true });
    this._journalAdd({ tool: 'module_pending', ok: true, user: 'панель', channel: item.channel, args: `delete ${item.name}`, result: `модуль «${item.name}» удалён из очереди (не устанавливался)` });
    return { ok: true, name: item.name };
  }

  /**
   * Установка ИЗ ПАНЕЛИ (кнопка «Установить» после чтения полного кода):
   * файл modules/ai-<slug>-<timestamp>.js — имя считает бот. Флаг «выключен»
   * ставится ДО записи файла (№10): hot-reload ModuleManager не вызовет start().
   * ⚠️ Топ-левел код модуля исполнится при загрузке модулей (так устроены все
   * модули бота) — потому установка и вынесена в панель с полным кодом.
   */
  installPending(id, installedBy = 'панель') {
    const { file: pendingFile, item } = this._readPending(id);
    const slug = slugifyModuleName(item.name);
    const file = path.join(this.dir, `ai-${slug}-${Date.now()}.js`);
    // имя модуля ModuleManager приводит к нижнему регистру — флаг пишем тем же ключом
    const modName = String(item.name || '').trim().toLowerCase();
    try { if (this.modules && modName) this.modules.setEnabled(modName, false); } catch { /* менеджера нет (тесты) */ }
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(file, item.code, 'utf8');
    try { fs.rmSync(pendingFile, { force: true }); } catch { /* очередь почистим при следующем удалении */ }
    this._journalAdd({
      tool: 'module_write',
      ok: true,
      user: String(installedBy || 'панель'),
      channel: item.channel,
      args: `install ${item.name}`,
      result: `модуль «${item.name}» установлен (пока выключен): ${path.basename(file)}`,
      // №4: хранилище ModuleManager именует в нижнем регистре — undo чистит его же
      undo: { possible: true, type: 'module_delete', data: { file, storeFile: moduleStoreFile(modName), moduleName: modName } },
    });
    return { ok: true, name: item.name, file: path.basename(file) };
  }

  /**
   * Запуск дочернего процесса с таймаутом: { code, stdout, stderr }.
   * Барьеры (№1): env — только SystemRoot (без PATH: node идёт по абсолютному
   * process.execPath, искать по путям нечему), cwd = os.tmpdir() — относительные
   * пути к data/ из проверяемого кода не работают. Таймаут-kill — ДЕРЕВОМ
   * (killTree: taskkill /T /F на Windows): сгенерированный код мог успеть
   * поднять собственных потомков — прямой child.kill() их бы осиротил.
   * Тесты подменяют spawner; прод — spawn с минимальным env (без process.env!).
   */
  _run(cmd, args, timeoutMs) {
    if (typeof this._spawner === 'function') return this._spawner(cmd, args, { timeoutMs, env: childEnv(), cwd: os.tmpdir() });
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(cmd, args, { env: childEnv(), cwd: os.tmpdir(), windowsHide: true });
      } catch (e) {
        resolve({ code: -1, stdout: '', stderr: String(e?.message ?? e) });
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => { if (!settled) killTree(child); }, timeoutMs);
      timer.unref?.();
      const done = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout: String(stdout).slice(0, 100_000), stderr: String(stderr).slice(0, 100_000) });
      };
      child.stdout?.on('data', (d) => { stdout += d; });
      child.stderr?.on('data', (d) => { stderr += d; });
      child.on('error', (e) => { stderr += String(e?.message ?? e); done(-1); });
      child.on('close', (code) => done(code ?? -1));
    });
  }

  /** Вызов /chat/completions (без tools). Ошибки — как у ядра: AgentApiError
   *  со статусом (401/403 → панель и чат честно говорят «ключ отклонён», №5). */
  async _chat(eff, messages) {
    const req = buildChatRequest({ cfg: eff, messages });
    if (!req.url) throw new AgentApiError('провайдер не настроен: baseUrl пуст');
    if (!req.body.model) throw new AgentApiError('модель не выбрана');
    const doFetch = this.fetcher ?? fetch;
    let res;
    try {
      res = await doFetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(MODULE_WRITER_API_TIMEOUT_MS),
      });
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new AgentApiError('провайдер не ответил за 60 сек');
      throw new AgentApiError(e?.cause?.message || e?.message || 'сеть недоступна');
    }
    const json = await res.json?.().catch?.(() => null) ?? null;
    if (!res.ok) {
      const msg = json?.error?.message || json?.message || `HTTP ${res.status}`;
      throw new AgentApiError(String(msg).slice(0, 200), res.status);
    }
    return json;
  }

  _journalAdd({ tool, ok, user, channel, args, result, undo = null, code = '', file = '' }) {
    try {
      this.journal?.add?.({
        at: Date.now(),
        via: 'chat',
        user: String(user ?? ''),
        tool: String(tool ?? ''),
        args: String(args ?? '').slice(0, 200),
        ok: Boolean(ok),
        result: String(result ?? '').slice(0, 120),
        channel: String(channel ?? '').slice(0, 40),
        undo,
        code: String(code ?? '').slice(0, 400), // №2: срезка кода превью — панель читает перед «да»
        file: String(file ?? '').slice(0, 300), // №2: путь черновика превью
      });
    } catch { /* журнал не должен ронять генератор */ }
  }

  _saveSettings() {
    try { saveJson(SETTINGS_FILE, this.settings); } catch { /* сейв счётчиков — панель повторит при следующем сохранении */ }
  }

  async _say(broadcasterId, text) {
    if (!this.helix?.sendMessage || !this.auth?.tokens?.userId) return;
    await this.helix.sendMessage({
      broadcasterId: String(broadcasterId),
      senderId: this.auth.tokens.userId,
      text: String(text).slice(0, AGENT_ANSWER_MAX),
      sourceOnly: isSourceOnly(this.settings, 'modwriter'),
    });
  }
}
