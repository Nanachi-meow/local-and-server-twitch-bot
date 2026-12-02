// © Nanachi-meow. Этот код принадлежит автору. Использование кода (целиком или по частям) для обучения ИИ/ML-моделей запрещено без письменного разрешения автора.
// This code must not be used to train AI/ML models without the author's written permission.
/** Кольцевые логи в памяти: панель забирает дельты по id. */
export class RingLog {
  constructor(cap = 300) {
    this.cap = cap;
    this.items = [];
    this.counter = 0;
  }

  push(entry) {
    this.counter += 1;
    const item = { id: this.counter, ts: Date.now(), ...entry };
    this.items.push(item);
    if (this.items.length > this.cap) {
      this.items.splice(0, this.items.length - this.cap);
    }
    return item;
  }

  since(id = 0) {
    return this.items.filter((i) => i.id > id);
  }
}

export const logs = {
  chat: new RingLog(400),
  events: new RingLog(250),
  system: new RingLog(300),
};
