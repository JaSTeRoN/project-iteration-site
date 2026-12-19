# Конструктор тембров (v2.6) — модуль `timbre-builder`

Отдельный модуль «Песочницы»: модальное окно, в котором старшеклассник собирает
свой тембр из одной из 15 готовых основ и шести ползунков, слушает 8-тактовое
демо и сохраняет результат в браузере. Интеграция в приложение (optgroup «Свои
тембры», `setCustomTimbre`, сборка/сброс, аудит/экспорт) — в `studio/app.js`
(studio-ui-dev); модуль ничего в приложении не меняет.

## Файлы

| Файл | Назначение |
|---|---|
| `assets/js/studio/timbre-builder.js` | весь модуль: API, хранилище, диалог, превью, embed-позиционирование |
| `assets/css/timbre-builder.css` | стили `.tmb-*`; подключается модулем автоматически (`new URL("../../css/timbre-builder.css", import.meta.url)`) |
| `docs/TIMBRE_BUILDER.md` | этот документ |
| `temp/timbre-builder/*` | unit- и e2e-тесты + скриншоты (не входят в рантайм) |

`<link>` в HTML добавлять не обязательно; если он уже есть — модуль второй не создаст.

## Публичный API

```js
import {
  CUSTOM_TIMBRES_KEY,      // "iteration8:daw-studio:v2:timbres"
  loadCustomTimbres,       // () => Timbre[]
  saveCustomTimbres,       // (list) => Timbre[]  (полная замена; может бросить при ошибке localStorage)
  openTimbreBuilder,       // ({initial, baseStyle, customTimbres}) => Promise<Result>
  closeTimbreBuilder,      // () => void
  isTimbreBuilderOpen,     // () => boolean (доп.)
  normalizeCustomTimbre,   // (value) => Timbre | null (доп.)
  normalizeTimbrePatch,    // (raw) => {brightness,space,bass,punch,shimmer,drive} (доп.)
  TIMBRE_PARAMS,           // 6 параметров: key, title, low, high, lowWord, highWord, color, description, ariaLabel
  TIMBRE_PATCH_KEYS,       // ["brightness","space","bass","punch","shimmer","drive"]
  TIMBRE_NAME_MAX,         // 40
  DEMO_BARS, DEMO_SEED,    // 8, 4821
} from "./timbre-builder.js"
```

### Формат пресета

```ts
type Timbre = {
  id: string,            // "custom-<base36 time>-<rand>"; при редактировании сохраняется
  name: string,          // trim, 1..40 символов
  baseStyle: string,     // id из STYLES (15 встроенных: night … orchestra)
  patch: {               // каждое 0..1; 0.5 = нейтрально (звук как у основы)
    brightness: number, space: number, bass: number,
    punch: number, shimmer: number, drive: number
  }
}
```

`normalizeCustomTimbre(value)`: не объект / неизвестный `baseStyle` / пустое имя → `null`;
`name` — trim + обрезка до 40; `patch` — clamp 0..1, отсутствующее/битое → 0.5;
`id` — строка (trim, ≤96) или генерируется; лишние поля отбрасываются.

### Хранилище

`localStorage["iteration8:daw-studio:v2:timbres"]` — JSON-**массив** пресетов
(как отдаёт `saveCustomTimbres`). `loadCustomTimbres()` понимает и легаси-форму
`{version:1, timbres:[...]}`; битый JSON/не-массив → `[]`; невалидные элементы
отбрасываются; дубли `id` разводятся. Возвращаются копии (мутация результата не
меняет хранилище). В Node без `localStorage` (unit-тесты) есть memory-fallback;
если `localStorage` есть, но `setItem` бросает — `saveCustomTimbres` пробрасывает
ошибку, а UI показывает алерт внутри окна и не закрывается.

### `openTimbreBuilder(options)`

```js
const result = await openTimbreBuilder({
  initial: currentCustom,      // текущий свой тембр проекта (или null) → режим редактирования
  baseStyle: project.style,    // основа по умолчанию для нового тембра (если initial нет/невалиден)
  customTimbres: loadCustomTimbres(), // стартовый список; если не передан — читается из localStorage
})
```

