// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/* ═══════════════════════════════════════════════════════════════════════════
 *  EditorEngine — обобщённый движок редактора раскладки.
 *  Архитектура 1:1 с редактора виджета музыки (плейер, вкладка «Музыка»):
 *    сцена 1920×1080 (k = width/1920), объекты {id,type,x,y,w,h,opacity,z},
 *    z-сортировка, одиночное/shift/рамка выделение, групповое перетаскивание
 *    (магнит считается по объекту, за который взялся; прилипание переносится
 *    всей группе), синий пунктир = ось сцены, оранжевый = центр/край соседа,
 *    ctrl+z/y история, ctrl+c/x/v буфер, слои, чипся объектов, панель свойств.
 *
 *  Виджет подключается КОНФИГОМ (см. templates/editor/README.md):
 *    EditorEngine.create({ stage, chips, props, objects, k, onChange,
 *      hotkeyGate, onDblclick, chipText, zone, pasteScheduler, propsHint,
 *      types: { <имя>: { label, render, props,
 *      bind, resize, handles, copyable } } })
 *
 *  Тип объекта:
 *    label       — подпись в чипсах
 *    render(o, div, api)  — наполнить div содержимым (заполняет только
 *                            внутренности; позицию/размер/прозрачность/грань
 *                            движок ставит сам, единообразно для всех)
 *    props(o) → html      — поля свойств (движок сам добавит группу-вариант)
 *    bind(o, api)          — повесить слушатели на поля из props
 *    resize(o, start, dx, dy) — как меняются w/h за уголок (по умолчанию +dx/+dy)
 *    handles: [{ selector, drag(o, api, ev) }] — свои хэндлы прямо в объекте
 *    copyable             — можно ли копировать/вырезать (default true)
 *  api для хуков: k, selected(), scenes(ev)->{sx,sy}, dx(ev), dy(ev),
 *    rerender(), refreshProps(), refreshChipText(), push(), pushThrottled(),
 *    changed(), hint(text) — бейдж-подсказка над объектом на время жеста
 *
 *  chipText(o) → html — своя подпись чипа (вместо движковой «label + имя
 *    картинки»); api.refreshChipText() обновляет её у выделенных чипов
 *    ТОЧЕЧНО — без пересборки Props, фокус поля жив (паттерн
 *    dtChipText/wodChipText из app.js).
 *
 *  zone: { ox, oy, w, h, label? } — опц.: сцена с внутренней виджет-зоной
 *    (таймер донатона / слово дня). Координаты объектов локальны зоне:
 *    рендер прибавляет ox/oy, клампы драга/ресайза и оси магнита — из зоны.
 *    Без zone поведение прежнее (1920×1080, клампы -500..2500, оси 960/540).
 * ═══════════════════════════════════════════════════════════════════════════ */
