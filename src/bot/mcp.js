// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или в частях) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// JS (Node 20+, ESM) — src/bot/mcp.js
// 🤖 MCP-СЕРВЕР ВНУТРИ БОТА: единый реестр инструментов по протоколу Model Context
// Protocol (JSON-RPC 2.0 поверх HTTP POST /mcp). Внутренний ИИ-агент чата зовёт те же
// handler'ы напрямую (via: 'chat'), внешние MCP-клиенты — через роут (via: 'mcp'):
// один источник правды для обоих. Авторизация роута: Bearer = settings.agent.mcpToken
// (токен = доверие хозяйки: внешнему клиенту доступны и опасные инструменты).

import { timingSafeEqual } from 'node:crypto';

/** Версия протокола MCP, которую сервер говорит в initialize (2025-06-18 — Streamable HTTP). */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

/** Уровни риска инструментов: safe (чтение) / moderate (меняет состояние) / dangerous (модерация). */
export const MCP_DANGERS = new Set(['safe', 'moderate', 'dangerous']);

/**
 * Валидация аргументов по inputSchema (type/required; enum-поля). null — всё в порядке,
 * иначе текст проблемы для ответа инструмента/-32602. До хендлера: мусор не исполняется.
 */
export function validateToolArgs(schema, args) {
  const s = schema && typeof schema === 'object' ? schema : {};
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const props = s.properties && typeof s.properties === 'object' ? s.properties : {};
  const required = Array.isArray(s.required) ? s.required : [];
  for (const key of required) {
    if (a[key] === undefined || a[key] === null || a[key] === '') return `не хватает обязательного поля «${key}»`;
  }
  const typeOf = (v) => (Array.isArray(v) ? 'array' : (v === null ? 'null' : typeof v));
  for (const [key, spec] of Object.entries(props)) {
    if (a[key] === undefined || a[key] === null) continue; // null у необязательного поля = «не задано»
    const want = String(spec?.type ?? '');
    const got = typeOf(a[key]);
    if (want === 'string' && got !== 'string') return `поле «${key}» должно быть строкой`;
    if (want === 'number' && got !== 'number') return `поле «${key}» должно быть числом`;
    if (want === 'integer' && (got !== 'number' || !Number.isInteger(a[key]))) return `поле «${key}» должно быть целым числом`;
    if (want === 'boolean' && got !== 'boolean') return `поле «${key}» должно быть true или false`;
    if (want === 'object' && got !== 'object') return `поле «${key}» должно быть объектом`;
    if (Array.isArray(spec?.enum) && !spec.enum.includes(a[key])) {
      return `поле «${key}»: допустимо ${spec.enum.map((v) => JSON.stringify(v)).join(' | ')}`;
    }
  }
  return null;
}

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
    this.internalTools = new Map(); // служебные (internal: true) — только для отката; наружу не светятся
  }

  /** Зарегистрировать инструмент: { name, description, inputSchema, danger, internal?, handler }. */
  register(tool) {
    const name = String(tool?.name ?? '').trim();
    if (!name) throw new Error('инструмент без имени');
    const registry = tool?.internal === true ? this.internalTools : this.tools;
    if (registry.has(name) || this.tools.has(name) || this.internalTools.has(name)) {
      throw new Error(`инструмент «${name}» уже зарегистрирован`);
    }
    registry.set(name, {
      name,
      description: String(tool?.description ?? ''),
      inputSchema: tool?.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {} },
      danger: MCP_DANGERS.has(tool?.danger) ? tool.danger : 'moderate',
      // 'channel' — меняет канал (название/OBS/музыка/таймер/команды): чату только стример/моды
      roleGate: tool?.roleGate === 'channel' ? 'channel' : null,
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

  /**
   * Включён ли вход /mcp для внешних клиентов. settings.agent.mcpEnabled:
   * true/false — явный выбор в панели; не задан — как раньше: включён, если
   * токен есть (бот генерит его при старте). Пустой токен — всегда выключен.
   */
  isEnabled() {
    const a = this.settings?.agent ?? {};
    const hasToken = String(a.mcpToken ?? '').length > 0;
    if (!hasToken) return false;
    return typeof a.mcpEnabled === 'boolean' ? a.mcpEnabled : true;
  }

  /** Распределение по уровням риска: { safe, moderate, dangerous } — для /api/state и отчётов. */
  byDanger() {
    const out = { safe: 0, moderate: 0, dangerous: 0 };
    for (const t of this.tools.values()) out[t.danger] = (out[t.danger] ?? 0) + 1;
    return out;
  }

  /** OpenAI-совместимые defs (function calling) для чат-пайплайна агента.
   *  Опасные (dangerous) попадают в список только при включённом moderation. */
  defs({ includeDangerous = false, includeChannel = true } = {}) {
    const out = [];
    for (const t of this.tools.values()) {
      if (t.danger === 'dangerous' && !includeDangerous) continue;
      if (t.roleGate === 'channel' && !includeChannel) continue; // зрителю не показываем то, что ему не исполнят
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

  /** Уровень риска инструмента по имени (включая служебные); null — такого нет. */
  dangerOf(name) {
    const key = String(name ?? '');
    return this.tools.get(key)?.danger ?? this.internalTools.get(key)?.danger ?? null;
  }

  /**
   * Прямой вызов инструмента — единственная точка журналирования и danger-гейтов.
   * via: 'chat' — внутренний агент (опасные гейтятся тумблером settings.agent.moderation),
   * via: 'mcp' — внешний клиент с токеном (токен = доверие, ограничений нет),
   * via: 'undo' — служебный откат (клик стримера по кнопке; danger-гейт не режет rollback).
   * Возвращает { ok, text, undo, pending?, invalidParams? }.
   */
  async callTool({ name, args = {}, via = 'chat', user = '', ctx }) {
    const key = String(name ?? '');
    const tool = this.tools.get(key) ?? this.internalTools.get(key);
    const channel = ctx?.broadcasterId ? String(ctx.broadcasterId) : '';
    if (!tool) {
      const text = `инструмент «${key || '—'}» не существует; доступные: ${[...this.tools.keys()].join(', ')}`.slice(0, 800);
      this._journalAdd({ via, user, tool: key, args, ok: false, result: text, channel, undo: null });
      return { ok: false, text, undo: null };
    }
    if (via !== 'mcp' && via !== 'undo' && tool.danger === 'dangerous' && this.settings?.agent?.moderation !== true) {
      const text = `инструмент «${tool.name}» выключен: модерация отключена в настройках агента`;
      this._journalAdd({ via, user, tool: tool.name, args, ok: false, result: text, channel, undo: null });
      return { ok: false, text, undo: null };
    }
    // гейт роли (только чат-агент): роль отправителя ставит ChatAgent по бейджам
    // Twitch; нет роли — считаем зрителем (fail-closed). Модерация — только стример
    // и моды; инструменты, меняющие канал, — тоже, если хозяйка не разрешила зрителям
    // (settings.agent.viewerChannelTools). MCP-клиент с токеном и откат не режутся.
    if (via === 'chat') {
      const role = String(ctx?.role ?? 'viewer');
      const privileged = role === 'streamer' || role === 'mod';
      let refusal = '';
      if (!privileged && tool.danger === 'dangerous') refusal = `отказ: «${tool.name}» (модерация) — только по просьбе стримера или модератора`;
      else if (!privileged && tool.roleGate === 'channel' && this.settings?.agent?.viewerChannelTools !== true) {
        refusal = `отказ: «${tool.name}» меняет канал — это могут просить только стример и модераторы`;
      }
      if (refusal) {
        this._journalAdd({ via, user, tool: tool.name, args, ok: false, result: refusal, channel, undo: null });
        return { ok: false, text: refusal, undo: null };
      }
    }
    // валидация аргументов по inputSchema ДО хендлера: -32602 для RPC, ok:false для чата
    const invalid = validateToolArgs(tool.inputSchema, args ?? {});
    if (invalid) {
      const text = `аргументы неверны: ${invalid}`;
      this._journalAdd({ via, user, tool: tool.name, args, ok: false, result: text, channel, undo: null });
      return { ok: false, text, undo: null, invalidParams: true };
    }
    let ok = true;
    let text = '';
    let undo = null;
    let pending = null;
    try {
      const r = await tool.handler(args ?? {}, { ...(ctx ?? {}), via, user: String(user ?? '') });
      ok = r?.ok !== false;
      text = String(r?.text ?? '');
      undo = r?.undo ?? null;
      pending = r?.pending ?? null;
    } catch (e) {
      ok = false;
      text = `сбой: ${e?.message ?? e}`;
    }
    this._journalAdd({ via, user, tool: tool.name, args, ok, result: text, channel, undo });
    return { ok, text: (text || (ok ? 'готово' : 'отказ')).slice(0, 800), undo, pending };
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
    const expected = Buffer.from(String(this.settings?.agent?.mcpToken ?? ''), 'utf8');
    const given = Buffer.from(String(token ?? ''), 'utf8');
    // постоянное время: длину сверяем заранее (претест в БАЙТАХ — кириллица длиннее
    // в utf-8), потом timingSafeEqual — по времени ответа не вычислить ни символ, ни длину
    const authorized = expected.length > 0
      && expected.length === given.length
      && timingSafeEqual(given, expected);
    if (!authorized) {
      return { status: 401, body: rpcError(null, -32001, 'не авторизовано: MCP-токен неверен или отсутствует') };
    }
    // тумблер в панели (Агент → 🔌 MCP): выключен — внешние клиенты не ходят даже с токеном
    if (!this.isEnabled()) {
      return { status: 403, body: rpcError(null, -32002, 'MCP выключен в панели бота (Агент → 🔌 MCP-подключение)') };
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
          // провал валидации аргументов — это ошибка ПАРАМЕТРОВ вызова, а не инструмента: -32602
          if (r.invalidParams) return rpcError(id, -32602, r.text);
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
