/**
 * Мини-DAW «Итерация» — модель проекта.
 *
 * Чистые функции: принимают проект, возвращают НОВЫЙ проект (вход не
 * мутируется). Внутри — structuredClone (с fallback на JSON для старых
 * браузеров). Модуль не трогает DOM, localStorage и сеть.
 *
 * Соглашения (зафиксированы в тестах):
 *  - seed — целое 0..999999; дробное → Math.trunc; отрицательное → 0;
 *    пустое/нечисловое → текущее значение (или 4821 в createProject).
 *  - bpm — целое 72..150 (Math.round).
 *  - density/variation/energy/громкости/master — числа 0..1 (кламп).
 *  - Замок защищает сид клипа от ПАКЕТНЫХ операций: regenerateAllClips и
 *    rerollSection не меняют locked-клипы. Явные действия с клипом
 *    (rerollClip, setClipParams) работают и под замком; locked остаётся true.
 *  - mute важнее solo: модель хранит оба массива без дублей; приоритет
 *    реализует audio.js (и UI при отображении).
 */
import { pick } from "../rng.js"
import {
  STYLES,
  KEYS,
  SCALES,
  FORMS,
  SECTION_TYPES,
  TRACKS,
  TRACK_IDS,
  DEFAULT_CLIP_DENSITY,
  DEFAULT_CLIP_VARIATION,
  DEFAULT_MASTER_VOLUME,
  generateStructure,
  chooseProgression,
  deriveClipSeeds,
  defaultMix,
} from "./generator.js"

export const STORAGE_KEY = "iteration8:daw:v1"

const DEFAULT_SEED = 4821
const MAX_SEED = 999999
const MIN_BPM = 72
const MAX_BPM = 150
const MIDDLE_TYPES = ["verse", "build", "chorus", "bridge"]
const VALID_BARS = [2, 4, 8]
const MIN_TOTAL_BARS = 8
const MAX_TOTAL_BARS = 32

// ────────────────────────────────────────────────────────────────────────────
//  Утилиты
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
const r2 = (value) => Math.round(value * 100) / 100

function toFinite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** Сид: целое 0..999999; нечисловое → fallback; отрицательное → 0. */
function normalizeSeed(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback
  const n = toFinite(value)
  if (n === null) return fallback
  return clamp(Math.trunc(n), 0, MAX_SEED)
}

/** Число 0..1: нечисловое → fallback. */
function normalizeUnit(value, fallback) {
  const n = toFinite(value)
  return n === null ? fallback : clamp01(n)
}

function validStyleId(styleId) {
  return STYLES[styleId] ? styleId : "night"
}

function midEnergy(type) {
  const spec = SECTION_TYPES[type]
  return r2((spec.energy[0] + spec.energy[1]) / 2)
}

function nearestFrom(list, value) {
  let best = list[0]
  let bestDist = Math.abs(list[0] - value)
  for (const item of list) {
    const dist = Math.abs(item - value)
    if (dist < bestDist - 1e-9) {
      best = item
      bestDist = dist
    }
  }
  return best
}

/** Ближайшие допустимые такты: 2, 4 или 8. */
function snapBars(value) {
  const n = toFinite(value)
  if (n === null) return null
  if (n <= 2) return 2
  if (n < 6) return 4
  return 8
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
function nextDistinctSeed(rand, oldSeed) {
  let seed = oldSeed
  for (let attempt = 0; attempt < 16; attempt += 1) {
    seed = randomSeedFrom(rand)
    if (seed !== oldSeed) return seed
  }
  return seed
}

function rngOrRandom(rng) {
  return typeof rng === "function" ? rng : Math.random
}

/** Взвешенный выбор из пар [значение, вес]. */
function weightedPick(rand, pairs) {
  const total = pairs.reduce((sum, [, weight]) => sum + weight, 0)
  let roll = rand() * total
  for (const [value, weight] of pairs) {
    roll -= weight
    if (roll < 0) return value
  }
  return pairs[pairs.length - 1][0]
}

// ────────────────────────────────────────────────────────────────────────────
//  Микс
// ────────────────────────────────────────────────────────────────────────────

function cleanTrackList(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const id of list) {
    if (TRACK_IDS.includes(id) && !out.includes(id)) out.push(id)
  }
  return out
}

