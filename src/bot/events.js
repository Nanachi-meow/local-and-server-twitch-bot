// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import { isSourceOnly } from './shared-chat.js';
import { renderTemplate } from './render.js';
import { HelixError, sanitizeChatColor } from '../twitch/helix.js';
import { overlay } from './alerts.js';
import { loadJson, saveJson, WORDOFDAY_FILE } from '../store.js';

/** Шатаут рейдеру: {target} — рейдер, {viewers} — сколько привёл. */
export const ASO_RAID_TEMPLATE = 'Спасибо за рейд, {target}! Пришли {viewers} чел. — загляните и к нему: twitch.tv/{target_login} ❤️';

export const EVENT_KINDS = ['follow', 'raid', 'sub', 'resub', 'subgift'];

const TEST_VARS = {
  follow: { user: 'ТестовыйФолловер' },
  raid: { user: 'ТестРейдер', viewers: 42 },
  sub: { user: 'ТестовыйСаббер' },
  resub: { user: 'ТестовыйСаббер', months: 12 },
  subgift: { user: 'ТестовыйДаритель', recipient: 'ТестовыйДруг' },
};

/**
 * Игнор-лист «Слова дня» в Set: trim → lowercase → split по запятой/точке-
 * с-запятой → непустые. stripAt (для ников): «@ник» = «ник».
 * Слова сравниваются ровно с токенами чата (\p{L}\p{N}{2,} из lowercased текста).
 */
export function wodIgnoreSet(raw, stripAt = false) {
  return new Set(String(raw ?? '')
    .split(/[,;]/)
    .map((s) => s.trim().toLowerCase())
    .map((s) => (stripAt ? s.replace(/^@+/, '') : s))
    .filter(Boolean));
};

/**
 * Обработка входящих EventSub-событий: чат, уведомления (сабы/рейды), фоллоу.
 * Мультиканальная: каждое событие несёт broadcaster_user_id — реакция уходит в тот же канал.
 */
export class EventProcessor {
  constructor({ helix, auth, logs, settings, state, channels = null, wodFile = WORDOFDAY_FILE, autoSoFile = null }) {
    this.helix = helix;
    this.auth = auth;
    this.logs = logs;
    /** @type {import('./commands.js').CommandEngine} */
    this.commands = null;
    this.settings = settings; // живой объект настроек из index.js
    this.state = state;
    this.channels = channels; // реестр каналов
    this.ctx = { broadcasterId: null, channel: '' }; // запасной контекст (панель/тесты)
    this._recentRaids = new Map(); // `${channelId}:${login}` -> ts
    this._recentFollows = new Map();
    this._autoSo = new Map(); // автошатауты: `${channelId}:${login}` -> ts
    // на диске, чтобы перезапуск/обновление бота посреди стрима не шатаутил всех заново
    this._autoSoFile = autoSoFile;
    if (autoSoFile) {
      const saved = loadJson(autoSoFile, null);
      const cut = Date.now() - 2 * 86_400_000;
      if (saved && typeof saved === 'object') {
        for (const [k, ts] of Object.entries(saved)) if (Number(ts) > cut) this._autoSo.set(k, Number(ts));
      }
    }
    this._wodFile = wodFile;
    // «Слово дня»: частоты слов за сегодня; слово выбирается само — какое чаще всего пишут
    const stored = loadJson(wodFile, null) ?? {};
    this._wod = {
      date: stored.date ?? '',
      stats: (stored.stats && typeof stored.stats === 'object') ? stored.stats : {},
      word: stored.word ?? '',
      count: Number(stored.count) || 0,
      streamWords: Number(stored.streamWords) || 0, // слов посчитано за текущий стрим (обнуляется на старте эфира)
    };
    this._wodTimer = null;
    this._wodAnnounced = { word: '', at: 0 }; // последнее объявление «новое слово дня» (антиспам)
    this._wodPending = false; // слово дня сменилось в этом эфире и ещё не объявлено (ждёт минимума повторов)
  }

  setContext(ctx) {
    Object.assign(this.ctx, ctx);
  }

  setChannels(channels) {
    this.channels = channels;
  }

  setCommands(engine) {
    this.commands = engine;
  }

  /** Трекер эфира (LiveTracker): фиксирует начало/конец стрима, хранит состояние для панели. */
  setLive(tracker) {
    this.live = tracker;
  }

