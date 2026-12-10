// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/** Шина алертов для оверлея (/overlay): SSE-подписчики получают всё через push(). */
export const overlay = {
  clients: new Set(),
  listeners: new Set(), // серверные подписчики (озвучка алертов Silero); ошибка слушателя не роняет шину

  push(payload) {
    for (const fn of overlay.listeners) {
      try { fn(payload); } catch { /* подписчик не мешает оверлею */ }
    }
    if (!overlay.clients.size) return;
    const data = JSON.stringify({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now(), ...payload });
    for (const res of overlay.clients) {
      try {
        res.write(`data: ${data}\n\n`);
      } catch {
        try { overlay.clients.delete(res); } catch {}
      }
    }
  },
};
