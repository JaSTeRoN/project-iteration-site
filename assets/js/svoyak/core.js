export const QUESTION_TIME_MS = 60_000
export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 12
export const VALUES = [100, 200, 300, 400, 500]

export const CATEGORIES = [
  { id: "newyear", title: "Новогодняя тематика", short: "Новый год", icon: "🎄", tone: "newyear" },
  { id: "games", title: "Видеоигры", short: "Видеоигры", icon: "🎮", tone: "games" },
  { id: "algorithms", title: "Процедурные алгоритмы", short: "Алгоритмы", icon: "🧩", tone: "algorithms" },
  { id: "lectures", title: "Материал лекций", short: "Лекции", icon: "🎓", tone: "lectures" },
]

export const QUESTIONS = [
  // ── Новогодняя тематика ───────────────────────────────────────────────
  {
    id: "newyear-100",
    category: "newyear",
    value: 100,
    question: "Как зовут внучку Деда Мороза?",
    options: ["Снегурочка", "Снежная Королева", "Василиса Премудрая", "Ёлочка"],
    correct: 0,
    explanation: "Снегурочка — главная помощница Деда Мороза на новогоднем празднике.",
  },
  {
    id: "newyear-200",
    category: "newyear",
    value: 200,
    question: "Кто написал музыку к балету «Щелкунчик»?",
    options: ["Сергей Прокофьев", "Пётр Чайковский", "Михаил Глинка", "Сергей Рахманинов"],
    correct: 1,
    explanation: "«Щелкунчик» — балет Петра Ильича Чайковского. Премьера прошла в 1892 году, а его музыка стала новогодней классикой.",
    media: {
      type: "image",
      src: "assets/quiz/tchaikovsky.jpg",
      alt: "Портрет композитора с седой бородой и усами",
      caption: "Портрет композитора",
    },
  },
  {
    id: "newyear-300",
    category: "newyear",
    value: 300,
    question: "Какая новогодняя мелодия звучит?",
    options: ["В лесу родилась ёлочка", "Jingle Bells", "Let It Snow", "Марш Радецкого"],
    correct: 1,
    explanation: "Это «Jingle Bells» — одна из самых узнаваемых новогодних мелодий.",
    media: { type: "audio", melody: "jingle-bells", caption: "Нажмите «Послушать»" },
  },
  {
    id: "newyear-400",
    category: "newyear",
    value: 400,
    question: "Какого числа в России отмечают Старый Новый год?",
    options: ["1 января", "7 января", "13 января", "14 января"],
    correct: 3,
    explanation: "Старый Новый год наступает в ночь с 13 на 14 января.",
  },
  {
    id: "newyear-500",
    category: "newyear",
    value: 500,
    question: "Где находится вотчина Деда Мороза в России?",
    options: ["Великий Устюг", "Кострома", "Москва", "Санкт-Петербург"],
    correct: 0,
    explanation: "Резиденция Деда Мороза находится в Великом Устюге Вологодской области.",
  },

  // ── Видеоигры ─────────────────────────────────────────────────────────
  {
    id: "games-100",
    category: "games",
    value: 100,
    question: "Как зовут главного героя серии The Legend of Zelda?",
    options: ["Марио", "Линк", "Соник", "Кратос"],
    correct: 1,
    explanation: "Главный герой The Legend of Zelda — Линк, воин в зелёной тунике.",
  },
  {
    id: "games-200",
    category: "games",
    value: 200,
    question: "Какая игра изображена на скриншоте?",
    options: ["Heroes of Might and Magic III", "The Battle for Wesnoth", "Disciples II", "Age of Wonders"],
    correct: 1,
    explanation: "The Battle for Wesnoth — свободная пошаговая стратегия с гексагональной картой, отрядами и кампаниями; её код и ассеты открыты.",
    media: {
      type: "image",
      src: "assets/quiz/wesnoth.jpg",
      alt: "Скриншот пошаговой стратегии на гексагональной карте: отряды, замки, река и туман",
      caption: "Скриншот игры",
    },
  },
  {
    id: "games-300",
    category: "games",
    value: 300,
    question: "В какой игре строят и выживают в мире кубических блоков?",
    options: ["Minecraft", "Fortnite", "Roblox", "Terraria"],
    correct: 0,
    explanation: "Minecraft — игра про строительство и выживание в мире из блоков.",
  },
  {
    id: "games-400",
    category: "games",
    value: 400,
    question: "Какая игра изображена на скриншоте?",
    options: ["Transport Fever 2", "Simutrans", "OpenTTD", "Cities: Skylines"],
    correct: 2,
    explanation: "OpenTTD — свободный симулятор транспортной компании и ремейк Transport Tycoon. Узнаётся по изометрическому пиксель-арту, поездам и городам.",
    media: {
      type: "image",
      src: "assets/quiz/openttd.jpg",
      alt: "Скриншот изометрической игры: город, железная дорога, поезда и панель управления",
      caption: "Скриншот игры",
    },
  },
  {
    id: "games-500",
    category: "games",
    value: 500,
    question: "Какую игру придумал Алексей Пажитнов?",
    options: ["Змейка", "Pong", "Тетрис", "Марио"],
    correct: 2,
    explanation: "Алексей Пажитнов придумал «Тетрис» в 1984 году.",
  },

  // ── Процедурные алгоритмы ─────────────────────────────────────────────
  {
    id: "algorithms-100",
    category: "algorithms",
    value: 100,
    question: "Что такое seed (сид) в процедурной генерации?",
    options: ["Название алгоритма", "Начальное значение для генератора", "Размер экрана", "Готовый спрайт"],
    correct: 1,
    explanation: "Сид — начальное значение генератора: одинаковый сид даёт одинаковый результат.",
  },
  {
    id: "algorithms-200",
    category: "algorithms",
    value: 200,
    question: "Какой алгоритм изображён на схеме?",
    options: ["Шум Перлина", "Diamond-Square", "Диаграмма Вороного", "L-system"],
    correct: 1,
    explanation: "Diamond-Square рекурсивно делит квадрат: diamond-шаг находит центр, square-шаг — середины сторон. Так строят карты высот и рельеф.",
    media: {
      type: "image",
      src: "assets/quiz/diamond-square.png",
      alt: "Схема из пяти квадратных сеток с отмеченными шагами diamond и square",
      caption: "Схема алгоритма",
    },
  },
  {
    id: "algorithms-300",
    category: "algorithms",
    value: 300,
    question: "Какой шум используют для плавного рельефа и текстур?",
    options: ["Бинарный поиск", "Шум Перлина", "Быстрая сортировка", "Алгоритм Дейкстры"],
    correct: 1,
    explanation: "Шум Перлина — плавный псевдослучайный шум для рельефа, облаков и текстур.",
  },
  {
    id: "algorithms-400",
    category: "algorithms",
    value: 400,
    question: "Кто создал клеточный автомат «Жизнь»?",
    options: ["Бенуа Мандельброт", "Георгий Вороной", "Джон Конвей", "Кен Перлин"],
    correct: 2,
    explanation: "Джон Хортон Конвей придумал игру «Жизнь» в 1970 году: клетка рождается при 3 соседях (B3) и выживает при 2–3 (S23).",
    media: {
      type: "image",
      src: "assets/quiz/conway.jpg",
      alt: "Портрет математика в профиль на светлом фоне",
      caption: "Портрет учёного",
    },
  },
  {
    id: "algorithms-500",
    category: "algorithms",
    value: 500,
    question: "Какой алгоритм разбивает плоскость на области по ближайшим точкам?",
    options: ["Диаграмма Вороного", "Шум Перлина", "Diamond-Square", "Игра «Жизнь»"],
    correct: 0,
    explanation: "Диаграмма Вороного строит ячейки вокруг точек: каждая точка в ячейке ближе к своему центру, чем к любому другому.",
  },

  // ── Материал лекций ───────────────────────────────────────────────────
  {
    id: "lectures-100",
    category: "lectures",
    value: 100,
    question: "Как зовут маскота курса «Итерация-8»?",
    options: ["Пиксель", "Воксель", "Спрайт", "Шейдер"],
    correct: 1,
    explanation: "Воксель — синий персонаж-маскот курса, он встречает гостей на главной.",
  },
  {
    id: "lectures-200",
    category: "lectures",
    value: 200,
    question: "Что такое телеграф в геймдизайне?",
    options: ["Быстрая отправка сообщений", "Полоса здоровья", "Заранее заметный сигнал о событии", "Сохранение прогресса"],
    correct: 2,
    explanation: "Телеграф — заранее заметный сигнал, который помогает игроку предвидеть событие.",
  },
  {
    id: "lectures-300",
    category: "lectures",
    value: 300,
    question: "Какая игра изображена на скриншоте?",
    options: ["NetHack", "Rogue", "ADOM", "Dungeon Crawl Stone Soup"],
    correct: 1,
    explanation: "Rogue (1980) — прародитель рогаликов: комнаты, коридоры и предметы генерируются процедурно. Именно её генерацию подземелий разбирают в лекции.",
    media: {
      type: "image",
      src: "assets/quiz/rogue.png",
      alt: "Текстовый экран подземелья: комнаты, коридоры и символы",
      caption: "Скриншот игры",
    },
  },
  {
    id: "lectures-400",
    category: "lectures",
    value: 400,
    question: "Что такое процедурная генерация?",
    options: ["Отрисовка готовых спрайтов вручную", "Сжатие звука", "Создание контента алгоритмом", "Проверка домашних заданий"],
    correct: 2,
    explanation: "Процедурная генерация создаёт контент алгоритмически: уровни, текстуры, звук, сюжеты.",
  },
  {
    id: "lectures-500",
    category: "lectures",
    value: 500,
    question: "Какой приём помогает игроку понять правило без стены текста?",
    options: ["Обучение действием", "Больше счётчиков на экране", "Случайная смерть", "Задержка прыжка"],
    correct: 0,
    explanation: "В хорошей реализации правило понятно из действия; стена текста — антипример.",
  },
]