function normalizeMix(rawMix) {
  const base = defaultMix()
  const src = rawMix && typeof rawMix === "object" && !Array.isArray(rawMix) ? rawMix : {}
  const volumes = src.volumes && typeof src.volumes === "object" && !Array.isArray(src.volumes) ? src.volumes : {}
  for (const track of TRACKS) {
    base.volumes[track.id] = normalizeUnit(volumes[track.id], track.defaultVolume)
  }
  base.muted = cleanTrackList(src.muted)
  base.solo = cleanTrackList(src.solo)
  base.master = normalizeUnit(src.master, DEFAULT_MASTER_VOLUME)
  return base
}

/** Копия микса: { volumes:{все 6 дорожек}, muted:[], solo:[], master } — без мутации проекта. */
export function getMix(project) {
  return normalizeMix(project && project.mix)
}

// ────────────────────────────────────────────────────────────────────────────
//  Создание проекта
// ────────────────────────────────────────────────────────────────────────────

/** Случайный сид 1..999999. Второй аргумент (rng) — для тестов. */
export function newSeed(rng) {
  return randomSeedFrom(rngOrRandom(rng))
}

function freshClips(seed, sections, salt = "") {
  const seeds = deriveClipSeeds(seed, sections, salt)
  const clips = {}
  for (const section of sections) {
    for (const trackId of TRACK_IDS) {
      const key = `${trackId}:${section.id}`
      clips[key] = {
        seed: seeds[key] || 1,
        density: DEFAULT_CLIP_DENSITY,
        variation: DEFAULT_CLIP_VARIATION,
        locked: false,
      }
    }
  }
  return clips
}

function assembleProject({ seed, style, form, key, scale, bpm, progression, sections, clips, mix }) {
  return {
    version: 1,
    seed,
    style,
    form,
    key,
    scale,
    bpm,
    progression: progression.slice(),
    sections,
    clips,
    mix: normalizeMix(mix),
  }
}

/**
 * Новый проект. opts: { seed?, style?, form? }. По умолчанию — сид 4821,
 * «Ночной город», форма из стиля (night → classic), дефолтные key/scale/bpm.
 */
export function createProject(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {}
  const seed = normalizeSeed(o.seed, DEFAULT_SEED)
  const styleId = STYLES[o.style] ? o.style : "night"
  const style = STYLES[styleId]
  const formId = FORMS[o.form] ? o.form : style.form
  const structure = generateStructure({ seed, style: styleId, form: formId })
  const clips = freshClips(seed, structure.sections, structure.form)
  return assembleProject({
    seed,
    style: styleId,
    form: structure.form,
    key: style.key,
    scale: style.scale,
    bpm: style.bpm,
    progression: structure.progression,
    sections: structure.sections,
    clips,
    mix: defaultMix(),
  })
}

// ────────────────────────────────────────────────────────────────────────────
//  Нормализация сохранённого состояния
// ────────────────────────────────────────────────────────────────────────────

function normalizeSectionId(id, index) {
  if (typeof id === "string" && id.trim() !== "") return id
  return `s${index}`
}

function normalizeSection(sec, index, count) {
  const s = sec && typeof sec === "object" && !Array.isArray(sec) ? sec : {}
  const allowedAtPos = index === 0 ? ["intro"] : index === count - 1 ? ["outro"] : MIDDLE_TYPES
  if (!allowedAtPos.includes(s.type)) {
    // Тип недопустим для позиции — чиним: края всегда intro/outro, середина verse.
    const type = index === 0 ? "intro" : index === count - 1 ? "outro" : "verse"
    const spec = SECTION_TYPES[type]
    return {
      id: normalizeSectionId(s.id, index),
      type,
      label: spec.label,
      bars: type === "verse" ? 4 : spec.bars[0],
      energy: midEnergy(type),
    }
  }
  const spec = SECTION_TYPES[s.type]
  const snapped = snapBars(s.bars)
  const bars = snapped === null ? spec.bars[0] : snapped
  const nE = toFinite(s.energy)
  const energy = nE === null ? midEnergy(s.type) : clamp01(nE)
  return {
    id: normalizeSectionId(s.id, index),
    type: s.type,
    label: spec.label,
    bars,
    energy,
  }
}

