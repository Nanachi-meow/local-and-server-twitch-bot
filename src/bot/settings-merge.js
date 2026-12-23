// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ГАРАНТИРОВАННО сохраняющий мердж-слой секций настроек (PUT /api/settings).
 *
 *  Контракт (проверен юнит-тестами в scripts/selftest.js):
 *    • патч содержит ТОЛЬКО упомянутые поля — неспомянутые в cur НЕ трогаются;
 *    • тонкий патч вида {songs:{volume:50}} (автосейв громкости плеером/панелью)
 *      физически не может убить соседние поля секции — enum-патч по одному ключу;
 *    • сайд-эффекты (push в оверлей, старт опроса донатов, apply VOD и т.п.)
 *      остаются в index.js: здесь только чистое присвоение в живой объект.
 *
 *  История: «настройки музыки слетают после перезапуска» — два раза чинили
 *  дифф-сейвом панели, но слёт жил в UI-гидратации (регресс из аудита), а сейвы
 *  честно отправляли ПУСТУЮ форму поверх живых настроек. Этот слой — стена:
 *  даже тощий патч обязан сохранять всё, что не упомянул.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { sanitizeAlertsList, sanitizePresetsList } from './donatealerts.js';
import { sanitizeChannel, sanitizePrivacy, sanitizeIntervalHours, sanitizeDailyHoursLimit } from './vod.js';
import { normalizeTheme } from './chatwidget.js';
import { normalizeVoiceList, normalizeVoiceName, normalizeTextList, normalizeTargetBot, normalizeTtsTrigger, TTS_ACCESS_LEVELS, TTS_SOURCES, TTS_ENGINES, normalizePogUrl } from './tts-silero.js';
import { prefixError, triggerConflicts, defaultCmdPrefix } from './cmd-prefix.js';
import { normalizeGoalDesign } from '../public/goal-render.js';
import { mergeGoalWidgetSettings } from './goal-widgets.js';

const num = (v, min, max, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : dflt;
};

/** 🎵 музыка: заказы, лимиты, доступ, ЧС, раскладка плеера. */
export function mergeSongs(cur, a, ctx = {}, warnings = []) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.maxLenSec !== undefined) cur.maxLenSec = Math.max(0, Math.min(36_000, Number(a.maxLenSec) || 600));
  if (a.perUser !== undefined) cur.perUser = Math.max(1, Math.min(10, Number(a.perUser) || 2));
  if (a.volume !== undefined) cur.volume = Math.max(0, Math.min(100, Math.round(Number(a.volume) || 0)));
  if (a.nowTemplate !== undefined) cur.nowTemplate = String(a.nowTemplate).slice(0, 200);
  if (a.requestsOverPlaylist !== undefined) cur.requestsOverPlaylist = Boolean(a.requestsOverPlaylist);
  // способ заказов + ограничения + доступ
  // способ приёма заказов: command | reward | both (наградой и командой).
  // Мусор не применяется и НЕ молча превращается в дефолт — прежнее значение
  // живых настроек остаётся, конфликт уходит в warnings (как с commandName).
  if (a.requestMode !== undefined) {
    if (['command', 'reward', 'both'].includes(a.requestMode)) cur.requestMode = a.requestMode;
    else warnings.push(`Способ заказов «${a.requestMode}» не принят: оставлен прежний (${cur.requestMode ?? 'command'})`);
  }
  if (a.rewardName !== undefined) cur.rewardName = String(a.rewardName).trim().slice(0, 100);
  // имя команды заказа: буквы/цифры/_/-, без конфликтов с другими встроенными и кастомными.
  // «музыка» — исключение: заказу разрешено закрыть это имя тенью (матчер ремапит
  // commandName на «ср»), а управление плеером остаётся доступным через !плеер.
  if (a.commandName !== undefined) {
    // имя вводят с префиксом или без: срезаем «!» и общий префикс команд (ctx.defaultPrefix)
    let n = String(a.commandName || '').toLowerCase().trim();
    const px = String(ctx.defaultPrefix ?? '').toLowerCase();
    if (px && n.startsWith(px) && n.length > px.length) n = n.slice(px.length);
    n = n.replace(/^!/, '').trim();
    const ok = /^[A-Za-zА-Яа-яЁё0-9_\-]{1,32}$/.test(n);
    const conflict = [...Object.keys(ctx.builtins ?? {}), ...(ctx.customNames ?? [])]
      .some((x) => x !== 'ср' && x !== 'музыка' && x === n);
    if (ok && !conflict) cur.commandName = n;
    else warnings.push(`Имя команды музыки «${n}» не принято: некорректное или занято`);
  }
  if (a.commandCooldown !== undefined) cur.commandCooldown = Math.max(0, Math.min(86_400, Math.round(Number(a.commandCooldown) || 0)));
  // возврат баллов: отдельно для «не подошёл трек» и для «лимит юзера»
  if (a.refundOnReject !== undefined) cur.refundOnReject = Boolean(a.refundOnReject);
  if (a.refundOnLimit !== undefined) cur.refundOnLimit = Boolean(a.refundOnLimit);
  // 💰 заказ донатом: сумма от N ₽, «приоритетная очередь» — вперёд обычных заказов
  if (a.donateEnabled !== undefined) cur.donateEnabled = Boolean(a.donateEnabled);
  if (a.donateMinRub !== undefined) cur.donateMinRub = num(a.donateMinRub, 1, 1_000_000, 100);
  if (a.donatePriority !== undefined) cur.donatePriority = Boolean(a.donatePriority);
  if (a.minViews !== undefined) cur.minViews = Math.max(0, Math.min(1_000_000_000, Math.round(Number(a.minViews) || 0)));
  if (Array.isArray(a.allow)) {
    cur.allow = [...new Set(a.allow.map((r) => String(r).toLowerCase()))]
      .filter((r) => ['everyone', 'sub', 'vip', 'follower', 'mod', 'broadcaster'].includes(r));
  }
  if (Array.isArray(a.allowUsers)) {
    cur.allowUsers = [...new Set(a.allowUsers.map((u) => String(u).toLowerCase().trim()).filter(Boolean))].slice(0, 50);
  }
  if (Array.isArray(a.blacklist)) {
    cur.blacklist = a.blacklist
      .map((x) => ({ id: String(x?.id || '').slice(0, 20), title: String(x?.title || '').slice(0, 200) }))
      .filter((x) => x.id)
      .slice(0, 5000);
  }
  // раскладка-оверлей OBS-плеера: объекты (видео/строка/подложка/свои картинки)
  // двигаются/масштабируются в редакторе панели; всё в px сцены 1920×1080
  if (a.playerCfg !== undefined && a.playerCfg !== null && typeof a.playerCfg === 'object') {
    const curCfg = cur.playerCfg ??= {};
    const p = a.playerCfg;
    if (p.v !== undefined) curCfg.v = 2;
    if (Array.isArray(p.objects)) {
      curCfg.objects = p.objects
        .filter((o) => o && ['video', 'marquee', 'backdrop', 'image'].includes(o.type))
        .slice(0, 20)
        .map((o) => {
          const base = {
            id: String(o.id || '').slice(0, 40),
            type: o.type,
            x: num(o.x, -500, 2500, 0),
            y: num(o.y, -500, 2500, 0),
            w: num(o.w, 20, 2500, 400),
            h: num(o.h, 20, 2500, 300),
            opacity: num(o.opacity, 0, 100, 100),
            z: num(o.z, 0, 30, 1),
            hideOnIdle: Boolean(o.hideOnIdle),
            image: String(o.image || '').replace(/[\\/]/g, '').slice(0, 120),
            color: String(o.color || '').slice(0, 20),
            borderColor: String(o.borderColor || '').slice(0, 20),
            borderWidth: num(o.borderWidth, 0, 12, 0),
            radius: num(o.radius, 0, 120, 0),
            fontSize: num(o.fontSize, 10, 60, 22),
            fontFamily: String(o.fontFamily || '').slice(0, 80),
            speed: num(o.speed, 5, 300, 30),
          };
          if (o.type === 'video') base.h = Math.round(base.w * 9 / 16); // форма 16:9 не меняется
          if (o.type === 'marquee') base.h = base.fontSize + 16;
          return base;
        });
    }
  }
}