`Result`:

| Ситуация | Результат |
|---|---|
| «Сохранить тембр» (новый или правка) | `{ action: "saved", timbre }` — `timbre` уже записан в storage |
| «Удалить» + подтверждение | `{ action: "deleted", id }` — тембр уже удалён из storage; окно закрыто |
| «Отмена» / × / Esc / клик по подложке / `closeTimbreBuilder()` | `{ action: "closed" }` — storage не меняется |

- Повторный вызов, пока окно открыто, возвращает **тот же promise** и фокусирует диалог; второго окна не появляется.
- Удаление **любого** сохранённого тембра из списка (после `window.confirm`) закрывает
  окно и резолвит `{action:"deleted", id}`. Поэтому после любого результата, кроме
  `closed`, интеграции стоит перечитать `loadCustomTimbres()`; если `deleted.id`
  совпал с текущим `customTimbre` проекта — `clearCustomTimbre`/выбрать base.
- `initial` может быть валидным пресетом, которого ещё нет в списке (например, в
  storage его нет): форма откроется на редактирование с его `id`, «Удалить» будет
  скрыта, а сохранение добавит пресет в список с тем же `id`.
- Если `initial` невалиден/`null` — новый тембр: имя пустое, основа `baseStyle`,
  все ползунки 50%.
- `closeTimbreBuilder()` — программное закрытие (для тестов), резолвит `closed`.

### Ползунки (`TIMBRE_PARAMS`)

| key | Название | Полюса (0% ↔ 100%) | Цвет |
|---|---|---|---|
| `brightness` | Яркость | Тускло ↔ Звонко | `#ffd166` |
| `space` | Пространство | Сухо ↔ Просторно | `#8fc7ff` |
| `bass` | Глубина баса | Тонко ↔ Мощно | `#b9a4ff` |
| `punch` | Ударность | Мягко ↔ Хлёстко | `#ff9e8a` |
| `shimmer` | Мерцание | Сдержанно ↔ Волшебно | `#f2b8ff` |
| `drive` | Драйв | Чисто ↔ Насыщенно | `#ffb066` |

Ползунок — `<input type="range" min="0" max="100" step="1">`; значение в `patch` =
`value / 100` (при сохранении округляется до сотых). `<output>` показывает `N%`,
`aria-valuetext` — `"N%, как основа"` / `"N%, ближе к «…»"` / `"N%, «…»"`.
Кнопка «Вернуть все ползунки на 50%» сбрасывает только черновик; итог под ползунками
(`timbre-summary`) — «Как основа» или «Изменено: …».

## Превью (8 тактов, свой ленивый `DawEngine`)

- Движок импортируется динамически при первом нажатии «Послушать пример»
  (`await import("../daw/audio.js")`) и создаётся один раз на сессию; при
  закрытии/сохранении — `stop()` + `dispose()`.
- Демо: `createStudioProject({style: baseStyle, seed: 4821})` →
  `buildBaseProject(project, {style: baseStyle, seed: 4821, bars: 8})` →
  `setCustomTimbre(project, {id:"timbre-demo", name:"Пример", baseStyle, patch})` →
  `compileStudioScore(project)` → `engine.play(score, project.mix)`; `setLoop(true)`.
  Итого 32 доли (8 тактов), те же события/темп/тональность, что у основы.
- В score гарантированно есть `customTimbre` (модель v2.6 + страховка модуля),
  поэтому audio-dev накладывает patch в живом движке (0.5 = звук ровно основы).
- v2.9: основы могут содержать до 9 дорожек (`drums`, `bass`, `chords`, `arp`,
  `melody`, `texture`, `perc`, `keys`, `fx`); превью автоматически играет их все
  (демо `night` — 8 дорожек, 287 событий; 9-дорожечные основы `festival`, `ice`,
  `arcade`, `western`, `cyber` — 251–370 событий за 8 тактов). Движок применяет patch и
  к новым дорожкам (`punch` → drums + perc, `shimmer` → arp/melody/texture + keys,
  `bass` → только bass, `space` → все посылы, `brightness`/`drive` → мастер-шина);
  API конструктора не менялся — по-прежнему достаточно передать `score` с
  `customTimbre`.
