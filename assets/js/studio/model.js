/**
 * Мини-DAW «Свободная студия» (v2) — чистая модель проекта.
 *
 * Клипы здесь — самостоятельные объекты на свободном таймлайне: их можно
 * двигать по времени и между дорожками, генерировать заново, дублировать,
 * удалять, а каждое событие — добавлять/править/удалять. Все функции чистые:
 * вход не мутируется, возвращается новый проект (или null/ошибка там, где это
 * указано в контракте).
 *
 * Модуль не трогает DOM, localStorage и сеть; генерация переиспользует
 * `../daw/generator.js` (generateClip через synthetic project), а микшер —
 * `../daw/model.js`. События клипа хранятся в долях относительно начала клипа.
 */
import {
  STYLES,
  KEYS,
  shiftKey,
  SCALES,
  FORMS,
  SECTION_TYPES,
  TRACKS,
  TRACK_IDS,
  DRUM_KINDS,
  PERC_KINDS,
  FX_KINDS,
  ATMOSPHERE_FX_KINDS,
  TRANSITION_FX_KINDS,
  isTrackInStyle,
  DEFAULT_CLIP_DENSITY,
  DEFAULT_CLIP_VARIATION,
  generateClip,
  chooseProgression,
  deriveClipSeed,
} from "../daw/generator.js"
import {
  createProject,
  getMix as getDawMix,
  setMix as setDawMix,
  toggleMute as toggleDawMute,
  toggleSolo as toggleDawSolo,
  setTrackVolume as setDawTrackVolume,
  setMaster as setDawMaster,
} from "../daw/model.js"

// v2.10: shiftKey доступен и из studio/model.js (реэкспорт из generator.js).
export { shiftKey }

export const STUDIO_STORAGE_KEY = "iteration8:daw-studio:v2"
export const STUDIO_MIN_BARS = 4
export const STUDIO_MAX_BARS = 64
export const STUDIO_SNAP_BEATS = 0.5
export const EVENT_SNAP_BEATS = 0.25
/** Варианты «Длины основы» для UI (такты). Текущее значение вне списка UI добавляет сам. */
export const BASE_BARS_OPTIONS = [8, 12, 16, 20, 24, 28, 32, 40, 48]

const STUDIO_VERSION = 2
const DEFAULT_SEED = 4821
const MIN_BPM = 72
const MAX_BPM = 150
const MAX_SEED = 999999
const PREVIEW_SECTION_ID = "preview"
const DEFAULT_DENSITY = Number.isFinite(DEFAULT_CLIP_DENSITY) ? DEFAULT_CLIP_DENSITY : 0.62
const DEFAULT_VARIATION = Number.isFinite(DEFAULT_CLIP_VARIATION) ? DEFAULT_CLIP_VARIATION : 0.45
const STUDIO_BARS = [1, 2, 4, 8]
const TRACK_INDEX = Object.fromEntries(TRACK_IDS.map((id, index) => [id, index]))
const DEFAULT_VELOCITY = { drums: 0.7, perc: 0.7, bass: 0.75, chords: 0.55, keys: 0.58, arp: 0.6, melody: 0.7, fx: 0.62, texture: 0.4 }
const DEFAULT_MIDI_OFFSET = { bass: -12, chords: 0, keys: 12, arp: 12, melody: 12 }
const DEFAULT_NOTE_DUR = { bass: 0.5, chords: 2, keys: 0.5, arp: 0.25, melody: 1 }
const TEXTURE_DEFAULT_DUR = 1

// ────────────────────────────────────────────────────────────────────────────
//  Мелкие утилиты
// ────────────────────────────────────────────────────────────────────────────

function clone(value) {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value)
    } catch {
      /* fall through to JSON */
    }
  }
  return JSON.parse(JSON.stringify(value))
}

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value))
const clamp01 = (value) => clamp(value, 0, 1)
const r3 = (value) => Math.round(value * 1000) / 1000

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