function uniqueSectionIds(sections) {
  const seen = new Set()
  sections.forEach((section, index) => {
    if (!seen.has(section.id)) {
      seen.add(section.id)
      return
    }
    let candidate = `s${index}`
    let suffix = 1
    while (seen.has(candidate)) {
      candidate = `s${index}_${suffix}`
      suffix += 1
    }
    section.id = candidate
    seen.add(candidate)
  })
  return sections
}

function normalizeProgression(raw) {
  if (!Array.isArray(raw) || raw.length !== 4) return null
  const out = []
  for (const item of raw) {
    const n = toFinite(item)
    if (n === null) return null
    out.push(clamp(Math.floor(n), 0, 6))
  }
  return out
}

function normalizeClips(rawClips, sections, seed, form, style) {
  const src = rawClips && typeof rawClips === "object" && !Array.isArray(rawClips) ? rawClips : {}
  const derived = deriveClipSeeds(seed, sections, form)
  const clips = {}
  for (const section of sections) {
    for (const trackId of TRACK_IDS) {
      const key = `${trackId}:${section.id}`
      const rawClip = src[key] && typeof src[key] === "object" && !Array.isArray(src[key]) ? src[key] : null
      const fallbackSeed = derived[key] || 1
      const clipSeed = rawClip ? normalizeSeed(rawClip.seed, fallbackSeed) : fallbackSeed
      clips[key] = {
        seed: clipSeed,
        density: normalizeUnit(rawClip ? rawClip.density : undefined, DEFAULT_CLIP_DENSITY),
        variation: normalizeUnit(rawClip ? rawClip.variation : undefined, DEFAULT_CLIP_VARIATION),
        locked: Boolean(rawClip && rawClip.locked),
      }
    }
  }
  return clips
}

/**
 * Нормализовать сохранённый/частичный проект. Возвращает валидный проект или
 * null при фатальной ошибке (не объект/строка не JSON, version !== 1).
 *
 * Сохраняет валидную ручную структуру: 5–8 секций, первая intro, последняя
 * outro, bars ∈ {2,4,8}, energy 0..1, сумма тактов 8..32 (в т.ч. вне 16..24 —
 * это ручная правка, её не сбрасываем). Недостающие секции/клипы/микс
 * заполняются, лишние клипы удаляются, значения зажимаются. Если секции
 * отсутствуют/невалидны по форме или сумме тактов — структура генерируется
 * заново по seed/style/form.
 */
export function normalizeProject(raw) {
  let input = raw
  if (typeof input === "string") {
    try {
      input = JSON.parse(input)
    } catch {
      return null
    }
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) return null
  if (input.version !== 1) return null

  const seed = normalizeSeed(input.seed, DEFAULT_SEED)
  const styleId = STYLES[input.style] ? input.style : "night"
  const style = STYLES[styleId]
  const formId = FORMS[input.form] ? input.form : style.form
  const key = KEYS[input.key] ? input.key : style.key
  const scaleId = SCALES[input.scale] ? input.scale : style.scale
  const bpmRaw = toFinite(input.bpm)
  const bpm = bpmRaw === null ? style.bpm : clamp(Math.round(bpmRaw), MIN_BPM, MAX_BPM)

  let progression = normalizeProgression(input.progression)
  let sections = null
  const rawSections = input.sections
  if (Array.isArray(rawSections) && rawSections.length >= 5 && rawSections.length <= 8) {
    const candidate = uniqueSectionIds(rawSections.map((sec, index) => normalizeSection(sec, index, rawSections.length)))
    const totalBars = candidate.reduce((sum, sec) => sum + sec.bars, 0)
    if (totalBars >= MIN_TOTAL_BARS && totalBars <= MAX_TOTAL_BARS) sections = candidate
  }
  if (!sections) {
    const generated = generateStructure({ seed, style: styleId, form: formId })
    sections = generated.sections
    if (!progression) progression = generated.progression
  }
  if (!progression) progression = chooseProgression(seed, styleId)

  const clips = normalizeClips(input.clips, sections, seed, formId, styleId)
  const mix = normalizeMix(input.mix)
  return assembleProject({ seed, style: styleId, form: formId, key, scale: scaleId, bpm, progression, sections, clips, mix })
}

