export const PRACTICE_CARDS = [
  {
    id: "tic-tac-toe",
    number: 1,
    title: "Крестики-нолики",
    loop: "ходи сам — блокируй чужой ход — старайся собрать линию",
    feeling: "предсказуемость, легкий азарт",
    restrictions: [
      { key: "а", text: "Собравший линию проигрывает, а не выигрывает" },
      { key: "б", text: "Поле 4×4, нужно собрать линию из 4" },
      { key: "в", text: "Раз за игру можно походить два раза подряд" },
    ],
    observe: "Становится ли игра интереснее, если в ней меньше предсказуемости?",
  },
  {
    id: "minesweeper",
    number: 2,
    title: "Сапер",
    loop: "открывай клетку — читай число — делай вывод — ищи мины и ставь флажок",
    feeling: "дедукция, риск",
    restrictions: [
      { key: "а", text: "Числа видны только после открытия соседней клетки" },
      { key: "б", text: "Одна ошибка не убивает, но сокращает время на прохождение уровня" },
      { key: "в", text: "Мины могут перемещаться между неоткрытыми клетками" },
    ],
    observe: "Нехватка информации порождает интерес? страх? риск? где баланс?",
  },
  {
    id: "tetris",
    number: 3,
    title: "Тетрис",
    loop: "фигура падает — ищи ей место — ставь ее — убирай линию за линией",
    feeling: "контроль, нарастающее давление",
    restrictions: [
      { key: "а", text: "Убрать предпросмотр следующей фигуры" },
      { key: "б", text: "Фигуры только двух видов" },
      { key: "в", text: "Скорость растет после каждой собранной линии" },
    ],
    observe: "Что напрягает сильнее — отсутствие информации или рост скорости?",
  },
  {
    id: "snake",
    number: 4,
    title: "Змейка",
    loop: "двигайся, ешь и расти — при этом не врезайся",
    feeling: "азарт, «еще разок»",
    restrictions: [
      { key: "а", text: "Еда исчезает через 3 секунды" },
      { key: "б", text: "Змейка не растет, но ускоряется" },
      { key: "в", text: "Две змейки на одном поле сразу" },
    ],
    observe: "Что сильнее меняет чувство — рост змейки, время или наличие соперника?",
  },
  {
    id: "guess-number",
    number: 5,
    title: "Угадай число",
    loop: "назови число — получи подсказку «больше/меньше» — сузь диапазон поиска",
    feeling: "поиск, расчет",
    restrictions: [
      { key: "а", text: "«Горячо / холодно» вместо «больше / меньше»." },
      { key: "б", text: "Только 5 попыток" },
      { key: "в", text: "Ведущий может один раз соврать" },
    ],
    observe: "Как обратная связь меняет стратегию и доверие?",
  },
  {
    id: "pong",
    number: 6,
    title: "Понг",
    loop: "отбивай мяч — заставь соперника пропустить этот мяч",
    feeling: "ритм, соревнование",
    restrictions: [
      { key: "а", text: "Мяч ускоряется после каждого удара" },
      { key: "б", text: "«Ракетка» игрока укорачивается после каждого успешного отбивания" },
      { key: "в", text: "Два мяча на поле сразу" },
    ],
    observe: "Можно ли изменением всего одного параметра поменять все ощущения от игры?",
  },
  {
    id: "platformer-demo",
    number: 7,
    title: "Платформер-демка",
    loop: "беги — прыгай — избегай ловушек и препятствий — дойди до цели",
    feeling: "контроль, точность",
    restrictions: [
      { key: "а", text: "Задержка прыжка 0,35 секунды" },
      { key: "б", text: "Прыжка вверх нет — только рывок вперед" },
      { key: "в", text: "«Coyote time» — падаем с платформы не моментально, а с задержкой" },
    ],
    observe: "Почему важно делать так, чтобы игрок чувствовал, что управление игры его «слушается»?",
  },
  {
    id: "runner-demo",
    number: 8,
    title: "Раннер-демка",
    subtitle: "или ваша демка с сайта",
    loop: "беги — реагируй — набирай очки",
    feeling: "скорость, реакция",
    restrictions: [
      { key: "а", text: "Препятствие появляется без телеграфа" },
      { key: "б", text: "Телеграф: тень и звук за 0,8 секунды до препятствия" },
      { key: "в", text: "Одна кнопка на все" },
    ],
    observe: "Где игрок винит игру, а где — себя?",
  },
]