export const QUESTION_MAP = new Map(QUESTIONS.map((question) => [question.id, question]))
export const TOTAL_QUESTIONS = QUESTIONS.length

export const MELODIES = {
  "jingle-bells": [
    ["E4", 1], ["E4", 1], ["E4", 2],
    ["E4", 1], ["E4", 1], ["E4", 2],
    ["E4", 1], ["G4", 1], ["C4", 1.5], ["D4", 0.5], ["E4", 4],
    ["F4", 1], ["F4", 1], ["F4", 1.5], ["F4", 0.5], ["F4", 1], ["E4", 1], ["E4", 1], ["E4", 0.5], ["E4", 0.5],
    ["E4", 1], ["D4", 1], ["D4", 1], ["E4", 1], ["D4", 2], ["G4", 2],
  ],
}

const NOTE_INDEX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

export function noteFrequency(note, octaveShift = 0) {
  const match = /^([A-G])(#|b)?(\d)$/.exec(String(note))
  if (!match) return 440
  const accidental = match[2] === "#" ? 1 : match[2] === "b" ? -1 : 0
  const semitone = NOTE_INDEX[match[1]] + accidental
  const octave = Number(match[3]) + octaveShift
  const midi = (octave + 1) * 12 + semitone
  return 440 * 2 ** ((midi - 69) / 12)
}

export function normalizeName(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24)
}

