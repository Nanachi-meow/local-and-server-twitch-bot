# Свой чат-виджет (HTML / CSS / JS)

Встроенный чат-виджет настраивается мышкой в конструкторе. Если хочется совсем своё — пишешь виджет кодом: вкладки **HTML / CSS / JS / Поля**, как в редакторе StreamElements, с живым превью. Код готовых виджетов StreamElements тоже работает — их события и `{{поля}}` бот понимает.

> Коротко: Оверлеи → 💬 Чат-виджет → «🧩 Свои виджеты чата» → включить → «＋ Создать» → «✏️ Редактор» → «🔗 OBS-ссылка».

## Быстрый старт

1. Панель → **Оверлеи → 💬 Чат-виджет** → внизу карточка **«🧩 Свои виджеты чата»**.
2. Поставь галку **«свои виджеты включены»** — без неё сообщения чата на страницы `/chatw/…` не идут (тесты из панели идут всегда).
3. Выбери шаблон и нажми **«＋ Создать»**:
   - **🫧 Пузыри** — на нашем API (`ChatWidget.on`), с полями «цвет, шрифт, размер…»;
   - **📜 Классика в стиле StreamElements** — тот же код, что пишут для SE (`onEventReceived`, jQuery);
   - **📄 Пустой** — для своего кода или чтобы вставить купленный SE-виджет.
4. Откроется **редактор**: слева код, справа превью 1920×1080 с demo-сообщениями, ниже — значения полей и файлы. **Ctrl+S** — сохранить.
5. **🔗 OBS-ссылка** → в OBS **Браузер-источник** 1920×1080, фон прозрачный сам.
6. Чтобы виджет был в общем оверлее `/overlay`, выбери его в «рамка «💬 чат» на общем оверлее показывает».

Фильтры встроенного виджета — **«прятать команды (!)»** и **игнор-лист** — действуют и на свои виджеты.

## Как устроено

- Виджет — папка `data/chat-widgets/<имя>/`: `html.html`, `style.css`, `script.js`, `fields.json` (поля), `data.json` (значения полей) и папка `assets/` (картинки, шрифты, звуки).
- Страница `http://localhost:<порт>/chatw/<имя>/` собирается на лету: стили — в `<head>`, HTML — в `<body>`, JS — последним. Перед твоим кодом подключаются **jQuery 3.7.1** (как у SE) и клиент бота `/chat-widget-api.js`.
- Файлы из «📦 Файлы» лежат по адресу `assets/имя` — так и пиши в коде: `<img src="assets/cat.png">`, `url(assets/font.woff2)`.
- Сохранила код или поменяла значение поля — открытые страницы виджета (OBS, превью) **перезагружаются сами**.
- `?demo=1` в адресе — поток тестовых сообщений и алертов без живого чата (так работает превью).

## Поля (как в StreamElements)

Вкладка «Поля» — JSON-объект: ключ → описание поля. Формат тот же, что у SE, поэтому `fields` купленного виджета вставляется как есть.

```json
{
  "fontSize": { "type": "slider", "label": "Размер", "value": 20, "min": 10, "max": 60, "step": 1, "group": "Вид" },
  "color": { "type": "colorpicker", "label": "Цвет", "value": "#ff7eb6" },
  "align": { "type": "dropdown", "label": "Прижать", "value": "left", "options": { "left": "влево", "right": "вправо" } },
  "test": { "type": "button", "label": "Тест", "value": "go" }
}
```

| type | что это |
|---|---|
| `text`, `textarea` | строка |
| `number`, `slider` | число, `min` / `max` / `step` |
| `checkbox` | да / нет |
| `colorpicker` | цвет: `#rrggbb` или `rgba(…)` |
| `dropdown` | выбор из `options` (`{"значение": "подпись"}`) |
| `googleFont` | шрифт Google Fonts по имени — бот сам подключит его на страницу |
| `image-input`, `video-input`, `sound-input` | адрес файла: `assets/…` или `https://…`; `"multiple": true` — список |
| `button` | кнопка в панели — виджету приходит событие (наше `button`, у SE `widget-button`) |
| `hidden` | не показывается в форме (например, `widgetName` — подпись виджета в списке) |

