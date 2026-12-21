// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
export const DATA_DIR = process.env.BOT_DATA_DIR
  ? path.resolve(process.env.BOT_DATA_DIR)
  : path.join(ROOT, 'data');
export const PUBLIC_DIR = path.join(ROOT, 'src', 'public');
export const CONFIG_FILE = path.join(ROOT, 'config.json');
export const MODULES_DIR = path.join(ROOT, 'modules');
export const MODULES_CONFIG_FILE = path.join(DATA_DIR, 'modules.json');
export const COMMANDS_FILE = path.join(DATA_DIR, 'commands.json');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
export const TOKENS_FILE = path.join(DATA_DIR, 'tokens.json');
export const BROADCASTER_TOKENS_FILE = path.join(DATA_DIR, 'broadcaster-tokens.json');
export const SONGS_FILE = path.join(DATA_DIR, 'songs.json');
export const QUOTES_FILE = path.join(DATA_DIR, 'quotes.json');
export const WORDOFDAY_FILE = path.join(DATA_DIR, 'wordofday.json');
// автошатауты: кому и когда уже был шатаут (переживает перезапуск бота)
export const AUTOSO_FILE = path.join(DATA_DIR, 'autoshoutouts.json');
export const DONATIMER_FILE = path.join(DATA_DIR, 'donatimer.json');
// ⏱ страховка времени: прежняя валидная версия секции donaTimer (settings.json).
// Одна последняя копия — не история; появляется после первого реального
// изменения секции, недоступна git (data/), в gitignore не нуждается.
export const DONATIMER_BACKUP_FILE = path.join(DATA_DIR, 'donatimer.backup.json');
export const POINTS_FILE = path.join(DATA_DIR, 'points.json');
// 🎯 сборы (цели донатов): список целей, прогресс, история, цель по умолчанию
export const GOALS_FILE = path.join(DATA_DIR, 'goals.json');

export function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function loadJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Атомарная запись: tmp-файл + rename (от повреждений при падении). */
export function saveJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.copyFileSync(tmp, file);
    fs.rmSync(tmp, { force: true });
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Баллы внутренней points-системы (data/points.json, { login: { points, name, watchedMin } }).
 *  Хранилище осталось от прежней балльной системы; строки у логина нет — 0.
 *  Файл читается с кэшем по mtime (№10): /api/state спрашивает раз в 2с, а файл
 *  меняется редко — перечитываем только при смене mtime (statSync вместо readFileSync). */
const _pointsCache = { mtime: null, data: null };
export function botPointsBalance(login) {
  const key = String(login ?? '').toLowerCase().replace(/^@/, '');
  if (!key) return 0;
  let mtime = null;
  try { mtime = fs.statSync(POINTS_FILE).mtimeMs; } catch { mtime = null; }
  if (mtime !== _pointsCache.mtime || !_pointsCache.data) {
    _pointsCache.mtime = mtime;
    _pointsCache.data = loadJson(POINTS_FILE, {}) ?? {};
  }
  const row = _pointsCache.data[key];
  const n = Number(row?.points);
  return Number.isFinite(n) ? Math.max(0, Math.min(1_000_000_000, Math.round(n))) : 0;
}
