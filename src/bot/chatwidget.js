// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 💬 Чат-виджет: сообщения чата поверх стрима (отдельная страница /chat).
 *
 * Стиль — по образцу StreamElements-виджета: чип юзера с цветом роли,
 * тёмный бабл сообщения, у сабов летает призрак, сообщения вплетаются паутинками.
 *
 * Фильтры: лимит сообщений и скрытие по таймеру — на самой странице;
 * здесь — что пропускать в оверлей (enabled/игноры/команды) и сборка payload:
 * текст режется на безопасные куски (text|emote), страница строит DOM без innerHTML.
 */
import fs from 'node:fs';
import path from 'node:path';
import { overlay } from './alerts.js';
import { httpRequest } from './proxy.js';
import { DATA_DIR } from '../store.js';

/** Кеш списка 7TV-смайлов на диске: переживает перезапуск, обновляется на старте стрима. */
export const SEVEN_CACHE_FILE = () => path.join(DATA_DIR, 'seventv-cache.json');

export function sevenUrl(id) {
  return `https://cdn.7tv.app/emote/${encodeURIComponent(String(id).slice(0, 40))}/2x.webp`;
}

/** Читает кеш: { bc, savedAt, emotes: [[name, id], …] } → Map(name → url) или null (нет/битый/чужой канал). */
export function loadSevenCache(bc, file = SEVEN_CACHE_FILE()) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || String(j.bc ?? '') !== String(bc ?? '') || !Array.isArray(j.emotes)) return null;
    const map = new Map();
    for (const e of j.emotes) {
      if (Array.isArray(e) && e[0] && e[1]) map.set(String(e[0]).slice(0, 60), sevenUrl(e[1]));
    }
    return { map, savedAt: Number(j.savedAt) || 0 };
  } catch { return null; }
}

export function saveSevenCache(bc, pairs, file = SEVEN_CACHE_FILE()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, bc: String(bc ?? ''), savedAt: Date.now(), emotes: pairs }));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/** Санитайз цвета ника из EventSub: Twitch отдаёт #rrggbb или '' (дефолтный). */
export function sanitizeHexColor(v) {
  const s = String(v ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : '';
}

/** Относительная яркость sRGB (WCAG): #rrggbb → 0…1. */
export function relLum(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ''));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const ch = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch((n >> 16) & 255) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255);
}

/**
 * Цвет текста ника: личный цвет юзера Twitch, если он читается на фоне чипа
 * (контраст < 2 — слился с фоном/слишком тёмный на тёмном) — фолбэк на цвет темы.
 */
export function nickTextColor(userColor, chipBg, fallback) {
  if (!sanitizeHexColor(userColor)) return fallback;
  const a = relLum(userColor);
  const b = relLum(chipBg);
  if (a === null || b === null) return fallback;
  const hi = Math.max(a, b), lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05) < 2 ? fallback : userColor;
}

/** Приоритет бейджей ролей для чипа (subscriber не нужен — саб уже отмечен звёздочкой темы). */
export const BADGE_PRIORITY = ['broadcaster', 'lead_moderator', 'moderator', 'vip', 'artist'];

/** из badges EventSub ([{id}|{set_id}|{setId}]) → топ-2 по приоритету, [{id}]. */
export function pickBadges(badges = []) {
  const ids = new Set((Array.isArray(badges) ? badges : [])
    .map((b) => b?.id || b?.set_id || b?.setId).filter(Boolean));
  return BADGE_PRIORITY.filter((id) => ids.has(id)).slice(0, 2).map((id) => ({ id }));
}

/** Кеш иконок глобальных бейджей Twitch (id → url); вынесен на модуль для самотеста. */
export const badgeIcons = new Map();
/** Все версии бейджей «set/version» → {url, title}: глобальные + канала (сабки по стажу). Для своих виджетов. */
export const badgeVersions = new Map();

/** Бейдж конкретной версии: сначала точная (канал перекрывает глобальный), потом любая версия набора. */
export function badgeInfo(set, version = '1') {
  const exact = badgeVersions.get(`${set}/${version}`);
  if (exact) return exact;
  const url = badgeIcons.get(set);
  return url ? { url, title: set } : null;
}

