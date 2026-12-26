export const PAIRS = [
  {
    id: "platformer",
    number: "01",
    title: "Прыгун",
    axis: "отзывчивость",
    question: "В какой версии вы чувствуете, что управляете персонажем? Почему?",
    conclusion: "Отзывчивость — это дизайн, а не «графика».",
  },
  {
    id: "runner",
    number: "02",
    title: "Бегун",
    axis: "телеграф",
    question: "Кого вы вините в плохой версии? А в хорошей?",
    conclusion: "Телеграф — это уважение к игроку. Смерть должна быть понятной.",
  },
  {
    id: "puzzle",
    number: "03",
    title: "Головоломка",
    axis: "обучение действием",
    question: "Когда вы поняли правило — до действия или после?",
    conclusion: "Обучение действием сильнее обучения текстом.",
  },
  {
    id: "hud",
    number: "04",
    title: "HUD",
    axis: "фокус внимания",
    question: "Куда смотрит ваш глаз? Что вы вообще заметили?",
    conclusion: "Внимание игрока — ограниченный ресурс.",
  },
]

export const PLATFORMER = {
  bad: { jumpDelay: 0.35, coyote: 0, jumpBuffer: 0, landingLock: 0.2, landingFeedback: false, jumpSound: false },
  good: { jumpDelay: 0, coyote: 0.1, jumpBuffer: 0.1, landingLock: 0, landingFeedback: true, jumpSound: true },
}

export const PLATFORMER_LEVEL = {
  width: 960,
  height: 480,
  groundY: 392,
  startX: 72,
  speed: 215,
  gravity: 1250,
  jumpVelocity: -660,
  playerWidth: 40,
  playerHeight: 70,
  finishX: 2570,
  cameraLead: 150,
  // Одинаковые платформы для A и B: меняются только тайминги и обратная связь.
  segments: [
    { x: -40, w: 520 },
    { x: 570, w: 380 },
    { x: 1040, w: 360 },
    { x: 1490, w: 390 },
    { x: 1970, w: 310 },
    { x: 2370, w: 380 },
  ],
}

export const RUNNER = {
  bad: { telegraph: 0.45, shadow: false, sound: false },
  good: { telegraph: 0.8, shadow: true, sound: true },
  width: 960,
  height: 480,
  groundY: 392,
  screenX: 210,
  startX: 80,
  speed: 240,
  gravity: 1250,
  jumpVelocity: -660,
  playerWidth: 40,
  playerHeight: 70,
  finishX: 2470,
  obstacleHeight: 46,
  obstacleWidth: 54,
  // Повторяющийся ритм: 320 px между препятствиями.
  obstacles: [
    { x: 560, kind: "crate" },
    { x: 880, kind: "crystal" },
    { x: 1200, kind: "crate" },
    { x: 1520, kind: "crystal" },
    { x: 1840, kind: "crate" },
    { x: 2160, kind: "crystal" },
  ],
}

export const PUZZLE = {
  cols: 8,
  rows: 6,
  cell: 68,
  start: { x: 1, y: 4 },
  plate: { x: 3, y: 4 },
  gate: { x: 5, y: 1 },
  portal: { x: 6, y: 1 },
  // Выход в верхнем правом углу: сверху, справа и снизу — стены,
  // слева — ворота. Обойти их можно только через плиту.
  walls: [
    [5, 2],
    [6, 2],
  ],
  // Подсказки на полу для версии B: от старта к плите, затем к воротам.
  arrows: [
    { x: 1, y: 4, dir: "right" },
    { x: 2, y: 4, dir: "right" },
    { x: 3, y: 4, dir: "right" },
    { x: 4, y: 4, dir: "up" },
    { x: 4, y: 3, dir: "up" },
    { x: 4, y: 2, dir: "up" },
    { x: 4, y: 1, dir: "right" },
    { x: 5, y: 1, dir: "right", onlyWhenOpen: true },
  ],
}

// Восемь строк — намеренно длинная инструкция для версии A.
export const PUZZLE_INSTRUCTIONS = [
  "Нажмите → или D и шагните вправо по нижнему ряду.",
  "Дойдите до светящейся плиты — она откроет ворота.",
  "После плиты шагните вправо один раз — к свободному столбцу.",
  "Поднимайтесь вверх по этому столбцу до верхнего ряда.",
  "В верхнем ряду поверните направо — к воротам.",
  "Пройдите сквозь открытые ворота.",
  "За воротами находится портал — войдите в него.",
  "Если запутались — нажмите «Заново».",
]

export const HUD = {
  duration: 20,
  speed: 235,
  playerWidth: 46,
  playerHeight: 64,
  start: { x: 480, y: 276 },
  bounds: { minX: 54, maxX: 906, minY: 84, maxY: 430 },
  goal: 5,
  sparks: [
    { x: 150, y: 180 },
    { x: 750, y: 148 },
    { x: 304, y: 380 },
    { x: 804, y: 388 },
    { x: 520, y: 122 },
  ],
}

// Двенадцать индикаторов для «плохого» HUD: цель и ресурс в них тонут.
export const HUD_BAD_COUNTERS = [
  { key: "sparks", label: "Искры", value: "0 / 5" },
  { key: "time", label: "Время", value: "20.0" },
  { key: "level", label: "Уровень", value: "1" },
  { key: "xp", label: "Опыт", value: "0" },
  { key: "combo", label: "Комбо", value: "x0" },
  { key: "streak", label: "Серия", value: "0" },
  { key: "accuracy", label: "Точность", value: "100%" },
  { key: "shield", label: "Щит", value: "0" },
  { key: "bonus", label: "Бонус", value: "0" },
  { key: "rank", label: "Ранг", value: "C" },
  { key: "speed", label: "Скорость", value: "0" },
  { key: "luck", label: "Удача", value: "50" },
]

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function formatTime(seconds) {
  return Math.max(0, seconds).toFixed(1).replace(".", ",")
}

export function platformAt(levelX) {
  return PLATFORMER_LEVEL.segments.find((segment) => levelX >= segment.x && levelX <= segment.x + segment.w) || null
}

export function isPuzzleWall(x, y) {
  // Внешняя рамка: x=0 и x=cols-1, y=0 и y=rows-1; внутри — свободные клетки.
  if (x <= 0 || x >= PUZZLE.cols - 1 || y <= 0 || y >= PUZZLE.rows - 1) return true
  return PUZZLE.walls.some(([wx, wy]) => wx === x && wy === y)
}

export function runnerTelegraph(mode) {
  return (RUNNER[mode] || RUNNER.bad).telegraph
}

export function runnerObstacleVisible(obstacleX, playerWorldX, mode) {
  const timeToImpact = (obstacleX - playerWorldX) / RUNNER.speed
  return timeToImpact <= runnerTelegraph(mode) && timeToImpact > -0.25
}
