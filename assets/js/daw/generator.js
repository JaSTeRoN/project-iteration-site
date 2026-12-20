/**
 * Мини-DAW «Итерация» — генератор.
 *
 * Чистый ES-модуль без DOM и Node-специфики: только относительный импорт
 * ../rng.js. Здесь живут музыкальная теория, правила формы, генерация клипов
 * (дорожка × секция) и сборка партитуры compileScore.
 *
 * Все функции детерминированы: одинаковые входы дают одинаковые события.
 * generateClip не смотрит на энергию секции — адаптивную фильтрацию делает
 * compileScore (слой звучит, если section.energy >= track.minEnergy).
 */
import { makeRng, pick } from "../rng.js"

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
const DEFAULT_SEED = 4821
const MAX_SEED = 999999
const MIN_BPM = 72
const MAX_BPM = 150
const DEFAULT_MASTER = 0.85

/** Виды событий партитуры (для документации и UI). */
export const SCORE_EVENT_KINDS = ["note", "drum", "fx"]
/** Допустимые барабаны. */
export const DRUM_KINDS = ["kick", "snare", "clap", "rim", "hat", "openhat", "tom", "shaker", "crash"]
/** Перкуссия (второй ритмический слой). */
export const PERC_KINDS = ["conga", "bongo", "tambourine", "clave", "woodblock"]
/** Атмосферные эффекты (только дорожка texture). */
export const ATMOSPHERE_FX_KINDS = ["air", "chime", "drone"]
/** Переходы/FX (дорожка fx; riser/impact в старых проектах могут быть и в texture). */
export const TRANSITION_FX_KINDS = ["riser", "impact", "reverse", "downlift"]
/** Все FX-виды (для валидации событий и UI). */
export const FX_KINDS = [...ATMOSPHERE_FX_KINDS, ...TRANSITION_FX_KINDS]
/** Плотность/вариация нового клипа по умолчанию. */
export const DEFAULT_CLIP_DENSITY = 0.62
export const DEFAULT_CLIP_VARIATION = 0.45
export const DEFAULT_MASTER_VOLUME = DEFAULT_MASTER

// ────────────────────────────────────────────────────────────────────────────
//  Константы: настроения, тональности, лады, формы, секции, дорожки
// ────────────────────────────────────────────────────────────────────────────

export const STYLES = {
  night: {
    id: "night",
    label: "Ночной город",
    tagline: "Синтвейв для неоновых улиц: ровный пульс, тёплые пэды и ночная мелодия.",
    bpm: 100,
    key: "A",
    scale: "minor",
    form: "classic",
    progressionOptions: [
      [0, 5, 2, 6],
      [0, 5, 3, 6],
      [0, 2, 5, 6],
      [0, 5, 6, 4],
      [0, 6, 5, 3],
    ],
  },
  forest: {
    id: "forest",
    label: "Лесная тропа",
    tagline: "Тёплый эмбиент и фэнтези: дорийские аккорды, арфа и лёгкий шейкер.",
    bpm: 86,
    key: "D",
    scale: "dorian",
    form: "wave",
    progressionOptions: [
      [0, 3, 6, 4],
      [0, 3, 0, 4],
      [0, 6, 3, 4],
      [0, 2, 3, 4],
      [0, 4, 3, 6],
    ],
  },
  battle: {
    id: "battle",
    label: "Битва с боссом",
    tagline: "Энергичный экшен: двойная бочка, фригийский напор и быстрые арпеджио.",
    bpm: 132,
    key: "E",
    scale: "phrygian",
    form: "contrast",
    progressionOptions: [
      [0, 5, 6, 4],
      [0, 1, 5, 4],
      [0, 5, 1, 6],
      [0, 6, 5, 4],
      [0, 1, 0, 6],
      [0, 0, 5, 6],
    ],
  },
  cosmos: {
    id: "cosmos",
    label: "Космический дрейф",
    tagline: "Медленные пэды, глубокий саб-бас и мерцающие арпеджио в космическом эхе.",
    bpm: 82,
    key: "D",
    scale: "minor",
    form: "wave",
    progressionOptions: [
      [0, 5, 2, 3],
      [0, 2, 5, 3],
      [0, 3, 2, 6],
      [0, 5, 4, 6],
      [0, 6, 3, 5],
      [0, 2, 6, 5],
    ],
  },
  noir: {
    id: "noir",
    label: "Ночной нуар",
    tagline: "Приглушённое электропиано, шагающий контрабас и щётки ночного бара.",
    bpm: 104,
    key: "C",
    scale: "minor",
    form: "contrast",
    progressionOptions: [
      [0, 3, 6, 2],
      [0, 3, 5, 6],
      [0, 6, 2, 5],
      [0, 4, 6, 3],
      [0, 3, 4, 6],
      [0, 5, 4, 3],
    ],
  },
  cavern: {
    id: "cavern",
    label: "Подземелье",
    tagline: "Тёмные пэды, гулкие томы и редкие капли-колокольчики подземелья.",
    bpm: 88,
    key: "G",
    scale: "phrygian",
    form: "wave",
    progressionOptions: [
      [0, 1, 3, 0],
      [0, 6, 1, 0],
      [0, 3, 1, 6],
      [0, 1, 6, 3],
      [0, 0, 1, 6],
      [0, 5, 1, 3],
    ],
  },
  festival: {
    id: "festival",
    label: "Летний фестиваль",
    tagline: "Яркие плаки и арпеджио, упругий бас и солнечные хлопки летнего фестиваля.",
    bpm: 124,
    key: "G",
    scale: "major",
    form: "classic",
    progressionOptions: [
      [0, 4, 5, 3],
      [0, 3, 4, 0],
      [0, 5, 3, 4],
      [0, 0, 4, 5],
      [0, 4, 0, 5],
      [0, 2, 5, 4],
    ],
  },
  tundra: {
    id: "tundra",
    label: "Полярное сияние",
    tagline: "Хрустальные колокольчики, воздушные пэды и лёгкий шейкер полярного сияния.",
    bpm: 92,
    key: "B",
    scale: "minor",
    form: "contrast",
    progressionOptions: [
      [0, 5, 6, 2],
      [0, 2, 3, 6],
      [0, 6, 5, 2],
      [0, 3, 2, 5],
      [0, 5, 2, 0],
      [0, 2, 6, 3],
    ],
  },
  ice: {
    id: "ice",
    label: "Ледяной дворец",
    tagline: "Хрустальные колокольчики, воздушные пэды и редкие льдинки-удары.",
    bpm: 86,
    key: "F",
    scale: "minor",
    form: "wave",
    progressionOptions: [
      [0, 4, 5, 6],
      [0, 6, 4, 5],
      [0, 3, 5, 2],
      [0, 4, 2, 5],
      [0, 2, 4, 6],
      [0, 5, 2, 4],
    ],
  },
  arcade: {
    id: "arcade",
    label: "Ретро-аркада",
    tagline: "8-битные квадратные лиды, быстрый бас и упругие электроудары.",
    bpm: 138,
    key: "C",
    scale: "major",
    form: "classic",
    progressionOptions: [
      [0, 5, 3, 1],
      [0, 4, 1, 5],
      [0, 0, 5, 3],
      [0, 2, 4, 5],
      [0, 6, 3, 0],
      [0, 1, 4, 0],
    ],
  },
  western: {
    id: "western",
    label: "Дикий запад",
    tagline: "Щипковые струны, «рысящий» бас, рим, шейкер и тёплая губная гармошка.",
    bpm: 108,
    key: "A",
    scale: "minor",
    form: "contrast",
    progressionOptions: [
      [0, 0, 4, 0],
      [0, 5, 4, 0],
      [0, 2, 0, 5],
      [0, 0, 2, 6],
      [0, 4, 5, 0],
      [0, 6, 2, 0],
    ],
  },
  bazaar: {
    id: "bazaar",
    label: "Восточный базар",
    tagline: "Щипковый уд и сантур, ручные барабаны, орнаменты и тёплый дрон.",
    bpm: 112,
    key: "D",
    scale: "phrygian",
    form: "wave",
    progressionOptions: [
      [0, 1, 4, 3],
      [0, 1, 6, 0],
      [0, 1, 3, 5],
      [0, 0, 6, 1],
      [0, 1, 5, 0],
      [0, 6, 1, 4],
    ],
  },
  lullaby: {
    id: "lullaby",
    label: "Колыбельная",
    tagline: "Музыкальная шкатулка, мягкий пэд и лёгкое покачивание без жёстких ударов.",
    bpm: 76,
    key: "F",
    scale: "major",
    form: "wave",
    progressionOptions: [
      [0, 3, 4, 1],
      [0, 0, 3, 4],
      [0, 4, 3, 0],
      [0, 1, 3, 4],
      [0, 0, 1, 4],
      [0, 4, 0, 3],
    ],
  },
  cyber: {
    id: "cyber",
    label: "Киберпанк",
    tagline: "Грязный saw-бас, глитч-арп, индустриальные удары и неоновый лид.",
    bpm: 130,
    key: "B",
    scale: "minor",
    form: "contrast",
    progressionOptions: [
      [0, 6, 1, 2],
      [0, 0, 6, 5],
      [0, 6, 0, 2],
      [0, 2, 1, 6],
      [0, 3, 6, 1],
      [0, 6, 3, 1],
    ],
  },
  orchestra: {
    id: "orchestra",
    label: "Оркестровая увертюра",
    tagline: "Струнные пэды, литавры-бочка, медные saw-лиды и тарелки — торжественно.",
    bpm: 116,
    key: "C",
    scale: "major",
    form: "classic",
    progressionOptions: [
      [0, 2, 4, 0],
      [0, 4, 1, 4],
      [0, 3, 5, 0],
      [0, 0, 3, 5],
      [0, 5, 0, 4],
      [0, 1, 4, 5],
    ],
  },
}

export const KEYS = {
  C: { label: "До", semitone: 0 },
  "C#": { label: "До-диез", semitone: 1 },
  D: { label: "Ре", semitone: 2 },
  "D#": { label: "Ре-диез", semitone: 3 },
  E: { label: "Ми", semitone: 4 },
  F: { label: "Фа", semitone: 5 },
  "F#": { label: "Фа-диез", semitone: 6 },
  G: { label: "Соль", semitone: 7 },
  "G#": { label: "Соль-диез", semitone: 8 },
  A: { label: "Ля", semitone: 9 },
  "A#": { label: "Ля-диез", semitone: 10 },
  B: { label: "Си", semitone: 11 },
}

export const KEY_IDS = Object.keys(KEYS)

/**
 * Сдвинуть тональность по модулю 12 (диезная запись, без бемолей).
 * Невалидный key → null; semitones — целое (trunc; нечисловое → 0).
 */
export function shiftKey(key, semitones) {
  if (!KEYS[key]) return null
  const raw = toFinite(semitones)
  const step = raw === null ? 0 : Math.trunc(raw)
  const index = KEY_IDS.indexOf(key)
  return KEY_IDS[(((index + step) % KEY_IDS.length) + KEY_IDS.length) % KEY_IDS.length]
}

export const SCALES = {
  major: { label: "Мажор", steps: [0, 2, 4, 5, 7, 9, 11] },
  minor: { label: "Минор", steps: [0, 2, 3, 5, 7, 8, 10] },
  dorian: { label: "Дорийский", steps: [0, 2, 3, 5, 7, 9, 10] },
  phrygian: { label: "Фригийский", steps: [0, 1, 3, 5, 7, 8, 10] },
  pentatonic: { label: "Пентатоника", steps: [0, 2, 4, 7, 9] },
}

export const FORMS = {
  classic: {
    label: "Классика",
    hint: "Знакомая арка: вступление, куплет, разгон, припев — и ещё раз припев.",
  },
  wave: {
    label: "Волна",
    hint: "Энергия поднимается, откатывается и снова нарастает — как волна.",
  },
  contrast: {
    label: "Контраст",
    hint: "Тихие и громкие части чередуются: после припева снова становится просторно.",
  },
  rondo: {
    label: "Рондо",
    hint: "Рефрен-припев возвращается после эпизодов: A–B–A–C–A… — припев звучит не меньше трёх раз.",
  },
  ballad: {
    label: "Баллада",
    hint: "Неторопливые длинные фразы: тихий куплет → разгон → припев, бридж и большая кульминация ближе к финалу.",
  },
  cinematic: {
    label: "Кинематографичная",
    hint: "Сюита-арка: длинное вступление, темы по 8 тактов, контрастный бридж, нарастание и финальный припев-кульминация.",
  },
  loop: {
    label: "Петля",
    hint: "Короткие мотивы и повторы: петли наслаиваются, удобно для минимализма и танцевальных основ.",
  },
  anthem: {
    label: "Гимн",
    hint: "Быстрый выход на большой припев: куплет → разгон → припев, повторный припев и бридж перед финальной кульминацией.",
  },
  random: {
    label: "Случайная",
    hint: "Секции выбирает цепь Маркова: каждый раз новый маршрут длиной 5–8 секций.",
  },
}

export const SECTION_TYPES = {
  intro: { label: "Вступление", energy: [0.22, 0.28], bars: [2] },
  verse: { label: "Куплет", energy: [0.46, 0.54], bars: [4] },
  build: { label: "Разгон", energy: [0.60, 0.68], bars: [2, 4] },
  chorus: { label: "Припев", energy: [0.82, 0.94], bars: [4] },
  bridge: { label: "Бридж", energy: [0.38, 0.48], bars: [2, 4] },
  outro: { label: "Финал", energy: [0.20, 0.26], bars: [2] },
}

export const TRACKS = [
  { id: "drums", label: "Ударные", color: "#f2a65a", minEnergy: 0.35, defaultVolume: 0.82 },
  { id: "perc", label: "Перкуссия", color: "#ffcf5a", minEnergy: 0.48, defaultVolume: 0.58 },
  { id: "bass", label: "Бас", color: "#5aa7ff", minEnergy: 0.2, defaultVolume: 0.78 },
  { id: "chords", label: "Гармония", color: "#b68cff", minEnergy: 0.0, defaultVolume: 0.68 },
  { id: "keys", label: "Клавишные", color: "#8fb8ff", minEnergy: 0.55, defaultVolume: 0.64 },
  { id: "arp", label: "Арпеджио", color: "#36d6c3", minEnergy: 0.55, defaultVolume: 0.62 },
  { id: "melody", label: "Мелодия", color: "#65d68a", minEnergy: 0.7, defaultVolume: 0.72 },
  { id: "fx", label: "Переходы", color: "#c9f26e", minEnergy: 0, defaultVolume: 0.62 },
  { id: "texture", label: "Атмосфера", color: "#ff82b2", minEnergy: 0.4, defaultVolume: 0.55 },
]

export const TRACK_IDS = TRACKS.map((t) => t.id)

/**
 * Стилевые палитры (только для студийной основы; v1 и ручное добавление
 * доступны во всех стилях). perc/keys вне палитры в основе не создаются.
 * fx — во всех 15 стилях. Остальные дорожки палитрой не ограничены.
 */
export const TRACK_STYLES = {
  perc: ["battle", "festival", "ice", "arcade", "western", "bazaar", "cyber", "tundra"],
  keys: ["night", "noir", "cavern", "festival", "ice", "arcade", "western", "lullaby", "cyber", "orchestra"],
  fx: Object.keys(STYLES),
}

/** Входит ли дорожка в стилевую палитру (для дорожек без палитры — всегда true). */
export function isTrackInStyle(trackId, style) {
  const allowed = TRACK_STYLES[trackId]
  return !allowed || allowed.includes(style)
}

const TRACK_INDEX = Object.fromEntries(TRACK_IDS.map((id, index) => [id, index]))
const MIDDLE_TYPES = ["verse", "build", "chorus", "bridge"]
const VALID_BARS = [2, 4, 8]

/** Найти описание дорожки по id (или null). */
export function getTrack(trackId) {
  return TRACKS.find((t) => t.id === trackId) || null
}

// ────────────────────────────────────────────────────────────────────────────
//  Мелкие утилиты
// ────────────────────────────────────────────────────────────────────────────

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value))
const clamp01 = (value) => clamp(value, 0, 1)
const r2 = (value) => Math.round(value * 100) / 100
const r3 = (value) => Math.round(value * 1000) / 1000
const fmt2 = (value) => Number(value).toFixed(2)

function toFinite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function hashString(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function normalizeSeedValue(value, fallback = DEFAULT_SEED) {
  if (value === null || value === undefined || value === "") return fallback
  const n = toFinite(value)
  if (n === null) return fallback
  return clamp(Math.floor(n), 0, MAX_SEED)
}

function normalizeUnit(value, fallback = 0.5) {
  const n = toFinite(value)
  return n === null ? fallback : clamp01(n)
}

function validStyle(style) {
  return STYLES[style] ? style : "night"
}

function validForm(form) {
  return FORMS[form] ? form : "classic"
}

// ────────────────────────────────────────────────────────────────────────────
//  Теория музыки
// ────────────────────────────────────────────────────────────────────────────

/** MIDI-номер → имя ноты: 57 → 'A3', 61 → 'C#4'. */
export function noteName(midi) {
  const n = Math.round(Number(midi))
  if (!Number.isFinite(n)) return "—"
  return NOTE_NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1)
}

/**
 * Ступень лада → MIDI. index может выходить за пределы октавы: каждый шаг
 * через границу лада добавляет 12 полутонов.
 */
function scaleStack(rootMidi, steps, index) {
  const len = steps.length
  const octave = Math.floor(index / len)
  const step = ((index % len) + len) % len
  return rootMidi + steps[step] + octave * 12
}

/**
 * Аккорд на ступени лада: [корень, терция, квинта] (терции и квинты —
 * диатонические, «через ступень» лада: degree, degree+2, degree+4).
 * Для пентатоники аккорд тоже строится из её ступеней — получаются
 * открытые кварто-квинтовые созвучия, всегда в ладу.
 */
export function buildChord(rootMidi, scaleName, degree) {
  const steps = (SCALES[scaleName] || SCALES.minor).steps
  let root = Math.round(Number(rootMidi))
  if (!Number.isFinite(root)) root = 60
  let d = Math.floor(Number(degree))
  if (!Number.isFinite(d)) d = 0
  const noteAt = (offset) => scaleStack(root, steps, d + offset)
  return [noteAt(0), noteAt(2), noteAt(4)]
}

const pcOf = (midi) => ((Math.round(midi) % 12) + 12) % 12
const tonicOf = (key) => 48 + (KEYS[key] || KEYS.C).semitone

/** Сдвинуть все ноты аккорда на октавы так, чтобы корень лёг в 48..59 (C3..B3). */
function foldChord(raw) {
  let shift = 0
  while (raw[0] + shift > 59) shift -= 12
  while (raw[0] + shift < 48) shift += 12
  return raw.map((n) => n + shift)
}

/** Поднять/опустить ноту на октавы в диапазон [lo, hi] (ширина ≤ 12). */
function fitOctave(midi, lo, hi) {
  let m = midi
  while (m < lo) m += 12
  while (m > hi) m -= 12
  return m
}

// ────────────────────────────────────────────────────────────────────────────
//  Структура
// ────────────────────────────────────────────────────────────────────────────