export function uniquePlayerName(name, players, ownId = "") {
  const base = normalizeName(name) || "Игрок"
  const taken = new Set(players.filter((player) => player.id !== ownId).map((player) => player.name))
  if (!taken.has(base)) return base
  let suffix = 2
  while (taken.has(`${base} ${suffix}`)) suffix += 1
  return `${base} ${suffix}`
}

export function getQuestion(id) {
  return QUESTION_MAP.get(id) || null
}

export function getCategory(id) {
  return CATEGORIES.find((category) => category.id === id) || null
}

export function createInitialState({ room, hostId, hostName, hostPlays = true, now = Date.now() }) {
  const name = normalizeName(hostName) || "Ведущий"
  const plays = hostPlays !== false
  return {
    v: 1,
    room,
    createdAt: now,
    updatedAt: now,
    hostId,
    hostName: name,
    hostPlays: plays,
    phase: "lobby",
    players: plays ? [{ id: hostId, name, score: 0, joinedAt: now }] : [],
    turnIndex: 0,
    closed: [],
    current: null,
    last: null,
    lastSkip: null,
    round: 1,
  }
}

export function turnPlayer(state) {
  if (!state?.players?.length) return null
  const index = ((state.turnIndex % state.players.length) + state.players.length) % state.players.length
  return state.players[index] || null
}