/** Helix-наборы бейджей → badgeVersions (url покрупнее, title). */
export function storeBadgeVersions(sets = []) {
  for (const set of (Array.isArray(sets) ? sets : [])) {
    if (!set?.set_id) continue;
    for (const v of (Array.isArray(set.versions) ? set.versions : [])) {
      const url = v?.image_url_2x || v?.image_url_1x || v?.image_url_4x;
      if (typeof url === 'string' && url) badgeVersions.set(`${set.set_id}/${v?.id ?? ''}`, { url, title: String(v?.title ?? set.set_id).slice(0, 80) });
    }
  }
}

/** /me у Twitch: текст «\u0001ACTION …\u0001» (фрагменты — уже без обёртки). */
export function isActionText(text) {
  return /^\u0001ACTION /.test(String(text ?? ''));
}

/** Ссылки для payload: только те бейджи сообщения, что есть в кеше. */
export function badgeUrlsFor(ids = []) {
  const out = {};
  for (const { id } of ids) {
    const u = badgeIcons.get(id);
    if (u) out[id] = u;
  }
  return out;
}

/** Из versions бейджа (Helix) выбрать url: сначала версия «1», внутри — предпочтение svg. */
export function pickBadgeUrl(versions = {}) {
  const keys = Object.keys(versions).filter((k) => versions[k]);
  const ordered = keys.includes('1') ? ['1', ...keys.filter((k) => k !== '1')] : keys;
  for (const k of ordered) {
    const v = versions[k] ?? {};
    const svg = [v.image_url_4x, v.image_url_2x, v.image_url_1x]
      .find((u) => typeof u === 'string' && u.includes('.svg'));
    if (svg) return svg;
  }
  for (const k of ordered) {
    const v = versions[k] ?? {};
    const u = v.image_url_4x || v.image_url_2x || v.image_url_1x;
    if (typeof u === 'string' && u) return u;
  }
  return null;
}

/** 7TV: имя смайла → url картинки (глобальный набор + набор канала; чувствительно к регистру). */
export const sevenTv = { map: new Map() };

/** Роль юзера по бейджам EventSub (channel.chat.message): broadcaster → mod → vip → sub → all. */
export function chatRole(m = {}, broadcasterId = '') {
  if (m?.chatter_user_id && broadcasterId && String(m.chatter_user_id) === String(broadcasterId)) return 'broadcaster';
  const sets = new Set((m?.badges ?? []).map((b) => b?.set_id || b?.setId || b?.id).filter(Boolean));
  if (sets.has('broadcaster')) return 'broadcaster';
  if (sets.has('moderator') || sets.has('lead_moderator')) return 'mod';
  if (sets.has('vip')) return 'vip';
  if (sets.has('subscriber') || sets.has('founder')) return 'sub';
  return 'all';
}

export class ChatWidget {
  constructor({ settings, helix = null, log = () => {} } = {}) {
    this.settings = settings; // живой объект: settings.chatWidget
    this.helix = helix;      // Helix бота — глобальные бейджи (лениво, раз в 24ч)
    this.log = log;
    this._badgesAt = 0;
    this._badgesBusy = null;
    this._badgesWarned = false;
    this._sevenTimer = null;
    this._sevenRetry = null;
    this._sevenBc = '';
    this._sevenFails = 0;
    this._sevenLog = (msg, lvl) => this.log(msg, lvl); // до startSevenTv (кнопка в панели без канала)
    this._chanBadges = new Map(); // broadcasterId → когда скачали бейджи канала
    this.customSink = null;       // index.js: (m, broadcasterId) => свои чат-виджеты (/chatw/…)
  }

  cfg() { return this.settings?.chatWidget ?? {}; }