  _isOurChannel(bId) {
    if (!bId) return false;
    if (this.channels) return Boolean(this.channels.get(bId));
    return String(bId) === String(this.ctx.broadcasterId);
  }

  /** Критик: подметаем старые записи, если карта распухлась. */
  _pruneRecent(map, ttlMs) {
    if (map.size < 200) return;
    const cut = Date.now() - ttlMs;
    for (const [k, ts] of map) if (ts < cut) map.delete(k);
  }

  async dispatch(type, event, opts = {}) {
    // критик: дедап-карты не должны расти бесконечно — подметаем изредка
    this._pruneRecent(this._recentRaids, 3_600_000);
    this._pruneRecent(this._recentFollows, 3_600_000);
    this._pruneRecent(this._autoSo, 86_400_000);
    switch (type) {
      case 'channel.chat.message':
        await this.onChatMessage(event, opts);
        break;
      case 'channel.chat.notification':
        await this.onChatNotification(event);
        break;
      case 'channel.follow':
        await this.onFollow(event);
        break;
      case 'channel.raid':
        await this.onRaid({
          user: event?.from_broadcaster_user_name,
          login: event?.from_broadcaster_user_login,
          viewers: event?.viewers,
          toId: event?.to_broadcaster_user_id,
        });
        break;
      case 'stream.online':
        await this.onStreamOnline(event);
        break;
      case 'stream.offline':
        await this.onStreamOffline(event);
        break;
      default:
        break;
    }
  }

  // ---------------- чат ----------------

  /** Обработка сообщения чата. skipCommands=true — модуль перехватил: к движку команд не пускаем. */
  async onChatMessage(m, { skipCommands = false } = {}) {
    const bId = m?.broadcaster_user_id;
    const channel = this._isOurChannel(bId) ? (this.channels?.loginOf(bId) ?? null) : null;
    this.logs.chat.push({
      channel,
      login: m?.chatter_user_login,
      user: m?.chatter_user_name,
      text: m?.message?.text ?? '',
      level: userLevelBadge(m, bId),
      // 🎨 личный цвет ника автора (EventSub chat.message.color, hex) — живой чат панели
      // красит ник как в самом Twitch; пусто/мусор → undefined → панель возьмёт акцент-фолбэк
      color: sanitizeChatColor(m?.color) || undefined,
    });
    // «Слово дня»: считаем частоты и выбираем самое частое слово чата
    try { this._trackWordOfDay(m?.message?.text ?? '', m?.chatter_user_login, bId); } catch {}
    try {
      // автошатаут: человек из списка написал сообщение → приветственная карточка
      await this.maybeAutoShoutout(m);
    } catch (e) {
      this.logs.system.push({ level: 'error', message: `Автошатаут не сработал: ${e.message}` });
    }
    if (skipCommands) return;
    try {
      await this.commands?.handleChatMessage({
        broadcasterId: bId,
        userId: m?.chatter_user_id,
        login: m?.chatter_user_login,
        displayName: m?.chatter_user_name,
        text: m?.message?.text ?? '',
        badges: m?.badges ?? [],
        // 🔗 общий чат: сообщение пришло из чата другого канала сессии (у своей команды можно запретить)
        fromShared: Boolean(m?.source_broadcaster_user_id && String(m.source_broadcaster_user_id) !== String(bId)),
        messageId: m?.message_id ?? null, // для ответа реплаем (опция команды «↩ ответом на сообщение»)
        // команда, отправленная ответом на чужое сообщение: автор того сообщения = цель
        replyTo: m?.reply?.parent_user_login ? {
          login: m.reply.parent_user_login,
          name: m.reply.parent_user_name,
          userId: m.reply.parent_user_id,
          messageId: m.reply.parent_message_id,
          text: m.reply.parent_message_body ?? '', // текст исходного сообщения (!цитата добавить ответом)
        } : null,
      });
    } catch (e) {
      this.logs.system.push({ level: 'error', message: `Ошибка обработки сообщения: ${e.message}` });
    }
  }

  // ---------------- «Слово дня»: самое частое слово чата ----------------

  /** Текущее состояние для панели/API. */
  wodState() {
    const cfg = this.settings?.wordOfDay ?? {};
    return {
      enabled: Boolean(cfg.enabled),
      word: this._wod.word || '',
      count: Number(this._wod.count) || 0,
    };
  }

