// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * 🎙 Алерты в микрофон: звуки выбранных алертов играют в выбранное аудиоустройство —
 * например в виртуальный кабель (VB-Cable / Voicemeeter), который Discord/войс видит
 * как микрофон.
 *
 * Как пользоваться:
 *   1. Включи модуль в панели (🧩 Модули) и отметь галочками, какие алерты слать.
 *   2. Открой http://localhost:8080/m/mic-alerts в ОБЫЧНОМ браузере (Chrome/Edge, не в OBS),
 *      нажми «▶ Включить», разреши доступ к микрофону (нужен только чтобы браузер
 *      показал названия устройств) и выбери устройство, например «CABLE Input».
 *   3. Вкладку не закрывай. Выбор устройства запоминается в этом браузере.
 *
 * Что играет (те же файлы и громкости, что на /overlay):
 *   фоллоу/сабы/рейды/мемы/колесо/награды — звук и звук видео-медиа алерта
 *     (Оверлей → настройки алертов; если алерты или тип выключены там — молчит и тут);
 *   донаты — звуки и видео из раскладки алерта доната + его озвучка тем движком, что
 *     выбран в алерте: Silero — готовое аудио; «голос браузера» — бот синтезирует ту же
 *     фразу голосом Windows (System.Speech: тот же голос по имени, иначе русский голос
 *     Windows; скорость из алерта) и страница играет файл в устройство. Только на Windows;
 *   озвучка алертов Silero (галочка «озвучивать алерты» в TTS) и озвучка чата — по желанию.
 * Не играет: щелчки вращения колеса, музыка заказов. Всё по одному, в порядке прихода.
 *
 * Страницы модуля: /m/mic-alerts (плеер), /m/mic-alerts/cfg (настройки для плеера),
 * /m/mic-alerts/say?text=&voice=&rate= (фраза голосом Windows → { url: data:audio/wav }).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MIC_KINDS = ['follow', 'sub', 'resub', 'subgift', 'raid', 'meme', 'wheel', 'redemption', 'donate'];

/** Настройки модуля → то, что нужно странице (только известные ключи, громкость 0–100). */
export function micConfig(s = {}) {
  const yes = (v) => v === true || /^(да|yes|true|1|on|вкл)$/i.test(String(v ?? '').trim());
  const kinds = MIC_KINDS.filter((k) => yes(s[k]));
  const v = Number(s.volume);
  return {
    kinds,
    ttsAlerts: yes(s.ttsAlerts),
    ttsChat: yes(s.ttsChat),
    volume: Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 100,
  };
}

/** Пустит ли страница событие оверлея (та же логика, что в плеере — для самотеста). */
export function micWants(cfg, ev) {
  const k = String(ev?.kind || '');
  if (k === 'donate-alert' || k === 'donate-alert-tts') return cfg.kinds.includes('donate');
  if (k === 'tts') {
    if (ev.origin === 'alert') return cfg.ttsAlerts && cfg.kinds.includes(String(ev.alertKind || ''));
    return cfg.ttsChat;
  }
  return MIC_KINDS.includes(k) && k !== 'donate' && cfg.kinds.includes(k);
}

/** Скорость браузерной речи (0.5–2, 1 = норма) → Rate System.Speech (-10…10, 0 = норма). */
export function sapiRate(rate) {
  const r = Number(rate);
  const v = Number.isFinite(r) && r > 0 ? r : 1;
  return Math.max(-10, Math.min(10, Math.round(v >= 1 ? (v - 1) * 10 : (v - 1) * 20)));
}

/** Голос браузера «Microsoft Irina - Russian (Russia)» → «Irina» (для поиска голоса Windows); иначе ''. */
export function sapiVoiceHint(browserVoice) {
  const m = /^Microsoft\s+([A-Za-zА-Яа-яЁё]{2,30})/.exec(String(browserVoice || ''));
  return m ? m[1] : '';
}