export function remainingQuestions(state) {
  return Math.max(0, TOTAL_QUESTIONS - (state?.closed?.length || 0))
}

export function addPlayer(state, { playerId, name, now = Date.now() }) {
  if (!state || state.phase === "finished" || !playerId || playerId === state.hostId) return state
  if (state.players.some((player) => player.id === playerId)) return state
  if (state.players.length >= MAX_PLAYERS) return state
  const plays = state.hostPlays !== false
  const namePool = plays
    ? state.players
    : [...state.players, { id: state.hostId, name: state.hostName || "Ведущий" }]
  const player = {
    id: playerId,
    name: uniquePlayerName(name, namePool),
    score: 0,
    joinedAt: now,
  }
  return { ...state, players: [...state.players, player], updatedAt: now }
}

export function setHostMode(state, { hostPlays, hostId = "", now = Date.now() } = {}) {
  if (!state || state.phase !== "lobby") return state
  if (hostId && state.hostId !== hostId) return state
  const plays = hostPlays !== false
  const currentlyPlays = state.hostPlays !== false
  if (plays === currentlyPlays) return state
  const hostName = state.hostName || state.players.find((player) => player.id === state.hostId)?.name || "Ведущий"
  const players = plays
    ? [
        { id: state.hostId, name: hostName, score: 0, joinedAt: now },
        ...state.players.filter((player) => player.id !== state.hostId),
      ]
    : state.players.filter((player) => player.id !== state.hostId)
  return {
    ...state,
    hostPlays: plays,
    hostName,
    players,
    turnIndex: 0,
    closed: [],
    current: null,
    last: null,
    lastSkip: null,
    updatedAt: now,
  }
}

export function startGame(state, { now = Date.now(), hostId = "" } = {}) {
  if (!state || state.phase !== "lobby" || state.players.length < MIN_PLAYERS) return state
  if (hostId && state.hostId !== hostId) return state
  return {
    ...state,
    phase: "board",
    turnIndex: 0,
    closed: [],
    current: null,
    last: null,
    lastSkip: null,
    updatedAt: now,
  }
}

export function selectQuestion(state, { playerId, qid, now = Date.now() }) {
  if (!state || state.phase !== "board" || !playerId) return state
  const player = turnPlayer(state)
  if (!player || player.id !== playerId) return state
  const question = getQuestion(qid)
  if (!question || state.closed.includes(qid)) return state
  return {
    ...state,
    phase: "question",
    current: {
      qid,
      playerId,
      playerName: player.name,
      startedAt: now,
      deadlineAt: now + QUESTION_TIME_MS,
    },
    lastSkip: null,
    updatedAt: now,
  }
}

function finishCurrentQuestion(state, { choice, now, skipped = false }) {
  const current = state?.current
  const question = current ? getQuestion(current.qid) : null
  if (!question) return state
  const correct = !skipped && choice !== null && choice === question.correct
  const gained = correct ? question.value : 0
  const closed = state.closed.includes(question.id) ? state.closed : [...state.closed, question.id]
  const players = state.players.map((player) =>
    player.id === current.playerId ? { ...player, score: player.score + gained } : player,
  )
  const playerName = current.playerName || state.players.find((player) => player.id === current.playerId)?.name || "Игрок"
  const result = {
    qid: question.id,
    playerId: current.playerId,
    playerName,
    choice,
    correct,
    gained,
    correctIndex: question.correct,
    timedOut: choice === null && !skipped,
    skipped,
    answeredAt: now,
  }
  const skipInfo = skipped ? { playerId: current.playerId, name: playerName, kind: "question", at: now } : null
  if (closed.length >= TOTAL_QUESTIONS) {
    return {
      ...state,
      players,
      closed,
      phase: "finished",
      current: null,
      last: result,
      lastSkip: skipInfo,
      updatedAt: now,
    }
  }
  return {
    ...state,
    players,
    closed,
    phase: "reveal",
    current: {
      ...current,
      chosen: choice,
      correct,
      gained,
      answeredAt: now,
      timedOut: choice === null && !skipped,
      skipped,
    },
    lastSkip: skipInfo,
    updatedAt: now,
  }
}