/** Шаблоны форм. Массив — допустимые последовательности типов секций. */
export const FORM_TEMPLATES = {
  classic: [
    ["intro", "verse", "build", "chorus", "verse", "chorus", "outro"],
    ["intro", "verse", "chorus", "verse", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "bridge", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "verse", "chorus", "bridge", "outro"],
    ["intro", "verse", "build", "chorus", "outro"],
    ["intro", "verse", "chorus", "bridge", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "verse", "build", "chorus", "outro"],
  ],
  wave: [
    ["intro", "verse", "build", "chorus", "bridge", "build", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "bridge", "chorus", "outro"],
    ["intro", "verse", "chorus", "bridge", "build", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "outro"],
    ["intro", "verse", "chorus", "build", "chorus", "bridge", "outro"],
    ["intro", "bridge", "verse", "build", "chorus", "outro"],
  ],
  contrast: [
    ["intro", "verse", "chorus", "bridge", "build", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "verse", "build", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "verse", "chorus", "outro"],
    ["intro", "verse", "chorus", "build", "chorus", "outro"],
    ["intro", "bridge", "verse", "build", "chorus", "chorus", "outro"],
    ["intro", "verse", "chorus", "bridge", "outro"],
    ["intro", "bridge", "verse", "chorus", "outro"],
  ],
  rondo: [
    ["intro", "chorus", "verse", "chorus", "bridge", "chorus", "outro"],
    ["intro", "chorus", "verse", "chorus", "build", "chorus", "outro"],
    ["intro", "chorus", "bridge", "chorus", "verse", "chorus", "outro"],
    ["intro", "chorus", "verse", "chorus", "bridge", "build", "chorus", "outro"],
  ],
  ballad: [
    ["intro", "verse", "build", "chorus", "bridge", "verse", "chorus", "outro"],
    ["intro", "verse", "chorus", "verse", "bridge", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "bridge", "chorus", "outro"],
  ],
  cinematic: [
    ["intro", "verse", "build", "chorus", "bridge", "build", "chorus", "outro"],
    ["intro", "verse", "chorus", "bridge", "verse", "build", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "bridge", "chorus", "outro"],
  ],
  loop: [
    ["intro", "verse", "chorus", "verse", "chorus", "outro"],
    ["intro", "verse", "verse", "chorus", "verse", "chorus", "outro"],
    ["intro", "verse", "chorus", "build", "verse", "chorus", "outro"],
    ["intro", "verse", "chorus", "bridge", "verse", "chorus", "outro"],
  ],
  anthem: [
    ["intro", "verse", "build", "chorus", "chorus", "bridge", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "verse", "build", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "bridge", "chorus", "outro"],
    ["intro", "verse", "build", "chorus", "chorus", "outro"],
  ],
}

/** Взвешенный выбор одного ключа из объекта { ключ: вес }. */
function weightedKey(rng, weights) {
  const entries = Object.entries(weights)
  const total = entries.reduce((sum, [, w]) => sum + w, 0)
  let roll = rng() * total
  for (const [key, weight] of entries) {
    roll -= weight
    if (roll < 0) return key
  }
  return entries[entries.length - 1][0]
}

const RANDOM_TRANSITIONS = {
  intro: { verse: 5, build: 1, bridge: 2, chorus: 1 },
  verse: { verse: 1, build: 3, chorus: 4, bridge: 2 },
  build: { chorus: 7, verse: 1, bridge: 2 },
  chorus: { chorus: 1, verse: 3, build: 2, bridge: 3 },
  bridge: { verse: 3, build: 3, chorus: 4 },
}

/** Цепь Маркова для формы «Случайная»: intro + 3..6 средних + outro. */
function randomTypes(rng) {
  const lenRoll = rng()
  const length = lenRoll < 0.12 ? 5 : lenRoll < 0.36 ? 6 : lenRoll < 0.7 ? 7 : 8
  const middle = []
  let current = weightedKey(rng, RANDOM_TRANSITIONS.intro)
  for (let i = 0; i < length - 2; i += 1) {
    if (i > 0) current = weightedKey(rng, RANDOM_TRANSITIONS[current])
    middle.push(current)
  }
  // Разгон не должен «повиснуть» перед финалом — он разрешается припевом.
  if (middle[middle.length - 1] === "build") middle[middle.length - 1] = "chorus"
  // Обязателен хотя бы один припев.
  if (!middle.includes("chorus")) {
    const buildIdx = middle.indexOf("build")
    middle[buildIdx >= 0 ? buildIdx : middle.length - 1] = "chorus"
  }
  // Для 8 секций нужны минимум две «короткие» (2/4 такта) секции, иначе
  // суммарно получится больше 24 тактов. Build/bridge умеют быть 2-тактными.
  if (length === 8) {
    const flexCount = () => middle.filter((t) => t === "build" || t === "bridge").length
    for (let i = 0; i < middle.length && flexCount() < 2; i += 1) {
      if (middle[i] === "verse") middle[i] = i < middle.lastIndexOf("chorus") ? "build" : "bridge"
    }
    for (let i = 1; i < middle.length && flexCount() < 2; i += 1) {
      if (middle[i] === "chorus" && middle.filter((t) => t === "chorus").length > 1) middle[i] = "build"
    }
    for (let i = 0; i < middle.length && flexCount() < 2; i += 1) {
      if (flexCount() < 2 && middle[i] !== "chorus") middle[i] = i % 2 === 0 ? "build" : "bridge"
    }
  }
  if (middle[middle.length - 1] === "build") middle[middle.length - 1] = "bridge"
  // Не больше двух припевов в случайной форме: иначе трек превращается в
  // череду припевов и перегружает аранжировку (особенно на 24 тактах).
  let chorusSeen = 0
  for (let i = 0; i < middle.length; i += 1) {
    if (middle[i] !== "chorus") continue
    chorusSeen += 1
    if (chorusSeen > 2) middle[i] = i % 2 === 0 ? "verse" : "bridge"
  }
  return ["intro", ...middle, "outro"]
}

/**
 * Подобрать такты для последовательности типов: только из допустимых для
 * типа значений, суммарно 16..24 такта. Для 5 секций все средние — по 4 такта,
 * для 8 — две «короткие» секции по 2 такта.
 */
function chooseBars(types, rng) {
  const n = types.length
  const bars = types.map((type, i) => {
    if (i === 0 || i === n - 1) return 2
    const opts = SECTION_TYPES[type].bars
    if (opts.length === 1) return opts[0]
    return rng() < 0.55 ? 4 : 2
  })
  let total = bars.reduce((sum, b) => sum + b, 0)
  const supports = (i, value) => SECTION_TYPES[types[i]].bars.includes(value)
  let guard = 0
  while (total > 24 && guard < 64) {
    guard += 1
    const cands = []
    for (let i = 1; i < n - 1; i += 1) if (bars[i] === 4 && supports(i, 2)) cands.push(i)
    if (!cands.length) for (let i = 1; i < n - 1; i += 1) if (bars[i] === 4) cands.push(i)
    if (!cands.length) break
    const idx = pick(rng, cands)
    bars[idx] = 2
    total -= 2
  }
  while (total < 16 && guard < 128) {
    guard += 1
    const cands = []
    for (let i = 1; i < n - 1; i += 1) if (bars[i] === 2 && supports(i, 4)) cands.push(i)
    if (!cands.length) for (let i = 1; i < n - 1; i += 1) if (bars[i] === 2) cands.push(i)
    if (!cands.length) break
    const idx = pick(rng, cands)
    bars[idx] = 4
    total += 2
  }
  return bars
}

/**
 * Прогрессия из STYLES[style].progressionOptions по сиду (и стилю).
 * От формы не зависит: смена формы сохраняет гармонию.
 */
export function chooseProgression(seed, style) {
  const styleId = validStyle(style)
  const options = STYLES[styleId].progressionOptions
  const rng = makeRng(hashString(`daw:progression:s348:${normalizeSeedValue(seed)}:${styleId}`))
  const option = options[Math.floor(rng() * options.length) % options.length]
  return option.slice()
}

/**
 * Структура трека по сиду, настроению и форме.
 * Детерминирована для (seed, style, form). Возвращает { form, progression, sections }.
 * Инварианты: 5–8 секций, первая intro, последняя outro, bars ∈ {2,4,8},
 * суммарно 16–24 такта, есть chorus с энергией ≥ 0.70, контраст ≥ 0.35.
 */
export function generateStructure(options = {}) {
  const opts = options && typeof options === "object" ? options : {}
  const seed = normalizeSeedValue(opts.seed)
  const styleId = validStyle(opts.style)
  const formId = validForm(opts.form)
  const rng = makeRng(hashString(`daw:structure:s348:${seed}:${styleId}:${formId}`))

  let types
  if (formId === "random") {
    types = randomTypes(rng)
  } else {
    const bank = FORM_TEMPLATES[formId]
    types = bank[Math.floor(rng() * bank.length) % bank.length].slice()
  }
  const bars = chooseBars(types, rng)
  const sections = types.map((type, index) => {
    const spec = SECTION_TYPES[type]
    const energy = r2(spec.energy[0] + rng() * (spec.energy[1] - spec.energy[0]))
    return { id: `s${index}`, type, label: spec.label, bars: bars[index], energy }
  })
  const progression = chooseProgression(seed, styleId)
  return { form: formId, progression, sections }
}

// ────────────────────────────────────────────────────────────────────────────
//  Сиды клипов и микс по умолчанию
// ────────────────────────────────────────────────────────────────────────────

/** Сид клипа, производный от базового сида (1..999999). */
export function deriveClipSeed(seed, trackId, sectionId, salt = "") {
  const h = hashString(`daw:clip:${normalizeSeedValue(seed)}:${trackId}:${sectionId}:${salt}`)
  return (h % MAX_SEED) + 1
}

/**
 * Сиды всех клипов для набора секций: { 'trackId:sectionId': seed }.
 * Соль (обычно form) позволяет получать новые сиды при смене формы.
 */
export function deriveClipSeeds(seed, sections, salt = "") {
  const out = {}
  const list = Array.isArray(sections) ? sections : []
  list.forEach((section, index) => {
    const part = `${section.id}:${index}:${section.type}:${section.bars}`
    for (const trackId of TRACK_IDS) {
      out[`${trackId}:${section.id}`] = deriveClipSeed(seed, trackId, part, salt)
    }
  })
  return out
}

/** Микс по умолчанию: громкости дорожек, пустые mute/solo, мастер 0.85. */
export function defaultMix() {
  const volumes = {}
  for (const track of TRACKS) volumes[track.id] = track.defaultVolume
  return { volumes, muted: [], solo: [], master: DEFAULT_MASTER }
}

// ────────────────────────────────────────────────────────────────────────────
//  Общие помощники генерации клипов
// ────────────────────────────────────────────────────────────────────────────

function safeDegreeList(project, styleId) {
  const raw = project && Array.isArray(project.progression) ? project.progression : null
  if (raw && raw.length) {
    const list = raw.map((d) => {
      const n = toFinite(d)
      return n === null ? 0 : clamp(Math.floor(n), 0, 6)
    })
    if (list.length) return list
  }
  return STYLES[styleId].progressionOptions[0].slice()
}

/**
 * Контекст генерации клипа. rng зависит от стиля, дорожки, id/тактов секции
 * и сида клипа — но НЕ от тональности/лада (смена ключа транспонирует,
 * смена лада меняет высоты, сохраняя ритм) и НЕ от плотности/вариации
 * (они управляют вероятностями и украшениями, а не перетасовывают основу).
 */
function makeClipContext(project, trackId, section, clip) {
  const styleId = validStyle(project.style)
  const style = STYLES[styleId]
  const key = KEYS[project.key] ? project.key : style.key
  const scaleId = SCALES[project.scale] ? project.scale : style.scale
  const steps = SCALES[scaleId].steps
  const tonic = tonicOf(key)
  const bars = VALID_BARS.includes(section.bars) ? section.bars : 4
  const type = SECTION_TYPES[section.type] ? section.type : "verse"
  const degreeList = safeDegreeList(project, styleId)
  const chordCache = new Map()

  const chordAt = (bar) => {
    const b = Math.max(0, Math.floor(Number(bar) || 0))
    if (chordCache.has(b)) return chordCache.get(b)
    const degree = degreeList[b % degreeList.length]
    const raw = buildChord(tonic, scaleId, degree)
    const rawRoot = raw[0]
    let shift = 0
    while (rawRoot + shift > 59) shift -= 12
    while (rawRoot + shift < 48) shift += 12
    const notes = raw.map((n) => n + shift)
    const chord = { degree, root: notes[0], notes }
    if (steps.length >= 7) {
      chord.seventh = scaleStack(tonic, steps, degree + 6) + shift
      chord.ninth = scaleStack(tonic, steps, degree + 8) + shift
    }
    chordCache.set(b, chord)
    return chord
  }

  const rng = makeRng(
    hashString(`daw:clip-pattern:${styleId}:${trackId}:${section.id}:${bars}:${clip.seed}`)
  )
  const allSections = Array.isArray(project.sections) && project.sections.length ? project.sections : [section]
  const sectionIndex = Math.max(0, allSections.findIndex((s) => s && s.id === section.id))

  return {
    rng,
    seed: clip.seed,
    style: styleId,
    key,
    scaleId,
    steps,
    tonic,
    bars,
    type,
    density: clamp01(clip.density),
    variation: clamp01(clip.variation),
    totalBeats: bars * 4,
    progression: degreeList,
    chordAt,
    section,
    sections: allSections,
    sectionIndex,
    prevSection: sectionIndex > 0 ? allSections[sectionIndex - 1] : null,
    nextSection: sectionIndex + 1 < allSections.length ? allSections[sectionIndex + 1] : null,
  }
}

/** Обрезать длительности так, чтобы один голос не налезал на следующий. */
function finalizeMonophonic(events, endBeat, gap = 0.05) {
  events.sort((a, b) => a.beat - b.beat)
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i]
    const next = i + 1 < events.length ? events[i + 1].beat : endBeat
    let maxDur = next - e.beat - gap
    if (maxDur < 0.06) maxDur = Math.max(0.05, next - e.beat - 0.02)
    const dur = Math.min(e.dur, maxDur, endBeat - e.beat - 0.01)
    e.beat = r3(e.beat)
    e.dur = r3(Math.max(0.05, dur))
    e.midi = Math.round(e.midi)
    e.vel = r3(clamp(e.vel, 0.05, 1))
  }
  return events
}

/** Стабильная сортировка событий клипа по доле (порядок внутри доли сохраняется). */
function sortClipEvents(events) {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.beat - b.event.beat || a.index - b.index)
    .map((item) => item.event)
}

// ────────────────────────────────────────────────────────────────────────────
//  Ударные
// ────────────────────────────────────────────────────────────────────────────