// ────────────────────────────────────────────────────────────────────────────
//  Структура и пакетные пересборки
// ────────────────────────────────────────────────────────────────────────────

/**
 * Новая структура + новые клипы. seed по умолчанию — project.seed, form — project.form.
 * Сиды клипов детерминированно выводятся из base seed и формы; замки
 * сбрасываются; density/variation — дефолтные; mix, key, scale, bpm, style
 * сохраняются.
 */
export function regenerateStructure(project, options = {}) {
  const o = options && typeof options === "object" ? options : {}
  const next = clone(project)
  const baseSeed = normalizeSeed(o.seed, normalizeSeed(next.seed, DEFAULT_SEED))
  const styleId = validStyleId(next.style)
  const style = STYLES[styleId]
  const formId = FORMS[o.form] ? o.form : FORMS[next.form] ? next.form : style.form
  const structure = generateStructure({ seed: baseSeed, style: styleId, form: formId })
  next.version = 1
  next.seed = baseSeed
  next.style = styleId
  next.form = structure.form
  next.key = KEYS[next.key] ? next.key : style.key
  next.scale = SCALES[next.scale] ? next.scale : style.scale
  const bpmRaw = toFinite(next.bpm)
  next.bpm = bpmRaw === null ? style.bpm : clamp(Math.round(bpmRaw), MIN_BPM, MAX_BPM)
  next.progression = structure.progression.slice()
  next.sections = structure.sections.map((sec) => ({ ...sec }))
  next.clips = freshClips(baseSeed, structure.sections, structure.form)
  next.mix = normalizeMix(next.mix)
  return next
}

/**
 * Новые сиды только у незаблокированных клипов. Структура, секции, плотность,
 * вариация, замки и микс сохраняются. rng — для тестов.
 */
export function regenerateAllClips(project, options = {}) {
  const o = options && typeof options === "object" ? options : {}
  const rand = rngOrRandom(o.rng)
  const next = clone(project)
  const clips = next.clips && typeof next.clips === "object" ? next.clips : {}
  for (const key of Object.keys(clips)) {
    const clip = clips[key]
    if (!clip || clip.locked) continue
    clip.seed = nextDistinctSeed(rand, clip.seed)
  }
  next.clips = clips
  return next
}

/**
 * Новый сид выбранного клипа. Работает и для locked (явное действие
 * пользователя): сид меняется, locked остаётся true. Остальные клипы не
 * трогаются. Неизвестный id → проект без изменений.
 */
export function rerollClip(project, trackId, sectionId, options = {}) {
  const o = options && typeof options === "object" ? options : {}
  const rand = rngOrRandom(o.rng)
  const next = clone(project)
  const key = `${trackId}:${sectionId}`
  const clip = next.clips && next.clips[key]
  if (!clip) return next
  clip.seed = nextDistinctSeed(rand, clip.seed)
  return next
}

