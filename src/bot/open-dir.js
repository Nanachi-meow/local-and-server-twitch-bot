// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или в частях) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
// Node 20+, общий модуль бота. Открытие папки в Проводнике из панели.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

/** Открыть папку в Проводнике (кнопка «📂 Открыть папку модулей», вкладка Модули):
 *  сначала mkdir с recursive (tolerant — существующая/недоступная папка не роняет
 *  экшен, explorer покажет честную ошибку сам), затем detached-запуск explorer.exe.
 *  windowsHide не ставим — окно Проводника и есть цель. spawner инъекцируется:
 *  самотест подсовывает мок вместо реального Проводника.
 *  Возврат: { path } при успехе, { error } при провале спавна (без path) —
 *  ok:true в ответ досыпает серверная обёртка /api/actions. */
export function openDirInExplorer({ dir, spawner = spawn } = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch { /* уже есть или недоступна — не страшно, explorer ответит честно */ }
  try {
    spawner('explorer.exe', [dir], { detached: true, stdio: 'ignore' });
    return { path: dir };
  } catch (e) {
    return { error: `Не смогла открыть папку в Проводнике: ${e?.message ?? e}` };
  }
}