function buildDrums(g) {
  const { rng, bars, type, density, variation, style } = g
  const map = new Map()
  const add = (drum, bar, step, vel) => {
    const beat = r3(bar * 4 + step / 4)
    const v = r3(clamp(Number(vel), 0.05, 1))
    const key = drum + "@" + beat
    const prev = map.get(key)
    if (!prev || v > prev.vel) map.set(key, { kind: "drum", beat, drum, vel: v })
  }
  // Как add, но всегда тратит ровно 2 броска rng (roll + vel), независимо от
  // вероятности. Для новых стилей это гарантирует монотонность плотности:
  // рост density только добавляет события и не сдвигает поток rng.
  const opt = (p, drum, bar, step, base, spread) => {
    const roll = rng()
    const u = rng()
    if (roll < p) add(drum, bar, step, base + u * spread)
  }
  const isChorus = type === "chorus"
  const isBuild = type === "build"
  const isBridge = type === "bridge"
  const isQuiet = type === "intro" || type === "outro"
  const lastBar = bars - 1
  const midCrashBar = bars >= 8 ? 4 : bars >= 4 ? 2 : -1
  let algorithm = ""
  let lead = ""

  if (style === "night") {
    algorithm = "Синтвейв-грув (16 шагов)"
    lead = "Бочка на каждую четверть, клэп/снейр на 2 и 4, хэты 8-ми"
    for (let bar = 0; bar < bars; bar += 1) {
      for (const step of [0, 4, 8, 12]) add("kick", bar, step, step === 0 || step === 8 ? 0.9 : 0.84)
      // Один основной бэкбит на секцию: в куплете/вступлении/бридже — клэп,
      // в припеве — снейр (клэп остаётся лишь редким слоем, см. ниже).
      if (isChorus) {
        add("snare", bar, 4, 0.78)
        add("snare", bar, 12, 0.82)
      } else {
        add("clap", bar, 4, 0.76)
        add("clap", bar, 12, 0.8)
      }
      // 8-е хэты: офбиты [2,6,10,14] звучат всегда (иногда открытым хэтом
      // вместо закрытого), on-beat 8-е добавляются по плотности.
      const pOpen = clamp(0.03 + density * 0.14 + variation * 0.07, 0, 0.6)
      for (const s of [2, 6, 10, 14]) {
        if (rng() < pOpen) add("openhat", bar, s, 0.3 + rng() * 0.06)
        else add("hat", bar, s, 0.3 + rng() * 0.05)
      }
      const pOn = clamp(0.08 + density * 0.55 + (isChorus ? 0.12 : 0), 0, 0.97)
      for (const s of [0, 4, 8, 12]) {
        if (rng() < pOn) add("hat", bar, s, 0.23 + rng() * 0.05)
      }
      // 16-е хэты — умеренные украшения; в припеве чуть щедрее.
      const p16 = clamp((density - 0.38) * 0.9 + (isChorus ? 0.08 : 0), 0, 0.85)
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) {
        if (rng() < p16) add("hat", bar, s, 0.14 + rng() * 0.06)
      }
      for (const s of [3, 11, 15]) {
        if (rng() < 0.015 + density * 0.08 + variation * 0.05) add("rim", bar, s, 0.28 + rng() * 0.08)
      }
      for (const s of [7, 14]) {
        if (rng() < variation * 0.32) add("kick", bar, s, s === 7 ? 0.48 : 0.55)
      }
      for (const s of [10, 15]) {
        if (rng() < variation * 0.18) add("snare", bar, s, 0.25 + rng() * 0.06)
      }
    }
    if (isChorus) {
      add("crash", 0, 0, 0.56)
      if (midCrashBar >= 0 && rng() < 0.4) add("crash", midCrashBar, 0, 0.42)
      for (let bar = 0; bar < bars; bar += 1) {
        // Редкий слой клэпа к основному снейру.
        if (rng() < 0.18 + density * 0.1) {
          add("clap", bar, 4, 0.68)
          add("clap", bar, 12, 0.72)
        }
        for (const s of [10, 14]) {
          if (rng() < 0.18 + variation * 0.26) add("tom", bar, s, 0.43 + rng() * 0.06)
        }
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("tom", bar, 14, 0.4)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.28 + i * 0.065)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.22 + i * 0.04)
      for (const s of [2, 6, 10, 14]) {
        if (rng() < 0.25 + density * 0.35) add("kick", lastBar, s, 0.45)
      }
    } else if (!isQuiet) {
      if (rng() < 0.12 + variation * 0.38) {
        add("tom", lastBar, 12, 0.5)
        add("tom", lastBar, 13, 0.54)
        add("snare", lastBar, 14, 0.58)
        add("snare", lastBar, 15, 0.64)
      }
    }
  } else if (style === "forest") {
    algorithm = "Лесной шейкер-грув (16 шагов)"
    lead = "Мягкая бочка на 1 и 3, шейкер 8-ми, рим на 2 и 4, томы"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.64)
      add("kick", bar, 8, 0.55)
      if (rng() < 0.05 + density * 0.16) add("kick", bar, 6, 0.44 + rng() * 0.05)
      add("rim", bar, 4, 0.4)
      add("rim", bar, 12, 0.44)
      if (rng() < 0.06 + density * 0.14) add("rim", bar, 10, 0.3)
      for (let s = 0; s < 16; s += 2) {
        add("shaker", bar, s, (s % 4 === 0 ? 0.21 : 0.15) + rng() * 0.06)
      }
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) {
        if (rng() < clamp((density - 0.5) * 0.8 + (isChorus ? 0.12 : 0), 0, 0.75)) add("shaker", bar, s, 0.11 + rng() * 0.05)
      }
      for (const s of [2, 6, 10, 14]) {
        if (rng() < 0.02 + density * 0.08) add("hat", bar, s, 0.17 + rng() * 0.05)
      }
      for (const s of [10, 14]) {
        if (rng() < 0.08 + density * 0.12 + variation * 0.16 + (isChorus ? 0.18 : 0)) {
          add("tom", bar, s, (s === 10 ? 0.46 : 0.42) + rng() * 0.06)
        }
      }
      for (const s of [7, 15]) {
        if (rng() < variation * 0.14 + density * 0.04) add("rim", bar, s, 0.25 + rng() * 0.06)
      }
      for (const s of [3, 11]) {
        if (rng() < variation * 0.24) add("kick", bar, s, 0.42)
      }
      if (rng() < 0.03 + density * 0.06) add("clap", bar, 12, 0.36 + rng() * 0.05)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.44)
      if (midCrashBar >= 0 && rng() < 0.5) add("crash", midCrashBar, 0, 0.36)
      for (let bar = 0; bar < bars; bar += 1) {
        // Мягкий снейр — второй слой к риму, только в припеве (не дублируем клэп).
        add("snare", bar, 4, 0.42)
        add("snare", bar, 12, 0.46)
        for (const s of [6, 14]) {
          if (rng() < 0.22 + density * 0.25) add("openhat", bar, s, 0.24 + rng() * 0.05)
        }
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("tom", bar, 14, 0.4)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.2 + i * 0.045)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.16 + i * 0.03)
      for (const s of [12, 13, 14, 15]) add("tom", lastBar, s, 0.34 + (s - 12) * 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.18 + variation * 0.45) {
        add("tom", lastBar, 12, 0.46)
        add("tom", lastBar, 13, 0.49)
        add("tom", lastBar, 14, 0.44)
        add("rim", lastBar, 15, 0.4)
      }
    }
  } else if (style === "battle") {
    algorithm = "Боевой двойной грув (16 шагов)"
    lead = "Двойная бочка 8-ми, снейр на 2 и 4, томы и 16-е хэты"
    for (let bar = 0; bar < bars; bar += 1) {
      // В припеве и разгоне — полная двойная бочка 8-ми; в куплете/бридже
      // один подхват снят, чтобы оставить «воздух» и не перегружать микс.
      const kickSteps = isChorus || isBuild ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 2, 4, 6, 8, 10, 12]
      for (const s of kickSteps) {
        add("kick", bar, s, (s === 0 || s === 8 ? 0.9 : 0.8) + rng() * 0.04)
      }
      // 16-е «подхваты» бочки — по вариации и плотности (умеренно).
      for (const s of [3, 7, 11, 15]) {
        if (rng() < variation * 0.15 + clamp((density - 0.55) * 0.25, 0, 0.12)) {
          add("kick", bar, s, 0.5 + rng() * 0.06)
        }
      }
      // Снейр — основной бэкбит; клэп — только редкий слой в припеве.
      add("snare", bar, 4, 0.82)
      add("snare", bar, 12, 0.86)
      // 8-е хэты: офбиты [2,6,10,14] (иногда открытый вместо закрытого).
      const pOpen = clamp(0.07 + density * 0.18 + variation * 0.08, 0, 0.65)
      for (const s of [2, 6, 10, 14]) {
        if (rng() < pOpen) add("openhat", bar, s, 0.29 + rng() * 0.07)
        else add("hat", bar, s, 0.25 + rng() * 0.05)
      }
      const p16 = clamp((density - 0.5) * 0.8 + (isChorus ? 0.04 : 0), 0, 0.85)
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) {
        if (rng() < p16) add("hat", bar, s, 0.15 + rng() * 0.06)
      }
      // Томы — характерный элемент боевого грува: на 3-й доле по плотности/
      // типу, на 4-й — по вариации; в припеве том на 4-й доле всегда.
      if (rng() < 0.5 + density * 0.22 + (isChorus ? 0.2 : 0)) add("tom", bar, 10, 0.5 + rng() * 0.06)
      if (rng() < 0.12 + density * 0.14 + variation * 0.12 + (isChorus ? 0.16 : 0)) {
        add("tom", bar, 14, 0.55 + rng() * 0.05)
      }
      for (const s of [3, 11, 15]) {
        if (rng() < 0.01 + density * 0.04 + variation * 0.03) add("rim", bar, s, 0.29 + rng() * 0.08)
      }
      for (const s of [7, 15]) {
        if (rng() < variation * 0.1) add("snare", bar, s, 0.26 + rng() * 0.06)
      }
    }
    if (isChorus) {
      add("crash", 0, 0, 0.58)
      if (midCrashBar >= 0 && rng() < 0.5) add("crash", midCrashBar, 0, 0.45)
      for (let bar = 0; bar < bars; bar += 1) {
        // Редкий слой клэпа к основному снейру (не каждый такт).
        if (rng() < 0.1) {
          add("clap", bar, 4, 0.56)
          add("clap", bar, 12, 0.6)
        }
        add("tom", bar, 14, 0.62)
        for (const s of [3, 7, 11, 15]) {
          if (rng() < 0.05 + variation * 0.15) add("kick", bar, s, 0.56)
        }
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.35) add("tom", bar, 10, 0.5)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.3 + i * 0.075)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.24 + i * 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.18 + variation * 0.45) {
        add("tom", lastBar, 12, 0.55)
        add("tom", lastBar, 13, 0.58)
        add("snare", lastBar, 14, 0.66)
        add("snare", lastBar, 15, 0.72)
      }
    }
  } else if (style === "cosmos") {
    algorithm = "Космический пульс (редкие мягкие удары)"
    lead = "Мягкая бочка на 1-й доле, редкие рим/клэп, редкие томы и «звёздные» хэты"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.66)
      if (rng() < 0.25 + variation * 0.35 || isChorus) add("kick", bar, 8, 0.5 + rng() * 0.06)
      add("rim", bar, 4, 0.28 + rng() * 0.05)
      if (rng() < 0.4 + variation * 0.25) add("clap", bar, 12, 0.3 + rng() * 0.06)
      for (const s of [2, 6, 10, 14]) {
        opt(0.18 + density * 0.3, "hat", bar, s, 0.14, 0.05)
      }
      for (const s of [10, 14]) {
        if (rng() < 0.1 + variation * 0.3) add("tom", bar, s, 0.32 + rng() * 0.06)
      }
      opt(0.05 + density * 0.1, "shaker", bar, 15, 0.12, 0.04)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.36)
      if (midCrashBar >= 0 && rng() < 0.35) add("crash", midCrashBar, 0, 0.28)
      for (let bar = 0; bar < bars; bar += 1) {
        add("snare", bar, 4, 0.28)
        add("snare", bar, 12, 0.32)
        if (rng() < 0.35 + density * 0.25) add("clap", bar, 4, 0.36)
        if (rng() < 0.2 + variation * 0.3) add("openhat", bar, 14, 0.2 + rng() * 0.05)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.4 + variation * 0.3) add("tom", bar, 14, 0.34)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.18 + i * 0.04)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.14 + i * 0.03)
      for (const s of [2, 6, 10, 14]) if (rng() < 0.2 + density * 0.3) add("kick", lastBar, s, 0.36)
    } else if (!isQuiet) {
      if (rng() < 0.12 + variation * 0.3) {
        add("tom", lastBar, 12, 0.36)
        add("tom", lastBar, 14, 0.32)
      }
    }
  } else if (style === "noir") {
    algorithm = "Нуар-щётки (тихий свинг)"
    lead = "Мягкая бочка на 1 и 3, рим/щётка на 2 и 4, тихие хэты 8-ми, редкие снейр-призраки"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.58)
      opt(0.35 + density * 0.35, "kick", bar, 8, 0.46, 0.05)
      add("rim", bar, 4, 0.42 + rng() * 0.05)
      add("rim", bar, 12, 0.46 + rng() * 0.05)
      for (const s of [2, 6, 10, 14]) add("hat", bar, s, 0.16 + rng() * 0.05)
      for (const s of [0, 4, 8, 12]) {
        opt(0.2 + density * 0.3, "hat", bar, s, 0.12, 0.04)
      }
      for (const s of [3, 7, 11, 15]) {
        if (rng() < 0.1 + variation * 0.25) add("snare", bar, s, 0.18 + rng() * 0.05)
      }
      opt(0.05 + density * 0.12 + variation * 0.12, "snare", bar, 4, 0.26, 0.05)
      if (rng() < 0.04 + variation * 0.16) add("clap", bar, 12, 0.22 + rng() * 0.05)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.32)
      if (midCrashBar >= 0 && rng() < 0.35) add("crash", midCrashBar, 0, 0.26)
      for (let bar = 0; bar < bars; bar += 1) {
        add("snare", bar, 4, 0.34)
        add("snare", bar, 12, 0.38)
        for (const s of [6, 14]) opt(0.25 + density * 0.25, "openhat", bar, s, 0.18, 0.04)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("rim", bar, 10, 0.3)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.16 + i * 0.04)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.13 + i * 0.03)
    } else if (!isQuiet) {
      if (rng() < 0.15 + variation * 0.35) {
        add("rim", lastBar, 14, 0.36)
        add("snare", lastBar, 15, 0.28)
      }
    }
  } else if (style === "cavern") {
    algorithm = "Пещерный том-грув"
    lead = "Гулкая бочка на 1-й доле, низкие томы вместо снейра, редкие удары-эхо"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.74)
      opt(0.3 + density * 0.3, "kick", bar, 8, 0.6, 0.05)
      add("tom", bar, 10, 0.52 + rng() * 0.06)
      if (rng() < 0.35 + variation * 0.3) add("tom", bar, 6, 0.42 + rng() * 0.05)
      opt(0.25 + density * 0.3, "rim", bar, 4, 0.25, 0.05)
      opt(0.18 + density * 0.28, "rim", bar, 12, 0.28, 0.05)
      for (const s of [2, 6, 10, 14]) {
        opt(0.05 + density * 0.12, "shaker", bar, s, 0.1, 0.04)
      }
      if (rng() < 0.06 + variation * 0.22) add("clap", bar, 12, 0.3 + rng() * 0.05)
      if (rng() < 0.08 + variation * 0.3) {
        add("tom", bar, 14, 0.36)
        add("tom", bar, 15, 0.3)
      }
    }
    if (isChorus) {
      add("crash", 0, 0, 0.42)
      if (midCrashBar >= 0 && rng() < 0.45) add("crash", midCrashBar, 0, 0.34)
      for (let bar = 0; bar < bars; bar += 1) {
        add("tom", bar, 10, 0.6)
        add("tom", bar, 14, 0.52 + rng() * 0.05)
        add("snare", bar, 4, 0.34)
        add("snare", bar, 12, 0.38)
        if (rng() < 0.3 + density * 0.3) add("tom", bar, 4, 0.48)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.4 + variation * 0.3) add("tom", bar, 14, 0.42)
        if (rng() < 0.25 + variation * 0.3) add("tom", bar, 10, 0.38)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.2 + i * 0.05)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.16 + i * 0.04)
      for (let i = 0; i < 8; i += 1) add("tom", lastBar, 8 + i, 0.26 + i * 0.055)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("tom", lastBar - 1, 12 + i, 0.2 + i * 0.04)
      for (const s of [2, 6, 10, 14]) if (rng() < 0.25 + density * 0.3) add("kick", lastBar, s, 0.42)
    } else if (!isQuiet) {
      if (rng() < 0.22 + variation * 0.45) {
        add("tom", lastBar, 12, 0.46)
        add("tom", lastBar, 13, 0.5)
        add("tom", lastBar, 14, 0.44)
        add("rim", lastBar, 15, 0.34)
      }
    }
  } else if (style === "festival") {
    algorithm = "Фестивальный хаус-грув"
    lead = "Бочка на каждую четверть, хлопки на 2 и 4, открытые хэты на офбитах, шейкер 16-ми"
    for (let bar = 0; bar < bars; bar += 1) {
      for (const s of [0, 4, 8, 12]) add("kick", bar, s, s === 0 || s === 8 ? 0.86 : 0.8)
      add("clap", bar, 4, 0.76)
      add("clap", bar, 12, 0.8)
      for (const s of [2, 6, 10, 14]) add("openhat", bar, s, 0.34 + rng() * 0.06)
      for (const s of [0, 4, 8, 12]) {
        opt(0.1 + density * 0.26, "hat", bar, s, 0.24, 0.05)
      }
      for (let s = 1; s < 16; s += 2) {
        opt(0.05 + density * 0.26, "shaker", bar, s, 0.16, 0.05)
      }
      for (const s of [3, 7, 11, 15]) {
        if (rng() < 0.07 + variation * 0.28) add("snare", bar, s, 0.25 + rng() * 0.05)
      }
      if (rng() < 0.08 + variation * 0.32) add("kick", bar, 14, 0.5)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.54)
      if (midCrashBar >= 0 && rng() < 0.5) add("crash", midCrashBar, 0, 0.42)
      for (let bar = 0; bar < bars; bar += 1) {
        add("snare", bar, 4, 0.34)
        if (rng() < 0.25 + density * 0.3) add("snare", bar, 12, 0.36)
        if (rng() < 0.18 + variation * 0.3) add("tom", bar, 14, 0.46 + rng() * 0.05)
        if (rng() < 0.12 + density * 0.2) add("openhat", bar, 15, 0.24)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("tom", bar, 10, 0.42)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.26 + i * 0.06)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.22 + i * 0.04)
      for (const s of [2, 6, 10, 14]) if (rng() < 0.3 + density * 0.35) add("clap", lastBar, s, 0.3)
    } else if (!isQuiet) {
      if (rng() < 0.2 + variation * 0.4) {
        add("tom", lastBar, 12, 0.46)
        add("tom", lastBar, 13, 0.5)
        add("clap", lastBar, 14, 0.56)
        add("snare", lastBar, 15, 0.6)
      }
    }
  } else if (style === "tundra") {
    algorithm = "Ледяной шейкер-пульс"
    lead = "Редкая мягкая бочка, лёгкий шейкер 8-ми и 16-ми, редкие рим/хэт-«искры»"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.6)
      if (rng() < 0.2 + variation * 0.3 || isChorus) add("kick", bar, 8, 0.46 + rng() * 0.05)
      for (let s = 0; s < 16; s += 2) {
        opt(0.55 + density * 0.35, "shaker", bar, s, s % 4 === 0 ? 0.19 : 0.14, 0.05)
      }
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) {
        opt(0.08 + density * 0.3, "shaker", bar, s, 0.1, 0.04)
      }
      add("rim", bar, 4, 0.24 + rng() * 0.05)
      if (rng() < 0.3 + variation * 0.25) add("rim", bar, 12, 0.26 + rng() * 0.05)
      for (const s of [6, 14]) {
        opt(0.1 + density * 0.2, "hat", bar, s, 0.14, 0.05)
      }
      for (const s of [10, 14]) {
        if (rng() < 0.05 + variation * 0.22) add("tom", bar, s, 0.28 + rng() * 0.05)
      }
      opt(0.03 + density * 0.08, "clap", bar, 12, 0.24, 0.05)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.34)
      if (midCrashBar >= 0 && rng() < 0.4) add("crash", midCrashBar, 0, 0.26)
      for (let bar = 0; bar < bars; bar += 1) {
        add("rim", bar, 4, 0.3)
        add("rim", bar, 12, 0.32)
        add("snare", bar, 4, 0.24)
        add("snare", bar, 12, 0.28)
        for (const s of [2, 6, 10, 14]) opt(0.3 + density * 0.25, "openhat", bar, s, 0.16, 0.04)
        if (rng() < 0.2 + variation * 0.25) add("tom", bar, 14, 0.32)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("tom", bar, 14, 0.32)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.16 + i * 0.04)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.13 + i * 0.03)
      for (let i = 0; i < 8; i += 1) add("shaker", lastBar, 8 + i, 0.12 + i * 0.035)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("shaker", lastBar - 1, 12 + i, 0.1 + i * 0.025)
      for (const s of [2, 6, 10, 14]) if (rng() < 0.2 + density * 0.3) add("rim", lastBar, s, 0.24)
    } else if (!isQuiet) {
      if (rng() < 0.14 + variation * 0.35) {
        add("tom", lastBar, 12, 0.3)
        add("tom", lastBar, 14, 0.28)
        add("rim", lastBar, 15, 0.34)
      }
    }
  } else if (style === "ice") {
    algorithm = "Ледяные редкие удары"
    lead = "Мягкая бочка на 1-й доле, ледяной рим на 2 и 4, редкие хрустальные хэты и томы"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.6)
      if (rng() < 0.25 + variation * 0.3 || isChorus) add("kick", bar, 8, 0.44 + rng() * 0.05)
      add("rim", bar, 4, 0.34 + variation * 0.08)
      add("rim", bar, 12, 0.38 + variation * 0.08)
      for (const s of [2, 6, 10, 14]) opt(0.1 + density * 0.35, "hat", bar, s, 0.15, 0.05)
      opt(0.04 + density * 0.22, "openhat", bar, 14, 0.18, 0.05)
      for (const s of [10, 14]) opt(0.05 + variation * 0.28, "tom", bar, s, 0.3, 0.05)
      opt(0.05 + density * 0.1, "shaker", bar, 15, 0.1, 0.04)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.34)
      if (midCrashBar >= 0 && rng() < 0.35) add("crash", midCrashBar, 0, 0.26)
      for (let bar = 0; bar < bars; bar += 1) {
        add("snare", bar, 4, 0.26)
        add("snare", bar, 12, 0.3)
        for (const s of [6, 14]) opt(0.25 + density * 0.25, "openhat", bar, s, 0.18, 0.04)
        opt(0.2 + variation * 0.3, "clap", bar, 12, 0.26, 0.04)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("tom", bar, 14, 0.32)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.16 + i * 0.04)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.13 + i * 0.03)
      for (const s of [2, 6, 10, 14]) opt(0.2 + density * 0.3, "kick", lastBar, s, 0.34, 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.12 + variation * 0.3) {
        add("tom", lastBar, 12, 0.34)
        add("tom", lastBar, 14, 0.3)
      }
    }
  } else if (style === "arcade") {
    algorithm = "Аркадный электро-грув"
    lead = "Упругая бочка по четвертям, электро-снейр на 2 и 4, быстрые 16-е хэты"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.82)
      add("kick", bar, 8, 0.74)
      opt(0.3 + density * 0.4, "kick", bar, 4, 0.62, 0.05)
      opt(0.15 + variation * 0.35, "kick", bar, 12, 0.58, 0.05)
      add("snare", bar, 4, 0.7 + variation * 0.08)
      add("snare", bar, 12, 0.74 + variation * 0.08)
      for (const s of [2, 6, 10, 14]) add("hat", bar, s, 0.22 + rng() * 0.05)
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) opt(density * 0.55, "hat", bar, s, 0.14, 0.05)
      opt(0.1 + density * 0.25, "openhat", bar, 14, 0.26, 0.05)
      opt(0.03 + variation * 0.24, "clap", bar, 12, 0.46, 0.05)
      opt(0.03 + variation * 0.2, "tom", bar, 10, 0.4, 0.05)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.48)
      if (midCrashBar >= 0 && rng() < 0.45) add("crash", midCrashBar, 0, 0.38)
      for (let bar = 0; bar < bars; bar += 1) {
        add("clap", bar, 4, 0.52)
        add("clap", bar, 12, 0.56)
        opt(0.25 + density * 0.3, "openhat", bar, 10, 0.24, 0.05)
        opt(0.2 + density * 0.3, "snare", bar, 15, 0.3, 0.05)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("tom", bar, 10, 0.42)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.24 + i * 0.06)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.2 + i * 0.04)
      for (const s of [2, 6, 10, 14]) opt(0.25 + density * 0.35, "kick", lastBar, s, 0.42, 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.2 + variation * 0.4) {
        add("tom", lastBar, 12, 0.42)
        add("tom", lastBar, 13, 0.46)
        add("snare", lastBar, 14, 0.54)
        add("snare", lastBar, 15, 0.6)
      }
    }
  } else if (style === "western") {
    algorithm = "Рысящий вестерн-грув"
    lead = "Бочка на 1 и 3, рим-«подковы» на 2 и 4, шейкер 8-ми, редкие снейр-призраки"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.68)
      opt(0.3 + density * 0.3, "kick", bar, 8, 0.5, 0.05)
      add("rim", bar, 4, 0.42 + variation * 0.08)
      add("rim", bar, 12, 0.46 + variation * 0.08)
      for (const s of [0, 2, 4, 6, 8, 10, 12, 14]) opt(0.3 + density * 0.45, "shaker", bar, s, 0.16, 0.05)
      for (const s of [3, 7, 11, 15]) opt(0.06 + variation * 0.26, "shaker", bar, s, 0.12, 0.04)
      for (const s of [2, 6, 10, 14]) opt(0.05 + density * 0.2, "hat", bar, s, 0.15, 0.04)
      opt(0.04 + variation * 0.22, "snare", bar, 4, 0.26, 0.05)
      opt(0.04 + variation * 0.18, "clap", bar, 12, 0.24, 0.05)
      if (rng() < 0.5 + variation * 0.3) {
        add("tom", bar, 10, 0.4)
        add("tom", bar, 12, 0.36)
      }
    }
    if (isChorus) {
      add("crash", 0, 0, 0.4)
      if (midCrashBar >= 0 && rng() < 0.4) add("crash", midCrashBar, 0, 0.3)
      for (let bar = 0; bar < bars; bar += 1) {
        add("snare", bar, 4, 0.34)
        add("snare", bar, 12, 0.38)
        opt(0.2 + density * 0.3, "openhat", bar, 14, 0.2, 0.04)
        opt(0.2 + variation * 0.3, "tom", bar, 6, 0.4, 0.05)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("rim", bar, 10, 0.32)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.2 + i * 0.05)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.16 + i * 0.04)
      for (const s of [2, 6, 10, 14]) opt(0.25 + density * 0.3, "kick", lastBar, s, 0.4, 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.18 + variation * 0.4) {
        add("tom", lastBar, 12, 0.42)
        add("tom", lastBar, 14, 0.38)
        add("rim", lastBar, 15, 0.36)
      }
    }
  } else if (style === "bazaar") {
    algorithm = "Базарный ручной грув"
    lead = "Бочка на 1-й доле, ручные томы и рим на 2 и 4, шейкер 8-ми и 16-ми, редкий клэп"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.74)
      opt(0.25 + density * 0.3, "kick", bar, 8, 0.56, 0.05)
      add("tom", bar, 6, 0.44 + variation * 0.06)
      add("tom", bar, 10, 0.5 + variation * 0.06)
      opt(0.25 + variation * 0.3, "tom", bar, 14, 0.4, 0.05)
      add("rim", bar, 4, 0.3 + variation * 0.06)
      opt(0.2 + density * 0.25, "rim", bar, 12, 0.3, 0.05)
      for (const s of [0, 2, 4, 6, 8, 10, 12, 14]) opt(0.2 + density * 0.45, "shaker", bar, s, 0.13, 0.04)
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) opt(density * 0.2, "shaker", bar, s, 0.1, 0.03)
      opt(0.05 + variation * 0.22, "clap", bar, 12, 0.3, 0.05)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.4)
      if (midCrashBar >= 0 && rng() < 0.4) add("crash", midCrashBar, 0, 0.3)
      for (let bar = 0; bar < bars; bar += 1) {
        add("snare", bar, 4, 0.32)
        add("snare", bar, 12, 0.36)
        add("tom", bar, 2, 0.38)
        add("tom", bar, 14, 0.44)
        opt(0.3 + density * 0.3, "rim", bar, 10, 0.32, 0.05)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.4 + variation * 0.3) add("tom", bar, 14, 0.4)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.22 + i * 0.055)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.18 + i * 0.04)
      for (const s of [2, 6, 10, 14]) opt(0.25 + density * 0.3, "kick", lastBar, s, 0.42, 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.22 + variation * 0.4) {
        add("tom", lastBar, 12, 0.44)
        add("tom", lastBar, 13, 0.48)
        add("tom", lastBar, 14, 0.42)
        add("rim", lastBar, 15, 0.34)
      }
    }
  } else if (style === "lullaby") {
    algorithm = "Колыбельное покачивание"
    lead = "Мягкая бочка на 1 и 3, тихий рим на 2 и 4, шейкер-«зыбка», без жёстких ударов"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.5)
      if (rng() < 0.2 + variation * 0.3 || isChorus) add("kick", bar, 8, 0.4 + rng() * 0.04)
      add("rim", bar, 4, 0.26 + variation * 0.06)
      add("rim", bar, 12, 0.28 + variation * 0.06)
      for (const s of [2, 6, 10, 14]) opt(0.15 + density * 0.3, "shaker", bar, s, 0.1, 0.04)
      for (const s of [6, 14]) opt(0.08 + density * 0.22, "hat", bar, s, 0.12, 0.04)
      opt(0.03 + variation * 0.2, "tom", bar, 14, 0.24, 0.05)
      opt(0.02 + density * 0.06, "clap", bar, 12, 0.2, 0.04)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.22)
      if (midCrashBar >= 0 && rng() < 0.3) add("crash", midCrashBar, 0, 0.18)
      for (let bar = 0; bar < bars; bar += 1) {
        add("snare", bar, 4, 0.2)
        add("snare", bar, 12, 0.22)
        for (const s of [6, 14]) opt(0.2 + density * 0.25, "openhat", bar, s, 0.14, 0.04)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.3 + variation * 0.25) add("tom", bar, 14, 0.26)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.1 + i * 0.03)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.08 + i * 0.02)
      for (const s of [2, 6, 10, 14]) opt(0.2 + density * 0.3, "kick", lastBar, s, 0.32, 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.1 + variation * 0.28) {
        add("tom", lastBar, 12, 0.26)
        add("tom", lastBar, 14, 0.24)
      }
    }
  } else if (style === "cyber") {
    algorithm = "Индустриальный глитч-грув"
    lead = "Жёсткая бочка, металлический снейр на 2 и 4, рваные 16-е хэты и индустриальные томы"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.84)
      add("kick", bar, 8, 0.76)
      opt(0.2 + density * 0.4, "kick", bar, 6, 0.6, 0.05)
      opt(0.1 + variation * 0.35, "kick", bar, 14, 0.56, 0.05)
      add("snare", bar, 4, 0.74 + variation * 0.08)
      add("snare", bar, 12, 0.78 + variation * 0.08)
      for (const s of [2, 6, 10, 14]) opt(0.25 + density * 0.4, "hat", bar, s, 0.16, 0.05)
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) opt(density * 0.4, "hat", bar, s, 0.12, 0.04)
      opt(0.1 + density * 0.28, "openhat", bar, 10, 0.24, 0.05)
      opt(0.04 + variation * 0.24, "clap", bar, 12, 0.44, 0.05)
      opt(0.05 + variation * 0.24, "tom", bar, 14, 0.4, 0.05)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.5)
      if (midCrashBar >= 0 && rng() < 0.45) add("crash", midCrashBar, 0, 0.4)
      for (let bar = 0; bar < bars; bar += 1) {
        add("clap", bar, 4, 0.5)
        add("clap", bar, 12, 0.54)
        opt(0.25 + density * 0.3, "tom", bar, 10, 0.46, 0.05)
        opt(0.25 + density * 0.3, "snare", bar, 15, 0.32, 0.05)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.35 + variation * 0.3) add("tom", bar, 10, 0.42)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.24 + i * 0.065)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.2 + i * 0.04)
      for (const s of [2, 6, 10, 14]) opt(0.25 + density * 0.35, "kick", lastBar, s, 0.44, 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.2 + variation * 0.4) {
        add("tom", lastBar, 12, 0.44)
        add("tom", lastBar, 13, 0.48)
        add("snare", lastBar, 14, 0.56)
        add("snare", lastBar, 15, 0.62)
      }
    }
  } else if (style === "orchestra") {
    algorithm = "Оркестровая увертюра: литавры и тарелки"
    lead = "Литавры-бочка на 1 и 3, снейр/малый барабан на 2 и 4, томы, тарелки-хэты и крэш"
    for (let bar = 0; bar < bars; bar += 1) {
      add("kick", bar, 0, 0.8)
      if (rng() < 0.3 + density * 0.3 || isChorus) add("kick", bar, 8, 0.62 + rng() * 0.05)
      opt(0.2 + density * 0.3, "kick", bar, 12, 0.56, 0.05)
      add("snare", bar, 4, 0.62 + variation * 0.06)
      add("snare", bar, 12, 0.68 + variation * 0.06)
      add("tom", bar, 10, 0.42 + variation * 0.05)
      opt(0.25 + density * 0.3, "tom", bar, 14, 0.46, 0.05)
      for (const s of [0, 2, 4, 6, 8, 10, 12, 14]) opt(0.15 + density * 0.3, "hat", bar, s, 0.17, 0.05)
      for (const s of [1, 3, 5, 7, 9, 11, 13, 15]) opt(density * 0.12, "hat", bar, s, 0.12, 0.04)
      opt(0.06 + variation * 0.24, "clap", bar, 12, 0.34, 0.05)
    }
    if (isChorus) {
      add("crash", 0, 0, 0.5)
      if (midCrashBar >= 0 && rng() < 0.5) add("crash", midCrashBar, 0, 0.42)
      for (let bar = 0; bar < bars; bar += 1) {
        add("tom", bar, 14, 0.5)
        opt(0.3 + density * 0.3, "tom", bar, 6, 0.44, 0.05)
        opt(0.2 + variation * 0.3, "openhat", bar, 14, 0.2, 0.04)
      }
    }
    if (isBridge) {
      for (let bar = 0; bar < bars; bar += 1) {
        if (rng() < 0.4 + variation * 0.3) add("tom", bar, 14, 0.4)
      }
    }
    if (isBuild) {
      for (let i = 0; i < 8; i += 1) add("snare", lastBar, 8 + i, 0.24 + i * 0.06)
      if (bars >= 4) for (let i = 0; i < 4; i += 1) add("snare", lastBar - 1, 12 + i, 0.2 + i * 0.04)
      for (const s of [2, 6, 10, 14]) opt(0.25 + density * 0.35, "kick", lastBar, s, 0.44, 0.04)
    } else if (!isQuiet) {
      if (rng() < 0.2 + variation * 0.4) {
        add("tom", lastBar, 12, 0.44)
        add("tom", lastBar, 13, 0.48)
        add("snare", lastBar, 14, 0.6)
        add("snare", lastBar, 15, 0.66)
      }
    }
  }

  const events = Array.from(map.values())
  const count = (name) => events.filter((e) => e.drum === name).length
  const notes = []
  if (isBuild) notes.push(
    style === "cavern"
      ? "в «Разгоне» к концу нарастает том-ролл"
      : style === "cosmos" || style === "tundra"
        ? "в «Разгоне» к концу нарастает мягкий ролл"
        : style === "festival"
          ? "в «Разгоне» к концу нарастают хлопки и снейр-ролл"
          : "в «Разгоне» к концу нарастает снейр-ролл"
  )
  if (isChorus) notes.push(
    style === "noir"
      ? "припев полнее: крэш, щётки на 2 и 4, открытые хэты"
      : style === "cavern"
        ? "припев полнее: крэш и низкие томы"
        : style === "festival"
          ? "припев полнее: крэш, хлопки и открытые хэты"
          : style === "cosmos"
            ? "припев полнее: крэш, мягкие хлопки и редкие томы"
            : style === "tundra"
              ? "припев полнее: крэш, мягкие удары и шейкер"
              : "припев полнее: крэш, снейр на 2 и 4, открытые хэты"
  )
  if (isQuiet) notes.push("вступление/финал — только базовый грув")
  if (isBridge) notes.push("бридж облегчён: редкие томы")
  const summary =
    `${lead}. Плотность ${fmt2(density)} добавила украшения (хэтов и открытых хэтов: ${count("hat") + count("openhat")}, шейкеров: ${count("shaker")}); ` +
    `вариация ${fmt2(variation)} — синкопы и филлы (томов: ${count("tom")}). ${notes.join("; ")}${notes.length ? "." : ""} Всего ${events.length} ударов.`
  return { events, info: { algorithm, summary } }
}