- При изменении любого ползунка или основы, **если превью играет**, запускается
  debounce 200 мс → партитура пересобирается, движок останавливается и играет
  заново с 0-й доли с новым patch/основой. Если превью не играет — изменение
  просто сохраняется в черновике и прозвучит при следующем запуске.
- Повторное нажатие «Остановить» (или Esc/×/подложка/«Отмена»/сохранение)
  останавливает звук; при закрытии движок уничтожается.
- `onEnded` (если цикл вдруг не сработал) переводит UI в «остановлено»; `onError`
  и ошибки `play()` показываются в `timbre-audition-error` (роль `alert`) внутри
  окна: «Прослушивание не запустилось: … Ползунки и сохранение работают и без него.»
  При отсутствии Web Audio кнопка не ломает окно — просто показывает ошибку.
- Индикация: кнопка `aria-pressed` + текст «Послушать пример»/«Остановить»,
  `data-playing`, `data-loading`; статус (`role="status"`): «8 тактов · по кругу» /
  «Готовим звук…» / «Играет · 8 тактов по кругу»; позиция (`aria-hidden`, не
  спамит скринридер): «Такт 03 · доля 2 / 8»; прогресс-бар; `data-position` на
  кнопке (доли, 2 знака). Демо изолировано от транспорта студии: `__studio.playing`
  не меняется.
- Важно: превью — не экспорт и не микшер студии; это демо основы с патчем.

## DOM-контракт (для e2e и интеграции)

Корень — `div.tmb-overlay[data-testid="timbre-overlay"]` (портал в `document.body`
того документа, где вызван модуль; в embed — внутри iframe). Внутри — 
`section.tmb-dialog[role="dialog"][aria-modal="true"][aria-labelledby="tmb-title"][aria-describedby="tmb-lead"]`.

| `data-testid` | Элемент |
|---|---|
| `timbre-builder` | сам диалог |
| `timbre-close` | × (aria-label «Закрыть конструктор тембров») |
| `timbre-new` | «Новый тембр» |
| `timbre-list` / `timbre-empty` | список / пустое состояние |
| `timbre-item` | кнопка пресета в списке (`data-timbre-id`, `aria-current="true"` у выбранного, класс `is-active`) |
| `timbre-name` | input названия (`maxlength=40`, `aria-describedby`, `aria-invalid` при ошибке) |
| `timbre-name-count` | счётчик `N / 40` |
| `timbre-name-error` | ошибка имени (`role="alert"`, скрыта без ошибки) |
| `timbre-base` | select основы (15 `<option>`, значения — id STYLES) |
| `timbre-base-meta` | «100 BPM · ля минор» |
| `timbre-range-<key>` | range (`brightness|space|bass|punch|shimmer|drive`) |
| `timbre-output-<key>` | `<output>` значения |
| `timbre-reset` | «Вернуть все ползунки на 50%» |
| `timbre-summary` | «Как основа» / «Изменено: …» |
| `timbre-audition` | «Послушать пример»/«Остановить» (`aria-pressed`, `data-playing`, `data-loading`, `data-position`, `data-bar`) |
| `timbre-audition-state` | статус превью (`role="status"`) |
| `timbre-audition-position` | «Такт 01 · доля 1 / 8» |
| `timbre-audition-error` | ошибка запуска звука (`role="alert"`) |
| `timbre-delete` | «Удалить» (видна, только когда редактируется сохранённый пресет) |
| `timbre-cancel` | «Отмена» |
| `timbre-save` | submit «Сохранить тембр» |
| `timbre-alert` | ошибка сохранения/удаления (`role="alert"`) |

Доп. атрибуты: у `.tmb-item` — `data-action="select"`, `data-id`; у кнопок
действий — `data-action` (`close|new|select|reset|audition|delete|cancel`).

### Отладочный хук (только пока окно открыто)

`window.__timbreBuilder`:

```js
window.__timbreBuilder.getState()
// { open, embed, geo, playing, loading, wantPlaying, looping, position, totalBeats, bars,
//   previewError, previewScore: {totalBeats, eventCount, style, customTimbre}|null,
//   editingId, baseStyle, name, patch, nameError, count, timbres, positionText,
//   stateText, auditionLabel, dialogRect, overlayRect, viewport }
window.__timbreBuilder.stopPreview()
window.__timbreBuilder.close()
```

При закрытии хук удаляется (или восстанавливается прежний). Это удобно для e2e:
`waitForFunction(() => __timbreBuilder.getState().playing)`.

## Embed: позиция окна в iframe хаба

Хаб (`daw.html`) держит студию в высоком iframe (высота = высота контента,
~1650px на 1440 и ~3900px на 390). Поэтому `position: fixed; inset: 0` внутри
iframe центрируется по всему высокому документу, а не по экрану родителя.

Модуль определяет embed (`window.parent !== window` + доступ к `window.frameElement`
и `parent.document`, same-origin) и при открытии:

1. Считает пересечение видимой области родителя с прямоугольником iframe:
   `frameTopDoc = frame.getBoundingClientRect().top + parent.scrollY`,
   `viewTop = parent.scrollY`, `viewBottom = parent.scrollY + parent.innerHeight`.
2. Резервирует место под **sticky/fixed шапки родителя сверху** (у хаба это
   `.site-header`, ~81px на 1440 и ~45px на 390): перебирает `header, nav,
   [role=banner|navigation], [class*=header|toolbar|tabs]` с `position: sticky|fixed`,
   прижатые к верху и пересекающие iframe; `topReserve = max(rect.bottom + 8)`.
3. Резервирует место под **нижний мини-бар хаба** (`#daw-hub-mini`, fixed, z-index 57
   в родителе): если виден, `miniReserve = max(0, parent.innerHeight - mini.top + 8)`.
4. Оверлею (он `position: fixed` внутри iframe) задаются inline
   `top/left/width/height` = видимая область iframe минус резервы; в CSS при этом
   `display:flex; align-items:center; justify-content:center` — диалог центрируется
   в этой области.
5. Геометрия пересчитывается: на `scroll` (capture) и `resize` родителя, `resize`/`scroll`
   iframe, `ResizeObserver` на `frameElement` и `documentElement`, плюс poll раз в
   250 мс (страховка на изменение высоты/появление мини-бара). Обновления
   rAF-троттлятся. Итог — окно остаётся на одном месте экрана при прокрутке
   родителя; при ресайзе — пересчитывается и остаётся в пределах вьюпорта.

В standalone (`parent === window`) оверлей — обычный `position: fixed; inset: 0`
с flex-центрированием; на ≤600px диалог занимает почти весь экран (`height:100%`,
`border-radius:16px`, прокрутка внутри `.tmb-body`).

Ограничения embed:
- `z-index: 1000` действует внутри документа iframe. Родительские fixed/sticky
  элементы (шапка, мини-бар, тосты) всё равно рисуются поверх iframe (другое
  stacking-окно), поэтому модуль **не перекрывает их, а резервирует место**.
  Тёмная подложка тоже ограничена видимой областью iframe (шапка хаба остаётся
  светлой) — это осознанно, родитель не редактируется.
- Если родитель cross-origin или `frameElement` недоступен — модуль тихо
  откатывается к обычному `fixed; inset:0` (лучшее, что можно сделать).
- При прокрутке родителя окно остаётся на месте; если видимая часть iframe
  сужается (у конца страницы), высота/позиция оверлея подстраиваются, но не
  меньше 200px (иначе окно «схлопывалось» бы).
- Резервы ограничены 35% высоты вьюпорта каждый; при очень низком окне (≤620px)
  шапка/подвал диалога компактнее, описание в шапке скрывается.

## Доступность и клавиатура

- `role="dialog"`, `aria-modal="true"`, `aria-labelledby`/`aria-describedby`;
  начальный фокус — на контейнере диалога; при открытии фон получает `inert`
  (у `body`-детей, кроме оверлея) и `overflow:hidden` (только standalone).
