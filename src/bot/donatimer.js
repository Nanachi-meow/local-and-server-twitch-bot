// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * ⏱ Таймер донатона: сколько стриму осталось жить.
 *
 * Логика времени:
 *   • секунд осталось = базаМинут + (всего донатов ₽ / цена часа × 3600) − (прошло сек)
 *   • старт/пауза автоматом от LiveTracker: стрим начался → тикает; кончился → пауза
 *   • донаты добавляют время (каждый источник приводит сумму в ₽), ручные ±минуты тоже
 *
 * Источники донатов (мульти, каждый включается отдельно):
 *   • donatex  — токен из кабинета donatex.gg, опрос /api/v1/donations?period=CurrentStream
 *   • da      — DonationAlerts OAuth-токен (скоуп oauth-donation-index), опрос /api/v1/alerts/donations
 *   • donatepay — токен, опрос /api/v1/transactions
 *   • manual  — кнопка/команда в панели: +сумма (время добавляется по курсу)
 * В один стрим донат считается один раз (по id от источника), между стримами
 * счётчик донатов обнуляется (время «этого» стрима живёт в состояния стрима).
 *
 * Модули-плагины видят каждый НОВЫЙ донат: addDonation (после дедупа) зовёт
 * modules.dispatch('donation', {...}) — см. src/bot/modules.js (HOOK_ALIASES)
 * и ДОКУМЕНТАЦИЯ.md → «Модули» (payload и семантика хука).
 */
import { overlay } from './alerts.js';
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';

const CUR = { RUB: 1, USD: 92, EUR: 100, KZT: 0.19, UAH: 2.2, BYN: 30 }; // грубые курсы к рублю

/** Потолок seen-ключей в персисте: донаты лента последних 25 шт на источник,
 *  стримы сменяются — старые ключи отрезаем, файл не растёт бесконечно (№7). */
const SEEN_MAX = 1000;

export function toRub(amount, currency = 'RUB') {
  const n = Number(amount) || 0;
  const k = CUR[String(currency || 'RUB').toUpperCase()] ?? 1;
  return Math.round(n * k * 100) / 100;
}

/**
 * Проверка подписи webhook (HMAC-SHA256 от СЫРОГО тела запроса).
 * Принимает hex-подпись или "sha256=<hex>" (формат X-Hub-Signature).
 * Сравнение — constant-time, чтобы не светить секрет по таймингу.
 */
