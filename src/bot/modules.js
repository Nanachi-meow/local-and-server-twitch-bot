// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import { isSourceOnly } from './shared-chat.js';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MODULES_DIR, MODULES_CONFIG_FILE, DATA_DIR, loadJson, saveJson } from '../store.js';
import { httpRequest } from './proxy.js';
import { overlay } from './alerts.js';

/** События Twitch → дружелюбные ключи хуков модулей. */
const HOOK_ALIASES = {
  'channel.chat.message': 'chat.message',
  'channel.chat.notification': 'chat.notification',
  'channel.follow': 'follow',
  'channel.raid': 'raid',
  'stream.online': 'stream.online',
  'stream.offline': 'stream.offline',
  'channel.update': 'channel.update', // смена категории/титула/языка канала (EventSub v2, без скоупов)
  'channel.moderate': 'moderate', // действия модерации (бан/мод/анмод…) — только по заявке модуля, см. MODULE_TWITCH_EVENTS
  'channel.channel_points_custom_reward_redemption.add': 'redemption', // награда канала
  // донат — НЕ EventSub: его присылает DonaTimer.addDonation (все источники
  // donatex/da/donatepay + ручные из панели). Оба ключа ведут в один хук.
  'donation': 'donation',
  'channel.donation': 'donation',
};

/**
 * Доп. события Twitch, которые модуль может заказать полем twitchEvents: ['channel.moderate'].
 * Подписка — токеном «Входа как стример» и только пока такой модуль включён; scopes
 * добавляются ко входу стримера тоже только тогда (остальным стримерам лишних прав не просим).
 */
export const MODULE_TWITCH_EVENTS = Object.freeze({
  'channel.moderate': {
    version: '2',
    // Twitch требует read-скоупы на все виды модерации, о которых шлёт событие
    scopes: [
      'moderator:read:blocked_terms', 'moderator:read:chat_settings', 'moderator:read:unban_requests',
      'moderator:read:banned_users', 'moderator:read:chat_messages', 'moderator:read:warnings',
      'moderator:read:moderators', 'moderator:read:vips',
    ],
  },
});

/** Из chat.notification выводим понятные хуки подписок. */
const NOTICE_HOOKS = { sub: 'sub', resub: 'resub', sub_gift: 'subgift' };

const TICK_MS = 20_000;          // период хука 'tick'
const STORE_DEBOUNCE_MS = 3_000; // автосохранение хранилища модуля (debounce 3 сек)
const LEVEL_NAMES = ['everyone', 'sub', 'vip', 'mod']; // уровни доступа команд-функций

/** Имя модуля → безопасное имя файла хранилища (без слешей/двоеточий и прочей дичи). */
function safeStoreName(name) {
  return String(name || 'mod').replace(/[^a-zA-Z0-9а-яА-ЯёЁ._-]/g, '_').slice(0, 60) || 'mod';
}

/**
 * Модули-плагины: файлы .js в папке modules/. Каждый экспортирует объект —
 * полноправный плагин с доступом ко ВСЕМУ (Helix, хранилище, OBS, оверлей, HTTP):
 *   {
 *     name: 'имя',                   // опционально, дефолт = имя файла
 *     description: 'что делает',
 *     settings: { ключ: значение },  // настройки по умолчанию (панель даёт править)
 *     commands: {                    // команды модуля — три формы:
 *       'факт': '{user}, котики 🐱',                          // строка = простой ответ
 *       'хорни': { mode: 'roll', rollMin: 0, rollMax: 100 },  // объект = полная схема
 *       'профиль': async (session, args, api) => {},          // функция = полный API
 *     },
 *     events: {                     // хуки: async (событие, api) => {}
 *       'chat.message': async (m, api) => {},  // return false = перехватить событие!
 *       'donation': async (d, api) => {},      // донат (DonaTimer; канала нет — api.channel = null)
 *       'tick': async (_, api) => {},          // раз в 20 секунд
 *     },
 *     pages: {                      // свои страницы модуля (только localhost, пока модуль включён):
 *       '': '<!DOCTYPE html>…',       //   GET /m/<имя>        — строка = HTML
 *       'cfg': (req, api) => ({ json: api.settings }), // GET /m/<имя>/cfg — функция → { html | json | text, status? }
 *     },
 *     async start(api) { ... },  // lifecycle: включение/загрузка
 *     async stop(api) { ... },   // lifecycle: остановка (api.store.save(), чистка)
 *   }
 * Полный справочник API — в ДОКУМЕНТАЦИЯ.md («Модули») и в шапке modules/vip-activity.js.
 * Ошибка в модуле не роняет бота: грузится с ошибкой/логируется, остальные живут.
 * Изменения файлов подхватываются сами (fs.watch + панель кнопкой «Перезагрузить»).
 */
