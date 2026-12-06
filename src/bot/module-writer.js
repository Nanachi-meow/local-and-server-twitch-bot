// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или в частях) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// JS (Node 20+, ESM) — src/bot/module-writer.js
//
// 🧬 ГЕНЕРАТОР МОДУЛЕЙ (система «Агент», этап 3). Хозяйка пишет в чате
// «модуль, сделай команду !погладить кота с рандомным ответом» → ИИ пишет код
// модуля → бот проверяет его (размер, node --check, пробная загрузка в
// изолированном дочернем процессе) → двухшаговое подтверждение «модуль да» →
// файл в modules\ → hot-reload ModuleManager подхватывает → работает.
//
// Броня гейтов: settings.agent.moduleWriter выключен ПО УМОЛЧАНИЮ (даже при
// вставленных ключах — глухая тишина); провайдер/модель/ключ пустые → фолбэк
// на основной агент (settings.agent), пусто и там → фича мертва (один warn,
// как у ядра). Своё триггер-слово, свой круг юзеров (дефолт: только стример),
// свой кулдаун 30с и свой семафор _busy — чат-агент не страдает.
//
// Генератору НЕ дают инструменты: в запросе к провайдеру tools отсутствуют
// вообще — только текстовый ответ с кодом. Имя файла считает бот (slug из
// d.name), ИИ его не выбирает.
//
// ⚠️ Генератор исполняет код ИИ на машине хозяйки — за это отвечает включённый
// осознанно тумблер плюс двухшаговое подтверждение установки (hint в панели).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DATA_DIR, MODULES_DIR, SETTINGS_FILE, saveJson } from '../store.js';
import {
  AGENT_ANSWER_MAX,
  AGENT_CONFIRM_TTL_MS,
  agentErrorText,
  agentUserAllowed,
  buildChatRequest,
  isAgentConfirmWord,
  parseAgentTrigger,
  parseUsage,
} from './agent.js';

/** Дефолты секции settings.agent.moduleWriter (commands.js loadSettings разворачивает их же). */
export const MODULE_WRITER_DEFAULTS = Object.freeze({
  enabled: false,       // из коробки глухо: даже с ключами генератор молчит
  provider: '',         // '' → фолбэк на провайдера основного агента
  model: '',            // '' → модель агента или дефолт пресета
  apiKey: '',           // '' → ключ агента; пусто и там → фича мертва
  triggerWord: 'модуль', // другой префикс, та же механика ядра (список через запятую)
  users: Object.freeze({ streamer: true, mods: false, vips: false, all: false, list: Object.freeze([]) }),
  maxTokens: 4096,      // потолок ответа модели (длинный код)
  maxModuleKb: 32,      // потолок размера сгенерированного файла
});

export const MODULE_WRITER_COOLDOWN_MS = 30_000;    // не чаще 1 генерации в 30с (бюджет)
export const MODULE_WRITER_API_TIMEOUT_MS = 60_000; // генерация длинная — провайдеру больше времени
export const MODULE_WRITER_CHECK_TIMEOUT_MS = 10_000; // node --check по таймауту
export const MODULE_WRITER_LOAD_TIMEOUT_MS = 15_000;  // пробная загрузка в дочернем процессе
export const MODULE_WRITER_PENDING_TTL_MS = AGENT_CONFIRM_TTL_MS; // окно «модуль да» = 60с

/**
 * Выборка кода из ответа модели: ПЕРВЫЙ блок ```js (или ```javascript).
 * Markdown-мусор вокруг срезается; ```json и прочие языки не берутся.
 * Блока нет → null (честный отказ, а не «поставим что-нибудь»).
 */
export function extractJsCodeBlock(text) {
  const m = String(text ?? '').match(/```(?:js|javascript)\b[ \t]*(?:\r?\n)?([\s\S]*?)(?:\r?\n)?```/i);
  return m ? m[1].trim() : null;
}

/** Имя модуля (от ИИ) → slug имени файла: [a-z0-9-]; пусто/кириллица → 'module'. */
export function slugifyModuleName(name) {
  const slug = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'module';
}