export const GENRES = [
  { id: "platformer", number: 1, title: "Платформер", en: "PLATFORMER", text: "Прыгай по площадкам, обходи препятствия и доберись до цели." },
  { id: "puzzle", number: 2, title: "Головоломка", en: "PUZZLE", text: "Реши задачу, где нужно найти правило или догадаться." },
  { id: "runner", number: 3, title: "Раннер", en: "RUNNER", text: "Беги вперед и успевай уворачиваться от препятствий." },
  { id: "simulator", number: 4, title: "Симулятор", en: "SIMULATOR", text: "Управляй системой или героем в модели реальной жизни." },
  { id: "stealth", number: 5, title: "Скрытность", en: "STEALTH", text: "Прячься, обходи опасности и оставайся незамеченным." },
  { id: "rhythm", number: 6, title: "Ритм-игра", en: "RHYTHM", text: "Действуй точно в такт ритму или музыке." },
  { id: "tower-defense", number: 7, title: "Защита башни", en: "TOWER DEFENSE", text: "Расставляй защиту и отбивай волны противников." },
  { id: "narrative", number: 8, title: "Сюжетная игра", en: "NARRATIVE", text: "Твои решения меняют ход истории." },
]

export const LIMITATIONS = [
  { id: "one-button", number: 1, title: "Одна кнопка", text: "Любое действие игрока выполняется только одной кнопкой." },
  { id: "no-text", number: 2, title: "Нет текста", text: "Никаких слов и букв: только значки, картинки, звук и цвет." },
  { id: "split-screen", number: 3, title: "Экран разделен пополам", text: "Экран поделен на две половины, использовать нужно обе." },
  { id: "short-game", number: 4, title: "Короткая игра", text: "Партия длится не больше 30-60 секунд." },
  { id: "never-stop", number: 5, title: "Не останавливайся!", text: "Персонаж всегда движется, останавливаться нельзя — все нужно делать на ходу." },
  { id: "no-attack", number: 6, title: "Нельзя атаковать", text: "Никаких прямых атак и урона: побеждай иначе!" },
  { id: "hidden-info", number: 7, title: "Нехватка информации", text: "Игрок видит не все: часть сведений нужно открыть или угадать." },
  { id: "two-players", number: 8, title: "Два игрока на одном устройстве", text: "Один экран или компьютер, но играть могут сразу два человека — одновременно или пошагово." },
]

export const THEMES = [
  { id: "school", number: 1, title: "Школа", text: "Уроки, звонки, коридоры, рюкзаки и контрольные." },
  { id: "space", number: 2, title: "Космос", text: "Планеты, корабли, невесомость и далекие звезды." },
  { id: "cooking", number: 3, title: "Кулинария", text: "Кухня, продукты, рецепты и горячая плита." },
  { id: "zombie-garden", number: 4, title: "Зомби-огород", text: "Грядки, урожай и очень настойчивые зомби." },
  { id: "dungeon", number: 5, title: "Подземелье", text: "Темные коридоры, ловушки, сокровища и неожиданные повороты." },
  { id: "library", number: 6, title: "Библиотека", text: "Книги, стеллажи, тишина и правила читального зала." },
  { id: "stadium", number: 7, title: "Стадион", text: "Спортивные игры, множество видов спорта, болельщики, командная работа, медали." },
  { id: "post-apocalypse", number: 8, title: "Постапокалипсис", text: "Руины и ресурсы для выживания." },
]

export const CARD_DECKS = {
  practice: PRACTICE_CARDS,
  genre: GENRES,
  limitation: LIMITATIONS,
  theme: THEMES,
}

export const CARD_TYPES = ["practice", "genre", "limitation", "theme"]

export const TYPE_LABELS = {
  practice: "Практика",
  genre: "Жанр",
  limitation: "Ограничение",
  theme: "Тема",
}

export const CARDS_PER_DECK = 8