export class ModuleManager {
  constructor({
    dir = MODULES_DIR,
    configFile = MODULES_CONFIG_FILE,
    storeDir = path.join(DATA_DIR, 'module-store'),
    helix = null,
    auth = null,
    logs,
    channels = null,
    settings = null,
    state = null,
    obs = null,
    broadcasterAuth = null,
    broadcasterHelix = null,
  } = {}) {
    this.dir = dir;
    this.configFile = configFile;
    this.storeDir = storeDir;
    this.helix = helix;           // Helix с токеном бота — api.helix
    this.auth = auth;
    this.logs = logs;
    this.channels = channels;
    this.settings = settings;     // живые настройки бота — api.fetch использует settings.proxy
    this.state = state;           // состояние бота — api.state
    this.obs = obs;               // ObsClient — api.obs
    this.broadcasterAuth = broadcasterAuth;   // вход стримера — api.broadcaster.helix
    this.broadcasterHelix = broadcasterHelix; // Helix-клиент с токеном стримера
    this._mods = [];              // { name, file, def, error }
    this._started = new Set();    // имена модулей, чей lifecycle start прошёл
    this._timers = new Map();     // имя модуля → [{ id, kind }] — managed-таймеры
    this._stores = new Map();     // имя модуля → { data, file, timer } — персистентное хранилище
    this._timer = null;
    this._watcher = null;
    this._watchTimer = null;
    this._config = loadJson(this.configFile, null) ?? { enabled: {}, settings: {} };
    if (typeof this._config.enabled !== 'object' || !this._config.enabled) this._config.enabled = {};
    if (typeof this._config.settings !== 'object' || !this._config.settings) this._config.settings = {};
  }

  // ---------------- загрузка ----------------

  async load() {
    // hot-reload: аккуратно гасим прошлую жизнь (stop-хуки, managed-таймеры, сохранение store)
    await this.stopAll();
    this._mods = [];
    if (fs.existsSync(this.dir)) {
      const files = fs.readdirSync(this.dir)
        .filter((f) => f.endsWith('.js') && !f.startsWith('_'))
        .sort();
      for (const file of files) {
        const full = path.join(this.dir, file);
        try {
          // cache-busting: подхватываем правки файла без перезапуска бота
          const url = `${pathToFileURL(full).href}?t=${Date.now()}`;
          const mod = await import(url);
          const def = mod.default ?? mod;
          if (!def || typeof def !== 'object' || Array.isArray(def)) {
            throw new Error('модуль должен экспортировать объект: export default { ... }');
          }
          const name = String(def.name || path.basename(file, '.js')).toLowerCase();
          if (!name) throw new Error('не смогли понять имя модуля');
          this._mods.push({ name, file, def, error: null });
          // модуль может попросить «по умолчанию выключен» (примеры-гайды):
          // работает только пока юзер сам не ткнул галочку в панели
          if (def.enabled === false && this._config.enabled[name] === undefined) {
            this._config.enabled[name] = false;
          }
          // дефолтные настройки модуля — под хранёнными
          this._config.settings[name] = { ...(def.settings ?? {}), ...(this._config.settings[name] ?? {}) };
          // хранилище модуля читаем сразу, если файл уже есть
          this._storeFor(name);
        } catch (e) {
          this._mods.push({ name: path.basename(file, '.js'), file, def: null, error: e.message });
        }
      }
    }
    saveJson(this.configFile, this._config);
    // lifecycle: у включённых модулей вызываем start(api)
    for (const { name, def, error } of this._mods) {
      if (!def || error || !this.isEnabled(name)) continue;
      await this._startModule(name);
    }
    return this.list();
  }

