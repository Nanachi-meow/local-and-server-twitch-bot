// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или в частях) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// JS (Node 20+, ESM) — src/bot/mcp.js
// 🤖 MCP-СЕРВЕР ВНУТРИ БОТА: единый реестр инструментов по протоколу Model Context
// Protocol (JSON-RPC 2.0 поверх HTTP POST /mcp). Внутренний ИИ-агент чата зовёт те же
// handler'ы напрямую (via: 'chat'), внешние MCP-клиенты — через роут (via: 'mcp'):
// один источник правды для обоих. Авторизация роута: Bearer = settings.agent.mcpToken
// (токен = доверие хозяйки: внешнему клиенту доступны и опасные инструменты).

/** Версия протокола MCP, которую сервер говорит в initialize (2025-06-18 — Streamable HTTP). */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

/** Уровни риска инструментов: safe (чтение) / moderate (меняет состояние) / dangerous (модерация). */
export const MCP_DANGERS = new Set(['safe', 'moderate', 'dangerous']);

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data) {
  const error = { code, message: String(message).slice(0, 300) };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

/** Подсказки-аннотации MCP из danger-уровня (клиенты рисуют иконки по ним). */
function annotationsOf(danger) {
  return {
    readOnlyHint: danger === 'safe',
    destructiveHint: danger === 'dangerous',
    idempotentHint: danger === 'safe',
    openWorldHint: false,
  };
}

/** JSON-обрезка аргументов для журнала (аргументы пишутся строкой, лимит символов). */
export function rpcArgSnippet(args, limit = 200) {
  try {
    return JSON.stringify(args ?? {}).slice(0, limit);
  } catch {
    return String(args ?? '').slice(0, limit);
  }
}

/**
 * Реестр инструментов + JSON-RPC-обёртка. Сам ничего не знает о Twitch —
 * handler'ы регистрирует buildAgentTools() из agent.js с живыми зависимостями бота.
 */
export class McpServer {
  constructor({ settings = null, journal = null, log = null, version = '1.0.0', getContext = null } = {}) {
    this.settings = settings; // { agent: { mcpToken, moderation, … } } — живой объект настроек
    this.journal = journal;   // { add(entry), tail(n), noteRequest(), save() } — AgentJournal
    this.log = log;           // (message, level) — системный лог
    this.version = String(version);
    this.getContext = getContext; // () => { broadcasterId, channel } — канал по умолчанию для MCP
    this.tools = new Map();
  }

  /** Зарегистрировать инструмент: { name, description, inputSchema, danger, handler }. */
  register(tool) {
    const name = String(tool?.name ?? '').trim();
    if (!name) throw new Error('инструмент без имени');
    if (this.tools.has(name)) throw new Error(`инструмент «${name}» уже зарегистрирован`);
    this.tools.set(name, {
      name,
      description: String(tool?.description ?? ''),
      inputSchema: tool?.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {} },
      danger: MCP_DANGERS.has(tool?.danger) ? tool.danger : 'moderate',
      handler: typeof tool?.handler === 'function'
        ? tool.handler
        : async () => ({ ok: false, text: 'обработчик инструмента не задан' }),
    });
    return this;
  }

  registerAll(list) {
    for (const t of Array.isArray(list) ? list : []) this.register(t);
    return this;
  }

  size() { return this.tools.size; }

  /** Распределение по уровням риска: { safe, moderate, dangerous } — для /api/state и отчётов. */
  byDanger() {
    const out = { safe: 0, moderate: 0, dangerous: 0 };
    for (const t of this.tools.values()) out[t.danger] = (out[t.danger] ?? 0) + 1;
    return out;
  }

  /** OpenAI-совместимые defs (function calling) для чат-пайплайна агента.
   *  Опасные (dangerous) попадают в список только при включённом moderation. */
  defs({ includeDangerous = false } = {}) {
    const out = [];
    for (const t of this.tools.values()) {
      if (t.danger === 'dangerous' && !includeDangerous) continue;
      out.push({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      });
    }
    return out;
  }

  /** Список в MCP-формате (tools/list): name/description/inputSchema + annotations. */
  listTools() {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: annotationsOf(t.danger),
    }));
  }

  /**
   * Прямой вызов инструмента — единственная точка журналирования и danger-гейтов.
   * via: 'chat' — внутренний агент (опасные гейтятся тумблером settings.agent.moderation),
   * via: 'mcp' — внешний клиент с токеном (токен = доверие, ограничений нет).
   * Возвращает { ok, text, undo }.
   */
  async callTool({ name, args = {}, via = 'chat', user = '', ctx }) {
    const key = String(name ?? '');
    const tool = this.tools.get(key);
    const channel = ctx?.broadcasterId ? String(ctx.broadcasterId) : '';
    if (!tool) {
      const text = `инструмент «${key || '—'}» не существует; доступные: ${[...this.tools.keys()].join(', ')}`.slice(0, 800);
      this._journalAdd({ via, user, tool: key, args, ok: false, result: text, channel, undo: null });
      return { ok: false, text, undo: null };
    }
    if (via !== 'mcp' && tool.danger === 'dangerous' && this.settings?.agent?.moderation !== true) {
      const text = `инструмент «${tool.name}» выключен: модерация отключена в настройках агента`;
      this._journalAdd({ via, user, tool: tool.name, args, ok: false, result: text, channel, undo: null });
      return { ok: false, text, undo: null };
    }
    let ok = true;
    let text = '';
    let undo = null;
    try {
      const r = await tool.handler(args ?? {}, { ...(ctx ?? {}), via, user: String(user ?? '') });
      ok = r?.ok !== false;
      text = String(r?.text ?? '');
      undo = r?.undo ?? null;
    } catch (e) {
      ok = false;
      text = `сбой: ${e?.message ?? e}`;
    }
    this._journalAdd({ via, user, tool: tool.name, args, ok, result: text, channel, undo });
    return { ok, text: (text || (ok ? 'готово' : 'отказ')).slice(0, 800), undo };
  }

  _journalAdd(entry) {
    try {
      this.journal?.add?.({
        at: Date.now(),
        via: entry.via === 'mcp' ? 'mcp' : 'chat',
        user: String(entry.user ?? ''),
        tool: String(entry.tool ?? ''),
        args: rpcArgSnippet(entry.args, 200),
        ok: entry.ok !== false,
        result: String(entry.result ?? ''),
        channel: entry.channel ?? '',
        undo: entry.undo ?? null,
      });
    } catch { /* журнал не должен ломать вызов инструмента */ }
  }

  /**
   * HTTP-вход роута /mcp: авторизация Bearer + разбор JSON-RPC 2.0.
   * Возвращает { status, body }: 200 — ответ(ы), 202 — только уведомления, 401 — чужой токен.
   * Пакет (массив запросов) поддержан: отвечаем массивом, уведомления пропускаем.
   */
  async handleRpc(body, { token } = {}) {
    const expected = String(this.settings?.agent?.mcpToken ?? '');
    if (!expected || String(token ?? '') !== expected) {
      return { status: 401, body: rpcError(null, -32001, 'не авторизовано: MCP-токен неверен или отсутствует') };
    }
    if (Array.isArray(body)) {
      const out = [];
      for (const one of body) {
        const r = await this._rpcOne(one);
        if (r) out.push(r);
      }
      return out.length ? { status: 200, body: out } : { status: 202, body: '' };
    }
    const r = await this._rpcOne(body);
    return r ? { status: 200, body: r } : { status: 202, body: '' };
  }

  /** Один JSON-RPC запрос/уведомление. Возвращает ответ или null (уведомление). */
  async _rpcOne(req) {
    const id = req?.id ?? null;
    const method = String(req?.method ?? '');
    try {
      if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || !method) {
        return rpcError(id, -32600, 'некорректный JSON-RPC запрос');
      }
      switch (method) {
        case 'initialize':
          return rpcResult(id, {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'twitch-bot-mcp', version: this.version },
            instructions: 'Инструменты локального Twitch-бота: стрим (категория, название, клипы, маркеры, анонсы, шатауты), модерация, музыка, OBS, таймер донатона, команды и цитаты. Отвечай по-русски.',
            // _meta из params принимается и игнорируется — минимальная совместимость со спецификацией
          });
        case 'tools/list':
          return rpcResult(id, { tools: this.listTools() });
        case 'tools/call': {
          const name = String(req?.params?.name ?? '');
          const rawArgs = req?.params?.arguments;
          const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
          this.journal?.noteRequest?.(); // счётчик запросов копим в журнале (токены MCP-клиента не наши)
          const ctx = typeof this.getContext === 'function' ? (await this.getContext()) ?? {} : {};
          const r = await this.callTool({ name, args, via: 'mcp', user: 'mcp-client', ctx });
          return rpcResult(id, {
            content: [{ type: 'text', text: r.text }],
            isError: r.ok === false,
          });
        }
        case 'ping':
          return rpcResult(id, {});
        default:
          // уведомления (notifications/…) по спецификации подтверждения не требуют
          if (id === null && method.startsWith('notifications/')) return null;
          return rpcError(id, -32601, `метод «${method}» не поддерживается`);
      }
    } catch (e) {
      return rpcError(id, -32603, `внутренняя ошибка: ${e?.message ?? e}`);
    }
  }
}