  /**
   * Считаем слова каждого сообщения. «Слово дня» = самое частое за сегодня:
   * как только другое слово обгоняет текущее — виджет переключается на него.
   * Команды (сообщения с «!»), сообщения бота и игнор-листы (ники/слова) не считаются.
   * Игнор действует только на новые сообщения: уже накопленные частоты не вычищаем.
   */
  _trackWordOfDay(text, login, broadcasterId = null) {
    const cfg = this.settings?.wordOfDay;
    if (!cfg?.enabled) return;
    if (!text || String(text).startsWith('!')) return;
    if (login && login === this.auth?.tokens?.login) return;
    // фильтр ДО накопления stats: юзер из ignoredUsers — сообщение целиком мимо
    const ignoredUsers = wodIgnoreSet(cfg.ignoredUsers, true);
    const loginNorm = String(login ?? '').trim().toLowerCase().replace(/^@+/, '');
    if (loginNorm && ignoredUsers.size && ignoredUsers.has(loginNorm)) return;
    const ignoredWords = wodIgnoreSet(cfg.ignoredWords);

    const today = new Date().toISOString().slice(0, 10);
    if (this._wod.date !== today) {
      // новый день — статистика с нуля (счётчик слов стрима живёт дальше: эфир мог перейти через полночь)
      this._wod = { date: today, stats: {}, word: '', count: 0, streamWords: Number(this._wod.streamWords) || 0 };
    }

    const words = String(text).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
    let changed = false;
    const prevWord = this._wod.word || '';
    for (const w of words) {
      if (ignoredWords.size && ignoredWords.has(w)) continue;
      if (cfg.ignoreLatin === true && /\p{Script=Latin}/u.test(w)) continue;
      if (cfg.ignoreCyrillic === true && /\p{Script=Cyrillic}/u.test(w)) continue;
      this._wod.stats[w] = (this._wod.stats[w] || 0) + 1;
      this._wod.streamWords = (Number(this._wod.streamWords) || 0) + 1;
      changed = true;
      // обгон по частоте → смена «слова дня»
      if (!this._wod.word || this._wod.stats[w] > (this._wod.stats[this._wod.word] || 0)) {
        this._wod.word = w;
      }
    }
    if (!changed) return;
    this._wod.count = this._wod.stats[this._wod.word] || 0;
    if (this._wod.word && this._wod.word !== prevWord) this._wodPending = true;
    // объявление ждёт, пока само слово наберёт announceMinCount повторов — проверяем на каждом сообщении
    if (this._wodPending) this._wodMaybeAnnounce(broadcasterId);

    // статистика не растёт бесконечно — держим разумный объём
    const keys = Object.keys(this._wod.stats);
    if (keys.length > 300) {
      for (const k of keys.sort((a, b) => this._wod.stats[a] - this._wod.stats[b]).slice(0, keys.length - 300)) {
        delete this._wod.stats[k];
      }
    }

    overlay.push({ kind: 'wordofday', ...this.wodState() });

    // сохранение на диск — отложенно, таймер не держит процесс живым
    clearTimeout(this._wodTimer);
    this._wodTimer = setTimeout(() => this._wodSave(), 15_000);
    this._wodTimer.unref?.();
  }

  /**
   * «Новое слово дня» в чат (галочка announce): только когда за стрим набралось больше
   * announceAfterWords слов (первые слова эфира слово дня скачет постоянно) И само слово
   * написали не меньше announceMinCount раз; только в эфире, то же слово второй раз подряд
   * не объявляем, и не чаще раза в минуту. Не дотянуло до минимума — объявим позже,
   * когда наберёт (если к тому времени его никто не обгонит).
   */
  _wodMaybeAnnounce(broadcasterId) {
    const cfg = this.settings?.wordOfDay ?? {};
    if (!cfg.announce || !broadcasterId || !this._isOurChannel(broadcasterId)) return;
    const after = Math.max(0, Math.min(10_000, Number(cfg.announceAfterWords ?? 10) || 0));
    if ((Number(this._wod.streamWords) || 0) <= after) return;
    const minCount = Math.max(0, Math.min(10_000, Number(cfg.announceMinCount ?? 5) || 0));
    if ((Number(this._wod.count) || 0) < minCount) return;
    if (this.live && typeof this.live.isLive === 'function' && !this.live.isLive(broadcasterId)) return;
    const word = this._wod.word;
    const now = Date.now();
    if (word === this._wodAnnounced.word) { this._wodPending = false; return; }
    if (now - this._wodAnnounced.at < 60_000) return;
    this._wodAnnounced = { word, at: now };
    this._wodPending = false;
    const channel = this.channels?.loginOf(broadcasterId) ?? this.ctx.channel;
    const text = renderTemplate(String(cfg.announceText || '').trim() || 'Новое слово дня: {word} 🏆', {
      channel, word, count: String(this._wod.count || 0),
    }).slice(0, 480);
    Promise.resolve(this.helix.sendMessage({ broadcasterId, senderId: this.auth.tokens?.userId, text, sourceOnly: isSourceOnly(this.settings, 'wod') }))
      .then(() => this.logs.events.push({ kind: 'слово дня', channel, text }))
      .catch((e) => this.logs.system.push({ level: 'error', message: `Слово дня: объявление не отправлено — ${e.message}` }));
  }