// ────────────────────────────────────────────────────────────────────────────
//  Бас
// ────────────────────────────────────────────────────────────────────────────

const BASS_STYLES = {
  night: {
    variants: [
      [0, 4, 8, 12],
      [0, 2, 4, 8, 10, 12],
      [0, 4, 6, 8, 12],
      [0, 2, 4, 8, 12],
      [0, 3, 4, 8, 11, 12],
    ],
    extras: [1, 3, 5, 7, 9, 11, 13, 15],
    extraP: (d) => clamp((d - 0.35) * 0.75, 0, 0.65),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [7, 15],
    syncP: (v) => clamp(v * 0.4, 0, 0.55),
    octaveSteps: [6, 14],
    thirdSteps: [],
    octaveProb: (v) => 0.1 + v * 0.5,
    passProb: (v) => 0.07 + v * 0.3,
    dur: 0.46,
    vel: 0.8,
  },
  forest: {
    variants: [
      [0, 8],
      [0, 4, 8, 12],
      [0, 6, 8, 12],
      [0, 8, 11, 14],
      [0, 4, 8, 10, 14],
    ],
    extras: [2, 4, 6, 10, 12, 14],
    extraP: (d) => clamp((d - 0.34) * 0.8, 0, 0.7),
    pickups: [3, 7, 11, 15],
    pickupP: (d, v) => clamp((d - 0.48) * 0.7 + v * 0.12, 0, 0.55),
    syncSteps: [6, 11],
    syncP: (v) => clamp((v - 0.2) * 0.55, 0, 0.5),
    octaveSteps: [8, 10, 14],
    thirdSteps: [7, 15],
    octaveProb: (v) => 0.08 + v * 0.42,
    passProb: (v) => 0.1 + v * 0.36,
    dur: 1.6,
    vel: 0.68,
  },
  battle: {
    variants: [
      [0, 4, 8, 12],
      [0, 2, 4, 8, 10, 12],
      [0, 4, 6, 8, 12],
      [0, 2, 4, 8, 12],
      [0, 3, 4, 8, 12],
    ],
    extras: [1, 3, 5, 7, 9, 11, 13, 15],
    extraP: (d) => clamp((d - 0.52) * 0.65, 0, 0.65),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [7, 15],
    syncP: (v) => clamp(v * 0.2, 0, 0.5),
    octaveSteps: [6, 14],
    thirdSteps: [],
    octaveProb: (v) => 0.12 + v * 0.5,
    passProb: (v) => 0.07 + v * 0.3,
    dur: 0.46,
    vel: 0.82,
  },
  cosmos: {
    variants: [
      [0, 8],
      [0, 8, 14],
      [0, 6, 8],
      [0, 8, 12],
      [0, 10, 12],
    ],
    extras: [4, 12],
    extraP: (d) => clamp((d - 0.45) * 1.1, 0, 0.7),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [14],
    thirdSteps: [],
    octaveProb: (v) => 0.04 + v * 0.18,
    passProb: (v) => 0.04 + v * 0.16,
    dur: 2.3,
    vel: 0.7,
  },
  noir: {
    variants: [
      [0, 4, 8, 12],
      [0, 4, 8, 10, 12],
      [0, 4, 6, 8, 12],
      [0, 2, 4, 8, 12],
      [0, 4, 8, 11, 12],
    ],
    extras: [2, 6, 10, 14],
    extraP: (d) => clamp((d - 0.42) * 0.6, 0, 0.5),
    pickups: [3, 7, 11, 15],
    pickupP: (d, v) => clamp((d - 0.46) * 0.6 + v * 0.16, 0, 0.55),
    syncSteps: [7, 15],
    syncP: (v) => clamp(v * 0.3, 0, 0.4),
    octaveSteps: [8, 14],
    thirdSteps: [7, 11, 15],
    octaveProb: (v) => 0.08 + v * 0.34,
    passProb: (v) => 0.14 + v * 0.42,
    dur: 0.6,
    vel: 0.72,
  },
  cavern: {
    variants: [
      [0, 8],
      [0, 6, 8],
      [0, 8, 14],
      [0, 4, 8],
      [0, 8, 11, 14],
    ],
    extras: [4, 12],
    extraP: (d) => clamp((d - 0.45) * 1.1, 0, 0.7),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [8, 14],
    thirdSteps: [11],
    octaveProb: (v) => 0.05 + v * 0.22,
    passProb: (v) => 0.06 + v * 0.18,
    dur: 1.9,
    vel: 0.74,
  },
  festival: {
    variants: [
      [0, 2, 4, 8, 10, 12],
      [0, 4, 6, 8, 12],
      [0, 2, 4, 8, 12],
      [0, 3, 4, 8, 11, 12],
      [0, 4, 8, 10, 12],
    ],
    extras: [1, 3, 5, 7, 9, 11, 13, 15],
    extraP: (d) => clamp((d - 0.4) * 0.85, 0, 0.7),
    pickups: [7, 15],
    pickupP: (d, v) => clamp((d - 0.45) * 0.65 + v * 0.16, 0, 0.6),
    syncSteps: [6, 14],
    syncP: (v) => clamp(v * 0.32, 0, 0.45),
    octaveSteps: [6, 10, 14],
    thirdSteps: [7, 15],
    octaveProb: (v) => 0.1 + v * 0.42,
    passProb: (v) => 0.1 + v * 0.38,
    dur: 0.42,
    vel: 0.82,
  },
  tundra: {
    variants: [
      [0, 8],
      [0, 4, 8],
      [0, 8, 12],
      [0, 6, 8, 14],
      [0, 10, 12],
    ],
    extras: [4, 12, 14],
    extraP: (d) => clamp((d - 0.45) * 1.1, 0, 0.7),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [8, 14],
    thirdSteps: [],
    octaveProb: (v) => 0.05 + v * 0.22,
    passProb: (v) => 0.05 + v * 0.18,
    dur: 1.85,
    vel: 0.68,
  },
  ice: {
    variants: [[0, 8], [0, 8, 12], [0, 6, 8], [0, 8, 14], [0, 4, 8]],
    extras: [4, 12],
    extraP: (d) => clamp((d - 0.45) * 1.1, 0, 0.7),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [8, 14],
    thirdSteps: [],
    octaveProb: (v) => 0.05 + v * 0.2,
    passProb: (v) => 0.05 + v * 0.2,
    dur: 1.8,
    vel: 0.66,
    varVel: 0.08,
  },
  arcade: {
    variants: [[0, 2, 4, 8, 10, 12], [0, 4, 6, 8, 12], [0, 2, 4, 8, 12], [0, 3, 4, 8, 11, 12], [0, 4, 8, 10, 14]],
    extras: [1, 3, 5, 7, 9, 11, 13, 15],
    extraP: (d) => clamp((d - 0.4) * 0.85, 0, 0.7),
    pickups: [7, 15],
    pickupP: (d, v) => clamp((d - 0.45) * 0.65 + v * 0.16, 0, 0.6),
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [6, 10, 14],
    thirdSteps: [7, 15],
    octaveProb: (v) => 0.1 + v * 0.4,
    passProb: (v) => 0.08 + v * 0.34,
    dur: 0.42,
    vel: 0.82,
    varVel: 0.06,
  },
  western: {
    variants: [[0, 2, 4, 8, 10, 12], [0, 3, 4, 8, 11, 12], [0, 2, 4, 6, 8, 12], [0, 4, 6, 8, 10, 12], [0, 2, 4, 8, 12]],
    extras: [1, 3, 5, 7, 9, 11, 13, 15],
    extraP: (d) => clamp((d - 0.44) * 0.8, 0, 0.65),
    pickups: [3, 7, 11, 15],
    pickupP: (d, v) => clamp((d - 0.46) * 0.6 + v * 0.16, 0, 0.55),
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [6, 14],
    thirdSteps: [7, 15],
    octaveProb: (v) => 0.08 + v * 0.36,
    passProb: (v) => 0.1 + v * 0.38,
    dur: 0.5,
    vel: 0.76,
    varVel: 0.07,
  },
  bazaar: {
    variants: [[0, 4, 8, 12], [0, 4, 6, 8, 12], [0, 2, 4, 8, 12], [0, 3, 4, 8, 10, 12], [0, 4, 8, 11, 14]],
    extras: [1, 3, 5, 7, 9, 11, 13, 15],
    extraP: (d) => clamp((d - 0.42) * 0.8, 0, 0.65),
    pickups: [2, 6, 10, 14],
    pickupP: (d, v) => clamp((d - 0.46) * 0.6 + v * 0.16, 0, 0.55),
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [8, 10, 14],
    thirdSteps: [7, 11, 15],
    octaveProb: (v) => 0.08 + v * 0.34,
    passProb: (v) => 0.1 + v * 0.36,
    dur: 0.5,
    vel: 0.74,
    varVel: 0.08,
  },
  lullaby: {
    variants: [[0, 8], [0, 8, 12], [0, 4, 8], [0, 8, 14], [0, 6, 8, 12]],
    extras: [4, 12],
    extraP: (d) => clamp((d - 0.45) * 1.1, 0, 0.6),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [8, 14],
    thirdSteps: [],
    octaveProb: (v) => 0.03 + v * 0.15,
    passProb: (v) => 0.03 + v * 0.12,
    dur: 2.2,
    vel: 0.6,
    varVel: 0.08,
  },
  cyber: {
    variants: [[0, 2, 4, 8, 10, 12], [0, 4, 6, 8, 12], [0, 2, 4, 8, 12], [0, 3, 4, 8, 11, 12], [0, 4, 8, 14]],
    extras: [1, 3, 5, 7, 9, 11, 13, 15],
    extraP: (d) => clamp((d - 0.4) * 0.9, 0, 0.75),
    pickups: [7, 15],
    pickupP: (d, v) => clamp((d - 0.45) * 0.65 + v * 0.16, 0, 0.6),
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [6, 10, 14],
    thirdSteps: [7, 15],
    octaveProb: (v) => 0.1 + v * 0.4,
    passProb: (v) => 0.1 + v * 0.38,
    dur: 0.4,
    vel: 0.84,
    varVel: 0.08,
  },
  orchestra: {
    variants: [[0, 4, 8, 12], [0, 4, 8, 10, 12], [0, 4, 6, 8, 12], [0, 2, 4, 8, 12], [0, 4, 8, 11, 12]],
    extras: [2, 6, 10, 14],
    extraP: (d) => clamp((d - 0.44) * 1.0, 0, 0.65),
    pickups: [],
    pickupP: () => 0,
    syncSteps: [6, 7, 14, 15],
    syncP: (v) => clamp(v * 0.5, 0, 0.6),
    octaveSteps: [8, 14],
    thirdSteps: [11],
    octaveProb: (v) => 0.06 + v * 0.25,
    passProb: (v) => 0.06 + v * 0.2,
    dur: 0.6,
    vel: 0.78,
    varVel: 0.08,
  },
}