/** Ручные параметры клипа: seed (0..999999, Math.trunc), density/variation 0..1. Работают и под замком. */
export function setClipParams(project, trackId, sectionId, patch) {
  const next = clone(project)
  const key = `${trackId}:${sectionId}`
  const clip = next.clips && next.clips[key]
  if (!clip) return next
  const p = patch && typeof patch === "object" ? patch : {}
  if (Object.prototype.hasOwnProperty.call(p, "seed")) {
    const raw = p.seed
    if (raw !== null && raw !== undefined && raw !== "") {
      const n = toFinite(raw)
      if (n !== null) clip.seed = clamp(Math.trunc(n), 0, MAX_SEED)
    }
  }
  if (Object.prototype.hasOwnProperty.call(p, "density")) {
    const n = toFinite(p.density)
    if (n !== null) clip.density = clamp01(n)
  }
  if (Object.prototype.hasOwnProperty.call(p, "variation")) {
    const n = toFinite(p.variation)
    if (n !== null) clip.variation = clamp01(n)
  }
  return next
}

/** Замок клипа. locked = Boolean(locked). */
export function setClipLocked(project, trackId, sectionId, locked) {
  const next = clone(project)
  const key = `${trackId}:${sectionId}`
  const clip = next.clips && next.clips[key]
  if (!clip) return next
  clip.locked = Boolean(locked)
  return next
}

function pickRerollBars(newType, oldBars, otherBars, rand) {
  const allowed = SECTION_TYPES[newType].bars
  const inNormal = (b) => {
    const total = otherBars + b
    return total >= 16 && total <= 24
  }
  let candidates = allowed.filter(inNormal)
  if (!candidates.length) candidates = VALID_BARS.filter(inNormal)
  if (!candidates.length) candidates = VALID_BARS.filter((b) => otherBars + b >= MIN_TOTAL_BARS && otherBars + b <= MAX_TOTAL_BARS)
  if (!candidates.length) candidates = allowed
  const changed = candidates.filter((b) => b !== oldBars)
  return pick(rand, changed.length ? changed : candidates)
}

/**
 * Пересобрать секцию: новый тип/такты/энергия + новые сиды клипов этой секции.
 * Число секций и их id не меняются. Первая/последняя остаются intro/outro.
 * Если секция — единственный припев, она остаётся припевом (иначе пропал бы
 * обязательный chorus ≥ 0.70); меняются такты, энергия и сиды. Locked-клипы
 * этой секции сохраняют сид. Суммарные такты держим в 16..24, если проект
 * был в этом диапазоне (для ручных 8..32 — в пределах 8..32).
 */
export function rerollSection(project, sectionId, options = {}) {
  const o = options && typeof options === "object" ? options : {}
  const rand = rngOrRandom(o.rng)
  const next = clone(project)
  const sections = Array.isArray(next.sections) ? next.sections : []
  const index = sections.findIndex((sec) => sec && sec.id === sectionId)
  if (index < 0) return next
  const n = sections.length
  const isMiddle = index > 0 && index < n - 1
  const old = sections[index]
  const oldType = SECTION_TYPES[old.type] ? old.type : isMiddle ? "verse" : index === 0 ? "intro" : "outro"
  const oldBars = VALID_BARS.includes(old.bars) ? old.bars : SECTION_TYPES[oldType].bars[0]
  const otherBars = sections.reduce((sum, sec, i) => (i === index ? sum : sum + (VALID_BARS.includes(sec.bars) ? sec.bars : 4)), 0)

  let newType = oldType
  if (isMiddle) {
    const chorusCount = sections.filter((sec) => sec && sec.type === "chorus").length
    if (oldType === "chorus" && chorusCount <= 1) {
      // Единственный припев не меняем на другой тип — иначе исчезнет chorus.
      newType = "chorus"
    } else {
      const candidates = MIDDLE_TYPES.filter((t) => t !== oldType)
      newType = weightedPick(
        rand,
        candidates.map((t) => [t, t === "chorus" ? 3 : t === "build" ? 2 : 2])
      )
    }
  } else {
    newType = index === 0 ? "intro" : "outro"
  }

  const spec = SECTION_TYPES[newType]
  const newBars = pickRerollBars(newType, oldBars, otherBars, rand)
  let energy = r2(spec.energy[0] + rand() * (spec.energy[1] - spec.energy[0]))
  energy = clamp(energy, spec.energy[0], spec.energy[1])
  const oldEnergy = toFinite(old.energy)
  if (oldEnergy !== null && Math.abs(energy - oldEnergy) < 1e-9) {
    // Не оставляем ту же энергию, если диапазон позволяет её сдвинуть.
    const shift = 0.01
    if (energy + shift <= spec.energy[1]) energy = r2(energy + shift)
    else if (energy - shift >= spec.energy[0]) energy = r2(energy - shift)
  }
  sections[index] = { ...old, id: old.id, type: newType, label: spec.label, bars: newBars, energy }

  const clips = next.clips && typeof next.clips === "object" ? next.clips : {}
  for (const trackId of TRACK_IDS) {
    const key = `${trackId}:${old.id}`
    const clip = clips[key]
    if (!clip || clip.locked) continue
    clip.seed = nextDistinctSeed(rand, clip.seed)
  }
  next.sections = sections
  next.clips = clips
  return next
}