  _wodSave() {
    try { saveJson(this._wodFile, this._wod); } catch (e) {
      this.logs?.system?.push?.({ level: 'error', message: `Слово дня: не сохранилось — ${e.message}` });
    }
  }

  /** Сброс статистики (кнопка в панели): слово и счётчик заново наберутся из чата. */
  resetWordOfDay() {
    this._wod = { date: new Date().toISOString().slice(0, 10), stats: {}, word: '', count: 0, streamWords: 0 };
    this._wodSave();
    overlay.push({ kind: 'wordofday', ...this.wodState() });
    return this.wodState();
  }

  // ---------------- уведомления чата (сабы, рейды и т.п.) ----------------

  async onChatNotification(n) {
    const bId = n?.broadcaster_user_id;
    if (!this._isOurChannel(bId)) return;
    const channel = this.channels?.loginOf(bId) ?? this.ctx.channel;
    const chatter = n?.chatter_user_name || 'кто-то';
    let notice = (n?.notice_type || '').replace(/^shared_chat_/, '');

    if (notice === 'raid' && n?.raid) {
      await this.onRaid({
        user: n.raid.user_name || chatter,
        login: n.raid.user_login,
        viewers: n.raid.viewer_count ?? 0,
        toId: bId,
      });
      return;
    }
    if (notice === 'unraid') {
      this.logs.events.push({ kind: 'unraid', channel, text: `${chatter} отменил(а) рейд` });
      return;
    }
    if (notice === 'sub' && n?.sub) {
      this.state.counters.sub = (this.state.counters.sub || 0) + 1;
      await this.fire('sub', { user: chatter, tier: n.sub.sub_tier ?? '', prime: n.sub.is_prime === true }, { broadcasterId: bId });
      return;
    }
    if (notice === 'resub' && n?.resub) {
      this.state.counters.sub = (this.state.counters.sub || 0) + 1;
      await this.fire('resub', { user: chatter, months: n.resub.cumulative_months ?? 0, tier: n.resub.sub_tier ?? '', prime: n.resub.is_prime === true }, { broadcasterId: bId });
      return;
    }
    if (notice === 'sub_gift' && n?.sub_gift) {
      this.state.counters.sub = (this.state.counters.sub || 0) + 1;
      await this.fire('subgift', {
        user: chatter,
        recipient: n.sub_gift.recipient_user_name || 'зрителю',
        tier: n.sub_gift.sub_tier ?? '',
        bulk: Boolean(n.sub_gift.community_gift_id), // часть пачки: чат-виджет покажет пачку одной строкой
      }, { broadcasterId: bId });
      return;
    }
    if (notice === 'community_sub_gift' && n?.community_sub_gift) {
      this.logs.events.push({
        kind: 'subgift', channel,
        text: `${chatter} подарил(а) ${n.community_sub_gift.count ?? '?'} подписок сообществу!`,
      });
      // только для чат-виджета: одна строка на всю пачку (сами подарки придут отдельно, с bulk)
      overlay.push({ kind: 'subbomb', channel, user: chatter, count: n.community_sub_gift.count ?? n.community_sub_gift.total ?? 1, tier: n.community_sub_gift.sub_tier ?? '' });
      return;
    }
    // всё остальное — просто в ленту событий
    if (n?.system_message) {
      this.logs.events.push({ kind: notice || 'notice', channel, text: n.system_message });
    }
  }