// Публичный лёгкий транспорт: состояния комнаты живут в retained-сообщениях MQTT.
export const ROOM_STATE_TTL_MS = 120_000
export const ROOM_HEARTBEAT_FAST_MS = 1_200
export const ROOM_HEARTBEAT_FAST_WINDOW_MS = 15_000
export const ROOM_HEARTBEAT_MS = 8_000
export const ROOM_JOIN_WAIT_MS = 1_600
export const ROOM_TOPIC_PREFIX = "i8/gd-cards/v1/"
// Один брокер на все комнаты: если клиенты подключатся к разным брокерам,
// комната «распадётся» на две независимые группы. Используем публичный EMQX.
export const MQTT_BROKERS = ["wss://broker.emqx.io:8084/mqtt"]

export function cardNumber(number) {
  return `${String(number).padStart(2, "0")} / 08`
}

export function hashString(value) {
  let hash = 2166136261
  const text = String(value)
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffle(items, random = Math.random) {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1))
    ;[copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]]
  }
  return copy
}

export function decksForRoom(roomCode) {
  const result = {}
  for (const type of CARD_TYPES) {
    const ids = CARD_DECKS[type].map((card) => card.id)
    const random = mulberry32(hashString(`${roomCode}:${type}`))
    result[type] = shuffle(ids, random)
  }
  return result
}

export function normalizeRoomCode(value) {
  if (typeof value !== "string") return ""
  const code = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9-]{1,31}$/.test(code) ? code : ""
}

export function dailyRoomCode(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `day-${year}${month}${day}`
}

export function roomFromSearch(search, date = new Date()) {
  const params = new URLSearchParams(search || "")
  const requested = normalizeRoomCode(params.get("room"))
  if (requested) return { code: requested, isDaily: false }
  return { code: dailyRoomCode(date), isDaily: true }
}

export function generateRoomCode(random = Math.random) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
  let code = ""
  for (let index = 0; index < 6; index += 1) {
    code += alphabet[Math.floor(random() * alphabet.length)]
  }
  return code
}

/**
 * Стартовая позиция карточки в перетасованной колоде для места участника.
 * Множители 3, 5 и 7 взаимно просты с 8, поэтому первые восемь мест
 * получают разные карточки в каждой колоде.
 */
export function baseCardIndex(type, seatIndex) {
  const seat = Math.max(0, Number(seatIndex) || 0)
  if (type === "practice") return seat % CARDS_PER_DECK
  if (type === "genre") return (seat * 3 + 1) % CARDS_PER_DECK
  if (type === "limitation") return (seat * 5 + 2) % CARDS_PER_DECK
  return (seat * 7 + 3) % CARDS_PER_DECK
}

/**
 * Начальные карточки для места: берём карточку с стартовой позиции,
 * а если она уже занята другим участником — следующую свободную.
 */
export function pickInitialCards(roomCode, seatIndex, usedByType = {}) {
  const decks = decksForRoom(roomCode)
  const cards = {}
  for (const type of CARD_TYPES) {
    const deck = decks[type]
    const used = usedByType[type] instanceof Set ? usedByType[type] : new Set(usedByType[type] || [])
    const start = baseCardIndex(type, seatIndex)
    let chosen = ""
    for (let offset = 0; offset < deck.length; offset += 1) {
      const candidate = deck[(start + offset) % deck.length]
      if (!used.has(candidate)) {
        chosen = candidate
        break
      }
    }
    cards[type] = chosen || deck[start % deck.length]
  }
  return cards
}

export function chooseReplacement({ roomCode, type, currentId, used = new Set(), allowUsed = false, random = Math.random }) {
  const deck = decksForRoom(roomCode)[type] || []
  const withoutCurrent = deck.filter((id) => id !== currentId)
  if (!withoutCurrent.length) return null
  const free = withoutCurrent.filter((id) => !used.has(id))
  const pool = free.length ? free : allowUsed ? withoutCurrent : []
  if (!pool.length) return null
  return pool[Math.floor(random() * pool.length)]
}

export function isValidCards(cards) {
  if (!cards || typeof cards !== "object") return false
  for (const type of CARD_TYPES) {
    const card = CARD_DECKS[type].find((item) => item.id === cards[type])
    if (!card) return false
  }
  return true
}

export function cardById(type, id) {
  return CARD_DECKS[type]?.find((card) => card.id === id) || null
}
