// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или в частях) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// Язык: JavaScript (Node 22, ESM). Файл: src/bot/updates.js — уведомления об обновлениях бота.
// Каскад источников (релизных объектов в репо давно нет — версии живут ТОЛЬКО тегами):
//   1) GET /tags (per_page=100, максимум 2 страницы по link-next) → максимум по semver;
//   2) GET /releases/latest — второй шанс, если теги пусты/битые.
// Сравнивает с package.json. АВТОСКАЧИВАНИЯ НЕТ и не будет: панель только подсказывает,
// обновление — всегда руками через update.bat. Стартовый чек взводится при каждом
// запуске бота БЕЗУСЛОВНО (тихий, unref, через 25с после бута — EventSub приоритетнее);
// тумблер settings.updates.enabled добавляет лишь суточный автопериод (первый —
// через 24ч после стартового, стартовый уже всё покрыл). Ручной чек (экшен
// updatecheck) доступен всегда, даже при выключенном тумблере.
// Результат живёт в памяти — рестарт просто проверит заново. Сеть — только httpRequest
// из proxy.js (честно через settings.proxy, если включён, с таймаутом).

import { httpRequest } from './proxy.js';

/** URL основного источника: список тегов (100 на страницу). */
export const TAGS_URL = 'https://api.github.com/repos/Nanachi-meow/local-and-server-twitch-bot/tags';
/** Fallback-дубль: релизный объект «latest» (может снова заработать, вдруг заживут). */
export const RELEASES_URL = 'https://api.github.com/repos/Nanachi-meow/local-and-server-twitch-bot/releases/latest';
export const CHECK_PERIOD_MS = 24 * 60 * 60 * 1000; // суточный автопериод (по тумблеру)
export const STARTUP_CHECK_DELAY_MS = 25_000; // стартовый чек — ALWAYS при запуске, через 25с (не мешать буту)
/** Подсказка рядом с любым «есть обновление»: как именно обновляться. */
export const UPDATE_HINT = 'обновись через update.bat вручную (автоскачивания в боте нет)';

/**
 * Тег релиза → чистая версия 'X.Y.Z'. Понимает 'v1.2.3', '1.2.3', 'V1.2.3-rc1'
 * (суффиксы после патча отбрасываются). Мусор → null (цербер сравнения ниже).
 */