  /** Список игноров (ники через запятую, регистр не важен). */
  ignored() {
    return String(this.cfg().ignoredUsers ?? '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  }

  /**
   * Чат-сообщение EventSub → (может быть) пуш в оверлей.
   * Возвращает true, если сообщение уехало на страницу /chat.
   */
  handleChat(m = {}, broadcasterId = '') {
    const cfg = this.cfg();
    const custom = cfg.customEnabled === true; // 💬 свои виджеты (/chatw/…) — отдельный тумблер
    if (cfg.enabled !== true && !custom) return false;
    const login = String(m?.chatter_user_login ?? '').toLowerCase();
    if (this.ignored().includes(login)) return false;
    const rawText = String(m?.message?.text ?? '');
    const isAction = isActionText(rawText);
    const text = isAction ? rawText.replace(/^\u0001ACTION /, '') : rawText;
    if (cfg.hideCommands !== false && text.startsWith('!')) return false;
    this.ensureBadges(broadcasterId).catch(() => {}); // лениво, раз в 24ч; первые сообщения кеша ещё не ждут
    if (custom && typeof this.customSink === 'function') {
      try { this.customSink(m, broadcasterId); } catch (e) { this.log(`свои чат-виджеты: сообщение не прошло (${e?.message ?? e})`, 'warn'); }
    }
    if (cfg.enabled !== true) return false;
    const badges = pickBadges(m?.badges); // топ-2 ролей в приоритете broadcaster>mod>vip>artist
    overlay.push({
      kind: 'chat',
      msgId: String(m?.message_id ?? '').slice(0, 64), // для удаления модером (channel.chat.message_delete)
      userId: String(m?.chatter_user_id ?? '').slice(0, 40), // для бана/таймаута (clear_user_messages)
      isAction, // /me — курсивом (страница это уже умеет)
      user: String(m?.chatter_user_name ?? m?.chatter_user_login ?? login).slice(0, 40),
      login,
      role: chatRole(m, broadcasterId),
      color: sanitizeHexColor(m?.color), // личный цвет ника юзера из Twitch ('' = дефолтный)
      badges,
      badgeUrls: badgeUrlsFor(badges), // только те, что есть в кеше глобального набора
      sub: (m?.badges ?? []).some((b) => b?.set_id === 'subscriber' || b?.setId === 'subscriber' || b?.id === 'subscriber'),
      parts: buildParts(m?.message),
    });
    return true;
  }

  /** Удаления в чате → встроенная страница /chat (сообщение / все юзера / всё). */
  pushDelete({ msgId = '', userId = '', all = false } = {}) {
    if (this.cfg().enabled !== true) return;
    overlay.push({ kind: 'chatdel', msgId: String(msgId ?? '').slice(0, 64), userId: String(userId ?? '').slice(0, 40), all: all === true });
  }

  /**
   * Глобальные бейджи Twitch (Helix GET /chat/badges/global): кеш на 24ч, сбой — живём со старым.
   * С broadcasterId и включёнными своими виджетами — ещё бейджи канала (сабки по стажу), тоже раз в 24ч.
   */
  ensureBadges(broadcasterId = '') {
    if (!this.helix) return Promise.resolve();
    const bc = String(broadcasterId || '');
    if (bc && this.cfg().customEnabled === true && Date.now() - (this._chanBadges.get(bc) ?? 0) > 24 * 3600_000) {
      this._chanBadges.set(bc, Date.now()); // сразу: сбой не повторяем на каждом сообщении
      void this.helix.call('GET', `/chat/badges?broadcaster_id=${encodeURIComponent(bc)}`)
        .then((r) => storeBadgeVersions(r?.data))
        .catch(() => { /* без бейджей канала — глобальные остаются */ });
    }
    if (badgeIcons.size && Date.now() - this._badgesAt < 24 * 3600_000) return Promise.resolve();
    if (this._badgesBusy) return this._badgesBusy;
    this._badgesBusy = (async () => {
      try {
        // Helix отдаёт data: [{ set_id, versions: [{ id, image_url_1x/2x/4x }] }]
        const r = await this.helix.call('GET', '/chat/badges/global');
        const sets = Array.isArray(r?.data) ? r.data : [];
        // глобальные версии — не поверх бейджей канала (у канала свои сабки)
        const chan = new Map(badgeVersions);
        storeBadgeVersions(sets);
        for (const [k, v] of chan) badgeVersions.set(k, v);
        for (const set of sets) {
          if (!set?.set_id) continue;
          const versions = {};
          for (const v of (Array.isArray(set.versions) ? set.versions : [])) {
            versions[String(v?.id ?? '')] = {
              image_url_1x: v?.image_url_1x, image_url_2x: v?.image_url_2x, image_url_4x: v?.image_url_4x,
            };
          }
          const url = pickBadgeUrl(versions);
          if (url) badgeIcons.set(String(set.set_id), url);
        }
        const n = badgeIcons.size;
        if (n) {
          this._badgesAt = Date.now();
          this._badgesWarned = false;
          this.log(`Значки Twitch: ${n} глобальных бейджей в кеше (значки ролей на чипах)`, 'info');
        } else {
          this.log('Значки Twitch: пустой набор от Helix — бейджи не показываем', 'warn');
          this._badgesWarned = true; // не спамить на каждом сообщении
        }
      } catch {
        // Helix молчит — без бейджей (или со старым кешем), не падаем
        if (!this._badgesWarned) { this.log('Бейджи Twitch не скачались — значки ролей не показываются, повтор на след. сообщениях', 'warn'); this._badgesWarned = true; }
      } finally { this._badgesBusy = null; }
    })();
    return this._badgesBusy;
  }

  /**
   * 7TV: глобальный набор + набор канала → sevenTv.map (имя → url картинки).
   * Список кешируется на диск (data/seventv-cache.json):
   *   • есть кеш этого канала → берём его сразу, в сеть не ходим; обновление — на старте стрима
   *     (refreshSevenTvOnStream) или кнопкой в панели;
   *   • кеша нет → качаем при старте (ретраи с нарастающей паузой, макс 3) и раз в 30 мин, пока не выйдет.
   * Недоступен и кеша нет — пустая карта, остальной чат работает.
   */
  startSevenTv({ broadcasterId = '', log = () => {}, cacheFile } = {}) {
    this.stopSevenTv();
    this._sevenBc = String(broadcasterId || '');
    this._sevenLog = log;
    this._sevenFails = 0;
    this._sevenCacheFile = cacheFile || SEVEN_CACHE_FILE();
    const cached = loadSevenCache(this._sevenBc, this._sevenCacheFile);
    if (cached && cached.map.size) {
      sevenTv.map = cached.map;
      const when = cached.savedAt ? new Date(cached.savedAt).toLocaleString('ru-RU') : '?';
      this._sevenLog(`7TV: ${cached.map.size} смайликов из кеша (от ${when}) — обновлю на старте стрима`, 'info');
      return;
    }
    this._startSevenPolling();
  }

  _startSevenPolling() {
    if (this._sevenTimer) clearInterval(this._sevenTimer);
    this._sevenTimer = setInterval(() => { void this._refreshSevenTv(); }, 30 * 60_000);
    this._sevenTimer.unref?.();
    void this._refreshSevenTv();
  }

  /** Старт стрима (или кнопка в панели): перекачать список 7TV; не вышло — работаем по кешу. */
  refreshSevenTvNow() {
    if (this._sevenRetry) { clearTimeout(this._sevenRetry); this._sevenRetry = null; }
    this._sevenFails = 0;
    return this._refreshSevenTv();
  }

  stopSevenTv() {
    if (this._sevenTimer) { clearInterval(this._sevenTimer); this._sevenTimer = null; }
    if (this._sevenRetry) { clearTimeout(this._sevenRetry); this._sevenRetry = null; }
  }

  async _refreshSevenTv() {
    const bc = this._sevenBc;
    const sources = [
      { url: 'https://7tv.io/v3/emote-sets/global', pick: (j) => j?.emotes },
      ...(bc ? [{ url: `https://7tv.io/v3/users/twitch/${encodeURIComponent(bc)}`, pick: (j) => j?.emote_set?.emotes }] : []),
    ];
    try {
      const fresh = new Map();
      const pairs = [];
      for (const s of sources) { // канал перекрывает глобальные имена
        const r = await httpRequest(s.url, { proxy: this.settings?.proxy, timeoutMs: 10_000 });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const emotes = s.pick(JSON.parse(r.body));
        for (const e of (Array.isArray(emotes) ? emotes : [])) {
          if (e?.name && e?.id) {
            const name = String(e.name).slice(0, 60);
            fresh.set(name, sevenUrl(e.id));
            pairs.push([name, String(e.id).slice(0, 40)]);
          }
        }
      }
      sevenTv.map = fresh;
      this._sevenFails = 0;
      const saved = saveSevenCache(bc, pairs, this._sevenCacheFile || SEVEN_CACHE_FILE());
      this._sevenLog(`7TV: ${fresh.size} смайликов подключено (канал + глобальный набор)${saved ? ', запомнил до следующего стрима' : ''}`, 'info');
      if (saved && this._sevenTimer) { clearInterval(this._sevenTimer); this._sevenTimer = null; } // дальше — по кешу
      return { ok: true, count: fresh.size };
    } catch (e) {
      if (sevenTv.map.size) { // есть рабочий набор (кеш) — без ретраев и спама
        this._sevenLog(`7TV не обновился (${e.message}) — остаюсь на сохранённых ${sevenTv.map.size} смайликах`, 'warn');
        return { ok: false, cached: sevenTv.map.size, error: e.message };
      }
      this._sevenFails += 1;
      if (this._sevenFails <= 3) {
        this._sevenLog(`7TV: не скачался (${e.message}) — повтор через минуту×${this._sevenFails}`, 'warn');
        const delay = 60_000 * 2 ** (this._sevenFails - 1);
        this._sevenRetry = setTimeout(() => { void this._refreshSevenTv(); }, delay);
        this._sevenRetry.unref?.();
      } else {
        this._sevenLog('7TV недоступен: смайлики 7TV не подставляются, чат работает дальше', 'warn');
      }
      return { ok: false, error: e.message };
    }
  }

  /** Тестовое сообщение из панели (кнопки «тест»: all/mod/vip/sub/broadcaster). */
  test({ role = 'all', user = 'Тест', text = 'привет стриму! 👋', sub = null, color = '#d946ef', emoteId = '' } = {}) {
    if (this.cfg().enabled !== true) return { error: 'виджет выключен' };
    const isSub = sub === null ? ['sub', 'broadcaster'].includes(role) : Boolean(sub);
    const badges = pickBadges(role === 'broadcaster'
      ? [{ id: 'broadcaster' }, { id: 'vip' }]
      : [{ id: 'moderator' }, { id: 'vip' }]);
    this.ensureBadges().catch(() => {}); // кеш глобального набора — для следующего теста
    overlay.push({
      kind: 'chat',
      user: String(user).slice(0, 40) || 'Тест',
      login: String(user).toLowerCase().slice(0, 40) || 'тест',
      role,
      color: sanitizeHexColor(color),
      badges,
      badgeUrls: badgeUrlsFor(badges),
      sub: isSub,
      parts: [
        ...buildParts({ text: String(text).slice(0, 300) }), // 7TV-слова подхватятся, если карта готова
        ...(emoteId ? [{ type: 'emote', id: String(emoteId).slice(0, 64), name: 'Emote' }] : []),
      ],
      test: true,
    });
    return { ok: true };
  }

  /** Пуш настроек на страницу /chat (применяются мгновенно, без ожидания опроса). */
  pushCfg() {
    overlay.push({ kind: 'chatcfg', ...this.cfg() });
  }
}

/**
 * message.fragments → части для рендера: текст и эмоты раздельно.
 * Текстовые куски токенизируются по словам: слово, совпавшее с 7TV-смайлом
 * (регистр важен: catJAM ≠ catjam), замещается на part {type:'emote', seven:true, url}.
 * Страница строит DOM из textContent и <img> — пользовательский текст не проходит через innerHTML.
 */
export function buildParts(message = {}) {
  const frags = Array.isArray(message?.fragments) ? message.fragments : null;
  const stv = sevenTv.map;
  const emoteWord = (t) => {
    if (!stv.size) return [{ type: 'text', text: t }];
    const out = [];
    let acc = ''; // текст между эмотами копится целиком (пробелы сохраняются)
    for (const w of String(t).split(/(\s+)/)) {
      if (!w) continue;
      const url = stv.get(w); // только точное совпадение с сохранением регистра
      if (url) {
        if (acc) { out.push({ type: 'text', text: acc }); acc = ''; }
        out.push({ type: 'emote', seven: true, name: w, url });
      } else acc += w;
    }
    if (acc) out.push({ type: 'text', text: acc });
    return out.length ? out : [{ type: 'text', text: t }];
  };
  if (!frags) {
    return emoteWord(String(message?.text ?? '').slice(0, 500));
  }
  const parts = [];
  for (const f of frags) {
    if (!f) continue;
    if (f.type === 'emote' && f.emote?.id) {
      parts.push({ type: 'emote', id: String(f.emote.id).slice(0, 64), name: String(f.text ?? '').slice(0, 40) });
    } else if (f.type === 'text' || f.type === 'mention') {
      const t = String(f.text ?? '');
      if (t) parts.push(...emoteWord(t.slice(0, 500)));
    } // cheermote — редкий случай; показываем текстом
  }
  return parts.length ? parts.slice(0, 100) : emoteWord(String(message?.text ?? '').slice(0, 500));
}

/**
 * Дизайн-тема чат-виджета: единая санитизация для сервера (патч настроек),
 * панели (импорт файла) и тестов. Формат файла — см. docs/CHAT-THEME-SPEC.md.
 * Декоративные приблуды (призраки/паутинки/бумага/ромб) по умолчанию ВЫКЛЮЧЕНЫ —
 * база чистая; «хэллоуин» — просто одна из тем, собирается в конструкторе.
 */
export const THEME_DEFAULTS = {
  name: 'чистая',
  // компоновка (px сцены 1920×1080)
  x: 40, y: 40,           // отступ слева / снизу
  maxWidth: 80,           // макс. ширина колонки, %
  gap: 24,                // промежуток между сообщениями, px
  scale: 100,             // масштаб, %
  // шрифт
  fontFamily: '', fontSize: 16,
  // чип юзера
  chipBg: '#a6a9d3', chipColor: '#f0e7e5', chipRadius: 20,
  chipCase: true,         // ВЕРХНИЙ РЕГИСТР ника
  useTwitchColor: true,   // личный цвет ника юзера из Twitch (фолбэк на chipColor при плохом контрасте)
  gem: false,             // ромб слева от чипа
  // бабл сообщения
  msgBg: '#141520', msgColor: '#a6a9d3',
  msgBorder: '#6a6d98', msgBorderWidth: 2,
  msgRadius: 15,
  msgPaper: false,        // «сложенная бумага» позади бабла
  // цвета ролей
  colorBroadcaster: '#f1592a', colorModerator: '#edb872', colorVip: '#a672ed',
  // декор
  ghost: false,           // призрак у сабов
  webs: false,            // паутинки
  subStar: true,          // звёздочка саба на чипе
  // анимация появления
  animIn: 'scale',        // scale | slide | fade
};

/** Санитизация темы: принимает theme-объект или файл-обёртку {format, version, name, theme}. */
export function normalizeTheme(raw = {}) {
  const src = raw && typeof raw === 'object' && raw.theme && typeof raw.theme === 'object' ? raw.theme : raw ?? {};
  const hex = (v, dflt) => (/^#[0-9a-f]{3,8}$/i.test(String(v)) ? String(v).slice(0, 9) : dflt);
  const num = (v, min, max, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : dflt;
  };
  return {
    name: String(src.name ?? '').slice(0, 40) || THEME_DEFAULTS.name,
    x: num(src.x, 0, 1600, THEME_DEFAULTS.x),
    y: num(src.y, 0, 1000, THEME_DEFAULTS.y),
    maxWidth: num(src.maxWidth, 20, 100, THEME_DEFAULTS.maxWidth),
    gap: num(src.gap, 0, 120, THEME_DEFAULTS.gap),
    scale: num(src.scale, 25, 300, THEME_DEFAULTS.scale),
    fontFamily: String(src.fontFamily ?? '').slice(0, 80),
    fontSize: num(src.fontSize, 10, 60, THEME_DEFAULTS.fontSize),
    chipBg: hex(src.chipBg, THEME_DEFAULTS.chipBg),
    chipColor: hex(src.chipColor, THEME_DEFAULTS.chipColor),
    chipRadius: num(src.chipRadius, 0, 60, THEME_DEFAULTS.chipRadius),
    chipCase: src.chipCase !== false,
    useTwitchColor: src.useTwitchColor !== false,
    gem: src.gem === true,
    msgBg: hex(src.msgBg, THEME_DEFAULTS.msgBg),
    msgColor: hex(src.msgColor, THEME_DEFAULTS.msgColor),
    msgBorder: hex(src.msgBorder, THEME_DEFAULTS.msgBorder),
    msgBorderWidth: num(src.msgBorderWidth, 0, 12, THEME_DEFAULTS.msgBorderWidth),
    msgRadius: num(src.msgRadius, 0, 60, THEME_DEFAULTS.msgRadius),
    msgPaper: src.msgPaper === true,
    colorBroadcaster: hex(src.colorBroadcaster, THEME_DEFAULTS.colorBroadcaster),
    colorModerator: hex(src.colorModerator, THEME_DEFAULTS.colorModerator),
    colorVip: hex(src.colorVip, THEME_DEFAULTS.colorVip),
    ghost: src.ghost === true,
    webs: src.webs === true,
    subStar: src.subStar !== false,
    animIn: ['scale', 'slide', 'fade'].includes(src.animIn) ? src.animIn : 'scale',
  };
}
