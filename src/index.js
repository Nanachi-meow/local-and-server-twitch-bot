// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import { AuthManager, SCOPES } from './twitch/auth.js';
import { AppAuth } from './twitch/app-auth.js';
import { isSourceOnly, mergeSharedChat, OTHER_SOURCES } from './bot/shared-chat.js';
import { BroadcasterAuth } from './twitch/broadcaster-auth.js';
import { Helix, HelixError, sanitizeChatColor } from './twitch/helix.js';
import { EventSocket } from './twitch/eventsub.js';
import { CommandEngine, isAccessRole, DEFAULT_OFF_BUILTINS, loadSettings, mergeTts, mergeEventList, WHEEL_SPIN_MS } from './bot/commands.js';
import { EventProcessor } from './bot/events.js';
import { TimerRunner, normalizeTimer } from './bot/timers.js';
import { ModuleManager, MODULE_TWITCH_EVENTS } from './bot/modules.js';
import { QuotesManager, QuoteDropRunner, mergeQuoteDrops } from './bot/quotes.js';
import { ObsClient } from './bot/obs.js';
import { LiveTracker } from './bot/live.js';
import { SongsManager } from './bot/songs.js';
import { DonaTimer } from './bot/donatimer.js';
import { DonateAlerts } from './bot/donatealerts.js';
// 🎯 сборы (цели донатов): из коробки выключены (settings.donationGoals.enabled=false)
import { GoalsManager } from './bot/goals.js';
import { ChatWidget, normalizeTheme, normalizeNotices, buildParts, chatRole, sanitizeHexColor, badgeInfo } from './bot/chatwidget.js';
import { chatWidgetFeed, isValidWidgetName as isChatWidgetName } from './bot/chat-widgets.js';
import { VodAutoSave } from './bot/vod.js';
// 🗣 озвучка чата через @silero_voice_bot (Telegram-юзербот, GramJS — необязательная зависимость)
import { TtsSilero } from './bot/tts-silero.js';
// 📣 уведомления об обновлениях: GitHub-релизы против package.json, без автоскачивания
import { UpdateCheck } from './bot/updates.js';
// 🤖 ИИ-агент чата + MCP-реестр инструментов: ассистент с доступом к функциям бота.
// Из коробки выключен (settings.agent.enabled=false) — бот не зовёт ни ИИ, ни /mcp.
import { ChatAgent, AgentJournal, buildAgentTools } from './bot/agent.js';
import { ModuleWriter } from './bot/module-writer.js';
import { McpServer } from './bot/mcp.js';
import { randomBytes } from 'node:crypto';
// мердж-слой секций настроек: тонкий PUT обязан сохранять неспомянутые поля (слёт настроек)
import { mergeSongs, mergeDonaTimer, mergeDonations, mergeDonateAlerts, mergeProxy, mergeVod, mergeAgent, mergeModuleWriter, mergeWordOfDay, mergeUpdates, mergeOverlayLayout, mergeOverlayPresets, mergeChatWidgetThemes, mergeTtsSilero, mergeCommandsSettings, normalizeAutoShoutoutUsers, donaTimerBackupSlice, donaTimerRestorePicks, mergeDonationGoals } from './bot/settings-merge.js';
import { CoreRunner, parseSubscription, parseProxyLink } from './bot/proxy-cores.js';
import { setCoreAddress, httpRequest, probeSocksPortWithRetries } from './bot/proxy.js';
import { loadJson, DONATIMER_FILE, botPointsBalance, CONFIG_FILE, MODULES_DIR } from './store.js';
// 📂 открытие папки модулей в Проводнике (кнопка на вкладке Модули)
import { openDirInExplorer } from './bot/open-dir.js';
import { RedemptionRouter } from './bot/redemptions.js';
import { overlay } from './bot/alerts.js';
import { fetchChannelPointsBalance } from './twitch/gql.js';
import { redeemBotPoints } from './bot/botredeem.js';
import { createHttpServer } from './server.js';
import { logs } from './logs.js';
import { diagStart, diagAttach, diagLog } from './bot/diag.js';
import {
  loadConfig, saveConfig, isConfigured, effectivePort,
} from './config.js';
import { SETTINGS_FILE, saveJson, DONATIMER_BACKUP_FILE, GOALS_FILE, AUTOSO_FILE } from './store.js';
import { createRequire } from 'node:module';
// значок в трее при любом способе запуска (Windows; из start-bot.bat — уже в трее)
import { ensureTray } from './tray-hook.js';
import { ROOT as TRAY_ROOT, DATA_DIR as TRAY_DATA_DIR } from './store.js';
ensureTray({ root: TRAY_ROOT, dataDir: TRAY_DATA_DIR });
import fs from 'node:fs';

// версия — единственный источник правды package.json (его же читает апдейтер и GitHub)
const VERSION = createRequire(import.meta.url)('../package.json').version;

// файл-диагностика: системные логи последних трёх запусков, без личного
diagStart({ version: VERSION });
diagAttach(logs);

const state = {
  startedAt: Date.now(),
  running: false,
  lastError: null,
  broadcasterId: null,
  broadcasterName: null,
  channels: [],
  counters: { messagesSeen: 0, commandsRun: 0, follow: 0, raid: 0, sub: 0 },
};

const config = loadConfig();
const settings = loadSettings();
const port = effectivePort(config);

// 🤖 MCP-токен внешних клиентов (POST /mcp, Bearer): создаём один раз при первом
// старте. Хранится в data/settings.json (gitignored); панель этапа 2 покажет его
// через GET /api/settings — в /api/state секрет не отдаём.
if (!settings.agent?.mcpToken) {
  settings.agent.mcpToken = randomBytes(24).toString('hex');
  saveJson(SETTINGS_FILE, settings);
}

const auth = new AuthManager({ clientId: config.clientId, clientSecret: config.clientSecret });
const helix = new Helix({ auth });
// 🔗 общий чат: сообщения «только на своём канале» уходят токеном приложения (for_source_only)
const appAuth = new AppAuth({ clientId: config.clientId, clientSecret: config.clientSecret });
helix.appHelix = new Helix({ auth: appAuth });
let _sourceOnlyWarnAt = 0;
helix.onSourceOnlyFail = (e) => {
  if (Date.now() - _sourceOnlyWarnAt < 10 * 60_000) return; // не спамим лог: раз в 10 минут
  _sourceOnlyWarnAt = Date.now();
  logSystem(`🔗 Общий чат: не вышло отправить «только на свой канал» (${e?.message ?? e}) — сообщение ушло обычным путём, его видят все каналы общего чата. `
    + 'Нужно: повторный вход бота (право user:bot) и чтобы бот был модером канала (или повторный «Вход как стример» — право channel:bot)', 'warn');
};
// Второй вход — «Вход как стример»: события наград канала Twitch отдаёт
// только токену владельца канала, токену бота-модератора они недоступны.
const broadcaster = new BroadcasterAuth({ clientId: config.clientId, clientSecret: config.clientSecret });
const helixBc = new Helix({ auth: broadcaster }); // EventSub-подписки токеном стримера

/** Реестр каналов, где бот работает. Ключ — id канала на Twitch. */
const channels = {
  _map: new Map(),
  set(list) {
    this._map.clear();
    for (const c of list) this._map.set(String(c.id), { id: c.id, login: c.login, displayName: c.displayName });
  },
  get(id) { return this._map.get(String(id)) ?? null; },
  loginOf(id) { return this._map.get(String(id))?.login ?? null; },
  list() { return [...this._map.values()]; },
  byLogin(login) {
    const key = String(login || '').toLowerCase();
    return this.list().find((c) => c.login === key) ?? null;
  },
};

const commands = new CommandEngine({ helix, auth, logs, settings, state, channels });
commands.setBroadcaster(broadcaster, helixBc); // «Вход как стример» — для !модеры (список модераторов канала)
const processor = new EventProcessor({ helix, auth, logs, settings, state, channels, autoSoFile: AUTOSO_FILE });
commands.setChannels(channels);
processor.setChannels(channels);
processor.setCommands(commands);

// автоопределение начала/конца стрима: EventSub мгновенно + страховочная сверка с Helix
const live = new LiveTracker({ helix, channels, logs, pollMs: 60_000 });
processor.setLive(live);

const timers = new TimerRunner({ helix, auth, logs, settings, channels });

// OBS раньше модулей: api.obs у плагинов должен быть живым уже на их start()
const obs = new ObsClient({ logs, settings });
commands.setObs(obs);
if (settings.obs?.enabled) obs.start(); // подключение к OBS при настроенном включении

// Модули — полноправные плагины: им видны Helix (бота и стримера), хранилище,
// OBS, оверлей, managed-таймеры и состояние бота.
const modules = new ModuleManager({
  helix,
  auth,
  logs,
  channels,
  settings,           // api.fetch → settings.proxy
  state,              // api.state (счётчики, running)
  obs,                // api.obs
  broadcasterAuth: broadcaster,  // «Вход как стример» — api.broadcaster.helix
  broadcasterHelix: helixBc,     // Helix-клиент с токеном стримера
});
commands.setModules(modules);
commands.wheelSay = (broadcasterId, text) => wheelSay(broadcasterId, text); // !колесо пишет результат от бота или стримера
// вход стримера просит и то, что нужно модулям, и право писать в чат, если рулетка пишет от стримера
broadcaster.extraScopes = () => [...modules.wantedBroadcasterScopes(), ...(settings.wheel?.chat?.from === 'streamer' ? ['user:write:chat'] : [])];
// модуль заказал/отпустил событие Twitch (channel.moderate…) — пересобираем подписки, если бот запущен
modules.onTwitchEventsChanged = async () => {
  if (!state.running) return;
  logSystem('🧩 Модули поменяли нужные события Twitch — переподключаю подписки', 'info');
  await stopRuntime();
  await startRuntime();
};
await modules.load(); // файлы из modules/ — до старта сервера (lifecycle start)
modules.start(); // тик 'tick' каждые 20с + автоподхват правок файлов

const songs = new SongsManager({ logs, settings });
commands.setSongs(songs);

// ⏱ таймер донатона: старт/пауза автоматом по эфиру, донаты добавляют время.
// modules — менеджер модулей-плагинов: каждый новый донат уходит хуком 'donation'
// (dispatch из addDonation; канал донату неизвестен → api.channel = null).
const donaTimer = new DonaTimer({ logs, settings, live, modules });
donaTimer._load(loadJson(DONATIMER_FILE, null) ?? {});
donaTimer.setStoreSave(() => saveJson(DONATIMER_FILE, donaTimer._store()));
// 💰 OAuth DonationAlerts: токены exchange/refresh-грантов пишутся в settings.donations.da
// и персистятся тем же файлом настроек (в data/, в git не попадают)
donaTimer.setSettingsSave(() => saveJson(SETTINGS_FILE, settings));
// 💰 алерты донатов: хук вешается ПОСЛЕ создания, обработка в try/catch внутри
// donatimer — таймер не пострадает, даже если алерты упадут
// дублирование в чат: основной канал (первый из списка), тот же helix.sendMessage
const sayMainChannel = async (text) => {
  const ch = channels.list()[0];
  if (!ch || !auth.tokens?.userId || !text) return;
  try {
    await helix.sendMessage({ broadcasterId: ch.id, senderId: auth.tokens.userId, text: String(text).slice(0, 480), sourceOnly: isSourceOnly(settings, 'donations') });
  } catch { /* чат недоступен — алерт в оверлее важнее, дубль тихо пропускаем */ }
};
const donateAlerts = new DonateAlerts({ settings, overlay, logs, say: sayMainChannel });
// 🎯 сборы: прогресс — data/goals.json (как donatimer.json); донат приходит тем же
// хвостом onDonation, что и алерты: ПОСЛЕ дедупа addDonation, сумма уже в ₽.
// Выключены сборы — onDonation ничего не делает (ни записи, ни пуша)
const goals = new GoalsManager({ settings, logs, say: sayMainChannel });
goals._load(loadJson(GOALS_FILE, null) ?? {});
goals.setStoreSave(() => saveJson(GOALS_FILE, goals._store()));
donaTimer.onDonation = (d) => {
  try { donateAlerts.handle(d); } catch { /* всё уже поймано внутри */ }
  try { goals.onDonation(d); } catch { /* сбор не должен ронять ни таймер, ни алерты */ }
  onSongDonation(d).catch((e) => logSystem(`Заказ музыки донатом не прошёл: ${e.message}`, 'warn'));
};

/**
 * 💰🎵 Заказ музыки донатом: ссылка YouTube в сообщении + сумма ≥ songs.donateMinRub.
 * Донат без ссылки — обычный донат (молчим). Деньги вернуть нельзя, поэтому любой
 * отказ (чс/длина/просмотры/дубль) пишется в чат и в лог — стример решит вручную.
 * Роли/кулдаун/лимит «треков подряд» не проверяются: донатер не обязан быть в чате.
 */