/** Путь хранилища модуля (data/module-store/<name>.json) — тем же правилом имени, что modules.js. */
export function moduleStoreFile(name) {
  const safe = String(name || 'mod').replace(/[^a-zA-Z0-9а-яА-ЯёЁ._-]/g, '_').slice(0, 60) || 'mod';
  return path.join(DATA_DIR, 'module-store', `${safe}.json`);
}

/**
 * Окружение дочерних процессов проверок: экскурс процесс.env ЗАПРЕЩЁН — только
 * PATH (и SystemRoot на Windows, без него-node не стартует). Секретов тут нет
 * и быть не может: ключи живут в settings, не в env.
 */
function childEnv() {
  const env = {};
  if (process.env.PATH) env.PATH = process.env.PATH;
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return env;
}

/** Сжатый справочник API модулей (ДОКУМЕНТАЦИЯ.md → «Модули» + суть modules/example.js). */
export function buildModuleWriterSystemPrompt() {
  return [
    'Ты — генератор модулей Twitch-бота (Node 20+, ESM). По просьбе из чата пиши ГОТОВЫЙ код одного модуля.',
    'Справочник API. Модуль — файл с export default {...}:',
    "• name: 'имя-латиницей' (краткое, для панели), description: 'что делает', settings: {ключ: значение} — настройки по умолчанию.",
    "• commands: { 'имя-без-!': ... } — три формы: строка = простой ответ ('факт': '{user}, котики 🐱', работают шаблоны {user}/{uptime}); объект = фан-схема ({ mode:'roll', rollMin:0, rollMax:100, cooldown:5, response:'{user} на {roll}%' }); async-функция = полный API ('профиль': async (session, args, api) => { await api.say('...'); }).",
    "• events: { 'chat.message': async (m, api) => {}, 'tick': async (_, api) => {} } — хуки ('tick' раз в 20 сек; return false в 'chat.message' перехватывает событие).",
    '• async start(api) / async stop(api) — lifecycle; в stop вызови api.store.save().',
    'Объект api (в командах-функциях, хуках, start/stop):',
    "await api.say(текст) — написать в чат; await api.announce(текст, {color}) — цветной анонс; api.store.get(ключ, дефолт) / api.store.set(ключ, значение) — персистентное хранилище (переживает рестарт); api.setInterval(fn, мс), api.setTimeout(fn, мс) — ТОЛЬКО такие таймеры (обычные setInterval/setTimeout в модулях запрещены — бот их не вычистит); api.log(текст) — запись в лог панели; await api.helix.get/post/del(путь, query) — Twitch Helix токеном бота (например await api.helix.get('/users', { login: ник })).",
    'Правила: не используй require() и импорты кроме node:*; не вставляй адреса и ключи; случайные ответы делай массивом вариантов с рандомным выбором; код цельный и рабочий, без заглушек.',
    'Верни ТОЛЬКО один код-блок ```js ... ``` — без пояснений до и после.',
  ].join('\n');
}

/**
 * 🧬 Генератор модулей. Зависимости — как у ChatAgent (helix/auth/channels для
 * гейтов и чата, journal — общий журнал агента с undo); dir/tempDir/spawner
 * подменяемы для самотеста (БОТ НЕ ДОЛЖЕН писать в настоящий modules\ на тестах).
 */
export class ModuleWriter {
  constructor({
    settings, logs, journal,
    helix = null, auth = null, channels = null,
    dir = MODULES_DIR, tempDir = os.tmpdir(),
    log = null, fetcher = null, spawner = null,
  } = {}) {
    this.settings = settings;
    this.logs = logs;
    this.journal = journal;   // AgentJournal — общий с чат-агентом (undo-кнопка панели)
    this.helix = helix;       // sendMessage — вопросы и отчёты в чат
    this.auth = auth;         // токен бота: отсев собственных сообщений
    this.channels = channels;
    this.dir = dir;           // куда ставим модуль (прод: modules\)
    this.tempDir = tempDir;   // черновики проверок (прод: os.tmpdir, НЕ modules)
    this.log = log;           // (message, level) — системный лог
    this.fetcher = fetcher;   // тесты подставляют мок; прод — глобальный fetch
    this._spawner = spawner;  // тесты подставляют мок; прод — spawn node:child_process
    this._lastApiAt = 0;      // свой кулдаун 30с (бюджет на длинной генерации)
    this._warnedUnconfigured = false;
    this._busy = false;       // СВОЙ семафор: один модуль в «полёте», чат-агент не страдает
    this._pending = null;     // { at, by, broadcasterId, code, name, kb, keys, checkFile } — окно «модуль да»
  }