/**
 * 🗂 РАСКЛАДКА ОБЩЕГО ОВЕРЛЕЯ (settings.overlayLayout): канва + 8 виджетов.
 *
 * Семантика (запрос хозяйки: «очень точечный редактор общего оверлея»):
 *   • СЕКЦИЯ НЕ СУЩЕСТВУЕТ → страница /overlay живёт СТАРОЙ вёрсткой (легаси-режим,
 *     ноль изменений). Секция рождается первым «💾 Сохранить раскладку» в редакторе
 *     панели — после этого applyOverlayLayout на странице применяет позиции из cfg.
 *   • Дефолты = ТЕКУЩИЕ фактические позиции виджетов из CSS/JS overlay.html
 *     (миграция: нет объекта — считаем из дефолтов, НЕ из нулей; чужие секции не трогаем).
 *   • Редактор управляет ТОЛЬКО геометрией/zIndex/скрытием: родные тумблеры виджетов
 *     (карточка «🎛 Виджеты на оверлее») — вторая правда НЕ заводится.
 *
 * Канва: клампы 640×360…3840×2160. Координаты объектов — в px канвы, разумные
 * границы канвы +150 (чуть за краем — можно, чтобы виджет выглядывал).
 */
export const OVERLAY_LAYOUT_WIDGETS = ['alerts', 'eventFeed', 'wheel', 'wod', 'donatimer', 'so', 'donateAlerts', 'nowPlaying', 'chat', 'music', 'goal'];
/** Внешние виджеты по ссылке (settings.overlayLayout.external): потолок штук и длины. */
export const OVERLAY_EXTERNAL_MAX = 12;

/** Ссылка внешнего виджета: только http(s) или свой путь «/…» (страницы бота).
 *  Остальное (javascript:, data:, file:…) — пустая строка = не принято. */
export function overlayExternalUrl(v) {
  const s = String(v ?? '').trim().slice(0, 600);
  if (/^\/(?!\/)[^\s]*$/.test(s)) return s;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
  } catch { return ''; }
}

/** Дефолтная раскладка — чистая функция из CSS-констант overlay.html.
 *  wheelOverlay — живые настройки wheel.overlay (центр x/y + диаметр): коробка
 *  рулетки считается от них, потому что её фактическая позиция живёт в собственном
 *  редакторе рулетки, а не в CSS. Нет настроек — дефолт рулетки (760,340,400). */
export function overlayLayoutDefaults(wheelOverlay) {
  const wo = wheelOverlay ?? {};
  const cx = wo.x == null ? 960 : (Number(wo.x) || 960);
  const cy = wo.y == null ? 540 : (Number(wo.y) || 540);
  const size = Math.max(100, Number(wo.size) || 400);
  const num = (v, dflt) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : dflt);
  return {
    canvas: { w: 1920, h: 1080 },
    // геометрия и слои — раскладка хозяйки (экспорт из редактора, 2026-12-09);
    // комментарии у строк — откуда виджет родом (его легаси-CSS), не текущие числа
    objects: [
      // 🔔 алерты: #stage (flex-колонка сверху по центру); стартовая область — с
      // отступом 40 от краёв канвы (запрос хозяйки: ничего не рождается во всё окно)
      { id: 'alerts', x: 417, y: 251, w: 507, h: 400, z: 2, hidden: false },
      // 📜 список событий: #events — top:16 right:16, max-width 420
      { id: 'eventFeed', x: 13, y: 4, w: 420, h: 160, z: 4, hidden: false },
      // 🎰 рулетка: #wheel-widget — из wheel.overlay (центр − size/2); CSS z-index:45
      { id: 'wheel', ...(wo.x == null && wo.y == null ? { x: 0, y: 680, w: 400, h: 400 } : { x: cx - Math.round(size / 2), y: cy - Math.round(size / 2), w: size, h: size }), z: 7, hidden: false },
      // 📖 слово дня: #wod-widget — угол top-right, карточка 440×180, отступ 24
      { id: 'wod', x: 880, y: 910, w: 442, h: 167, z: 5, hidden: false },
      // ⏱ таймер донатона: карточка 480×170 по центру сверху (top:60); CSS z-index:40
      { id: 'donatimer', x: 400, y: 910, w: 480, h: 170, z: 6, hidden: false },
      // 📣 шатаут: #so-widget — fixed inset:0 (сцена плашки)
      { id: 'so', x: 705, y: 251, w: 553, h: 472, z: 1, hidden: false },
      // 💰 алерты донатов: #da-widget — fixed inset:0 (сцена 1920×1080); CSS z-index:46
      { id: 'donateAlerts', x: 539, y: 253, w: 510, h: 427, z: 8, hidden: false },
      // 🎵 «сейчас играет»: #sr-now — right:24 top:84 (номинальная коробка 360×40)
      { id: 'nowPlaying', x: 1442, y: 4, w: 464, h: 113, z: 3, hidden: false },
      // 💬 чат (страница /chat внутри оверлея) и 🎵 плеер (/music, со звуком) — новые,
      // по умолчанию НЕ на оверлее (галка в карточке); стартовый размер — свой, с отступом
      { id: 'chat', x: 1480, y: 260, w: 400, h: 600, z: 9, hidden: true },
      { id: 'music', x: 40, y: 640, w: 640, h: 360, z: 10, hidden: true },
      // 🎯 сбор (страница /goal внутри оверлея) — как чат/плеер: по умолчанию НЕ на оверлее
      { id: 'goal', x: 660, y: 20, w: 600, h: 140, z: 11, hidden: true },
    ],
  };
}