async function onSongDonation({ amount, name = '', message = '' } = {}) {
  const { donationSongRequest } = await import('./bot/songs.js');
  const scfg = settings.songs ?? {};
  const req = donationSongRequest(scfg, { amount, message });
  const who = String(name || '').trim() || 'кто-то';
  if (req.skip === 'off' || req.skip === 'nolink') return;
  if (req.skip === 'small') {
    logSystem(`💰🎵 Донат ${amount}₽ от ${who} со ссылкой, но заказ от ${req.min}₽ — трек не заказан`, 'info');
    await sayMainChannel(`💰 ${who}, заказ музыки донатом — от ${req.min}₽, трек не добавлен`);
    return;
  }
  const r = await songs.add({ videoId: req.videoId, by: who.toLowerCase(), byName: who, donate: Number(amount) || 0, priority: req.priority });
  if (r.error) {
    logSystem(`💰🎵 Заказ донатом от ${who} (${amount}₽) не принят: ${r.error}`, 'warn');
    await sayMainChannel(`💰 ${who}, трек не добавлен: ${r.error}`);
    return;
  }
  const pos = r.position === 0 ? 'включаю сейчас! 🎵' : `в очереди на ${r.position}-м месте${req.priority ? ' ⚡' : ''}`;
  logSystem(`💰🎵 ${who} заказал донатом (${amount}₽): ${r.song.title}${req.priority ? ' [приоритет]' : ''}`, 'info');
  await sayMainChannel(`💰🎵 ${who}: ${r.song.title} — ${pos}`.slice(0, 400));
}
live.setWatcher((kind, entry) => {
  // таймер донатона живёт эфиром ОСНОВНОГО канала: эфир другого канала бота его не сбрасывает
  const mainDt = !state.channels?.[0]?.login || entry?.login === state.channels[0].login;
  if (kind === 'online') {
    if (mainDt) donaTimer.onStreamStart();
    agent.onStreamOnline(); // 🤖 счётчик токенов «за эфир» обнуляется на старте стрима
    if (entry?.login && state.channels?.[0]?.login === entry.login) void chatWidget.refreshSevenTvNow(); // 7TV: свежий список на новый стрим
    if (entry?.login && state.channels?.[0]?.login === entry.login) void chatWidget.refreshBttv();
  } else if (kind === 'offline' && mainDt) donaTimer.onStreamEnd();
});
// 💰 источники донатов опрашиваются с самого старта, если включён хотя бы один:
// алерты донатов НЕ зависят от тумблера таймера (см. handleWebhook в donatimer.js).
// Сам же таймер стартует честно по итогам первичной live-синки — restoreOnRestart
// в startRuntime (раньше гейт здесь стоял по state.broadcasterId, который на
// буте ещё null, и рестарт посреди эфира убивал таймер до ручного сейва).
if (Object.values(settings.donations ?? {}).some((src) => src?.enabled && (src?.token || src?.accessToken))) {
  donaTimer.startPolling();
}

// 🔌 локальное ядро прокси (sing-box/Xray), если настроено: трафик — только бота.
// Объявление coreRunner — строго ДО первого вызова syncProxyCore(): раньше жило
// ниже вызова, ловило TDZ ReferenceError, и .catch(()=>{}) его молча глотал —
// ядро поднималось только ручным пересохранением настроек.
const coreRunner = new CoreRunner({ logs });
syncProxyCore().catch(() => {});
process.on('exit', () => { try { coreRunner.proc?.kill(); } catch {} }); // дети Windows не умирают с родителем

// 💬 чат-виджет: сообщения чата на стриме (страница /chat, редактор в Оверлеях)
const chatWidget = new ChatWidget({ settings, helix, log: (m, l) => logSystem(m, l) });
// 💬 свои чат-виджеты (/chatw/<имя>/, HTML/CSS/JS + совместимость со StreamElements):
// сообщения после фильтров чат-виджета, удаления/очистки, алерты бота — в read-only ленту
chatWidgetFeed.enabled = () => settings.chatWidget?.customEnabled === true;
chatWidgetFeed.deps = { buildParts, chatRole, sanitizeHexColor, badgeInfo };
chatWidget.customSink = (m, bc) => chatWidgetFeed.chat(m, bc);

// 🗣 озвучка чата через Silero (Telegram). Из коробки выключена (settings.ttsSilero.enabled=false):
// GramJS не грузится, в сеть не ходим. Включена + есть сохранённая сессия — переподключаемся при старте.
const ttsSilero = new TtsSilero({
  settings,
  overlay,
  log: (m, l) => logSystem(m, l),
  // ответы на !voice — в тот же канал, откуда пришла команда
  say: async (broadcasterId, text) => {
    if (!broadcasterId || !auth.tokens?.userId || !text) return;
    try {
      await helix.sendMessage({ broadcasterId, senderId: auth.tokens.userId, text: String(text).slice(0, 480), sourceOnly: isSourceOnly(settings, 'tts') });
    } catch { /* чат недоступен — озвучка важнее, ответ тихо пропускаем */ }
  },
});
ttsSilero.apply();
overlay.listeners.add((ev) => { try { ttsSilero.speakAlert(ev); } catch {} }); // 🔊 «озвучивать алерты» — голосом Silero
overlay.listeners.add((ev) => { try { chatWidgetFeed.fromOverlay(ev); } catch {} }); // 💬 алерты → свои чат-виджеты (follow/sub/raid/донат)
donateAlerts.tts = ttsSilero; // 💰 озвучка сообщения доната голосом Silero (опция алерта)

// 🔌 локальные ядра прокси (sing-box / Xray): поднимаются по настройкам, трафик — только бота
/** (Пере)поднять ядро по текущим настройкам; выключенный/ненастроенный тип — погасить. */
async function syncProxyCore() {
  const p = settings.proxy ?? {};
  const c = p.core ?? {};
  if (p.enabled === true && ['singbox', 'xray'].includes(p.type) && c.binaryPath && c.subLink) {
    try {
      await coreRunner.start({ kind: p.type, binaryPath: c.binaryPath, link: c.subLink });
      // health-check (№9): процесс ядра может висеть, не открыв SOCKS-вход — тогда
      // весь трафик бота уезжал бы в мёртвый туннель до сетевых таймаутов. Probe:
      // до 10 попыток по 1с; ответил — проксируем, молчит — гасим, ходим напрямую
      const addr = coreRunner.address();
      const alive = addr && await probeSocksPortWithRetries({ host: addr.host, port: addr.port, tries: 10, pauseMs: 1000, timeoutMs: 1000 });
      if (!alive) throw new Error(`SOCKS-вход 127.0.0.1:${addr?.port} не ответил за 10 попыток`);
      setCoreAddress(addr);
      logSystem(`Ядро прокси живо: SOCKS-вход 127.0.0.1:${addr.port} проверен`, 'info');
      return;
    } catch (e) {
      logSystem(`Ядро прокси не поднялось: ${e.message} — запросы идут напрямую`, 'warn');
      await coreRunner.stop().catch(() => {});
      setCoreAddress(null);
      return;
    }
  }
  await coreRunner.stop();
  setCoreAddress(null);
}

// награды канала Twitch: приходят по EventSub, роутер пишет их в ленту
// и (для замапленных наград) кидает алерт в оверлей
const redemptions = new RedemptionRouter({ logs, settings });

// 💾 автосохранение VOD: Twitch → YouTube. Пока settings.vod.enabled=false (дефолт),
// модуль не взводит таймеров и не делает ни одного сетевого запроса.
const vod = new VodAutoSave({ logs, settings });
vod.load();
if (settings.vod?.enabled) {
  vod.start(); // рестарт с включённым тумблером: продолжаем по расписанию (без немедленного прогона)
  logSystem('Автосохранение VOD включено — проверка новых записей по расписанию', 'info');
}

const quotes = new QuotesManager({ logs }); // цитаты канала: data/quotes.json, без таймеров
commands.setQuotes(quotes);
// 📖 случайные цитаты в чат (settings.quoteDrops, по умолчанию выкл)
const quoteDrops = new QuoteDropRunner({ quotes, settings, channels, live, helix, auth, logs });

// 📣 проверка обновлений: теги GitHub против package.json. Ничего не
// качает — только подсказка «вышла новая версия» (обновление всегда через update.bat
// вручную). СТАРТОВЫЙ ЧЕК — при каждом запуске бота ВСЕГДА (без гейта тумблера):
// тихий, через 25с после бута, unref; фейл молчит одним warn в diag per сутки.
// Тумблер добавляет лишь суточный автопериод (первый — через 24ч после стартового).
// Ручной чек (экшен updatecheck) не зависит от тумблера. Сеть — httpRequest с
// честным settings.proxy; фейл не роняет бот.
const updates = new UpdateCheck({
  current: VERSION,
  isEnabled: () => settings.updates?.enabled === true,
  request: (url, opts) => httpRequest(url, { ...opts, proxy: settings.proxy }),
  diagWarn: (message) => diagLog('warn', `📣 Проверка обновлений не удалась: ${message}`),
});
updates.armStartupCheck();
if (settings.updates?.enabled) {
  updates.apply(); // суточный автопериод: первый чек через 24ч после стартового
  logSystem('📣 Обновления: стартовый чек при запуске + суточный автопериод включён', 'info');
}

// 🤖 ИИ-агент чата + MCP-реестр инструментов: единый источник правды для внутреннего
// ИИ (прямой вызов handler'ов, via 'chat') и внешних MCP-клиентов (POST /mcp, via 'mcp').
// Все сетевые вызовы — только внутри инструментов/пайплайна; гейты (триггер-слова,
// круг юзеров, кулдаун, ключ) отсекают их до всякого трафика. Фича выключена по умолчанию.
const agentJournal = new AgentJournal();
const mcp = new McpServer({
  settings,
  journal: agentJournal,
  version: VERSION,
  getContext: () => {
    const ch = channels.list()[0];
    return ch ? { broadcasterId: ch.id, channel: ch.login } : {};
  },
});
mcp.registerAll(buildAgentTools({
  helix,                     // бот: поиск категорий/юзеров, анонсы, шатауты, баны (бот-мод)
  helixBc,                   // стример: смена категории/названия, клипы, маркеры, награды
  broadcasterAuth: broadcaster, // гейт «Входа как стример» + проверка скоупов
  auth,                      // токен бота (moderator_id, скоупы модерации)
  live,                      // статус эфира: промпт, гейты клипов/маркеров
  songs, obs, channels,
  commands,                  // command_add (кастомные команды движка)
  processor,                 // alert_test (тестовые события оверлея)
  donaTimer, quotes, logs, settings, state,
  persist: () => saveJson(SETTINGS_FILE, settings), // прямой мутатор настроек (громкость плеера)
}));
const agent = new ChatAgent({
  settings, logs,
  mcp, journal: agentJournal,
  helix, helixBc, broadcasterAuth: broadcaster,
  auth, live, channels, obs,
  modules, // undo генератора модулей чистит флаг «выключен при установке» (№10)
  isFollower: (b, u, l) => commands.isFollower(b, u, l), // круг «фоловеры» — общий кэш с командами
  log: (m, l) => logSystem(m, l),
});

// 🧬 Генератор модулей (этап 3): тот же журнал (кнопка «↩» панели откатит
// установку), свои гейты/кулдаун/семафор — чат-агент не страдает. «модуль да»
// кладёт модуль на рассмотрение (data/module-pending, не исполняется); файл
// modules\ai-<slug>-<ts>.js (ВЫКЛЮЧЕННЫМ, №10) появляется только по кнопке
// «Установить» в панели — ModuleManager подхватит его fs.watch'ем.
const moduleWriter = new ModuleWriter({
  settings, logs, journal: agentJournal,
  helix, auth, channels, modules, // менеджер — авто-выключение установленного (№10)
  isFollower: (b, u, l) => commands.isFollower(b, u, l), // круг «фоловеры»
  log: (m, l) => logSystem(m, l),
});