// текст/голос/скорость/путь — только через переменные окружения, в скрипт не подставляются
const SAPI_PS = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$voices = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })',
  '$pick = $null',
  'if ($env:MIC_TTS_VOICE) { $pick = $voices | Where-Object { $_.Name -like ("*" + $env:MIC_TTS_VOICE + "*") } | Select-Object -First 1 }',
  "if (-not $pick) { $pick = $voices | Where-Object { $_.Culture.Name -eq 'ru-RU' } | Select-Object -First 1 }",
  'if ($pick) { $s.SelectVoice($pick.Name) }',
  '$s.Rate = [int]$env:MIC_TTS_RATE',
  '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
  '$s.SetOutputToWaveFile($env:MIC_TTS_OUT, $fmt)',
  '$s.Speak($env:MIC_TTS_TEXT)',
  '$s.Dispose()',
].join('\n');

/** Фраза голосом Windows → Buffer WAV. Только Windows; таймаут 20 с. run — подмена execFile для самотеста. */
export async function sapiSay({ text, voice = '', rate = 1 }, { run = execFile, platform = process.platform } = {}) {
  const phrase = Array.from(String(text || '').replace(/\s+/g, ' ').trim()).slice(0, 300).join('');
  if (!phrase) throw new Error('пустой текст');
  if (platform !== 'win32') throw new Error('стандартные голоса Windows доступны только на Windows');
  const out = path.join(os.tmpdir(), `mic-tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const exe = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(SAPI_PS, 'utf16le').toString('base64');
  try {
    await new Promise((resolve, reject) => {
      run(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
        timeout: 20_000,
        windowsHide: true,
        env: {
          // только системные переменные (без токенов и прочего из окружения бота)
          SystemRoot: sysRoot,
          windir: sysRoot,
          ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
          ...(process.env.LOCALAPPDATA ? { LOCALAPPDATA: process.env.LOCALAPPDATA } : {}),
          TEMP: os.tmpdir(),
          TMP: os.tmpdir(),
          MIC_TTS_TEXT: phrase,
          MIC_TTS_VOICE: sapiVoiceHint(voice),
          MIC_TTS_RATE: String(sapiRate(rate)),
          MIC_TTS_OUT: out,
        },
      }, (err, _stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 200))) : resolve()));
    });
    return fs.readFileSync(out);
  } finally {
    try { fs.unlinkSync(out); } catch { /* файла может не быть */ }
  }
}

const PAGE = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<title>🎙 Алерты в микрофон</title>
<style>
  body { margin: 0; padding: 24px; background: #17121f; color: #eee; font: 15px 'Segoe UI', Arial, sans-serif; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .hint { color: #a99cbd; font-size: 13px; }
  .row { display: flex; gap: 8px; align-items: center; margin: 14px 0; flex-wrap: wrap; }
  select { min-width: 320px; padding: 6px; background: #241b30; color: #eee; border: 1px solid #4a3a60; border-radius: 6px; }
  button { padding: 7px 14px; border: 0; border-radius: 6px; background: #8b5cf6; color: #fff; cursor: pointer; font-size: 14px; }
  button.ghost { background: #2c2240; }
  #status { margin: 10px 0; }
  #status.ok { color: #7ee2a8; } #status.err { color: #ff8a8a; }
  #log { margin-top: 14px; max-height: 50vh; overflow: auto; font-size: 13px; color: #cfc4df; }
  #log div { padding: 2px 0; border-bottom: 1px solid #241b30; }
</style>
</head>
<body>
<h1>🎙 Алерты в микрофон</h1>
<div class="hint">Держи вкладку открытой. Звуки выбранных алертов играют в устройство ниже (например «CABLE Input» виртуального кабеля).</div>
<div class="row">
  <button id="start">▶ Включить</button>
  <select id="dev" disabled><option>сначала нажми «Включить»</option></select>
  <button id="test" class="ghost" disabled>🔔 Тест</button>
</div>
<div id="status" class="hint">не запущено: браузер не даёт играть звук без клика по странице</div>
<h2 style="font-size:16px;margin:18px 0 0">⚙ Что играть</h2>
<div id="settings" data-module-settings="mic-alerts"></div>
<div id="log"></div>
<script>
'use strict';
var $ = function (id) { return document.getElementById(id); };
var cfg = { kinds: [], ttsAlerts: false, ttsChat: false, volume: 100 };
var alerts = { enabled: true };
var sinkId = '';
var started = false;
var queue = [];
var busy = false;
var ttsWait = {}; // seq доната → колбэк, ждущий озвучку Silero
var ttsReady = {}; // seq → { url, volume } — озвучка пришла раньше, чем дошла очередь
var MAX_QUEUE = 30;

function status(text, cls) { var s = $('status'); s.textContent = text; s.className = cls || 'hint'; }
function log(text) {
  var d = document.createElement('div');
  d.textContent = new Date().toLocaleTimeString() + '  ' + text;
  $('log').prepend(d);
  while ($('log').children.length > 40) $('log').lastChild.remove();
}
function media(name) { return '/media/' + encodeURIComponent(name) + '?t=' + Date.now(); }
function wantsMic(ev) {
  var k = String(ev && ev.kind || '');
  if (k === 'donate-alert' || k === 'donate-alert-tts') return cfg.kinds.indexOf('donate') >= 0;
  if (k === 'tts') {
    if (ev.origin === 'alert') return cfg.ttsAlerts && cfg.kinds.indexOf(String(ev.alertKind || '')) >= 0;
    return cfg.ttsChat;
  }
  return k !== 'donate' && cfg.kinds.indexOf(k) >= 0;
}

/** Один звук в выбранное устройство; resolve — когда доиграл/упал (не дольше maxMs). */
function play(url, volume, maxMs) {
  return new Promise(function (resolve) {
    var a = new Audio();
    var done = false;
    var finish = function () {
      if (done) return;
      done = true;
      clearTimeout(guard);
      try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {}
      resolve();
    };
    var guard = setTimeout(finish, maxMs || 30000);
    a.onended = finish;
    a.onerror = finish;
    var v = Math.max(0, Math.min(1, Number(volume))) * cfg.volume / 100;
    a.volume = v > 0 ? v : 0;
    a.src = url;
    var go = function () { a.play().catch(finish); };
    if (sinkId && typeof a.setSinkId === 'function') a.setSinkId(sinkId).then(go, go);
    else go();
  });
}

function vol(v, dflt) { var n = Number(v); return (Number.isFinite(n) ? n : dflt) / 100; }

/** Звуки события → список { url, volume }, играющих одновременно (как на /overlay). */
function soundsOf(ev) {
  var out = [];
  if (ev.kind === 'donate-alert') {
    (Array.isArray(ev.layout) ? ev.layout : []).forEach(function (o) {
      if (!o) return;
      if (o.type === 'sound' && o.sound) out.push({ url: media(o.sound), volume: vol(o.volume, 80) });
      if (o.type === 'video' && o.video && o.videoSound !== false) out.push({ url: media(o.video), volume: vol(o.volume, 85) });
    });
    return out;
  }
  var kc = (alerts || {})[ev.kind] || {};
  if (!alerts || alerts.enabled === false || kc.enabled === false) return out;
  var injected = ev.kind === 'meme' || ev.kind === 'wheel' || ev.kind === 'redemption';
  if (!injected && (!kc.enabled || !kc.template)) return out;
  var m = String(kc.media || '');
  if (/\\.(mp4|webm|mov|m4v|ogv|mp3|wav|ogg|m4a|flac)$/i.test(m)) out.push({ url: media(m), volume: vol(kc.soundVolume, 85) });
  var snd = (injected && ev.sound) || kc.sound || '';
  if (snd) out.push({ url: media(snd), volume: vol(kc.soundVolume, 85) });
  return out;
}

function waitDonateTts(ev) {
  var t = ev.tts;
  if (!t || t.engine !== 'silero') return Promise.resolve(null);
  if (t.url) return Promise.resolve({ url: t.url, volume: vol(t.volume, 100) });
  if (ttsReady[ev.seq]) { var r = ttsReady[ev.seq]; delete ttsReady[ev.seq]; return Promise.resolve(r); }
  return new Promise(function (resolve) {
    var timer = setTimeout(function () { delete ttsWait[ev.seq]; resolve(null); }, 25000);
    ttsWait[ev.seq] = function (r) { clearTimeout(timer); delete ttsWait[ev.seq]; resolve(r); };
  });
}

async function runOne(ev) {
  if (ev.kind === 'tts') {
    if (typeof ev.url === 'string' && /^\\/tts\\/audio\\//.test(ev.url)) {
      log('🗣 озвучка ' + (ev.origin === 'alert' ? 'алерта' : 'чата'));
      var tv = Number(ev.volume);
      await play(ev.url, Number.isFinite(tv) ? tv : 0.7, 120000);
    }
    return;
  }
  var list = soundsOf(ev);
  if (ev.kind === 'donate-alert') {
    log('💰 донат ' + (ev.user || '') + ' ' + (ev.amount || '') + (list.length ? '' : ' (звуков нет)'));
    await Promise.all(list.map(function (s) { return play(s.url, s.volume, 20000); }));
    if (ev.tts && ev.tts.engine === 'browser') {
      if (!ev.tts.text) return;
      try {
        var q = new URLSearchParams({ text: ev.tts.text, voice: ev.tts.voice || '', rate: String(ev.tts.rate || 1) });
        var r = await (await fetch('/m/mic-alerts/say?' + q.toString())).json();
        if (r && r.url) await play(r.url, vol(ev.tts.volume, 100), 60000);
        else log('озвучка голосом Windows не вышла: ' + ((r && r.error) || 'нет ответа'));
      } catch (e) { log('озвучка голосом Windows не вышла'); }
      return;
    }
    var t = await waitDonateTts(ev);
    if (t && t.url) await play(t.url, t.volume, 60000);
    return;
  }
  if (!list.length) return;
  log('🔔 ' + ev.kind + (ev.user ? ' · ' + ev.user : ''));
  await Promise.all(list.map(function (s) { return play(s.url, s.volume, 20000); }));
}

async function pump() {
  if (busy || !started) return;
  busy = true;
  try {
    while (queue.length) {
      var ev = queue.shift();
      try { await runOne(ev); } catch (e) {}
    }
  } finally { busy = false; }
}

function onEvent(ev) {
  if (!ev || !wantsMic(ev)) return;
  if (ev.kind === 'donate-alert-tts') {
    var r = ev.url ? { url: ev.url, volume: vol(ev.volume, 100) } : null;
    if (ttsWait[ev.seq]) ttsWait[ev.seq](r); else if (r) ttsReady[ev.seq] = r;
    return;
  }
  if (ev.kind === 'wheel' && Array.isArray(ev.sectors)) return; // вращение: щелчки не шлём, итог придёт алертом
  if (!started) return;
  if (queue.length >= MAX_QUEUE) queue.shift();
  queue.push(ev);
  pump();
}

// ---------- настройки: модуль (галочки) + алерты оверлея (звуки) ----------
async function loadCfg() {
  try { var r = await fetch('/m/mic-alerts/cfg'); if (r.ok) cfg = await r.json(); else status('модуль mic-alerts выключен в панели', 'err'); } catch (e) {}
  try { var s = await (await fetch('/api/settings')).json(); alerts = s.alerts || { enabled: true }; } catch (e) {}
}
setInterval(loadCfg, 10000);

// ---------- лента событий с реконнектом ----------
var es = null;
var delay = 2000;
function connect() {
  es = new EventSource('/overlay/feed');
  es.onopen = function () { delay = 2000; if (started) status('работает · устройство: ' + ($('dev').selectedOptions[0] || {}).textContent, 'ok'); };
  es.onerror = function () {
    es.close();
    status('нет связи с ботом… переподключаюсь', 'err');
    setTimeout(connect, delay);
    delay = Math.min(delay * 2, 30000);
  };
  es.onmessage = function (m) { try { onEvent(JSON.parse(m.data)); } catch (e) {} };
}

// ---------- устройства вывода ----------
async function fillDevices() {
  try {
    var st = await navigator.mediaDevices.getUserMedia({ audio: true });
    st.getTracks().forEach(function (t) { t.stop(); });
  } catch (e) { log('доступ к микрофону не дан — названия устройств могут быть скрыты'); }
  var all = await navigator.mediaDevices.enumerateDevices();
  var outs = all.filter(function (d) { return d.kind === 'audiooutput'; });
  var sel = $('dev');
  sel.innerHTML = '';
  var savedId = localStorage.getItem('micAlertsSinkId') || '';
  var savedLabel = localStorage.getItem('micAlertsSinkLabel') || '';
  outs.forEach(function (d, i) {
    var o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = d.label || ('устройство ' + (i + 1));
    sel.appendChild(o);
  });
  var pick = outs.find(function (d) { return d.deviceId === savedId; })
    || outs.find(function (d) { return savedLabel && d.label === savedLabel; })
    || outs.find(function (d) { return /cable input|voicemeeter|virtual/i.test(d.label); })
    || outs[0];
  if (pick) sel.value = pick.deviceId;
  sel.disabled = false;
  applyDevice();
}
function applyDevice() {
  var sel = $('dev');
  sinkId = sel.value || '';
  var label = (sel.selectedOptions[0] || {}).textContent || '';
  localStorage.setItem('micAlertsSinkId', sinkId);
  localStorage.setItem('micAlertsSinkLabel', label);
  if (started) status('работает · устройство: ' + label, 'ok');
}
$('dev').addEventListener('change', applyDevice);

/** Короткий писк для теста (WAV в памяти), играет через выбранное устройство. */
function beepUrl() {
  var rate = 22050, n = Math.floor(rate * 0.35), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  var w = function (o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (var i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(2 * Math.PI * 880 * i / rate) * 12000 * Math.min(1, (n - i) / 2000), true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
$('test').addEventListener('click', function () { log('🔔 тест'); play(beepUrl(), 1, 3000); });

$('start').addEventListener('click', async function () {
  if (!window.isSecureContext || !navigator.mediaDevices) { status('открой страницу как http://localhost:8080/m/mic-alerts — иначе выбор устройства недоступен', 'err'); return; }
  if (typeof HTMLMediaElement.prototype.setSinkId !== 'function') { status('этот браузер не умеет выбирать устройство вывода — нужен Chrome или Edge', 'err'); return; }
  started = true;
  $('start').textContent = '✅ Включено';
  $('start').disabled = true;
  $('test').disabled = false;
  await fillDevices();
  status('работает · устройство: ' + (($('dev').selectedOptions[0] || {}).textContent || '—'), 'ok');
  pump();
});

// галки поменяли здесь или в панели — сразу перечитать, что играть
$('settings').addEventListener('module-settings', loadCfg);
loadCfg();
connect();
</script>
<script src="/module-settings.js"></script>
</body>
</html>`;

export default {
  name: 'mic-alerts',
  description: '🎙 алерты в микрофон: звуки выбранных алертов — в виртуальный кабель (страница /m/mic-alerts)',
  enabled: false,

  settings: {
    follow: true,
    sub: true,
    resub: true,
    subgift: true,
    raid: true,
    meme: true,
    wheel: false,
    redemption: false,
    donate: true,
    ttsAlerts: false,
    ttsChat: false,
    volume: 100,
  },

  settingsMeta: {
    follow: { label: '💜 фоллоу', type: 'bool' },
    sub: { label: '🎉 саб', type: 'bool' },
    resub: { label: '💖 ресаб', type: 'bool' },
    subgift: { label: '🎁 подарочный саб', type: 'bool' },
    raid: { label: '🚀 рейд', type: 'bool' },
    meme: { label: '🎬 !мем (мемы самого бота)', type: 'bool', hint: 'встроенная команда !мем бота — не MemeAlerts' },
    wheel: { label: '🎡 колесо (только озвучка итога)', type: 'bool', hint: 'у колеса нет звука алерта — работает вместе с «озвучка алертов Silero»' },
    redemption: { label: '👑 награда канала', type: 'bool' },
    donate: { label: '💰 донат (звуки + озвучка доната: Silero или голос Windows — как выбрано в алерте)', type: 'bool' },
    ttsAlerts: { label: '🗣 озвучка алертов Silero', type: 'bool', hint: 'для отмеченных выше типов; нужна галочка «озвучивать алерты» в TTS' },
    ttsChat: { label: '🗣 озвучка чата Silero', type: 'bool' },
    volume: { label: 'громкость в микрофон, %', type: 'number', hint: '0–100, множится на громкость самого алерта' },
  },

  pages: {
    '': PAGE,
    cfg: (_req, api) => ({ json: micConfig(api.settings) }),
    // фраза доната с движком «голос браузера» → голос Windows → WAV (data: URL) для плеера
    say: async (req, api) => {
      try {
        const wav = await sapiSay({ text: req.query.text, voice: req.query.voice, rate: req.query.rate });
        return { json: { url: `data:audio/wav;base64,${wav.toString('base64')}` } };
      } catch (e) {
        api.log(`голос Windows: ${e.message}`, 'warn');
        return { json: { error: e.message } };
      }
    },
  },
};