window.EditorEngine = (() => {
  const SNAP = 14; // зона магнита, px сцены

  /** Индексы объектов снизу вверх — тем же правилом, что рисуют сцена и оверлеи
   *  (сортировка по z, при равных z — порядок массива). */
  function layerOrder(objects) {
    return objects.map((o, i) => ({ z: o?.z ?? 0, i })).sort((a, b) => a.z - b.z || a.i - b.i).map((x) => x.i);
  }

  /**
   * Ресайз рамки за ручку (чистая, selftest гоняет фикстурами). s — рамка на
   * старте жеста {x,y,w,h}, dir — n/s/e/w (край: одна сторона) или ne/nw/se/sw
   * (угол: обе). Тянем левый/верхний край — x/y едут, противоположный край стоит
   * на месте (и при упоре в минимум тоже). keepRatio (shift на углу) — пропорция
   * старта, ведёт та ось, что ушла дальше.
   */
  function resizeBox(s, dir, dx, dy, { minW = 20, minH = 20, maxW = 2500, maxH = 2500, keepRatio = false } = {}) {
    const W = dir.includes('w') ? -dx : dir.includes('e') ? dx : 0;
    const H = dir.includes('n') ? -dy : dir.includes('s') ? dy : 0;
    let w = s.w + W;
    let h = s.h + H;
    if (keepRatio && dir.length === 2 && s.w > 0 && s.h > 0) {
      const r = s.w / s.h;
      if (Math.abs(W / s.w) >= Math.abs(H / s.h)) h = w / r; else w = h * r;
    }
    w = Math.round(Math.max(minW, Math.min(maxW, w)));
    h = Math.round(Math.max(minH, Math.min(maxH, h)));
    return {
      x: dir.includes('w') ? s.x + s.w - w : s.x,
      y: dir.includes('n') ? s.y + s.h - h : s.y,
      w, h,
    };
  }

  /**
   * Слои по-человечески: z = 1..n без дыр, в текущем порядке (layerOrder).
   * Мутирует объекты, возвращает true, если что-то поменялось. Движок зовёт
   * это на каждом рендере: дефолты вида 5..46, добавленное «zMax+1», вставка,
   * удаление — всё сразу сжимается в 1..n, порядок на сцене не меняется.
   */
  function compactZ(objects) {
    let moved = false;
    layerOrder(objects).forEach((i, j) => {
      if (objects[i].z !== j + 1) { objects[i].z = j + 1; moved = true; }
    });
    return moved;
  }

  function create(cfg) {
    const stage = cfg.stage;
    if (!stage) throw new Error('EditorEngine: нет stage');
    const types = cfg.types || {};
    // зона виджета: объект как раньше ИЛИ функция () => {ox,oy,w,h,label?} —
    // для сцен с меняющейся канвой (редактор общего оверлея: select разрешения);
    //null/false от функции = сцена без зоны (клампы/оси 1920×1080 как раньше)
    const zoneRaw = cfg.zone || null;
    const zone = () => (typeof zoneRaw === 'function' ? (zoneRaw() || null) : zoneRaw);
    // потолок слоя из конфига: по умолчанию 30 (все прежние сцены), раскладка
    // общего оверлея даёт zMax: 99 — дефолтные z-факты CSS там до 46 (da-widget)
    const zMax = cfg.zMax ?? 30;
    const el = (sel) => document.querySelector(sel);
    const chipsEl = cfg.chips;
    const propsEl = cfg.props;

    // ---------- состояние ----------
    let objects = cfg.objects; // живой массив (владелец — виджет)
    let sel = -1;
    const selSet = new Set();
    let clipboard = [];
    let hint = null; // { x, y, text } — плашка-подсказка на жест

    // ---------- история ----------
    const hist = [];
    const redoStack = [];
    let lastPush = 0;
    function push() {
      hist.push(JSON.stringify(objects));
      if (hist.length > 60) hist.shift();
      redoStack.length = 0;
      lastPush = Date.now();
    }
    function pushThrottled() { if (Date.now() - lastPush > 600) push(); }
    function undo() {
      if (!hist.length) return false;
      redoStack.push(JSON.stringify(objects));
      const next = JSON.parse(hist.pop());
      objects.length = 0;
      objects.push(...next);
      selSet.clear();
      sel = -1;
      changed(); render(); renderProps();
      return true;
    }
    function redo() {
      if (!redoStack.length) return false;
      hist.push(JSON.stringify(objects));
      const next = JSON.parse(redoStack.pop());
      objects.length = 0;
      objects.push(...next);
      selSet.clear();
      sel = -1;
      changed(); render(); renderProps();
      return true;
    }

    function changed() { cfg.onChange?.(); }

    // ---------- рендер сцены ----------
    const k = () => cfg.k();

    function typeOf(o) { return types[o?.type] || null; }

    function render() {
      compactZ(objects); // слои всегда 1..n — что бы ни добавили/вставили/удалили
      const kk = k();
      const zn = zone();
      stage.innerHTML = '';
      // зона виджета (сцены dt/wod): рисуем ориентир до объектов — координаты
      // объектов локальны зоне, прибавляем ox/oy
      if (zn) {
        const z = document.createElement('div');
        z.className = 'plp-widget-zone';
        z.style.left = `${zn.ox * kk}px`;
        z.style.top = `${zn.oy * kk}px`;
        z.style.width = `${zn.w * kk}px`;
        z.style.height = `${zn.h * kk}px`;
        if (zn.label) z.dataset.label = zn.label;
        stage.appendChild(z);
      }
      const sorted = objects.map((o, i) => ({ o, i })).sort((a, b) => (a.o.z ?? 0) - (b.o.z ?? 0));
      for (const { o, i } of sorted) {
        const t = typeOf(o);
        const div = document.createElement('div');
        div.className = `plp-obj plp-${o.type}${selSet.has(i) ? ' sel' : ''}`;
        div.dataset.i = i;
        div.style.left = `${(zn ? zn.ox + o.x : o.x) * kk}px`;
        div.style.top = `${(zn ? zn.oy + o.y : o.y) * kk}px`;
        div.style.width = `${Math.max(4, o.w) * kk}px`;
        div.style.height = `${Math.max(4, o.h) * kk}px`;
        div.style.opacity = String(Math.max(0, Math.min(1, (o.opacity ?? 100) / 100)));
        if (o.borderWidth) div.style.border = `${o.borderWidth * kk}px solid ${o.borderColor || '#8b5cf6'}`;
        try { t?.render?.(o, div, api); } catch { /* виджетский рендер не должен ронять движок */ }
        if (selSet.size === 1 && i === sel && (t?.resizable ?? true)) {
          // свой resize у типа (круг, 16:9, квадрат…) — один уголок, как было;
          // иначе 8 ручек: края тянут одну сторону, углы — обе (shift — с пропорцией)
          for (const dir of (t?.resize ? ['se'] : ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'])) {
            const h = document.createElement('div');
            h.className = `plp-resize ee-h ee-h-${dir}`;
            h.dataset.dir = dir;
            div.appendChild(h);
          }
        }
        stage.appendChild(div);
      }
      // подсказка над сценой (когда виджет её попросил)
      if (hint) {
        const hb = document.createElement('div');
        hb.className = 'wh-angle-badge';
        hb.textContent = hint.text;
        hb.style.left = `${hint.x * kk}px`;
        hb.style.top = `${hint.y * kk}px`;
        stage.appendChild(hb);
      }
    }

    function setHint(h) { hint = h; render(); }
    function clearHint() { if (hint) { hint = null; render(); } }

    // ---------- магнит ----------
    function targetsFor(excludeSet) {
      const zn = zone();
      const others = objects.filter((_, j) => !excludeSet.has(j));
      // ось «сцены»: центр зоны для виджет-зон (как у dt/wod), ось 1920×1080 — для сцен остальных редакторов
      const flatX = [{ pos: zn ? zn.w / 2 : 960, kind: 'scene' }];
      const flatY = [{ pos: zn ? zn.h / 2 : 540, kind: 'scene' }];
      for (const t of others) {
        flatX.push({ pos: t.x, kind: 'obj' }, { pos: t.x + t.w / 2, kind: 'obj' }, { pos: t.x + t.w, kind: 'obj' });
        flatY.push({ pos: t.y, kind: 'obj' }, { pos: t.y + t.h / 2, kind: 'obj' }, { pos: t.y + t.h, kind: 'obj' });
      }
      return { flatX, flatY };
    }
    function bestAnchor(anchors, targets) {
      let best = null;
      for (const a of anchors) for (const t of targets) {
        const d = t.pos - a;
        if (Math.abs(d) <= SNAP && (best === null || Math.abs(d) < Math.abs(best.shift))) best = { shift: d, target: t };
      }
      return best;
    }

    let guideV = null, guideH = null;
    function guides() {
      stage.querySelectorAll('.plp-guide').forEach((g) => g.remove());
      const kk = k();
      const zn = zone();
      if (guideV) {
        const g = document.createElement('div');
        g.className = `plp-guide plp-guide-v ${guideV.kind === 'scene' ? 'plp-g-scene' : 'plp-g-obj'}`;
        g.style.left = `${((zn ? zn.ox : 0) + guideV.pos) * kk}px`;
        stage.appendChild(g);
      }
      if (guideH) {
        const g = document.createElement('div');
        g.className = `plp-guide plp-guide-h ${guideH.kind === 'scene' ? 'plp-g-scene' : 'plp-g-obj'}`;
        g.style.top = `${((zn ? zn.oy : 0) + guideH.pos) * kk}px`;
        stage.appendChild(g);
      }
    }
    function clearGuides() { guideV = guideH = null; stage.querySelectorAll('.plp-guide').forEach((g) => g.remove()); }

    // ---------- драг/ресайз/рамка/хэндлы ----------
    let mode = null; // 'move' | 'resize' | 'band' | 'custom'
    let resizeDir = 'se'; // какая ручка: n/s/e/w — край, ne/nw/se/sw — угол
    let idx = -1;
    let grabX = 0, grabY = 0;
    let starts = null;
    let band = null;
    let bandShift = false;
    let moved = false;
    let handle = null;

    const dxOf = (e) => (e.clientX - grabX) / k();
    const dyOf = (e) => (e.clientY - grabY) / k();
    const scene = (e) => {
      const r = stage.getBoundingClientRect();
      return { sx: (e.clientX - r.left) / k(), sy: (e.clientY - r.top) / k() };
    };

    stage.addEventListener('pointerdown', (e) => {
      if (cfg.hotkeyGate && !cfg.hotkeyGate()) { /* всё равно разрешаем мышку — горячие клавиши гейтятся отдельно */ }
      const objEl = e.target.closest('.plp-obj');
      grabX = e.clientX; grabY = e.clientY;
      moved = false;
      stage.setPointerCapture?.(e.pointerId);

      if (!objEl) {
        mode = 'band';
        bandShift = e.shiftKey;
        band = { x: e.clientX, y: e.clientY, w: 0, h: 0 };
        clearGuides();
        e.preventDefault();
        return;
      }

      idx = Number(objEl.dataset.i);
      const o = objects[idx];
      const t = typeOf(o);
      sel = idx;
      if (e.shiftKey) {
        if (selSet.has(idx)) selSet.delete(idx);
        else selSet.add(idx);
      } else if (!selSet.has(idx)) {
        selSet.clear();
        selSet.add(idx);
      }
      if (!selSet.size) selSet.add(idx);

      // свои хэндлы типа (стрелки, ручки — всё, что виджет нарисовал в объекте)
      let hnd = null;
      for (const h of (t?.handles ?? [])) {
        if (e.target.closest(h.selector)) { hnd = h; break; }
      }
      const resizeHandle = e.target.closest('.plp-resize');

      push(); // снимок до жеста — для ctrl+z
      if (hnd) {
        mode = 'custom';
        handle = hnd;
        hnd.drag?.(o, api, e, 'start');
      } else if (resizeHandle && selSet.size === 1 && (t?.resizable ?? true)) {
        mode = 'resize';
        resizeDir = resizeHandle.dataset.dir || 'se';
      } else {
        mode = 'move';
      }
      starts = new Map();
      for (const i of selSet) starts.set(i, { ...objects[i] });
      render();
      renderProps();
      e.preventDefault();
    });

    stage.addEventListener('pointermove', (e) => {
      if (!mode) return;
      moved = true;

      if (mode === 'band') {
        const r = stage.getBoundingClientRect();
        const x0 = Math.min(grabX, e.clientX) - r.left;
        const y0 = Math.min(grabY, e.clientY) - r.top;
        const x1 = Math.max(grabX, e.clientX) - r.left;
        const y1 = Math.max(grabY, e.clientY) - r.top;
        band = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        stage.querySelectorAll('.plp-band').forEach((b) => b.remove());
        const b = document.createElement('div');
        b.className = 'plp-band';
        b.style.left = `${band.x}px`; b.style.top = `${band.y}px`;
        b.style.width = `${band.w}px`; b.style.height = `${band.h}px`;
        stage.appendChild(b);
        return;
      }

      if (mode === 'custom') {
        handle?.drag?.(objects[idx], api, e, 'move');
        return;
      }

      const dx = dxOf(e);
      const dy = dyOf(e);

      if (mode === 'move') {
        const anchor = starts.get(idx);
        if (!anchor) return;
        const rawX = anchor.x + dx;
        const rawY = anchor.y + dy;
        const { flatX, flatY } = targetsFor(selSet);
        const gx = bestAnchor([rawX, rawX + anchor.w / 2, rawX + anchor.w], flatX);
        const gy = bestAnchor([rawY, rawY + anchor.h / 2, rawY + anchor.h], flatY);
        guideV = gx ? gx.target : null;
        guideH = gy ? gy.target : null;
        const shiftX = (gx ? gx.shift : 0);
        const shiftY = (gy ? gy.shift : 0);
        // клампы драга: у виджет-зоны — не дальше зоны минус/плюс её отступ (как было у dt/wod),
        // у обычных сцен — прежние границы -500..2500
        const zn = zone();
        const mx0 = zn ? -zn.ox : -500, mx1 = zn ? zn.w + zn.ox : 2500;
        const my0 = zn ? -zn.oy : -500, my1 = zn ? zn.h + zn.oy : 2500;
        for (const [i, s] of starts) {
          const o = objects[i];
          o.x = Math.round(Math.max(mx0, Math.min(mx1, s.x + dx + shiftX)));
          o.y = Math.round(Math.max(my0, Math.min(my1, s.y + dy + shiftY)));
        }
      } else if (mode === 'resize') {
        const o = objects[idx];
        const s = starts.get(idx);
        const t = typeOf(o);
        if (t?.resize) t.resize(o, s, dx, dy);
        else {
          const zn = zone();
          // клампы ресайза по умолчанию: виджет-зона — чуть шире зоны, обычная сцена — 2500
          const mw = zn ? zn.w + 200 : 2500;
          const mh = zn ? zn.h + 200 : 2500;
          Object.assign(o, resizeBox(s, resizeDir, dx, dy, { minW: 20, minH: 20, maxW: mw, maxH: mh, keepRatio: e.shiftKey }));
        }
      }
      changed();
      render();
      renderProps();
      guides(); // после innerHTML-перерисовки
    });

    function stop() {
      if (mode === 'band') {
        stage.querySelectorAll('.plp-band').forEach((b) => b.remove());
        if (!moved && !bandShift) {
          selSet.clear();
          sel = -1;
        } else if (band && (band.w > 3 || band.h > 3)) {
          if (!bandShift) selSet.clear();
          const kk = k();
          const zn = zone();
          const OX = zn ? zn.ox : 0, OY = zn ? zn.oy : 0;
          for (const [i, o] of objects.entries()) {
            const r = { x: (OX + o.x) * kk, y: (OY + o.y) * kk, w: o.w * kk, h: o.h * kk };
            if (r.x < band.x + band.w && r.x + r.w > band.x && r.y < band.y + band.h && r.y + r.h > band.y) selSet.add(i);
          }
          if (selSet.size) sel = [...selSet].at(-1);
        }
        render();
        renderProps();
      }
      if (mode === 'custom' && handle) handle.drag?.(objects[idx], api, null, 'end');
      mode = null;
      starts = null;
      band = null;
      handle = null;
      clearGuides();
      clearHint();
    }
    stage.addEventListener('pointerup', stop);
    stage.addEventListener('pointercancel', stop);

    stage.addEventListener('dblclick', (e) => {
      const objEl = e.target.closest('.plp-obj');
      if (!objEl) return;
      const o = objects[Number(objEl.dataset.i)];
      cfg.onDblclick?.(o, e);
    });

    // поля свойств: снимок истории при первом касании
    propsEl?.addEventListener('pointerdown', pushThrottled);

    // ---------- чипсы ----------
    function chipLabel(o) {
      // своя подпись чипа (виджет сам экранирует свои вставки) — или движковый дефолт
      if (cfg.chipText) return cfg.chipText(o);
      const t = typeOf(o);
      return `${t?.label ?? o.type}${o.type === 'image' && o.image ? ` · ${o.image}` : ''}`;
    }
    // чипсы = список слоёв: слева — верхний (как список источников в OBS),
    // перетаскивание чипа меняет слой; слои всегда 1..n (compactZ), кнопок ▲▼ больше нет
    function renderChips() {
      if (!chipsEl) return;
      chipsEl.innerHTML = layerOrder(objects).reverse().map((i) =>
        `<span class="chip${selSet.has(i) ? ' sel' : ''}" data-i="${i}" draggable="true" title="перетащи, чтобы поменять слой: левее — выше">${chipLabel(objects[i])}</span>`
      ).join('') || '<span class="hint">объектов нет</span>';
    }
    let dragFrom = -1;
    function clearDropMarks() {
      for (const c of chipsEl.querySelectorAll('.ee-drop-before, .ee-drop-after')) c.classList.remove('ee-drop-before', 'ee-drop-after');
    }
    chipsEl?.addEventListener('dragstart', (e) => {
      const chip = e.target.closest?.('.chip[data-i]');
      if (!chip) return;
      dragFrom = Number(chip.dataset.i);
      chip.classList.add('ee-dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragFrom)); } catch {}
    });
    chipsEl?.addEventListener('dragover', (e) => {
      if (dragFrom < 0) return;
      const chip = e.target.closest?.('.chip[data-i]');
      e.preventDefault();
      clearDropMarks();
      if (!chip || Number(chip.dataset.i) === dragFrom) return;
      const r = chip.getBoundingClientRect();
      chip.classList.add(e.clientX < r.left + r.width / 2 ? 'ee-drop-before' : 'ee-drop-after');
    });
    chipsEl?.addEventListener('dragleave', (e) => { if (!chipsEl.contains(e.relatedTarget)) clearDropMarks(); });
    chipsEl?.addEventListener('dragend', () => {
      dragFrom = -1;
      clearDropMarks();
      for (const c of chipsEl.querySelectorAll('.ee-dragging')) c.classList.remove('ee-dragging');
    });
    chipsEl?.addEventListener('drop', (e) => {
      if (dragFrom < 0) return;
      e.preventDefault();
      const chip = e.target.closest?.('.chip[data-i]');
      const from = dragFrom;
      dragFrom = -1;
      clearDropMarks();
      if (!chip || Number(chip.dataset.i) === from) { renderChips(); return; }
      const r = chip.getBoundingClientRect();
      const before = e.clientX < r.left + r.width / 2;
      // порядок на экране: сверху вниз (слева направо); переставляем и раздаём z снизу вверх
      const shown = layerOrder(objects).reverse().filter((i) => i !== from);
      const at = shown.indexOf(Number(chip.dataset.i)) + (before ? 0 : 1);
      shown.splice(at, 0, from);
      push();
      shown.slice().reverse().forEach((i, j) => { objects[i].z = j + 1; }); // снизу вверх: 1..n
      changed(); render(); renderProps();
    });
    // точечное обновление подписи выделенных чипов — без пересборки Props (фокус жив;
    // паттерн dtChipText/wodChipText из app.js)
    function refreshChipText() {
      if (!chipsEl) return;
      for (const chip of chipsEl.querySelectorAll('.chip[data-i]')) {
        const i = Number(chip.dataset.i);
        if (selSet.has(i)) chip.innerHTML = chipLabel(objects[i]);
      }
    }
    chipsEl?.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip[data-i]');
      if (!chip) return;
      const i = Number(chip.dataset.i);
      if (e.shiftKey) {
        if (selSet.has(i)) selSet.delete(i);
        else selSet.add(i);
        sel = selSet.has(i) ? i : sel;
      } else {
        selSet.clear();
        selSet.add(i);
        sel = i;
      }
      render();
      renderProps();
    });

    // ---------- свойства ----------
    function renderProps() {
      renderChips();
      if (!propsEl) return;
      if (!selSet.size) {
        propsEl.innerHTML = '<p class="hint">Клик — выделить объект · shift+клик — несколько · потяни по пустому месту — рамка, как на рабочем столе.<br>Слои: кнопки объектов идут сверху вниз (левее — выше), <b>перетащи кнопку</b>, чтобы поменять слой.<br>Хоткеи: <b>ctrl+z</b> отменить · <b>ctrl+y</b> вернуть · <b>ctrl+c/x/v</b> копировать/вырезать/вставить.</p>' + (cfg.propsHint || '');
        return;
      }
      if (selSet.size > 1) {
        const o = objects[sel];
        propsEl.innerHTML = `
          <p class="hint keep">выделено: ${selSet.size} — тащатся вместе, магнит считается по тому, за который взялся</p>
          <label>прозрачность всем
            <div class="am-sound-row"><input type="range" class="ee-op" min="0" max="100" value="${o?.opacity ?? 100}" /><span class="hint ee-op-val">${o?.opacity ?? 100}%</span></div>
          </label>
          <div class="rp-row">
            ${[...selSet].every((i) => (types[objects[i].type]?.copyable ?? true)) ? '<button class="act ghost ee-del">🗑 удалить выбранное</button>' : '<span class="hint">некоторые объекты — одни на виджет, не удаляются</span>'}
          </div>`;
        propsEl.querySelector('.ee-op')?.addEventListener('input', (ev) => {
          const v = Number(ev.target.value);
          propsEl.querySelector('.ee-op-val').textContent = `${v}%`;
          for (const i of selSet) objects[i].opacity = v;
          render();
        });
        propsEl.querySelector('.ee-del')?.addEventListener('click', () => {
          push();
          for (let i = objects.length - 1; i >= 0; i--) if (selSet.has(i)) objects.splice(i, 1);
          selSet.clear();
          sel = -1;
          changed(); render(); renderProps();
        });
        return;
      }
      const o = objects[sel];
      if (!o) { propsEl.innerHTML = ''; return; }
      const t = typeOf(o);
      propsEl.innerHTML = (t?.props?.(o) ?? '') + `
        <div class="rp-row">
          <span class="hint">слой ${o.z ?? 1} из ${objects.length} — перетащи кнопку объекта, чтобы поменять</span>
          ${(t?.copyable ?? true) ? '<button class="act ghost ee-del" title="удалить">🗑 Удалить</button>' : '<span class="hint">один на виджет — не удаляется</span>'}
        </div>`;
      try { t?.bind?.(o, api); } catch { /* виджетский bind не должен ронять движок */ }
      propsEl.querySelector('.ee-del')?.addEventListener('click', () => {
        push();
        objects.splice(sel, 1);
        sel = Math.max(0, sel - 1);
        selSet.clear();
        if (objects[sel]) selSet.add(sel);
        changed(); render(); renderProps();
      });
    }

    // ---------- копирование ----------
    function copyableSel() { return [...selSet].filter((i) => types[objects[i].type]?.copyable ?? true); }
    function copy(cut = false) {
      const sel2 = copyableSel();
      if (!sel2.length) return false;
      clipboard = sel2.map((i) => JSON.parse(JSON.stringify(objects[i])));
      if (cut) {
        push();
        for (let i = objects.length - 1; i >= 0; i--) if (selSet.has(i)) objects.splice(i, 1);
        selSet.clear();
        sel = -1;
        changed(); render(); renderProps();
      }
      return true;
    }
    function paste() {
      if (!clipboard.length) return false;
      push();
      const pasted = [];
      for (const [n, o] of clipboard.entries()) {
        const c = { ...o, x: o.x + 30, y: o.y + 30 };
        c.id = `${c.type}-${Date.now()}-${n}`;
        c.z = objects.length + 1; // вставленное — поверх всего (compactZ сожмёт в 1..n)
        objects.push(c);
        pasted.push(objects.length - 1);
      }
      selSet.clear();
      pasted.forEach((i) => selSet.add(i));
      sel = pasted.at(-1);
      changed(); render(); renderProps();
      return true;
    }

    // ---------- хоткеи ----------
    document.addEventListener('keydown', (e) => {
      if (cfg.hotkeyGate && !cfg.hotkeyGate()) return;
      if (e.target.closest('input, textarea, select')) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      // сравниваем по e.code — физическая клавиша не зависит от раскладки
      // (на русской ctrl+z приходит с e.key='я' и старая проверка e.key==='z'
      // молча не срабатывала); e.key — запасной дубль, если code пуст
      const key = String(e.key || '').toLowerCase();
      const is = (c, k) => e.code === c || (!e.code && key === k);
      if (is('KeyZ', 'z') && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (is('KeyY', 'y') || (is('KeyZ', 'z') && e.shiftKey)) { e.preventDefault(); redo(); }
      else if (is('KeyC', 'c')) { e.preventDefault(); copy(); }
      else if (is('KeyX', 'x')) { e.preventDefault(); copy(true); }
      // внутренняя вставка — отложенная, если виджет ставит cfg.pasteScheduler:
      // он даёт шанс paste-событию с картинкой из системного буфера (скриншот)
      // взять ctrl+v на себя — один v = одно действие
      else if (is('KeyV', 'v')) { e.preventDefault(); if (cfg.pasteScheduler) cfg.pasteScheduler(paste); else paste(); }
    });

    // ---------- api ----------
    const api = {
      k,
      selected: () => objects[sel] ?? null,
      dxOf, dyOf, scene,
      rerender: () => { render(); renderProps(); },
      renderOnly: render,
      renderProps,
      refreshChipText,
      push, pushThrottled, changed,
      setHint, clearHint,
      select: (i) => { selSet.clear(); if (objects[i]) selSet.add(i); sel = i; render(); renderProps(); },
      getSelection: () => new Set(selSet),
      undo, redo,
      // буфер виджета — для внешних хоткей-роутеров (у движка свой на документе,
      // гейтится hotkeyGate; экспорт нужен, если виджет хочет звать их по имени)
      copy: (cut = false) => copy(cut),
      paste,
    };

    return api;
  }

  return { create, layerOrder, compactZ, resizeBox };
})();