/** 🗂 merge раскладки: canvas-клампы 640×360…3840×2160; объекты — только 8 известных
 *  ключей, каждый отдельно (тонкий патч не убивает соседей — контракт слоя);
 *  отсутствующий в патче объект сохраняет текущее значение, а если и его нет —
 *  дефолт (миграция «no section → defaults»). ctx = { wheel } — живой wheel.overlay
 *  для дефолта коробки рулетки (его фактическая позиция зависит от его же настроек). */
/** Именованные раскладки общего оверлея (settings.overlayLayoutPresets): потолок и длина имени. */
export const OVERLAY_PRESETS_MAX = 20;
export const OVERLAY_PRESET_NAME_MAX = 40;

/**
 * Список сохранённых раскладок: патч-массив ЗАМЕНЯЕТ список целиком (панель шлёт
 * его весь). Имя — обрезанное, непустое, ≤40; дубли имён — побеждает последний;
 * каждая раскладка проходит тот же mergeOverlayLayout, что и живая (клампы, чужие
 * id, ссылки внешних). Не массив — ничего не трогаем. → массив предупреждений.
 */
export function mergeOverlayPresets(settings, list, ctx = {}) {
  if (!Array.isArray(list)) return [];
  const warnings = [];
  const byName = new Map();
  for (const p of list) {
    const name = String(p?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, OVERLAY_PRESET_NAME_MAX);
    if (!name || !p?.layout || typeof p.layout !== 'object') continue;
    const layout = {};
    mergeOverlayLayout(layout, p.layout, ctx);
    byName.delete(name); // повтор имени — встаёт в конец с новым содержимым
    byName.set(name, { name, layout });
  }
  let out = [...byName.values()];
  if (out.length > OVERLAY_PRESETS_MAX) {
    warnings.push(`Раскладок больше ${OVERLAY_PRESETS_MAX} — лишние не сохранены`);
    out = out.slice(0, OVERLAY_PRESETS_MAX);
  }
  settings.overlayLayoutPresets = out;
  return warnings;
}

export function mergeOverlayLayout(cur, a, ctx = {}) {
  cur.canvas ??= { w: 1920, h: 1080 };
  cur.objects ??= [];
  if (a.canvas !== undefined && a.canvas !== null && typeof a.canvas === 'object') {
    cur.canvas.w = num(a.canvas.w, 640, 3840, 1920);
    cur.canvas.h = num(a.canvas.h, 360, 2160, 1080);
  }
  const present = new Map((Array.isArray(cur.objects) ? cur.objects : []).filter(Boolean).map((o) => [String(o.id), o]));
  const defaults = new Map(overlayLayoutDefaults(ctx.wheel).objects.map((o) => [o.id, o]));
  const patchList = new Map((Array.isArray(a.objects) ? a.objects : [])
    .filter((o) => o && OVERLAY_LAYOUT_WIDGETS.includes(String(o.id)))
    .map((o) => [String(o.id), o]));
  // координатный кламп: канва ±150 (виджету разрешено чуть выглядывать за край)
  const cLim = (v, max, dflt) => num(v, -150, max + 150, dflt);
  cur.objects = OVERLAY_LAYOUT_WIDGETS.map((id) => {
    const src = patchList.get(id) ?? present.get(id) ?? defaults.get(id);
    return {
      id,
      x: cLim(src.x, cur.canvas.w, defaults.get(id).x),
      y: cLim(src.y, cur.canvas.h, defaults.get(id).y),
      w: num(src.w, 20, cur.canvas.w + 300, defaults.get(id).w),
      h: num(src.h, 20, cur.canvas.h + 300, defaults.get(id).h),
      z: num(src.z, 0, 99, defaults.get(id).z),
      hidden: Boolean(src.hidden), // «есть ли на общем оверлее» — галка карточки (сам виджет не выключается)
    };
  });
  // 🌐 внешние виджеты по ссылке: список целиком приходит в патче (редактор шлёт
  // всё) — нет поля в патче = список не трогаем; битая ссылка = объект отброшен
  if (Array.isArray(a.external)) {
    const seen = new Set();
    cur.external = a.external.filter(Boolean).map((o) => {
      const id = String(o.id ?? '');
      const url = overlayExternalUrl(o.url);
      if (!/^ext-[a-z0-9]{1,24}$/.test(id) || !url || seen.has(id)) return null;
      seen.add(id);
      return {
        id, url, label: String(o.label ?? '').trim().slice(0, 60),
        x: cLim(o.x, cur.canvas.w, 40), y: cLim(o.y, cur.canvas.h, 40),
        w: num(o.w, 20, cur.canvas.w + 300, 640), h: num(o.h, 20, cur.canvas.h + 300, 360),
        z: num(o.z, 0, 99, 60), hidden: Boolean(o.hidden),
      };
    }).filter(Boolean).slice(0, OVERLAY_EXTERNAL_MAX);
  } else {
    cur.external ??= [];
  }
}

/** 📣 автошатауты: нормализация списка людей. Потолок 50 снят (было slice(0,50));
 *  остался анти-дурак кап 500 — Twitch всё равно не обрабатывает простыню в
 *  500+ логинов, а мусорный патч не должен раздувать файл настроек. */
export function normalizeAutoShoutoutUsers(users) {
  const seen = new Set();
  return (Array.isArray(users) ? users : [])
    .slice(0, 500)
    .map((u) => ({
      login: String(u?.login || '').trim().toLowerCase().replace(/^@/, '').slice(0, 40),
      text: String(u?.text || '').trim().slice(0, 400),
      // флаги пишем только когда включены — старые записи не меняют форму
      ...(u?.off ? { off: true } : {}),           // человек выключен: из списка не удаляем, но автошатаута нет
      ...(u?.textOff ? { textOff: true } : {}),   // свой текст выключен: идёт текст по умолчанию (сам текст хранится)
    }))
    .filter((u) => u.login && !seen.has(u.login) && seen.add(u.login));
}