// Единственный конвейер событий EventSub — общий для обоих сокетов
// (модули → таймеры → награды → процессор), различается лишь источник.
const onSubEvent = async (type, event) => {
  // модули видят событие первыми: хук chat.message может вернуть false — и заблокировать его
  const passed = await modules.dispatch(type, event).catch(() => true);
  if (passed === false) return; // перехвачено модулем
  if (type === 'channel.chat.message') {
    timers.noteChat(event); // счётчик для таймеров
    quoteDrops.noteChat(event); // 📖 случайные цитаты: активность чата
    try { chatWidget.handleChat(event, event?.broadcaster_user_id); } catch (e) { logSystem(`чат-виджет: сообщение не прошло (${e?.message ?? e})`, 'error'); } // 💬 чат-виджет (/chat) и свои (/chatw/…)
    // 🤖 ИИ-агент: гейты (триггер/круг/кулдаун/ключ) внутри handleChat; НЕ ждём LLM
    // в конвейере чата — void+catch, сбой агента не роняет обработку сообщений.
    void agent.handleChat(event).catch(() => {});
    // 🧬 генератор модулей: свой триггер «модуль» и свои гейты — вне конвейера,
    // void+catch по тому же паттерну (сбой генератора не роняет чат)
    void moduleWriter.handleChat(event).catch(() => {});
    // 🗣 озвучка Silero: фильтры/!voice/очередь внутри; void+catch — сбой не роняет чат
    void ttsSilero.handleChat(event, { botUserId: auth.tokens?.userId }).catch((e) => logSystem(`🗣 TTS: сообщение не обработано (${e?.message ?? e})`, 'warn'));
  }
  // 💬 модерация чата: удалённое сообщение / бан-таймаут / очистка — убрать с чат-виджетов
  if (type === 'channel.chat.message_delete') {
    try { chatWidget.pushDelete({ msgId: event?.message_id }); chatWidgetFeed.deleteMessage(event?.message_id); } catch { /* виджет не роняет конвейер */ }
  }
  if (type === 'channel.chat.clear_user_messages') {
    try { chatWidget.pushDelete({ userId: event?.target_user_id }); chatWidgetFeed.clearUser(event?.target_user_id, event?.target_user_login); } catch { /* так же */ }
  }
  if (type === 'channel.chat.clear') {
    try { chatWidget.pushDelete({ all: true }); chatWidgetFeed.clearAll(); } catch { /* так же */ }
  }
  if (type === 'channel.channel_points_custom_reward_redemption.add') {
    const r = redemptions.handle(event); // награды канала: лента + оверлей
    await onSongRedemption(event).catch((e) => {
      logSystem(`Заказ музыки наградой: сбой — ${e.message}`, 'error');
    });
    await onWheelRedemption(event).catch((e) => {
      logSystem(`Кручение колеса наградой: сбой — ${e.message}`, 'error');
    });
    await onTtsRedemption(event).catch((e) => {
      logSystem(`🗣 TTS наградой: сбой — ${e.message}`, 'error');
    });
    void r;
  }
  // 🎯 сборы: сабы/битсы/баллы основного канала по курсу (курсы 0 — из коробки — ничего не делают)
  try { goals.onTwitchEvent(type, event, channels.list()[0]?.id); } catch { /* сбор не роняет конвейер */ }
  processor.dispatch(type, event);
};

/**
 * Кручение рулетки наградой канала (settings.wheel.mode === 'reward').
 * Вращение всегда валидно — баллы не возвращаются; юзер с кулдауном просто видит подсказку.
 */
async function onWheelRedemption(event) {
  const cfg = settings.wheel ?? {};
  if (cfg.mode !== 'reward' || cfg.enabled === false) return;
  const wanted = String(cfg.rewardName ?? '').trim().toLowerCase();
  const evReward = String(event?.reward?.title ?? event?.reward_name ?? '').trim().toLowerCase();
  if (!wanted || evReward !== wanted) return;

  const login = String(event?.user_login ?? '').toLowerCase();
  const byName = String(event?.user_name ?? '') || login;
  const broadcasterId = String(event?.broadcaster_user_id ?? '');
  const sayToChat = async (text) => {
    if (!broadcasterId) return;
    try {
      await wheelSay(broadcasterId, `@${login}, ${text}`);
    } catch { /* чат недоступен — главное колесо */ }
  };

          const spin = commands.pickWheel();
  if (!spin) { await sayToChat('колесо не настроено — попроси стримера добавить варианты 🤷'); return; }

  // кулдаун на юзера (общий с командой)
  const cd = Math.max(0, Math.min(3600, Number(cfg.cooldown) || 0));
  const key = `${broadcasterId}:wheel:${event?.user_id}`;
  const last = commands._cool.get(key) || 0;
  if (cd && Date.now() - last < cd * 1000) {
    const left = Math.ceil((cd * 1000 - (Date.now() - last)) / 1000);
    await sayToChat(`колесо снова через ${left} сек ⏳`);
    return;
  }
  if (cd) commands._cool.set(key, Date.now());

  const who = byName;
  overlay.push({
    kind: 'wheel',
    channel: null,
    user: who,
    text: `${who}: ${spin.picked.label}`,
    label: spin.picked.label,
    index: spin.index,
    sectors: spin.sectors,
  });
  const text = commands.wheelResultText('reward', { user: who, login, label: spin.picked.label });
  if (!text) return;
  const send = () => wheelSay(broadcasterId, text).catch(() => { /* чат недоступен — главное колесо */ });
  // «после остановки колеса»: результат в чате не обгоняет анимацию на оверлее
  if (cfg.chat?.afterSpin) setTimeout(send, WHEEL_SPIN_MS);
  else await send();
}

/**
 * Сообщение рулетки в чат: от стримера (settings.wheel.chat.from = 'streamer', нужен «Вход как стример»
 * с правом user:write:chat и только на его канале) или от бота. Не вышло от стримера — пишет бот.
 */
async function wheelSay(broadcasterId, text) {
  const msg = String(text ?? '').slice(0, 480);
  if (!broadcasterId || !msg) return;
  if (settings.wheel?.chat?.from === 'streamer') {
    if (!broadcaster.tokens) broadcaster.load?.();
    const bcId = broadcaster.tokens?.userId;
    if (bcId && String(bcId) === String(broadcasterId)) {
      try {
        // от стримера: токен приложения пишет только от бота — «только свой канал» тут не действует
        await helixBc.sendMessage({ broadcasterId, senderId: bcId, text: msg });
        return;
      } catch (e) {
        logSystem(`🎡 Рулетка: не вышло написать от стримера (${e.message}) — пишу от бота. Если не хватает прав — сделай повторный «Вход как стример»`, 'warn');
      }
    }
  }
  if (!auth.tokens?.userId) return;
  await helix.sendMessage({ broadcasterId, senderId: auth.tokens.userId, text: msg, sourceOnly: isSourceOnly(settings, 'wheel') });
}

/**
 * 🗣 Озвучка Silero наградой канала (settings.ttsSilero.source = reward | both).
 * Не вышло озвучить (выключено, не подключено, текст пуст/отфильтрован, очередь полна) —
 * редемпция отменяется и Twitch возвращает баллы (нужен скоуп channel:manage:redemptions у стримера).
 */
async function onTtsRedemption(event) {
  const res = await ttsSilero.handleRedemption(event); // VTS P.O.G. — асинхронно
  if (!res.handled || res.ok) return;
  const login = String(event?.user_login ?? '').toLowerCase();
  const title = String(event?.reward?.title ?? '');
  const broadcasterId = String(event?.broadcaster_user_id ?? '');
  const rewardId = event?.reward?.id ?? event?.reward_id;
  const redemptionId = event?.id;
  const { cancelRedemption } = await import('./bot/songs.js');
  try {
    const c = await cancelRedemption({ broadcasterId, rewardId, redemptionId, helix: helixBc });
    logSystem(`🗣 TTS: награда «${title}» от @${login} не озвучена (${res.reason})${c?.ok ? ' — баллы возвращены' : ''}`, 'warn');
  } catch (e) {
    logSystem(`🗣 TTS: награда «${title}» от @${login} не озвучена (${res.reason}); вернуть баллы не вышло: ${e.message}`, 'warn');
  }
}

/**
 * Заказ музыки через награду канала.
 * Награда считается заказом музыки, если она совпала с настройкой
 * «заказ наградой» (settings.songs.requestMode === 'reward' || 'both', имя совпало)
 * ИЛИ в таблице наград канала ей назначено действие «song» (маппинги).
 * Заказ не прошёл (чс/лимиты/доступ) — редемпция отменяется, Twitch возвращает баллы.
 * Нужен токен стримера со скоупом channel:manage:redemptions (иначе вернётся 403 — просто запишем в лог).
 */
async function onSongRedemption(event) {
  const scfg = settings.songs ?? {};
  const evReward = String(event?.reward?.title ?? event?.reward_name ?? '').trim().toLowerCase();
  // match() у роутера наград уже проверяет enabled маппинга; действие хранится в нём
  const mappingAction = redemptions.match(evReward)?.action ?? null;
  const { parseVideoId, requestAllowed, cancelRedemption, songRewardSource } = await import('./bot/songs.js');
  const source = songRewardSource(scfg, evReward, mappingAction);
  if (!source) return;
  // лог-подсказка только когда способ «командой»: в 'reward'/'both' награда —
  // ожидаемый канал заказов, а маппинг просто дублирует имя
  if (source === 'mapping' && scfg.requestMode === 'command') {
    logSystem(`Награда «${evReward}» заказана музыкой по маппингу наград (способ заказов в музыке — командой)`, 'info');
  }

  const login = String(event?.user_login ?? '').toLowerCase();
  const byName = String(event?.user_name ?? '') || login;
  const broadcasterId = String(event?.broadcaster_user_id ?? '');
  const sayToChat = async (text) => {
    if (!broadcasterId || !auth.tokens?.userId) return;
    try {
      await helix.sendMessage({ broadcasterId, senderId: auth.tokens.userId, text: `@${login}, ${text}`.slice(0, 480), sourceOnly: isSourceOnly(settings, 'orders') });
    } catch { /* чат недоступен — молча; главное — очередь и возврат */ }
  };

  const videoId = parseVideoId(String(event?.user_input ?? ''));
  // возвраты баллов включаются/выключаются раздельно: «не подошёл» и «лимит юзера»
  const refundOnReject = scfg.refundOnReject !== false;
  const refundOnLimit = scfg.refundOnLimit !== false;
  if (!videoId) {
    await sayToChat('пришли ссылку YouTube в поле ввода награды 🎵');
    if (refundOnReject) await refund();
    return;
  }
  // доступ: у редемпции нет бейджей — проверяем личный список/фолловеров; остальное пускает баллы
  const gate = await requestAllowed(scfg, { level: 'everyone', login, userId: event?.user_id, broadcasterId, helix });
  if (!gate.ok) {
    await sayToChat('заказывать музыку пока нельзя — спроси у стримера');
    if (refundOnReject) await refund();
    return;
  }
  const left = songs.orderCooldownLeft(login);
  if (left > 0) {
    await sayToChat(`следующий заказ через ${left} сек ⏳`);
    if (refundOnReject) await refund();
    return;
  }
  const r = await songs.add({ videoId, by: login, byName });
  if (r.error) {
    if (!r.silent) await sayToChat(r.error);
    if (r.silent ? refundOnLimit : refundOnReject) await refund(); // лимит и «не подошёл» — разными тумблерами
    return;
  }
  const pos = r.position === 0 ? 'включаю сейчас! 🎵' : `в очереди на ${r.position}-м месте`;
  await sayToChat(`🎵 ${r.song.title} — ${pos}`.slice(0, 400));

  async function refund() {
    const rewardId = event?.reward?.id ?? event?.reward_id;
    const redemptionId = event?.id;
    if (!rewardId || !redemptionId) return;
    try {
      const res = await cancelRedemption({ broadcasterId, rewardId, redemptionId, helix: helixBc });
      if (res.ok) logSystem(`Награда «${evReward}» отменена — баллы возвращены @${login}`, 'info');
    } catch (e) {
      logSystem(`Возврат баллов не удался (@${login}): ${e.message} — нужен перевход стримера (скоуп channel:manage:redemptions)`, 'warn');
    }
  }
}

// Подписки токена бота: чат, уведомления, фоллоу, рейды, старт/конец стрима.
const socket = new EventSocket({
  helix,
  onEvent: onSubEvent,
  onLog: (message, level, err) => logs.system.push(err ? { level, message, err } : { level, message }),
});

// Подписки токена СТРИМЕРА (награды канала) — Twitch запрещает держать
// подписки разных пользователей на одном websocket-соединении, поэтому
// сокет стримера отдельный. Создаётся только при входе стримера
// (в startRuntime), когда есть что подписывать.
let broadcasterSocket = null;

function logSystem(message, level = 'info') {
  logs.system.push({ level, message });
  console.log(`[${level}] ${message}`);
}