export function verifyWebhookSignature(rawBody, secret, signature) {
  if (!secret || !signature) return false;
  const s = String(signature).trim();
  const hex = s.startsWith('sha256=') ? s.slice(7) : s;
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const a = Buffer.from(createHmac('sha256', secret).update(String(rawBody)).digest('hex'), 'utf8');
  const b = Buffer.from(hex.toLowerCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * ЕДИНЫЙ ключ дедупа доната: вебхук и опрос одного источника обязаны построить
 * его одинаково для одного и того же доната — иначе донат, пришедший обоими
 * путями, считается дважды (totalRub, время, алерт ×2). Канонические имена
 * источников: donatex | da | donatepay (те же, что в ?source= вебхука).
 */
export function donationKey(source, id) {
  return `src-${String(source ?? '')}-${String(id ?? '')}`;
}

/**
 * Время доната из ответа источника (DA: created_at строкой «YYYY-MM-DD HH:MM:SS»
 * в UTC; DonatePay: unix-секунды или строка-дата) → Date.now()-мс.
 * null — поля нет/мусор: в этом случае донат НЕ фильтруем по времени —
 * первый запуск после перерыва не должен терять донаты (№7).
 */
export function parseDonationTime(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    return v < 1e12 ? v * 1000 : v; // unix-секунды → мс; всё крупнее 1e12 — уже мс
  }
  if (typeof v === 'string' && v) {
    // «2026-12-05 12:34:56» (DA, UTC) → ISO; настоящий ISO проходит как есть
    const s = !v.includes('T') && v.includes(' ') ? `${v.replace(' ', 'T')}Z` : v;
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** Канонические источники: ключ настроек → человекочитаемое имя. */
const DONATION_SOURCE_TITLES = Object.freeze({ donatex: 'DonateX', da: 'DonationAlerts', donatepay: 'DonatePay' });
export { DONATION_SOURCE_TITLES };

/**
 * Цена продления, ₽ за ЧАС. Переходный геттер: сначала pricePerHour (новый ключ),
 * иначе прежний pricePerMinute × 60, иначе дефолт 1800 (эквивалент старых 30₽/мин).
 * Пока идёт миграция, работают оба поля — «собрано ₽» и добавленные секунды
 * у живых юзеров не сдвигаются ни на секунду (30₽/мин ≡ 1800₽/час).
 */
export function pricePerHourOf(cfg = {}) {
  const hour = Number(cfg.pricePerHour);
  if (Number.isFinite(hour) && hour > 0) return Math.min(100_000, Math.round(hour));
  const minute = Number(cfg.pricePerMinute);
  if (Number.isFinite(minute) && minute > 0) return Math.min(100_000, Math.round(minute * 60));
  return 1800;
}

/** Маршрут приёма вебхуков (server.js вешает на него POST — константа одна на двоих). */
export const DONATION_WEBHOOK_PATH = '/api/webhooks/donations';

// 💰 DonationAlerts перешёл на полный OAuth 2.0: старые 40-символьные «ключи API»
// с /api/v1/* не работают (генерят HTTP 401). Подключение — приложением из кабинета
// DA (donationalerts.com/application/clients) + Authorization Code flow.
export const DA_SCOPES = 'oauth-user-show oauth-donation-index'; // профиль + лента донатов
export const DA_REDIRECT_PATH = '/api/donations/da/callback'; // роут коллбэка в server.js
const DA_AUTHORIZE_URL = 'https://www.donationalerts.com/oauth/authorize';
const DA_TOKEN_URL = 'https://www.donationalerts.com/oauth/token';
const DA_USER_URL = 'https://www.donationalerts.com/api/v1/user/oauth';

/** Подсказка invalid_client — ровно её кейс: DA отвергает кривые Client ID/Secret. */
export const DA_CREDENTIALS_HINT = 'DonationAlerts не принял Client ID/Secret — проверь оба значения в карточке приложения в кабинете DA (не старый ли API-ключ в поле секрета?)';

/**
 * PRE-FLIGHT проба кредов ДО ухода на authorize (роут /api/donations/da/auth):
 * POST /oauth/token с заведомо левым code. invalid_client = креды плохие → {ok:false}
 * с человеческой подсказкой; любой другой ответ (invalid_grant и пр.), сеть-сбой или
 * таймаут → {ok:true}: проба не блокирует подключение, поведение «как раньше».
 * Чистая функция с инжектируемым fetcher — selftest гоняет на мок-fetch.
 */
export async function daCredentialsProbe(fetcher, clientId, clientSecret, redirectUri) {
  try {
    const body = new URLSearchParams({
      client_id: String(clientId ?? '').trim(),
      client_secret: String(clientSecret ?? '').trim(),
      grant_type: 'authorization_code',
      redirect_uri: String(redirectUri ?? ''),
      code: '__preflight__', // заведомо левый: креды ок → invalid_grant; креды плохи → invalid_client
    });
    const res = await fetcher(DA_TOKEN_URL, { method: 'POST', body, signal: AbortSignal.timeout(10_000) });
    const json = await res.json().catch(() => ({}));
    const text = String(json?.error ?? json?.error_description ?? json?.message ?? '');
    return text.includes('invalid_client') ? { ok: false, error: DA_CREDENTIALS_HINT } : { ok: true };
  } catch { return { ok: true }; } // сеть/таймаут — пропускаем к authorize, как до пробы
}

/**
 * Полный адрес вебхука для кабинета сервиса: origin + роут + ?source=<ключ>.
 * null — если источник неизвестен. Хвостовые слэши origin не удваиваются.
 */
export function donationWebhookUrl(origin, source) {
  const key = String(source ?? '').toLowerCase();
  if (!DONATION_SOURCE_TITLES[key]) return null;
  return `${String(origin ?? '').replace(/\/+$/, '')}${DONATION_WEBHOOK_PATH}?source=${key}`;
}

/** «T минут назад» для вывески проверки источника: 0 → «только что», дальше мин/ч/дни. */
function agoText(atMs) {
  const min = Math.max(0, Math.floor((Date.now() - atMs) / 60_000));
  if (!min) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} ч назад`;
  return `${Math.floor(h / 24)} дн назад`;
}

/** Ошибка опроса источника → человеческий текст для панели (токен / лимит / сервис / сеть). */
export function humanizeSourceError(sourceTitle, e) {
  const msg = String(e?.message ?? e ?? '');
  const m = /HTTP (\d{3})/.exec(msg);
  if (m) {
    const code = Number(m[1]);
    if (code === 401 || code === 403) return `${sourceTitle}: токен отклонён (HTTP ${code}) — проверь, что скопирован целиком и не истёк`;
    if (code === 429) return `${sourceTitle}: сервис просит притормозить (HTTP 429) — попробуй через минуту`;
    return `${sourceTitle}: сервис ответил ошибкой HTTP ${code}`;
  }
  if (e instanceof TypeError || /fetch|network|ENOTFOUND|ECONNRESET|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED/i.test(msg)) {
    return `${sourceTitle}: не удалось соединиться с сервисом — проверь сеть или прокси`;
  }
  return `${sourceTitle}: ${msg || 'непонятная ошибка'}`;
}

/** Эфир вернулся быстрее этого — считаем обрывом того же стрима, а не новым (мс). */
export const RECONNECT_GRACE_MS = 15 * 60_000;

export class DonaTimer {
  constructor({ logs, settings, live, modules = null, fetcher = globalThis.fetch?.bind(globalThis) } = {}) {
    this.logs = logs;
    this.settings = settings; // живой объект (settings.donaTimer, settings.donations)
    this.live = live;
    this.modules = modules;   // ModuleManager — хук модулей 'donation' на каждый новый донат
    this.fetcher = fetcher;
    this._tick = null;        // setInterval 1 сек
    this._poll = null;        // setInterval опроса источников
    this._primed = new Set(); // источники, чью ленту уже видели с последней очистки seen (см. _ingest)
    this._seen = new Set();   // id донатов этого стрима (анти-дубль); переживает рестарт — персист в data/donatimer.json (№7)
    this._lastShownSec = null;
    this._load();
  }

  cfg() { return this.settings?.donaTimer ?? {}; }
  srcCfg() { return this.settings?.donations ?? {}; }

  /**
   * Есть ли эфир хоть на одном канале бота (live-трекер, ближайший из каналов).
   * Для оверлея: страница /dtimer различает «в эфире дотикал до нуля» (честные
   * нули) и «вне эфира, не бежит, пусто» (база вместо нулей). Трекер не передан
   * или молчит → false (нет данных об эфире = считаем офлайном).
   */
  anyLive() {
    try { return Object.values(this.live?.snapshot?.() ?? {}).some((v) => v?.live === true); }
    catch { return false; }
  }

  // ---------- хранение (data/donatimer.json делает index.js) ----------
  /** Для файла: стейт + seen-ключи анти-дубля (рестарт бота не должен
   *  обнулять дедуп — donatex period=CurrentStream отдаёт всё заново) (№7). */
  _store() { return { ...this._state, seen: [...this._seen].slice(-SEEN_MAX) }; }
  _load(stored = {}) {
    this._state = {
      pausedAtSec: 0,   // сколько секунд оставалось, когда поставили на паузу
      running: false,    // тикает ли сейчас (стрим в эфире); переживает рестарт
      startedAt: null,   // когда начали тикать (для вычитания прошедших секунд)
      totalRub: 0,       // сумма донатов этого стрима, ₽
      manualSec: 0,      // ручные добавки/списания времени, сек (может быть < 0)
      endedAt: null,     // когда эфир кончился (мс) — отличить обрыв от нового стрима
      ...(stored ?? {}),
    };
    delete this._state.seen; // seen живёт Set'ом, в стейт не копируем
    this._seen = new Set(Array.isArray(stored?.seen) ? stored.seen.slice(-SEEN_MAX).map(String) : []);
  }
  setStoreSave(fn) { this._save = fn; }
  saveNow() { try { this._save?.(); } catch { /* лог не должен ронять таймер */ } }

  /** Полное оставшееся время, сек (без вычета прошедшего, если на паузе). */
  secondsLeft() {
    if (!this._state.running || !this._state.startedAt) return Math.max(0, this._state.pausedAtSec);
    return Math.max(0, Math.round(this._totalSec() - (Date.now() - this._state.startedAt) / 1000));
  }

  /** Полный бюджет таймера, сек: база + донаты + ручные правки. */
  _totalSec() {
    const base = Math.max(0, Number(this.cfg().baseMinutes ?? 0)) * 60 + Math.max(0, Number(this.cfg().baseSeconds ?? 0));
    const perHour = pricePerHourOf(this.cfg());
    const donatedSec = Math.floor((this._state.totalRub * 3600) / perHour);
    return base + donatedSec + this._state.manualSec;
  }

  /**
   * Точный момент нуля (epoch, мс) у бегущего таймера, иначе null. Оверлей считает
   * от него сам: раньше он брал округлённый остаток каждого пуша и тикал своим
   * интервалом со сдвигом фазы — цифры шли неровно (то две смены подряд, то ~2с стоят).
   */
  endsAt() {
    if (!this._state.running || !this._state.startedAt) return null;
    return Math.round(this._state.startedAt + this._totalSec() * 1000);
  }

  // ---------- стрим пошёл/кончился ----------
  onStreamStart() {
    this.startPolling(); // опрос источников живёт независимо от тумблера таймера (№4)
    if (this.cfg().enabled === false) return;
    if (this._state.running && this._tick) return; // уже бежит — повторный «старт» ничего не сбрасывает
    const left = Math.max(0, Number(this._state.pausedAtSec) || 0);
    const endedAt = Number(this._state.endedAt) || 0;
    // обрыв эфира (переподключение OBS / сети): стрим вернулся быстрее RECONNECT_GRACE_MS —
    // это тот же стрим, продолжаем с остатка, донаты/дедуп не трогаем
    const reconnect = endedAt > 0 && Date.now() - endedAt < RECONNECT_GRACE_MS;
    // донатон идёт с остатка: новый стрим продолжает, где кончился прошлый. Стартовое
    // время — только для самого первого стрима или когда остаток дошёл до нуля
    const carry = !reconnect && left > 0;
    if (!reconnect) {
      this._seen.clear();
      this._primed.clear(); // чистый лист: первый опрос каждого источника снова «грунтуется»
      this._state.totalRub = 0;
      this._state.manualSec = 0;
    }
    this._state.running = true;
    this._state.startedAt = Date.now();
    this._state.pausedAtSec = 0;
    this._state.endedAt = null;
    // остаток выставляем сдвигом manualSec: бюджет = ровно left сек с этого момента
    if (reconnect || carry) this._state.manualSec += left - this._totalSec();
    this.saveNow();
    this.push(true);
    if (this.secondsLeft() > 0) this.start();
    this.logs?.events?.push?.({
      kind: 'таймер',
      channel: null,
      text: reconnect ? '⏱ Эфир вернулся после обрыва — таймер донатона продолжает с того же места'
        : carry ? '⏱ Таймер донатона продолжает с остатка прошлого стрима'
        : '⏱ Таймер донатона стартовал со стартового времени',
    });
  }
  onStreamEnd() {
    // фикс: сначала фиксируем остаток (secondsLeft зависит от running), потом гасим
    if (!this._state.running) return; // уже на паузе — второй «конец» не трогает остаток
    const left = this.secondsLeft();
    this._state.running = false;
    this._state.pausedAtSec = left;
    this._state.startedAt = null;
    this._state.endedAt = Date.now(); // для «обрыв или новый стрим» в onStreamStart
    this.saveNow();
    this.push(true);
    this.stop();
  }

  /**
   * Восстановление после перезапуска бота (вызывается из startRuntime после
   * первичной live-синки, когда broadcasterId уже известен). Если по persist-флагу
   * (_state.running из data/donatimer.json) таймер бежал и эфир жив — продолжаем
   * тик с сохранённого времени и счётчиков, без сброса стрима. Гейт «стрим должен
   * быть жив» — честный: isLive передаёт вызвавший после настоящей синки.
   * Если эфир уже кончился, пока бот лежал, — фиксируем паузу (как onStreamEnd)
   * и ничего не поднимаем.
   */
  restoreOnRestart(isLive) {
    if (this.cfg().enabled !== true) return false;
    if (this._tick) return false; // уже тикаем — нечего восстанавливать
    if (!this._state.running) return false; // persist-флаг говорит: не бежал
    if (!isLive) {
      // бот лежал, эфир успел кончиться — гасим running по-честному, остаток в паузу
      const left = this.secondsLeft();
      this._state.running = false;
      this._state.pausedAtSec = left;
      this._state.startedAt = null;
      this.saveNow();
      return false;
    }
    this._state.startedAt ??= Date.now(); // страховка от стейта без startedAt
    this.saveNow();
    this.start();
    this.push(true);
    return true;
  }

  // ---------- тик ----------
  start() {
    if (this._tick || this.cfg().enabled === false) return;
    this._tick = setInterval(() => {
      const s = this.secondsLeft();
      if (s !== this._lastShownSec) {
        this._lastShownSec = s;
        this.push();
        if (s <= 0) {
          this.logs?.events?.push?.({ kind: 'таймер', channel: null, text: '⏱ Таймер донатона дошёл до нуля!' });
          this.stop(); // ноль — тикать бессмысленно, пока не добавят времени
        }
      }
    }, 1000);
  }
  stop() {
    // гасим только тик: опрос источников НЕ трогаем — донат-алерты живут
    // независимо от тумблера таймера (webhook тоже никогда не закрывали) (№4)
    if (this._tick) clearInterval(this._tick);
    this._tick = null;
  }

  // ---------- донаты ----------
  /** Источник из ключа дедупа ('src-donatex-123' → 'donatex'); пусто, если ключ не канонический. */
  _sourceOf(id) {
    const s = String(id ?? '');
    return s.startsWith('src-') ? s.slice(4).split('-')[0] : '';
  }

  /** Донат от источника (id — уникальный ключ источника). Возвращает true, если новый. */
  addDonation({ id, amount, currency = 'RUB', name = '', message = '', source = '' }) {
    if (!id || this._seen.has(id)) return false;
    this._seen.add(id);
    if (this._seen.size > SEEN_MAX) this._seen.delete(this._seen.values().next().value); // самых старых под нож
    const rub = toRub(amount, currency);
    this._state.totalRub = Math.round((this._state.totalRub + rub) * 100) / 100;
    this.saveNow();
    const perHour = pricePerHourOf(this.cfg());
    this.logs?.events?.push?.({
      kind: 'донат',
      channel: null,
      text: `💰 ${name || 'кто-то'} — ${rub}₽ (+${Math.floor((rub * 3600) / perHour)} сек таймеру)${message ? `: ${message.slice(0, 80)}` : ''}`,
    });
    this.push(true);
    // 🧩 модули узнают о донате: хук 'donation'. Дубль сюда не доходит (дедуп выше),
    // канал донату неизвестен (источники пер-аккаунтные) — broadcaster_user_id в
    // payload нет: api.channel у модуля = null, api.say() фолбэчит на основной
    // канал менеджера. return false из хука ничего не блокирует — донат уже
    // зачислен, хук только уведомление. Сбой модулей не должен ронять таймер.
    try {
      this.modules?.dispatch?.('donation', {
        id,
        source: source || this._sourceOf(id),
        amount: rub,                          // приведено к ₽ (в них живёт таймер)
        currency: 'RUB',
        originalAmount: Number(amount) || 0,   // как пришло от источника
        originalCurrency: String(currency || 'RUB'),
        user: name,
        login: name ? String(name).toLowerCase() : '',
        message,
        at: Date.now(),
      })?.catch?.(() => {});
    } catch { /* тихо */ }
    // 💰 перехват для алертов донатов (index.js вешает сюда DonateAlerts.handle);
    // try/catch — алерты не должны ронять таймер, дубль сюда не доходит
    try { this.onDonation?.({ id, amount: rub, currency: 'RUB', name, message }); } catch { /* тихо */ }
    return true;
  }

  /** Ручное добавление/списание времени (сек; может быть отрицательным). */
  addManualSec(sec) {
    const n = Math.round(Number(sec) || 0);
    if (!n) return { error: 'ноль секунд — не считается' };
    this._state.manualSec += n;
    this.saveNow();
    this.push(true);
    if (n > 0 && this.secondsLeft() > 0 && !this._tick) this.start();
    return { ok: true };
  }

  /**
   * Установить оставшееся время РОВНО n сек (для панели: поля ч/мин/сек).
   * Тикающий таймер — сдвигом manualSec (донаты не откатываются), пауза — напрямую в pausedAtSec.
   */
  setRemainingSec(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0));
    const delta = n - this.secondsLeft();
    if (!delta) return { ok: true };
    if (this._state.running && this._state.startedAt) this._state.manualSec += delta;
    else this._state.pausedAtSec = n;
    this.saveNow();
    this.push(true);
    if (this._state.running && n > 0 && !this._tick) this.start();
    return { ok: true };
  }

  /** Ручной донат из панели (считается как обычный, но отдельный id). */
  addManualDonation({ amount, name = 'вручную' }) {
    const rub = toRub(amount);
    if (!rub) return { error: 'сумма должна быть больше нуля' };
    return this.addDonation({ id: donationKey('manual', `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`), amount: rub, currency: 'RUB', name, source: 'manual' });
  }

  // ---------- опрос источников ----------
  /** Опрос источников стартует при любом тумблере таймера: сами донаты и алерты
   *  НЕ зависят от donaTimer.enabled — это настройки donations.* (№4). */
  startPolling() {
    if (this._poll) return;
    this._poll = setInterval(() => this.pollSources().catch(() => {}), 15_000);
    this.pollSources().catch(() => {});
  }
  stopPolling() {
    if (this._poll) clearInterval(this._poll);
    this._poll = null;
  }

  /**
   * Метка старта текущего эфира (ближайший из живых каналов по live-трекеру) —
   * для фильтра оффлайновых донатов DA/DonatePay. null — эфира нет или трекер
   * не передан: в этом случае по времени НЕ фильтруем (№7).
   */
  _liveStartedAt() {
    const snap = this.live?.snapshot?.() ?? {};
    let min = null;
    for (const v of Object.values(snap)) {
      if (!v?.live || !v.startedAt) continue;
      if (min === null || v.startedAt < min) min = v.startedAt;
    }
    return min;
  }

  async pollSources() {
    const sc = this.srcCfg();
    if (sc.donatex?.enabled && sc.donatex?.token) await this._pollDonatex(sc.donatex.token).catch(() => {});
    // da: OAuth-подключение приоритетнее; легаси-ключ — фолбэк (один из двух)
    if (sc.da?.enabled && (String(sc.da.accessToken || '').trim() || sc.da?.token)) await this._pollDa().catch(() => {});
    // DonatePay пускает не чаще 1 запроса в 20 сек — опрашиваем его через раз (раз в 30 сек)
    if (sc.donatepay?.enabled && sc.donatepay?.token && Date.now() - (this._dpPolledAt || 0) >= 20_000) {
      this._dpPolledAt = Date.now();
      await this._pollDonatepay(sc.donatepay.token).catch(() => {});
    }
  }

  /**
   * Ручная проверка ОДНОГО источника (кнопка «🔌 Проверить»: Настройки → 💰 Донаты).
   * Один запрос к API сервиса — БЕЗ addDonation, seen-дедупа и интервалов:
   * статус таймера и счётчики не трогаем, это только человеческий ответ панели
   * о живости подключения. Возвращает { ok, text } либо { error }.
   */
  async testSource(source) {
    const key = String(source ?? '').toLowerCase();
    const title = DONATION_SOURCE_TITLES[key];
    if (!title) return { error: 'неизвестный источник — выбери карточку сервиса' };
    // DA авторизуется OAuth-потоком: access-токен из настроек, легаси-ключ — фолбэк
    const daOauth = key === 'da' ? String(this.srcCfg().da?.accessToken || '').trim() : '';
    const token = String(this.srcCfg()[key]?.token ?? '').trim();
    if (key === 'da' ? (!daOauth && !token) : !token) {
      return { error: key === 'da'
        ? 'DonationAlerts: не подключён — заполни Client ID/Secret в карточке и нажми «🔌 Подключить DonationAlerts»'
        : `${title}: токен не указан — заполни карточку и нажми «Сохранить»` };
    }
    let list;
    try {
      list = key === 'donatex' ? await this._fetchDonatex(token)
        : key === 'da' ? await this._daFetchDonations()
        : await this._fetchDonatepay(token);
    } catch (e) {
      // DA больше не принимает старые ключи — 401/403 это не «скопируй целиком», а «подключи по кнопке»
      const code = /HTTP (40[13])/.exec(String(e?.message ?? ''))?.[0];
      if (key === 'da' && code) {
        return { error: `${title}: токен отклонён (${code}) — сервис перешёл на OAuth, старые API-ключи не работают. Нажми «🔌 Подключить DonationAlerts» в карточке` };
      }
      return { error: humanizeSourceError(title, e) };
    }
    if (!list.length) return { ok: true, text: `${title} отвечает, токен принят — донатов пока не нашлось` };
    // «последний» = самый поздний по времени; времени нет (donatex) — верим порядку ленты
    const timed = list.filter((d) => d.at != null);
    const last = timed.length ? timed.reduce((a, b) => (b.at > a.at ? b : a)) : list[0];
    const rub = toRub(last.amount, last.currency);
    return { ok: true, text: `последний донат: ${rub} ₽ от ${last.name || 'кого-то'}${last.at != null ? ` (${agoText(last.at)})` : ''}` };
  }

  // Опрос = загрузка+парсинг (_fetch*) + зачисление (_poll*). Разделение нужно
  // testSource: проверка парсит тот же ответ сервису, но донаты НЕ зачисляет.

  /** DonateX: список CurrentStream-донатов → нормализованные записи. */
  async _fetchDonatex(token) {
    const r = await this.fetcher('https://donatex.gg/api/v1/donations?skip=0&take=25&period=CurrentStream&hideTest=false', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) throw new Error(`donatex HTTP ${r.status}`);
    const list = await r.json().catch(() => []);
    return (Array.isArray(list) ? list : []).map((d) => ({
      id: d.id,
      amount: Number(d.amountInRub ?? d.amount) || 0,
      currency: d.amountInRub != null ? 'RUB' : (d.currency || 'RUB'),
      name: d.username || '',
      message: d.message || '',
      at: null, // API не отдаёт время доната — порядок ленты и есть свежесть
    }));
  }

  async _pollDonatex(token) {
    this._ingest('donatex', await this._fetchDonatex(token));
  }

  /**
   * Зачисление ленты источника. Ленты отдают «последние 25» / «текущий стрим» целиком,
   * поэтому ПЕРВЫЙ опрос источника на чистом листе (старт бота без seen-ключей этого
   * источника или старт эфира, очистивший seen) только запоминает всё, что уже было,
   * и ничего не зачисляет — иначе старые донаты разом сыпались в ленту и таймер.
   * Исключение: донат со временем ПОСЛЕ старта текущего эфира — он настоящий, зачисляем.
   * Дальше — как раньше: новые id зачисляются, оффлайновые (до старта эфира) — мимо (№7).
   */
  _ingest(source, list) {
    const prefix = donationKey(source, '');
    const primed = this._primed.has(source) || [...this._seen].some((k) => k.startsWith(prefix));
    const since = this._liveStartedAt();
    for (const d of list) {
      const id = donationKey(source, d.id);
      if (this._seen.has(id)) continue;
      const afterStart = since !== null && d.at !== null && d.at >= since;
      const beforeStart = since !== null && d.at !== null && d.at < since;
      if (beforeStart || (!primed && !afterStart)) {
        this._seen.add(id); // старое: запомнили без зачисления
        continue;
      }
      this.addDonation({ id, amount: d.amount, currency: d.currency, name: d.name, message: d.message, source });
    }
    if (this._seen.size > SEEN_MAX) {
      for (const k of [...this._seen].slice(0, this._seen.size - SEEN_MAX)) this._seen.delete(k);
    }
    if (!primed) this.saveNow(); // запомненное переживает рестарт
    this._primed.add(source);
  }

  /** DonationAlerts: лента последних донатов (время — «YYYY-MM-DD HH:MM:SS» UTC). */
  async _fetchDa(token) {
    const r = await this.fetcher('https://www.donationalerts.com/api/v1/alerts/donations?limit=25', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) throw new Error(`DA HTTP ${r.status}`);
    const j = await r.json().catch(() => null);
    return (j?.data ?? []).map((d) => ({
      id: d.id,
      amount: Number(d.amount) || 0,
      currency: d.currency || 'RUB',
      name: d.username || '',
      message: d.message || '',
      at: parseDonationTime(d?.created_at),
    }));
  }

  async _pollDa() {
    // лента «последние 25»: оффлайновые донаты (до старта эфира) и всё старое на первом опросе — мимо (_ingest)
    this._ingest('da', await this._daFetchDonations());
  }

  // ---------- OAuth DonationAlerts (Authorization Code flow, по образцу vod.js) ----------

  /** Приложение DA настроено (Client ID/Secret из кабинета donationalerts.com). */
  daHasCredentials() {
    const da = this.srcCfg().da ?? {};
    return Boolean(String(da.clientId || '').trim() && String(da.clientSecret || '').trim());
  }

  /** Redirect URI — его юзер заранее вписывает в кабинете DA (редактируется и после создания приложения). */
  daRedirectUri(port) {
    return `http://localhost:${port}${DA_REDIRECT_PATH}`;
  }

  /** Сборка authorize-URL (кнопка «🔌 Подключить»): state одноразовый, от CSRF. */
  beginDaAuth(port) {
    const da = this.srcCfg().da ?? {};
    const state = randomUUID();
    this._daPendingState = state;
    const params = new URLSearchParams({
      client_id: String(da.clientId ?? '').trim(),
      redirect_uri: this.daRedirectUri(port),
      response_type: 'code',
      scope: DA_SCOPES,
      state,
    });
    return `${DA_AUTHORIZE_URL}?${params.toString()}`;
  }

  /** PRE-FLIGHT роута «🔌 Подключить»: гоняет daCredentialsProbe на её Client ID/Secret
   *  ДО authorize-редиректа (server.js). invalid_client → {ok:false,error}, остальное — {ok:true}. */
  async daProbeCredentials(port) {
    const da = this.srcCfg().da ?? {};
    return daCredentialsProbe(this.fetcher, da.clientId, da.clientSecret, this.daRedirectUri(port));
  }

  /** Сверка state коллбэка: ровно один выстрел на один beginDaAuth. */
  checkDaState(state) {
    if (this._daPendingState == null || state !== this._daPendingState) return false;
    this._daPendingState = null; // потрачено
    return true;
  }

  /** Персист настроек наружу (вешает index.js: saveJson(SETTINGS_FILE, settings)). */
  setSettingsSave(fn) { this._saveSettings = fn; }
  saveSettingsNow() { try { this._saveSettings?.(); } catch { /* диск — не причина ронять донаты */ } }

  /** Логин юзера DA (GET /api/v1/user/oauth) — для вывески «подключено как …». Сбой молчит. */
  async _daFetchLogin(accessToken) {
    try {
      const r = await this.fetcher(DA_USER_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      const d = j?.data ?? {};
      return String(d.username || d.code || d.name || '').trim().slice(0, 60) || null;
    } catch { return null; }
  }

  /** Применение ответа /oauth/token: токены живут в settings.donations.da
   *  (в data/settings.json; панели наружу не отдаются — stripDaTokensForPanel). */
  async #daApplyTokens(json, { fetchLogin = false } = {}) {
    const da = this.srcCfg().da ??= {};
    da.accessToken = String(json.access_token || '').slice(0, 4096);
    if (json.refresh_token) da.refreshToken = String(json.refresh_token).slice(0, 4096);
    da.expiresAt = Date.now() + (Number(json.expires_in) || 3600) * 1000;
    if (fetchLogin) {
      const login = await this._daFetchLogin(da.accessToken);
      if (login) da.userLogin = login;
    }
    this._daRefreshCooldown = null;
    this.saveSettingsNow();
    return { accessToken: da.accessToken, refreshToken: da.refreshToken ?? null, expiresAt: da.expiresAt, userLogin: da.userLogin ?? null };
  }

  /** Обмен code → токены (Authorization Code grant). Коллбэк server.js зовёт сразу после разрешения. */
  async daExchangeCode(code, port) {
    const da = this.srcCfg().da ?? {};
    const body = new URLSearchParams({
      client_id: String(da.clientId ?? '').trim(),
      client_secret: String(da.clientSecret ?? '').trim(),
      code: String(code ?? ''),
      grant_type: 'authorization_code',
      redirect_uri: this.daRedirectUri(port),
    });
    const res = await this.fetcher(DA_TOKEN_URL, { method: 'POST', body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(`DonationAlerts не обменял код на токен: ${json?.error_description || json?.message || json?.error || `HTTP ${res.status}`}`);
      e.permanent = true;
      throw e;
    }
    return this.#daApplyTokens(json, { fetchLogin: true });
  }

  /** Refresh-грант. Умерший refresh не долбит /oauth/token каждые 15 сек опроса —
   *  кулдаун 10 минут, между ними честная подсказка «переподключи по кнопке». */
  async daRefresh() {
    const da = this.srcCfg().da ?? {};
    if (!da.refreshToken) {
      const e = new Error('DonationAlerts: нет refresh-токена — нажми «🔌 Подключить DonationAlerts» в панели (Настройки → 💰 Донаты)');
      e.permanent = true;
      throw e;
    }
    if (this._daRefreshCooldown && Date.now() < this._daRefreshCooldown) {
      const e = new Error('DonationAlerts: обновление токена недавно не вышло — переподключи по кнопке «🔌 Подключить DonationAlerts» в панели');
      e.permanent = true;
      throw e;
    }
    const body = new URLSearchParams({
      client_id: String(da.clientId ?? '').trim(),
      client_secret: String(da.clientSecret ?? '').trim(),
      grant_type: 'refresh_token',
      refresh_token: String(da.refreshToken),
      scope: DA_SCOPES,
    });
    const res = await this.fetcher(DA_TOKEN_URL, { method: 'POST', body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      this._daRefreshCooldown = Date.now() + 10 * 60_000;
      const hint = /invalid|expired|revoked/i.test(String(json?.error ?? json?.message ?? ''))
        ? ' — похоже, подключение отозвано: нажми «🔌 Подключить DonationAlerts» в панели заново'
        : '';
      const e = new Error(`DonationAlerts: не удалось обновить токен (${json?.error_description || json?.message || `HTTP ${res.status}`})${hint}`);
      e.permanent = true;
      throw e;
    }
    return this.#daApplyTokens(json);
  }

  /**
   * Донаты DA с той авторизацией, что есть: OAuth access-токен в приоритете,
   * легаси-ключ — фолбэк. 401 на OAuth → refresh → один повтор; умерший refresh
   * с живым легаси-ключом молча уходит на легаси (webhook двойного зачисления не даёт).
   */
  async _daFetchDonations() {
    const da = this.srcCfg().da ?? {};
    const oauth = String(da.accessToken || '').trim();
    if (oauth) {
      try {
        return await this._fetchDa(oauth);
      } catch (e) {
        if (!/^DA HTTP 401/.test(String(e?.message ?? ''))) throw e;
        try {
          const fresh = await this.daRefresh();
          return await this._fetchDa(fresh.accessToken);
        } catch (e2) {
          const legacy = String(da.token || '').trim();
          if (legacy) return this._fetchDa(legacy);
          throw e2;
        }
      }
    }
    const legacy = String(da.token || '').trim();
    if (!legacy) throw new Error('DonationAlerts: не подключён — нажми «🔌 Подключить DonationAlerts» (Настройки → 💰 Донаты)');
    return this._fetchDa(legacy);
  }

  /** Статус подключения для панели (по образцу vod.state(): секреты наружу не светим). */
  daConnectionStatus() {
    const da = this.srcCfg().da ?? {};
    const connected = Boolean(String(da.accessToken || '').trim());
    const expiresAt = Number(da.expiresAt) || null;
    return {
      configured: this.daHasCredentials(),
      connected,
      login: connected ? (String(da.userLogin || '') || null) : null,
      expiresAt: connected && expiresAt ? expiresAt : null,
      daysLeft: connected && expiresAt ? Math.floor((expiresAt - Date.now()) / 86_400_000) : null,
    };
  }

  /** DonatePay: транзакции (время — unix-сек или строка), donation/success считается донатом. */
  async _fetchDonatepay(token) {
    const r = await this.fetcher(`https://donatepay.ru/api/v1/transactions?access_token=${encodeURIComponent(token)}&limit=25&sort=d-desc`);
    if (!r.ok) throw new Error(`DonatePay HTTP ${r.status}`);
    const j = await r.json().catch(() => null);
    return (j?.data ?? []).filter((d) => d?.status === 'success' || d?.type === 'donation').map((d) => ({
      id: d.id,
      amount: Number(d.amount ?? d.sum) || 0,
      currency: d.currency || 'RUB',
      name: d.username ?? d.vars?.name ?? '',
      message: d.comment ?? '',
      at: parseDonationTime(d?.created_at ?? d?.createdAt),
    }));
  }

  async _pollDonatepay(token) {
    this._ingest('donatepay', await this._fetchDonatepay(token)); // оффлайновые и старые — мимо (_ingest)
  }

  // ---------- состояние для панели/оверлея ----------
  state() {
    const cfg = this.cfg();
    return {
      enabled: cfg.enabled === true,
      running: this._state.running,
      secondsLeft: this.secondsLeft(),
      endsAt: this.endsAt(), // точный момент нуля (мс) — оверлей тикает от него, ровно
      serverNow: Date.now(), // часы бота: оверлей на другом ПК поправит разницу часов
      totalRub: this._state.totalRub,
      label: cfg.label ?? 'стрим закончится через',
      footer: cfg.footer ?? `продлить стрим: {price}₽ за час`
        .replaceAll('{price}', String(pricePerHourOf(cfg))),
      accent: cfg.accent ?? '#ff5a4d',
      objects: Array.isArray(cfg.objects) ? cfg.objects : [],
      // флаг «не показывать на общем оверлее» (запрос хозяйки): страница /overlay
      // гасит виджет по нему, страница /dtimer (отдельный OBS-источник) игнорирует.
      // Едет и в /api/state, и в SSE-пуш kind=donatimer — оба собираются из state()
      hideOnOverlay: cfg.hideOnOverlay === true,
      // база (стартовое время, сек) и факт эфира: оверлею этого хватает, чтобы
      // вне эфира с нулёвым остатком показать базу вместо нечестных нулей
      baseSec: Math.max(0, Math.round(Number(cfg.baseMinutes ?? 0) || 0)) * 60
        + Math.max(0, Math.round(Number(cfg.baseSeconds ?? 0) || 0)),
      live: this.anyLive(),
      // 💰 статус OAuth-подключения DonationAlerts (карточка в Настройках → 💰 Донаты);
      // секретов нет — только configured/connected/логин/срок
      daOAuth: this.daConnectionStatus(),
    };
  }

  /**
   * Webhook доната (быстрый канал рядом с опросом 15с; опрос не отключается).
   * source — ключ источника ('donatex' | 'da' | 'donatepay'), секрет берётся
   * из настроек (donations[source].webhookSecret), в коде не хардкодится.
   * Ключ дедупа — donationKey: тот же, что у опроса, один донат обоими путями
   * считается один раз. Тумблер donaTimer.enabled НЕ гейтит приём донатов:
   * это независимые настройки donations.* — алерты и чат-дубли живут (№4).
   * Возвращает { ok, added } или { error }.
   */
  handleWebhook({ source = '', rawBody, signature } = {}) {
    const sc = this.srcCfg();
    const secret = String(sc[source]?.webhookSecret || '');
    if (!verifyWebhookSignature(rawBody, secret, signature)) return { error: 'bad signature' };
    let j;
    try { j = JSON.parse(rawBody); } catch { return { error: 'bad json' }; }
    const list = Array.isArray(j)
      ? j
      : (j && j.donation ? [j.donation] : (Array.isArray(j?.donations) ? j.donations : [j ?? {}]));
    let added = 0;
    for (const d of list) {
      const rub = Number(d?.amountInRub);
      const id = String(d?.id ?? d?.donation_id ?? d?.txid ?? d?.transaction_id ?? '');
      if (!id) continue;
      const isNew = this.addDonation({
        id: donationKey(source, id),
        amount: rub || Number(d?.amount ?? d?.sum ?? 0),
        currency: rub ? 'RUB' : (d?.currency || 'RUB'),
        name: String(d?.username ?? d?.name ?? d?.user ?? d?.nickname ?? d?.vars?.name ?? ''),
        message: String(d?.message ?? d?.comment ?? d?.msg ?? ''),
        source,
      });
      if (isNew) added++;
    }
    return { ok: true, added };
  }

  /** Пуш в оверлей (kind: 'donatimer'). */
  push(force = false) {
    if (this.cfg().enabled !== true) return;
    overlay.push({ kind: 'donatimer', force, ...this.state() });
  }
}