export function answerQuestion(state, { playerId, qid, choice, now = Date.now() }) {
  if (!state || state.phase !== "question" || !state.current) return state
  if (state.current.playerId !== playerId || state.current.qid !== qid) return state
  if (!Number.isInteger(choice) || choice < 0 || choice > 3) return state
  const question = getQuestion(qid)
  if (!question || state.closed.includes(qid)) return state
  return finishCurrentQuestion(state, { choice, now })
}

export function timeoutQuestion(state, { now = Date.now() } = {}) {
  if (!state || state.phase !== "question" || !state.current) return state
  return finishCurrentQuestion(state, { choice: null, now })
}

/**
 * Ведущий пропускает ход игрока:
 * - на поле — очередь сразу переходит следующему игроку, вопрос не закрывается;
 * - на открытом вопросе — вопрос закрывается без очков, как при таймауте,
 *   и ведущий видит разбор, чтобы затем нажать «Следующий ход».
 */
export function skipTurn(state, { hostId = "", now = Date.now() } = {}) {
  if (!state || state.hostId !== hostId) return state
  if (state.phase !== "board" && state.phase !== "question") return state
  const current = turnPlayer(state)
  if (!current || current.id === state.hostId || state.players.length <= 1) return state
  const skipInfo = { playerId: current.id, name: current.name, kind: state.phase === "board" ? "turn" : "question", at: now }
  if (state.phase === "board") {
    return {
      ...state,
      turnIndex: (state.turnIndex + 1) % state.players.length,
      current: null,
      lastSkip: skipInfo,
      updatedAt: now,
    }
  }
  return finishCurrentQuestion(state, { choice: null, skipped: true, now })
}

/**
 * Игрок уходит из комнаты (или ведущий убирает его): место освобождается,
 * очередь корректируется так, чтобы не потерять и не продублировать ход.
 */
export function removePlayer(state, { playerId, now = Date.now() } = {}) {
  if (!state || !playerId || playerId === state.hostId) return state
  const index = state.players.findIndex((player) => player.id === playerId)
  if (index < 0) return state
  const removed = state.players[index]
  const remaining = state.players.filter((player) => player.id !== playerId)
  if (!remaining.length) {
    return {
      ...state,
      players: [],
      phase: "lobby",
      turnIndex: 0,
      closed: [],
      current: null,
      last: null,
      lastSkip: null,
      updatedAt: now,
    }
  }
  const newLen = remaining.length
  const currentTurn = turnPlayer(state)
  const isBoardCurrent = state.phase === "board" && currentTurn?.id === playerId
  const isQuestionCurrent = state.phase === "question" && state.current?.playerId === playerId
  const isRevealCurrent = state.phase === "reveal" && state.current?.playerId === playerId
  let next = state
  let turnIndex = state.turnIndex
  if (isQuestionCurrent) {
    next = finishCurrentQuestion(state, { choice: null, skipped: true, now })
    turnIndex = (index - 1 + newLen) % newLen
  } else if (isBoardCurrent) {
    turnIndex = index % newLen
  } else if (isRevealCurrent) {
    turnIndex = (index - 1 + newLen) % newLen
  } else if (state.phase === "lobby" || state.phase === "finished") {
    turnIndex = 0
  } else if (index < state.turnIndex) {
    turnIndex = Math.max(0, state.turnIndex - 1)
  }
  const result = { ...next, players: remaining, turnIndex, updatedAt: now }
  if (isBoardCurrent) {
    result.current = null
    result.lastSkip = { playerId, name: removed.name, kind: "leave", at: now }
  } else if (isQuestionCurrent) {
    result.lastSkip = { playerId, name: removed.name, kind: "leave", at: now }
  } else if (isRevealCurrent) {
    result.current = { ...next.current, playerName: removed.name }
  }
  if (result.phase === "lobby" || result.phase === "finished") result.turnIndex = 0
  return result
}