  // ---------------- фоллоу и рейды ----------------

  async onFollow(e) {
    const bId = e?.broadcaster_user_id;
    if (!this._isOurChannel(bId)) return;
    const channel = this.channels?.loginOf(bId) ?? this.ctx.channel;
    const login = e?.user_login || e?.user_name || '';
    const now = Date.now();
    const key = `${bId}:${login}`;
    const last = this._recentFollows.get(key) || 0;
    if (now - last < 60_000) return; // дедуп
    this._recentFollows.set(key, now);
    this.state.counters.follow = (this.state.counters.follow || 0) + 1;
    this.logs.events.push({ kind: 'follow', channel, text: `Новый фоллоу: ${e?.user_name || login}` });
    await this.fire('follow', { user: e?.user_name || login }, { broadcasterId: bId });
  }

  async onRaid({ user, login, viewers, toId }) {
    if (!this._isOurChannel(toId)) return;
    const channel = this.channels?.loginOf(toId) ?? this.ctx.channel;
    const now = Date.now();
    const key = `${toId}:${login || user}`;
    const last = this._recentRaids.get(key) || 0;
    if (now - last < 90_000) return; // дедуп channel.raid + chat.notification
    this._recentRaids.set(key, now);
    this.state.counters.raid = (this.state.counters.raid || 0) + 1;
    this.logs.events.push({
      kind: 'raid', channel,
      text: `РЕЙД от ${user}${viewers ? ` с ${viewers} зрителями` : ''}!`,
    });
    await this.fire('raid', { user, viewers: viewers ?? 0 }, { broadcasterId: toId });
    try {
      await this.maybeRaidShoutout(toId, login, viewers ?? 0);
    } catch (e) {
      this.logs.system.push({ level: 'error', message: `Шатаут рейдеру не сработал: ${e.message}` });
    }
  }

  /** 📣 Шатаут рейдеру (Автошатауты → «шатаут рейдеру»): карточка Twitch + строка в чат. */
  async maybeRaidShoutout(toId, login, viewers) {
    const cfg = this.settings?.autoShoutouts;
    if (cfg?.onRaid !== true) return;
    const raider = String(login || '').toLowerCase().replace(/^@/, '');
    if (!raider || raider === this.auth.tokens?.login) return;
    if ((Number(viewers) || 0) < Math.max(0, Number(cfg.raidMinViewers ?? 1) || 0)) return;
    // рейдер есть в списке со своим текстом — его текст; иначе — шаблон для рейдов
    const listed = (cfg.users ?? []).find((u) => String(u?.login || '').toLowerCase() === raider && !u.off);
    const ownText = listed && !listed.textOff ? String(listed.text || '').trim() : '';
    const text = ownText || String(cfg.raidTemplate || '').trim() || ASO_RAID_TEMPLATE;
    // force: рейд — повод сам по себе (кулдаун автошатаута не мешает, но время шатаута запоминается)
    await this.autoShoutoutFor(toId, { login: raider, text }, { force: true, vars: { viewers: Number(viewers) || 0 } });
  }

  // ---------------- отправка сообщений о событиях ----------------