  cfg() {
    if (!this.settings) return { ...MODULE_WRITER_DEFAULTS, users: { ...MODULE_WRITER_DEFAULTS.users, list: [] } };
    this.settings.agent ??= {};
    this.settings.agent.moduleWriter ??= { ...MODULE_WRITER_DEFAULTS, users: { ...MODULE_WRITER_DEFAULTS.users, list: [] } };
    return this.settings.agent.moduleWriter;
  }

  /** Эффективный конфиг провайдера: пустые поля генератора → фолбэк на основной агент. */
  _effCfg() {
    const w = this.cfg();
    const core = this.settings?.agent ?? {};
    return {
      provider: String(w.provider ?? '').trim() || String(core.provider ?? 'deepseek'),
      apiKey: String(w.apiKey ?? '').trim() || String(core.apiKey ?? ''),
      model: String(w.model ?? '').trim() || String(core.model ?? ''),
      baseUrl: String(w.baseUrl ?? '').trim() || String(core.baseUrl ?? ''),
      maxTokens: Math.max(256, Math.min(8192, Math.round(Number(w.maxTokens) || 4096))),
    };
  }

  /** Сконфигурирован ли генератор: ключ (свой или агента) + известный baseUrl (пресет или свой). */
  configured() {
    const eff = this._effCfg();
    const presetUrl = { openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com/v1', qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', grok: 'https://api.x.ai/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/', custom: '' }[eff.provider] ?? '';
    return Boolean(eff.apiKey) && Boolean(String(eff.baseUrl || presetUrl).trim());
  }

  _systemLog(message, level = 'info') {
    try {
      if (typeof this.log === 'function') this.log(message, level);
      else this.logs?.system?.push?.({ level, message });
    } catch { /* лог не должен ронять генератор */ }
  }

  /** Лёгкий срез для /api/state (внутри agent-среза; ключи — только через /api/settings). */
  state() {
    const cfg = this.cfg();
    return {
      enabled: cfg.enabled === true,
      triggerWord: String(cfg.triggerWord ?? ''),
      configured: this.configured(),
      own: Boolean(String(cfg.apiKey ?? '').trim()),
    };
  }

