// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🔗 Токен приложения (App Access Token, client_credentials) — нужен ровно для одного:
 * Send Chat Message с for_source_only (в общем чате Twitch сообщение видно только
 * на своём канале). С токеном пользователя Twitch этот параметр не принимает (400).
 *
 * Интерфейс как у AuthManager для Helix: clientId, ensureValid(), refresh().
 * Токен живёт только в памяти (не пишется на диск) и берётся заново при истечении/401.
 * Чтобы Twitch принял сообщение с таким токеном, у бота должно быть право user:bot
 * (повторный вход бота), а на канале бот — модер или стример дал channel:bot.
 */
const ID_URL = 'https://id.twitch.tv';

export class AppAuth {
  constructor({ clientId, clientSecret, fetchImpl } = {}) {
    this.clientId = clientId || '';
    this.clientSecret = clientSecret || '';
    this._fetch = fetchImpl ?? ((...a) => fetch(...a));
    this._token = null;
    this._expiresAt = 0;
    this._inflight = null;
  }

  updateClient({ clientId, clientSecret } = {}) {
    let changed = false;
    if (clientId !== undefined && clientId !== this.clientId) { this.clientId = clientId; changed = true; }
    if (clientSecret !== undefined && clientSecret !== this.clientSecret) { this.clientSecret = clientSecret; changed = true; }
    if (changed) { this._token = null; this._expiresAt = 0; }
  }

  async ensureValid() {
    if (this._token && Date.now() < this._expiresAt - 60_000) return this._token;
    return this._fetchToken();
  }

  async refresh() {
    this._token = null;
    this._expiresAt = 0;
    return this._fetchToken();
  }

  async _fetchToken() {
    if (!this.clientId || !this.clientSecret) throw Object.assign(new Error('нет Client ID / Client Secret — токен приложения не получить'), { appAuth: true });
    this._inflight ??= (async () => {
      try {
        return await this._request();
      } catch (e) {
        // любая неудача получения токена = сообщение точно не ушло → можно отправить обычным путём
        throw e?.appAuth ? e : Object.assign(new Error(`токен приложения: ${e?.message ?? e}`), { appAuth: true });
      } finally {
        this._inflight = null;
      }
    })();
    return this._inflight;
  }

  async _request() {
    const body = new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, grant_type: 'client_credentials' });
    const res = await this._fetch(`${ID_URL}/oauth2/token`, { method: 'POST', body, signal: AbortSignal.timeout(15_000) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) throw Object.assign(new Error(`токен приложения не выдан: ${json.message || `HTTP ${res.status}`}`), { appAuth: true });
    this._token = json.access_token;
    this._expiresAt = Date.now() + (Number(json.expires_in) || 3600) * 1000;
    return this._token;
  }
}