/** ⏱ таймер донатона: базовые поля + раскладка объектов. */
export function mergeDonaTimer(cur, a) {
  // миграция цены продления ₽/мин → ₽/час: при первом сохранении секции, если
  // hour-цены ещё нет, выводим её из прежней pricePerMinute (₽/мин × 60).
  // Оба поля читаются геттером pricePerHourOf() из donatimer.js, пока идёт
  // переход; старый ключ не удаляем — откат на прежнюю версию останется честным.
  if (cur.pricePerHour === undefined && a.pricePerHour === undefined && cur.pricePerMinute !== undefined) {
    cur.pricePerHour = Math.max(1, Math.min(100_000, Math.round((Number(cur.pricePerMinute) || 30) * 60)));
  }
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  // «не показывать на общем оверлее»: виджет исчезает с /overlay целиком, а
  // страница /dtimer (отдельный OBS-источник «только таймер») флаг игнорирует
  if (a.hideOnOverlay !== undefined) cur.hideOnOverlay = Boolean(a.hideOnOverlay);
  // стартовое время: потолок 24 ч снят, анти-дурак клампит только 1 000 000-й час
  // (999 999 ч = 59 999 940 мин ≈ 114 лет; хозяйке и 10к часов мало — держим запас)
  if (a.baseMinutes !== undefined) cur.baseMinutes = Math.max(0, Math.min(59_999_940, Math.round(Number(a.baseMinutes) || 0)));
  if (a.baseSeconds !== undefined) cur.baseSeconds = Math.max(0, Math.min(59, Math.round(Number(a.baseSeconds) || 0)));
  if (a.pricePerHour !== undefined) cur.pricePerHour = Math.max(1, Math.min(100_000, Math.round(Number(a.pricePerHour) || 1800)));
  // legacy: цена за минуту больше не пишется панелью (только за час), но приём
  // старого ключа оставляем — чужие скрипты/откаты не должны ронять сохранение
  if (a.pricePerMinute !== undefined) cur.pricePerMinute = Math.max(1, Math.min(100_000, Math.round(Number(a.pricePerMinute) || 30)));
  if (a.label !== undefined) cur.label = String(a.label).slice(0, 80);
  if (a.footer !== undefined) cur.footer = String(a.footer).slice(0, 120);
  if (a.accent !== undefined) cur.accent = String(a.accent).slice(0, 20);
  if (a.objects !== undefined) {
    cur.objects = a.objects
      .filter((o) => o && ['label', 'clock', 'footer', 'backdrop', 'image'].includes(o.type))
      .slice(0, 20)
      .map((o) => ({
        id: String(o.id || '').slice(0, 40),
        type: o.type,
        x: num(o.x, -500, 2500, 0),
        y: num(o.y, -500, 2500, 0),
        w: num(o.w, 20, 2500, 300),
        h: num(o.h, 20, 2500, 120),
        opacity: num(o.opacity, 0, 100, 100),
        z: num(o.z, 0, 30, 1),
        image: String(o.image || '').slice(0, 200),
        color: String(o.color || '').slice(0, 20),
        text: String(o.text || '').slice(0, 120),
        radius: num(o.radius, 0, 120, 0),
        rotate: num(o.rotate, -15, 15, 0),
        fontSize: num(o.fontSize, 10, 150, 22),
        fontFamily: String(o.fontFamily || '').slice(0, 80),
        visible: o.visible !== false,
        borderColor: String(o.borderColor || '').slice(0, 20),
        borderWidth: num(o.borderWidth, 0, 12, 0),
      }));
  }
}

/** ⏱ СТРАХОВКА ВРЕМЕНИ, слой 1 (валидность): секция осмысленная, если её числа
 *  уже внутри клампов обычного сохранения — такая версия годится как «прошлая
 *  хорошая» и её восстановление не будет додумывать значения заново. */
export function donaTimerSectionValid(sec) {
  if (!sec || typeof sec !== 'object') return false;
  const intInRange = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
  // стартовое время обязательно: без него восстанавливать нечего
  if (!intInRange(sec.baseMinutes, 0, 59_999_940)) return false;
  if (sec.baseSeconds !== undefined && !intInRange(sec.baseSeconds, 0, 59)) return false;
  if (sec.pricePerHour !== undefined && !intInRange(sec.pricePerHour, 1, 100_000)) return false;
  if (sec.pricePerMinute !== undefined && !intInRange(sec.pricePerMinute, 1, 100_000)) return false;
  return true;
}

/** ⏱ СТРАХОВКА ВРЕМЕНИ, слой 1 (бэкап): решить, писать ли прежнюю версию секции
 *  в data/donatimer.backup.json. Возвращается глубокая копия BEFORE, если новая
 *  версия валидна и РЕАЛЬНО отличается (одинаковые сейвы не плодят копий);
 *  иначе null. Решение чистое — файл пишет index.js (saveJson).
 *  Сценарий: «ой, сохранилось не то» — мусорный сейв (кламп в 0/дефолт)
 *  отличается от прежнего, значит в бэкап уезжает именно прежнее осмысленное
 *  значение (её 48345:59 в терминах живых настроек), а не «мусор до клампа». */
export function donaTimerBackupSlice(before, after) {
  if (!donaTimerSectionValid(before) || !donaTimerSectionValid(after)) return null;
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  return structuredClone(before);
}

/** ⏱ СТРАХОВКА ВРЕМЕНИ, слой 2 (восстановление): из бэкапа в мерж идут ТОЛЬКО
 *  поля времени/цены/надписей — раскладка (objects) и тумблер (enabled) не
 *  трогаем: «вернуть прошлое время» не должно уносить чужие правки секции. */
export const DONATIMER_RESTORE_FIELDS = ['baseMinutes', 'baseSeconds', 'pricePerHour', 'pricePerMinute', 'label', 'footer', 'accent'];

export function donaTimerRestorePicks(sec) {
  const picks = {};
  for (const k of DONATIMER_RESTORE_FIELDS) {
    if (sec?.[k] !== undefined) picks[k] = sec[k];
  }
  return picks;
}