// ────────────────────────────────────────────────────────────────────────────
//  Ручные правки секции
// ────────────────────────────────────────────────────────────────────────────

/**
 * Ручная правка секции: { type?, bars?, energy? }.
 *  - type: края — только intro/outro; середина — verse/build/chorus/bridge.
 *    При смене типа label обновляется, energy ставится в середину диапазона
 *    нового типа (если energy не передан явно), такты сохраняются, если
 *    допустимы для типа, иначе берутся ближайшие допустимые.
 *  - bars: только 2/4/8; суммарно не даём выйти за 8..32 (иначе игнор).
 *  - energy: 0..1 (кламп), любые значения вручную.
 * Клипы и их сиды не пересоздаются. Возвращает новый проект.
 */
export function setSectionParams(project, sectionId, patch) {
  const next = clone(project)
  const sections = Array.isArray(next.sections) ? next.sections : []
  const index = sections.findIndex((sec) => sec && sec.id === sectionId)
  if (index < 0) return next
  const n = sections.length
  const old = sections[index]
  const isMiddle = index > 0 && index < n - 1
  const p = patch && typeof patch === "object" ? patch : {}
  const oldType = SECTION_TYPES[old.type] ? old.type : isMiddle ? "verse" : index === 0 ? "intro" : "outro"
  const allowedTypes = index === 0 ? ["intro"] : index === n - 1 ? ["outro"] : MIDDLE_TYPES
  const oldBars = VALID_BARS.includes(old.bars) ? old.bars : SECTION_TYPES[oldType].bars[0]
  const otherBars = sections.reduce((sum, sec, i) => (i === index ? sum : sum + (VALID_BARS.includes(sec.bars) ? sec.bars : 4)), 0)

  let type = oldType
  let bars = oldBars
  let energy = normalizeUnit(old.energy, midEnergy(oldType))
  let typeChanged = false
  let energyExplicit = false

  if (p.type !== undefined && allowedTypes.includes(p.type) && p.type !== oldType) {
    type = p.type
    typeChanged = true
    const spec = SECTION_TYPES[type]
    if (spec.bars.includes(oldBars)) bars = oldBars
    else bars = nearestFrom(spec.bars, oldBars)
    // Смена типа: типичная энергия нового типа (если явно не передана ниже).
    energy = midEnergy(type)
  }

  if (p.bars !== undefined) {
    const snapped = snapBars(p.bars)
    if (snapped !== null) {
      const total = otherBars + snapped
      if (total >= MIN_TOTAL_BARS && total <= MAX_TOTAL_BARS) bars = snapped
    }
  }
  // Если после смены типа/тактов сумма вышла за 8..32 — пробуем допустимые
  // такты нового типа, иначе оставляем старую длину.
  if (otherBars + bars < MIN_TOTAL_BARS || otherBars + bars > MAX_TOTAL_BARS) {
    const optionsBars = typeChanged ? SECTION_TYPES[type].bars : VALID_BARS
    const feasible = optionsBars.filter((b) => {
      const total = otherBars + b
      return total >= MIN_TOTAL_BARS && total <= MAX_TOTAL_BARS
    })
    if (feasible.length) bars = nearestFrom(feasible, bars)
    else bars = oldBars
    if (otherBars + bars < MIN_TOTAL_BARS || otherBars + bars > MAX_TOTAL_BARS) {
      // Последний предохранитель: старые такты (валидный проект был в 8..32).
      bars = oldBars
    }
  }

  if (p.energy !== undefined) {
    const e = toFinite(p.energy)
    if (e !== null) {
      energy = clamp01(e)
      energyExplicit = true
    }
  }
  if (typeChanged && !energyExplicit) energy = midEnergy(type)

  sections[index] = {
    ...old,
    id: old.id,
    type,
    label: SECTION_TYPES[type].label,
    bars,
    energy,
  }
  next.sections = sections
  return next
}

