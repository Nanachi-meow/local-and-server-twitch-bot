// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * chat-fix — сам следит за чатом и помогает с двумя вещами (каждая включается отдельно):
 *
 *   ⌨ Раскладка: написали «ghbdtn rfr ltkf» → бот ответом на сообщение: «привет как дела».
 *     Работает и в обратную сторону («руддщ» → «hello»). Бот исправляет, только когда
 *     уверен: слово после перевода раскладки должно быть в списке частых слов или
 *     выглядеть как явный набор не в той раскладке (нет гласных, «;», «[» посреди слова).
 *     Смайлы (Twitch-эмоуты), упоминания и ссылки не трогаются.
 *
 *   🌐 Перевод: сообщение на другом языке → бот ответом на сообщение:
 *     «[de]→[ru]: перевод». Языки задаются в настройках: «с каких» (коды через
 *     запятую или * — с любого) и «на какой». Переводит Google Translate (бесплатный
 *     адрес без ключа) — текст сообщения уходит в Google. Кириллические сообщения
 *     не переводятся (на них запрос не тратится).
 *
 *   !tr en доброе утро — перевод по запросу на указанный язык (без кода: кириллица → en).
 *
 * Свои сообщения бота, команды (начинаются с «!») и ники из списка «игнор» пропускаются.
 * Общий лимит ответов в минуту на канал — чтобы бот не заспамил чат.
 */

// ---------- раскладка ----------
const EN_KEYS = "`qwertyuiop[]asdfghjkl;'zxcvbnm,./~QWERTYUIOP{}ASDFGHJKL:\"ZXCVBNM<>?@#$^&";
const RU_KEYS = 'ёйцукенгшщзхъфывапролджэячсмитьбю.ЁЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮ,"№;:?';
const EN2RU = new Map([...EN_KEYS].map((c, i) => [c, RU_KEYS[i]]));
const RU2EN = new Map([...RU_KEYS].map((c, i) => [c, EN_KEYS[i]]));

export function convertLayout(text, dir) {
  const map = dir === 'ru2en' ? RU2EN : EN2RU;
  return [...String(text ?? '')].map((c) => map.get(c) ?? c).join('');
}

// частые русские слова (то, что получилось после смены раскладки, ищем тут)
const RU_WORDS = new Set(`
и в не на я что он с как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между
привет приветик здравствуй здравствуйте пока спасибо пожалуйста хай ку прив здарова дела делаешь делать дела норм нормально круто класс клево прикольно смешно ахах ахаха хаха хах лол кек ору
как почему зачем что кто где когда сколько какой какая какие чей
да нет ага неа угу ок окей ладно хорошо плохо давай давайте пошли идем иду
стрим стример стримерша чат игра играть играешь играю смотрю смотреть смотришь слушаю музыка песня трек
люблю любовь милая милый котик котики кошка кот кролик зайка солнышко
сегодня завтра вчера сейчас потом утро вечер ночь день
я ты он она мы вы они меня тебя тебе мне нас вас
это этот эта эти тот та те
знаю знаешь думаю думаешь хочу хочешь могу можешь буду будешь вижу видишь
очень тоже вообще просто прям прямо реально типа короче блин капец жесть
спокойной ночи доброе утро добрый вечер всем всех
`.split(/\s+/).filter(Boolean));

// частые английские слова и чатовый сленг (их не трогаем и по ним узнаём английский)
const EN_WORDS = new Set(`
the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us is are was were been has had did does am
hello hi hey yo sup bye thanks thank thx ty pls please yes yeah yep nope ok okay sure sorry lol lmao lmfao rofl omg wtf brb gg wp ez xd xdd kek kekw pog poggers lul lulw monka hype nice cool love cute wow damn
stream streamer chat game play playing music song
`.split(/\s+/).filter(Boolean));

const RU_VOWELS = /[аеёиоуыэюя]/;
const EN_VOWELS = /[aeiouy]/;
const INNER_KEYS = /[a-z][;'[\],.`][a-z]/i; // «k.,jdm» = «любовь»: знаки клавиш посреди слова
const URL_RE = /^(https?:\/\/|www\.)|\.(com|ru|net|org|tv|gg|io|me)(\/|$)/i;
const LOOKS_EMOTE = /^[A-Za-z]+$/; // проверка «смайл ли это» ниже — заглавные не только в начале

/** Слова (кандидаты на смену раскладки) из куска текста. */
function wordsOf(text, dir) {
  const re = dir === 'ru2en' ? /[а-яё][а-яё.,;:"№?]*[а-яё]|[а-яё]+/gi : /[a-z`][a-z;'[\],.`{}:"<>~]*[a-z;'[\],`{}:"<>~]|[a-z]+/gi;
  return String(text ?? '').match(re) ?? [];
}

function isEmoteLike(w) {
  // KEKW, catJAM, PogChamp: заглавные не только первой буквой
  return LOOKS_EMOTE.test(w) && /[A-Z]/.test(w.slice(1));
}

/**
 * Оценить, набран ли текст не в той раскладке.
 * → { dir: 'en2ru' | 'ru2en' } если уверены, иначе null.
 */
export function detectLayout(text) {
  const s = String(text ?? '');
  const lat = (s.match(/[a-z]/gi) ?? []).length;
  const cyr = (s.match(/[а-яё]/gi) ?? []).length;
  if (lat + cyr < 2) return null;
  const dir = lat >= cyr ? 'en2ru' : 'ru2en';
  const words = wordsOf(s, dir).filter((w) => !URL_RE.test(w) && !isEmoteLike(w));
  let total = 0;
  let hits = 0;
  let misses = 0;
  let counted = 0;
  for (const w of words) {
    const orig = w.toLowerCase().replace(dir === 'en2ru' ? /[^a-z]/g : /[^а-яё]/g, '');
    const conv = convertLayout(w, dir).toLowerCase().replace(dir === 'en2ru' ? /[^а-яё]/g : /[^a-z]/g, '');
    if (conv.length < 2 && orig.length < 2) continue;
    counted++;
    let sc = 0;
    if (dir === 'en2ru') {
      if (RU_WORDS.has(conv)) sc += conv.length >= 4 ? 3 : 2; // длинное слово из словаря — почти наверняка оно
      if (EN_WORDS.has(orig)) sc -= 2;
      if (INNER_KEYS.test(w)) sc += 1;
      if (orig.length >= 3 && !EN_VOWELS.test(orig) && RU_VOWELS.test(conv)) sc += 1;
    } else {
      if (EN_WORDS.has(conv)) sc += conv.length >= 4 ? 3 : 2;
      if (RU_WORDS.has(orig)) sc -= 2;
    }
    total += sc;
    if (sc > 0) hits++;
    if (sc < 0) misses++;
  }
  if (!counted) return null;
  // одно слово — нужна уверенность повыше: «yt»/«lf» без признаков не трогаем
  const need = counted === 1 ? 3 : 2;
  if (total >= need && hits * 2 >= counted && misses * 4 <= counted) return { dir };
  return null;
}

/** Перевести раскладку только в текстовых кусках; смайлы, упоминания, ссылки — как были. */
export function fixLayoutText(fragments, dir) {
  return fragments.map((f) => {
    if (f.type !== 'text') return f.text;
    return f.text.split(/(\s+)/).map((tok) => {
      if (!tok.trim() || URL_RE.test(tok) || tok.startsWith('@') || isEmoteLike(tok)) return tok;
      return convertLayout(tok, dir);
    }).join('');
  }).join('').replace(/\s+/g, ' ').trim();
}

// ---------- перевод ----------
const LANG_RE = /^[a-z]{2,3}(-[a-z]{2,4})?$/i;

export function parseLangs(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === '*' || s === 'любой' || s === 'auto') return null; // null = с любого языка
  const list = s.split(/[\s,;]+/).filter((x) => LANG_RE.test(x));
  return list.length ? list : null;
}

/** Ответ translate.googleapis.com (client=gtx) → { text, from } | null. */
export function parseGoogle(body) {
  let j;
  try { j = JSON.parse(body); } catch { return null; }
  if (!Array.isArray(j) || !Array.isArray(j[0])) return null;
  const text = j[0].map((x) => (Array.isArray(x) && typeof x[0] === 'string' ? x[0] : '')).join('').trim();
  const from = typeof j[2] === 'string' ? j[2].toLowerCase() : '';
  return text ? { text, from } : null;
}

const norm = (t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Запрос в Google Translate → { text, from } | null (ошибки — в лог модуля). */
async function googleTranslate(api, text, to) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(String(text).slice(0, 500))}`;
  let r;
  try { r = await api.fetch(url, { timeoutMs: 8000 }); } catch (e) {
    api.log(`🌐 перевод не удался: ${e?.message ?? e}`, 'warn');
    return null;
  }
  if (!r || r.status !== 200) {
    api.log(`🌐 перевод не удался: HTTP ${r?.status ?? '?'}`, 'warn');
    return null;
  }
  return parseGoogle(r.body);
}

/**
 * Старые значения по умолчанию (до ответов веткой): настройки модуля сохраняются целиком,
 * поэтому у тех, кто включал модуль раньше, лежат прежние дефолты. Их читаем как новые;
 * изменённые руками значения не трогаем.
 */
const LEGACY_DEFAULTS = {
  шаблонРаскладки: ['@{user}: {text}', '{text}'],
  шаблонПеревода: ['@{user} ({from} > {to}): {text}', '[{from}]→[{to}]: {text}'],
  переводС: ['en', '*'],
};
export function effectiveSettings(st) {
  const out = { ...(st ?? {}) };
  for (const [k, [oldV, newV]] of Object.entries(LEGACY_DEFAULTS)) if (out[k] === oldV) out[k] = newV;
  return out;
}

/** «!tr en доброе утро» → { to: 'en', text }. Без кода языка: кириллица → en, иначе язык «на» из настроек. */
export function parseTrArgs(args, fallbackTo = 'ru') {
  const a = (Array.isArray(args) ? args : []).map(String);
  if (a.length && LANG_RE.test(a[0]) && a.length > 1) return { to: a[0].toLowerCase(), text: a.slice(1).join(' ').trim() };
  const text = a.join(' ').trim();
  if (!text) return { to: null, text: '' };
  const cyr = (text.match(/\p{Script=Cyrillic}/gu) ?? []).length;
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  return { to: cyr * 2 >= letters ? 'en' : fallbackTo, text };
}

// ---------- модуль ----------
const recent = new Map(); // канал → [время ответа, …] за последнюю минуту

function allowSend(channel, limit) {
  const now = Date.now();
  const arr = (recent.get(channel) ?? []).filter((t) => now - t < 60_000);
  if (arr.length >= limit) { recent.set(channel, arr); return false; }
  arr.push(now);
  recent.set(channel, arr);
  return true;
}

function fill(tpl, vars) {
  return String(tpl ?? '').replace(/\{(user|text|from|to)\}/g, (_, k) => vars[k] ?? '');
}

let botId = null;

export default {
  name: 'chat-fix',
  description: '⌨ исправляет раскладку (ghbdtn → привет), 🌐 сам переводит сообщения на другом языке, !tr en текст — перевод по запросу',
  enabled: false,

  settings: {
    раскладка: true,
    перевод: true,
    ответом: true,
    переводС: '*',
    переводНа: 'ru',
    минБукв: 6,
    лимитВМинуту: 10,
    игнор: 'nightbot, streamelements, moobot, fossabot, wizebot',
    шаблонРаскладки: '{text}',
    шаблонПеревода: '[{from}]→[{to}]: {text}',
  },
  settingsMeta: {
    раскладка: { label: '⌨ исправлять раскладку', type: 'bool' },
    перевод: { label: '🌐 переводить сообщения', type: 'bool' },
    ответом: { label: '↩ отвечать веткой (reply) на сообщение', type: 'bool', hint: 'выключено — новым сообщением с @ником впереди' },
    переводС: { label: 'переводить с языков', hint: 'коды через запятую (en, de, uk…), * — с любого' },
    переводНа: { label: 'переводить на язык', hint: 'код языка: ru, en, uk…' },
    минБукв: { label: 'перевод: минимум букв в сообщении', type: 'number', hint: 'короткие «gg», «lol» не переводятся' },
    лимитВМинуту: { label: 'не больше ответов в минуту', type: 'number', hint: 'на канал, раскладка и перевод вместе' },
    игнор: { label: 'не трогать ники', hint: 'через запятую (другие боты и т.п.)' },
    шаблонРаскладки: { label: 'ответ: раскладка', hint: '{user} — ник, {text} — исправленный текст' },
    шаблонПеревода: { label: 'ответ: перевод', hint: '{user}, {from}, {to}, {text}' },
  },

  commands: {
    // !tr <язык> <текст> — перевод по запросу, ответом на сообщение
    tr: Object.assign(async (session, args, api) => {
      const st = effectiveSettings(api.settings);
      const fallback = (parseLangs(st.переводНа) ?? ['ru'])[0];
      const { to, text } = parseTrArgs(args, fallback);
      const reply = session?.messageId ? { replyTo: session.messageId } : {};
      if (!text) {
        await api.say('как пользоваться: !tr en доброе утро (язык — код: en, de, ja, uk…)', reply);
        return;
      }
      const tr = await googleTranslate(api, text, to);
      if (!tr) { await api.say('не получилось перевести, попробуй ещё раз', reply); return; }
      const from = (tr.from || '?').split('-')[0];
      await api.say(fill(st.шаблонПеревода || '[{from}]→[{to}]: {text}', {
        user: session?.displayName || session?.login || '', from, to, text: tr.text,
      }).slice(0, 480), reply);
    }, { cooldown: 3 }),
  },

  async start(api) {
    try {
      const me = await api.helix.get('/users', {});
      botId = me?.data?.[0]?.id ? String(me.data[0].id) : null;
    } catch { botId = null; }
  },

  events: {
    'chat.message': async (m, api) => {
      const st = effectiveSettings(api.settings);
      const wantLayout = st.раскладка !== false;
      const wantTr = st.перевод !== false;
      if (!wantLayout && !wantTr) return;

      const login = String(m?.chatter_user_login ?? '').toLowerCase();
      if (!login || (botId && String(m?.chatter_user_id ?? '') === botId)) return;
      const skip = String(st.игнор ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
      if (skip.includes(login)) return;

      const full = String(m?.message?.text ?? '');
      if (!full.trim() || full.trim().startsWith('!')) return;
      const fragsRaw = Array.isArray(m?.message?.fragments) && m.message.fragments.length
        ? m.message.fragments : [{ type: 'text', text: full }];
      const frags = fragsRaw.map((f) => ({ type: String(f?.type ?? 'text'), text: String(f?.text ?? '') }));
      const plain = frags.filter((f) => f.type === 'text').map((f) => f.text).join(' ').trim();
      if (!plain) return;

      const user = String(m?.chatter_user_name || login);
      const channel = String(m?.broadcaster_user_login || api.channel || '');
      const limit = Math.max(1, Math.min(60, Number(st.лимитВМинуту) || 10));
      // ответ веткой на сообщение (как у JeetBot); без reply — @ник впереди, если шаблон его не пишет сам
      const asReply = st.ответом !== false && m?.message_id;
      const send = (tpl, vars) => {
        let text = fill(tpl, vars);
        if (!asReply && !/\{user\}/.test(tpl)) text = `@${user} ${text}`;
        return api.say(text.slice(0, 480), asReply ? { channel, replyTo: m.message_id } : { channel });
      };

      const lay = detectLayout(plain);
      if (lay) {
        // текст не в той раскладке: исправляем (если включено), но не переводим никогда —
        // иначе Google «переведёт» абракадабру
        if (!wantLayout) return;
        const fixed = fixLayoutText(frags, lay.dir);
        if (fixed && norm(fixed) !== norm(full) && allowSend(channel, limit)) {
          await send(st.шаблонРаскладки || '{text}', { user, text: fixed });
        }
        return;
      }

      if (!wantTr) return;
      const cyr = (plain.match(/\p{Script=Cyrillic}/gu) ?? []).length;
      const letters = (plain.match(/\p{L}/gu) ?? []).length;
      const minLetters = Math.max(1, Number(st.минБукв) || 6);
      if (letters < minLetters || cyr * 2 >= letters) return; // кириллица — не тратим запрос
      const words = plain.toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z]/g, '')).filter(Boolean);
      if (words.length && words.every((w) => EN_WORDS.has(w) && w.length <= 5) && words.length <= 2) return; // «gg wp», «lol xd»

      const to = (parseLangs(st.переводНа) ?? ['ru'])[0];
      const allowed = parseLangs(st.переводС);
      // перевод — фоном: конвейер чата не ждёт сеть
      void (async () => {
        const tr = await googleTranslate(api, plain, to);
        if (!tr) return;
        const from = tr.from.split('-')[0];
        if (!from || from === to.split('-')[0]) return;
        if (allowed && !allowed.some((a) => a.split('-')[0] === from)) return;
        if (norm(tr.text) === norm(plain)) return;
        if (!allowSend(channel, limit)) return;
        await send(st.шаблонПеревода || '[{from}]→[{to}]: {text}', { user, from, to, text: tr.text });
      })().catch((e) => api.log(`🌐 перевод: ${e?.message ?? e}`, 'warn'));
    },
  },

  stop() { recent.clear(); },
};
