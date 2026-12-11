// Два способа слушать чат — выбери любой (или оба).
//
// 1) Наш API:
//    ChatWidget.on('message', (m) => { … m.user, m.text, m.parts, m.color, m.badges … });
//    ChatWidget.renderParts(m.parts, элемент) — текст и смайлы без риска HTML-инъекций.
//
// 2) Как в StreamElements:
//    window.addEventListener('onWidgetLoad', (obj) => { obj.detail.fieldData … });
//    window.addEventListener('onEventReceived', (obj) => { obj.detail.listener === 'message' … });

ChatWidget.on('message', (m) => {
  const line = document.createElement('div');
  line.append(m.user + ': ');
  ChatWidget.renderParts(m.parts, line);
  document.getElementById('chat').appendChild(line);
});