Неизвестный тип показывается как `text` (как у SE). `group` собирает поля в блоки.

**Подстановка.** `{{ключ}}` и `{ключ}` заменяются значением поля во **всех трёх** вкладках — как у SE. Подставляются только ключи, объявленные в полях; остальное в фигурных скобках не трогается.

> ⚠ Осторожно с JS: `${ключ}` в шаблонной строке содержит `{ключ}` и тоже будет заменён, если такой ключ есть в полях. Называй поля так, чтобы они не совпадали с переменными (`fontSize`, а не `size`), или бери значения из `ChatWidget.settings` / `fieldData`.

Значения полей — в форме справа в редакторе, сохраняются сразу.

## Наш API: `ChatWidget`

```js
const S = ChatWidget.settings;           // значения полей
ChatWidget.on('message', (m) => {
  const line = document.createElement('div');
  line.append(m.user + ': ');
  ChatWidget.renderParts(m.parts, line); // текст — текстом, смайлы — <img class="emote">
  document.body.appendChild(line);
});
ChatWidget.on('delete', (d) => { /* убрать сообщение d.id */ });
```

| событие | данные |
|---|---|
| `load` | `{settings, channel}` — после выполнения твоего кода |
| `message` | сообщение (ниже) |
| `delete` | `{id}` — модер удалил сообщение |
| `clear-user` | `{userId, login}` — бан / таймаут: убрать все сообщения юзера |
| `clear` | `{}` — чат очищен (`/clear`) |
| `follow` | `{user}` |
| `sub` | `{user, months, gifted, sender, tier}` (подарок: `user` — кому, `sender` — кто; `tier` — уровень 1, 2 или 3) |
| `raid` | `{user, viewers}` |
| `cheer` | `{user, amount, message}` — битсы |
| `tip` | `{user, amount, amountText, message}` — донат |
| `button` | `{field, value}` — нажата кнопка-поле в панели |
| `status` | `{connected, enabled}` — связь с ботом и включены ли свои виджеты |

Сообщение `m`:

| поле | что |
|---|---|
| `id` | id сообщения (для удаления) |
| `user`, `login`, `userId` | ник, логин, id автора |
| `color` | цвет ника из Twitch (`#rrggbb` или `''`) |
| `role` | `broadcaster` / `mod` / `vip` / `sub` / `all` |
| `sub` | подписчик |
| `badges` | `[{type, version, url, title}]` — значки (у сабов — по стажу канала) |
| `isAction` | `/me` |
| `text` | текст без обёртки `/me` |
| `parts` | `[{type:'text', text} \| {type:'emote', name, id?, url?, seven?}]` — смайлы Twitch, 7TV и BTTV (если включены в настройках чат-виджета; у них `bttv: true`) |
| `html` | готовый безопасный HTML: текст экранирован, смайлы — `<img class="emote">` |
| `emotes` | смайлы с позициями (как у SE) |
| `reply` | ответ на сообщение: `{id, user, login, userId, text}` или `null` |
| `bits` | битсы в сообщении |
| `highlighted` | «выделенное» за баллы |
| `test` | тестовое (из панели / demo) |

Ещё: `ChatWidget.escape(s)` — экранировать для HTML, `ChatWidget.emoteUrl(part, 1|2|4)`, `ChatWidget.demo`, `ChatWidget.editor` (открыт в превью редактора).

## Совместимость со StreamElements

Работает так же, как в SE:

- `window.addEventListener('onWidgetLoad', (obj) => …)` — `obj.detail.fieldData`, `channel` (`username`, `id`, `providerId`), `session.data`, `recents`, `currency` (₽);
- `window.addEventListener('onEventReceived', (obj) => …)` — `obj.detail.listener` и `obj.detail.event`:
  - `message` — `event.data` с `tags`, `nick`, `userId`, `displayName`, `displayColor`, `badges`, `text`, `isAction`, `emotes` (с `start`/`end`), `msgId`, и `event.renderedText` (HTML со смайлами);
  - `delete-message` (`event.msgId`), `delete-messages` (`event.userId`);
  - `follower-latest`, `subscriber-latest`, `raid-latest`, `cheer-latest`, `tip-latest`;
  - `widget-button` (`event.field`, `event.value`), `kvstore:update`;