export function nextTurn(state, { now = Date.now() } = {}) {
  if (!state || state.phase !== "reveal" || !state.players.length) return state
  return {
    ...state,
    phase: "board",
    turnIndex: (state.turnIndex + 1) % state.players.length,
    current: null,
    lastSkip: null,
    updatedAt: now,
  }
}

export function restartGame(state, { now = Date.now() } = {}) {
  if (!state || state.phase !== "finished") return state
  return {
    ...state,
    phase: "board",
    players: state.players.map((player) => ({ ...player, score: 0 })),
    turnIndex: 0,
    closed: [],
    current: null,
    last: null,
    lastSkip: null,
    round: (state.round || 1) + 1,
    updatedAt: now,
  }
}

export function getStandings(players) {
  const sorted = [...(players || [])].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt
    return a.name.localeCompare(b.name, "ru")
  })
  let previousScore = null
  let place = 0
  return sorted.map((player, index) => {
    if (player.score !== previousScore) {
      place = index + 1
      previousScore = player.score
    }
    return { ...player, place }
  })
}

export function getOutcome(players) {
  const standings = getStandings(players)
  const winners = standings.filter((player) => player.place === 1)
  const prizeWinners = standings.filter((player) => player.place <= 3)
  return { standings, winners, prizeWinners, topScore: standings[0]?.score ?? 0 }
}

export function isValidState(state) {
  if (!state || typeof state !== "object" || state.v !== 1) return false
  if (typeof state.room !== "string" || !state.room) return false
  if (!["lobby", "board", "question", "reveal", "finished"].includes(state.phase)) return false
  if (!Array.isArray(state.players) || state.players.length > MAX_PLAYERS) return false
  if (typeof state.hostId !== "string" || !state.hostId) return false
  if (state.hostPlays !== undefined && typeof state.hostPlays !== "boolean") return false
  if (state.hostName !== undefined && typeof state.hostName !== "string") return false
  const hostInPlayers = state.players.some((player) => player.id === state.hostId)
  // Старые состояния (без hostPlays) всегда содержали ведущего среди игроков.
  if (state.hostPlays === true && !hostInPlayers) return false
  if (state.hostPlays === false && hostInPlayers) return false
  if (state.hostPlays === undefined && !hostInPlayers) return false
  for (const player of state.players) {
    if (!player || typeof player.id !== "string" || typeof player.name !== "string") return false
    if (!Number.isFinite(player.score) || player.score < 0) return false
  }
  if (!Array.isArray(state.closed) || state.closed.some((id) => !QUESTION_MAP.has(id))) return false
  if (!Number.isInteger(state.turnIndex) || state.turnIndex < 0) return false
  if (state.current) {
    if (typeof state.current.qid !== "string" || !QUESTION_MAP.has(state.current.qid)) return false
    if (typeof state.current.playerId !== "string") return false
    if (state.current.playerName !== undefined && typeof state.current.playerName !== "string") return false
    if (!Number.isFinite(state.current.deadlineAt)) return false
  }
  return true
}

export function roomFromSearch(search) {
  const params = new URLSearchParams(search || "")
  const raw = String(params.get("room") || "").trim().toLowerCase()
  const room = /^[a-z0-9][a-z0-9-]{1,31}$/.test(raw) ? raw : ""
  return { room, isHost: params.get("host") === "1" }
}

export function generateRoomCode(random = Math.random) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
  let code = ""
  for (let index = 0; index < 6; index += 1) code += alphabet[Math.floor(random() * alphabet.length)]
  return code
}

export function formatScore(score) {
  return Number.isFinite(Number(score)) ? String(Number(score)) : "0"
}