- Фокус-ловушка: `Tab`/`Shift+Tab` вручную циклятся по видимым элементам окна;
  `focusin` вне окна возвращает фокус внутрь; после закрытия фокус возвращается
  на элемент, который был активен при открытии (обычно кнопка «Конструктор тембров»),
  с `preventScroll` (в embed — внутри iframe).
- Esc (на элементе окна или где угодно, пока окно открыто) / × / клик по подложке
  (только если pointerdown и click оба пришлись на подложку) / «Отмена» закрывают
  без сохранения. Enter в полях формы отправляет форму (сохранение с валидацией).
- Пока окно открыто, глобальные хоткеи студии (Пробел/P/L/стрелки/Esc/?) не
  срабатывают: keydown-события из окна не всплывают выше оверлея; нативное
  поведение контролов (стрелки у range, ввод в поле, Space/Enter на кнопках)
  сохраняется. Хоткеи хаба (родителя) и так не получают события из iframe.
- Ошибка имени: `aria-invalid="true"`, `aria-describedby` дополняется id ошибки,
  фокус на поле; ошибки аудио/сохранения — `role="alert"` внутри окна.
- Контраст текста/кнопок проверен axe-core (WCAG 2 A/AA + 2.1 A/AA) на 1440,
  390 и 360 в standalone и в hub-iframe — 0 нарушений (в состояниях: пусто,
  ошибка имени, сохранённый пресет, playing).
- `prefers-reduced-motion: reduce` отключает анимацию появления и transition.

## Стиль