export function parseVersionTag(raw) {
  const s = String(raw ?? '').trim().replace(/^[vV]/, '');
  const m = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:[.-]|$)/.exec(s);
  if (!m) return null;
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`;
}

/** Чистый semver-компаратор: 1 (a>b), -1 (a<b), 0 (равны), null (мусор хотя бы в одном). */
export function compareSemver(a, b) {
  const pa = parseVersionTag(a);
  const pb = parseVersionTag(b);
  if (!pa || !pb) return null;
  const A = pa.split('.').map(Number);
  const B = pb.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (A[i] !== B[i]) return A[i] > B[i] ? 1 : -1;
  }
  return 0;
}

/** Сетевой фейл → человеческая формулировка, без сырого кода errno в панель. */
export function humanizeNetError(e) {
  const m = String(e?.message || e || '');
  if (/таймаут/i.test(m)) return 'GitHub не ответил вовремя — сеть занята или недоступна';
  if (/(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|fetch failed|aborted|socket)/i.test(m)) {
    return 'GitHub недоступен: нет сети или соединение сброшено';
  }
  return `не получилось связаться с GitHub: ${m || 'неизвестная причина'}`;
}

/** Заголовок Link → URL следующей страницы (rel="next"), если она есть. */
export function extractLinkNext(link) {
  const m = /<([^>]+)>\s*;\s*rel="next"/i.exec(String(link ?? ''));
  return m ? m[1] : null;
}

/**
 * 📣 Проверка обновлений. Сетевой слой инжектится (request) — самотест гоняет
 * класс без сети; бой — httpRequest из proxy.js с live settings.proxy.
 */
export class UpdateCheck {
  /**
   * @param {object} opts
   * @param {string} opts.current               версия из package.json ('1.16.1')
   * @param {() => boolean} [opts.isEnabled]     тумблер settings.updates.enabled (читается в момент взвода)
   * @param {(url: string, opts: object) => Promise<{status: number, body: string}>} [opts.request]
   * @param {(fn: () => void, ms: number) => any} [opts.schedule]  таймеры (шпионятся в самотесте)
   * @param {(handle: any) => void} [opts.cancel]
   * @param {(message: string) => void} [opts.diagWarn]            warn в diag.log — не чаще раза в сутки
   * @param {() => number} [opts.now]
   */
  constructor({
    current,
    isEnabled = () => false,
    request = (url, opts) => httpRequest(url, opts),
    schedule = (fn, ms) => setTimeout(fn, ms),
    cancel = (h) => clearTimeout(h),
    diagWarn = null,
    now = () => Date.now(),
  } = {}) {
    this.current = String(current ?? '');
    this._isEnabled = isEnabled;
    this._request = request;
    this._schedule = schedule;
    this._cancel = cancel;
    this._diagWarn = diagWarn;
    this._now = now;
    this._timer = null;      // unref-таймер суточного автопериода (только при enabled=true)
    this._startupTimer = null; // unref-таймер стартового чека (всегда при запуске бота)
    this._inFlight = false;  // повторный чек не дёргает GitHub параллельно
    this._warnDay = null;    // сутки последнего диагностического warn (один на день)
    this._res = { current: this.current, latest: null, hasUpdate: false, lastCheckAt: null, lastError: null };
  }

  /** Взвести суточный автопериод по текущему тумблеру: enabled=true — первый чек
   *  через 24ч (стартовый при запуске уже отработал); false — погасить суточный. */
  apply() {
    if (this._isEnabled()) {
      this._arm(CHECK_PERIOD_MS);
      return;
    }
    this.stopDaily();
  }

  /** Стартовый чек: взводится при каждом запуске бота ВСЕГДА, без гейта тумблера.
   *  Задержка ~25с — буту (EventSub/подписки) важнее; unref не держит выход;
   *  прогон тихий ({auto:true}): фейл молчит одним warn в diag per сутки. */
  armStartupCheck(delayMs = STARTUP_CHECK_DELAY_MS) {
    if (this._startupTimer) return;
    const handle = this._schedule(() => {
      this._startupTimer = null;
      void this.check({ auto: true }).catch(() => {});
    }, delayMs);
    if (handle && typeof handle.unref === 'function') handle.unref();
    this._startupTimer = handle ?? true;
  }

  _arm(delayMs) {
    if (this._timer) return; // уже взведён — расписание не сдвигаем
    const handle = this._schedule(() => {
      this._timer = null;
      void this.check({ auto: true }).catch(() => {});
      this._arm(CHECK_PERIOD_MS);
    }, delayMs);
    if (handle && typeof handle.unref === 'function') handle.unref(); // не держит выход
    this._timer = handle ?? true;
  }

  /** Погасить суточный автопериод (тумблер выключили) — стартовый чек не трогаем. */
  stopDaily() {
    if (!this._timer) return;
    try { this._cancel(this._timer); } catch { /* мусорный хендл не роняет бот */ }
    this._timer = null;
  }

  /** Погасить всё: суточный автопериод и стартовый чек (остановка бота). */
  stop() {
    this.stopDaily();
    if (!this._startupTimer) return;
    try { this._cancel(this._startupTimer); } catch { /* мусорный хендл не роняет бот */ }
    this._startupTimer = null;
  }

  /**
   * Источник 1 — теги. Релизных объектов репо не создаёт, версии живут тегами
   * v1.8.0…v1.16.1, поэтому /releases/latest видит только древний v1.7.1 и никогда
   * не узнаёт о новых версиях. Беру одну страницу по 100 (всего тегов < 30),
   * при наличии link-next добираю вторую — и выбираю максимум по compareSemver;
   * мусорные имена фильтруются парсингом.
   * @returns {Promise<{latest: string} | {error: string}>}
   */
  async fetchLatestFromTags() {
    const names = [];
    let url = `${TAGS_URL}?per_page=100`;
    for (let page = 0; page < 2; page++) {
      const r = await this._requestPage(url);
      if (r.status !== 200) return { error: this._httpError(r.status) };
      let j = null;
      try { j = JSON.parse(String(r.body ?? '')); } catch { return { error: 'GitHub прислал мусор вместо списка тегов' }; }
      if (!Array.isArray(j)) return { error: 'GitHub прислал не список тегов' };
      for (const t of j) names.push(String(t?.name ?? ''));
      if (!r.next) break; // страницы кончились
      url = r.next;
    }
    let best = null;
    for (const name of names) {
      const v = parseVersionTag(name);
      if (!v) continue; // мусорное имя ('второй-слоем', 'vX.Y.Z-нечисловое') честно отсеивается
      if (!best || compareSemver(v, best) === 1) best = v;
    }
    return best ? { latest: best } : { error: 'среди тегов GitHub нет версий вида vX.Y.Z' };
  }

  /**
   * Fallback-дубль — релизный объект. Если теги пусты или битые, вдруг у репо
   * снова появятся релизы — каскад tags → releases это подхватит.
   * @returns {Promise<{latest: string} | {error: string}>}
   */
  async fetchLatestFromReleases() {
    const r = await this._requestPage(RELEASES_URL);
    if (r.status !== 200) return { error: this._httpError(r.status) };
    let j = null;
    try { j = JSON.parse(String(r.body ?? '')); } catch { return { error: 'GitHub прислал мусор вместо ответа о релизе' }; }
    const latest = parseVersionTag(j?.tag_name);
    if (!latest) return { error: j?.tag_name ? `не поняла тег релиза «${String(j.tag_name).slice(0, 40)}»` : 'в ответе GitHub нет тега релиза' };
    return { latest };
  }

  /** Один HTTP-запрос с нашими заголовками; link-rel=next — для второй страницы тегов. */
  async _requestPage(url) {
    try {
      const r = await this._request(url, {
        headers: { 'User-Agent': 'local-twitch-bot', Accept: 'application/vnd.github+json' },
        timeoutMs: 12_000,
        maxBytes: 128 * 1024, // метаданные крошечные — 128 КБ за глаза
      });
      return {
        status: Number(r?.status) || 0,
        body: r?.body ?? '',
        next: extractLinkNext(r?.headers?.link),
      };
    } catch (e) {
      throw new Error(humanizeNetError(e));
    }
  }

  /** Статус GitHub → человеческая формулировка (rate-limit не светим сырым кодом). */
  _httpError(status) {
    if (status === 403 || status === 429) {
      return 'GitHub просит притормозить: лимит бесплатных запросов исчерпан — проверю позже, либо обнови вручную';
    }
    return `GitHub ответил неожиданно (код ${status}) — попробуй ещё раз позже`;
  }

  /**
   * Одна проверка по каскаду: /tags → /releases/latest → ошибка. Успех →
   * { current, latest, hasUpdate, note }, фейл → { error } человеческим текстом.
   * auto=true — молчаливый прогон автопериода: ошибки не бросает, пишет один warn в diag per сутки.
   */
  async check({ auto = false } = {}) {
    if (this._inFlight) return { ...this._res, busy: true };
    this._inFlight = true;
    try {
      // источник 1 — теги; любая его беда (пусто, мусор, HTTP-ошибка, сеть) — не смертельна:
      // каскад сразу даёт второй шанс релизовому эндпоинту
      let fromTags;
      try {
        fromTags = await this.fetchLatestFromTags();
      } catch (e) {
        fromTags = { error: String(e?.message || e || 'сеть') };
      }
      const result = fromTags.latest
        ? fromTags
        : await this.fetchLatestFromReleases(); // теги пусты/битые/ошибка — второй шанс
      if (!result?.latest) {
        throw new Error(result?.error || fromTags?.error || 'теги и релизы GitHub не ответили: не нашла версии для сравнения');
      }
      const latest = result.latest;
      const hasUpdate = compareSemver(latest, this.current) === 1;
      this._res = { current: this.current, latest, hasUpdate, lastCheckAt: this._now(), lastError: null };
      return {
        current: this.current,
        latest,
        hasUpdate,
        note: hasUpdate ? `вышла v${latest} — ${UPDATE_HINT}` : '',
      };
    } catch (e) {
      // фейл не роняет бот и не прячет правду: lastError увидит панель, бейдж гасим
      const message = String(e?.message || e || 'неизвестная ошибка проверки');
      this._res = { current: this.current, latest: null, hasUpdate: false, lastCheckAt: this._now(), lastError: message };
      if (auto) {
        const day = new Date(this._now()).toISOString().slice(0, 10);
        if (day !== this._warnDay) {
          this._warnDay = day;
          try { this._diagWarn?.(message); } catch { /* diag не должен ронять цикл */ }
        }
      }
      return { error: message };
    } finally {
      this._inFlight = false;
    }
  }

  /** Срез для /api/state: панель рисует бейдж/тосты и статус из него. */
  state() {
    let enabled = false;
    try { enabled = this._isEnabled() === true; } catch { enabled = false; }
    return { enabled, ...this._res };
  }
}