/** 💰 источники донатов (мульти): donatex / da / donatepay. */
export function mergeDonations(cur, a) {
  for (const key of ['donatex', 'da', 'donatepay']) {
    if (a[key] !== undefined && a[key] !== null && typeof a[key] === 'object') {
      cur[key] ??= { enabled: false, token: '', webhookSecret: '' };
      if (a[key].enabled !== undefined) cur[key].enabled = Boolean(a[key].enabled);
      if (a[key].token !== undefined) cur[key].token = String(a[key].token).trim().slice(0, 4096);
      if (a[key].webhookSecret !== undefined) cur[key].webhookSecret = String(a[key].webhookSecret).trim().slice(0, 300);
      // DA — OAuth-приложение (кабинет donationalerts.com → приложения): Client ID в
      // кабинете integer, панель может прислать числом → строка. Секрет пустым не
      // перетираем («оставь пустым, если уже задан»). accessToken/refreshToken/expiresAt
      // из панели НЕ принимаются: их пишет только сам OAuth-обмен на сервере.
      if (key === 'da') {
        if (a[key].clientId !== undefined) cur[key].clientId = String(a[key].clientId ?? '').trim().slice(0, 300);
        if (a[key].clientSecret !== undefined && String(a[key].clientSecret ?? '').trim() !== '') {
          cur[key].clientSecret = String(a[key].clientSecret).trim().slice(0, 300);
        }
      }
    }
  }
}

/** 💰 GET/PUT /api/settings: OAuth-токены DA наружу не отдаются (по образцу VOD —
 *  его токены вообще живут в data/, не в настройках). Клонируем только задетую
 *  ветку donations.da, остальной settings идёт как есть (панель локальная). */
export function stripDaTokensForPanel(settings) {
  const da = settings?.donations?.da;
  if (!da || typeof da !== 'object') return settings;
  const safe = { ...da };
  delete safe.accessToken;
  delete safe.refreshToken;
  delete safe.expiresAt;
  return { ...settings, donations: { ...settings.donations, da: safe } };
}

/** 💰 алерты донатов: тумблер виджета на /overlay + «не повторять подряд» + списки алертов
 *  и заготовок (частичный патч: без поля — не трогаем). */
export function mergeDonateAlerts(cur, a) {
  cur.alerts ??= [];
  cur.presets ??= [];
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.noRepeat !== undefined) cur.noRepeat = a.noRepeat === true;
  if (Array.isArray(a.alerts)) cur.alerts = sanitizeAlertsList(a.alerts);
  if (Array.isArray(a.presets)) cur.presets = sanitizePresetsList(a.presets);
}

/**
 * 🎯 сборы: тумблер, строка в чат на закрытие цели и дизайн виджета /goal.
 * Дизайн — сцена объектов: патч design заменяет переданные поля (objects — целиком,
 * редактор шлёт всю сцену), остальное (w/h/вехи/празднование) остаётся; итог проходит
 * normalizeGoalDesign (клампы, один индикатор/текст каждого вида, мусор — в дефолты).
 * Незнакомые ключи секции не трогаются. Сами цели/прогресс — в data/goals.json.
 */
export function mergeDonationGoals(cur, a) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.chatOnReach !== undefined) cur.chatOnReach = Boolean(a.chatOnReach);
  if (a.chatTemplate !== undefined) cur.chatTemplate = String(a.chatTemplate ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200);
  if (a.design !== undefined && a.design !== null && typeof a.design === 'object') {
    const prev = normalizeGoalDesign(cur.design);
    const next = { ...prev };
    for (const key of ['w', 'h', 'objects', 'milestones', 'celebrate']) {
      if (a.design[key] !== undefined) next[key] = a.design[key];
    }
    cur.design = normalizeGoalDesign(next);
  }
  // свои виджеты (customWidgets), рамка оверлея (overlayWidget), курсы сабов/битсов/баллов (rates)
  mergeGoalWidgetSettings(cur, a);
}

/** 📖 «Слово дня»: тумблер/угол/раскладка + игнор-листы. Была жива инлайном в
 *  index.js (исторически, до появления слоя) — приведена к контракту соседей:
 *  чистое присвоение здесь, сайд-эффект (push в оверлей) остаётся в index.js.
 *  Игнор-листы хранятся строками «как введено» (потолок 500 симв., как у
 *  чат-виджета); в чистые списки их разбирает events.js (wodIgnoreSet). */
export function mergeWordOfDay(cur, a) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.corner !== undefined) cur.corner = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(a.corner) ? a.corner : 'top-right';
  if (a.ignoredUsers !== undefined) cur.ignoredUsers = String(a.ignoredUsers).slice(0, 500);
  if (a.ignoredWords !== undefined) cur.ignoredWords = String(a.ignoredWords).slice(0, 500);
  if (a.ignoreLatin !== undefined) cur.ignoreLatin = Boolean(a.ignoreLatin);
  if (a.ignoreCyrillic !== undefined) cur.ignoreCyrillic = Boolean(a.ignoreCyrillic);
  if (a.announce !== undefined) cur.announce = Boolean(a.announce);
  if (a.announceAfterWords !== undefined) {
    const n = Math.round(Number(a.announceAfterWords));
    cur.announceAfterWords = Number.isFinite(n) ? Math.max(0, Math.min(10_000, n)) : 10;
  }
  if (a.announceMinCount !== undefined) {
    const n = Math.round(Number(a.announceMinCount));
    cur.announceMinCount = Number.isFinite(n) ? Math.max(0, Math.min(10_000, n)) : 5;
  }
  if (a.announceText !== undefined) cur.announceText = String(a.announceText).replace(/[\r\n]+/g, ' ').slice(0, 400);
  if (Array.isArray(a.objects)) {
    const num = (v, min, max, dflt) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : dflt;
    };
    cur.objects = a.objects
      .filter((o) => o && ['caption', 'word', 'count', 'backdrop', 'image'].includes(o.type))
      .slice(0, 20)
      .map((o) => ({
        id: String(o.id || '').slice(0, 40),
        type: o.type,
        x: num(o.x, -500, 2500, 0),
        y: num(o.y, -500, 2500, 0),
        w: num(o.w, 20, 2500, 300),
        h: num(o.h, 20, 2500, 120),
        opacity: num(o.opacity, 0, 100, 100),
        z: num(o.z, 0, 30, 1),
        image: String(o.image || '').replace(/[\\/]/g, '').slice(0, 120),
        color: String(o.color || '').slice(0, 20),
        text: String(o.text || '').slice(0, 60),
        borderColor: String(o.borderColor || '').slice(0, 20),
        borderWidth: num(o.borderWidth, 0, 12, 0),
        radius: num(o.radius, 0, 120, 0),
        rotate: num(o.rotate, -15, 15, 0),
        fontSize: num(o.fontSize, 10, 60, 22),
        fontFamily: String(o.fontFamily || '').slice(0, 80),
        visible: o.visible !== false,
      }));
  }
}