  async fire(kind, vars = {}, { force = false, broadcasterId } = {}) {
    const bId = broadcasterId ?? this.ctx.broadcasterId;
    const channel = this.channels?.loginOf(bId) ?? this.ctx.channel;
    // в шину оверлея событие уходит всегда — включённость алерта решает сам оверлей
    overlay.push({ kind, channel, ...vars });
    const cfg = this.settings?.events?.[kind];
    const text = cfg ? renderTemplate(cfg.template, { channel, ...vars }) : '';
    if (!cfg || (!cfg.enabled && !force)) {
      if (cfg) this.logs.events.push({ kind, channel, text: `[отключено] ${text}` });
      return;
    }
    // тестовые события тоже попадают в ленту
    if (force) this.logs.events.push({ kind, channel, text: `[тест] ${text}` });
    if (!text) return;
    try {
      if (cfg.mode === 'announce') {
        await this.helix.announce({
          broadcasterId: bId,
          moderatorId: this.auth.tokens?.userId,
          text,
          color: cfg.color || 'purple',
        });
      } else {
        await this.helix.sendMessage({
          broadcasterId: bId,
          senderId: this.auth.tokens?.userId,
          text,
          pin: Boolean(cfg.pin),
          sourceOnly: isSourceOnly(this.settings, `event:${kind}`),
        });
      }
    } catch (e) {
      const message = e instanceof HelixError && e.status === 403
        ? 'нет прав (бот должен быть модератором канала)'
        : e.message;
      this.logs.system.push({ level: 'error', message: `Событие ${kind}${channel ? ` (#${channel})` : ''} не отправлено: ${message}` });
    }
  }

  /** Кнопка «Тест» в панели: прогоняем событие с подставными данными. */
  async test(kind, overrides = {}, opts = {}) {
    const vars = { ...(TEST_VARS[kind] ?? { user: 'Тест' }), ...overrides };
    await this.fire(kind, vars, { force: true, broadcasterId: opts.broadcasterId ?? this.ctx.broadcasterId });
  }

  // ---------------- стрим начал шанс / закончился ----------------

  async onStreamOnline(e) {
    const bId = e?.broadcaster_user_id;
    if (!this._isOurChannel(bId)) return;
    const channel = this.channels?.loginOf(bId) ?? this.ctx.channel;
    // «Слово дня»: новый эфир — счётчик слов стрима с нуля (объявления снова ждут первые N слов)
    this._wod.streamWords = 0;
    this._wodAnnounced = { word: '', at: 0 };
    this._wodPending = false;
    if (this.live) {
      // фиксируем в трекере: он дедупит, пишет в ленту и хранит метаданные эфира
      this.live.markOnline(bId, {
        title: e?.title,
        game: e?.category_name,
        startedAt: Date.parse(e?.started_at) || Date.now(),
      });
    } else {
      this.logs.events.push({ kind: 'online', channel, text: 'Стрим начался! 🟢' });
    }
    await this.autoPin(bId);
  }

  async onStreamOffline(e) {
    const bId = e?.broadcaster_user_id;
    if (!this._isOurChannel(bId)) return;
    const channel = this.channels?.loginOf(bId) ?? this.ctx.channel;
    if (this.live) {
      this.live.markOffline(bId);
    } else {
      // закреп Twitch снимается сам по окончании стрима
      this.logs.events.push({ kind: 'offline', channel, text: 'Стрим закончился 🌙' });
    }
  }

  /**
   * Автозакреп: отправить сообщение и закрепить в чате.
   * mode 'stream' — закреп «до конца стрима» (официальный режим Twitch),
   * mode '20' — закреп на 20 минут (pin:true прямо в отправке).
   */
  async autoPin(broadcasterId) {
    const cfg = this.settings?.autoPin;
    if (!cfg?.enabled) return null;
    const channel = this.channels?.loginOf(broadcasterId) ?? this.ctx.channel;
    const text = renderTemplate(cfg.template || '', { channel });
    if (!text) return null;
    try {
      if (cfg.mode === '20') {
        await this.helix.sendMessage({
          broadcasterId,
          senderId: this.auth.tokens?.userId,
          text,
          pin: true,
          sourceOnly: isSourceOnly(this.settings, 'autopin'),
        });
      } else {
        const sent = await this.helix.sendMessage({
          broadcasterId,
          senderId: this.auth.tokens?.userId,
          text,
          sourceOnly: isSourceOnly(this.settings, 'autopin'),
        });
        if (!sent?.message_id) return null;
        await this.helix.pinMessage({
          broadcasterId,
          moderatorId: this.auth.tokens?.userId,
          messageId: sent.message_id,
          // durationSeconds не передаём — Twitch закрепит «до конца стрима»
        });
      }
      this.logs.events.push({ kind: 'автозакреп', channel, text });
      return text;
    } catch (e) {
      const message = e.status === 403 ? 'нет прав (бот должен быть модератором канала)' : e.message;
      this.logs.system.push({ level: 'error', message: `Автозакреп${channel ? ` (#${channel})` : ''}: ${message}` });
      return null;
    }
  }

  // ---------------- автошатауты ----------------

  /** Человек из списка написал в чат → сам кидаем шатаут с его кастомным текстом. */
  async maybeAutoShoutout(m) {
    const cfg = this.settings?.autoShoutouts;
    if (!cfg?.enabled || !Array.isArray(cfg?.users) || !cfg.users.length) return;
    const bId = m?.broadcaster_user_id;
    if (!this._isOurChannel(bId)) return;
    // общий чат (shared chat): сообщение пришло из чата другого канала сессии.
    // По умолчанию такие не считаем — галочка «учитывать общий чат» включает.
    const src = m?.source_broadcaster_user_id;
    if (src && String(src) !== String(bId) && !cfg.countSharedChat) return;
    const login = String(m?.chatter_user_login || '').toLowerCase();
    if (!login || login === this.auth.tokens?.login) return;
    const entry = cfg.users.find((u) => String(u?.login || '').toLowerCase() === login);
    if (!entry || entry.off) return; // выключенный в списке — молчим
    await this.autoShoutoutFor(bId, entry);
  }

  async autoShoutoutFor(broadcasterId, entry, { force = false, vars: extraVars = {} } = {}) {
    const cfg = this.settings?.autoShoutouts ?? {};
    const login = String(entry?.login || '').toLowerCase();
    const key = `${broadcasterId}:${login}`;
    if (!force) {
      const cd = Math.max(1, Number(cfg.cooldownMinutes) || 240) * 60_000;
      const last = this._autoSo.get(key) || 0;
      if (Date.now() - last < cd) return;
      // и не больше раза за эфир, даже если кулдаун короче стрима
      const since = this.live?.startedAt?.(broadcasterId);
      if (since && last >= since) return;
    }
    this._autoSo.set(key, Date.now());
    if (this._autoSoFile) {
      try { saveJson(this._autoSoFile, Object.fromEntries(this._autoSo)); } catch (e) {
        this.logs?.system?.push?.({ level: 'warn', message: `Автошатауты: не сохранилось — ${e.message}` });
      }
    }
    const channel = this.channels?.loginOf(broadcasterId) ?? this.ctx.channel;

    let user = null;
    try {
      user = await this.helix.getUserByLogin(login);
    } catch {}
    const displayName = user?.display_name || login;

    // 1) настоящая карточка шатаута (best-effort — лимиты Twitch: раз в 2 мин, одному человеку раз в час)
    if (user) {
      try {
        await this.helix.shoutout({
          fromId: broadcasterId,
          toUserId: user.id,
          moderatorId: this.auth.tokens?.userId,
        });
      } catch (e) {
        const why = e.status === 429
          ? 'Twitch разрешает шатаут раз в 2 минуты (одному человеку — раз в час)'
          : (e.status === 403 ? 'бот не модератор канала' : e.message);
        this.logs.system.push({ level: 'warn', message: `Автошатаут ${login}: карточка не отправлена — ${why}` });
      }
    }

    // 2) строка с кастомным текстом
    const template = (entry?.textOff ? '' : String(entry?.text || '').trim()) || cfg.defaultTemplate
      || 'Стример {target} у нас в чате! Поддержим: twitch.tv/{target_login} ❤️';
    const text = renderTemplate(template, {
      channel,
      user: displayName,
      target: displayName,
      target_login: login,
      ...extraVars, // {viewers} у шатаута рейдеру
    });
    // 3) оверлей-виджет шатаута: аватарка/баннер + текст (раскладка как у плеера музыки)
    overlay.push({
      kind: 'shoutout',
      channel,
      login,
      user: displayName,
      avatar: String(user?.profile_image_url || ''),
      banner: String(user?.offline_image_url || ''), // баннер канала (баннер профиля Twitch API не отдаёт)
      text,
    });
    try {
      await this.helix.sendMessage({
        broadcasterId,
        senderId: this.auth.tokens?.userId,
        text,
        sourceOnly: isSourceOnly(this.settings, 'autoso'),
      });
      this.logs.events.push({ kind: 'автошатаут', channel, text });
    } catch (e) {
      this.logs.system.push({ level: 'error', message: `Автошатаут ${login}: текст не отправлен — ${e.message}` });
    }
  }
}

function userLevelBadge(m, broadcasterId) {
  const badges = m?.badges ?? [];
  const sets = new Set(badges.map((b) => b.set_id || b.setId || b.id));
  if (m?.chatter_user_id && broadcasterId && String(m.chatter_user_id) === String(broadcasterId)) return 'broadcaster';
  if (sets.has('broadcaster')) return 'broadcaster';
  if (sets.has('moderator') || sets.has('lead_moderator')) return 'mod';
  if (sets.has('vip')) return 'vip';
  if (sets.has('subscriber') || sets.has('founder')) return 'sub';
  return 'everyone';
}