  /**
   * Вход сообщений чата (index.js зовёт рядом с агентом, НЕ дожидаясь).
   * Все гейты внутри; любой сбой ловится — конвейер чата не страдает.
   */
  async handleChat(event) {
    try {
      const cfg = this.cfg();
      if (cfg?.enabled !== true) return; // из коробки глухо — даже с ключами
      const query = parseAgentTrigger(String(event?.message?.text ?? ''), cfg.triggerWord);
      if (!query) return; // не обращение к генератору
      // собственные сообщения (и ответы бота) генератор не триггерит
      const senderId = String(event?.chatter_user_id ?? '');
      const senderLogin = String(event?.chatter_user_login ?? '').toLowerCase();
      if ((this.auth?.tokens?.userId && senderId === String(this.auth.tokens.userId))
        || (this.auth?.tokens?.login && senderLogin === String(this.auth.tokens.login).toLowerCase())) return;
      const broadcasterId = String(event?.broadcaster_user_id ?? '');
      const inCircle = agentUserAllowed(
        { userId: event?.chatter_user_id, login: event?.chatter_user_login, badges: event?.badges ?? [] },
        cfg,
        broadcasterId,
      );
      if (!inCircle) return; // вне круга — тишина
      // второй шаг: «модуль да» от автора заявки (или стримера) в окне TTL
      if (this._pending) {
        const p = this._pending;
        if (Date.now() - p.at > MODULE_WRITER_PENDING_TTL_MS) {
          this._pending = null; // окно вышло — черновик умирает в temp, ничего не ставится
          this._journalAdd({ tool: 'module_preview', ok: false, user: p.by, channel: broadcasterId, args: 'TTL', result: 'окно подтверждения истекло — модуль не установлен' });
        } else if (p.broadcasterId === broadcasterId && isAgentConfirmWord(query)
          && (senderLogin === p.by || senderId === broadcasterId)) {
          this._pending = null;
          try {
            const file = this._install(p);
            try { await this._say(broadcasterId, `агент: модуль «${p.name}» установлен (modules/${path.basename(file)}) — команды заработают через пару секунд 🧬`); } catch { /* чат недоступен — журнал уже знает */ }
          } catch (e) {
            this._journalAdd({ tool: 'module_write', ok: false, user: senderLogin, channel: broadcasterId, args: `install ${p.name}`, result: `установка не удалась: ${agentErrorText(e)}`, undo: null });
            try { await this._say(broadcasterId, `агент: модуль не установлен — ${agentErrorText(e)}`); } catch { /* чат недоступен */ }
          }
          return;
        }
      }
      if (!this.configured()) {
        // включён, но ключа нет ни у генератора, ни у агента: один warn, в чате тишина
        if (!this._warnedUnconfigured) {
          this._warnedUnconfigured = true;
          this._systemLog('🧬 Генератор модулей включён, но ключа нет (ни своего, ни у агента) — пока молчу', 'warn');
        }
        return;
      }
      // свой кулдаун между генерациями: молчаливый игнор (защита бюджета)
      if (Date.now() - this._lastApiAt < MODULE_WRITER_COOLDOWN_MS) return;
      // свой семафор: не более 1 модуля в «полёте»
      if (this._busy) return;
      this._lastApiAt = Date.now();
      this._busy = true;
      try {
        const r = await this._generate(query, broadcasterId);
        const kb = Math.round(r.kb * 10) / 10;
        if (r.ok) {
          this._pending = { at: Date.now(), by: senderLogin, broadcasterId, code: r.code, name: r.name, kb: r.kb, keys: r.keys, checkFile: r.checkFile };
          const what = [r.keys.includes('commands') ? 'commands' : '', r.keys.includes('events') ? 'events' : ''].filter(Boolean).join(', ') || '—';
          this._journalAdd({ tool: 'module_preview', ok: true, user: senderLogin, channel: broadcasterId, args: query, result: `модуль «${r.name}» (${kb} КБ) готов — жду «${cfg.triggerWord} да»` });
          try {
            await this._say(broadcasterId, `⚠️ агент: модуль "${r.name}" (${kb} КБ, ключи: ${what}) готов. Напиши "${cfg.triggerWord} да" для установки (60 сек)`);
          } catch { /* чат недоступен — намерение живёт по TTL */ }
        } else {
          // отказ: код остаётся черновиком в temp, в modules\ ничего не попадает
          this._journalAdd({ tool: 'module_preview', ok: false, user: senderLogin, channel: broadcasterId, args: query, result: `отказ: ${r.reason}${r.checkFile ? `; черновик: ${r.checkFile}` : ''}` });
          try { await this._say(broadcasterId, `агент: модуль не получился — ${r.reason}`); } catch { /* чат недоступен */ }
        }
      } catch (e) {
        this._journalAdd({ tool: 'module_preview', ok: false, user: senderLogin, channel: broadcasterId, args: query, result: `сбой генерации: ${agentErrorText(e)}` });
        this._systemLog(`🧬 Генератор модулей: провайдер недоступен — ${agentErrorText(e)}`, 'warn');
        try { await this._say(broadcasterId, `генератор модулей недоступен: ${agentErrorText(e)}`); } catch { /* чат недоступен — уже предупредили в лог */ }
      } finally {
        this._busy = false;
      }
    } catch (e) {
      this._systemLog(`🧬 Генератор модулей: сбой обработки — ${e?.message ?? e}`, 'error');
    }
  }