/** 🔌 прокси: http/socks5/ядра/MTProto. */
export function mergeProxy(cur, a) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.url !== undefined) cur.url = String(a.url).trim().slice(0, 200);
  // SOCKS5 (для модулей и будущего туннелирования)
  if (a.socksEnabled !== undefined) cur.socksEnabled = Boolean(a.socksEnabled);
  if (a.socksHost !== undefined) cur.socksHost = String(a.socksHost).trim().slice(0, 100);
  if (a.socksPort !== undefined) cur.socksPort = Math.max(1, Math.min(65535, Math.round(Number(a.socksPort) || 1080)));
  if (a.socksUser !== undefined) cur.socksUser = String(a.socksUser).slice(0, 100);
  if (a.socksPass !== undefined) cur.socksPass = String(a.socksPass).slice(0, 100);
  // способ подключения: http | socks5 | singbox | xray (пусто/устаревшее = по url)
  if (a.type !== undefined) cur.type = ['http', 'socks5', 'singbox', 'xray'].includes(a.type) ? a.type : 'http';
  // локальные ядра: sing-box / Xray-core (+ юрл-подписка)
  if (a.core !== undefined && a.core !== null && typeof a.core === 'object') {
    const cc = cur.core ??= {};
    if (a.core.binaryPath !== undefined) cc.binaryPath = String(a.core.binaryPath).trim().slice(0, 300);
    if (a.core.subUrl !== undefined) cc.subUrl = String(a.core.subUrl).trim().slice(0, 500);
    if (a.core.subLink !== undefined) cc.subLink = String(a.core.subLink).trim().slice(0, 2000);
    if (a.core.subName !== undefined) cc.subName = String(a.core.subName).trim().slice(0, 80);
  }
  // MTProto (Telegram-прокси)
  if (a.mtprotoEnabled !== undefined) cur.mtprotoEnabled = Boolean(a.mtprotoEnabled);
  if (a.mtprotoHost !== undefined) cur.mtprotoHost = String(a.mtprotoHost).trim().slice(0, 100);
  if (a.mtprotoPort !== undefined) cur.mtprotoPort = Math.max(1, Math.min(65535, Math.round(Number(a.mtprotoPort) || 443)));
  if (a.mtprotoSecret !== undefined) cur.mtprotoSecret = String(a.mtprotoSecret).trim().slice(0, 200);
}

/** 📣 уведомления об обновлениях: только boolean-тумблер «проверять раз в сутки».
 *  Ручной чек из панели доступен всегда и настройками не рулится; частоту
 *  (24 часа) и адрес GitHub панель прислать не может — только enabled. */
export function mergeUpdates(cur, a) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
}

/** 💾 автосохранение VOD: Twitch → YouTube. */
export function mergeVod(cur, a) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.channel !== undefined) cur.channel = sanitizeChannel(a.channel);
  if (a.privacy !== undefined) cur.privacy = sanitizePrivacy(a.privacy);
  if (a.intervalHours !== undefined) cur.intervalHours = sanitizeIntervalHours(a.intervalHours);
  if (a.downloadDir !== undefined) cur.downloadDir = String(a.downloadDir).trim().slice(0, 300);
  if (a.dailyHoursLimit !== undefined) cur.dailyHoursLimit = sanitizeDailyHoursLimit(a.dailyHoursLimit);
  if (a.deleteAfterUpload !== undefined) cur.deleteAfterUpload = Boolean(a.deleteAfterUpload);
  if (a.clientId !== undefined) cur.clientId = String(a.clientId).trim().slice(0, 300);
  if (a.clientSecret !== undefined && String(a.clientSecret ?? '') !== '') cur.clientSecret = String(a.clientSecret).trim().slice(0, 300);
}

/** 🗣 озвучка чата через Silero (Telegram): только настройки поведения.
 *  Секретов (api_id/api_hash/сессия) в секции НЕТ и панель их сюда прислать не может —
 *  они живут в data/tts-silero.json и пишутся только входом из панели (/api/tts/login/*).
 *  Мусор не применяется: прежнее значение остаётся, причина — в warnings. */
export function mergeTtsSilero(cur, a, warnings = []) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.targetBot !== undefined) {
    const t = normalizeTargetBot(a.targetBot);
    if (t) cur.targetBot = t;
    else warnings.push('TTS: ник бота-синтезатора не принят (4–32 символа: латиница, цифры, _)');
  }
  if (a.voices !== undefined) {
    const v = normalizeVoiceList(a.voices);
    if (v.length) cur.voices = v;
    else warnings.push('TTS: список голосов пуст — оставлен прежний');
  }
  if (a.defaultVoice !== undefined) {
    const d = normalizeVoiceName(a.defaultVoice);
    const list = Array.isArray(cur.voices) ? cur.voices : [];
    if (d && (!list.length || list.includes(d))) cur.defaultVoice = d;
    else warnings.push('TTS: голос по умолчанию должен быть из списка голосов');
  }
  if (a.maxLength !== undefined) cur.maxLength = num(a.maxLength, 10, 1000, cur.maxLength ?? 350);
  if (a.ignoreEnglish !== undefined) cur.ignoreEnglish = Boolean(a.ignoreEnglish);
  if (a.ignoreCommands !== undefined) cur.ignoreCommands = Boolean(a.ignoreCommands);
  if (a.blacklistUsers !== undefined) cur.blacklistUsers = normalizeTextList(a.blacklistUsers, { lower: true, stripAt: true, maxLen: 25 });
  if (a.blacklistPhrases !== undefined) cur.blacklistPhrases = normalizeTextList(a.blacklistPhrases, { lower: true });
  if (a.responseTimeoutSec !== undefined) cur.responseTimeoutSec = num(a.responseTimeoutSec, 10, 180, cur.responseTimeoutSec ?? 45);
  if (a.volume !== undefined) cur.volume = num(a.volume, 0, 100, cur.volume ?? 70);
  if (a.trigger !== undefined) {
    const t = normalizeTtsTrigger(a.trigger);
    if (t !== null) cur.trigger = t;
    else warnings.push('TTS: команда для озвучки — одно слово без пробелов, до 32 символов');
  }
  if (a.access !== undefined) {
    if (Object.hasOwn(TTS_ACCESS_LEVELS, a.access)) cur.access = a.access;
    else warnings.push('TTS: неизвестный уровень доступа — оставлен прежний');
  }
  if (a.cooldownSec !== undefined) cur.cooldownSec = num(a.cooldownSec, 0, 3600, cur.cooldownSec ?? 0);
  if (a.voiceCommands !== undefined) {
    const v = normalizeTextList(a.voiceCommands, { lower: true, maxItems: 5, maxLen: 32 }).filter((x) => !/\s/.test(x));
    if (v.length) cur.voiceCommands = v;
    else warnings.push('TTS: нужна хотя бы одна команда выбора голоса — оставлены прежние');
  }
  if (a.voiceAccess !== undefined) {
    if (Object.hasOwn(TTS_ACCESS_LEVELS, a.voiceAccess)) cur.voiceAccess = a.voiceAccess;
    else warnings.push('TTS: неизвестный уровень доступа к выбору голоса — оставлен прежний');
  }
  if (a.source !== undefined) {
    if (TTS_SOURCES.includes(a.source)) cur.source = a.source;
    else warnings.push('TTS: неизвестный режим «что озвучивать» — оставлен прежний');
  }
  if (a.rewardName !== undefined) cur.rewardName = String(a.rewardName ?? '').trim().slice(0, 45); // лимит названия награды Twitch — 45
  if (a.engine !== undefined) {
    if (TTS_ENGINES.includes(a.engine)) cur.engine = a.engine;
    else warnings.push('TTS: неизвестный синтезатор — оставлен прежний');
  }
  if (a.pogUrl !== undefined) {
    const u = normalizePogUrl(a.pogUrl);
    if (u) cur.pogUrl = u;
    else warnings.push('TTS: адрес VTS P.O.G. — только http://127.0.0.1:порт или http://localhost:порт; оставлен прежний');
  }
  if (a.readAlerts !== undefined) cur.readAlerts = Boolean(a.readAlerts);
  if ((cur.source === 'reward' || cur.source === 'both') && !String(cur.rewardName ?? '').trim()) {
    warnings.push('TTS: режим «награда» без названия награды — озвучивать будет нечего');
  }
}