const BASS_ALGORITHMS = {
  night: "Синтвейв-бас: пульс по корням",
  forest: "Лесной бас: долгие корни и проходящие",
  battle: "Боевой бас: двойной пульс по корням",
  cosmos: "Космический саб-бас: долгие корни с эхом",
  noir: "Нуар-контрабас: шагающие проходящие",
  cavern: "Пещерный бас: низкие долгие корни",
  festival: "Фестивальный бас: упругий 16-й пульс",
  tundra: "Северный бас: редкие мягкие корни",
  ice: "Ледяной бас: долгие кристальные корни",
  arcade: "Аркадный бас: быстрый 16-й пульс",
  western: "Вестерн-бас: рысящие 8-е и проходящие",
  bazaar: "Базарный бас: узорчатые проходящие",
  lullaby: "Колыбельный бас: редкие мягкие корни",
  cyber: "Кибер-бас: грязный 16-й saw-пульс",
  orchestra: "Оркестровый бас: широкие корни и терции",
}

function buildBass(g) {
  const { rng, bars, density, variation, style } = g
  const cfg = BASS_STYLES[style] || BASS_STYLES.night
  const variant = cfg.variants[Math.floor(rng() * cfg.variants.length) % cfg.variants.length]

  // Фаза 1: ритм. Число добавляемых нот считается от плотности/вариации
  // детерминированно (round), а какие именно шаги добавить — решает rng.
  // Так плотность — точный рычаг густоты: 8-е/четвертные с паузами в основе,
  // 16-е и проходящие — украшения.
  const barsSteps = []
  for (let bar = 0; bar < bars; bar += 1) {
    const set = new Set(variant)
    const addPicked = (pool, probability) => {
      const candidates = shuffleWith(rng, pool.filter((step) => !set.has(step)))
      if (!candidates.length) return
      const count = clamp(Math.round(candidates.length * probability), 0, candidates.length)
      for (const step of candidates.slice(0, count)) set.add(step)
    }
    addPicked(cfg.extras, cfg.extraP(density))
    addPicked(cfg.pickups, cfg.pickupP(density, variation))
    addPicked(cfg.syncSteps, cfg.syncP(variation))
    barsSteps.push(Array.from(set).sort((a, b) => a - b))
  }

  // Фаза 2: высоты и скорости. Все ноты — тоны текущего аккорда: корень,
  // октава, квинта или терция; на сильной доле (шаг 0) всегда корень.
  const events = []
  let octaveCount = 0
  let passingCount = 0
  for (let bar = 0; bar < bars; bar += 1) {
    const chord = g.chordAt(bar)
    const rootMidi = chord.root - 12
    const octaveMidi = rootMidi + 12
    const fifthMidi = chord.notes[2] - 12
    const thirdMidi = chord.notes[1] - 12
    for (const step of barsSteps[bar]) {
      let midi = rootMidi
      const a = rng()
      const b = rng()
      if (step !== 0) {
        if (cfg.octaveSteps.includes(step) && a < cfg.octaveProb(variation)) {
          midi = octaveMidi
        } else if (b < cfg.passProb(variation)) {
          midi = cfg.thirdSteps.includes(step) ? thirdMidi : fifthMidi
        }
      }
      if (midi === octaveMidi) octaveCount += 1
      else if (midi !== rootMidi) passingCount += 1
      let vel = (step === 0 ? cfg.vel + 0.06 + rng() * 0.03 : cfg.vel - 0.05 + rng() * 0.07) + (cfg.varVel || 0) * variation
      if (midi !== rootMidi) vel -= 0.03
      events.push({
        kind: "note",
        beat: r3(bar * 4 + step / 4),
        dur: cfg.dur,
        midi: Math.round(midi),
        vel: r3(clamp(vel, 0.05, 0.98)),
      })
    }
  }
  finalizeMonophonic(events, g.totalBeats, 0.05)

  const algorithm = BASS_ALGORITHMS[style] || BASS_ALGORITHMS.battle
  const summary =
    `Бас идёт за корнем аккорда на октаву ниже; начало каждого такта обязательно. Нот: ${events.length}, ` +
    `октавных скачков: ${octaveCount}, проходящих: ${passingCount}. Плотность ${fmt2(density)} добавляет ноты, ` +
    `вариация ${fmt2(variation)} — синкопы и смену высоты.`
  return { events, info: { algorithm, summary } }
}

// ────────────────────────────────────────────────────────────────────────────
//  Гармония (аккорды)
// ────────────────────────────────────────────────────────────────────────────

function chordVoicing(chord, opts) {
  const set = new Set(chord.notes)
  if (opts.seventh && Number.isFinite(chord.seventh)) set.add(chord.seventh)
  if (opts.ninth && Number.isFinite(chord.ninth)) set.add(chord.ninth)
  const notes = Array.from(set).sort((a, b) => a - b)
  if (opts.inversion) {
    const root = notes.shift()
    notes.push(root + 12)
    notes.sort((a, b) => a - b)
  }
  if (opts.octaveDouble) notes.push(chord.notes[2] + 12)
  return Array.from(new Set(notes)).sort((a, b) => a - b)
}

/**
 * Профили гармонии по стилю: базовые вероятности расширений, множитель
 * повторных взятий, длительности (обычная / с реstrike / синкопа) и подпись.
 * Для night/forest/battle значения совпадают с прежним поведением.
 */
const CHORD_STYLES = {
  night: { extBase: 0.12, vel: 1, restrikeMul: 1, durs: [3.72, 1.82, 2.58], alg: "Пэд-аккорды с 7-й ступенью" },
  forest: { extBase: 0.16, vel: 1, restrikeMul: 1, durs: [3.72, 1.82, 2.58], alg: "Тёплые аккорды с add9" },
  battle: { extBase: 0.1, vel: 1, restrikeMul: 1, durs: [3.72, 1.82, 2.58], alg: "Мощные аккорды с 7-й ступенью" },
  cosmos: { extBase: 0.3, vel: 0.9, restrikeMul: 0.55, guarantee: true, durs: [3.72, 1.82, 2.58], alg: "Просторные пэд-аккорды с add7/add9" },
  noir: { extBase: 0.24, vel: 0.82, restrikeMul: 0.85, guarantee: true, durs: [2.42, 1.42, 2.42], alg: "Приглушённое электропиано с 7-й ступенью" },
  cavern: { extBase: 0.16, vel: 0.86, restrikeMul: 0.9, guarantee: true, durs: [3.72, 1.82, 2.58], alg: "Тёмные пэд-аккорды с 7-й/9-й" },
  festival: { extBase: 0.2, vel: 1.03, restrikeMul: 1.15, guarantee: true, durs: [2.42, 1.42, 2.42], alg: "Яркие упругие аккорды с add9" },
  tundra: { extBase: 0.26, vel: 0.88, restrikeMul: 0.55, guarantee: true, durs: [3.72, 1.82, 2.58], alg: "Хрустальные пэд-аккорды с add9" },
  ice: { extBase: 0.26, vel: 0.9, restrikeMul: 0.6, guarantee: true, velVar: 0.3, durs: [3.72, 1.82, 2.58], alg: "Ледяные пэд-аккорды с add9" },
  arcade: { extBase: 0.12, vel: 1, restrikeMul: 1.1, guarantee: true, velVar: 0.3, durs: [2.42, 1.42, 2.42], alg: "Аркадные стаккато-аккорды с add9" },
  western: { extBase: 0.14, vel: 0.9, restrikeMul: 0.8, guarantee: true, velVar: 0.3, durs: [2.42, 1.42, 2.42], alg: "Щипковые аккорды с 7-й ступенью" },
  bazaar: { extBase: 0.22, vel: 0.92, restrikeMul: 0.9, guarantee: true, velVar: 0.3, durs: [2.42, 1.42, 2.42], alg: "Восточные аккорды с 7-й/9-й" },
  lullaby: { extBase: 0.18, vel: 0.78, restrikeMul: 0.5, guarantee: true, velVar: 0.3, durs: [3.72, 1.82, 2.58], alg: "Мягкие колыбельные пэд-аккорды с add9" },
  cyber: { extBase: 0.2, vel: 0.95, restrikeMul: 1.05, guarantee: true, velVar: 0.3, durs: [2.42, 1.42, 2.42], alg: "Кислотные синт-аккорды с 7-й" },
  orchestra: { extBase: 0.3, vel: 0.94, restrikeMul: 0.7, guarantee: true, velVar: 0.3, durs: [3.72, 1.82, 2.58], alg: "Оркестровые пэд-аккорды с add7/add9" },
}

function buildChords(g) {
  const { rng, bars, type, density, variation, style } = g
  const cp = CHORD_STYLES[style] || CHORD_STYLES.night
  const isChorus = type === "chorus"
  const isBuild = type === "build"
  const isQuiet = type === "intro" || type === "outro"
  const isBridge = type === "bridge"
  const isVerse = type === "verse"
  const baseVel = (isChorus ? 0.68 : isBuild ? 0.62 : isVerse ? 0.58 : isBridge ? 0.54 : 0.5) * cp.vel * (1 + (variation - 0.5) * (cp.velVar || 0))
  const canExtend = g.steps.length >= 7
  const events = []
  let extCount = 0
  let invCount = 0
  let restrikeCount = 0
  let doubleCount = 0

  for (let bar = 0; bar < bars; bar += 1) {
    const chord = g.chordAt(bar)
    const start = bar * 4
    let add7 = false
    let add9 = false
    let inv = false

    // Расширения (7-я/9-я ступень) — по стилю и вариации.
    if (canExtend) {
      const extRoll = rng()
      const extProb = clamp(
        cp.extBase +
          variation * 0.45 +
          (isChorus ? 0.08 : 0) +
          (isBuild ? 0.04 : 0) -
          (isQuiet ? 0.05 : 0),
        0,
        0.95
      )
      if (extRoll < extProb) {
        if (style === "forest") {
          add9 = true
        } else if (style === "battle") {
          add7 = true
          if (rng() < variation * 0.45) add9 = true
        } else if (style === "cosmos") {
          add7 = true
          add9 = true
        } else if (style === "noir") {
          add7 = true
          if (variation > 0.5 && rng() < 0.3) add9 = true
        } else if (style === "cavern") {
          add7 = true
          if (rng() < 0.22 + variation * 0.3) add9 = true
        } else if (style === "festival") {
          add9 = true
          if (rng() < 0.15 + variation * 0.25) add7 = true
        } else if (style === "tundra") {
          add9 = true
          if (rng() < 0.2 + variation * 0.25) add7 = true
        } else if (style === "ice") {
          add9 = true
          if (rng() < 0.15 + variation * 0.25) add7 = true
        } else if (style === "arcade") {
          add9 = true
          if (rng() < variation * 0.25) add7 = true
        } else if (style === "western") {
          add7 = true
          if (rng() < 0.1 + variation * 0.2) add9 = true
        } else if (style === "bazaar") {
          add7 = true
          if (rng() < 0.25 + variation * 0.35) add9 = true
        } else if (style === "lullaby") {
          add9 = true
          if (rng() < 0.1 + variation * 0.15) add7 = true
        } else if (style === "cyber") {
          add7 = true
          if (rng() < 0.15 + variation * 0.3) add9 = true
        } else if (style === "orchestra") {
          add7 = true
          add9 = true
        } else {
          add7 = true
          if (variation > 0.6 && rng() < 0.4) add9 = true
        }
      }
    }
    const invRoll = rng()
    inv = invRoll < variation * 0.5
    // Броски для плотности делаем всегда, чтобы высокая плотность была надмножеством.
    const restrikeRoll = rng()
    const doubleRoll = rng()
    const syncRoll = rng()
    const restrikeBase = clamp(clamp((density - 0.46) * 0.65 + (isChorus ? 0.05 : 0), 0, 0.7) * cp.restrikeMul, 0, 0.9)
    // Новые стили: на высокой плотности в припеве хотя бы один такт гарантированно
    // переигрывает аккорд — плотность строго добавляет ноты. Старые стили не затронуты.
    const restrike = restrikeRoll < restrikeBase || (cp.guarantee === true && isChorus && density >= 0.8 && bar === 0)
    const octaveDouble = doubleRoll < clamp((density - 0.56) * 0.75 + (isChorus ? 0.04 : 0), 0, 0.65)
    // Синкопированное повторное взятие (2.5) — только при высокой вариации;
    // первый удар тогда тянется до 2.58, чтобы сильная доля 2 не осталась пустой.
    const late = restrike && variation > 0.65 && syncRoll < 0.35

    const notes = chordVoicing(chord, { seventh: add7, ninth: add9, inversion: inv, octaveDouble })
    const extNotes = new Set([chord.seventh, chord.ninth].filter((n) => Number.isFinite(n)))
    const isRoot = (m) => m === chord.root || m === chord.root + 12

    if (add7 || add9) extCount += 1
    if (inv) invCount += 1
    if (octaveDouble) doubleCount += 1

    const firstDur = restrike ? (late ? cp.durs[2] : cp.durs[1]) : cp.durs[0]
    for (const midi of notes) {
      const vel = baseVel * (extNotes.has(midi) ? 0.88 : 1) + (isRoot(midi) ? 0.03 : 0)
      events.push({ kind: "note", beat: r3(start), dur: firstDur, midi, vel: r3(clamp(vel, 0.05, 1)) })
    }
    if (restrike) {
      restrikeCount += 1
      const secondBeat = start + (late ? 2.5 : 2)
      const secondDur = Math.max(0.5, 4 - (secondBeat - start) - 0.2)
      for (const midi of notes) {
        const vel = baseVel * 0.84 * (extNotes.has(midi) ? 0.88 : 1) + (isRoot(midi) ? 0.02 : 0)
        events.push({ kind: "note", beat: r3(secondBeat), dur: r3(secondDur), midi, vel: r3(clamp(vel, 0.05, 1)) })
      }
    }
  }

  const styleAlg = !canExtend ? "Открытые аккорды по ступеням лада" : cp.alg
  const algorithm = styleAlg + " · по такту"
  const summary =
    `Каждый такт — аккорд из buildChord: трезвучие звучит на сильной доле; расширенных аккордов: ${extCount}. ` +
    `Плотность ${fmt2(density)} добавила повторные взятия (${restrikeCount}) и октавные удвоения (${doubleCount}), ` +
    `вариация ${fmt2(variation)} — обращения (${invCount}). Всего ${events.length} нот.`
  return { events, info: { algorithm, summary } }
}

// ────────────────────────────────────────────────────────────────────────────
//  Арпеджио
// ────────────────────────────────────────────────────────────────────────────

const ARP_PATTERNS = {
  updown: [0, 1, 2, 3, 4, 5, 4, 3, 2, 1],
  up: [0, 1, 2, 3, 4, 5],
  wave: [0, 2, 4, 5, 3, 1],
  harp: [0, 2, 4, 1, 3, 5],
  pump: [0, 2, 4, 5, 3, 1],
  skip: [0, 2, 1, 3, 2, 4, 3, 5, 4, 2],
  down: [5, 4, 3, 2, 1, 0],
}
const ARP_MODE_LABELS = {
  updown: "вверх-вниз",
  up: "вверх",
  wave: "волна",
  harp: "арфа",
  pump: "насос",
  skip: "зигзаг",
  down: "вниз",
}
const ARP_STYLES = {
  night: {
    modes: ["updown", "wave", "up", "skip"],
    grid: "16-е",
    dur: 0.27,
    vel: 0.62,
    forest: false,
    prob: (d, chorus) => clamp(0.04 + d * 0.52 + (chorus ? 0.17 : 0), 0.08, 0.97),
  },
  forest: {
    modes: ["harp", "updown", "wave", "up"],
    grid: "8-е и 16-е",
    dur: 0.46,
    vel: 0.56,
    forest: true,
    prob: () => 0.6,
  },
  battle: {
    modes: ["updown", "pump", "up", "wave"],
    grid: "16-е",
    dur: 0.24,
    vel: 0.67,
    forest: false,
    prob: (d, chorus) => clamp(0.04 + d * 0.5 + (chorus ? 0.16 : 0), 0.08, 0.97),
  },
  cosmos: {
    modes: ["harp", "wave", "skip", "up"],
    grid: "16-е, мерцание",
    dur: 0.5,
    vel: 0.54,
    forest: false,
    prob: (d, chorus) => clamp(0.02 + d * 0.38 + (chorus ? 0.1 : 0), 0.05, 0.8),
  },
  noir: {
    modes: ["up", "wave", "down", "skip"],
    grid: "8-е, короткий дилей",
    dur: 0.36,
    vel: 0.52,
    forest: true,
    prob: () => 0.6,
  },
  cavern: {
    modes: ["down", "wave", "skip", "harp"],
    grid: "редкие 16-е, капли",
    dur: 0.72,
    vel: 0.5,
    forest: false,
    prob: (d, chorus) => clamp(0.02 + d * 0.3 + (chorus ? 0.08 : 0), 0.04, 0.7),
  },
  festival: {
    modes: ["updown", "pump", "up", "skip", "wave"],
    grid: "16-е, плаки",
    dur: 0.24,
    vel: 0.68,
    forest: false,
    prob: (d, chorus) => clamp(0.06 + d * 0.55 + (chorus ? 0.14 : 0), 0.1, 0.95),
  },
  tundra: {
    modes: ["up", "harp", "wave", "down"],
    grid: "8-е, кристаллы",
    dur: 0.62,
    vel: 0.5,
    forest: true,
    prob: () => 0.6,
  },
  ice: {
    modes: ["harp", "up", "wave", "down"],
    grid: "8-е, кристаллы",
    dur: 0.62,
    vel: 0.5,
    forest: true,
    prob: () => 0.6,
    varVel: 0.05,
  },
  arcade: {
    modes: ["up", "updown", "pump", "skip"],
    grid: "16-е, аркада",
    dur: 0.22,
    vel: 0.64,
    forest: false,
    prob: (d, chorus) => clamp(0.06 + d * 0.56 + (chorus ? 0.14 : 0), 0.1, 0.95),
    varVel: 0.05,
  },
  western: {
    modes: ["harp", "updown", "wave", "up"],
    grid: "8-е, щипок",
    dur: 0.4,
    vel: 0.54,
    forest: true,
    prob: () => 0.6,
    varVel: 0.05,
  },
  bazaar: {
    modes: ["skip", "wave", "harp", "updown"],
    grid: "16-е, орнамент",
    dur: 0.34,
    vel: 0.58,
    forest: false,
    prob: (d, chorus) => clamp(0.04 + d * 0.46 + (chorus ? 0.12 : 0), 0.08, 0.9),
    varVel: 0.05,
  },
  lullaby: {
    modes: ["up", "harp", "wave", "down"],
    grid: "8-е, шкатулка",
    dur: 0.7,
    vel: 0.46,
    forest: true,
    prob: () => 0.6,
    varVel: 0.05,
  },
  cyber: {
    modes: ["pump", "skip", "up", "wave", "updown"],
    grid: "16-е, глитч",
    dur: 0.2,
    vel: 0.62,
    forest: false,
    prob: (d, chorus) => clamp(0.08 + d * 0.58 + (chorus ? 0.14 : 0), 0.1, 0.96),
    varVel: 0.05,
  },
  orchestra: {
    modes: ["updown", "up", "wave", "harp"],
    grid: "8-е и 16-е, струны",
    dur: 0.42,
    vel: 0.56,
    forest: true,
    prob: () => 0.6,
    varVel: 0.05,
  },
}

/** Три тона аккорда, поднятые в диапазон [lo, hi] (ширина 12), по возрастанию. */
function liftChordTones(chord, lo, hi) {
  return chord.notes.map((n) => fitOctave(n, lo, hi)).sort((a, b) => a - b)
}

