// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../store.js';

/**
 * Список изменений для окна «Что нового» в панели.
 * Источник — CHANGELOG.md в корне (обновлятор кладёт его вместе с кодом):
 *   ## X.Y.Z — дата        ← версия
 *   ### ✨ Новое             ← раздел
 *   - пункт                  ← пункт (продолжение с отступом приклеивается к пункту)
 * Всё до первой «## X.Y.Z» (шапка файла) игнорируется.
 */
export const CHANGELOG_FILE = path.join(ROOT, 'CHANGELOG.md');

const VERSION_RE = /^##\s+v?(\d+\.\d+\.\d+)\s*(?:[—–-]\s*(.*))?$/;

/** {@return Array<{version, date, sections: Array<{title, items: string[]}>}>} — в порядке файла (новые сверху). */
export function parseChangelog(md) {
  const out = [];
  let entry = null;
  let section = null;
  for (const raw of String(md ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    const v = VERSION_RE.exec(line);
    if (v) {
      entry = { version: v[1], date: String(v[2] ?? '').trim(), sections: [] };
      section = null;
      out.push(entry);
      continue;
    }
    if (!entry) continue;
    if (/^##\s/.test(line)) { entry = null; continue; } // чужой заголовок второго уровня закрывает версию
    const h = /^###\s+(.+)$/.exec(line);
    if (h) { section = { title: h[1].trim(), items: [] }; entry.sections.push(section); continue; }
    const item = /^\s*[-*]\s+(.+)$/.exec(line);
    if (item) {
      if (!section) { section = { title: '', items: [] }; entry.sections.push(section); }
      section.items.push(item[1].trim());
      continue;
    }
    // продолжение пункта с отступом
    if (section?.items.length && /^\s{2,}\S/.test(raw)) {
      section.items[section.items.length - 1] += ` ${line.trim()}`;
    }
  }
  for (const e of out) e.sections = e.sections.filter((s) => s.items.length);
  return out;
}

let cache = { mtimeMs: -1, entries: [] };

/** Прочитать CHANGELOG.md (кеш по mtime). Нет файла → пустой список. */
export function loadChangelog(file = CHANGELOG_FILE) {
  try {
    const st = fs.statSync(file);
    if (file === CHANGELOG_FILE && st.mtimeMs === cache.mtimeMs) return cache.entries;
    const entries = parseChangelog(fs.readFileSync(file, 'utf8'));
    if (file === CHANGELOG_FILE) cache = { mtimeMs: st.mtimeMs, entries };
    return entries;
  } catch {
    return [];
  }
}