  async reload() {
    await this.load();
    this.logs.system.push({ level: 'info', message: `Модули перезагружены: ${this.list().map((m) => m.name).join(', ') || 'пусто'}` });
  }

  start() {
    if (this._timer) return;
    // тик для модулей: каждые 20 секунд хук 'tick' (если объявлен)
    this._timer = setInterval(() => {
      this._fire('tick', { now: Date.now() }).catch(() => {});
    }, TICK_MS);
    try {
      if (fs.existsSync(this.dir)) {
        this._watcher = fs.watch(this.dir, () => {
          clearTimeout(this._watchTimer);
          this._watchTimer = setTimeout(() => { this.reload().catch(() => {}); }, 500);
        });
      }
    } catch {} // watch недоступен — не страшно, есть кнопка в панели
  }

  async stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    clearTimeout(this._watchTimer);
    try { this._watcher?.close(); } catch {}
    this._watcher = null;
    // останавливаем все модули: stop-хуки + очистка managed-таймеров + сохранение хранилищ
    await this.stopAll();
  }

  // ---------------- состояние ----------------

  isEnabled(name) {
    return this._config.enabled[name] !== false;
  }

  /** Доп. события Twitch (из MODULE_TWITCH_EVENTS), нужные включённым модулям. */
  wantedTwitchEvents() {
    const out = new Set();
    for (const { name, def, error } of this._mods) {
      if (!def || error || !this.isEnabled(name) || !Array.isArray(def.twitchEvents)) continue;
      for (const t of def.twitchEvents) if (Object.hasOwn(MODULE_TWITCH_EVENTS, t)) out.add(t);
    }
    return [...out].sort();
  }

  /** Скоупы входа стримера, которые нужны модулям: свои для событий + scopes из поля модуля. */
  wantedBroadcasterScopes() {
    const out = new Set();
    for (const t of this.wantedTwitchEvents()) for (const sc of MODULE_TWITCH_EVENTS[t].scopes) out.add(sc);
    for (const { name, def, error } of this._mods) {
      if (!def || error || !this.isEnabled(name) || !Array.isArray(def.broadcasterScopes)) continue;
      for (const sc of def.broadcasterScopes) if (/^[a-z:_]{3,60}$/.test(String(sc))) out.add(String(sc));
    }
    return [...out].sort();
  }

  async setEnabled(name, enabled) {
    const before = this.wantedTwitchEvents().join();
    // флаг переключается синхронно — панель сразу видит новое состояние
    this._config.enabled[name] = Boolean(enabled);
    saveJson(this.configFile, this._config);
    try {
      if (enabled) await this._startModule(name);
      else await this._stopModule(name);
    } catch {} // изоляция: сбой lifecycle одного модуля не роняет панель
    // набор заказанных событий Twitch поменялся — бот пересобирает подписки
    if (before !== this.wantedTwitchEvents().join() && typeof this.onTwitchEventsChanged === 'function') {
      try { await this.onTwitchEventsChanged(); } catch {}
    }
    return this.list();
  }

  saveSettings(name) {
    saveJson(this.configFile, this._config);
  }

  updateSettings(name, patch) {
    if (!this._config.settings[name]) this._config.settings[name] = {};
    Object.assign(this._config.settings[name], patch ?? {});
    this.saveSettings(name);
  }

  list() {
    return this._mods.map(({ name, file, def, error }) => ({
      name,
      file: path.basename(file),
      description: def?.description ? String(def.description).slice(0, 200) : '',
      enabled: !error && this.isEnabled(name),
      error,
      commands: Object.keys(def?.commands ?? {}),
      hooks: Object.keys(def?.events ?? {}),
      twitchEvents: Array.isArray(def?.twitchEvents) ? def.twitchEvents.filter((t) => Object.hasOwn(MODULE_TWITCH_EVENTS, t)) : [],
      settings: { ...(this._config.settings[name] ?? {}) },
      settingsMeta: sanitizeSettingsMeta(def?.settingsMeta),
      // страницы модуля (GET /m/<имя>/<страница>) — панель показывает ссылки
      pages: modulePageNames(def),
      // панель видит, какие ключи модуль держит в data/module-store/<имя>.json
      storageKeys: Object.keys(this._storeFor(name).data),
    }));
  }

  // ---------------- страницы модулей ----------------

  /**
   * GET /m/<модуль>/<страница>: страница из поля pages включённого модуля.
   * → { status, type, body } | null (нет модуля/страницы, модуль выключен или сломан).
   * Ошибка функции страницы не роняет бота: 500 с текстом и запись в лог.
   */
  async page(modName, pageName = '', { query = {} } = {}) {
    const entry = this._find(String(modName || '').toLowerCase());
    if (!entry || entry.error || !entry.def || !this.isEnabled(entry.name)) return null;
    const key = String(pageName || '');
    if (!modulePageNames(entry.def).includes(key)) return null;
    const src = entry.def.pages[key];
    let r;
    try {
      r = typeof src === 'function' ? await src({ query: { ...query } }, this.apiFor(entry.name, null)) : src;
    } catch (e) {
      this.logs.system.push({ level: 'error', message: `Модуль «${entry.name}» (страница «${key || '/'}»): ${e.message}`, err: e });
      return { status: 500, type: 'text/plain; charset=utf-8', body: `ошибка страницы модуля: ${e.message}` };
    }
    return modulePageResponse(r);
  }

  // ---------------- lifecycle ----------------

  _find(name) {
    return this._mods.find((m) => m.name === name) ?? null;
  }

  async _startModule(name) {
    const entry = this._find(name);
    if (!entry || entry.error || !entry.def) return;
    this._started.add(name);
    if (typeof entry.def.start !== 'function') return;
    try {
      await entry.def.start(this.apiFor(name, null));
    } catch (e) {
      // ошибка start() не роняет бота, но помечает модуль: панель покажет «ошибка»
      entry.error = `start: ${e.message}`;
      this.logs.system.push({ level: 'error', message: `Модуль «${name}» (start): ${e.message}`, err: e });
    }
  }

  async _stopModule(name) {
    const entry = this._find(name);
    const wasStarted = this._started.delete(name);
    if (wasStarted && entry?.def && typeof entry.def.stop === 'function') {
      try {
        await entry.def.stop(this.apiFor(name, null));
      } catch (e) {
        this.logs.system.push({ level: 'error', message: `Модуль «${name}» (stop): ${e.message}`, err: e });
      }
    }
    this._clearTimers(name); // managed-таймеры гасим всегда — не течём при любой остановке
    this._saveStore(name);  // и хранилище сохраняем даже при сбойном stop
  }

  async stopAll() {
    for (const { name } of this._mods) await this._stopModule(name);
  }

  // ---------------- managed-таймеры ----------------

  _addTimer(modName, kind, id) {
    id.unref?.(); // таймеры модулей не держат процесс бота
    let list = this._timers.get(modName);
    if (!list) {
      list = [];
      this._timers.set(modName, list);
    }
    list.push({ id, kind });
    return id;
  }

  _clearTimers(modName) {
    const list = this._timers.get(modName);
    if (!list) return;
    for (const { id, kind } of list) {
      try { (kind === 'timeout' ? clearTimeout : clearInterval)(id); } catch {}
    }
    this._timers.delete(modName);
  }

  // ---------------- хранилище (persist) ----------------

  /** Хранилище модуля: data/module-store/<name>.json. Читается при load(), живёт всё время работы. */
  _storeFor(modName) {
    let store = this._stores.get(modName);
    if (!store) {
      const file = path.join(this.storeDir, `${safeStoreName(modName)}.json`);
      let data = {};
      const stored = loadJson(file, null);
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) data = stored;
      store = { data, file, timer: null };
      this._stores.set(modName, store);
    }
    return store;
  }

  /** Отложенная запись (debounce): частые store.set() не спамят диск. */
  _scheduleStoreSave(modName) {
    const store = this._storeFor(modName);
    if (store.timer) clearTimeout(store.timer);
    store.timer = setTimeout(() => {
      store.timer = null;
      this._flushStore(modName);
    }, STORE_DEBOUNCE_MS);
    store.timer.unref?.();
  }

  /** Принудительная запись + отмена отложенной (используется при stop). */
  _saveStore(modName) {
    const store = this._stores.get(modName);
    if (!store) return; // модуль ничего не писал — файла не создаём
    if (store.timer) {
      clearTimeout(store.timer);
      store.timer = null;
    }
    this._flushStore(modName);
  }

  _flushStore(modName) {
    const store = this._stores.get(modName);
    if (!store) return;
    try {
      saveJson(store.file, store.data);
    } catch (e) {
      this.logs.system.push({ level: 'error', message: `Хранилище модуля «${modName}» не записалось: ${e.message}`, err: e });
    }
  }

  // ---------------- команды модулей ----------------

  /** Найти команду, объявленную модулями (включёнными). Функция → { type:'function', fn },
   *  строка/схема → нормализованная схема как у кастомных команд. */
  findCommand(commandName) {
    for (const { name, def, error } of this._mods) {
      if (!def || error || !this.isEnabled(name)) continue;
      // только свои ключи: «toString»/«constructor» из прототипа — не команды (важно при пустом префиксе)
      if (!def.commands || !Object.hasOwn(def.commands, commandName)) continue;
      const raw = def.commands[commandName];
      if (raw === undefined) continue;
      // команда-функция: async (session, args, api) => {} — движок зовёт её напрямую
      if (typeof raw === 'function') {
        return {
          name: commandName,
          source: name,
          type: 'function',
          fn: raw,
          // метаданные можно вешать прямо на функцию: fn.level, fn.cooldown
          mode: 'text',
          response: '',
          needsTarget: false,
          variants: [],
          ranges: [],
          rollMin: 0,
          rollMax: 100,
          chance: 100,
          level: LEVEL_NAMES.includes(raw.level) ? raw.level : 'everyone',
          cooldown: Math.max(0, Math.min(3600, Number(raw.cooldown ?? 0) || 0)),
        };
      }
      const spec = (typeof raw === 'string' ? { response: raw } : raw) ?? {};
      return {
        name: commandName,
        source: name,
        mode: ['text', 'variants', 'roll'].includes(spec.mode) ? spec.mode : 'text',
        response: String(spec.response ?? ''),
        needsTarget: Boolean(spec.needsTarget),
        variants: Array.isArray(spec.variants) ? spec.variants : [],
        ranges: Array.isArray(spec.ranges) ? spec.ranges : [],
        rollMin: Number(spec.rollMin ?? 0) || 0,
        rollMax: Number(spec.rollMax ?? 100) || 100,
        chance: spec.chance === undefined ? 100 : Math.max(0, Math.min(100, Number(spec.chance) || 0)),
        level: LEVEL_NAMES.includes(spec.level) ? spec.level : 'everyone',
        cooldown: Math.max(0, Math.min(3600, Number(spec.cooldown ?? 3) || 0)),
      };
    }
    return null;
  }

  commandNames() {
    const names = [];
    for (const { name, def, error } of this._mods) {
      if (!def || error || !this.isEnabled(name)) continue;
      names.push(...Object.keys(def.commands ?? {}));
    }
    return names;
  }

  // ---------------- события ----------------

  /** Возвращает false, если событие перехватили (хук chat.message вернул false). */
  async dispatch(twitchType, event) {
    const key = HOOK_ALIASES[twitchType];
    if (!key) return true;
    let passed = await this._fire(key, event);
    if (key === 'chat.notification') {
      const notice = String(event?.notice_type || '').replace(/^shared_chat_/, '');
      const derived = NOTICE_HOOKS[notice];
      if (derived) passed = (await this._fire(derived, event)) && passed;
    }
    return passed;
  }

  /** Гоняет хук по всем включённым модулям. false от любого хука = событие блокируется. */
  async _fire(hookKey, event) {
    let passed = true;
    for (const { name, def, error } of this._mods) {
      if (!def || error || !this.isEnabled(name)) continue;
      const hook = def.events?.[hookKey];
      if (typeof hook !== 'function') continue;
      try {
        if (await hook(event, this.apiFor(name, event)) === false) passed = false;
      } catch (e) {
        this.logs.system.push({ level: 'error', message: `Модуль «${name}» (${hookKey}): ${e.message}`, err: e });
      }
    }
    return passed;
  }

  // ---------------- API модулей ----------------

  /** Публичный доступ к API модуля (используется движком команд для async-команд). */
  apiFor(modName, event = null) {
    return this._apiFor(modName, event);
  }

  /**
   * API, доступный хукам, командам и lifecycle модуля.
   * api.channel — канал события (или основной канал).
   * Полный справочник — ДОКУМЕНТАЦИЯ.md, раздел «Модули».
   */
  _apiFor(modName, event) {
    const self = this;
    const chLogin = event?.broadcaster_user_id
      ? (this.channels?.loginOf?.(event.broadcaster_user_id) ?? null)
      : null;
    const resolve = (channel) => {
      const login = channel ?? chLogin ?? self.channels?.list()?.[0]?.login;
      return self.channels?.byLogin?.(String(login || '').toLowerCase()) ?? self.channels?.list()[0] ?? null;
    };
    const clip = (t) => String(t ?? '').slice(0, 480);
    const store = this._storeFor(modName);
    const safeTimerFn = (fn) => (...args) => {
      try {
        Promise.resolve(fn(...args)).catch((e) => {
          self.logs.system.push({ level: 'error', message: `Модуль «${modName}» (таймер): ${e.message}`, err: e });
        });
      } catch (e) {
        self.logs.system.push({ level: 'error', message: `Модуль «${modName}» (таймер): ${e.message}`, err: e });
      }
    };
    // Helix токеном стримера: без «Входа как стример» — понятная ошибка вместо исключения
    const broadcasterCall = (method, p, opts) => {
      if (!self.broadcasterHelix) {
        return Promise.resolve({ error: 'стример не залогинен' });
      }
      // файл токена стримера мог ещё не прочитаться на момент start-хука — ленивое чтение
      if (!self.broadcasterAuth?.tokens) self.broadcasterAuth?.load?.();
      if (!self.broadcasterAuth?.tokens) {
        return Promise.resolve({ error: 'стример не залогинен' });
      }
      // ensureValid (обновление токена) происходит внутри broadcasterHelix.call
      return self.broadcasterHelix.call(method, p, opts);
    };
    // OBS: без подключения politely отказываем объектом { error }
    const obsFail = () => ({ error: 'OBS не подключён' });

    // 🔗 общий чат: галочка команды (cmd:<имя>, если api отдан команде) или модуля (mod:<имя>)
    const defaultSourceOnly = () => isSourceOnly(self.settings, event?.__sourceKey) || isSourceOnly(self.settings, `mod:${modName}`);
    return {
      // ---------- чат ----------
      get channel() { return chLogin; },
      channels: () => (self.channels?.list() ?? []),
      say: async (text, { channel, replyTo, sourceOnly } = {}) => {
        const ch = resolve(channel);
        if (!ch || !text) return;
        // replyTo — message_id сообщения чата: ответ уходит веткой (reply) на него
        // sourceOnly — в общем чате только на своём канале; не задан → галочка модуля в панели («🔗 Общий чат»)
        await self.helix.sendMessage({
          broadcasterId: ch.id, senderId: self.auth.tokens?.userId, text: clip(text),
          replyParentMessageId: replyTo ? String(replyTo) : null,
          sourceOnly: sourceOnly === undefined ? defaultSourceOnly() : Boolean(sourceOnly),
        });
        self.logs.events.push({ kind: `модуль ${modName}`, channel: ch.login, text: clip(text).slice(0, 200) });
      },
      announce: async (text, { color = 'purple', channel } = {}) => {
        const ch = resolve(channel);
        if (!ch || !text) return;
        const safe = ['primary', 'blue', 'green', 'orange', 'purple'].includes(color) ? color : 'purple';
        await self.helix.announce({ broadcasterId: ch.id, moderatorId: self.auth.tokens?.userId, text: clip(text), color: safe });
      },
      pin: async (text, { channel, sourceOnly } = {}) => {
        const ch = resolve(channel);
        if (!ch || !text) return;
        await self.helix.sendMessage({
          broadcasterId: ch.id, senderId: self.auth.tokens?.userId, text: clip(text), pin: true,
          sourceOnly: sourceOnly === undefined ? defaultSourceOnly() : Boolean(sourceOnly),
        });
      },
      shoutout: async (login, { channel } = {}) => {
        const ch = resolve(channel);
        const who = String(login || '').replace(/^@/, '').toLowerCase();
        if (!ch || !who) return;
        const user = await self.helix.getUserByLogin(who);
        if (!user) return;
        await self.helix.shoutout({ fromId: ch.id, toUserId: user.id, moderatorId: self.auth.tokens?.userId });
      },

      // ---------- Twitch Helix (токен бота) ----------
      helix: {
        get: (p, query) => self.helix?.call('GET', p, { query }),
        post: (p, body, query) => self.helix?.call('POST', p, { body, query }),
        put: (p, body, query) => self.helix?.call('PUT', p, { body, query }),
        del: (p, query) => self.helix?.call('DELETE', p, { query }),
      },

      // ---------- Helix токеном стримера (награды канала и т.п.) ----------
      broadcaster: {
        helix: {
          get: (p, query) => broadcasterCall('GET', p, { query }),
          post: (p, body, query) => broadcasterCall('POST', p, { body, query }),
          put: (p, body, query) => broadcasterCall('PUT', p, { body, query }),
          del: (p, query) => broadcasterCall('DELETE', p, { query }),
        },
      },

      // ---------- персистентное хранилище ----------
      store: {
        get: (key, def) => (key in store.data ? store.data[key] : def),
        set: (key, value) => { store.data[key] = value; self._scheduleStoreSave(modName); },
        delete: (key) => { delete store.data[key]; self._scheduleStoreSave(modName); },
        all: () => ({ ...store.data }),
        save: () => self._saveStore(modName),
      },

      // ---------- HTTP-запросы (через прокси, если включён в настройках) ----------
      fetch: (url, opts = {}) => {
        const proxy = opts?.proxy ?? self.settings?.proxy ?? null;
        const method = String(opts.method || (opts.body !== undefined ? 'POST' : 'GET')).toUpperCase();
        let body = opts.body; // строка/Buffer как есть, объект — сериализуем в JSON
        const headers = { ...(opts.headers ?? {}) };
        if (body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body)) {
          body = JSON.stringify(body);
          if (headers['Content-Type'] === undefined) headers['Content-Type'] = 'application/json';
        }
        return httpRequest(String(url ?? ''), { proxy, method, headers, body, timeoutMs: opts.timeoutMs });
      },

      // ---------- OBS (obs-websocket 5) ----------
      obs: {
        setScene: async (name) => {
          if (typeof self.obs?.setCurrentProgramScene !== 'function') return obsFail();
          try { await self.obs.setCurrentProgramScene(name); return true; } catch (e) { return { error: e.message }; }
        },
        getScenes: async () => {
          if (typeof self.obs?.getSceneList !== 'function') return obsFail();
          try { return await self.obs.getSceneList(); } catch (e) { return { error: e.message }; }
        },
        toggleSource: async (scene, source, visible = true) => {
          if (typeof self.obs?.setSceneItemEnabled !== 'function') return obsFail();
          try { await self.obs.setSceneItemEnabled(scene, source, Boolean(visible)); return true; } catch (e) { return { error: e.message }; }
        },
      },

      // ---------- оверлей (SSE-шина для OBS) ----------
      overlay: {
        push: (payload) => overlay.push(payload),
      },

      // ---------- managed-таймеры (чистятся при остановке модуля) ----------
      setInterval: (fn, ms) => self._addTimer(modName, 'interval', setInterval(safeTimerFn(fn), Math.max(1, Number(ms) || 1))),
      setTimeout: (fn, ms) => self._addTimer(modName, 'timeout', setTimeout(safeTimerFn(fn), Math.max(1, Number(ms) || 1))),

      // ---------- данные и состояние бота ----------
      get state() {
        return {
          counters: self.state?.counters ?? {},
          running: self.state?.running ?? false,
          channels: (self.channels?.list() ?? []).map((c) => c.login), // логины каналов бота
        };
      },

      // ---------- управление собой ----------
      stop: () => self.setEnabled(modName, false),

      // ---------- настройки и логи ----------
      settings: this._config.settings[modName] ?? {},
      saveSettings: () => { this.saveSettings(modName); },
      log: (message, level = 'info') => this.logs.system.push({ level, message: `[${modName}] ${message}` }),
    };
  }
}