/** Перемешать копию списка (Fisher–Yates); rng детерминирован. */
function shuffleWith(rng, list) {
  const arr = list.slice()
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

function buildArp(g) {
  const { rng, bars, type, density, variation, style } = g
  const cfg = ARP_STYLES[style] || ARP_STYLES.night
  const isChorus = type === "chorus"
  const isBuild = type === "build"
  const isVerse = type === "verse"
  const isBridge = type === "bridge"

  // Направление: при низкой вариации — базовое, при высокой — случайный
  // рисунок из списка (вверх-вниз, волна, вверх, зигзаг/насос/арфа).
  const modeRoll = rng()
  const mode = variation < 0.35 ? cfg.modes[0] : cfg.modes[Math.floor(modeRoll * cfg.modes.length) % cfg.modes.length]
  const pattern = ARP_PATTERNS[mode] || ARP_PATTERNS.updown
  const shiftRoll = rng()
  const startShift = variation > 0.5 ? Math.floor(shiftRoll * pattern.length) % pattern.length : 0

  // Фаза 1: число нот в такте задаётся плотностью детерминированно
  // (round(16·p) — без случайного разброса), а какие именно шаги звучат —
  // случайно. Так плотность — точный рычаг густоты, а рисунок остаётся живым.
  const pEven = clamp(0.32 + density * 0.4 + (isChorus ? 0.1 : 0), 0.15, 0.97)
  const pOdd = clamp((density - 0.48) * 0.8 + (isChorus ? 0.1 : 0), 0, 0.7)
  const barsOnsets = []
  for (let bar = 0; bar < bars; bar += 1) {
    const onsets = []
    // В «Разгоне» арпеджио постепенно набирает густоту (к концу — как в припеве).
    const buildBase = isBuild ? -0.06 : 0
    const buildRamp = isBuild ? (bar / bars) * 0.12 : 0
    if (cfg.forest) {
      const kEven = clamp(Math.round(8 * Math.min(0.97, Math.max(0.05, pEven + buildBase + buildRamp))), 1, 8)
      const kOdd = clamp(Math.round(8 * pOdd), 0, 8)
      onsets.push(0, ...shuffleWith(rng, [2, 4, 6, 8, 10, 12, 14]).slice(0, kEven - 1))
      onsets.push(...shuffleWith(rng, [1, 3, 5, 7, 9, 11, 13, 15]).slice(0, kOdd))
    } else {
      const k = clamp(Math.round(16 * (cfg.prob(density, isChorus) + buildBase + buildRamp)), 1, 16)
      onsets.push(0, ...shuffleWith(rng, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]).slice(0, k - 1))
    }
    onsets.sort((a, b) => a - b)
    barsOnsets.push(onsets)
  }

  // Фаза 2: высоты по лестнице из двух октав тонов аккорда.
  const events = []
  let seq = 0
  let lifted = 0
  const baseVel = cfg.vel + (isChorus ? 0.05 : isBuild ? 0.02 : isVerse ? 0 : isBridge ? -0.02 : -0.08) + (cfg.varVel || 0) * variation
  for (let bar = 0; bar < bars; bar += 1) {
    const chord = g.chordAt(bar)
    const low = liftChordTones(chord, g.tonic + 12, g.tonic + 24)
    const ladder = low.concat(low.map((n) => n + 12))
    for (const step of barsOnsets[bar]) {
      const pos = (seq + startShift) % pattern.length
      const idx = pattern[pos] % ladder.length
      let midi = ladder[idx]
      const liftRoll = rng()
      const liftP = 0.05 + variation * 0.28
      let wasLifted = false
      if (liftRoll < liftP && midi + 12 <= g.tonic + 36) {
        midi += 12
        wasLifted = true
        lifted += 1
      }
      const beat = bar * 4 + step / 4
      const vRoll = rng()
      const vel = clamp(baseVel + (step % 4 === 0 ? 0.05 : 0) + vRoll * 0.05 - (wasLifted ? 0.03 : 0), 0.05, 0.95)
      events.push({ kind: "note", beat: r3(beat), dur: cfg.dur, midi, vel: r3(vel) })
      seq += 1
    }
  }
  finalizeMonophonic(events, g.totalBeats, 0.04)

  const algorithm = `Арпеджио «${ARP_MODE_LABELS[mode] || mode}» · ${cfg.grid}`
  const summary =
    `Арпеджио идёт по тонам аккорда (${cfg.grid} доли), без наложений; нот: ${events.length}, ` +
    `октавных скачков: ${lifted}. Плотность ${fmt2(density)} задаёт частоту и паузы, ` +
    `вариация ${fmt2(variation)} — направление и октаву.`
  return { events, info: { algorithm, summary } }
}

// ────────────────────────────────────────────────────────────────────────────
//  Мелодия
// ────────────────────────────────────────────────────────────────────────────

const MELODY_CONTOURS = {
  arch: [0.34, 0.68, 0.6, 0.42],
  rise: [0.24, 0.44, 0.6, 0.54],
  fall: [0.72, 0.62, 0.48, 0.34],
  wave: [0.4, 0.7, 0.36, 0.56],
  skip: [0.3, 0.64, 0.42, 0.58],
  high: [0.52, 0.78, 0.66, 0.42],
}
const MELODY_CONTOUR_KEYS = Object.keys(MELODY_CONTOURS)
const MELODY_WEAK_BEATS = [0.5, 1, 1.5, 2.5, 3, 3.5, 4.5, 5, 5.5]
const MELODY_ANCHOR_BEATS = [0, 2, 4, 6]

/**
 * Профили мелодии по стилю. Значения MELODY_DEFAULTS в точности повторяют
 * прежнее поведение night/forest/battle (те же числа, тот же порядок rng).
 */
const MELODY_DEFAULTS = {
  registerBase: 12,
  registerMax: 26,
  contours: null,
  plan: null,
  weakProbBase: 0.12,
  weakProbDensity: 0.68,
  weakProbVariation: 0.06,
  weakProbChorus: 0.05,
  pickupStart: 0.12,
  pickupVar: 0.75,
  pickupChorus: 0.04,
  pickupMax: 0.7,
  durMin: 0.08,
  durMax: 1.9,
  anchorVel: 0.7,
  anchorVelRoll: 0.08,
  anchorLastBonus: 0.05,
  weakVel: 0.58,
  weakVelRoll: 0.1,
  pickupVel: 0.52,
  pickupVelRoll: 0.08,
  varVelLift: 0,
  typeOffsets: { chorus: 0.04, build: 0.01, verse: 0, bridge: -0.02, quiet: -0.05 },
}

const MELODY_STYLES = {
  cosmos: {
    ...MELODY_DEFAULTS,
    weakProbBase: 0.1,
    weakProbDensity: 0.46,
    weakProbVariation: 0.05,
    weakProbChorus: 0.04,
    pickupStart: 0.22,
    pickupVar: 0.55,
    pickupChorus: 0.02,
    pickupMax: 0.5,
    durMax: 3,
    anchorVel: 0.62,
    anchorVelRoll: 0.07,
    anchorLastBonus: 0.04,
    weakVel: 0.52,
    weakVelRoll: 0.08,
    pickupVel: 0.47,
    pickupVelRoll: 0.06,
    typeOffsets: { chorus: 0.02, build: 0, verse: -0.01, bridge: -0.02, quiet: -0.04 },
    contours: ["arch", "wave", "fall", "rise"],
  },
  noir: {
    ...MELODY_DEFAULTS,
    registerMax: 22,
    weakProbBase: 0.08,
    weakProbDensity: 0.52,
    weakProbVariation: 0.04,
    weakProbChorus: 0.03,
    pickupStart: 0.25,
    pickupVar: 0.5,
    pickupChorus: 0.02,
    pickupMax: 0.45,
    durMax: 1.2,
    anchorVel: 0.62,
    anchorVelRoll: 0.06,
    anchorLastBonus: 0.04,
    weakVel: 0.5,
    weakVelRoll: 0.07,
    pickupVel: 0.46,
    pickupVelRoll: 0.06,
    typeOffsets: { chorus: 0.02, build: 0.01, verse: 0, bridge: -0.02, quiet: -0.04 },
    contours: ["fall", "arch", "wave", "skip"],
  },
  cavern: {
    ...MELODY_DEFAULTS,
    registerMax: 22,
    weakProbBase: 0.08,
    weakProbDensity: 0.44,
    weakProbVariation: 0.07,
    weakProbChorus: 0.04,
    pickupStart: 0.3,
    pickupVar: 0.45,
    pickupChorus: 0.02,
    pickupMax: 0.45,
    durMax: 2.4,
    anchorVel: 0.6,
    anchorVelRoll: 0.06,
    anchorLastBonus: 0.04,
    weakVel: 0.5,
    weakVelRoll: 0.08,
    pickupVel: 0.45,
    pickupVelRoll: 0.06,
    typeOffsets: { chorus: 0.02, build: 0, verse: -0.01, bridge: -0.02, quiet: -0.04 },
    contours: ["arch", "fall", "wave", "rise"],
  },
  festival: {
    ...MELODY_DEFAULTS,
    registerMax: 26,
    weakProbBase: 0.12,
    weakProbDensity: 0.66,
    weakProbVariation: 0.05,
    weakProbChorus: 0.06,
    pickupStart: 0.12,
    pickupVar: 0.72,
    pickupChorus: 0.04,
    pickupMax: 0.75,
    durMax: 1.2,
    anchorVel: 0.74,
    anchorVelRoll: 0.08,
    anchorLastBonus: 0.05,
    weakVel: 0.62,
    weakVelRoll: 0.1,
    pickupVel: 0.56,
    pickupVelRoll: 0.08,
    typeOffsets: { chorus: 0.05, build: 0.02, verse: 0.01, bridge: -0.01, quiet: -0.04 },
    contours: ["rise", "wave", "high", "skip"],
  },
  tundra: {
    ...MELODY_DEFAULTS,
    registerBase: 12,
    registerMax: 26,
    weakProbBase: 0.07,
    weakProbDensity: 0.4,
    weakProbVariation: 0.05,
    weakProbChorus: 0.03,
    pickupStart: 0.28,
    pickupVar: 0.5,
    pickupChorus: 0.02,
    pickupMax: 0.45,
    durMax: 2,
    anchorVel: 0.58,
    anchorVelRoll: 0.06,
    anchorLastBonus: 0.04,
    weakVel: 0.48,
    weakVelRoll: 0.07,
    pickupVel: 0.44,
    pickupVelRoll: 0.05,
    typeOffsets: { chorus: 0.02, build: 0.01, verse: 0, bridge: -0.02, quiet: -0.04 },
    contours: ["wave", "high", "fall", "arch"],
  },
  ice: {
    ...MELODY_DEFAULTS,
    weakProbBase: 0.07, weakProbDensity: 0.4, weakProbVariation: 0.05, weakProbChorus: 0.04,
    pickupStart: 0.28, pickupVar: 0.5, pickupChorus: 0.02, pickupMax: 0.45,
    durMax: 2.2, anchorVel: 0.56, anchorVelRoll: 0.06, anchorLastBonus: 0.04,
    weakVel: 0.48, weakVelRoll: 0.07, pickupVel: 0.44, pickupVelRoll: 0.05,
    typeOffsets: { chorus: 0.02, build: 0.01, verse: 0, bridge: -0.02, quiet: -0.04 },
    contours: ["wave", "high", "fall", "arch"], varVelLift: 0.06,
  },
  arcade: {
    ...MELODY_DEFAULTS,
    weakProbBase: 0.16, weakProbDensity: 0.74, weakProbVariation: 0.06, weakProbChorus: 0.07,
    pickupStart: 0.09, pickupVar: 0.8, pickupChorus: 0.05, pickupMax: 0.75,
    durMax: 1.2, anchorVel: 0.74, anchorVelRoll: 0.08, anchorLastBonus: 0.05,
    weakVel: 0.62, weakVelRoll: 0.1, pickupVel: 0.56, pickupVelRoll: 0.08,
    typeOffsets: { chorus: 0.05, build: 0.02, verse: 0.01, bridge: -0.01, quiet: -0.04 },
    contours: ["rise", "wave", "high", "skip"], varVelLift: 0.06,
  },
  western: {
    ...MELODY_DEFAULTS,
    weakProbBase: 0.1, weakProbDensity: 0.55, weakProbVariation: 0.06, weakProbChorus: 0.05,
    pickupStart: 0.18, pickupVar: 0.65, pickupChorus: 0.03, pickupMax: 0.55,
    durMax: 1.7, anchorVel: 0.66, anchorVelRoll: 0.07, anchorLastBonus: 0.05,
    weakVel: 0.55, weakVelRoll: 0.09, pickupVel: 0.5, pickupVelRoll: 0.07,
    typeOffsets: { chorus: 0.03, build: 0.01, verse: 0, bridge: -0.02, quiet: -0.04 },
    contours: ["arch", "fall", "wave", "skip"], varVelLift: 0.06,
  },
  bazaar: {
    ...MELODY_DEFAULTS,
    weakProbBase: 0.14, weakProbDensity: 0.62, weakProbVariation: 0.07, weakProbChorus: 0.06,
    pickupStart: 0.14, pickupVar: 0.7, pickupChorus: 0.04, pickupMax: 0.65,
    durMax: 1.4, anchorVel: 0.68, anchorVelRoll: 0.07, anchorLastBonus: 0.05,
    weakVel: 0.56, weakVelRoll: 0.09, pickupVel: 0.51, pickupVelRoll: 0.07,
    typeOffsets: { chorus: 0.03, build: 0.01, verse: 0, bridge: -0.02, quiet: -0.04 },
    contours: ["wave", "skip", "rise", "fall"], varVelLift: 0.06,
  },
  lullaby: {
    ...MELODY_DEFAULTS,
    registerMax: 22,
    weakProbBase: 0.06, weakProbDensity: 0.38, weakProbVariation: 0.04, weakProbChorus: 0.035,
    pickupStart: 0.3, pickupVar: 0.45, pickupChorus: 0.02, pickupMax: 0.4,
    durMax: 2, anchorVel: 0.54, anchorVelRoll: 0.05, anchorLastBonus: 0.04,
    weakVel: 0.46, weakVelRoll: 0.06, pickupVel: 0.42, pickupVelRoll: 0.05,
    typeOffsets: { chorus: 0.02, build: 0.01, verse: 0, bridge: -0.01, quiet: -0.03 },
    contours: ["fall", "arch", "wave", "rise"], varVelLift: 0.06,
  },
  cyber: {
    ...MELODY_DEFAULTS,
    weakProbBase: 0.13, weakProbDensity: 0.62, weakProbVariation: 0.07, weakProbChorus: 0.06,
    pickupStart: 0.13, pickupVar: 0.72, pickupChorus: 0.04, pickupMax: 0.68,
    durMax: 1.35, anchorVel: 0.7, anchorVelRoll: 0.08, anchorLastBonus: 0.05,
    weakVel: 0.58, weakVelRoll: 0.1, pickupVel: 0.53, pickupVelRoll: 0.08,
    typeOffsets: { chorus: 0.04, build: 0.02, verse: 0.01, bridge: -0.01, quiet: -0.04 },
    contours: ["high", "wave", "skip", "rise"], varVelLift: 0.06,
  },
  orchestra: {
    ...MELODY_DEFAULTS,
    weakProbBase: 0.1, weakProbDensity: 0.5, weakProbVariation: 0.06, weakProbChorus: 0.06,
    pickupStart: 0.2, pickupVar: 0.6, pickupChorus: 0.03, pickupMax: 0.55,
    durMax: 2, anchorVel: 0.68, anchorVelRoll: 0.07, anchorLastBonus: 0.06,
    weakVel: 0.56, weakVelRoll: 0.08, pickupVel: 0.5, pickupVelRoll: 0.07,
    typeOffsets: { chorus: 0.04, build: 0.02, verse: 0.01, bridge: -0.01, quiet: -0.04 },
    contours: ["rise", "arch", "wave", "high"], varVelLift: 0.06,
  },
}

function chordToneIndices(tones, chord) {
  const pcs = new Set(chord.notes.map(pcOf))
  const out = []
  for (let i = 0; i < tones.length; i += 1) {
    if (pcs.has(pcOf(tones[i]))) out.push(i)
  }
  return out
}

function pickNearest(cands, targetIdx, roll) {
  let bestD = Infinity
  let tied = []
  for (const c of cands) {
    const d = Math.abs(c - targetIdx)
    if (d < bestD - 1e-9) {
      bestD = d
      tied = [c]
    } else if (Math.abs(d - bestD) < 1e-9) {
      tied.push(c)
    }
  }
  const idx = Math.min(tied.length - 1, Math.max(0, Math.floor(roll * tied.length)))
  return tied[idx]
}

function nearestChordToneIndex(tones, chord, targetIdx, roll = 0) {
  const cands = chordToneIndices(tones, chord)
  if (!cands.length) return clamp(Math.round(targetIdx), 0, tones.length - 1)
  return pickNearest(cands, targetIdx, roll)
}

/** Устойчивая нота (корень или квинта) ближе всего к targetIdx; корень чуть предпочтительнее. */
function stableToneIndex(tones, chord, targetIdx, roll = 0) {
  const rootPc = pcOf(chord.notes[0])
  const fifthPc = pcOf(chord.notes[2])
  const cands = []
  for (let i = 0; i < tones.length; i += 1) {
    const pc = pcOf(tones[i])
    if (pc === rootPc || pc === fifthPc) cands.push(i)
  }
  if (!cands.length) return nearestChordToneIndex(tones, chord, targetIdx, roll)
  let bestD = Infinity
  for (const c of cands) bestD = Math.min(bestD, Math.abs(c - targetIdx))
  const near = cands.filter((c) => Math.abs(c - targetIdx) <= bestD + 0.6)
  const weights = near.map((c) => (pcOf(tones[c]) === rootPc ? 2 : 1))
  const total = weights.reduce((a, b) => a + b, 0)
  let r = roll * total
  for (let i = 0; i < near.length; i += 1) {
    r -= weights[i]
    if (r < 0) return near[i]
  }
  return near[near.length - 1]
}