// ────────────────────────────────────────────────────────────────────────────
//  Стиль, тональность, лад, темп, форма
// ────────────────────────────────────────────────────────────────────────────

/**
 * Сменить настроение: style + дефолтные key/scale/bpm стиля + прогрессия из
 * style по seed. Структура, id секций, form, сиды клипов, замки и микс
 * сохраняются; события пересчитываются в новом контексте.
 */
export function setStyle(project, styleId) {
  const next = clone(project)
  if (!STYLES[styleId]) return next
  const style = STYLES[styleId]
  next.style = styleId
  next.key = style.key
  next.scale = style.scale
  next.bpm = style.bpm
  next.progression = chooseProgression(normalizeSeed(next.seed, DEFAULT_SEED), styleId)
  return next
}

/** Сменить тональность (структура/сиды/locks/form сохраняются). */
export function setKey(project, key) {
  const next = clone(project)
  if (!KEYS[key]) return next
  next.key = key
  return next
}

/** Сменить лад (структура/сиды/locks/form сохраняются). */
export function setScale(project, scale) {
  const next = clone(project)
  if (!SCALES[scale]) return next
  next.scale = scale
  return next
}

/** Сменить темп: целое 72..150 (Math.round). Нечисловое → без изменений. */
export function setBpm(project, bpm) {
  const next = clone(project)
  const n = toFinite(bpm)
  if (n === null) return next
  next.bpm = clamp(Math.round(n), MIN_BPM, MAX_BPM)
  return next
}

/** Сменить только поле формы; структуру пересобирает regenerateStructure (app). */
export function setForm(project, form) {
  const next = clone(project)
  if (!FORMS[form]) return next
  next.form = form
  return next
}

// ────────────────────────────────────────────────────────────────────────────
//  Микшер
// ────────────────────────────────────────────────────────────────────────────

/**
 * Обновить микс. patch:
 *   { volumes: { drums: 0.5, ... } } — пачкой;
 *   { trackId, volume } — громкость одной дорожки;
 *   { muted: [...] }, { solo: [...] } — заменить списки;
 *   { trackId, muted: true|false }, { trackId, solo: true|false } — участник;
 *   { master } — мастер-громкость.
 * Возвращает новый проект; лишние/неизвестные id отбрасываются, дубли — нет.
 */