/** 🤖 ИИ-агент чата: провайдер/ключ/триггеры/круг/кулдаун.
 *  НЕ принимаются из панели: счётчики (tokensTotal/tokensStream/requestsTotal —
 *  рантайм) и mcpToken (генерит бот сам; отдаётся только через GET /api/settings).
 *  Триггер-слова — строка с запятыми, хранится как есть. */
export function mergeAgent(cur, a) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.provider !== undefined) {
    if (['openai', 'deepseek', 'qwen', 'grok', 'gemini', 'custom'].includes(a.provider)) {
      cur.provider = a.provider;
    }
  }
  if (a.apiKey !== undefined) cur.apiKey = String(a.apiKey ?? '').trim().slice(0, 300);
  if (a.model !== undefined) cur.model = String(a.model ?? '').trim().slice(0, 100);
  if (a.baseUrl !== undefined) cur.baseUrl = String(a.baseUrl ?? '').trim().slice(0, 300);
  if (a.triggerWord !== undefined) {
    const w = String(a.triggerWord ?? '').toLowerCase().slice(0, 200);
    if (w.trim()) cur.triggerWord = w; // пустой список слов = фича не сработает — честно сохраняем решение юзера
  }
  if (a.moderation !== undefined) cur.moderation = Boolean(a.moderation);
  if (a.users !== undefined && a.users !== null && typeof a.users === 'object') {
    const u = a.users;
    cur.users ??= { streamer: true, mods: false, vips: false, subs: false, followers: false, all: false, list: [] };
    if (u.streamer !== undefined) cur.users.streamer = Boolean(u.streamer);
    if (u.mods !== undefined) cur.users.mods = Boolean(u.mods);
    if (u.vips !== undefined) cur.users.vips = Boolean(u.vips);
    if (u.subs !== undefined) cur.users.subs = Boolean(u.subs);
    if (u.followers !== undefined) cur.users.followers = Boolean(u.followers);
    if (u.all !== undefined) cur.users.all = Boolean(u.all);
    if (Array.isArray(u.list)) {
      cur.users.list = [...new Set(u.list
        .map((x) => String(x ?? '').trim().toLowerCase().replace(/^@/, '').slice(0, 40))
        .filter(Boolean))]
        .slice(0, 50);
    }
  }
  if (a.cooldownSec !== undefined) {
    // панель позволяет поставить 0 — при ВКЛЮЧЁННОМ агенте это долбёжка платного API,
    // сервер тихо поднимает кулдаун до минимальных 3 сек (selftest это отражает);
    // выключенной фиче нулевой кулдаун не мешает — оставляем как есть
    const enabled = a.enabled !== undefined ? Boolean(a.enabled) : cur.enabled === true;
    const floor = enabled ? 3 : 0;
    cur.cooldownSec = Math.max(floor, Math.min(3600, Math.round(Number(a.cooldownSec) || 0)));
  }
  if (a.maxTokens !== undefined) cur.maxTokens = Math.max(64, Math.min(8192, Math.round(Number(a.maxTokens) || 1024)));
  // бюджет одного обращения (все круги tool_calls): 0 = авто 6 × maxTokens
  if (a.requestBudget !== undefined) cur.requestBudget = Math.max(0, Math.min(1_000_000, Math.round(Number(a.requestBudget) || 0)));
  // суточный потолок токенов (агент + генератор): 0 = без потолка
  if (a.dailyTokenCap !== undefined) cur.dailyTokenCap = Math.max(0, Math.min(100_000_000, Math.round(Number(a.dailyTokenCap) || 0)));
  if (a.userCooldownSec !== undefined) cur.userCooldownSec = Math.max(0, Math.min(3600, Math.round(Number(a.userCooldownSec) || 0)));
  if (a.viewerChannelTools !== undefined) cur.viewerChannelTools = Boolean(a.viewerChannelTools);
  // доп. инструкции стримера в системный промпт: строка ≤1000, переводы строк → пробел
  if (a.customPrompt !== undefined) cur.customPrompt = String(a.customPrompt ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  // MCP-вход для внешних клиентов: явный тумблер панели (не задан = как раньше, по токену)
  if (a.mcpEnabled !== undefined) cur.mcpEnabled = Boolean(a.mcpEnabled);
  // свои названия категорий: «Rust = раст, растик» по строке (≤60 строк, ≤4000 символов)
  if (a.categoryAliases !== undefined) {
    cur.categoryAliases = String(a.categoryAliases ?? '').replace(/\r/g, '').split('\n')
      .map((l) => l.trim()).filter(Boolean).slice(0, 60).join('\n').slice(0, 4000);
  }
}