function buildMelody(g) {
  const { rng, bars, type, density, variation, tonic, steps, scaleId, style } = g
  const mp = MELODY_STYLES[style] || MELODY_DEFAULTS
  const isChorus = type === "chorus"
  const isBuild = type === "build"
  const isVerse = type === "verse"
  const isBridge = type === "bridge"

  // Звукоряд мелодии: от tonic+registerBase до tonic+registerMax (у night — +12..+26).
  const tones = []
  for (let idx = 0; idx < 64; idx += 1) {
    const m = scaleStack(tonic + mp.registerBase, steps, idx)
    if (m > tonic + mp.registerMax) break
    tones.push(m)
  }
  const N = tones.length

  // План фраз: A; A A'; A A' B A''.
  const plan = mp.plan ? mp.plan(bars) : bars === 2 ? ["A"] : bars === 4 ? ["A", "A'"] : ["A", "A'", "B", "A''"]
  const contourKeys = mp.contours || MELODY_CONTOUR_KEYS
  const cRollA = rng()
  const contourA = contourKeys[Math.floor(cRollA * contourKeys.length) % contourKeys.length]
  const cRollB = rng()
  let contourB = contourKeys[Math.floor(cRollB * contourKeys.length) % contourKeys.length]
  if (contourB === contourA) contourB = contourKeys[(contourKeys.indexOf(contourA) + 2) % contourKeys.length]

  // Фаза 1: якоря на сильных долях (0, 2, 4, 6 каждой 2-тактовой фразы) —
  // только тоны аккорда; последний якорь фразы — устойчивый (корень/квинта).
  let anchorsA = null
  const phrases = []
  const phraseCount = plan.length
  for (let p = 0; p < phraseCount; p += 1) {
    const token = plan[p]
    const startBeat = p * 8
    const bar0 = p * 2
    const c0 = g.chordAt(bar0)
    const c1 = g.chordAt(bar0 + 1)
    const anchorChords = [c0, c0, c1, c1]
    let anchors
    if (token === "A" || token === "B") {
      const contour = MELODY_CONTOURS[token === "A" ? contourA : contourB]
      anchors = []
      for (let k = 0; k < 4; k += 1) {
        const h = clamp(0.5 + (contour[k] - 0.5) * (0.62 + variation * 0.62), 0, 1)
        const target = h * (N - 1)
        const roll = rng()
        if (k === 3) anchors.push(stableToneIndex(tones, anchorChords[k], target, roll))
        else anchors.push(nearestChordToneIndex(tones, anchorChords[k], target, roll))
      }
      if (token === "A") anchorsA = anchors.slice()
    } else {
      anchors = anchorsA.map((idx, k) => {
        const chord = anchorChords[k]
        const roll = rng()
        if (k === 3) return stableToneIndex(tones, chord, idx, roll)
        const pcs = new Set(chord.notes.map(pcOf))
        if (pcs.has(pcOf(tones[idx]))) return idx
        return nearestChordToneIndex(tones, chord, idx, roll)
      })
    }
    phrases.push({ token, startBeat, bar0, anchorChords, barChords: [c0, c1], anchors, onsets: null })
  }

  // Фаза 2: ритм. Сильные доли — всегда якоря; слабые 8-е и 16-е подводящие
  // ноты добавляются вероятностно (плотность → густота, вариация → подводки).
  const pWeak = clamp(mp.weakProbBase + density * mp.weakProbDensity + variation * mp.weakProbVariation + (isChorus ? mp.weakProbChorus : 0), 0, 0.96)
  const pPickup = clamp((variation - mp.pickupStart) * mp.pickupVar + (isChorus ? mp.pickupChorus : 0), 0, mp.pickupMax)
  for (const ph of phrases) {
    const onsets = MELODY_ANCHOR_BEATS.map((beat, k) => ({ beat, kind: "anchor", anchor: k }))
    for (const beat of MELODY_WEAK_BEATS) {
      const roll = rng()
      if (roll < pWeak) onsets.push({ beat, kind: "weak" })
    }
    for (let k = 1; k <= 3; k += 1) {
      const roll = rng()
      if (roll < pPickup) {
        const pb = k * 2 - 0.25
        const blocked = onsets.some((o) => o.kind !== "anchor" && o.beat > pb - 0.5 && o.beat < pb)
        if (!blocked) onsets.push({ beat: pb, kind: "pickup", anchor: k })
      }
    }
    onsets.sort((a, b) => a.beat - b.beat)
    ph.onsets = onsets
  }

  // Фаза 3: высоты слабых нот — проходящие/соседние ступени лада; ноты на
  // целых долях (1, 3, 5) — тоже тоны аккорда. Подводки ведут к якорю.
  let prevIdx = null
  for (const ph of phrases) {
    const { anchors, barChords } = ph
    for (const on of ph.onsets) {
      if (on.kind === "anchor") {
        on.idx = anchors[on.anchor]
      } else if (on.kind === "pickup") {
        const nextA = anchors[on.anchor]
        const prevA = anchors[on.anchor - 1]
        const from = prevIdx === null ? prevA : prevIdx
        let idx = nextA + (nextA >= from ? -1 : 1)
        if (idx < 0) idx = nextA + 1
        if (idx >= N) idx = nextA - 1
        on.idx = clamp(idx, 0, N - 1)
      } else {
        let k = 0
        while (k < 2 && on.beat > 2 * (k + 1)) k += 1
        const prevBeat = 2 * k
        const nextBeat = 2 * (k + 1)
        const prevA = anchors[k]
        const nextA = anchors[k + 1]
        const t = (on.beat - prevBeat) / (nextBeat - prevBeat)
        const base = prevA + (nextA - prevA) * t
        const wiggleRoll = rng()
        const chordRoll = rng()
        const slideRoll = rng()
        const spread = 0.25 + variation * 0.95
        const target = base + (wiggleRoll - 0.5) * 2 * spread
        const barIdx = on.beat >= 4 ? 1 : 0
        const isBeat = Math.abs(on.beat - Math.round(on.beat)) < 1e-9
        let idx
        if (isBeat || chordRoll < 0.1 + variation * 0.14) {
          idx = nearestChordToneIndex(tones, barChords[barIdx], target, slideRoll)
        } else if (nextA === prevA) {
          // Якоря на одной высоте — украшаем слабую долю соседней ступенью
          // (вспомогательный тон), чтобы мелодия не «залипала» на одной ноте.
          const up = prevA + 1 < N ? prevA + 1 : null
          const down = prevA - 1 >= 0 ? prevA - 1 : null
          const choices = [up, down].filter((v) => v !== null)
          if (choices.length === 2) {
            if (prevIdx === up) idx = down
            else if (prevIdx === down) idx = up
            else idx = wiggleRoll < 0.5 ? up : down
          } else {
            idx = choices.length ? choices[0] : prevA
          }
        } else {
          idx = clamp(Math.round(target), 0, N - 1)
          if (idx === prevIdx && slideRoll < 0.7) {
            const direction = nextA >= idx ? 1 : -1
            idx = clamp(idx + direction, 0, N - 1)
          }
        }
        on.idx = idx
      }
      prevIdx = on.idx
    }
  }

  // Фаза 4: события, длительности (фраза заканчивается выдержанной нотой), vel.
  const events = []
  for (const ph of phrases) {
    for (const on of ph.onsets) {
      events.push({
        kind: "note",
        beat: r3(ph.startBeat + on.beat),
        dur: 1.9,
        midi: tones[on.idx],
        vel: 0.7,
        _role: on.kind,
        _anchor: on.anchor === undefined ? -1 : on.anchor,
      })
    }
  }
  events.sort((a, b) => a.beat - b.beat)
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i]
    const next = i + 1 < events.length ? events[i + 1].beat : g.totalBeats
    const maxDur = next - e.beat - 0.05
    // Финал фразы (якорь №3) всегда выдержанный (≥1.9), даже у «коротких» стилей;
    // у остальных нот действует стилевой durMax. Для night/forest/battle cap=1.9.
    const isFinalAnchor = e._role === "anchor" && e._anchor === 3
    const durCap = isFinalAnchor ? Math.max(mp.durMax, 1.9) : mp.durMax
    e.dur = r3(Math.max(mp.durMin, Math.min(durCap, maxDur)))
  }
  let weakCount = 0
  let pickupCount = 0
  const typeOffset = isChorus
    ? mp.typeOffsets.chorus
    : isBuild
      ? mp.typeOffsets.build
      : isVerse
        ? mp.typeOffsets.verse
        : isBridge
          ? mp.typeOffsets.bridge
          : mp.typeOffsets.quiet
  for (const e of events) {
    const roll = rng()
    let vel
    if (e._role === "anchor") {
      vel = mp.anchorVel + roll * mp.anchorVelRoll + (e._anchor === 3 ? mp.anchorLastBonus : 0) + variation * (mp.varVelLift || 0)
    } else if (e._role === "weak") {
      vel = mp.weakVel + roll * mp.weakVelRoll
      weakCount += 1
    } else {
      vel = mp.pickupVel + roll * mp.pickupVelRoll
      pickupCount += 1
    }
    e.vel = r3(clamp(vel + typeOffset, 0.05, 0.95))
    delete e._role
    delete e._anchor
  }

  const tokenLabel = plan
    .map((t) => (t === "A'" ? "A′" : t === "A''" ? "A″" : t))
    .join(" → ")
  const phraseWord = plan.length === 1 ? "фраза" : "фразы"
  const scaleLabel = (SCALES[scaleId]?.label || "лад").toLowerCase()
  const algorithm = `Мелодия-мотив: ${tokenLabel}`
  const summary =
    `Мелодия в ладу «${scaleLabel}»: ${plan.length} ${phraseWord} по 2 такта (${tokenLabel}), нот: ${events.length} ` +
    `(проходящих: ${weakCount}, подводящих: ${pickupCount}). Сильные доли опираются на тоны аккордов, каждая фраза ` +
    `завершается устойчивой нотой (корень или квинта). Плотность ${fmt2(density)} меняет густоту, ` +
    `вариация ${fmt2(variation)} — контур и подводящие ноты.`
  return { events, info: { algorithm, summary } }
}

// ────────────────────────────────────────────────────────────────────────────
//  Атмосфера
// ────────────────────────────────────────────────────────────────────────────

function chimeRegister(tonic, steps) {
  const out = []
  for (let idx = 0; idx < 80; idx += 1) {
    const m = scaleStack(tonic, steps, idx)
    if (m > tonic + 36) break
    if (m >= tonic + 24 && m <= 95) out.push(m)
  }
  return out
}

/**
 * Профили атмосферы по стилю. TEXTURE_DEFAULTS повторяет прежнее поведение
 * night/forest/battle (числа и порядок rng сохранены).
 */
const TEXTURE_DEFAULTS = {
  name: null,
  p1Base: 0.1,
  p1Density: 0.22,
  p1Var: 0.14,
  p1Chorus: 0.05,
  p1Max: 0.8,
  p2Threshold: 0.55,
  p2Density: 0.6,
  p2Var: 0.08,
  p2Max: 0.5,
  chimeDurs: [1.25, 1.5, 2, 2.5],
  chimeVelBase: 0.28,
  chimeVelRoll: 0.14,
  chimeVelChorus: 0.03,
  droneBase: 0.27,
  droneRoll: 0.05,
  droneChorus: 0.03,
  airBase: 0.2,
  airRoll: 0.04,
  airBuild: 0.02,
}

const TEXTURE_STYLES = {
  cosmos: {
    ...TEXTURE_DEFAULTS,
    name: "Космические пэды: дрон, воздух и мерцающие колокольчики",
    p1Base: 0.18,
    p1Density: 0.3,
    p1Var: 0.16,
    p1Chorus: 0.08,
    p1Max: 0.9,
    p2Threshold: 0.48,
    p2Density: 0.8,
    p2Var: 0.12,
    p2Max: 0.65,
    chimeDurs: [1.5, 2, 2.5, 3.5],
    chimeVelBase: 0.3,
    chimeVelRoll: 0.1,
    droneBase: 0.25,
    droneRoll: 0.04,
    airBase: 0.24,
    airRoll: 0.04,
  },
  noir: {
    ...TEXTURE_DEFAULTS,
    name: "Нуар-дымка: тихий дрон и редкие короткие колокольчики",
    p1Base: 0.04,
    p1Density: 0.12,
    p1Var: 0.08,
    p1Chorus: 0.03,
    p2Threshold: 0.62,
    p2Density: 0.4,
    p2Var: 0.04,
    chimeDurs: [0.75, 1, 1.25, 1.5],
    chimeVelBase: 0.24,
    chimeVelRoll: 0.08,
    droneBase: 0.24,
    droneRoll: 0.04,
    airBase: 0.18,
    airRoll: 0.03,
  },
  cavern: {
    ...TEXTURE_DEFAULTS,
    name: "Пещерный гул: низкий дрон, воздух и капли-колокольчики",
    p1Base: 0.12,
    p1Density: 0.26,
    p1Var: 0.18,
    p1Chorus: 0.04,
    p2Threshold: 0.5,
    p2Density: 0.7,
    p2Var: 0.1,
    chimeDurs: [1.5, 2, 2.5, 3.5],
    chimeVelBase: 0.26,
    chimeVelRoll: 0.1,
    droneBase: 0.34,
    droneRoll: 0.05,
    airBase: 0.22,
    airRoll: 0.04,
  },
  festival: {
    ...TEXTURE_DEFAULTS,
    name: "Фестивальные искры: воздух и короткие яркие колокольчики",
    p1Base: 0.14,
    p1Density: 0.28,
    p1Var: 0.12,
    p1Chorus: 0.08,
    p2Threshold: 0.5,
    p2Density: 0.7,
    p2Var: 0.1,
    chimeDurs: [0.75, 1, 1.25, 1.5],
    chimeVelBase: 0.32,
    chimeVelRoll: 0.12,
    droneBase: 0.26,
    droneRoll: 0.05,
    airBase: 0.2,
    airRoll: 0.04,
  },
  tundra: {
    ...TEXTURE_DEFAULTS,
    name: "Сияние тундры: воздушные пэды и хрустальные колокольчики",
    p1Base: 0.16,
    p1Density: 0.26,
    p1Var: 0.16,
    p1Chorus: 0.1,
    p2Threshold: 0.52,
    p2Density: 0.6,
    p2Var: 0.12,
    chimeDurs: [1.5, 2, 2.5, 3.5],
    chimeVelBase: 0.32,
    chimeVelRoll: 0.12,
    droneBase: 0.26,
    droneRoll: 0.05,
    airBase: 0.24,
    airRoll: 0.04,
  },
  ice: {
    ...TEXTURE_DEFAULTS,
    name: "Ледяной дворец: хрустальные колокольчики и воздушные пэды",
    p1Base: 0.16, p1Density: 0.28, p1Var: 0.16, p1Chorus: 0.06, p1Max: 0.9,
    p2Threshold: 0.52, p2Density: 0.62, p2Var: 0.12, p2Max: 0.6,
    chimeDurs: [1.5, 2, 2.5, 3.5], chimeVelBase: 0.32, chimeVelRoll: 0.12, chimeVelChorus: 0.03,
    droneBase: 0.25, droneRoll: 0.05, airBase: 0.24, airRoll: 0.04,
  },
  arcade: {
    ...TEXTURE_DEFAULTS,
    name: "Аркадные искры: короткие пиксельные колокольчики",
    p1Base: 0.14, p1Density: 0.28, p1Var: 0.12, p1Chorus: 0.06,
    p2Threshold: 0.52, p2Density: 0.6, p2Var: 0.1,
    chimeDurs: [0.5, 0.75, 1, 1.25], chimeVelBase: 0.32, chimeVelRoll: 0.12, chimeVelChorus: 0.03,
    droneBase: 0.24, droneRoll: 0.04, airBase: 0.2, airRoll: 0.04,
  },
  western: {
    ...TEXTURE_DEFAULTS,
    name: "Закатное эхо: тёплый дрон и редкие щипковые колокольчики",
    p1Base: 0.1, p1Density: 0.22, p1Var: 0.14, p1Chorus: 0.05,
    p2Threshold: 0.56, p2Density: 0.55, p2Var: 0.08,
    chimeDurs: [1.25, 1.5, 2, 2.5], chimeVelBase: 0.28, chimeVelRoll: 0.12, chimeVelChorus: 0.03,
    droneBase: 0.28, droneRoll: 0.05, airBase: 0.2, airRoll: 0.04,
  },
  bazaar: {
    ...TEXTURE_DEFAULTS,
    name: "Базарный дым: дрон, воздух и звонкие колокольчики",
    p1Base: 0.14, p1Density: 0.26, p1Var: 0.16, p1Chorus: 0.05,
    p2Threshold: 0.5, p2Density: 0.65, p2Var: 0.1,
    chimeDurs: [1, 1.25, 1.5, 2], chimeVelBase: 0.3, chimeVelRoll: 0.12, chimeVelChorus: 0.03,
    droneBase: 0.32, droneRoll: 0.05, airBase: 0.22, airRoll: 0.04,
  },
  lullaby: {
    ...TEXTURE_DEFAULTS,
    name: "Колыбельная: мягкий дрон, воздух и редкие колокольчики",
    p1Base: 0.07, p1Density: 0.18, p1Var: 0.1, p1Chorus: 0.04,
    p2Threshold: 0.6, p2Density: 0.45, p2Var: 0.06,
    chimeDurs: [1.5, 2, 2.5, 3.5], chimeVelBase: 0.24, chimeVelRoll: 0.08, chimeVelChorus: 0.02,
    droneBase: 0.26, droneRoll: 0.05, airBase: 0.22, airRoll: 0.04,
  },
  cyber: {
    ...TEXTURE_DEFAULTS,
    name: "Неоновая дымка: глитч-дрон и резкие колокольчики",
    p1Base: 0.12, p1Density: 0.24, p1Var: 0.14, p1Chorus: 0.06,
    p2Threshold: 0.54, p2Density: 0.6, p2Var: 0.1,
    chimeDurs: [0.5, 0.75, 1, 1.5], chimeVelBase: 0.3, chimeVelRoll: 0.12, chimeVelChorus: 0.03,
    droneBase: 0.3, droneRoll: 0.05, airBase: 0.22, airRoll: 0.04,
  },
  orchestra: {
    ...TEXTURE_DEFAULTS,
    name: "Оркестровый зал: воздух, дрон и редкие колокольчики",
    p1Base: 0.1, p1Density: 0.22, p1Var: 0.14, p1Chorus: 0.06,
    p2Threshold: 0.56, p2Density: 0.58, p2Var: 0.08,
    chimeDurs: [1.25, 1.5, 2, 2.5], chimeVelBase: 0.28, chimeVelRoll: 0.1, chimeVelChorus: 0.03,
    droneBase: 0.28, droneRoll: 0.05, airBase: 0.24, airRoll: 0.04,
  },
}

// ────────────────────────────────────────────────────────────────────────────
//  v2.9: Перкуссия, Клавишные, Переходы/FX
// ────────────────────────────────────────────────────────────────────────────

const PERC_DEFAULTS = { lead: "conga", second: "tambourine", third: "bongo", alg: "Перкуссия: второй ритм (конга, бонго, тамбурин)" }
const PERC_STYLES = {
  battle: { lead: "conga", second: "tambourine", third: "woodblock", alg: "Боевая перкуссия: конга, тамбурин, вудблок" },
  festival: { lead: "tambourine", second: "conga", third: "bongo", alg: "Фестивальная перкуссия: тамбурин, конга, бонго" },
  ice: { lead: "clave", second: "tambourine", third: "woodblock", alg: "Ледяная перкуссия: клаве, тамбурин, вудблок" },
  arcade: { lead: "woodblock", second: "clave", third: "tambourine", alg: "Аркадная перкуссия: вудблок, клаве, тамбурин" },
  western: { lead: "clave", second: "bongo", third: "conga", alg: "Вестерн-перкуссия: клаве, бонго, конга" },
  bazaar: { lead: "conga", second: "bongo", third: "clave", alg: "Базарная перкуссия: конга, бонго, клаве" },
  cyber: { lead: "woodblock", second: "clave", third: "tambourine", alg: "Кибер-перкуссия: вудблок, клаве, тамбурин" },
  tundra: { lead: "tambourine", second: "clave", third: "woodblock", alg: "Северная перкуссия: тамбурин, клаве, вудблок" },
}

/**
 * Перкуссия: второй ритмический слой (kind:"drum", drum ∈ PERC_KINDS, dur .25).
 * В полном контексте intro/outro молчат; куплет — разреженно; build/chorus —
 * плотные синкопы + второй слой. В одиночном/превью-контексте (addGeneratedClip/
 * addGeneratedSection) паттерн есть для любого character. Плотность монотонна
 * (все броски rng постоянны), variation меняет акценты/громкость.
 */
function buildPerc(g) {
  const { rng, bars, density, variation, type, style } = g
  const total = g.totalBeats
  const standalone = !Array.isArray(g.sections) || g.sections.length <= 1 || (g.section && g.section.id === "preview")
  const isQuiet = type === "intro" || type === "outro"
  const isVerse = type === "verse"
  const isChorus = type === "chorus"
  const isBuild = type === "build"
  const prof = PERC_STYLES[style] || PERC_DEFAULTS
  const events = []
  const add = (drum, beat, vel) => events.push({ kind: "drum", beat: r3(clamp(beat, 0, total - 0.25)), dur: 0.25, drum, vel: r3(clamp(vel, 0.05, 1)) })
  const opt = (p, drum, beat, base, spread) => {
    const roll = rng()
    const u = rng()
    if (roll < p) add(drum, beat, base + u * spread)
  }
  if (isQuiet && !standalone) {
    return {
      events,
      info: {
        algorithm: prof.alg,
        summary: "Перкуссия молчит во вступлении/финале: второй ритм вступает с куплета/разгона. Всего 0 событий.",
      },
    }
  }
  for (let bar = 0; bar < bars; bar += 1) {
    const b = bar * 4
    if (isVerse) {
      add(prof.lead, b + 1.5, 0.44 + variation * 0.08)
      add(prof.second, b + 3, 0.36 + variation * 0.08)
      if (rng() < 0.3 + density * 0.35) add(prof.third, b + 2.5, 0.3 + variation * 0.06)
      if (rng() < 0.2 + density * 0.3) add(prof.lead, b + 2.75, 0.32 + variation * 0.06)
    } else {
      add(prof.lead, b + 1.5, 0.56 + variation * 0.08)
      add(prof.lead, b + 2.5, 0.48 + variation * 0.08)
      add(prof.lead, b + 3.25, 0.52 + variation * 0.08)
      add(prof.second, b + 1, 0.38 + variation * 0.05)
      add(prof.second, b + 3, 0.42 + variation * 0.05)
      if (isChorus) add(prof.lead, b + 0.5, 0.46 + variation * 0.05)
      opt(density * 0.55, prof.lead, b + 0.75, 0.34, 0.08)
      opt(0.2 + density * 0.45, prof.second, b + 2, 0.3, 0.08)
      opt(0.15 + density * 0.4, prof.third, b + 3.5, 0.3, 0.08)
      opt(0.1 + density * 0.35, prof.third, b + 1.75, 0.26, 0.08)
      if (rng() < 0.18 + variation * 0.35) add(prof.second, b + 2.75, 0.34 + variation * 0.05)
      if (isBuild) {
        for (const step of [0.25, 0.5, 1, 1.75]) opt(0.2 + density * 0.4, prof.lead, b + step, 0.32, 0.08)
      }
      if (isChorus) {
        opt(0.25 + density * 0.35, "tambourine", b + 2.5, 0.32, 0.08)
        opt(0.2 + variation * 0.3, prof.third, b + 0.25, 0.28, 0.06)
      }
    }
  }
  const kinds = [...new Set([prof.lead, prof.second, prof.third])]
  return {
    events,
    info: {
      algorithm: prof.alg,
      summary: `Второй ритм (${kinds.join(", ")}): ${isVerse ? "разреженно в куплете" : "плотные синкопы разгона/припева"}. Событий: ${events.length}; плотность ${fmt2(density)} добавляет 16-е, вариация ${fmt2(variation)} — акценты.`,
    },
  }
}