export function setMix(project, patch) {
  const next = clone(project)
  const mix = normalizeMix(next.mix)
  const p = patch && typeof patch === "object" ? patch : {}

  if (p.volumes && typeof p.volumes === "object" && !Array.isArray(p.volumes)) {
    for (const trackId of TRACK_IDS) {
      if (!Object.prototype.hasOwnProperty.call(p.volumes, trackId)) continue
      const n = toFinite(p.volumes[trackId])
      if (n !== null) mix.volumes[trackId] = clamp01(n)
    }
  }

  const trackId = TRACK_IDS.includes(p.trackId) ? p.trackId : null
  if (trackId) {
    if (p.volume !== undefined) {
      const n = toFinite(p.volume)
      if (n !== null) mix.volumes[trackId] = clamp01(n)
    }
    if (typeof p.muted === "boolean") {
      mix.muted = mix.muted.filter((id) => id !== trackId)
      if (p.muted) mix.muted.push(trackId)
    }
    if (typeof p.solo === "boolean") {
      mix.solo = mix.solo.filter((id) => id !== trackId)
      if (p.solo) mix.solo.push(trackId)
    }
  }

  if (Array.isArray(p.muted)) mix.muted = cleanTrackList(p.muted)
  if (Array.isArray(p.solo)) mix.solo = cleanTrackList(p.solo)

  if (p.master !== undefined) {
    const n = toFinite(p.master)
    if (n !== null) mix.master = clamp01(n)
  }

  // Порядок массивов — как в TRACK_IDS (стабильно и предсказуемо).
  mix.muted = TRACK_IDS.filter((id) => mix.muted.includes(id))
  mix.solo = TRACK_IDS.filter((id) => mix.solo.includes(id))
  next.mix = mix
  return next
}

/** Переключить mute дорожки (solo не трогаем; mute важнее solo в audio.js). */
export function toggleMute(project, trackId) {
  const next = clone(project)
  if (!TRACK_IDS.includes(trackId)) return next
  const mix = normalizeMix(next.mix)
  mix.muted = mix.muted.includes(trackId) ? mix.muted.filter((id) => id !== trackId) : [...mix.muted, trackId]
  mix.muted = TRACK_IDS.filter((id) => mix.muted.includes(id))
  next.mix = mix
  return next
}

/** Переключить solo дорожки. */
export function toggleSolo(project, trackId) {
  const next = clone(project)
  if (!TRACK_IDS.includes(trackId)) return next
  const mix = normalizeMix(next.mix)
  mix.solo = mix.solo.includes(trackId) ? mix.solo.filter((id) => id !== trackId) : [...mix.solo, trackId]
  mix.solo = TRACK_IDS.filter((id) => mix.solo.includes(id))
  next.mix = mix
  return next
}

/** Громкость дорожки 0..1. */
export function setTrackVolume(project, trackId, volume) {
  const next = clone(project)
  if (!TRACK_IDS.includes(trackId)) return next
  const n = toFinite(volume)
  if (n === null) return next
  const mix = normalizeMix(next.mix)
  mix.volumes[trackId] = clamp01(n)
  next.mix = mix
  return next
}

/** Мастер-громкость 0..1. */
export function setMaster(project, volume) {
  const next = clone(project)
  const n = toFinite(volume)
  if (n === null) return next
  const mix = normalizeMix(next.mix)
  mix.master = clamp01(n)
  next.mix = mix
  return next
}

/** Подсчёт замков: { total, locked, unlocked } (для тоста «Пересобрать клипы»). */
export function countClipLocks(project) {
  const clips = project && project.clips && typeof project.clips === "object" ? Object.values(project.clips) : []
  const total = clips.length
  const locked = clips.filter((clip) => clip && clip.locked).length
  return { total, locked, unlocked: total - locked }
}

/**
 * Сброс v1-проекта к заготовке: сид 4821, новая структура/клипы, замки
 * сброшены. ВЫБРАННЫЙ ТЕМБР (project.style) сохраняется: style, key, scale,
 * bpm, progression и форма по умолчанию (style.form) берутся у выбранного
 * стиля; неизвестный/отсутствующий style → night. При этом МИКС входного
 * проекта сохраняется полностью: громкости дорожек, muted, solo и master
 * (недостающие/битые поля микса заполняются дефолтами и зажимаются).
 * resetProject({}) === createProject(). Вход не мутируется; возвращается
 * новый валидный проект.
 */
export function resetProject(project) {
  const styleId = project && STYLES[project.style] ? project.style : "night"
  const next = createProject({ style: styleId })
  next.mix = normalizeMix(project && project.mix)
  return next
}
