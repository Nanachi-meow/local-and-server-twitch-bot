// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или в частях) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// Язык: JavaScript (Node 22, ESM). Файл: src/bot/updates.js — уведомления об обновлениях бота.
// Смотрит последний релиз на GitHub (api.github.com, тег vX.Y.Z) и сравнивает с package.json.
// АВТОСКАЧИВАНИЯ НЕТ и не будет: панель только подсказывает, обновление — всегда
// руками через update.bat. Из коробки ВЫКЛЮЧЕНО: автопериод (первый чек через минуту
// после старта, дальше раз в сутки) взводится только тумблером settings.updates.enabled;
// ручной чек из панели (экшен updatecheck) доступен всегда, даже при выключенном тумблере.
// Результат живёт в памяти — рестарт просто проверит заново. Сеть — только httpRequest
// из proxy.js (честно через settings.proxy, если включён, с таймаутом).

import { httpRequest } from './proxy.js';

/**.latest-релиз репозитория: только метаданные, никакого скачивания. */
export const RELEASES_URL = 'https://api.github.com/repos/Nanachi-meow/local-and-server-twitch-bot/releases/latest';
export const CHECK_PERIOD_MS = 24 * 60 * 60 * 1000; // автопроверка — раз в сутки
export const FIRST_CHECK_DELAY_MS = 60_000; // первый чек — через минуту после старта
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
    this._timer = null;      // unref-таймер автопериода (только при enabled=true)
    this._inFlight = false;  // повторный чек не дёргает GitHub параллельно
    this._warnDay = null;    // сутки последнего диагностического warn (один на день)
    this._res = { current: this.current, latest: null, hasUpdate: false, lastCheckAt: null, lastError: null };
  }

  /** Взвести автопериод по текущему тумблеру (вызывается при старте и пересейве настроек). */
  apply() {
    if (this._isEnabled()) {
      this._arm(FIRST_CHECK_DELAY_MS);
      return;
    }
    this.stop();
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

  /** Погасить автопериод (выключенный тумблер, рестарт бота). */
  stop() {
    if (!this._timer) return;
    try { this._cancel(this._timer); } catch { /* мусорный хендл не роняет бот */ }
    this._timer = null;
  }

  /**
   * Одна проверка GitHub. Успех → { current, latest, hasUpdate, note },
   * фейл → { error } с человеческим текстом. auto=true — молчаливый прогон
   * автопериода: ошибки не бросает, writes один warn в diag per сутки.
   */
  async check({ auto = false } = {}) {
    if (this._inFlight) return { ...this._res, busy: true };
    this._inFlight = true;
    try {
      let r;
      try {
        r = await this._request(RELEASES_URL, {
          headers: { 'User-Agent': 'local-twitch-bot', Accept: 'application/vnd.github+json' },
          timeoutMs: 12_000,
          maxBytes: 128 * 1024, // метаданные релиза крошечные — 128 КБ за глаза
        });
      } catch (e) {
        throw new Error(humanizeNetError(e));
      }
      if (r.status === 403 || r.status === 429) {
        throw new Error('GitHub просит притормозить: лимит бесплатных запросов исчерпан — проверю позже, либо обнови вручную');
      }
      if (r.status !== 200) {
        throw new Error(`GitHub ответил неожиданно (код ${r.status}) — попробуй ещё раз позже`);
      }
      let j = null;
      try { j = JSON.parse(String(r.body ?? '')); } catch { /* мусор ниже разложится по-человечески */ }
      const latest = parseVersionTag(j?.tag_name);
      if (!latest) {
        throw new Error(j?.tag_name
          ? `не поняла тег релиза «${String(j.tag_name).slice(0, 40)}»`
          : 'в ответе GitHub нет тега релиза');
      }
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