async function startRuntime() {
  const cfg = loadConfig();
  auth.updateClient(cfg);
  appAuth.updateClient(cfg);
  if (!isConfigured(cfg)) {
    state.lastError = 'Не заполнены настройки (каналы и приложение Twitch)';
    return;
  }
  auth.load();
  if (!auth.tokens) {
    state.lastError = 'Бот не авторизован — войдите через панель';
    logSystem(state.lastError, 'warn');
    return;
  }
  broadcaster.updateClient(cfg);
  broadcaster.load(); // вход стримера — опциональный (нужен только для наград канала)
  try {
    await auth.validate();
    const botId = auth.tokens.userId;
    if (cfg.channels.includes(String(auth.tokens.login || '').toLowerCase())) {
      logSystem('В списке каналов значится аккаунт самого бота — добавь именно свой канал (и другие, где бот модератор)', 'warn');
    }
    const found = [];
    const missing = [];
    for (const login of cfg.channels) {
      const u = await helix.getUserByLogin(login);
      if (u) found.push({ id: u.id, login: u.login, displayName: u.display_name });
      else missing.push(login);
    }
    if (!found.length) throw new Error(`Каналы не найдены на Twitch: ${missing.join(', ')}`);
    if (missing.length) logSystem(`Не нашлись каналы: ${missing.join(', ')} — проверь написание`, 'warn');

    channels.set(found);
    state.channels = channels.list();
    const first = channels.list()[0];
    state.broadcasterId = first.id; // главный канал (по умолчанию для панели)
    state.broadcasterName = first.displayName;
    // 💬 7TV-смайлы для чат-виджета: карта на основной канал (первый из каналов бота)
    chatWidget.startSevenTv({ broadcasterId: first.id, log: (msg, lvl) => logSystem(msg, lvl) });
    chatWidget.startBttv({ broadcasterId: first.id });
    commands.setChannels(channels);
    processor.setChannels(channels);

    const desired = [];
    for (const c of channels.list()) {
      desired.push({ key: `чат @${c.login}`, type: 'channel.chat.message', version: '1', condition: { broadcaster_user_id: c.id, user_id: botId } });
      desired.push({ key: `уведомления @${c.login}`, type: 'channel.chat.notification', version: '1', condition: { broadcaster_user_id: c.id, user_id: botId } });
      // 💬 удаления в чате (модер удалил сообщение / бан-таймаут / /clear) — чтобы чат-виджеты
      // их тоже убирали. Те же права, что у channel.chat.message (user:read:chat бота).
      desired.push({ key: `удаления в чате @${c.login}`, type: 'channel.chat.message_delete', version: '1', condition: { broadcaster_user_id: c.id, user_id: botId } });
      desired.push({ key: `бан-очистка @${c.login}`, type: 'channel.chat.clear_user_messages', version: '1', condition: { broadcaster_user_id: c.id, user_id: botId } });
      desired.push({ key: `очистка чата @${c.login}`, type: 'channel.chat.clear', version: '1', condition: { broadcaster_user_id: c.id, user_id: botId } });
      desired.push({ key: `фоллоу @${c.login}`, type: 'channel.follow', version: '2', condition: { broadcaster_user_id: c.id, moderator_user_id: botId } });
      desired.push({ key: `рейды @${c.login}`, type: 'channel.raid', version: '1', condition: { to_broadcaster_user_id: c.id } });
      desired.push({ key: `старт стрима @${c.login}`, type: 'stream.online', version: '1', condition: { broadcaster_user_id: c.id } });
      desired.push({ key: `конец стрима @${c.login}`, type: 'stream.offline', version: '1', condition: { broadcaster_user_id: c.id } });
      // смена категории/титула/языка канала — хук модулей 'channel.update'
      // (EventSub v2, авторизация не нужна — публичная информация о канале)
      desired.push({ key: `обновление канала @${c.login}`, type: 'channel.update', version: '2', condition: { broadcaster_user_id: c.id } });
    }
    // награды канала (Channel Points): Twitch создаёт такую подписку только
    // токену ВЛАДЕЛЬЦА канала и запрещает подписки разных пользователей на
    // одном websocket-соединении — поэтому это ОТДЕЛЬНЫЙ сокет, все подписки
    // токеном «Входа как стример». Подписываем те каналы, которые принадлежат
    // залогиненному стримеру, только когда награды включены.
    const desiredBroadcaster = [];
    if (broadcaster.tokens?.userId && redemptions.cfg().enabled) {
      const bcId = String(broadcaster.tokens.userId);
      let rewardsMatched = 0;
      for (const c of channels.list()) {
        if (String(c.id) !== bcId) continue;
        rewardsMatched += 1;
        desiredBroadcaster.push({
          key: `награды @${c.login}`,
          type: 'channel.channel_points_custom_reward_redemption.add',
          version: '1',
          condition: { broadcaster_user_id: c.id, user_id: bcId },
        });
      }
      if (!rewardsMatched) {
        logSystem('Стример залогинен, но его канал не в списке каналов бота — подписка на награды не создана', 'warn');
      }
    }
    // 🧩 события, заказанные модулями (channel.moderate…): тоже токеном стримера, только на его канале
    const modEvents = modules.wantedTwitchEvents();
    if (modEvents.length) {
      const bcId = String(broadcaster.tokens?.userId ?? '');
      const own = bcId ? channels.list().find((c) => String(c.id) === bcId) : null;
      const have = new Set(broadcaster.tokens?.scopes ?? []);
      for (const t of modEvents) {
        const spec = MODULE_TWITCH_EVENTS[t];
        const missingScopes = spec.scopes.filter((sc) => !have.has(sc));
        if (!own) {
          logSystem(`🧩 Модулю нужно событие ${t}, но нет «Входа как стример» своего канала — подписка не создана`, 'warn');
        } else if (missingScopes.length) {
          logSystem(`🧩 Модулю нужно событие ${t} — сделай повторный «Вход как стример» (не хватает прав: ${missingScopes.length})`, 'warn');
        } else {
          desiredBroadcaster.push({
            key: `модули: ${t} @${own.login}`,
            type: t,
            version: spec.version,
            condition: { broadcaster_user_id: own.id, moderator_user_id: bcId },
          });
        }
      }
    }
    socket.setDesired(desired);
    await socket.stop();
    await broadcasterSocket?.stop();
    broadcasterSocket = desiredBroadcaster.length
      ? new EventSocket({
        helix: helixBc, // ВСЕ подписки этого сокета — токеном стримера
        onEvent: onSubEvent,
        onLog: (message, level, err) => logs.system.push(err ? { level, message: `[награды] ${message}`, err } : { level, message: `[награды] ${message}` }),
      })
      : null;
    if (broadcasterSocket) broadcasterSocket.setDesired(desiredBroadcaster);
    state.running = true;
    state.lastError = null;
    if (broadcasterSocket) await broadcasterSocket.start();
    await socket.start();
    timers.touchAll(); // после запуска таймеры стреляют только по полному интервалу
    logSystem(`Бот ${auth.tokens.login} подключается к каналам: ${channels.list().map((c) => c.login).join(', ')}`, 'info');

    // эфир: первичная сверка (тихая — бот мог подняться посреди стрима) + страховочный поллинг раз в минуту
    await live.sync({ quiet: true }).catch(() => {});
    live.start();

    // ⏱ рестарт бот пережил посреди эфира: broadcasterId уже известен, сверка прошла.
    // Если по persist-флагу (data/donatimer.json) таймер бежал и эфир жив — продолжаем
    // тик с сохранённого времени. Это честная подписка на результат синка: раньше
    // quiet-сверка ставила эфир молча, watcher не звался, и тик не поднимался вообще.
    if (donaTimer.restoreOnRestart(live.isLive(state.broadcasterId))) {
      logSystem('Эфир уже идёт, а бот перезапускался — таймер донатона продолжен с сохранённого времени', 'info');
    }

    // если бот стартовал прямо во время стрима — обновим автозакреп там, где закрепа нет
    if (settings.autoPin?.enabled) {
      for (const c of channels.list()) {
        try {
          const live = await helix.getStreamByLogin(c.login);
          if (!live) continue;
          const pinned = await helix.getPinned({ broadcasterId: c.id, moderatorId: auth.tokens.userId });
          if (!pinned?.message_id) {
            await processor.autoPin(c.id);
            logSystem(`Стрим #${c.login} уже идёт — автозакреп обновлён`, 'info');
          }
        } catch {}
      }
    }
  } catch (e) {
    state.running = false;
    state.lastError = e.message;
    logSystem(`Не удалось запустить: ${e.message}`, 'error');
    logSystem('Проверь интернет. Если Twitch блокируется провайдером — Настройки → Прокси. Кнопка „Запустить" попробует ещё раз.', 'warn');
  }
}

async function stopRuntime() {
  state.running = false;
  live.stop(); // свечка эфира гаснет вместе с рантаймом
  chatWidget.stopSevenTv(); // 7TV-обновления привязаны к рантайму
  await broadcasterSocket?.stop(); // сокет стримера гасим первым
  await socket.stop();
}

async function onConfigSaved(patch = {}) {
  const before = loadConfig();
  // пустые поля не затирают уже сохранённые значения
  for (const key of ['channel', 'clientId', 'clientSecret', 'port']) {
    if (patch[key] === '' || patch[key] === undefined || patch[key] === null) delete patch[key];
  }
  // пустой список каналов не должен обнулять настройку (панель не даст, но и сервер застрахуемся)
  if (Array.isArray(patch.channels) && patch.channels.length === 0) delete patch.channels;
  const next = saveConfig(patch);
  const clientIdChanged = Boolean(patch.clientId) && patch.clientId !== before.clientId;
  if (clientIdChanged) {
    auth.logout();
    broadcaster.logout(); // токены обоих входов привязаны к приложению
    logSystem('Client ID изменился — старые токены сброшены, нужен новый вход', 'warn');
  }
  logSystem(`Настройки сохранены (каналы: ${next.channels.join(', ') || '—'})`, 'info');
  await stopRuntime();
  await startRuntime();
  // смена порта требует перезапуска
  if (patch.port !== undefined && Number(patch.port) !== before.port) {
    logSystem('Порт панели изменился — перезапусти бота (Ctrl+C → npm start), чтобы он применился', 'warn');
  }
}

// ---------------- API уровня приложения ----------------

// кэш конфига для /api/state (панель спрашивает раз в 2с): полный readFileSync+parse
// только при смене mtime файла — правки через панель пишут файл, mtime меняется (№10)
const _configCache = { mtime: null, value: null };
function loadConfigCached() {
  let mtime = null;
  try { mtime = fs.statSync(CONFIG_FILE).mtimeMs; } catch { mtime = null; }
  if (mtime === null) return loadConfig(); // файла нет — читаем как раньше
  if (mtime !== _configCache.mtime || !_configCache.value) {
    _configCache.mtime = mtime;
    _configCache.value = loadConfig();
  }
  return _configCache.value;
}