/** 🧬 Генератор модулей (settings.agent.moduleWriter): свой провайдер НЕ обязателен —
 *  пустые provider/model/apiKey/baseUrl означают фолбэк на основной агент. Пустой
 *  провайдер из панели («как у агента») принимается явно — это валидное состояние,
 *  а не мусор. baseUrl нужен только «Своему серверу» (custom, №9).
 *  Счётчиков генератора своих нет: usage копится в общих tokensTotal/tokensStream. */
export function mergeModuleWriter(cur, a, warnings = []) {
  if (a.enabled !== undefined) cur.enabled = Boolean(a.enabled);
  if (a.provider !== undefined) {
    const p = String(a.provider ?? '').trim();
    if (p === '') cur.provider = ''; // осознанный «как у агента»
    else if (['openai', 'deepseek', 'qwen', 'grok', 'gemini', 'custom'].includes(p)) cur.provider = p;
    else warnings.push(`Провайдер генератора модулей «${p}» не принят — оставлен прежний (${cur.provider || 'как у агента'})`);
  }
  if (a.apiKey !== undefined) cur.apiKey = String(a.apiKey ?? '').trim().slice(0, 300);
  if (a.model !== undefined) cur.model = String(a.model ?? '').trim().slice(0, 100);
  // №9: адрес своего сервера — без него провайдер custom был мёртв (база пресета пуста).
  // Пусто = база пресета/агента; явный адрес — только осознанно вписанный.
  if (a.baseUrl !== undefined) cur.baseUrl = String(a.baseUrl ?? '').trim().slice(0, 300);
  if (a.triggerWord !== undefined) {
    const w = String(a.triggerWord ?? '').toLowerCase().slice(0, 200);
    if (w.trim()) cur.triggerWord = w; // пустой список = генератор не сработает — честно сохраняем решение юзера
    else warnings.push('Триггер-слово генератора пустое — оставлено прежнее');
  }
  if (a.users !== undefined && a.users !== null && typeof a.users === 'object') {
    const u = a.users;
    cur.users ??= { streamer: true, mods: false, vips: false, subs: false, followers: false, all: false, list: [] };
    if (u.streamer !== undefined) cur.users.streamer = Boolean(u.streamer);
    if (u.mods !== undefined) cur.users.mods = Boolean(u.mods);
    if (u.vips !== undefined) cur.users.vips = Boolean(u.vips);
    if (u.subs !== undefined) cur.users.subs = Boolean(u.subs);
    if (u.followers !== undefined) cur.users.followers = Boolean(u.followers);
    if (u.all !== undefined) cur.users.all = Boolean(u.all);
    if (Array.isArray(u.list)) {
      cur.users.list = [...new Set(u.list
        .map((x) => String(x ?? '').trim().toLowerCase().replace(/^@/, '').slice(0, 40))
        .filter(Boolean))]
        .slice(0, 50);
    }
  }
  if (a.maxTokens !== undefined) cur.maxTokens = Math.max(256, Math.min(8192, Math.round(Number(a.maxTokens) || 4096)));
  if (a.maxModuleKb !== undefined) cur.maxModuleKb = Math.max(8, Math.min(256, Math.round(Number(a.maxModuleKb) || 32)));
}

/** 💬 БИБЛИОТЕКА ИМЁНОВАННЫХ ТЕМ чат-виджета (settings.chatWidget.themes):
 *  { «имя»: {тема 27 полей}, … } — активная тема живёт рядом как и прежде (cur.theme).
 *  Контракт соседей: тонкий патч без поля themes библиотеку не трогает; патч с themes —
 *  полная замена (панель присылает библиотеку целиком: текущая + правки). Каждая тема
 *  через normalizeTheme; дубликат имени — перезапись (последняя в патче выигрывает);
 *  мусор (пустое/длинное имя, тема не-объектом) отбрасывается с warnings — не молча.
 *  Кап 20: переполнение — остаются первые 20 по порядку патча, остальное в warnings. */
export const CHAT_THEMES_CAP = 20;

export function mergeChatWidgetThemes(cur, a, warnings = []) {
  if (a.themes === undefined) return;
  if (!a.themes || typeof a.themes !== 'object' || Array.isArray(a.themes)) {
    warnings.push('Библиотека тем чат-виджета не принята: ожидался объект {имя: тема} — оставлена прежняя');
    return;
  }
  const out = {};
  let dropped = 0;
  for (const [rawName, rawTheme] of Object.entries(a.themes)) {
    const name = String(rawName ?? '').trim();
    if (!name || name.length > 40 || !rawTheme || typeof rawTheme !== 'object' || Array.isArray(rawTheme)) {
      dropped += 1;
      continue;
    }
    out[name] = normalizeTheme(rawTheme); // санитизация каждого поля — как у активной темы
  }
  const overflow = Object.keys(out).slice(CHAT_THEMES_CAP);
  for (const n of overflow) delete out[n];
  cur.themes = out;
  if (dropped) warnings.push(`Библиотека тем чат-виджета: отброшено мусорных записей — ${dropped}`);
  if (overflow.length) warnings.push(`Библиотека тем чат-виджета: кап ${CHAT_THEMES_CAP} — не вошли темы: ${overflow.join(', ')}`);
}

/**
 * ⌨ команды: общий префикс (settings.commands.defaultPrefix).
 * 0–5 символов без пробелов; '' = без префикса. Мусор не применяется (прежнее значение
 * остаётся, причина — в warnings). Смена префикса, при которой две кастомные команды
 * без своего префикса получили бы одинаковый триггер, тоже отклоняется.
 * ctx.custom — текущий список кастомных команд.
 */
export function mergeCommandsSettings(cur, a, ctx = {}, warnings = []) {
  if (!a || typeof a !== 'object') return cur;
  if (a.defaultPrefix !== undefined) {
    const p = a.defaultPrefix === null ? '!' : a.defaultPrefix;
    const err = prefixError(p);
    if (err) {
      warnings.push(`Префикс команд «${String(p).slice(0, 20)}» не принят: ${err}. Оставлен прежний (${defaultCmdPrefix({ commands: cur }) || 'без префикса'})`);
    } else {
      const clash = triggerConflicts(ctx.custom ?? [], p);
      if (clash.length) {
        const list = clash.map((c) => `«${c.trigger}»: ${c.names.join(', ')}`).join('; ');
        warnings.push(`Префикс команд «${p}» не принят: совпадут триггеры кастомных команд (${list}) — сначала поменяй им префикс или имя`);
      } else cur.defaultPrefix = p;
    }
  }
  return cur;
}