Тёмная палитра студии: фон `#11283f → #0b1c30`, акцент-золото `#ffd166`,
зелёный `#54d68d`, текст `#eef5fc`, приглушённый `#b9cde2`; шрифты —
`var(--daw-serif, Literata/Georgia)` для заголовка и `var(--daw-sans, Manrope/Segoe UI)`
для интерфейса (fallback'и работают и без `studio.css`). Ползунки — кастомный
трек с градиентной заливкой `--fill` до значения и цветным thumb (`--param-color`
на карточке), крупные подписи, цветные точки-маркеры. Вся вёрстка изолирована
классом `.tmb-*` и `box-sizing: border-box`; на страницу не влияет.

## Как тестировать

Сервер: `http://127.0.0.1:8765` (сайт из корня репозитория). Playwright-core и
axe-core лежат в `C:\Users\jaste\AppData\Local\Temp\daw-qa\node_modules`.

```powershell
cd C:\Users\jaste\project-iteration-site
# 1) Unit (Node, без браузера): normalize, storage, 6 параметров, 15 основ, контракт
node temp/timbre-builder/unit.test.mjs

# 2–5) Браузерные e2e (Chrome headless; нужен NODE_PATH к node_modules из daw-qa)
$env:NODE_PATH='C:\Users\jaste\AppData\Local\Temp\daw-qa\node_modules'
node temp/timbre-builder/e2e-standalone.cjs   # 15 шагов: UI/валидация/слайдеры/превью/CRUD/reload/фокус/Esc/подложка/ошибки/axe 1440
node temp/timbre-builder/e2e-mobile.cjs       # 10 шагов: 390 и 360 standalone (геометрия, скролл, CRUD, axe)
node temp/timbre-builder/e2e-hub.cjs          # 14 шагов: hub iframe 1440/390/360 (позиция, scroll/resize, мини-бар, интеграция, axe)
node temp/timbre-builder/e2e-layouts.cjs      # 6 шагов: 1920/1440x900/1280/768 + интеграция через кнопку в standalone
node temp/timbre-builder/loop-check.cjs       # ~15 c: реальное зацикливание 8 тактов (arcade 138 BPM): 29.9 → 0.2, playing=true
node temp/timbre-builder/smoke.cjs            # быстрый визуальный smoke + smoke-1440.png
```

Скриншоты после прогонов — в `temp/timbre-builder/`: `standalone-1440-*.png`,
`mobile-390-*.png`, `mobile-360-*.png`, `hub-1440-*.png`, `hub-390-*.png`,
`hub-360-*.png`, `layout-*.png`.

Что именно покрыто e2e (кратко):
- открытие: role/aria/фокус/15 основ/6 ползунков/50%/z-index/центр; пустой список;
- валидация имени (пусто/пробелы → ошибка + фокус; ввод снимает; >40 невозможно/ошибка);
- ползунки: клик мышью по треку, клавиатура (стрелки/Home/End), output/aria-valuetext/`--fill`,
  summary, сброс на 50%;
- превью: `DawEngine.play`, `playing=true`, позиция растёт, 32 доли/8 тактов, patch в
  `previewScore.customTimbre`, смена ползунка/основы → перезапуск с новым patch/base,
  «Остановить», Esc/сохранение → `stop`+`dispose`;
- сохранение: trim имени, patch 0..1, новый id, запись в localStorage; сохранение во
  время превью останавливает звук; ошибка `setItem` → алерт внутри, окно открыто;
- reload → список/пресет читаются; повторное открытие с `initial` → редактирование
  по id (список не растёт); «Новый тембр»/выбор из списка; удаление confirm
  «Отмена»/«ОК» → `{action:"deleted", id}`; пустое состояние;
- закрытие: Esc, ×, подложка (клик в родителе в hub), «Отмена», `closeTimbreBuilder`,
  повторный `open` → тот же promise; возврат фокуса; focus trap; inert; хоткеи
  студии не срабатывают; ошибки в консоли отсутствуют;
- embed: окно в видимой области родителя под sticky-шапкой и над мини-баром,
  центр видимой области, прокрутка родителя +220/+520/к низу (окно на месте),
  ресайз 1280×820, мини-бар, axe внутри iframe;
- интеграция: опция `custom:<id>` в `<optgroup label="Свои тембры">` выбрана,
  `project.customTimbre`/`style=baseStyle`/`score.customTimbre`, reload, правка имени
  обновляет select/score, удаление текущего → `clearCustomTimbre`/base-стиль/тост.

## Ограничения и заметки

- **Одно окно** на документ (синглтон): повторный open возвращает тот же promise.
- **Нативный `window.confirm`** для удаления (как в остальном приложении):
  e2e должен обрабатывать `page.on("dialog", …)`; в headless без обработчика
  Playwright сам отклоняет confirm → окно остаётся открытым.
- Удаление любого сохранённого пресета закрывает окно (`deleted`), а не только
  текущего; интеграция перечитывает список в любом случае.
- Имена могут повторяться (id разные); дубликаты id разводятся при загрузке.
- `customTimbres`, переданный в `openTimbreBuilder`, — авторитетный стартовый
  список: он записывается в storage при сохранении/удалении (полная замена).
  Если не передан — читается `loadCustomTimbres()`.
- Нет синхронизации между вкладками (storage event не слушается); список
  перечитывается при следующем открытии.
- `initial` не добавляется в список до сохранения; сохранение добавляет его с
  исходным id.
- Превью использует seed 4821, 8 тактов и микс основы; это не весь проект
  пользователя и не экспорт. Патч реально применяется движком (audio-dev), но
  субъективное «слышно» проверяется на слух; e2e подтверждает, что score несёт
  `customTimbre` с нужным patch/base и что движок играет (позиция растёт).
- В embed шапка хаба и мини-бар остаются поверх/вне подложки (см. «Embed»);
  тёмная подложка покрывает только видимую область iframe. z-index модуля 1000.
- Мобильный iframe хаба: вертикальный скролл содержимого диалога — внутри
  `.tmb-body`; прокрутка страницы-родителя при этом не блокируется (это
  родительский документ) — окно следует за видимой областью.
- На ≤600px standalone диалог `height:100%` (почти весь экран); в hub-iframe —
  между шапкой и мини-баром (высота ~686px на 390×844).
- Проверено в Chrome (Playwright, headless, `--mute-audio`); Firefox/Safari не
  прогонялись (CSS содержит `-moz-` и `-webkit-` варианты для range/select).