function requireProject(project, fnName) {
  if (!project || typeof project !== "object" || Array.isArray(project)) {
    throw new TypeError(`${fnName}: ожидается объект проекта`)
  }
  return project
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function normalizeSeed(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback
  const n = toFinite(value)
  if (n === null) return fallback
  return clamp(Math.trunc(n), 0, MAX_SEED)
}

function normalizeUnit(value, fallback) {
  const n = toFinite(value)
  return n === null ? fallback : clamp01(n)
}

function tonicOf(project) {
  return 48 + (KEYS[project && project.key] ? KEYS[project.key].semitone : KEYS.C.semitone)
}

function projectBarsOf(project) {
  const n = toFinite(project && project.bars)
  return n === null ? 20 : clamp(Math.round(n), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
}

function rngOrRandom(rng) {
  return typeof rng === "function" ? rng : Math.random
}

function randomSeedFrom(rand) {
  let r
  try {
    r = Number(rand())
  } catch {
    r = NaN
  }
  if (!Number.isFinite(r)) r = Math.random()
  return clamp(Math.floor(r * MAX_SEED) + 1, 1, MAX_SEED)
}

/** Новый сид 1..999999, отличный от старого (если rng позволяет). */
function randomSeedExcluding(rand, oldSeed) {
  let seed = oldSeed
  for (let attempt = 0; attempt < 16; attempt += 1) {
    seed = randomSeedFrom(rand)
    if (seed !== oldSeed) return seed
  }
  return seed
}

// ────────────────────────────────────────────────────────────────────────────
//  Снэп, клампы, сортировка
// ────────────────────────────────────────────────────────────────────────────

/** Ближайшие допустимые такты клипа: 1, 2, 4 или 8. */
function snapStudioBars(value, fallback = 2) {
  const n = toFinite(value)
  if (n === null) return fallback
  if (n < 1.5) return 1
  if (n < 3) return 2
  if (n < 6) return 4
  return 8
}

/** Строгая проверка bars для addGeneratedClip: только 1|2|4|8, иначе null. */
function validStudioBars(value) {
  const n = toFinite(value)
  if (n === null || !Number.isInteger(n) || !STUDIO_BARS.includes(n)) return null
  return n
}

/**
 * Целевая длина основы для buildBaseProject({bars}): целое, кратно 4,
 * clamp 4..64; всё остальное (дробное, не кратно 4, отрицательное, мусор) →
 * null, т.е. «как без bars» (прежнее поведение).
 */
function baseBarsTarget(value) {
  if (value === undefined || value === null || value === "") return null
  const n = toFinite(value)
  if (n === null || !Number.isInteger(n) || n % 4 !== 0 || n < 0) return null
  return clamp(n, STUDIO_MIN_BARS, STUDIO_MAX_BARS)
}

// ────────────────────────────────────────────────────────────────────────────
//  v2.6: кастомный тембр (свой пресет поверх встроенной основы)
// ────────────────────────────────────────────────────────────────────────────

export const CUSTOM_TIMBRE_PATCH_KEYS = ["brightness", "space", "bass", "punch", "shimmer", "drive"]
const DEFAULT_CUSTOM_PATCH = { brightness: 0.5, space: 0.5, bass: 0.5, punch: 0.5, shimmer: 0.5, drive: 0.5 }

/**
 * Нормализовать кастомный тембр: { id, name, baseStyle, patch } или null.
 * Не объект / неизвестный baseStyle / нестроковое или пустое имя → null.
 * name: trim, обрезка до 40 символов; patch: 6 полей 0..1 (дефолт 0.5),
 * отсутствующие/битые значения → 0.5; id: строка (trim) или детерминированно
 * генерируется из содержимого. Вход не мутируется.
 */
export function normalizeCustomTimbre(value) {
  if (!isPlainObject(value)) return null
  const baseStyle = STYLES[value.baseStyle] ? value.baseStyle : null
  if (!baseStyle) return null
  if (typeof value.name !== "string") return null
  const name = value.name.trim().slice(0, 40)
  if (!name) return null
  const patchIn = isPlainObject(value.patch) ? value.patch : {}
  const patch = {}
  for (const key of CUSTOM_TIMBRE_PATCH_KEYS) {
    const n = toFinite(patchIn[key])
    patch[key] = n === null ? DEFAULT_CUSTOM_PATCH[key] : r3(clamp(n, 0, 1))
  }
  let id = typeof value.id === "string" ? value.id.trim().slice(0, 80) : ""
  if (!id) {
    const h = hashString(`studio:timbre:${name}:${baseStyle}:${CUSTOM_TIMBRE_PATCH_KEYS.map((k) => patch[k]).join(",")}`)
    id = `custom-${(h >>> 0).toString(36)}`
  }
  return { id, name, baseStyle, patch }
}

/**
 * Применить свой тембр: customTimbre = нормализованный t, style = t.baseStyle
 * (звук/база теперь от основы). key/scale/bpm/progression/form/seed/clips НЕ
 * меняются — как при смене тембра. Невалидный timbre → клон без изменений.
 */
export function setCustomTimbre(project, timbre) {
  requireProject(project, "setCustomTimbre")
  const next = clone(project)
  const t = normalizeCustomTimbre(timbre)
  if (!t) return next
  next.customTimbre = t
  next.style = t.baseStyle
  return next
}

/** Снять свой тембр: customTimbre = null; style и остальное не меняются. */
export function clearCustomTimbre(project) {
  requireProject(project, "clearCustomTimbre")
  const next = clone(project)
  next.customTimbre = null
  return next
}

/** Снэп старта клипа к 0.5 и кламп в [0, (64 - bars)*4]. */
function clampStartBeat(value, bars) {
  const maxStart = (STUDIO_MAX_BARS - bars) * 4
  const snapped = Math.round(value * 2) / 2
  return r3(clamp(snapped, 0, maxStart))
}

/** Beat события: снэп к 0.25 и кламп в [0, len - 0.25]. */
function clampEditBeat(value, len) {
  const snapped = Math.round(value * 4) / 4
  return r3(clamp(snapped, 0, Math.max(0, len - EVENT_SNAP_BEATS)))
}

/**
 * С какой доли внутри клипа начинать изолированное прослушивание.
 * Если основной playhead стоит внутри выбранного клипа (его двигают
 * линейкой, слайдером «Перемотка» или головкой полотна событий),
 * стартуем с этой позиции; иначе — с начала клипа.
 */
export function clipAuditionStartBeat(clip, playhead) {
  if (!isPlainObject(clip)) return 0
  const len = (Number(clip.bars) || 0) * 4
  const ph = toFinite(playhead)
  if (!(len > 0) || ph === null) return 0
  const local = ph - (toFinite(clip.startBeat) ?? 0)
  if (local < 0 || local >= len) return 0
  return r3(clamp(local, 0, len))
}

/** Длительность при ручном добавлении/правке: снэп к 0.25, минимум 0.25, не больше len - beat. */
function snapEditDur(value, beat, len) {
  let dur = Math.round(value * 4) / 4
  if (!Number.isFinite(dur) || dur < 0.25) dur = 0.25
  return r3(Math.min(dur, Math.max(0.25, len - beat)))
}

/** Длительность сохранённого/сгенерированного события: > 0 и не больше len - beat. */
function clampStoredDur(dur, beat, len) {
  const maxDur = Math.max(0.05, len - beat)
  const safe = Number.isFinite(dur) && dur > 0 ? dur : 0.25
  return r3(clamp(safe, 0.05, maxDur))
}

function clampMidi(value) {
  return clamp(Math.round(value), 0, 127)
}

function clampVel(value, fallback) {
  const n = toFinite(value)
  return r3(clamp(n === null ? fallback : n, 0.05, 1))
}

/** Индекс события: целое число (или строка из целых цифр); null/undefined/дробные → NaN. */
function toEventIndex(value) {
  if (typeof value === "number") return Number.isInteger(value) ? value : NaN
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return NaN
}

/** Стабильная сортировка событий по beat (порядок равных сохраняется). */
function sortByBeat(events) {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.beat - b.event.beat || a.index - b.index)
    .map((item) => item.event)
}

// ────────────────────────────────────────────────────────────────────────────
//  Микшер — тонкие обёртки над v1 (они не зависят от sections/клипов)
// ────────────────────────────────────────────────────────────────────────────

export function getMix(project) {
  return getDawMix(project)
}

export function setMix(project, patch) {
  return setDawMix(project, patch)
}

export function toggleMute(project, trackId) {
  return toggleDawMute(project, trackId)
}

export function toggleSolo(project, trackId) {
  return toggleDawSolo(project, trackId)
}

export function setTrackVolume(project, trackId, volume) {
  return setDawTrackVolume(project, trackId, volume)
}

export function setMaster(project, volume) {
  return setDawMaster(project, volume)
}

// ────────────────────────────────────────────────────────────────────────────
//  Генерация клипа через synthetic project v1
// ────────────────────────────────────────────────────────────────────────────

/**
 * Сид по умолчанию для preview/add: детерминированно выводится из seed
 * проекта, nextClipId и параметров. Благодаря этому preview и последующий
 * add с теми же опциями дают один и тот же паттерн, а после добавления
 * nextClipId меняется — следующий preview без сида будет другим.
 */
function deriveGenSeed(project, { trackId, character, bars, density, variation }) {
  const base = normalizeSeed(project && project.seed, DEFAULT_SEED)
  const nextIdRaw = toFinite(project && project.nextClipId)
  const nextId = nextIdRaw === null ? 1 : Math.max(1, Math.trunc(nextIdRaw))
  const h = hashString(
    `studio:gen:${base}:${nextId}:${trackId}:${character}:${bars}:${Math.round(clamp01(density) * 100)}:${Math.round(clamp01(variation) * 100)}`
  )
  return (h % MAX_SEED) + 1
}

/** Оставить события, начинающиеся до конца клипа; подрезать длительности. */
function fitEventsToLength(events, len) {
  const out = []
  for (const event of events) {
    if (!event || typeof event !== "object") continue
    if (event.beat >= len - 1e-9) continue
    if (event.kind === "drum") {
      out.push({ ...event })
    } else {
      out.push({ ...event, dur: r3(Math.max(0.05, Math.min(event.dur, len - event.beat))) })
    }
  }
  return sortByBeat(out)
}

/**
 * Сгенерировать события для «свободного» клипа. v1-генератор умеет такты
 * 2/4/8, поэтому для клипа в 1 такт берётся двухтактовый паттерн и
 * обрезается до первых 4 долей (это честно отражено в info).
 */
function renderStudioClip(project, { trackId, character, bars, seed, density, variation }) {
  // Как раньше: для клипа в 1 такт берём двухтактовый паттерн и обрезаем до 4 долей.
  const synthBars = bars === 1 ? 2 : bars
  const synth = {
    seed,
    style: project.style,
    key: project.key,
    scale: project.scale,
    bpm: project.bpm,
    progression: project.progression,
    sections: [
      {
        id: PREVIEW_SECTION_ID,
        type: character,
        label: SECTION_TYPES[character] ? SECTION_TYPES[character].label : character,
        bars: synthBars,
        energy: 1,
      },
    ],
    clips: { [`${trackId}:${PREVIEW_SECTION_ID}`]: { seed, density, variation } },
  }
  const generated = generateClip(synth, trackId, PREVIEW_SECTION_ID)
  let events = clone(generated.events)
  let info = { algorithm: String(generated.info.algorithm), summary: String(generated.info.summary) }
  if (synthBars !== bars) {
    events = fitEventsToLength(events, bars * 4)
    // v2.9: переход на границе 2-тактового паттерна мог оказаться за пределами первого такта —
    // для 1-тактового fx-клипа переносим его на границу такта (клип не должен быть пустым).
    if (trackId === "fx" && events.length === 0) {
      const fx = character === "build" ? "riser" : character === "chorus" ? "impact" : "reverse"
      events =
        fx === "impact"
          ? [{ kind: "fx", beat: 0, dur: 0.625, fx, vel: r3(clamp(0.56 + variation * 0.18 + 0.14, 0.5, 0.9)) }]
          : [{ kind: "fx", beat: 2, dur: 2, fx, vel: r3(clamp(0.56 + variation * 0.18 + 0.1, 0.5, 0.9)) }]
    }
    info = {
      algorithm: `${info.algorithm} · 1 такт`,
      summary:
        trackId === "fx"
          ? `${info.summary} Для fx-клипа длиной 1 такт переход перенесён на границу такта.`
          : `${info.summary} Для клипа длиной 1 такт взята первая половина двухтактового паттерна.`,
    }
  }
  return { events, info }
}

/**
 * Превью клипа без добавления в проект: { events, info }.
 * options: { trackId, character, bars, seed, density, variation }.
 * Неизвестная дорожка → пустые события и пояснение в info (без исключения).
 * Неизвестный character/bars подменяются безопасными значениями (verse/2).
 */
export function generateClipPreview(project, options = {}) {
  requireProject(project, "generateClipPreview")
  const o = isPlainObject(options) ? options : {}
  if (!TRACK_IDS.includes(o.trackId)) {
    return {
      events: [],
      info: { algorithm: "—", summary: "Неизвестная дорожка: клип не сгенерирован." },
    }
  }
  const character = SECTION_TYPES[o.character] ? o.character : "verse"
  const bars = snapStudioBars(o.bars === undefined || o.bars === null ? 2 : o.bars, 2)
  const density = normalizeUnit(o.density, DEFAULT_DENSITY)
  const variation = normalizeUnit(o.variation, DEFAULT_VARIATION)
  const seed = normalizeSeed(o.seed, deriveGenSeed(project, { trackId: o.trackId, character, bars, density, variation }))
  const { events, info } = renderStudioClip(project, { trackId: o.trackId, character, bars, seed, density, variation })
  return { events, info }
}

// ────────────────────────────────────────────────────────────────────────────
//  Базовая аранжировка
// ────────────────────────────────────────────────────────────────────────────

function allocateClipId(project) {
  const clips = Array.isArray(project.clips) ? project.clips : []
  const used = new Set()
  for (const clip of clips) if (clip && typeof clip.id === "string") used.add(clip.id)
  const nextRaw = toFinite(project.nextClipId)
  let n = nextRaw !== null && nextRaw >= 1 ? Math.trunc(nextRaw) : 1
  let id
  do {
    id = `clip-${n}`
    n += 1
  } while (used.has(id))
  return { id, nextClipId: n }
}

function requiredBars(project) {
  const clips = Array.isArray(project.clips) ? project.clips : []
  let required = STUDIO_MIN_BARS
  for (const clip of clips) {
    if (!clip || typeof clip !== "object") continue
    const bars = validStudioBars(clip.bars) ?? 2
    const start = Math.max(0, toFinite(clip.startBeat) ?? 0)
    required = Math.max(required, Math.ceil((start + bars * 4) / 4))
  }
  return required
}

function extendedBars(project, minEndBeat) {
  const need = Math.ceil(Math.max(0, minEndBeat) / 4)
  return clamp(Math.max(projectBarsOf(project), need, requiredBars(project)), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
}

/**
 * Собрать базовую аранжировку из v1-проекта: только активные по энергии слои
 * (section.energy >= track.minEnergy), клипы идут по секциям, внутри секции —
 * в порядке TRACKS; id = clip-1..N; nextClipId = N+1.
 */
function composeBase({ seed, style, form, mix, customTimbre = null }) {
  const v1 = createProject({ seed, style, form })
  const tonic = 48 + KEYS[v1.key].semitone
  const clips = []
  let cursor = 0
  let nextId = 1
  for (const section of v1.sections) {
    const startBeat = cursor
    const len = section.bars * 4
    for (const track of TRACKS) {
      if (!(section.energy >= track.minEnergy)) continue
      const baseClip = v1.clips[`${track.id}:${section.id}`]
      if (!baseClip) continue
      const generated = generateClip(v1, track.id, section.id).events
      const events = clone(generated)
      clips.push({
        id: `clip-${nextId}`,
        trackId: track.id,
        startBeat,
        bars: section.bars,
        character: section.type,
        seed: baseClip.seed,
        density: baseClip.density,
        variation: baseClip.variation,
        events,
        generatedEvents: clone(generated),
        edited: false,
      })
      nextId += 1
    }
    cursor += len
  }
  const totalBars = cursor / 4
  const bars = clamp(Math.max(totalBars, 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  return {
    version: STUDIO_VERSION,
    mode: "studio",
    style: v1.style,
    key: v1.key,
    scale: v1.scale,
    bpm: v1.bpm,
    progression: v1.progression.slice(),
    seed: v1.seed,
    form: v1.form,
    bars,
    clips,
    nextClipId: nextId,
    customTimbre: customTimbre ? clone(customTimbre) : null,
    mix: clone(getDawMix({ mix })),
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  v2.5: основа заданной длины (buildBaseProject с bars)
// ────────────────────────────────────────────────────────────────────────────

function seeded01(text) {
  return (hashString(text) % 100000) / 100000
}

/**
 * «Середина» основы: k блоков по 4 такта (k = (target − 4) / 4).
 * Первые/последние 2 такта — intro/outro. Таблицы подобраны так, чтобы
 * каждый префикс длины k (8..48 тактов) был осмысленной аркой формы:
 * classic — знакомый путь с куплетами/разгонами/припевами;
 * wave — подъём, откат, снова подъём; contrast — тихие и громкие части
 * чередуются. random выбирает одну из трёх арок детерминированно по сиду.
 */
const BASE_MIDDLE_ARCS = {
  classic: {
    1: ["chorus"],
    2: ["verse", "chorus"],
    3: ["verse", "build", "chorus"],
    4: ["verse", "chorus", "verse", "chorus"],
    5: ["verse", "build", "chorus", "verse", "chorus"],
    6: ["verse", "build", "chorus", "verse", "build", "chorus"],
    7: ["verse", "build", "chorus", "verse", "chorus", "bridge", "chorus"],
    8: ["verse", "build", "chorus", "verse", "chorus", "bridge", "build", "chorus"],
    9: ["verse", "build", "chorus", "verse", "build", "chorus", "verse", "bridge", "chorus"],
    10: ["verse", "build", "chorus", "verse", "build", "chorus", "verse", "chorus", "bridge", "chorus"],
    11: ["verse", "build", "chorus", "verse", "build", "chorus", "verse", "build", "chorus", "bridge", "chorus"],
  },
  wave: {
    1: ["chorus"],
    2: ["verse", "chorus"],
    3: ["verse", "build", "chorus"],
    4: ["verse", "build", "chorus", "chorus"],
    5: ["verse", "build", "chorus", "bridge", "chorus"],
    6: ["verse", "build", "chorus", "bridge", "build", "chorus"],
    7: ["verse", "build", "chorus", "bridge", "verse", "build", "chorus"],
    8: ["verse", "build", "chorus", "bridge", "verse", "build", "chorus", "chorus"],
    9: ["verse", "build", "chorus", "bridge", "verse", "build", "chorus", "bridge", "chorus"],
    10: ["verse", "build", "chorus", "bridge", "verse", "build", "chorus", "bridge", "build", "chorus"],
    11: ["verse", "build", "chorus", "bridge", "verse", "build", "chorus", "bridge", "verse", "build", "chorus"],
  },
  contrast: {
    1: ["chorus"],
    2: ["verse", "chorus"],
    3: ["verse", "build", "chorus"],
    4: ["verse", "chorus", "bridge", "chorus"],
    5: ["verse", "chorus", "bridge", "build", "chorus"],
    6: ["verse", "chorus", "bridge", "verse", "build", "chorus"],
    7: ["verse", "chorus", "bridge", "build", "chorus", "bridge", "chorus"],
    8: ["verse", "chorus", "bridge", "build", "chorus", "verse", "build", "chorus"],
    9: ["verse", "chorus", "bridge", "build", "chorus", "verse", "chorus", "bridge", "chorus"],
    10: ["verse", "chorus", "bridge", "build", "chorus", "verse", "chorus", "bridge", "build", "chorus"],
    11: ["verse", "chorus", "bridge", "build", "chorus", "verse", "build", "chorus", "bridge", "build", "chorus"],
  },
}

function baseMiddleFor(form, k, seed, style, target) {
  if (k <= 0) return []
  let arcForm = form
  if (form === "random") {
    const variants = ["classic", "wave", "contrast"]
    arcForm = variants[Math.floor(seeded01(`studio:base:arc:${seed}:${style}:${target}`) * variants.length) % variants.length]
  }
  const table = BASE_MIDDLE_ARCS[arcForm] || BASE_MIDDLE_ARCS.classic
  if (k <= 11) return table[k].slice()
  // Длины больше 48 тактов (кастомные 52..64): продолжаем арку блоками
  // verse → build → chorus, последний блок — припев.
  const types = table[11].slice()
  const cycle = ["verse", "build", "chorus"]
  let i = 0
  while (types.length < k) {
    types.push(cycle[i % cycle.length])
    i += 1
  }
  if (types[types.length - 1] !== "chorus") types[types.length - 1] = "chorus"
  return types
}

/**
 * Секции под целевую длину: intro 2 + k блоков по 4 + outro 2 = target
 * (target кратен 4, 4..64). Энергии детерминированно берутся из обычных
 * диапазонов SECTION_TYPES[type].energy по (seed, style, form, target, индекс).
 */
function baseSectionsForTarget({ seed, style, form, target }) {
  return planBaseSectionsV28({ seed, style, form, target })
}

// ────────────────────────────────────────────────────────────────────────────
//  v2.8: вариативный планировщик основ (9 форм, target 8..64)
// ────────────────────────────────────────────────────────────────────────────

function seededRandom(key) {
  let t = hashString(key) >>> 0
  return () => {
    t = (t + 0x6d2b79f5) >>> 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

/** Веса/правила серединных секций по формам (DFS-планировщик). */
const BASE_FORM_PLAN = {
  classic: { weights: { verse: 3, build: 2, chorus: 4, bridge: 2.3 }, longVC: 0.24, longBridge: 0.22, buildLong: 0.3, maxBridge: 2, minChorus: 1, bridgeRate: 0.9, firstTypes: ["verse", "build", "chorus"], bridgeAfter: ["verse", "build", "chorus"] },
  wave: { weights: { verse: 3, build: 2.4, chorus: 4, bridge: 2.5 }, longVC: 0.25, longBridge: 0.3, buildLong: 0.35, maxBridge: 2, minChorus: 1, bridgeRate: 0.74, firstTypes: ["verse", "build", "chorus"], bridgeAfter: ["verse", "build", "chorus"] },
  contrast: { weights: { verse: 2.5, build: 2, chorus: 4, bridge: 2.9 }, longVC: 0.28, longBridge: 0.3, buildLong: 0.3, maxBridge: 2, minChorus: 1, bridgeRate: 0.84, firstTypes: ["verse", "build", "chorus"], bridgeAfter: ["verse", "build", "chorus"] },
  rondo: { weights: { verse: 2.6, build: 1.2, chorus: 5, bridge: 2.5 }, longVC: 0.2, longBridge: 0.22, buildLong: 0.2, maxBridge: 2, minChorus: (t) => (t >= 20 ? 3 : t >= 12 ? 2 : 1), noRepeatChorus: true, bridgeRate: 0.86, firstTypes: ["chorus", "verse", "build"], bridgeAfter: ["verse", "build", "chorus"] },
  ballad: { weights: { verse: 4.2, build: 1.5, chorus: 3.2, bridge: 1.9 }, longVC: 0.64, longBridge: 0.55, buildLong: 0.3, maxBridge: 2, minChorus: 1, needLong: (t) => t >= 20, bridgeRate: 0.76, firstTypes: ["verse"], bridgeAfter: ["verse", "build", "chorus"] },
  cinematic: { weights: { verse: 2.4, build: 2, chorus: 3.8, bridge: 2.9 }, longVC: 0.64, longBridge: 0.6, buildLong: 0.4, maxBridge: 2, minChorus: 1, needLong: (t) => t >= 20, bridgeRate: 0.88, firstTypes: ["verse", "build", "chorus"], bridgeAfter: ["verse", "build", "chorus"] },
  loop: { weights: { verse: 3.6, build: 1.1, chorus: 4, bridge: 2.3 }, longVC: 0, longBridge: 0, buildLong: 0.25, maxBridge: 2, minChorus: 1, bridgeRate: 0.5, firstTypes: ["verse", "chorus"], bridgeAfter: ["verse", "build", "chorus"] },
  anthem: { weights: { verse: 1.8, build: 2.2, chorus: 5.2, bridge: 2 }, longVC: 0.52, longBridge: 0.3, buildLong: 0.35, maxBridge: 2, minChorus: (t) => (t >= 16 ? 2 : 1), needBuild: (t) => t >= 16, needLong: (t) => t >= 24, bridgeRate: 0.74, firstTypes: ["verse", "build", "chorus"], bridgeAfter: ["chorus"] },
}

/** Веса краёв (intro/outro/холодный старт/открытый финал) по формам. */
const BASE_EDGE_PROFILES = {
  classic: { cold: 0.1, atmoIntro: 0.38, longIntro: 0.34, quietOutro: 0.38, fullOutro: 0.28, finalOutro: 0.14, openEnd: 0.2, longOutro: 0.32 },
  wave: { cold: 0.1, atmoIntro: 0.4, longIntro: 0.3, quietOutro: 0.34, fullOutro: 0.3, finalOutro: 0.16, openEnd: 0.22, longOutro: 0.3 },
  contrast: { cold: 0.18, atmoIntro: 0.4, longIntro: 0.28, quietOutro: 0.28, fullOutro: 0.28, finalOutro: 0.18, openEnd: 0.26, longOutro: 0.28 },
  rondo: { cold: 0.17, atmoIntro: 0.4, longIntro: 0.25, quietOutro: 0.28, fullOutro: 0.28, finalOutro: 0.18, openEnd: 0.26, longOutro: 0.24 },
  ballad: { cold: 0.05, atmoIntro: 0.32, longIntro: 0.55, quietOutro: 0.42, fullOutro: 0.3, finalOutro: 0.16, openEnd: 0.18, longOutro: 0.55 },
  cinematic: { cold: 0.06, atmoIntro: 0.45, longIntro: 0.62, quietOutro: 0.22, fullOutro: 0.32, finalOutro: 0.3, openEnd: 0.14, longOutro: 0.62 },
  loop: { cold: 0.2, atmoIntro: 0.3, longIntro: 0.12, quietOutro: 0.34, fullOutro: 0.2, finalOutro: 0.1, openEnd: 0.3, longOutro: 0.12 },
  anthem: { cold: 0.16, atmoIntro: 0.36, longIntro: 0.24, quietOutro: 0.2, fullOutro: 0.3, finalOutro: 0.26, openEnd: 0.24, longOutro: 0.24 },
}
const BASE_ARC_FORMS = ["classic", "wave", "contrast", "rondo", "ballad", "cinematic", "loop", "anthem"]

function middleUnitOptions(type, loop, allowLongLoop) {
  if (type === "build") return [1, 2]
  if (loop) return allowLongLoop ? [1, 2, 4] : [1, 2]
  return [2, 4]
}

function middleUnitWeight(type, u, cfg, loop, allowLongLoop) {
  if (type === "build") {
    const p = cfg.buildLong ?? 0.3
    return u === 1 ? 1 - p : p
  }
  if (loop) {
    if (u === 1) return 0.5
    if (u === 2) return allowLongLoop ? 0.32 : 0.5
    return 0.24
  }
  const p = type === "bridge" ? (cfg.longBridge ?? 0.25) : (cfg.longVC ?? 0.22)
  return u === 4 ? p : 1 - p
}

/**
 * Середина основы: последовательность секций (units = 2-тактовые единицы),
 * сумма units = units. Правила: последняя секция — chorus; build всегда
 * ведёт в chorus; bridge не первый, не последний, не подряд, ≤2; после
 * bridge — verse/build/chorus (в гимне — chorus); rondo — ≥3 припева и
 * припевы не подряд; ballad/cinematic — длинная секция; anthem — build и
 * ≥2 припева. DFS с взвешенным случайным порядком и memo — детерминирован.
 */
function planBaseMiddle({ form, target, units, coldStart, maxSections, rng }) {
  const cfg = BASE_FORM_PLAN[form] || BASE_FORM_PLAN.classic
  const loop = form === "loop"
  const allowLongLoop = loop && target > 48
  const maxBridge = cfg.maxBridge ?? 2
  const minChorus = typeof cfg.minChorus === "function" ? cfg.minChorus(target) : cfg.minChorus ?? 1
  const needLong = typeof cfg.needLong === "function" ? cfg.needLong(target) : Boolean(cfg.needLong)
  const needBuild = typeof cfg.needBuild === "function" ? cfg.needBuild(target) : Boolean(cfg.needBuild)
  const bridgeMinUnits = middleUnitOptions("bridge", loop, allowLongLoop)[0]
  const bridgeRequired = target >= (loop ? 16 : 20) && rng() < (cfg.bridgeRate ?? 0.7)
  const bridgeAfter = cfg.bridgeAfter || ["verse", "build", "chorus"]
  const minChorusUnits = middleUnitOptions("chorus", loop, allowLongLoop)[0]
  const failed = new Set()
  const seq = []

  const candidatesFor = (remaining, prevType, bridgeCount, seqLen) => {
    let types
    if (prevType === "build") types = ["chorus"]
    else if (prevType === "bridge") types = bridgeAfter.slice()
    else if (seqLen === 0) types = (coldStart ? ["verse", "chorus"] : (cfg.firstTypes || ["verse", "build", "chorus"])).slice()
    else types = ["verse", "build", "chorus", "bridge"]
    if (seqLen === 0) types = types.filter((t) => t !== "bridge")
    const out = []
    for (const t of types) {
      if (t === "bridge" && (seqLen === 0 || bridgeCount >= maxBridge)) continue
      if (t === "chorus" && cfg.noRepeatChorus && prevType === "chorus") continue
      for (const u of middleUnitOptions(t, loop, allowLongLoop)) {
        if (u > remaining) continue
        const w = middleUnitWeight(t, u, cfg, loop, allowLongLoop)
        if (!(w > 0)) continue
        out.push({ type: t, units: u, w })
      }
    }
    return out
  }

  const dfs = (remaining, prevType, bridgeCount, chorusCount, hasLong, hasBuild, hasBridge, seqLen) => {
    if (remaining === 0) {
      if (!seq.length || seq[seq.length - 1].type !== "chorus") return false
      if (chorusCount < minChorus) return false
      if (needLong && !hasLong) return false
      if (needBuild && !hasBuild) return false
      if (bridgeRequired && !hasBridge) return false
      return true
    }
    if (remaining < 0 || seqLen >= maxSections) return false
    const stateKey = `${remaining}|${prevType || ""}|${bridgeCount}|${Math.min(chorusCount, minChorus)}|${hasLong ? 1 : 0}|${hasBuild ? 1 : 0}|${hasBridge ? 1 : 0}|${seqLen}`
    if (failed.has(stateKey)) return false
    const options = candidatesFor(remaining, prevType, bridgeCount, seqLen)
    for (const o of options) o.order = -Math.log(Math.max(1e-9, rng())) / o.w
    options.sort((a, b) => a.order - b.order)
    for (const o of options) {
      const rem2 = remaining - o.units
      if (rem2 === 0 && o.type !== "chorus") continue
      if (rem2 > 0 && rem2 < minChorusUnits) continue
      if (o.type === "build" && (rem2 < minChorusUnits || (!loop && rem2 === 3))) continue
      if (o.type === "bridge" && bridgeAfter.length === 1 && bridgeAfter[0] === "chorus" && !loop && rem2 === 3) continue
      if (o.type === "chorus" && cfg.noRepeatChorus && prevType === "chorus") continue
      if (chorusCount < minChorus) {
        const addChorus = o.type === "chorus" ? 1 : 0
        if (chorusCount + addChorus + Math.floor(rem2 / minChorusUnits) < minChorus) continue
      }
      if (needLong && !hasLong && o.units !== 4 && rem2 < 4) continue
      if (needBuild && !hasBuild && o.type !== "build" && rem2 < 1 + minChorusUnits) continue
      if (bridgeRequired && !hasBridge && o.type !== "bridge") {
        const need = bridgeMinUnits + minChorusUnits
        if (prevType === "build" ? rem2 < minChorusUnits + need : rem2 < need) continue
      }
      seq.push({ type: o.type, units: o.units })
      const ok = dfs(
        rem2,
        o.type,
        bridgeCount + (o.type === "bridge" ? 1 : 0),
        chorusCount + (o.type === "chorus" ? 1 : 0),
        hasLong || o.units === 4,
        hasBuild || o.type === "build",
        hasBridge || o.type === "bridge",
        seqLen + 1
      )
      if (ok) return true
      seq.pop()
    }
    failed.add(stateKey)
    return false
  }

  return dfs(units, null, 0, 0, false, false, false, 0) ? seq.map((s) => ({ type: s.type, units: s.units })) : null
}

const energyIn = (rng, lo, hi) => Math.round(clamp(lo + rng() * (hi - lo), lo, hi) * 1000) / 1000
function introEnergy(mode, rng) {
  // Атмосферное intro: .40–.47 (строго ниже порога perc .48 — перкуссия в intro не звучит).
  if (mode === "atmo") return energyIn(rng, 0.4, 0.47)
  if (rng() < 0.22) return energyIn(rng, 0.18, 0.195)
  return energyIn(rng, 0.22, 0.34)
}
function outroEnergy(mode, rng) {
  if (mode === "full") return energyIn(rng, 0.55, 0.68)
  if (mode === "final") return energyIn(rng, 0.72, 0.8)
  if (rng() < 0.22) return energyIn(rng, 0.18, 0.195)
  return energyIn(rng, 0.22, 0.34)
}
function bodyEnergy(type, rng) {
  const r = SECTION_TYPES[type].energy
  return energyIn(rng, r[0], r[1])
}

function makeBaseSections(list) {
  return list.map((item, index) => ({
    id: `s${index}`,
    type: item.type,
    label: SECTION_TYPES[item.type].label,
    bars: item.bars,
    energy: item.energy,
  }))
}

function legacyClassicSections(seed) {
  const rng = seededRandom(`studio:base:legacy-classic-energy:${seed}`)
  const types = [["intro", 2], ["verse", 4], ["chorus", 4], ["verse", 4], ["chorus", 4], ["outro", 2]]
  return makeBaseSections(types.map(([type, bars]) => ({ type, bars, energy: bodyEnergy(type, rng) })))
}

function planBaseEdges({ arcForm, target, rng }) {
  const profile = BASE_EDGE_PROFILES[arcForm] || BASE_EDGE_PROFILES.classic
  const units = target / 2
  const tryEdges = (e) => {
    const intro = e.cold ? null : { type: "intro", bars: e.introBars, mode: e.introMode }
    const outro = e.open ? null : { type: "outro", bars: e.outroBars, mode: e.outroMode }
    const iu = intro ? intro.bars / 2 : 0
    const ou = outro ? outro.bars / 2 : 0
    const M = units - iu - ou
    if (M < 1) return null
    const maxSections = 12 - (intro ? 1 : 0) - (outro ? 1 : 0)
    const middle = planBaseMiddle({ form: arcForm, target, units: M, coldStart: !intro, maxSections, rng })
    if (!middle) return null
    return { intro, outro, middle }
  }
  // Предпочтительные края по профилю формы (детерминированно от rng).
  const cold = rng() < (profile.cold ?? 0.15)
  let introBars = 0
  let introMode = null
  if (!cold) {
    const atmo = rng() < (profile.atmoIntro ?? 0.36)
    introBars = rng() < (profile.longIntro ?? 0.3) ? 4 : 2
    introMode = atmo ? "atmo" : "quiet"
  }
  const e = { cold, introBars, introMode, open: false, outroBars: 0, outroMode: null }
  if (rng() < (profile.openEnd ?? 0.2)) {
    e.open = true
  } else {
    const r = rng()
    const wQ = profile.quietOutro ?? 0.35
    const wF = profile.fullOutro ?? 0.28
    const wFin = profile.finalOutro ?? 0.15
    const total = wQ + wF + wFin
    e.outroMode = r * total < wQ ? "quiet" : r * total < wQ + wF ? "full" : "final"
    e.outroBars = rng() < (profile.longOutro ?? 0.3) ? 4 : 2
  }
  let chosen = tryEdges(e)
  if (chosen) return chosen
  const fallbacks = [
    { cold: false, introBars: 2, introMode: "quiet", open: false, outroBars: 2, outroMode: "quiet" },
    { cold: false, introBars: 2, introMode: "atmo", open: false, outroBars: 2, outroMode: "quiet" },
    { cold: true, open: false, outroBars: 2, outroMode: "quiet" },
    { cold: false, introBars: 2, introMode: "quiet", open: true },
    { cold: true, open: true },
    { cold: false, introBars: 4, introMode: "atmo", open: false, outroBars: 2, outroMode: "quiet" },
    { cold: false, introBars: 2, introMode: "quiet", open: false, outroBars: 4, outroMode: "full" },
    { cold: false, introBars: 4, introMode: "atmo", open: false, outroBars: 4, outroMode: "final" },
    { cold: true, open: false, outroBars: 4, outroMode: "final" },
    { cold: false, introBars: 2, introMode: "atmo", open: true },
    { cold: true, open: false, outroBars: 2, outroMode: "full" },
    { cold: false, introBars: 4, introMode: "quiet", open: true },
  ]
  for (const fb of fallbacks) {
    chosen = tryEdges(fb)
    if (chosen) return chosen
  }
  return null
}

function planBaseSectionsV28({ seed, style, form, target }) {
  const keyBase = `${seed}:${style}:${form}:${target}`
  const arcForm = form === "random" ? BASE_ARC_FORMS[Math.floor(seeded01(`studio:base:random-arc:${keyBase}`) * BASE_ARC_FORMS.length) % BASE_ARC_FORMS.length] : form
  const rng = seededRandom(`studio:base:plan:${keyBase}`)

  // Минимальная основа 4 такта (clamp 0→4): только chorus; в петле — verse+chorus.
  if (target <= 4) {
    const spec = arcForm === "loop" ? [["verse", 2], ["chorus", 2]] : [["chorus", 4]]
    return makeBaseSections(spec.map(([type, bars]) => ({ type, bars, energy: bodyEnergy(type, rng) })))
  }

  // 8 тактов: короткие арки (loop — 2-тактовые мотивы; contrast/anthem — холодный старт).
  if (target === 8) {
    let spec
    if (arcForm === "loop") spec = [["intro", 2, "quiet"], ["verse", 2], ["chorus", 2], ["outro", 2, "quiet"]]
    else if (arcForm === "contrast" || arcForm === "anthem") spec = [["verse", 4], ["chorus", 4]]
    else spec = [["intro", 2, "quiet"], ["chorus", 4], ["outro", 2, "quiet"]]
    return makeBaseSections(
      spec.map(([type, bars, mode]) => ({
        type,
        bars,
        energy: type === "intro" ? introEnergy(mode || "quiet", rng) : type === "outro" ? outroEnergy(mode || "quiet", rng) : bodyEnergy(type, rng),
      }))
    )
  }

  // Одна из вариаций классики на 20 тактов — тихая арка без бриджа
  // (intro2 → verse4 → chorus4 → verse4 → chorus4 → outro2): ~20% сидов.
  if (form === "classic" && target === 20 && Math.floor(seeded01(`studio:base:legacy-classic:${seed}:${target}`) * 5) === 3) {
    return legacyClassicSections(seed)
  }

  const chosen = planBaseEdges({ arcForm, target, rng })
  if (!chosen) {
    // Крайний детерминированный fallback: холодный старт + открытый финал, минимальная арка.
    const units = target / 2
    const inner = Math.max(1, units - 1)
    const seq = []
    let left = inner
    while (left > 0) {
      if (left === 1) {
        seq.push({ type: "chorus", units: 1 })
        left = 0
      } else if (left <= 4) {
        seq.push({ type: "chorus", units: Math.min(4, left === 3 ? 2 : left) })
        left -= Math.min(4, left === 3 ? 2 : left)
        if (left === 1) {
          seq.unshift({ type: "verse", units: 1 })
          left = 0
        }
      } else {
        seq.push({ type: "verse", units: 4 })
        left -= 4
      }
    }
    return makeBaseSections(seq.map((s) => ({ type: s.type, bars: s.units * 2, energy: bodyEnergy(s.type, rng) })))
  }

  const list = []
  if (chosen.intro) list.push({ type: "intro", bars: chosen.intro.bars, energy: introEnergy(chosen.intro.mode, rng) })
  for (const m of chosen.middle) list.push({ type: m.type, bars: m.units * 2, energy: bodyEnergy(m.type, rng) })
  if (chosen.outro) list.push({ type: "outro", bars: chosen.outro.bars, energy: outroEnergy(chosen.outro.mode, rng) })
  return makeBaseSections(list)
}

/**
 * Основа ровно на target тактов: секции = target, клипы по активным слоям,
 * startBeat от секций, один project (key/scale/progression/style/bpm) и
 * детерминированные сиды клипов (deriveClipSeed, соль — form). bars = target.
 */
function composeBaseForBars({ seed, style, form, mix, target, customTimbre = null }) {
  const styleSpec = STYLES[style]
  const sections = baseSectionsForTarget({ seed, style, form, target })
  const progression = chooseProgression(seed, style)
  const key = styleSpec.key
  const scale = styleSpec.scale
  const bpm = styleSpec.bpm
  // v1-подобный контекст генерации: общий project для всех клипов.
  const genClips = {}
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]
    const part = `${section.id}:${index}:${section.type}:${section.bars}`
    for (const trackId of TRACK_IDS) {
      genClips[`${trackId}:${section.id}`] = {
        seed: deriveClipSeed(seed, trackId, part, form),
        density: DEFAULT_DENSITY,
        variation: DEFAULT_VARIATION,
      }
    }
  }
  const genProject = { version: 1, seed, style, form, key, scale, bpm, progression, sections, clips: genClips }
  const clips = []
  let cursor = 0
  let nextId = 1
  for (const section of sections) {
    const startBeat = cursor
    const len = section.bars * 4
    for (const track of TRACKS) {
      // v2.9: стилевая палитра — perc/keys вне палитры стиля в основе не создаются.
      if (!isTrackInStyle(track.id, style)) continue
      // Клавишные — ритмическая гармония разгона/припева: в intro/outro не добавляем
      // (иначе полное/финальное outro получало бы keys сверх заявленных слоёв).
      if (track.id === "keys" && (section.type === "intro" || section.type === "outro")) continue
      if (!(section.energy >= track.minEnergy)) continue
      const baseClip = genClips[`${track.id}:${section.id}`]
      if (!baseClip) continue
      const generated = generateClip(genProject, track.id, section.id).events
      // fx: клип только если в секции есть переходы; perc молчит в intro/outro —
      // пустые клипы не создаём (перкуссия не должна попадать во вступление/финал).
      if ((track.id === "fx" || track.id === "perc") && generated.length === 0) continue
      clips.push({
        id: `clip-${nextId}`,
        trackId: track.id,
        startBeat,
        bars: section.bars,
        character: section.type,
        seed: baseClip.seed,
        density: baseClip.density,
        variation: baseClip.variation,
        events: clone(generated),
        generatedEvents: clone(generated),
        edited: false,
      })
      nextId += 1
    }
    cursor += len
  }
  return {
    version: STUDIO_VERSION,
    mode: "studio",
    style,
    key,
    scale,
    bpm,
    progression: progression.slice(),
    seed,
    form,
    bars: target,
    clips,
    nextClipId: nextId,
    customTimbre: customTimbre ? clone(customTimbre) : null,
    mix: clone(getDawMix({ mix })),
  }
}

/**
 * Новый проект «Свободной студии» с базовой аранжировкой.
 * opts: { seed?, style?, form? }; по умолчанию seed 4821, night, classic
 * (форма по умолчанию — style.form). mix — дефолтный.
 */
export function createStudioProject(opts = {}) {
  const o = isPlainObject(opts) ? opts : {}
  const styleId = STYLES[o.style] ? o.style : "night"
  const style = STYLES[styleId]
  const seed = normalizeSeed(o.seed, DEFAULT_SEED)
  const formId = FORMS[o.form] ? o.form : style.form
  return composeBaseForBars({ seed, style: styleId, form: formId, mix: getDawMix(null), target: 20, customTimbre: null })
}

/**
 * «Собрать основу»: новая базовая аранжировка для {seed, form, style, bars}
 * (по умолчанию — текущие значения проекта; bars — без изменений, прежнее
 * поведение). Устанавливает style и key/scale/bpm/progression выбранного
 * стиля, новые клипы и nextClipId. Микс (громкости, M/S, master) входного
 * проекта СОХРАНЯЕТСЯ.
 *
 * v2.5 `bars`: целевая длина основы в тактах (целое, кратно 4, clamp 4..64;
 * некорректное → как без bars). При заданном bars секции строятся под эту
 * длину (intro 2 + блоки по 4 + outro 2), их сумма = target, клипы покрывают
 * весь таймлайн, project.bars = target. seed/style/form/mix сохраняются.
 */
export function buildBaseProject(project, options = {}) {
  requireProject(project, "buildBaseProject")
  const o = isPlainObject(options) ? options : {}
  const currentStyle = STYLES[project.style] ? project.style : "night"
  const styleId = STYLES[o.style] ? o.style : currentStyle
  const seed = normalizeSeed(o.seed, normalizeSeed(project.seed, DEFAULT_SEED))
  const fallbackForm = FORMS[project.form] ? project.form : STYLES[styleId].form
  const formId = FORMS[o.form] ? o.form : fallbackForm
  const target = baseBarsTarget(o.bars)
  const customTimbre = normalizeCustomTimbre(project.customTimbre)
  return composeBaseForBars({
    seed,
    style: styleId,
    form: formId,
    mix: getDawMix(project),
    target: target !== null ? target : 20,
    customTimbre,
  })
}

/**
 * Убрать все клипы. bars, nextClipId, настройки и микс сохраняются
 * (nextClipId не сбрасывается, чтобы id не повторялись).
 */
export function clearStudioClips(project) {
  requireProject(project, "clearStudioClips")
  const next = clone(project)
  next.clips = []
  const nextRaw = toFinite(next.nextClipId)
  next.nextClipId = nextRaw !== null && nextRaw >= 1 ? Math.trunc(nextRaw) : 1
  next.bars = clamp(projectBarsOf(next), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  next.mix = getDawMix(next)
  return next
}

/**
 * «Сбросить студию»: сид 4821, форма classic, клипы заново, bars 20.
 * ВЫБРАННЫЙ ТЕМБР (project.style) сохраняется: style, key, scale, bpm и
 * progression — дефолты выбранного стиля; неизвестный стиль → night.
 * mix входного проекта (volumes, muted, solo, master) сохраняется полностью.
 * Вход не мутируется.
 */
export function resetStudioProject(project) {
  requireProject(project, "resetStudioProject")
  // v2.6: свой тембр сохраняется; если baseStyle не совпадает с project.style —
  // основа берётся от baseStyle (style = customTimbre.baseStyle).
  const customTimbre = normalizeCustomTimbre(project.customTimbre)
  const currentStyle = customTimbre ? customTimbre.baseStyle : STYLES[project.style] ? project.style : "night"
  return composeBaseForBars({ seed: DEFAULT_SEED, style: currentStyle, form: "classic", mix: getDawMix(project), target: 20, customTimbre })
}

// ────────────────────────────────────────────────────────────────────────────
//  Клипы: добавление, дублирование, перегенерация, удаление, перемещение
// ────────────────────────────────────────────────────────────────────────────

/**
 * Добавить сгенерированный клип. options: { trackId, character, bars, seed?,
 * density?, variation?, startBeat? }. Неизвестная дорожка / недопустимые
 * character, bars или startBeat → проект без изменений. Авто-продление bars.
 * Новый id = clip-${nextClipId}; nextClipId увеличивается.
 */
export function addGeneratedClip(project, options = {}) {
  requireProject(project, "addGeneratedClip")
  const o = isPlainObject(options) ? options : {}
  const cloned = () => clone(project)
  if (!TRACK_IDS.includes(o.trackId)) return cloned()
  const character = o.character === undefined ? "verse" : SECTION_TYPES[o.character] ? o.character : null
  if (!character) return cloned()
  const bars = validStudioBars(o.bars === undefined ? 2 : o.bars)
  if (bars === null) return cloned()
  let startBeat = 0
  if (o.startBeat !== undefined && o.startBeat !== null) {
    const s = toFinite(o.startBeat)
    if (s === null) return cloned()
    startBeat = clampStartBeat(s, bars)
  }
  const density = normalizeUnit(o.density, DEFAULT_DENSITY)
  const variation = normalizeUnit(o.variation, DEFAULT_VARIATION)
  const seed = normalizeSeed(o.seed, deriveGenSeed(project, { trackId: o.trackId, character, bars, density, variation }))
  const { events } = renderStudioClip(cloned(), {
    trackId: o.trackId,
    character,
    bars,
    seed,
    density,
    variation,
  })

  const next = cloned()
  const allocated = allocateClipId(next)
  const clip = {
    id: allocated.id,
    trackId: o.trackId,
    startBeat,
    bars,
    character,
    seed,
    density,
    variation,
    events,
    generatedEvents: clone(events),
    edited: false,
  }
  next.clips = Array.isArray(next.clips) ? next.clips : []
  next.clips.push(clip)
  next.nextClipId = allocated.nextClipId
  next.bars = extendedBars(next, startBeat + bars * 4)
  next.mix = getDawMix(next)
  return next
}

/**
 * v2.5 «Добавить секцию»: пакет из 6 новых клипов — по одному на каждую
 * дорожку (drums, bass, chords, arp, melody, texture). Все клипы получают
 * одинаковые character (default "verse"), bars (default 4), startBeat
 * (снэп 0.5 / clamp, как addGeneratedClip), seed, density, variation; id —
 * последовательные clip-N; nextClipId увеличивается; project.bars продлевается
 * до покрытия; пересечения разрешены. Генерация идёт в одном контексте
 * проекта (key/scale/bpm/progression/style) с одним seed; rng различается по
 * дорожке, поэтому события дорожек разные. Все 6 клипов добавляются всегда
 * (ручное добавление, без energy-gating). Некорректные character/bars/startBeat
 * → клон без изменений. Вход не мутируется.
 */
export function addGeneratedSection(project, options = {}) {
  requireProject(project, "addGeneratedSection")
  const o = isPlainObject(options) ? options : {}
  const cloned = () => clone(project)
  const character = o.character === undefined ? "verse" : SECTION_TYPES[o.character] ? o.character : null
  if (!character) return cloned()
  const bars = validStudioBars(o.bars === undefined ? 4 : o.bars)
  if (bars === null) return cloned()
  let startBeat = 0
  if (o.startBeat !== undefined && o.startBeat !== null) {
    const s = toFinite(o.startBeat)
    if (s === null) return cloned()
    startBeat = clampStartBeat(s, bars)
  }
  const density = normalizeUnit(o.density, DEFAULT_DENSITY)
  const variation = normalizeUnit(o.variation, DEFAULT_VARIATION)
  const seed = normalizeSeed(o.seed, deriveGenSeed(project, { trackId: "section", character, bars, density, variation }))

  const next = cloned()
  const clips = Array.isArray(next.clips) ? next.clips : []
  const used = new Set()
  for (const clip of clips) if (clip && typeof clip.id === "string") used.add(clip.id)
  const nextRaw = toFinite(next.nextClipId)
  let counter = nextRaw !== null && nextRaw >= 1 ? Math.trunc(nextRaw) : 1
  const takeId = () => {
    while (used.has(`clip-${counter}`)) counter += 1
    const id = `clip-${counter}`
    used.add(id)
    counter += 1
    return id
  }

  for (const trackId of TRACK_IDS) {
    const { events } = renderStudioClip(next, { trackId, character, bars, seed, density, variation })
    clips.push({
      id: takeId(),
      trackId,
      startBeat,
      bars,
      character,
      seed,
      density,
      variation,
      events,
      generatedEvents: clone(events),
      edited: false,
    })
  }
  while (used.has(`clip-${counter}`)) counter += 1
  next.clips = clips
  next.nextClipId = counter
  next.bars = extendedBars(next, startBeat + bars * 4)
  next.mix = getDawMix(next)
  return next
}

/**
 * Дублировать клип. startBeat по умолчанию = clip.startBeat + clip.bars*4;
 * переданный startBeat снэпится к 0.5 и клампится. Новый id, авто-продление.
 * events/generatedEvents/параметры/edited копируются.
 */
export function duplicateClip(project, clipId, options = {}) {
  requireProject(project, "duplicateClip")
  const o = isPlainObject(options) ? options : {}
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const src = clips.find((clip) => clip && clip.id === clipId)
  if (!src) return next
  const bars = validStudioBars(src.bars) ?? 2
  const defaultStart = (toFinite(src.startBeat) ?? 0) + bars * 4
  let rawStart = defaultStart
  if (o.startBeat !== undefined && o.startBeat !== null) {
    const s = toFinite(o.startBeat)
    if (s !== null) rawStart = s
  }
  const startBeat = clampStartBeat(rawStart, bars)
  const allocated = allocateClipId(next)
  const copy = {
    id: allocated.id,
    trackId: src.trackId,
    startBeat,
    bars,
    character: src.character,
    seed: src.seed,
    density: src.density,
    variation: src.variation,
    events: clone(Array.isArray(src.events) ? src.events : []),
    generatedEvents: clone(Array.isArray(src.generatedEvents) ? src.generatedEvents : []),
    edited: Boolean(src.edited),
  }
  next.clips = [...clips, copy]
  next.nextClipId = allocated.nextClipId
  next.bars = extendedBars(next, startBeat + bars * 4)
  return next
}

/**
 * Перегенерировать клип: новый сид (если не передан), новые events и
 * generatedEvents, edited=false. Позиция, дорожка, длина, характер, плотность
 * и вариация сохраняются. Без seed — случайный сид, отличный от текущего
 * (rng можно передать для тестов). Неизвестный id → без изменений.
 */
export function regenerateClip(project, clipId, options = {}) {
  requireProject(project, "regenerateClip")
  const o = isPlainObject(options) ? options : {}
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const index = clips.findIndex((clip) => clip && clip.id === clipId)
  if (index < 0) return next
  const clip = clips[index]
  const trackId = TRACK_IDS.includes(clip.trackId) ? clip.trackId : null
  if (!trackId) return next
  const bars = validStudioBars(clip.bars) ?? 2
  const character = SECTION_TYPES[clip.character] ? clip.character : "verse"
  const density = normalizeUnit(clip.density, DEFAULT_DENSITY)
  const variation = normalizeUnit(clip.variation, DEFAULT_VARIATION)
  const rand = rngOrRandom(o.rng)
  let newSeed
  if (o.seed !== undefined && o.seed !== null && o.seed !== "") {
    const s = toFinite(o.seed)
    newSeed = s === null ? randomSeedExcluding(rand, clip.seed) : clamp(Math.trunc(s), 0, MAX_SEED)
  } else {
    newSeed = randomSeedExcluding(rand, clip.seed)
  }
  const { events } = renderStudioClip(next, { trackId, character, bars, seed: newSeed, density, variation })
  clips[index] = {
    ...clip,
    trackId,
    bars,
    character,
    seed: newSeed,
    density,
    variation,
    events,
    generatedEvents: clone(events),
    edited: false,
  }
  next.clips = clips
  return next
}

/** Удалить клип по id. positions/bars/nextClipId не пересчитываются; mix цел. */
export function removeClip(project, clipId) {
  requireProject(project, "removeClip")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const index = clips.findIndex((clip) => clip && clip.id === clipId)
  if (index < 0) return next
  next.clips = clips.filter((_, i) => i !== index)
  return next
}

// ────────────────────────────────────────────────────────────────────────────
//  Конвертация событий при переносе на другую дорожку (§3.5)
// ────────────────────────────────────────────────────────────────────────────

function convertEventsToTrack(events, fromTrack, toTrack, tonic, len) {
  const out = []
  for (const src of Array.isArray(events) ? events : []) {
    if (!src || typeof src !== "object") continue
    const srcBeat = toFinite(src.beat)
    if (srcBeat === null) continue
    const beat = clampEditBeat(srcBeat, len)
    const vel = clampVel(src.vel, DEFAULT_VELOCITY[toTrack] ?? 0.7)
    const srcDur = toFinite(src.dur)

    if (toTrack === "drums") {
      let drum = null
      if (src.kind === "drum") {
        if (DRUM_KINDS.includes(src.drum)) drum = src.drum
        else if (PERC_KINDS.includes(src.drum)) {
          drum = { conga: "tom", bongo: "rim", tambourine: "shaker", clave: "rim", woodblock: "rim" }[src.drum] || "rim"
        } else drum = "snare"
      } else if (src.kind === "note") {
        const m = clampMidi(toFinite(src.midi) ?? tonic)
        if (m < tonic - 4) drum = "kick"
        else if (m < tonic + 5) drum = "snare"
        else if (m >= tonic + 24) drum = "openhat"
        else drum = "hat"
      } else if (src.kind === "fx") {
        const map = { chime: "hat", riser: "crash", impact: "kick", air: "shaker", drone: "tom", reverse: "crash", downlift: "tom" }
        drum = map[src.fx] || "hat"
      }
      if (!drum) continue
      out.push({ kind: "drum", beat, drum, vel })
      continue
    }

    if (toTrack === "perc") {
      let drum = null
      if (src.kind === "drum") {
        if (PERC_KINDS.includes(src.drum)) drum = src.drum
        else if (DRUM_KINDS.includes(src.drum)) {
          drum = { kick: "conga", snare: "bongo", clap: "tambourine", rim: "clave", hat: "tambourine", openhat: "tambourine", tom: "conga", shaker: "tambourine", crash: "woodblock" }[src.drum] || "conga"
        } else drum = "conga"
      } else if (src.kind === "note") {
        const m = clampMidi(toFinite(src.midi) ?? tonic)
        if (m < tonic - 4) drum = "conga"
        else if (m < tonic + 5) drum = "bongo"
        else if (m < tonic + 12) drum = "tambourine"
        else if (m < tonic + 24) drum = "clave"
        else drum = "tambourine"
      } else if (src.kind === "fx") {
        const map = { chime: "clave", riser: "tambourine", impact: "conga", air: "tambourine", drone: "conga", reverse: "tambourine", downlift: "woodblock" }
        drum = map[src.fx] || "tambourine"
      }
      if (!drum) continue
      out.push({ kind: "drum", beat, dur: 0.25, drum, vel })
      continue
    }

    if (toTrack === "fx") {
      let fx = null
      let desiredDur = 1.5
      let fxMidi
      if (src.kind === "fx") {
        fx = FX_KINDS.includes(src.fx) ? src.fx : "riser"
        desiredDur = clamp(srcDur === null ? (fx === "impact" ? 0.625 : 1.5) : srcDur, 0.25, 4)
        if (src.midi !== undefined && Number.isInteger(src.midi) && src.midi >= 0 && src.midi <= 127) fxMidi = src.midi
      } else if (src.kind === "note") {
        const m = clampMidi(toFinite(src.midi) ?? tonic + 12)
        if (m < tonic - 4) { fx = "impact"; desiredDur = 0.625 }
        else if (m >= tonic + 12) { fx = "riser"; desiredDur = 1.5 }
        else { fx = "reverse"; desiredDur = 1.5 }
      } else if (src.kind === "drum") {
        switch (src.drum) {
          case "conga":
          case "bongo":
          case "kick":
          case "tom":
            fx = "impact"; desiredDur = 0.625; break
          case "crash":
          case "openhat":
            fx = "riser"; desiredDur = 1.5; break
          case "snare":
          case "clap":
          case "rim":
          case "tambourine":
            fx = "reverse"; desiredDur = 1.5; break
          default:
            fx = "downlift"; desiredDur = 1.5
        }
      }
      if (!fx) continue
      const dur = r3(Math.min(Math.max(desiredDur, 0.25), Math.max(0.25, len - beat)))
      const event = { kind: "fx", beat, dur, fx, vel }
      if (fxMidi !== undefined) event.midi = fxMidi
      out.push(event)
      continue
    }

    if (toTrack === "texture") {
      let fx = null
      let desiredDur = 1
      let chimeMidi = null
      if (src.kind === "fx") {
        fx = FX_KINDS.includes(src.fx) ? src.fx : "chime"
        desiredDur = clamp(srcDur === null ? 1 : srcDur, 0.25, 4)
        if (fx === "chime") {
          const m = toFinite(src.midi)
          chimeMidi = m === null ? tonic + 24 : clampMidi(m)
        }
      } else if (src.kind === "note") {
        const m = clampMidi(toFinite(src.midi) ?? tonic)
        desiredDur = clamp(srcDur === null ? 1 : srcDur, 0.25, 4)
        if (m < tonic) {
          fx = "impact"
        } else {
          fx = "chime"
          chimeMidi = m
        }
      } else if (src.kind === "drum") {
        switch (src.drum) {
          case "kick":
          case "tom":
            fx = "impact"
            desiredDur = 1
            break
          case "snare":
            fx = "chime"
            chimeMidi = tonic + 24
            desiredDur = 1
            break
          case "clap":
            fx = "chime"
            chimeMidi = tonic + 12
            desiredDur = 1
            break
          case "rim":
            fx = "chime"
            chimeMidi = tonic + 24
            desiredDur = 1
            break
          case "hat":
          case "openhat":
          case "shaker":
            fx = "chime"
            chimeMidi = tonic + 24
            desiredDur = 0.75
            break
          case "crash":
            fx = "riser"
            desiredDur = 1.5
            break
          case "conga":
          case "bongo":
            fx = "impact"
            desiredDur = 0.75
            break
          case "tambourine":
          case "clave":
            fx = "chime"
            chimeMidi = tonic + 24
            desiredDur = 0.75
            break
          case "woodblock":
            fx = "chime"
            chimeMidi = tonic + 24
            desiredDur = 1
            break
          default:
            fx = "chime"
            chimeMidi = tonic + 24
            desiredDur = 1
        }
      }
      if (!fx) continue
      const dur = r3(Math.min(Math.max(desiredDur, 0.25), Math.max(0.25, len - beat)))
      const event = { kind: "fx", beat, dur, fx, vel }
      if (fx === "chime") event.midi = chimeMidi === null ? tonic + 24 : chimeMidi
      out.push(event)
      continue
    }

    // bass | chords | arp | melody
    let midi
    let desiredDur
    if (src.kind === "note") {
      midi = clampMidi(toFinite(src.midi) ?? tonic + 12)
      desiredDur = srcDur !== null && srcDur > 0 ? srcDur : 0.5
    } else if (src.kind === "fx") {
      if (src.fx === "chime") {
        const m = toFinite(src.midi)
        midi = m === null ? tonic + 24 : clampMidi(m)
      } else if (src.fx === "riser") {
        midi = tonic + 12
      } else if (src.fx === "impact") {
        midi = tonic - 12
      } else if (src.fx === "reverse") {
        midi = tonic + 12
      } else if (src.fx === "downlift") {
        midi = tonic - 12
      } else {
        midi = tonic
      }
      desiredDur = clamp(srcDur === null ? 1 : srcDur, 0.25, 4)
    } else if (src.kind === "drum") {
      const map = {
        kick: tonic - 12,
        tom: tonic - 5,
        snare: tonic,
        clap: tonic,
        rim: tonic + 7,
        hat: tonic + 24,
        openhat: tonic + 24,
        shaker: tonic + 24,
        crash: tonic + 36,
      }
      midi = clampMidi(map[src.drum] ?? tonic)
      desiredDur = 0.5
    }
    if (midi === undefined) continue
    const maxDur = Math.max(0.05, len - beat)
    const dur = r3(Math.min(Math.max(desiredDur, 0.05), maxDur))
    const outMidi = toTrack === "keys" ? clamp(Math.round(midi), 48, 88) : clampMidi(midi)
    out.push({ kind: "note", beat, dur, midi: outMidi, vel })
  }
  return sortByBeat(out)
}

/**
 * Переместить клип: startBeat (снэп 0.5, clamp) и/или trackId.
 * При смене дорожки события конвертируются по §3.5, generatedEvents =
 * копия результата, edited=false. При той же дорожке события не трогаются.
 * Авто-продление bars. Неизвестный id или недопустимый trackId → без
 * изменений; нечисловой startBeat игнорируется.
 */
export function moveClip(project, clipId, options = {}) {
  requireProject(project, "moveClip")
  const o = isPlainObject(options) ? options : {}
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const index = clips.findIndex((clip) => clip && clip.id === clipId)
  if (index < 0) return next
  const clip = clips[index]
  let newTrack = clip.trackId
  if (o.trackId !== undefined && o.trackId !== null) {
    if (!TRACK_IDS.includes(o.trackId)) return clone(project)
    newTrack = o.trackId
  }
  const bars = validStudioBars(clip.bars) ?? 2
  const oldStart = toFinite(clip.startBeat) ?? 0
  let startBeat = clampStartBeat(oldStart, bars)
  if (o.startBeat !== undefined && o.startBeat !== null) {
    const s = toFinite(o.startBeat)
    if (s !== null) startBeat = clampStartBeat(s, bars)
  }
  const len = bars * 4
  let events = Array.isArray(clip.events) ? clip.events : []
  let generatedEvents = Array.isArray(clip.generatedEvents) ? clip.generatedEvents : clone(events)
  let edited = Boolean(clip.edited)
  const trackChanged = newTrack !== clip.trackId
  if (trackChanged) {
    const converted = convertEventsToTrack(events, clip.trackId, newTrack, tonicOf(next), len)
    events = converted
    generatedEvents = clone(converted)
    edited = false
  }
  clips[index] = { ...clip, trackId: newTrack, startBeat, events, generatedEvents, edited }
  next.clips = clips
  next.bars = extendedBars(next, startBeat + bars * 4)
  return next
}

/** Длина таймлайна: целое 4..64, не меньше покрытия клипами. */
export function setBars(project, bars) {
  requireProject(project, "setBars")
  const next = clone(project)
  const n = toFinite(bars)
  if (n === null) return next
  const required = requiredBars(next)
  next.bars = clamp(Math.max(Math.round(n), required, STUDIO_MIN_BARS), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  return next
}

/**
 * Сменить встроенный тембр: только style. key/scale/bpm/progression/clips не
 * трогаются. v2.6: выбор встроенного тембра очищает customTimbre.
 */
export function setStyle(project, style) {
  requireProject(project, "setStyle")
  const next = clone(project)
  if (STYLES[style]) {
    next.style = style
    next.customTimbre = null
  }
  return next
}

/** Сменить темп: целое 72..150 (Math.round). Нечисловое → без изменений. */
export function setBpm(project, bpm) {
  requireProject(project, "setBpm")
  const next = clone(project)
  const n = toFinite(bpm)
  if (n === null) return next
  next.bpm = clamp(Math.round(n), MIN_BPM, MAX_BPM)
  return next
}

// ────────────────────────────────────────────────────────────────────────────
//  Редактор событий
// ────────────────────────────────────────────────────────────────────────────

function buildDefaultEvent(trackId, input, len, tonic, character = "verse") {
  const beat = clampEditBeat(toFinite(input.beat) ?? 0, len)
  const vel = r3(clamp(toFinite(input.vel) ?? DEFAULT_VELOCITY[trackId] ?? 0.7, 0.05, 1))

  if (trackId === "drums") {
    const drum = DRUM_KINDS.includes(input.drum) ? input.drum : "snare"
    return { kind: "drum", beat, drum, vel }
  }
  if (trackId === "perc") {
    const drum = PERC_KINDS.includes(input.drum) ? input.drum : PERC_KINDS[0]
    return { kind: "drum", beat, dur: 0.25, drum, vel }
  }
  const durInput = toFinite(input.dur)
  if (trackId === "fx") {
    const defaultFx = character === "build" ? "riser" : character === "chorus" ? "impact" : character === "outro" ? "downlift" : "reverse"
    const fx = TRANSITION_FX_KINDS.includes(input.fx) ? input.fx : defaultFx
    const defDur = fx === "impact" ? 0.625 : 1.5
    const dur = snapEditDur(durInput === null ? defDur : durInput, beat, len)
    return { kind: "fx", beat, dur, fx, vel }
  }
  if (trackId === "texture") {
    const fx = ATMOSPHERE_FX_KINDS.includes(input.fx) ? input.fx : "chime"
    const dur = snapEditDur(durInput === null ? TEXTURE_DEFAULT_DUR : durInput, beat, len)
    const event = { kind: "fx", beat, dur, fx, vel }
    if (fx === "chime") {
      const m = toFinite(input.midi)
      event.midi = m === null ? clampMidi(tonic + 24) : clampMidi(m)
    }
    return event
  }
  const defMidi = tonic + (DEFAULT_MIDI_OFFSET[trackId] ?? 0)
  const defDur = DEFAULT_NOTE_DUR[trackId] ?? 0.5
  const m = toFinite(input.midi)
  const rawMidi = m === null ? defMidi : m
  const midi = trackId === "keys" ? Math.round(clamp(rawMidi, 48, 88)) : clampMidi(rawMidi)
  const dur = snapEditDur(durInput === null ? defDur : durInput, beat, len)
  return { kind: "note", beat, dur, midi, vel }
}

function updateSingleEvent(trackId, before, patch, len, tonic) {
  const base = isPlainObject(before) ? before : {}
  const baseBeat = toFinite(base.beat) ?? 0
  const patchBeat = toFinite(patch.beat)
  const beat = clampEditBeat(patchBeat === null ? baseBeat : patchBeat, len)
  const baseVel = toFinite(base.vel) ?? DEFAULT_VELOCITY[trackId] ?? 0.7
  const patchVel = toFinite(patch.vel)
  const vel = r3(clamp(patchVel === null ? baseVel : patchVel, 0.05, 1))

  if (trackId === "drums") {
    let drum = DRUM_KINDS.includes(base.drum) ? base.drum : "snare"
    if (patch.drum !== undefined && DRUM_KINDS.includes(patch.drum)) drum = patch.drum
    return { kind: "drum", beat, drum, vel }
  }
  if (trackId === "perc") {
    let drum = PERC_KINDS.includes(base.drum) ? base.drum : PERC_KINDS[0]
    if (patch.drum !== undefined && PERC_KINDS.includes(patch.drum)) drum = patch.drum
    return { kind: "drum", beat, dur: 0.25, drum, vel }
  }

  const baseDur = toFinite(base.dur)
  const patchDur = toFinite(patch.dur)
  let dur
  if (patchDur !== null) {
    // Явно заданная длительность квантуется к 0.25 и не меньше 0.25.
    dur = Math.max(0.25, Math.round(patchDur * 4) / 4)
  } else {
    dur = baseDur !== null && baseDur > 0 ? baseDur : trackId === "texture" ? TEXTURE_DEFAULT_DUR : trackId === "fx" ? 1.5 : DEFAULT_NOTE_DUR[trackId] ?? 0.5
  }
  dur = r3(clamp(dur, 0.05, Math.max(0.05, len - beat)))

  if (trackId === "fx") {
    let fx = FX_KINDS.includes(base.fx) ? base.fx : "riser"
    if (patch.fx !== undefined && TRANSITION_FX_KINDS.includes(patch.fx)) fx = patch.fx
    const event = { kind: "fx", beat, dur, fx, vel }
    if (Number.isInteger(base.midi) && base.midi >= 0 && base.midi <= 127) event.midi = base.midi
    if (patch.midi !== undefined && Number.isInteger(patch.midi) && patch.midi >= 0 && patch.midi <= 127) event.midi = patch.midi
    return event
  }

  if (trackId === "texture") {
    let fx = FX_KINDS.includes(base.fx) ? base.fx : "chime"
    if (patch.fx !== undefined && FX_KINDS.includes(patch.fx)) fx = patch.fx
    const event = { kind: "fx", beat, dur, fx, vel }
    if (fx === "chime") {
      const patchMidi = toFinite(patch.midi)
      const baseMidi = toFinite(base.midi)
      if (patchMidi !== null) event.midi = clampMidi(patchMidi)
      else if (baseMidi !== null) event.midi = clampMidi(baseMidi)
      else event.midi = clampMidi(tonic + 24)
    }
    // Для не-chime midi не храним (по контракту updateEvent).
    return event
  }

  const defMidi = tonic + (DEFAULT_MIDI_OFFSET[trackId] ?? 0)
  const baseMidi = toFinite(base.midi)
  const patchMidi = toFinite(patch.midi)
  let midi
  if (patchMidi !== null) midi = clampMidi(patchMidi)
  else if (baseMidi !== null) midi = clampMidi(baseMidi)
  else midi = clampMidi(defMidi)
  return { kind: "note", beat, dur, midi, vel }
}

/**
 * Добавить событие в клип. event может быть частичным: недостающие поля
 * берутся по умолчанию для дорожки (см. спеку §3.2). beat и dur квантуются
 * к 0.25 и зажимаются в длину клипа; edited=true.
 */
export function addEvent(project, clipId, event = {}) {
  requireProject(project, "addEvent")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const index = clips.findIndex((clip) => clip && clip.id === clipId)
  if (index < 0) return next
  const clip = clips[index]
  const trackId = clip.trackId
  if (!TRACK_IDS.includes(trackId)) return next
  const bars = validStudioBars(clip.bars) ?? 2
  const len = bars * 4
  const input = isPlainObject(event) ? event : {}
  const built = buildDefaultEvent(trackId, input, len, tonicOf(next), clip.character)
  const existing = Array.isArray(clip.events) ? clip.events.map((item) => clone(item)) : []
  clip.events = sortByBeat([...existing, built])
  clip.edited = true
  clips[index] = clip
  next.clips = clips
  return next
}

/**
 * Изменить событие по индексу в отсортированном clip.events. patch может
 * содержать beat/dur/midi/drum/fx/vel; kind/track не меняются. Для drums
 * dur/midi игнорируются; для texture при fx !== "chime" midi удаляется;
 * для chime без midi подставляется tonic+24. После смены beat события
 * пересортировываются. edited=true, если событие фактически изменилось.
 * Некорректный индекс/patch → проект без изменений.
 */
export function updateEvent(project, clipId, index, patch) {
  requireProject(project, "updateEvent")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const clipIndex = clips.findIndex((clip) => clip && clip.id === clipId)
  if (clipIndex < 0) return next
  const clip = clips[clipIndex]
  const trackId = clip.trackId
  if (!TRACK_IDS.includes(trackId)) return next
  const events = Array.isArray(clip.events) ? clip.events : []
  const i = toEventIndex(index)
  if (!Number.isInteger(i) || i < 0 || i >= events.length) return next
  if (!isPlainObject(patch)) return next
  const bars = validStudioBars(clip.bars) ?? 2
  const len = bars * 4
  const before = events[i]
  const updated = updateSingleEvent(trackId, before, patch, len, tonicOf(next))
  const changed = JSON.stringify(updated) !== JSON.stringify(before)
  events[i] = updated
  clip.events = sortByBeat(events)
  if (changed) clip.edited = true
  clips[clipIndex] = clip
  next.clips = clips
  return next
}

/** Удалить событие по индексу; edited=true. Некорректный индекс → без изменений. */
export function removeEvent(project, clipId, index) {
  requireProject(project, "removeEvent")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const clipIndex = clips.findIndex((clip) => clip && clip.id === clipId)
  if (clipIndex < 0) return next
  const clip = clips[clipIndex]
  const events = Array.isArray(clip.events) ? clip.events : []
  const i = toEventIndex(index)
  if (!Number.isInteger(i) || i < 0 || i >= events.length) return next
  events.splice(i, 1)
  clip.events = events
  clip.edited = true
  clips[clipIndex] = clip
  next.clips = clips
  return next
}

/** «Сбросить события»: events := generatedEvents, edited=false. */
export function restoreClipEvents(project, clipId) {
  requireProject(project, "restoreClipEvents")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const clipIndex = clips.findIndex((clip) => clip && clip.id === clipId)
  if (clipIndex < 0) return next
  const clip = clips[clipIndex]
  const generated = Array.isArray(clip.generatedEvents) ? clip.generatedEvents : []
  clip.events = sortByBeat(clone(generated))
  clip.edited = false
  clips[clipIndex] = clip
  next.clips = clips
  return next
}

/**
 * v2.5 «Очистить полотно»: у выбранного клипа events = [], edited = true.
 * generatedEvents (снимок генерации) сохраняется, поэтому restoreClipEvents
 * вернёт сгенерированные события и edited=false. bars, startBeat, trackId,
 * seed, generatedEvents, микшер и остальные клипы не меняются; неизвестный
 * clipId → клон без изменений; вход не мутируется; операция идемпотентна.
 */
export function clearClipEvents(project, clipId) {
  requireProject(project, "clearClipEvents")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const clipIndex = clips.findIndex((clip) => clip && clip.id === clipId)
  if (clipIndex < 0) return next
  const clip = clips[clipIndex]
  clip.events = []
  clip.edited = true
  clips[clipIndex] = clip
  next.clips = clips
  return next
}

// ────────────────────────────────────────────────────────────────────────────
//  Партитура
// ────────────────────────────────────────────────────────────────────────────

/** v2.11: midi события — целое 0..127 или массив таких целых (после транспонирования). */
function isValidMidiValue(value) {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 && value <= 127
  if (Array.isArray(value)) return value.every((v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 127)
  return false
}

/** Мягкая нормализация midi для normalizeStoredEvents: число или массив (число → clampMidi). */
function normalizeStoredMidi(raw) {
  if (Array.isArray(raw)) return raw.map((v) => { const n = toFinite(v); return clampMidi(n === null ? 60 : n) })
  const n = toFinite(raw)
  return n === null ? null : clampMidi(n)
}

function isValidStudioEvent(trackId, event) {
  if (!isPlainObject(event)) return false
  const beat = toFinite(event.beat)
  const vel = toFinite(event.vel)
  if (beat === null || beat < 0 || vel === null || vel < 0.05 - 1e-9 || vel > 1 + 1e-9) return false
  if (trackId === "drums") {
    return event.kind === "drum" && DRUM_KINDS.includes(event.drum)
  }
  if (trackId === "perc") {
    return event.kind === "drum" && PERC_KINDS.includes(event.drum)
  }
  const dur = toFinite(event.dur)
  if (dur === null || dur <= 0) return false
  if (trackId === "fx") {
    if (event.kind !== "fx" || !FX_KINDS.includes(event.fx)) return false
    if (event.fx === "chime") return isValidMidiValue(event.midi)
    if (event.midi !== undefined) return isValidMidiValue(event.midi)
    return true
  }
  if (trackId === "texture") {
    if (event.kind !== "fx" || !FX_KINDS.includes(event.fx)) return false
    if (event.fx === "chime") return isValidMidiValue(event.midi)
    if (event.midi !== undefined) return isValidMidiValue(event.midi)
    return true
  }
  if (!TRACK_IDS.includes(trackId)) return false
  return event.kind === "note" && isValidMidiValue(event.midi)
}

function compareText(a, b) {
  const x = String(a)
  const y = String(b)
  return x < y ? -1 : x > y ? 1 : 0
}

/** Сравнение id клипов: числовой суффикс clip-N — по числу, иначе строкой. */
function compareClipIds(a, b) {
  const ma = /^clip-(\d+)$/.exec(String(a))
  const mb = /^clip-(\d+)$/.exec(String(b))
  if (ma && mb) {
    const na = Number(ma[1])
    const nb = Number(mb[1])
    if (na !== nb) return na - nb
  }
  return compareText(a, b)
}

/**
 * Партитура свободной студии: все клипы и их события, без energy-gating.
 * Событие: {...event, beat: clip.startBeat + event.beat, track, clipId}.
 * Сортировка: beat → порядок TRACK_IDS → clipId → индекс события в клипе.
 * Невалидные события/клипы пропускаются; события с beat >= totalBeats — тоже.
 * Дополнительно (устойчивость к «сырому» проекту в обход normalize): событие
 * должно лежать внутри своего клипа — 0 <= beat < clip.bars*4, а для note/fx
 * ещё и beat + dur <= clip.bars*4. Иначе оно не попадает в партитуру.
 */
export function compileStudioScore(project) {
  requireProject(project, "compileStudioScore")
  const customTimbre = normalizeCustomTimbre(project.customTimbre)
  const styleId = STYLES[project.style] ? project.style : "night"
  const style = STYLES[styleId]
  const bpmRaw = toFinite(project.bpm)
  const bpm = bpmRaw === null ? style.bpm : clamp(Math.round(bpmRaw), MIN_BPM, MAX_BPM)
  const key = KEYS[project.key] ? project.key : style.key
  const scaleId = SCALES[project.scale] ? project.scale : style.scale
  const form = FORMS[project.form] ? project.form : style.form
  const seed = normalizeSeed(project.seed, DEFAULT_SEED)
  const barsRaw = toFinite(project.bars)
  const bars = barsRaw === null ? 20 : Math.max(0, Math.round(barsRaw))
  const totalBeats = bars * 4
  const progression = Array.isArray(project.progression) && project.progression.length
    ? project.progression.map((d) => {
        const n = toFinite(d)
        return n === null ? 0 : clamp(Math.floor(n), 0, 6)
      })
    : chooseProgression(seed, styleId)

  const decorated = []
  const clips = Array.isArray(project.clips) ? project.clips : []
  clips.forEach((clip) => {
    if (!isPlainObject(clip)) return
    const trackId = clip.trackId
    if (!TRACK_IDS.includes(trackId)) return
    const events = Array.isArray(clip.events) ? clip.events : []
    const clipBarsRaw = toFinite(clip.bars)
    const clipLen = clipBarsRaw !== null && clipBarsRaw > 0 ? clipBarsRaw * 4 : 0
    if (!(clipLen > 0)) return
    const startRaw = toFinite(clip.startBeat)
    const startBeat = startRaw === null ? 0 : startRaw
    events.forEach((event, eventIndex) => {
      if (!isValidStudioEvent(trackId, event)) return
      const evBeat = toFinite(event.beat)
      // Границы самого клипа: событие вне [0, clip.bars*4) не включаем.
      if (!(evBeat >= 0 && evBeat < clipLen - 1e-9)) return
      // note/fx не должны вылезать за клип длительностью.
      if (event.kind !== "drum") {
        const dur = toFinite(event.dur)
        if (dur === null || !(evBeat + dur <= clipLen + 1e-6)) return
      }
      const absBeat = startBeat + evBeat
      if (!(absBeat >= 0 && absBeat < totalBeats - 1e-9)) return
      decorated.push({
        event: { ...event, beat: r3(absBeat), track: trackId, clipId: clip.id },
        trackOrder: TRACK_INDEX[trackId],
        clipId: String(clip.id),
        eventIndex,
      })
    })
  })
  decorated.sort(
    (a, b) =>
      a.event.beat - b.event.beat ||
      a.trackOrder - b.trackOrder ||
      compareClipIds(a.clipId, b.clipId) ||
      a.eventIndex - b.eventIndex
  )
  return {
    mode: "studio",
    style: styleId,
    bpm,
    totalBeats,
    events: decorated.map((item) => item.event),
    key,
    scale: scaleId,
    form,
    seed,
    progression,
    customTimbre: customTimbre ? clone(customTimbre) : null,
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  Нормализация сохранённого состояния
// ────────────────────────────────────────────────────────────────────────────

function normalizeProgression(raw, seed, styleId) {
  if (!Array.isArray(raw) || raw.length !== 4) return chooseProgression(seed, styleId)
  const out = []
  for (const item of raw) {
    const n = toFinite(item)
    if (n === null) return chooseProgression(seed, styleId)
    out.push(clamp(Math.floor(n), 0, 6))
  }
  return out
}

/**
 * Нормализовать сохранённые события дорожки: оставить только валидные для
 * неё виды, починить/зажать поля, отсортировать по beat. Битые записи
 * отбрасываются. Длительности СОХРАНЯЮТСЯ (не квантуются), т.к. генератор
 * выдаёт, например, 0.27/1.9/3.72; квантуется только beat.
 */
function normalizeStoredEvents(trackId, rawEvents, len, tonic) {
  if (!Array.isArray(rawEvents)) return []
  const out = []
  for (const raw of rawEvents) {
    if (!isPlainObject(raw)) continue
    const rawBeat = toFinite(raw.beat)
    const beat = clampEditBeat(rawBeat === null ? 0 : rawBeat, len)
    const vel = clampVel(raw.vel, DEFAULT_VELOCITY[trackId] ?? 0.7)

    if (trackId === "drums") {
      if (raw.kind !== "drum") continue
      const drum = DRUM_KINDS.includes(raw.drum) ? raw.drum : "snare"
      out.push({ kind: "drum", beat, drum, vel })
      continue
    }

    if (trackId === "perc") {
      if (raw.kind !== "drum" || !PERC_KINDS.includes(raw.drum)) continue
      out.push({ kind: "drum", beat, dur: 0.25, drum: raw.drum, vel })
      continue
    }

    if (trackId === "fx") {
      if (raw.kind !== "fx") continue
      const fx = FX_KINDS.includes(raw.fx) ? raw.fx : "riser"
      const rawDur = toFinite(raw.dur)
      const baseDur = rawDur === null || rawDur <= 0 ? (fx === "impact" ? 0.625 : 1.5) : rawDur
      const dur = clampStoredDur(baseDur, beat, len)
      const event = { kind: "fx", beat, dur, fx, vel }
      if (fx === "chime") {
        const m = normalizeStoredMidi(raw.midi)
        event.midi = m === null ? clampMidi(tonic + 24) : m
      } else if (Array.isArray(raw.midi)) {
        // v2.11: массивы midi (после транспонирования) сохраняем; нецелое число у не-chime, как и раньше, отбрасывается.
        event.midi = normalizeStoredMidi(raw.midi)
      } else if (Number.isInteger(raw.midi) && raw.midi >= 0 && raw.midi <= 127) {
        event.midi = raw.midi
      }
      out.push(event)
      continue
    }

    if (trackId === "texture") {
      if (raw.kind !== "fx") continue
      const fx = FX_KINDS.includes(raw.fx) ? raw.fx : "chime"
      const rawDur = toFinite(raw.dur)
      const baseDur = rawDur === null || rawDur <= 0 ? TEXTURE_DEFAULT_DUR : rawDur
      const dur = clampStoredDur(baseDur, beat, len)
      const event = { kind: "fx", beat, dur, fx, vel }
      if (fx === "chime") {
        const m = normalizeStoredMidi(raw.midi)
        event.midi = m === null ? clampMidi(tonic + 24) : m
      } else if (Array.isArray(raw.midi)) {
        // Необязательный midi для не-chime (например, drone на тонике) сохраняем.
        event.midi = normalizeStoredMidi(raw.midi)
      } else if (Number.isInteger(raw.midi) && raw.midi >= 0 && raw.midi <= 127) {
        event.midi = raw.midi
      }
      out.push(event)
      continue
    }

    // bass | chords | keys | arp | melody
    if (raw.kind !== "note") continue
    const rawMidi = normalizeStoredMidi(raw.midi)
    if (rawMidi === null) continue
    const rawDur = toFinite(raw.dur)
    const defaultDur = DEFAULT_NOTE_DUR[trackId] ?? 0.5
    const baseDur = rawDur === null || rawDur <= 0 ? defaultDur : rawDur
    const dur = clampStoredDur(baseDur, beat, len)
    // v2.10: транспонирование может вывести keys за 48..88 (clamp 0..127) — normalize
    // не должен «откатывать» такие ноты; диапазон 48..88 остаётся у генератора/addEvent.
    out.push({ kind: "note", beat, dur, midi: rawMidi, vel })
  }
  return sortByBeat(out)
}

/**
 * Нормализовать сохранённый проект студии (объект или JSON-строка).
 * Фатально (null): не объект/массив/битый JSON, version !== 2,
 * clips присутствует и не является массивом. Всё остальное чинится:
 * style/key/scale/bpm/seed/form/progression/mix, клипы (валидные дорожки,
 * уникальные id, bars 1/2/4/8, startBeat 0.5-сетка, сиды, параметры),
 * события (фильтр по дорожке, clamp, сортировка), generatedEvents,
 * edited, nextClipId = max(текущий, max numeric id + 1), bars с учётом
 * покрытия клипами. Лишние поля отбрасываются.
 */
export function normalizeStudioProject(raw) {
  let input = raw
  if (typeof input === "string") {
    try {
      input = JSON.parse(input)
    } catch {
      return null
    }
  }
  if (!isPlainObject(input)) return null
  if (input.version !== STUDIO_VERSION) return null
  if (input.clips !== undefined && input.clips !== null && !Array.isArray(input.clips)) return null

  const customTimbre = normalizeCustomTimbre(input.customTimbre)
  let styleId = STYLES[input.style] ? input.style : "night"
  // Свой тембр: база — baseStyle; если style не совпадает, побеждает baseStyle.
  if (customTimbre) styleId = customTimbre.baseStyle
  const style = STYLES[styleId]
  const keyId = KEYS[input.key] ? input.key : style.key
  const scaleId = SCALES[input.scale] ? input.scale : style.scale
  const bpmRaw = toFinite(input.bpm)
  const bpm = bpmRaw === null ? style.bpm : clamp(Math.round(bpmRaw), MIN_BPM, MAX_BPM)
  const seed = normalizeSeed(input.seed, DEFAULT_SEED)
  const formId = FORMS[input.form] ? input.form : style.form
  const progression = normalizeProgression(input.progression, seed, styleId)
  const tonic = 48 + KEYS[keyId].semitone
  const rawClips = Array.isArray(input.clips) ? input.clips : []

  // Числовые id вида clip-N → nextClipId не меньше max(N)+1.
  let maxNumeric = 0
  for (const rc of rawClips) {
    if (isPlainObject(rc) && typeof rc.id === "string") {
      const match = /^clip-(\d+)$/.exec(rc.id)
      if (match) maxNumeric = Math.max(maxNumeric, Number.parseInt(match[1], 10) || 0)
    }
  }
  const rawNextValue = toFinite(input.nextClipId)
  const rawNext = rawNextValue !== null && rawNextValue >= 1 ? Math.trunc(rawNextValue) : 1
  let nextCounter = Math.max(rawNext, maxNumeric + 1, 1)

  const usedIds = new Set()
  const clips = []
  rawClips.forEach((rc, index) => {
    if (!isPlainObject(rc)) return
    const trackId = rc.trackId
    if (!TRACK_IDS.includes(trackId)) return
    const bars = snapStudioBars(rc.bars, 1)
    const len = bars * 4
    const character = SECTION_TYPES[rc.character] ? rc.character : "verse"
    const startRaw = toFinite(rc.startBeat)
    const startBeat = clampStartBeat(startRaw === null ? 0 : startRaw, bars)

    let clipSeed
    if (rc.seed === undefined || rc.seed === null || rc.seed === "") {
      clipSeed = deriveClipSeed(seed, trackId, String(rc.id ?? `index-${index}`), "studio")
    } else {
      const s = toFinite(rc.seed)
      clipSeed = s === null ? deriveClipSeed(seed, trackId, String(rc.id ?? `index-${index}`), "studio") : clamp(Math.trunc(s), 0, MAX_SEED)
    }
    const density = normalizeUnit(rc.density, DEFAULT_DENSITY)
    const variation = normalizeUnit(rc.variation, DEFAULT_VARIATION)

    const events = normalizeStoredEvents(trackId, rc.events, len, tonic)
    let generatedEvents = normalizeStoredEvents(trackId, rc.generatedEvents, len, tonic)
    if (!Array.isArray(rc.generatedEvents) || generatedEvents.length === 0) {
      generatedEvents = clone(events)
    }
    const edited = Boolean(rc.edited)

    let id
    if (typeof rc.id === "string" && rc.id.trim() !== "" && !usedIds.has(rc.id)) {
      id = rc.id
    } else {
      do {
        id = `clip-${nextCounter}`
        nextCounter += 1
      } while (usedIds.has(id))
    }
    usedIds.add(id)
    clips.push({
      id,
      trackId,
      startBeat,
      bars,
      character,
      seed: clipSeed,
      density,
      variation,
      events,
      generatedEvents,
      edited,
    })
  })

  const nextClipId = Math.max(nextCounter, rawNext, maxNumeric + 1, 1)

  const rawBars = toFinite(input.bars)
  let bars = rawBars === null ? 20 : clamp(Math.round(rawBars), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  let required = STUDIO_MIN_BARS
  for (const clip of clips) {
    required = Math.max(required, Math.ceil((clip.startBeat + clip.bars * 4) / 4))
  }
  bars = clamp(Math.max(bars, required), STUDIO_MIN_BARS, STUDIO_MAX_BARS)

  const mix = getDawMix({ mix: input.mix })

  return {
    version: STUDIO_VERSION,
    mode: "studio",
    style: styleId,
    key: keyId,
    scale: scaleId,
    bpm,
    progression,
    seed,
    form: formId,
    bars,
    clips,
    nextClipId,
    customTimbre,
    mix,
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  v2.6: мультивыбор — групповое перемещение/удаление клипов и событий
// ────────────────────────────────────────────────────────────────────────────

function normalizeClipIdList(clipIds) {
  if (Array.isArray(clipIds)) return clipIds.filter((id) => typeof id === "string" && id !== "")
  if (typeof clipIds === "string" && clipIds !== "") return [clipIds]
  return []
}

function uniqueClipIds(project, clipIds) {
  const clips = Array.isArray(project.clips) ? project.clips : []
  const existing = new Set(clips.filter((c) => c && typeof c.id === "string").map((c) => c.id))
  return Array.from(new Set(normalizeClipIdList(clipIds))).filter((id) => existing.has(id))
}

function normalizeIndexList(indexes) {
  if (!Array.isArray(indexes)) {
    const i = toEventIndex(indexes)
    return Number.isInteger(i) ? [i] : []
  }
  const out = []
  for (const raw of indexes) {
    const i = toEventIndex(raw)
    if (Number.isInteger(i)) out.push(i)
  }
  return Array.from(new Set(out))
}

/**
 * План группового перемещения клипов: { deltaBeat, deltaRow } — фактические
 * сдвиги. deltaBeat снэпится к 0.5 и клампится так, чтобы все startBeat ≥ 0 и
 * конец ≤ 64 тактов (256 долей; авто-продление до 64 разрешено). deltaRow —
 * целое −5..5; если хотя бы у одного выбранного целевая дорожка вне 0..5 →
 * deltaRow = 0. Пустые/неизвестные id → {0,0}. Вход не мутируется.
 */
export function planClipGroupMove(project, clipIds, deltaBeat = 0, deltaRow = 0) {
  requireProject(project, "planClipGroupMove")
  const ids = uniqueClipIds(project, clipIds)
  if (!ids.length) return { deltaBeat: 0, deltaRow: 0 }
  const selected = project.clips.filter((clip) => clip && ids.includes(clip.id))
  if (!selected.length) return { deltaBeat: 0, deltaRow: 0 }

  const rowRaw = toFinite(deltaRow)
  let rowDelta = rowRaw !== null && Number.isInteger(rowRaw) ? clamp(rowRaw, -5, 5) : 0
  if (rowDelta !== 0) {
    for (const clip of selected) {
      const from = TRACK_INDEX[clip.trackId]
      if (from === undefined || from + rowDelta < 0 || from + rowDelta >= TRACK_IDS.length) {
        rowDelta = 0
        break
      }
    }
  }

  const rawBeat = toFinite(deltaBeat)
  const snapped = rawBeat === null ? 0 : Math.round(rawBeat / STUDIO_SNAP_BEATS) * STUDIO_SNAP_BEATS
  let minStart = Infinity
  let maxEnd = -Infinity
  for (const clip of selected) {
    const start = Math.max(0, toFinite(clip.startBeat) ?? 0)
    const bars = validStudioBars(clip.bars) ?? 2
    minStart = Math.min(minStart, start)
    maxEnd = Math.max(maxEnd, start + bars * 4)
  }
  const lower = -minStart
  const upper = STUDIO_MAX_BARS * 4 - maxEnd
  let actual = 0
  if (upper >= lower - 1e-9) actual = r3(clamp(snapped, lower, upper))
  if (actual === 0) actual = 0
  return { deltaBeat: actual, deltaRow: rowDelta }
}

/**
 * Групповой сдвиг клипов: применяет planClipGroupMove; для каждого выбранного
 * меняет startBeat и (при deltaRow ≠ 0) trackId с конвертацией событий как в
 * moveClip (generatedEvents = копия результата, edited = false; на той же
 * дорожке события/edited не трогаются). Авто-продление bars; id/nextClipId/
 * остальные клипы не меняются. Нулевой план → клон. Вход не мутируется.
 */
export function moveClips(project, clipIds, deltaBeat = 0, deltaRow = 0) {
  requireProject(project, "moveClips")
  const next = clone(project)
  const plan = planClipGroupMove(project, clipIds, deltaBeat, deltaRow)
  if (plan.deltaBeat === 0 && plan.deltaRow === 0) return next
  const ids = new Set(uniqueClipIds(project, clipIds))
  if (!ids.size) return next
  const clips = Array.isArray(next.clips) ? next.clips : []
  const tonic = tonicOf(next)
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i]
    if (!clip || !ids.has(clip.id)) continue
    const bars = validStudioBars(clip.bars) ?? 2
    const len = bars * 4
    const oldTrack = clip.trackId
    let newTrack = oldTrack
    if (plan.deltaRow !== 0 && TRACK_INDEX[oldTrack] !== undefined) {
      const target = TRACK_IDS[TRACK_INDEX[oldTrack] + plan.deltaRow]
      if (target && target !== oldTrack) newTrack = target
    }
    let events = Array.isArray(clip.events) ? clip.events : []
    let generatedEvents = Array.isArray(clip.generatedEvents) ? clip.generatedEvents : clone(events)
    let edited = Boolean(clip.edited)
    if (newTrack !== oldTrack) {
      const converted = convertEventsToTrack(events, oldTrack, newTrack, tonic, len)
      events = converted
      generatedEvents = clone(converted)
      edited = false
    }
    clips[i] = {
      ...clip,
      trackId: newTrack,
      startBeat: r3((toFinite(clip.startBeat) ?? 0) + plan.deltaBeat),
      events,
      generatedEvents,
      edited,
    }
  }
  next.clips = clips
  let maxEnd = 0
  for (const clip of clips) {
    if (!clip) continue
    const bars = validStudioBars(clip.bars) ?? 2
    maxEnd = Math.max(maxEnd, (toFinite(clip.startBeat) ?? 0) + bars * 4)
  }
  next.bars = extendedBars(next, maxEnd)
  return next
}

/**
 * Удалить клипы по списку id: новый проект без них; невалидные id
 * игнорируются; nextClipId не уменьшается, bars не пересчитывается; пустой
 * список/неизвестные id → клон без изменений. Вход не мутируется.
 */
export function removeClips(project, clipIds) {
  requireProject(project, "removeClips")
  const next = clone(project)
  const ids = new Set(uniqueClipIds(project, clipIds))
  if (!ids.size) return next
  const clips = Array.isArray(next.clips) ? next.clips : []
  next.clips = clips.filter((clip) => !(clip && ids.has(clip.id)))
  return next
}

/**
 * План группового сдвига событий клипа: { deltaBeat } — фактический сдвиг
 * (снэп 0.25), clamp так, чтобы все выбранные beat ≥ 0 и конец ≤ bars*4.
 * Конец события: note/fx — beat + dur; drums — окно 0.25 доли. Верхняя
 * граница округляется вниз к 0.25, чтобы beat остались на сетке. Пустые/
 * невалидные индексы, неизвестный клип, сдвиг 0 → { deltaBeat: 0 }.
 */
export function planEventGroupMove(project, clipId, indexes, deltaBeat = 0) {
  requireProject(project, "planEventGroupMove")
  const zero = { deltaBeat: 0 }
  const clips = Array.isArray(project.clips) ? project.clips : []
  const clip = clips.find((c) => c && c.id === clipId)
  if (!clip) return zero
  const events = Array.isArray(clip.events) ? clip.events : []
  const bars = validStudioBars(clip.bars) ?? 2
  const len = bars * 4
  const idxs = normalizeIndexList(indexes).filter((i) => i >= 0 && i < events.length)
  if (!idxs.length) return zero
  const raw = toFinite(deltaBeat)
  const snapped = raw === null ? 0 : Math.round(raw / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS
  let minBeat = Infinity
  let maxEnd = -Infinity
  for (const i of idxs) {
    const ev = events[i]
    if (!ev || typeof ev !== "object") continue
    const beat = toFinite(ev.beat)
    if (beat === null) continue
    const dur = ev.kind === "drum" ? EVENT_SNAP_BEATS : Math.max(0.05, toFinite(ev.dur) ?? 0)
    minBeat = Math.min(minBeat, beat)
    maxEnd = Math.max(maxEnd, beat + dur)
  }
  if (!Number.isFinite(minBeat) || !Number.isFinite(maxEnd)) return zero
  const lower = -minBeat
  const upper = Math.floor((len - maxEnd + 1e-9) / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS
  if (upper < lower - 1e-9) return zero
  let actual = r3(clamp(snapped, lower, upper))
  if (actual === 0) actual = 0
  return { deltaBeat: actual }
}

/**
 * Сдвинуть выбранные события клипа на общий фактический сдвиг (план
 * planEventGroupMove): beat += deltaBeat, сортировка по beat, edited = true,
 * generatedEvents не меняется, остальные события на месте. Пустые/невалидные
 * индексы или нулевой сдвиг → клон без изменений. Вход не мутируется.
 */
export function moveEvents(project, clipId, indexes, deltaBeat = 0) {
  requireProject(project, "moveEvents")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const ci = clips.findIndex((c) => c && c.id === clipId)
  if (ci < 0) return next
  const clip = clips[ci]
  const events = Array.isArray(clip.events) ? clip.events : []
  const idxs = normalizeIndexList(indexes).filter((i) => i >= 0 && i < events.length)
  if (!idxs.length) return next
  const plan = planEventGroupMove(project, clipId, indexes, deltaBeat)
  if (!plan.deltaBeat) return next
  const set = new Set(idxs)
  for (let i = 0; i < events.length; i += 1) {
    if (!set.has(i)) continue
    const ev = events[i]
    if (!ev || typeof ev !== "object") continue
    events[i] = { ...ev, beat: r3((toFinite(ev.beat) ?? 0) + plan.deltaBeat) }
  }
  clip.events = sortByBeat(events)
  clip.edited = true
  clips[ci] = clip
  next.clips = clips
  return next
}

/**
 * Удалить выбранные события клипа (уникальные валидные индексы): новый
 * проект без них, edited = true, generatedEvents не меняется, порядок
 * остальных сохраняется. Пустые/невалидные индексы → клон без изменений.
 * Вход не мутируется.
 */
export function removeEvents(project, clipId, indexes) {
  requireProject(project, "removeEvents")
  const next = clone(project)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const ci = clips.findIndex((c) => c && c.id === clipId)
  if (ci < 0) return next
  const clip = clips[ci]
  const events = Array.isArray(clip.events) ? clip.events : []
  const idxs = normalizeIndexList(indexes).filter((i) => i >= 0 && i < events.length)
  if (!idxs.length) return next
  const set = new Set(idxs)
  clip.events = events.filter((_, i) => !set.has(i))
  clip.edited = true
  clips[ci] = clip
  next.clips = clips
  return next
}

// ────────────────────────────────────────────────────────────────────────────
//  v2.10: транспонирование (вся композиция / клипы / события)
// ────────────────────────────────────────────────────────────────────────────

function normalizeSemitones(value) {
  const n = toFinite(value)
  return n === null ? 0 : Math.trunc(n)
}

/**
 * Сдвинуть высоту события: числовой midi или массив midi (каждый элемент),
 * clamp 0..127. События без midi (drums/perc, air/riser/impact/reverse/downlift)
 * не меняются. Если реально ничего не изменилось (например, clamp), возвращаем
 * event: null — исходный объект переиспользуется. Возвращает { event, changed }.
 */
function shiftEventMidi(event, semitones) {
  if (!isPlainObject(event) || event.midi === undefined || event.midi === null) return { event: null, changed: false }
  const shiftOne = (v) => (typeof v === "number" && Number.isFinite(v) ? clamp(v + semitones, 0, 127) : v)
  const midi = event.midi
  if (Array.isArray(midi)) {
    let changed = false
    const next = midi.map((v) => {
      const shifted = shiftOne(v)
      if (shifted !== v) changed = true
      return shifted
    })
    return changed ? { event: { ...event, midi: next }, changed: true } : { event: null, changed: false }
  }
  if (typeof midi !== "number" || !Number.isFinite(midi)) return { event: null, changed: false }
  const shifted = shiftOne(midi)
  return shifted === midi ? { event: null, changed: false } : { event: { ...event, midi: shifted }, changed: true }
}

/** Сдвинуть массив событий; changed — число событий, где изменился хотя бы один midi. */
function transposeEventList(events, semitones) {
  if (!Array.isArray(events)) return { events, changed: 0 }
  let changed = 0
  const out = events.map((event) => {
    const res = shiftEventMidi(event, semitones)
    if (res.changed) {
      changed += 1
      return res.event
    }
    return event
  })
  return { events: out, changed }
}

/**
 * Транспонировать ВСЮ композицию: events и generatedEvents всех клипов
 * сдвигаются на semitones (clamp 0..127; только события с midi), key проекта —
 * shiftKey(key, semitones). edited не меняется; остальные поля сохраняются.
 * changed — число событий в events, у которых реально изменился midi.
 * semitones: целое (trunc); 0/NaN → клон, changed 0.
 * Возвращает { project, changed, semitones, key, previousKey }.
 */
export function transposeComposition(project, semitones) {
  requireProject(project, "transposeComposition")
  const next = clone(project)
  const step = normalizeSemitones(semitones)
  const previousKey = project.key
  let changed = 0
  if (step !== 0) {
    const clips = Array.isArray(next.clips) ? next.clips : []
    for (const clip of clips) {
      if (!clip || typeof clip !== "object") continue
      // events — пользовательские события (по ним считаем changed);
      // generatedEvents — снимок генерации, сдвигаем идентично (restore остаётся в новой тональности).
      const ev = transposeEventList(clip.events, step)
      clip.events = ev.events
      changed += ev.changed
      const gen = transposeEventList(clip.generatedEvents, step)
      clip.generatedEvents = gen.events
    }
    const nextKey = shiftKey(previousKey, step)
    if (nextKey) next.key = nextKey
  }
  return { project: next, changed, semitones: step, key: next.key, previousKey }
}

/**
 * Транспонировать выбранные клипы: сдвигаются только events (тональные
 * события), generatedEvents остаётся исходным снимком, key проекта не меняется.
 * edited=true только у клипов с changed>0 (иначе edited не трогаем).
 * clipIds — массив/строка; уникальные существующие id (неизвестные игнорируются).
 * Возвращает { project, changed, clipIds, semitones }.
 */
export function transposeClips(project, clipIds, semitones) {
  requireProject(project, "transposeClips")
  const next = clone(project)
  const step = normalizeSemitones(semitones)
  const ids = uniqueClipIds(project, clipIds)
  let changed = 0
  if (step !== 0 && ids.length) {
    const selected = new Set(ids)
    const clips = Array.isArray(next.clips) ? next.clips : []
    for (const clip of clips) {
      if (!clip || typeof clip !== "object" || !selected.has(clip.id)) continue
      const ev = transposeEventList(clip.events, step)
      clip.events = ev.events
      if (ev.changed > 0) {
        clip.edited = true
        changed += ev.changed
      }
    }
  }
  return { project: next, changed, clipIds: ids.slice(), semitones: step }
}

/**
 * Транспонировать выбранные события клипа: сдвигаются только midi у событий
 * с индексами indexes (уникальные валидные; тональные; без midi пропускаются).
 * Остальные события, порядок/индексы, generatedEvents и key не меняются.
 * edited=true только если changed>0. Возвращает { project, changed, indexes, semitones }.
 */
export function transposeEvents(project, clipId, indexes, semitones) {
  requireProject(project, "transposeEvents")
  const next = clone(project)
  const step = normalizeSemitones(semitones)
  const clips = Array.isArray(next.clips) ? next.clips : []
  const clip = typeof clipId === "string" ? clips.find((c) => c && c.id === clipId) : null
  let idxs = []
  let changed = 0
  if (clip && Array.isArray(clip.events)) {
    idxs = normalizeIndexList(indexes).filter((i) => i >= 0 && i < clip.events.length)
    if (step !== 0 && idxs.length) {
      for (const i of idxs) {
        const res = shiftEventMidi(clip.events[i], step)
        if (res.changed) {
          clip.events[i] = res.event
          changed += 1
        }
      }
    }
  }
  if (changed > 0) clip.edited = true
  return { project: next, changed, indexes: idxs.slice(), semitones: step }
}
