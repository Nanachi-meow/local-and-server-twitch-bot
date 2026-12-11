// Код в стиле StreamElements: те же события, что в их редакторе —
// onWidgetLoad (obj.detail.fieldData) и onEventReceived (obj.detail.listener / obj.detail.event).
// jQuery подключён, как у SE. Сюда можно вставлять JS готовых SE-виджетов.
let fieldData = {};

window.addEventListener('onWidgetLoad', function (obj) {
  fieldData = obj.detail.fieldData;
});

window.addEventListener('onEventReceived', function (obj) {
  const listener = obj.detail.listener;
  const event = obj.detail.event;

  if (listener === 'widget-button' && event.field === 'testMessage') {
    // кнопка-поле «Тестовое сообщение»: шлём себе сообщение, как в примерах SE
    window.dispatchEvent(new CustomEvent('onEventReceived', {
      detail: {
        listener: 'message',
        event: {
          data: {
            text: 'тестовое сообщение', displayName: 'Tester', nick: 'tester', userId: '0',
            msgId: 'test-' + Date.now(), badges: [], emotes: [], displayColor: '', isAction: false,
          },
          renderedText: 'тестовое сообщение',
        },
      },
    }));
    return;
  }
  if (listener === 'delete-message') return removeWhere('data-msgid', event.msgId);
  if (listener === 'delete-messages') return removeWhere('data-sender', event.userId);
  if (listener !== 'message') return;

  const data = event.data;
  if (fieldData.hideCommands === 'yes' && data.text.startsWith('!')) return;

  const badges = data.badges.map((b) => `<img alt="" src="${htmlEncode(b.url)}">`).join('');
  const color = data.displayColor || fieldData.accentColor;
  const row = $(`
    <div class="message-row${data.isAction ? ' action' : ''}" data-msgid="${htmlEncode(data.msgId)}" data-sender="${htmlEncode(data.userId)}">
      <span class="badges">${badges}</span>
      <span class="name" style="color:${htmlEncode(color)}">${htmlEncode(data.displayName)}</span>
      <span class="message">${event.renderedText}</span>
    </div>`);
  // renderedText уже безопасен: текст экранирован ботом, смайлы — <img class="emote">
  $('.main-container').append(row);

  const rows = $('.message-row');
  if (rows.length > fieldData.maxMessages) rows.first().remove();
});

function removeWhere(attr, value) {
  $(`.message-row[${attr}="${CSS.escape(String(value))}"]`).addClass('removing').delay(300).queue(function () { $(this).remove(); });
}

function htmlEncode(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
