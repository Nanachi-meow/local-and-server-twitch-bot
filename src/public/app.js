// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/* Панель управления: ванильный JS, поллинг раз в 2 секунды. */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- шрифты для редакторов раскладки (виджет-объекты) ----------
const FONT_CHOICES = [
  ['', 'По умолчанию (наследует оверлей)'],
  ['Consolas, monospace', 'Consolas / моноширинный'],
  ["'Courier New', monospace", 'Courier New'],
  ['Arial, sans-serif', 'Arial / без засечек'],
  ["'Segoe UI', sans-serif", 'Segoe UI'],
  ["'Times New Roman', serif", 'Times New Roman / с засечками'],
  ['Georgia, serif', 'Georgia'],
  ["'Comic Sans MS', cursive", 'Рукописный (Comic Sans)'],
  ["'Segoe Print', cursive", 'Segoe Print'],
];
const fontOptions = (val) => FONT_CHOICES
  .map(([v, l]) => `<option value="${esc(v)}"${(v || '') === (val || '') ? ' selected' : ''}>${l}</option>`)
  .join('');

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** «24.12.2026, 20:17» — дата и время (цитаты и т.п., где одного времени мало). */
function fmtDateTime(ts) {
  const d = new Date(ts);
  if (!ts || Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}ч ${m}м ${s % 60}с` : `${m}м ${s % 60}с`;
}

let toastTimer = null;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast ${isError ? 'err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

// Не даём опросу состояния затирать поля настроек, пока их заполняют
let settingsFormTouched = false;
['cfg-client-id', 'cfg-client-secret', 'cfg-port'].forEach((id) => {
  const el = document.getElementById(id);
  el?.addEventListener('input', () => { settingsFormTouched = true; });
});

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

// ---------------- черновики редакторов: F5 без молчаливой потери (№16) ----------------
// 'dt' | 'wod' | 'plp' | 'aso' | 'wh' | 'da' | 'ov' — у каждого свой «тумблер грязи»:
// ставится на любой жест изменения (push-снимок истории/редактирование),
// снимается кнопкой «Сохранить …» СООТВЕТСТВУЮЩЕГО редактора.
const editorDirty = new Set();
function editorDirtyOn(name) { editorDirty.add(name); }
function editorDirtyOff(name) { editorDirty.delete(name); }
function isEditorDirty() { return editorDirty.size > 0; }
window.addEventListener('beforeunload', (e) => {
  if (!isEditorDirty()) return;
  // в активном редакторе есть несохранённые изменения — просим подтверждение
  e.preventDefault();
  e.returnValue = '';
});

// ---------------- вкладки ----------------

$$('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.tab').forEach((b) => b.classList.remove('active'));
    $$('.tabpane').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`#tab-${btn.dataset.tab}`).classList.add('active');
    try { localStorage.setItem('panel:tab', btn.dataset.tab); } catch {}
    // вкладка была скрыта — превью раскладки музыки рисовалось с нулевой шириной; перерисуем
    // 🤖 баллы канала Twitch: грузим один раз при первом открытии дашборда (не в poll())
    if (btn.dataset.tab === 'dashboard') requestAnimationFrame(() => loadBotPoints());
    if (btn.dataset.tab === 'songs') {
      requestAnimationFrame(() => { plpEngine.rerender(); });
      // форма музыки ещё не гидратирована (бот лежал при старте панели) — не ждем
      // очередного тика ретрая: тянем сразу, как только вкладку открыли руками
      if (sgSvcDown) setTimeout(bootSongsTab, 0);
    }
    if (btn.dataset.tab === 'autoso') requestAnimationFrame(() => { asoEngine.rerender(); });
    if (btn.dataset.tab === 'overlay') requestAnimationFrame(() => { wodEngine.rerender(); whEdLoad(whOverlay); ovHydrate(window.__settings); });
    // 🤖 агент: настройки и журнал тянем по открытию вкладки (НЕ в poll —journal тяжёлый)
    if (btn.dataset.tab === 'agent') {
      loadAgentSettings().catch(() => {});
      loadAgentJournal().catch(() => {});
      loadMwPending().catch(() => {});
    }
  });
});

// подвкладки внутри вкладки (Команды → Кастомные / Встроенные)
$$('.subtab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const pane = btn.closest('.tabpane');
    if (!pane) return;
    pane.querySelectorAll('.subtab').forEach((b) => b.classList.remove('active'));
    pane.querySelectorAll('[id^="sub-"]').forEach((d) => d.classList.add('hidden'));
    btn.classList.add('active');
    const target = pane.querySelector(`#sub-${btn.dataset.subtab}`);
    if (target) target.classList.remove('hidden');
    try { localStorage.setItem(`panel:subtab:${pane.id.replace('tab-', '')}`, btn.dataset.subtab); } catch {}
  });
});

// после F5 — вернуться на вкладку/подвкладку, где пользователь был (клик = тот же путь, что руками)
(() => {
  let savedTab = null;
  try { savedTab = localStorage.getItem('panel:tab'); } catch {}
  if (savedTab && $(`.tab[data-tab="${savedTab}"]`)) {
    $(`.tab[data-tab="${savedTab}"]`).click();
    let savedSub = null;
    try { savedSub = localStorage.getItem(`panel:subtab:${savedTab}`); } catch {}
    if (savedSub && $(`#tab-${savedTab} .subtab[data-subtab="${savedSub}"]`)) {
      $(`#tab-${savedTab} .subtab[data-subtab="${savedSub}"]`).click();
    }
  }
})();
document.addEventListener('click', (e) => {
  const link = e.target.closest('.goto-tab');
  if (!link) return;
  e.preventDefault();
  const btn = $(`.tab[data-tab="${link.dataset.tab}"]`);
  if (btn) btn.click();
  // data-subtab — сразу нужная подвкладка (например, Настройки → 🗣 TTS)
  if (link.dataset.subtab) $(`#tab-${link.dataset.tab} .subtab[data-subtab="${link.dataset.subtab}"]`)?.click();
});

// ---------------- hash-баннеры ----------------

function handleHash() {
  const hash = decodeURIComponent(location.hash || '');
  if (!hash) return;
  const banner = $('#banner');
  if (hash.startsWith('#ok:broadcaster')) {
    banner.textContent = '✅ Стример залогинен — бот видит списания наград канала.';
    banner.className = 'banner ok';
  } else if (hash.startsWith('#ok')) {
    banner.textContent = '✅ Успех! Бот залогинен.';
    banner.className = 'banner ok';
  } else if (hash.startsWith('#vodok')) {
    banner.textContent = '✅ YouTube подключён — автосохранение VOD готово (включи тумблер, если ещё не включён).';
    banner.className = 'banner ok';
  } else if (hash.startsWith('#daerr:')) {
    banner.textContent = `❌ DonationAlerts: ${hash.slice(8)}`;
    banner.className = 'banner err';
  } else if (hash.startsWith('#daok')) {
    banner.textContent = '✅ DonationAlerts подключён — донаты идут по опросу (проверка: кнопка «🔌 Проверить» в карточке).';
    banner.className = 'banner ok';
  } else if (hash.startsWith('#voder:')) {
    banner.textContent = `❌ YouTube: ${hash.slice(7)}`;
    banner.className = 'banner err';
  } else if (hash.startsWith('#err:')) {
    banner.textContent = `❌ ${hash.slice(5)}`;
    banner.className = 'banner err';
  }
  // закрывается кликом (✕ справа) или сам: успех — через 8 сек, ошибка — через 20 (чтобы успеть прочитать)
  banner.title = 'нажми, чтобы закрыть';
  setTimeout(() => banner.classList.add('hidden'), banner.classList.contains('err') ? 20000 : 8000);
  history.replaceState(null, '', location.pathname);
}
$('#banner')?.addEventListener('click', () => $('#banner').classList.add('hidden'));
$('#toast')?.addEventListener('click', () => { clearTimeout(toastTimer); $('#toast').classList.add('hidden'); });

// ---------------- логи ----------------

const lastIds = { chat: 0, events: 0, system: 0 };

function appendLog(container, html, isAtBottom) {
  const div = document.createElement('div');
  div.className = 'row';
  div.innerHTML = html;
  container.appendChild(div);
  while (container.children.length > 250) container.removeChild(container.firstChild);
  if (isAtBottom) { if (container._jump) container._jump.toBottom(); else container.scrollTop = container.scrollHeight; }
  else container._jump?.bump(); // листаешь историю — копим «новых» на кнопке ↓
}

/**
 * «Прилипла ли лента к низу». Скрытая лента (вкладка не открыта, высота 0) меряться не может —
 * раньше она считалась «внизу», scrollTop на скрытом элементе не срабатывал, и после открытия
 * вкладки чат стоял на старых сообщениях и дальше не листался. Теперь помним выбор человека:
 * пока он сам не отлистал вверх — лента едет к новым.
 */
function atBottom(el) {
  if (el && el._stick !== undefined) return el._stick;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}
const measureBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 40;

/**
 * Кнопка «↓ к новым» поверх ленты (как в Telegram): видна, пока лента пролистана вверх,
 * показывает, сколько пришло новых строк; клик — плавно в самый низ.
 */
function attachJumpButton(el) {
  if (!el || el._jump) return;
  const wrap = document.createElement('div');
  wrap.className = 'log-wrap';
  el.parentNode.insertBefore(wrap, el);
  wrap.appendChild(el);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'log-jump hidden';
  btn.title = 'к последним сообщениям';
  btn.innerHTML = '<span class="log-jump-arrow">↓</span><span class="log-jump-n hidden"></span>';
  wrap.appendChild(btn);
  const nEl = btn.querySelector('.log-jump-n');
  let unread = 0;
  el._stick = true; // по умолчанию — к новым
  let auto = false; // наш собственный скролл к низу не считается «человек отлистал»
  const sync = () => {
    const bottom = el._stick;
    if (bottom) { unread = 0; nEl.classList.add('hidden'); }
    btn.classList.toggle('hidden', bottom);
  };
  let autoTimer = null;
  const toBottom = (smooth = false) => {
    if (!el.clientHeight) return; // скрыта — докрутим, когда откроют (ResizeObserver)
    if (measureBottom(el) && !smooth) { el.scrollTop = el.scrollHeight; return; }
    auto = true; // промежуточные события плавной прокрутки — не «человек отлистал»
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => { auto = false; }, 1000); // страховка
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };
  el.addEventListener('scroll', () => {
    if (!el.clientHeight) return; // скрытая вкладка — не меряем
    if (measureBottom(el)) { el._stick = true; auto = false; } // доехали — дальше всё снова от человека
    else if (!auto) el._stick = false;
    sync();
  }, { passive: true });
  // вкладку открыли / окно поменяло размер: прилипшую ленту — сразу к новым
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { if (el.clientHeight && el._stick) toBottom(); }).observe(el);
  }
  btn.addEventListener('click', () => {
    el._stick = true;
    toBottom(true);
    sync();
  });
  el._jump = {
    bump() {
      unread++;
      nEl.textContent = unread > 99 ? '99+' : String(unread);
      nEl.classList.remove('hidden');
      btn.classList.remove('hidden');
    },
    toBottom,
  };
}
attachJumpButton($('#log-chat'));
attachJumpButton($('#log-events'));

function renderLogs(data) {
  const chatEl = $('#log-chat');
  const chatBottom = atBottom(chatEl);
  for (const m of data.chat) {
    const lvl = m.level && m.level !== 'everyone' ? `<span class="lvl">(${esc(m.level)})</span>` : '';
    const ch = m.channel ? `<span class="ch">#${esc(m.channel)}</span>` : '';
    // 🎨 ник автора — его фактический цвет из Twitch (EventSub chat.message.color);
    // строка уходит в innerHTML, поэтому в style пускаем ТОЛЬКО #RRGGBB (мимо — CSS-акцент, как раньше)
    const nc = /^#[0-9a-fA-F]{6}$/.test(String(m.color || '')) ? ` style="color:${m.color}"` : '';
    appendLog(chatEl, `<span class="time">${fmtTime(m.ts)}</span>${ch}<span class="who"${nc}>${esc(m.user || m.login)}</span>${lvl}${esc(m.text)}`, chatBottom);
  }
  const evEl = $('#log-events');
  const evBottom = atBottom(evEl);
  for (const l of data.events) {
    const ch = l.channel ? ` <span class="ch">#${esc(l.channel)}</span>` : '';
    appendLog(evEl, `<span class="time">${fmtTime(l.ts)}</span><span class="kind">[${esc(l.kind)}]</span>${ch} ${esc(l.text)}`, evBottom);
  }
  // системные — в общую ленту событий, серым
  for (const l of data.system) {
    const cls = l.level === 'error' ? 'error' : '';
    appendLog(evEl, `<span class="time">${fmtTime(l.ts)}</span><span class="${cls}">⚙︎ ${esc(l.message)}</span>`, evBottom);
  }
  lastIds.chat = data.chat.length ? data.chat[data.chat.length - 1].id : lastIds.chat;
  lastIds.events = data.events.length ? data.events[data.events.length - 1].id : lastIds.events;
  lastIds.system = data.system.length ? data.system[data.system.length - 1].id : lastIds.system;
}

function renderChannelChips(list) {
  const el = $('#cfg-channels');
  if (!el) return;
  const key = list.join(',');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = list.length
    ? list.map((c) => `<span class="chip ok" data-login="${esc(c)}">#${esc(c)} <b class="ch-x" title="убрать канал">✕</b></span>`).join('')
    : '<span class="chip err">каналы не добавлены</span>';
}

async function saveChannels(newList, { allowEmpty = false } = {}) {
  if (!newList.length && !allowEmpty) { toast('Нужен хотя бы один канал', true); return false; }
  await api('/api/config', { method: 'POST', body: JSON.stringify({ channels: newList }) });
  toast('Каналы обновлены — бот перенастраивается ✅');
  return true;
}

$('#channel-add-btn').addEventListener('click', async () => {
  const input = $('#cfg-channel-add');
  const val = input.value.trim().replace(/^@/, '').toLowerCase();
  if (!val) return;
  const cur = (window.__state?.config?.channels ?? []).filter(Boolean);
  if (cur.includes(val)) { toast('Такой канал уже в списке', true); return; }
  if (cur.length >= 10) { toast('Максимум 10 каналов', true); return; }
  try {
    if (await saveChannels([...cur, val])) input.value = '';
  } catch (e) { toast(e.message, true); }
});

$('#cfg-channels').addEventListener('click', async (e) => {
  const chip = e.target.closest('.chip[data-login]');
  if (!chip) return;
  if (!confirm(`Убрать канал #${chip.dataset.login}?`)) return;
  const cur = (window.__state?.config?.channels ?? []).filter(Boolean);
  try { await saveChannels(cur.filter((c) => c !== chip.dataset.login)); } catch (err) { toast(err.message, true); }
});

function qaChannel() {
  const sel = $('#qa-channel');
  return sel && sel.value ? sel.value : undefined;
}

// ---------------- статус ----------------

function setChip(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = `chip ${cls || ''}`;
}

let __botStartedAt = null; // время старта бота — для локального тика аптайма каждую секунду

// аптайм тикает сам каждую секунду (сервер опрашивается раз в 2с — без этого счётчик прыгал бы по 2)
setInterval(() => {
  const el = $('#st-uptime');
  if (el && __botStartedAt) el.textContent = fmtDuration(Date.now() - __botStartedAt);
}, 1000);

function renderState(st) {
  const { auth: a, runtime: rt, configured } = st;
  try { dtRender(st); } catch {}
  const chans = st.config?.channels ?? [];
  setChip('#chip-config',
    chans.length ? `каналы: ${chans.map((c) => '@' + c).join(' ')}` : 'каналы не заданы',
    chans.length ? 'ok' : 'err');
  setChip('#chip-auth', a.login ? 'бот: ' + a.login : 'нет входа', a.login ? (a.status === 'ok' ? 'ok' : 'warn') : 'warn');
  const subsOk = Object.values(rt.eventsub?.subStatus || {}).filter((s) => s === 'ok').length;
  const subsTotal = Object.keys(rt.eventsub?.subStatus || {}).length;
  setChip('#chip-conn',
    rt.eventsub?.connected ? `чат подключен (${subsOk}/${subsTotal || '?'} подписок)` : 'чат отключен',
    rt.eventsub?.connected ? 'ok' : 'err');
  $('#chip-version').textContent = `v${st.version}`;
  const badge = $('#version-badge');
  if (badge) badge.textContent = `v${st.version}`;
  wnMaybeShow(st.version); // 📰 «Что нового» — один раз после обновления

  // 📣 обновления: постоянный бейдж, пока hasUpdate; тост — строго один за сессию
  const up = st.updates ?? {};
  const chipUp = $('#chip-update');
  if (chipUp) {
    chipUp.classList.toggle('hidden', !up.hasUpdate);
    if (up.hasUpdate) {
      chipUp.textContent = `📣 v${up.latest} доступна`;
      if (!updToastShown) {
        updToastShown = true;
        toast(`📣 Вышла v${up.latest} — ${UPD_HINT}`);
      }
    }
  }
  try { renderUpdStatus(up); } catch {}

  const onboarding = $('#onboarding');
  if (configured && a.login && rt.eventsub?.connected) {
    onboarding.classList.add('hidden');
  } else {
    onboarding.classList.remove('hidden');
    $('#step1').style.opacity = configured ? '.55' : '';
    $('#step2').style.opacity = configured ? '.55' : '';
    $('#step3').style.opacity = a.login ? '.55' : '';
    $('#step4').style.opacity = rt.eventsub?.connected ? '.55' : '';
  }

  // статистика
  // локальный тик каждую секунду: храним старт, компенсируя сдвиг часов браузера (skew сервера = st.now - Date.now())
  __botStartedAt = st.startedAt - (st.now - Date.now());
  $('#st-uptime').textContent = fmtDuration(st.now - st.startedAt);
  $('#st-msg').textContent = st.counters.messagesSeen ?? 0;
  $('#st-cmd').textContent = st.counters.commandsRun ?? 0;
  $('#st-follow').textContent = st.counters.follow ?? 0;
  $('#st-raid').textContent = st.counters.raid ?? 0;
  $('#st-sub').textContent = st.counters.sub ?? 0;

  const uriBot = $('#redirect-uri');
  if (uriBot) uriBot.textContent = `http://localhost:${st.port}/auth/callback`;
  const uriBc = $('#redirect-uri-broadcaster');
  if (uriBc) uriBc.textContent = `http://localhost:${st.port}/auth/broadcaster/callback`;

  // настройки: обновляем поля только если их не редактируют прямо сейчас
  if (!settingsFormTouched) {
    $('#cfg-client-id').value = st.config.clientId || '';
    $('#cfg-port').value = st.port;
  }
  $('#cfg-secret-hint').textContent = st.config.clientSecret ? '(уже сохранён)' : '';

  // список каналов (чипы), предупреждение про аккаунт бота
  renderChannelChips(chans);
  $('#channel-self-warn').classList.toggle('hidden', !(a.login && chans.includes(a.login)));

  // селектор канала для быстрых действий: пересобираем только при изменении списка
  const sel = $('#qa-channel');
  const selKey = chans.join(',');
  if (sel.dataset.key !== selKey) {
    const prev = sel.value;
    sel.innerHTML = chans.length
      ? chans.map((c) => `<option value="${esc(c)}">#${esc(c)}</option>`).join('')
      : '<option value="">каналов нет</option>';
    if (chans.includes(prev)) sel.value = prev;
    sel.dataset.key = selKey;
  }
  // «Войти» показываем только пока входа нет: после входа прячем — иначе
  // Twitch каждый раз просит «Authorize» и выглядит как «опять авторизуйся»
  $('#auth-login').classList.toggle('hidden', !configured || Boolean(a.login));
  $('#auth-logout').classList.toggle('hidden', !a.login);
  $('#auth-info').innerHTML = a.login
    ? `Вход выполнен: <b>${esc(a.login)}</b>${a.expiresAt ? ` · токен истекает ${new Date(a.expiresAt).toLocaleString('ru-RU')}` : ''}`
    : '';

  // строка «баллы бота: N» (внутренняя points-система; строки нет у логина — сервер отдаёт 0)
  const botPointsEl = $('#bot-points');
  if (botPointsEl) botPointsEl.innerHTML = `баллы бота: <b>${Number(st.botPoints ?? 0)}</b>`;

  // «👑 Награды канала»: статус второго входа (стримером)
  const bc = st.broadcaster ?? {};
  $('#broadcaster-login').classList.toggle('hidden', Boolean(bc.login));
  $('#broadcaster-logout').classList.toggle('hidden', !bc.login);
  $('#broadcaster-info').innerHTML = bc.login
    ? `Вход как стример: <b>${esc(bc.login)}</b>${bc.expiresAt ? ` · токен истекает ${new Date(bc.expiresAt).toLocaleString('ru-RU')}` : ''} — списания наград видны`
    : 'Стример не залогинен — без этого бот не видит списания наград канала.';

  if (rt.lastError) {
    setChip('#chip-conn', 'ошибка', 'err');
  }

  // 💾 VOD: статус модуля + журнал (обновляется вместе с остальным состоянием)
  try { renderVodState(st); } catch {}

  // 💰 DA OAuth: статус подключения DonationAlerts (карточка в Настройках → 💰 Донаты)
  try { renderDaOAuthState(st); } catch {}

  // 🤖 агент: лёгкий срез /api/state — только числа/статус; журнал отдельно (кнопка «Обновить»)
  try { renderAgentState(st.agent); } catch {}

  window.__state = st;
}

// ---------------- быстрый опрос ----------------

let pollBusy = false;
let pollDown = false; // индикатор обрыва уже висит в шапке
let pollDownToastAt = 0; // тост об обрыве не чаще раза в минуту (не спамим при моргании)

async function poll() {
  if (pollBusy) return;
  pollBusy = true;
  try {
    const [st, logsData] = await Promise.all([
      api('/api/state'),
      api(`/api/logs?chat=${lastIds.chat}&events=${lastIds.events}&system=${lastIds.system}`),
    ]);
    renderState(st);
    renderLogs(logsData);
    if (pollDown) { // связь вернулась — индикатор гаснет
      pollDown = false;
      $('#chip-panel').classList.add('hidden');
    }
  } catch (e) {
    // бот/панель недоступны (рестарт, сеть): честный статус вместо молчания —
    // чип в шапке на всё время обрыва + один тост на обрыв (не на каждый тик)
    pollDown = true;
    const chip = $('#chip-panel');
    chip.textContent = '⚠ бот недоступен — переподключаюсь…';
    chip.classList.remove('hidden');
    if (Date.now() - pollDownToastAt > 60_000) {
      pollDownToastAt = Date.now();
      toast('Бот недоступен — переподключаюсь…', true);
    }
  } finally {
    pollBusy = false;
  }
}

// ---------------- команды ----------------

const LEVEL_RU = { everyone: 'все', follower: 'фоловеры', sub: 'сабы', vip: 'vip', mod: 'моды', broadcaster: 'стример' };

// ---------------- доступ: набор ролей (контекстное меню) ----------------

const ACCESS_ROLES = [
  ['everyone', '🎭 все'],
  ['follower', '👣 фоловеры'],
  ['sub', '💜 сабы'],
  ['vip', '💎 випы'],
  ['mod', '🛡 моды'],
];
const ACCESS_ORDER = { everyone: 0, follower: 0.5, sub: 1, vip: 2, mod: 3, broadcaster: 4 };

function accessSummary(allow, level) {
  const a = (Array.isArray(allow) ? allow : []).filter(Boolean);
  if (a.length) {
    return [...a].sort((x, y) => (ACCESS_ORDER[x] ?? 9) - (ACCESS_ORDER[y] ?? 9))
      .map((r) => LEVEL_RU[r] ?? r).join(' + ');
  }
  const l = level || 'everyone';
  return l === 'everyone' ? 'все' : `${LEVEL_RU[l] ?? l}+`;
}

/** HTML кнопки выбора доступа. kind: 'custom' (сохранение через 💾) или 'builtin' (применяется сразу). */
function accessBtnHTML(kind, cmdOrName, level, allow) {
  const allowStr = (Array.isArray(allow) ? allow : []).filter(Boolean).join(',');
  const attrs = kind === 'builtin'
    ? `data-kind="builtin" data-cmd="${esc(String(cmdOrName).replace(/^!/, ''))}"`
    : 'data-kind="custom"';
  return `<button class="act ghost apicker-btn" ${attrs} data-level="${esc(level || 'everyone')}" data-allow="${esc(allowStr)}" title="кому можно использовать — ткни чтобы выбрать">${esc(accessSummary(allow, level))}</button>`;
}

// одно меню на всю панель: открывается у кнопки, живёт пока не ткнешь мимо
const apickerMenu = $('#apicker-menu');
let apickerTarget = null;

function openAccessMenu(btn) {
  apickerTarget = btn;
  const level = btn.dataset.level || 'everyone';
  const allow = (btn.dataset.allow || '').split(',').map((s) => s.trim()).filter(Boolean);
  const checked = allow.length ? allow : [level];
  apickerMenu.innerHTML = `
    ${ACCESS_ROLES.map(([r, label]) => `
      <label><input type="checkbox" data-role="${r}" ${checked.includes(r) ? 'checked' : ''} /> ${label}</label>
    `).join('')}
    <div class="ap-note hint">👑 Владелец канала может всегда. Пусто — действует уровень «${esc(LEVEL_RU[level] ?? level)} и выше».</div>
  `;
  apickerMenu.classList.remove('hidden');
  const rect = btn.getBoundingClientRect();
  const menuRect = apickerMenu.getBoundingClientRect();
  let top = rect.bottom + 6;
  if (top + menuRect.height > window.innerHeight - 8) top = Math.max(8, rect.top - menuRect.height - 6);
  apickerMenu.style.top = `${top}px`;
  apickerMenu.style.left = `${Math.min(rect.left, window.innerWidth - menuRect.width - 8)}px`;
}

function closeAccessMenu() {
  apickerMenu.classList.add('hidden');
  apickerTarget = null;
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.apicker-btn');
  if (btn) {
    e.preventDefault();
    if (apickerTarget === btn) { closeAccessMenu(); return; }
    openAccessMenu(btn);
    return;
  }
  if (!e.target.closest('#apicker-menu')) closeAccessMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAccessMenu(); });

apickerMenu.addEventListener('change', async (e) => {
  if (!e.target.dataset?.role || !apickerTarget) return;
  const btn = apickerTarget;
  const role = e.target.dataset.role;
  let roles = [...apickerMenu.querySelectorAll('input[data-role]:checked')].map((i) => i.dataset.role);
  if (role === 'everyone' && e.target.checked) roles = ['everyone']; // «все» включает остальных
  else if (e.target.checked && roles.includes('everyone') && role !== 'everyone') {
    roles = roles.filter((r) => r !== 'everyone'); // выбрали конкретную роль — «все» снимается
  }
  // перерисовать галочки согласно логике выше
  apickerMenu.querySelectorAll('input[data-role]').forEach((i) => { i.checked = roles.includes(i.dataset.role); });
  btn.dataset.allow = roles.join(',');
  btn.textContent = roles.length ? accessSummary(roles) : accessSummary([], btn.dataset.level);

  if (btn.dataset.kind === 'builtin' && btn.dataset.cmd) {
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ builtins: { access: { [btn.dataset.cmd]: { allow: roles } } } }),
      });
      toast(`${__cmdMeta.defaultPrefix}${btn.dataset.cmd}: доступ — ${roles.length ? accessSummary(roles) : 'по умолчанию'}`);
    } catch (err) {
      toast(err.message, true);
    }
  }
  // кастомные: доступ сохраняется кнопкой 💾 редактора команды (как остальные поля)
});
// ---------------- кастомные команды: один список + один редактор ----------------

// ===== CMDLIB:BEGIN — чистые помощники редактора команд (без DOM; самотест вырезает блок и гоняет) =====
const CMD_PREFIX_MAX = 20;
const CMD_TEXT_MAX = 480; // столько бот хранит в одном ответе (normalizeCommand)
const CMD_TWITCH_MAX = 500; // лимит одного сообщения Twitch
const CMD_NAME_RE = /^[A-Za-zА-Яа-яЁё0-9_\-]{1,32}$/;

/** Ошибка префикса или null. '' — годный («без префикса»). Зеркало src/bot/cmd-prefix.js (самотест сверяет). */
function cmdPrefixError(p) {
  if (typeof p !== 'string') return 'Префикс должен быть строкой';
  if (p.length > CMD_PREFIX_MAX) return `Префикс — не длиннее ${CMD_PREFIX_MAX} символов`;
  if (/[^\S ]/.test(p)) return 'В префиксе нельзя табы и переводы строк — только обычные пробелы';
  if (p.startsWith(' ')) return 'Префикс не может начинаться с пробела';
  return null;
}

/** Нормализация триггера, как у бота: серии пробелов → один, нижний регистр. */
function cmdNormTrigger(s) {
  return String(s ?? '').replace(/\s+/g, ' ').toLowerCase();
}

/** Префикс команды: свой (если годный) или общий. */
function cmdPrefixOf(cmd, defPrefix) {
  const own = cmd?.prefix;
  if (typeof own === 'string' && !cmdPrefixError(own)) return own;
  return typeof defPrefix === 'string' ? defPrefix : '!';
}

/** Триггер: первое слово сообщения, которое вызывает команду (нижний регистр). */
function cmdTriggerOf(cmd, defPrefix) {
  return cmdNormTrigger(`${cmdPrefixOf(cmd, defPrefix)}${String(cmd?.name ?? '')}`);
}

/** Конфликты триггеров списка при данном общем префиксе: [{ trigger, names }]. */
function cmdTriggerConflicts(list, defPrefix) {
  const by = new Map();
  for (const c of Array.isArray(list) ? list : []) {
    if (!c?.name) continue;
    const t = cmdTriggerOf(c, defPrefix);
    if (!by.has(t)) by.set(t, []);
    by.get(t).push(String(c.name));
  }
  return [...by.entries()].filter(([, n]) => n.length > 1).map(([trigger, names]) => ({ trigger, names }));
}

/** Предупреждения про сам префикс (не ошибки). word — имя команды для текста. */
function cmdPrefixWarnings(p, word) {
  const out = [];
  if (p === '') out.push(`Без префикса: команда сработает на ЛЮБОЕ сообщение, которое начинается со слова «${word}»`);
  else if (/^[/.]/.test(p)) out.push('Префикс на «/» или «.» Twitch может принять за свою служебную команду — тогда сообщение до бота не дойдёт');
  if (/[A-Za-zА-Яа-яЁё0-9]$/.test(p)) out.push(`Префикс кончается буквой/цифрой — триггер слипнется: «${cmdNormTrigger(p + word)}». Нужен «${cmdNormTrigger(`${p} ${word}`)}» — поставь пробел в конце префикса`);
  return out;
}

/** Образцы переменных для превью. {target} без @ — бот сам срезает @ у ника. */
function cmdSampleVars(over = {}) {
  return {
    user: 'зритель', target: 'кто-то', target_login: 'кто-то', args: '@кто-то',
    channel: 'канал', uptime: '2 часа 15 минут', game: 'Just Chatting', title: 'название стрима',
    count: 0, duration: '5 мин', ...over,
  };
}

/** Рендер как у бота (src/bot/render.js), но {random:a-b} — середина диапазона: превью не скачет. */
function cmdPreviewText(text, vars) {
  return String(text ?? '')
    .replace(/\{random:(\d+)-(\d+)\}/g, (_, a, b) => {
      const lo = Math.max(0, parseInt(a, 10) || 0);
      const hi = Math.max(lo, parseInt(b, 10) || lo);
      return String(Math.floor((lo + hi) / 2));
    })
    .replace(/\{(\w+)\}/g, (_, key) => (vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ''));
}

/** Текст режима «случайное число» для выпавшего числа: подходящий диапазон или заглушка. */
function cmdRollText(cmd, roll) {
  const r = (cmd?.ranges || []).find((x) => String(x?.text || '').trim() && roll >= Number(x.from) && roll <= Number(x.to));
  return r ? String(r.text) : String(cmd?.response || '');
}

/** Все тексты ответа (по режиму) — для проверки длины и {target}. */
function cmdReplyTexts(cmd) {
  const mode = cmd?.mode || 'text';
  if (mode === 'variants') return (cmd.variants || []).map((v) => String(v ?? ''));
  if (mode === 'roll') return [String(cmd.response || ''), ...(cmd.ranges || []).map((r) => String(r?.text || ''))];
  return [String(cmd?.response || '')];
}

/**
 * Живая проверка черновика. ctx: { defaultPrefix, custom: [команды], builtins: ['so', …],
 * reserved: [...], originalName, sample }. {@return { errors, warnings, trigger }}
 * Ошибки блокируют сохранение (их же отклонит сервер), предупреждения — нет.
 */
function cmdValidate(cmd, ctx = {}) {
  const errors = [];
  const warnings = [];
  const px = typeof ctx.defaultPrefix === 'string' ? ctx.defaultPrefix : '!';
  const reserved = Array.isArray(ctx.reserved) ? ctx.reserved : [];
  const name = String(cmd?.name ?? '').trim().toLowerCase();
  const others = (Array.isArray(ctx.custom) ? ctx.custom : []).filter((c) => c?.name !== ctx.originalName);
  if (!name) errors.push('Укажи имя команды');
  else if (!CMD_NAME_RE.test(name)) errors.push('Имя: 1–32 символа — буквы, цифры, _ и -, без пробелов (префикс — отдельным полем)');
  else if (reserved.includes(name)) errors.push(`Имя «${name}» занято встроенной командой`);
  else if (others.some((c) => c.name === name)) errors.push(`Команда с именем «${name}» уже есть`);
  const own = cmd?.prefix;
  const pErr = own !== undefined && own !== null ? cmdPrefixError(own) : null;
  if (pErr) errors.push(pErr);
  const effPx = cmdPrefixOf(cmd, px);
  const trigger = cmdTriggerOf({ ...cmd, name }, px);
  if (name && !pErr) {
    const clash = others.find((c) => cmdTriggerOf(c, px) === trigger);
    if (clash) errors.push(`Триггер «${trigger}» уже занят командой «${clash.name}»`);
    const pxN = cmdNormTrigger(px);
    const rest = trigger.startsWith(pxN) ? trigger.slice(pxN.length) : null;
    if (rest !== null && rest !== name && reserved.includes(rest)) errors.push(`Триггер «${trigger}» занят встроенной командой`);
    else if (rest !== null && !reserved.includes(rest) && (ctx.builtins || []).map((b) => String(b).toLowerCase()).includes(rest)) {
      warnings.push(`Триггер «${trigger}» совпадает со встроенной командой — сработает твоя, встроенная замолчит`);
    }
    // кастомный триггер — начало общего префикса: перехватит ВСЕ встроенные («бот» при общем «бот »)
    if (pxN && (pxN.trimEnd() === trigger || pxN.startsWith(`${trigger} `))) {
      warnings.push(`Триггер «${trigger}» — начало общего префикса «${pxN}»: команда перехватит все встроенные`);
    }
    warnings.push(...cmdPrefixWarnings(effPx, name));
  }
  const mode = cmd?.mode || 'text';
  if (mode === 'text' && !String(cmd.response || '').trim()) errors.push('Нужен текст ответа');
  if (mode === 'variants' && !(cmd.variants || []).some((v) => String(v ?? '').trim())) errors.push('Добавь хотя бы один вариант');
  if (mode === 'roll') {
    if (!String(cmd.response || '').trim()) errors.push('Нужен текст для чисел вне диапазонов (можно {roll})');
    if (Number(cmd.rollMin) > Number(cmd.rollMax)) warnings.push('«от» больше «до» — бот поднимет «до» до «от»');
  }
  const texts = cmdReplyTexts(cmd);
  if (texts.some((t) => t.trim().length > CMD_TEXT_MAX)) {
    errors.push(`Ответ длиннее ${CMD_TEXT_MAX} символов — бот хранит не больше (лимит сообщения Twitch — ${CMD_TWITCH_MAX})`);
  } else {
    const vars = cmdSampleVars(ctx.sample);
    if (texts.some((t) => cmdPreviewText(t, vars).length > CMD_TWITCH_MAX)) {
      warnings.push(`С подставленными переменными ответ выходит длиннее ${CMD_TWITCH_MAX} символов — Twitch такое сообщение не пропустит`);
    }
  }
  if (!cmd?.needsTarget && texts.some((t) => /\{target(_login)?\}/.test(t))) {
    warnings.push('В ответе есть {target}, а «нужен @ник» выключен: без @ника {target} = сам вызвавший');
  }
  if (cmd?.chance !== undefined && cmd?.chance !== '' && Number(cmd.chance) === 0) warnings.push('Шанс 0% — команда никогда не ответит');
  return { errors, warnings, trigger };
}
// ===== CMDLIB:END =====

// что делает команда: 4 понятных вида поверх mode/needsTarget движка
const CE_KINDS = {
  text: { icon: '💬', label: 'простой ответ', hint: 'всегда одна и та же фраза' },
  variants: { icon: '🎲', label: 'случайный вариант', hint: 'бот выбирает одну из фраз' },
  roll: { icon: '#️⃣', label: 'случайное число', hint: 'число + свой ответ на диапазоны' },
  target: { icon: '🎯', label: 'ответ кому-то (@ник)', hint: '{user} делает что-то с {target}' },
};
const cmdMode = (c) => c.mode || (c.type === 'random' ? 'variants' : 'text');
const ceKindOf = (c) => (cmdMode(c) === 'text' && c.needsTarget ? 'target' : cmdMode(c));
const CE_VARS = ['{user}', '{target}', '{args}', '{channel}', '{uptime}', '{game}', '{random:1-100}', '{roll}', '{duration}'];

// шаблоны-заготовки для «+ Новая команда» (бывшая карточка «⚡ Готовые шаблоны»)
const RP_PRESETS = [
  { mode: 'text', name: 'обнять', d: '{user} крепко обнимает {target} 🤗' },
  { mode: 'text', name: 'поцеловать', d: '{user} чмокает {target} в щёчку 😘' },
  { mode: 'text', name: 'погладить', d: '{user} гладит {target} по голове 🫶' },
  { mode: 'text', name: 'накормить', d: '{user} угощает {target} пельмешками 🥟' },
  { mode: 'text', name: 'уложить', d: '{user} кутает {target} в пледик: всё, спать! 😴' },
  { mode: 'text', name: 'ударить', d: '{user} отвесила {target} лёгкий подзатыльник 💢' },
  {
    mode: 'roll', name: 'хорни', roll: [0, 100], fallback: '{user} хорни на {roll}% 🤔',
    ranges: [
      [0, 10, '{user} хорни на {roll}% — вы почти не хорни 😌'],
      [11, 39, '{user} хорни на {roll}% — уже хорни 🙈'],
      [40, 60, '{user} хорни на {roll}% — очень хорни 😳'],
      [61, 89, '{user} хорни на {roll}% — срочно остудитесь 🧊'],
      [90, 99, '{user} хорни на {roll}% — СРОЧНО остудитесь 🧊🥵'],
      [100, 100, '{user} хорни на 100% — вы слишком хорни 🔥'],
    ],
  },
  {
    mode: 'roll', name: 'совместимость', roll: [0, 100], fallback: '{user} и {target} совместимы на {roll}% 🤷',
    ranges: [
      [0, 20, '{user} и {target} совместимы на {roll}% — нет химии 💔'],
      [21, 50, '{user} и {target} совместимы на {roll}% — есть искра ✨'],
      [51, 80, '{user} и {target} совместимы на {roll}% — любовь-морковь 💘'],
      [81, 100, '{user} и {target} совместимы на {roll}% — созданы друг для друга 💍'],
    ],
  },
  { mode: 'variants', name: 'шар', d: 'шар говорит: да 🔮|шар говорит: нет ❌|шар говорит: определённо 💯|шар говорит: спроси позже 🤷' },
];

/** Черновик команды из шаблона: {target} в тексте → сразу «нужен @ник». */
function cePresetDraft(p) {
  const d = ceBlankDraft(p.mode);
  d.name = p.name;
  if (p.mode === 'text') d.response = p.d;
  else if (p.mode === 'variants') d.variants = p.d.split('|').map((s) => s.trim()).filter(Boolean);
  else {
    d.rollMin = p.roll[0];
    d.rollMax = p.roll[1];
    d.ranges = p.ranges.map(([from, to, text]) => ({ from, to, text }));
    d.response = p.fallback;
  }
  d.needsTarget = cmdReplyTexts(d).some((t) => t.includes('{target}'));
  return d;
}

function ceBlankDraft(kind) {
  return {
    name: '',
    mode: kind === 'target' ? 'text' : kind,
    needsTarget: kind === 'target',
    response: '',
    variants: kind === 'variants' ? [''] : [],
    rollMin: 0,
    rollMax: 100,
    ranges: [],
    chance: 100,
    level: 'everyone',
    allow: [],
    cooldown: 5,
    enabled: true,
  };
}

let __cmdCache = [];
let __cmdMeta = { defaultPrefix: '!', builtins: [], reserved: [] };
// открытый редактор: { draft, originalName (null у новой), step: 'pick'|'edit', dirty, sampleRoll }
let ceState = null;
let ceFocusField = null; // последнее поле ответа в фокусе — сюда чипы вставляют переменные

async function loadCommands() {
  const data = await api('/api/commands');
  const { custom, builtins } = data;
  closeAccessMenu(); // список перерисовался — старая кнопка могла исчезнуть
  __cmdCache = custom;
  const px = typeof data.defaultPrefix === 'string' ? data.defaultPrefix : '!';
  const songName = String(window.__settings?.songs?.commandName || '').toLowerCase().replace(/^!/, '');
  __cmdMeta = {
    defaultPrefix: px,
    builtins: [...builtins.map((b) => String(b.name).replace(/^!/, '')), ...(songName ? [songName] : [])],
    reserved: Array.isArray(data.reserved) ? data.reserved : [],
  };
  cePrefixHydrate();
  ceRenderList();

  $('#builtins-body').innerHTML = builtins.map((b) => `
    <tr data-name="${esc(String(b.name).replace(/^!/, ''))}" class="${b.enabled ? '' : 'off'}">
      <td class="cellname"><code>${esc(b.trigger ?? b.name)}</code></td>
      <td class="cellresp"><span title="${esc(b.label)}">${esc(b.desc || b.label)}</span></td>
      <td class="celllevel">${accessBtnHTML('builtin', b.name, b.level, b.allow)}</td>
      <td class="cellsc" title="${esc(SC_INLINE_TITLE)}"><input type="checkbox" class="sc-inl" data-sc-key="cmd:${esc(String(b.name).replace(/^!/, ''))}" ${scIsOn(`cmd:${String(b.name).replace(/^!/, '')}`) ? 'checked' : ''} /></td>
      <td class="cellon"><input class="b-enabled" type="checkbox" ${b.enabled ? 'checked' : ''} /></td>
    </tr>`).join('') || '<tr><td colspan="5" class="hint">Встроенных команд нет 🤷</td></tr>';

  // открыт редактор команды, которую удалили (в чате !delcmd) — закрываем; черновик правок не трогаем
  if (ceState && ceState.originalName && !custom.some((c) => c.name === ceState.originalName)) ceClose(true);
  else if (ceState?.step === 'edit') ceRefreshChecks();
}

// выключение/включение встроенной команды: панель шлёт полный список выключенных имён
$('#builtins-body').addEventListener('change', async (e) => {
  if (!e.target.classList.contains('b-enabled')) return;
  const row = e.target.closest('tr');
  const name = row?.dataset.name || '';
  const checkbox = e.target;
  checkbox.disabled = true;
  try {
    const disabled = $$('#builtins-body tr[data-name]')
      .filter((r) => !r.querySelector('.b-enabled')?.checked)
      .map((r) => r.dataset.name);
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ builtins: { disabled } }) });
    row.classList.toggle('off', !checkbox.checked);
    toast(`${__cmdMeta.defaultPrefix}${name} ${checkbox.checked ? 'включена' : 'выключена'}`);
  } catch (err) {
    toast(err.message, true);
    checkbox.checked = !checkbox.checked; // откат
  } finally {
    checkbox.disabled = false;
  }
});

// ---------------- цитаты (карточка на вкладке «Команды») ----------------

async function loadQuotes() {
  const { quotes } = await api('/api/quotes?limit=100');
  $('#quotes-body').innerHTML = quotes.map((q) => `
    <tr data-id="${q.id}">
      <td class="cellcd">#${q.id}</td>
      <td class="cellresp">${esc(q.text)}<div class="hint">${fmtDateTime(q.at)}</div></td>
      <td class="cellname">${esc(q.author || '—')}<div class="hint" title="кто добавил">${esc(q.by || '')}</div></td>
      <td><button class="act ghost q-del" title="удалить цитату">🗑</button></td>
    </tr>`).join('')
    || '<tr><td colspan="4" class="hint">Цитат пока нет — добавь первую или сохрани из чата: !цитата добавить текст (мод+)</td></tr>';
}

$('#quote-add-btn').addEventListener('click', async () => {
  const text = $('#quote-add-text').value.trim();
  if (!text) { toast('Напиши текст цитаты', true); return; }
  try {
    const { quote } = await api('/api/quotes', { method: 'POST', body: JSON.stringify({ text, author: $('#quote-add-author').value.trim() }) });
    $('#quote-add-text').value = '';
    $('#quote-add-author').value = '';
    toast(`Цитата #${quote.id} добавлена ✅`);
    loadQuotes().catch(() => {});
  } catch (e) { toast(e.message, true); }
});

function renderQuoteDrops() {
  const d = window.__settings?.quoteDrops;
  if (!d || !$('#qd-enabled')) return;
  $('#qd-enabled').checked = Boolean(d.enabled);
  $('#qd-min').value = d.minMinutes ?? 30;
  $('#qd-max').value = d.maxMinutes ?? 90;
  $('#qd-msgs').value = d.minMessages ?? 10;
  $('#qd-live').checked = d.onlyWhenLive !== false;
}
$('#qd-save')?.addEventListener('click', async () => {
  try {
    await putSettings({ quoteDrops: {
      enabled: $('#qd-enabled').checked,
      minMinutes: Number($('#qd-min').value) || 30,
      maxMinutes: Number($('#qd-max').value) || 90,
      minMessages: Number($('#qd-msgs').value) || 0,
      onlyWhenLive: $('#qd-live').checked,
    } });
    toast('Случайные цитаты сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

$('#quotes-refresh').addEventListener('click', async () => {
  try { await loadQuotes(); toast('Список цитат обновлён'); }
  catch (e) { toast(e.message, true); }
});

$('#quotes-body').addEventListener('click', async (e) => {
  const row = e.target.closest('tr[data-id]');
  if (!row || !e.target.classList.contains('q-del')) return;
  const id = Number(row.dataset.id);
  if (!confirm(`Удалить цитату #${id}?`)) return;
  try {
    await api(`/api/quotes?id=${id}`, { method: 'DELETE' });
    toast(`Цитата #${id} удалена 🗑`);
    loadQuotes().catch(() => {});
  } catch (err) { toast(err.message, true); }
});

// ---------------- редактор кастомной команды ----------------

/** Контекст живой проверки: общий префикс, остальные команды, встроенные, образцы превью. */
function ceCtx() {
  return {
    defaultPrefix: __cmdMeta.defaultPrefix,
    custom: __cmdCache,
    builtins: __cmdMeta.builtins,
    reserved: __cmdMeta.reserved,
    originalName: ceState?.originalName ?? null,
    sample: ceSampleOver(),
  };
}

/** Образцы из панели: {user} — стример/бот, {channel} — первый канал. */
function ceSampleOver() {
  const st = window.__state;
  return {
    user: st?.broadcaster?.login || st?.auth?.login || 'зритель',
    channel: st?.config?.channels?.[0] || st?.runtime?.channels?.[0] || 'канал',
  };
}

/** Короткий текст ответа для строки списка. */
function ceShortReply(c) {
  const mode = cmdMode(c);
  const first = mode === 'variants' ? (c.variants || [])[0] : (c.response || (c.ranges || [])[0]?.text);
  const t = String(first || '').replace(/\s+/g, ' ').trim();
  const extra = mode === 'variants' && (c.variants || []).length > 1 ? ` (+${c.variants.length - 1})` : '';
  return (t.length > 70 ? `${t.slice(0, 70)}…` : t) + extra;
}

function ceRenderList() {
  const px = __cmdMeta.defaultPrefix;
  const q = String($('#ce-search')?.value || '').trim().toLowerCase();
  const rows = __cmdCache.filter((c) => !q
    || cmdTriggerOf(c, px).includes(q)
    || String(c.name).includes(q)
    || cmdReplyTexts({ ...c, mode: cmdMode(c) }).some((t) => t.toLowerCase().includes(q)));
  const sel = ceState?.originalName ?? null;
  $('#ce-list').innerHTML = rows.map((c) => {
    const k = CE_KINDS[ceKindOf(c)];
    const on = c.enabled !== false;
    return `
    <div class="ce-item${c.name === sel ? ' sel' : ''}${on ? '' : ' off'}" data-name="${esc(c.name)}" tabindex="0" title="открыть настройки">
      <code class="ce-trig">${esc(cmdTriggerOf(c, px))}</code>
      <span class="ce-kind" title="${esc(k.label)}">${k.icon}</span>
      <span class="ce-short">${esc(ceShortReply(c)) || '<i>пусто</i>'}</span>
      <span class="ce-acc" title="кому можно">${esc(accessSummary(c.allow, c.level))}</span>
      <label class="ce-onoff" title="включена"><input type="checkbox" class="ce-toggle" ${on ? 'checked' : ''} /></label>
    </div>`;
  }).join('') || `<p class="hint keep">${__cmdCache.length ? 'Ничего не нашлось 🤷' : 'Пока нет кастомных команд — нажми «+ Новая команда» 👆'}</p>`;
}

$('#ce-search').addEventListener('input', ceRenderList);

// клик по строке — открыть редактор; тумблер «вкл» сохраняется сразу
$('#ce-list').addEventListener('click', (e) => {
  if (e.target.closest('.ce-onoff')) return;
  const item = e.target.closest('.ce-item[data-name]');
  if (item) ceOpen(item.dataset.name);
});
$('#ce-list').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const item = e.target.closest('.ce-item[data-name]');
  if (item) ceOpen(item.dataset.name);
});
$('#ce-list').addEventListener('change', async (e) => {
  if (!e.target.classList.contains('ce-toggle')) return;
  const name = e.target.closest('.ce-item')?.dataset.name;
  const orig = __cmdCache.find((c) => c.name === name);
  if (!orig) return;
  const box = e.target;
  box.disabled = true;
  try {
    await api('/api/commands', { method: 'PUT', body: JSON.stringify({ ...orig, enabled: box.checked }) });
    toast(`${cmdTriggerOf(orig, __cmdMeta.defaultPrefix)} ${box.checked ? 'включена' : 'выключена'}`);
    // открытый редактор этой же команды: синхронизируем галку, если там нет несохранённых правок
    if (ceState?.originalName === name && !ceState.dirty) ceState.draft.enabled = box.checked;
    await loadCommands();
    if (ceState?.originalName === name && !ceState.dirty) ceRender();
  } catch (err) {
    box.checked = !box.checked;
    toast(err.message, true);
  } finally {
    box.disabled = false;
  }
});

/** Несохранённые правки — спросить, прежде чем выбросить. */
function ceConfirmDiscard() {
  return !ceState?.dirty || confirm('В редакторе команды есть несохранённые правки. Выбросить их?');
}

function ceOpen(name) {
  if (ceState?.originalName === name) return;
  if (!ceConfirmDiscard()) return;
  const c = __cmdCache.find((x) => x.name === name);
  if (!c) return;
  const draft = JSON.parse(JSON.stringify({ ...ceBlankDraft(cmdMode(c)), ...c, mode: cmdMode(c) }));
  draft.__sc = scIsOn(`cmd:${c.name}`); // 🔗 «только в моём чате» — живёт в settings.sharedChat, не в команде
  ceState = { draft, originalName: name, step: 'edit', dirty: false, sampleRoll: null };
  editorDirtyOff('ce');
  ceRender();
  ceRenderList();
}

function ceNew() {
  if (!ceConfirmDiscard()) return;
  ceState = { draft: ceBlankDraft('text'), originalName: null, step: 'pick', dirty: false, sampleRoll: null };
  editorDirtyOff('ce');
  ceRender();
  ceRenderList();
}

function ceClose(force = false) {
  if (!force && !ceConfirmDiscard()) return;
  ceState = null;
  ceFocusField = null;
  editorDirtyOff('ce');
  $('#ce-editor').classList.add('hidden');
  $('#ce-editor').innerHTML = '';
  $('#ce-empty').classList.remove('hidden');
  ceRenderList();
}

$('#ce-new').addEventListener('click', ceNew);

function ceVariantRowHTML(v = '') {
  return `
    <div class="vr">
      <input class="f-variant ce-reply" value="${esc(v)}" placeholder="вариант ответа — можно {user}, {target}, {random:1-100}" />
      <button class="act ghost v-del" title="убрать вариант">✕</button>
    </div>`;
}

function ceRangeRowHTML(r = {}) {
  return `
    <div class="rr">
      <input class="rr-from" type="number" min="0" max="1000000" value="${esc(r.from ?? 0)}" title="число от" />
      <span class="hint">—</span>
      <input class="rr-to" type="number" min="0" max="1000000" value="${esc(r.to ?? 0)}" title="число до" />
      <input class="rr-text ce-reply" value="${esc(r.text || '')}" placeholder="ответ (можно {roll}, {user}, {target})" />
      <button class="act ghost rr-del" title="убрать диапазон">✕</button>
    </div>`;
}

/** Поля ответа под выбранный вид — только нужные. */
function ceFieldsHTML(d) {
  if (d.mode === 'variants') {
    const list = (d.variants || []).length ? d.variants : [''];
    return `<label class="hint">варианты — бот выбирает один случайно</label>
      <div class="f-variants-list">${list.map((v) => ceVariantRowHTML(v)).join('')}
        <button class="act ghost v-add">+ вариант</button>
      </div>`;
  }
  if (d.mode === 'roll') {
    return `
      <div class="rp-row">
        <label class="hint">число от <input class="ce-min" type="number" min="0" max="1000000" value="${esc(d.rollMin ?? 0)}" /></label>
        <label class="hint">до <input class="ce-max" type="number" min="0" max="1000000" value="${esc(d.rollMax ?? 100)}" /></label>
        <span class="hint"><code>{roll}</code> — выпавшее число</span>
      </div>
      <label class="hint">ответы по диапазонам чисел</label>
      <div class="rp-ranges">${(d.ranges || []).map((r) => ceRangeRowHTML(r)).join('')}
        <button class="act ghost ce-range-add">+ диапазон</button>
      </div>
      <label class="hint">числа вне диапазонов</label>
      <input class="ce-response ce-reply" value="${esc(d.response || '')}" placeholder="например: {user} выбросил {roll} 🎲" />`;
  }
  return `<label class="hint">текст ответа</label>
    <textarea class="ce-response ce-reply" rows="2" placeholder="${d.needsTarget ? '{user} обнимает {target} 🤗' : 'Все ссылки — в описании канала 💜'}">${esc(d.response || '')}</textarea>`;
}

function ceRender() {
  const box = $('#ce-editor');
  if (!ceState) { ceClose(true); return; }
  $('#ce-empty').classList.add('hidden');
  box.classList.remove('hidden');
  const d = ceState.draft;
  const isNew = !ceState.originalName;
  if (ceState.step === 'pick') {
    box.innerHTML = `
      <div class="ce-head"><h3>➕ Новая команда — что она делает?</h3><button class="act ghost ce-close" title="закрыть">✕</button></div>
      <div class="ce-kinds big">${Object.entries(CE_KINDS).map(([k, v]) => `
        <button class="ce-kind-btn" data-kind="${k}"><b>${v.icon} ${esc(v.label)}</b><span class="hint">${esc(v.hint)}</span></button>`).join('')}
      </div>
      <p class="hint">…или начни с готового шаблона — потом поправишь под себя:</p>
      <div class="chips">${RP_PRESETS.map((p, i) => `<button class="chip preset ce-preset" data-preset="${i}" title="${esc(p.d || p.fallback || '')}">${CE_KINDS[p.mode === 'text' ? 'target' : p.mode].icon} ${esc(p.name)}</button>`).join('')}</div>`;
    return;
  }
  const px = __cmdMeta.defaultPrefix;
  const pxMode = d.prefix === undefined || d.prefix === null ? 'default' : (d.prefix === '' ? 'none' : 'own');
  const kind = ceKindOf(d);
  box.innerHTML = `
    <div class="ce-head">
      <h3>${isNew ? '➕ Новая команда' : `✏️ <code>${esc(cmdTriggerOf(__cmdCache.find((c) => c.name === ceState.originalName) ?? d, px))}</code>`}</h3>
      ${isNew ? '' : `<span class="hint">вызовов: ${Number(d.count) || 0}</span>`}
      <button class="act ghost ce-close" title="закрыть">✕</button>
    </div>
    <div class="ce-kinds">${Object.entries(CE_KINDS).map(([k, v]) => `
      <button class="ce-kind-btn${k === kind ? ' active' : ''}" data-kind="${k}" title="${esc(v.hint)}">${v.icon} ${esc(v.label)}</button>`).join('')}
    </div>
    <div class="rp-row">
      <label class="hint">префикс
        <select class="ce-pxmode">
          <option value="default"${pxMode === 'default' ? ' selected' : ''}>общий (${esc(px || 'без префикса')})</option>
          <option value="own"${pxMode === 'own' ? ' selected' : ''}>свой</option>
          <option value="none"${pxMode === 'none' ? ' selected' : ''}>без префикса</option>
        </select>
      </label>
      <label class="hint ce-pxown-wrap${pxMode === 'own' ? '' : ' hidden'}">свой префикс
        <input class="ce-pxown" value="${esc(pxMode === 'own' ? d.prefix : '')}" placeholder="? $ !! или «бот »" maxlength="20" autocomplete="off" spellcheck="false" title="до 20 символов; пробел в конце — триггер из двух слов (бот обнять)" />
      </label>
      <label class="hint">имя команды
        <input class="ce-name" value="${esc(d.name || '')}" maxlength="40" placeholder="например: обнять" autocomplete="off" spellcheck="false" />
      </label>
      <span class="ce-trigger hint"></span>
    </div>
    <div class="ce-vars"><span class="hint">вставить в ответ:</span>${CE_VARS.map((v) => `<button class="chip ce-var" data-var="${esc(v)}" title="вставить в поле ответа, где стоит курсор">${esc(v)}</button>`).join('')}</div>
    <div class="ce-fields f-mode-fields">${ceFieldsHTML(d)}</div>
    <div class="rp-row">
      <label class="hint"><span><input class="ce-target" type="checkbox" ${d.needsTarget ? 'checked' : ''} /> 🎯 нужен @ник</span></label>
      <label class="hint">шанс, % <input class="ce-chance" type="number" min="0" max="100" value="${esc(d.chance ?? 100)}" title="0 — молчит всегда, 100 — отвечает всегда" /></label>
      <label class="hint">кулдаун, сек <input class="ce-cooldown" type="number" min="0" max="3600" value="${esc(d.cooldown ?? 0)}" /></label>
      <label class="hint">доступ ${accessBtnHTML('custom', d.name, d.level, d.allow)}</label>
      <label class="hint"><span><input class="ce-asreply" type="checkbox" ${d.reply ? 'checked' : ''} /> ↩ ответом на сообщение</span></label>
      <label class="hint" title="общий чат (Shared Chat): вкл — команду могут вызвать и зрители из чатов других каналов сессии; выкл — только зрители твоего чата"><span><input class="ce-fromshared" type="checkbox" ${d.fromShared !== false ? 'checked' : ''} /> 🔗 срабатывает из общего чата</span></label>
      ${scInlineHTML('', { instant: false, extraCls: 'ce-sc', checked: Boolean(d.__sc) })}
      <label class="hint"><span><input class="ce-enabled" type="checkbox" ${d.enabled !== false ? 'checked' : ''} /> включена</span></label>
    </div>
    ${cePunishHTML(d.punish)}
    <div class="ce-preview"></div>
    <div class="ce-msgs"></div>
    <div class="rp-row ce-actions">
      <button class="act ce-save">💾 Сохранить</button>
      ${isNew ? '' : '<button class="act ghost ce-test" title="бот вызовет СОХРАНЁННУЮ версию команды в канале из «Быстрых действий» (с модерскими правами; кулдаун и шанс действуют)">▶ Тест в чат</button>'}
      ${isNew ? '' : '<button class="act ghost ce-del">🗑 Удалить</button>'}
      <button class="act ghost ce-close">Отмена</button>
    </div>`;
  ceRefreshChecks();
}

/** 🔨 наказание вызвавшему: нет / мут / бан / мут или бан. Поля от–до/шанс видны по виду. */
function cePunishHTML(p) {
  const k = p?.kind || '';
  const opt = (v, t) => `<option value="${v}"${k === v ? ' selected' : ''}>${t}</option>`;
  return `<div class="rp-row ce-punish">
      <label class="hint" title="что получит тот, кто вызвал команду (не цель @ник). Стримера Twitch наказать не даёт. Боту нужна модерка">🔨 наказание
        <select class="ce-pun-kind">${opt('', 'нет')}${opt('timeout', 'мут')}${opt('ban', 'бан навсегда')}${opt('roulette', 'мут или бан (рулетка)')}</select>
      </label>
      <label class="hint ce-pun-t" title="длительность мута в секундах: от и до одинаковые — всегда одно время; разные — случайное между ними. Максимум 1209600 (2 недели)">мут от, сек <input class="ce-pun-min" type="number" min="1" max="1209600" value="${esc(p?.min ?? 60)}" /></label>
      <label class="hint ce-pun-t" title="верхняя граница случайного мута, сек">до <input class="ce-pun-max" type="number" min="1" max="1209600" value="${esc(p?.max ?? p?.min ?? 60)}" /></label>
      <label class="hint ce-pun-r" title="шанс, что вместо мута будет бан навсегда">шанс бана, % <input class="ce-pun-ban" type="number" min="0" max="100" value="${esc(p?.banChance ?? 10)}" /></label>
      <label class="hint ce-pun-any" title="модера бот наказать не может — это делается от имени стримера, нужен «Вход как стример». Бан снимает с модера модерку"><span><input class="ce-pun-mods" type="checkbox" ${p?.mods ? 'checked' : ''} /> и модеров тоже</span></label>
    </div>`;
}

/** DOM редактора → черновик (поля, которых сейчас нет на экране, остаются как были). */
function ceCollect() {
  const box = $('#ce-editor');
  const d = ceState?.draft;
  if (!d || ceState.step !== 'edit') return d;
  const q = (s) => box.querySelector(s);
  const pxMode = q('.ce-pxmode')?.value || 'default';
  if (pxMode === 'default') delete d.prefix;
  else if (pxMode === 'none') d.prefix = '';
  else d.prefix = q('.ce-pxown')?.value ?? '';
  d.name = String(q('.ce-name')?.value ?? '').trim().toLowerCase().replace(/^!/, '');
  d.needsTarget = Boolean(q('.ce-target')?.checked);
  d.chance = q('.ce-chance')?.value === '' ? 100 : Number(q('.ce-chance')?.value ?? 100);
  d.cooldown = Number(q('.ce-cooldown')?.value || 0);
  d.enabled = Boolean(q('.ce-enabled')?.checked);
  d.reply = Boolean(q('.ce-asreply')?.checked);
  if (q('.ce-fromshared')) d.fromShared = q('.ce-fromshared').checked;
  if (q('.ce-sc')) d.__sc = q('.ce-sc').checked;
  const pk = q('.ce-pun-kind')?.value;
  if (pk !== undefined) {
    d.punish = pk ? {
      kind: pk,
      min: Number(q('.ce-pun-min')?.value || 60),
      max: Number(q('.ce-pun-max')?.value || 60),
      banChance: Number(q('.ce-pun-ban')?.value ?? 10),
      mods: Boolean(q('.ce-pun-mods')?.checked),
    } : null;
  }
  const acc = q('.apicker-btn');
  if (acc) {
    d.level = acc.dataset.level || d.level || 'everyone';
    d.allow = (acc.dataset.allow || '').split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (d.mode === 'variants') d.variants = [...box.querySelectorAll('.f-variant')].map((i) => i.value);
  if (d.mode === 'roll') {
    d.rollMin = Number(q('.ce-min')?.value || 0);
    d.rollMax = Number(q('.ce-max')?.value || 0);
    d.ranges = [...box.querySelectorAll('.rp-ranges .rr')].map((rr) => ({
      from: Number(rr.querySelector('.rr-from').value || 0),
      to: Number(rr.querySelector('.rr-to').value || 0),
      text: rr.querySelector('.rr-text').value,
    }));
  }
  if (q('.ce-response')) d.response = q('.ce-response').value;
  return d;
}

/** Превью «в чате будет» + сообщения проверки + подпись триггера. */
function ceRefreshChecks() {
  const box = $('#ce-editor');
  if (!ceState || ceState.step !== 'edit') return;
  const d = ceCollect();
  const ctx = ceCtx();
  const v = cmdValidate(d, ctx);
  const vars = cmdSampleVars(ctx.sample);
  const shownTrigger = d.name ? v.trigger : `${cmdPrefixOf(d, ctx.defaultPrefix)}…`;
  box.querySelector('.ce-trigger').innerHTML = `в чате: <code>${esc(shownTrigger)}</code>`;
  box.querySelector('.ce-pxown-wrap')?.classList.toggle('hidden', box.querySelector('.ce-pxmode')?.value !== 'own');
  const pk = d.punish?.kind || '';
  box.querySelectorAll('.ce-pun-t').forEach((el) => el.classList.toggle('hidden', !(pk === 'timeout' || pk === 'roulette')));
  box.querySelectorAll('.ce-pun-r').forEach((el) => el.classList.toggle('hidden', pk !== 'roulette'));
  box.querySelectorAll('.ce-pun-any').forEach((el) => el.classList.toggle('hidden', !pk));

  // превью: зритель пишет «триггер @кто-то», бот отвечает
  const lines = [];
  const say = (t) => {
    const s = String(t ?? '').trim();
    const shown = s.length > CMD_TWITCH_MAX ? `${s.slice(0, CMD_TWITCH_MAX)}…` : s;
    const re = d.reply ? `<span class="ce-pv-re">↩ в ответ на ${esc(vars.user)}</span> ` : '';
    lines.push(`<div class="ce-pv bot"><b>бот:</b> ${re}${shown ? esc(shown) : '<i>— пусто, бот промолчит —</i>'} <span class="hint">(${s.length})</span></div>`);
  };
  if (d.mode === 'variants') {
    const list = (d.variants || []).filter((x) => String(x).trim());
    list.slice(0, 5).forEach((x) => say(cmdPreviewText(x, vars)));
    if (!list.length) say('');
    if (list.length > 5) lines.push(`<div class="hint">…и ещё ${list.length - 5} вариант(ов)</div>`);
  } else if (d.mode === 'roll') {
    const lo = Math.max(0, Number(d.rollMin) || 0);
    const hi = Math.max(lo, Number(d.rollMax) || 0);
    let roll = ceState.sampleRoll;
    if (roll === null || roll < lo || roll > hi) roll = Math.floor((lo + hi) / 2);
    lines.push(`<div class="hint">выпало число ${roll} <button class="chip ce-reroll" title="другое случайное число">🎲 другое</button></div>`);
    say(cmdPreviewText(cmdRollText(d, roll), { ...vars, roll }));
  } else {
    say(cmdPreviewText(d.response, vars));
  }
  const chance = Number(d.chance ?? 100);
  // пояснения — в ⓘ у заголовка превью (не текстом в интерфейсе)
  box.querySelector('.ce-preview').innerHTML = `
    <div class="ce-pv-title">💬 в чате будет:</div>
    <p class="hint">${d.needsTarget ? `без @ника бот ответит: «укажи ник: ${esc(shownTrigger)} @ник»<br>` : ''}можно и ответом (reply) на чужое сообщение: <code>${esc(shownTrigger)}</code> без @ника — цель {target} = автор того сообщения<br>образцы {uptime}, {game}, {random} и т.п. — примерные значения</p>
    <div class="ce-pv"><b>${esc(vars.user)}:</b> ${esc(shownTrigger)} @кто-то</div>
    ${lines.join('')}
    ${chance < 100 ? `<div class="hint">отвечает с шансом ${esc(chance)}%</div>` : ''}`;
  // ошибки показываем только после попытки сохранить — свежая пустая команда не орёт красным
  box.querySelector('.ce-msgs').innerHTML = [
    ...(ceState.triedSave ? v.errors.map((m) => `<div class="ce-msg err">⛔ ${esc(m)}</div>`) : []),
    ...v.warnings.map((m) => `<div class="ce-msg warn">⚠ ${esc(m)}</div>`),
  ].join('');
  box.querySelector('.ce-save').disabled = Boolean(ceState.triedSave) && v.errors.length > 0;
}

function ceTouched() {
  if (!ceState) return;
  ceState.dirty = true;
  editorDirtyOn('ce');
  ceRefreshChecks();
}

/** Вставить переменную в поле ответа на место курсора (или в первое поле ответа). */
function ceInsertVar(token) {
  const box = $('#ce-editor');
  let el = ceFocusField;
  if (!el || !el.isConnected || !box.contains(el)) el = box.querySelector('.ce-reply');
  if (!el) return;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  el.value = `${el.value.slice(0, start)}${token}${el.value.slice(end)}`;
  el.focus();
  const caret = start + token.length;
  el.setSelectionRange?.(caret, caret);
  ceFocusField = el;
  ceTouched();
}

$('#ce-editor').addEventListener('focusin', (e) => {
  if (e.target.classList?.contains('ce-reply')) ceFocusField = e.target;
});
// чипы-переменные не забирают фокус: курсор в поле ответа остаётся на месте
$('#ce-editor').addEventListener('mousedown', (e) => {
  if (e.target.closest('.ce-var')) e.preventDefault();
});
$('#ce-editor').addEventListener('input', (e) => {
  if (e.target.closest('.ce-editor')) ceTouched();
});
$('#ce-editor').addEventListener('change', (e) => {
  if (e.target.classList.contains('ce-pxmode')) {
    if (e.target.value === 'own') {
      const own = $('#ce-editor .ce-pxown');
      if (own && !own.value) own.focus();
    }
  }
  ceTouched();
});
// доступ меняется во всплывающем меню (вне редактора) — после выбора пересчитать превью/грязь
apickerMenu.addEventListener('change', () => {
  if (ceState?.step === 'edit' && apickerTarget && $('#ce-editor').contains(apickerTarget)) ceTouched();
});

$('#ce-editor').addEventListener('click', async (e) => {
  const t = e.target;
  if (!ceState) return;
  if (t.closest('.ce-close')) { ceClose(); return; }
  const kindBtn = t.closest('.ce-kind-btn');
  if (kindBtn) {
    const kind = kindBtn.dataset.kind;
    if (ceState.step === 'pick') {
      ceState.draft = ceBlankDraft(kind);
      ceState.step = 'edit';
    } else {
      const d = ceCollect();
      d.mode = kind === 'target' ? 'text' : kind;
      if (kind === 'target') d.needsTarget = true;
      else if (kind === 'text') d.needsTarget = false; // «простой ответ» — без @ника
      if (d.mode === 'variants' && !(d.variants || []).length) d.variants = d.response ? [d.response] : [''];
      ceState.dirty = true;
      editorDirtyOn('ce');
    }
    ceRender();
    $('#ce-editor .ce-name')?.focus();
    return;
  }
  const preset = t.closest('.ce-preset');
  if (preset) {
    ceState.draft = cePresetDraft(RP_PRESETS[Number(preset.dataset.preset)]);
    ceState.step = 'edit';
    ceState.dirty = true;
    editorDirtyOn('ce');
    ceRender();
    return;
  }
  const varChip = t.closest('.ce-var');
  if (varChip) { ceInsertVar(varChip.dataset.var); return; }
  if (t.closest('.ce-reroll')) {
    const d = ceCollect();
    const lo = Math.max(0, Number(d.rollMin) || 0);
    const hi = Math.max(lo, Number(d.rollMax) || 0);
    ceState.sampleRoll = lo + Math.floor(Math.random() * (hi - lo + 1));
    ceRefreshChecks();
    return;
  }
  if (t.classList.contains('v-add')) {
    t.insertAdjacentHTML('beforebegin', ceVariantRowHTML(''));
    const rows = $('#ce-editor').querySelectorAll('.f-variant');
    rows[rows.length - 1]?.focus();
    ceTouched();
    return;
  }
  if (t.classList.contains('v-del')) { t.closest('.vr')?.remove(); ceTouched(); return; }
  if (t.classList.contains('ce-range-add')) {
    t.insertAdjacentHTML('beforebegin', ceRangeRowHTML({}));
    ceTouched();
    return;
  }
  if (t.classList.contains('rr-del')) { t.closest('.rr')?.remove(); ceTouched(); return; }
  if (t.classList.contains('ce-save')) { await ceSave(); return; }
  if (t.classList.contains('ce-del')) {
    const name = ceState.originalName;
    const trig = cmdTriggerOf(__cmdCache.find((c) => c.name === name) ?? { name }, __cmdMeta.defaultPrefix);
    if (!confirm(`Удалить команду ${trig}?`)) return;
    try {
      await api(`/api/commands?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
      toast(`Команда ${trig} удалена 🗑`);
      ceClose(true);
      await loadCommands();
    } catch (err) { toast(err.message, true); }
    return;
  }
  if (t.classList.contains('ce-test')) {
    if (ceState.dirty) toast('В тест уйдёт сохранённая версия — сначала 💾, если хочешь проверить правки', true);
    try {
      await api('/api/actions/cmdtest', { method: 'POST', body: JSON.stringify({ name: ceState.originalName, channel: qaChannel() }) });
      toast('Отправлено — глянь чат');
    } catch (err) { toast(err.message, true); }
  }
});

/** Сохранить черновик: PUT команды; при переименовании — старое имя удаляется после успешного сохранения. */
async function ceSave() {
  const d = ceCollect();
  const v = cmdValidate(d, ceCtx());
  if (v.errors.length) {
    ceState.triedSave = true; // с этого момента ошибки видны и обновляются вживую
    ceRefreshChecks();
    toast(v.errors[0], true);
    return;
  }
  const body = {
    ...d,
    name: d.name,
    // нет своего префикса → null: сервер сбросит его на общий
    prefix: d.prefix === undefined ? null : d.prefix,
    reply: Boolean(d.reply), // явное false — выключить
    punish: d.punish || null, // null — снять наказание
    fromShared: d.fromShared !== false, // true — снять запрет «из общего чата»
    __sc: undefined,

    variants: (d.variants || []).map((x) => String(x).trim()).filter(Boolean),
    ranges: (d.ranges || []).map((r) => ({ ...r, text: String(r.text || '').trim() })).filter((r) => r.text),
  };
  const oldName = ceState.originalName;
  try {
    const { command } = await api('/api/commands', { method: 'PUT', body: JSON.stringify(body) });
    if (oldName && oldName !== body.name) {
      try {
        await api(`/api/commands?name=${encodeURIComponent(oldName)}`, { method: 'DELETE' });
      } catch (err) { toast(`Новая сохранена, но старую «${oldName}» убрать не вышло: ${err.message}`, true); }
    }
    // 🔗 «только в моём чате»: ключ cmd:<имя>; переименовали — старый ключ снимаем
    const scName = command?.name ?? body.name;
    const scPatch = {};
    if (Boolean(d.__sc) !== scIsOn(`cmd:${scName}`)) scPatch[`cmd:${scName}`] = Boolean(d.__sc);
    if (oldName && oldName !== scName && scIsOn(`cmd:${oldName}`)) scPatch[`cmd:${oldName}`] = false;
    if (Object.keys(scPatch).length) {
      try { await putSettings({ sharedChat: { sourceOnly: scPatch } }); } catch (err) { toast(`Общий чат: ${err.message}`, true); }
    }
    ceState.dirty = false;
    editorDirtyOff('ce');
    await loadCommands();
    const saved = __cmdCache.find((c) => c.name === (command?.name ?? body.name));
    toast(`Команда ${cmdTriggerOf(saved ?? body, __cmdMeta.defaultPrefix)} сохранена ✅`);
    ceState = null;
    if (saved) ceOpen(saved.name);
    else ceClose(true);
  } catch (err) { toast(err.message, true); }
}

// ---------------- общий префикс команд ----------------

/** Проверка поля общего префикса: ошибка (блок) или предупреждение. */
function cePrefixCheck() {
  const inp = $('#cmd-default-prefix');
  const p = inp.value;
  const msg = $('#cmd-default-prefix-msg');
  const err = cmdPrefixError(p);
  const clash = err ? [] : cmdTriggerConflicts(__cmdCache, p);
  let html = '';
  if (err) html = `<span class="ce-msg err">⛔ ${esc(err)}</span>`;
  else if (clash.length) html = `<span class="ce-msg err">⛔ совпадут триггеры: ${esc(clash.map((c) => `${c.trigger} (${c.names.join(', ')})`).join('; '))}</span>`;
  else if (p === '') html = '<span class="ce-msg warn">⚠ Без префикса встроенные и команды без своего префикса срабатывают на первое слово ЛЮБОГО сообщения («help», «game», «bot»…)</span>';
  else if (/^[/.]/.test(p)) html = '<span class="ce-msg warn">⚠ «/» и «.» Twitch может принять за свою служебную команду — сообщение не дойдёт до бота</span>';
  else if (/[A-Za-zА-Яа-яЁё0-9]$/.test(p)) html = `<span class="ce-msg warn">⚠ Префикс кончается буквой — триггеры слипнутся: <code>${esc(p)}so</code>. Для «${esc(p)} so» поставь пробел в конце</span>`;
  else if (p !== __cmdMeta.defaultPrefix) html = `<span class="hint">после сохранения: <code>${esc(p)}so</code>, <code>${esc(p)}addcmd</code>…</span>`;
  msg.innerHTML = html;
  $('#cmd-default-prefix-save').disabled = Boolean(err || clash.length) || p === __cmdMeta.defaultPrefix;
}

function cePrefixHydrate() {
  const inp = $('#cmd-default-prefix');
  if (document.activeElement !== inp && inp.dataset.dirty !== '1') inp.value = __cmdMeta.defaultPrefix;
  $$('.cmd-px').forEach((s) => { s.textContent = __cmdMeta.defaultPrefix; });
  cePrefixCheck();
}

$('#cmd-default-prefix').addEventListener('input', () => {
  $('#cmd-default-prefix').dataset.dirty = '1';
  cePrefixCheck();
});

$('#cmd-default-prefix-save').addEventListener('click', async () => {
  const inp = $('#cmd-default-prefix');
  const p = inp.value;
  if (cmdPrefixError(p)) { toast(cmdPrefixError(p), true); return; }
  if (p === '' && !confirm('Без префикса бот будет реагировать на первое слово каждого сообщения (help, game, bot, so…). Точно?')) return;
  try {
    const st = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ commands: { defaultPrefix: p } }) });
    if (Array.isArray(st?.warnings) && st.warnings.length) st.warnings.forEach((w) => toast(w, true));
    else toast(`Общий префикс: ${p ? `«${p}»` : 'без префикса'} ✅`);
    inp.dataset.dirty = '';
    await loadCommands();
    if (ceState?.step === 'edit') ceRender();
  } catch (err) { toast(err.message, true); }
});

// ---------------- события ----------------

const KIND_RU = { follow: 'Новый фоллоу', raid: 'Рейд', sub: 'Новая подписка', resub: 'Продление подписки', subgift: 'Подаренная подписка' };

async function loadSettings() {
  const [st, media] = await Promise.all([api('/api/settings'), api('/api/media')]);
  window.__settings = st;
  __mediaFiles = media.files ?? [];
  const holder = $('#events-list');
  holder.innerHTML = '<div class="evcards"></div>';
  const cards = holder.firstChild;
  for (const [kind, cfg] of Object.entries(st.events)) {
    const a = st.alerts?.[kind] ?? {};
    const div = document.createElement('div');
    div.className = 'evcard';
    div.dataset.kind = kind;
    div.innerHTML = `
      <h3>${KIND_RU[kind] ?? kind}</h3>
      ${scInlineHTML(`event:${kind}`)}
      <input type="text" class="f-template" value="${esc(cfg.template)}" maxlength="400" />
      <label>режим
        <select class="f-mode">
          <option value="chat" ${cfg.mode === 'chat' ? 'selected' : ''}>текст бота</option>
          <option value="announce" ${cfg.mode === 'announce' ? 'selected' : ''}>анонс (${esc(cfg.color)})</option>
        </select>
      </label>
      <label>цвет анонса
        <select class="f-color">
          ${['purple', 'primary', 'blue', 'green', 'orange'].map((c) => `<option value="${c}" ${cfg.color === c ? 'selected' : ''}>${c}</option>`).join('')}
        </select>
      </label>
      <label><input type="checkbox" class="f-pin" ${cfg.pin ? 'checked' : ''} /> закрепить на 20 минут (для режима «текст»)</label>
      <label><input type="checkbox" class="f-enabled" ${cfg.enabled ? 'checked' : ''} /> реакция включена</label>
      <button class="act ghost a-open" title="${esc(`${alertSummaryText(a)}\n${ALERT_OPEN_TITLE}`)}">${alertSummaryHTML(a, kind)}</button>
      <div class="row">
        <button class="act ev-save">Сохранить</button>
        <button class="act ghost ev-test" data-kind="${kind}">Тест чата</button>
      </div>
    `;
    cards.appendChild(div);
  }
  renderMediaFiles();
  renderQuoteDrops();
  renderAso();
  renderAutoPin();
  renderTimers();
  renderObs();
  renderRedemptions();
  refreshOverlayWidgets(); // карточка «🎛 Виджеты на оверлее» — из первых настроек после загрузки панели
  scSyncInline();
}

// однострочный статус алерта на кнопке карточки: клик = открыть модалку
function alertSummaryText(a = {}) {
  const on = a.enabled !== false;
  const media = a.media ? `🎬 ${a.media}` : 'эмодзи';
  const sound = a.sound ? `🔊 ${a.sound}` : 'без звука';
  const dur = `${a.duration ?? 6}с`;
  return `⚙ Алерт — ${on ? `${media} · ${sound} · ${dur}` : 'выключен'}`;
}
// длинные имена файлов не вылезают за карточку: обрезка «…», полный текст — в подсказке
function alertSummaryHTML(a = {}, kind = '') {
  return esc(alertSummaryText(a));
}
const ALERT_OPEN_TITLE = 'медиа, звук, громкость алерта на оверлее';

// перечитать поля карточки и переписать текст кнопки «⚙ Алерт»
function refreshAlertSummary(card) {
  const btn = card.querySelector('.a-open');
  if (!btn) return;
  const a = window.__settings?.alerts?.[card.dataset.kind] ?? {};
  btn.innerHTML = alertSummaryHTML(a, card.dataset.kind);
  btn.title = `${alertSummaryText(a)}\n${ALERT_OPEN_TITLE}`;
}

// «＋ загрузить файл…» прямо в селектах медиа/звука (внутри модалки)
const ALERT_UPLOAD_ACCEPT = {
  media: 'video/mp4,video/webm,video/quicktime,video/ogg,image/gif,image/apng,image/png,image/webp,image/jpeg,image/svg+xml',
  sound: 'audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/flac',
};
async function alertPickAndUpload(kind) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = ALERT_UPLOAD_ACCEPT[kind] || '*/*';
  const file = await new Promise((resolve) => {
    inp.onchange = () => resolve(inp.files?.[0] ?? null);
    inp.click();
  });
  if (!file) return null;
  const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  if (!__mediaFiles.includes(file.name)) __mediaFiles.push(file.name);
  __mediaFiles.sort();
  renderMediaFiles();
  toast(`«${file.name}» загружен ✅`);
  return file.name;
}

// ---------------- модалка «настройка алерта» ----------------

const AM_EMOJI = { follow: '💜', sub: '🎉', resub: '💖', subgift: '🎁', raid: '🚀' };
const AM_SUB = { follow: 'новый фолловер', sub: 'новая подписка', resub: 'продление подписки', subgift: 'подаренная подписка', raid: 'рейд на канал' };
const amModal = $('#alert-modal');
let amKind = null;
let amPreviewSound = false; // звук видео в превью: переживает перерисовки, сбрасывается при открытии модалки

function amSelOptions(kind, cur, empty) {
  const list = __mediaFiles.filter((f) => (kind === 'media' ? VISUAL_EXT : AUDIO_EXT).includes(fileExt(f)));
  return [`<option value="">${empty}</option>`,
    ...list.map((f) => `<option value="${esc(f)}" ${cur === f ? 'selected' : ''}>${esc(f)}</option>`),
    '<option value="__upload__">＋ загрузить файл…</option>'].join('');
}

function openAlertModal(kind) {
  amKind = kind;
  amPreviewSound = false; // звук превью по умолчанию выключен
  const a = window.__settings?.alerts?.[kind] ?? {};
  $('#am-title').textContent = `📺 Алерт — ${KIND_RU[kind] ?? kind}`;
  $('#am-enabled').checked = a.enabled !== false;
  $('#am-template').value = a.template || '';
  $('#am-media').innerHTML = amSelOptions('media', a.media || '', '— без медиа (эмодзи) —');
  $('#am-sound').innerHTML = amSelOptions('sound', a.sound || '', '— без звука —');
  $('#am-volume').value = a.soundVolume ?? 85;
  $('#am-volume-val').textContent = String(a.soundVolume ?? 85);
  $('#am-duration').value = a.duration ?? 6;
  amUpdatePreview();
  amModal.classList.remove('hidden');
}

function closeAlertModal() {
  amModal.classList.add('hidden');
  amKind = null;
  amModal.querySelector('video')?.pause?.();
}

// живое превью плашки — как она выглядит в оверлее
function amUpdatePreview() {
  const box = $('#am-preview');
  const kind = amKind || 'follow';
  const enabled = $('#am-enabled').checked;
  if (!enabled) {
    box.innerHTML = '<span class="hint">алерт выключен — на оверлее ничего не покажется</span>';
    return;
  }
  const media = $('#am-media').value;
  let mediaHTML = `<div class="am-emoji">${AM_EMOJI[kind] || '✨'}</div>`;
  if (media) {
    const src = `/media/${encodeURIComponent(media)}`;
    if (fileExt(media) && ['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(fileExt(media))) {
      mediaHTML = `<div class="am-media"><video src="${src}" autoplay loop muted playsinline></video></div>`;
    } else if (!AUDIO_EXT.includes(fileExt(media))) {
      mediaHTML = `<div class="am-media"><img src="${src}" alt=""></div>`;
    }
  }
  const text = $('#am-template').value || 'текст плашки…';
  const isVideo = media && ['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(fileExt(media));
  box.innerHTML = `<div class="am-alert am-k-${kind}">${mediaHTML}
    <div class="am-text">${esc(text)}<small>${AM_SUB[kind] || ''}</small></div></div>
    ${isVideo ? `<button class="act ghost am-hear-btn">${amPreviewSound ? '🔇 выключить звук' : '🔊 включить звук превью'}</button>` : ''}`;
  amApplyPreviewSound();
}

// применить состояние звука превью к текущему видео + кнопке
function amApplyPreviewSound() {
  const vid = $('#am-preview video');
  if (vid) {
    vid.muted = !amPreviewSound;
    if (amPreviewSound) vid.volume = Math.max(0.001, Math.min(1, Number($('#am-volume').value) / 100));
    vid.title = 'клик — включить/выключить звук';
    vid.style.cursor = 'pointer';
  }
}

function amTogglePreviewSound() {
  amPreviewSound = !amPreviewSound;
  amApplyPreviewSound();
  const btn = $('#am-preview .am-hear-btn');
  if (btn) btn.textContent = amPreviewSound ? '🔇 выключить звук' : '🔊 включить звук превью';
}

// клик по кнопке «🔊 включить звук превью» или по самому видео — звук с выбранной громкостью
$('#am-preview').addEventListener('click', (e) => {
  if (e.target.closest('.am-hear-btn') || e.target.tagName === 'VIDEO') amTogglePreviewSound();
});

// громкость меняется — если звук превью уже включён, подтягиваем сразу
$('#am-volume').addEventListener('input', () => {
  $('#am-volume-val').textContent = $('#am-volume').value;
  if (amPreviewSound) amApplyPreviewSound();
});

function amRefreshCard() {
  const card = document.querySelector(`#events-list .evcard[data-kind="${amKind}"]`);
  if (card) refreshAlertSummary(card);
}

$('#events-list').addEventListener('click', (e) => {
  if (e.target.closest('.a-open')) openAlertModal(e.target.closest('.evcard')?.dataset.kind);
});

// живое обновление превью при правке любого поля
['am-enabled', 'am-template', 'am-media', 'am-sound', 'am-duration'].forEach((id) => {
  $('#' + id).addEventListener('change', () => {
    // «＋ загрузить файл…»: выбираем файл, грузим, подставляем в селект
    if ((id === 'am-media' || id === 'am-sound') && $('#' + id).value === '__upload__') {
      const sel = $('#' + id);
      sel.value = '';
      const field = id === 'am-media' ? 'media' : 'sound';
      alertPickAndUpload(field)
        .then((name) => {
          if (!name) return;
          if (![...sel.options].some((o) => o.value === name)) {
            sel.querySelector('option[value="__upload__"]').insertAdjacentHTML('beforebegin', `<option value="${esc(name)}">${esc(name)}</option>`);
          }
          sel.value = name;
          amUpdatePreview();
        })
        .catch((err) => toast(err.message, true));
      return;
    }
    amUpdatePreview();
  });
});
$('#am-template').addEventListener('input', amUpdatePreview);
$('#am-play').addEventListener('click', () => {
  const name = $('#am-sound').value;
  if (!name) { toast('Сначала выбери звук (или загрузи — «＋ загрузить файл…»)', true); return; }
  try {
    const a = new Audio(`/media/${encodeURIComponent(name)}?t=${Date.now()}`);
    a.volume = Math.max(0, Math.min(1, Number($('#am-volume').value) / 100)) || 0.001;
    a.play().catch(() => toast('Браузер не дал проиграть — ткни ещё раз', true));
  } catch { /* ничего страшного */ }
});

$('#am-save').addEventListener('click', async () => {
  if (!amKind) return;
  const alert = {
    enabled: $('#am-enabled').checked,
    template: $('#am-template').value,
    media: $('#am-media').value,
    sound: $('#am-sound').value,
    soundVolume: Math.max(0, Math.min(100, Number($('#am-volume').value) || 0)),
    duration: Math.max(2, Math.min(20, Number($('#am-duration').value) || 6)),
  };
  try {
    const s = await putSettings({ alerts: { [amKind]: alert } });
    amRefreshCard();
    closeAlertModal();
    toast('Алерт сохранён ✅');
  } catch (err) { toast(err.message, true); }
});

$('#am-test').addEventListener('click', async () => {
  if (!amKind) return;
  try {
    await api('/api/actions/overlaytest', { method: 'POST', body: JSON.stringify({ kind: amKind }) });
    toast('Алерт отправлен — смотри оверлей (страница должна быть открыта)');
  } catch (err) { toast(err.message, true); }
});

$('#am-close').addEventListener('click', closeAlertModal);
amModal.addEventListener('click', (e) => { if (e.target === amModal) closeAlertModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !amModal.classList.contains('hidden')) closeAlertModal(); });

$('#events-list').addEventListener('click', async (e) => {
  const card = e.target.closest('.evcard');
  if (!card) return;
  const kind = card.dataset.kind;
  if (e.target.classList.contains('ev-save')) {
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          events: {
            [kind]: {
              template: card.querySelector('.f-template').value,
              mode: card.querySelector('.f-mode').value,
              color: card.querySelector('.f-color').value,
              pin: card.querySelector('.f-pin').checked,
              enabled: card.querySelector('.f-enabled').checked,
            },
          },
          // алерты настраиваются в модалке (кнопка «⚙ Алерт») — туда их и сохраняем
        }),
      });
      toast('Событие сохранено ✅');
    } catch (err) { toast(err.message, true); }
  }
  if (e.target.classList.contains('ev-test')) {
    try {
      await api('/api/actions/test', { method: 'POST', body: JSON.stringify({ kind, channel: qaChannel() }) });
      toast('Тест отправлен в чат — смотри ленту событий');
    } catch (err) { toast(err.message, true); }
  }
});

// ---------------- OBS (obs-websocket 5) ----------------

function renderObs() {
  const o = window.__settings?.obs;
  if (!o) return;
  $('#obs-enabled').checked = Boolean(o.enabled);
  $('#obs-host').value = o.host ?? '127.0.0.1';
  $('#obs-port').value = o.port ?? 4455;
  $('#obs-password').value = '';
  $('#obs-result').textContent = '';
}

$('#obs-save').addEventListener('click', async () => {
  const host = String($('#obs-host').value).trim();
  const port = Number($('#obs-port').value);
  if (!host) { toast('Укажи хост OBS (обычно 127.0.0.1)', true); return; }
  if (!Number.isInteger(port) || port < 1 || port > 65535) { toast('Порт OBS — целое число 1–65535', true); return; }
  const obs = { enabled: $('#obs-enabled').checked, host, port };
  if ($('#obs-password').value) obs.password = $('#obs-password').value; // пустое поле — не затираем сохранённый пароль
  try {
    await putSettings({ obs });
    renderObs();
    toast('Настройки OBS сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

$('#obs-test').addEventListener('click', async () => {
  const btn = $('#obs-test');
  const out = $('#obs-result');
  btn.disabled = true;
  out.textContent = 'Проверяю связь с OBS…';
  try {
    const body = { host: String($('#obs-host').value).trim(), port: Number($('#obs-port').value) || 4455 };
    if ($('#obs-password').value) body.password = $('#obs-password').value;
    const r = await api('/api/actions/obstest', { method: 'POST', body: JSON.stringify(body) });
    const scenes = Array.isArray(r.scenes) ? r.scenes.join(', ') : '—';
    out.textContent = `✅ OBS на связи${r.current ? ` — сейчас сцена: ${r.current}` : ''}. Сцены: ${scenes}`;
  } catch (e) {
    out.textContent = `❌ ${e.message}`;
  } finally {
    btn.disabled = false;
  }
});

// ---------------- 📣 обновления бота (бейдж в шапке + карточка в Настройках) ----------------

const UPD_HINT = 'запусти update.bat';
let updToastShown = false; // тост о новой версии — один раз за сессию панели, не каждые 2с

async function loadUpdSettings() {
  const u = (await api('/api/settings')).updates ?? {};
  $('#upd-enabled').checked = Boolean(u.enabled);
}

// статус в карточке: тумблер + результат последней проверки (ручной или авто)
function renderUpdStatus(up) {
  const el = $('#upd-status');
  if (!el || !up) return;
  const bits = [up.enabled
    ? 'стартовый чек при запуске + суточная проверка включена'
    : 'при запуске бот проверяет всегда; суточная доп. проверка выключена'];
  if (up.lastCheckAt) bits.push(`последняя проверка: ${new Date(up.lastCheckAt).toLocaleString('ru-RU')}`);
  if (up.hasUpdate) bits.push(`вышла v${up.latest}`);
  else if (up.current) bits.push(`у тебя v${up.current}`);
  if (up.lastError) bits.push(`ошибка: ${up.lastError}`);
  el.textContent = bits.join(' · ');
}

$('#upd-save').addEventListener('click', async () => {
  try {
    await putSettings({ updates: { enabled: $('#upd-enabled').checked } });
    toast($('#upd-enabled').checked
      ? 'Суточная доп. проверка включена — первый суточный чек через 24ч ✅ (при запуске бот проверяет всегда)'
      : 'Суточная доп. проверка выключена ✅ — стартовый чек при запуске работает всегда');
  } catch (e) { toast(e.message, true); }
});

$('#upd-check').addEventListener('click', async () => {
  const btn = $('#upd-check');
  btn.disabled = true;
  $('#upd-status').textContent = 'Проверяю GitHub…';
  try {
    const r = await api('/api/actions/updatecheck', { method: 'POST', body: JSON.stringify({}) });
    if (r.hasUpdate) toast(`📣 Вышла v${r.latest} — ${UPD_HINT}`);
    else toast(`У тебя последняя версия (v${r.current}) ✅`);
    renderUpdStatus(r);
  } catch (e) {
    toast(`Не удалось проверить: ${e.message}`, true);
    renderUpdStatus({ enabled: $('#upd-enabled').checked, lastError: e.message });
  } finally {
    btn.disabled = false;
  }
});

// бейдж в шапке: клик — подсказка «как обновляться» (title дублирует на десктопе)
$('#chip-update').addEventListener('click', () => {
  const up = window.__state?.updates ?? {};
  toast(up.hasUpdate ? `📣 Вышла v${up.latest} — ${UPD_HINT}` : 'Новой версии нет');
});

// ---------------- автошатауты ----------------

function renderAso() {
  const a = window.__settings?.autoShoutouts;
  if (!a) return;
  $('#aso-enabled').checked = Boolean(a.enabled);
  $('#aso-cooldown').value = a.cooldownMinutes ?? 240;
  $('#aso-shared').checked = Boolean(a.countSharedChat);
  $('#aso-raid').checked = a.onRaid === true;
  $('#aso-raid-min').value = a.raidMinViewers ?? 1;
  $('#aso-raid-text').value = a.raidTemplate ?? '';
  $$('.aso-raid-opt').forEach((el) => el.classList.toggle('hidden', a.onRaid !== true));
  $('#aso-default').value = a.defaultTemplate ?? '';
  asoLoad(window.__settings?.shoutoutOverlay);
  const body = $('#aso-body');
  const all = a.users ?? [];
  const onCount = all.filter((u) => !u.off).length;
  $('#aso-count').textContent = all.length ? `· ${all.length} в списке, включено ${onCount}` : '';
  // массовые кнопки: подпись по текущему состоянию
  $('#aso-all-on').textContent = onCount ? 'Выключить всех' : 'Включить всех';
  $('#aso-all-text').textContent = all.some(asoOwnText) ? 'Свой текст: выключить всем' : 'Свой текст: включить всем';
  $('#aso-all-on').disabled = !all.length;
  $('#aso-all-text').disabled = !all.some((u) => String(u.text || '').trim());
  const q = String($('#aso-search')?.value || '').trim().toLowerCase();
  const users = q ? all.filter((u) => u.login.includes(q.replace(/^@/, '')) || String(u.text || '').toLowerCase().includes(q)) : all;
  if (!all.length) {
    body.innerHTML = '<tr><td colspan="4" class="hint">Список пуст — добавь стримеров ниже</td></tr>';
    return;
  }
  if (!users.length) {
    body.innerHTML = '<tr><td colspan="4" class="hint">Никого не нашлось</td></tr>';
    return;
  }
  renderRows(body, users, (u) => `
    <tr data-login="${esc(u.login)}" class="${u.off ? 'aso-off' : ''}">
      <td class="cellname"><div class="aso-who">
        <img class="aso-ava" alt="" loading="lazy" src="/api/avatar?login=${encodeURIComponent(u.login)}" />
        <a href="https://twitch.tv/${encodeURIComponent(u.login)}" target="_blank" rel="noopener"><b>@${esc(u.login)}</b></a>
      </div></td>
      <td><label class="aso-switch" title="${u.off ? 'выключен — автошатаута не будет' : 'включён'}"><input type="checkbox" class="aso-on" ${u.off ? '' : 'checked'} /><span></span></label></td>
      <td class="cellresp"><div class="aso-textcell">
        <label title="${String(u.text || '').trim() ? 'свой текст: сними галку — пойдёт текст по умолчанию (свой сохранится)' : 'своего текста нет — идёт текст по умолчанию'}"><input type="checkbox" class="aso-textuse" ${asoOwnText(u) ? 'checked' : ''} ${String(u.text || '').trim() ? '' : 'disabled'} /></label>
        <input class="aso-text ${asoOwnText(u) || !String(u.text || '').trim() ? '' : 'aso-text-off'}" value="${esc(u.text || '')}" maxlength="400" placeholder="свой текст" />
      </div></td>
      <td class="aso-actions">
        <button class="act aso-test" title="проверить прямо сейчас">Тест</button>
        <button class="act aso-save-row" title="сохранить текст (или Enter в поле)">💾</button>
        <button class="act ghost aso-del" title="убрать из списка насовсем">🗑</button>
      </td>
    </tr>`);
}

// битая аватарка (юзер не найден / бот не залогинен) — просто пустой кружок
$('#aso-body').addEventListener('error', (e) => {
  if (e.target?.classList?.contains('aso-ava')) e.target.style.visibility = 'hidden';
}, true);

// массово: все вкл/выкл и «свой текст» всем вкл/выкл (напечатанные несохранённые тексты не теряем)
async function asoBulk(field) {
  const all = currentAsoUsers();
  if (!all.length) return;
  const turnOff = field === 'off' ? all.some((u) => !u.off) : all.some(asoOwnText);
  const typed = new Map(Array.from(document.querySelectorAll('#aso-body tr[data-login]'))
    .map((tr) => [tr.dataset.login, tr.querySelector('.aso-text')?.value]));
  const users = all.map((u) => ({ ...u, [field]: turnOff, ...(typed.get(u.login) !== undefined ? { text: typed.get(u.login) } : {}) }));
  try {
    await putSettings({ autoShoutouts: { users } });
    toast(field === 'off'
      ? (turnOff ? 'Все выключены' : 'Все включены ✅')
      : (turnOff ? 'Всем — текст по умолчанию' : 'Всем снова свой текст ✅'));
  } catch (err) { toast(err.message, true); }
}
$('#aso-all-on').addEventListener('click', () => asoBulk('off'));
$('#aso-all-text').addEventListener('click', () => asoBulk('textOff'));

// поиск по списку — только перерисовка, без сохранения
$('#aso-search')?.addEventListener('input', () => renderAso());

// тумблер «вкл» и галка «свой текст» сохраняются сразу
$('#aso-body').addEventListener('change', async (e) => {
  const row = e.target.closest('tr[data-login]');
  if (!row) return;
  const login = row.dataset.login;
  let patch = null;
  if (e.target.classList.contains('aso-on')) patch = { off: !e.target.checked };
  else if (e.target.classList.contains('aso-textuse')) patch = { textOff: !e.target.checked };
  if (!patch) return;
  // напечатанный, но не сохранённый текст в этой строке не теряем
  const text = row.querySelector('.aso-text')?.value;
  const users = currentAsoUsers().map((u) => (u.login === login ? { ...u, ...patch, ...(text !== undefined ? { text } : {}) } : u));
  try {
    await putSettings({ autoShoutouts: { users } });
    if ('off' in patch) toast(patch.off ? `@${login} выключен — автошатаута не будет` : `@${login} снова включён ✅`);
    else toast(patch.textOff ? `@${login}: пойдёт текст по умолчанию` : `@${login}: снова свой текст ✅`);
  } catch (err) { toast(err.message, true); renderAso(); }
});

// Enter в поле текста = 💾
$('#aso-body').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.classList.contains('aso-text')) return;
  e.preventDefault();
  e.target.closest('tr')?.querySelector('.aso-save-row')?.click();
});

/** «Свой текст» реально работает: текст есть и галка не снята. Пустой текст — всегда по умолчанию. */
function asoOwnText(u) {
  return Boolean(String(u?.text || '').trim()) && !u?.textOff;
}

function currentAsoUsers() {
  return (window.__settings?.autoShoutouts?.users ?? []).map((u) => ({ ...u }));
}

/**
 * №5: пересборка tbody «мимо» строки, которую юзер редактирует прямо сейчас
 * (activeElement — input/select/textarea внутри tbody). Живой узел вынимается
 * из DOM до innerHTML и возвращается на своё место — фокус, каретка и
 * напечатанный текст переживают перерисовку. ключ строки: data-id (таймеры)
 * или data-login (шатауты); у наград строки без ключа — позиция в списке.
 */
function renderRows(body, items, rowHtml) {
  const a = document.activeElement;
  const live = (a && body.contains(a) && a.matches?.('input, select, textarea'))
    ? a.closest('tr') : null;
  if (!live) {
    body.innerHTML = items.map(rowHtml).join('');
    return;
  }
  const key = live.dataset?.id ?? live.dataset?.login ?? null;
  const pos = Array.from(body.children).indexOf(live);
  live.remove(); // на время innerHTML строка живёт вне tbody
  body.innerHTML = items.map(rowHtml).join('');
  let idx = key
    ? items.findIndex((x) => String(x.id) === key || String(x.login) === key)
    : -1;
  if (idx === -1) idx = (pos >= 0 && pos < items.length) ? pos : -1;
  if (idx >= 0) body.children[idx]?.replaceWith(live);
  // ключа больше нет в данных (строку удалили другим путём) — узел уходит с фокусом
}

// №5: путь сохранения перестраивает ТОЛЬКО свои таблицы. Ключ патча → секция,
// которую он реально меняет; чужие tbody не трогаем — иначе печатаемый
// в их строках ввод умирает молча. Прямых зависимостей нет — ничего не рендерим.
const SETTINGS_SECTION_RENDERERS = {
  autoShoutouts: () => renderAso(),
  quoteDrops: () => renderQuoteDrops(),
  shoutoutOverlay: () => renderAso(), // раскладка виджета шатаута живёт в этой же карточке
  autoPin: () => renderAutoPin(),
  timers: () => renderTimers(),
  redemptions: () => renderRedemptions(),
};

// ═══════ 🔗 Общий чат: галочка «только в моём чате» прямо у источника ═══════
// Ключи — те же, что в Настройки → «🔗 Общий чат» (settings.sharedChat.sourceOnly).
// По умолчанию всё выключено: бот пишет во все чаты общего чата.
const SC_INLINE_TITLE = 'общий чат (Shared Chat): вкл — это сообщение бота видно только в твоём чате; выкл — во всех чатах общего чата. Цветные анонсы Twitch так ограничить не даёт';
function scIsOn(key) {
  return window.__settings?.sharedChat?.sourceOnly?.[key] === true;
}
/** instant — сохраняется сразу по клику (data-sc-key); иначе — часть черновика редактора (класс extraCls). */
function scInlineHTML(key, { instant = true, extraCls = '', checked } = {}) {
  const on = checked ?? scIsOn(key);
  return `<label class="hint sc-inl-wrap" title="${esc(SC_INLINE_TITLE)}"><span><input type="checkbox" class="sc-inl${extraCls ? ` ${extraCls}` : ''}"${instant ? ` data-sc-key="${esc(key)}"` : ''} ${on ? 'checked' : ''} /> 🔗 только в моём чате</span></label>`;
}
function scSyncInline() {
  $$('.sc-inl[data-sc-key]').forEach((cb) => { if (!cb.disabled) cb.checked = scIsOn(cb.dataset.scKey); });
}
document.addEventListener('change', async (e) => {
  const cb = e.target?.closest?.('.sc-inl[data-sc-key]');
  if (!cb) return;
  const key = cb.dataset.scKey;
  const on = cb.checked;
  cb.disabled = true;
  try {
    await putSettings({ sharedChat: { sourceOnly: { [key]: on } } });
    if (typeof scState !== 'undefined') scMarkState(key, on);
    toast(on ? '🔗 Только в твоём чате' : '🔗 Во всех чатах общего чата');
  } catch (err) {
    cb.checked = !on;
    toast(`Общий чат: ${err.message}`, true);
  } finally {
    cb.disabled = false;
    scSyncInline();
  }
});

async function putSettings(patch) {
  const st = await api('/api/settings', { method: 'PUT', body: JSON.stringify(patch) });
  // сервер мог молча не принять часть значений (занятое имя и т.п.) — говорим об этом,
  // иначе юзер видит «сохранено ✅», а после F5 — «сброс»
  if (Array.isArray(st?.warnings)) {
    for (const w of st.warnings) toast(w, true);
    delete st.warnings;
  }
  window.__settings = st;
  for (const key of Object.keys(patch ?? {})) SETTINGS_SECTION_RENDERERS[key]?.();
  refreshOverlayWidgets(); // галки «🎛 Виджеты на оверлее» и родные чек-боксы — из свежего среза
  scSyncInline(); // 🔗 галочки «только в моём чате» у источников
  return st; // важно: модалка алерта и другие вызовы кладут это в window.__settings
}

$('#aso-raid').addEventListener('change', (e) => { $$('.aso-raid-opt').forEach((el) => el.classList.toggle('hidden', !e.target.checked)); });

$('#aso-save').addEventListener('click', async () => {
  try {
    await putSettings({
      autoShoutouts: {
        enabled: $('#aso-enabled').checked,
        cooldownMinutes: Number($('#aso-cooldown').value) || 240,
        countSharedChat: $('#aso-shared').checked,
        onRaid: $('#aso-raid').checked,
        raidMinViewers: Number($('#aso-raid-min').value) || 0,
        raidTemplate: $('#aso-raid-text').value,
        defaultTemplate: $('#aso-default').value,
      },
    });
    toast('Автошатауты сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

$('#aso-add-btn').addEventListener('click', async () => {
  const login = $('#aso-add-login').value.trim().replace(/^@/, '').toLowerCase();
  if (!login) return;
  const users = currentAsoUsers();
  if (users.some((u) => u.login === login)) { toast('Уже в списке', true); return; }
  if (users.length >= 500) { toast('Максимум 500 человек', true); return; }
  users.push({ login, text: $('#aso-add-text').value.trim() });
  try {
    await putSettings({ autoShoutouts: { users } });
    $('#aso-add-login').value = '';
    $('#aso-add-text').value = '';
    toast('Стример добавлен ✅');
  } catch (e) { toast(e.message, true); }
});

$('#aso-body').addEventListener('click', async (e) => {
  const row = e.target.closest('tr[data-login]');
  if (!row) return;
  const login = row.dataset.login;
  try {
    if (e.target.classList.contains('aso-del')) {
      if (!confirm(`Убрать @${login} из автошатаутов?`)) return;
      await putSettings({ autoShoutouts: { users: currentAsoUsers().filter((u) => u.login !== login) } });
      toast('Убрано 🗑');
    } else if (e.target.classList.contains('aso-save-row')) {
      const text = row.querySelector('.aso-text').value;
      // вписала текст туда, где было пусто, — значит хочет его: галка «свой» включается сама
      const users = currentAsoUsers().map((u) => (u.login === login
        ? { ...u, text, ...(!String(u.text || '').trim() && text.trim() ? { textOff: false } : {}) } : u));
      await putSettings({ autoShoutouts: { users } });
      toast('Текст сохранён ✅');
    } else if (e.target.classList.contains('aso-test')) {
      await api('/api/actions/autosotest', { method: 'POST', body: JSON.stringify({ login, channel: qaChannel() }) });
      toast('Тест: шатаут отправлен (если лимиты Twitch сейчас позволяют)');
    }
  } catch (err) { toast(err.message, true); }
});

// ---------------- автозакреп ----------------

function renderAutoPin() {
  const ap = window.__settings?.autoPin;
  if (!ap) return;
  $('#ap-enabled').checked = Boolean(ap.enabled);
  $('#ap-mode').value = ap.mode ?? 'stream';
  $('#ap-template').value = ap.template ?? '';
}

$('#ap-save').addEventListener('click', async () => {
  try {
    await putSettings({
      autoPin: {
        enabled: $('#ap-enabled').checked,
        mode: $('#ap-mode').value,
        template: $('#ap-template').value,
      },
    });
    toast('Автозакреп сохранён ✅');
  } catch (e) { toast(e.message, true); }
});

$('#ap-test').addEventListener('click', async () => {
  try {
    await api('/api/actions/autopintest', { method: 'POST', body: JSON.stringify({ channel: qaChannel() }) });
    toast('Отправлено и закреплено — глянь чат 📌');
  } catch (e) { toast(e.message, true); }
});

// ---------------- таймеры (периодические сообщения) ----------------

const TIMER_MODES = [
  ['time', 'по времени'],
  ['messages', 'по сообщениям'],
  ['and', 'и время, и сообщения'],
  ['or', 'или время, или сообщения'],
];

const TIMER_COLORS = [
  ['primary', '🎨 цвет канала'],
  ['purple', '🟣 фиолетовый'],
  ['blue', '🔵 синий'],
  ['green', '🟢 зелёный'],
  ['orange', '🟠 оранжевый'],
];
const TIMER_MAX_STEPS = 10;
const timerColorOptions = (cur = 'primary') => TIMER_COLORS
  .map(([v, l]) => `<option value="${v}"${cur === v ? ' selected' : ''}>${l}</option>`).join('');

// сообщения таймера: старые (только text) — одно сообщение
function timerStepsOf(x) {
  const st = Array.isArray(x?.steps) ? x.steps.filter((m) => m && String(m.text || '').trim()) : [];
  if (st.length) return st.map((m) => ({ ...m }));
  return [{ text: x?.text || '', style: x?.style || 'text', color: x?.color || 'primary', delaySec: 0 }];
}

function timerWhen(x) {
  const min = x.intervalMinutes ?? 15;
  const msg = x.minMessages ?? 5;
  return {
    time: `раз в ${min} мин`,
    messages: `после ${msg} сообщ.`,
    and: `${min} мин и ${msg} сообщ.`,
    or: `${min} мин или ${msg} сообщ.`,
  }[x.mode || 'time'] ?? `раз в ${min} мин`;
}

const fmtSec = (sec) => (sec >= 60 ? `${Math.floor(sec / 60)} мин${sec % 60 ? ` ${sec % 60} с` : ''}` : `${sec} с`);

// ---- список слева ----
let tmState = null; // { id|null (новый), draft, dirty }

function renderTimers() {
  const t = window.__settings?.timers;
  if (!t) return;
  $('#t-enabled').checked = Boolean(t.enabled);
  $('#t-onlylive').checked = t.onlyWhenLive !== false;
  tmRenderList();
}

function tmRenderList() {
  const items = window.__settings?.timers?.items ?? [];
  const q = String($('#tm-search')?.value || '').trim().toLowerCase();
  const rows = items.filter((x) => !q || String(x.name || '').toLowerCase().includes(q)
    || timerStepsOf(x).some((m) => String(m.text || '').toLowerCase().includes(q)));
  const sel = tmState?.id ?? null;
  $('#t-list').innerHTML = rows.map((x) => {
    const on = x.enabled !== false;
    const steps = timerStepsOf(x);
    const multi = steps.length > 1 ? `${x.order === 'rotate' ? '🔁' : '🔗'}${steps.length}` : (steps[0].style === 'announce' ? '📢' : '💬');
    return `
    <div class="ce-item tm-item${x.id === sel ? ' sel' : ''}${on ? '' : ' off'}" data-id="${esc(x.id)}" tabindex="0" title="открыть настройки">
      <span class="ce-trig">${esc(x.name || 'таймер')}</span>
      <span class="ce-kind" title="${steps.length > 1 ? (x.order === 'rotate' ? 'по очереди' : 'цепочка') : (steps[0].style === 'announce' ? 'анонс' : 'сообщение')}">${multi}</span>
      <span class="ce-short">${esc(steps[0].text || '')}</span>
      <span class="ce-acc" title="когда пишет">${esc(timerWhen(x))}</span>
      <label class="ce-onoff" title="включён"><input type="checkbox" class="tm-toggle" ${on ? 'checked' : ''} /></label>
    </div>`;
  }).join('') || `<p class="hint keep">${items.length ? 'Ничего не нашлось 🤷' : 'Таймеров нет — нажми «+ Новый таймер» 👆'}</p>`;
}

function currentTimers() {
  return (window.__settings?.timers?.items ?? []).map((x) => ({ ...x }));
}

$('#t-save').addEventListener('click', async () => {
  try {
    await putSettings({
      timers: {
        enabled: $('#t-enabled').checked,
        onlyWhenLive: $('#t-onlylive').checked,
      },
    });
    toast('Таймеры сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

// ---- редактор справа ----
function tmConfirmDiscard() {
  return !tmState?.dirty || confirm('В редакторе таймера есть несохранённые правки. Выбросить их?');
}

function tmOpen(id) {
  if (tmState && tmState.id === id) return;
  if (!tmConfirmDiscard()) return;
  if (id === null) {
    tmState = { id: null, dirty: false, draft: { name: '', mode: 'time', intervalMinutes: 15, minMessages: 5, order: 'chain', enabled: true, steps: [{ text: '', style: 'text', color: 'primary', delaySec: 0 }] } };
  } else {
    const x = currentTimers().find((t) => t.id === id);
    if (!x) return;
    tmState = { id, dirty: false, draft: { ...x, order: x.order || 'chain', steps: timerStepsOf(x), __sc: scIsOn(`timer:${id}`) } };
  }
  tmRender();
  tmRenderList();
}

function tmClose() {
  tmState = null;
  $('#tm-editor').classList.add('hidden');
  $('#tm-editor').innerHTML = '';
  $('#tm-empty').classList.remove('hidden');
  tmRenderList();
}

function tmStepHTML(m, i, d) {
  const n = d.steps.length;
  const chain = d.order !== 'rotate';
  const pause = i > 0 && chain
    ? `<label class="hint tm-pause">⏱ через <input class="tm-delay" type="number" min="1" max="3600" value="${esc(m.delaySec || 30)}" /> сек после предыдущего</label>`
    : `<span class="hint">${i === 0 ? (chain ? 'сразу при срабатывании' : 'на 1-м срабатывании') : `на ${i + 1}-м срабатывании`}</span>`;
  return `
    <div class="tm-step" data-i="${i}">
      <div class="tm-step-head">
        <b>${n > 1 ? `#${i + 1}` : 'Сообщение'}</b>
        ${pause}
        <span class="tm-step-tools">
          <button type="button" class="chip tm-up" title="выше" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="chip tm-down" title="ниже" ${i === n - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="chip tm-rm" title="убрать сообщение" ${n === 1 ? 'disabled' : ''}>✕</button>
        </span>
      </div>
      <textarea class="tm-text" rows="2" maxlength="400" placeholder="Подпишись на соцсети — ссылки в шапке канала 💜">${esc(m.text || '')}</textarea>
      <div class="tm-step-opts">
        <select class="tm-style">
          <option value="text"${m.style !== 'announce' ? ' selected' : ''}>💬 сообщение</option>
          <option value="announce"${m.style === 'announce' ? ' selected' : ''}>📢 анонс</option>
        </select>
        <select class="tm-color${m.style === 'announce' ? '' : ' hidden'}">${timerColorOptions(m.color || 'primary')}</select>
      </div>
    </div>`;
}

function tmRender() {
  const box = $('#tm-editor');
  const d = tmState.draft;
  const n = d.steps.length;
  const chainTotal = d.order !== 'rotate' ? d.steps.slice(1).reduce((s, m) => s + (Number(m.delaySec) || 30), 0) : 0;
  box.innerHTML = `
    <div class="ce-head"><h3>${tmState.id ? `⏰ ${esc(d.name || 'таймер')}` : '➕ Новый таймер'}</h3><button class="act ghost tm-close" title="закрыть">✕</button></div>
    <div class="tm-row">
      <label class="hint">название (для себя) <input class="tm-name" value="${esc(d.name || '')}" maxlength="40" placeholder="например: соцсети" /></label>
      <label class="hint"><span><input class="tm-enabled" type="checkbox" ${d.enabled !== false ? 'checked' : ''} /> включён</span></label>
      ${scInlineHTML('', { instant: false, extraCls: 'tm-sc', checked: Boolean(d.__sc) })}
    </div>
    <div class="tm-row">
      <label class="hint">когда <select class="tm-mode">${TIMER_MODES.map(([v, l]) => `<option value="${v}"${(d.mode || 'time') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="hint${d.mode === 'messages' ? ' hidden' : ''}">раз в, минут <input class="tm-interval" type="number" min="1" max="720" value="${esc(d.intervalMinutes ?? 15)}" /></label>
      <label class="hint${(d.mode || 'time') === 'time' ? ' hidden' : ''}">после сообщений в чате <input class="tm-minmsg" type="number" min="1" max="1000" value="${esc(d.minMessages ?? 5)}" /></label>
    </div>
    ${n > 1 ? `<div class="tm-row">
      <label class="hint">несколько сообщений <select class="tm-order">
        <option value="chain"${d.order !== 'rotate' ? ' selected' : ''}>🔗 цепочкой — все подряд, с паузами</option>
        <option value="rotate"${d.order === 'rotate' ? ' selected' : ''}>🔁 по очереди — каждый раз следующее</option>
      </select></label>
      ${chainTotal ? `<span class="hint">цепочка длится ${fmtSec(chainTotal)}</span>` : ''}
    </div>` : ''}
    <div class="tm-steps">${d.steps.map((m, i) => tmStepHTML(m, i, d)).join('')}</div>
    <div><button class="act ghost tm-add-step" ${n >= TIMER_MAX_STEPS ? 'disabled' : ''}>＋ ещё сообщение${n === 1 ? ' (цепочка / по очереди)' : ''}</button></div>
    <div class="row ce-actions">
      <button class="act tm-save">💾 Сохранить</button>
      ${tmState.id ? `<button class="act ghost tm-test" title="написать сейчас в выбранный канал">Тест</button>
      <button class="act ghost tm-del">🗑 Удалить</button>` : ''}
    </div>`;
  box.classList.remove('hidden');
  $('#tm-empty').classList.add('hidden');
}

// поля редактора → черновик
function tmSync() {
  const box = $('#tm-editor');
  const d = tmState.draft;
  d.name = box.querySelector('.tm-name').value;
  d.enabled = box.querySelector('.tm-enabled').checked;
  const sc = box.querySelector('.tm-sc');
  if (sc) d.__sc = sc.checked;
  d.mode = box.querySelector('.tm-mode').value;
  d.intervalMinutes = Number(box.querySelector('.tm-interval').value) || 15;
  d.minMessages = Number(box.querySelector('.tm-minmsg').value) || 5;
  const ord = box.querySelector('.tm-order');
  if (ord) d.order = ord.value;
  box.querySelectorAll('.tm-step').forEach((el) => {
    const m = d.steps[Number(el.dataset.i)];
    if (!m) return;
    m.text = el.querySelector('.tm-text').value;
    m.style = el.querySelector('.tm-style').value;
    m.color = el.querySelector('.tm-color').value;
    const dl = el.querySelector('.tm-delay');
    if (dl) m.delaySec = Number(dl.value) || 30;
  });
}

$('#tm-search').addEventListener('input', tmRenderList);
$('#tm-new').addEventListener('click', () => tmOpen(null));

$('#t-list').addEventListener('click', (e) => {
  if (e.target.closest('.ce-onoff')) return;
  const item = e.target.closest('.tm-item[data-id]');
  if (item) tmOpen(item.dataset.id);
});
$('#t-list').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const item = e.target.closest('.tm-item[data-id]');
  if (item) tmOpen(item.dataset.id);
});
$('#t-list').addEventListener('change', async (e) => {
  if (!e.target.classList.contains('tm-toggle')) return;
  const id = e.target.closest('.tm-item')?.dataset.id;
  const box = e.target;
  box.disabled = true;
  try {
    await putSettings({ timers: { items: currentTimers().map((x) => (x.id === id ? { ...x, enabled: box.checked } : x)) } });
    if (tmState?.id === id && !tmState.dirty) { tmState.draft.enabled = box.checked; tmRender(); }
    toast(box.checked ? 'Таймер включён ▶' : 'Таймер выключен ⏸');
  } catch (err) {
    box.checked = !box.checked;
    toast(err.message, true);
  } finally {
    box.disabled = false;
  }
});

$('#tm-editor').addEventListener('input', () => { if (tmState) { tmSync(); tmState.dirty = true; } });
$('#tm-editor').addEventListener('change', (e) => {
  if (!tmState) return;
  tmSync();
  tmState.dirty = true;
  // от этих полей зависит, что показывать — перерисовать
  if (e.target.matches('.tm-mode, .tm-order, .tm-style, .tm-delay')) tmRender();
});

$('#tm-editor').addEventListener('click', async (e) => {
  if (!tmState) return;
  const d = tmState.draft;
  const stepEl = e.target.closest('.tm-step');
  const i = stepEl ? Number(stepEl.dataset.i) : -1;
  if (e.target.closest('.tm-close')) { if (tmConfirmDiscard()) tmClose(); return; }
  if (e.target.closest('.tm-add-step')) {
    tmSync();
    if (d.steps.length >= TIMER_MAX_STEPS) return;
    const last = d.steps.at(-1);
    d.steps.push({ text: '', style: last?.style || 'text', color: last?.color || 'primary', delaySec: 30 });
    tmState.dirty = true;
    tmRender();
    $('#tm-editor').querySelectorAll('.tm-text')[d.steps.length - 1]?.focus();
    return;
  }
  if (e.target.closest('.tm-up, .tm-down, .tm-rm')) {
    tmSync();
    if (e.target.closest('.tm-rm')) d.steps.splice(i, 1);
    else {
      const j = e.target.closest('.tm-up') ? i - 1 : i + 1;
      if (j < 0 || j >= d.steps.length) return;
      [d.steps[i], d.steps[j]] = [d.steps[j], d.steps[i]];
    }
    if (d.steps[0]) d.steps[0].delaySec = 0;
    d.steps.slice(1).forEach((m) => { if (!m.delaySec) m.delaySec = 30; });
    tmState.dirty = true;
    tmRender();
    return;
  }
  try {
    if (e.target.closest('.tm-save')) {
      tmSync();
      const steps = d.steps.filter((m) => String(m.text || '').trim());
      if (!steps.length) { toast('Нужен текст хотя бы одного сообщения', true); return; }
      const items = currentTimers();
      const next = { ...d, steps, text: steps[0].text, style: steps[0].style, color: steps[0].color };
      const wantSc = Boolean(d.__sc);
      delete next.__sc; // 🔗 живёт в settings.sharedChat, не в таймере
      if (tmState.id) {
        const idx = items.findIndex((x) => x.id === tmState.id);
        if (idx < 0) { toast('Таймер уже удалён', true); return; }
        items[idx] = next;
      } else {
        if (items.length >= 30) { toast('Максимум 30 таймеров', true); return; }
        next.id = crypto.randomUUID?.() ?? `t${Date.now()}`;
        items.push(next);
      }
      await putSettings({ timers: { items } });
      if (wantSc !== scIsOn(`timer:${next.id}`)) await putSettings({ sharedChat: { sourceOnly: { [`timer:${next.id}`]: wantSc } } });
      const saved = (window.__settings?.timers?.items ?? []).find((x) => x.id === next.id);
      tmState = { id: next.id, dirty: false, draft: { ...(saved ?? next), order: (saved ?? next).order || 'chain', steps: timerStepsOf(saved ?? next), __sc: scIsOn(`timer:${next.id}`) } };
      tmRender();
      tmRenderList();
      toast('Таймер сохранён ✅');
    } else if (e.target.closest('.tm-del')) {
      if (!confirm('Удалить этот таймер?')) return;
      await putSettings({ timers: { items: currentTimers().filter((x) => x.id !== tmState.id) } });
      if (scIsOn(`timer:${tmState.id}`)) await putSettings({ sharedChat: { sourceOnly: { [`timer:${tmState.id}`]: false } } }).catch(() => {});
      tmState = null;
      tmClose();
      toast('Таймер удалён 🗑');
    } else if (e.target.closest('.tm-test')) {
      if (tmState.dirty) { toast('Сначала сохрани — тест пишет сохранённую версию', true); return; }
      await api('/api/actions/timertest', { method: 'POST', body: JSON.stringify({ id: tmState.id, channel: qaChannel() }) });
      const many = tmState.draft.steps.length > 1 && tmState.draft.order !== 'rotate';
      toast(many ? 'Цепочка пошла в выбранный канал — остальные сообщения по паузам' : 'Отправлено в выбранный канал — глянь чат');
    }
  } catch (err) { toast(err.message, true); }
});

// ---------------- награды канала (Channel Points) ----------------

// №11-UI: в списке только действия, которые сервер реально исполняет (песня —
// по маппингу, колесо — по настройке «кручение наградой»). Мем/TTS/команду
// сервер пока не исполняет — из выпадающих списков их спрятали, чтобы не
// назначали нерабочее; полную реализацию см. TODO-бэклог (№11).
const RW_ACTIONS = [
  ['song', '🎵 песня'],
  ['wheel', '🎡 колесо'],
];
// назначенные раньше нерабочие значения НЕ трогаем (данные юзера неприкосновенны):
// в таблице они помечаются «в разработке» и остаются в сохраняемом списке
const RW_ACTIONS_PENDING = new Map([
  ['meme', '🎬 мем (в разработке)'],
  ['say', '🗣 TTS (в разработке)'],
  ['command', '⌨️ команда (в разработке)'],
]);
function rwActionOptions(action) {
  return RW_ACTIONS.map(([v, l]) => `<option value="${v}"${action === v ? ' selected' : ''}>${l}</option>`)
    + (RW_ACTIONS_PENDING.has(action)
      ? `<option value="${esc(action)}" selected>${RW_ACTIONS_PENDING.get(action)}</option>`
      : '');
}

function renderRedemptions() {
  const st = window.__settings?.redemptions;
  if (!st) return;
  $('#rw-cooldown').value = st.cooldown ?? 30;
  $('#rw-enabled').checked = st.enabled !== false;
  const body = $('#rw-body');
  const items = st.mappings ?? [];
  if (!items.length) {
    body.innerHTML = '<tr><td colspan="4" class="hint">наград нет — добавь ниже (название должно совпадать с наградой на Twitch)</td></tr>';
    return;
  }
  renderRows(body, items, (m) => `
    <tr class="rw-row" data-action="${esc(m.action ?? 'song')}">
      <td class="cellresp"><input class="rw-name" value="${esc(m.rewardName ?? '')}" maxlength="100" placeholder="как награда называется на Twitch" /></td>
      <td class="cellmode"><select class="rw-action">${rwActionOptions(m.action)}</select></td>
      <td class="cellon"><input class="rw-enabled" type="checkbox" ${m.enabled !== false ? 'checked' : ''} /></td>
      <td><button class="act ghost rw-del" title="убрать награду">🗑</button></td>
    </tr>`);
}

function collectRedemptions() {
  const mappings = [...document.querySelectorAll('#rw-body .rw-row')].map((row) => ({
    rewardName: row.querySelector('.rw-name').value.trim(),
    action: row.querySelector('.rw-action').value,
    enabled: row.querySelector('.rw-enabled').checked,
  })).filter((m) => m.rewardName);
  return {
    enabled: $('#rw-enabled').checked,
    cooldown: Number($('#rw-cooldown').value) || 30,
    mappings,
  };
}

$('#rw-save').addEventListener('click', async () => {
  try {
    // putSettings({redemptions: …}) сам перестроит таблицу этой же секции
    await putSettings({ redemptions: collectRedemptions() });
    toast('Награды канала сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

$('#rw-add').addEventListener('click', () => {
  $('#rw-body').insertAdjacentHTML('beforeend', `
    <tr class="rw-row">
      <td class="cellresp"><input class="rw-name" placeholder="${esc($('#rw-add-name').value.trim() || 'заказать песню')}" maxlength="100" /></td>
      <td class="cellmode"><select class="rw-action">${rwActionOptions('song')}</select></td>
      <td class="cellon"><input class="rw-enabled" type="checkbox" checked /></td>
      <td><button class="act ghost rw-del">🗑</button></td>
    </tr>`);
  $('#rw-add-name').value = '';
});

$('#rw-body').addEventListener('click', (e) => {
  if (e.target.classList.contains('rw-del')) e.target.closest('tr')?.remove();
});

$('#rw-add-name').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#rw-add').click();
});

$('#rw-test').addEventListener('click', async () => {
  try {
    await api('/api/actions/redemptiontest', { method: 'POST', body: '{}' });
    toast('Тестовая награда отправлена — смотри оверлей (страница должна быть открыта)');
  } catch (e) { toast(e.message, true); }
});

$('#broadcaster-logout').addEventListener('click', async () => {
  if (!confirm('Сбросить токен стримера? Бот перестанет видеть списания наград.')) return;
  try {
    await api('/api/broadcaster/logout', { method: 'POST' });
    toast('Токен стримера сброшен');
    poll();
  } catch (e) { toast(e.message, true); }
});

$('#redirect-uri-broadcaster')?.addEventListener('click', (e) => {
  navigator.clipboard?.writeText(e.target.textContent).then(() => toast('Redirect URL скопирован'));
});

// ---------------- оверлей (глобальные настройки) ----------------
// алерты КОНКРЕТНЫХ событий настраиваются в их карточках: вкладка «События»

let __mediaFiles = [];
// разделение файлов по типу: для колонок «Звук» и «Медиа»
const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'm4a', 'flac'];
const VISUAL_EXT = ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'gif', 'apng', 'png', 'webp', 'jpg', 'jpeg', 'svg'];
const fileExt = (n) => String(n || '').split('.').pop().toLowerCase();
const fileKind = (n) => {
  const e = fileExt(n);
  if (AUDIO_EXT.includes(e)) return 'звук';
  if (VISUAL_EXT.includes(e)) return 'медиа';
  return 'файл';
};

// семафор: вкладка Оверлей отрисовала актуальные настройки сервера.
// До этого «Сохранить» держим заблокированным — иначе соберём алерты из
// пустого DOM и молча выключим все алерты и TTS (панель свежая, бот перезапускался).
let __overlayLoaded = false;

async function loadOverlaySettings() {
  const [st, media] = await Promise.all([api('/api/settings'), api('/api/media')]);
  const a = st.alerts ?? {};
  window.__settings = st; // свежие значения по умолчанию для TTS-голоса (не DOM-дефолт)
  __mediaFiles = media.files ?? [];
  $('#ov-url').value = `${location.origin}/overlay`;
  $('#ov-open').href = `${location.origin}/overlay?test=follow`;
  $('#ov-enabled').checked = Boolean(a.enabled);
  $('#ov-eventlist').checked = Boolean(a.eventList?.enabled);
  refreshOverlayWidgets(); // карточка «🎛 Виджеты на оверлее» + родные галки секций из одного среза
  renderMediaFiles();
  __overlayLoaded = true; // настройки отрисованы — теперь можно собирать и слать
}

// ---------------- 🎛 Виджеты на оверлее: тумблеры одного места ----------------
// Карточка на вкладке «📺 Оверлей» собирает галки ВСЕХ виджетов общего /overlay
// в одном месте. Никакой второй правды: каждый чек-бокс — тонкий клиент к
// «родному» тумблеру виджета (тому же, что в его секции ниже или на его
// вкладке: wh-enabled, wod-enabled, dt-enabled, sg-enabled…). Сохранение —
// мгновенное по изменению (putSettings точечного патча родной секции);
// на /overlay применяется живьём: у каждого виджета уже есть свой канал
// (SSE-пуш wordofday/donatimer/socfg, ближайший rw-событие, 60-сек рефич cfg).
// Виден на /overlay = тумблер включён; для таймера донатона — в связке с
// donaTimer.hideOnOverlay (виден только если оба «включены», /dtimer не затронут).
function refreshOverlayWidgets() {
  const st = window.__settings ?? {};
  const set = (id, v) => {
    const e = document.getElementById(id);
    if (e && document.activeElement !== e) e.checked = Boolean(v);
  };
  // родные галки виджетов (их секции) — одна правда на все места.
  // #sg-enabled трогаем только у гидратированной формы музыки (fill-стратегия вкладки).
  set('ov-enabled', st.alerts?.enabled !== false);
  set('ov-eventlist', st.alerts?.eventList?.enabled === true);
  set('wh-enabled', st.wheel?.enabled === true);
  set('wod-enabled', st.wordOfDay?.enabled === true);
  set('dt-enabled', st.donaTimer?.enabled === true);
  set('dt-hide-overlay', st.donaTimer?.hideOnOverlay === true);
  set('aso-widget-enabled', st.shoutoutOverlay?.enabled !== false);
  set('da-enabled', st.donateAlerts?.enabled !== false);
  set('da-norepeat', st.donateAlerts?.noRepeat === true);
  if (typeof sgHydrated !== 'undefined' && sgHydrated) set('sg-enabled', st.songs?.enabled === true);
}

// ---------------- 🗂 Точечный редактор раскладки общего оверлея ----------------
// Сцена = канва /overlay (по умолчанию 1920×1080), восемь прямоугольников-виджетов
// на движке editor-engine.js (как у dt/wh/wod). Редактор управляет ТОЛЬКО
// геометрией/слоями: включение виджетов — родные галки карточки «🎛 Виджеты
// на оверлее» (вторая правда не заводится), размеры коробок ⏱/🎰/📖 — в их
// собственных редакторах. Раскладка активируется первым «💾 Сохранить
// раскладку»: секция settings.overlayLayout рождается только тогда, до этого
// живая страница /overlay — на прежней вёрстке (легаси-режим).

const OV_WIDGETS = [
  { id: 'alerts', emoji: '🔔', label: 'алерты событий' },
  { id: 'eventFeed', emoji: '📜', label: 'список событий' },
  { id: 'wheel', emoji: '🎰', label: 'рулетка' },
  { id: 'wod', emoji: '📖', label: 'слово дня' },
  { id: 'donatimer', emoji: '⏱', label: 'таймер донатона' },
  { id: 'so', emoji: '📣', label: 'шатаут-виджет' },
  { id: 'donateAlerts', emoji: '💰', label: 'алерты донатов' },
  { id: 'nowPlaying', emoji: '🎶', label: '«сейчас играет» (плашка)' },
  { id: 'chat', emoji: '💬', label: 'чат' },
  { id: 'music', emoji: '🎵', label: 'плеер музыки (со звуком)' },
  { id: 'goal', emoji: '🎯', label: 'сбор (цель донатов)' },
];
// подпись объекта раскладки: встроенный виджет или внешний по ссылке
function ovMeta(o) {
  if (o?.type === 'ext') return { emoji: '🌐', label: o.label || o.url || 'внешний виджет' };
  return OV_WIDGETS.find((x) => x.id === o?.id) ?? { emoji: '▫', label: String(o?.id ?? '') };
}
// эти три сами подгоняют свои размеры под канву — в раскладке у них только позиция
const OV_SELF_SIZED = new Set(['donatimer', 'wheel', 'wod']);

// ДЕФОЛТЫ = текущие CSS-позиции страницы /overlay (двойник серверного
// overlayLayoutDefaults из src/bot/settings-merge.js — selftest сверяет их
// фикстурами, расхождение = тест падает). Коробка рулетки считается от её живых
// wheel.overlay-настроек (центр − size/2): фактическая позиция колеса — от них.
function ovDefaultLayout(wheelOverlay) {
  const wo = wheelOverlay ?? {};
  const cx = wo.x == null ? 960 : (Number(wo.x) || 960);
  const cy = wo.y == null ? 540 : (Number(wo.y) || 540);
  const size = Math.max(100, Number(wo.size) || 400);
  return {
    canvas: { w: 1920, h: 1080 },
    // геометрия и слои — раскладка хозяйки (экспорт из редактора, 2026-12-09);
    // комментарии у строк — откуда виджет родом (его легаси-CSS), не текущие числа
    objects: [
      { id: 'alerts', x: 417, y: 251, w: 507, h: 400, z: 2, hidden: false },        // #stage — область с отступом 40
      { id: 'eventFeed', x: 13, y: 4, w: 420, h: 160, z: 4, hidden: false }, // #events — top:16 right:16
      { id: 'wheel', ...(wo.x == null && wo.y == null ? { x: 0, y: 680, w: 400, h: 400 } : { x: cx - Math.round(size / 2), y: cy - Math.round(size / 2), w: size, h: size }), z: 7, hidden: false }, // CSS z:45
      { id: 'wod', x: 880, y: 910, w: 442, h: 167, z: 5, hidden: false }, // угол top-right, 440×180
      { id: 'donatimer', x: 400, y: 910, w: 480, h: 170, z: 6, hidden: false }, // центр сверху; CSS z:40
      { id: 'so', x: 705, y: 251, w: 553, h: 472, z: 1, hidden: false },              // #so-widget — алерт вписывается в рамку: 800×450 сверху по центру
      { id: 'donateAlerts', x: 539, y: 253, w: 510, h: 427, z: 8, hidden: false },  // #da-widget — то же, 800×450 под шатаутом
      { id: 'nowPlaying', x: 1442, y: 4, w: 464, h: 113, z: 3, hidden: false }, // #sr-now — right:24 top:84
      { id: 'chat', x: 1480, y: 260, w: 400, h: 600, z: 9, hidden: true },           // 💬 /chat внутри оверлея — по галке
      { id: 'music', x: 40, y: 640, w: 640, h: 360, z: 10, hidden: true },            // 🎵 /music (со звуком) — по галке
      { id: 'goal', x: 660, y: 20, w: 600, h: 140, z: 11, hidden: true },             // 🎯 /goal (сбор) — по галке
    ],
  };
}

// objects — живой массив движка: ТОЛЬКО то, что есть на оверлее (галка карточки);
// stash — снятые с оверлея: из редактора пропадают, позицию и размер помнят
let ovEd = { canvas: { w: 1920, h: 1080 }, objects: [], stash: [] };
ovSplit(ovNorm(null).objects); // стартовый черновик — до первых живых настроек (type-теги внутри)

function ovSplit(all) {
  ovEd.objects.length = 0;
  ovEd.objects.push(...all.filter((o) => !o.hidden));
  ovEd.stash = all.filter((o) => o.hidden);
}
function ovAll() { return [...ovEd.objects, ...ovEd.stash]; }

function ovK() { const s = $('#ov-stage'); return s ? s.clientWidth / ovEd.canvas.w : 0.5; }

const ovEditorOpen = () => Boolean(
  $('#tab-overlay')?.classList.contains('active')
  && document.getElementById('ov-stage')?.closest('details')?.open);

// нормализация секции к черновику редактора: 8 известных ключей каноническим
// порядком, мусор — в клампы, отсутствующий объект — из дефолтов (миграция)
function ovNorm(raw) {
  const c = raw ?? {};
  const w = Math.max(640, Math.min(3840, Math.round(Number(c.canvas?.w) || 1920)));
  const h = Math.max(360, Math.min(2160, Math.round(Number(c.canvas?.h) || 1080)));
  const defaults = ovDefaultLayout(window.__settings?.wheel?.overlay).objects;
  const byId = new Map((Array.isArray(c.objects) ? c.objects : []).filter(Boolean).map((o) => [String(o.id), o]));
  const objects = OV_WIDGETS.map(({ id }) => {
    const src = byId.get(id) ?? defaults.find((o) => o.id === id);
    return {
      id,
      type: 'widget', // тег движку (тип один на всю сцену); в сейв/дефолты не пишется
      x: Math.round(Number(src.x) || 0), y: Math.round(Number(src.y) || 0),
      w: Math.max(20, Math.round(Number(src.w) || 20)), h: Math.max(20, Math.round(Number(src.h) || 20)),
      z: Math.max(0, Math.min(99, Math.round(Number(src.z) || 0))),
      hidden: src.hidden === true,
    };
  });
  // 🌐 внешние виджеты по ссылке — свой тип, свой список
  for (const e of (Array.isArray(c.external) ? c.external : []).filter(Boolean)) {
    if (!e.url || !/^ext-[a-z0-9]{1,24}$/.test(String(e.id))) continue;
    objects.push({
      id: String(e.id), type: 'ext', url: String(e.url), label: String(e.label ?? ''),
      x: Math.round(Number(e.x) || 0), y: Math.round(Number(e.y) || 0),
      w: Math.max(20, Math.round(Number(e.w) || 640)), h: Math.max(20, Math.round(Number(e.h) || 360)),
      z: Math.max(0, Math.min(99, Math.round(Number(e.z) || 0))),
      hidden: e.hidden === true,
    });
  }
  return { canvas: { w, h }, objects };
}

// черновик → секция настроек (сейв редактора и галки карточки — один формат)
function ovPayload(canvas, all) {
  const box = (o) => ({ x: Math.round(o.x), y: Math.round(o.y), w: Math.round(o.w), h: Math.round(o.h), z: Math.round(o.z), hidden: o.hidden === true });
  return {
    canvas: { w: canvas.w, h: canvas.h },
    objects: all.filter((o) => o.type !== 'ext').map((o) => ({ id: o.id, ...box(o) })),
    external: all.filter((o) => o.type === 'ext').map((o) => ({ id: o.id, url: o.url, label: o.label || '', ...box(o) })),
  };
}

function ovCanvasUi() {
  const sel = $('#ov-canvas-select');
  if (!sel) return;
  const preset = `${ovEd.canvas.w}x${ovEd.canvas.h}`;
  const known = ['1920x1080', '1280x720', '2560x1440'].includes(preset);
  sel.value = known ? preset : 'custom';
  $('#ov-canvas-custom')?.classList.toggle('hidden', known);
  if (!known) {
    $('#ov-canvas-custom-w').value = ovEd.canvas.w;
    $('#ov-canvas-custom-h').value = ovEd.canvas.h;
  }
  $('#ov-stage')?.style.setProperty('aspect-ratio', `${ovEd.canvas.w} / ${ovEd.canvas.h}`);
}

// гидратация черновика из настроек: живой (несохранённый) черновик не затираем
function ovHydrate(st) {
  try { ovPresetsRender(); } catch {} // список раскладок — всегда, даже при грязном черновике
  if (editorDirty.has('ov')) return;
  const n = ovNorm(st?.overlayLayout);
  ovEd.canvas = n.canvas;
  ovSplit(n.objects);
  ovCanvasUi();
  owRender();
  requestAnimationFrame(() => { ovEngine.rerender(); if (ovEd.objects.length) ovEngine.select(0); });
}

async function ovLayoutLoad() {
  try { ovHydrate(await api('/api/settings')); } catch { /* панель грузится — дефолты уже стоят */ }
}
ovLayoutLoad().catch(() => {});

$('#ov-canvas-select').addEventListener('change', () => {
  const v = $('#ov-canvas-select').value;
  if (v === 'custom') { $('#ov-canvas-custom').classList.remove('hidden'); return; }
  const [w, h] = v.split('x').map(Number);
  ovEd.canvas = { w, h };
  ovCanvasUi();
  ovEngine.rerender();
});
const ovCustomApply = () => {
  const w = Math.max(640, Math.min(3840, Math.round(Number($('#ov-canvas-custom-w').value) || 1920)));
  const h = Math.max(360, Math.min(2160, Math.round(Number($('#ov-canvas-custom-h').value) || 1080)));
  ovEd.canvas = { w, h };
  ovCanvasUi();
  ovEngine.rerender();
};
$('#ov-canvas-custom-w').addEventListener('change', ovCustomApply);
$('#ov-canvas-custom-h').addEventListener('change', ovCustomApply);

// движок: рамка/магниты/история/слои/хоткеи (z/y/c/x/v по e.code — русская
// раскладка не мешает); вставка НЕ нужна: вся сцена — фиксированные восемь
// виджетов (copyable:false глушит и копирование, и вырезание), paste картинок
// в эту сцену не подключён вообще
const ovEngine = EditorEngine.create({
  stage: $('#ov-stage'),
  chips: $('#ov-objects'),
  props: $('#ov-props'),
  objects: ovEd.objects,
  k: ovK,
  zone: () => ({ ox: 0, oy: 0, w: ovEd.canvas.w, h: ovEd.canvas.h, label: `канва ${ovEd.canvas.w}×${ovEd.canvas.h}` }),
  zMax: 99, // дефолтные z-факты CSS дотягиваются до 46 (da-widget)
  onChange: () => editorDirtyOn('ov'),
  hotkeyGate: () => {
    if (!ovEditorOpen()) return false;
    // приоритеты прежние: открытые dt/wh/wod ведают свои хоткеи сами
    return !document.getElementById('dt-stage')?.closest('details')?.open
      && !document.getElementById('wh-stage')?.closest('details')?.open
      && !document.getElementById('wod-stage')?.closest('details')?.open;
  },
  chipText: (o) => {
    const w = ovMeta(o);
    return `${w.emoji} ${esc(w.label)}`;
  },
  propsHint: '<p class="hint">Рамка — область виджета на канве. Что есть на оверлее, а чего нет — галки в карточке «🎛 Виджеты на оверлее» (снятый виджет пропадает отсюда, но помнит место).</p>',
  types: {
    widget: {
      label: 'виджет',
      copyable: false, // набор встроенных виджетов фиксированный
      render: (o, div) => {
        const w = ovMeta(o);
        div.classList.add('ov-widget-mock');
        div.textContent = `${w.emoji} ${w.label}`;
      },
      props: (o) => {
        const w = ovMeta(o);
        const selfSized = OV_SELF_SIZED.has(o.id);
        return `
          <p class="hint keep">${w.emoji} <b>${esc(w.label)}</b>${selfSized ? ' — размер коробки живёт в собственном редакторе виджета, здесь — только позиция' : (o.id === 'so' || o.id === 'donateAlerts') ? ' — алерт масштабируется вместе с рамкой: целиком вписывается в неё с сохранением пропорций, по центру. Тяни за край или угол' : ' — рамка задаёт область виджета: тяни за край или угол (shift на углу — с пропорцией)'}. Убрать с оверлея — галка в карточке «🎛 Виджеты на оверлее».</p>
          <label>позиция, px
            <div class="am-sound-row"><span class="hint">x</span><input type="number" id="ovp-x" value="${Math.round(o.x)}" style="width:90px" /><span class="hint">y</span><input type="number" id="ovp-y" value="${Math.round(o.y)}" style="width:90px" /></div>
          </label>
          <label>размер, px
            <div class="am-sound-row"><span class="hint">ш</span><input type="number" id="ovp-w" min="20" value="${Math.round(o.w)}" style="width:90px" /><span class="hint">в</span><input type="number" id="ovp-h" min="20" value="${Math.round(o.h)}" style="width:90px" /></div>
          </label>`;
      },
      bind: (o, api) => {
        eeBindNum(api, '#ovp-x', (el) => { o.x = Math.round(Number(el.value) || 0); });
        eeBindNum(api, '#ovp-y', (el) => { o.y = Math.round(Number(el.value) || 0); });
        eeBindNum(api, '#ovp-w', (el) => { o.w = Math.max(20, Math.round(Number(el.value) || 20)); });
        eeBindNum(api, '#ovp-h', (el) => { o.h = Math.max(20, Math.round(Number(el.value) || 20)); });
      },
    },
    // 🌐 внешний виджет по ссылке: iframe на оверлее; удаляется своей кнопкой
    ext: {
      label: 'внешний виджет',
      copyable: false,
      render: (o, div) => {
        div.classList.add('ov-widget-mock');
        div.textContent = `🌐 ${o.label || o.url}`;
      },
      props: (o) => `
          <p class="hint">🌐 <b>внешний виджет</b> — любая страница по ссылке (Streamlabs, DonationAlerts, свой сайт) поверх оверлея. Убрать с оверлея на время — галка в карточке выше.</p>
          <label>название <input type="text" id="ovx-label" maxlength="60" value="${esc(o.label || '')}" /></label>
          <label>ссылка <input type="text" id="ovx-url" class="wide" maxlength="600" value="${esc(o.url || '')}" /></label>
          <label>позиция, px
            <div class="am-sound-row"><span class="hint">x</span><input type="number" id="ovp-x" value="${Math.round(o.x)}" style="width:90px" /><span class="hint">y</span><input type="number" id="ovp-y" value="${Math.round(o.y)}" style="width:90px" /></div>
          </label>
          <label>размер, px
            <div class="am-sound-row"><span class="hint">ш</span><input type="number" id="ovp-w" min="20" value="${Math.round(o.w)}" style="width:90px" /><span class="hint">в</span><input type="number" id="ovp-h" min="20" value="${Math.round(o.h)}" style="width:90px" /></div>
          </label>
          <div class="rp-row"><button class="act ghost" id="ovx-del">🗑 удалить виджет</button></div>`,
      bind: (o, api) => {
        eeBindNum(api, '#ovp-x', (el) => { o.x = Math.round(Number(el.value) || 0); });
        eeBindNum(api, '#ovp-y', (el) => { o.y = Math.round(Number(el.value) || 0); });
        eeBindNum(api, '#ovp-w', (el) => { o.w = Math.max(20, Math.round(Number(el.value) || 20)); });
        eeBindNum(api, '#ovp-h', (el) => { o.h = Math.max(20, Math.round(Number(el.value) || 20)); });
        $('#ovx-label')?.addEventListener('input', (e) => { api.pushThrottled(); o.label = e.target.value.slice(0, 60); api.refreshChipText(); api.renderOnly(); owRender(); });
        $('#ovx-url')?.addEventListener('change', (e) => {
          const u = ovExtUrl(e.target.value);
          if (!u) { toast('Ссылка должна начинаться с http:// или https:// (или /путь бота)', true); e.target.value = o.url; return; }
          api.push(); o.url = u; api.renderOnly();
        });
        $('#ovx-del')?.addEventListener('click', () => {
          if (!confirm(`Удалить внешний виджет «${o.label || o.url}» из раскладки?`)) return;
          api.push();
          const i = ovEd.objects.indexOf(o);
          if (i >= 0) ovEd.objects.splice(i, 1);
          api.select(-1);
          owRender();
          toast('Удалён из черновика — «💾 Сохранить раскладку», чтобы ушло с оверлея');
        });
      },
    },
  },
});

/** Ссылка внешнего виджета — те же правила, что у сервера (overlayExternalUrl). */
function ovExtUrl(v) {
  const s = String(v ?? '').trim().slice(0, 600);
  if (/^\/(?!\/)[^\s]*$/.test(s)) return s;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
  } catch { return ''; }
}

// ---------------- 👁 живое превью под рамками редактора ----------------
// Под сценой — сама страница /overlay?preview=1 (iframe): виджеты с примерами,
// без звука и живой ленты. Черновик раскладки летит туда postMessage'ем при
// каждом изменении (тот же формат, что у сейва), так что рамка и виджет под ней
// двигаются вместе. Грузится только при открытом редакторе.
(() => {
  const stage = $('#ov-stage');
  if (!stage) return;
  const wrap = document.createElement('div');
  wrap.className = 'ov-stage-wrap';
  stage.parentNode.insertBefore(wrap, stage);
  wrap.appendChild(stage);
  const frame = document.createElement('iframe');
  frame.className = 'ov-preview-frame';
  frame.title = 'превью общего оверлея';
  frame.setAttribute('scrolling', 'no');
  wrap.insertBefore(frame, stage);
  let ready = false;
  let last = '';
  const on = () => $('#ov-live')?.checked !== false;
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== frame.contentWindow || e.data?.type !== 'ov-preview-ready') return;
    ready = true;
    last = '';
  });
  // Синк каждый кадр (rAF), а не раз в 200мс: рамка и виджет под ней — один объект
  // на глаз. Тот же origin → зовём ovPreviewApply у iframe синхронно (до отрисовки
  // кадра); postMessage — только запасной путь.
  const tick = () => {
    requestAnimationFrame(tick);
    const live = on() && ovEditorOpen();
    stage.classList.toggle('ov-live', on());
    frame.style.display = on() ? '' : 'none';
    if (!live) return;
    if (!frame.getAttribute('src')) frame.setAttribute('src', '/overlay?preview=1');
    const w = `${ovEd.canvas.w}px`, h = `${ovEd.canvas.h}px`;
    const tr = `scale(${stage.clientWidth / ovEd.canvas.w})`;
    if (frame.style.width !== w) frame.style.width = w;
    if (frame.style.height !== h) frame.style.height = h;
    if (frame.style.transform !== tr) frame.style.transform = tr;
    if (!ready) return;
    const j = JSON.stringify(ovPayload(ovEd.canvas, ovAll()));
    if (j === last) return;
    last = j;
    const layout = JSON.parse(j); // своя копия: черновик редактора iframe не трогает
    try {
      const fast = frame.contentWindow?.ovPreviewApply;
      if (typeof fast === 'function') { fast(layout); return; }
    } catch {}
    try { frame.contentWindow.postMessage({ type: 'ov-preview', layout }, location.origin); } catch {}
  };
  requestAnimationFrame(tick);
})();

// ---------------- 🎛 Виджеты на оверлее: галка = «есть на общем оверлее» ----------------
// Запрос хозяйки: галка не выключает виджет, а переключает его присутствие на
// /overlay. Снятый пропадает из редактора (ovEd.stash), но помнит место/размер.
// Сохраняется сразу: в СОХРАНЁННУЮ раскладку меняется ровно поле hidden этого
// объекта — несохранённая геометрия черновика не утекает (её сохраняет «💾»).
function owRender() {
  const box = document.getElementById('ow-list');
  if (!box) return;
  const all = [...ovAll()].sort((a, b) => {
    const ia = OV_WIDGETS.findIndex((w) => w.id === a.id);
    const ib = OV_WIDGETS.findIndex((w) => w.id === b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  box.innerHTML = all.map((o) => {
    const w = ovMeta(o);
    return `<label><input type="checkbox" class="ow-tog" data-id="${esc(o.id)}" ${o.hidden ? '' : 'checked'} /> <b>${w.emoji} ${esc(w.label)}</b>${o.type === 'ext' ? ` <span class="hint">${esc(o.url)}</span>` : ''}</label>`;
  }).join('');
}

/** Галку в черновик: показать (наверх слоёв, на прежнее место) или спрятать. */
function owToggleDraft(id, show) {
  const inObj = ovEd.objects.find((o) => o.id === id);
  const inStash = ovEd.stash.find((o) => o.id === id);
  if (show && inStash) {
    inStash.hidden = false;
    inStash.z = ovEd.objects.length + 1; // появился — поверх остальных
    ovEd.stash.splice(ovEd.stash.indexOf(inStash), 1);
    ovEd.objects.push(inStash);
  } else if (!show && inObj) {
    inObj.hidden = true;
    ovEd.objects.splice(ovEd.objects.indexOf(inObj), 1);
    ovEd.stash.push(inObj);
  }
  ovEngine.select(-1);
  ovEngine.rerender();
}

document.getElementById('ow-list')?.addEventListener('change', async (e) => {
  const cb = e.target.closest('.ow-tog');
  if (!cb) return;
  const id = cb.dataset.id;
  const show = cb.checked;
  owToggleDraft(id, show);
  // в сохранённую раскладку — только присутствие этого объекта
  const saved = ovNorm(window.__settings?.overlayLayout);
  const target = saved.objects.find((o) => o.id === id);
  if (!target) { toast('Новый виджет ещё не сохранён — «💾 Сохранить раскладку», и он появится'); return; }
  target.hidden = !show;
  if (show) target.z = Math.max(0, ...saved.objects.filter((o) => !o.hidden && o.id !== id).map((o) => o.z)) + 1;
  try {
    await putSettings({ overlayLayout: ovPayload(saved.canvas, saved.objects) });
    toast(show ? `${ovMeta(target).emoji} ${ovMeta(target).label} — на оверлее` : `${ovMeta(target).emoji} ${ovMeta(target).label} — убран с оверлея (место запомнено)`);
  } catch (err) {
    owToggleDraft(id, !show); // сервер не принял — откат
    owRender();
    toast(err.message, true);
  }
});

document.getElementById('ow-ext-add')?.addEventListener('click', () => {
  const url = ovExtUrl($('#ow-ext-url').value);
  if (!url) { toast('Нужна ссылка http(s)://… (или /путь бота)', true); return; }
  if (ovAll().filter((o) => o.type === 'ext').length >= 12) { toast('Внешних виджетов максимум 12', true); return; }
  ovEngine.push();
  const o = {
    id: `ext-${Date.now().toString(36)}`, type: 'ext', url, label: $('#ow-ext-label').value.trim().slice(0, 60),
    x: 40, y: 40, w: 640, h: 360, z: ovEd.objects.length + 1, hidden: false,
  };
  ovEd.objects.push(o);
  $('#ow-ext-url').value = '';
  $('#ow-ext-label').value = '';
  owRender();
  ovEngine.select(ovEd.objects.length - 1);
  toast('Добавлен в редактор ниже 🌐 — подвинь и «💾 Сохранить раскладку»');
});

// props-поля пишут через api.push/pushThrottled движка — своя метка «грязи»
// (паттерн da/dt/wod): жест черновика требует «💾 Сохранить раскладку»
{
  const pushRaw = ovEngine.push.bind(ovEngine);
  const pushThrRaw = ovEngine.pushThrottled.bind(ovEngine);
  ovEngine.push = () => { editorDirtyOn('ov'); pushRaw(); };
  ovEngine.pushThrottled = () => { editorDirtyOn('ov'); pushThrRaw(); };
}

$('#ov-layout-save').addEventListener('click', async () => {
  const payload = ovPayload(ovEd.canvas, ovAll());
  try {
    await putSettings({ overlayLayout: payload });
    editorDirtyOff('ov');
    owRender();
    toast('Раскладка сохранена ✅ — оверлей подхватит сам (живой странице хватит мгновения; в OBS — F5, если хочется руками)');
  } catch (e) { toast(e.message, true); }
});

$('#ov-layout-reset').addEventListener('click', () => {
  ovEngine.push();
  // дефолт = текущие CSS-позиции оверлея; нормализация добавляет type-теги для сцены
  // дефолт геометрии; галки «на оверлее» и внешние виджеты — как сейчас в черновике
  const keepHidden = new Map(ovAll().map((o) => [o.id, o.hidden]));
  const ext = ovAll().filter((o) => o.type === 'ext');
  const n = ovNorm({ ...ovDefaultLayout(window.__settings?.wheel?.overlay) });
  for (const o of n.objects) if (keepHidden.has(o.id)) o.hidden = keepHidden.get(o.id);
  ovEd.canvas = { ...n.canvas };
  ovSplit([...n.objects, ...ext]);
  owRender();
  ovCanvasUi();
  ovEngine.rerender();
  ovEngine.select(0);
  toast('Дефолт: текущие CSS-позиции оверлея (не забудь сохранить)');
});

// ⬇⬆ экспорт/импорт раскладки: файл = формат сейва (ovPayload) в обёртке.
// Импорт кладёт раскладку в ЧЕРНОВИК (с undo) — на оверлей она уходит только
// по «💾 Сохранить раскладку»; сервер при сейве ещё раз чистит всё сам.
const OV_LAYOUT_FORMAT = 'twitch-bot-overlay-layout';

/** Файл импорта → секция раскладки или null. Принимает обёртку и «голую» секцию. */
function ovImportParse(v) {
  const layout = (v && v.format === OV_LAYOUT_FORMAT) ? v.layout : v;
  if (!layout || typeof layout !== 'object' || !Array.isArray(layout.objects)) return null;
  const external = (Array.isArray(layout.external) ? layout.external : [])
    .filter((e) => e && ovExtUrl(e.url))
    .map((e) => ({ ...e, url: ovExtUrl(e.url) }));
  return { canvas: layout.canvas, objects: layout.objects, external };
}

$('#ov-layout-export').addEventListener('click', () => {
  daDownloadJson({ format: OV_LAYOUT_FORMAT, version: 1, layout: ovPayload(ovEd.canvas, ovAll()) }, 'overlay-layout.json');
  toast('Раскладка скачана (это черновик редактора — как он сейчас на экране) ⬇');
});
$('#ov-layout-import').addEventListener('click', () => $('#ov-layout-import-file').click());
$('#ov-layout-import-file').addEventListener('change', async () => {
  const input = $('#ov-layout-import-file');
  const file = input?.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 512 * 1024) { toast('Файл слишком большой для раскладки (больше 512 КБ)', true); return; }
  let layout = null;
  try { layout = ovImportParse(JSON.parse(await file.text())); } catch {}
  if (!layout) { toast('Это не файл раскладки общего оверлея', true); return; }
  ovEngine.push(); // ctrl+z вернёт прежний черновик
  const n = ovNorm(layout);
  ovEd.canvas = { ...n.canvas };
  ovSplit(n.objects);
  owRender();
  ovCanvasUi();
  ovEngine.rerender();
  if (ovEd.objects.length) ovEngine.select(0);
  toast('Раскладка загружена в черновик — проверь и нажми «💾 Сохранить раскладку»');
});

// 🗂 несколько раскладок: settings.overlayLayoutPresets = [{ name, layout }].
// «Сохранить как…» кладёт ЧЕРНОВИК под имя (оверлей не трогает), «Включить» —
// грузит выбранную в редактор и сразу сохраняет как живую раскладку.
const ovPresets = () => (Array.isArray(window.__settings?.overlayLayoutPresets) ? window.__settings.overlayLayoutPresets : []);
function ovPresetsRender() {
  const sel = $('#ov-preset-select');
  if (!sel) return;
  const keep = sel.value;
  const list = ovPresets();
  sel.innerHTML = list.length
    ? list.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')
    : '<option value="">— пока нет сохранённых —</option>';
  if (list.some((p) => p.name === keep)) sel.value = keep;
  $('#ov-preset-apply').disabled = $('#ov-preset-del').disabled = !list.length;
}
SETTINGS_SECTION_RENDERERS.overlayLayoutPresets = ovPresetsRender;
$('#ov-preset-save').addEventListener('click', async () => {
  const cur = $('#ov-preset-select')?.value || '';
  const name = String(prompt('Имя раскладки (до 40 символов). Такое же имя — перезапишет.', cur) ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return;
  const list = ovPresets().filter((p) => p.name !== name);
  if (ovPresets().some((p) => p.name === name) && !confirm(`Раскладка «${name}» уже есть — перезаписать?`)) return;
  if (list.length >= 20) { toast('Раскладок уже 20 — удали лишнюю', true); return; }
  try {
    await putSettings({ overlayLayoutPresets: [...list, { name, layout: ovPayload(ovEd.canvas, ovAll()) }] });
    ovPresetsRender();
    $('#ov-preset-select').value = name;
    toast(`Раскладка «${name}» запомнена ✅ (на оверлей не ставилась — для этого «▶ Включить»)`);
  } catch (e) { toast(e.message, true); }
});
$('#ov-preset-apply').addEventListener('click', async () => {
  const name = $('#ov-preset-select')?.value;
  const p = ovPresets().find((x) => x.name === name);
  if (!p) return;
  if (editorDirty.has('ov') && !confirm('В редакторе есть несохранённые правки — они пропадут. Включить раскладку?')) return;
  try {
    ovEngine.push(); // ctrl+z вернёт прежний черновик в редактор (на оверлей — только сохранением)
    const n = ovNorm(p.layout);
    ovEd.canvas = { ...n.canvas };
    ovSplit(n.objects);
    await putSettings({ overlayLayout: ovPayload(ovEd.canvas, ovAll()) });
    editorDirtyOff('ov');
    owRender();
    ovCanvasUi();
    ovEngine.rerender();
    if (ovEd.objects.length) ovEngine.select(0);
    toast(`Раскладка «${name}» на оверлее ✅`);
  } catch (e) { toast(e.message, true); }
});
$('#ov-preset-del').addEventListener('click', async () => {
  const name = $('#ov-preset-select')?.value;
  if (!name || !confirm(`Удалить раскладку «${name}» из списка? Оверлей не изменится.`)) return;
  try {
    await putSettings({ overlayLayoutPresets: ovPresets().filter((p) => p.name !== name) });
    ovPresetsRender();
    toast(`Раскладка «${name}» удалена`);
  } catch (e) { toast(e.message, true); }
});

$('#ov-reload-hint').addEventListener('click', () => {
  toast('Серверу нечего обновлять: оверлей подхватывает сохранённое сам (SSE, мгновенно). F5 в OBS — только если хочется руками.');
});

ovCanvasUi(); // синхронизируем select канвы со стартовым черновиком

// списочек файлов алертов: чипы с типом и кнопкой удаления
function renderMediaFiles() {
  const box = $('#media-files');
  if (!box) return;
  box.innerHTML = __mediaFiles.map((f) =>
    `<span class="chip">${esc(f)} · ${fileKind(f)} <button class="act ghost m-del" data-name="${esc(f)}" title="удалить файл">✕</button></span>`
  ).join('') || '<span class="hint">Пока пусто — загрузи первый файл выше или кинь в папку overlay-media/</span>';
}

$('#media-files').addEventListener('click', async (e) => {
  const btn = e.target.closest('.m-del');
  if (!btn) return;
  const name = btn.dataset.name;
  if (!confirm(`Удалить файл «${name}»?`)) return;
  try {
    await api(`/api/media?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
    toast(`Файл «${name}» удалён`);
    loadSettings(); // перерисовать карточки событий (селекты медиа/звука) и чипы файлов
  } catch (err) { toast(err.message, true); }
});

$('#media-upload').addEventListener('click', async () => {
  const input = $('#media-file');
  const file = input?.files?.[0];
  if (!file) { toast('Сначала выбери файл', true); return; }
  $('#media-up-hint').textContent = 'загружаю…';
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    input.value = '';
    $('#media-up-hint').textContent = '';
    toast(`«${file.name}» загружен ✅`);
    loadSettings(); // перерисовать карточки событий (селекты медиа/звука) и чипы файлов
  } catch (err) {
    $('#media-up-hint').textContent = '';
    toast(err.message, true);
  }
});

// список голосов берём из браузера панели (Web Speech API), русские — первыми
function ttsVoices() {
  try { return window.speechSynthesis?.getVoices?.() ?? []; } catch { return []; }
}

$('#ov-copy').addEventListener('click', async () => {
  const v = $('#ov-url').value;
  try { await navigator.clipboard.writeText(v); toast('Скопировано ✅'); }
  catch { $('#ov-url').select(); toast('Выделила поле — Ctrl+C', true); }
});

// сбор ГЛОБАЛЬНОЙ части alerts (общий выключатель + список событий): один PUT на кнопках
// вкладки «Оверлей». Алерты конкретных событий сохраняются их карточками
// на вкладке «События». Пока настройки вкладки не загружены — null: не шлём
// ничего (иначе молча выключились бы ВСЕ алерты).
function collectAlerts() {
  if (!__overlayLoaded) return null;
  const alerts = { enabled: $('#ov-enabled').checked };
  // список событий (Event List): size живёт своей жизнью, панель шлёт только enabled
  alerts.eventList = { enabled: $('#ov-eventlist').checked };
  return alerts;
}

$('#ov-save').addEventListener('click', async () => {
  const alerts = collectAlerts();
  if (!alerts) { toast('Настройки алертов ещё не загрузились — секунду…', true); return; }
  try {
    await putSettings({ alerts });
    toast('Алерты сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

// ---------------- 📖 «Слово дня» (авто: самое частое слово чата) ----------------
// виджет маленький: сцена = сам виджет 440×180 (координаты локальные), на стриме
// встаёт в угол. Редактор — на движке editor-engine.js (как dt/wh/aso/plp/da):
// виджет-зона со смещением (110,45), свои типы: caption / word / count / backdrop / image

const WOD_W = 440;
const WOD_H = 180;
const WOD_OX = 110; // зона виджета в сцене редактора
const WOD_OY = 45;

let wodEd = { objects: [], enabled: false, corner: 'top-right' }; // objects — живой массив: движок держит ссылку
const WOD_TYPE_RU = { caption: '🏷 надпись', word: '🔤 слово', count: '🔢 счётчик', backdrop: '🟪 подложка', image: '🖼 картинка' };
let wodCurrent = { word: '', count: 0 }; // текущее слово/счёт из чата — для мока «Слово»/«Счётчик»

function wodDefault() {
  // компактная карточка: подложка на весь виджет + надпись/слово/счётчик внутри
  return [
    { id: 'backdrop-0', type: 'backdrop', x: 0, y: 0, w: WOD_W, h: WOD_H, opacity: 80, z: 1, color: '#0c0a19', radius: 18, rotate: 0, image: '', borderColor: '', borderWidth: 0 },
    { id: 'caption-0', type: 'caption', x: 20, y: 16, w: 300, h: 24, opacity: 85, z: 3, color: '#ffffff', text: 'Слово дня:', fontSize: 15, radius: 0, rotate: 0, borderColor: '', borderWidth: 0 },
    { id: 'word-0', type: 'word', x: 20, y: 46, w: 300, h: 52, opacity: 100, z: 4, color: '#ffffff', fontSize: 28, radius: 0, rotate: 0, borderColor: '', borderWidth: 0 },
    { id: 'count-0', type: 'count', x: 340, y: 54, w: 80, h: 44, opacity: 95, z: 4, color: '#ffffff', fontSize: 18, radius: 12, rotate: 0, borderColor: '', borderWidth: 0 },
  ];
}

function wodNorm(raw) {
  const c = raw ?? {};
  const objects = (Array.isArray(c.objects) && c.objects.length
    ? c.objects.filter((o) => o && ['caption', 'word', 'count', 'backdrop', 'image'].includes(o.type))
    : wodDefault())
    .map((o, i) => ({
      id: o.id || `${o.type}-${i}`,
      type: o.type,
      x: Number(o.x) || 0, y: Number(o.y) || 0,
      w: Math.max(20, Number(o.w) || 300), h: Math.max(20, Number(o.h) || 120),
      opacity: Math.max(0, Math.min(100, Number(o.opacity ?? 100))),
      z: Math.max(0, Math.min(30, Number(o.z ?? 1))),
      image: String(o.image || ''),
      color: String(o.color || ''),
      text: String(o.text || ''),
      radius: Math.max(0, Number(o.radius) || 0),
      rotate: Math.max(-15, Math.min(15, Number(o.rotate) || 0)),
      fontSize: Math.max(10, Number(o.fontSize) || 22),
      fontFamily: String(o.fontFamily || '').slice(0, 80),
      visible: o.visible !== false,
      borderColor: String(o.borderColor || ''),
      borderWidth: Math.max(0, Math.min(12, Number(o.borderWidth) || 0)),
    }));
  return {
    enabled: Boolean(c.enabled),
    corner: ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(c.corner) ? c.corner : 'top-right',
    objects,
    ignoredUsers: String(c.ignoredUsers ?? ''),
    ignoredWords: String(c.ignoredWords ?? ''),
  };
}

function wodK() { return 1; } // виджет маленький: превью = реальный размер, без масштаба

// живое превью wod: скрытые объекты — четверть прозрачности + пунктир (как в самописном)
function wodObjAura(o, div, api) {
  div.style.opacity = String(o.visible === false ? (o.opacity / 100) * 0.25 : o.opacity / 100);
  div.style.borderRadius = `${o.radius * api.k()}px`;
  div.style.transform = o.rotate ? `rotate(${o.rotate}deg)` : '';
  div.style.outline = o.visible === false ? '2px dashed #f59e0b' : '';
  div.title = o.visible === false ? 'скрыт (не виден на стриме)' : '';
}
function wodTextMock(o, div, api, text) {
  div.style.color = o.color || '#ffffff';
  div.style.fontSize = `${o.fontSize * api.k()}px`;
  if (o.fontFamily) div.style.fontFamily = o.fontFamily;
  div.style.fontWeight = '700';
  div.style.display = 'flex';
  div.style.alignItems = 'center';
  div.style.overflow = 'hidden';
  div.style.whiteSpace = 'pre-wrap';
  div.textContent = text;
}

const wodEngine = EditorEngine.create({
  stage: $('#wod-stage'),
  chips: $('#wod-objects'),
  props: $('#wod-props'),
  objects: wodEd.objects,
  k: wodK,
  zone: { // виджет-зона 440×180 со смещением (110,45): координаты локальны зоне
    ox: WOD_OX, oy: WOD_OY, w: WOD_W, h: WOD_H,
  },
  onChange: () => editorDirtyOn('wod'), // №16: жест движка — черновик «грязный»
  hotkeyGate: () => {
    if (!$('#tab-overlay')?.classList.contains('active')) return false;
    if (!document.getElementById('wod-stage')?.closest('details')?.open) return false;
    // приоритеты прежние: при открытых dt/wh слово дня молчит (их ведут движки/роутер)
    return !document.getElementById('dt-stage')?.closest('details')?.open
      && !document.getElementById('wh-stage')?.closest('details')?.open;
  },
  pasteScheduler: deferEditorInternalPaste, // ctrl+v с картинкой из буфера важнее внутреннего
  chipText: (o) => `${WOD_TYPE_RU[o.type] ?? o.type}${o.type === 'caption' && o.text ? ` · ${esc(o.text.slice(0, 14))}` : ''}`,
  propsHint: '<p class="hint">«Слово» и «Счётчик» заполняются данными чата сами.</p>',
  types: {
    // 🏷 надпись («Слово дня:»), текст настраивается
    caption: {
      label: '🏷 надпись',
      render: (o, div, api) => {
        wodObjAura(o, div, api);
        wodTextMock(o, div, api, o.text || 'Слово дня:');
      },
      props: (o) => wodPropsText(o, true),
      bind: (o, api) => wodBindText(o, api, true),
    },
    // 🔤 само слово (мок — текущее слово из чата)
    word: {
      label: '🔤 слово',
      render: (o, div, api) => {
        wodObjAura(o, div, api);
        wodTextMock(o, div, api, wodCurrent.word || 'пример');
      },
      props: (o) => wodPropsText(o, false) + '<p class="hint">Подставляется само: самое частое слово чата за сегодня.</p>',
      bind: (o, api) => wodBindText(o, api, false),
    },
    // 🔢 счётчик упоминаний
    count: {
      label: '🔢 счётчик',
      render: (o, div, api) => {
        wodObjAura(o, div, api);
        wodTextMock(o, div, api, `×${wodCurrent.count || 12}`);
      },
      props: (o) => wodPropsText(o, false) + '<p class="hint">Подставляется сам: сколько раз написали слово.</p>',
      bind: (o, api) => wodBindText(o, api, false),
    },
    // 🟪 подложка: цвет или картинка-фон
    backdrop: {
      label: '🟪 подложка',
      render: (o, div, api) => {
        wodObjAura(o, div, api);
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
        else div.style.backgroundColor = o.color || '#0c0a19';
      },
      props: (o) => wodPropsPlain(o) + wodLooksBottom(o, true),
      bind: (o, api) => { wodBindPlain(o, api); wodBindLooks(o, api, true); },
    },
    // 🖼 картинка-декор
    image: {
      label: '🖼 картинка',
      render: (o, div, api) => {
        wodObjAura(o, div, api);
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
      },
      props: (o) => wodPropsPlain(o) + wodLooksBottom(o, false),
      bind: (o, api) => { wodBindPlain(o, api); wodBindLooks(o, api, false); },
    },
  },
});

// №16: props-поля wod пишут через api.push/pushThrottled движка — накрываем их
// своей меткой «грязи» (паттерн донат-алертов/dt)
{
  const pushRaw = wodEngine.push.bind(wodEngine);
  const pushThrRaw = wodEngine.pushThrottled.bind(wodEngine);
  wodEngine.push = () => { editorDirtyOn('wod'); pushRaw(); };
  wodEngine.pushThrottled = () => { editorDirtyOn('wod'); pushThrRaw(); };
}

// ---------- пропсы wod (общий каркас, порядок полей — как в самописном) ----------
function wodPropsPlain(o) {
  return `
    <label class="hint"><input type="checkbox" id="woded-visible" ${o.visible === false ? '' : 'checked'} /> видимый на стриме</label>
    <label>прозрачность<div class="am-sound-row"><input type="range" id="woded-op" min="0" max="100" value="${o.opacity}" /><span class="hint" id="woded-op-val">${o.opacity}%</span></div></label>
    <label>поворот<div class="am-sound-row"><input type="range" id="woded-rot" min="-15" max="15" value="${o.rotate}" /><span class="hint" id="woded-rot-val">${o.rotate}°</span></div></label>
    <label>закругление<div class="am-sound-row"><input type="number" id="woded-radius" min="0" max="120" value="${o.radius}" style="width:56px" /></div></label>
    <label>грань (обводка)<div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="woded-bcolor2" value="${esc(o.borderColor || '#8b5cf6')}" /><span class="hint">толщ</span><input type="range" id="woded-bw" min="0" max="12" value="${o.borderWidth}" style="width:90px" /><span class="hint" id="woded-bw-val">${o.borderWidth}px</span></div></label>`;
}
function wodBindPlain(o, api) {
  $('#woded-visible')?.addEventListener('change', () => { o.visible = $('#woded-visible').checked; api.renderOnly(); });
  eeBindNum(api, '#woded-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#woded-op-val', (el) => `${el.value}%`);
  eeBindNum(api, '#woded-rot', (el) => { o.rotate = Math.max(-15, Math.min(15, Number(el.value) || 0)); }, '#woded-rot-val', (el) => `${el.value}°`);
  eeBindNum(api, '#woded-radius', (el) => { o.radius = Math.max(0, Math.min(120, Number(el.value) || 0)); });
  eeBindNum(api, '#woded-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#woded-bw-val', (el) => `${el.value}px`);
  $('#woded-bcolor2')?.addEventListener('input', () => { o.borderColor = $('#woded-bcolor2').value; api.renderOnly(); });
  $('#woded-bcolor2')?.addEventListener('change', () => api.rerender());
}
// для текстовых: каркас + блок шрифта (+поле «надпись» у caption)
function wodPropsText(o, withTextField) {
  return `
    <label class="hint"><input type="checkbox" id="woded-visible" ${o.visible === false ? '' : 'checked'} /> видимый на стриме</label>
    <label>прозрачность<div class="am-sound-row"><input type="range" id="woded-op" min="0" max="100" value="${o.opacity}" /><span class="hint" id="woded-op-val">${o.opacity}%</span></div></label>
    <label>поворот<div class="am-sound-row"><input type="range" id="woded-rot" min="-15" max="15" value="${o.rotate}" /><span class="hint" id="woded-rot-val">${o.rotate}°</span></div></label>
    <label>текст<div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="woded-color" value="${esc(o.color || '#ffffff')}" /><span class="hint">шрифт</span><input type="number" id="woded-fs" min="10" max="60" value="${o.fontSize}" style="width:56px" /></div></label>
    <label>семейство шрифта<div class="am-sound-row"><select id="woded-font" style="max-width:260px">${fontOptions(o.fontFamily)}</select></div></label>
    ${withTextField ? `<label>надпись <input type="text" id="woded-text" class="wide" maxlength="60" value="${esc(o.text || 'Слово дня:')}" /></label>` : ''}
    <label>закругление<div class="am-sound-row"><input type="number" id="woded-radius" min="0" max="120" value="${o.radius}" style="width:56px" /></div></label>
    <label>грань (обводка)<div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="woded-bcolor2" value="${esc(o.borderColor || '#8b5cf6')}" /><span class="hint">толщ</span><input type="range" id="woded-bw" min="0" max="12" value="${o.borderWidth}" style="width:90px" /><span class="hint" id="woded-bw-val">${o.borderWidth}px</span></div></label>`;
}
function wodBindText(o, api, withTextField) {
  wodBindPlain(o, api);
  eeBindNum(api, '#woded-fs', (el) => { o.fontSize = Math.max(10, Number(el.value) || 22); });
  $('#woded-font')?.addEventListener('change', () => { o.fontFamily = $('#woded-font').value; api.rerender(); });
  $('#woded-color')?.addEventListener('input', () => { o.color = $('#woded-color').value; api.renderOnly(); });
  if (withTextField) {
    // «надпись»: на каждый символ — только превью + текст чипа (фокус/каретка живы);
    // полный ре-рендер Props — на 'change' (покой/блур) — как у dt
    $('#woded-text')?.addEventListener('input', () => {
      api.pushThrottled();
      o.text = $('#woded-text').value;
      api.renderOnly();
      api.refreshChipText();
    });
    $('#woded-text')?.addEventListener('change', () => api.rerender());
  }
}
// низ пропсов backdrop/image: цвет подложки + картинка
function wodLooksBottom(o, withColor) {
  return `
    ${withColor ? `<label>цвет <input type="color" id="woded-bcolor" value="${esc(o.color || '#0c0a19')}" /></label>` : ''}
    <label>картинка <select id="woded-img"></select></label>
    <div class="am-sound-row"><input type="file" id="woded-img-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" style="max-width:220px" /><button class="act ghost" id="woded-img-up">⬆</button></div>`;
}
function wodBindLooks(o, api, withColor) {
  if (withColor) {
    $('#woded-bcolor')?.addEventListener('input', () => { o.color = $('#woded-bcolor').value; api.renderOnly(); });
    $('#woded-bcolor')?.addEventListener('change', () => api.rerender());
  }
  const imgSel = $('#woded-img');
  if (!imgSel) return;
  api('/api/media').then(({ files }) => {
    const images = files.filter((f) => ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'].includes(fileExt(f)));
    imgSel.innerHTML = ['<option value="">— не задано —</option>',
      ...images.map((f) => `<option value="${esc(f)}" ${o.image === f ? 'selected' : ''}>${esc(f)}</option>`)].join('');
  }).catch(() => {});
  imgSel.addEventListener('change', () => { api.push(); o.image = imgSel.value; api.rerender(); });
  $('#woded-img-up')?.addEventListener('click', async () => {
    const file = $('#woded-img-file')?.files?.[0];
    if (!file) { toast('Сначала выбери картинку', true); return; }
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || `HTTP ${r.status}`, true); return; }
    api.push();
    o.image = file.name;
    toast('Картинка загружена ✅');
    api.rerender();
  });
}

// драг/рамка/магнит/история/копипаст/чипсы/слои/хоткеи — движковая часть; zone
// задаёт сдвиг координат (ox/oy), клампы драга/ресайза и ось магнита

// пропсы wod: фокус-гарды и точечное обновление чипов — в типовых bind (wodBind*)
// ---------- тулбар/сохранение виджета ----------
$('#wod-widget-add').addEventListener('click', () => $('#wod-image-file').click());


// хоткеи редакторов оверлей-вкладки теперь полностью движковые: dt, wh и wod
// обслуживают свои hotkeyGate (сравнение по e.code — физическая клавиша не
// зависит от раскладки; приоритеты прежние: dt > wh > wod — кто открыт ниже
// по приоритету, молчит). Общего keydown-роутера больше нет
const dtHotkeySectionOpen = (id) => Boolean(document.getElementById(id)?.closest('details')?.open);

// ---------- ctrl+v: одно нажатие = одно действие ----------
// внутренняя вставка буфера — отложенная: если следом придет paste-событие с
// картинкой из системного буфера, оно отменит таймер и вставит картинку;
// если нет (там текст или пусто) — сработает обычная вставка редактора
let editorInternalPasteTimer = 0;
function deferEditorInternalPaste(fn) {
  clearTimeout(editorInternalPasteTimer);
  editorInternalPasteTimer = setTimeout(() => { editorInternalPasteTimer = 0; fn(); }, 25);
}
function cancelEditorInternalPaste() {
  clearTimeout(editorInternalPasteTimer);
  editorInternalPasteTimer = 0;
}

// фокус-гарды полей пропсов движковых редакторов (паттерн daBindNum донат-алертов):
// input — только превью (Props не пересобирается, фокус/каретка живы),
// change — полный rerender. Используют aso/plp/wod/dt
function eeBindNum(api, id, fn, valId, fmt) {
  const elr = $(id);
  if (!elr) return;
  elr.addEventListener('input', () => {
    api.pushThrottled();
    fn(elr);
    const v = $(valId);
    if (v) v.textContent = fmt ? fmt(elr) : elr.value;
    api.renderOnly();
  });
  elr.addEventListener('change', () => api.rerender());
}

// вставка картинки из системного буфера (скриншот/копипаст файла) на видимый
// редактор: тот же роутинг, что и у ctrl+z/y/c/x/v. В input/textarea — не лезем
// (нативная вставка текста работает как раньше)
document.addEventListener('paste', async (e) => {
  if (e.target.closest('input, textarea, select')) return;
  const file = [...(e.clipboardData?.files ?? [])].find((f) => /^image\//i.test(f.type));
  if (!file) return; // текст/прочее из буфера — не наша забота
  const secOpen = dtHotkeySectionOpen; // тот же критерий видимости, что у хоткеев
  let insert = null;
  if ($('#tab-overlay')?.classList.contains('active')) {
    if (secOpen('dt-stage')) insert = dtInsertClipboardImage;
    else if (secOpen('wh-stage')) insert = whInsertClipboardImage;
    else if (secOpen('wod-stage')) insert = wodInsertClipboardImage;
  } else if ($('#tab-songs')?.classList.contains('active')) insert = plpInsertClipboardImage;
  else if ($('#tab-autoso')?.classList.contains('active') && secOpen('aso-stage')) insert = asoInsertClipboardImage;
  else if (goalsVisible()) insert = gdInsertClipboardImage; // 🎯 редактор дизайна сбора (События → Сборы)
  else if ($('#tab-events')?.classList.contains('active') && daEditorOpen()) insert = daInsertClipboardImage;
  if (!insert) return;
  e.preventDefault();
  cancelEditorInternalPaste(); // системная картинка важнее внутреннего буфера
  const raw = file.name || '';
  const dotExt = raw.includes('.') ? fileExt(raw) : '';
  const ext = (dotExt || String(file.type.split('/')[1] || 'png').replace('svg+xml', 'svg')).toLowerCase();
  const name = `paste-${Date.now()}.${ext || 'png'}`;
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    insert(name);
    toast('Картинка из буфера вставлена 🖼 (не забудь сохранить)');
  } catch (err) { toast(err.message, true); }
});

// вставка картинки-объекта из системного буфера в сцену dt (мелкая сцена 480×170 виджета)
function dtInsertClipboardImage(name) {
  dtEngine.push();
  const zMax = Math.max(0, ...dtEd.objects.map((o) => o.z));
  dtEd.objects.push({ id: `image-${Date.now()}`, type: 'image', x: 70, y: -25, w: 340, h: 220, opacity: 100, z: zMax + 1, image: name, radius: 0, rotate: 0 });
  dtEngine.rerender();
  dtEngine.select(dtEd.objects.length - 1);
}
// то же для wod (сцена 440×180)
function wodInsertClipboardImage(name) {
  wodEngine.push();
  const zMax = Math.max(0, ...wodEd.objects.map((o) => o.z));
  wodEd.objects.push({ id: `image-${Date.now()}`, type: 'image', x: 50, y: -20, w: 340, h: 220, opacity: 100, z: zMax + 1, image: name, radius: 0, rotate: 0 });
  wodEngine.rerender();
  wodEngine.select(wodEd.objects.length - 1);
}

$('#wod-image-file').addEventListener('change', async () => {
  const file = $('#wod-image-file')?.files?.[0];
  if (!file) return;
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    const zMax = Math.max(0, ...wodEd.objects.map((o) => o.z));
    wodEngine.push();
    // «+картинка» встаёт в центр виджет-зоны
    wodEd.objects.push({ id: `image-${Date.now()}`, type: 'image', x: Math.round((WOD_W - 340) / 2), y: Math.round((WOD_H - 220) / 2), w: 340, h: 220, opacity: 100, z: zMax + 1, image: file.name, radius: 0, rotate: 0 });
    $('#wod-image-file').value = '';
    wodEngine.rerender();
    wodEngine.select(wodEd.objects.length - 1);
    toast('Элемент добавлен 🖼');
  } catch (e) { toast(e.message, true); }
});
$('#wod-widget-reset').addEventListener('click', () => {
  wodEngine.push();
  wodEd.objects.length = 0; // массив не меняем на новый — движок держит ссылку
  wodEd.objects.push(...wodDefault());
  wodEngine.rerender();
  wodEngine.select(0);
  toast('Дефолтная раскладка (не забудь сохранить)');
});

// тумблер «виджет включён» применяется сразу (без «Сохранить»)
$('#wod-enabled').addEventListener('change', async () => {
  try {
    await putSettings({ wordOfDay: { enabled: $('#wod-enabled').checked } });
    toast($('#wod-enabled').checked ? 'Слово дня включено 🔤' : 'Слово дня выключено');
  } catch (e) { toast(e.message, true); }
});

$('#wod-save').addEventListener('click', async () => {
  try {
    await putSettings({ wordOfDay: { enabled: $('#wod-enabled').checked, corner: $('#wod-corner').value, objects: wodEd.objects, ignoredUsers: $('#wod-ignored-users').value.trim(), ignoredWords: $('#wod-ignored-words').value.trim(), ignoreLatin: $('#wod-ignore-latin').checked, ignoreCyrillic: $('#wod-ignore-cyrillic').checked, announce: $('#wod-announce').checked, announceAfterWords: Number($('#wod-announce-after').value) || 0, announceMinCount: Number($('#wod-announce-min').value) || 0, announceText: $('#wod-announce-text').value.trim() } });
    editorDirtyOff('wod'); // черновик стал сохранением (№16)
    toast('«Слово дня» сохранено ✅');
    loadWordOfDayCurrent();
  } catch (e) { toast(e.message, true); }
});

async function loadWordOfDayCurrent() {
  try {
    const { wod } = await api('/api/wordofday');
    wodCurrent = { word: wod.word || '', count: Number(wod.count) || 0 };
    $('#wod-current').textContent = wod.word || '— пока пусто —';
    $('#wod-count').textContent = wod.word ? `· написали ${wod.count} раз` : '';
    wodEngine.renderOnly(); // слово в превью подставляется само — только сцена
  } catch {}
}

async function loadWordOfDay() {
  const st = await api('/api/settings');
  const n = wodNorm(st.wordOfDay);
  wodEd.objects.length = 0; // массив не меняем на новый — движок держит ссылку
  wodEd.objects.push(...n.objects);
  wodEd.enabled = n.enabled;
  wodEd.corner = n.corner;
  $('#wod-enabled').checked = wodEd.enabled;
  $('#wod-corner').value = wodEd.corner;
  $('#wod-ignored-users').value = n.ignoredUsers;
  $('#wod-ignored-words').value = n.ignoredWords;
  $('#wod-ignore-latin').checked = st.wordOfDay?.ignoreLatin === true;
  $('#wod-ignore-cyrillic').checked = st.wordOfDay?.ignoreCyrillic === true;
  $('#wod-announce').checked = st.wordOfDay?.announce === true;
  $('#wod-announce-after').value = st.wordOfDay?.announceAfterWords ?? 10;
  $('#wod-announce-min').value = st.wordOfDay?.announceMinCount ?? 5;
  $('#wod-announce-text').value = st.wordOfDay?.announceText ?? 'Новое слово дня: {word} 🏆';
  await loadWordOfDayCurrent();
  // wodK() = 1 и размеры зоны фиксированы: скрытая секция не искажает превью —
  // рендерим сразу (как делал самописный редактор)
  wodEngine.rerender();
  if (wodEd.objects.length) wodEngine.select(0);
}
loadWordOfDay().catch(() => {});

$('#wod-refresh').addEventListener('click', () => loadWordOfDayCurrent().catch(() => {}));

$('#wod-reset').addEventListener('click', async () => {
  if (!confirm('Обнулить статистику слов? «Слово дня» выберется заново из новых сообщений.')) return;
  try {
    await api('/api/actions/wordofdayreset', { method: 'POST', body: '{}' });
    toast('Статистика обнулена');
    loadWordOfDayCurrent();
  } catch (e) { toast(e.message, true); }
});

// ---------------- ⏱ «Таймер донатона»: редактор раскладки ----------------
// виджет по центру сверху: сцена = сам виджет 480×170 (координаты локальные),
// внутри карты-редактора — виджет-зона со смещением (ox,oy): движку отдаём
// zone-конфиг, он сам сдвигает координаты, клампит по зоне и рисует ориентир.
// Рамка/магниты/история/копипаст/слои/хоткеи — editor-engine.js; dt подключает
// только свои типы: label / clock / footer / backdrop / image

const DT_W = 480;
const DT_H = 170;
const DT_OX = 110; // зона виджета в сцене редактора
const DT_OY = 45;

let dtEd = { objects: [], enabled: false }; // objects — живой массив: движок держит ссылку
const DT_TYPE_RU = { label: '🏷 надпись', clock: '⏱ часы', footer: '📝 нижняя строка', backdrop: '🟪 подложка', image: '🖼 картинка' };

function dtDefault() {
  // карточка по центру сверху: подложка на весь виджет + надпись/часы/строка
  return [
    { id: 'backdrop-0', type: 'backdrop', x: 0, y: 0, w: DT_W, h: DT_H, opacity: 80, z: 1, color: '#0c0a19', radius: 18, rotate: 0, image: '', borderColor: '', borderWidth: 0 },
    { id: 'label-0', type: 'label', x: 20, y: 14, w: 440, h: 26, opacity: 85, z: 3, color: '#ffffff', text: 'стрим закончится через', fontSize: 16, radius: 0, rotate: 0, borderColor: '', borderWidth: 0 },
    { id: 'clock-0', type: 'clock', x: 20, y: 42, w: 440, h: 76, opacity: 100, z: 4, color: '#ff5a4d', fontSize: 60, radius: 0, rotate: 0, borderColor: '', borderWidth: 0 },
    { id: 'footer-0', type: 'footer', x: 20, y: 128, w: 440, h: 24, opacity: 80, z: 3, color: '#ffffff', text: 'продлить стрим: 1800₽ за час', fontSize: 14, radius: 0, rotate: 0, borderColor: '', borderWidth: 0 },
  ];
}

function dtNorm(raw) {
  const c = raw ?? {};
  const defaults = dtDefault();
  const objects = (Array.isArray(c.objects) && c.objects.length
    ? c.objects.filter((o) => o && ['label', 'clock', 'footer', 'backdrop', 'image'].includes(o.type))
    : dtDefault())
    .map((o, i) => ({
      // миграция: у дефолтных label-0/footer-0 текст однажды стёрся в сохранёнке —
      // пустой текст восстанавливаем из dtDefault() (один источник правды, как у «↺ Дефолт»)
      id: o.id || `${o.type}-${i}`,
      type: o.type,
      x: Number(o.x) || 0, y: Number(o.y) || 0,
      w: Math.max(20, Number(o.w) || 300), h: Math.max(20, Number(o.h) || 120),
      opacity: Math.max(0, Math.min(100, Number(o.opacity ?? 100))),
      z: Math.max(0, Math.min(30, Number(o.z ?? 1))),
      image: String(o.image || ''),
      color: String(o.color || ''),
      text: !String(o.text || '') && (o.id === 'label-0' || o.id === 'footer-0')
        ? String(defaults.find((x) => x.id === o.id && x.type === o.type)?.text ?? '')
        : String(o.text || ''),
      radius: Math.max(0, Number(o.radius) || 0),
      rotate: Math.max(-15, Math.min(15, Number(o.rotate) || 0)),
      fontSize: Math.max(10, Number(o.fontSize) || 22),
      fontFamily: String(o.fontFamily || '').slice(0, 80),
      visible: o.visible !== false,
      borderColor: String(o.borderColor || ''),
      borderWidth: Math.max(0, Math.min(12, Number(o.borderWidth) || 0)),
    }));
  return { enabled: Boolean(c.enabled), objects };
}

function dtK() { return 1; } // виджет маленький: превью = реальный размер

// живое превью dt: скрытые объекты — четверть прозрачности + пунктир (как в самописном)
function dtObjAura(o, div, api) {
  div.style.opacity = String(o.visible === false ? (o.opacity / 100) * 0.25 : o.opacity / 100);
  div.style.borderRadius = `${o.radius * api.k()}px`;
  div.style.transform = o.rotate ? `rotate(${o.rotate}deg)` : '';
  div.style.outline = o.visible === false ? '2px dashed #f59e0b' : '';
  div.title = o.visible === false ? 'скрыт (не виден на стриме)' : '';
}
// текстовый мок (надпись/часы/нижняя строка): стиль общий, содержимое — по типу
function dtTextMock(o, div, api, text, centered) {
  div.style.color = o.color || '#ffffff';
  div.style.fontSize = `${o.fontSize * api.k()}px`;
  if (o.fontFamily) div.style.fontFamily = o.fontFamily;
  div.style.fontWeight = '700';
  div.style.display = 'flex';
  div.style.alignItems = 'center';
  if (centered) div.style.justifyContent = 'center';
  div.style.overflow = 'hidden';
  div.style.whiteSpace = 'pre-wrap';
  div.textContent = text;
}

// ⏱ часы в превью редактора: актуальное время таймера, а не зашитый мок.
// Формат как в оверлее: Ч без padStart, ММ:СС с паддингом (при <1ч — ММ:СС).
function dtClockText(secTotal) {
  const s = Math.max(0, Math.floor(Number(secTotal) || 0));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${m}:${ss}` : `${m}:${ss}`;
}

// что показать в часах превью СЕЙЧАС: живой остаток из /api/state тикает
// локально (минус секунды, прошедшие с последнего poll); state ещё не пришёл,
// или остаток 0 и таймер не бежит → стартовое время (база) — превью всегда
// осмысленное. Чистая функция: (срез, cfg, now) → текст.
function dtPreviewClockText(snap, cfg, nowMs) {
  const base = Math.max(0, Number(cfg?.baseMinutes) || 0) * 60 + Math.max(0, Number(cfg?.baseSeconds) || 0);
  let sec = base;
  if (snap && typeof snap === 'object') {
    const snapSec = Math.max(0, Math.floor(Number(snap.sec) || 0));
    const snapAt = Number(snap.at); // Number.isFinite: at=0 — честная отметка, не «нет данных»
    sec = snap.running !== true
      ? snapSec
      : Math.max(0, Math.floor(snapSec - (nowMs - (Number.isFinite(snapAt) ? snapAt : nowMs)) / 1000));
    if (sec === 0 && snap.running !== true) sec = base; // пауза на нуле → её стартовое время
  }
  return dtClockText(sec);
}

// свежий срез таймера из /api/state (кладёт dtRender раз в poll, 2 сек);
// посекундный тик ниже дочитывает его локально — poll ждать не надо
let dtClockSnap = null; // { sec: secondsLeft, running: bool, at: Date.now() }

// один посекундный тик на секцию: ререндеры сцены его НЕ плодят (дивы ищутся
// по data-метке), правится ТОЛЬКО текстовый узел часов — выделение/рамки живы
setInterval(() => {
  const txt = dtPreviewClockText(dtClockSnap, window.__settings?.donaTimer, Date.now());
  document.querySelectorAll('#dt-stage [data-dt-clock]').forEach((el) => {
    const node = el.firstChild; // часовой текст — первый узел div'а, ручки выделения не трогаем
    if (node && node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue !== txt) node.nodeValue = txt;
    } else if (el.textContent !== txt) el.textContent = txt;
  });
}, 1000);

const dtEngine = EditorEngine.create({
  stage: $('#dt-stage'),
  chips: $('#dt-objects'),
  props: $('#dt-props'),
  objects: dtEd.objects,
  k: dtK,
  zone: { // виджет-зона 480×170 со смещением (110,45): координаты локальны зоне
    ox: DT_OX, oy: DT_OY, w: DT_W, h: DT_H,
    label: 'зона виджета 480×170 — просто ориентир, не объект',
  },
  onChange: () => editorDirtyOn('dt'), // №16: жест движка — черновик «грязный»
  hotkeyGate: () => $('#tab-overlay')?.classList.contains('active')
    && Boolean(document.getElementById('dt-stage')?.closest('details')?.open),
  pasteScheduler: deferEditorInternalPaste, // ctrl+v с картинкой из буфера важнее внутреннего
  chipText: (o) => `${o.visible === false ? '🚫 ' : ''}${DT_TYPE_RU[o.type] ?? o.type}${(o.type === 'label' || o.type === 'footer') && o.text ? ` · ${esc(o.text.slice(0, 14))}` : ''}`,
  propsHint: '<p class="hint">«Часы» тикают сами — тут только стиль.</p>',
  types: {
    // 🏷 надпись над часами (текст настраивается и подтягивается из панели выше)
    label: {
      label: '🏷 надпись',
      render: (o, div, api) => {
        dtObjAura(o, div, api);
        dtTextMock(o, div, api, o.text || 'стрим закончится через');
      },
      props: (o) => dtPropsText(o, true),
      bind: (o, api) => dtBindText(o, api, true),
    },
    // ⏱ часы HH:MM:SS — живой остаток таймера, тикает в превью сам
    clock: {
      label: '⏱ часы',
      render: (o, div, api) => {
        dtObjAura(o, div, api);
        div.dataset.dtClock = '1'; // метка посекундного тика: обновляется только текст
        dtTextMock(o, div, api, dtPreviewClockText(dtClockSnap, window.__settings?.donaTimer, Date.now()), true);
      },
      props: (o) => dtPropsText(o, false) + '<p class="hint">Часы показывают актуальное время таймера и тикают сами — тут только стиль.</p>',
      bind: (o, api) => dtBindText(o, api, false),
    },
    // 📝 нижняя строка
    footer: {
      label: '📝 нижняя строка',
      render: (o, div, api) => {
        dtObjAura(o, div, api);
        dtTextMock(o, div, api, o.text || 'продлить стрим: 1800₽ за час');
      },
      props: (o) => dtPropsText(o, true),
      bind: (o, api) => dtBindText(o, api, true),
    },
    // 🟪 подложка: цвет или картинка-фон
    backdrop: {
      label: '🟪 подложка',
      render: (o, div, api) => {
        dtObjAura(o, div, api);
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
        else div.style.backgroundColor = o.color || '#0c0a19';
      },
      props: (o) => dtPropsPlain(o) + dtLooksBottom(o, true),
      bind: (o, api) => { dtBindPlain(o, api); dtBindLooks(o, api, true); },
    },
    // 🖼 картинка-декор
    image: {
      label: '🖼 картинка',
      render: (o, div, api) => {
        dtObjAura(o, div, api);
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
      },
      props: (o) => dtPropsPlain(o) + dtLooksBottom(o, false),
      bind: (o, api) => { dtBindPlain(o, api); dtBindLooks(o, api, false); },
    },
  },
});

// №16: props-поля dt пишут через api.push/pushThrottled движка — накрываем их
// своей меткой «грязи» (паттерн донат-алертов); кнопки зовут dtEngine.push
// напрямую — им достаётся та же обёртка
{
  const pushRaw = dtEngine.push.bind(dtEngine);
  const pushThrRaw = dtEngine.pushThrottled.bind(dtEngine);
  dtEngine.push = () => { editorDirtyOn('dt'); pushRaw(); };
  dtEngine.pushThrottled = () => { editorDirtyOn('dt'); pushThrRaw(); };
}

// ---------- пропсы dt (общий каркас у всех типов) ----------
function dtPropsPlain(o) {
  return `
    <label class="hint"><input type="checkbox" id="dted-visible" ${o.visible === false ? '' : 'checked'} /> видимый на стриме</label>
    <label>прозрачность<div class="am-sound-row"><input type="range" id="dted-op" min="0" max="100" value="${o.opacity}" /><span class="hint" id="dted-op-val">${o.opacity}%</span></div></label>
    <label>поворот<div class="am-sound-row"><input type="range" id="dted-rot" min="-15" max="15" value="${o.rotate}" /><span class="hint" id="dted-rot-val">${o.rotate}°</span></div></label>
    <label>закругление<div class="am-sound-row"><input type="number" id="dted-radius" min="0" max="120" value="${o.radius}" style="width:56px" /></div></label>
    <label>грань (обводка)<div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="dted-bcolor2" value="${esc(o.borderColor || '#8b5cf6')}" /><span class="hint">толщ</span><input type="range" id="dted-bw" min="0" max="12" value="${o.borderWidth}" style="width:90px" /><span class="hint" id="dted-bw-val">${o.borderWidth}px</span></div></label>`;
}
function dtBindPlain(o, api) {
  $('#dted-visible')?.addEventListener('change', () => { o.visible = $('#dted-visible').checked; api.renderOnly(); });
  eeBindNum(api, '#dted-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#dted-op-val', (el) => `${el.value}%`);
  eeBindNum(api, '#dted-rot', (el) => { o.rotate = Math.max(-15, Math.min(15, Number(el.value) || 0)); }, '#dted-rot-val', (el) => `${el.value}°`);
  eeBindNum(api, '#dted-radius', (el) => { o.radius = Math.max(0, Math.min(120, Number(el.value) || 0)); });
  eeBindNum(api, '#dted-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#dted-bw-val', (el) => `${el.value}px`);
  $('#dted-bcolor2')?.addEventListener('input', () => { o.borderColor = $('#dted-bcolor2').value; api.renderOnly(); });
  $('#dted-bcolor2')?.addEventListener('change', () => api.rerender());
}
// для текстовых (label/clock/footer): тот же каркас, но с блоком шрифта и полем «надпись»
// (порядок полей — как в самописном: видимость/прозрачность/поворот, шрифт, надпись, углы, грань)
function dtPropsText(o, withTextField) {
  return `
    <label class="hint"><input type="checkbox" id="dted-visible" ${o.visible === false ? '' : 'checked'} /> видимый на стриме</label>
    <label>прозрачность<div class="am-sound-row"><input type="range" id="dted-op" min="0" max="100" value="${o.opacity}" /><span class="hint" id="dted-op-val">${o.opacity}%</span></div></label>
    <label>поворот<div class="am-sound-row"><input type="range" id="dted-rot" min="-15" max="15" value="${o.rotate}" /><span class="hint" id="dted-rot-val">${o.rotate}°</span></div></label>
    <label>текст<div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="dted-color" value="${esc(o.color || '#ffffff')}" /><span class="hint">шрифт</span><input type="number" id="dted-fs" min="10" max="120" value="${o.fontSize}" style="width:56px" /></div></label>
    <label>семейство шрифта<div class="am-sound-row"><select id="dted-font" style="max-width:260px">${fontOptions(o.fontFamily)}</select></div></label>
    ${withTextField ? `<label>надпись <input type="text" id="dted-text" class="wide" maxlength="60" value="${esc(o.text || '')}" /></label>` : ''}
    <label>закругление<div class="am-sound-row"><input type="number" id="dted-radius" min="0" max="120" value="${o.radius}" style="width:56px" /></div></label>
    <label>грань (обводка)<div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="dted-bcolor2" value="${esc(o.borderColor || '#8b5cf6')}" /><span class="hint">толщ</span><input type="range" id="dted-bw" min="0" max="12" value="${o.borderWidth}" style="width:90px" /><span class="hint" id="dted-bw-val">${o.borderWidth}px</span></div></label>`;
}
function dtBindText(o, api, withTextField) {
  dtBindPlain(o, api);
  eeBindNum(api, '#dted-fs', (el) => { o.fontSize = Math.max(10, Number(el.value) || 22); });
  $('#dted-font')?.addEventListener('change', () => { o.fontFamily = $('#dted-font').value; api.rerender(); });
  $('#dted-color')?.addEventListener('input', () => { o.color = $('#dted-color').value; api.renderOnly(); });
  if (withTextField) {
    // «надпись»: на каждый символ — только превью + текст чипа (фокус/каретка живы);
    // полный ре-рендер Props — на 'change' (покой/блур)
    $('#dted-text')?.addEventListener('input', () => {
      api.pushThrottled();
      o.text = $('#dted-text').value;
      api.renderOnly();
      api.refreshChipText();
    });
    $('#dted-text')?.addEventListener('change', () => api.rerender());
  }
}
// низ пропсов backdrop/image: цвет подложки + картинка
function dtLooksBottom(o, withColor) {
  return `
    ${withColor ? `<label>цвет <input type="color" id="dted-bcolor" value="${esc(o.color || '#0c0a19')}" style="width:46px" /></label>` : ''}
    <label>картинка <select id="dted-img"></select></label>
    <div class="am-sound-row"><input type="file" id="dted-img-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" style="max-width:220px" /><button class="act ghost" id="dted-img-up">⬆</button></div>`;
}
function dtBindLooks(o, api, withColor) {
  if (withColor) {
    $('#dted-bcolor')?.addEventListener('input', () => { o.color = $('#dted-bcolor').value; api.renderOnly(); });
    $('#dted-bcolor')?.addEventListener('change', () => api.rerender());
  }
  const imgSel = $('#dted-img');
  if (!imgSel) return;
  api('/api/media').then(({ files }) => {
    const images = files.filter((f) => ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'].includes(fileExt(f)));
    imgSel.innerHTML = ['<option value="">— не задано —</option>',
      ...images.map((f) => `<option value="${esc(f)}" ${o.image === f ? 'selected' : ''}>${esc(f)}</option>`)].join('');
  }).catch(() => {});
  imgSel.addEventListener('change', () => { api.push(); o.image = imgSel.value; api.rerender(); });
  $('#dted-img-up')?.addEventListener('click', async () => {
    const file = $('#dted-img-file')?.files?.[0];
    if (!file) { toast('Сначала выбери картинку', true); return; }
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || `HTTP ${r.status}`, true); return; }
    api.push();
    o.image = file.name;
    toast('Картинка загружена ✅');
    api.rerender();
  });
}

// драг/рамка/магнит/история/копипаст/чипсы/слои/хоткеи — движковая часть; zone
// задаёт и сдвиг координат (ox/oy), и клампы драга/ресайза, и ось магнита

// пропсы dt: фокус-гарды и точечное обновление чипов — в типовых bind (dtBind*)

// ---------- тулбар виджета ----------
$('#dt-widget-add').addEventListener('click', () => $('#dt-image-file').click());
$('#dt-image-file').addEventListener('change', async () => {
  const file = $('#dt-image-file')?.files?.[0];
  if (!file) return;
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    const zMax = Math.max(0, ...dtEd.objects.map((o) => o.z));
    dtEngine.push();
    // «+картинка» встаёт в центр виджет-зоны
    dtEd.objects.push({ id: `image-${Date.now()}`, type: 'image', x: Math.round((DT_W - 340) / 2), y: Math.round((DT_H - 220) / 2), w: 340, h: 220, opacity: 100, z: zMax + 1, image: file.name, radius: 0, rotate: 0 });
    $('#dt-image-file').value = '';
    dtEngine.rerender();
    dtEngine.select(dtEd.objects.length - 1);
    toast('Элемент добавлен 🖼');
  } catch (e) { toast(e.message, true); }
});
$('#dt-widget-reset').addEventListener('click', () => {
  dtEngine.push();
  dtEd.objects.length = 0; // массив не меняем на новый — движок держит ссылку
  dtEd.objects.push(...dtDefault());
  dtEngine.rerender();
  dtEngine.select(0);
  toast('Дефолтная раскладка (не забудь сохранить)');
});

$('#dt-save-layout').addEventListener('click', async () => {
  try {
    await putSettings({ donaTimer: { enabled: $('#dt-enabled').checked, objects: dtEd.objects } });
    editorDirtyOff('dt'); // черновик стал сохранением (№16)
    toast('Раскладка таймера сохранена ✅');
  } catch (e) { toast(e.message, true); }
});

async function loadDonaTimerLayout() {
  const st = await api('/api/settings');
  const n = dtNorm(st.donaTimer ?? {});
  dtEd.objects.length = 0; // массив не меняем на новый — движок держит ссылку
  dtEd.objects.push(...n.objects);
  dtEd.enabled = n.enabled;
  $('#dt-enabled').checked = dtEd.enabled;
  // dtK() = 1 и размеры зоны фиксированы: скрытая секция не искажает превью,
  // рендерим сразу (как делал самописный редактор; select при пустой сцене — noop)
  dtEngine.rerender();
  if (dtEd.objects.length) dtEngine.select(0);
}
loadDonaTimerLayout().catch(() => {});

// ---------------- 🎰 Рулетка (за баллы канала) ----------------

let whItems = [];
let whOverlay = { x: 760, y: 340, size: 400 };
// state рулетки: объекты редактора (движок держит ссылку на массив)
let whEd = []; // wheel + text + картинки-декор

function whK() { const s = $('#wh-stage'); return s ? s.clientWidth / 1920 : 0.25; }

async function loadWheel() {
  const st = await api('/api/settings');
  const w = st.wheel ?? {};
  whOverlay = w.overlay ?? { size: 400 }; // без x/y = колесо по центру сцены в редакторе
  $('#wh-enabled').checked = w.enabled !== false;
  $('#wh-mode').value = w.mode ?? 'reward';
  $('#wh-reward').value = w.rewardName ?? 'колесо';
  $('#wh-cooldown').value = Math.round((w.cooldown ?? 60) / 60);
  $('#wh-chat-on').checked = w.chat?.enabled !== false;
  $('#wh-chat-from').value = w.chat?.from === 'streamer' ? 'streamer' : 'bot';
  $('#wh-chat-template').value = w.chat?.template ?? '';
  $('#wh-chat-after').checked = Boolean(w.chat?.afterSpin);
  whItems = Array.isArray(w.items) ? w.items.map((x) => ({ ...x })) : [];
  $('#wh-duration').value = whOverlay.duration ?? 8;
  $('#wh-template').value = whOverlay.winnerTemplate ?? '🏆 {user} → {label}';
  renderWheelItems();
  renderWheelSoundSelect(whOverlay.spinSound ?? '');
  whEdLoad(whOverlay);
}

function whTotal() {
  return whItems.reduce((s, x) => s + Math.max(1, Number(x.weight) || 1), 0);
}

function whPct(weight, total) {
  const t = total ?? whTotal();
  return t > 0 ? (Math.max(1, Number(weight) || 1) / t) * 100 : 0;
}

/** Обновить поле «шанс, %» в каждой строке (кроме поля, в котором сейчас печатаем). */
function whRefreshPcts(except) {
  document.querySelectorAll('#wh-body tr[data-i]').forEach((row) => {
    const it = whItems[Number(row.dataset.i)];
    const el = row.querySelector('.wh-pct');
    if (!it || !el || el === except) return;
    el.value = whPct(it.weight).toFixed(2);
  });
}

function renderWheelItems() {
  const palette = ['#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ec4899', '#14b8a6', '#a855f7'];
  const total = whTotal();
  $('#wh-body').innerHTML = whItems.map((it, i) => {
    const w = Math.max(1, Number(it.weight) || 1);
    const pct = total > 0 ? (w / total) * 100 : 0;
    return `
    <tr data-i="${i}">
      <td class="cellresp"><input class="wh-label" value="${esc(it.label || '')}" maxlength="60" /></td>
      <td class="cellcd wh-w-cell">
        <input class="wh-weight" type="number" min="1" step="1" value="${w}" style="width:62px" title="вес: печатай число, крути колёсиком мыши (Shift = ×10) или стрелками ↑↓" />
        <input class="wh-pct" type="number" min="0" max="100" step="0.01" value="${pct.toFixed(2)}" style="width:62px" title="шанс выпадения, %: печатай вручную — вес пересчитается сам" />%
      </td>
      <td class="cellcd"><input class="wh-color" type="color" value="${esc(it.color || palette[i % palette.length])}" /></td>
      <td><button class="act ghost wh-del" title="удалить">🗑</button></td>
    </tr>`;
  }).join('') || '<tr><td colspan="4" class="hint">Вариантов нет — добавь первый</td></tr>';
  try { whEngine.rerender(); } catch {}
}

async function renderWheelSoundSelect(selected) {
  try {
    const { files } = await api('/api/media');
    const sounds = files.filter((f) => ['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(fileExt(f)));
    $('#wh-sound').innerHTML = ['<option value="">— без тика —</option>',
      ...sounds.map((f) => `<option value="${esc(f)}" ${f === selected ? 'selected' : ''}>${esc(f)}</option>`)].join('');
  } catch {}
}

// ---------- редактор раскладки рулетки: типы + EditorEngine ----------
// движок (рамка/магниты/история/копипаст/слои) — editor-engine.js, тот же,
// что у редактора виджета музыки; рулетка подключает только СВОИ типы объектов

/** Сектора превью колеса — conic-gradient по весам вариантов (как на оверлее). */
function whMockGradient() {
  const palette = ['#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ec4899', '#14b8a6', '#a855f7'];
  const items = whItems.filter((x) => x.label);
  if (!items.length) return '';
  const total = items.reduce((s, x) => s + Math.max(1, Number(x.weight) || 1), 0);
  let acc = 0;
  const stops = items.map((x, i) => {
    const from = (acc / total) * 360;
    acc += Math.max(1, Number(x.weight) || 1);
    const to = (acc / total) * 360;
    const col = x.color || palette[i % palette.length];
    return `${col} ${from.toFixed(2)}deg ${to.toFixed(2)}deg`;
  });
  return `conic-gradient(${stops.join(', ')})`;
}

function whEdNorm(o = {}) {
  const size = Math.max(100, Math.min(800, Math.round(Number(o.size) || 400)));
  // пустые настройки = дефолт по центру сцены (960×540), а не в углу
  const cx = o.x == null ? 960 : Math.max(0, Math.min(1920, Math.round(Number(o.x) || 960)));
  const cy = o.y == null ? 540 : Math.max(0, Math.min(1080, Math.round(Number(o.y) || 540)));
  const tdx = o.textDX == null ? 0 : (Number(o.textDX) || 0);
  const tdy = o.textDY == null
    ? (size / 2 + 8 + Math.max(16, size * 0.065) * 0.6)
    : (Number(o.textDY) || 0);
  const tfs = Math.max(0, Math.round(Number(o.textFontSize) || 0));
  const bw = Math.max(60, Math.round(Number(o.textW) || size * 1.1));
  const thEst = (tfs || Math.max(16, Math.round(size * 0.065))) * 1.3;
  const objects = [
    { id: 'wheel-0', type: 'wheel', x: cx - size / 2, y: cy - size / 2, w: size, h: size, opacity: 100, z: 5,
      arrowAngle: Math.max(0, Math.min(359, Math.round(Number(o.arrowAngle) || 0))),
      arrowRotate: Math.max(-180, Math.min(180, Math.round(Number(o.arrowRotate) || 0))) },
    { id: 'text-0', type: 'text', x: cx + tdx - bw / 2, y: cy + tdy - thEst / 2, w: bw, h: Math.round(thEst), fontSize: tfs, opacity: Math.max(0, Math.min(100, Number(o.textOpacity ?? 100))), z: 6, color: String(o.textColor || '#ffffff').slice(0, 20) },
  ];
  for (const im of (Array.isArray(o.images) ? o.images : [])) {
    if (!im || im.type !== 'image') continue;
    const num = (v, mn, mx, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(mn, Math.min(mx, Math.round(n))) : d; };
    objects.push({
      id: String(im.id || `image-${objects.length}`).slice(0, 40), type: 'image',
      x: num(im.x, -500, 2500, 660), y: num(im.y, -500, 2500, 120),
      w: num(im.w, 20, 2500, 400), h: num(im.h, 20, 2500, 267),
      opacity: num(im.opacity, 0, 100, 100), z: num(im.z, 0, 30, 7),
      image: String(im.image || '').slice(0, 120), radius: num(im.radius, 0, 120, 0),
      borderColor: String(im.borderColor || '').slice(0, 20), borderWidth: num(im.borderWidth, 0, 12, 0),
    });
  }
  return objects;
}

/** Объекты редактора → настройки оверлея (whOverlay — источник правды для сохранения).
 * markDirty=false — вызов из НЕ-жестов: тумблер «вкл» и сама кнопка «Сохранить»
 * не должны поднимать метку «грязи» (№16). Все остальные вызовы (двигания,
 * правки свойств, undo/redo — идут через этот же whSync) — поднимают. */
function whSync(markDirty = true) {
  if (markDirty) editorDirtyOn('wh');
  const wheel = whEd.find((x) => x.type === 'wheel');
  const text = whEd.find((x) => x.type === 'text');
  const images = whEd.filter((x) => x.type === 'image');
  if (wheel) {
    whOverlay.x = Math.round(wheel.x + wheel.w / 2);
    whOverlay.y = Math.round(wheel.y + wheel.h / 2);
    whOverlay.size = Math.round(wheel.w);
    whOverlay.arrowAngle = Math.round(wheel.arrowAngle);
    whOverlay.arrowRotate = Math.round(wheel.arrowRotate);
  }
  if (text && wheel) {
    whOverlay.textDX = Math.round(text.x + text.w / 2 - (wheel.x + wheel.w / 2));
    whOverlay.textDY = Math.round(text.y + text.h / 2 - (wheel.y + wheel.h / 2));
    whOverlay.textW = Math.round(text.w);
    whOverlay.textFontSize = Number(text.fontSize) || 0;
    whOverlay.textFontFamily = String(text.fontFamily || '');
    whOverlay.textColor = text.color || '#ffffff';
    whOverlay.textOpacity = text.opacity ?? 100;
  }
  // слои в редакторе — 1..n (движок сжимает), а оверлей мерит картинки декора
  // относительно колеса: 5 = колесо, 4,3… — под ним, 6,7… — над ним
  const wz = wheel?.z ?? 0;
  const below = images.filter((im) => (im.z ?? 0) < wz).sort((a, b) => (b.z ?? 0) - (a.z ?? 0));
  const above = images.filter((im) => (im.z ?? 0) >= wz).sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  const savedZ = new Map();
  below.forEach((im, j) => savedZ.set(im, Math.max(0, 4 - j)));
  above.forEach((im, j) => savedZ.set(im, Math.min(30, 6 + j)));
  whOverlay.images = images.map((im) => ({ ...im, z: savedZ.get(im) }));
}

function whTextMockText() {
  return (whOverlay.winnerTemplate || '🏆 {user} → {label}')
    .replaceAll('{user}', 'юзер').replaceAll('{label}', 'вариант');
}

const whEngine = EditorEngine.create({
  stage: $('#wh-stage'),
  chips: $('#wh-objects'),
  props: $('#wh-props'),
  objects: whEd,
  k: whK,
  onChange: whSync,
  hotkeyGate: () => {
    const st = $('#wh-stage');
    // хоткеи рулетки живут только на активной вкладке Оверлея и в развёрнутой
    // секции. offsetParent/clientWidth у закрытой секции в Chromium врут
    // (content-visibility держит ненулевые размеры) — честный критерий: details.open
    if (!$('#tab-overlay')?.classList.contains('active')) return false;
    if (!st?.closest('details')?.open) return false;
    // одновременно развёрнут таймер донатона — у него приоритет (его ведёт роутер
    // hotkey в app.js); так одно нажатие ctrl+z = один undo, а не два по разным
    // редакторам
    return !document.getElementById('dt-stage')?.closest('details')?.open;
  },
  pasteScheduler: deferEditorInternalPaste, // ctrl+v с картинкой из буфера важнее внутреннего
  propsHint: '<p class="hint">Стрелку тянуть прямо в превью: за неё — едет по кругу, за ↻ — вращается сама. Слой картинки ≥6 — над колесом, ≤4 — под.</p>',
  onDblclick: (o, e) => {
    if (e.target.closest('.wh-arrow-mock')) {
      o.arrowRotate = 0;
      whSync();
      whEngine.rerender();
      return;
    }
    if (o.type === 'text') {
      const wheel = whEd.find((x) => x.type === 'wheel');
      if (!wheel) return;
      o.x = Math.round(wheel.x + wheel.w / 2 - o.w / 2);
      o.y = Math.round(wheel.y + wheel.h / 2 + 8 + Math.max(16, wheel.w * 0.065) * 0.6 - o.h / 2);
      whSync();
      whEngine.rerender();
      toast('Текст вернулся под колесо');
    }
  },
  types: {
    // ---------- 🎡 колесо с стрелкой ----------
    wheel: {
      label: '🎡 колесо',
      copyable: false, // одно на рулетку
      render: (o, div, api) => {
        div.classList.add('wh-wheel-mock');
        div.style.borderRadius = '50%';
        div.style.background = whMockGradient() || 'linear-gradient(0deg, #8b5cf6, #8b5cf6)';
        const kk = api.k();
        const a = ((Number(o.arrowAngle) || 0) * Math.PI) / 180;
        const rot = ((Number(o.arrowRotate) || 0) * Math.PI) / 180;
        const rPx = (o.w * kk) / 2;
        // стрелка прижата к ободу снаружи, носиком от центра (та же формула, что на оверлее: r + 10)
        const ax = rPx + Math.cos(a + Math.PI) * (rPx + 10);
        const ay = rPx + Math.sin(a + Math.PI) * (rPx + 10);
        const arrow = document.createElement('div');
        arrow.className = 'wh-arrow-mock';
        arrow.style.left = `${Math.round(ax - 14)}px`;
        arrow.style.top = `${Math.round(ay - 11)}px`;
        arrow.style.transform = `rotate(${a + Math.PI / 2 + rot}rad)`;
        arrow.title = 'тяни — едет по кругу; за ↻ — вращается сама; двойной клик — сброс поворота';
        div.appendChild(arrow);
        const nx = -Math.cos(a), ny = -Math.sin(a);
        const cnx = nx * Math.cos(rot) - ny * Math.sin(rot);
        const cny = nx * Math.sin(rot) + ny * Math.cos(rot);
        const rh = document.createElement('div');
        rh.className = 'wh-rot-handle';
        rh.textContent = '↻';
        rh.title = 'вращение стрелки — тяни по кругу';
        rh.style.left = `${Math.round(ax + cnx * 34)}px`;
        rh.style.top = `${Math.round(ay + cny * 34)}px`;
        // ручка видна всегда; без выделения — чуть приглушена
        if (!api.getSelection().has(whEd.indexOf(o))) rh.style.opacity = '.75';
        div.appendChild(rh);
        // счётчик вариантов в левом верхнем углу колеса
        const cnt = whItems.filter((x) => x.label).length;
        const cntWord = (cnt % 10 === 1 && cnt % 100 !== 11) ? 'вариант'
          : ([2, 3, 4].includes(cnt % 10) && ![12, 13, 14].includes(cnt % 100)) ? 'варианта'
          : 'вариантов';
        const badge = document.createElement('div');
        badge.className = 'wh-count-badge';
        badge.textContent = `${cnt} ${cntWord}`;
        div.appendChild(badge);
      },
      resize: (o, s, dx) => { // круг: сторона растёт в обе стороны, форма не меняется
        o.w = Math.round(Math.max(100, Math.min(800, s.w + dx * 2)));
        o.h = o.w;
      },
      handles: [
        { // стрелка едет по кругу вокруг колеса
          selector: '.wh-arrow-mock',
          drag: (o, api, ev) => {
            if (!ev) return;
            const { sx, sy } = api.scene(ev);
            const cx = o.x + o.w / 2;
            const cy = o.y + o.h / 2;
            const deg = Math.round(((Math.atan2(sy - cy, sx - cx) * 180) / Math.PI + 180 + 360) % 360);
            o.arrowAngle = Math.max(0, Math.min(359, deg));
            api.setHint({ x: cx, y: cy, text: `${o.arrowAngle}°` });
            whSync();
            api.rerender();
          },
        },
        { // ↻: стрелка вращается сама (носик смотрит на курсор)
          selector: '.wh-rot-handle',
          drag: (o, api, ev) => {
            if (!ev) return;
            const { sx, sy } = api.scene(ev);
            const aRad = ((Number(o.arrowAngle) || 0) * Math.PI) / 180;
            const cx = o.x + o.w / 2 + Math.cos(aRad + Math.PI) * (o.w / 2 + 10);
            const cy = o.y + o.h / 2 + Math.sin(aRad + Math.PI) * (o.w / 2 + 10);
            let d = (Math.atan2(sy - cy, sx - cx) - (aRad + Math.PI)) * 180 / Math.PI;
            d = ((Math.round(d) % 360) + 540) % 360 - 180;
            o.arrowRotate = d;
            api.setHint({ x: cx, y: cy, text: `↻ ${d}°` });
            whSync();
            api.rerender();
          },
        },
      ],
      props: (o) => `
        <label>размер, px
          <div class="am-sound-row"><input type="number" id="whp-w" min="100" max="800" value="${o.w}" style="width:70px" /><span class="hint">растягивается и ручкой в превью</span></div>
        </label>
        <label>стрелка: угол по кругу
          <div class="am-sound-row"><input type="number" id="whp-ang" min="0" max="359" value="${o.arrowAngle}" style="width:70px" /><span class="hint">0=лево, 90=верх</span></div>
        </label>
        <label>стрелка: свой поворот
          <div class="am-sound-row"><input type="number" id="whp-rot" min="-180" max="180" value="${o.arrowRotate}" style="width:70px" /><span class="hint">°</span></div>
        </label>`,
      bind: (o, api) => {
        const num = (id, fn, valText) => {
          const elr = $(id);
          if (!elr) return;
          // input → только превью (renderProps пересобирает панель и роняет фокус/драг);
          // полный rerender — на 'change' (покой/блур)
          elr.addEventListener('input', () => { api.pushThrottled(); fn(elr); whSync(); api.renderOnly(); });
          elr.addEventListener('change', () => { whSync(); api.rerender(); });
        };
        num('#whp-w', (el) => { o.w = Math.max(100, Math.min(800, Number(el.value) || 100)); o.h = o.w; });
        num('#whp-ang', (el) => { o.arrowAngle = Math.max(0, Math.min(359, Number(el.value) || 0)); });
        num('#whp-rot', (el) => { o.arrowRotate = Math.max(-180, Math.min(180, Number(el.value) || 0)); });
      },
    },
    // ---------- 📝 текст победителя ----------
    text: {
      label: '📝 текст',
      copyable: false, // один на рулетку
      render: (o, div, api) => {
        div.classList.add('wh-text-mock');
        const wheel = whEd.find((x) => x.type === 'wheel');
        div.style.fontSize = `${Math.round((Number(o.fontSize) || Math.max(16, (wheel ? wheel.w : 400) * 0.065)) * api.k())}px`;
        div.style.color = o.color || '#ffffff';
        if (o.fontFamily) div.style.fontFamily = o.fontFamily;
        div.textContent = whTextMockText();
        div.title = 'тяни куда угодно, уголок — ширина окна; двойной клик — вернуть под колесо';
        // высоту уточняем по содержимому (перенос строк) — для рамки выделения и магнитов
        setTimeout(() => {
          const r = div.getBoundingClientRect();
          if (r.height && api.k() > 0) {
            const h = Math.round(r.height / api.k());
            if (h !== o.h) o.h = h;
          }
        }, 0);
      },
      resize: (o, s, dx) => { // окно шире/уже; высота — по тексту
        o.w = Math.round(Math.max(60, Math.min(2500, s.w + dx)));
      },
      props: (o) => `
        <label>шрифт, px
          <div class="am-sound-row"><input type="number" id="whp-fs" min="0" max="150" value="${Number(o.fontSize) || 0}" style="width:70px" title="0 = автоподбор от размера колеса" /><span class="hint">${Number(o.fontSize) ? '' : 'авто'}</span></div>
        </label>
        <label>семейство шрифта
          <div class="am-sound-row"><select id="whp-font" style="max-width:260px">${fontOptions(o.fontFamily)}</select></div>
        </label>
        <label>окно текста
          <div class="am-sound-row"><span class="hint">растягивается ручкой в превью (длинный текст — переносится строками)</span></div>
        </label>
        <label>цвет
          <div class="am-sound-row"><input type="color" id="whp-color" value="${esc(o.color || '#ffffff')}" /> <input type="range" id="whp-op" min="0" max="100" value="${o.opacity}" /><span class="hint" id="whp-op-val">${o.opacity}%</span></div>
        </label>`,
      bind: (o, api) => {
        const num = (id, fn, valText) => {
          const elr = $(id);
          if (!elr) return;
          // input → только превью (renderProps пересобирает панель и роняет фокус/драг);
          // полный rerender — на 'change' (покой/блур)
          elr.addEventListener('input', () => { api.pushThrottled(); fn(elr); whSync(); api.renderOnly(); });
          elr.addEventListener('change', () => { whSync(); api.rerender(); });
        };
        num('#whp-fs', (el) => { o.fontSize = Math.max(0, Math.min(150, Number(el.value) || 0)); });
        $('#whp-font')?.addEventListener('change', () => { o.fontFamily = $('#whp-font').value; whSync(); api.rerender(); });
        $('#whp-color')?.addEventListener('input', () => { o.color = $('#whp-color').value; whSync(); api.renderOnly(); });
        $('#whp-color')?.addEventListener('change', () => { whSync(); api.rerender(); });
        $('#whp-op')?.addEventListener('input', () => { o.opacity = Number($('#whp-op').value); $('#whp-op-val').textContent = `${o.opacity}%`; whSync(); api.renderOnly(); });
        $('#whp-op')?.addEventListener('change', () => { whSync(); api.rerender(); });
      },
    },
    // ---------- 🖼 картинка-декор ----------
    image: {
      label: '🖼 картинка',
      render: (o, div, api) => {
        div.classList.add('wh-obj-image');
        div.style.borderRadius = `${(o.radius || 0) * api.k()}px`;
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
      },
      props: (o) => `
        <label>прозрачность
          <div class="am-sound-row"><input type="range" id="whp-iop" min="0" max="100" value="${o.opacity}" /><span class="hint" id="whp-iop-val">${o.opacity}%</span></div>
        </label>
        <label>грань (обводка)
          <div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="whp-b2color" value="${esc(o.borderColor || '#8b5cf6')}" /><span class="hint">толщ</span><input type="range" id="whp-bw" min="0" max="12" value="${o.borderWidth ?? 0}" style="width:90px" /><span class="hint" id="whp-bw-val">${o.borderWidth ?? 0}px</span></div>
        </label>
        <label>вид
          <div class="am-sound-row"><span class="hint">углы</span><input type="number" id="whp-radius" min="0" max="120" value="${o.radius || 0}" style="width:56px" /></div>
        </label>
        <label>картинка <select id="whp-img"></select></label>
        <div class="am-sound-row"><input type="file" id="whp-img-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" style="max-width:220px" /><button class="act ghost" id="whp-img-up" title="загрузить и поставить сюда">⬆</button></div>`,
      bind: (o, api) => {
        const num = (id, valId, fn, valText) => {
          const elr = $(id);
          if (!elr) return;
          // input → только превью (renderProps пересобирает панель и роняет фокус/драг);
          // полный rerender — на 'change' (покой/блур)
          elr.addEventListener('input', () => {
            api.pushThrottled();
            fn(elr);
            const v = $(valId);
            if (v) v.textContent = valText ? valText(elr) : elr.value;
            whSync();
            api.renderOnly();
          });
          elr.addEventListener('change', () => { whSync(); api.rerender(); });
        };
        num('#whp-iop', '#whp-iop-val', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); });
        num('#whp-bw', '#whp-bw-val', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, (el) => `${el.value}px`);
        num('#whp-radius', null, (el) => { o.radius = Math.max(0, Math.min(120, Number(el.value) || 0)); });
        $('#whp-b2color')?.addEventListener('input', () => { o.borderColor = $('#whp-b2color').value; whSync(); api.renderOnly(); });
        $('#whp-b2color')?.addEventListener('change', () => { whSync(); api.rerender(); });
        const imgSel = $('#whp-img');
        if (imgSel) {
          api('/api/media').then(({ files }) => {
            const images = files.filter((f) => ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'].includes(fileExt(f)));
            imgSel.innerHTML = ['<option value="">— не задано —</option>',
              ...images.map((f) => `<option value="${esc(f)}" ${o.image === f ? 'selected' : ''}>${esc(f)}</option>`)].join('');
          }).catch(() => {});
          imgSel.addEventListener('change', () => { o.image = imgSel.value; whSync(); api.rerender(); api.renderProps(); });
        }
        $('#whp-img-up')?.addEventListener('click', async () => {
          const file = $('#whp-img-file')?.files?.[0];
          if (!file) { toast('Сначала выбери картинку', true); return; }
          try {
            const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
              method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
            });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
            o.image = file.name;
            whSync();
            toast('Картинка загружена и поставлена ✅');
            api.rerender();
            api.renderProps();
          } catch (e) { toast(e.message, true); }
        });
      },
    },
  },
});

// undo/redo/буфер рулетки — владелец EditorEngine: снимки whEd делает и хранит
// движок (whEngine.push/undo/redo, кап 60, redo-стек сбрасывается новым жестом,
// throttled 600мс на слайдеры). Массив движок мутирует честно, in-place
// (whEd.length = 0; whEd.push(...)), а не реassign-ом — движок держит ссылку на
// whEd. После undo движок сам зовёт onChange → whSync, так что whOverlay
// (источник правды для «Сохранить») остаётся актуальным. Обёртки — чтобы
// остальной код звал undo рулетки по имени, как у dt/wod/plp/aso
function whPush() { whEngine.push(); }
function whPushThrottled() { whEngine.pushThrottled(); }
function whUndo() { if (!whEngine.undo()) toast('Отменять нечего'); }
function whRedo() { if (!whEngine.redo()) toast('Повторять нечего'); }
function whCopy(cut = false) { if (!whEngine.copy(cut)) toast('Сначала выдели копируемый объект'); }
function whPaste() { if (!whEngine.paste()) toast('Буфер пуст', true); }

// вставка картинки из системного буфера: в центр сцены 1920×1080,
// снимок whPush ДО мутации — ctrl+z снимает и вставку
function whInsertClipboardImage(name) {
  whPush();
  const zMax = Math.max(5, ...whEd.map((x) => x.z ?? 1));
  whEd.push({ id: `image-${Date.now()}`, type: 'image', x: 760, y: 407, w: 400, h: 267, opacity: 100, z: zMax + 1, image: name, radius: 0, borderColor: '', borderWidth: 0 });
  whSync();
  whEngine.select(whEd.length - 1);
  whEngine.rerender();
}

/** Загрузка настроек оверлея в редактор (без смены массива — движок держит ссылку).
 *  Если секция ещё скрыта (details закрыт / вкладка не активна) — stage имеет
 *  нулевую ширину и рендер выйдет в левый верхний угол; откладываем до открытия. */
function whEdLoad(o = {}) {
  const fresh = whEdNorm(o);
  whEd.length = 0;
  whEd.push(...fresh);
  const st = $('#wh-stage');
  const visible = st && st.clientWidth > 0 && Boolean(st.offsetParent);
  if (visible) {
    whEngine.rerender();
    whEngine.select(0);
  }
  // невидимо: ничего не рисуем — toggle вкладки/details вызовет whEdLoad заново
}

// ---------- тулбар: своя картинка + SVG-шаблон ----------
$('#wh-widget-add').addEventListener('click', () => $('#wh-image-file').click());
$('#wh-image-file').addEventListener('change', async () => {
  const file = $('#wh-image-file')?.files?.[0];
  if (!file) return;
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    whPush();
    whEd.push({ id: `image-${Date.now()}`, type: 'image', x: 660, y: 120, w: 400, h: 267, opacity: 100, z: Math.max(5, ...whEd.map((x) => x.z ?? 1)) + 1, image: file.name, radius: 0, borderColor: '', borderWidth: 0 });
    $('#wh-image-file').value = '';
    whSync();
    whEngine.select(whEd.length - 1);
    whEngine.rerender();
    toast('Картинка добавлена — двигай её в превью 🖼');
  } catch (e) { toast(e.message, true); }
});

// ⬇ SVG-шаблон: зоны всех объектов с честными размерами
$('#wh-template-btn').addEventListener('click', () => {
  const colors = { wheel: '#8b5cf6', text: '#eab308', image: '#38bdf8' };
  const shapes = whEd.map((o) => o.type === 'wheel'
    ? `<circle cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" r="${o.w / 2}" fill="none" stroke="${colors[o.type]}" stroke-width="4" stroke-dasharray="14 8"/><text x="${o.x + 12}" y="${Math.max(20, o.y - 8)}" fill="${colors[o.type]}" font-size="22" font-family="sans-serif">${o.type} ${o.w}×${o.h} px, слой ${o.z}</text>`
    : `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="none" stroke="${colors[o.type]}" stroke-width="4" stroke-dasharray="14 8" rx="${o.radius || 0}"/><text x="${o.x + 8}" y="${Math.max(20, o.y - 8)}" fill="${colors[o.type]}" font-size="22" font-family="sans-serif">${o.type} ${o.w}×${o.h} px, слой ${o.z}</text>`).join('');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <title>Шаблон оверлея рулетки</title>
  ${shapes}
</svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'roulette-template.svg';
  a.click();
  URL.revokeObjectURL(url);
  toast('Шаблон скачан: зоны всех объектов с их размерами');
});



$('#wh-add').addEventListener('click', () => {
  const label = $('#wh-add-label').value.trim();
  const weight = Math.max(1, Number($('#wh-add-weight').value) || 10);
  if (!label) { toast('Напиши вариант', true); return; }
  if (whItems.length >= 12) { toast('Максимум 12 вариантов', true); return; }
  whItems.push({ label, weight, color: '' });
  $('#wh-add-label').value = '';
  renderWheelItems();
});
$('#wh-add-label').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#wh-add').click(); });

// шаблон победителя печатаем — превью текста под колесом обновляется сразу
$('#wh-template').addEventListener('input', () => {
  whOverlay.winnerTemplate = $('#wh-template').value;
  whEngine.rerender();
});

$('#wh-body').addEventListener('click', (e) => {
  if (!e.target.classList.contains('wh-del')) return;
  const row = e.target.closest('tr[data-i]');
  whItems.splice(Number(row.dataset.i), 1);
  renderWheelItems();
});
$('#wh-body').addEventListener('input', (e) => {
  const row = e.target.closest('tr[data-i]');
  if (!row) return;
  const it = whItems[Number(row.dataset.i)];
  if (e.target.classList.contains('wh-label')) it.label = e.target.value;
  if (e.target.classList.contains('wh-weight')) {
    const n = Math.round(Number(e.target.value));
    it.weight = Number.isFinite(n) && n > 0 ? n : 1;
    whRefreshPcts(e.target); // шансы остальных вязаных строк обновились
  }
  if (e.target.classList.contains('wh-color')) it.color = e.target.value;
});

// вес набран/вышел из поля — прибираем значение в поле (min 1)
$('#wh-body').addEventListener('change', (e) => {
  const row = e.target.closest('tr[data-i]');
  if (!row) return;
  const it = whItems[Number(row.dataset.i)];
  if (!it) return;
  if (e.target.classList.contains('wh-weight')) {
    it.weight = Math.max(1, Math.round(Number(e.target.value)) || 1);
    e.target.value = String(it.weight);
    whRefreshPcts();
  }
  // шанс, % напечатан вручную → пересчёт веса: pct = w/(others+w) → w = pct·others/(100−pct)
  if (e.target.classList.contains('wh-pct')) {
    const pct = Number(e.target.value);
    const others = whTotal() - Math.max(1, Number(it.weight) || 1);
    if (!Number.isFinite(pct) || pct <= 0 || pct >= 100 || !Number.isFinite(others) || others <= 0) {
      whRefreshPcts(); // мимо — откатили поле
      return;
    }
    it.weight = Math.max(1, Math.round((pct / (100 - pct)) * others));
    row.querySelector('.wh-weight').value = String(it.weight);
    whRefreshPcts(e.target);
    const back = whPct(it.weight);
    e.target.value = back.toFixed(2); // фактический шанс после округления веса
  }
});

// колёсико мыши над весом: ±1 (Shift = ±10)
$('#wh-body').addEventListener('wheel', (e) => {
  const el = e.target.closest('.wh-weight');
  const row = el?.closest('tr[data-i]');
  if (!row) return; // крутим мимо поля веса — пусть страница скроллится как обычно
  e.preventDefault();
  const it = whItems[Number(row.dataset.i)];
  const step = (e.shiftKey ? 10 : 1) * (e.deltaY < 0 ? 1 : -1);
  it.weight = Math.max(1, (Math.max(1, Number(it.weight) || 1)) + step);
  el.value = String(it.weight);
  whRefreshPcts();
}, { passive: false });

// тумблер «включено» применяется сразу (без «Сохранить») — F5 не вернёт старое состояние
$('#wh-enabled').addEventListener('change', async () => {
  try {
    whSync(false); // тумблер — не жест черновика (значение сразу уезжает на сервер)
    await putSettings({ wheel: { enabled: $('#wh-enabled').checked } });
    toast($('#wh-enabled').checked ? 'Рулетка включена 🎡' : 'Рулетка выключена');
  } catch (e) { toast(e.message, true); }
});

$('#wh-save').addEventListener('click', async () => {
  try {
    whSync(false); // объекты редактора → в настройки оверлея (это и есть сохранение)
    await putSettings({
      wheel: {
        enabled: $('#wh-enabled').checked,
        mode: $('#wh-mode').value,
        rewardName: $('#wh-reward').value.trim(),
        cooldown: Math.round((Number($('#wh-cooldown').value) || 0) * 60),
        chat: {
          enabled: $('#wh-chat-on').checked,
          from: $('#wh-chat-from').value,
          template: $('#wh-chat-template').value.trim(),
          afterSpin: $('#wh-chat-after').checked,
        },
        items: whItems.filter((x) => x.label && x.weight > 0),
        overlay: {
          ...whOverlay,
          duration: Number($('#wh-duration').value) || 8,
          spinSound: $('#wh-sound').value,
          winnerTemplate: $('#wh-template').value,
        },
      },
    });
    editorDirtyOff('wh'); // черновик стал сохранением (№16)
    toast('Рулетка сохранена ✅');
  } catch (e) { toast(e.message, true); }
});

$('#wh-test').addEventListener('click', async () => {
  try {
    await api('/api/actions/wheeltest', { method: 'POST', body: '{}' });
    toast('Тестовое вращение — смотри оверлей (страница должна быть открыта)');
  } catch (e) { toast(e.message, true); }
});

$('#wh-export').addEventListener('click', async () => {
  const st = await api('/api/settings');
  const w = st.wheel ?? {};
  const items = whItems.filter((x) => x.label && x.weight > 0);
  const palette = ['#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ec4899', '#14b8a6', '#a855f7'];
  const sectors = items.map((it, i) => ({ label: it.label, weight: it.weight, color: it.color || palette[i % palette.length] }));
  const cfg = {
    mode: w.mode ?? 'reward',
    rewardName: w.rewardName ?? 'колесо',
    cooldown: w.cooldown ?? 60,
    items: sectors,
    overlay: { ...whOverlay, duration: Number($('#wh-duration').value) || 8, spinSound: $('#wh-sound').value, winnerTemplate: $('#wh-template').value },
  };
  const html = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="utf-8"/>
<title>Шаблон рулетки — ${esc(w.rewardName || 'колесо')}</title>
<style>
  html,body{margin:0;height:100%;background:transparent;overflow:hidden;font-family:'Segoe UI',sans-serif}
  #stage{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px}
  #canvas{border-radius:50%}
  .arrow{width:0;height:0;border-left:14px solid transparent;border-right:14px solid transparent;border-top:24px solid #fff;filter:drop-shadow(0 2px 4px rgba(0,0,0,.6))}
  .winner{font-size:28px;font-weight:700;color:#fff;text-shadow:0 2px 8px rgba(0,0,0,.8)}
</style>
</head>
<body>
<div id="stage">
  <canvas id="canvas"></canvas>
  <div class="arrow"></div>
  <div class="winner" id="winner"></div>
</div>
<script>
  // === КОНТРАКТ: бот шлёт SSE-событие {kind:'wheel', user, label, index, sectors, wheelCfg} ===
  // === Кастомизируй что угодно: сектора/цвета/анимацию/звук — это ТВОЙ файл ===
  const CFG = ${JSON.stringify(cfg, null, 2)};
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  const winner = document.getElementById('winner');
  let rot = 0, raf = 0;

  function draw() {
    const W = CFG.overlay.size;
    canvas.width = W; canvas.height = W;
    const R = W / 2;
    ctx.clearRect(0, 0, W, W);
    const total = CFG.items.reduce((s, x) => s + x.weight, 0);
    let a = rot;
    for (const s of CFG.items) {
      const span = s.weight / total * Math.PI * 2;
      ctx.beginPath();
      ctx.fillStyle = s.color;
      ctx.moveTo(R, R);
      ctx.arc(R, R, R, a - Math.PI / 2, a - Math.PI / 2 + span);
      ctx.closePath(); ctx.fill();
      if (span > 0.15) {
        const mid = a - Math.PI / 2 + span / 2;
        const r = R * 0.62;
        ctx.save();
        ctx.translate(R + Math.cos(mid) * r, R + Math.sin(mid) * r);
        ctx.rotate(mid + Math.PI / 2);
        ctx.fillStyle = '#fff';
        ctx.font = \`700 \${W * 0.04}px 'Segoe UI',sans-serif\`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(s.label.slice(0, 22), 0, 0);
        ctx.restore();
      }
      a += span;
    }
    ctx.beginPath(); ctx.arc(R, R, R * 0.14, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(12,10,25,.9)'; ctx.fill();
  }

  function spin(ev) {
    const sectors = ev.sectors || CFG.items;
    const target = ev.index ?? 0;
    const total = sectors.reduce((s, x) => s + (x.weight || 1), 0);
    let acc = 0;
    for (let i = 0; i < target; i++) acc += (sectors[i].weight || 1) / total;
    const centerFrac = acc + (sectors[target].weight || 1) / total / 2;
    const targetAngle = (1 - centerFrac) * Math.PI * 2;
    const final = Math.PI * 2 * 6 + targetAngle;
    const t0 = performance.now(), DUR = 5200;
    cancelAnimationFrame(raf);
    winner.textContent = '';
    const frame = (t) => {
      const p = Math.min(1, (t - t0) / DUR);
      const ease = 1 - Math.pow(1 - p, 3);
      rot = final * ease;
      draw();
      if (p < 1) { raf = requestAnimationFrame(frame); }
      else {
        winner.textContent = (CFG.overlay.winnerTemplate || '🏆 {user} → {label}')
          .replaceAll('{user}', ev.user || '')
          .replaceAll('{label}', ev.label || sectors[target].label || '');
        setTimeout(() => { winner.textContent = ''; }, (CFG.overlay.duration || 8) * 1000);
      }
    };
    raf = requestAnimationFrame(frame);
  }

  // слушаем ту же SSE-шину, что и оверлей бота
  const es = new EventSource('/overlay/feed');
  es.onmessage = (m) => {
    try {
      const ev = JSON.parse(m.data);
      if (ev.kind === 'wheel' && Array.isArray(ev.sectors)) spin(ev);
    } catch {}
  };

  draw();
</script>
</body>
</html>`;

  // скачиваем HTML-шаблон + JSON
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'roulette-template.html';
  a.click();
  URL.revokeObjectURL(url);
  toast('Шаблон рулетки скачан — правь под себя, файл принимает SSE-события бота');
});

// ⬇ OWE-экспорт: файл в формате Overlay Widget Editor (плейсхолдеры {Size}, {OutcomeNames} и т.д.)
$('#wh-export-owe').addEventListener('click', async () => {
  const items = whItems.filter((x) => x.label && x.weight > 0);
  if (!items.length) { toast('Сначала добавь варианты', true); return; }
  const palette = ['#8b5cf6', '#22c55e', '#eab308', '#38bdf8', '#f97316', '#ec4899', '#14b8a6', '#a855f7'];
  const names = items.map((x) => `"${x.label}"`).join(', ');
  const colors = items.map((x, i) => `"${x.color || palette[i % palette.length]}"`).join(', ');
  const probs = items.map((x) => x.weight).join(', ');
  const total = items.reduce((s, x) => s + x.weight, 0);
  const normalized = items.map((x) => (x.weight / total).toFixed(6)).join(', ');

  const oweHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
.maindiv {
  position: absolute;
  width: 100%;
  max-width: 100%;
  min-width: 100%;
  height: 100%;
  max-height: 100%;
  min-height: 100%;
  margin: 0px;
  z-index: {Layer};
}
.contentdiv {
  position: absolute;
  margin: 0px;
  left: {XPosition}{PositionTypeUnit};
  top: {YPosition}{PositionTypeUnit};
  transform: translate({XTranslation}%, {YTranslation}%);
  width: {Width};
  height: {Height};
}
.text {
  font-size: {FontSize}px;
  color: {FontColor};
  font-family: '{FontFamily}';
  font-weight: {FontWeight};
  text-decoration: {TextDecoration};
  font-style: {FontStyle};
  text-align: {TextAlignment};
  text-shadow: {ShadowColor};
}
</style>
</head>
<body>
<div id="maindiv" class="maindiv">
<div id="contentdiv" class="contentdiv">
<div style="display: flex">
  <div>
    <canvas id="wheelCanvas" width="{Size}" height="{Size}" />
  </div>
  <div>
    <canvas id="arrowCanvas" width="50" height="{Size}" />
  </div>
</div>
</div>
</div>
<script>
const main = document.getElementById("maindiv");
const wheelCanvas = document.getElementById("wheelCanvas");
const arrowCanvas = document.getElementById("arrowCanvas");
hideWheel();
const startingSpeed = 10;
const spinsPerSpeed = 100;
const totalIntervals = 15;
const intervalDivider = 1.5;
const soundInterval = 75;
const xPosition = {Size} / 2;
const yPosition = {Size} / 2;
const radius = {Size} / 2;
const names = [{OutcomeNames}];
const colors = [{OutcomeColors}];
const wheelClickSoundURL = "{WheelClickSoundURL}";
var probabilities = [{OutcomeProbability}];
drawArrow(arrowCanvas.getContext("2d"), yPosition + radius);
function showWheel(data) {
  drawWheel(wheelCanvas.getContext("2d"), xPosition, yPosition, radius, probabilities, names, colors);
  main.style.visibility = 'visible';
}
function startSpin(data) {
  probabilities = data.ModifiedProbabilities;
  showWheel(data);
  var modifiedRotation = (1.0 - data.WinningProbability) * 360;
  var trackingSpeed = startingSpeed;
  for (var i = 0; i < totalIntervals; i++) {
    modifiedRotation -= trackingSpeed * spinsPerSpeed;
    trackingSpeed = trackingSpeed / intervalDivider;
  }
  modifiedRotation = modifiedRotation % 360;
  initialSpin(startingSpeed, 0, 0, 0, modifiedRotation);
}
function initialSpin(speed, spins, rotation, soundRotation, modifiedRotation) {
  setTimeout(() => {
    rotation += speed;
    if (rotation >= 360) rotation -= 360;
    wheelCanvas.style.transform = "rotate(" + rotation + "deg)";
    soundRotation = playWheelClickSound(soundRotation, speed);
    spins++;
    if (spins >= spinsPerSpeed) {
      spins = 0;
      slowdownSpin(speed, spins, modifiedRotation, 0, soundRotation);
    } else {
      initialSpin(speed, spins, rotation, soundRotation, modifiedRotation);
    }
  }, 5);
}
function slowdownSpin(speed, spins, rotation, intervals, soundRotation) {
  setTimeout(() => {
    rotation += speed;
    if (rotation >= 360) rotation -= 360;
    wheelCanvas.style.transform = "rotate(" + rotation + "deg)";
    soundRotation = playWheelClickSound(soundRotation, speed);
    spins++;
    if (spins >= spinsPerSpeed) {
      speed = speed / intervalDivider;
      intervals++;
      spins = 0;
    }
    if (intervals < totalIntervals) {
      slowdownSpin(speed, spins, rotation, intervals, soundRotation);
    } else {
      sendParentMessage({ Type: "WheelLanded", ID: "{ID}" });
      setTimeout(() => { hideWheel(); }, 2000);
    }
  }, 5);
}
function hideWheel() {
  main.style.visibility = 'hidden';
}
function playWheelClickSound(soundRotation, speed) {
  soundRotation += speed;
  if (soundRotation >= soundInterval) {
    soundRotation = 0;
    var audio = new Audio(wheelClickSoundURL);
    audio.volume = {WheelClickVolume};
    audio.play();
  }
  return soundRotation;
}
function drawWheel(context, x, y, radius, probabilities, names, colors) {
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  var startingAngle = 0;
  for (let i = 0; i < probabilities.length; i++) {
    var endingAngle = startingAngle + (Math.PI * probabilities[i] * 2);
    drawOutcome(context, x, y, radius, startingAngle, endingAngle, colors[i]);
    drawName(context, x, y, radius, startingAngle, endingAngle, names[i]);
    startingAngle = endingAngle;
  }
}
function drawOutcome(context, x, y, radius, startAngle, endAngle, color) {
  context.beginPath();
  context.fillStyle = color;
  context.moveTo(x, y);
  context.arc(x, y, radius, startAngle, endAngle);
  context.fill();
  context.stroke();
}
function drawName(context, x, y, radius, startingAngle, endingAngle, text) {
  const halfRadius = (3 * radius / 5);
  const rotation = ((endingAngle - startingAngle) / 2) + startingAngle;
  context.save();
  context.translate(x + (halfRadius * Math.cos(rotation)), y + (halfRadius * Math.sin(rotation)));
  context.rotate(rotation);
  context.fillStyle = "{FontColor}";
  context.font = "{FontSize}px {FontFamily}";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, 0, 0);
  context.restore();
}
function drawArrow(context, height) {
  var startingY = height / 2;
  context.beginPath();
  context.fillStyle = "black";
  context.moveTo(0, startingY);
  context.lineTo(50, startingY - 25);
  context.lineTo(50, startingY + 25);
  context.lineTo(0, startingY);
  context.fill();
  context.stroke();
}
sendParentMessage({ Type: "WidgetLoaded", ID: "{ID}" });
</script>
</body>
</html>`;

  // заполняем OWE-плейсхолдеры реальными значениями
  const filled = oweHtml
    .replaceAll('{Size}', String(whOverlay.size))
    .replaceAll('{Layer}', '45')
    .replaceAll('{XPosition}', String(Math.round(whOverlay.x - whOverlay.size / 2)))
    .replaceAll('{YPosition}', String(Math.round(whOverlay.y - whOverlay.size / 2)))
    .replaceAll('{PositionTypeUnit}', 'px')
    .replaceAll('{XTranslation}', '0')
    .replaceAll('{YTranslation}', '0')
    .replaceAll('{Width}', '100%')
    .replaceAll('{Height}', '100%')
    .replaceAll('{FontSize}', String(Math.round(whOverlay.size * 0.04)))
    .replaceAll('{FontColor}', '#ffffff')
    .replaceAll('{FontFamily}', 'Segoe UI')
    .replaceAll('{FontWeight}', '700')
    .replaceAll('{TextDecoration}', 'none')
    .replaceAll('{FontStyle}', 'normal')
    .replaceAll('{TextAlignment}', 'center')
    .replaceAll('{ShadowColor}', '0 2px 8px rgba(0,0,0,.8)')
    .replaceAll('{OutcomeNames}', names)
    .replaceAll('{OutcomeColors}', colors)
    .replaceAll('{OutcomeProbability}', normalized)
    .replaceAll('{WheelClickSoundURL}', whOverlay.spinSound ? `/media/${whOverlay.spinSound}` : '')
    .replaceAll('{WheelClickVolume}', '0.5')
    .replaceAll('{ID}', Date.now().toString())
    .replaceAll('{IsLivePreview}', 'false')
    .replaceAll('{EntranceAnimationFramework}', 'none')
    .replaceAll('{EntranceAnimationName}', 'none')
    .replaceAll('{OutcomeSelectedAnimationFramework}', 'none')
    .replaceAll('{OutcomeSelectedAnimationName}', 'none')
    .replaceAll('{ExitAnimationFramework}', 'none')
    .replaceAll('{ExitAnimationName}', 'none');

  const url = URL.createObjectURL(new Blob([filled], { type: 'text/html' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'roulette-owe-template.html';
  a.click();
  URL.revokeObjectURL(url);
  toast('OWE-шаблон скачан — совместим с Overlay Widget Editor');
});

// ---------- ⏱ таймер донатона: панель ----------

// ссылка встраивания: отдельная страница «только таймер» (без алертов) — для OBS-сцены
// 💰 ссылка для OBS «только алерты донатов» (вкладка Донаты)
$('#da-embed-url').value = `${location.origin}/donate`;
$('#da-embed-open').href = `${location.origin}/donate`;
$('#da-embed-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#da-embed-url').value); toast('Скопировано ✅'); }
  catch { $('#da-embed-url').select(); toast('Выделила поле — Ctrl+C', true); }
});
$('#dt-embed-url').value = `${location.origin}/dtimer`;
$('#dt-embed-open').href = `${location.origin}/dtimer`;
$('#dt-embed-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#dt-embed-url').value); toast('Скопировано ✅'); }
  catch { $('#dt-embed-url').select(); toast('Выделила поле — Ctrl+C', true); }
});
// ---------- 📖 слово дня: ссылка встраивания (отдельная страница «только слово дня») ----------
$('#wod-embed-url').value = `${location.origin}/wod`;
$('#wod-embed-open').href = `${location.origin}/wod`;
$('#wod-embed-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#wod-embed-url').value); toast('Скопировано ✅'); }
  catch { $('#wod-embed-url').select(); toast('Выделила поле — Ctrl+C', true); }
});

// читается из /api/state (donaTimer: {enabled, running, secondsLeft, totalRub, label, footer, accent})

// Черновик формы таймера: input-евент любого поля = юзер редактирует и ЕЩЁ НЕ СОХРАНИЛ.
// Пока черновик жив, dtRender не перетирает поля формы серверными значениями ВООБЩЕ —
// классический фокус-гард защищал только поле, в котором сейчас фокус: юзер набирал
// «часы», кликал в «минуты» — и ближайший тик poll() (2 сек) писал часы обратно
// (серверные baseMinutes=120мин → «2» поверх набранного). Тот же класс бага: правка
// «надписи»/«цены» умирала при переходе в соседнее поле; тумблер «таймер включён»
// сносил всю несохранённую форму. Снимается флаг успешным сохранением (или set для
// полей «сейчас») — после него poll() снова синхронизирует поля с сервера.
let dtDraft = false;    // несохранённые правки настроек: стартовое время, цена, надписи, цвет
let dtSetDraft = false; // несохранённый набор полей «сейчас» (ручная установка остатка)
for (const id of ['dt-base-h', 'dt-base-m', 'dt-base-s', 'dt-price', 'dt-label', 'dt-footer', 'dt-accent']) {
  $(`#${id}`)?.addEventListener('input', () => { dtDraft = true; editorDirtyOn('dt-form'); }); // №16: и beforeunload-марка живого черновика
}
for (const id of ['dt-set-h', 'dt-set-m', 'dt-set-s']) {
  $(`#${id}`)?.addEventListener('input', () => { dtSetDraft = true; });
}

// чистая логика гейта: можно ли dtRender перезаписать поле серверным значением?
// draft=true — нет (несохранённый черновик, даже если фокус ушёл из поля);
// иначе — классический фокус-гард (не пишем поверх набираемого). selftest извлекает
// эту функцию из исходника панели и гонит таблицу решений напрямую.
function dtWritable(draft, activeId, fieldId) {
  return draft === false && activeId !== fieldId;
}

function dtRender(st) {
  const dt = st.donaTimer ?? {};
  // свежий срез для посекундного тика часов редактора (см. dtPreviewClockText)
  dtClockSnap = { sec: dt.secondsLeft ?? 0, running: dt.running === true, at: Date.now() };
  const cfg = window.__settings?.donaTimer ?? {};
  $('#dt-enabled').checked = dt.enabled === true;
  $('#dt-hide-overlay').checked = cfg.hideOnOverlay === true; // флаг «мимо общего оверлея»: /dtimer жив при любом значении
  const baseTotal = (Number(cfg.baseMinutes) || 0) * 60 + (Number(cfg.baseSeconds) || 0);
  const ae = document.activeElement?.id;
  if (dtWritable(dtDraft, ae, 'dt-base-h')) $('#dt-base-h').value = Math.floor(baseTotal / 3600);
  if (dtWritable(dtDraft, ae, 'dt-base-m')) $('#dt-base-m').value = Math.floor((baseTotal % 3600) / 60);
  if (dtWritable(dtDraft, ae, 'dt-base-s')) $('#dt-base-s').value = baseTotal % 60;
  if (dtWritable(dtDraft, ae, 'dt-price')) $('#dt-price').value = dtPricePerHour(cfg);
  if (dtWritable(dtDraft, ae, 'dt-label')) $('#dt-label').value = cfg.label ?? 'стрим закончится через';
  if (dtWritable(dtDraft, ae, 'dt-footer')) $('#dt-footer').value = cfg.footer ?? 'продлить стрим: {price}₽ за час';
  if (dtWritable(dtDraft, ae, 'dt-accent')) $('#dt-accent').value = cfg.accent ?? '#ff5a4d';
  // (источники донатов переехали: Настройки → «💰 Донаты», сюда больше не входят)
  const h = Math.floor((dt.secondsLeft ?? 0) / 3600);
  const m = Math.floor(((dt.secondsLeft ?? 0) % 3600) / 60);
  const s = (dt.secondsLeft ?? 0) % 60;
  // поля «сейчас»: живой актуальный остаток; не перезаписываем то, что юзер печатает
  if (dtWritable(dtSetDraft, ae, 'dt-set-h')) $('#dt-set-h').value = h;
  if (dtWritable(dtSetDraft, ae, 'dt-set-m')) $('#dt-set-m').value = m;
  if (dtWritable(dtSetDraft, ae, 'dt-set-s')) $('#dt-set-s').value = s;
  // UX-подсказка: в форме сверху — стартовая настройка, здесь — живой остаток. Когда таймер
  // не тикает, а остаток на нуле, статус молчит «откуда возьмётся время» — дописываем базу.
  // Пока тикает (enabled + running) — не трогаем: там строка лишняя.
  const dtBaseNote = !(dt.enabled === true && dt.running === true) && (dt.secondsLeft ?? 0) === 0 && baseTotal > 0
    ? ` · при старте стрима: ${Math.floor(baseTotal / 3600)}:${String(Math.floor((baseTotal % 3600) / 60)).padStart(2, '0')}:${String(baseTotal % 60).padStart(2, '0')}`
    : '';
  $('#dt-status').textContent = dt.enabled
    ? `${dt.running ? '▶ тикает' : '⏸ пауза'} · ${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} · собрано ${dt.totalRub ?? 0}₽${dtBaseNote}`
    : `выключен${dtBaseNote}`;
}

// цена продления, ₽ за ЧАС — зеркало серверного pricePerHourOf() из donatimer.js:
// переходный геттер (новый ключ → legacy ₽/мин × 60 → дефолт 1800), чтобы поле
// панели честно показывало цену даже до первой записи hour-ключа
function dtPricePerHour(cfg = {}) {
  const hour = Number(cfg.pricePerHour);
  if (Number.isFinite(hour) && hour > 0) return hour;
  const minute = Number(cfg.pricePerMinute);
  if (Number.isFinite(minute) && minute > 0) return minute * 60;
  return 1800;
}

// ⏱ страховка времени, слой 3: честный read-back — тост показывает то, что
// РЕАЛЬНО легло на сервер: PUT-ответ уже несёт секцию ПОСЛЕ мержа и клампов
// (warnings панель уже показала отдельно). Сервер поправил значение →
// «Исправлено: старт …» вместо молчаливого «сохранено ✅».
function dtSaveToastText(landed, sent) {
  const j = landed ?? {};
  const baseSec = Math.max(0, Number(j.baseMinutes) || 0) * 60 + Math.max(0, Number(j.baseSeconds) || 0);
  const hour = Number(j.pricePerHour);
  const minute = Number(j.pricePerMinute);
  const price = Number.isFinite(hour) && hour > 0 ? hour : ((Number.isFinite(minute) && minute > 0) ? minute * 60 : 1800);
  let txt = `Сохранено: старт ${dtClockText(baseSec)} · ${price}₽/час`;
  if (sent && typeof sent === 'object') {
    const sentSec = Math.max(0, Number(sent.baseMinutes) || 0) * 60 + Math.max(0, Number(sent.baseSeconds) || 0);
    if (sentSec !== baseSec) txt = `Исправлено: старт ${dtClockText(baseSec)} (панель пыталась ${dtClockText(sentSec)})`;
    const sentPrice = Number(sent.pricePerHour);
    if (sentPrice > 0 && sentPrice !== price) txt += ` · цена исправлена на ${price}₽/час`;
  }
  return txt;
}

// сохранение настроек
$('#dt-save').addEventListener('click', async () => {
  const sentDonaTimer = {
    baseMinutes: Math.max(0, Number($('#dt-base-h').value) || 0) * 60 + Math.max(0, Number($('#dt-base-m').value) || 0),
    baseSeconds: Math.max(0, Number($('#dt-base-s').value) || 0),
    pricePerHour: Number($('#dt-price').value) || 1800, // писалка шлёт ТОЛЬКО hour-цену (legacy не трогаем)
  };
  try {
    const st = await putSettings({
      donaTimer: {
        enabled: $('#dt-enabled').checked,
        hideOnOverlay: $('#dt-hide-overlay').checked, // не трогать виджет на /dtimer — страница живёт отдельно
        ...sentDonaTimer,
        label: $('#dt-label').value.trim(),
        footer: $('#dt-footer').value.trim(),
        accent: $('#dt-accent').value,
      },
    });
    dtDraft = false; // черновик стал сохранением: poll() снова синхронизирует поля с сервера
    editorDirtyOff('dt-form'); // №16: beforeunload-марка снята
    toast(dtSaveToastText(st?.donaTimer ?? {}, sentDonaTimer)); // что реально легло (слой 3)
    poll();
  } catch (e) { toast(e.message, true); }
});

// ↩ страховка времени, слой 2: вернуть прошлое время/цену/надписи из
// серверного бэкапа секции (data/donatimer.backup.json, появляется после
// первого изменения таймера). Подтверждение — деньги времени не шутят.
$('#dt-restore').addEventListener('click', async () => {
  if (!confirm('Вернуть время, цену и надписи таймера из последнего изменения? Текущие значения времени будут заменены.')) return;
  try {
    const r = await api('/api/actions/donatimerrestore', { method: 'POST', body: '{}' });
    const d = r?.restored ?? {};
    dtDraft = false; // восстановление = сохранение: поля перезальёт poll с сервера
    editorDirtyOff('dt-form');
    window.__settings = await api('/api/settings'); // гидратация формы — честные значения
    toast(`↩ Возвращено: старт ${dtClockText(Math.max(0, Number(d.baseMinutes) || 0) * 60 + Math.max(0, Number(d.baseSeconds) || 0))} · ${dtPricePerHour(d)}₽/час`);
    poll();
  } catch (e) { toast(e.message, true); }
});
$('#dt-enabled').addEventListener('change', async () => {
  try {
    await putSettings({ donaTimer: { enabled: $('#dt-enabled').checked } });
    toast($('#dt-enabled').checked ? 'Таймер включён ⏱' : 'Таймер выключен');
  } catch (e) { toast(e.message, true); }
});
$('#dt-hide-overlay').addEventListener('change', async () => {
  try {
    await putSettings({ donaTimer: { hideOnOverlay: $('#dt-hide-overlay').checked } });
    toast($('#dt-hide-overlay').checked ? 'Таймер скрыт с общего оверлея (на /dtimer остаётся)' : 'Таймер снова показывается на общем оверлее');
  } catch (e) { toast(e.message, true); }
});

// ---------- 💰 донат-сервисы: панель (Настройки → подвкладка «💰 Донаты») ----------
// Карточки источников перенесены сюда из секции таймера донатона: ключи настроек
// те же settings.donations.{donatex,da,donatepay}, таймер остался чисто про время.

const DN_SOURCES = [
  { key: 'donatex', id: 'dn-donatex', name: 'DonateX' },
  { key: 'da', id: 'dn-da', name: 'DonationAlerts' },
  { key: 'donatepay', id: 'dn-dpay', name: 'DonatePay' },
];

let dnHydrated = false; // карточки заполнены с сервера — сейвить пустые нельзя (как vodHydrated)

/** Загрузка карточек с сервера: при старте панели и после сохранения.
 *  Фокус-гарды password-полей: пока юзер печатает, его ввод не перезаписываем. */
async function loadDonateSources() {
  const don = ((await api('/api/settings')).donations ?? {});
  for (const s of DN_SOURCES) {
    const src = don[s.key] ?? {};
    const onEl = $(`#${s.id}-on`);
    if (onEl && document.activeElement?.id !== `${s.id}-on`) onEl.checked = src.enabled === true;
    const tokEl = $(`#${s.id}-token`);
    if (tokEl && document.activeElement?.id !== `${s.id}-token`) tokEl.value = src.token ?? '';
    const whEl = $(`#${s.id}-wh`);
    if (whEl && document.activeElement?.id !== `${s.id}-wh`) whEl.value = src.webhookSecret ?? '';
    // DA: Client ID приложения (Secret с сервера не приходит — поле остаётся пустым = «уже задан»)
    if (s.key === 'da') {
      const ciEl = $('#dn-da-client-id');
      if (ciEl && document.activeElement?.id !== 'dn-da-client-id') ciEl.value = src.clientId ?? '';
    }
  }
  dnHydrated = true;
}

// адрес приёма вебхуков: тот же роут, что ловит server.js (?source= — ключ настроек)
// DA: строки Webhook из карточки удалены (до localhost из интернета не достучаться,
// опрос после OAuth работает сам) — у DA этих полей нет, гард обязателен, иначе
// null.value оборвёт цикл и убьёт слушатели save/test карточек ниже.
for (const s of DN_SOURCES) {
  const urlEl = $(`#${s.id}-url`);
  if (urlEl) {
    urlEl.value = `${location.origin}/api/webhooks/donations?source=${s.key}`;

    ($(`#${s.id}-copy`)).addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($(`#${s.id}-url`).value); toast('Webhook URL скопирован ✅ — вставь его в кабинет сервиса'); }
      catch { $(`#${s.id}-url`).select(); toast('Выделила поле — Ctrl+C', true); }
    });
  }

  // DA: redirect URI для кабинета приложения + копирование (клик по коду в гайде — тоже)
  if (s.key === 'da') {
    const daRedirect = `${location.origin}/api/donations/da/callback`;
    $('#dn-da-redirect').value = daRedirect;
    $('#dn-da-redirect-code').textContent = `${daRedirect} ← клик = копировать`;
    $('#dn-da-redirect-code').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(daRedirect); toast('Redirect URI скопирован ✅ — вставь его в кабинет DA (поле приложения)'); }
      catch { $('#dn-da-redirect').select(); toast('Выделила поле — Ctrl+C', true); }
    });
    $('#dn-da-redirect-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(daRedirect); toast('Redirect URI скопирован ✅ — вставь его в кабинет DA (поле приложения)'); }
      catch { $('#dn-da-redirect').select(); toast('Выделила поле — Ctrl+C', true); }
    });
  }

  // сохранение ТОЛЬКО своей карточки: сервер мержит по ключу, остальные сервисы не трогаем
  ($(`#${s.id}-save`)).addEventListener('click', async () => {
    if (!dnHydrated) { toast('Настройки ещё грузятся — секунду', true); return; }
    try {
      const fields = {
        enabled: $(`#${s.id}-on`).checked,
        token: $(`#${s.id}-token`).value.trim(),
      };
      // DA: webhook-поля из карточки вырезаны — секрет НЕ шлём: mergeDonations без
      // ключа не трогает сохранённый (а пустым перезаписал бы его).
      if (s.key !== 'da') fields.webhookSecret = $(`#${s.id}-wh`).value.trim();
      // DA: креды приложения. Secret пустым не шлём — сервер не перетирает заданный.
      if (s.key === 'da') {
        fields.clientId = $('#dn-da-client-id').value.trim();
        const daSecret = $('#dn-da-client-secret').value;
        if (daSecret.trim()) fields.clientSecret = daSecret;
      }
      await putSettings({ donations: { [s.key]: fields } });
      if (s.key === 'da') $('#dn-da-client-secret').value = '';
      toast(`${s.name} сохранён 💰`);
      loadDonateSources().catch(() => {});
    } catch (e) { toast(e.message, true); }
  });

  // 🔌 ручная проверка: один запрос к API сервиса, ответ — в hint под карточкой
  $(`#${s.id}-test`).addEventListener('click', async () => {
    const status = $(`#${s.id}-status`);
    status.textContent = 'проверяю…';
    try {
      const r = await api('/api/actions/donatsrctest', { method: 'POST', body: JSON.stringify({ source: s.key }) });
      status.textContent = `✅ ${r.text}`;
    } catch (e) {
      status.textContent = `❌ ${e.message}`;
    }
  });
}

/** 💰 статус OAuth DonationAlerts — из st.donaTimer.daOAuth (/api/state): тонкий срез
 *  без секретов. «Подключено как <логин>» даёт кнопке «Проверить» живой смысл. */
function renderDaOAuthState(st) {
  const el = $('#dn-da-oauth-status');
  const da = st?.donaTimer?.daOAuth;
  if (!el || !da) return;
  const next = da.connected
    ? `Подключено${da.login ? ` как <b>${esc(da.login)}</b>` : ''}${da.expiresAt ? ` · токен истекает через ${Math.max(0, Number(da.daysLeft) || 0)} дн (${new Date(da.expiresAt).toLocaleString('ru-RU')})` : ''}`
    : da.configured
      ? 'Не подключено — жми «🔌 Подключить DonationAlerts» (Client ID/Secret уже сохранены)'
      : 'Не настроено — заполни Client ID/Secret по гайду в карточке 🔍';
  if (el.dataset.v !== next) { el.dataset.v = next; el.innerHTML = next; }
}

// вручную: ±минуты и донат
$('#dt-set-btn').addEventListener('click', async () => {  const sec = (Math.max(0, Number($('#dt-set-h').value) || 0)) * 3600
    + (Math.max(0, Number($('#dt-set-m').value) || 0)) * 60
    + Math.max(0, Number($('#dt-set-s').value) || 0);
  try {
    const r = await api('/api/actions/donatimerset', { method: 'POST', body: JSON.stringify({ sec }) });
    if (r.error) { toast(r.error, true); return; }
    dtSetDraft = false; // набранное установлено: поля «сейчас» снова показывают живой остаток
    toast(sec > 0 ? `Установлено: ${$('#dt-set-h').value || 0}ч ${$('#dt-set-m').value || 0}м ${$('#dt-set-s').value || 0}с ⏱` : 'Таймер на нуле ⏱');
    poll();
  } catch (e) { toast(e.message, true); }
});
$('#dt-add-btn').addEventListener('click', async () => {
  const min = Number($('#dt-add-min').value) || 0;
  if (!min) { toast('Введи минуты (можно с минусом)', true); return; }
  try {
    const r = await api('/api/actions/donatimeradd', { method: 'POST', body: JSON.stringify({ min }) });
    if (r.error) { toast(r.error, true); return; }
    toast(min > 0 ? `+${min} мин ⏱` : `${min} мин ⏱`);
    poll();
  } catch (e) { toast(e.message, true); }
});
$('#dt-donate-btn').addEventListener('click', async () => {
  const amount = Number($('#dt-donate-amount').value) || 0;
  if (!amount) { toast('Введи сумму ₽', true); return; }
  try {
    const r = await api('/api/actions/donatimerdonation', { method: 'POST', body: JSON.stringify({ amount }) });
    if (r.error) { toast(r.error, true); return; }
    toast(`Донат ${amount}₽ внесён 💰`);
    poll();
  } catch (e) { toast(e.message, true); }
});

// ---------- 💬 чат-виджет: панель (Оверлеи → Чат-виджет; страница /chat) ----------
$('#cw-embed-url').value = `${location.origin}/chat`;
$('#cw-embed-open').href = `${location.origin}/chat`;
$('#cw-embed-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#cw-embed-url').value); toast('Скопировано ✅'); }
  catch { $('#cw-embed-url').select(); toast('Выделила поле — Ctrl+C', true); }
});

// подробное оформление темы: поле темы → элемент. Простые поля читаются и заполняются по этому списку.
const CW_ROLES = [['broadcaster', 'стример'], ['lead', 'главный модер'], ['mod', 'модер'], ['vip', 'vip'], ['artist', 'художник'], ['sub', 'саб'], ['all', 'зритель']];
const CW_ROLE_COLORS = [['bg', 'фон'], ['bg2', 'фон, край'], ['text', 'текст'], ['border', 'рамка'], ['glow', 'свечение']];
const CW_ICONS = [['none', 'нет'], ['crown', 'корона'], ['swords', 'мечи'], ['shield', 'щит'], ['gem', 'кристалл'], ['brush', 'кисть'], ['star', 'звезда'], ['heart', 'сердце'], ['moon', 'луна'], ['paw', 'лапка'], ['bunny', 'кролик'], ['flower', 'цветок'], ['bolt', 'молния']];
const CW_NOTICES = [['follow', 'фоллоу'], ['raid', 'рейд'], ['sub', 'подписка'], ['resub', 'продление'], ['subgift', 'подарок'], ['subbomb', 'пачка подарков'], ['cheer', 'битсы'], ['tip', 'донат']];
const CW_EXTRA = {
  layout: ['#cw-layout', 'chip'], badges: ['#cw-badges', true], sparkle: ['#cw-sparkle', false], glow: ['#cw-glow', 0], msgMaxWidth: ['#cw-msgmax', 0],
  animOut: ['#cw-animout', 'shrink'], animAlert: ['#cw-animalert', 'scale'], animInMs: ['#cw-animinms', 450], animOutMs: ['#cw-animoutms', 400], smooth: ['#cw-smooth', false],
  roleStyle: ['#cw-rolestyle', false], icons: ['#cw-icons', false], iconSize: ['#cw-iconsize', 30],
  alertBg: ['#cw-abg', '#ffe3f1'], alertBg2: ['#cw-abg2', '#e9c8ff'], alertText: ['#cw-atext', '#4a1f52'], alertBorder: ['#cw-aborder', '#ffffff'], alertGlow: ['#cw-aglow', '#ff9fd2'], alertDecor: ['#cw-adecor', 'ears'],
};
// те же цвета, что THEME_DEFAULTS.roles на сервере (сверяет selftest)
const CW_ROLE_DEFAULTS = {
  broadcaster: { bg: '#8a1a4e', bg2: '#c22a6b', text: '#fff2f8', border: '#ff7ebb', glow: '#ff4f9e', icon: 'crown' },
  lead: { bg: '#5b1f7d', bg2: '#8a35a8', text: '#fbf1ff', border: '#e08bff', glow: '#c65cf0', icon: 'swords' },
  mod: { bg: '#4d1f73', bg2: '#74329c', text: '#f8f0ff', border: '#c98bff', glow: '#a95cf0', icon: 'shield' },
  vip: { bg: '#7a2458', bg2: '#a8407a', text: '#fff0f8', border: '#ff9fd2', glow: '#f06ab0', icon: 'gem' },
  artist: { bg: '#74323f', bg2: '#a54f59', text: '#fff3f0', border: '#ffb3a8', glow: '#f07f78', icon: 'brush' },
  sub: { bg: '#3c1f57', bg2: '#5d3280', text: '#f5edff', border: '#b48be0', glow: '#8f5cc8', icon: 'star' },
  all: { bg: '#241a33', bg2: '#35264a', text: '#efe8f8', border: '#ad98cf', glow: '#6f5598', icon: 'heart' },
};
// готовые темы: место на экране, ширина и масштаб остаются свои
const CW_PLATE = { layout: 'plate', msgMaxWidth: 460, badges: false, glow: 9, sparkle: true, smooth: true, roleStyle: true, icons: true, iconSize: 30, animIn: 'rise', animOut: 'blur', animAlert: 'swing', chipCase: false, useTwitchColor: false, msgBorderWidth: 2, msgRadius: 12, gap: 14, fontSize: 18 };
const CW_WARM = (bg, bg2, border, glow, icon) => ({ bg, bg2, text: '#fff6ec', border, glow, icon });
const CW_PRESETS = {
  'сумерки': { ...CW_PLATE, roles: CW_ROLE_DEFAULTS },
  'закат': {
    ...CW_PLATE, animIn: 'slide', animOut: 'slide-left', animAlert: 'drop', alertDecor: 'sparks',
    alertBg: '#fff0d2', alertBg2: '#ffc9a3', alertText: '#5a2314', alertBorder: '#fff8ea', alertGlow: '#ffb067',
    roles: {
      broadcaster: CW_WARM('#8f1f38', '#c93f45', '#ff9d8f', '#ff5e57', 'crown'), lead: CW_WARM('#7c2a55', '#a84468', '#ff9cc0', '#e8608f', 'swords'),
      mod: CW_WARM('#77283f', '#9f4351', '#f79aa4', '#dc5f70', 'shield'), vip: CW_WARM('#8a4a12', '#b97022', '#ffcf7a', '#f2a03a', 'gem'),
      artist: CW_WARM('#8a3a1c', '#bb5c33', '#ffb58a', '#ee7a45', 'brush'), sub: CW_WARM('#6b2f2c', '#8f4a3c', '#eaa58c', '#c86f55', 'star'),
      all: CW_WARM('#33211f', '#4a322d', '#cfa796', '#8f6353', 'heart'),
    },
  },
};

$('#cw-roles-table').innerHTML = CW_ROLES.map(([r, label]) => `<div class="cw-role-row"><span>${label}</span>${
  CW_ROLE_COLORS.map(([k, tip]) => `<input type="color" id="cw-r-${r}-${k}" title="${tip}" />`).join('')
}<select id="cw-r-${r}-icon" title="значок">${CW_ICONS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select><button class="act ghost" data-cw-icon="${r}" title="Загрузить свой значок: png, gif, webp или jpg до 512 КБ">📁</button></div>`).join('');
$('#cw-test-notices').innerHTML = CW_NOTICES.map(([k, n]) => `<button class="act ghost" data-cw-notice="${k}">${n}</button>`).join('');

/** Значок роли в селекте; свой файл добавляется отдельным пунктом. */
function cwSetIcon(role, icon) {
  const sel = $(`#cw-r-${role}-icon`);
  sel.querySelector('[data-own]')?.remove();
  if (/^file:/.test(icon)) {
    const o = new Option('свой файл', icon);
    o.dataset.own = '1';
    sel.add(o);
  }
  sel.value = icon;
}
function cwExtraFromForm() {
  const out = {};
  for (const [k, [id, dflt]] of Object.entries(CW_EXTRA)) {
    const el = $(id);
    const n = Number(el.value);
    out[k] = typeof dflt === 'boolean' ? el.checked : typeof dflt === 'number' ? (el.value !== '' && Number.isFinite(n) ? Math.max(Number(el.min), Math.min(Number(el.max), n)) : dflt) : el.value;
  }
  out.roles = Object.fromEntries(CW_ROLES.map(([r]) => [r, Object.fromEntries([...CW_ROLE_COLORS, ['icon']].map(([k]) => [k, $(`#cw-r-${r}-${k}`).value]))]));
  return out;
}
function cwExtraToForm(t = {}) {
  for (const [k, [id, dflt]] of Object.entries(CW_EXTRA)) {
    if (typeof dflt === 'boolean') $(id).checked = t[k] === undefined ? dflt : t[k] === true;
    else $(id).value = t[k] ?? dflt;
  }
  for (const [r] of CW_ROLES) {
    const v = { ...CW_ROLE_DEFAULTS[r], ...(t.roles?.[r] ?? {}) };
    for (const [k] of CW_ROLE_COLORS) $(`#cw-r-${r}-${k}`).value = v[k];
    cwSetIcon(r, String(v.icon));
  }
}

// текущие значения полей → объект настроек (для превью и сохранения)
function cwCurrent() {
  return {
    enabled: $('#cw-enabled').checked,
    limit: Math.max(1, Math.min(50, Number($('#cw-limit').value) || 15)),
    hideAfter: Math.max(3, Math.min(3600, Number($('#cw-hideafter').value) || 999)),
    hideCommands: $('#cw-hidecommands').checked,
    roleColors: $('#cw-rolecolors').checked,
    showPronouns: $('#cw-pronouns').checked,
    showReplies: $('#cw-replies').checked,
    bttv: $('#cw-bttv').checked,
    notices: Object.fromEntries(CW_NOTICES.filter(([k]) => k !== 'subbomb').map(([k]) => [k, $(`#cw-n-${k}`).checked])),
    ignoredUsers: $('#cw-ignored').value.trim(),
    theme: {
      name: $('#cw-name').value.trim() || 'чистая',
      x: Math.max(0, Math.min(1600, Number($('#cw-x').value) || 40)),
      y: Math.max(0, Math.min(1000, Number($('#cw-y').value) || 40)),
      maxWidth: Math.max(20, Math.min(100, Number($('#cw-maxw').value) || 80)),
      gap: Math.max(0, Math.min(120, Number($('#cw-gap').value) || 24)),
      scale: Math.max(25, Math.min(300, Number($('#cw-scale').value) || 100)),
      fontFamily: $('#cw-font').value,
      fontSize: Math.max(10, Math.min(60, Number($('#cw-fontsize').value) || 16)),
      chipBg: $('#cw-chipbg').value,
      chipColor: $('#cw-chiptext').value,
      chipRadius: Math.max(0, Math.min(60, Number($('#cw-chipradius').value) || 0)),
      chipCase: $('#cw-case').checked,
      useTwitchColor: $('#cw-twitchcolor').checked,
      gem: $('#cw-gem').checked,
      msgBg: $('#cw-msgbg').value,
      msgColor: $('#cw-msgcolor').value,
      msgBorder: $('#cw-msgborder').value,
      msgBorderWidth: Math.max(0, Math.min(12, Number($('#cw-msgbw').value) || 0)),
      msgRadius: Math.max(0, Math.min(60, Number($('#cw-msgradius').value) || 0)),
      msgPaper: $('#cw-paper').checked,
      colorBroadcaster: $('#cw-cbroad').value,
      colorModerator: $('#cw-cmod').value,
      colorVip: $('#cw-cvip').value,
      ghost: $('#cw-ghost').checked,
      webs: $('#cw-webs').checked,
      subStar: $('#cw-substar').checked,
      animIn: $('#cw-anim').value,
      ...cwExtraFromForm(),
    },
  };
}

// живое превью — сама страница /chat (?preview=1): что в рамке, то и на стриме
let cwPreviewTimer = null;
function cwPreview() {
  clearTimeout(cwPreviewTimer);
  cwPreviewTimer = setTimeout(() => cwPreviewSend(false), 80);
}
function cwPreviewSend(play) {
  $('#cw-preview').contentWindow?.postMessage({ type: 'cw-preview', cfg: cwCurrent(), play }, location.origin);
}
window.addEventListener('message', (e) => {
  if (e.origin === location.origin && e.source === $('#cw-preview').contentWindow && e.data?.type === 'cw-preview-ready') cwPreview();
});
$('#cw-play').addEventListener('click', () => cwPreviewSend(true));

// 📚 библиотека именованных тем (settings.chatWidget.themes) + селект «тема» над полем
// «название темы»: активная, темы библиотеки и действия. Поле cw-name и экспорт/импорт
// остаются как были — селект только применяет/сохраняет/удаляет темы библиотеки.
let cwThemes = {};  // { имя: тема } — срез из живых настроек, освежается после каждого PUT
let cwSelName = ''; // имя, выбранное в списке последним (для «🗑 Удалить выбранную»)

function cwRenderSelect() {
  const sel = $('#cw-theme-select');
  if (!sel) return;
  const activeName = $('#cw-name').value.trim() || 'чистая';
  const names = Object.keys(cwThemes);
  let html = `<option value="__active__">тема: ${esc(activeName)}</option>`;
  if (names.length) {
    html += '<option disabled>── библиотека ──</option>';
    for (const n of names) html += `<option value="${esc(n)}">${esc(n)}</option>`;
  } else {
    html += '<option disabled>библиотека пуста</option>';
  }
  html += '<option disabled>── готовые ──</option>';
  for (const n of Object.keys(CW_PRESETS)) html += `<option value="__preset__${esc(n)}">✨ ${esc(n)}</option>`;
  html += '<option disabled>── действия ──</option>';
  html += '<option value="__saveas__">💾 Сохранить текущую как…</option>';
  html += `<option value="__del__"${cwSelName && cwThemes[cwSelName] ? '' : ' disabled'}>🗑 Удалить выбранную</option>`;
  sel.innerHTML = html;
  sel.value = '__active__'; // стрелка всегда на активной — повторный выбор темы сработает снова
}

// тема-объект → поля конструктора (импорт файла и готовые темы)
function cwThemeToForm(t) {
  $('#cw-name').value = String(t.name ?? 'чистая').slice(0, 40);
  $('#cw-x').value = Number(t.x ?? 40);
  $('#cw-y').value = Number(t.y ?? 40);
  $('#cw-maxw').value = Number(t.maxWidth) || 80;
  $('#cw-gap').value = Number(t.gap ?? 24);
  $('#cw-scale').value = Number(t.scale) || 100;
  $('#cw-fontsize').value = Number(t.fontSize) || 16;
  $('#cw-font').innerHTML = fontOptions(String(t.fontFamily ?? ''));
  if (t.chipBg) $('#cw-chipbg').value = t.chipBg;
  if (t.chipColor) $('#cw-chiptext').value = t.chipColor;
  $('#cw-chipradius').value = Number(t.chipRadius ?? 20);
  $('#cw-case').checked = t.chipCase !== false;
  $('#cw-twitchcolor').checked = t.useTwitchColor !== false;
  $('#cw-gem').checked = t.gem === true;
  if (t.msgBg) $('#cw-msgbg').value = t.msgBg;
  if (t.msgColor) $('#cw-msgcolor').value = t.msgColor;
  if (t.msgBorder) $('#cw-msgborder').value = t.msgBorder;
  $('#cw-msgbw').value = Number(t.msgBorderWidth ?? 2);
  $('#cw-msgradius').value = Number(t.msgRadius ?? 15);
  $('#cw-paper').checked = t.msgPaper === true;
  if (t.colorBroadcaster) $('#cw-cbroad').value = t.colorBroadcaster;
  if (t.colorModerator) $('#cw-cmod').value = t.colorModerator;
  if (t.colorVip) $('#cw-cvip').value = t.colorVip;
  $('#cw-ghost').checked = t.ghost === true;
  $('#cw-webs').checked = t.webs === true;
  $('#cw-substar').checked = t.subStar !== false;
  $('#cw-anim').value = t.animIn ?? 'scale';
  if (!$('#cw-anim').value) $('#cw-anim').value = 'scale';
  cwExtraToForm(t);
}

// загрузка настроек в поля (при старте панели)
async function cwLoad() {
  try {
    const st = await api('/api/settings');
    const c = st.chatWidget ?? {};
    const t = c.theme ?? {};
    cwThemes = { ...(c.themes ?? {}) };
    cwSelName = cwThemes[t.name] ? String(t.name ?? '') : ''; // «выбранная» = активная, если она из библиотеки
    $('#cw-enabled').checked = c.enabled === true;
    $('#cw-limit').value = c.limit ?? 15;
    $('#cw-hideafter').value = c.hideAfter ?? 999;
    $('#cw-hidecommands').checked = c.hideCommands !== false;
    $('#cw-rolecolors').checked = c.roleColors !== false;
    $('#cw-pronouns').checked = c.showPronouns === true;
    $('#cw-replies').checked = c.showReplies === true;
    $('#cw-bttv').checked = c.bttv === true;
    for (const [k] of CW_NOTICES) { const el = $(`#cw-n-${k}`); if (el) el.checked = c.notices?.[k] === true; }
    $('#cw-ignored').value = c.ignoredUsers ?? '';
    $('#cw-name').value = t.name ?? 'чистая';
    $('#cw-x').value = t.x ?? 40;
    $('#cw-y').value = t.y ?? 40;
    $('#cw-maxw').value = t.maxWidth ?? 80;
    $('#cw-gap').value = t.gap ?? 24;
    $('#cw-scale').value = t.scale ?? 100;
    $('#cw-fontsize').value = t.fontSize ?? 16;
    $('#cw-font').innerHTML = fontOptions(t.fontFamily ?? '');
    $('#cw-chipbg').value = t.chipBg ?? '#a6a9d3';
    $('#cw-chiptext').value = t.chipColor ?? '#f0e7e5';
    $('#cw-chipradius').value = t.chipRadius ?? 20;
    $('#cw-case').checked = t.chipCase !== false;
    $('#cw-twitchcolor').checked = t.useTwitchColor !== false;
    $('#cw-gem').checked = t.gem === true;
    $('#cw-msgbg').value = t.msgBg ?? '#141520';
    $('#cw-msgcolor').value = t.msgColor ?? '#a6a9d3';
    $('#cw-msgborder').value = t.msgBorder ?? '#6a6d98';
    $('#cw-msgbw').value = t.msgBorderWidth ?? 2;
    $('#cw-msgradius').value = t.msgRadius ?? 15;
    $('#cw-paper').checked = t.msgPaper === true;
    $('#cw-cbroad').value = t.colorBroadcaster ?? '#f1592a';
    $('#cw-cmod').value = t.colorModerator ?? '#edb872';
    $('#cw-cvip').value = t.colorVip ?? '#a672ed';
    $('#cw-ghost').checked = t.ghost === true;
    $('#cw-webs').checked = t.webs === true;
    $('#cw-substar').checked = t.subStar !== false;
    $('#cw-anim').value = t.animIn ?? 'scale'; // сервер уже проверил список
    cwExtraToForm(t);
    cwPreview();
    cwRenderSelect();
  } catch (e) { toast(e.message, true); }
}
cwLoad().catch(() => {});

// любое поле меняется → превью перерисовывается мгновенно
const CW_FIELDS = ['#cw-enabled', '#cw-limit', '#cw-hideafter', '#cw-hidecommands', '#cw-rolecolors', '#cw-pronouns', '#cw-ignored',
  '#cw-name', '#cw-x', '#cw-y', '#cw-maxw', '#cw-gap', '#cw-scale', '#cw-fontsize', '#cw-font',
  '#cw-chipbg', '#cw-chiptext', '#cw-chipradius', '#cw-case', '#cw-twitchcolor', '#cw-gem',
  '#cw-msgbg', '#cw-msgcolor', '#cw-msgborder', '#cw-msgbw', '#cw-msgradius', '#cw-paper',
  '#cw-cbroad', '#cw-cmod', '#cw-cvip', '#cw-ghost', '#cw-webs', '#cw-substar', '#cw-anim',
  '#cw-replies', '#cw-bttv', ...CW_NOTICES.filter(([k]) => k !== 'subbomb').map(([k]) => `#cw-n-${k}`), ...Object.values(CW_EXTRA).map(([id]) => id),
  ...CW_ROLES.flatMap(([r]) => [...CW_ROLE_COLORS, ['icon']].map(([k]) => `#cw-r-${r}-${k}`))];
for (const id of CW_FIELDS) {
  $(id)?.addEventListener('input', cwPreview);
  $(id)?.addEventListener('change', cwPreview);
}

// галка «виджет включён» сохраняется сразу (как у таймера) — не надо жать «Сохранить»
$('#cw-enabled').addEventListener('change', async () => {
  try {
    await putSettings({ chatWidget: { enabled: $('#cw-enabled').checked } });
    toast($('#cw-enabled').checked ? 'Чат-виджет включён 💬' : 'Чат-виджет выключен');
  } catch (e) { toast(e.message, true); }
});

$('#cw-save').addEventListener('click', async () => {
  try {
    await putSettings({ chatWidget: cwCurrent() });
    cwRenderSelect(); // активное имя могло смениться — подпись в селекте должна догнать
    toast('Чат-виджет сохранён 💬');
  } catch (e) { toast(e.message, true); }
});

// селект «тема»: выбор из библиотеки применяет её живьём (PUT theme → merge+pushCfg → /chat),
// действия — сохранить текущий дизайн под именем / удалить выбранную из библиотеки
$('#cw-theme-select')?.addEventListener('change', async () => {
  const sel = $('#cw-theme-select');
  const v = sel.value;
  sel.value = '__active__'; // сброс стрелки сразу — и повторный выбор, и выбор действия
  try {
    if (!v || v === '__active__') return;
    if (v === '__saveas__') {
      const name = (prompt('Сохранить текущую тему под именем (до 40 символов):') ?? '').trim().slice(0, 40);
      if (!name) { toast('Пустое имя — тема не сохранена', true); return; }
      if (cwThemes[name] && !confirm(`Тема «${name}» уже есть в библиотеке — перезаписать?`)) return;
      const st = await putSettings({ chatWidget: { themes: { ...cwThemes, [name]: cwCurrent().theme } } });
      cwThemes = { ...(st.chatWidget?.themes ?? {}) };
      cwSelName = name;
      cwRenderSelect();
      toast(`Тема „${name}” сохранена в библиотеку 💾`);
      return;
    }
    if (v === '__del__') {
      if (!cwSelName || !cwThemes[cwSelName]) { toast('Сначала выбери тему в списке', true); return; }
      if (!confirm(`Удалить тему «${cwSelName}» из библиотеки? Активная тема при этом останется.`)) return;
      const lib = { ...cwThemes };
      delete lib[cwSelName];
      const st = await putSettings({ chatWidget: { themes: lib } });
      cwThemes = { ...(st.chatWidget?.themes ?? {}) };
      cwSelName = '';
      cwRenderSelect();
      toast('Тема удалена из библиотеки 🗑');
      return;
    }
    if (v.startsWith('__preset__')) { // готовая тема → в поля конструктора, без сохранения: место и масштаб остаются свои
      const name = v.slice('__preset__'.length);
      const { x, y, maxWidth, scale, fontFamily } = cwCurrent().theme;
      cwThemeToForm({ ...CW_PRESETS[name], name, x, y, maxWidth, scale, fontFamily });
      cwPreviewSend(true);
      toast(`Тема „${name}” в конструкторе — понравилась, жми «💾 Сохранить»`);
      return;
    }
    if (!cwThemes[v]) return; // разделители/мусорное значение — ничего не делаем
    cwSelName = v;
    await putSettings({ chatWidget: { theme: JSON.parse(JSON.stringify(cwThemes[v])) } }); // копия из библиотеки
    await cwLoad(); // конструктор и превью — полями применённой темы (как у пресет-кнопки)
    toast(`Тема „${v}” применена`);
  } catch (e) { toast(e.message, true); }
});

// экспорт темы: файл в формате docs/CHAT-THEME-SPEC.md (обратно импортируется)
$('#cw-export').addEventListener('click', async () => {
  const data = { format: 'twitch-bot-chat-theme', version: 1, theme: cwCurrent().theme };
  // свои значки едут внутри файла: у другого человека их в папке нет
  const own = [...new Set(Object.values(data.theme.roles).map((r) => r.icon).filter((i) => /^file:/.test(i)))];
  if (own.length) {
    data.iconFiles = {};
    for (const icon of own) {
      try {
        const r = await fetch(`/chat-icon/${icon.slice(5)}`);
        if (!r.ok) throw new Error();
        data.iconFiles[icon] = await cwFileToBase64(await r.blob());
      } catch { toast('Один из своих значков не прочитался — в файле темы его не будет', true); }
    }
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `chat-theme-${(data.theme.name || 'theme').replace(/[^\w\-а-яё]+/gi, '_')}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('Тема скачана — файл совместим с импортом ⬇');
});

// импорт темы: файл → поля конструктора (Сохранить — отдельно, как обычно)
$('#cw-import-btn').addEventListener('click', () => $('#cw-import-file').click());
$('#cw-import-file').addEventListener('change', async () => {
  const file = $('#cw-import-file')?.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const j = JSON.parse(text);
    const theme = (j && j.theme && typeof j.theme === 'object') ? j.theme : j;
    if (!theme || typeof theme !== 'object') throw new Error('в файле нет темы');
    const t = { ...theme }; // сервер дорежет по лимитам при сохранении (normalizeTheme)
    if (t.roles && typeof t.roles === 'object') { // свои значки из файла → в папку бота
      const map = {};
      for (const [icon, b64] of Object.entries(j.iconFiles ?? {}).slice(0, 7)) {
        try { map[icon] = await cwUploadIcon(b64); } catch { /* битый значок — останется стандартный */ }
      }
      t.roles = Object.fromEntries(Object.entries(t.roles).map(([r, v]) => {
        const icon = String(v?.icon ?? '');
        const { icon: _drop, ...rest } = v ?? {};
        return [r, /^file:/.test(icon) ? (map[icon] ? { ...rest, icon: map[icon] } : rest) : { ...v }];
      }));
    }
    cwThemeToForm({ ...t, name: t.name ?? 'импортированная' });
    cwPreview();
    toast('Тема загружена в конструктор — жми «💾 Сохранить»');
  } catch (e) { toast(`Не получилось прочитать тему: ${e.message}`, true); }
  $('#cw-import-file').value = '';
});

// свой значок роли
function cwFileToBase64(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).replace(/^data:[^,]*,/, ''));
    fr.onerror = () => rej(new Error('файл не прочитался'));
    fr.readAsDataURL(blob);
  });
}
async function cwUploadIcon(b64) {
  const r = await api('/api/chat-icon', { method: 'POST', body: JSON.stringify({ data: b64 }) });
  if (r.error) throw new Error(r.error);
  return r.icon;
}
let cwIconRole = '';
$('#cw-roles-table').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cw-icon]');
  if (!b) return;
  cwIconRole = b.dataset.cwIcon;
  $('#cw-icon-file').click();
});
$('#cw-icon-file').addEventListener('change', async () => {
  const file = $('#cw-icon-file').files?.[0];
  $('#cw-icon-file').value = '';
  if (!file || !cwIconRole) return;
  try {
    if (file.size > 512 * 1024) throw new Error('Значок больше 512 КБ');
    cwSetIcon(cwIconRole, await cwUploadIcon(await cwFileToBase64(file)));
    $('#cw-icons').checked = true;
    cwPreview();
    toast('Значок загружен — не забудь «💾 Сохранить»');
  } catch (err) { toast(err.message, true); }
});

// тест-сообщения: уезжают на открытую страницу /chat
async function cwTest(role, extra = {}) {
  try {
    const r = await api('/api/actions/chattest', {
      method: 'POST',
      body: JSON.stringify({ role, user: $('#cw-test-user').value.trim() || 'Тест', text: $('#cw-test-text').value.trim(), ...extra }),
    });
    if (r.error) { toast(r.error, true); return; }
    toast('Тестовое сообщение отправлено — открой страницу /chat 📺');
  } catch (e) { toast(e.message, true); }
}
$('#cw-test-all').addEventListener('click', () => cwTest('all'));
$('#cw-test-sub').addEventListener('click', () => cwTest('sub'));
$('#cw-test-vip').addEventListener('click', () => cwTest('vip'));
$('#cw-test-mod').addEventListener('click', () => cwTest('mod'));
$('#cw-test-broad').addEventListener('click', () => cwTest('broadcaster'));
$('#cw-test-lead').addEventListener('click', () => cwTest('lead'));
$('#cw-test-artist').addEventListener('click', () => cwTest('artist'));
$('#cw-test-reply').addEventListener('click', () => cwTest('all', { reply: true }));
$('#cw-test-notices').addEventListener('click', (e) => { const b = e.target.closest('[data-cw-notice]'); if (b) cwTest('all', { notice: b.dataset.cwNotice }); });

// перерисовка при разворачивании секции (stage был нулевой ширины пока свёрнут)
(() => {
  const det = document.querySelector('details summary')?.closest('details');
  // все details с wh-stage/wod-stage/plp-stage/aso-stage внутри — слушаем toggle
  for (const d of document.querySelectorAll('details')) {
    d.addEventListener('toggle', () => {
      if (d.open) {
        requestAnimationFrame(() => {
          if ($('#wh-stage') && d.contains($('#wh-stage'))) whEdLoad(whOverlay);
          if ($('#wod-stage') && d.contains($('#wod-stage'))) wodEngine.rerender();
          if ($('#ov-stage') && d.contains($('#ov-stage'))) ovHydrate(window.__settings);
          if ($('#plp-stage') && d.contains($('#plp-stage'))) plpEngine.rerender();
          if ($('#aso-stage') && d.contains($('#aso-stage'))) asoEngine.rerender();
        });
      }
    });
  }
})();

// ⬆ Импорт .miuoverlay (MixItUp) или JSON — кнопка или перетащить файл
const COLOR_NAMES = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff',
  brown: '#a52a2a', lightcoral: '#f08080', lightblue: '#add8e6', lightgreen: '#90ee90',
  lightyellow: '#ffffe0', lightgray: '#d3d3d3', lightgrey: '#d3d3d3', darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9', orange: '#ffa500', yellow: '#ffff00', purple: '#800080',
  pink: '#ffc0cb', cyan: '#00ffff', magenta: '#ff00ff', gray: '#808080', grey: '#808080',
  gold: '#ffd700', silver: '#c0c0c0', crimson: '#dc143c', teal: '#008080', navy: '#000080',
  maroon: '#800000', olive: '#808000', lime: '#00ff00', aqua: '#00ffff', fuchsia: '#ff00ff',
  indigo: '#4b0082', violet: '#ee82ee', khaki: '#f0e68c', coral: '#ff7f50',
  salmon: '#fa8072', tomato: '#ff6347', hotpink: '#ff69b4', deeppink: '#ff1493',
  steelblue: '#4682b4', royalblue: '#4169e1', midnightblue: '#191970', forestgreen: '#228b22',
  seagreen: '#2e8b57', darkgreen: '#006400', darkred: '#8b0000', darkblue: '#00008b',
  darkviolet: '#9400d3', darkorange: '#ff8c00', darkcyan: '#008b8b', darkmagenta: '#8b008b',
};

function resolveColor(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('#')) return s;
  return COLOR_NAMES[s] ?? '';
}

function importMiuOverlay(text) {
  let j;
  try { j = JSON.parse(text); } catch { return { error: 'не смогла разобрать файл — это JSON?' }; }
  // MixItUp .miuoverlay: { Item: { Size, Outcomes, FontSize, FontName, FontColor, ... } }
  const item = j.Item ?? j;
  const outcomes = Array.isArray(item.Outcomes) ? item.Outcomes : [];
  if (!outcomes.length) return { error: 'в файле нет вариантов (Outcomes)' };

  const items = outcomes
    .filter((o) => o && String(o.Name || '').trim())
    .map((o) => ({
      label: String(o.Name).trim().slice(0, 60),
      weight: Math.max(1, Math.round(Number(o.Probability) || 10)),
      color: resolveColor(o.Color),
    }))
    .slice(0, 12);

  if (!items.length) return { error: 'все варианты пустые' };

  const size = Math.max(100, Math.min(800, Math.round(Number(item.Size) || 400)));
  const fontSize = Math.max(10, Math.min(60, Math.round(Number(item.FontSize) || 22)));
  // звук: путь вида "C:\...\WheelClick.mp3" — берём имя файла
  const soundPath = String(item.WheelClickSoundFilePath || '');
  const soundFile = soundPath ? soundPath.split(/[\\/]/).pop() : '';

  return {
    items,
    size,
    fontSize,
    soundFile,
    equalProb: Boolean(item.EqualProbabilityForOutcomes),
  };
}

/** Импорт OWE (Overlay Widget Editor): HTML-виджет рулетки — вытащить
 *  names/colors/probabilities/размер/звук так же, как их пишет наш экспорт. */
function importOweHtml(text) {
  const raw = String(text || '');
  if (!/<html/i.test(raw)) return { error: 'это не HTML-виджет OWE' };
  const pick = (re) => {
    const m = raw.match(re);
    return m ? m[1] : null;
  };
  // массив строк: names/outcomeNames, colors/outcomeColors; вероятности — probabilities
  const namesArr = pick(/(?:var|const|let)\s+(?:outcome)?names?\s*=\s*\[([^\]]*)\]/i);
  const colorsArr = pick(/(?:var|const|let)\s+(?:outcome)?colors?\s*=\s*\[([^\]]*)\]/i);
  const probsArr = pick(/(?:var|const|let)\s+(?:outcome)?probabilit(?:ies|y)\s*=\s*\[([^\]]*)\]/i);
  if (!namesArr && !probsArr) return { error: 'в файле нет вариантов (names/probabilities)' };
  const splitStr = (s) => (s ? s.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : []);
  const splitNum = (s) => (s ? s.split(',').map((x) => Number(x.trim())).filter((x) => Number.isFinite(x)) : []);
  const names = splitStr(namesArr);
  const colors = splitStr(colorsArr).map((c) => (/^#/.test(c) ? c : resolveColor(c)));
  const probs = splitNum(probsArr);
  if (!names.length) return { error: 'варианты пустые' };
  const items = names.slice(0, 12).map((label, i) => ({
    label: label.slice(0, 60),
    weight: Math.max(1, Math.round((probs[i] ?? 0) * 100)) || 10,
    color: colors[i] || '',
  }));
  const size = Math.max(100, Math.min(800, Math.round(Number(raw.match(/radius\s*=\s*(\d+)/)?.[1] ? raw.match(/radius\s*=\s*(\d+)/)[1] * 2 : 400))));
  const soundUrl = pick(/(?:var|const|let)\s+wheelClickSoundURL\s*=\s*"([^"]*)"/i) || '';
  const soundFile = soundUrl ? decodeURIComponent(soundUrl.split('/').pop() || '') : '';
  return { items, size, soundFile };
}

async function applyWheelImport(text, fileName) {
  // .miuoverlay/.json (MixItUp) — сначала; HTML-виджет — Overlay Widget Editor
  let r = null;
  if (/\.html?$/i.test(fileName) || /<html/i.test(String(text).slice(0, 200))) r = importOweHtml(text);
  else r = importMiuOverlay(text);
  if (r.error) { toast(`Импорт: ${r.error}`, true); return; }

  whItems = r.items;
  if (r.equalProb) {
    const w = Math.round(100 / r.items.length) || 10;
    for (const it of r.items) it.weight = w;
  }
  whOverlay.size = r.size;
  renderWheelItems();
  whEdLoad(whOverlay);
  if (r.soundFile) {
    await renderWheelSoundSelect(r.soundFile);
  }
  $('#wh-duration').value = whOverlay.duration ?? 8;
  toast(`Импортировано из ${fileName}: ${r.items.length} вариантов, размер ${r.size}px${r.soundFile ? `, звук: ${r.soundFile}` : ''} — не забудь Сохранить`);
}

// кнопка импорта
$('#wh-import-btn').addEventListener('click', () => $('#wh-import-file').click());
$('#wh-import-file').addEventListener('change', async () => {
  const file = $('#wh-import-file')?.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    await applyWheelImport(text, file.name);
  } catch (e) { toast(`Импорт: ${e.message}`, true); }
  $('#wh-import-file').value = '';
});

// drag&drop на секцию рулетки
(() => {
  const zone = $('#wh-import-btn')?.closest('.guide-body');
  if (!zone) return;
  zone.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  zone.addEventListener('dragenter', (e) => { e.preventDefault(); zone.style.outline = '2px dashed var(--accent)'; zone.style.outlineOffset = '4px'; });
  zone.addEventListener('dragleave', () => { zone.style.outline = ''; zone.style.outlineOffset = ''; });
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    zone.style.outline = ''; zone.style.outlineOffset = '';
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await applyWheelImport(text, file.name);
    } catch (err) { toast(`Импорт: ${err.message}`, true); }
  });
})();

loadWheel().catch(() => {});

// ---------------- музыка (заказы YouTube) ----------------

// YouTube-плеер в панели: превью без звука, состояние приезжает по SSE (та же шина, что у OBS-плеера)
let sgYt = null;
let sgYtWanted = null; // видео, которое хотим показать (пока API грузится)
let sgYtBooted = false;
let __songsPaused = false;

function sgEnsureYt() {
  if (sgYtBooted) return;
  sgYtBooted = true;
  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(tag);
  window.onYouTubeIframeAPIReady = () => {
    sgYt = new YT.Player('sg-player', {
      width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: () => {
          try { sgYt.mute(); } catch {}
          if (sgYtWanted) sgLoadVideo(sgYtWanted);
        },
      },
    });
  };
}

function sgLoadVideo(id) {
  sgYtWanted = id;
  if (!sgYt || !sgYt.loadVideoById) return;
  try {
    if (sgYt.getVideoData?.()?.video_id !== id) {
      sgYt.loadVideoById(id);
      sgYt.mute(); // в панели только превью — звук живёт в OBS-плеере
    }
  } catch {}
}

function sgPauseVideo() { try { sgYt?.pauseVideo?.(); } catch {} }
function sgPlayVideo() { try { sgYt?.playVideo?.(); } catch {} }
function sgStopVideo() {
  try { sgYt?.stopVideo?.(); sgYtWanted = null; sgYt?.mute?.(); } catch {} // после теста превью снова без звука
}

// применяется состояние плеера/очереди к вкладке (из /api/songs или живьём из SSE)
let __songsTesting = false;
function __sgApplyState(st) {
  if (!st) return;
  __songsPaused = Boolean(st.paused);
  __songsTesting = false; // «sr»-событие = реальный трек, теста больше нет
  sgPlaylistStatus(st.playlist);
  $('#sg-current').innerHTML = st.current
    ? `▶ <b>${esc(st.current.title)}</b> — ${st.current.playlist ? '📃 из плейлиста' : `заказал ${esc(st.current.byName || st.current.by)}`}${st.paused ? ' · <b>на паузе</b>' : ''}`
    : 'Ничего не играет';
  // очередь: текущий трек — первой строкой с пометкой «сейчас играет» (его нельзя
  // «убрать из очереди» — есть Скип), следующие — с позициями, как их называют
  // заказы в чате («в очереди на 1-м месте»), чтобы панель и чат не спорили
  const rows = [];
  if (st.current) {
    rows.push(`
    <tr class="sg-now-row" title="сейчас играет">
      <td>▶</td>
      <td class="cellresp"><span class="sg-title-link" data-id="${esc(st.current.id)}" title="клик — скопировать ссылку">${esc(st.current.title)}</span></td>
      <td class="cellname">${st.current.playlist ? '📃 плейлист' : `${sgDonMark(st.current)}${esc(st.current.byName || st.current.by)}`}</td>
      <td>
        <button class="act ghost sg-bl" data-id="${esc(st.current.id)}" data-title="${esc(st.current.title)}" title="в чёрный список (и скипнуть)">🚫</button>
      </td>
    </tr>`);
  }
  rows.push(...(st.queue ?? []).map((song, i) => `
    <tr data-index="${i}">
      <td>${i + 1}</td>
      <td class="cellresp"><span class="sg-title-link" data-id="${esc(song.id)}" title="клик — скопировать ссылку">${esc(song.title)}</span></td>
      <td class="cellname">${sgDonMark(song)}${esc(song.byName || song.by)}</td>
      <td>
        <button class="act ghost sg-bl" data-id="${esc(song.id)}" data-title="${esc(song.title)}" title="в чёрный список (и убрать из очереди)">🚫</button>
        <button class="act ghost sg-remove" title="убрать из очереди">🗑</button>
      </td>
    </tr>`));
  $('#sg-body').innerHTML = rows.join('')
    || '<tr><td colspan="4" class="hint">Очередь пуста — закажи трек или жми «🧪 Тест плеера»</td></tr>';

  // кнопка паузы меняет вид: играет → «⏸ Пауза» (ghost), на паузе → «▶ Продолжить» (акцент)
  const toggle = $('#sg-toggle');
  if (toggle) {
    toggle.textContent = __songsPaused ? '▶ Продолжить' : '⏸ Пауза';
    toggle.classList.toggle('ghost', !__songsPaused);
  }

  // громкость: обновляем, если юзер не тянет ползунок прямо сейчас
  const vol = $('#sg-volume');
  if (vol && document.activeElement !== vol) {
    vol.value = st.volume ?? 60;
    $('#sg-volume-val').textContent = String(st.volume ?? 60);
  }

  // превью-плеер повторяет состояние OBS-плеера (обычные треки — без звука; тест включает его сам)
  sgEnsureYt();
  try { sgYt?.mute?.(); } catch {}
  const placeholder = $('#sg-player-ph');
  if (st.current?.id) {
    if (placeholder) placeholder.classList.add('hidden');
    sgLoadVideo(st.current.id);
    if (__songsPaused) sgPauseVideo();
  } else {
    if (placeholder && !__songsTesting) placeholder.classList.remove('hidden');
    sgStopVideo();
  }
}

// живое зеркало: слушаем ту же SSE-шину, что и оверлей/плеер в OBS
const sgFeed = new EventSource('/overlay/feed');
sgFeed.onmessage = (m) => {
  try {
    const ev = JSON.parse(m.data);
    if (ev?.kind === 'srtest') {
      // команды плеера рулят и тестом: пауза/прод/стоп приходят сюда же
      if (ev.op === 'pause') { __songsPaused = true; sgPauseVideo(); }
      else if (ev.op === 'resume') { __songsPaused = false; sgPlayVideo(); }
      else if (ev.op === 'stop') { __songsTesting = false; sgStopVideo(); $('#sg-player-ph')?.classList.remove('hidden'); }
      else if (ev.op === 'play') { __songsTesting = true; sgPlayTest(ev); const ph = $('#sg-player-ph'); if (ph) ph.classList.add('hidden'); }
      return;
    }
    if (ev?.kind === 'sr') __sgApplyState(ev);
  } catch {}
};

// тест плеера: трек играет ЗДЕСЬ со звуком (громкость слайдера) и в OBS-плеере
function sgPlayTest(ev) {
  sgEnsureYt();
  if (ev?.id) sgLoadVideo(ev.id);
  try {
    if (sgYt?.unMute) {
      sgYt.unMute();
      sgYt.setVolume(Math.max(0, Math.min(100, Number($('#sg-volume')?.value) || 60)));
      sgYt.playVideo();
    }
  } catch {}
}

// ссылка плеера OBS не зависит от API — рисуем сразу при старте и из любой
// загрузки: пустое поле «ссылка для встраивания» = бот недоступен в момент,
// но адрес-то известен всегда (origin не меняется от здоровья сервера)
function sgPaintPlayerUrl() {
  const url = `${location.origin}/music`;
  const set = (id, prop, v) => { const e = document.getElementById(id); if (e) e[prop] = v; };
  set('music-url', 'textContent', url);
  set('music-url-field', 'value', url);
  set('music-open', 'href', url);
}
sgPaintPlayerUrl();

// режим «сервер недоступен»: панель затемняет форму музыки и честно пишет,
// что поля догрузятся сами — вместо пугающих ПУСТЫХ полей («настройки слетели?!»)
let sgSvcDown = false;
function sgSetSvcDown(v) {
  sgSvcDown = Boolean(v);
  const pane = document.getElementById('tab-songs');
  const hint = document.getElementById('sg-svc-hint');
  if (pane) pane.classList.toggle('svc-down', sgSvcDown);
  if (hint) hint.classList.toggle('hidden', !sgSvcDown);
}

async function loadSongsTab() {
  const st = await api('/api/songs');
  const s = (await api('/api/settings')).songs ?? {};
  sgPaintPlayerUrl();
  // ЗАПОЛНЕНИЕ ПО id — getElementById, не CSS-селектор. Регресс, который дважды
  // чинили вслепую: хелперы звали доллар-хелпер с голым 'sg-enabled' (без «#») —
  // это селектор ТЕГА, null, и молчаливый no-op. Форма оставалась ПУСТОЙ при живых
  // настройках, а «Сохранить» честно уносил пустоту на сервер поверх живых значений.
  // Теперь: 1) элементы ищем по id; 2) каждое присвоение проверяется read-back'ом —
  // если значение не легло, гидратация СЧИТАЕТСЯ НЕСОСТОЯВШЕЙСЯ и сейвы
  // остаются заблокированными (sgHydrated=false), пока форма не оживёт.
  const issues = [];
  const fill = (id, prop, v) => {
    const e = document.getElementById(id);
    if (!e) { issues.push(`${id}: элемента нет`); return; }
    if (document.activeElement?.id === id) return; // юзер печатает/тянет — не затираем
    e[prop] = v;
    if (String(e[prop]) !== String(v)) issues.push(`${id}: значение не легло`);
  };
  fill('sg-enabled', 'checked', Boolean(s.enabled));
  // длина — в минутах в панели, в секундах на сервере
  fill('sg-maxlen-min', 'value', Math.round((s.maxLenSec ?? 600) / 60));
  fill('sg-minviews', 'value', String(s.minViews ?? 0));
  fill('sg-template', 'value', String(s.nowTemplate ?? '♪ {title} — заказал {by}'));
  fill('sg-pl-reqfirst', 'checked', s.requestsOverPlaylist !== false);
  // правила заказов
  fill('sg-mode', 'value', String(s.requestMode ?? 'command'));
  fill('sg-reward-name', 'value', String(s.rewardName ?? ''));
  fill('sg-cmdname', 'value', String(s.commandName ?? 'ср'));
  fill('sg-refund-reject', 'checked', s.refundOnReject !== false);
  fill('sg-refund-limit', 'checked', s.refundOnLimit !== false);
  fill('sg-cd', 'value', String(Math.round((s.commandCooldown ?? 0) / 60)));
  fill('sg-peruser', 'value', String(s.perUser ?? 2));
  fill('sg-allowusers', 'value', (s.allowUsers ?? []).join(', '));
  fill('sg-don-enabled', 'checked', Boolean(s.donateEnabled));
  fill('sg-don-min', 'value', String(s.donateMinRub ?? 100));
  fill('sg-don-priority', 'checked', Boolean(s.donatePriority));
  document.querySelectorAll('.sg-role').forEach((cb) => { if (document.activeElement !== cb) cb.checked = (s.allow ?? []).includes(cb.value); });
  // не всё легло в форму — считаем гидрацию не состоявшейся: сейвы запрещены,
  // boot-retry продолжит попытки (никаких тихих полупустых форм)
  if (issues.length) throw new Error(`поля музыки не приняли значения: ${issues.join('; ')}`);
  sgSyncModeRows();
  renderBlacklist(s.blacklist ?? []);
  plpLoad(s.playerCfg, st);
  __sgApplyState(st);
  sgHydrated = true; // форма заполнена с сервера — сейвы разрешены
  sgSetSvcDown(false);
}

/** пометка заказа донатом в таблице очереди: 💰 сумма, ⚡ — приоритетный */
function sgDonMark(song) {
  if (!song?.donate) return '';
  return `<span title="заказ донатом${song.priority ? ', приоритетная очередь' : ''}">${song.priority ? '⚡' : ''}💰${esc(String(song.donate))}₽</span> `;
}

/** видимость полей зависит от способа заказов: награда — имя, команда — кулдаун;
 * 'both' («наградой и командой») включает оба канала — показываем оба поля */
function sgSyncModeRows() {
  const mode = $('#sg-mode').value;
  $('#sg-reward-row').classList.toggle('hidden', mode !== 'reward' && mode !== 'both');
  $('#sg-cd-row').classList.toggle('hidden', mode !== 'command' && mode !== 'both');
}
$('#sg-mode').addEventListener('change', sgSyncModeRows);

/** список чёрного списка: просмотр + копия ссылки + убрать из ЧС */
let blacklistCache = [];
function renderBlacklist(list) {
  blacklistCache = Array.isArray(list) ? list : [];
  const box = $('#sg-bl-list');
  if (!box) return;
  const n = blacklistCache.length;
  const cnt = $('#sg-bl-count');
  if (cnt) cnt.textContent = n ? `(${n})` : '';
  const search = $('#sg-bl-search');
  if (search) search.hidden = n < 6;
  const q = (search && !search.hidden ? search.value : '').trim().toLowerCase();
  // свежедобавленные — сверху
  const shown = blacklistCache.slice().reverse()
    .filter((x) => !q || String(x.title || '').toLowerCase().includes(q) || String(x.id || '').toLowerCase().includes(q));
  if (!n) { box.innerHTML = '<p class="hint keep">Пусто — заблокированных треков нет. Кнопка 🚫 в очереди добавляет их сюда одним кликом.</p>'; return; }
  if (!shown.length) { box.innerHTML = '<p class="hint keep">Ничего не нашлось.</p>'; return; }
  box.innerHTML = shown.map((x) => {
    const t = x.title || `youtu.be/${x.id}`;
    return `<div class="bl-row">
      <span class="bl-title" title="${esc(t)} — клик: скопировать ссылку" data-bl-copy="${esc(x.id)}">${esc(t)}</span>
      <button class="bl-del" data-id="${esc(x.id)}" title="убрать из чёрного списка">✕</button>
    </div>`;
  }).join('');
}
$('#sg-bl-search')?.addEventListener('input', () => renderBlacklist(blacklistCache));

$('#sg-bl-list').addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-bl-copy]');
  if (copy) {
    try { await navigator.clipboard.writeText(`https://youtu.be/${copy.dataset.blCopy}`); toast('Ссылка скопирована'); } catch {}
    return;
  }
  const del = e.target.closest('.bl-del');
  if (!del) return;
  try {
    await api('/api/songs', { method: 'POST', body: JSON.stringify({ op: 'blacklist-remove', id: del.dataset.id }) });
    toast('Убрано из чёрного списка');
    loadSongsTab();
  } catch (err) { toast(err.message, true); }
});

// вручную вставить ссылку в чёрный список
$('#sg-bl-add-btn').addEventListener('click', async () => {
  const url = $('#sg-bl-add').value.trim();
  if (!url) { toast('Вставь ссылку YouTube', true); return; }
  try {
    const r = await api('/api/songs', { method: 'POST', body: JSON.stringify({ op: 'blacklist-add', url }) });
    if (r.error) { toast(r.error, true); return; }
    $('#sg-bl-add').value = '';
    toast('Трек заблокирован 🚫');
    loadSongsTab();
  } catch (err) { toast(err.message, true); }
});
$('#sg-bl-add').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#sg-bl-add-btn').click(); });

$('#music-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#music-url-field').value); toast('Скопировано ✅'); }
  catch { $('#music-url-field').select(); toast('Выделила поле — Ctrl+C', true); }
});

// тумблер «музыка включена» применяется сразу (без «Сохранить»)
$('#sg-enabled').addEventListener('change', async () => {
  try {
    await putSettings({ songs: { enabled: $('#sg-enabled').checked } });
    toast($('#sg-enabled').checked ? 'Музыка включена 🎵' : 'Музыка выключена');
  } catch (e) { toast(e.message, true); }
});

$('#sg-save').addEventListener('click', async () => {
  if (!(await ensureSgHydrated())) { toast('Форма ещё не загрузилась с сервера — секунду', true); return; }
  try {
    await putSongsDiff({
      enabled: $('#sg-enabled').checked,
      maxLenSec: Math.round((Number($('#sg-maxlen-min').value) || 10) * 60),
      minViews: Math.max(0, Number($('#sg-minviews').value) || 0),
      volume: Number($('#sg-volume').value) || 0,
      nowTemplate: $('#sg-template').value,
    });
    toast('Настройки музыки сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

// ---------- 📃 плейлист стримера ----------
function sgPlaylistStatus(pl) {
  const el = $('#sg-pl-status');
  if (!el) return;
  if (!pl) { el.textContent = ''; return; }
  el.textContent = `${pl.active ? '▶ играет' : '⏹ выключен'}: «${pl.title}» — ${pl.count} трек(ов)${pl.shuffle ? ' · вперемешку' : ''}`;
  const shuf = $('#sg-pl-shuffle');
  if (shuf && document.activeElement !== shuf) shuf.checked = Boolean(pl.shuffle);
}

$('#sg-pl-start').addEventListener('click', async () => {
  const url = $('#sg-pl-url').value.trim();
  if (!url) { toast('Вставь ссылку на плейлист YouTube', true); return; }
  const btn = $('#sg-pl-start');
  btn.disabled = true;
  $('#sg-pl-status').textContent = '⏳ загружаю плейлист…';
  try {
    const r = await api('/api/actions/srplaylist', { method: 'POST', body: JSON.stringify({ url, shuffle: $('#sg-pl-shuffle').checked }) });
    toast(`📃 Плейлист «${r.title}»: ${r.count} трек(ов)`);
    $('#sg-pl-url').value = '';
    __sgApplyState(await api('/api/songs'));
  } catch (e) {
    toast(e.message, true);
    $('#sg-pl-status').textContent = '';
    api('/api/songs').then(__sgApplyState).catch(() => {});
  } finally { btn.disabled = false; }
});

$('#cw-7tv-refresh').addEventListener('click', async () => {
  try {
    const r = await api('/api/actions/seventvrefresh', { method: 'POST', body: '{}' });
    if (r.ok) toast(`7TV: ${r.count} смайликов обновлено`);
    else if (r.cached) toast(`7TV не ответил (${r.error}) — работаю по сохранённым ${r.cached}`, true);
    else toast(`7TV не ответил: ${r.error || 'нет связи'}`, true);
  } catch (e) { toast(e.message, true); }
});

$('#sg-pl-stop').addEventListener('click', async () => {
  try {
    await api('/api/actions/srplaylistoff', { method: 'POST', body: '{}' });
    toast('📃 Плейлист выключен — дальше только заказы');
    __sgApplyState(await api('/api/songs'));
  } catch (e) { toast(e.message, true); }
});

$('#sg-pl-reqfirst').addEventListener('change', async () => {
  if (!(await ensureSgHydrated())) { toast('Форма ещё не загрузилась с сервера — секунду', true); return; }
  try {
    await putSongsDiff({ requestsOverPlaylist: $('#sg-pl-reqfirst').checked });
    toast($('#sg-pl-reqfirst').checked ? 'Заказы зрителей — раньше плейлиста ✅' : 'Заказы и плейлист чередуются ✅');
  } catch (e) { toast(e.message, true); }
});

/**
 * Сохранение настроек музыки с диффом: сначала сверяем каждое поле со свежим
 * сервером и отправляем ТОЛЬКО реально изменённое. Убивает «сбросы»: мёртвая
 * гидратация или забытая вторая вкладка панели физически не может откатить
 * чужие поля — их значения совпадают с сервером и в патч не попадают.
 */
let sgHydrated = false; // форма заполнена с сервера (нельзя сейвить пустую форму)
async function ensureSgHydrated() {
  if (sgHydrated) return true;
  try { await loadSongsTab(); return sgHydrated; } catch { return false; }
}
async function putSongsDiff(patch) {
  const fresh = (await api('/api/settings')).songs ?? {};
  const out = {};
  for (const [k, v] of Object.entries(patch)) {
    const cur = fresh[k];
    const same = Array.isArray(v)
      ? (Array.isArray(cur) && JSON.stringify([...v].sort()) === JSON.stringify([...cur].sort()))
      : cur === v;
    if (!same) out[k] = v;
  }
  if (!Object.keys(out).length) { toast('Изменений нет — ничего не трогаю'); return; }
  await putSettings({ songs: out });
}

// правила заказов: способ, кулдаун, лимиты, доступ
$('#sg-order-save').addEventListener('click', async () => {
  if (!(await ensureSgHydrated())) { toast('Форма ещё не загрузилась с сервера — секунду', true); return; }
  const allow = [...document.querySelectorAll('.sg-role:checked')].map((cb) => cb.value);
  if (allow.includes('everyone')) allow.length = 0; // «все» = пустой список
  const allowUsers = $('#sg-allowusers').value.split(',').map((s) => s.trim()).filter(Boolean);
  try {
    await putSongsDiff({
      requestMode: $('#sg-mode').value,
      rewardName: $('#sg-reward-name').value.trim(),
      commandName: $('#sg-cmdname').value.trim(),
      refundOnReject: $('#sg-refund-reject').checked,
      refundOnLimit: $('#sg-refund-limit').checked,
      commandCooldown: Math.round((Number($('#sg-cd').value) || 0) * 60),
      perUser: Math.max(1, Number($('#sg-peruser').value) || 2),
      allow,
      allowUsers,
    });
    toast('Правила заказов сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

// 💰 музыка за донат: сумма и приоритетная очередь
$('#sg-don-save').addEventListener('click', async () => {
  if (!(await ensureSgHydrated())) { toast('Форма ещё не загрузилась с сервера — секунду', true); return; }
  try {
    await putSongsDiff({
      donateEnabled: $('#sg-don-enabled').checked,
      donateMinRub: Math.max(1, Math.round(Number($('#sg-don-min').value) || 100)),
      donatePriority: $('#sg-don-priority').checked,
    });
    toast('Музыка за донат сохранена ✅');
  } catch (e) { toast(e.message, true); }
});

// громкость: слайдер применяется сразу (дебаунс), без «Сохранить»
let sgVolTimer = null;
$('#sg-volume').addEventListener('input', () => {
  $('#sg-volume-val').textContent = $('#sg-volume').value;
  clearTimeout(sgVolTimer);
  sgVolTimer = setTimeout(async () => {
    try {
      await putSettings({ songs: { volume: Math.max(0, Math.min(100, Number($('#sg-volume').value) || 0)) } });
      toast(`Громкость плеера: ${$('#sg-volume').value}%`);
    } catch (e) { toast(e.message, true); }
  }, 500);
});

$('#sg-skip').addEventListener('click', async () => {
  try { await api('/api/actions/srnext', { method: 'POST', body: '{}' }); toast('Трек скипнут ⏭'); }
  catch (e) { toast(e.message, true); }
});

// пауза/продолжить — одна кнопка, вид зависит от состояния
$('#sg-toggle').addEventListener('click', () => {
  const op = __songsPaused ? 'resume' : 'pause';
  api('/api/actions/srcontrol', { method: 'POST', body: JSON.stringify({ op }) })
    .then(() => {
      __songsPaused = op === 'pause';
      // кнопку переворачиваем сразу; полное состояние приедет по SSE
      const toggle = $('#sg-toggle');
      toggle.textContent = __songsPaused ? '▶ Продолжить' : '⏸ Пауза';
      toggle.classList.toggle('ghost', !__songsPaused);
    })
    .catch((e) => toast(e.message, true));
});

$('#sg-stop').addEventListener('click', () => {
  if (!confirm('Остановить музыку и очистить очередь?')) return;
  api('/api/actions/srcontrol', { method: 'POST', body: JSON.stringify({ op: 'stop' }) }).then(() => loadSongsTab()).catch((e) => toast(e.message, true));
});
$('#sg-refresh').addEventListener('click', () => loadSongsTab().catch(() => {}));

// 🧪 тест плеера: первый раз в жизни — сюрприз 👀, дальше Bad Apple
$('#sg-test').addEventListener('click', async () => {
  try {
    const r = await api('/api/songs', { method: 'POST', body: JSON.stringify({ op: 'test' }) });
    if (r.error) { toast(r.error, true); return; }
    toast(r.first ? 'Тест запущен — смотри плеер 👀' : `Тест: ${r.title} 🍎`);
  } catch (e) { toast(e.message, true); }
});

// ---------------- 📐 редактор раскладки OBS-плеера (слои объектов) ----------------
// всё в px сцены OBS 1920×1080; превью честно масштабируется: k = width/1920.
// Рамка/магниты/история/копипаст/слои/хоткеи — движок editor-engine.js (как у
// рулетки/донат-алертов/шатаута); plp подключает только свои типы объектов

let plp = { objects: [] }; // objects — живой массив: движок держит ссылку

const PLP_TYPE_RU = { video: '📺 видео', marquee: '🎬 строка', backdrop: '🟪 подложка', image: '🖼 картинка' };

function plpNorm(raw) {
  const c = raw ?? {};
  if (Array.isArray(c.objects) && c.objects.length) {
    return {
      v: 2,
      objects: c.objects
        .filter((o) => o && ['video', 'marquee', 'backdrop', 'image'].includes(o.type))
        .map((o, i) => ({
          id: o.id || `${o.type}-${i}`,
          type: o.type,
          x: Number(o.x) || 0, y: Number(o.y) || 0,
          w: Math.max(20, Number(o.w) || 400), h: Math.max(20, Number(o.h) || 300),
          opacity: Math.max(0, Math.min(100, Number(o.opacity ?? 100))),
          z: Math.max(0, Math.min(30, Number(o.z ?? 1))),
          hideOnIdle: Boolean(o.hideOnIdle),
          image: String(o.image || ''),
          color: String(o.color || ''),
          radius: Math.max(0, Number(o.radius) || 0),
          fontSize: Math.max(10, Number(o.fontSize) || 22),
          fontFamily: String(o.fontFamily || '').slice(0, 80),
          speed: Math.max(5, Number(o.speed) || 30),
        })),
    };
  }
  // пусто/легаси → дефолт: микро-экран по центру + строка ниже
  const W = 320, H = 180;
  return {
    v: 2,
    objects: [
      { type: 'video', x: (1920 - W) / 2, y: (1080 - H) / 2, w: W, h: H, opacity: 100, z: 3, hideOnIdle: true },
      { type: 'marquee', x: 960 - 224, y: (1080 + H) / 2 + 12, w: 448, h: 38, opacity: 100, z: 4, hideOnIdle: true, color: '#ffffff', fontSize: 22, speed: 30 },
    ],
  };
}

function plpK() { const s = $('#plp-stage'); return s ? s.clientWidth / 1920 : 0.25; }

function plpMarqueeText() {
  const cur = window.__songsState?.current;
  const tpl = window.__settings?.songs?.nowTemplate || '♪ {title} — заказал {by}';
  if (cur) return (cur.playlist ? tpl.replace(/\s*(?:[—–\-|·(]\s*)?[^{}—–\-|·(]*\{by\}\)?/, '') : tpl)
    .replaceAll('{title}', cur.title || '')
    .replaceAll('{by}', cur.byName || cur.by || '')
    .replaceAll('{author}', cur.author || '');
  return '♪ так будет выглядеть бегущая строка — заказал кто-то';
}

const plpEngine = EditorEngine.create({
  stage: $('#plp-stage'),
  chips: $('#plp-objects'),
  props: $('#plp-props'),
  objects: plp.objects,
  k: plpK,
  onChange: () => editorDirtyOn('plp'), // №16: жест движка — черновик «грязный»
  hotkeyGate: () => $('#tab-songs')?.classList.contains('active'),
  pasteScheduler: deferEditorInternalPaste, // ctrl+v с картинкой из буфера важнее внутреннего
  chipText: (o) => `${PLP_TYPE_RU[o.type] ?? o.type}${o.type === 'image' && o.image ? ` · ${esc(o.image)}` : ''}`,
  types: {
    // 📺 видео: превью — обложка текущего трека, ресайз держит 16:9
    video: {
      label: '📺 видео',
      render: (o, div, api) => {
        div.style.borderRadius = `${Math.max(6, Math.round(o.w * 0.055)) * api.k()}px`;
        const cur = window.__songsState?.current;
        div.style.backgroundImage = cur?.id ? `url(https://i.ytimg.com/vi/${cur.id}/hqdefault.jpg)` : '';
      },
      resize: (o, s, dx) => { // 16:9 — форма не меняется
        o.w = Math.round(Math.max(20, Math.min(2500, s.w + dx)));
        o.h = Math.round(o.w * 9 / 16);
      },
      props: plpPropsPlain,
      bind: plpBindPlain,
    },
    // 🎬 бегущая строка: высота = кегль + 16, ширина тянется ручкой
    marquee: {
      label: '🎬 строка',
      render: (o, div, api) => {
        div.style.color = o.color || '#ffffff';
        div.style.fontSize = `${o.fontSize * api.k()}px`;
        if (o.fontFamily) div.style.fontFamily = o.fontFamily;
        const t = plpMarqueeText();
        div.innerHTML = `<div class="pl-track" style="animation-duration:${o.speed}s"><span>${esc(t)}</span><span>${esc(t)}</span></div>`;
      },
      resize: (o, s, dx) => { // ширина тянется, высота всегда = кегль + 16
        o.w = Math.round(Math.max(20, Math.min(2500, s.w + dx)));
        o.h = o.fontSize + 16;
      },
      props: (o) => plpPropsPlain(o) + `
        <label>строка <div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="plp-color" value="${esc(o.color || '#ffffff')}" /><span class="hint">шрифт</span><input type="number" id="plp-fs" min="10" max="60" value="${o.fontSize}" style="width:56px" /><span class="hint">круг, сек</span><input type="number" id="plp-speed" min="5" max="300" value="${o.speed}" style="width:56px" /></div></label>
        <label>семейство шрифта <div class="am-sound-row"><select id="plp-font" style="max-width:260px">${fontOptions(o.fontFamily)}</select></div></label>`,
      bind: (o, api) => {
        plpBindPlain(o, api);
        eeBindNum(api, '#plp-fs', (el) => { o.fontSize = Math.max(10, Number(el.value) || 22); o.h = o.fontSize + 16; });
        eeBindNum(api, '#plp-speed', (el) => { o.speed = Math.max(5, Number(el.value) || 30); });
        $('#plp-color')?.addEventListener('input', () => { o.color = $('#plp-color').value; api.renderOnly(); });
        $('#plp-color')?.addEventListener('change', () => api.rerender());
        $('#plp-font')?.addEventListener('change', () => { o.fontFamily = $('#plp-font').value; api.rerender(); });
      },
    },
    // 🟪 подложка: цвет или картинка-фон
    backdrop: {
      label: '🟪 подложка',
      render: (o, div, api) => {
        div.style.borderRadius = `${o.radius * api.k()}px`;
        if (o.image) {
          div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
        } else {
          const m = String(o.color || '#0c0a19').match(/^#?([0-9a-f]{6})$/i);
          div.style.backgroundColor = m
            ? `rgba(${parseInt(m[1].slice(0, 2), 16)}, ${parseInt(m[1].slice(2, 4), 16)}, ${parseInt(m[1].slice(4, 6), 16)}, 1)`
            : (o.color || '#0c0a19');
        }
      },
      props: (o) => plpPropsPlain(o) + plpLookRows(o, true),
      bind: (o, api) => { plpBindPlain(o, api); plpBindLook(o, api, true); },
    },
    // 🖼 картинка-декор
    image: {
      label: '🖼 картинка',
      render: (o, div, api) => {
        div.style.borderRadius = `${o.radius * api.k()}px`;
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
      },
      props: (o) => plpPropsPlain(o) + plpLookRows(o, false),
      bind: (o, api) => { plpBindPlain(o, api); plpBindLook(o, api, false); },
    },
  },
});

// общие поля пропсов plp: прозрачность, «прятать в простое», грань (слой/удаление добавит движок)
function plpPropsPlain(o) {
  return `
    <label>прозрачность<div class="am-sound-row"><input type="range" id="plp-op" min="0" max="100" value="${o.opacity}" /><span class="hint" id="plp-op-val">${o.opacity}%</span></div></label>
    <label>грань (обводка)<div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="plp-b2color" value="${esc(o.borderColor || '#8b5cf6')}" /><span class="hint">толщ</span><input type="range" id="plp-bw" min="0" max="12" value="${o.borderWidth ?? 0}" style="width:90px" /><span class="hint" id="plp-bw-val">${o.borderWidth ?? 0}px</span></div></label>
    <p class="hint">размер — ручкой ↘ в превью</p>
    <label class="hint"><input type="checkbox" id="plp-idle" ${o.hideOnIdle ? 'checked' : ''} /> прятать, когда ничего не играет</label>`;
}
function plpBindPlain(o, api) {
  eeBindNum(api, '#plp-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#plp-op-val', (el) => `${el.value}%`);
  eeBindNum(api, '#plp-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#plp-bw-val', (el) => `${el.value}px`);
  $('#plp-b2color')?.addEventListener('input', () => { o.borderColor = $('#plp-b2color').value; api.renderOnly(); });
  $('#plp-b2color')?.addEventListener('change', () => api.rerender());
  $('#plp-idle')?.addEventListener('change', () => { o.hideOnIdle = $('#plp-idle').checked; }); // видно только на стриме — превью не трогаем
}
// поля «вида» у подложки/картинки: углы, цвет (подложка), файл
function plpLookRows(o, withColor) {
  return `
    <label>вид <div class="am-sound-row"><span class="hint">углы</span><input type="number" id="plp-radius" min="0" max="120" value="${o.radius}" style="width:56px" />${withColor ? `<span class="hint">цвет</span><input type="color" id="plp-bcolor" value="${esc(o.color || '#0c0a19')}" />` : ''}</div></label>
    <label>картинка <select id="plp-img"></select></label>
    <div class="am-sound-row"><input type="file" id="plp-img-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" style="max-width:220px" /><button class="act ghost" id="plp-img-up" title="загрузить и поставить сюда">⬆</button></div>`;
}
function plpBindLook(o, api, withColor) {
  eeBindNum(api, '#plp-radius', (el) => { o.radius = Math.max(0, Math.min(120, Number(el.value) || 0)); });
  if (withColor) {
    $('#plp-bcolor')?.addEventListener('input', () => { o.color = $('#plp-bcolor').value; api.renderOnly(); });
    $('#plp-bcolor')?.addEventListener('change', () => api.rerender());
  }
  const imgSel = $('#plp-img');
  if (!imgSel) return;
  api('/api/media').then(({ files }) => {
    const images = files.filter((f) => ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'].includes(fileExt(f)));
    imgSel.innerHTML = ['<option value="">— не задано —</option>',
      ...images.map((f) => `<option value="${esc(f)}" ${o.image === f ? 'selected' : ''}>${esc(f)}</option>`)].join('');
  }).catch(() => {});
  imgSel.addEventListener('change', () => { api.push(); o.image = imgSel.value; api.rerender(); });
  $('#plp-img-up')?.addEventListener('click', async () => {
    const file = $('#plp-img-file')?.files?.[0];
    if (!file) { toast('Сначала выбери картинку', true); return; }
    try {
      const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      o.image = file.name;
      toast('Картинка загружена и поставлена на элемент ✅');
      api.rerender();
    } catch (e) { toast(e.message, true); }
  });
}

// ---------- тулбар редактора ----------
$('#plp-skip').addEventListener('click', async () => {
  try { await api('/api/actions/srnext', { method: 'POST', body: '{}' }); toast('Трек скипнут ⏭'); }
  catch (e) { toast(e.message, true); }
});
$('#plp-toggle').addEventListener('click', () => {
  const op = __songsPaused || window.__songsState?.paused ? 'resume' : 'pause';
  api('/api/actions/srcontrol', { method: 'POST', body: JSON.stringify({ op }) })
    .then(() => { __songsPaused = op === 'pause'; const b = $('#plp-toggle'); b.textContent = __songsPaused ? '▶' : '⏸'; })
    .catch((e) => toast(e.message, true));
});

// вставка картинки из системного буфера (скриншот) — в центр сцены,
// снимок ДО мутации: ctrl+z снимает и вставку
function plpInsertClipboardImage(name) {
  const zMax = Math.max(0, ...plp.objects.map((o) => o.z));
  plpEngine.push();
  plp.objects.push({ id: `image-${Date.now()}`, type: 'image', x: 660, y: 340, w: 600, h: 400, opacity: 100, z: zMax + 1, hideOnIdle: false, image: name, radius: 0 });
  plpEngine.rerender();
  plpEngine.select(plp.objects.length - 1);
}

$('#plp-add-image').addEventListener('click', () => $('#plp-image-file').click());
$('#plp-image-file').addEventListener('change', async () => {
  const file = $('#plp-image-file')?.files?.[0];
  if (!file) return;
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    const zMax = Math.max(0, ...plp.objects.map((o) => o.z));
    plpEngine.push();
    plp.objects.push({ id: `image-${Date.now()}`, type: 'image', x: 660, y: 340, w: 600, h: 400, opacity: 100, z: zMax + 1, hideOnIdle: false, image: file.name, radius: 0 });
    $('#plp-image-file').value = '';
    plpEngine.rerender();
    plpEngine.select(plp.objects.length - 1);
    toast('Элемент добавлен — двигай его в превью 🖼');
  } catch (e) { toast(e.message, true); }
});

// ⬇ SVG-шаблон: зоны всех объектов с честными размерами
$('#plp-template').addEventListener('click', () => {
  const colors = { video: '#22c55e', marquee: '#eab308', backdrop: '#8b5cf6', image: '#38bdf8' };
  const shapes = plp.objects.map((o) => `
  <rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="none" stroke="${colors[o.type]}" stroke-width="4" stroke-dasharray="14 8" rx="${o.radius}"/>
  <text x="${o.x + 8}" y="${Math.max(20, o.y - 8)}" fill="${colors[o.type]}" font-size="22" font-family="sans-serif">${PLP_TYPE_RU[o.type]} ${o.w}×${o.h} px, слой ${o.z}</text>`).join('');
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <title>Шаблон оверлея плеера музыки</title>
  ${shapes}
</svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'player-template.svg';
  a.click();
  URL.revokeObjectURL(url);
  toast('Шаблон скачан: зоны всех объектов с их размерами');
});

$('#plp-save').addEventListener('click', async () => {
  try {
    await putSettings({ songs: { playerCfg: { v: 2, objects: plp.objects } } });
    editorDirtyOff('plp'); // черновик стал сохранением (№16)
    toast('Раскладка сохранена — открытый плеер в OBS обновится сразу ✅');
  } catch (e) { toast(e.message, true); }
});

function plpLoad(cfg, songsState) {
  const n = plpNorm(cfg);
  plp.objects.length = 0; // массив не меняем на новый — движок держит ссылку
  plp.objects.push(...n.objects);
  window.__songsState = songsState ?? null;
  // скрытая вкладка: stage нулевой ширины — превью не рисуем, перерисует хук вкладки
  const st = $('#plp-stage');
  if (st && st.clientWidth > 0 && st.offsetParent) {
    plpEngine.rerender();
    plpEngine.select(0);
  }
}

// ---------------- 📺 редактор оверлей-виджета шатаута (аватар + текст) ----------------
// движок (рамка/магниты/история/копипаст/слои/хоткеи) — editor-engine.js, как у
// рулетки и донат-алертов; aso подключает только СВОИ типы объектов.
// Специфика: resize аватара держит квадрат (h=w), подписи чипов с именем картинки

let aso = { objects: [], duration: 8 }; // objects — живой массив: движок держит ссылку
const ASO_TYPE_RU = { avatar: '👤 аватар', banner: '🏞 баннер', text: '📝 текст', backdrop: '🟪 подложка', image: '🖼 картинка' };

function asoDefault() {
  // базовый шаблон (отредактирован стримером): подложка + круглая аватарка + текст ниже
  return [
    { id: 'backdrop-0', type: 'backdrop', x: 680, y: 280, w: 560, h: 260, opacity: 100, z: 1, color: '#0c0a19', radius: 20, image: '' },
    { id: 'avatar-0', type: 'avatar', x: 880, y: 330, w: 160, h: 160, opacity: 100, z: 3, radius: 80 },
    { id: 'text-0', type: 'text', x: 705, y: 540, w: 510, h: 194, opacity: 100, z: 4, color: '#ffffff', fontSize: 26, radius: 0 },
  ];
}

function asoNorm(raw) {
  const c = raw ?? {};
  const objects = (Array.isArray(c.objects) && c.objects.length
    ? c.objects.filter((o) => o && ['avatar', 'banner', 'text', 'backdrop', 'image'].includes(o.type))
    : asoDefault())
    .map((o, i) => ({
      id: o.id || `${o.type}-${i}`,
      type: o.type,
      x: Number(o.x) || 0, y: Number(o.y) || 0,
      w: Math.max(20, Number(o.w) || 300), h: Math.max(20, Number(o.h) || 300),
      opacity: Math.max(0, Math.min(100, Number(o.opacity ?? 100))),
      z: Math.max(0, Math.min(30, Number(o.z ?? 1))),
      image: String(o.image || ''),
      color: String(o.color || ''),
      radius: Math.max(0, Number(o.radius) || 0),
      fontSize: Math.max(10, Number(o.fontSize) || 22),
      fontFamily: String(o.fontFamily || '').slice(0, 80),
    }));
  return {
    v: 1,
    objects,
    duration: Math.max(2, Math.min(60, Number(c.duration) || 8)),
  };
}

function asoK() { const s = $('#aso-stage'); return s ? s.clientWidth / 1920 : 0.25; }

// превью раскладки — на тебе самой: твой ник, аватарка и баннер с твоего канала (для наглядности)
function asoPreviewLogin() {
  const st = window.__state;
  return String(st?.broadcaster?.login || st?.config?.channels?.[0] || '').toLowerCase().replace(/^@/, '');
}
function asoText() {
  const tpl = window.__settings?.autoShoutouts?.defaultTemplate || 'Стример {target} у нас в чате! Поддержим: twitch.tv/{target_login} ❤️';
  const login = asoPreviewLogin();
  if (!login) return tpl;
  return tpl.replaceAll('{target}', login).replaceAll('{target_login}', login)
    .replaceAll('{user}', login).replaceAll('{channel}', login);
}
// картинка с канала в мок объекта; нет логина/картинки — остаётся смайлик-заглушка
function asoChannelPic(div, kind, fallback, api, o) {
  const login = asoPreviewLogin();
  const showFallback = () => {
    div.style.backgroundImage = '';
    div.innerHTML = fallback;
    div.style.alignItems = 'center';
    div.style.justifyContent = 'center';
    div.style.fontSize = `${Math.min(o.w, o.h) * api.k() * 0.5}px`;
  };
  if (!login) { showFallback(); return; }
  const url = `/api/avatar?login=${encodeURIComponent(login)}${kind === 'banner' ? '&kind=banner' : ''}`;
  div.innerHTML = '';
  div.style.backgroundImage = `url("${url}")`;
  div.style.backgroundSize = 'cover';
  div.style.backgroundPosition = 'center';
  // проверка, что картинка вообще есть (баннера у канала может не быть)
  const probe = new Image();
  probe.onerror = () => { if (div.isConnected) showFallback(); };
  probe.src = url;
}

// фокус-гарды полей: общий хелпер eeBindNum живёт рядом с deferEditorInternalPaste

const asoEngine = EditorEngine.create({
  stage: $('#aso-stage'),
  chips: $('#aso-objects'),
  props: $('#aso-props'),
  objects: aso.objects,
  k: asoK,
  onChange: () => editorDirtyOn('aso'), // №16: жест движка — черновик «грязный»
  hotkeyGate: () => $('#tab-autoso')?.classList.contains('active')
    && Boolean(document.getElementById('aso-stage')?.closest('details')?.open),
  pasteScheduler: deferEditorInternalPaste, // ctrl+v с картинкой из буфера важнее внутреннего
  chipText: (o) => `${ASO_TYPE_RU[o.type] ?? o.type}${o.type === 'image' && o.image ? ` · ${esc(o.image)}` : ''}`,
  propsHint: '<p class="hint">На стриме виджет всплывает при шатауте и исчезает сам.</p>',
  types: {
    // 👤 аватар: круглый мок, растягивается квадратом
    avatar: {
      label: '👤 аватар',
      render: (o, div, api) => asoMockBase(o, div, api, () => {
        div.style.backgroundColor = 'rgba(139, 92, 246, .25)';
        asoChannelPic(div, 'avatar', '🧑', api, o);
      }),
      resize: (o, s, dx) => { // аватар — всегда квадрат (h = w), как в самописном aso
        o.w = Math.round(Math.max(20, Math.min(2500, s.w + dx)));
        o.h = o.w;
      },
      props: (o) => asoPropsPlain(o),
      bind: (o, api) => asoCommonBind(o, api),
    },
    // 🏞 баннер профиля: мок-плашка
    banner: {
      label: '🏞 баннер',
      render: (o, div, api) => asoMockBase(o, div, api, () => {
        div.style.backgroundColor = 'rgba(139, 92, 246, .18)';
        asoChannelPic(div, 'banner', '🏞', api, o);
      }),
      props: (o) => asoPropsPlain(o),
      bind: (o, api) => asoCommonBind(o, api),
    },
    // 📝 текст шатаута
    text: {
      label: '📝 текст',
      render: (o, div, api) => asoMockBase(o, div, api, () => {
        div.style.color = o.color || '#ffffff';
        div.style.fontSize = `${o.fontSize * api.k()}px`;
        if (o.fontFamily) div.style.fontFamily = o.fontFamily;
        div.style.fontWeight = '700';
        div.style.alignItems = 'center';
        div.style.overflow = 'hidden';
        div.style.whiteSpace = 'pre-wrap';
        div.textContent = asoText();
      }),
      props: asoPropsText,
      bind: (o, api) => {
        asoCommonBind(o, api);
        eeBindNum(api, '#aso-fs', (el) => { o.fontSize = Math.max(10, Number(el.value) || 22); });
        $('#aso-font')?.addEventListener('change', () => { o.fontFamily = $('#aso-font').value; api.rerender(); });
        $('#aso-color')?.addEventListener('input', () => { o.color = $('#aso-color').value; api.renderOnly(); });
      },
    },
    // 🟪 подложка: цвет или картинка-фон
    backdrop: {
      label: '🟪 подложка',
      render: (o, div, api) => asoMockBase(o, div, api, () => {
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
        else div.style.backgroundColor = o.color || '#0c0a19';
      }),
      props: (o) => asoPropsWithImage(o, true),
      bind: (o, api) => { asoCommonBind(o, api); asoBindImage(o, api, true); },
    },
    // 🖼 картинка-декор
    image: {
      label: '🖼 картинка',
      render: (o, div, api) => asoMockBase(o, div, api, () => {
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
      }),
      props: (o) => asoPropsWithImage(o, false),
      bind: (o, api) => { asoCommonBind(o, api); asoBindImage(o, api, false); },
    },
  },
});

// мок-основа всех объектов aso: радиус + центрующий флекс (общая у самописного
// предка: каждый тип дописывает своё через fill)
function asoMockBase(o, div, api, fill) {
  const kk = api.k();
  div.style.borderRadius = `${o.radius * kk}px`;
  div.style.display = 'flex';
  fill();
}

// общие поля пропсов: прозрачность, закругление, грань (движок добавит слой/удаление)
function asoTailRows(o) {
  const row = (label, html) => `<label>${label}<div class="am-sound-row">${html}</div></label>`;
  return `
    <p class="hint">размер — ручкой ↘ в превью</p>
    ${row('закругление', `<input type="number" id="aso-radius" min="0" max="120" value="${o.radius}" style="width:56px" />`)}
    ${row('грань (обводка)', `<span class="hint">цвет</span><input type="color" id="aso-b2color" value="${esc(o.borderColor || '#8b5cf6')}" /><span class="hint">толщ</span><input type="range" id="aso-bw" min="0" max="12" value="${o.borderWidth ?? 0}" style="width:90px" /><span class="hint" id="aso-bw-val">${o.borderWidth ?? 0}px</span>`)}`;
}
function asoOpacityRow(o) {
  return `<label>прозрачность<div class="am-sound-row"><input type="range" id="aso-op" min="0" max="100" value="${o.opacity}" /><span class="hint" id="aso-op-val">${o.opacity}%</span></div></label>`;
}
function asoPropsPlain(o) {
  return asoOpacityRow(o) + asoTailRows(o);
}
function asoPropsText(o) {
  return asoOpacityRow(o) + `
    <label>текст <div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="aso-color" value="${esc(o.color || '#ffffff')}" /><span class="hint">шрифт</span><input type="number" id="aso-fs" min="10" max="60" value="${o.fontSize}" style="width:56px" /></div></label>
    <label>семейство шрифта <div class="am-sound-row"><select id="aso-font" style="max-width:260px">${fontOptions(o.fontFamily)}</select></div></label>`
    + asoTailRows(o);
}
function asoPropsWithImage(o, withColor) {
  return asoOpacityRow(o) + asoTailRows(o) + `
    ${withColor ? `<label>цвет <input type="color" id="aso-bcolor" value="${esc(o.color || '#0c0a19')}" /></label>` : ''}
    <label>картинка <select id="aso-img"></select></label>
    <div class="am-sound-row"><input type="file" id="aso-img-file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" style="max-width:220px" /><button class="act ghost" id="aso-img-up">⬆</button></div>`;
}

// слушатели общих полей (прозрачность/закругление/грань) + контекстных картинок
function asoCommonBind(o, api) {
  eeBindNum(api, '#aso-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#aso-op-val', (el) => `${el.value}%`);
  eeBindNum(api, '#aso-radius', (el) => { o.radius = Math.max(0, Math.min(120, Number(el.value) || 0)); });
  eeBindNum(api, '#aso-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#aso-bw-val', (el) => `${el.value}px`);
  $('#aso-b2color')?.addEventListener('input', () => { o.borderColor = $('#aso-b2color').value; api.renderOnly(); });
  $('#aso-b2color')?.addEventListener('change', () => api.rerender());
}
function asoBindImage(o, api, withColor) {
  if (withColor) {
    $('#aso-bcolor')?.addEventListener('input', () => { o.color = $('#aso-bcolor').value; api.renderOnly(); });
    $('#aso-bcolor')?.addEventListener('change', () => api.rerender());
  }
  const imgSel = $('#aso-img');
  if (!imgSel) return;
  api('/api/media').then(({ files }) => {
    const images = files.filter((f) => ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'].includes(fileExt(f)));
    imgSel.innerHTML = ['<option value="">— не задано —</option>',
      ...images.map((f) => `<option value="${esc(f)}" ${o.image === f ? 'selected' : ''}>${esc(f)}</option>`)].join('');
  }).catch(() => {});
  imgSel.addEventListener('change', () => { api.push(); o.image = imgSel.value; api.rerender(); });
  $('#aso-img-up')?.addEventListener('click', async () => {
    const file = $('#aso-img-file')?.files?.[0];
    if (!file) { toast('Сначала выбери картинку', true); return; }
    try {
      const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      api.push();
      o.image = file.name;
      toast('Картинка загружена ✅');
      api.rerender();
    } catch (e) { toast(e.message, true); }
  });
}

// хоткеи (ctrl+z/y/c/x/v), history, копипаст, рамка, магниты, чипсы, слои, удаление —
// всё в движке: hotkeyGate выше пускает их только на вкладке «Автошатауты» в развёрнутой секции

// ---------- тулбар виджета ----------
$('#aso-widget-test').addEventListener('click', async () => {
  try {
    await api('/api/actions/soshouttest', { method: 'POST', body: '{}' });
    toast('Тестовый шатаут отправлен — смотри оверлей (страница должна быть открыта)');
  } catch (e) { toast(e.message, true); }
});
$('#aso-widget-addbanner').addEventListener('click', () => {
  asoEngine.push();
  const zMax = Math.max(0, ...aso.objects.map((o) => o.z));
  aso.objects.push({ id: `banner-${Date.now()}`, type: 'banner', x: 680, y: 180, w: 560, h: 90, opacity: 100, z: zMax + 1, radius: 16 });
  asoEngine.rerender();
  asoEngine.select(aso.objects.length - 1);
  toast('Баннер добавлен: на стриме в него ляжет баннер канала человека 🏞');
});
// вставка картинки из системного буфера — в центр сцены; снимок ДО мутации (ctrl+z снимает вставку)
function asoInsertClipboardImage(name) {
  const zMax = Math.max(0, ...aso.objects.map((o) => o.z));
  asoEngine.push();
  aso.objects.push({ id: `image-${Date.now()}`, type: 'image', x: 700, y: 350, w: 500, h: 320, opacity: 100, z: zMax + 1, image: name, radius: 0 });
  asoEngine.rerender();
  asoEngine.select(aso.objects.length - 1);
}

$('#aso-widget-add').addEventListener('click', () => $('#aso-image-file').click());
$('#aso-image-file').addEventListener('change', async () => {
  const file = $('#aso-image-file')?.files?.[0];
  if (!file) return;
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    const zMax = Math.max(0, ...aso.objects.map((o) => o.z));
    asoEngine.push();
    aso.objects.push({ id: `image-${Date.now()}`, type: 'image', x: 700, y: 350, w: 500, h: 320, opacity: 100, z: zMax + 1, image: file.name, radius: 0 });
    $('#aso-image-file').value = '';
    asoEngine.rerender();
    asoEngine.select(aso.objects.length - 1);
    toast('Элемент добавлен 🖼');
  } catch (e) { toast(e.message, true); }
});
$('#aso-widget-save').addEventListener('click', async () => {
  try {
    await putSettings({ shoutoutOverlay: { v: 1, duration: Number($('#aso-duration').value) || 10, objects: aso.objects } });
    editorDirtyOff('aso'); // черновик стал сохранением (№16)
    toast('Раскладка виджета шатаута сохранена ✅');
  } catch (e) { toast(e.message, true); }
});
// тумблер «плашка шатаута на /overlay» — применяется сразу (без «Сохранить»);
// сервер пушит socfg в оверлей, тот гасит/будит виджет в живую
$('#aso-widget-enabled').addEventListener('change', async () => {
  try {
    await putSettings({ shoutoutOverlay: { enabled: $('#aso-widget-enabled').checked } });
    toast($('#aso-widget-enabled').checked ? 'Виджет шатаута включён 📣' : 'Виджет шатаута скрыт с оверлея (шатауты в чате живут)');
  } catch (e) { toast(e.message, true); }
});
$('#aso-widget-reset').addEventListener('click', () => {
  asoEngine.push();
  aso.objects.length = 0; // массив не меняем на новый — движок держит ссылку
  aso.objects.push(...asoDefault());
  asoEngine.rerender();
  asoEngine.select(0);
  toast('Дефолтная раскладка (не забудь сохранить)');
});

function asoLoad(cfg) {
  const n = asoNorm(cfg);
  aso.objects.length = 0; // движок держит ссылку на массив — только мутация in-place
  aso.objects.push(...n.objects);
  aso.duration = n.duration;
  $('#aso-duration').value = aso.duration;
  // тумблер «плашка шатаута на /overlay»: та же правда, что галка «📣 шатаут-виджет»
  // в карточке «Виджеты на оверлее» (старые сохранёнки без поля = включён)
  $('#aso-widget-enabled').checked = cfg?.enabled !== false;
  // скрытая вкладка/секция: stage нулевой ширины — превью не рисуем; перерисует
  // хук открытия вкладки/секции (как whEdLoad у рулетки)
  const st = $('#aso-stage');
  if (st && st.clientWidth > 0 && st.offsetParent) {
    asoEngine.rerender();
    asoEngine.select(0);
  }
}

$('#sg-body').addEventListener('click', async (e) => {
  // клик по названию — скопировать ссылку на трек
  const link = e.target.closest('.sg-title-link');
  if (link) {
    try { await navigator.clipboard.writeText(`https://youtu.be/${link.dataset.id}`); toast('Ссылка на трек скопирована 🔗'); } catch {}
    return;
  }
  // 🚫 — в чёрный список одним нажатием (сервер сам выкинет трек из очереди)
  const bl = e.target.closest('.sg-bl');
  if (bl) {
    if (!confirm(`Заблокировать трек «${bl.dataset.title || bl.dataset.id}»? Он исчезнет из очереди, и его больше нельзя заказать.`)) return;
    try {
      const r = await api('/api/songs', { method: 'POST', body: JSON.stringify({ op: 'blacklist-add', url: bl.dataset.id }) });
      if (r.error) { toast(r.error, true); return; }
      toast('Трек заблокирован 🚫');
      loadSongsTab();
    } catch (err) { toast(err.message, true); }
    return;
  }
  const row = e.target.closest('tr[data-index]');
  if (!row || !e.target.classList.contains('sg-remove')) return;
  try {
    await api('/api/songs', { method: 'POST', body: JSON.stringify({ op: 'remove', index: Number(row.dataset.index) }) });
    toast('Убрано из очереди');
    loadSongsTab();
  } catch (err) { toast(err.message, true); }
});

// ---------------- прокси (под-вкладка в Настройках) ----------------

async function loadProxySettings() {
  const p = (await api('/api/settings')).proxy ?? {};
  // под-вкладка «🌐 Прокси»
  const c = p.core ?? {};
  $('#px-enabled').checked = Boolean(p.enabled) && p.type !== 'socks5' && !['singbox', 'xray'].includes(p.type);
  $('#px-url').value = p.url ?? '';
  $('#px-socks-enabled').checked = Boolean(p.enabled) && p.type === 'socks5';
  $('#px-socks-host').value = p.socksHost ?? '';
  $('#px-socks-port').value = p.socksPort ?? 1080;
  $('#px-socks-user').value = p.socksUser ?? '';
  $('#px-socks-pass').value = p.socksPass ?? '';
  $('#px-core-enabled').checked = Boolean(p.enabled) && ['singbox', 'xray'].includes(p.type);
  $('#px-core-kind').value = p.type === 'xray' ? 'xray' : 'singbox';
  $('#px-core-binary').value = c.binaryPath ?? '';
  $('#px-core-sub').value = c.subUrl ?? '';
  $('#px-core-status').textContent = c.subName
    ? `узел: ${c.subName} (${p.enabled && ['singbox', 'xray'].includes(p.type) ? 'активен' : 'сохранён, ядро выключено'})`
    : 'узел ещё не выбран — обновь подписку';
  $('#px-mtproto-enabled').checked = Boolean(p.mtprotoEnabled);
  $('#px-mtproto-host').value = p.mtprotoHost ?? '';
  $('#px-mtproto-port').value = p.mtprotoPort ?? 443;
  $('#px-mtproto-secret').value = p.mtprotoSecret ?? '';
  $('#px-result').textContent = p.enabled ? '' : 'прокси выключен — бот ходит напрямую';
}

// HTTP-прокси (главный способ)
$('#px-save').addEventListener('click', async () => {
  try {
    await putSettings({ proxy: { enabled: $('#px-enabled').checked, type: 'http', url: $('#px-url').value.trim() } });
    toast('Прокси сохранён ✅');
  } catch (e) { toast(e.message, true); }
});

// SOCKS5-прокси
$('#px-socks-save').addEventListener('click', async () => {
  try {
    await putSettings({
      proxy: {
        enabled: $('#px-socks-enabled').checked,
        type: 'socks5',
        socksEnabled: $('#px-socks-enabled').checked,
        socksHost: $('#px-socks-host').value.trim(),
        socksPort: Number($('#px-socks-port').value) || 1080,
        socksUser: $('#px-socks-user').value.trim(),
        socksPass: $('#px-socks-pass').value,
      },
    });
    toast('SOCKS5 сохранён ✅');
  } catch (e) { toast(e.message, true); }
});

// 🔌 локальное ядро sing-box / Xray-core
$('#px-core-save').addEventListener('click', async () => {
  try {
    await putSettings({
      proxy: {
        enabled: $('#px-core-enabled').checked,
        type: $('#px-core-kind').value,
        core: {
          binaryPath: $('#px-core-binary').value.trim(),
          subUrl: $('#px-core-sub').value.trim(),
        },
      },
    });
    toast('Ядро сохранено ✅');
  } catch (e) { toast(e.message, true); }
});

$('#px-core-fetch').addEventListener('click', async () => {
  // сохранять не обязательно: подписка качается по сохранённому юрл
  toast('Качаю подписку…');
  try {
    const r = await api('/api/actions/proxysubupdate', { method: 'POST', body: '{}' });
    if (r.error) { toast(r.error, true); return; }
    toast(`Подписка: ${r.count} узлов, выбран «${r.picked}» (${r.kind}) ✅`);
    loadProxySettings().catch(() => {});
  } catch (e) { toast(e.message, true); }
});

// «Проверить связь» — в обоих местах вкладки (верх и ядро)
for (const id of ['#px-test', '#px-test2']) {
  document.querySelector(id)?.addEventListener('click', async () => {
    document.querySelector(id).textContent = 'Проверяю связь…';
    try {
      const r = await api('/api/actions/proxytest', { method: 'POST', body: '{}' });
      document.querySelector(id).textContent = 'Проверить связь';
      document.querySelector('#px-result').textContent = `${r.via} — «${r.sample}»`;
      toast(`✅ ${r.via} — YouTube доступен («${r.sample}»)`);
    } catch (e) {
      document.querySelector(id).textContent = 'Проверить связь';
      toast(`❌ ${e.message}`, true);
    }
  });
}

// MTProto (поля хранятся; конвертация — в планах)
$('#px-mtproto-save').addEventListener('click', async () => {
  try {
    await putSettings({
      proxy: {
        mtprotoEnabled: $('#px-mtproto-enabled').checked,
        mtprotoHost: $('#px-mtproto-host').value.trim(),
        mtprotoPort: Number($('#px-mtproto-port').value) || 443,
        mtprotoSecret: $('#px-mtproto-secret').value.trim(),
      },
    });
    toast('MTProto-поля сохранены ✅');
  } catch (e) { toast(e.message, true); }
});

// ---------------- 💾 сохранение VOD (под-вкладка в Настройках) ----------------

let vodHydrated = false; // форма заполнена с сервера — сейвить пустую нельзя (как sgHydrated у музыки)

async function loadVodSettings() {
  const v = (await api('/api/settings')).vod ?? {};
  $('#vod-enabled').checked = Boolean(v.enabled);
  $('#vod-channel').value = v.channel ?? '';
  $('#vod-privacy').value = ['unlisted', 'private', 'public'].includes(v.privacy) ? v.privacy : 'unlisted';
  $('#vod-interval').value = (Number(v.intervalHours) > 0 ? Number(v.intervalHours) : 6);
  $('#vod-dir').value = v.downloadDir ?? '';
  $('#vod-hours').value = (Number(v.dailyHoursLimit) > 0 ? Number(v.dailyHoursLimit) : 6);
  $('#vod-delete').checked = v.deleteAfterUpload !== false;
  $('#vod-client-id').value = v.clientId ?? '';
  vodHydrated = true;
}

// рендер статуса и журнала — из poll()/renderState, поля формы не трогаем
function renderVodState(st) {
  const v = st.vod;
  if (!v) return;
  const bits = [v.enabled ? 'включено' : 'выключено'];
  if (v.enabled && v.nextCheckAt) bits.push(`следующая проверка: ${new Date(v.nextCheckAt).toLocaleString('ru-RU')}`);
  if (v.running) bits.push('прогон идёт…');
  $('#vod-status') && ($('#vod-status').textContent = bits.join(' · '));
  $('#vod-binaries') && ($('#vod-binaries').textContent =
    `инструменты: yt-dlp ${v.binaries?.ytDlp ? '✅ готов' : '— (скачается при первом запуске)'} · ffmpeg ${v.binaries?.ffmpeg ? '✅ готов' : '— (скачается при первом запуске)'}`);
  const ytStatus = $('#vod-yt-status');
  if (ytStatus) {
    ytStatus.innerHTML = v.connected
      ? `Подключено: <b>${esc(v.channelTitle || 'твой YouTube-канал')}</b>${v.tokenExpiresAt ? ` · токен истекает ${new Date(v.tokenExpiresAt).toLocaleString('ru-RU')}` : ''}`
      : 'YouTube не подключён — заполни Client ID/Secret ниже и нажми «Подключить YouTube».';
  }
  const redir = $('#vod-redirect');
  if (redir) redir.textContent = `Redirect URI (вписывать в Google не нужно — тип Desktop app разрешает localhost): http://localhost:${st.port}/api/vod/oauth/callback`;
  const yr = $('#vod-journal');
  if (yr) {
    const key = JSON.stringify(v.journal ?? []);
    if (yr.dataset.key !== key) {
      yr.dataset.key = key;
      const rows = v.journal ?? [];
      yr.innerHTML = rows.length
        ? rows.map((e) => `<div class="vj ${esc(e.type)}"><span class="t">${fmtTime(e.at)}</span>${esc(e.message)}</div>`).join('')
        : '<div class="hint">Пока пусто — записи появятся после включения тумблера.</div>';
    }
  }
}

$('#vod-save').addEventListener('click', async () => {
  if (!vodHydrated) { toast('Настройки ещё грузятся — секунду', true); return; }
  try {
    const channel = $('#vod-channel').value.trim().toLowerCase().replace(/^@/, '');
    await putSettings({
      vod: {
        enabled: $('#vod-enabled').checked,
        channel,
        privacy: $('#vod-privacy').value,
        intervalHours: Number($('#vod-interval').value) || 6,
        downloadDir: $('#vod-dir').value.trim(),
        dailyHoursLimit: Number($('#vod-hours').value) || 6,
        deleteAfterUpload: $('#vod-delete').checked,
      },
    });
    toast('Настройки VOD сохранены ✅');
    loadVodSettings().catch(() => {});
  } catch (e) { toast(e.message, true); }
});

$('#vod-creds-save').addEventListener('click', async () => {
  if (!vodHydrated) { toast('Настройки ещё грузятся — секунду', true); return; }
  const clientId = $('#vod-client-id').value.trim();
  const clientSecret = $('#vod-client-secret').value;
  if (!clientId) { toast('Client ID пустой — скопируй его из Google Cloud', true); return; }
  try {
    const patch = { vod: { clientId } };
    if (clientSecret) patch.vod.clientSecret = clientSecret;
    await putSettings(patch);
    $('#vod-client-secret').value = '';
    toast('ID/Secret YouTube сохранены ✅ — жми «Подключить YouTube»');
    loadVodSettings().catch(() => {});
  } catch (e) { toast(e.message, true); }
});

$('#vod-run').addEventListener('click', async () => {
  try {
    const r = await api('/api/actions/vodrun', { method: 'POST', body: '{}' });
    if (r.error) { toast(r.error, true); return; }
    toast('Прогон запущен — смотри журнал ниже и ленту событий ✅');
  } catch (e) { toast(e.message, true); }
});

// ---------------- модули ----------------

/** Ключ настройки без подписи от модуля → читаемо: «длинаПоУмолчанию» → «длина по умолчанию». */
function modSettingLabel(key) {
  return String(key)
    .replace(/_+/g, ' ')
    .replace(/([a-zа-яё0-9])([A-ZА-ЯЁ])/g, '$1 $2')
    .toLowerCase()
    .trim();
}

/** Значение «да/нет» любого вида (true, 'да', 'нет', 'off', 0…) → boolean для галочки. */
function modSettingYes(v) {
  return !/^(нет|no|false|0|off|выкл|)$/i.test(String(v ?? '').trim());
}

/** Чип «вкл/выкл» в заголовке карточки модуля — он же переключатель. */
function modToggleHTML(on) {
  return `<button type="button" class="chip m-toggle ${on ? 'ok' : ''}" data-on="${on ? 1 : 0}" title="${on ? 'нажми, чтобы выключить' : 'нажми, чтобы включить'}">${on ? '✅ вкл' : '⏸ выкл'}</button>`;
}

async function loadModules() {
  const { modules } = await api('/api/modules');
  // раскрытые карточки остаются раскрытыми после перерисовки
  const openNames = new Set($$('#modules-list .rp-item[open]').map((d) => d.dataset.name));
  $('#modules-count').textContent = modules.length ? `модулей: ${modules.length}` : 'модулей нет';
  const box = $('#modules-list');
  box.innerHTML = modules.map((m) => {
    const meta = m.settingsMeta ?? {};
    const settingsRows = Object.entries(m.settings ?? {}).map(([k, v]) => {
      const mt = meta[k] ?? {};
      const label = esc(mt.label || modSettingLabel(k));
      const title = mt.hint ? ` title="${esc(mt.hint)}"` : '';
      const type = mt.type || (typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? 'number' : 'text');
      if (type === 'bool') {
        return `<label class="hint"${title}><input class="m-set" data-key="${esc(k)}" data-kind="bool" type="checkbox" ${modSettingYes(v) ? 'checked' : ''} /> ${label}</label>`;
      }
      if (type === 'select' && Array.isArray(mt.options)) {
        const has = mt.options.some(([ov]) => String(ov) === String(v));
        const opts = (has ? mt.options : [[v, String(v)], ...mt.options])
          .map(([ov, ol]) => `<option value="${esc(String(ov))}" data-t="${typeof ov}" ${String(ov) === String(v) ? 'selected' : ''}>${esc(ol)}</option>`).join('');
        return `<label class="hint"${title}>${label} <select class="m-set" data-key="${esc(k)}" data-kind="select" style="width:170px">${opts}</select></label>`;
      }
      return `<label class="hint"${title}>${label} <input class="m-set" data-key="${esc(k)}" type="${type === 'number' ? 'number' : 'text'}" value="${esc(String(v))}" style="width:170px" /></label>`;
    }).join('') || '<p class="hint keep">настроек нет — модуль может объявить их в поле settings</p>';
    return `
    <details class="rp-item" data-name="${esc(m.name)}" ${openNames.has(m.name) ? 'open' : ''}>
      <summary>
        <code>${esc(m.name)}</code>
        ${m.error ? '<span class="chip">💥 не загрузился</span>' : modToggleHTML(m.enabled)}
        <span class="hint">${esc(m.description || '')}</span>
      </summary>
      <div class="rp-config">
        ${m.error ? `<p class="hint keep">💥 ${esc(m.error)}</p>` : `
        <label class="hint">команды: ${m.commands.map((c) => `<code>!${esc(c)}</code>`).join(' ') || '—'}</label>
        <label class="hint">события: ${m.hooks.map((h) => `<code>${esc(h)}</code>`).join(' ') || '—'}</label>
        ${(m.pages ?? []).length ? `<label class="hint">страницы: ${m.pages.map((pg) => {
          const href = `/m/${encodeURIComponent(m.name)}${pg ? `/${encodeURIComponent(pg)}` : ''}`;
          return m.enabled ? `<a href="${esc(href)}" target="_blank" rel="noopener"><code>${esc(href)}</code></a>` : `<code>${esc(href)}</code>`;
        }).join(' ')}${m.enabled ? '' : ' (включи модуль, чтобы открылись)'}</label>` : ''}
        ${scInlineHTML(`mod:${m.name}`)}
        <label class="hint">настройки (хранятся в data/modules.json)</label>
        <div class="rp-row">${settingsRows}</div>
        <div class="rp-row">
          <button class="act m-save">💾 Сохранить настройки</button>
        </div>`}
      </div>
    </details>`;
  }).join('') || '<p class="hint keep">Модулей нет. Кинь .js-файл в папку modules/ (формат — в README) или правь example.js.</p>';
}

// синхронизация с настройками на страницах модулей (/m/<модуль>, module-settings.js):
// пока вкладка модулей на экране — подтягиваем раз в 5 сек, если тут ничего не правят
const modDirty = new Set();
$('#modules-list').addEventListener('input', (e) => {
  const item = e.target.closest('.rp-item[data-name]');
  if (item && e.target.classList.contains('m-set')) modDirty.add(item.dataset.name);
});
function modulesSyncTick() {
  const box = $('#modules-list');
  if (document.hidden || !box || !box.offsetParent) return; // вкладка не видна
  if (modDirty.size || box.contains(document.activeElement)) return; // не перетираем правку
  loadModules().catch(() => {});
}
setInterval(modulesSyncTick, 5000);
window.addEventListener('focus', modulesSyncTick);

$('#modules-reload').addEventListener('click', async () => {
  try {
    await api('/api/actions/modulesreload', { method: 'POST', body: '{}' });
    toast('Модули перечитаны ✅');
    loadModules();
  } catch (e) { toast(e.message, true); }
});

// 📂 открыть папку модулей в Проводнике: файлы кидает/удаляет юзер руками,
// fs.watch менеджера модулей подхватывает изменения сам (кнопка не «делает» ничего в боте)
$('#mod-open-dir').addEventListener('click', async () => {
  try {
    await api('/api/actions/openmodulesdir', { method: 'POST', body: '{}' });
    toast('Папка открыта 📂');
  } catch (e) { toast(e.message, true); }
});

// вкл/выкл модуля — кликом по чипу в заголовке (клик не раскрывает и не сворачивает карточку)
$('#modules-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('.m-toggle');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  const item = btn.closest('.rp-item[data-name]');
  if (!item || btn.disabled) return;
  const enabled = btn.dataset.on !== '1';
  btn.disabled = true;
  try {
    await api('/api/modules', { method: 'PUT', body: JSON.stringify({ name: item.dataset.name, enabled }) });
    toast(`Модуль ${enabled ? 'включён' : 'выключен'}`);
    loadModules();
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
  }
});

$('#modules-list').addEventListener('click', async (e) => {
  const item = e.target.closest('.rp-item[data-name]');
  if (!item || !e.target.classList.contains('m-save')) return;
  const settings = {};
  item.querySelectorAll('.m-set').forEach((inp) => {
    if (inp.dataset.kind === 'select') {
      const t = inp.selectedOptions[0]?.dataset.t; // тип значения из options модуля: число/да-нет остаются собой
      settings[inp.dataset.key] = t === 'number' ? Number(inp.value) : t === 'boolean' ? inp.value === 'true' : inp.value;
      return;
    }
    settings[inp.dataset.key] = inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' ? Number(inp.value) : inp.value);
  });
  try {
    await api('/api/modules', { method: 'PUT', body: JSON.stringify({ name: item.dataset.name, settings }) });
    modDirty.delete(item.dataset.name);
    toast('Настройки модуля сохранены ✅');
    loadModules();
  } catch (err) { toast(err.message, true); }
});

// ---------------- 🤖 ИИ-агент чата (вкладка «Агент», этап 2) ----------------
// Паттерны — как у карточек донатов/VOD: гидрация с фокус-гардами (пока юзер
// печатает, поля не перезаписываем), журнал — тяжёлый, тянем ТОЛЬКО по
// открытию вкладки/кнопке (НЕ в poll), статистика — лёгкий срез из poll().

// зеркалим пресеты сервера (agent.js AGENT_PROVIDERS): подпись, дефолтная модель,
// подсказка про baseUrl (Qwen-Китай, Gemini и т.п.)
const AGENT_PROVIDERS_PANEL = {
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1-mini', hint: 'ключ — на platform.openai.com' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', hint: 'ключ — на platform.deepseek.com' },
  qwen: { label: 'Qwen (DashScope)', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus', hint: 'международный DashScope; для Китая впиши baseUrl: https://dashscope.aliyuncs.com/compatible-mode/v1' },
  grok: { label: 'Grok (xAI)', baseUrl: 'https://api.x.ai/v1', defaultModel: 'grok-3-mini', hint: 'ключ — на console.x.ai' },
  gemini: { label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', defaultModel: 'gemini-2.5-flash', hint: 'OpenAI-совместимый режим Gemini; если регион не пускает — прокси на подвкладке 🌐 Прокси' },
  custom: { label: 'Свой сервер', baseUrl: '', defaultModel: '', hint: 'впиши baseUrl и модель — любой OpenAI-совместимый сервер' },
};
const AGENT_PROVIDER_KEYS = Object.keys(AGENT_PROVIDERS_PANEL);

let agentHydrated = false; // форма заполнена с сервера — сейвить пустую нельзя (как vodHydrated)


// ✍ автосохранение текстовых полей агента: пауза в печати 0.8 с → PUT только этого поля
const AGENT_AUTOSAVE = { 'agent-custom-prompt': 'customPrompt', 'agent-category-aliases': 'categoryAliases' };
for (const [id, field] of Object.entries(AGENT_AUTOSAVE)) {
  const el = document.getElementById(id);
  const msg = document.querySelector(`.agent-autosave[data-for="${id}"]`);
  if (!el) continue;
  let t = null;
  let seq = 0;
  const save = async () => {
    if (!agentHydrated) return; // форма ещё не заполнена с сервера — не затираем сохранённое пустым
    const my = ++seq;
    if (msg) msg.textContent = '💾 сохраняю…';
    try {
      await putSettings({ agent: { [field]: el.value } });
      if (my === seq && msg) msg.textContent = '✓ сохранено';
    } catch (e) {
      if (my === seq && msg) msg.textContent = `⚠ не сохранилось: ${e.message}`;
    }
  };
  el.addEventListener('input', () => {
    clearTimeout(t);
    if (msg) msg.textContent = '…';
    t = setTimeout(save, 800);
  });
  el.addEventListener('blur', () => { if (t) { clearTimeout(t); t = null; save(); } });
}

/** Гидрация полей с фокус-гардами: активное поле юзера не трогаем. */
async function loadAgentSettings() {
  const a = (await api('/api/settings')).agent ?? {};
  const hydrate = (sel, val) => { const el = $(sel); if (el && document.activeElement !== el) el.value = val; };
  const hydrateChk = (sel, val) => { const el = $(sel); if (el && document.activeElement !== el) el.checked = val; };
  hydrateChk('#agent-enabled', a.enabled === true);
  hydrate('#agent-provider', AGENT_PROVIDER_KEYS.includes(a.provider) ? a.provider : 'deepseek');
  applyAgentProviderUI($('#agent-provider').value);
  hydrate('#agent-api-key', a.apiKey ?? ''); // как token-поля донатов: сервер возвращает, панель показывает masked
  hydrate('#agent-model', a.model ?? '');
  hydrate('#agent-baseurl', a.baseUrl ?? '');
  hydrate('#agent-trigger', a.triggerWord ?? '');
  hydrateChk('#agent-u-streamer', a.users?.streamer !== false); // дефолт сервера: стримеру можно
  hydrateChk('#agent-u-mods', a.users?.mods === true);
  hydrateChk('#agent-u-vips', a.users?.vips === true);
  hydrateChk('#agent-u-subs', a.users?.subs === true);
  hydrateChk('#agent-u-followers', a.users?.followers === true);
  hydrateChk('#agent-u-all', a.users?.all === true);
  hydrate('#agent-u-list', (Array.isArray(a.users?.list) ? a.users.list : []).join(', '));
  hydrateChk('#agent-moderation', a.moderation === true);
  hydrate('#agent-cooldown', Number(a.cooldownSec) || 0);
  hydrate('#agent-maxtokens', Number(a.maxTokens) || 1024);
  hydrate('#agent-user-cooldown', Number(a.userCooldownSec ?? 30) || 0);
  hydrate('#agent-request-budget', Number(a.requestBudget) || 0);
  hydrate('#agent-daily-cap', Number(a.dailyTokenCap ?? 200000) || 0);
  hydrateChk('#agent-viewer-channel', a.viewerChannelTools === true);
  hydrate('#agent-custom-prompt', a.customPrompt ?? '');
  hydrate('#agent-category-aliases', a.categoryAliases ?? '');
  hydrate('#agent-mcp-token', a.mcpToken ?? '');
  // MCP-тумблер: явный выбор, иначе как раньше — включён, если токен есть
  hydrateChk('#agent-mcp-enabled', typeof a.mcpEnabled === 'boolean' ? a.mcpEnabled && Boolean(a.mcpToken) : Boolean(a.mcpToken));
  // 🧬 генератор модулей: своя подсекция (пустые поля = фолбэк на агента)
  const mw = a.moduleWriter ?? {};
  hydrateChk('#mw-enabled', mw.enabled === true);
  hydrate('#mw-provider', mw.provider ?? '');
  hydrate('#mw-api-key', mw.apiKey ?? '');
  hydrate('#mw-model', mw.model ?? '');
  hydrate('#mw-baseurl', mw.baseUrl ?? ''); // №9: свой сервер генератора
  applyMwProviderUI($('#mw-provider').value);
  hydrate('#mw-trigger', mw.triggerWord ?? 'модуль');
  hydrateChk('#mw-u-streamer', mw.users?.streamer !== false); // дефолт сервера: только стример
  hydrateChk('#mw-u-mods', mw.users?.mods === true);
  hydrateChk('#mw-u-vips', mw.users?.vips === true);
  hydrateChk('#mw-u-subs', mw.users?.subs === true);
  hydrateChk('#mw-u-followers', mw.users?.followers === true);
  hydrateChk('#mw-u-all', mw.users?.all === true);
  hydrate('#mw-u-list', (Array.isArray(mw.users?.list) ? mw.users.list : []).join(', '));
  hydrate('#mw-maxtokens', Number(mw.maxTokens) || 4096);
  hydrate('#mw-maxkb', Number(mw.maxModuleKb) || 32);
  agentHydrated = true;
}

/** Подпись провайдера + placeholder модели + видимость baseUrl (только «Свой»). */
function applyAgentProviderUI(provider) {
  const p = AGENT_PROVIDERS_PANEL[provider] ?? AGENT_PROVIDERS_PANEL.custom;
  $('#agent-provider-hint').textContent = p.hint || (p.baseUrl ? `адрес API: ${p.baseUrl}/chat/completions` : '');
  $('#agent-model').placeholder = p.defaultModel || '(имя модели, обязательно)';
  $('#agent-baseurl-row').classList.toggle('hidden', provider !== 'custom');
}
$('#agent-provider').addEventListener('change', () => applyAgentProviderUI($('#agent-provider').value));

/** Видимость baseUrl генератора: как у агента — только «Свой сервер» (№9). */
function applyMwProviderUI(provider) {
  $('#mw-baseurl-row').classList.toggle('hidden', provider !== 'custom');
}
$('#mw-provider').addEventListener('change', () => applyMwProviderUI($('#mw-provider').value));

// ⚠️ рискованные галки: подтверждение при ВКЛЮЧЕНИИ (выключение — без вопросов)
function confirmRiskyToggle(sel, text) {
  $(sel)?.addEventListener('change', (e) => {
    if (e.target.checked && !confirm(text)) e.target.checked = false;
  });
}
confirmRiskyToggle('#agent-u-all', 'Агент будет отвечать ЛЮБОМУ зрителю — каждый запрос тратит твои токены. Менять канал и модерировать зрители всё равно не смогут (только ты и моды). Включить «все»?');
confirmRiskyToggle('#mw-u-all', 'Генератор модулей будет слушать ЛЮБОГО зрителя: токены на генерацию кода и мусор в очереди на рассмотрение. Установка всё равно только из панели. Включить «все»?');
confirmRiskyToggle('#agent-moderation', 'Разрешить ИИ бан/таймаут/анбан/варн? Модель может ошибиться с ником или поводом. Просить смогут только ты и модераторы; бан навсегда ждёт подтверждения стримера или другого мода. Включить?');
confirmRiskyToggle('#agent-viewer-channel', 'Зрители из круга смогут через агента менять название/категорию, OBS-сцены, музыку, таймер донатона и команды. Включить?');

// 💾 сохранение: патч settings.agent — merge-слой сервера сохранит неспомянутые
$('#agent-save').addEventListener('click', async () => {
  if (!agentHydrated) { toast('Настройки ещё грузятся — секунду', true); return; }
  const provider = $('#agent-provider').value;
  const patch = {
    agent: {
      enabled: $('#agent-enabled').checked,
      provider,
      model: $('#agent-model').value.trim(),
      // пресет-провайдер: baseUrl пусто → сервер берёт адрес пресета; «Свой» — только явный
      baseUrl: provider === 'custom' ? $('#agent-baseurl').value.trim() : '',
      triggerWord: $('#agent-trigger').value.trim(),
      moderation: $('#agent-moderation').checked,
      users: {
        streamer: $('#agent-u-streamer').checked,
        mods: $('#agent-u-mods').checked,
        vips: $('#agent-u-vips').checked,
        subs: $('#agent-u-subs').checked,
        followers: $('#agent-u-followers').checked,
        all: $('#agent-u-all').checked,
        list: $('#agent-u-list').value.split(',').map((s) => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean),
      },
      cooldownSec: Math.max(0, Number($('#agent-cooldown').value) || 0),
      maxTokens: Math.max(64, Number($('#agent-maxtokens').value) || 1024),
      userCooldownSec: Math.max(0, Number($('#agent-user-cooldown').value) || 0),
      requestBudget: Math.max(0, Number($('#agent-request-budget').value) || 0),
      dailyTokenCap: Math.max(0, Number($('#agent-daily-cap').value) || 0),
      viewerChannelTools: $('#agent-viewer-channel').checked,
      customPrompt: $('#agent-custom-prompt').value,
      categoryAliases: $('#agent-category-aliases').value,
    },
  };
  const key = $('#agent-api-key').value.trim();
  if (key) patch.agent.apiKey = key; // пустое поле — не затираем сохранённый ключ (паттерн obs-password)
  try {
    await putSettings(patch);
    toast('Настройки агента сохранены ✅');
    loadAgentSettings().catch(() => {});
    poll();
  } catch (e) { toast(e.message, true); }
});

// 🧪 тест: полный пайплайн от лица стримера, ответ в панель (тратит токены!)
$('#agent-test').addEventListener('click', async () => {
  const text = $('#agent-test-text').value.trim();
  const out = $('#agent-test-result');
  if (!text) { out.textContent = 'напиши текст запроса выше'; return; }
  out.textContent = 'думаю… (реальный вызов провайдера — тратит токены)';
  try {
    const r = await api('/api/actions/agenttest', { method: 'POST', body: JSON.stringify({ text }) });
    out.textContent = `🤖 ${r.answer || '(модель ответила пусто)'}`;
    poll(); // счётчики могли вырасти
  } catch (e) {
    out.textContent = `❌ ${e.message}`;
  }
});

// ---------------- 🧬 генератор модулей (карточка во вкладке «Агент», этап 3) ----------------

// 💾 сохранение: патч ТОЛЬКО подсекции moduleWriter — merge-слой сервера не
// затронет ни соседние поля агента, ни другие секции настроек (как agent-save)
$('#mw-save').addEventListener('click', async () => {
  if (!agentHydrated) { toast('Настройки ещё грузятся — секунду', true); return; }
  const patch = {
    agent: {
      moduleWriter: {
        enabled: $('#mw-enabled').checked,
        provider: $('#mw-provider').value,
        model: $('#mw-model').value.trim(),
        // пресет-провайдер: baseUrl пусто → фолбэк на пресет/агента; «Свой» — явный (№9)
        baseUrl: $('#mw-provider').value === 'custom' ? $('#mw-baseurl').value.trim() : '',
        triggerWord: $('#mw-trigger').value.trim(),
        users: {
          streamer: $('#mw-u-streamer').checked,
          mods: $('#mw-u-mods').checked,
          vips: $('#mw-u-vips').checked,
          subs: $('#mw-u-subs').checked,
          followers: $('#mw-u-followers').checked,
          all: $('#mw-u-all').checked,
          list: $('#mw-u-list').value.split(',').map((s) => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean),
        },
        maxTokens: Math.max(256, Number($('#mw-maxtokens').value) || 4096),
        maxModuleKb: Math.max(8, Number($('#mw-maxkb').value) || 32),
      },
    },
  };
  const key = $('#mw-api-key').value.trim();
  if (key) patch.agent.moduleWriter.apiKey = key; // пусто — не затираем сохранённый ключ (фолбэк на агента)
  try {
    await putSettings(patch);
    toast('Генератор модулей сохранён ✅');
    loadAgentSettings().catch(() => {});
    poll();
  } catch (e) { toast(e.message, true); }
});

// 🧪 тест генерации: полный пайплайн от лица стримера, проверки кода, БЕЗ установки
$('#mw-test').addEventListener('click', async () => {
  const text = $('#mw-test-text').value.trim();
  const out = $('#mw-test-result');
  if (!text) { out.textContent = 'напиши текст запроса выше'; return; }
  out.textContent = 'генерирую код… (реальный вызов провайдера — тратит токены)';
  try {
    const r = await api('/api/actions/modulewritertest', { method: 'POST', body: JSON.stringify({ text }) });
    out.textContent = `🧬 ${r.answer || '(пусто)'}`;
    poll(); // счётчики могли вырасти
  } catch (e) {
    out.textContent = `❌ ${e.message}`;
  }
});

// 🔌 MCP: тумблер входа /mcp — сохраняется сразу (без отдельной кнопки)
$('#agent-mcp-enabled').addEventListener('change', async (e) => {
  if (!agentHydrated) { e.target.checked = !e.target.checked; toast('Настройки ещё грузятся — секунду', true); return; }
  const on = e.target.checked;
  try {
    await putSettings({ agent: { mcpEnabled: on } });
    toast(on ? 'MCP-вход включён 🔌' : 'MCP-вход выключен — внешние клиенты получат отказ');
    poll();
  } catch (err) { e.target.checked = !on; toast(err.message, true); }
});

// 🔌 MCP: адрес по факту этой панели + копирование в буфер (как webhook-строки донатов)
$('#agent-mcp-url').value = `${location.origin}/mcp`;
$('#agent-mcp-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#agent-mcp-url').value); toast('MCP-адрес скопирован ✅'); }
  catch { $('#agent-mcp-url').select(); toast('Выделила поле — Ctrl+C', true); }
});
$('#agent-mcp-copy-token').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#agent-mcp-token').value); toast('MCP-токен скопирован ✅'); }
  catch { $('#agent-mcp-token').select(); toast('Выделила поле — Ctrl+C', true); }
});
$('#agent-mcp-show').addEventListener('click', () => {
  const el = $('#agent-mcp-token');
  const hidden = el.type === 'password';
  el.type = hidden ? 'text' : 'password';
  $('#agent-mcp-show').textContent = hidden ? 'Скрыть' : 'Показать';
});
$('#agent-mcp-regen').addEventListener('click', async () => {
  if (!confirm('Перегенерировать MCP-токен? Старый перестанет работать НЕМЕДЛЕННО — внешние клиенты придётся переподключить.')) return;
  try {
    const r = await api('/api/actions/agentmcpregen', { method: 'POST', body: '{}' });
    if (r?.mcpToken) $('#agent-mcp-token').value = r.mcpToken;
    toast('MCP-токен перегенерирован 🔌');
  } catch (e) { toast(e.message, true); }
});

// 📊 статистика: лёгкий agent-срез /api/state — обновляется в poll(), числа только
function renderAgentState(a) {
  if (!a) return;
  const nums = {
    '#ag-st-tokens-total': Number(a.tokensTotal ?? 0),
    '#ag-st-tokens-stream': Number(a.tokensStream ?? 0),
    '#ag-st-requests': Number(a.requestsTotal ?? 0),
    '#ag-st-tokens-today': `${Number(a.tokensToday ?? 0)} / ${Number(a.dailyTokenCap ?? 0) > 0 ? Number(a.dailyTokenCap) : '∞'}`,
  };
  for (const [sel, v] of Object.entries(nums)) {
    const el = $(sel);
    if (el && el.textContent !== String(v)) el.textContent = v;
  }
  const line = $('#agent-status-line');
  if (line) {
    const tools = a.tools ?? {};
    const total = Number(tools.safe ?? 0) + Number(tools.moderate ?? 0) + Number(tools.dangerous ?? 0);
    let bits;
    if (a.enabled !== true) bits = '⏸ агент выключен — в чате молчит (из коробки так и живёт)';
    else if (!a.configured) bits = '⚠️ включён, но ключ не вставлен — на обращения отвечает молчанием';
    else bits = `✅ включён · ${AGENT_PROVIDERS_PANEL[a.provider]?.label ?? a.provider} · модель: ${a.modelChosen || '—'}`;
    bits += ` · инструментов: ${total} (safe ${tools.safe ?? 0} / меняющие ${tools.moderate ?? 0} / опасные ${tools.dangerous ?? 0})`;
    if (a.moderation === true) bits += ' · модерация разрешена ⚠️';
    if (a.dailyCapReached === true) bits += ` · ⛔ суточный лимит токенов (${a.dailyTokenCap}) исчерпан — до завтра молчит`;
    if (line.dataset.key !== bits) { line.dataset.key = bits; line.textContent = bits; }
  }
  // 🔌 MCP: статус входа для внешних клиентов
  const mcpLine = $('#agent-mcp-status');
  if (mcpLine && a.mcp) {
    const t = a.mcp.enabled ? '✅ MCP-вход включён — клиенты с токеном видят инструменты бота' : (a.mcp.hasToken ? '⏸ MCP-вход выключен — /mcp отвечает отказом' : '⏸ MCP-вход выключен: токена нет (перегенерируй)');
    if (mcpLine.textContent !== t) mcpLine.textContent = t;
  }
  // 🧬 генератор модулей: строка статуса из лёгкого среза /api/state
  const mwLine = $('#mw-status-line');
  if (mwLine) {
    const w = a.moduleWriter ?? {};
    let bits;
    if (w.enabled !== true) bits = '⏸ генератор выключен — в чате молчит (из коробки так и живёт)';
    else if (!w.configured) bits = '⚠️ включён, но ключа нет (ни своего, ни у агента) — молчание; вставь ключ здесь или у агента';
    else bits = `✅ включён · триггер «${w.triggerWord || '—'}» · ключ: ${w.own ? 'свой' : 'агента'} · «${w.triggerWord || 'модуль'} да» = на рассмотрение · установка только из панели`;
    if (Number(w.pending) > 0) bits += ` · ждут рассмотрения: ${Number(w.pending)}`;
    if (mwLine.dataset.key !== bits) { mwLine.dataset.key = bits; mwLine.textContent = bits; }
    const cnt = $('#mw-pending-count');
    const cntText = Number(w.pending) > 0 ? `ждут: ${Number(w.pending)}` : '';
    if (cnt && cnt.textContent !== cntText) cnt.textContent = cntText;
  }
}

// 🧬 модули на рассмотрении: ПОЛНЫЙ код (только текст, ничего не исполняется) +
// «Установить» (modules\ai-*.js выключенным) / «Удалить». Тянем по открытию вкладки/кнопке.
async function loadMwPending() {
  const box = $('#mw-pending-list');
  if (!box) return;
  try {
    const r = await api('/api/modules/pending');
    const list = Array.isArray(r?.pending) ? r.pending : [];
    $('#mw-pending-count').textContent = list.length ? `ждут: ${list.length}` : '';
    box.innerHTML = list.length
      ? list.map((m) => `<div class="evcard" style="margin-bottom:10px">
  <div class="rp-row"><b>${esc(m.name || 'module')}</b><span class="hint">${esc(String(m.kb))} КБ · экспорт: ${esc((m.keys || []).join(', ') || '—')} · просил: ${esc(m.by || '—')}${m.approvedBy && m.approvedBy !== m.by ? ` · одобрил: ${esc(m.approvedBy)}` : ''} · ${fmtTime(m.at)}</span></div>
  <pre style="white-space:pre-wrap;max-height:420px;overflow:auto;margin:6px 0;font-size:12px;line-height:1.45">${esc(m.code)}</pre>
  <div class="row">
    <button class="act mw-p-install" data-id="${esc(m.id)}" data-name="${esc(m.name)}">✅ Установить</button>
    <button class="act ghost mw-p-delete" data-id="${esc(m.id)}" data-name="${esc(m.name)}">🗑 Удалить</button>
  </div>
</div>`).join('')
      : '<p class="hint keep">Очередь пуста — модули появятся здесь после «модуль да» в чате.</p>';
  } catch (e) {
    box.innerHTML = `<p class="hint keep">Список недоступен: ${esc(e.message)}</p>`;
  }
}
$('#mw-pending-reload').addEventListener('click', () => loadMwPending().catch(() => {}));
$('#mw-pending-list').addEventListener('click', async (e) => {
  const inst = e.target.closest('.mw-p-install');
  const del = e.target.closest('.mw-p-delete');
  const btn = inst || del;
  if (!btn) return;
  const name = btn.dataset.name || 'модуль';
  if (inst && !confirm(`Установить «${name}»? Файл ляжет в modules\ выключенным, но его код исполнится при загрузке модулей с ПОЛНЫМИ правами бота. Ставь, только если прочитала код целиком.`)) return;
  if (del && !confirm(`Удалить «${name}» из очереди? Код пропадёт.`)) return;
  btn.disabled = true;
  try {
    const r = await api(`/api/actions/${inst ? 'modulepending-install' : 'modulepending-delete'}`, { method: 'POST', body: JSON.stringify({ id: btn.dataset.id }) });
    toast(inst ? `Установлен: ${r.file} — включи во вкладке Модули 🧬` : 'Удалён из очереди');
  } catch (err) { toast(err.message, true); }
  loadMwPending().catch(() => {});
  loadAgentJournal().catch(() => {});
  poll();
});

$('#agent-stats-reset').addEventListener('click', async () => {
  try {
    await api('/api/actions/agentstatsreset', { method: 'POST', body: '{}' });
    toast('Счётчики агента обнулены');
    poll();
  } catch (e) { toast(e.message, true); }
});

// 📒 журнал: последние 50 записей по кнопке/открытию вкладки (НЕ в poll — тяжёлый).
// seq = позиция с конца кольца: по ней сервер делает адресный undoAt; {at, tool} —
// отпечаток записи, сервер сверит его перед откатом (журнал мог сдвинуться).
async function loadAgentJournal() {
  const box = $('#agent-journal');
  try {
    const j = await api('/api/agent/journal?limit=50');
    const entries = Array.isArray(j?.entries) ? j.entries : [];
    $('#agent-journal-count').textContent = entries.length ? `записей: ${entries.length}` : '';
    box.innerHTML = entries.length
      ? [...entries].reverse().map((e) => {
        const undoable = e.undo?.possible === true && e.undo?.applied !== true;
        const undone = e.undo?.applied === true;
        const args = String(e.args ?? '').length > 60 ? `${String(e.args).slice(0, 60)}…` : String(e.args ?? '');
        // №2: превью генератора модулей несёт срезку кода — прочитай перед «да»
        const codeBlock = e.code
          ? `<pre style="white-space:pre-wrap;margin:4px 0 0;font-size:11px;line-height:1.4;opacity:.85">${esc(e.code)}${e.file ? `\n// черновик: ${esc(e.file)}` : ''}</pre>`
          : '';
        return `<div class="vj ${e.ok === false ? 'err' : 'ok'}${undone ? ' done-undo' : ''}">
  <span class="t">${fmtTime(e.at)}</span><span class="via">[${e.via === 'mcp' ? 'MCP' : 'чат'}]</span>${esc(e.user || '—')} → <span class="tool">${esc(e.tool)}</span>(${esc(args)}) — ${esc(e.result || (e.ok === false ? 'ошибка' : 'готово'))}${undoable ? ` <button class="act ghost a-undo" data-seq="${Number(e.seq) || 0}" data-at="${Number(e.at) || 0}" data-tool="${esc(e.tool)}">↩ Откатить</button>` : ''}${undone ? ' <span class="via">(откачено)</span>' : ''}${codeBlock}
</div>`;
      }).join('')
      : '<p class="hint keep">Журнал пуст — записи появятся, когда агент в чате или внешний MCP-клиент вызовут инструмент.</p>';
  } catch (e) {
    box.innerHTML = `<p class="hint keep">Журнал недоступен: ${esc(e.message)}</p>`;
  }
}

$('#agent-journal-reload').addEventListener('click', () => loadAgentJournal().catch(() => {}));

// ↩ адресный откат: подтверждение → экшен → перечитать журнал (запись пометится)
$('#agent-journal').addEventListener('click', async (e) => {
  const btn = e.target.closest('.a-undo');
  if (!btn) return;
  const what = `${btn.dataset.tool} (${fmtTime(Number(btn.dataset.at) || 0)})`;
  if (!confirm(`Откатить запись: ${what}? Категория/название/сцена/бан вернутся к прежнему значению.`)) return;
  btn.disabled = true;
  try {
    const r = await api('/api/actions/agentundo', {
      method: 'POST',
      body: JSON.stringify({ index: Number(btn.dataset.seq) || 0, at: Number(btn.dataset.at) || 0, tool: btn.dataset.tool }),
    });
    toast(r?.undone?.length ? `Откачено: ${r.undone[0].text}` : 'Откат завершён');
  } catch (err) { toast(err.message, true); }
  loadAgentJournal().catch(() => {}); // после undo — перечитать журнал
});

// ---------------- настройки ----------------

$('#cfg-save').addEventListener('click', async () => {
  const body = {
    clientId: $('#cfg-client-id').value.trim(),
    port: Number($('#cfg-port').value) || undefined,
  };
  const secret = $('#cfg-client-secret').value.trim();
  if (secret) body.clientSecret = secret;
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify(body) });
    settingsFormTouched = false; // поля снова можно синхронизировать с сервером
    $('#cfg-client-secret').value = '';
    toast('Настройки сохранены ✅ Теперь войди как бот, если ещё не');
    poll();
  } catch (e) { toast(e.message, true); }
});

$('#auth-logout').addEventListener('click', async () => {
  if (!confirm('Сбросить токен бота? Нужно будет войти заново.')) return;
  try {
    await api('/api/logout', { method: 'POST' });
    toast('Токен сброшен');
    poll();
  } catch (e) { toast(e.message, true); }
});

// 🎨 цвет ника бота: разовая операция по кнопке, в чат ничего не пишет.
// Пресеты — полный документированный набор именованных цветов Twitch (доступны всем);
// пикер — произвольный hex (Twitch разрешает его только Turbo/Prime-аккаунтам),
// поэтому пресет шлётся в API именем, а пикер — hex-ом.
const BOT_COLOR_PRESETS = [
  ['blue', '#0000FF'], ['blue_violet', '#8A2BE2'], ['cadet_blue', '#5F9EA0'], ['chocolate', '#D2691E'],
  ['coral', '#FF7F50'], ['dodger_blue', '#1E90FF'], ['firebrick', '#B22222'], ['golden_rod', '#DAA520'],
  ['green', '#008000'], ['hot_pink', '#FF69B4'], ['orange_red', '#FF4500'], ['red', '#FF0000'],
  ['sea_green', '#2E8B57'], ['spring_green', '#00FF7F'], ['yellow_green', '#9ACD32'],
];
for (const box of document.querySelectorAll('.color-presets')) {
  const picker = document.getElementById(box.dataset.for);
  if (!picker) continue;
  for (const [name, hex] of BOT_COLOR_PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'color-preset';
    b.title = name;
    b.style.background = hex;
    b.setAttribute('aria-label', name);
    b.addEventListener('click', () => {
      picker.value = hex;
      picker.dataset.sendName = name; // именованный цвет — для аккаунтов без телефона
    });
    box.appendChild(b);
  }
  picker.addEventListener('input', () => { delete picker.dataset.sendName; }); // ручной пикер = hex
}
const botColorChoice = (id) => $(id).dataset.sendName ?? $(id).value;

$('#bot-color-apply').addEventListener('click', async () => {
  const color = botColorChoice('#bot-color');
  try {
    const r = await api('/api/actions/botcolor', { method: 'POST', body: JSON.stringify({ color }) });
    $('#bot-color-result').textContent = `Цвет применён: ${r.applied}`;
    toast('Цвет ника применён ✅');
  } catch (e) {
    $('#bot-color-result').textContent = `${e.message} — при ошибке скоупа нужен повторный вход бота`;
    toast(e.message, true);
  }
});

// ---------------- быстрые действия ----------------

document.addEventListener('click', async (e) => {
  const actBtn = e.target.closest('[data-act]');
  const testBtn = e.target.closest('[data-test]');
  if (!actBtn && !testBtn) return;

  if (testBtn) {
    try {
      await api('/api/actions/test', { method: 'POST', body: JSON.stringify({ kind: testBtn.dataset.test, channel: qaChannel() }) });
      toast('Тестовое событие отправлено — смотри чат');
    } catch (err) { toast(err.message, true); }
    return;
  }

  const act = actBtn.dataset.act;
  try {
    if (act === 'say') {
      const text = $('#qa-say').value.trim();
      if (!text) return;
      await api('/api/actions/say', { method: 'POST', body: JSON.stringify({ text, channel: qaChannel() }) });
      $('#qa-say').value = '';
      toast('Отправлено ✅');
    } else if (act === 'announce') {
      const text = $('#qa-announce').value.trim();
      if (!text) return;
      await api('/api/actions/announce', { method: 'POST', body: JSON.stringify({ text, color: $('#qa-announce-color').value, channel: qaChannel() }) });
      $('#qa-announce').value = '';
      toast('Анонс отправлен ✅');
    } else if (act === 'pin') {
      const text = $('#qa-pin').value.trim();
      if (!text) return;
      await api('/api/actions/pin', { method: 'POST', body: JSON.stringify({ text, duration: Number($('#qa-pin-duration').value), channel: qaChannel() }) });
      $('#qa-pin').value = '';
      toast('Закреплено 📌');
    } else if (act === 'unpin') {
      await api('/api/actions/unpin', { method: 'POST', body: JSON.stringify({ channel: qaChannel() }) });
      toast('Закреп снят');
    } else if (act === 'so') {
      const target = $('#qa-so').value.trim();
      if (!target) return;
      await api('/api/actions/so', { method: 'POST', body: JSON.stringify({ target, channel: qaChannel() }) });
      $('#qa-so').value = '';
      toast('Шатаут отправлен 📣');
    }
  } catch (err) { toast(err.message, true); }
});

// ---------------- 🤖 бот: баллы канала Twitch (карточка на дашборде) ----------------

// баланс грузится по кнопке и один раз при первом открытии вкладки — НЕ в poll():
// за ним поход во внутренний GraphQL Твича, дёргать его каждые 2 секунды нельзя
let botPointsLoaded = false;
async function loadBotPoints(force = false) {
  const el = $('#bc-points');
  if (!el) return;
  if (botPointsLoaded && !force) return;
  el.textContent = 'спрашиваю Twitch…';
  try {
    const r = await api('/api/bot/points');
    botPointsLoaded = r.error ? false : true; // ошибка → кнопка «Обновить» даст попробовать снова
    el.textContent = Number.isFinite(r.balance)
      ? `${r.balance} балл(ов) канала у бота (@${r.channel})`
      : (r.error || 'баланс недоступен');
  } catch (e) {
    botPointsLoaded = false;
    el.textContent = e.message;
  }
}
$('#bc-points-refresh').addEventListener('click', () => loadBotPoints(true));

// 🎨 цвет ника бота с дашборда — тот же роут, что пикер в Настройках (Аккаунт бота)
$('#bc-color-apply').addEventListener('click', async () => {
  const color = botColorChoice('#bc-color');
  try {
    const r = await api('/api/actions/botcolor', { method: 'POST', body: JSON.stringify({ color }) });
    $('#bc-color-result').textContent = `Цвет применён: ${r.applied}`;
    toast('Цвет ника применён ✅');
  } catch (e) {
    $('#bc-color-result').textContent = `${e.message} — при ошибке скоупа нужен повторный вход бота`;
    toast(e.message, true);
  }
});

// 🎁 потратить баллы канала: награда канала от имени бота (списание — только руками, с кнопки)
$('#bc-redeem').addEventListener('click', async () => {
  const reward = $('#bc-reward-name').value.trim();
  if (!reward) { toast('Набери название награды', true); return; }
  const btn = $('#bc-redeem');
  btn.disabled = true;
  try {
    const r = await api('/api/actions/botredeem', {
      method: 'POST',
      body: JSON.stringify({ reward, text: $('#bc-reward-text').value }),
    });
    $('#bc-redeem-result').textContent = `Награда «${r.reward}» активирована, потрачено ${r.spent} балл(ов)`
      + (Number.isFinite(r.balance) ? ` — осталось ${r.balance}` : '');
    $('#bc-reward-text').value = '';
    toast('Награда активирована 🎁');
    loadBotPoints(true); // баланс изменился — обновим сразу
  } catch (e) {
    $('#bc-redeem-result').textContent = e.message;
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#redirect-uri').addEventListener('click', (e) => {
  navigator.clipboard?.writeText(e.target.textContent).then(() => toast('Redirect URL скопирован'));
});

// ---------------- запуск ----------------

handleHash();
loadCommands().catch(() => {});
loadSettings().catch(() => {});
loadModules().catch(() => {});
loadOverlaySettings().catch(() => {});
// загрузка вкладки музыки на старте панели: бот может быть в рестарте (секунды между
// «убит» и «поднят») — не требуем F5, дожимаем в фоне с ретраями. Первые 30 попыток
// — раз в 5с, дальше раз в 15с, но БЕЗ предела: рестарт бота (хоть на минуту) не
// должен оставлять вкладку мёртвой — как только сервер ответит, поля заполнятся сами
let sgBootTries = 0;
const bootSongsTab = async () => {
  try {
    await loadSongsTab();
    sgBootTries = 0;
  } catch (e) {
    sgBootTries++;
    console.error('loadSongsTab:', e); // стек — и единственный след, если это не сеть
    if (sgBootTries === 1) {
      toast('Бот не отвечает — вкладка музыки ждёт его и заполнится сама', true);
      sgSetSvcDown(true); // затемнение + пояснение вместо пустых полей
    }
    if (sgBootTries === 30) toast('Бот всё ещё не отвечает — продолжаю ждать его в фоне', true);
    setTimeout(bootSongsTab, sgBootTries <= 30 ? 5000 : 15000);
  }
};
bootSongsTab();
loadProxySettings().catch(() => {});
loadVodSettings().catch(() => {});
loadUpdSettings().catch(() => {});
loadDonateSources().catch(() => {});
loadQuotes().catch(() => {});
// 🤖 дашборд открыт уже при загрузке (вкладка по умолчанию) — зарядим баланс бота
if ($('#tab-dashboard').classList.contains('active')) requestAnimationFrame(() => loadBotPoints());

// 💜 «Благодарности»: у твич-карточек — аватарка стримера слева от заголовка.
// Карточка — flex-column, поэтому картинка ложится ВНУТРЬ h3 первым элементом
// (заголовки [data-twitch-login] флексовые в style.css — аватарка встаёт слева от текста,
// остальные карточки не сдвигаются). Битая картинка — onerror молча удаляет <img>.
document.querySelectorAll('.credit-card[data-twitch-login]').forEach((card) => {
  const h3 = card.querySelector('h3');
  const login = card.dataset.twitchLogin || '';
  if (!h3 || !login || h3.querySelector('.credit-avatar')) return;
  const img = document.createElement('img');
  img.className = 'credit-avatar';
  img.alt = '';
  img.loading = 'lazy';
  img.src = `/api/avatar?login=${encodeURIComponent(login)}`;
  img.onerror = () => img.remove();
  h3.insertBefore(img, h3.firstChild);
});

// ---------------- ⓘ подсказки по наведению ----------------
// Пояснительные абзацы <p class="hint"> не висят текстом в интерфейсе: прячем и
// вешаем значок ⓘ на ближайший заголовок/строку перед ними. При наведении сам
// абзац всплывает поверх (остаётся на своём месте в DOM — ссылки и кнопки в нём
// работают как раньше), в него можно завести курсор и нажать.
// Не трогаем: строки статуса/результата (у них id — их пишет код), пустые,
// .keep (пустые списки/ошибки) и гайды «📖 …» (их открывают специально).
const HINT_OF = new WeakMap(); // значок ⓘ → его абзац

function hintSkip(p) {
  if (p.id || p.classList.contains('keep') || !p.textContent.trim()) return true;
  // «Благодарности» и контакты — это содержимое, а не пояснения: остаются текстом
  if (p.closest('#sub-settings-credits')) return true;
  const d = p.closest('details');
  return Boolean(d && /📖/.test(d.querySelector(':scope > summary')?.textContent || ''));
}

function hintIcon(p) {
  const i = document.createElement('span');
  i.className = 'hint-i';
  i.tabIndex = 0;
  i.textContent = 'ⓘ';
  HINT_OF.set(i, p);
  return i;
}

function hintifyOne(p) {
  p.dataset.hinted = '1';
  if (hintSkip(p)) return;
  p.classList.add('hint-hidden');
  let prev = p.previousElementSibling;
  while (prev && (prev.classList.contains('hint-hidden') || prev.style.display === 'none' || prev.tagName === 'SCRIPT')) prev = prev.previousElementSibling;
  const icon = hintIcon(p);
  if (!prev) { p.before(icon); return; } // первым в блоке — значок на месте абзаца
  if (/^(INPUT|SELECT|TEXTAREA|BUTTON|IMG|BR|HR|CANVAS|TABLE)$/.test(prev.tagName)) prev.after(icon);
  else prev.appendChild(icon);
}

function hintify(root) {
  if (root.matches?.('p.hint:not([data-hinted])')) hintifyOne(root);
  root.querySelectorAll?.('p.hint:not([data-hinted])').forEach(hintifyOne);
}
hintify(document.body);
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) hintify(n);
}).observe(document.body, { childList: true, subtree: true });

let hintOpen = null; // открытый абзац
let hintHideTimer = null;
const hintKeep = () => { clearTimeout(hintHideTimer); hintHideTimer = null; };
function hintHide() {
  hintKeep();
  if (hintOpen) { hintOpen.classList.remove('hint-pop'); hintOpen = null; }
}
function hintShow(icon) {
  const p = HINT_OF.get(icon);
  if (!p || !p.isConnected) return;
  if (hintOpen && hintOpen !== p) hintHide();
  hintOpen = p;
  p.classList.add('hint-pop');
  const r = icon.getBoundingClientRect();
  const w = p.offsetWidth, h = p.offsetHeight;
  const x = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2));
  let y = r.bottom + 6;
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 6);
  p.style.left = `${x}px`;
  p.style.top = `${y}px`;
}
// прячем с задержкой: курсор успевает перейти со значка на всплывашку и нажать ссылку/кнопку
document.addEventListener('mouseover', (e) => {
  const i = e.target.closest?.('.hint-i');
  if (i) { hintKeep(); hintShow(i); return; }
  if (hintOpen && hintOpen.contains(e.target)) { hintKeep(); return; }
  if (hintOpen && !hintHideTimer) hintHideTimer = setTimeout(hintHide, 300);
});
document.addEventListener('focusin', (e) => {
  if (e.target.classList?.contains('hint-i')) { hintKeep(); hintShow(e.target); }
  else if (hintOpen && !hintOpen.contains(e.target)) hintHide();
});
window.addEventListener('scroll', (e) => { if (!hintOpen?.contains(e.target)) hintHide(); }, true);

poll();
setInterval(poll, 2000);

// ---------------- 💰 Донаты: алерты (подвкладка «События → Донаты») ----------------
// Модель в settings.donateAlerts = { alerts, presets, noRepeat } (сервер: src/bot/donatealerts.js).
// Матчинг/рандом/валидация — на сервере; панель собирает/сохраняет, а шансы, «Вид»,
// стиль текста и превью анимаций считает тем же общим модулем /da-render.js
// (app.js — классический скрипт, поэтому динамический import, как у /goal-render.js).

const DA_OP_OK = ['any', 'from', 'to', 'range', 'eq', 'random'];
let DAR = null; // модуль /da-render.js
const darReady = import('/da-render.js').then((m) => {
  DAR = m;
  try {
    daRender();
    if (daEditorOpen()) { daEngine.renderOnly(); daRefreshTabs(); daProbUpdate(); }
  } catch { /* панель живёт и без модуля: прежняя сцена/список */ }
  return m;
}).catch(() => null);
const DA_IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'];
const DA_VID_EXT = ['mp4', 'webm', 'mov', 'm4v', 'ogv'];
const DA_SND_EXT = ['mp3', 'wav', 'ogg', 'm4a', 'flac'];

const daAlerts = () => window.__settings?.donateAlerts?.alerts ?? [];
const daPresets = () => window.__settings?.donateAlerts?.presets ?? [];
const daNewId = () => `da-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** Токены превью редактора: mock-значения (поля теста наверху), как в оверлее при тесте. */
function daFill(text, o = null) {
  const user = String($('#da-test-name')?.value || '').trim() || 'ТестовыйЗритель';
  let msg = String($('#da-test-msg')?.value || '') || 'спасибо за стрим!';
  if (DAR && Number(o?.maxLength) > 0) msg = DAR.daClipMessage(msg, o.maxLength);
  return String(text ?? '')
    .replace(/\{user\}/g, user)
    .replace(/\{username\}/g, user)
    .replace(/\{amount\}/g, String($('#da-test-amount')?.value || '100'))
    .replace(/\{message\}/g, msg);
}

/** Человекочитаемое правило суммы для карточки. */
function daRuleText(m = {}) {
  if (m.op === 'from') return `от ${m.from ?? 0}₽`;
  if (m.op === 'to') return `до ${m.to ?? '∞'}₽`;
  if (m.op === 'range') return `${m.from ?? 0}–${m.to ?? '∞'}₽`;
  if (m.op === 'eq') return `ровно ${m.eq}₽`;
  if (m.op === 'random') return 'случайно';
  return 'любая сумма';
}

/** Вес/частота словами: 1 → «редко», 3 → «средне», 6 → «часто», иначе «вес N». */
function daWeightText(w) {
  const n = DAR ? DAR.daWeight(w) : (Number(w) > 0 ? Number(w) : 3);
  if (n === 1) return 'редко';
  if (n === 3) return 'средне';
  if (n === 6) return 'часто';
  return `вес ${n}`;
}

const DA_TTS_DEFAULT = () => ({ enabled: false, engine: 'browser', template: '{username} пишет: {message}', voice: '', rate: 1, volume: 100 });

/** Черновик нового алерта: новые поля — с дефолтами «как было» (вес «средне», текст сразу и до конца, без озвучки). */
function daNewAlertDraft(name, layout) {
  return {
    id: daNewId(),
    name,
    enabled: true,
    match: { op: 'any', from: null, to: null, eq: null },
    layout,
    durationSec: 8,
    fadeSec: 0.6,
    chatEnabled: false,
    chatTemplate: '💸 {user} — {amount}₽',
    group: '',
    weight: 3,
    textDelaySec: 0,
    textDurationSec: 0,
    tts: DA_TTS_DEFAULT(),
    compose: { kind: '', box: null },
  };
}

/** Дефолтная раскладка нового алерта: тёплая плашка по центру сцены 1920×1080. */
function daDefaultLayout() {
  const t = Date.now();
  return [
    { id: `backdrop-${t}`, type: 'backdrop', x: 410, y: 360, w: 1100, h: 360, opacity: 94, z: 1, rotate: 0, radius: 28, borderColor: '#ffb454', borderWidth: 3, visible: true, color: '#1a0f0a', image: '' },
    { id: `text-${t + 1}`, type: 'text', role: 'title', align: 'center', x: 480, y: 420, w: 960, h: 110, opacity: 100, z: 4, rotate: 0, radius: 0, borderColor: '', borderWidth: 0, visible: true, text: '💸 {username} — {amount}₽', color: '#ffd9a0', fontSize: 62, fontFamily: '' },
    { id: `text-${t + 2}`, type: 'text', role: 'message', align: 'center', x: 560, y: 570, w: 800, h: 80, opacity: 85, z: 3, rotate: 0, radius: 0, borderColor: '', borderWidth: 0, visible: true, text: '{message}', color: '#fff5eb', fontSize: 30, fontFamily: '' },
  ];
}

/** Селект файлов overlay-media по расширениям. */
function daMediaOptions(cur, exts, emptyLabel) {
  const list = __mediaFiles.filter((f) => exts.includes(fileExt(f)));
  return [`<option value="">${emptyLabel}</option>`,
    ...list.map((f) => `<option value="${esc(f)}"${cur === f ? ' selected' : ''}>${esc(f)}</option>`)].join('');
}

/** Загрузка файла в overlay-media и колбэк с именем. */
async function daUploadFile(accept, apply) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = accept;
  const file = await new Promise((resolve) => {
    inp.onchange = () => resolve(inp.files?.[0] ?? null);
    inp.click();
  });
  if (!file) return;
  const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { toast(j.error || `HTTP ${r.status}`, true); return; }
  if (!__mediaFiles.includes(file.name)) { __mediaFiles.push(file.name); __mediaFiles.sort(); renderMediaFiles(); }
  apply(file.name);
  toast(`«${file.name}» загружен ✅`);
}

/** Скачивание JSON (механизм как у экспорта темы чата). */
function daDownloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- список алертов + заготовки ----------

/** Свёрнутые группы списка (только вид панели — в localStorage). */
function daCollapsed() {
  try { return new Set(JSON.parse(localStorage.getItem('da:groups-collapsed') || '[]')); } catch { return new Set(); }
}

function daItemHtml(a) {
  const w = daWeightText(a.weight);
  const freq = a.match?.op === 'random' ? ` · ${w}` : (w !== 'средне' ? ` · ${w}` : '');
  return `
    <div class="evcard da-item" data-id="${esc(a.id)}">
      <div class="da-item-head">
        <label title="алерт включён/выключен"><input type="checkbox" class="da-toggle"${a.enabled !== false ? ' checked' : ''} /> вкл</label>
        <b>${esc(a.name)}</b>
        <span class="chip da-rule" title="правило суммы: точные (ровно/диапазон) бьют «от/до»; среди равных — случайный по весу; «случайно» соревнуется с подошедшими своей частотой">${esc(daRuleText(a.match))}${esc(freq)}${a.chatEnabled ? ' · 🗨 чат' : ''}${a.tts?.enabled ? ' · 🗣' : ''}</span>
      </div>
      <div class="row da-item-actions">
        <input type="number" class="da-tst-amount" value="100" min="1" step="0.01" title="сумма теста, ₽" style="width:86px" />
        <button class="act ghost da-test" title="показать на оверлее (страница /overlay) с этой суммой; ник и сообщение — из полей теста наверху">🧪 Тест</button>
        <button class="act ghost da-edit">✏️ Редактор</button>
        <button class="act ghost da-dup" title="копия алерта с той же раскладкой">⧉</button>
        <button class="act ghost da-preset" title="снять раскладку в заготовку">🗂 в заготовку</button>
        <button class="act ghost da-export-one" title="скачать .json этого алерта">⬇</button>
        <button class="act ghost da-del" title="удалить алерт">🗑</button>
      </div>
    </div>`;
}

function daRender() {
  const alerts = daAlerts();
  // группы: только порядок в списке (на выбор алерта не влияют). Ни у кого нет группы —
  // список как раньше, без заголовков
  const groups = new Map();
  for (const a of alerts) {
    const g = String(a.group || '');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(a);
  }
  const named = [...groups.keys()].some(Boolean);
  const collapsed = daCollapsed();
  let html = '';
  if (!alerts.length) {
    html = '<p class="hint keep">Алертов нет — донаты проходят тихо, таймер донатона работает как раньше. Создай первый: «＋ Новый алерт».</p>';
  } else if (!named) {
    html = alerts.map(daItemHtml).join('');
  } else {
    const keys = [...groups.keys()].sort((x, y) => (x === '') - (y === '') || x.localeCompare(y, 'ru'));
    for (const g of keys) {
      const list = groups.get(g);
      const shut = collapsed.has(g);
      html += `<div class="da-group-head" data-group="${esc(g)}"><button class="act ghost da-group-toggle" title="свернуть/развернуть группу">${shut ? '▸' : '▾'}</button> <b>${g ? esc(g) : 'Без группы'}</b> <span class="chip">${list.length}</span></div>`;
      if (!shut) html += list.map(daItemHtml).join('');
    }
  }
  $('#da-list').innerHTML = html;
  const dl = $('#da-group-list');
  if (dl) dl.innerHTML = [...groups.keys()].filter(Boolean).map((g) => `<option value="${esc(g)}"></option>`).join('');
  daProbGlobal();

  const presets = daPresets();
  $('#da-presets').innerHTML = presets.length ? presets.map((p) => `
    <div class="evcard da-item" data-pid="${esc(p.id)}">
      <div class="da-item-head"><b>${esc(p.name)}</b><span class="chip">${p.layout.length} эл.</span></div>
      <div class="row da-item-actions">
        <button class="act ghost da-apply" title="новый алерт с этой раскладкой">▶ Применить (новый)</button>
        <button class="act ghost da-pdel" title="удалить заготовку">🗑</button>
      </div>
    </div>`).join('')
    : '<p class="hint keep">Заготовок нет: «🗂 в заготовку» в карточке алерта снимет раскладку для повторного использования.</p>';

  const tgt = $('#da-import-target');
  if (tgt) {
    tgt.innerHTML = alerts.length
      ? alerts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')
      : '<option value="">— алертов нет —</option>';
  }
  daRenderImportElementsSource();
}

/** Селект «импортировать элементы из…» в редакторе. */
function daRenderImportElementsSource() {
  const sel = $('#da-import-elements');
  if (!sel) return;
  const opts = ['<option value="">— взять элементы из… —</option>'];
  for (const a of daAlerts()) opts.push(`<option value="a:${esc(a.id)}">алерт: ${esc(a.name)}</option>`);
  for (const p of daPresets()) opts.push(`<option value="p:${esc(p.id)}">заготовка: ${esc(p.name)}</option>`);
  sel.innerHTML = opts.join('');
}

$('#da-list').addEventListener('click', async (e) => {
  const gt = e.target.closest('.da-group-toggle');
  if (gt) {
    const g = gt.closest('.da-group-head')?.dataset.group ?? '';
    const c = daCollapsed();
    if (c.has(g)) c.delete(g); else c.add(g);
    try { localStorage.setItem('da:groups-collapsed', JSON.stringify([...c])); } catch {}
    daRender();
    return;
  }
  const item = e.target.closest('.da-item[data-id]');
  if (!item) return;
  const id = item.dataset.id;
  const alert = daAlerts().find((a) => a.id === id);
  if (!alert) { toast('Алерт уже удалён — обновляю список', true); daRender(); return; }
  try {
    if (e.target.classList.contains('da-del')) {
      if (!confirm(`Удалить алерт «${alert.name}»?`)) return;
      if (daEditingId === id) daCloseEditor();
      await putSettings({ donateAlerts: { alerts: daAlerts().filter((x) => x.id !== id) } });
      toast('Алерт удалён 🗑');
    } else if (e.target.classList.contains('da-dup')) {
      const copy = JSON.parse(JSON.stringify(alert));
      copy.id = daNewId();
      copy.name = `${alert.name} (копия)`;
      await putSettings({ donateAlerts: { alerts: [...daAlerts(), copy] } });
      toast('Копия создана ⧉');
    } else if (e.target.classList.contains('da-preset')) {
      const presets = [...daPresets(), { id: `p-${Date.now()}`, name: alert.name, layout: JSON.parse(JSON.stringify(alert.layout)) }];
      await putSettings({ donateAlerts: { presets: presets.slice(-30) } });
      toast('Заготовка сохранена 🗂');
    } else if (e.target.classList.contains('da-test')) {
      const amount = Number(String(item.querySelector('.da-tst-amount')?.value || '').replace(',', '.')) || 100;
      const r = await api('/api/actions/donatealerttest', { method: 'POST', body: JSON.stringify({ id, amount, ...daTestWho() }) });
      toast(`Алерт «${r.tested || alert.name}» ушёл в оверлей (${amount}₽) 🧪`);
    } else if (e.target.classList.contains('da-edit')) {
      daOpenEditor(id);
    } else if (e.target.classList.contains('da-export-one')) {
      daDownloadJson(
        { format: 'twitch-bot-donate-alert', version: 1, alert: JSON.parse(JSON.stringify(alert)) },
        `donate-alert-${alert.name.replace(/[^\w\-а-яё]+/gi, '_')}.json`,
      );
    }
  } catch (err) { toast(err.message, true); }
});

// тумблер «вкл» — применяется сразу, как у остальных карточек событий
$('#da-list').addEventListener('change', async (e) => {
  if (!e.target.classList.contains('da-toggle')) return;
  const id = e.target.closest('.da-item')?.dataset.id;
  try {
    await putSettings({ donateAlerts: { alerts: daAlerts().map((a) => (a.id === id ? { ...a, enabled: e.target.checked } : a)) } });
    toast(e.target.checked ? 'Алерт включён 💰' : 'Алерт выключен');
  } catch (err) { toast(err.message, true); }
});

// глобальный тумблер «алерты донатов на /overlay» (= галка «💰 алерты донатов»
// в карточке «Виджеты на оверлее») — применяется сразу; выкл — сервер перестаёт
// пушить donate-alert в оверлей, чат-дубли и таймер донатона живут как раньше
$('#da-enabled').addEventListener('change', async () => {
  try {
    await putSettings({ donateAlerts: { enabled: $('#da-enabled').checked } });
    toast($('#da-enabled').checked ? 'Алерты донатов включены 💰' : 'Алерты донатов скрыты с оверлея');
  } catch (e) { toast(e.message, true); }
});

$('#da-presets').addEventListener('click', async (e) => {
  const item = e.target.closest('.da-item[data-pid]');
  if (!item) return;
  const pid = item.dataset.pid;
  const preset = daPresets().find((p) => p.id === pid);
  if (!preset) { daRender(); return; }
  try {
    if (e.target.classList.contains('da-pdel')) {
      await putSettings({ donateAlerts: { presets: daPresets().filter((p) => p.id !== pid) } });
      toast('Заготовка удалена 🗑');
    } else if (e.target.classList.contains('da-apply')) {
      daOpenEditor(null, daNewAlertDraft(preset.name, JSON.parse(JSON.stringify(preset.layout))));
    }
  } catch (err) { toast(err.message, true); }
});

// ---------- редактор алерта (EditorEngine: общие свойства + хоткеи) ----------

let daEditingId = null;
const daObj = { objects: [] }; // живой массив сцены (движок держит ссылку)

const daK = () => { const s = $('#da-stage'); return s ? s.clientWidth / 1920 : 0.5; };
const daTopZ = () => Math.max(0, ...daObj.objects.map((o) => o.z ?? 1)) + 1;
const daEditorOpen = () => Boolean(
  $('#tab-events')?.classList.contains('active')
  && !$('#sub-events-donate')?.classList.contains('hidden')
  && !$('#da-editor-card')?.classList.contains('hidden'));

function daOpenEditor(id, draft = null) {
  const alert = draft ?? daAlerts().find((a) => a.id === id);
  if (!alert) { toast('Алерт не найден', true); return; }
  daEditingId = alert.id;
  $('#da-editor-title').textContent = `✏️ Редактор алерта — ${alert.name}${draft ? ' (новый, не сохранён)' : ''}`;
  $('#da-name').value = alert.name ?? '';
  const m = (alert.match && typeof alert.match === 'object') ? alert.match : {};
  $('#da-op').value = DA_OP_OK.includes(m.op) ? m.op : 'any';
  $('#da-from').value = m.from ?? '';
  $('#da-to').value = m.to ?? '';
  $('#da-eq').value = m.eq ?? '';
  $('#da-group').value = alert.group ?? '';
  $('#da-on').checked = alert.enabled !== false;
  daSetWeight(alert.weight);
  daShowOpFields();
  daSetPair('#da-duration', alert.durationSec ?? 8);
  daSetPair('#da-fade', alert.fadeSec ?? 0.6);
  daSetPair('#da-tdelay', alert.textDelaySec ?? 0);
  daSetPair('#da-tdur', alert.textDurationSec ?? 0);
  $('#da-prob-amount').value = $('#da-test-amount').value || 100;
  $('#da-chat-on').checked = alert.chatEnabled === true;
  $('#da-chat-template').value = alert.chatTemplate ?? '💸 {user} — {amount}₽';
  daTtsFill(alert.tts);
  daCompose = { kind: String(alert.compose?.kind || ''), box: alert.compose?.box ?? null };
  daObj.objects.length = 0;
  daObj.objects.push(...JSON.parse(JSON.stringify(alert.layout ?? [])));
  daStylerClose();
  $('#da-editor-card').classList.remove('hidden');
  requestAnimationFrame(() => {
    daEngine.rerender();
    if (daObj.objects.length) daEngine.select(0);
    daShowTab(daTab);
    daProbUpdate();
  });
  $('#da-editor-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function daCloseEditor() {
  daEditingId = null;
  daStylerClose();
  $('#da-editor-card')?.classList.add('hidden');
}

function daShowOpFields() {
  const op = $('#da-op').value;
  $('#da-field-from').classList.toggle('hidden', !(op === 'from' || op === 'range'));
  $('#da-field-to').classList.toggle('hidden', !(op === 'to' || op === 'range'));
  $('#da-field-eq').classList.toggle('hidden', op !== 'eq');
  $('#da-weight-label').textContent = op === 'random' ? 'частота' : 'вес среди совпавших';
}
$('#da-op').addEventListener('change', () => { daShowOpFields(); daProbUpdate(); });

// кнопка «+ Новый» открывает черновик с дефолтной раскладкой
$('#da-new').addEventListener('click', () => daOpenEditor(null, daNewAlertDraft('Новый алерт', daDefaultLayout())));

function daCollectAlert() {
  const op = DA_OP_OK.includes($('#da-op').value) ? $('#da-op').value : 'any';
  const num = (v) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) && n >= 0 ? n : null; };
  return {
    id: daEditingId,
    name: $('#da-name').value.trim().slice(0, 60) || 'Алерт',
    enabled: $('#da-on').checked,
    match: {
      op,
      from: op === 'from' || op === 'range' ? num($('#da-from').value) : null,
      to: op === 'to' || op === 'range' ? num($('#da-to').value) : null,
      eq: op === 'eq' ? num($('#da-eq').value) : null,
    },
    layout: JSON.parse(JSON.stringify(daObj.objects)),
    durationSec: Math.max(3, Math.min(30, Number($('#da-duration').value) || 8)),
    fadeSec: Math.max(0.1, Math.min(5, Number(String($('#da-fade').value).replace(',', '.')) || 0.6)),
    chatEnabled: $('#da-chat-on').checked,
    chatTemplate: $('#da-chat-template').value.slice(0, 200) || '💸 {user} — {amount}₽',
    group: $('#da-group').value.trim().slice(0, 40),
    weight: daGetWeight(),
    textDelaySec: Math.max(0, Math.min(30, Number(String($('#da-tdelay').value).replace(',', '.')) || 0)),
    textDurationSec: Math.max(0, Math.min(30, Number(String($('#da-tdur').value).replace(',', '.')) || 0)),
    tts: daTtsCollect(),
    compose: { kind: daCompose.kind, box: daCompose.box },
  };
}

$('#da-save').addEventListener('click', async () => {
  if (!daEditingId) return;
  const a = daCollectAlert();
  if (!a.layout.length) { toast('Сцена пуста — добавь хотя бы один элемент', true); return; }
  if (a.match.op === 'from' && a.match.from === null) { toast('Заполни «от, ₽»', true); return; }
  if (a.match.op === 'to' && a.match.to === null) { toast('Заполни «до, ₽»', true); return; }
  if (a.match.op === 'range' && (a.match.from === null || a.match.to === null)) { toast('Заполни «от» и «до» диапазона', true); return; }
  if (a.match.op === 'eq' && a.match.eq === null) { toast('Заполни «ровно, ₽»', true); return; }
  const list = daAlerts().map((x) => (x.id === a.id ? { ...x, ...a } : x));
  if (!list.some((x) => x.id === a.id)) list.push(a);
  try {
    await putSettings({ donateAlerts: { alerts: list } });
    editorDirtyOff('da'); // черновик стал сохранением (№16)
    toast('Алерт сохранён ✅');
    $('#da-editor-title').textContent = `✏️ Редактор алерта — ${a.name}`;
    daRender();
  } catch (e) { toast(e.message, true); }
});

$('#da-test').addEventListener('click', async () => {
  if (!daEditingId) return;
  const saved = daAlerts().find((a) => a.id === daEditingId);
  if (!saved) { toast('Сначала сохрани алерт — потом тестируй', true); return; }
  const amount = Number(String($('#da-test-amount').value).replace(',', '.')) || 100;
  if (editorDirty.has('da')) toast('В редакторе есть несохранённые правки — на оверлей уйдёт сохранённая версия', true);
  try {
    const r = await api('/api/actions/donatealerttest', { method: 'POST', body: JSON.stringify({ id: daEditingId, amount, ...daTestWho() }) });
    toast(`Алерт «${r.tested}» ушёл в оверлей (${amount}₽) 🧪`);
  } catch (e) { toast(e.message, true); }
});

$('#da-close').addEventListener('click', daCloseEditor);

// поле «сумма теста» в шапке: мок-тексты сцены живут от него; только превью, без пересборки props
$('#da-test-amount').addEventListener('input', () => { if (daEditorOpen()) daEngine.renderOnly(); daProbGlobal(); });
$('#da-test-amount').addEventListener('change', () => { if (daEditorOpen()) daEngine.renderOnly(); });
for (const id of ['#da-test-name', '#da-test-msg']) $(id).addEventListener('input', () => { if (daEditorOpen()) daEngine.renderOnly(); });

// ---------- типы элементов сцены (общие свойства ставит движок) ----------

function daAddElement(o) {
  daEngine.push(); // undo-снимок до добавления
  daObj.objects.push(o);
  daEngine.rerender();
  daEngine.select(daObj.objects.length - 1);
}
$('#da-add-text').addEventListener('click', () => daAddElement({
  id: `text-${Date.now()}`, type: 'text', x: 560, y: 460, w: 800, h: 120, opacity: 100, z: daTopZ(), rotate: 0, radius: 0, borderColor: '', borderWidth: 0, visible: true,
  text: '{username} — {amount}₽', color: '#ffffff', fontSize: 52, fontFamily: '', align: 'center',
}));
$('#da-add-backdrop').addEventListener('click', () => daAddElement({
  id: `backdrop-${Date.now()}`, type: 'backdrop', x: 460, y: 390, w: 1000, h: 300, opacity: 90, z: 0, rotate: 0, radius: 24, borderColor: '#ffb454', borderWidth: 0, visible: true, color: '#1a0f0a', image: '',
}));
$('#da-add-image').addEventListener('click', () => daAddElement({
  id: `image-${Date.now()}`, type: 'image', x: 760, y: 150, w: 400, h: 300, opacity: 100, z: daTopZ(), rotate: 0, radius: 16, borderColor: '', borderWidth: 0, visible: true, image: '',
}));
$('#da-add-video').addEventListener('click', () => daAddElement({
  id: `video-${Date.now()}`, type: 'video', x: 720, y: 240, w: 480, h: 270, opacity: 100, z: daTopZ(), rotate: 0, radius: 16, borderColor: '', borderWidth: 0, visible: true, video: '', volume: 85, videoSound: true,
}));
$('#da-add-sound').addEventListener('click', () => daAddElement({
  id: `sound-${Date.now()}`, type: 'sound', x: 40, y: 40, w: 210, h: 52, opacity: 100, z: daTopZ(), rotate: 0, radius: 12, borderColor: '', borderWidth: 0, visible: true, sound: '', volume: 80,
}));

// «⇥ из…»: добавить элементы другого алерта/заготовки к текущей сцене (undo-снимок внутри)
$('#da-import-elements-btn').addEventListener('click', () => {
  const v = $('#da-import-elements').value;
  if (!v) { toast('Выбери, откуда взять элементы', true); return; }
  const [kind, ...rest] = v.split(':');
  const id = rest.join(':');
  const src = kind === 'a' ? daAlerts().find((x) => x.id === id)?.layout : daPresets().find((x) => x.id === id)?.layout;
  if (!src?.length) { toast('Источник пустой', true); return; }
  daEngine.push();
  for (const [n, o] of src.entries()) {
    daObj.objects.push({
      ...JSON.parse(JSON.stringify(o)),
      id: `imp-${Date.now()}-${n}`,
      x: Math.min(2200, (Number(o.x) || 0) + 40 * (n + 1)),
      y: Math.min(950, (Number(o.y) || 0) + 40 * (n + 1)),
    });
  }
  daEngine.rerender();
  toast('Элементы добавлены (ctrl+z откатит)');
});

// вставка картинки из системного буфера (ctrl+v, общий роутер выше смотрит daEditorOpen)
function daInsertClipboardImage(name) {
  daEngine.push();
  daObj.objects.push({
    id: `image-${Date.now()}`, type: 'image', x: 760, y: 390, w: 400, h: 300,
    opacity: 100, z: daTopZ(), rotate: 0, radius: 16, borderColor: '', borderWidth: 0, visible: true, image: name,
  });
  daEngine.rerender();
  daEngine.select(daObj.objects.length - 1);
  toast('Картинка из буфера вставлена в сцену 🖼 (не забудь сохранить)');
}

// общий каркас пропсов: фокус-гарды (input — превью, change — полный rerender)
function daBindNum(api, id, fn, valId, fmt) {
  const elr = $(id);
  if (!elr) return;
  elr.addEventListener('input', () => {
    api.pushThrottled();
    fn(elr);
    const v = $(valId);
    if (v) v.textContent = fmt ? fmt(elr) : elr.value;
    api.renderOnly();
  });
  elr.addEventListener('change', () => api.rerender());
}

// движок: хоткеи (e.code z/y/c/x/v, русская раскладка), undo/redo, магниты, рамка — из коробки
const daEngine = EditorEngine.create({
  stage: $('#da-stage'),
  chips: $('#da-objects'),
  props: $('#da-props'),
  objects: daObj.objects,
  k: daK,
  onChange: () => { editorDirtyOn('da'); daRefreshTabsSoon(); }, // №16: жест движка (двигание, undo, удаление) — черновик «грязный»; вкладки — следом
  hotkeyGate: daEditorOpen,
  pasteScheduler: deferEditorInternalPaste,
  propsHint: '<p class="hint">Токены текста: {user} — ник, {amount} — сумма ₽, {message} — сообщение доната.</p>',
  types: {
    // 📝 текстовая плашка с токенами
    text: {
      label: '📝 текст',
      render: (o, div, api) => {
        div.classList.add('da-mock-text');
        div.style.fontSize = `${(Number(o.fontSize) || 48) * api.k()}px`;
        if (o.fontFamily) div.style.fontFamily = o.fontFamily;
        div.style.borderRadius = `${(Number(o.radius) || 0) * api.k()}px`;
        const txt = daFill(o.text || '{user} — {amount}₽', o);
        if (DAR) {
          // тот же стиль, что у оверлея (daTextCss): без выравнивания оверлей ставит текст
          // влево — сцена показывает правду, а не центр
          const css = DAR.daTextCss(o, api.k());
          Object.assign(div.style, css.box);
          if (!css.box.justifyContent) div.style.justifyContent = 'flex-start';
          const span = document.createElement('span');
          span.className = 'da-txt';
          Object.assign(span.style, css.text);
          if (!css.text.textAlign) span.style.textAlign = 'left';
          span.textContent = txt;
          div.appendChild(span);
          if (o.autoFit === true) setTimeout(() => daFitEditorText(div, span, o, api.k()), 0);
        } else {
          div.style.color = o.color || '#ffffff';
          div.textContent = txt;
        }
        if (o.autoFit === true) return; // подгон шрифта: коробка фиксированная
        setTimeout(() => { // высота — по содержимому (перенос строк), для рамки и магнитов
          const r = div.getBoundingClientRect();
          if (r.height && api.k() > 0) {
            const h = Math.round(r.height / api.k());
            if (h !== o.h) o.h = h;
          }
        }, 0);
      },
      props: (o) => `
        <label>текст <textarea id="dap-text" rows="2" maxlength="400" style="width:100%;resize:vertical">${esc(o.text ?? '')}</textarea></label>
        <div class="am-sound-row"><button class="act ghost" id="dap-style" title="шрифт, жирность, градиент, обводка, тень, свечение, выравнивание">🎨 стилизовать шрифт</button></div>
        <label>шрифт, px
          <div class="am-sound-row"><input type="number" id="dap-fs" min="8" max="200" value="${Number(o.fontSize) || 48}" style="width:70px" /></div>
        </label>
        <label>семейство
          <div class="am-sound-row"><select id="dap-font" style="max-width:260px">${fontOptions(o.fontFamily)}</select></div>
        </label>
        <label>цвет
          <div class="am-sound-row"><input type="color" id="dap-color" value="${esc(o.color || '#ffffff')}" /><input type="range" id="dap-op" min="0" max="100" value="${o.opacity ?? 100}" /><span class="hint" id="dap-op-val">${o.opacity ?? 100}%</span></div>
        </label>
        <label>скругление, px
          <div class="am-sound-row"><input type="number" id="dap-radius" min="0" max="200" value="${Number(o.radius) || 0}" style="width:64px" /></div>
        </label>
        <label>обводка
          <div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="dap-bcolor" value="${esc(o.borderColor || '#ffb454')}" /><span class="hint">толщ</span><input type="range" id="dap-bw" min="0" max="12" value="${o.borderWidth ?? 0}" style="width:90px" /><span class="hint" id="dap-bw-val">${o.borderWidth ?? 0}px</span></div>
        </label>`,
      bind: (o, api) => {
        $('#dap-style')?.addEventListener('click', () => daStylerOpen(o.id));
        $('#dap-text')?.addEventListener('input', () => { api.pushThrottled(); o.text = $('#dap-text').value; api.renderOnly(); });
        $('#dap-text')?.addEventListener('change', () => api.rerender());
        daBindNum(api, '#dap-fs', (el) => { o.fontSize = Math.max(8, Math.min(200, Number(el.value) || 8)); });
        daBindNum(api, '#dap-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#dap-op-val', (el) => `${el.value}%`);
        daBindNum(api, '#dap-radius', (el) => { o.radius = Math.max(0, Math.min(200, Number(el.value) || 0)); });
        daBindNum(api, '#dap-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#dap-bw-val', (el) => `${el.value}px`);
        $('#dap-font')?.addEventListener('change', () => { o.fontFamily = $('#dap-font').value; api.rerender(); });
        $('#dap-color')?.addEventListener('input', () => { o.color = $('#dap-color').value; api.renderOnly(); });
        $('#dap-color')?.addEventListener('change', () => api.rerender());
        $('#dap-bcolor')?.addEventListener('input', () => { o.borderColor = $('#dap-bcolor').value; api.renderOnly(); });
        $('#dap-bcolor')?.addEventListener('change', () => api.rerender());
      },
    },
    // 🟫 подложка (цвет или картинка-фон)
    backdrop: {
      label: '🟫 подложка',
      render: (o, div, api) => {
        div.classList.add('da-mock-backdrop');
        div.style.borderRadius = `${(Number(o.radius) || 0) * api.k()}px`;
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
        else div.style.backgroundColor = o.color || '#1a0f0a';
      },
      props: (o) => `
        <label>цвет
          <div class="am-sound-row"><input type="color" id="dap-color" value="${esc(o.color || '#1a0f0a')}" /><input type="range" id="dap-op" min="0" max="100" value="${o.opacity ?? 100}" /><span class="hint" id="dap-op-val">${o.opacity ?? 100}%</span></div>
        </label>
        <label>фон-картинка <select id="dap-img">${daMediaOptions(o.image, DA_IMG_EXT, '— цвет вместо картинки —')}</select></label>
        <div class="am-sound-row"><button class="act ghost" id="dap-img-up" title="загрузить и поставить фоном">⬆ загрузить…</button></div>
        <label>скругление, px
          <div class="am-sound-row"><input type="number" id="dap-radius" min="0" max="200" value="${Number(o.radius) || 0}" style="width:64px" /></div>
        </label>
        <label>обводка
          <div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="dap-bcolor" value="${esc(o.borderColor || '#ffb454')}" /><span class="hint">толщ</span><input type="range" id="dap-bw" min="0" max="12" value="${o.borderWidth ?? 0}" style="width:90px" /><span class="hint" id="dap-bw-val">${o.borderWidth ?? 0}px</span></div>
        </label>`,
      bind: (o, api) => {
        daBindNum(api, '#dap-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#dap-op-val', (el) => `${el.value}%`);
        daBindNum(api, '#dap-radius', (el) => { o.radius = Math.max(0, Math.min(200, Number(el.value) || 0)); });
        daBindNum(api, '#dap-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#dap-bw-val', (el) => `${el.value}px`);
        $('#dap-color')?.addEventListener('input', () => { o.color = $('#dap-color').value; api.renderOnly(); });
        $('#dap-color')?.addEventListener('change', () => api.rerender());
        $('#dap-bcolor')?.addEventListener('input', () => { o.borderColor = $('#dap-bcolor').value; api.renderOnly(); });
        $('#dap-bcolor')?.addEventListener('change', () => api.rerender());
        $('#dap-img')?.addEventListener('change', () => { o.image = $('#dap-img').value; api.rerender(); api.renderProps(); });
        $('#dap-img-up')?.addEventListener('click', () => daUploadFile('image/png,image/jpeg,image/webp,image/gif,image/svg+xml', (name) => {
          o.image = name; api.rerender(); api.renderProps();
        }));
      },
    },
    // 🖼 картинка/гиф (gif/apng — анимируются сами)
    image: {
      label: '🖼 картинка',
      render: (o, div, api) => {
        div.classList.add('da-mock-image');
        div.style.borderRadius = `${(Number(o.radius) || 0) * api.k()}px`;
        div.style.backgroundSize = '100% 100%';
        if (o.image) div.style.backgroundImage = `url(/media/${encodeURIComponent(o.image)})`;
        else {
          div.textContent = '🖼';
          div.title = 'картинка не выбрана — выбери файл в свойствах';
        }
      },
      props: (o) => `
        <label>файл <select id="dap-img">${daMediaOptions(o.image, DA_IMG_EXT, '— не выбрана —')}</select></label>
        <div class="am-sound-row"><button class="act ghost" id="dap-img-up" title="загрузить и поставить сюда">⬆ загрузить…</button></div>
        <label>прозрачность
          <div class="am-sound-row"><input type="range" id="dap-op" min="0" max="100" value="${o.opacity ?? 100}" /><span class="hint" id="dap-op-val">${o.opacity ?? 100}%</span></div>
        </label>
        <label>скругление, px
          <div class="am-sound-row"><input type="number" id="dap-radius" min="0" max="200" value="${Number(o.radius) || 0}" style="width:64px" /></div>
        </label>
        <label>обводка
          <div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="dap-bcolor" value="${esc(o.borderColor || '#ffb454')}" /><span class="hint">толщ</span><input type="range" id="dap-bw" min="0" max="12" value="${o.borderWidth ?? 0}" style="width:90px" /><span class="hint" id="dap-bw-val">${o.borderWidth ?? 0}px</span></div>
        </label>`,
      bind: (o, api) => {
        daBindNum(api, '#dap-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#dap-op-val', (el) => `${el.value}%`);
        daBindNum(api, '#dap-radius', (el) => { o.radius = Math.max(0, Math.min(200, Number(el.value) || 0)); });
        daBindNum(api, '#dap-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#dap-bw-val', (el) => `${el.value}px`);
        $('#dap-bcolor')?.addEventListener('input', () => { o.borderColor = $('#dap-bcolor').value; api.renderOnly(); });
        $('#dap-bcolor')?.addEventListener('change', () => api.rerender());
        $('#dap-img')?.addEventListener('change', () => { o.image = $('#dap-img').value; api.rerender(); api.renderProps(); });
        $('#dap-img-up')?.addEventListener('click', () => daUploadFile('image/png,image/jpeg,image/webp,image/gif,image/svg+xml', (name) => {
          o.image = name; api.rerender(); api.renderProps();
        }));
      },
    },
    // 🎬 видео (mp4/webm) — в редакторе играет без звука; «звук из видео» для оверлея
    video: {
      label: '🎬 видео',
      render: (o, div, api) => {
        div.classList.add('da-mock-video');
        div.style.borderRadius = `${(Number(o.radius) || 0) * api.k()}px`;
        div.style.overflow = 'hidden';
        if (o.video) {
          div.innerHTML = `<video src="/media/${encodeURIComponent(o.video)}" autoplay loop muted playsinline></video><span class="da-mock-tag">видео · звук ${o.videoSound === false ? 'выкл' : 'вкл'}</span>`;
        } else {
          div.innerHTML = '<span class="da-mock-tag">🎬 видео не выбрано</span>';
        }
      },
      props: (o) => `
        <label>файл <select id="dap-vid">${daMediaOptions(o.video, DA_VID_EXT, '— не выбрано —')}</select></label>
        <div class="am-sound-row"><button class="act ghost" id="dap-vid-up" title="загрузить видео (до 64 МБ)">⬆ загрузить…</button></div>
        <label><input type="checkbox" id="dap-vsnd" ${o.videoSound === false ? '' : 'checked'} /> звук из видео вкл (иначе в оверлее беззвучно)</label>
        <label>прозрачность
          <div class="am-sound-row"><input type="range" id="dap-op" min="0" max="100" value="${o.opacity ?? 100}" /><span class="hint" id="dap-op-val">${o.opacity ?? 100}%</span></div>
        </label>
        <label>скругление, px
          <div class="am-sound-row"><input type="number" id="dap-radius" min="0" max="200" value="${Number(o.radius) || 0}" style="width:64px" /></div>
        </label>
        <label>обводка
          <div class="am-sound-row"><span class="hint">цвет</span><input type="color" id="dap-bcolor" value="${esc(o.borderColor || '#ffb454')}" /><span class="hint">толщ</span><input type="range" id="dap-bw" min="0" max="12" value="${o.borderWidth ?? 0}" style="width:90px" /><span class="hint" id="dap-bw-val">${o.borderWidth ?? 0}px</span></div>
        </label>`,
      bind: (o, api) => {
        daBindNum(api, '#dap-op', (el) => { o.opacity = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#dap-op-val', (el) => `${el.value}%`);
        daBindNum(api, '#dap-radius', (el) => { o.radius = Math.max(0, Math.min(200, Number(el.value) || 0)); });
        daBindNum(api, '#dap-bw', (el) => { o.borderWidth = Math.max(0, Math.min(12, Number(el.value) || 0)); }, '#dap-bw-val', (el) => `${el.value}px`);
        $('#dap-vsnd')?.addEventListener('change', () => { o.videoSound = $('#dap-vsnd').checked; api.rerender(); api.renderProps(); });
        $('#dap-bcolor')?.addEventListener('input', () => { o.borderColor = $('#dap-bcolor').value; api.renderOnly(); });
        $('#dap-bcolor')?.addEventListener('change', () => api.rerender());
        $('#dap-vid')?.addEventListener('change', () => { o.video = $('#dap-vid').value; api.rerender(); api.renderProps(); });
        $('#dap-vid-up')?.addEventListener('click', () => daUploadFile('video/mp4,video/webm,video/quicktime,video/ogg', (name) => {
          o.video = name; api.rerender(); api.renderProps();
        }));
      },
    },
    // 🔊 звук (mp3/ogg/wav) — на сцене бейдж, играет в оверлее при срабатывании
    sound: {
      label: '🔊 звук',
      render: (o, div, api) => {
        div.classList.add('da-mock-sound');
        div.style.borderRadius = `${(Number(o.radius) || 0) * api.k()}px`;
        div.textContent = `🔊 ${o.sound || 'файл не выбран'} · ${Number(o.volume ?? 80)}%`;
      },
      props: (o) => `
        <label>файл <select id="dap-snd">${daMediaOptions(o.sound, DA_SND_EXT, '— без звука —')}</select></label>
        <div class="am-sound-row"><button class="act ghost" id="dap-snd-up" title="загрузить звук">⬆ загрузить…</button><button class="act ghost" id="dap-play" title="послушать прямо в панели">▶ послушать</button></div>
        <label>громкость
          <div class="am-sound-row"><input type="range" id="dap-vol" min="0" max="100" value="${Number(o.volume ?? 80)}" /><span class="hint" id="dap-vol-val">${Number(o.volume ?? 80)}%</span></div>
        </label>`,
      bind: (o, api) => {
        daBindNum(api, '#dap-vol', (el) => { o.volume = Math.max(0, Math.min(100, Number(el.value) || 0)); }, '#dap-vol-val', (el) => `${el.value}%`);
        $('#dap-snd')?.addEventListener('change', () => { o.sound = $('#dap-snd').value; api.rerender(); api.renderProps(); });
        $('#dap-snd-up')?.addEventListener('click', () => daUploadFile('audio/mpeg,audio/ogg,audio/wav,audio/x-m4a,audio/flac', (name) => {
          o.sound = name; api.rerender(); api.renderProps();
        }));
        $('#dap-play')?.addEventListener('click', () => {
          if (!o.sound) { toast('Сначала выбери файл', true); return; }
          try {
            const a = new Audio(`/media/${encodeURIComponent(o.sound)}`);
            a.volume = Math.max(0.001, Math.min(1, (Number(o.volume ?? 80)) / 100));
            a.play().catch(() => toast('Браузер не дал проиграть — кликни по странице и ещё раз', true));
          } catch { /* превью не критично */ }
        });
      },
    },
  },
});

// №16: props-поля донат-редактора пишут через api.push/pushThrottled движка —
// накрываем их своей меткой «грязи» (bind зовёт методы по объекту api, поэтому
// подмена свойства видна и ему); кнопки виджета зовут daEngine.push напрямую —
// им достаётся та же обёртка
{
  const pushRaw = daEngine.push.bind(daEngine);
  const pushThrRaw = daEngine.pushThrottled.bind(daEngine);
  daEngine.push = () => { editorDirtyOn('da'); pushRaw(); };
  daEngine.pushThrottled = () => { editorDirtyOn('da'); pushThrRaw(); };
}

// ---------- вкладки вариации (Основные / Вид / Изображение / Звук / Текст / Анимация / Озвучка / Дополнительно) ----------
// Правят тот же алерт: поля алерта (имя, условие, тайминги, озвучка, чат) читаются при
// «💾 Сохранить», а картинка/звук/тексты/анимации/фоны — это объекты сцены ниже
// (каждая правка — снимок истории движка: ctrl+z откатывает и их).

let daTab = 'main';
let daCompose = { kind: '', box: null }; // последняя композиция «Вида» (рамка — чтобы повтор не «уползал»)
const DA_OBJ_TABS = ['image', 'sound', 'text', 'anim', 'extra'];

function daShowTab(name) {
  daTab = name || 'main';
  $$('#da-editor-card .da-tab').forEach((b) => b.classList.toggle('active', b.dataset.datab === daTab));
  $$('#da-editor-card .da-tabpane').forEach((p) => p.classList.toggle('hidden', p.dataset.datab !== daTab));
  if (DA_OBJ_TABS.includes(daTab)) daRenderTab(daTab);
  if (daTab === 'view') daMarkLayout();
  if (daTab === 'tts') daTtsRefresh();
  if (daTab === 'main') daProbUpdate();
}
$('#da-editor-card .da-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('.da-tab');
  if (b) daShowTab(b.dataset.datab);
});

/** Перерисовать открытую вкладку объектов (после жеста на сцене/undo); фокус в поле вкладки — не трогаем. */
function daRefreshTabs() {
  if (!daEditorOpen() || !DA_OBJ_TABS.includes(daTab)) return;
  const pane = $(`#da-tab-${daTab}`);
  if (pane && pane.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) return;
  daRenderTab(daTab);
}
let daRefreshT = 0;
function daRefreshTabsSoon() {
  clearTimeout(daRefreshT);
  daRefreshT = setTimeout(daRefreshTabs, 60);
}

function daRenderTab(name) {
  try {
    if (name === 'image') daRenderImageTab();
    else if (name === 'sound') daRenderSoundTab();
    else if (name === 'text') daRenderTextTab();
    else if (name === 'anim') daRenderAnimTab();
    else if (name === 'extra') daRenderExtraTab();
  } catch (e) { console.warn('[da] вкладка', name, e); }
}

/** Роли сцены: медиа / заголовок / сообщение / подложка (индексы, -1 — нет). */
function daRoles() {
  if (DAR) return DAR.daComposeRoles(daObj.objects);
  const list = daObj.objects;
  const media = list.findIndex((o) => (o.type === 'image' || o.type === 'video') && o.visible !== false);
  const message = list.findIndex((o) => o.type === 'text' && (o.role === 'message' || /\{message\}/.test(String(o.text ?? ''))));
  const title = list.findIndex((o, i) => o.type === 'text' && i !== message);
  return { media, title, message, backdrop: list.findIndex((o) => o.type === 'backdrop') };
}

/** Пара «ползунок + число» (как у DA): связать и выставить значение. */
function daSetPair(numSel, v) {
  const n = $(numSel);
  const r = $(`${numSel}-r`);
  if (n) n.value = v;
  if (r) r.value = v;
}
function daPair(numSel, onChange) {
  const n = $(numSel);
  const r = $(`${numSel}-r`);
  r?.addEventListener('input', () => { n.value = r.value; onChange?.(); });
  n?.addEventListener('input', () => { if (n.value !== '') r.value = n.value; onChange?.(); });
}
for (const id of ['#da-duration', '#da-fade', '#da-tdelay', '#da-tdur']) daPair(id, () => editorDirtyOn('da'));

// ---------- Основные: вес/частота + шансы ----------

function daSetWeight(w) {
  const n = DAR ? DAR.daWeight(w) : (Number(w) > 0 ? Number(w) : 3);
  const name = n === 1 ? 'rare' : n === 3 ? 'mid' : n === 6 ? 'often' : 'custom';
  $('#da-weight').value = name;
  $('#da-weight-num').value = n;
  $('#da-weight-num').classList.toggle('hidden', name !== 'custom');
}
function daGetWeight() {
  const v = $('#da-weight').value;
  if (v === 'rare') return 1;
  if (v === 'often') return 6;
  if (v === 'custom') {
    const n = Number(String($('#da-weight-num').value).replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? Math.max(0.1, Math.min(100, n)) : 3;
  }
  return 3;
}
$('#da-weight').addEventListener('change', () => {
  $('#da-weight-num').classList.toggle('hidden', $('#da-weight').value !== 'custom');
  editorDirtyOn('da');
  daProbUpdate();
});
for (const id of ['#da-weight-num', '#da-from', '#da-to', '#da-eq', '#da-prob-amount']) $(id).addEventListener('input', daProbUpdate);
$('#da-on').addEventListener('change', daProbUpdate);
for (const id of ['#da-name', '#da-group', '#da-chat-template']) $(id).addEventListener('input', () => editorDirtyOn('da'));
$('#da-chat-on').addEventListener('change', () => editorDirtyOn('da'));

/** «при 500 ₽: A 30% · B 50%» — с черновиком редактора на месте сохранённого. */
function daProbUpdate() {
  const out = $('#da-prob');
  if (!out || !daEditingId) return;
  if (!DAR) { out.textContent = ''; return; }
  const amount = Number(String($('#da-prob-amount').value || $('#da-test-amount').value).replace(',', '.')) || 0;
  const draft = daCollectAlert();
  const list = daAlerts().some((a) => a.id === draft.id)
    ? daAlerts().map((a) => (a.id === draft.id ? { ...a, ...draft } : a))
    : [...daAlerts(), draft];
  const rows = DAR.daProbabilities(list, amount, {});
  out.textContent = DAR.daProbText(rows, amount) + (rows.some((r) => r.id === draft.id) ? '' : ' (этот вариант не выпадает)');
}

/** Шансы по сохранённому списку для суммы теста (карточка сверху). */
function daProbGlobal() {
  const out = $('#da-prob-global');
  if (!out) return;
  if (!DAR || !daAlerts().length) { out.textContent = ''; return; }
  const amount = Number(String($('#da-test-amount').value).replace(',', '.')) || 0;
  out.textContent = `🎲 ${DAR.daProbText(DAR.daProbabilities(daAlerts(), amount, {}), amount)}${window.__settings?.donateAlerts?.noRepeat ? ' (без учёта «не повторять подряд»)' : ''}`;
}

// ---------- Вид: пять композиций ----------

const DA_LAYOUT_NAMES = { top: 'картинка сверху, текст снизу', bottom: 'картинка снизу, текст сверху', left: 'картинка слева, текст справа', right: 'картинка справа, текст слева', back: 'картинка фоном, текст поверх' };

function daMarkLayout() {
  $$('#da-layouts .da-layout-card').forEach((b) => b.classList.toggle('active', b.dataset.kind === daCompose.kind));
}

/** Разложить сцену по композиции kind (подтверждение, если двигаются уже расставленные объекты). */
function daApplyLayout(kind, { ask = true } = {}) {
  if (!DAR) { toast('Модуль редактора ещё грузится — секунду', true); return false; }
  const res = DAR.daComposeLayout(kind, daObj.objects, { savedBox: daCompose.box });
  if (ask && res.moved && !confirm(`«${DA_LAYOUT_NAMES[kind]}»: картинка, тексты и подложка встанут по композиции — уже расставленные объекты сдвинутся. Разложить? (откат — ctrl+z)`)) return false;
  daEngine.push();
  daObj.objects.length = 0;
  daObj.objects.push(...res.objects);
  daCompose = { kind, box: res.box };
  daEngine.rerender();
  daMarkLayout();
  daRefreshTabs();
  return true;
}
$('#da-layouts').addEventListener('click', (e) => {
  const b = e.target.closest('.da-layout-card');
  if (b && daApplyLayout(b.dataset.kind)) toast(`Вид: ${DA_LAYOUT_NAMES[b.dataset.kind]} (ctrl+z — откатить)`);
});

// ---------- Изображение ----------

function daMediaPreviewHtml(o) {
  const file = o ? (o.type === 'video' ? o.video : o.image) : '';
  if (!file) return '<div class="da-media-preview da-media-empty">нет картинки/видео</div>';
  const src = `/media/${encodeURIComponent(file)}`;
  return o.type === 'video'
    ? `<div class="da-media-preview"><video src="${src}" muted autoplay loop playsinline></video></div>`
    : `<div class="da-media-preview"><img src="${src}" alt="" /></div>`;
}

function daRenderImageTab() {
  const r = daRoles();
  const o = r.media >= 0 ? daObj.objects[r.media] : null;
  const cur = o ? (o.type === 'video' ? o.video : o.image) : '';
  const imgs = __mediaFiles.filter((f) => DA_IMG_EXT.includes(fileExt(f)));
  const vids = __mediaFiles.filter((f) => DA_VID_EXT.includes(fileExt(f)));
  const opt = (f) => `<option value="${esc(f)}"${f === cur ? ' selected' : ''}>${esc(f)}</option>`;
  $('#da-tab-image').innerHTML = `
    <div class="da-media-row">
      ${daMediaPreviewHtml(o)}
      <div>
        <label>файл (картинка, гиф или webm/mp4)
          <select id="da-img-file" style="max-width:320px">
            <option value="">— без картинки —</option>
            ${imgs.length ? `<optgroup label="Картинки и гифки">${imgs.map(opt).join('')}</optgroup>` : ''}
            ${vids.length ? `<optgroup label="Видео">${vids.map(opt).join('')}</optgroup>` : ''}
          </select>
        </label>
        <div class="am-sound-row">
          <button class="act ghost" id="da-img-up" title="загрузить в overlay-media и поставить сюда">⬆ загрузить…</button>
          <button class="act ghost" id="da-img-del" title="убрать картинку/видео со сцены (ctrl+z вернёт)"${o ? '' : ' disabled'}>🗑 удалить</button>
        </div>
        ${o?.type === 'video' ? `<label><input type="checkbox" id="da-img-vsnd"${o.videoSound === false ? '' : ' checked'} /> звук из видео</label>
        <label class="hint">громкость видео <span class="da-slide"><input type="range" id="da-img-vol-r" min="0" max="100" value="${Number(o.volume ?? 85)}" /><input type="number" id="da-img-vol" min="0" max="100" value="${Number(o.volume ?? 85)}" style="width:60px" /></span></label>` : ''}
        <p class="hint">Это главная картинка композиции «Вид» — первая видимая картинка/видео на сцене. Картинка/видео висит всю длительность алерта (задержка/длительность текста её не касаются). Остальные картинки правь прямо на сцене.</p>
      </div>
    </div>`;
  $('#da-img-file').addEventListener('change', () => daSetMedia($('#da-img-file').value));
  $('#da-img-up').addEventListener('click', () => daUploadFile('image/png,image/jpeg,image/webp,image/gif,image/svg+xml,video/mp4,video/webm', (name) => daSetMedia(name)));
  $('#da-img-del').addEventListener('click', () => daSetMedia(''));
  if (o?.type === 'video') {
    $('#da-img-vsnd').addEventListener('change', () => { daEngine.push(); o.videoSound = $('#da-img-vsnd').checked; daEngine.rerender(); });
    daPair('#da-img-vol', () => { daEngine.pushThrottled(); o.volume = Math.max(0, Math.min(100, Number($('#da-img-vol').value) || 0)); daEngine.renderOnly(); });
  }
}

/** Поставить файл главной картинкой/видео (тип объекта меняется по файлу); '' — убрать объект. */
function daSetMedia(name) {
  const r = daRoles();
  const isVid = DA_VID_EXT.includes(fileExt(name));
  daEngine.push();
  if (!name) {
    if (r.media >= 0) daObj.objects.splice(r.media, 1);
  } else if (r.media >= 0) {
    const o = daObj.objects[r.media];
    if (isVid) {
      o.type = 'video'; o.video = name; delete o.image;
      o.volume ??= 85; o.videoSound ??= true;
    } else {
      o.type = 'image'; o.image = name; delete o.video; delete o.volume; delete o.videoSound;
    }
  } else {
    const base = { id: `${isVid ? 'video' : 'image'}-${Date.now()}`, x: 760, y: 150, w: isVid ? 480 : 400, h: isVid ? 270 : 300, opacity: 100, z: daTopZ(), rotate: 0, radius: 16, borderColor: '', borderWidth: 0, visible: true };
    daObj.objects.push(isVid ? { ...base, type: 'video', video: name, volume: 85, videoSound: true } : { ...base, type: 'image', image: name });
    // композиция уже выбрана — новая картинка встаёт в своё место (тексты подвинутся — спросим)
    if (daCompose.kind && DAR) {
      const res = DAR.daComposeLayout(daCompose.kind, daObj.objects, { savedBox: daCompose.box });
      if (!res.moved || confirm(`Разложить заново по «${DA_LAYOUT_NAMES[daCompose.kind]}», чтобы картинка встала на своё место?`)) {
        daObj.objects.length = 0;
        daObj.objects.push(...res.objects);
        daCompose.box = res.box;
      }
    }
  }
  editorDirtyOn('da');
  daEngine.rerender();
  daRenderImageTab();
}

// ---------- Звук ----------

function daRenderSoundTab() {
  const i = daObj.objects.findIndex((o) => o.type === 'sound');
  const o = i >= 0 ? daObj.objects[i] : null;
  const volv = Number(o?.volume ?? 80);
  $('#da-tab-sound').innerHTML = `
    <label>файл звука <select id="da-snd-file" style="max-width:320px">${daMediaOptions(o?.sound || '', DA_SND_EXT, '— без звука —')}</select></label>
    <div class="am-sound-row">
      <button class="act ghost" id="da-snd-up" title="загрузить звук">⬆ загрузить…</button>
      <button class="act ghost" id="da-snd-play" title="послушать прямо в панели"${o?.sound ? '' : ' disabled'}>▶ послушать</button>
      <button class="act ghost" id="da-snd-del" title="убрать звук (ctrl+z вернёт)"${o ? '' : ' disabled'}>🗑 удалить</button>
    </div>
    <label class="hint">громкость, % <span class="da-slide"><input type="range" id="da-snd-vol-r" min="0" max="100" value="${volv}"${o ? '' : ' disabled'} /><input type="number" id="da-snd-vol" min="0" max="100" value="${volv}" style="width:60px"${o ? '' : ' disabled'} /></span></label>
    <p class="hint">Звук играет в оверлее со стартом алерта. Озвучка сообщения (вкладка «Озвучка») начинается, когда он доиграет. Второй и следующие звуки — объектами на сцене.</p>`;
  $('#da-snd-file').addEventListener('change', () => daSetSound($('#da-snd-file').value));
  $('#da-snd-up').addEventListener('click', () => daUploadFile('audio/mpeg,audio/ogg,audio/wav,audio/x-m4a,audio/flac', (name) => daSetSound(name)));
  $('#da-snd-del').addEventListener('click', () => {
    if (i < 0) return;
    daEngine.push();
    daObj.objects.splice(i, 1);
    daEngine.rerender();
    daRenderSoundTab();
  });
  $('#da-snd-play').addEventListener('click', () => {
    if (!o?.sound) return;
    try {
      const a = new Audio(`/media/${encodeURIComponent(o.sound)}`);
      a.volume = Math.max(0.001, Math.min(1, Number(o.volume ?? 80) / 100));
      a.play().catch(() => toast('Браузер не дал проиграть — кликни по странице и ещё раз', true));
    } catch { /* превью не критично */ }
  });
  if (o) daPair('#da-snd-vol', () => { daEngine.pushThrottled(); o.volume = Math.max(0, Math.min(100, Number($('#da-snd-vol').value) || 0)); daEngine.renderOnly(); });
}

function daSetSound(name) {
  const i = daObj.objects.findIndex((o) => o.type === 'sound');
  daEngine.push();
  if (i >= 0) {
    if (name) daObj.objects[i].sound = name;
    else daObj.objects.splice(i, 1);
  } else if (name) {
    daObj.objects.push({ id: `sound-${Date.now()}`, type: 'sound', x: 40, y: 40, w: 210, h: 52, opacity: 100, z: daTopZ(), rotate: 0, radius: 12, borderColor: '', borderWidth: 0, visible: true, sound: name, volume: 80 });
  }
  editorDirtyOn('da');
  daEngine.rerender();
  daRenderSoundTab();
}

// ---------- Текст: заголовок + сообщение ----------

/** Объект роли (создаётся, если его нет: снимок истории до создания). */
function daEnsureText(role) {
  const r = daRoles();
  const idx = role === 'title' ? r.title : r.message;
  if (idx >= 0) {
    daObj.objects[idx].role = role; // эвристика стала явной ролью
    return daObj.objects[idx];
  }
  daEngine.push();
  const o = role === 'title'
    ? { id: `text-${Date.now()}-t`, type: 'text', role: 'title', align: 'center', x: 480, y: 420, w: 960, h: 110, opacity: 100, z: daTopZ(), rotate: 0, radius: 0, borderColor: '', borderWidth: 0, visible: true, text: '{username} - {amount}!', color: '#ffd9a0', fontSize: 56, fontFamily: '' }
    : { id: `text-${Date.now()}-m`, type: 'text', role: 'message', align: 'center', x: 560, y: 570, w: 800, h: 90, opacity: 90, z: daTopZ(), rotate: 0, radius: 0, borderColor: '', borderWidth: 0, visible: true, text: '{message}', color: '#fff5eb', fontSize: 30, fontFamily: '' };
  daObj.objects.push(o);
  daEngine.rerender();
  return o;
}

function daRenderTextTab() {
  const r = daRoles();
  const t = r.title >= 0 ? daObj.objects[r.title] : null;
  const m = r.message >= 0 ? daObj.objects[r.message] : null;
  $('#da-tab-text').innerHTML = `
    <label>заголовок <span class="am-sound-row"><input type="text" id="da-tt-title" class="wide" maxlength="400" value="${esc(t?.text ?? '')}" placeholder="{username} - {amount}!" /><button class="act ghost" id="da-tt-title-style" title="шрифт, градиент, обводка, тень, свечение">🎨 стилизовать шрифт</button></span></label>
    <label>сообщение <span class="am-sound-row"><input type="text" id="da-tt-msg" class="wide" maxlength="400" value="${esc(m?.text ?? '')}" placeholder="{message}" /><button class="act ghost" id="da-tt-msg-style" title="шрифт, градиент, обводка, тень, свечение">🎨 стилизовать шрифт</button></span></label>
    <div class="addrow">
      <label><input type="checkbox" id="da-tt-wrap"${m?.wrap === false ? '' : ' checked'} /> переносить строки</label>
      <label title="длинное сообщение уменьшает шрифт, пока не влезет в рамку (не меньше минимума)"><input type="checkbox" id="da-tt-fit"${m?.autoFit === true ? ' checked' : ''} /> уменьшать шрифт, чтобы влезло</label>
      <label class="hint">мин. размер, px <input type="number" id="da-tt-min" min="8" max="200" value="${Number(m?.minFontSize ?? 14)}" style="width:64px" /></label>
      <label class="hint" title="длиннее — обрезается с «…»; 0 — без лимита">макс. длина сообщения <input type="number" id="da-tt-max" min="0" max="1000" value="${Number(m?.maxLength ?? 0)}" style="width:70px" /></label>
    </div>
    <p class="hint">Теги: <code>{username}</code> (или <code>{user}</code>) — ник, <code>{amount}</code> — сумма ₽, <code>{message}</code> — сообщение доната. Нет объекта заголовка/сообщения — появится при вводе. Тексты подчиняются «задержке» и «длительности текста» (вкладка «Основные»).</p>`;
  const bindTpl = (sel, role) => {
    $(sel).addEventListener('input', () => {
      const o = daEnsureText(role);
      daEngine.pushThrottled();
      o.text = $(sel).value;
      daEngine.renderOnly();
    });
    $(sel).addEventListener('change', () => daEngine.rerender());
  };
  bindTpl('#da-tt-title', 'title');
  bindTpl('#da-tt-msg', 'message');
  $('#da-tt-title-style').addEventListener('click', () => daStylerOpen(daEnsureText('title').id));
  $('#da-tt-msg-style').addEventListener('click', () => daStylerOpen(daEnsureText('message').id));
  const msgSet = (fn) => { const o = daEnsureText('message'); daEngine.pushThrottled(); fn(o); daEngine.renderOnly(); };
  $('#da-tt-wrap').addEventListener('change', () => msgSet((o) => { o.wrap = $('#da-tt-wrap').checked; }));
  $('#da-tt-fit').addEventListener('change', () => msgSet((o) => { o.autoFit = $('#da-tt-fit').checked; }));
  $('#da-tt-min').addEventListener('input', () => msgSet((o) => { o.minFontSize = Math.max(8, Math.min(200, Number($('#da-tt-min').value) || 14)); }));
  $('#da-tt-max').addEventListener('input', () => msgSet((o) => { o.maxLength = Math.max(0, Math.min(1000, Math.round(Number($('#da-tt-max').value) || 0))); }));
}

/** Подгон шрифта на сцене редактора (как в оверлее: оценка + доводка измерением). */
function daFitEditorText(div, span, o, k) {
  if (!DAR || !div.isConnected) return;
  const min = Math.max(4, (Number(o.minFontSize) || 14) * k);
  let fs = DAR.daFitFontSize({
    text: span.textContent, fontSize: Number(o.fontSize) || 32, minSize: Number(o.minFontSize) || 14,
    w: Number(o.w) || 100, h: Number(o.h) || 100, lineHeight: Number(o.lineHeight) || 1.2, wrap: o.wrap !== false,
  }) * k;
  div.style.fontSize = `${fs}px`;
  for (let i = 0; i < 80 && fs > min && (span.scrollHeight > div.clientHeight + 1 || span.scrollWidth > div.clientWidth + 1); i++) {
    fs = Math.max(min, fs - Math.max(0.5, fs * 0.05));
    div.style.fontSize = `${fs}px`;
  }
}

// ---------- 🎨 стилизатор шрифта (поповер) ----------

let daStylerId = null;
const DA_WEIGHTS_FONT = [[300, 'тонкий 300'], [400, 'обычный 400'], [500, 'средний 500'], [600, 'полужирный 600'], [700, 'жирный 700'], [800, 'очень жирный 800'], [900, 'чёрный 900']];

function daStylerClose() {
  daStylerId = null;
  $('#da-styler')?.classList.add('hidden');
}

function daStylerOpen(id) {
  const o = daObj.objects.find((x) => x.id === id);
  if (!o || o.type !== 'text') return;
  daStylerId = id;
  const pc = (v, d) => (DAR ? DAR.daParseColor(v, d) : { hex: d, alpha: 100 });
  const sh = pc(o.shadowColor || 'rgba(0,0,0,.85)', '#000000');
  const fontKnown = FONT_CHOICES.some(([v]) => v === (o.fontFamily || ''));
  const num = (v, d) => (v === undefined || v === null || v === '' ? d : v);
  const el = $('#da-styler');
  el.innerHTML = `
    <div class="da-styler-head"><b>🎨 Шрифт: ${esc(o.role === 'title' ? 'заголовок' : o.role === 'message' ? 'сообщение' : String(o.text || 'текст').slice(0, 24))}</b><button class="act ghost" id="dst-close" title="закрыть">✕</button></div>
    <label>семейство <select id="dst-font">${fontOptions(fontKnown ? o.fontFamily : '')}<option value="__custom"${fontKnown ? '' : ' selected'}>свой шрифт…</option></select></label>
    <input type="text" id="dst-font-custom" class="${fontKnown ? 'hidden' : ''}" maxlength="80" placeholder="имя шрифта, установленного в системе (например: Impact)" value="${fontKnown ? '' : esc(o.fontFamily || '')}" />
    <div class="addrow">
      <label class="hint">размер, px <input type="number" id="dst-size" min="8" max="200" value="${Number(o.fontSize) || 48}" style="width:64px" /></label>
      <label class="hint">насыщенность <select id="dst-weight">${DA_WEIGHTS_FONT.map(([v, l]) => `<option value="${v}"${Number(num(o.fontWeight, 700)) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label><input type="checkbox" id="dst-italic"${o.italic === true ? ' checked' : ''} /> курсив</label>
    </div>
    <div class="addrow">
      <label class="hint">цвет <input type="color" id="dst-color" value="${esc(pc(o.color, '#ffffff').hex)}" /></label>
      <label><input type="checkbox" id="dst-grad"${o.gradient === true ? ' checked' : ''} /> градиент →</label>
      <input type="color" id="dst-color2" value="${esc(pc(o.color2 || '#ffb454', '#ffb454').hex)}" />
      <label class="hint">угол <input type="number" id="dst-angle" min="0" max="360" value="${Number(num(o.gradientAngle, 90))}" style="width:60px" /></label>
    </div>
    <div class="addrow">
      <label class="hint">межбуквенный, px <input type="number" id="dst-ls" min="-10" max="50" step="0.5" value="${Number(num(o.letterSpacing, 0))}" style="width:60px" /></label>
      <label class="hint" title="0 — обычная">высота строки <input type="number" id="dst-lh" min="0" max="3" step="0.05" value="${Number(num(o.lineHeight, 0))}" style="width:60px" /></label>
      <label class="hint">выравнивание <select id="dst-align">
        <option value=""${!o.align ? ' selected' : ''}>как было (влево)</option>
        <option value="left"${o.align === 'left' ? ' selected' : ''}>влево</option>
        <option value="center"${o.align === 'center' ? ' selected' : ''}>по центру</option>
        <option value="right"${o.align === 'right' ? ' selected' : ''}>вправо</option>
      </select></label>
    </div>
    <div class="addrow">
      <label class="hint">обводка, px <input type="number" id="dst-sw" min="0" max="20" step="0.5" value="${Number(num(o.strokeWidth, 0))}" style="width:60px" /></label>
      <input type="color" id="dst-sc" value="${esc(pc(o.strokeColor || '#000000', '#000000').hex)}" />
    </div>
    <div class="addrow">
      <label><input type="checkbox" id="dst-sh"${o.shadow === false ? '' : ' checked'} /> тень</label>
      <label class="hint">x <input type="number" id="dst-sx" min="-50" max="50" value="${Number(num(o.shadowX, 0))}" style="width:52px" /></label>
      <label class="hint">y <input type="number" id="dst-sy" min="-50" max="50" value="${Number(num(o.shadowY, 2))}" style="width:52px" /></label>
      <label class="hint">размытие <input type="number" id="dst-sb" min="0" max="100" value="${Number(num(o.shadowBlur, 10))}" style="width:52px" /></label>
      <input type="color" id="dst-shc" value="${esc(sh.hex)}" />
      <label class="hint">прозр. <input type="range" id="dst-sha" min="0" max="100" value="${sh.alpha}" style="width:70px" /></label>
    </div>
    <div class="addrow">
      <label class="hint">свечение, px <input type="number" id="dst-glow" min="0" max="60" value="${Number(num(o.glow, 0))}" style="width:60px" /></label>
      <input type="color" id="dst-glowc" value="${esc(pc(o.glowColor || o.color || '#ffffff', '#ffffff').hex)}" />
    </div>
    <p class="hint">Шрифт должен быть установлен на ПК, где открыт OBS (загрузки своих шрифтов в боте нет).</p>`;
  el.classList.remove('hidden');
  const set = (fn, full = false) => {
    const obj = daObj.objects.find((x) => x.id === daStylerId);
    if (!obj) { daStylerClose(); return; }
    daEngine.pushThrottled();
    fn(obj);
    if (full) daEngine.rerender(); else daEngine.renderOnly();
  };
  const v = (sel) => $(sel).value;
  const n = (sel, min, max, d) => { const x = Number(String($(sel).value).replace(',', '.')); return Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : d; };
  $('#dst-close').addEventListener('click', daStylerClose);
  $('#dst-font').addEventListener('change', () => {
    const custom = v('#dst-font') === '__custom';
    $('#dst-font-custom').classList.toggle('hidden', !custom);
    set((x) => { x.fontFamily = custom ? v('#dst-font-custom').trim() : v('#dst-font'); }, true);
  });
  $('#dst-font-custom').addEventListener('input', () => set((x) => { x.fontFamily = v('#dst-font-custom').replace(/[;{}<>]/g, '').trim().slice(0, 80); }));
  $('#dst-size').addEventListener('input', () => set((x) => { x.fontSize = Math.round(n('#dst-size', 8, 200, 48)); }));
  $('#dst-weight').addEventListener('change', () => set((x) => { x.fontWeight = Number(v('#dst-weight')); }));
  $('#dst-italic').addEventListener('change', () => set((x) => { x.italic = $('#dst-italic').checked; }));
  $('#dst-color').addEventListener('input', () => set((x) => { x.color = v('#dst-color'); }));
  $('#dst-grad').addEventListener('change', () => set((x) => { x.gradient = $('#dst-grad').checked; x.color2 = v('#dst-color2'); }));
  $('#dst-color2').addEventListener('input', () => set((x) => { x.color2 = v('#dst-color2'); }));
  $('#dst-angle').addEventListener('input', () => set((x) => { x.gradientAngle = Math.round(n('#dst-angle', 0, 360, 90)); }));
  $('#dst-ls').addEventListener('input', () => set((x) => { x.letterSpacing = n('#dst-ls', -10, 50, 0); }));
  $('#dst-lh').addEventListener('input', () => set((x) => { x.lineHeight = n('#dst-lh', 0, 3, 0); }));
  $('#dst-align').addEventListener('change', () => set((x) => { x.align = v('#dst-align'); }));
  $('#dst-sw').addEventListener('input', () => set((x) => { x.strokeWidth = n('#dst-sw', 0, 20, 0); x.strokeColor = v('#dst-sc'); }));
  $('#dst-sc').addEventListener('input', () => set((x) => { x.strokeColor = v('#dst-sc'); }));
  const shadowColor = () => (DAR ? DAR.daRgba(v('#dst-shc'), Number(v('#dst-sha'))) : v('#dst-shc'));
  $('#dst-sh').addEventListener('change', () => set((x) => { x.shadow = $('#dst-sh').checked; }));
  for (const [sel, key, min, max, d] of [['#dst-sx', 'shadowX', -50, 50, 0], ['#dst-sy', 'shadowY', -50, 50, 2], ['#dst-sb', 'shadowBlur', 0, 100, 10]]) {
    $(sel).addEventListener('input', () => set((x) => { x[key] = Math.round(n(sel, min, max, d)); }));
  }
  $('#dst-shc').addEventListener('input', () => set((x) => { x.shadowColor = shadowColor(); }));
  $('#dst-sha').addEventListener('input', () => set((x) => { x.shadowColor = shadowColor(); }));
  $('#dst-glow').addEventListener('input', () => set((x) => { x.glow = Math.round(n('#dst-glow', 0, 60, 0)); x.glowColor = v('#dst-glowc'); }));
  $('#dst-glowc').addEventListener('input', () => set((x) => { x.glowColor = v('#dst-glowc'); }));
}

// ---------- Анимация ----------

const DA_ANIM_LABELS = { none: 'нет', fade: 'проявление', slide: 'выезд', 'zoom-in': 'увеличение', 'zoom-out': 'уменьшение', bounce: 'прыжок', shake: 'тряска', flip: 'переворот' };
const DA_DIR_LABELS = { left: 'слева', right: 'справа', top: 'сверху', bottom: 'снизу' };
let daAnimSel = null; // id выбранного объекта на вкладке «Анимация»

function daObjLabel(o) {
  if (o.type === 'text') return `📝 ${o.role === 'title' ? 'заголовок' : o.role === 'message' ? 'сообщение' : 'текст'}: ${String(o.text || '').slice(0, 28)}`;
  return { image: '🖼 картинка', video: '🎬 видео', backdrop: '🟫 подложка' }[o.type] || o.type;
}

function daAnimRowHtml(phase, a) {
  const s = DAR ? DAR.daAnimSpec(a) : { type: 'none', dir: 'left', dur: 0.6, delay: 0 };
  return `<div class="addrow">
      <b class="hint">${phase === 'in' ? 'Вход' : 'Выход'}:</b>
      <select id="da-an-${phase}-type">${Object.entries(DA_ANIM_LABELS).map(([k, l]) => `<option value="${k}"${s.type === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
      <select id="da-an-${phase}-dir" class="${s.type === 'slide' ? '' : 'hidden'}">${Object.entries(DA_DIR_LABELS).map(([k, l]) => `<option value="${k}"${s.dir === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
      <label class="hint">длит., сек <input type="number" id="da-an-${phase}-dur" min="0.1" max="5" step="0.1" value="${s.dur}" style="width:60px" /></label>
      <label class="hint" title="${phase === 'in' ? 'после появления объекта' : 'уйти раньше конца на столько секунд'}">задержка, сек <input type="number" id="da-an-${phase}-delay" min="0" max="30" step="0.1" value="${s.delay}" style="width:60px" /></label>
    </div>`;
}

function daRenderAnimTab() {
  const list = daObj.objects.filter((o) => o.type !== 'sound');
  const pane = $('#da-tab-anim');
  if (!list.length) { pane.innerHTML = '<p class="hint keep">На сцене нет объектов для анимации.</p>'; return; }
  const selObj = daEngine.selected();
  if (!list.some((o) => o.id === daAnimSel)) daAnimSel = (selObj && selObj.type !== 'sound' ? selObj.id : null) ?? list[0].id;
  const o = list.find((x) => x.id === daAnimSel);
  pane.innerHTML = `
    <label>объект <select id="da-an-obj">${list.map((x) => `<option value="${esc(x.id)}"${x.id === daAnimSel ? ' selected' : ''}>${esc(daObjLabel(x))}</option>`).join('')}</select></label>
    ${daAnimRowHtml('in', o.anim?.in)}
    ${daAnimRowHtml('out', o.anim?.out)}
    <div class="am-sound-row">
      <button class="act ghost" id="da-an-play" title="вход → пауза → выход на сцене редактора">▶ превью анимации</button>
      <button class="act ghost" id="da-an-play-all" title="все объекты: вход с задержкой текста, потом выход">▶ превью всего алерта</button>
    </div>
    <p class="hint">Тексты появляются после «задержки текста» (вкладка «Основные»), вход играет поверх неё. Выход заканчивается к концу показа объекта (у текста — к концу «длительности текста», у остального — к концу алерта; общий fade алерта — после).</p>`;
  $('#da-an-obj').addEventListener('change', () => { daAnimSel = $('#da-an-obj').value; daRenderAnimTab(); });
  for (const phase of ['in', 'out']) {
    const upd = () => {
      const obj = daObj.objects.find((x) => x.id === daAnimSel);
      if (!obj) return;
      daEngine.pushThrottled();
      obj.anim = { in: obj.anim?.in ?? { type: 'none' }, out: obj.anim?.out ?? { type: 'none' } };
      obj.anim[phase] = {
        type: $(`#da-an-${phase}-type`).value,
        dir: $(`#da-an-${phase}-dir`).value,
        dur: Number($(`#da-an-${phase}-dur`).value) || 0.6,
        delay: Number($(`#da-an-${phase}-delay`).value) || 0,
      };
      if (DAR) obj.anim[phase] = DAR.daAnimSpec(obj.anim[phase]);
      $(`#da-an-${phase}-dir`).classList.toggle('hidden', obj.anim[phase].type !== 'slide');
      editorDirtyOn('da');
    };
    for (const f of ['type', 'dir', 'dur', 'delay']) $(`#da-an-${phase}-${f}`).addEventListener(f === 'type' || f === 'dir' ? 'change' : 'input', upd);
  }
  $('#da-an-play').addEventListener('click', () => daPreviewAnim([daAnimSel], false));
  $('#da-an-play-all').addEventListener('click', () => daPreviewAnim(daObj.objects.filter((x) => x.type !== 'sound').map((x) => x.id), true));
}

/** Превью анимаций на сцене редактора (Web Animations; кадры — из общего модуля, как в оверлее). */
function daPreviewAnim(ids, timeline) {
  if (!DAR) { toast('Модуль редактора ещё грузится — секунду', true); return; }
  const timing = { durationSec: 30, textDelaySec: timeline ? Number($('#da-tdelay').value) || 0 : 0, textDurationSec: 0 };
  let any = false;
  for (const id of ids) {
    const i = daObj.objects.findIndex((x) => x.id === id);
    const o = daObj.objects[i];
    const div = $(`#da-stage .plp-obj[data-i="${i}"]`);
    if (!o || !div || typeof div.animate !== 'function') continue;
    const base = { rotate: o.rotate, opacity: o.opacity ?? 100 };
    const show = DAR.daObjTimeline(o, timing).showMs;
    const fin = DAR.daAnimFrames(o.anim?.in, 'in', base);
    const tin = DAR.daAnimTiming(o.anim?.in, 'in');
    const inEnd = show + (fin.length ? tin.delay + tin.duration : 0);
    if (show > 0 || fin.length) {
      any = true;
      const frames = fin.length ? fin : [{ opacity: 0 }, { opacity: 0 }];
      div.animate(frames, { ...tin, delay: show + (fin.length ? tin.delay : 0), duration: fin.length ? tin.duration : 1 });
      if (!fin.length) div.animate([{ opacity: 0 }, { opacity: 0 }], { duration: show, fill: 'none' });
    }
    const fout = DAR.daAnimFrames(o.anim?.out, 'out', base);
    if (fout.length) {
      any = true;
      const tout = DAR.daAnimTiming(o.anim?.out, 'out');
      div.animate(fout, { ...tout, delay: inEnd + 900, fill: 'none' });
    }
  }
  if (!any) toast('У выбранного нет анимаций (и задержки текста) — выбери тип входа/выхода', true);
}

// ---------- Дополнительно: фон заголовка/сообщения ----------

function daBgRowHtml(role, o) {
  const c = DAR ? DAR.daParseColor(o?.bg || '', '#000000') : { hex: '#000000', alpha: 0 };
  const on = Boolean(o?.bg);
  return `<div class="addrow">
      <label><input type="checkbox" id="da-bg-${role}-on"${on ? ' checked' : ''}${o ? '' : ' disabled'} /> фон ${role === 'title' ? 'заголовка' : 'сообщения'}</label>
      <input type="color" id="da-bg-${role}-c" value="${esc(c.hex)}"${o ? '' : ' disabled'} />
      <label class="hint">непрозрачность <input type="range" id="da-bg-${role}-a" min="0" max="100" value="${on ? c.alpha : 60}" style="width:110px"${o ? '' : ' disabled'} /> <span id="da-bg-${role}-v">${on ? c.alpha : 60}%</span></label>
      ${o ? '' : '<span class="hint">(объекта нет — создай на вкладке «Текст»)</span>'}
    </div>`;
}

function daRenderExtraTab() {
  const r = daRoles();
  const t = r.title >= 0 ? daObj.objects[r.title] : null;
  const m = r.message >= 0 ? daObj.objects[r.message] : null;
  $('#da-tab-extra').innerHTML = `${daBgRowHtml('message', m)}${daBgRowHtml('title', t)}
    <p class="hint">Фон — цвет с прозрачностью (rgba) под рамкой текста; скругление/обводка рамки — в свойствах объекта на сцене.</p>`;
  for (const [role, o] of [['message', m], ['title', t]]) {
    if (!o) continue;
    const upd = () => {
      daEngine.pushThrottled();
      const a = Number($(`#da-bg-${role}-a`).value);
      $(`#da-bg-${role}-v`).textContent = `${a}%`;
      o.bg = $(`#da-bg-${role}-on`).checked && DAR ? DAR.daRgba($(`#da-bg-${role}-c`).value, a) : '';
      daEngine.renderOnly();
    };
    $(`#da-bg-${role}-on`).addEventListener('change', upd);
    $(`#da-bg-${role}-c`).addEventListener('input', upd);
    $(`#da-bg-${role}-a`).addEventListener('input', upd);
  }
}

// ---------- Озвучка ----------

let daTtsSt = null; // последний /api/tts/status (Silero)

function daTtsFill(t) {
  const x = { ...DA_TTS_DEFAULT(), ...(t && typeof t === 'object' ? t : {}) };
  $('#da-tts-on').checked = x.enabled === true;
  $('#da-tts-engine').value = x.engine === 'silero' ? 'silero' : 'browser';
  $('#da-tts-tpl').value = x.template || '';
  daSetPair('#da-tts-rate', x.rate ?? 1);
  daSetPair('#da-tts-vol', x.volume ?? 100);
  daTtsVoices(x.voice || '');
  daTtsHint();
}

function daTtsCollect() {
  return {
    enabled: $('#da-tts-on').checked,
    engine: $('#da-tts-engine').value === 'silero' ? 'silero' : 'browser',
    template: $('#da-tts-tpl').value.slice(0, 200) || '{username} пишет: {message}',
    voice: $('#da-tts-voice').value || '',
    rate: Math.max(0.5, Math.min(2, Number($('#da-tts-rate').value) || 1)),
    volume: Math.max(0, Math.min(100, Math.round(Number($('#da-tts-vol').value) || 0))),
  };
}

/** Голоса: браузер — из браузера панели (в OBS набор может отличаться), Silero — из настроек TTS. */
function daTtsVoices(want = $('#da-tts-voice')?.value || '') {
  const sel = $('#da-tts-voice');
  if (!sel) return;
  const silero = $('#da-tts-engine').value === 'silero';
  let html;
  let list;
  if (silero) {
    list = (window.__settings?.ttsSilero?.voices?.length ? window.__settings.ttsSilero.voices : ['bandit', 'arthas', 'catgirl', 'anubarak', 'rexxar', 'geralt']).map(String);
    html = `<option value="">— голос по умолчанию (настройки TTS) —</option>${list.map((v) => `<option value="${esc(v)}"${v === want ? ' selected' : ''}>${esc(v)}</option>`).join('')}`;
  } else {
    list = ttsVoices().map((v) => v.name);
    const ru = ttsVoices().filter((v) => /^ru/i.test(String(v.lang || '')));
    const other = ttsVoices().filter((v) => !/^ru/i.test(String(v.lang || '')));
    const opt = (v) => `<option value="${esc(v.name)}"${v.name === want ? ' selected' : ''}>${esc(v.name)}</option>`;
    html = '<option value="">— по умолчанию (первый русский) —</option>'
      + (ru.length ? `<optgroup label="Русские">${ru.map(opt).join('')}</optgroup>` : '')
      + (other.length ? `<optgroup label="Остальные">${other.map(opt).join('')}</optgroup>` : '');
  }
  // фантом: сохранённый голос держим в списке, даже если его нет здесь
  if (want && !list.includes(want)) html += `<option value="${esc(want)}" selected>текущий: ${esc(want)} (нет в этом списке)</option>`;
  sel.innerHTML = html;
}
if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => { if (daEditorOpen() && $('#da-tts-engine').value === 'browser') daTtsVoices(); });

function daTtsHint() {
  const silero = $('#da-tts-engine').value === 'silero';
  $('#da-tts-rate-wrap').classList.toggle('hidden', silero);
  $('#da-tts-hint').textContent = silero
    ? 'Silero: текст уходит в очередь озвучки Silero сразу при донате (синтез — несколько секунд), готовое аудио играет в самом оверлее после звука алерта. Не успело за 25 сек после звука — алерт уйдёт без голоса. Фильтры TTS (латиница, длина, ЧС фраз) действуют и здесь.'
    : 'Голос браузера звучит в самом оверлее (браузер-источник OBS /overlay). Список голосов здесь — из браузера панели; в OBS набор может отличаться — тогда берётся первый русский. Страница с ?tts=0 молчит.';
  const st = daTtsSt;
  const ready = Boolean(st?.enabled && st?.connected);
  const opt = $('#da-tts-engine option[value="silero"]');
  if (opt) opt.disabled = !ready && !silero;
  $('#da-tts-status').textContent = !st ? ''
    : ready ? `Silero: подключено${st.account?.username ? ` как @${st.account.username}` : ''} ✅`
      : 'Silero не подключён — включи и войди в «Настройки → 🗣 TTS»; пока нет связи, озвучка Silero пропускается';
}

async function daTtsRefresh() {
  try { daTtsSt = await api('/api/tts/status'); } catch { daTtsSt = null; }
  daTtsHint();
}
$('#da-tts-engine').addEventListener('change', () => { daTtsVoices(''); daTtsHint(); editorDirtyOn('da'); });
for (const id of ['#da-tts-on', '#da-tts-voice']) $(id).addEventListener('change', () => editorDirtyOn('da'));
$('#da-tts-tpl').addEventListener('input', () => editorDirtyOn('da'));
daPair('#da-tts-rate', () => editorDirtyOn('da'));
daPair('#da-tts-vol', () => editorDirtyOn('da'));

// ---------- тест: ник/сумма/сообщение + «случайный как на стриме» ----------

/** Ник и сообщение теста из полей наверху (пусто — серверные «ТестовыйЗритель» / тестовый текст). */
function daTestWho() {
  const name = String($('#da-test-name')?.value || '').trim().slice(0, 40);
  const msg = String($('#da-test-msg')?.value || '');
  return { name, ...(msg ? { message: msg.slice(0, 300) } : {}) };
}

$('#da-test-random').addEventListener('click', async () => {
  const amount = Number(String($('#da-test-amount').value).replace(',', '.')) || 100;
  try {
    const r = await api('/api/actions/donatealerttest', { method: 'POST', body: JSON.stringify({ random: true, amount, ...daTestWho() }) });
    toast(`🎲 Выпал «${r.tested}» (${amount}₽) — ушёл в оверлей`);
    daQueueRefresh();
  } catch (e) { toast(e.message, true); }
});

// «не повторять подряд» — применяется сразу, как глобальный тумблер
$('#da-norepeat').addEventListener('change', async () => {
  try {
    await putSettings({ donateAlerts: { noRepeat: $('#da-norepeat').checked } });
    toast($('#da-norepeat').checked ? 'Один и тот же алерт подряд больше не выпадет 🎲' : 'Повторы подряд разрешены');
    daProbGlobal();
  } catch (e) { toast(e.message, true); }
});

// ---------- очередь на оверлее: пауза / пропуск / повтор ----------

let daQState = { paused: false, hasLast: false };

function daQueueShow(st) {
  daQState = { ...daQState, ...(st || {}) };
  $('#da-q-pause').textContent = daQState.paused ? '▶ Продолжить' : '⏸ Пауза';
  $('#da-q-replay').disabled = !daQState.hasLast;
  const last = daQState.hasLast ? `последний: «${daQState.lastName || '?'}» — ${daQState.lastUser || '?'}, ${daQState.lastAmount || '?'} ₽` : 'с запуска бота алертов не было';
  $('#da-q-status').textContent = `${daQState.paused ? '⏸ на паузе — новые алерты ждут (до 30). ' : ''}${last}`;
}

async function daQueueRefresh() {
  try { daQueueShow(await api('/api/donatealerts/state')); } catch { /* бот моргнул */ }
}

async function daQueue(op, okText) {
  try {
    daQueueShow(await api('/api/actions/donatealertqueue', { method: 'POST', body: JSON.stringify({ op }) }));
    toast(okText);
  } catch (e) { toast(e.message, true); }
}
$('#da-q-pause').addEventListener('click', () => (daQState.paused
  ? daQueue('resume', 'Алерты донатов продолжаются ▶')
  : daQueue('pause', 'Алерты на паузе ⏸ — текущий доиграет, новые ждут')));
$('#da-q-skip').addEventListener('click', () => daQueue('skip', 'Текущий алерт снят ⏭'));
$('#da-q-replay').addEventListener('click', () => daQueue('replay', 'Последний алерт показан ещё раз 🔁'));

// ---------- экспорт / импорт ----------

$('#da-export-all').addEventListener('click', () => {
  const data = { format: 'twitch-bot-donate-alerts', version: 1, alerts: daAlerts(), presets: daPresets() };
  if (!data.alerts.length && !data.presets.length) { toast('Экспортировать нечего — список пуст', true); return; }
  daDownloadJson(data, 'donate-alerts.json');
  toast('Файл скачан — поделись им или ссылкой на свой хостинг ⬇');
});

async function daApplyImport(v) {
  const mode = document.querySelector('input[name="da-import-mode"]:checked')?.value || 'new';
  const alerts = daAlerts();
  const presets = daPresets();
  if (mode === 'new') {
    // все импортированные — новые алерты со своими id
    const added = v.alerts.map((a) => ({ ...a, id: daNewId() }));
    if (alerts.length + added.length > 50) { toast('Импорт не влезет: максимум 50 алертов', true); return; }
    const nextPresets = [...presets, ...v.presets.map((p) => ({ ...p, id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` }))].slice(-30);
    await putSettings({ donateAlerts: { alerts: [...alerts, ...added], presets: nextPresets } });
    toast(`Импортировано алертов: ${added.length}${v.presets.length ? `, заготовок: ${v.presets.length}` : ''} ✅`);
  } else {
    const targetId = $('#da-import-target').value;
    const target = alerts.find((a) => a.id === targetId);
    if (!target) { toast('Некуда перезаписывать — алертов нет', true); return; }
    if (!v.alerts.length) { toast('В импорте нет алертов', true); return; }
    const src = v.alerts[0]; // перезапись — первый алерт из файла
    const list = alerts.map((a) => (a.id === targetId ? {
      ...a, ...src, id: target.id, enabled: a.enabled, // вкл/выкл цели не сбрасываем
    } : a));
    await putSettings({ donateAlerts: { alerts: list } });
    toast(`Алерт «${target.name}» перезаписан из файла ✅`);
  }
  daRender();
}

async function daImportFrom(text, sourceLabel) {
  try {
    const r = await api('/api/donatealerts/import', { method: 'POST', body: JSON.stringify({ data: text }) });
    await daApplyImport(r);
  } catch (e) {
    toast(`${sourceLabel}: ${e.message}`, true);
  }
}

$('#da-import-file-btn').addEventListener('click', () => $('#da-import-file').click());
$('#da-import-file').addEventListener('change', async () => {
  const file = $('#da-import-file')?.files?.[0];
  $('#da-import-file').value = '';
  if (!file) return;
  if (file.size > 512 * 1024) { toast('Файл больше 512 КБ', true); return; }
  try {
    const text = await file.text();
    await daImportFrom(text, 'Файл');
  } catch (e) { toast(e.message, true); }
});

$('#da-import-url-btn').addEventListener('click', async () => {
  const url = $('#da-import-url').value.trim();
  if (!url) { toast('Вставь ссылку на .json', true); return; }
  const btn = $('#da-import-url-btn');
  btn.disabled = true;
  try {
    const r = await api('/api/donatealerts/import', { method: 'POST', body: JSON.stringify({ url }) });
    await daApplyImport(r);
  } catch (e) { toast(`Ссылка: ${e.message}`, true); }
  finally { btn.disabled = false; }
});

// список алертов рисуется сразу (после loadSettings выше); повторно — после своих сохранений
requestAnimationFrame(daRender);
// превью сцены пересчитывается при показе подвкладки (stage был нулевой ширины, пока hidden)
document.querySelector('[data-subtab="events-donate"]')?.addEventListener('click', () => {
  requestAnimationFrame(() => { if (daEditorOpen()) daEngine.rerender(); });
  daRender();
  daQueueRefresh();
});

// ---------------- 🎯 Сборы (События → подвкладка «Сборы») ----------------
// Цели донатов: состояние — GET /api/goals, управление — экшены /api/actions/goal-*
// (через api(): тот же CSRF-гард панели). Дизайн виджета — сцена EditorEngine,
// как у таймера донатона: зона виджета w×h, объекты indicator/title/progress/
// time/bounds/backdrop/image. Внутренности объектов рисует общий модуль
// /goal-render.js — тот же, что у страницы /goal: превью = виджет на стриме.

let GR = null; // модуль /goal-render.js (app.js — классический скрипт, поэтому динамический import)
const grReady = import('/goal-render.js').then((m) => {
  GR = m;
  const css = document.createElement('style');
  css.textContent = m.GOAL_WIDGET_CSS;
  document.head.appendChild(css);
  return m;
});
let goalsSt = null;      // последний срез /api/goals
let goalEditId = null;   // id цели в форме (null — новая)
let goalListKey = '';    // список перерисовываем только при изменениях (ввод в полях не сбивается)
let goalChatHydrated = false;
const goalHistOpen = new Set(); // раскрытые «📜 история» переживают перерисовку

const goalsVisible = () => Boolean($('#tab-events')?.classList.contains('active')
  && !$('#sub-events-goals')?.classList.contains('hidden'));

// статус цели словами (чистая — selftest извлекает)
function goalStatusOf(g, now) {
  if (!g) return '';
  if (g.active !== true) return g.endedAt ? '■ завершена' : '⏸ не запущена';
  if (g.startAt && now < g.startAt) return '🕒 запланирована';
  if (g.endAt && now >= g.endAt) return '⌛ время вышло';
  return '▶ идёт';
}

// честная строка «куда сейчас идут донаты» (чистая — selftest извлекает)
function goalStatusLine(st, now) {
  if (!st || st.enabled !== true) return '⏸ Сборы выключены — донаты в цели не идут, виджет /goal пустой.';
  const g = (st.goals ?? []).find((x) => x.id === st.defaultGoalId);
  if (!g) return '⚠ Цель по умолчанию не выбрана — донатам некуда идти.';
  const s = goalStatusOf(g, now);
  if (s !== '▶ идёт') return `⚠ Цель по умолчанию «${g.title}» сейчас не принимает донаты: ${s}.`;
  return `✅ Донаты идут в «${g.title}».`;
}

// поле datetime-local ↔ метка времени (местное время браузера)
function goalTsToLocal(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function goalLocalToTs(v) {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}
const goalWhen = (ts) => new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

async function loadGoals() {
  await grReady;
  goalsSt = await api('/api/goals');
  goalsRender();
  gdHydrate(goalsSt);
  gdRefreshPreviewValues();
}

function goalCardHtml(g, st, now) {
  const pct = GR.goalPercent(g.collected, g.target);
  const isDef = g.id === st.defaultGoalId;
  const hist = [...(g.history ?? [])].reverse().slice(0, 50);
  const tt = GR.goalTimeText(g, now);
  return `
    <div class="evcard goal-item${isDef ? ' goal-default' : ''}" data-id="${esc(g.id)}">
      <div class="goal-head">
        <div class="goal-ring" style="--p:${Math.min(100, pct)}"><span>${pct}%</span></div>
        <div class="goal-meta">
          <b title="${esc(g.title)}">${esc(g.title)}</b>
          <span>Собрано ${GR.fmtRub(g.collected)} / ${GR.fmtRub(g.target)} ₽</span>
          <div class="goal-chips"><span class="chip">${esc(goalStatusOf(g, now))}</span>${isDef ? '<span class="chip">⭐ по умолчанию</span>' : ''}${tt ? `<span class="chip">${esc(tt)}</span>` : ''}</div>
        </div>
      </div>
      <div class="goal-actions">
        ${g.active ? '<button class="act ghost goal-stop" title="закончить: донаты в эту цель больше не идут">■ Закончить</button>'
          : '<button class="act goal-start" title="запустить: донаты пойдут, если это цель по умолчанию">▶ Запустить</button>'}
        ${isDef ? '' : '<button class="act ghost goal-mkdef" title="донаты пойдут в эту цель">⭐ по умолчанию</button>'}
        <button class="act ghost goal-edit">✎ Изменить</button>
        <button class="act ghost goal-link" title="скопировать адрес виджета именно этой цели (/goal?id=…)">🔗</button>
        <button class="act ghost goal-del" title="удалить цель вместе с историей">🗑</button>
      </div>
      <div class="goal-adj">
        <input type="number" class="goal-adj-amt" min="0" step="1" placeholder="₽" title="сумма ручной правки" />
        <button class="act ghost goal-plus" title="добавить вручную (в историю — «вручную»)">＋</button>
        <button class="act ghost goal-minus" title="списать вручную">−</button>
        <button class="act ghost goal-setv" title="выставить собранное ровно в эту сумму">выставить</button>
      </div>
      <details class="goal-hist"${goalHistOpen.has(g.id) ? ' open' : ''}>
        <summary class="hint">📜 история (${(g.history ?? []).length}${(g.history ?? []).length > 50 ? ', последние 50' : ''})</summary>
        ${hist.length ? `<ul>${hist.map((h) => `<li>${esc(goalWhen(h.at))} <span class="${h.delta >= 0 ? 'plus' : 'minus'}">${h.delta >= 0 ? '+' : '−'}${GR.fmtRub(Math.abs(h.delta))} ₽</span> · ${GR.goalSourceLabel(h.source)}${h.user ? ` · ${esc(h.user)}` : ''}</li>`).join('')}</ul>` : '<p class="hint keep">пока пусто</p>'}
      </details>
    </div>`;
}

function goalsRender() {
  const st = goalsSt;
  if (!st || !GR) return;
  const now = Date.now();
  $('#goal-enabled').checked = st.enabled === true;
  $('#goal-status').textContent = goalStatusLine(st, now);
  if (!goalChatHydrated) {
    goalChatHydrated = true;
    $('#goal-chat-on').checked = st.chatOnReach === true;
    $('#goal-chat-template').value = st.chatTemplate ?? '';
  }
  const key = JSON.stringify([st.goals, st.defaultGoalId, Math.floor(now / 60_000)]);
  if (key === goalListKey) return;
  // идёт ввод суммы/фокус в списке — перерисуем после, не сбиваем
  if (document.activeElement?.closest?.('#goal-list')) return;
  goalListKey = key;
  const sel = $('#goal-default');
  sel.innerHTML = ['<option value="">— не выбрана —</option>',
    ...st.goals.map((g) => `<option value="${esc(g.id)}"${g.id === st.defaultGoalId ? ' selected' : ''}>${esc(g.title)}</option>`)].join('');
  const typed = new Map([...document.querySelectorAll('#goal-list .goal-item')].map((el) => [el.dataset.id, el.querySelector('.goal-adj-amt')?.value ?? '']));
  $('#goal-list').innerHTML = st.goals.length
    ? st.goals.map((g) => goalCardHtml(g, st, now)).join('')
    : '<p class="hint keep">Целей нет — «＋ Добавить цель». Без цели донаты идут как раньше: таймер и алерты не меняются.</p>';
  for (const el of document.querySelectorAll('#goal-list .goal-item')) {
    const v = typed.get(el.dataset.id);
    if (v) el.querySelector('.goal-adj-amt').value = v;
  }
}

// ответ экшена несёт свежий срез — без лишнего запроса
function goalsApply(r) {
  if (!r?.goals) return;
  goalsSt = r.goals;
  goalListKey = '';
  goalsRender();
  gdRefreshPreviewValues();
}
async function goalAction(name, body = {}) {
  const r = await api(`/api/actions/${name}`, { method: 'POST', body: JSON.stringify(body) });
  goalsApply(r);
  return r;
}

$('#goal-embed-url').value = `${location.origin}/goal`;
$('#goal-embed-open').href = `${location.origin}/goal`;
$('#goal-embed-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#goal-embed-url').value); toast('Скопировано ✅'); }
  catch { $('#goal-embed-url').select(); toast('Выделила поле — Ctrl+C', true); }
});

$('#goal-enabled').addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    await putSettings({ donationGoals: { enabled: on } });
    await loadGoals();
    toast(on ? '🎯 Сборы включены — донаты идут в цель по умолчанию' : 'Сборы выключены — донаты в цели не идут');
  } catch (err) { e.target.checked = !on; toast(err.message, true); }
});

$('#goal-default').addEventListener('change', async (e) => {
  try {
    await goalAction('goal-default', { id: e.target.value || null });
    toast(e.target.value ? '⭐ Цель по умолчанию выбрана' : 'Цель по умолчанию снята — донатам некуда идти', !e.target.value);
  } catch (err) { toast(err.message, true); goalListKey = ''; goalsRender(); }
});

$('#goal-chat-save').addEventListener('click', async () => {
  try {
    await putSettings({ donationGoals: { chatOnReach: $('#goal-chat-on').checked, chatTemplate: $('#goal-chat-template').value } });
    toast('Строка в чат сохранена ✅');
  } catch (err) { toast(err.message, true); }
});

function goalFormOpen(g) {
  goalEditId = g?.id ?? null;
  $('#goal-form-title').textContent = g ? `✎ Цель «${g.title}»` : 'Новая цель';
  $('#goal-f-title').value = g?.title ?? '';
  $('#goal-f-target').value = g?.target ?? '';
  $('#goal-f-start').value = goalTsToLocal(g?.startAt);
  $('#goal-f-end').value = goalTsToLocal(g?.endAt);
  $('#goal-form').classList.remove('hidden');
  $('#goal-f-title').focus();
}
$('#goal-new').addEventListener('click', () => goalFormOpen(null));
$('#goal-f-cancel').addEventListener('click', () => $('#goal-form').classList.add('hidden'));
$('#goal-f-save').addEventListener('click', async () => {
  try {
    await goalAction('goal-save', {
      ...(goalEditId ? { id: goalEditId } : {}),
      title: $('#goal-f-title').value,
      target: Number($('#goal-f-target').value),
      startAt: goalLocalToTs($('#goal-f-start').value),
      endAt: goalLocalToTs($('#goal-f-end').value),
    });
    $('#goal-form').classList.add('hidden');
    toast(goalEditId ? 'Цель сохранена ✅' : 'Цель добавлена ✅ — запусти её кнопкой ▶');
  } catch (err) { toast(err.message, true); }
});

$('#goal-list').addEventListener('toggle', (e) => {
  const item = e.target.closest?.('.goal-item');
  if (!item || !e.target.matches('details')) return;
  if (e.target.open) goalHistOpen.add(item.dataset.id); else goalHistOpen.delete(item.dataset.id);
}, true);

$('#goal-list').addEventListener('click', async (e) => {
  const item = e.target.closest('.goal-item');
  if (!item) return;
  const id = item.dataset.id;
  const g = goalsSt?.goals?.find((x) => x.id === id);
  if (!g) return;
  const amt = () => {
    const raw = item.querySelector('.goal-adj-amt')?.value ?? '';
    return raw === '' ? NaN : Number(raw);
  };
  try {
    if (e.target.closest('.goal-start')) {
      await goalAction('goal-start', { id });
      toast(`▶ «${g.title}» запущена${goalsSt.defaultGoalId === id ? '' : ' (донаты идут только в цель по умолчанию)'}`);
    } else if (e.target.closest('.goal-stop')) {
      await goalAction('goal-stop', { id });
      toast(`■ «${g.title}» закончена — донаты в неё больше не идут`);
    } else if (e.target.closest('.goal-mkdef')) {
      await goalAction('goal-default', { id });
      toast(`⭐ Донаты пойдут в «${g.title}»`);
    } else if (e.target.closest('.goal-edit')) {
      goalFormOpen(g);
    } else if (e.target.closest('.goal-link')) {
      const url = `${location.origin}/goal?id=${encodeURIComponent(id)}`;
      try { await navigator.clipboard.writeText(url); toast('Адрес виджета этой цели скопирован ✅'); }
      catch { toast(url); }
    } else if (e.target.closest('.goal-del')) {
      if (!confirm(`Удалить цель «${g.title}»? История пропадёт.`)) return;
      await goalAction('goal-delete', { id });
      toast('Цель удалена');
    } else if (e.target.closest('.goal-plus') || e.target.closest('.goal-minus')) {
      const n = amt();
      if (!(n > 0)) { toast('Впиши сумму больше нуля', true); return; }
      const minus = Boolean(e.target.closest('.goal-minus'));
      item.querySelector('.goal-adj-amt').value = '';
      await goalAction('goal-adjust', { id, delta: minus ? -n : n });
      toast(`${minus ? '−' : '+'}${GR.fmtRub(n)} ₽ вручную ✅`);
    } else if (e.target.closest('.goal-setv')) {
      const n = amt();
      if (!(n >= 0)) { toast('Впиши сумму (0 и больше)', true); return; }
      item.querySelector('.goal-adj-amt').value = '';
      await goalAction('goal-set', { id, value: n });
      toast(`Собрано выставлено: ${GR.fmtRub(n)} ₽ ✅`);
    }
  } catch (err) { toast(err.message, true); }
});

// ---------- 🎨 редактор дизайна: сцена EditorEngine ----------
const GD_PAD = 30; // поля вокруг зоны виджета в сцене редактора, px зоны
let gdEd = { w: 600, h: 140, objects: [], milestones: [], celebrate: true }; // objects — живой массив движка
let gdSaved = null;        // сохранённый дизайн (карточка «Ваши настройки»)
let gdSavedKey = '';       // гидратация — только при реальной смене сохранённого
let gdBefore = null;       // черновик до пресета/дефолта («↩ Вернуть как было»)
let gdMedia = null;        // кэш картинок overlay-media/
let gdValuesKey = '';
const GD_TYPE_RU = { indicator: '📊 индикатор', title: '🏷 заголовок', progress: '💯 прогресс', time: '⏳ время', bounds: '↔ границы 0…цель', backdrop: '🟫 подложка', image: '🖼 картинка' };
const GD_KIND_RU = { bar: 'полоса', vbar: 'вертикальная', circle: 'круг', image: 'заливка картинкой' };
const GD_IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'apng'];

function gdK() {
  const s = $('#gd-stage');
  return s && s.clientWidth ? Math.min(1.5, s.clientWidth / (gdEd.w + GD_PAD * 2)) : 1;
}
function gdLayoutStage() {
  const s = $('#gd-stage');
  if (s) s.style.height = `${Math.round((gdEd.h + GD_PAD * 2) * gdK())}px`;
}

// чем наполнено превью: живые числа цели по умолчанию, пример — если цели нет,
// или «пример заполнения» с выбранным процентом
function gdPreviewGoal() {
  const real = goalsSt?.goals?.find((g) => g.id === goalsSt.defaultGoalId) ?? null;
  const base = real ?? { id: 'sample', title: 'На новый микрофон', target: 10000, collected: 6500, active: true, startAt: null, endedAt: null, endAt: Date.now() + (2 * 24 + 3) * 3_600_000 };
  if ($('#gd-pv-on')?.checked) {
    const p = Number($('#gd-pv')?.value) || 0;
    return { ...base, collected: Math.round(Number(base.target) * p) / 100 };
  }
  return base;
}
function gdPreviewNote() {
  const real = goalsSt?.goals?.find((g) => g.id === goalsSt?.defaultGoalId);
  if ($('#gd-pv-on')?.checked) return `превью: пример заполнения ${$('#gd-pv').value}% (на стриме — живые числа)`;
  return real ? `превью: живые числа цели по умолчанию «${real.title}»` : 'превью: пример с тестовыми числами (цель по умолчанию не выбрана)';
}

function gdRenderObj(o, div, api) {
  div.style.border = ''; // рамку рисует сам объект (индикатор/подложка) — движковую снимаем
  div.style.opacity = String(o.visible === false ? (o.opacity / 100) * 0.25 : o.opacity / 100);
  div.style.outline = o.visible === false ? '2px dashed #f59e0b' : '';
  div.title = o.visible === false ? 'скрыт (не виден на стриме)' : '';
  div.style.transform = o.rotate ? `rotate(${o.rotate}deg)` : '';
  if (!GR) { div.textContent = GD_TYPE_RU[o.type] ?? o.type; return; }
  const goal = gdPreviewGoal();
  div.innerHTML = GR.goalObjInner(o, { goal, milestones: GR.normalizeGoalMilestones(gdEd.milestones), k: api.k(), now: Date.now(), preview: true });
  GR.goalApplyProgress(div, goal, goal.collected);
}

// ---------- свойства: описания полей по типу объекта ----------
const GD_WEIGHTS = [[400, 'обычный'], [600, 'полужирный'], [700, 'жирный'], [800, 'очень жирный'], [900, 'чёрный']];
const GD_ALIGNS = [['left', 'слева'], ['center', 'по центру'], ['right', 'справа']];
// реакция виджета на донат — размах по сумме доната относительно цели
const GD_REACT_OPTS = [['none', 'нет'], ['shake', 'тряска'], ['pulse', 'пульс'], ['flash', 'вспышка'], ['coins', 'монетки']];
function gdGroups(o) {
  const groups = [{ title: 'Объект', fields: [
    { k: 'visible', t: 'chk', l: 'видимый на стриме' },
    { k: 'opacity', t: 'range', l: 'прозрачность', min: 0, max: 100, u: '%' },
    { k: 'rotate', t: 'range', l: 'поворот', min: -15, max: 15, u: '°' },
  ] }];
  if (GR.GOAL_TEXT_TYPES.includes(o.type)) {
    if (o.type === 'progress') groups.push({ title: 'Текст прогресса', fields: [{ k: 'format', t: 'sel', l: 'формат', opts: [['amount', '5 000 / 10 000 ₽'], ['percent', '50%'], ['amountPercent', '5 000 ₽ (50%)'], ['full', '5 000 / 10 000 ₽ (50%)']] }] });
    if (o.type === 'bounds') groups.push({ title: 'Границы', fields: [{ k: 'orient', t: 'sel', l: 'расположение', opts: [['h', 'в строку: 0 … цель'], ['v', 'в столбик: цель сверху, 0 снизу']] }] });
    if (o.type === 'time') groups.push({ title: 'Время', fields: [{ k: '_hint', t: 'note', l: '«осталось 2 д 3 ч»; у цели без даты конца строка на стриме скрыта' }] });
    groups.push({ title: 'Шрифт', fields: [
      { k: 'fontFamily', t: 'font', l: 'семейство' },
      { k: 'fontSize', t: 'num', l: 'размер', min: 8, max: 160 },
      { k: 'color', t: 'color', l: 'цвет' },
      { k: 'fontWeight', t: 'sel', l: 'жирность', opts: GD_WEIGHTS, num: true },
      { k: 'align', t: 'sel', l: 'выравнивание', opts: GD_ALIGNS },
      { k: 'stroke', t: 'range', l: 'обводка', min: 0, max: 10, u: 'px' },
      { k: 'strokeColor', t: 'color', l: 'цвет обводки' },
      { k: 'shadow', t: 'chk', l: 'тень' },
    ] });
  } else if (o.type === 'indicator') {
    const f = [{ k: 'kind', t: 'sel', l: 'тип', opts: [['bar', 'горизонтальная полоса'], ['vbar', 'вертикальная полоса'], ['circle', 'круг'], ['image', 'заливка картинкой']], rebuild: true }];
    if (o.kind === 'image') {
      f.push(
        { k: 'imageFull', t: 'img', l: 'полная', fit: true },
        { k: 'imageEmpty', t: 'img', l: 'пустая', none: '— нет: полная, приглушённая —' },
        { k: 'imageDir', t: 'sel', l: 'направление', opts: [['up', 'снизу вверх'], ['down', 'сверху вниз'], ['right', 'слева направо'], ['left', 'справа налево'], ['circle', 'по кругу']] },
        { k: '_fit', t: 'fit', l: '⤢ рамку под пропорции картинки' },
        { k: 'liquid', t: 'chk', l: '💧 жидкость (волна + пузырьки; кроме «по кругу»)' },
        { k: 'react', t: 'sel', l: 'реакция на донат', opts: GD_REACT_OPTS },
        { k: '_hint', t: 'note', l: 'PNG с прозрачностью (бутылка, сердце) заливается по форме: пустая снизу, полная сверху под обрезкой.' },
      );
      groups.push({ title: 'Индикатор', fields: f });
      return groups;
    }
    if (o.kind === 'circle') {
      f.push({ k: 'thickness', t: 'num', l: 'толщина кольца', min: 2, max: 200 }, { k: 'radius', t: 'chk', l: 'круглые концы дуги', map: (v) => v > 0, unmap: (b) => (b ? 18 : 0) });
    } else {
      f.push({ k: 'radius', t: 'num', l: 'закругление', min: 0, max: 500 }, { k: 'ticks', t: 'chk', l: 'засечки вех' }, { k: 'liquid', t: 'chk', l: '💧 жидкость (волна + пузырьки)' });
    }
    f.push({ k: 'react', t: 'sel', l: 'реакция на донат', opts: GD_REACT_OPTS });
    f.push({ k: 'borderWidth', t: 'num', l: 'обводка, px', min: 0, max: 20 }, { k: 'borderColor', t: 'color', l: 'цвет обводки' }, { k: 'trackColor', t: 'color', l: 'фон шкалы' });
    groups.push({ title: 'Индикатор', fields: f });
    const fill = [{ k: 'fillMode', t: 'sel', l: 'заливка', opts: [['solid', 'цвет'], ['gradient', 'градиент']], rebuild: true }, { k: 'fillColor', t: 'color', l: o.fillMode === 'gradient' ? 'цвет 1' : 'цвет' }];
    if (o.fillMode === 'gradient') fill.push({ k: 'fillColor2', t: 'color', l: 'цвет 2' }, { k: 'fillAngle', t: 'range', l: 'угол', min: 0, max: 360, u: '°' });
    groups.push({ title: 'Заливка', fields: fill });
  } else if (o.type === 'backdrop') {
    groups.push({ title: 'Подложка', fields: [
      { k: 'color', t: 'color', l: 'цвет' },
      { k: 'radius', t: 'num', l: 'закругление', min: 0, max: 500 },
      { k: 'borderWidth', t: 'num', l: 'обводка, px', min: 0, max: 20 },
      { k: 'borderColor', t: 'color', l: 'цвет обводки' },
      { k: 'image', t: 'img', l: 'картинка вместо цвета' },
    ] });
  } else {
    groups.push({ title: 'Картинка', fields: [{ k: 'image', t: 'img', l: 'файл' }, { k: 'radius', t: 'num', l: 'закругление', min: 0, max: 500 }] });
  }
  return groups;
}

function gdField(f, o) {
  const v = f.map ? f.map(o[f.k]) : o[f.k];
  switch (f.t) {
    case 'num': return `<label class="hint">${f.l} <input type="number" data-gp="${f.k}" min="${f.min}" max="${f.max}" value="${esc(v)}" /></label>`;
    case 'range': return `<label class="hint">${f.l} <input type="range" data-gp="${f.k}" min="${f.min}" max="${f.max}" value="${esc(v)}" style="width:100px" /> <span data-gpv="${f.k}">${esc(v)}${f.u ?? ''}</span></label>`;
    case 'color': return `<label class="hint">${f.l} <input type="color" data-gp="${f.k}" value="${esc(v)}" /></label>`;
    case 'chk': return `<label class="hint"><input type="checkbox" data-gp="${f.k}"${v ? ' checked' : ''} /> ${f.l}</label>`;
    case 'sel': return `<label class="hint">${f.l} <select data-gp="${f.k}">${f.opts.map(([ov, ol]) => `<option value="${esc(ov)}"${String(ov) === String(v) ? ' selected' : ''}>${esc(ol)}</option>`).join('')}</select></label>`;
    case 'font': return `<label class="hint">${f.l} <select data-gp="${f.k}" style="max-width:240px">${fontOptions(v)}</select></label>`;
    case 'img': return `<label class="hint">${f.l} <select data-gp="${f.k}" data-gimg="1" style="max-width:220px"><option value="">${esc(f.none ?? '— не задано —')}</option>${v ? `<option value="${esc(v)}" selected>${esc(v)}</option>` : ''}</select> <button class="act ghost" data-gup="${f.k}" title="загрузить картинку с компьютера">⬆</button></label>`;
    case 'fit': return `<button class="act ghost" data-gfit="1" title="высота рамки — по пропорциям картинки «полная»: обрезка заливки совпадёт с картинкой">${f.l}</button>`;
    default: return `<span class="hint">${esc(f.l)}</span>`;
  }
}

function gdProps(o) {
  if (!GR) return '';
  return gdGroups(o).map((g) => `<div class="gd-grp"><b>${esc(g.title)}</b>${g.fields.map((f) => gdField(f, o)).join('')}</div>`).join('');
}

async function gdMediaList() {
  if (!gdMedia) gdMedia = ((await api('/api/media')).files ?? []).filter((f) => GD_IMG_EXT.includes(fileExt(f)));
  return gdMedia;
}

// загрузка картинки в overlay-media/ (сырые байты — как у остальных редакторов)
async function gdPickUpload() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml';
  const file = await new Promise((resolve) => { inp.onchange = () => resolve(inp.files?.[0] ?? null); inp.click(); });
  if (!file) return null;
  const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  gdMedia = null;
  return file.name;
}

// рамка индикатора-картинки под пропорции «полной»: обрезка совпадает с картинкой
function gdFitToImage(o, api) {
  if (!o.imageFull) { toast('Сначала выбери картинку «полная»', true); return; }
  const img = new Image();
  img.onload = () => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    api.push();
    o.h = Math.max(8, Math.round((o.w * img.naturalHeight) / img.naturalWidth));
    api.rerender();
  };
  img.src = `/media/${encodeURIComponent(o.imageFull)}`;
}

function gdBind(o, api) {
  const box = $('#gd-props');
  if (!box || !GR) return;
  const fields = new Map(gdGroups(o).flatMap((g) => g.fields).map((f) => [f.k, f]));
  const norm = () => Object.assign(o, GR.normalizeGoalObject(o));
  for (const el of box.querySelectorAll('[data-gp]')) {
    const f = fields.get(el.dataset.gp);
    if (!f) continue;
    const read = () => {
      let v = el.type === 'checkbox' ? el.checked : el.value;
      if (f.t === 'num' || f.t === 'range' || f.num) v = Number(v);
      return f.unmap ? f.unmap(v) : v;
    };
    const live = ['range', 'color', 'number'].includes(el.type);
    if (live) {
      el.addEventListener('input', () => {
        api.pushThrottled();
        o[f.k] = read();
        const s = box.querySelector(`[data-gpv="${f.k}"]`);
        if (s) s.textContent = `${el.value}${f.u ?? ''}`;
        norm();
        api.renderOnly();
      });
      el.addEventListener('change', () => { norm(); api.rerender(); });
    } else {
      el.addEventListener('change', () => {
        api.push();
        o[f.k] = read();
        norm();
        if (f.k === 'imageFull' && o.imageFull) gdFitToImage(o, api);
        api.rerender();
      });
    }
  }
  // списки картинок — асинхронно, текущий выбор уже стоит
  gdMediaList().then((files) => {
    for (const el of box.querySelectorAll('[data-gimg]')) {
      const cur = o[el.dataset.gp] || '';
      const first = el.querySelector('option')?.outerHTML ?? '';
      el.innerHTML = first + files.map((f) => `<option value="${esc(f)}"${f === cur ? ' selected' : ''}>${esc(f)}</option>`).join('');
      el.value = cur;
    }
  }).catch(() => {});
  for (const b of box.querySelectorAll('[data-gup]')) {
    b.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        const name = await gdPickUpload();
        if (!name) return;
        api.push();
        o[b.dataset.gup] = name;
        norm();
        toast(`«${name}» загружен ✅`);
        if (b.dataset.gup === 'imageFull') gdFitToImage(o, api);
        api.rerender();
      } catch (err) { toast(err.message, true); }
    });
  }
  box.querySelector('[data-gfit]')?.addEventListener('click', () => gdFitToImage(o, api));
}

const gdType = (type, copyable) => ({
  label: GD_TYPE_RU[type],
  copyable, // индикатор и тексты — по одному на виджет: не копируются и не удаляются (только прячутся)
  render: gdRenderObj,
  props: (o) => gdProps(o),
  bind: (o, api) => gdBind(o, api),
});

const gdEngine = EditorEngine.create({
  stage: $('#gd-stage'),
  chips: $('#gd-objects'),
  props: $('#gd-props'),
  objects: gdEd.objects,
  k: gdK,
  zone: () => ({ ox: GD_PAD, oy: GD_PAD, w: gdEd.w, h: gdEd.h, label: `зона виджета ${gdEd.w}×${gdEd.h} = размер OBS-источника /goal` }),
  onChange: () => editorDirtyOn('goal'),
  hotkeyGate: goalsVisible,
  pasteScheduler: deferEditorInternalPaste, // ctrl+v с картинкой из буфера важнее внутреннего
  chipText: (o) => `${o.visible === false ? '🚫 ' : ''}${GD_TYPE_RU[o.type] ?? esc(o.type)}${o.type === 'indicator' ? ` · ${GD_KIND_RU[o.kind] ?? ''}` : ''}`,
  propsHint: '<p class="hint">Индикатор и тексты — по одному на виджет: не удаляются, а прячутся галкой «видимый на стриме». Подложек и картинок — сколько угодно.</p>',
  types: {
    indicator: gdType('indicator', false),
    title: gdType('title', false),
    progress: gdType('progress', false),
    time: gdType('time', false),
    bounds: gdType('bounds', false),
    backdrop: gdType('backdrop', true),
    image: gdType('image', true),
  },
});
// №16: жесты движка и поля свойств — черновик «грязный» (паттерн dt)
{
  const pushRaw = gdEngine.push.bind(gdEngine);
  const pushThrRaw = gdEngine.pushThrottled.bind(gdEngine);
  gdEngine.push = () => { editorDirtyOn('goal'); pushRaw(); };
  gdEngine.pushThrottled = () => { editorDirtyOn('goal'); pushThrRaw(); };
}

function gdDraft() {
  return { w: gdEd.w, h: gdEd.h, objects: gdEd.objects, milestones: gdEd.milestones, celebrate: gdEd.celebrate };
}
const gdSnapshot = () => JSON.parse(JSON.stringify(gdDraft()));

function gdSyncWidgetInputs() {
  $('#gd-w').value = gdEd.w;
  $('#gd-h').value = gdEd.h;
  $('#gd-celebrate').checked = gdEd.celebrate !== false;
  gdMsRender();
}

// дизайн (нормальный) → черновик редактора; массив objects тот же — движок держит ссылку
function gdApplyDesign(d) {
  gdEd.w = d.w;
  gdEd.h = d.h;
  gdEd.milestones = d.milestones.map((m) => ({ ...m }));
  gdEd.celebrate = d.celebrate !== false;
  gdEd.objects.length = 0;
  gdEd.objects.push(...JSON.parse(JSON.stringify(d.objects)));
  gdSyncWidgetInputs();
  gdLayoutStage();
  gdEngine.select(-1); // прежнее выделение указывало в старую сцену — снимаем (заодно рендер)
  gdRenderPresets();
}

function gdHydrate(st) {
  if (!GR) return;
  const saved = GR.normalizeGoalDesign(st?.design);
  const key = JSON.stringify(saved);
  if (key === gdSavedKey) return; // сохранённое не менялось — сцену (и жест мышью) не трогаем
  gdSavedKey = key;
  gdSaved = saved;
  if (editorDirty.has('goal')) { gdRenderPresets(); return; } // несохранённый черновик не затираем
  gdApplyDesign(saved);
}

// живые числа в превью: сумма — точечно (без пересборки сцены), название/цель/
// время — пересборкой раз в смену (минутная метка — «осталось …»)
function gdRefreshPreviewValues() {
  if (!GR) return;
  const goal = gdPreviewGoal();
  $('#gd-pv-note').textContent = gdPreviewNote();
  const key = JSON.stringify([goal.id, goal.title, goal.target, goal.endAt, goal.startAt, goal.active, goal.endedAt, Math.floor(Date.now() / 60_000)]);
  if (key !== gdValuesKey) {
    gdValuesKey = key;
    gdEngine.renderOnly();
    return;
  }
  GR.goalApplyProgress($('#gd-stage'), goal, goal.collected);
}

function gdRenderPresets() {
  const box = $('#gd-presets');
  if (!box || !GR) return;
  const goal = gdPreviewGoal();
  const game = $('#gd-gamebg')?.checked;
  const cards = [
    ...(gdSaved ? [{ id: '__own', name: '⭐ Ваши настройки (сохранённые)', design: gdSaved, own: true }] : []),
    ...GR.GOAL_PRESETS.map((p) => ({ id: p.id, name: p.name, design: { w: p.w, h: p.h, objects: p.objects, milestones: gdEd.milestones } })),
  ];
  box.innerHTML = cards.map((c) => {
    const d = GR.normalizeGoalDesign(c.design);
    const k = Math.min(190 / d.w, 88 / d.h);
    return `<button type="button" class="gd-preset${c.own ? ' gd-own' : ''}" data-preset="${esc(c.id)}" title="${c.own ? 'вернуть черновик к сохранённому дизайну' : 'применить пресет (с подтверждением)'}">
      <div class="gd-mini${game ? ' gd-game' : ''}">${GR.goalSceneHtml(d, goal, { k })}</div><span>${esc(c.name)}</span></button>`;
  }).join('');
  for (const mini of box.querySelectorAll('.gd-mini')) GR.goalApplyProgress(mini, goal, goal.collected);
}

$('#gd-presets').addEventListener('click', (e) => {
  const b = e.target.closest('[data-preset]');
  if (!b || !GR) return;
  const id = b.dataset.preset;
  if (id === '__own') {
    if (!gdSaved) return;
    if (editorDirty.has('goal') && !confirm('Вернуть черновик к сохранённому дизайну? Несохранённые правки пропадут (вернуть — «↩ Вернуть как было»).')) return;
    gdBefore = gdSnapshot();
    gdApplyDesign(gdSaved);
    editorDirtyOff('goal');
    $('#gd-undo-preset').classList.remove('hidden');
    toast('Черновик = сохранённый дизайн');
    return;
  }
  const p = GR.GOAL_PRESETS.find((x) => x.id === id);
  if (!p) return;
  if (!confirm(`Применить пресет «${p.name}»? Раскладка и стиль заменятся (вехи и празднование останутся). Вернуть — кнопкой «↩ Вернуть как было».`)) return;
  gdBefore = gdSnapshot();
  gdApplyDesign(GR.applyGoalPreset(gdDraft(), p));
  editorDirtyOn('goal');
  $('#gd-undo-preset').classList.remove('hidden');
  toast(`Пресет «${p.name}» в черновике — не забудь «💾 Сохранить дизайн»`);
});

$('#gd-undo-preset').addEventListener('click', () => {
  if (!gdBefore || !GR) return;
  gdApplyDesign(GR.normalizeGoalDesign(gdBefore));
  gdBefore = null;
  editorDirtyOn('goal');
  $('#gd-undo-preset').classList.add('hidden');
  toast('Вернула как было (не забудь сохранить)');
});

$('#gd-reset').addEventListener('click', () => {
  if (!GR || !confirm('Стартовая раскладка (полоса с прогрессом внутри)? Вехи и празднование останутся.')) return;
  gdBefore = gdSnapshot();
  gdApplyDesign(GR.normalizeGoalDesign({ milestones: gdEd.milestones, celebrate: gdEd.celebrate }));
  editorDirtyOn('goal');
  $('#gd-undo-preset').classList.remove('hidden');
  toast('Дефолтная раскладка (не забудь сохранить)');
});

$('#gd-save').addEventListener('click', async () => {
  try {
    await putSettings({ donationGoals: { design: gdDraft() } });
    editorDirtyOff('goal');
    gdBefore = null;
    $('#gd-undo-preset').classList.add('hidden');
    gdSavedKey = ''; // перечитать сохранённое (сервер нормализовал) — сцена встанет ровно как на стриме
    await loadGoals();
    toast('Дизайн сбора сохранён ✅ — виджет /goal обновился');
  } catch (err) { toast(err.message, true); }
});

const gdSizeApply = () => {
  gdEngine.push();
  gdEd.w = Math.max(120, Math.min(1920, Math.round(Number($('#gd-w').value) || 600)));
  gdEd.h = Math.max(60, Math.min(1080, Math.round(Number($('#gd-h').value) || 140)));
  gdSyncWidgetInputs();
  gdLayoutStage();
  gdEngine.rerender();
};
$('#gd-w').addEventListener('change', gdSizeApply);
$('#gd-h').addEventListener('change', gdSizeApply);

$('#gd-gamebg').addEventListener('change', () => {
  const on = $('#gd-gamebg').checked;
  $('#gd-stage').classList.toggle('gd-game', on);
  try { localStorage.setItem('panel:goal:gamebg', on ? '1' : ''); } catch {}
  gdRenderPresets();
});
try {
  if (localStorage.getItem('panel:goal:gamebg') === '1') {
    $('#gd-gamebg').checked = true;
    $('#gd-stage').classList.add('gd-game');
  }
} catch {}

const gdPvApply = () => {
  $('#gd-pv-val').textContent = `${$('#gd-pv').value}%`;
  gdValuesKey = '';
  gdRefreshPreviewValues();
  gdRenderPresets();
};
$('#gd-pv').addEventListener('input', () => { if (!$('#gd-pv-on').checked) $('#gd-pv-on').checked = true; gdPvApply(); });
$('#gd-pv-on').addEventListener('change', gdPvApply);

$('#gd-celebrate').addEventListener('change', () => {
  gdEd.celebrate = $('#gd-celebrate').checked;
  editorDirtyOn('goal');
});

// ---------- вехи ----------
function gdMsRender() {
  const box = $('#gd-ms-list');
  if (!box) return;
  box.innerHTML = gdEd.milestones.length
    ? gdEd.milestones.map((m, i) => `<div class="gd-ms-row" data-i="${i}">🏁
        <input type="number" class="gd-ms-a" min="1" step="1" value="${esc(m.amount)}" title="сумма, ₽" />
        <input type="text" class="gd-ms-l" maxlength="40" value="${esc(m.label)}" placeholder="подпись (пусто — сумма)" style="width:220px" />
        <button class="act ghost gd-ms-del" title="удалить веху">🗑</button></div>`).join('')
    : '<p class="hint keep">Вех нет.</p>';
}
function gdMsCommit() {
  gdEd.milestones = GR ? GR.normalizeGoalMilestones(gdEd.milestones) : gdEd.milestones;
  editorDirtyOn('goal');
  gdMsRender();
  gdEngine.renderOnly();
}
$('#gd-ms-add').addEventListener('click', () => {
  const amount = Number($('#gd-ms-amount').value);
  if (!(amount > 0)) { toast('Сумма вехи — больше нуля', true); return; }
  if (gdEd.milestones.length >= 20) { toast('Вех максимум 20', true); return; }
  gdEd.milestones.push({ amount, label: $('#gd-ms-label').value.trim() });
  $('#gd-ms-amount').value = '';
  $('#gd-ms-label').value = '';
  gdMsCommit();
});
$('#gd-ms-list').addEventListener('change', (e) => {
  const row = e.target.closest('.gd-ms-row');
  if (!row) return;
  const m = gdEd.milestones[Number(row.dataset.i)];
  if (!m) return;
  if (e.target.matches('.gd-ms-a')) m.amount = Number(e.target.value);
  if (e.target.matches('.gd-ms-l')) m.label = e.target.value;
  gdMsCommit();
});
$('#gd-ms-list').addEventListener('click', (e) => {
  const row = e.target.closest('.gd-ms-row');
  if (!row || !e.target.closest('.gd-ms-del')) return;
  gdEd.milestones.splice(Number(row.dataset.i), 1);
  gdMsCommit();
});

// ---------- добавить подложку / картинку ----------
$('#gd-add-backdrop').addEventListener('click', () => {
  if (!GR) return;
  gdEngine.push();
  gdEd.objects.push(GR.normalizeGoalObject({ id: `backdrop-${Date.now().toString(36)}`, type: 'backdrop', x: 0, y: 0, w: gdEd.w, h: gdEd.h, opacity: 70, z: 0 }));
  gdEngine.rerender();
  gdEngine.select(gdEd.objects.length - 1);
  toast('Подложка добавлена под всё 🟫');
});
function gdInsertImage(name) {
  if (!GR) return;
  gdEngine.push();
  const s = Math.min(120, gdEd.h);
  gdEd.objects.push(GR.normalizeGoalObject({ id: `image-${Date.now().toString(36)}`, type: 'image', x: Math.round((gdEd.w - s) / 2), y: Math.round((gdEd.h - s) / 2), w: s, h: s, z: gdEd.objects.length + 1, image: name }));
  gdEngine.rerender();
  gdEngine.select(gdEd.objects.length - 1);
}
function gdInsertClipboardImage(name) { gdInsertImage(name); }
$('#gd-add-image').addEventListener('click', () => $('#gd-image-file').click());
$('#gd-image-file').addEventListener('change', async () => {
  const file = $('#gd-image-file').files?.[0];
  if (!file) return;
  try {
    const r = await fetch(`/api/media/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    gdMedia = null;
    $('#gd-image-file').value = '';
    gdInsertImage(file.name);
    toast('Картинка добавлена 🖼');
  } catch (err) { toast(err.message, true); }
});

// ---------- праздник: в превью и на живом виджете ----------
$('#gd-cel-preview').addEventListener('click', () => {
  const stage = $('#gd-stage');
  if (!stage || !GR) return;
  const k = gdK();
  const ov = document.createElement('div');
  ov.className = 'gw';
  ov.style.cssText = `position:absolute;left:${GD_PAD * k}px;top:${GD_PAD * k}px;width:${gdEd.w * k}px;height:${gdEd.h * k}px;pointer-events:none;z-index:50`;
  stage.appendChild(ov);
  GR.goalCelebrate(ov, '🎉 Цель собрана!');
  setTimeout(() => ov.remove(), 2800);
});
$('#gd-cel-live').addEventListener('click', async () => {
  if (goalsSt?.enabled !== true) { toast('Сборы выключены — виджет /goal пустой, праздновать некому', true); return; }
  if (!goalsSt?.defaultGoalId) { toast('Цель по умолчанию не выбрана — виджет /goal пустой', true); return; }
  try {
    await api('/api/actions/goal-test', { method: 'POST', body: '{}' });
    toast('🎉 Празднование отправлено на виджет /goal (сохранённый дизайн)');
  } catch (err) { toast(err.message, true); }
});

// ---------- когда грузить / перерисовывать ----------
document.querySelector('[data-subtab="events-goals"]')?.addEventListener('click', () => {
  requestAnimationFrame(() => { gdLayoutStage(); gdEngine.rerender(); });
  loadGoals().catch((err) => toast(`Сборы: ${err.message}`, true));
});
document.querySelector('.tab[data-tab="events"]')?.addEventListener('click', () => {
  if (goalsVisible()) requestAnimationFrame(() => { gdLayoutStage(); gdEngine.rerender(); });
});
window.addEventListener('resize', () => { if (goalsVisible()) { gdLayoutStage(); gdEngine.rerender(); } });
// живые числа (донаты идут) — пока подвкладка на экране
setInterval(() => {
  if (goalsVisible() && document.visibilityState === 'visible') loadGoals().catch(() => {});
}, 4000);
loadGoals().then(() => { if (goalsVisible()) { gdLayoutStage(); gdEngine.rerender(); } }).catch(() => {});

// ---------------- 🗣 TTS: озвучка чата через Silero (Настройки → 🗣 TTS) ----------------
// Секреты Telegram панель не видит: /api/tts/status отдаёт только факты (установлено,
// подключено как @ник, шаг входа). Поля api_hash/кода/пароля после отправки чистятся.

let ttsHydrated = false; // форма заполнена с сервера — пустую форму не сохраняем

async function loadTtsSettings() {
  const t = (await api('/api/settings')).ttsSilero ?? {};
  const set = (id, v) => { const el = $(`#${id}`); if (el && document.activeElement !== el) el.value = v; };
  $('#tss-enabled').checked = t.enabled === true;
  set('tts-target', t.targetBot ?? 'silero_voice_bot');
  set('tts-voices', (t.voices ?? []).join(', '));
  set('tts-default-voice', t.defaultVoice ?? '');
  set('tts-maxlen', t.maxLength ?? 350);
  $('#tts-read-en').checked = t.ignoreEnglish === false; // галочка «читать английский» = обратное ignoreEnglish
  $('#tts-ignore-cmd').checked = t.ignoreCommands !== false;
  set('tts-bl-users', (t.blacklistUsers ?? []).join(', '));
  set('tts-bl-phrases', (t.blacklistPhrases ?? []).join(', '));
  set('tts-timeout', t.responseTimeoutSec ?? 45);
  set('tss-volume', t.volume ?? 70);
  set('tts-trigger', t.trigger ?? '');
  set('tts-access', t.access || 'everyone');
  set('tts-cooldown', t.cooldownSec ?? 0);
  set('tts-voice-cmds', (t.voiceCommands ?? ['!voice', '!голос']).join(', '));
  set('tts-voice-access', t.voiceAccess || 'everyone');
  set('tts-source', t.source || 'chat');
  set('tts-reward-name', t.rewardName ?? '');
  set('tts-engine', t.engine || 'silero');
  set('tts-pog-url', t.pogUrl || 'http://127.0.0.1:3800');
  $('#tts-read-alerts').checked = t.readAlerts === true;
  ttsSourceUi();
  ttsEngineUi();
  ttsHydrated = true;
}

/** Статус (установка / аккаунт / шаг входа / последний результат) → тексты карточки. */
function renderTtsStatus(st) {
  if (!st) return;
  const inst = $('#tts-install-status');
  const btn = $('#tts-install');
  const del = $('#tts-uninstall');
  if (st.installing) {
    inst.textContent = st.installKind === 'uninstall' ? '⏳ удаляю GramJS…' : '⏳ ставлю GramJS… (до 5 минут)';
    btn.disabled = true;
    if (del) del.disabled = true;
  } else {
    if (del) { del.disabled = false; del.classList.toggle('hidden', !st.installed); }
    btn.disabled = false;
    inst.textContent = st.installed
      ? `✅ установлен (telegram@${st.version})${st.version !== st.wantVersion ? ` — ожидается ${st.wantVersion}, можно переустановить` : ''}`
      : `не установлен${st.installError ? ` · ❌ ${st.installError}` : ''}`;
    btn.textContent = st.installed ? '📦 Переустановить GramJS' : '📦 Установить GramJS';
  }

  let acc;
  if (st.connected) acc = `✅ Подключено как <b>${esc(st.account || 'аккаунт')}</b>`;
  else if (st.connecting) acc = '⏳ подключаюсь к Telegram…';
  else if (st.sessionSaved) acc = `Сессия сохранена${st.account ? ` (<b>${esc(st.account)}</b>)` : ''}, сейчас не подключено${st.enabled ? '' : ' — озвучка выключена'}`;
  else acc = 'Не подключено — войди ниже';
  if (st.lastError) acc += ` · ❌ ${esc(st.lastError)}`;
  // кнопка живёт, когда есть что убивать: сохранённая сессия/подключение — «выйти»,
  // начатый вход (ждём код/пароль) — «отменить вход» (тот же logout: он гасит и вход)
  const hasSession = Boolean(st.connected || st.connecting || st.sessionSaved);
  const midLogin = ['sending', 'code', 'password', 'checking'].includes(st.login?.step);
  $('#tts-logout-row')?.classList.toggle('hidden', !(hasSession || midLogin));
  const lo = $('#tts-logout');
  if (lo) lo.textContent = hasSession ? '🚪 Выйти из Telegram (стереть сессию)' : '✖ Отменить вход';
  const accEl = $('#tts-account');
  if (accEl.dataset.v !== acc) { accEl.dataset.v = acc; accEl.innerHTML = acc; }

  const step = st.login?.step ?? null;
  $('#tts-code-row').classList.toggle('hidden', step !== 'code');
  $('#tts-password-row').classList.toggle('hidden', step !== 'password');
  const ls = $('#tts-login-status');
  const stepText = {
    sending: '⏳ запрашиваю код у Telegram…',
    code: '📨 код отправлен — он придёт в Telegram (или SMS). Введи его ниже',
    password: '🔐 на аккаунте облачный пароль (2FA) — введи его',
    checking: '⏳ проверяю…',
    error: '❌ вход не удался',
  }[step] ?? '';
  ls.textContent = [stepText, st.login?.error ? st.login.error : ''].filter(Boolean).join(' · ');

  const r = st.lastResult;
  const res = $('#tts-result');
  const qBits = [];
  if (st.busy || st.queue) qBits.push(`в очереди: ${st.queue}${st.busy ? ' (идёт запрос)' : ''}`);
  if (r) qBits.push(`${r.ok ? '✅' : '❌'} ${new Date(r.at).toLocaleTimeString('ru-RU')} — ${r.text}`);
  res.textContent = qBits.join(' · ');
}

/** Поле названия награды — только в режимах с наградой. */
function ttsSourceUi() {
  const src = $('#tts-source')?.value || 'chat';
  $('#tts-reward-row')?.classList.toggle('hidden', src === 'chat');
}
$('#tts-source')?.addEventListener('change', ttsSourceUi);
// Silero или VTS P.O.G.: показываем поля своего синтезатора
function ttsEngineUi() {
  const pog = $('#tts-engine')?.value === 'silero_pog';
  $('#tts-pog-opts')?.classList.toggle('hidden', !pog);
}
$('#tts-engine')?.addEventListener('change', ttsEngineUi);

async function refreshTtsStatus() {
  try { renderTtsStatus(await api('/api/tts/status')); } catch {}
}

// статус обновляем, только пока подвкладка на экране (не грузим опрос панели зря)
setInterval(() => {
  const pane = $('#sub-settings-tts');
  if (pane && !pane.classList.contains('hidden') && $('#tab-settings')?.classList.contains('active')) refreshTtsStatus();
}, 2000);
document.querySelector('[data-subtab="settings-tts"]')?.addEventListener('click', () => {
  loadTtsSettings().catch(() => {});
  refreshTtsStatus();
});
loadTtsSettings().catch(() => {});

$('#tts-install').addEventListener('click', async () => {
  try {
    const r = await api('/api/tts/install', { method: 'POST', body: '{}' });
    renderTtsStatus(r.status);
    toast('Установка GramJS запущена — до 5 минут ⏳');
  } catch (e) { toast(e.message, true); }
});

$('#tts-uninstall').addEventListener('click', async () => {
  if (!confirm('Удалить GramJS?\n\nОзвучка чата перестанет работать, бот отключится от Telegram. Сессия входа останется: после повторной установки входить заново не нужно.')) return;
  try {
    const r = await api('/api/tts/uninstall', { method: 'POST', body: '{}' });
    renderTtsStatus(r.status);
    toast('Удаляю GramJS… 🗑');
  } catch (e) { toast(e.message, true); }
});

$('#tts-login-start').addEventListener('click', async () => {
  const btn = $('#tts-login-start');
  btn.disabled = true;
  $('#tts-login-status').textContent = '⏳ запрашиваю код у Telegram…';
  try {
    const r = await api('/api/tts/login/start', {
      method: 'POST',
      body: JSON.stringify({ apiId: $('#tts-api-id').value.trim(), apiHash: $('#tts-api-hash').value.trim(), phone: $('#tts-phone').value.trim() }),
    });
    $('#tts-api-hash').value = ''; // секрет ушёл на сервер — в поле не держим
    renderTtsStatus(r.status);
    if (r.status?.login?.step === 'code') $('#tts-code').focus();
  } catch (e) {
    $('#tts-login-status').textContent = `❌ ${e.message}`;
  } finally {
    btn.disabled = false;
  }
});

async function ttsSubmitStep(kind) {
  const input = kind === 'code' ? $('#tts-code') : $('#tts-password');
  const body = kind === 'code' ? { code: input.value.trim() } : { password: input.value };
  try {
    const r = await api(`/api/tts/login/${kind}`, { method: 'POST', body: JSON.stringify(body) });
    input.value = '';
    renderTtsStatus(r.status);
    if (r.status?.connected) toast('Telegram подключён ✅');
  } catch (e) {
    $('#tts-login-status').textContent = `❌ ${e.message}`;
  }
}
$('#tts-code-send').addEventListener('click', () => ttsSubmitStep('code'));
$('#tts-password-send').addEventListener('click', () => ttsSubmitStep('password'));
$('#tts-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') ttsSubmitStep('code'); });
$('#tts-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') ttsSubmitStep('password'); });

$('#tts-logout').addEventListener('click', async () => {
  if (!confirm('Выйти из Telegram и стереть сохранённую сессию из data/?')) return;
  try {
    await api('/api/tts/logout', { method: 'POST', body: '{}' });
    toast('Вышла из Telegram, сессия стёрта 🚪');
    refreshTtsStatus();
  } catch (e) { toast(e.message, true); }
});

$('#tss-save').addEventListener('click', async () => {
  if (!ttsHydrated) { toast('Настройки ещё грузятся — секунду', true); return; }
  try {
    await putSettings({
      ttsSilero: {
        enabled: $('#tss-enabled').checked,
        targetBot: $('#tts-target').value.trim(),
        voices: $('#tts-voices').value,
        defaultVoice: $('#tts-default-voice').value.trim(),
        maxLength: Number($('#tts-maxlen').value) || 350,
        ignoreEnglish: !$('#tts-read-en').checked,
        ignoreCommands: $('#tts-ignore-cmd').checked,
        blacklistUsers: $('#tts-bl-users').value,
        blacklistPhrases: $('#tts-bl-phrases').value,
        responseTimeoutSec: Number($('#tts-timeout').value) || 45,
        volume: Math.max(0, Math.min(100, Number($('#tss-volume').value) || 0)),
        trigger: $('#tts-trigger').value.trim(),
        access: $('#tts-access').value,
        cooldownSec: Math.max(0, Number($('#tts-cooldown').value) || 0),
        voiceCommands: $('#tts-voice-cmds').value,
        voiceAccess: $('#tts-voice-access').value,
        source: $('#tts-source').value,
        rewardName: $('#tts-reward-name').value.trim(),
        engine: $('#tts-engine').value,
        pogUrl: $('#tts-pog-url').value.trim(),
        readAlerts: $('#tts-read-alerts').checked,
      },
    });
    await loadTtsSettings();
    toast('Настройки озвучки сохранены 🗣');
    refreshTtsStatus();
  } catch (e) { toast(e.message, true); }
});

$('#tss-test').addEventListener('click', async () => {
  try {
    await api('/api/tts/test', { method: 'POST', body: '{}' });
    toast('Тест отправлен боту — ответ сыграет на странице /tts ▶');
    refreshTtsStatus();
  } catch (e) { toast(e.message, true); }
});

$('#tts-embed-url').value = `${location.origin}/tts`;
$('#tts-embed-open').href = `${location.origin}/tts?debug=1`;
$('#tts-embed-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#tts-embed-url').value); toast('Скопировано ✅'); }
  catch { $('#tts-embed-url').select(); toast('Выделила поле — Ctrl+C', true); }
});


// ---------- 📰 «Что нового»: окно со списком изменений (CHANGELOG.md → /api/changelog) ----------
// Всплывает само один раз после обновления: версия, для которой окно закрыли, хранится в
// localStorage (это вид панели, не настройки бота). Закрыла — до следующей версии не появится.
// Клик по чипу версии в шапке открывает полный список в любой момент.
const WN_SEEN_KEY = 'panel:whatsNewSeen';
const wnModal = $('#wn-modal');
let __wnChecked = false;
let __wnVersion = '';

/** semver: 1 (a>b), -1 (a<b), 0, null (мусор). */
function wnCmp(a, b) {
  const pa = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(a ?? '').trim());
  const pb = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(b ?? '').trim());
  if (!pa || !pb) return null;
  for (let i = 1; i <= 3; i++) {
    if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) > Number(pb[i]) ? 1 : -1;
  }
  return 0;
}

/** Какие версии показать «свежими»: всё новее просмотренной и не новее текущей.
 *  Первый запуск (ничего не смотрели) или мусор/даунгрейд — только текущая. */
function wnPickFresh(entries, current, seen) {
  const upToCurrent = entries.filter((e) => (wnCmp(e.version, current) ?? 1) <= 0);
  const c = seen ? wnCmp(seen, current) : null;
  const fresh = c === 0 ? [] // эту версию уже видела
    : c === -1 ? upToCurrent.filter((e) => wnCmp(e.version, seen) === 1)
      : upToCurrent.filter((e) => wnCmp(e.version, current) === 0);
  return { fresh, older: upToCurrent.filter((e) => !fresh.includes(e)) };
}

/** Пункт: текст экранируется, `код` → <code>, **жирный** → <b>. */
function wnItemHTML(text) {
  // `код` и **жирный** — то, что реально встречается в CHANGELOG.md; остальное — как есть (экранировано)
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
}

function wnEntryHTML(e, fresh) {
  const date = e.date ? `<span class="wn-date">${esc(e.date)}</span>` : '';
  const secs = e.sections.map((s) => `
    <div class="wn-sec">
      ${s.title ? `<div class="wn-sec-title">${esc(s.title)}</div>` : ''}
      <ul>${s.items.map((it) => `<li>${wnItemHTML(it)}</li>`).join('')}</ul>
    </div>`).join('');
  return `<div class="wn-ver${fresh ? ' fresh' : ''}"><div class="wn-ver-head">v${esc(e.version)} ${date}</div>${secs}</div>`;
}

async function wnOpen({ auto = false } = {}) {
  let entries = [];
  try {
    entries = (await api('/api/changelog'))?.entries ?? [];
  } catch (err) {
    if (auto) return; // сама всплывать с ошибкой не будет — попробует при следующем открытии панели
    toast(`Список изменений не загрузился: ${err.message}`, true);
    return;
  }
  const current = __wnVersion;
  let seen = null;
  try { seen = localStorage.getItem(WN_SEEN_KEY); } catch {}
  let { fresh, older } = wnPickFresh(entries, current, auto ? seen : null);
  if (auto && !fresh.length) { wnMarkSeen(); return; } // про эту версию нечего сказать — молча
  if (!auto && !fresh.length && older.length) { fresh = [older[0]]; older = older.slice(1); }
  $('#wn-title').textContent = auto ? `📰 Что нового в v${current}` : '📰 Список изменений';
  $('#wn-body').innerHTML = fresh.map((e) => wnEntryHTML(e, true)).join('')
    + (older.length ? `<details class="wn-history"><summary>История версий (${older.length})</summary>
        <div class="wn-list">${older.map((e) => wnEntryHTML(e, false)).join('')}</div></details>` : '')
    || '<div class="hint">Список изменений пуст 🤷</div>';
  wnModal.classList.remove('hidden');
  $('#wn-ok').focus();
}

function wnMarkSeen() {
  if (!__wnVersion) return;
  try { localStorage.setItem(WN_SEEN_KEY, __wnVersion); } catch {}
}

function wnClose() {
  if (wnModal.classList.contains('hidden')) return;
  wnModal.classList.add('hidden');
  wnMarkSeen();
}

/** Из renderState: при первом же известном номере версии решаем, всплывать ли. */
function wnMaybeShow(version) {
  if (!version) return;
  __wnVersion = String(version);
  if (__wnChecked) return;
  __wnChecked = true;
  let seen = null;
  try { seen = localStorage.getItem(WN_SEEN_KEY); } catch {}
  if (seen === __wnVersion) return;
  wnOpen({ auto: true });
}

$('#chip-version').addEventListener('click', () => { if (__wnVersion) wnOpen(); });
$('#wn-close').addEventListener('click', wnClose);
$('#wn-ok').addEventListener('click', wnClose);
wnModal.addEventListener('click', (e) => { if (e.target === wnModal) wnClose(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') wnClose(); });

// ═══════ 🔗 Общий чат: галочки «только на своём канале» по источникам ═══════
const scState = { groups: [], sourceOnly: {} };
async function loadSharedChat() {
  try {
    const r = await api('/api/shared-chat/sources');
    scState.groups = r.groups ?? [];
    scState.sourceOnly = { ...(r.sourceOnly ?? {}) };
    renderSharedChat();
  } catch (e) { toast(`Общий чат: ${e.message}`, true); }
}
function renderSharedChat() {
  const q = ($('#sc-filter')?.value || '').trim().toLowerCase();
  const holder = $('#sc-list');
  if (!holder) return;
  const evLabel = (it) => (it.key.startsWith('event:') && KIND_RU[it.key.slice(6)]) || it.label;
  holder.innerHTML = scState.groups.map((g) => {
    const items = g.items.filter((it) => !q || evLabel(it).toLowerCase().includes(q) || it.key.toLowerCase().includes(q));
    if (!items.length) return '';
    return `<div class="evcard" style="margin-top:10px"><h3>${esc(g.title)}</h3>${items.map((it) => `
      <label title="${esc(it.key)}"><input type="checkbox" class="sc-cb" data-key="${esc(it.key)}" ${scState.sourceOnly[it.key] ? 'checked' : ''} /> ${esc(evLabel(it))}</label>`).join('')}</div>`;
  }).join('') || '<p class="hint">ничего не нашлось</p>';
}
function scMarkState(key, on) {
  if (on) scState.sourceOnly[key] = true;
  else delete scState.sourceOnly[key];
  if ($('#sc-list .sc-cb')) renderSharedChat();
}
const scMark = (key, on) => {
  if (on) scState.sourceOnly[key] = true;
  else scState.sourceOnly = Object.fromEntries(Object.entries(scState.sourceOnly).filter(([k]) => k !== key));
};
$('#sc-list')?.addEventListener('change', (e) => {
  const cb = e.target.closest('.sc-cb');
  if (cb) scMark(cb.dataset.key, cb.checked);
});
$('#sc-filter')?.addEventListener('input', renderSharedChat);
const scBulk = (on) => {
  $$('#sc-list .sc-cb').forEach((cb) => { cb.checked = on; scMark(cb.dataset.key, on); });
};
$('#sc-all')?.addEventListener('click', () => scBulk(true));
$('#sc-none')?.addEventListener('click', () => scBulk(false));
$('#sc-save')?.addEventListener('click', async () => {
  // все известные ключи: отмеченные → true, остальные → false (сервер их уберёт)
  const patch = {};
  for (const g of scState.groups) for (const it of g.items) patch[it.key] = scState.sourceOnly[it.key] === true;
  for (const k of Object.keys(scState.sourceOnly)) patch[k] = true;
  try {
    await putSettings({ sharedChat: { sourceOnly: patch } });
    toast('🔗 Общий чат: сохранено');
  } catch (e) { toast(`Общий чат: ${e.message}`, true); }
});
document.querySelector('[data-subtab="settings-sharedchat"]')?.addEventListener('click', loadSharedChat);
// подвкладка восстановлена из localStorage раньше, чем повесился обработчик — грузим сразу
if ($('#sub-settings-sharedchat') && !$('#sub-settings-sharedchat').classList.contains('hidden')) loadSharedChat();