  /**
   * 🧪 Тест из панели (экшен modulewritertest): полный пайплайн от лица
   * стримера, но БЕЗ записи в modules\ и без окна подтверждения — проверка кода
   * + отчёт в панель. Гейты чата обходим (явный клик хозяйки); ключ честный.
   */
  async runTest(text) {
    const query = String(text ?? '').trim().slice(0, 500);
    if (!query) throw new Error('напиши текст запроса');
    if (!this.configured()) throw new Error('сначала вставь ключ провайдера — свой или ключ агента (panel → 🤖 Агент)');
    if (this._busy) throw new Error('генератор сейчас занят в чате — повтори через полминуты');
    this._busy = true;
    try {
      const r = await this._generate(query, '');
      if (!r.ok) return `❌ ${r.reason}${r.checkFile ? ` (черновик сохранён: ${r.checkFile})` : ''}`;
      const kb = Math.round(r.kb * 10) / 10;
      return `✅ код прошёл проверки: модуль «${r.name}», ${kb} КБ, экспорт: ${r.keys.join(', ')}. Это тест — файл НЕ установлен; черновик: ${r.checkFile}`;
    } catch (e) {
      throw new Error(agentErrorText(e));
    } finally {
      this._busy = false;
    }
  }

  /**
   * Пайплайн генерации: промпт → провайдер (БЕЗ tools) → выборка кода →
   * (а) лимит размера → (б) node --check черновика в temp → (в) пробная
   * загрузка изолированным дочерним процессом (env без секретов) → слепок
   * экспорта {keys, name}. Счётчики usage — общий бюджет с агентом.
   */
  async _generate(query, broadcasterId) {
    void broadcasterId;
    const wcfg = this.cfg();
    const eff = this._effCfg();
    const core = this.settings.agent;
    core.requestsTotal = (Number(core.requestsTotal) || 0) + 1;
    const messages = [
      { role: 'system', content: buildModuleWriterSystemPrompt() }, // константа: текст юзера в system не попадает
      { role: 'user', content: query },
    ];
    // tools НЕ передаём ВООБЩЕ: у генератора нет инструментов, только текст с кодом
    let json;
    try {
      json = await this._chat(eff, messages);
    } finally {
      this._saveSettings(); // счётчики — один сейв на генерацию
    }
    const used = parseUsage(json);
    if (used) {
      core.tokensTotal = (Number(core.tokensTotal) || 0) + used;
      core.tokensStream = (Number(core.tokensStream) || 0) + used;
      this._saveSettings();
    }
    const code = extractJsCodeBlock(String(json?.choices?.[0]?.message?.content ?? ''));
    if (!code) return { ok: false, reason: 'модель не вернула код в блоке ```js' };
    // (а) размер: черновик пишем в temp ДО отказа — код не теряется
    const maxKb = Math.max(8, Math.min(256, Math.round(Number(wcfg.maxModuleKb) || 32)));
    const bytes = Buffer.byteLength(code, 'utf8');
    const kb = bytes / 1024;
    const tmpDir = fs.mkdtempSync(path.join(this.tempDir, 'mw-'));
    const checkFile = path.join(tmpDir, `draft-${Date.now()}.js`);
    fs.writeFileSync(checkFile, code, 'utf8');
    if (bytes > maxKb * 1024) return { ok: false, reason: `код ${Math.round(kb)} КБ больше лимита ${maxKb} КБ`, kb, checkFile };
    // (б) синтаксис: node --check по черновику (путь в temp, НЕ в modules)
    const chk = await this._run(process.execPath, ['--check', checkFile], MODULE_WRITER_CHECK_TIMEOUT_MS);
    if (chk.code !== 0) return { ok: false, reason: 'синтаксическая ошибка в коде', kb, checkFile };
    // (в) пробная загрузка в изолированном дочернем процессе: топ-левел код
    // исполняется — потому установка и просит подтверждение; env без секретов
    const script = `import(${JSON.stringify(pathToFileURL(checkFile).href)}).then((m)=>{const d=m.default??m;if(!d||typeof d!=='object'||Array.isArray(d))process.exit(2);console.log(JSON.stringify({keys:Object.keys(d),name:typeof d.name==='string'?d.name:''}))}).catch(()=>process.exit(1))`;
    const load = await this._run(process.execPath, ['--input-type=module', '-e', script], MODULE_WRITER_LOAD_TIMEOUT_MS);
    if (load.code !== 0) {
      const why = load.code === 2 ? 'экспорт модуля — не объект' : 'модуль падает при загрузке';
      return { ok: false, reason: `${why}${load.stderr ? `: ${String(load.stderr).slice(0, 120)}` : ''}`, kb, checkFile };
    }
    let parsed;
    try { parsed = JSON.parse(String(load.stdout).trim().split('\n').pop()); } catch { parsed = null; }
    if (!parsed || !Array.isArray(parsed.keys)) return { ok: false, reason: 'не смогли разобрать экспорт модуля', kb, checkFile };
    const name = String(parsed.name ?? '').trim().slice(0, 60) || 'module';
    return { ok: true, code, name, keys: parsed.keys.map((k) => String(k).slice(0, 40)), kb, checkFile };
  }