const KEYS_DEFAULTS = { steps: [0, 2], dur: 0.7, notes: 3, seventh: false, ninth: false, alg: "Клавишные: ритмичные аккорды" }
const KEYS_STYLES = {
  night: { steps: [0, 2], dur: 0.7, notes: 3, seventh: false, alg: "Ночные синт-клавиши: блок-аккорды 8-ми" },
  noir: { steps: [0, 1.5, 2.5], dur: 0.55, notes: 3, seventh: true, alg: "Нуар Rhodes: мягкие аккорды с синкопой" },
  cavern: { steps: [0, 2.5], dur: 1.3, notes: 3, seventh: true, alg: "Пещерный орган: протяжные аккорды" },
  festival: { steps: [0, 1.5, 2, 3.5], dur: 0.42, notes: 3, seventh: false, alg: "Фестивальное пианино: упругие аккорды" },
  ice: { steps: [0, 1, 2, 3], dur: 0.36, notes: 2, seventh: false, alg: "Стеклянные клавиши: кристальные стаккато" },
  arcade: { steps: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], dur: 0.22, notes: 2, seventh: false, alg: "Аркадные square-клавиши: стаккато 16-х" },
  western: { steps: [0, 1, 2.5, 3], dur: 0.36, notes: 3, seventh: true, alg: "Хонки-тонк пианино: бойкие аккорды" },
  lullaby: { steps: [0, 2], dur: 1.2, notes: 2, seventh: false, alg: "Колыбельная celesta: редкие переливы" },
  cyber: { steps: [0, 0.75, 1.5, 2.25, 3], dur: 0.3, notes: 2, seventh: true, alg: "Кибер-clav: рубленые аккорды" },
  orchestra: { steps: [0, 2], dur: 1.1, notes: 4, seventh: true, ninth: true, alg: "Оркестровые клавиши/чембало: широкие аккорды" },
}

/**
 * Клавишные: ритмическая гармония (kind:"note"). Аккорды/стаккато/фигурации
 * из тонов аккорда секции (root/third/fifth + 7/9 по стилю), регистр 48–88,
 * без bass-регистра; в build/chorus плотнее, в тихих/bridge — легче; не пэд.
 * Все midi — тоны текущего аккорда (в ладу); плотность монотонна, variation
 * меняет громкость/акценты (события различимы).
 */
function buildKeys(g) {
  const { rng, bars, density, variation, type, style } = g
  const total = g.totalBeats
  const prof = KEYS_STYLES[style] || KEYS_DEFAULTS
  const isChorus = type === "chorus"
  const isBuild = type === "build"
  const isQuiet = type === "intro" || type === "outro"
  const isBridge = type === "bridge"
  const events = []
  const extraSteps = [0.5, 1, 1.5, 2.5, 3, 3.5]
  // Все броски для «дополнительных» долей делаем заранее (поток rng не зависит от density) —
  // так высокая плотность гарантированно даёт надмножество событий низкой.
  const extraRolls = []
  for (let bar = 0; bar < bars; bar += 1) {
    extraRolls.push(extraSteps.map(() => ({ roll: rng(), u: rng() })))
  }
  for (let bar = 0; bar < bars; bar += 1) {
    const chord = g.chordAt(bar)
    const notes = [chord.root + 12, chord.notes[1] + 12, chord.notes[2] + 12]
    if (prof.seventh && Number.isFinite(chord.seventh)) notes.push(chord.seventh + 12)
    if (prof.ninth && Number.isFinite(chord.ninth)) notes.push(chord.ninth + 12)
    const baseSteps = isQuiet ? prof.steps.slice(0, 1) : isBridge ? prof.steps.slice(0, 2) : prof.steps
    const hits = baseSteps.map((st) => ({ step: st, vel: (isChorus ? 0.62 : isBuild ? 0.58 : isQuiet ? 0.38 : 0.5) + variation * 0.08 }))
    for (let ei = 0; ei < extraSteps.length; ei += 1) {
      const st = extraSteps[ei]
      if (baseSteps.includes(st)) continue
      const { roll, u } = extraRolls[bar][ei]
      if (roll < (isQuiet ? 0.02 : 0.05) + density * (isChorus ? 0.45 : isBuild ? 0.4 : 0.28)) {
        hits.push({ step: st, vel: 0.36 + u * 0.16 + variation * 0.06 })
      }
    }
    for (const hit of hits) {
      if (hit.step >= 4) continue
      const beat = r3(bar * 4 + hit.step)
      const dur = r3(Math.min(prof.dur, total - beat, 2))
      if (dur <= 0.05) continue
      let want = isQuiet || isBridge ? Math.min(2, prof.notes ?? 3) : prof.notes ?? 3
      // Плотность добавляет голоса (следующий тон аккорда / октавное удвоение корня),
      // поэтому даже на «полных» ритмах (arcade) высокая плотность богаче низкой.
      if (!(isQuiet || isBridge)) {
        if (density > 0.55 && want < 4) want += 1
        if (density > 0.85 && want < 4) want += 1
      }
      const wantClamped = Math.max(1, Math.min(4, want))
      const picked = notes.slice(0, Math.min(notes.length, wantClamped))
      while (picked.length < wantClamped) picked.push(clamp(notes[0] + 12, 48, 88))
      for (const m of picked) {
        events.push({
          kind: "note",
          beat,
          dur,
          midi: clamp(Math.round(m), 48, 88),
          vel: r3(clamp(hit.vel - 0.02 + rng() * 0.04, 0.05, 1)),
        })
      }
    }
  }
  events.sort((a, b) => a.beat - b.beat || a.midi - b.midi)
  return {
    events,
    info: {
      algorithm: prof.alg,
      summary: `Ритмическая гармония: ${isChorus ? "плотные" : isBuild ? "нарастающие" : isQuiet || isBridge ? "лёгкие" : "поддерживающие"} аккорды/стаккато из тонов аккорда, регистр 48–88, без пэда. Событий: ${events.length}; плотность ${fmt2(density)} добавляет доли, вариация ${fmt2(variation)} — акценты и громкость.`,
    },
  }
}

/**
 * Переходы/FX (form-aware): riser — в конце build; impact — в начале chorus,
 * если вход не из chorus (build/bridge/verse/intro/холодный старт); reverse —
 * в конце bridge/verse/intro перед chorus/build; downlift — после chorus
 * (в начале verse/bridge/outro) и в финале. Не более 1–2 событий на секцию,
 * обычно 2–6 на основу. В одиночном/превью-контексте (addGeneratedClip/
 * addGeneratedSection/превью) гарантирует ≥1 событие для любого character.
 * vel 0.5–0.9; fx ∈ TRANSITION_FX_KINDS; beat+dur ≤ bars*4.
 */
function buildFx(g) {
  const { rng, bars, variation, type } = g
  const total = g.totalBeats
  const standalone = !Array.isArray(g.sections) || g.sections.length <= 1 || (g.section && g.section.id === "preview")
  const prevType = g.prevSection && g.prevSection.type ? g.prevSection.type : null
  const nextType = g.nextSection && g.nextSection.type ? g.nextSection.type : null
  const events = []
  const add = (beat, dur, fx, vel) => {
    const b = clamp(beat, 0, Math.max(0, total - 0.25))
    const d = r3(Math.min(Math.max(0.25, dur), total - b))
    if (d <= 0.05) return
    events.push({ kind: "fx", beat: r3(b), dur: d, fx, vel: r3(clamp(vel, 0.5, 0.9)) })
  }
  const baseVel = 0.56 + variation * 0.18 + (type === "chorus" ? 0.06 : 0)
  if (standalone) {
    if (type === "build") add(total - Math.min(2, total), Math.min(2, total), "riser", baseVel + 0.14)
    else if (type === "chorus") add(0, 0.625, "impact", baseVel + 0.14)
    else if (type === "bridge") add(total - Math.min(2, total), Math.min(2, total), "reverse", baseVel)
    else if (type === "intro") add(total - Math.min(1.5, total), Math.min(1.5, total), "reverse", baseVel)
    else if (type === "outro") add(0, Math.min(2, total), "downlift", baseVel)
    else add(total - Math.min(1.5, total), Math.min(1.5, total), "reverse", baseVel)
    return {
      events,
      info: { algorithm: "FX-переход (одиночная секция)", summary: `Переход для секции «${type}»: ${events.map((e) => e.fx).join(", ") || "—"} на границе. Событий: ${events.length}.` },
    }
  }
  if (type === "build") {
    const dur = total >= 16 && variation > 0.5 ? 4 : 2
    add(total - Math.min(dur, total), Math.min(dur, total), "riser", baseVel + 0.14)
  } else if (type === "chorus") {
    if (prevType !== "chorus") add(0, 0.625, "impact", baseVel + 0.14)
  } else if (type === "bridge") {
    if (nextType === "chorus" || nextType === "build") add(total - Math.min(2, total), Math.min(2, total), "reverse", baseVel)
    else if (prevType === "chorus") add(0, Math.min(2, total), "downlift", baseVel)
  } else if (type === "verse") {
    if (prevType === "chorus") add(0, 1.5, "downlift", baseVel)
    else if (nextType === "build" || nextType === "chorus") add(total - 1.5, 1.5, "reverse", baseVel)
  } else if (type === "intro") {
    if (nextType === "build" || nextType === "chorus" || nextType === "verse") add(total - 1.5, 1.5, "reverse", baseVel)
  } else if (type === "outro") {
    if (prevType === "chorus") add(0, Math.min(2, total), "downlift", baseVel)
    else if (rng() < 0.6) add(total - Math.min(1.5, total), Math.min(1.5, total), "reverse", baseVel)
    else add(0, Math.min(2, total), "downlift", baseVel)
  }
  return {
    events,
    info: {
      algorithm: "FX-переходы по форме: riser → chorus, impact на входе, reverse/downlift на границах",
      summary: `Переходы на границах секций (${type}): ${events.map((e) => e.fx).join(", ") || "без событий — тихий стык"}. Событий: ${events.length}; vel 0.5–0.9; не более 1–2 на секцию.`,
    },
  }
}

function buildTexture(g) {
  const { rng, bars, density, variation, type, tonic, steps, style } = g
  const tp = TEXTURE_STYLES[style] || TEXTURE_DEFAULTS
  const total = g.totalBeats
  const isChorus = type === "chorus"
  const isBuild = type === "build"
  const events = []

  // Постель на всю секцию: дрон (в тональности) и «воздух». Vel 0.2–0.55.
  const droneVel = r3(clamp(tp.droneBase + rng() * tp.droneRoll + (isChorus ? tp.droneChorus : 0), 0.2, 0.55))
  const airVel = r3(clamp(tp.airBase + rng() * tp.airRoll + (isBuild ? tp.airBuild : 0), 0.2, 0.55))
  events.push({ kind: "fx", beat: 0, dur: r3(total), fx: "drone", vel: droneVel, midi: tonic - 12 })
  events.push({ kind: "fx", beat: 0, dur: r3(total), fx: "air", vel: airVel })

  // Редкие колокольчики: сначала решаем, где они (все броски — всегда), потом
  // выбираем высоту и длительность.
  const register = chimeRegister(tonic, steps)
  const selected = []
  const p1 = clamp(tp.p1Base + density * tp.p1Density + variation * tp.p1Var + (isChorus ? tp.p1Chorus : 0), 0, tp.p1Max)
  const p2 = clamp((density - tp.p2Threshold) * tp.p2Density + variation * tp.p2Var, 0, tp.p2Max)
  for (let bar = 0; bar < bars; bar += 1) {
    const aRoll = rng()
    const bRoll = rng()
    const cRoll = rng()
    const dRoll = rng()
    const offA = aRoll < 0.5 ? 1 : 3
    const offB = offA === 1 ? 3 : 1
    if (bRoll < p1) selected.push({ bar, beat: bar * 4 + offA })
    if (dRoll < p2) selected.push({ bar, beat: bar * 4 + offB })
  }
  if (!selected.length) {
    const spots = [1, 1.5, 2, 3, 5, 6].filter((b) => b <= total - 1)
    const beat = pick(rng, spots.length ? spots : [1])
    selected.push({ bar: Math.floor(beat / 4), beat })
  }
  let chimeCount = 0
  for (const item of selected) {
    const chord = g.chordAt(item.bar)
    const chordPcs = new Set(chord.notes.map(pcOf))
    const consonant = register.filter((m) => chordPcs.has(pcOf(m)))
    const pool = consonant.length && rng() < 0.68 ? consonant : register
    const midi = pick(rng, pool.length ? pool : register.length ? register : [tonic + 24])
    const wantDur = pick(rng, tp.chimeDurs)
    const dur = r3(Math.min(wantDur, total - item.beat))
    if (dur <= 0.05) continue
    const vel = r3(clamp(tp.chimeVelBase + rng() * tp.chimeVelRoll + (isChorus ? tp.chimeVelChorus : 0), 0.2, 0.55))
    events.push({ kind: "fx", beat: r3(item.beat), dur, fx: "chime", vel, midi })
    chimeCount += 1
  }

  // v2.9: texture — только air/chime/drone; riser/impact/reverse/downlift ушли в дорожку fx.
  const algorithm = tp.name
    ? `${tp.name} · только пэд, воздух и колокольчики`
    : "Атмосфера: дрон, воздух и редкие колокольчики"
  const summary =
    `Дрон и «воздух» звучат всю секцию (${total} долей); колокольчиков в ладу: ${chimeCount}. ` +
    `Плотность ${fmt2(density)} и вариация ${fmt2(variation)} меняют число украшений. Всего ${events.length} событий, vel 0.2–0.55.`
  return { events, info: { algorithm, summary } }
}

// ────────────────────────────────────────────────────────────────────────────
//  generateClip
// ────────────────────────────────────────────────────────────────────────────

function normalizeClipParams(rawClip, fallbackSeed) {
  const seed = rawClip && rawClip.seed !== undefined && rawClip.seed !== null && rawClip.seed !== ""
    ? normalizeSeedValue(rawClip.seed, fallbackSeed)
    : fallbackSeed
  return {
    seed,
    density: normalizeUnit(rawClip ? rawClip.density : undefined, DEFAULT_CLIP_DENSITY),
    variation: normalizeUnit(rawClip ? rawClip.variation : undefined, DEFAULT_CLIP_VARIATION),
  }
}

/**
 * Сгенерировать клип дорожки для секции.
 * Возвращает { events, info: { algorithm, summary } }. События — в долях
 * относительно начала секции. Энергия секции здесь не учитывается.
 * Одинаковые входы → одинаковые события; меняется только clip.seed —
 * меняется только этот клип.
 */
export function generateClip(project, trackId, sectionId) {
  if (!project || typeof project !== "object") throw new TypeError("generateClip: ожидается объект проекта")
  if (!Object.prototype.hasOwnProperty.call(TRACK_INDEX, trackId)) {
    throw new Error(`generateClip: неизвестная дорожка «${trackId}»`)
  }
  const sections = Array.isArray(project.sections) ? project.sections : []
  const section = sections.find((s) => s && s.id === sectionId)
  if (!section) throw new Error(`generateClip: неизвестная секция «${sectionId}»`)
  const clips = project.clips && typeof project.clips === "object" ? project.clips : {}
  const rawClip = clips[`${trackId}:${sectionId}`]
  const fallbackSeed = deriveClipSeed(project.seed, trackId, sectionId)
  const clip = normalizeClipParams(rawClip, fallbackSeed)
  const g = makeClipContext(project, trackId, section, clip)

  let result
  switch (trackId) {
    case "drums":
      result = buildDrums(g)
      break
    case "perc":
      result = buildPerc(g)
      break
    case "bass":
      result = buildBass(g)
      break
    case "chords":
      result = buildChords(g)
      break
    case "keys":
      result = buildKeys(g)
      break
    case "arp":
      result = buildArp(g)
      break
    case "melody":
      result = buildMelody(g)
      break
    case "fx":
      result = buildFx(g)
      break
    default:
      result = buildTexture(g)
      break
  }
  return {
    events: sortClipEvents(result.events),
    info: { algorithm: String(result.info.algorithm), summary: String(result.info.summary) },
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  compileScore
// ────────────────────────────────────────────────────────────────────────────

/**
 * Собрать партитуру из проекта. Включает только активные слои
 * (section.energy >= track.minEnergy), переводит доли в абсолютные, добавляет
 * track/sectionId, сортирует по доле и порядку дорожек.
 */
export function compileScore(project) {
  const p = project && typeof project === "object" ? project : {}
  const styleId = validStyle(p.style)
  const style = STYLES[styleId]
  const bpmRaw = toFinite(p.bpm)
  const bpm = bpmRaw === null ? style.bpm : clamp(Math.round(bpmRaw), MIN_BPM, MAX_BPM)
  const key = KEYS[p.key] ? p.key : style.key
  const scaleId = SCALES[p.scale] ? p.scale : style.scale
  const formId = FORMS[p.form] ? p.form : style.form
  const rawSections = Array.isArray(p.sections) ? p.sections : []

  const workSections = []
  let cursor = 0
  rawSections.forEach((raw, index) => {
    const sec = raw && typeof raw === "object" ? raw : {}
    const type = SECTION_TYPES[sec.type] ? sec.type : "verse"
    const spec = SECTION_TYPES[type]
    const bars = VALID_BARS.includes(sec.bars) ? sec.bars : spec.bars[0]
    const energyRaw = toFinite(sec.energy)
    const energy = energyRaw === null ? 0 : clamp01(energyRaw)
    const id = typeof sec.id === "string" && sec.id ? sec.id : `s${index}`
    const startBeat = cursor
    const endBeat = cursor + bars * 4
    const activeTracks = TRACKS.filter((track) => energy >= track.minEnergy).map((track) => track.id)
    workSections.push({
      ...sec,
      id,
      type,
      label: typeof sec.label === "string" && sec.label ? sec.label : spec.label,
      bars,
      energy,
      startBeat,
      endBeat,
      activeTracks,
    })
    cursor = endBeat
  })

  const view = {
    ...p,
    style: styleId,
    key,
    scale: scaleId,
    form: formId,
    bpm,
    sections: workSections,
    clips: p.clips && typeof p.clips === "object" ? p.clips : {},
  }

  const events = []
  for (const sec of workSections) {
    for (const trackId of sec.activeTracks) {
      const clip = generateClip(view, trackId, sec.id)
      for (const ev of clip.events) {
        events.push({ ...ev, beat: r3(ev.beat + sec.startBeat), track: trackId, sectionId: sec.id })
      }
    }
  }
  const trackOrder = (trackId) => (Object.prototype.hasOwnProperty.call(TRACK_INDEX, trackId) ? TRACK_INDEX[trackId] : 99)
  const ordered = events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.beat - b.event.beat || trackOrder(a.event.track) - trackOrder(b.event.track) || a.index - b.index)
    .map((item) => item.event)

  return {
    style: styleId,
    bpm,
    totalBeats: cursor,
    totalBars: cursor / 4,
    sections: workSections,
    events: ordered,
    key,
    scale: scaleId,
    form: formId,
    progression: safeDegreeList(p, styleId).slice(),
    seed: normalizeSeedValue(p.seed),
  }
}