- `onSessionUpdate` — счётчики сессии (фоллоу, сабы, битсы, донаты, последние события) с запуска бота;
- `{{поле}}` / `{поле}` в HTML / CSS / JS, `googleFont` подгружается сам;
- **jQuery 3.7.1** подключён;
- `SE_API`: `store.get/set`, `counters.get`, `sanitize`, `cheerFilter`, `setField`, `getOverlayStatus`, `resumeQueue`.

Отличия (честно):

- `channel.apiToken` всегда пустой — токенов бот виджету не даёт. Виджеты, которые сами ходят в API StreamElements с этим токеном, работать не будут.
- `SE_API.store` живёт в памяти страницы: после перезагрузки — пусто (у SE хранится на сервере).
- `SE_API.counters.get` → всегда `0`; `sanitize` ничего не фильтрует; очереди `widgetDuration` нет — события приходят сразу.
- `session.data` и счётчики — с момента запуска бота, а не за неделю/месяц/всё время как у SE.
- Только Twitch: YouTube / Kick-событий нет. `host-latest`, `bot:counter`, `event:skip`, `alertService:toggleSound` не приходят.
- Битсы и донаты приходят, только если бот их видит (донаты — через подключённый донат-сервис бота).

### Перенести купленный SE-виджет

1. В редакторе SE открой виджет → **Open editor** → там вкладки HTML, CSS, JS, FIELDS, DATA.
2. Здесь: «📄 Пустой» → «＋ Создать» → в редакторе вставь по вкладкам HTML → HTML, CSS → CSS, JS → JS, FIELDS → «Поля». **Ctrl+S**.
3. DATA (выставленные значения) переносить не обязательно — значения по умолчанию берутся из полей; поменяешь в форме справа.
4. Картинки, которые виджет берёт с `cdn.streamelements.com`, продолжат грузиться оттуда. Свои — загрузи в «📦 Файлы» и укажи `assets/имя`.
5. Если файлы виджета есть у тебя на диске (`.html` / `.css` / `.js` / `fields.json`) — проще **«⬆ Импорт»**: выбери их все сразу.

> Пользуйся купленными виджетами по лицензии автора — бот только запускает код, который ты сама вставила.

## Тест

В карточке — кнопки **🧪 Тест своих виджетов**: сообщение (обычный / саб / vip / мод / стример), фоллоу, подписка, продление, подарок, рейд, битсы, донат, «удалить последнее», «бан автора», «очистить чат». Идут на все открытые страницы `/chatw/…`.

## Безопасность

- Страница виджета живёт в **песочнице** (`Content-Security-Policy: sandbox allow-scripts`): для браузера это чужой сайт. Панель, настройки и токены бота ей недоступны, изменить что-то в боте она не может.
- Данные виджет получает только из ленты `/chatw/feed` — это то, что и так видно на стриме: сообщения чата и алерты.
- Текст чата в `m.html` / `renderedText` уже экранирован. Если собираешь HTML сама — экранируй (`ChatWidget.escape`) или бери `renderParts`.

## Лимиты

Вкладка кода — до 512 КБ, поля и значения — по 256 КБ, файл в «📦 Файлы» — до 10 МБ, всего файлов — до 50 МБ и 200 штук, виджетов — до 30.

## Промпт для ИИ

> Напиши чат-виджет для бота: три части — HTML, CSS, JS и JSON полей в формате StreamElements (`{ "ключ": { "type", "label", "value" } }`). Сообщения слушай через `ChatWidget.on('message', (m) => …)`: `m.user`, `m.color`, `m.badges` (`url`), `m.parts` — выводи через `ChatWidget.renderParts(m.parts, элемент)`. Удаления: `ChatWidget.on('delete', d => d.id)`, `ChatWidget.on('clear-user', d => d.userId)`, `ChatWidget.on('clear')`. Значения полей — `ChatWidget.settings`, в CSS — `{{ключ}}`. Сцена 1920×1080, фон прозрачный. Не используй innerHTML с текстом чата.
