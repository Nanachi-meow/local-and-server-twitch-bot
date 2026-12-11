// ✏️ Наш API: ChatWidget.on('message' | 'delete' | 'clear-user' | 'clear' |
//    'follow' | 'sub' | 'raid' | 'cheer' | 'tip' | 'button', обработчик)
// Значения полей — ChatWidget.settings. Полное описание — «📖 Инструкция» в панели.
const S = ChatWidget.settings;
const chat = document.getElementById('chat');
if (S.align === 'right') chat.classList.add('right');

function add(el) {
  chat.appendChild(el);
  while (chat.children.length > S.maxMessages) chat.firstElementChild.remove();
  if (S.hideAfter > 0) setTimeout(() => remove(el), S.hideAfter * 1000);
}
function remove(el) {
  el.classList.add('out');
  setTimeout(() => el.remove(), 400);
}

ChatWidget.on('message', (m) => {
  const el = document.createElement('div');
  el.className = 'msg' + (m.isAction ? ' action' : '');
  el.dataset.id = m.id;
  el.dataset.user = m.userId;

  const name = document.createElement('span');
  name.className = 'name';
  if (S.showBadges) {
    for (const b of m.badges) {
      if (!b.url) continue;
      const img = document.createElement('img');
      img.className = 'badge';
      img.src = b.url;
      img.alt = b.type;
      name.appendChild(img);
    }
  }
  name.append(m.user);
  if (S.nickColors && m.color) name.style.color = m.color;

  const text = document.createElement('span');
  text.className = 'text';
  ChatWidget.renderParts(m.parts, text); // безопасно: текст — как текст, смайлы — картинками

  el.append(name, text);
  add(el);
});

// модер удалил сообщение / бан-таймаут / очистка чата
ChatWidget.on('delete', (d) => chat.querySelectorAll(`[data-id="${CSS.escape(d.id)}"]`).forEach(remove));
ChatWidget.on('clear-user', (d) => chat.querySelectorAll(`[data-user="${CSS.escape(d.userId)}"]`).forEach(remove));
ChatWidget.on('clear', () => [...chat.children].forEach(remove));

// алерты бота строкой в чате
function alertLine(text) {
  if (!S.showAlerts) return;
  const el = document.createElement('div');
  el.className = 'msg alert';
  el.textContent = text;
  add(el);
}
ChatWidget.on('follow', (e) => alertLine(`💜 ${e.user} — новый фолловер!`));
ChatWidget.on('sub', (e) => alertLine(e.gifted
  ? `🎁 ${e.sender} дарит подписку ${e.user}`
  : `⭐ ${e.user} — подписка${e.months > 1 ? ` (${e.months} мес.)` : ''}!`));
ChatWidget.on('raid', (e) => alertLine(`🚀 Рейд от ${e.user}: ${e.viewers} зрителей`));
ChatWidget.on('cheer', (e) => alertLine(`💎 ${e.user}: ${e.amount} битс`));
ChatWidget.on('tip', (e) => alertLine(`💸 ${e.user}: ${e.amountText || e.amount}`));