const app = {
  port,
  version: VERSION,
  auth,
  broadcaster,
  helix,
  commands,
  processor,
  modules,
  quotes,
  redemptions,
  obs,
  songs,
  donaTimer,
  donateAlerts,
  goals, // 🎯 сборы: /api/goals (панель), /api/goal/widget (страница /goal), экшены goal-*
  vod,
  updates, // 📣 проверка обновлений (state-срез + ручной чек экшеном updatecheck)
  chatWidget,
  socket,
  mcp,   // 🤖 MCP-реестр инструментов (POST /mcp)
  agent, // 🤖 ИИ-агент чата
  moduleWriter, // 🧬 генератор модулей (экшен modulewritertest)
  ttsSilero, // 🗣 озвучка чата через Silero (эндпоинты /api/tts/*, аудио /tts/audio/<id>)
  get broadcasterSocket() { return broadcasterSocket; }, // сокет наград (создаётся при входе стримера)
  logs,
  settings,
  state,
  isConfigured: () => isConfigured(loadConfig()),
  startRuntime,
  stopRuntime,
  onConfigSaved,
  logSystem,

  apiState() {
    const cfg = loadConfigCached();
    return {
      version: VERSION,
      startedAt: state.startedAt,
      port: effectivePort(cfg),
      now: Date.now(),
      configured: isConfigured(cfg),
      channelsConfigured: cfg.channels.length > 0,
      config: {
        channels: cfg.channels,
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret ? 'сохранён' : '',
      },
      auth: {
        status: auth.status,
        login: auth.tokens?.login ?? null,
        userId: auth.tokens?.userId ?? null,
        expiresAt: auth.tokens?.expiresAt ?? null,
        scopes: auth.tokens?.scopes ?? [],
        scopesRequired: SCOPES,
      },
      broadcaster: {
        status: broadcaster.status,
        login: broadcaster.tokens?.login ?? null,
        userId: broadcaster.tokens?.userId ?? null,
        expiresAt: broadcaster.tokens?.expiresAt ?? null,
        scopes: broadcaster.tokens?.scopes ?? [],
        scopesRequired: broadcaster.requiredScopes(),
      },
      runtime: {
        running: state.running,
        lastError: state.lastError,
        broadcasterId: state.broadcasterId,
        broadcasterName: state.broadcasterName,
        channels: state.channels.map((c) => c.login),
        eventsub: { ...socket.status(), broadcaster: broadcasterSocket?.status() ?? null },
      },
      // автоопределение эфира: { [канал]: { live, startedAt, durationMs, title, game } }
      live: live.snapshot(),
      donaTimer: donaTimer.state(),
      // 🤖 ИИ-агент чата: лёгкий срез для панели. mcpToken сюда НЕ входит —
      // секрет только через GET /api/settings (локальная панель, этап 2 покажет).
      agent: { ...agent.state(), moduleWriter: moduleWriter.state() }, // 🧬 срез генератора: {enabled:false} из коробки
      // 💾 VOD-модуль: тумблер, подключение YouTube, журнал (хвост 10), следующая проверка, бинарники
      vod: vod.state(),
      // 📣 обновления бота: тумблер автопроверки, текущая/последняя версия, есть ли новая
      updates: updates.state(),
      counters: state.counters,
      // внутренние баллы бота (points-система), НЕ Twitch Channel Points — тех API не отдаёт
      botPoints: botPointsBalance(auth.tokens?.login),
    };
  },

  /**
   * 🤖 Хвост журнала агента для панели (GET /api/agent/journal — по кнопке
   * «Обновить журнал»/открытию вкладки, НЕ в poll). Каждой записи приписываем
   * seq — позицию с конца кольца (0 = новейшая); undoAt по ней делает адресный
   * откат, {at, tool} рядом — отпечаток для защиты от сдвига журнала.
   */
  agentJournalTail(limit = 50) {
    const all = agentJournal.entries(); // копии; кольцо ≤300 — полный список дешёвый
    const n = Math.max(1, Math.min(50, Math.round(Number(limit) || 50))); // кап чтения панели — 50 (тяжёлых записей стало больше: срезки кода, №7)
    const tail = all.slice(-n);
    return tail.map((e, i) => ({ ...e, seq: tail.length - 1 - i }));
  },

  /** Баллы канала Twitch (Channel Points!), накопленные ботом на главном канале.
   *  Это НЕ внутренние botPoints — те живут отдельно в /api/state.
   *  Дорога одна — внутренний GraphQL Твича (публичного Helix-эндпоинта нет),
   *  он может отказать стороннему токену: тогда честно возвращаем { error }. */
  async botPoints() {
    const ch = channels.list()[0];
    if (!ch) return { error: 'Каналы не настроены' };
    if (!auth.tokens?.accessToken) return { error: 'Бот не авторизован — войдите через панель' };
    const cfg = loadConfig();
    const r = await fetchChannelPointsBalance({
      clientId: cfg.clientId,
      accessToken: auth.tokens.accessToken,
      channelLogin: ch.login,
    });
    if (r.error) return { error: r.error };
    return { balance: r.balance, channel: ch.login };
  },

  saveSettings(patch = {}) {
    const warnings = []; // что не применилось — панель покажет тостом (ответ PUT /api/settings)
    // ⌨ общий префикс команд: валидация и проверка конфликтов триггеров — в мердж-слое
    if (patch.commands && typeof patch.commands === 'object') {
      mergeCommandsSettings(settings.commands ??= { defaultPrefix: '!' }, patch.commands, { custom: commands.list() }, warnings);
    }
    // встроенные команды: вкл/выкл (панель шлёт полный список выключенных имён)
    if (patch.builtins && typeof patch.builtins === 'object') {
      const known = new Set(Object.keys(commands.builtins));
      settings.builtins ??= { disabled: [] };
      settings.builtins.disabled ??= [];
      settings.builtins.access ??= {};
      if (Array.isArray(patch.builtins.disabled)) {
        settings.builtins.disabled = patch.builtins.disabled
          .map((n) => String(n || '').toLowerCase().replace(/^!/, ''))
          .filter((n) => known.has(n));
        // новые встроенные (выключены по умолчанию): включена = её нет в присланном списке выключенных
        settings.builtins.enabled = [...DEFAULT_OFF_BUILTINS].filter((n) => known.has(n) && !settings.builtins.disabled.includes(n));
      }
      // доступ встроенных: { [имя]: { level?, allow: [роли] } } — мержим по одной команде
      if (patch.builtins.access && typeof patch.builtins.access === 'object') {
        for (const [rawName, cfg] of Object.entries(patch.builtins.access)) {
          const key = String(rawName).toLowerCase().replace(/^!/, '');
          if (!known.has(key) || !cfg || typeof cfg !== 'object') continue;
          const next = { ...(settings.builtins.access[key] ?? {}) };
          if (cfg.level !== undefined) {
            if (isAccessRole(cfg.level)) next.level = cfg.level; // уровни + «фоловеры»
            else if (cfg.level === null || cfg.level === '') delete next.level;
          }
          if (Array.isArray(cfg.allow)) {
            next.allow = [...new Set(cfg.allow
              .map((r) => String(r).toLowerCase())
              .filter((r) => isAccessRole(r) && r !== 'broadcaster'))]; // стример может всегда — в список не пишем
          }
          settings.builtins.access[key] = next;
        }
      }
    }
    // события
    if (patch.events && typeof patch.events === 'object') {
      for (const [kind, cfg] of Object.entries(patch.events)) {
        if (!settings.events[kind]) continue;
        if (cfg.enabled !== undefined) settings.events[kind].enabled = Boolean(cfg.enabled);
        if (cfg.mode !== undefined) settings.events[kind].mode = ['chat', 'announce'].includes(cfg.mode) ? cfg.mode : 'chat';
        if (cfg.color !== undefined) settings.events[kind].color = ['primary', 'blue', 'green', 'orange', 'purple'].includes(cfg.color) ? cfg.color : 'purple';
        if (cfg.pin !== undefined) settings.events[kind].pin = Boolean(cfg.pin);
        if (cfg.template !== undefined) settings.events[kind].template = String(cfg.template).slice(0, 400);
      }
    }
    if (patch.so?.template !== undefined) settings.so.template = String(patch.so.template).slice(0, 400);
    if (patch.announceColor !== undefined && ['primary', 'blue', 'green', 'orange', 'purple'].includes(patch.announceColor)) {
      settings.announceColor = patch.announceColor;
    }
    // автозакреп
    if (patch.autoPin && typeof patch.autoPin === 'object') {
      const a = patch.autoPin;
      const cur = settings.autoPin;
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      if (a.mode !== undefined) cur.mode = ['stream', '20'].includes(a.mode) ? a.mode : 'stream';
      if (a.template !== undefined) cur.template = String(a.template).slice(0, 400);
    }
    // автошатауты
    if (patch.autoShoutouts && typeof patch.autoShoutouts === 'object') {
      const a = patch.autoShoutouts;
      const cur = settings.autoShoutouts;
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      if (a.cooldownMinutes !== undefined) cur.cooldownMinutes = Math.max(1, Math.min(1440, Number(a.cooldownMinutes) || 240));
      if (a.countSharedChat !== undefined) cur.countSharedChat = Boolean(a.countSharedChat);
      if (a.onRaid !== undefined) cur.onRaid = a.onRaid === true;
      if (a.raidMinViewers !== undefined) cur.raidMinViewers = Math.max(0, Math.min(100000, Math.floor(Number(a.raidMinViewers)) || 0));
      if (a.raidTemplate !== undefined) cur.raidTemplate = String(a.raidTemplate).slice(0, 400);
      if (a.defaultTemplate !== undefined) cur.defaultTemplate = String(a.defaultTemplate).slice(0, 400);
      if (Array.isArray(a.users)) cur.users = normalizeAutoShoutoutUsers(a.users); // потолок снят: анти-дурак кап 500
    }
    // таймеры (периодические сообщения)
    if (patch.quoteDrops && typeof patch.quoteDrops === 'object') {
      mergeQuoteDrops(settings.quoteDrops ??= {}, patch.quoteDrops);
    }
    if (patch.timers && typeof patch.timers === 'object') {
      const a = patch.timers;
      const cur = settings.timers;
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      if (a.onlyWhenLive !== undefined) cur.onlyWhenLive = Boolean(a.onlyWhenLive);
      if (Array.isArray(a.items)) {
        cur.items = a.items
          .slice(0, 30)
          .map((t, i) => normalizeTimer(t, i)) // сообщения/цепочка/анонс — белые списки в timers.js
          .filter((t) => t.text);
      }
    }
    // алерты оверлея (для OBS)
    if (patch.alerts && typeof patch.alerts === 'object') {
      const a = patch.alerts;
      const cur = settings.alerts;
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      for (const kind of ['follow', 'sub', 'resub', 'subgift', 'raid']) {
        const k = a[kind];
        if (!k || typeof k !== 'object' || !cur[kind]) continue;
        if (k.enabled !== undefined) cur[kind].enabled = Boolean(k.enabled);
        if (k.template !== undefined) cur[kind].template = String(k.template).slice(0, 200);
        if (k.sound !== undefined) cur[kind].sound = String(k.sound).replace(/[\\/]/g, '').slice(0, 120);
        if (k.media !== undefined) cur[kind].media = String(k.media).replace(/[\\/]/g, '').slice(0, 120);
        if (k.soundVolume !== undefined) cur[kind].soundVolume = Math.max(0, Math.min(100, Math.round(Number(k.soundVolume) || 0)));
        if (k.duration !== undefined) cur[kind].duration = Math.max(2, Math.min(20, Number(k.duration) || 5));
      }
      // TTS-озвучка оверлея: merge с текущим + нормализация с клампами
      if (a.tts !== undefined) {
        cur.tts = mergeTts(cur.tts, a.tts);
      }
      // список последних событий в углу оверлея (Event List)
      if (a.eventList !== undefined) {
        cur.eventList = mergeEventList(cur.eventList, a.eventList);
      }
    }
    // раскладка оверлей-виджета автошатаута (аватар/текст/свой декор)
    if (patch.shoutoutOverlay !== undefined && patch.shoutoutOverlay !== null && typeof patch.shoutoutOverlay === 'object') {
      const cur = settings.shoutoutOverlay ??= { v: 1, objects: [] };
      const a = patch.shoutoutOverlay;
      if (a.enabled !== undefined) {
        cur.enabled = Boolean(a.enabled);
        // мгновенное применение на /overlay: виджет шатаута слушает socfg-пуш тумблера
        try { overlay.push({ kind: 'socfg', enabled: cur.enabled !== false }); } catch {}
      }
      if (a.duration !== undefined) cur.duration = Math.max(2, Math.min(60, Math.round(Number(a.duration) || 10)));
      if (Array.isArray(a.objects)) {
        const num = (v, min, max, dflt) => {
          const n = Number(v);
          return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : dflt;
        };
        cur.objects = a.objects
          .filter((o) => o && ['avatar', 'banner', 'text', 'backdrop', 'image'].includes(o.type))
          .slice(0, 20)
          .map((o) => {
            const base = {
              id: String(o.id || '').slice(0, 40),
              type: o.type,
              x: num(o.x, -500, 2500, 0),
              y: num(o.y, -500, 2500, 0),
              w: num(o.w, 20, 2500, 300),
              h: num(o.h, 20, 2500, 300),
              opacity: num(o.opacity, 0, 100, 100),
              z: num(o.z, 0, 30, 1),
              image: String(o.image || '').replace(/[\\/]/g, '').slice(0, 120),
              color: String(o.color || '').slice(0, 20),
              borderColor: String(o.borderColor || '').slice(0, 20),
              borderWidth: num(o.borderWidth, 0, 12, 0),
              radius: num(o.radius, 0, 120, 0),
              fontSize: num(o.fontSize, 10, 60, 22),
              fontFamily: String(o.fontFamily || '').slice(0, 80),
            };
            if (o.type === 'avatar') base.h = base.w; // аватар — квадратный
            return base;
          });
      }
    }
    // «Слово дня»: слово выбирается само (частоты в чате), раскладка — объектами.
    // Валидация — в merge-слое, здесь только сайд-эффект (пуш в оверлей)
    // 🔗 общий чат: галочки «только на своём канале» по источникам
    if (patch.sharedChat && typeof patch.sharedChat === 'object') mergeSharedChat(settings.sharedChat ??= {}, patch.sharedChat);
    if (patch.wordOfDay !== undefined && patch.wordOfDay !== null && typeof patch.wordOfDay === 'object') {
      mergeWordOfDay(settings.wordOfDay ??= {}, patch.wordOfDay);
      try { overlay.push({ kind: 'wordofday', ...processor.wodState(), objects: settings.wordOfDay.objects ?? [] }); } catch {}
    }
    // ⏱ таймер донатона: настройки + токены источников (мульти)
    if (patch.donaTimer !== undefined && patch.donaTimer !== null && typeof patch.donaTimer === 'object') {
      // ⏱ страховка времени, слой 1: прежняя валидная версия секции — в
      // data/donatimer.backup.json (одна копия; пишем только при реальном
      // изменении — одинаковые сейвы не плодят копий). Снимок берём ДО мержа:
      // если новый сейв мусорный (кламп), в бэкап уедет именно прежнее
      // осмысленное время, к которому можно вернуться кнопкой «↩ Вернуть».
      const dtBackupBefore = structuredClone(settings.donaTimer ?? {});
      mergeDonaTimer(settings.donaTimer ??= {}, patch.donaTimer);
      const dtBackupSlice = donaTimerBackupSlice(dtBackupBefore, settings.donaTimer);
      // страховка не имеет права уронить само сохранение: диск полон/права —
      // настройки всё равно сохраняются, просто без копии на этот раз
      try {
        if (dtBackupSlice) saveJson(DONATIMER_BACKUP_FILE, { savedAt: new Date().toISOString(), section: dtBackupSlice });
      } catch { logSystem('Бэкап прежнего времени таймера не записался (диск/права) — сохранение продолжено', 'warn'); }
      try { donaTimer.push(true); } catch {}
      const cur = settings.donaTimer;
      if (cur.enabled && !donaTimer._tick) donaTimer.start();
      if (!cur.enabled) donaTimer.stop();
    }
    if (patch.donations !== undefined && patch.donations !== null && typeof patch.donations === 'object') {
      mergeDonations(settings.donations ??= {}, patch.donations);
      if (Object.values(settings.donations).some((x) => x?.enabled && (x?.token || x?.accessToken))) donaTimer.startPolling();
    }
    // 💰 алерты донатов: список алертов + заготовки. Система активируется сама
    // созданием первого алерта — до этого поведение прежнее, никаких флагов
    if (patch.donateAlerts && typeof patch.donateAlerts === 'object') {
      mergeDonateAlerts(settings.donateAlerts ??= { alerts: [], presets: [] }, patch.donateAlerts);
    }
    // 🎯 сборы: тумблер/чат/дизайн виджета — валидация в merge-слое, здесь сайд-эффект:
    // пуш kind 'goal' — страница /goal применяет новый дизайн (или гаснет) сразу
    if (patch.donationGoals !== undefined && patch.donationGoals !== null && typeof patch.donationGoals === 'object') {
      mergeDonationGoals(settings.donationGoals ??= { enabled: false }, patch.donationGoals);
      goals.push();
    }
    // 💬 чат-виджет: настройки (Оверлеи → Чат-виджет; страница /chat)
    if (patch.chatWidget !== undefined && patch.chatWidget !== null && typeof patch.chatWidget === 'object') {
      const a = patch.chatWidget;
      const cur = settings.chatWidget ??= {};
      cur.themes ??= {}; // библиотека именованных тем (дефолт {}; активная тема — отдельно, cur.theme)
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      if (a.limit !== undefined) cur.limit = Math.max(1, Math.min(50, Math.round(Number(a.limit) || 15)));
      if (a.hideAfter !== undefined) cur.hideAfter = Math.max(3, Math.min(3600, Math.round(Number(a.hideAfter) || 999)));
      if (a.hideCommands !== undefined) cur.hideCommands = Boolean(a.hideCommands);
      if (a.ignoredUsers !== undefined) cur.ignoredUsers = String(a.ignoredUsers).slice(0, 500);
      if (a.roleColors !== undefined) cur.roleColors = Boolean(a.roleColors);
      if (a.showPronouns !== undefined) cur.showPronouns = Boolean(a.showPronouns);
      if (a.showReplies !== undefined) cur.showReplies = Boolean(a.showReplies);
      if (a.notices !== undefined && a.notices !== null && typeof a.notices === 'object') cur.notices = normalizeNotices(a.notices, cur.notices);
      if (a.bttv !== undefined && Boolean(a.bttv) !== (cur.bttv === true)) { cur.bttv = Boolean(a.bttv); try { chatWidget.startBttv(); } catch {} }
      // 💬 свои чат-виджеты: тумблер ленты /chatw/feed и выбор для рамки 💬 общего оверлея
      if (a.customEnabled !== undefined) { cur.customEnabled = Boolean(a.customEnabled); try { chatWidgetFeed.status(); } catch {} }
      if (a.overlayCustom !== undefined) cur.overlayCustom = isChatWidgetName(a.overlayCustom) ? a.overlayCustom : '';
      if (a.theme !== undefined && a.theme !== null && typeof a.theme === 'object') {
        cur.theme = normalizeTheme(a.theme); // санитизация: см. docs/CHAT-THEME-SPEC.md
      }
      mergeChatWidgetThemes(cur, a, warnings); // библиотека тем: каждая через normalizeTheme, мусор — в warnings
      try { chatWidget.pushCfg(); } catch {} // страница /chat применяет сразу
    }
    // колесо: режим запуска + варианты + раскладка рулетки-оверлея
    if (patch.wheel !== undefined && patch.wheel !== null && typeof patch.wheel === 'object') {
      const a = patch.wheel;
      const cur = settings.wheel ??= {};
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      if (a.mode !== undefined) cur.mode = ['reward', 'command', 'off'].includes(a.mode) ? a.mode : 'reward';
      if (a.rewardName !== undefined) cur.rewardName = String(a.rewardName).trim().slice(0, 100);
      if (a.cooldown !== undefined) cur.cooldown = Math.max(0, Math.min(3600, Math.round(Number(a.cooldown) || 0)));
      if (a.chat !== undefined && a.chat !== null && typeof a.chat === 'object') {
        const c = a.chat;
        const curC = cur.chat ??= {};
        if (c.enabled !== undefined) curC.enabled = Boolean(c.enabled);
        if (c.from !== undefined) curC.from = c.from === 'streamer' ? 'streamer' : 'bot';
        if (c.template !== undefined) curC.template = String(c.template ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300);
        if (c.afterSpin !== undefined) curC.afterSpin = Boolean(c.afterSpin);
      }
      if (Array.isArray(a.items)) {
        cur.items = a.items
          .map((x) => ({
            label: String(x?.label || '').trim().slice(0, 60),
            weight: Math.max(0, Math.min(100000, Math.round(Number(x?.weight) || 0))),
            color: String(x?.color || '').slice(0, 20),
          }))
          .filter((x) => x.label && x.weight > 0)
          .slice(0, 12);
      }
      if (a.overlay !== undefined && a.overlay !== null && typeof a.overlay === 'object') {
        const o = a.overlay;
        const curO = cur.overlay ??= {};
        if (o.x !== undefined) curO.x = Math.max(0, Math.min(1920, Math.round(Number(o.x) || 760)));
        if (o.y !== undefined) curO.y = Math.max(0, Math.min(1080, Math.round(Number(o.y) || 340)));
        if (o.size !== undefined) curO.size = Math.max(100, Math.min(800, Math.round(Number(o.size) || 400)));
        if (o.arrowAngle !== undefined) curO.arrowAngle = Math.max(0, Math.min(359, Math.round(Number(o.arrowAngle) % 360)));
        if (o.arrowRotate !== undefined) curO.arrowRotate = Math.max(-180, Math.min(180, Math.round(Number(o.arrowRotate) || 0)));
        // позиция текста победителя (смещение от центра колеса, px сцены; null = под колесом)
        if (o.textDX !== undefined) curO.textDX = o.textDX === null ? null : Math.max(-2000, Math.min(2000, Math.round(Number(o.textDX) || 0)));
        if (o.textDY !== undefined) curO.textDY = o.textDY === null ? null : Math.max(-2000, Math.min(2000, Math.round(Number(o.textDY) || 0)));
        // окно текста победителя: своя ширина (перенос строк) и свой размер шрифта (0 = авто)
        if (o.textW !== undefined) curO.textW = Math.max(60, Math.min(2500, Math.round(Number(o.textW) || 500)));
        if (o.textFontSize !== undefined) curO.textFontSize = Math.max(0, Math.min(200, Math.round(Number(o.textFontSize) || 0)));
        if (o.textFontFamily !== undefined) curO.textFontFamily = String(o.textFontFamily).slice(0, 80);
        if (o.textColor !== undefined) curO.textColor = String(o.textColor).slice(0, 20);
        if (o.textOpacity !== undefined) curO.textOpacity = Math.max(0, Math.min(100, Math.round(Number(o.textOpacity) ?? 100)));
        // картинки-декор рулетки (как у плеера музыки): слой ≥6 — над колесом, ≤4 — под
        if (Array.isArray(o.images)) {
          const num = (v, mn, mx, d) => {
            const n = Number(v);
            return Number.isFinite(n) ? Math.max(mn, Math.min(mx, Math.round(n))) : d;
          };
          curO.images = o.images
            .filter((t) => t && t.type === 'image')
            .slice(0, 20)
            .map((t, i) => ({
              id: String(t.id || `image-${i}`).slice(0, 40),
              type: 'image',
              x: num(t.x, -500, 2500, 660), y: num(t.y, -500, 2500, 120),
              w: num(t.w, 20, 2500, 400), h: num(t.h, 20, 2500, 267),
              opacity: num(t.opacity, 0, 100, 100), z: num(t.z, 0, 30, 7),
              image: String(t.image || '').replace(/[\\/]/g, '').slice(0, 120),
              radius: num(t.radius, 0, 120, 0),
              borderColor: String(t.borderColor || '').slice(0, 20),
              borderWidth: num(t.borderWidth, 0, 12, 0),
            }));
        }
        if (o.duration !== undefined) curO.duration = Math.max(3, Math.min(30, Math.round(Number(o.duration) || 8)));
        if (o.spinSound !== undefined) curO.spinSound = String(o.spinSound).replace(/[\\/]/g, '').slice(0, 120);
        if (o.winnerTemplate !== undefined) curO.winnerTemplate = String(o.winnerTemplate).slice(0, 200);
      }
      // колесо см. выше — push настроек не нужен, панель читает из /api/settings
    }
    // 🗂 раскладка общего оверлея (канва + позиции 8 виджетов). Секция НЕ
    // дефолтится в loadSettings: она рождается первым «💾 Сохранить раскладку»
    // в редакторе — до этого страница /overlay живёт старой вёрсткой. Дефолт
    // коробки рулетки в мерже считается от её живых wheel.overlay-настроек.
    if (patch.overlayLayout !== undefined && patch.overlayLayout !== null && typeof patch.overlayLayout === 'object') {
      mergeOverlayLayout(settings.overlayLayout ??= {}, patch.overlayLayout, { wheel: settings.wheel?.overlay });
      // страница /overlay подхватывает раскладку сразу: достаточно пинга —
      // loadCfg перечитает /api/settings и применит applyOverlayLayout
      try { overlay.push({ kind: 'ovlayout' }); } catch {}
    }
    // 🗂 именованные раскладки («сохранить как…»): список целиком; на оверлей не влияет
    if (Array.isArray(patch.overlayLayoutPresets)) {
      warnings.push(...mergeOverlayPresets(settings, patch.overlayLayoutPresets, { wheel: settings.wheel?.overlay }));
    }
    // награды канала (редемпции): таблица мэппингов + кулдаун
    if (patch.redemptions && typeof patch.redemptions === 'object') {
      const a = patch.redemptions;
      const cur = settings.redemptions;
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      if (a.cooldown !== undefined) cur.cooldown = Math.max(0, Math.min(3600, Number(a.cooldown) || 30));
      if (Array.isArray(a.mappings)) {
        const seen = new Set();
        cur.mappings = a.mappings
          .slice(0, 50)
          .map((m) => ({
            rewardName: String(m?.rewardName ?? '').trim().slice(0, 100),
            action: ['song', 'meme', 'wheel', 'say', 'command'].includes(m?.action) ? m.action : 'song',
            enabled: m?.enabled !== false,
          }))
          .filter((m) => {
            const key = m.rewardName.toLowerCase();
            if (!key) return false;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
      }
    }
    // OBS (obs-websocket 5)
    if (patch.obs && typeof patch.obs === 'object') {
      const a = patch.obs;
      const cur = settings.obs;
      if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
      if (a.host !== undefined) cur.host = String(a.host).trim().slice(0, 100) || '127.0.0.1';
      if (a.port !== undefined) cur.port = Math.max(1, Math.min(65535, Math.round(Number(a.port) || 4455)));
      if (a.password !== undefined) cur.password = String(a.password ?? '').slice(0, 200);
      obs.reconfigure(); // вкл/выкл/смена адреса применяется сразу, без перезапуска
    }
    // музыка: заказы (бесплатные — награды канала разберём отдельной фазой).
    // Патч-мердж по полям: тощий {volume} от плеера/слайдера не трогает остальное
    if (patch.songs && typeof patch.songs === 'object') {
      mergeSongs(settings.songs, patch.songs,
        { builtins: commands.builtins, customNames: commands.list().map((c) => c.name), defaultPrefix: commands.px }, warnings);
      // громкость/шаблон применяем к плееру в OBS сразу — SSE-событие доедет до /music
      try { songs?._emit?.('update'); } catch {}
    }
    // прокси (для запросов к YouTube и подобным)
    if (patch.proxy && typeof patch.proxy === 'object') {
      const a = patch.proxy;
      mergeProxy(settings.proxy, a);
      // настройки подключения поменялись — (пере)поднять локальное ядро сразу
      if (a.enabled !== undefined || a.type !== undefined || a.core !== undefined) {
        syncProxyCore().catch(() => {});
      }
    }
    // 💾 автосохранение VOD: подвкладка «💾 Сохранение VOD» (вкл. тумблер сам запускает первый прогон)
    if (patch.vod && typeof patch.vod === 'object') {
      mergeVod(settings.vod ??= {}, patch.vod);
      vod.apply(); // таймеры по тумблеру; включение триггерит первую проверку сразу
    }
    // 📣 обновления: тумблер «проверять раз в сутки»; ручная кнопка чека тумблером не рулится
    if (patch.updates !== undefined && patch.updates !== null && typeof patch.updates === 'object') {
      mergeUpdates(settings.updates ??= { enabled: false }, patch.updates);
      updates.apply(); // взводит/гасит автопериод сразу, без перезапуска бота
    }
    // 🤖 ИИ-агент чата (этап 1: серверное ядро; UI — следующий этап). Счётчики и
    // mcpToken из патча НЕ читаются — их пишет только сам бот (см. mergeAgent).
    if (patch.agent !== undefined && patch.agent !== null && typeof patch.agent === 'object') {
      mergeAgent(settings.agent ??= {}, patch.agent);
      // 🧬 генератор модулей — подсекция агента с собственным merge-слоем:
      // патч карточки генератора не имеет права тронуть соседние поля агента
      const mw = patch.agent.moduleWriter;
      if (mw !== undefined && mw !== null && typeof mw === 'object') {
        settings.agent.moduleWriter ??= { enabled: false, provider: '', model: '', apiKey: '', baseUrl: '', triggerWord: 'модуль', users: { streamer: true, mods: false, vips: false, all: false, list: [] }, maxTokens: 4096, maxModuleKb: 32 };
        mergeModuleWriter(settings.agent.moduleWriter, mw, warnings);
      }
    }
    // 🗣 озвучка Silero: только поведение (секреты Telegram — в data/tts-silero.json, не здесь)
    if (patch.ttsSilero !== undefined && patch.ttsSilero !== null && typeof patch.ttsSilero === 'object') {
      mergeTtsSilero(settings.ttsSilero ??= {}, patch.ttsSilero, warnings);
      ttsSilero.apply(); // тумблер: подключиться сохранённой сессией / отключиться сразу
    }
    saveJson(SETTINGS_FILE, settings);
    if (warnings.length) logSystem(`Часть настроек не принята: ${warnings.join('; ')}`, 'warn');
    return { warnings }; // PUT /api/settings отдаёт их панели — юзер видит отказ, а не «тихий сброс»
  },

  /** ⏱ страховка времени, слой 2: «ой, сохранилось не то» — вернуть прежнее
   *  время/цену/надписи таймера из data/donatimer.backup.json. Мержим ТОЛЬКО
   *  поля baseMinutes/baseSeconds/pricePerHour/pricePerMinute/label/footer/accent
   *  (donaTimerRestorePicks): раскладка
   *  (objects), тумблер (enabled) и остальные секции settings.json не трогаем.
   *  Бэкап-файл restore НЕ переписывает (повторное нажатие идемпотентно), сам
   *  путь идёт мимо saveSettings — слой 1 не срабатывает на восстановлении.
   *  Нет файла/нет полей → честная ошибка { error } (панель покажет тостом). */
  restoreDonaTimerBackup() {
    const raw = loadJson(DONATIMER_BACKUP_FILE, null);
    const sec = raw?.section;
    if (!sec || typeof sec !== 'object') {
      const e = new Error('Нечего восстанавливать: резервная копия ещё не создана (появится после первого изменения таймера)');
      e.status = 404;
      throw e;
    }
    const picks = donaTimerRestorePicks(sec);
    if (!Object.keys(picks).length) {
      const e = new Error('Нечего восстанавливать: в резервной копии нет полей таймера');
      e.status = 404;
      throw e;
    }
    const cur = settings.donaTimer ??= {};
    mergeDonaTimer(cur, picks); // клампы те же, что у обычного сохранения — бэкап не обходит стены
    saveJson(SETTINGS_FILE, settings);
    try { donaTimer.push(true); } catch {} // толчок в оверлей сразу, не дожидаясь тика
    logSystem(`⏱ таймер донатона: восстановлено из бэкапа (${raw.savedAt ?? 'без отметки времени'})`);
    return {
      backupAt: raw.savedAt ?? null,
      restored: donaTimerRestorePicks(cur), // что реально легло после клампов
    };
  },

  /** Выход стримера: сброс токена + пересборка подписок (награды канала отпадают). */
  async broadcasterLogout() {
    broadcaster.stopAutoRefresh();
    broadcaster.logout();
    logSystem('Токен стримера сброшен — подписка на награды канала снята', 'warn');
    await stopRuntime();
    await startRuntime();
  },

  async runAction(action, body) {
    const requireRuntime = () => {
      if (!state.running || !auth.tokens?.userId || !channels.list().length) {
        const e = new Error('Бот ещё не подключён — авторизуйся и проверь настройки');
        e.status = 409;
        throw e;
      }
    };
    // канал для действия: выбранный в панели или первый из списка
    const resolveChannel = () => {
      const login = String(body.channel || channels.list()[0].login).toLowerCase();
      const ch = channels.byLogin(login);
      if (!ch) throw new Error(`Канал "${login}" не найден в списке каналов бота`);
      return ch;
    };
    const sessionOf = (ch) => ({
      broadcasterId: ch.id,
      channel: ch.login,
      login: auth.tokens.login,
      displayName: 'Панель',
    });
    switch (action) {
      case 'say': {
        requireRuntime();
        const ch = resolveChannel();
        const text = String(body.text || '').trim();
        if (!text) throw new Error('Пустой текст');
        await helix.sendMessage({ broadcasterId: ch.id, senderId: auth.tokens.userId, text, sourceOnly: isSourceOnly(settings, 'panel') });
        return { sent: text, channel: ch.login };
      }
      case 'announce': {
        requireRuntime();
        const ch = resolveChannel();
        const text = String(body.text || '').trim();
        if (!text) throw new Error('Пустой текст');
        const color = ['primary', 'blue', 'green', 'orange', 'purple'].includes(body.color) ? body.color : 'purple';
        await helix.announce({ broadcasterId: ch.id, moderatorId: auth.tokens.userId, text, color });
        return { sent: text, channel: ch.login };
      }
      case 'so': {
        requireRuntime();
        const ch = resolveChannel();
        const target = String(body.target || '').trim();
        await commands.builtins.so.run(sessionOf(ch), [target]);
        return { sent: target, channel: ch.login };
      }
      case 'pin': {
        requireRuntime();
        const ch = resolveChannel();
        const text = String(body.text || '').trim();
        if (!text) throw new Error('Пустой текст');
        const duration = Number(body.duration) || 0;
        if (duration >= 30) {
          const sent = await helix.sendMessage({ broadcasterId: ch.id, senderId: auth.tokens.userId, text, sourceOnly: isSourceOnly(settings, 'panel') });
          await helix.pinMessage({
            broadcasterId: ch.id,
            moderatorId: auth.tokens.userId,
            messageId: sent.message_id,
            durationSeconds: duration,
          });
        } else {
          await helix.sendMessage({ broadcasterId: ch.id, senderId: auth.tokens.userId, text, pin: true, sourceOnly: isSourceOnly(settings, 'panel') });
        }
        return { sent: text, channel: ch.login };
      }
      case 'unpin': {
        requireRuntime();
        const ch = resolveChannel();
        await commands.builtins.unpin.run(sessionOf(ch), []);
        return {};
      }
      case 'test': {
        requireRuntime();
        const ch = resolveChannel();
        const kind = String(body.kind || '');
        await processor.test(kind, {}, { broadcasterId: ch.id });
        return { tested: kind, channel: ch.login };
      }
      case 'shutdown': {
        // ⏹ аккуратное выключение (трей / панель): ответ уходит, потом сохраняемся и выходим
        setTimeout(() => { shutdown(); }, 300);
        return { stopping: true };
      }
      case 'autosotest': {
        requireRuntime();
        const ch = resolveChannel();
        const login = String(body.login || '').trim().replace(/^@/, '').toLowerCase();
        if (!login) throw new Error('Укажи ник');
        const entry = (settings.autoShoutouts?.users ?? []).find((u) => u.login === login)
          ?? { login, text: '' };
        await processor.autoShoutoutFor(ch.id, entry, { force: true });
        return { tested: login, channel: ch.login };
      }
      case 'autopintest': {
        requireRuntime();
        const ch = resolveChannel();
        await processor.autoPin(ch.id);
        return { tested: 'автозакреп', channel: ch.login };
      }
      case 'cmdtest': {
        requireRuntime();
        const ch = resolveChannel();
        const cName = String(body.name || '').toLowerCase().replace(/^!/, '');
        // тест шлёт настоящий триггер команды (свой префикс или общий), как написал бы зритель
        const cmdObj = commands.list().find((c) => c.name === cName);
        const ran = await commands.handleChatMessage({
          broadcasterId: ch.id,
          userId: '0',
          login: '__panel__',
          displayName: 'Панель',
          text: cmdObj ? commands.triggerOf(cmdObj) : `${commands.px}${cName}`,
          badges: [{ set_id: 'moderator' }],
        });
        if (!ran) throw new Error('Команда не найдена, выключена или на кулдауне');
        return { tested: cName, channel: ch.login };
      }
      case 'overlaytest': {
        overlay.push({
          kind: String(body.kind || 'follow'),
          channel: channels.list()[0]?.login ?? null,
          user: 'ТестовыйЗритель',
          viewers: 42,
          months: 12,
          recipient: 'ТестовыйДруг',
        });
        return { tested: body.kind || 'follow' };
      }
      case 'wheeltest': {
        const spin = commands.pickWheel();
        if (!spin) return { error: 'Колесо не настроено: нет вариантов с весом' };
        overlay.push({
          kind: 'wheel',
          channel: null,
          user: 'ТестовыйЗритель',
          text: `ТестовыйЗритель: ${spin.picked.label}`,
          label: spin.picked.label,
          index: spin.index,
          sectors: spin.sectors,
          wheelCfg: settings.wheel?.overlay,
        });
        return { tested: 'wheel', label: spin.picked.label };
      }
      case 'wordofdayreset': {
        return processor.resetWordOfDay();
      }
      // 🎯 сборы: управление целями из панели (ошибки — status 400 с человеческим текстом)
      case 'goal-save': { // создать (без id) или изменить цель: title, target ₽, startAt/endAt (мс или null)
        const g = body?.id ? goals.update(body.id, body) : goals.create(body);
        return { goal: g, goals: goals.panelState() };
      }
      case 'goal-delete': goals.remove(body?.id); return { goals: goals.panelState() };
      case 'goal-start': goals.start(body?.id); return { goals: goals.panelState() };
      case 'goal-stop': goals.stop(body?.id); return { goals: goals.panelState() };
      case 'goal-default': goals.setDefault(body?.id ?? null); return { goals: goals.panelState() };
      case 'goal-adjust': goals.adjust(body?.id, Number(body?.delta ?? 0)); return { goals: goals.panelState() };
      case 'goal-set': goals.setCollected(body?.id, Number(body?.value)); return { goals: goals.panelState() };
      case 'goal-test': goals.testCelebrate(); return { tested: 'goal' };
      case 'donatimeradd': { // ±минуты вручную (body.min — можно отрицательные)
        return app.donaTimer.addManualSec(Math.round((Number(body?.min ?? 0)) * 60));
      }
      case 'donatsrctest': { // 🔌 проверка одного источника донатов (Настройки → 💰 Донаты): один запрос, без зачисления
        const r = await app.donaTimer.testSource(String(body?.source ?? ''));
        if (r?.error) { const e = new Error(r.error); e.status = 400; throw e; }
        return { source: String(body?.source ?? ''), text: r.text };
      }
      case 'donatimerset': { // установить оставшееся время ровно body.sec сек (поля ч/мин/сек панели)
        return app.donaTimer.setRemainingSec(Number(body?.sec ?? 0));
      }
      case 'donatimerrestore': { // ↩ вернуть прошлое время/цену/надписи из бэкапа секции (страховка №2)
        return app.restoreDonaTimerBackup();
      }
      case 'chattest': { // тест-сообщение чат-виджета (Оверлеи → Чат-виджет → «тест»)
        return app.chatWidget.test({
          role: String(body?.role || 'all'),
          user: String(body?.user || 'Тест'),
          text: String(body?.text || ''),
          reply: body?.reply === true,
          notice: String(body?.notice || ''),
          color: body?.color, // личный цвет ника (панель не шлёт — берётся дефолт #d946ef)
        });
      }
      case 'botcolor': { // смена цвета ника бота (карточка «Аккаунт бота» в панели)
        const color = sanitizeChatColor(body?.color);
        if (!color) throw new Error('Цвет не принят: нужен #RRGGBB или именованный из списка Twitch');
        if (!auth.tokens?.userId) throw new Error('Бот не авторизован — войдите через панель');
        await helix.updateUserChatColor({ userId: auth.tokens.userId, color });
        return { applied: color };
      }
      case 'botpoints': { // 💰 баллы канала Twitch у бота (карточка «🤖 Бот» на дашборде)
        const r = await app.botPoints();
        if (r.error) {
          const e = new Error(r.error);
          e.status = 409;
          throw e;
        }
        return { balance: r.balance, channel: r.channel };
      }
      case 'botredeem': { // 🎁 потратить баллы канала: активировать награду от имени бота
        requireRuntime();
        const ch = resolveChannel();
        // список наград канала виден только владельцу — токен «Входа как стример»
        if (!broadcaster.tokens?.userId) {
          const e = new Error('Нужен «Вход как стример» — список наград канала Twitch отдаёт только владельцу канала');
          e.status = 409;
          throw e;
        }
        if (String(ch.id) !== String(broadcaster.tokens.userId)) {
          throw new Error('Награды доступны только на канале самого стримера');
        }
        // общий путь траты (тот же, что у скрытой команды !ботбаллы): награды → баланс → план → списание
        const r = await redeemBotPoints({
          clientId: loadConfig().clientId,
          accessToken: auth.tokens.accessToken,
          channelLogin: ch.login,
          channelId: ch.id,
          rewardsHelix: helixBc,
          rewardName: body.reward,
          text: body.text,
        });
        if (r.error) {
          const e = new Error(r.error);
          e.status = 409;
          throw e;
        }
        logSystem(`Бот активировал(а) награду «${r.reward.title}» — потрачено ${r.reward.cost} балл(ов) канала`, 'info');
        return {
          spent: r.reward.cost,
          reward: r.reward.title,
          balance: r.balanceAfter,
        };
      }
      case 'donatimerdonation': { // ручной донат (body.amount ₽) — время добавится по курсу
        return app.donaTimer.addManualDonation({ amount: Number(body?.amount ?? 0), name: String(body?.name || 'вручную').slice(0, 40) });
      }
      case 'donatealerttest': { // 💰 тест алерта доната: та же дорожка, что живой донат
        const r = app.donateAlerts.test({
          alertId: String(body?.id ?? ''),
          amount: Number(body?.amount ?? 0),
          name: body?.name === undefined ? '' : String(body.name),
          message: body?.message === undefined ? undefined : String(body.message),
          random: body?.random === true, // «🎲 случайный как на стриме»
        });
        if (r?.error) { const e = new Error(r.error); e.status = 404; throw e; }
        return { tested: r.alertName ?? '' };
      }
      case 'donatealertqueue': { // 💰 очередь алертов: pause / resume / skip / replay
        const r = app.donateAlerts.control(String(body?.op ?? ''));
        if (r?.error) { const e = new Error(r.error); e.status = 409; throw e; }
        return r;
      }
      case 'redemptiontest': {
        // тест алерта награды канала (карточка «👑 Награды канала»)
        overlay.push({
          kind: 'redemption',
          channel: channels.list()[0]?.login ?? null,
          user: 'ТестовыйЗритель',
          reward: 'мем',
          text: 'ТестовыйЗритель активировал(а) награду «мем»: тестовое списание',
          input: 'тестовое списание',
          sound: '',
        });
        return { tested: 'redemption' };
      }
      case 'soshouttest': {
        // тест оверлей-виджета шатаута (аватар + текст), без отправки в чат
        overlay.push({
          kind: 'shoutout',
          channel: channels.list()[0]?.login ?? null,
          login: 'test',
          user: 'ТестовыйСтример',
          avatar: '',
          text: 'Стример ТестовыйСтример у нас в чате! Поддержим: twitch.tv/test ❤️',
        });
        return { tested: 'shoutout' };
      }
      case 'obstest': {
        // значения из формы (если юзер ещё не сохранил) поверх сохранённых
        const cur = settings.obs;
        const host = String(body.host || cur.host || '127.0.0.1').trim() || '127.0.0.1';
        const port = Math.max(1, Math.min(65535, Math.round(Number(body.port) || Number(cur.port) || 4455)));
        const password = String(body.password ?? '') !== '' ? String(body.password) : String(cur.password ?? '');
        // если основной клиент уже подключён этими настройками — просто спросить сцены
        if (obs.status === 'connected' && obs.sameConfig(host, port, password)) {
          const list = await obs.getSceneList();
          return { scenes: list.scenes, current: list.current };
        }
        const probe = new ObsClient({ logs, settings: { obs: { enabled: true, host, port, password } } });
        const list = await probe.test();
        return { scenes: list.scenes, current: list.current };
      }
      case 'modulesreload': {
        await modules.reload();
        return { modules: modules.list().length };
      }
      case 'openmodulesdir': { // 📂 открыть папку модулей в Проводнике (кнопка «📂 Открыть папку модулей»)
        // юзер кидает/удаляет .js-файлы руками — fs.watch менеджера подхватит сам
        return openDirInExplorer({ dir: MODULES_DIR });
      }
      case 'timertest': {
        requireRuntime();
        await timers.test(String(body.id || ''), body.channel);
        return { tested: body.id };
      }
      case 'srnext': { // скип из панели
        const r = songs.skip();
        if (r.error) throw new Error(r.error);
        return { next: Boolean(r.next) };
      }
      case 'srplaylist': { // 📃 включить плейлист YouTube (только из панели — для стримера)
        const r = await songs.playlistStart(String(body.url || ''), { shuffle: Boolean(body.shuffle) });
        if (r.error) throw new Error(r.error);
        return r;
      }
      case 'seventvrefresh': { // 💬 перекачать список 7TV-смайлов сейчас (иначе — по кешу до старта стрима)
        const [seven, btv] = await Promise.all([chatWidget.refreshSevenTvNow(), chatWidget.refreshBttv()]);
        return { ...(seven || { ok: false, error: 'нет канала' }), bttv: btv };
      }
      case 'srplaylistoff': { // 📃 выключить плейлист
        const r = songs.playlistStop();
        if (r.error) throw new Error(r.error);
        return r;
      }
      case 'srclear': { // очистить очередь из панели
        return songs.clear();
      }
      case 'srcontrol': { // пауза/прод/стоп из панели
        const r = songs.control(String(body.op || ''));
        if (r.error) throw new Error(r.error);
        return { ok: true };
      }
      case 'proxytest': { // проверка прокси из панели
        const { proxyCheck } = await import('./bot/proxy.js');
        const r = await proxyCheck(settings.proxy);
        return { ok: true, via: settings.proxy.enabled ? 'через прокси' : 'напрямую', sample: r.title };
      }
      case 'vodrun': { // 💾 VOD: прогон проверки новых записей вручную (кнопка на подвкладке)
        const r = await app.vod.runCheck('кнопка в панели');
        if (r.skipped) {
          const e = new Error(r.reason === 'выключен' ? 'Модуль выключен — сначала включи тумблер «💾 Сохранение VOD»' : 'Прогон уже идёт — подожди');
          e.status = 409;
          throw e;
        }
        return { ok: true };
      }
      case 'updatecheck': { // 📣 ручная проверка обновлений — доступна всегда, даже при выключенном тумблере
        const r = await updates.check();
        if (r?.error) {
          const e = new Error(r.error);
          e.status = 502;
          throw e;
        }
        return { ...updates.state(), note: r.note ?? '' };
      }
      case 'proxysubupdate': { // обновить юрл-подписку: скачать (напрямую), распарсить, выбрать узел
        const subUrl = String(settings.proxy?.core?.subUrl ?? '').trim();
        if (!subUrl) return { error: 'укажи URL подписки' };
        let r;
        try { r = await httpRequest(subUrl, { proxy: null, timeoutMs: 20_000 }); }
        catch (e) { return { error: `подписка не скачалась: ${e.message}` }; }
        const nodes = parseSubscription(r.body);
        if (!nodes.length) return { error: `в подписке не найдено узлов (HTTP ${r.status})` };
        const picked = nodes[0];
        await app.saveSettings({
          proxy: { core: { subLink: picked.raw, subName: picked.node.name || picked.node.server } },
        });
        await syncProxyCore();
        return {
          ok: true,
          count: nodes.length,
          picked: picked.node.name || picked.node.server,
          kind: picked.node.proto,
          list: nodes.slice(0, 10).map((n) => `${n.node.proto} · ${n.node.name || n.node.server}`),
        };
      }
      // ═══ 🤖 ИИ-агент чата: панель (вкладка «Агент», этап 2) ═══
      case 'agentmcpregen': { // перегенерация Bearer-токена внешних MCP-клиентов (POST /mcp); старый перестаёт работать немедленно — подтверждение делает UI
        const cfg = agent.cfg();
        cfg.mcpToken = randomBytes(24).toString('hex');
        saveJson(SETTINGS_FILE, settings);
        logSystem('🤖 Агент: MCP-токен перегенерирован — старый перестал работать немедленно', 'warn');
        return { mcpToken: cfg.mcpToken };
      }
      case 'agentstatsreset': { // обнулить счётчики токенов/запросов (карточка «Статистика»)
        const cfg = agent.cfg();
        cfg.tokensTotal = 0;
        cfg.tokensStream = 0;
        cfg.tokensToday = 0; // и суточный счётчик — осознанный клик хозяйки снимает дневной потолок
        cfg.requestsTotal = 0;
        saveJson(SETTINGS_FILE, settings);
        logSystem('🤖 Агент: счётчики токенов и запросов обнулены из панели', 'info');
        return { ok: true };
      }
      case 'agentundo': { // адресный откат записи журнала (кнопка «↩ Откатить»)
        const r = await agent.undoAt(Number(body?.index ?? 0), { at: body?.at, tool: body?.tool });
        logSystem(`🤖 Агент: откат из панели — ${r.undone.map((u) => u.text).join('; ')}`, 'warn');
        return r;
      }
      case 'agenttest': { // 🧪 полный пайплайн от лица стримера, ответ — в панель (тратит токены!)
        const answer = await agent.runTest(String(body?.text ?? ''));
        return { answer };
      }
      case 'modulewritertest': { // 🧪 пробная генерация модуля от лица стримера: проверки БЕЗ установки в modules\ (тратит токены!)
        const answer = await moduleWriter.runTest(String(body?.text ?? ''));
        return { answer };
      }
      case 'modulepending-install': { // 🧬 «Установить» модуль с рассмотрения: файл modules\ai-*.js, ВЫКЛЮЧЕННЫМ
        const r = moduleWriter.installPending(String(body?.id ?? ''), 'панель');
        logSystem(`🧬 Модуль ИИ «${r.name}» установлен из панели (${r.file}) — пока выключен, включение во вкладке Модули`, 'warn');
        return r;
      }
      case 'modulepending-delete': { // 🧬 «Удалить» модуль с рассмотрения (не устанавливался)
        const r = moduleWriter.deletePending(String(body?.id ?? ''));
        logSystem(`🧬 Модуль ИИ «${r.name}» удалён из очереди на рассмотрение`, 'info');
        return r;
      }
      default:
        throw new Error(`Неизвестное действие: ${action}`);
    }
  },

  async getPinned(channelLogin) {
    const ch = channelLogin
      ? channels.byLogin(channelLogin)
      : channels.list()[0];
    if (!ch) return null;
    try {
      return await helix.getPinned({ broadcasterId: ch.id, moderatorId: auth.tokens.userId });
    } catch (e) {
      return { error: e.message };
    }
  },

  async followage(userLogin, channelLogin) {
    const target = String(userLogin || '').trim().replace(/^@/, '');
    if (!target) throw new Error('Укажи ник');
    const ch = channelLogin
      ? channels.byLogin(channelLogin)
      : channels.list()[0];
    if (!ch) throw new Error('Канал не найден в списке каналов бота');
    const user = await helix.getUserByLogin(target);
    if (!user) throw new Error(`Пользователь "${target}" не найден`);
    const follower = await helix.getFollower({ broadcasterId: ch.id, userId: user.id });
    return {
      user: user.display_name,
      channel: ch.login,
      following: Boolean(follower),
      followed_at: follower?.followed_at ?? null,
    };
  },

  humanizeError(e) {
    if (e instanceof HelixError) {
      // смена цвета ника: у старого входа бота нет права user:manage:chat_color —
      // лечится только повторным входом (при новом входе Twitch спросит разрешение)
      if (/missing scope[:\s]*user:manage:chat_color/i.test(String(e.message || ''))) {
        return 'Права на смену цвета нет в этом входе бота — выйди и войди как бот заново: при входе Twitch спросит разрешение «Смена цвета ника», разреши его, и кнопки заработают';
      }
      if (e.status === 403) return 'Нет прав: сделай бота модератором канала (/mod имя_бота в своём чате)';
      if (e.status === 429) return 'Twitch просит притормозить (лимит частоты)';
      return `Twitch: ${e.message}`;
    }
    return e.message;
  },
};

// ---------------- запуск ----------------

const server = createHttpServer({ app });
server.listen(port, '127.0.0.1', () => {
  logSystem(`Панель: http://localhost:${port} (только локально)`, 'info');
  if (!isConfigured(config)) {
    logSystem('Конфиг не заполнен — открой панель и пройди мастер настройки', 'warn');
  }
});

if (auth.load()) {
  logSystem(`Найден сохранённый вход: ${auth.tokens.login ?? 'неизвестный пользователь'}`, 'info');
}
if (broadcaster.load()) {
  logSystem(`Найден вход стримера: ${broadcaster.tokens.login ?? 'неизвестный пользователь'} — награды канала будут видны`, 'info');
}
if (isConfigured(config) && auth.tokens) {
  startRuntime().catch((e) => logSystem(`Автозапуск не удался: ${e.message}`, 'error'));
}

// фоновые задачи
timers.start(); // периодические сообщения: тик раз в 20 секунд, без каналов/входа сам молчит
quoteDrops.start(); // 📖 случайные цитаты: тик раз в 20 секунд, выключено — молчит
setInterval(() => commands.flushCounters(), 30_000);
setInterval(async () => {
  if (auth.tokens && auth.tokens.expiresAt - Date.now() < 15 * 60_000) {
    try {
      await auth.refresh();
      logSystem('Токен бота обновлён автоматически', 'info');
    } catch (e) {
      logSystem(`Не удалось обновить токен: ${e.message}`, 'error');
    }
  }
}, 5 * 60_000).unref?.();
// автообновление токена стримера — тот же ритм, что у токена бота
broadcaster.autoRefresh((level, message) => logSystem(message, level));

const shutdown = async () => {
  logSystem('Останавливаюсь…', 'info');
  commands.flushCounters();
  timers.stop();
  quoteDrops.stop();
  await modules.stop(); // stop-хуки модулей + сохранение их хранилищ
  quotes.stop();
  obs.stop();
  vod.stop(); // 💾 VOD: снять таймеры планировщика (идущие этапы завершатся сами)
  updates.stop(); // 📣 обновления: погасить автопериод
  await ttsSilero.stop().catch(() => {}); // 🗣 TTS: закрыть соединение с Telegram
  broadcaster.stopAutoRefresh();
  await broadcasterSocket?.stop(); // сокет стримера гасим первым
  await socket.stop();
  server.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => {
  // Стек этой же ошибки уже пишет diagAttach-хук (единое место, без дублей),
  // сюда — только строка для панели/консоли
  logSystem(`Необработанная ошибка: ${e?.message ?? e}`, 'error');
});
