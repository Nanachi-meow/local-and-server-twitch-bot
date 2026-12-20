// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/**
 * Значок в трее при ЛЮБОМ способе запуска (Windows).
 * start-bot.bat запускает бота из трея сам (переменная BOT_TRAY=1) — тогда тут ничего не делаем.
 * Запуск иначе (node src\index.js, сторонний скрипт обновления, ярлык):
 *   • вывод консоли дублируется в data\console.log — «📜 Показать логи» в трее работает;
 *   • в data\.tray-adopt пишется pid бота;
 *   • трея нет → поднимаем scripts\tray.ps1 -Adopt <pid>: он берёт этот процесс под присмотр;
 *   • трей уже есть → он сам увидит .tray-adopt и подхватит новый процесс.
 * BOT_NO_TRAY=1 — отключить.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

/** Жив ли трей: pid из data\.tray.pid существует и это powershell. */
export function trayAlive(dataDir, { exec = execFileSync } = {}) {
  let pid = 0;
  try { pid = Number(String(fs.readFileSync(path.join(dataDir, '.tray.pid'), 'utf8')).trim()); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch { return false; }
  // pid мог достаться другой программе после падения трея — сверяем имя процесса
  try {
    const out = String(exec('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }));
    return /powershell/i.test(out);
  } catch { return true; } // tasklist не сработал — верим pid-файлу
}

/** Дублировать stdout/stderr в файл (дописыванием). */
function teeConsole(logFile) {
  let stream;
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) fs.rmSync(logFile, { force: true });
    stream = fs.createWriteStream(logFile, { flags: 'a' });
    stream.on('error', () => {});
  } catch { return; }
  stream.write(`\r\n===== ${new Date().toLocaleString('ru-RU')} запуск бота (не из трея) =====\r\n`);
  for (const s of [process.stdout, process.stderr]) {
    const orig = s.write.bind(s);
    s.write = (chunk, ...rest) => {
      try { stream.write(chunk); } catch {}
      return orig(chunk, ...rest);
    };
  }
}

export function ensureTray({ root, dataDir, env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || env.BOT_TRAY === '1' || env.BOT_NO_TRAY === '1') return { skipped: true };
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch {}
  teeConsole(path.join(dataDir, 'console.log'));
  try { fs.writeFileSync(path.join(dataDir, '.tray-adopt'), String(process.pid)); } catch {}
  if (trayAlive(dataDir)) return { adoptedByExisting: true };
  const script = path.join(root, 'scripts', 'tray.ps1');
  if (!fs.existsSync(script)) return { skipped: true };
  try {
    const child = spawn('powershell', [
      '-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
      '-File', script, '-Adopt', String(process.pid), '-NoBrowser', '-NoConsole',
    ], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return { spawned: true };
  } catch { return { skipped: true }; }
}