  /** Установка по подтверждению: файл modules/ai-<slug>-<timestamp>.js — имя считает бот. */
  _install(p) {
    const slug = slugifyModuleName(p.name);
    const file = path.join(this.dir, `ai-${slug}-${Date.now()}.js`);
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(file, p.code, 'utf8');
    // fs.watch ModuleManager перегрузит список сам через полсекунды — hot-reload
    this._journalAdd({
      tool: 'module_write',
      ok: true,
      user: p.by,
      channel: p.broadcasterId,
      args: `install ${p.name}`,
      result: `модуль «${p.name}» установлен: ${path.basename(file)}`,
      undo: { possible: true, type: 'module_delete', data: { file, storeFile: moduleStoreFile(p.name) } },
    });
    try { fs.rmSync(p.checkFile, { force: true }); } catch { /* черновик в temp — не критично */ }
    return file;
  }

  /**
   * Запуск дочернего процесса с таймаутом: { code, stdout, stderr }.
   * Тесты подменяют spawner; прод — spawn с минимальным env (без process.env!).
   */
  _run(cmd, args, timeoutMs) {
    if (typeof this._spawner === 'function') return this._spawner(cmd, args, { timeoutMs, env: childEnv() });
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(cmd, args, { env: childEnv(), windowsHide: true });
      } catch (e) {
        resolve({ code: -1, stdout: '', stderr: String(e?.message ?? e) });
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => { if (!settled) child.kill(); }, timeoutMs);
      timer.unref?.();
      const done = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout: String(stdout).slice(0, 100_000), stderr: String(stderr).slice(0, 100_000) });
      };
      child.stdout?.on('data', (d) => { stdout += d; });
      child.stderr?.on('data', (d) => { stderr += d; });
      child.on('error', (e) => { stderr += String(e?.message ?? e); done(-1); });
      child.on('close', (code) => done(code ?? -1));
    });
  }

  /** Вызов /chat/completions (без tools). Ошибки — как у ядра: AgentApiError-sense. */
  async _chat(eff, messages) {
    const req = buildChatRequest({ cfg: eff, messages });
    if (!req.url) throw new Error('провайдер не настроен: baseUrl пуст');
    if (!req.body.model) throw new Error('модель не выбрана');
    const doFetch = this.fetcher ?? fetch;
    let res;
    try {
      res = await doFetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(MODULE_WRITER_API_TIMEOUT_MS),
      });
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new Error('провайдер не ответил за 60 сек');
      throw new Error(e?.cause?.message || e?.message || 'сеть недоступна');
    }
    const json = await res.json?.().catch?.(() => null) ?? null;
    if (!res.ok) {
      const msg = json?.error?.message || json?.message || `HTTP ${res.status}`;
      const err = new Error(String(msg).slice(0, 200));
      err.status = res.status;
      throw err;
    }
    return json;
  }

  _journalAdd({ tool, ok, user, channel, args, result, undo = null }) {
    try {
      this.journal?.add?.({
        at: Date.now(),
        via: 'chat',
        user: String(user ?? ''),
        tool: String(tool ?? ''),
        args: String(args ?? '').slice(0, 200),
        ok: Boolean(ok),
        result: String(result ?? '').slice(0, 120),
        channel: String(channel ?? '').slice(0, 40),
        undo,
      });
    } catch { /* журнал не должен ронять генератор */ }
  }

  _saveSettings() {
    try { saveJson(SETTINGS_FILE, this.settings); } catch { /* сейв счётчиков — панель повторит при следующем сохранении */ }
  }

  async _say(broadcasterId, text) {
    if (!this.helix?.sendMessage || !this.auth?.tokens?.userId) return;
    await this.helix.sendMessage({
      broadcasterId: String(broadcasterId),
      senderId: this.auth.tokens.userId,
      text: String(text).slice(0, AGENT_ANSWER_MAX),
    });
  }
}