/** Имена страниц модуля (ключи pages): '' — корень /m/<имя>; буквы/цифры/_/- до 40 символов. */
export function modulePageNames(def) {
  const pages = def?.pages;
  if (!pages || typeof pages !== 'object' || Array.isArray(pages)) return [];
  return Object.keys(pages).filter((k) => /^[a-z0-9_-]{0,40}$/i.test(k)).slice(0, 20);
}

/** Ответ страницы модуля → { status, type, body }: строка = HTML; { html | json | text, status }. */
export function modulePageResponse(r) {
  const status = Number.isInteger(r?.status) && r.status >= 200 && r.status < 600 ? r.status : 200;
  if (typeof r === 'string') return { status: 200, type: 'text/html; charset=utf-8', body: r };
  if (r && typeof r === 'object') {
    if (typeof r.html === 'string') return { status, type: 'text/html; charset=utf-8', body: r.html };
    if (r.json !== undefined) return { status, type: 'application/json; charset=utf-8', body: JSON.stringify(r.json) };
    if (typeof r.text === 'string') return { status, type: 'text/plain; charset=utf-8', body: r.text };
  }
  return { status: 500, type: 'text/plain; charset=utf-8', body: 'страница модуля вернула пустой ответ' };
}

/**
 * Подписи и виды полей настроек модуля для панели (необязательно):
 *   settingsMeta: { ключ: { label: 'подпись', hint: 'подсказка',
 *                           type: 'bool' | 'select' | 'number' | 'text',
 *                           options: [['значение', 'подпись'], …] | ['значение', …] } }
 * Наружу уходит только чистый JSON с обрезанными строками; мусор отбрасывается.
 */
export function sanitizeSettingsMeta(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const TYPES = new Set(['bool', 'select', 'number', 'text']);
  for (const [key, m] of Object.entries(raw).slice(0, 50)) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    const e = {};
    if (typeof m.label === 'string' && m.label.trim()) e.label = m.label.trim().slice(0, 80);
    if (typeof m.hint === 'string' && m.hint.trim()) e.hint = m.hint.trim().slice(0, 200);
    if (TYPES.has(m.type)) e.type = m.type;
    if (Array.isArray(m.options)) {
      const opts = m.options.slice(0, 30).map((o) => (Array.isArray(o) ? [o[0], o[1] ?? o[0]] : [o, o]))
        .filter(([v]) => ['string', 'number', 'boolean'].includes(typeof v))
        .map(([v, l]) => [v, String(l).slice(0, 60)]);
      if (opts.length) { e.options = opts; e.type ??= 'select'; }
    }
    if (e.type === 'select' && !e.options) delete e.type;
    if (Object.keys(e).length) out[String(key).slice(0, 60)] = e;
  }
  return out;
}
