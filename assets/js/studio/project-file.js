/**
 * v2.11: файл композиции «Песочницы» `.gstudio.json`.
 *
 * Чистый модуль без DOM/хранилищ/сетевых API: строит JSON-конверт композиции
 * (проект + снимок настроек генерации + «Мои тембры») и строго разбирает его
 * при импорте. Входные объекты не мутируются. При разборе плохого файла
 * возвращается `{ ok:false, error, code }` с русским сообщением — исключения
 * наружу не выбрасываются.
 */
import {
  STYLES,
  KEYS,
  SCALES,
  FORMS,
  SECTION_TYPES,
  TRACK_IDS,
  TRACKS,
  DRUM_KINDS,
  PERC_KINDS,
  FX_KINDS,
  defaultMix,
  chooseProgression,
  deriveClipSeed,
} from "../daw/generator.js"
import {
  normalizeStudioProject,
  normalizeCustomTimbre,
  CUSTOM_TIMBRE_PATCH_KEYS,
  BASE_BARS_OPTIONS,
  STUDIO_MIN_BARS,
  STUDIO_MAX_BARS,
} from "./model.js"

export const COMPOSITION_FILE_FORMAT = "iteration8.generative-studio.composition"
export const COMPOSITION_SCHEMA_VERSION = 1
export const COMPOSITION_KIND = "studio"
export const COMPOSITION_APP_VERSION = "v2.11"
export const COMPOSITION_FILE_EXT = ".gstudio.json"
export const MAX_COMPOSITION_FILE_BYTES = 8 * 1024 * 1024
export const MAX_COMPOSITION_CLIPS = 600
export const MAX_COMPOSITION_EVENTS = 40000
export const MAX_COMPOSITION_TIMBRES = 100

// Допустимые длины клипа в студийной модели (1/2/4/8 тактов): normalizeStudioProject
// «снэпает» остальные значения, поэтому в файле допускаем только представимые.
const CLIP_BARS = [1, 2, 4, 8]
const GENERATOR_BARS = [1, 2, 4, 8]
const NOTE_TRACKS = ["bass", "chords", "keys", "arp", "melody"]
const FX_TRACKS = ["fx", "texture"]
const CLIP_FIELDS = ["bars", "character", "density", "edited", "events", "generatedEvents", "id", "seed", "startBeat", "trackId", "variation"]
const PROJECT_FIELDS = ["version", "mode", "style", "key", "scale", "bpm", "progression", "seed", "form", "bars", "clips", "nextClipId", "customTimbre", "mix"]
const TIMBRE_FIELDS = ["id", "name", "baseStyle", "patch"]
const MIX_FIELDS = ["volumes", "muted", "solo", "master"]
const UI_FIELDS = ["baseSeed", "baseForm", "baseBars", "generator"]
const GENERATOR_FIELDS = ["trackId", "character", "bars", "seed", "density", "variation"]
const DEFAULT_GENERATOR = { trackId: "melody", character: "verse", bars: 2, seed: 4242, density: 0.62, variation: 0.45 }

class CompositionFileError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "CompositionFileError"
    this.code = code
  }
}

function fail(code, message) {
  return { ok: false, error: message, code }
}

function fileError(code, message) {
  throw new CompositionFileError(code, message)
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.prototype.toString.call(value) === "[object Object]"
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value)
}

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value))
const r3 = (value) => Math.round(value * 1000) / 1000
const clone = (value) => JSON.parse(JSON.stringify(value))

function deepEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (typeof a === "object") {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    for (const key of ka) if (!Object.prototype.hasOwnProperty.call(b, key) || !deepEqual(a[key], b[key])) return false
    return true
  }
  return false
}

function utf8ByteLength(text) {
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4
      i += 1
    } else bytes += 3
  }
  return bytes
}

function formatMegabytes(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1).replace(".", ",")
}

function tooLargeBytes(bytes) {
  return fail("too-large", `Файл слишком большой (${formatMegabytes(bytes)} МБ). Максимум 8 МБ.`)
}

function humanValue(value) {
  if (typeof value === "string") return `«${value}»`
  if (value === undefined) return "undefined"
  if (value === null) return "null"
  if (typeof value === "number") return String(value)
  return typeof value
}

function nearestOption(value, options) {
  const n = isFiniteNumber(value) ? value : options[0]
  let best = options[0]
  for (const opt of options) if (Math.abs(opt - n) < Math.abs(best - n)) best = opt
  return best
}

function defaultUi(project) {
  return {
    baseSeed: project.seed,
    baseForm: project.form,
    baseBars: nearestOption(project.bars, BASE_BARS_OPTIONS),
    generator: { ...DEFAULT_GENERATOR },
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  Мягкая нормализация ui и customTimbres
// ────────────────────────────────────────────────────────────────────────────

function normalizeUi(raw, project, warnings) {
  const warn = (msg) => {
    if (Array.isArray(warnings)) warnings.push(msg)
  }
  if (raw === undefined || raw === null || !isPlainObject(raw)) {
    warn("Настройки генерации отсутствовали — взяты значения по умолчанию.")
    return defaultUi(project)
  }
  const out = {}
  // baseSeed
  if (isFiniteNumber(raw.baseSeed)) {
    const n = clamp(Math.trunc(raw.baseSeed), 0, 999999)
    out.baseSeed = n
    if (n !== raw.baseSeed) warn(`Настройки генерации: baseSeed исправлен (${humanValue(raw.baseSeed)} → ${n}).`)
  } else {
    out.baseSeed = project.seed
    warn(`Настройки генерации: baseSeed отсутствовал или некорректен — взято значение проекта (${project.seed}).`)
  }
  // baseForm
  if (FORMS[raw.baseForm]) out.baseForm = raw.baseForm
  else {
    out.baseForm = project.form
    warn(`Настройки генерации: baseForm отсутствовал или неизвестен — взята форма проекта «${project.form}».`)
  }
  // baseBars
  if (BASE_BARS_OPTIONS.includes(raw.baseBars)) out.baseBars = raw.baseBars
  else if (isFiniteNumber(raw.baseBars)) {
    out.baseBars = nearestOption(raw.baseBars, BASE_BARS_OPTIONS)
    warn(`Настройки генерации: baseBars исправлен на допустимое значение (${humanValue(raw.baseBars)} → ${out.baseBars}).`)
  } else {
    out.baseBars = nearestOption(project.bars, BASE_BARS_OPTIONS)
    warn(`Настройки генерации: baseBars отсутствовал или некорректен — взято значение проекта (${out.baseBars}).`)
  }
  // generator
  const genRaw = isPlainObject(raw.generator) ? raw.generator : null
  if (!genRaw) warn("Настройки генератора отсутствовали или повреждены — взяты значения по умолчанию.")
  const g = {}
  const src = genRaw || {}
  if (TRACK_IDS.includes(src.trackId)) g.trackId = src.trackId
  else {
    g.trackId = DEFAULT_GENERATOR.trackId
    if (genRaw) warn(`Настройки генератора: trackId исправлен на «${g.trackId}».`)
  }
  if (SECTION_TYPES[src.character]) g.character = src.character
  else {
    g.character = DEFAULT_GENERATOR.character
    if (genRaw) warn(`Настройки генератора: character исправлен на «${g.character}».`)
  }
  if (GENERATOR_BARS.includes(src.bars)) g.bars = src.bars
  else {
    g.bars = isFiniteNumber(src.bars) ? nearestOption(src.bars, GENERATOR_BARS) : DEFAULT_GENERATOR.bars
    if (genRaw) warn(`Настройки генератора: bars исправлен на ${g.bars}.`)
  }
  if (isFiniteNumber(src.seed)) {
    const n = clamp(Math.trunc(src.seed), 0, 999999)
    g.seed = n
    if (n !== src.seed) warn(`Настройки генератора: seed исправлен (${humanValue(src.seed)} → ${n}).`)
  } else {
    g.seed = DEFAULT_GENERATOR.seed
    if (genRaw) warn(`Настройки генератора: seed отсутствовал или некорректен — взято ${g.seed}.`)
  }
  if (isFiniteNumber(src.density)) {
    g.density = clamp(src.density, 0, 1)
    if (g.density !== src.density) warn(`Настройки генератора: density исправлена (${src.density} → ${g.density}).`)
  } else {
    g.density = DEFAULT_GENERATOR.density
    if (genRaw) warn(`Настройки генератора: density отсутствовала — взято ${g.density}.`)
  }
  if (isFiniteNumber(src.variation)) {
    g.variation = clamp(src.variation, 0, 1)
    if (g.variation !== src.variation) warn(`Настройки генератора: variation исправлена (${src.variation} → ${g.variation}).`)
  } else {
    g.variation = DEFAULT_GENERATOR.variation
    if (genRaw) warn(`Настройки генератора: variation отсутствовала — взято ${g.variation}.`)
  }
  out.generator = g
  return out
}

function normalizeTimbreList(rawList, project, warnings, { build = false } = {}) {
  const warn = (msg) => {
    if (Array.isArray(warnings)) warnings.push(msg)
  }
  let list = rawList
  if (!Array.isArray(list)) {
    if (!build) warn("Список «Мои тембры» отсутствовал или повреждён — импортирован пустым.")
    list = []
  }
  if (list.length > MAX_COMPOSITION_TIMBRES) {
    if (build) list = list.slice(0, MAX_COMPOSITION_TIMBRES)
    else fileError("too-large", `Слишком много тембров: ${list.length} (максимум ${MAX_COMPOSITION_TIMBRES}).`)
  }
  const out = []
  const indexById = new Map()
  list.forEach((item, i) => {
    const t = normalizeCustomTimbre(item)
    if (!t) {
      if (!build) warn(`Тембр №${i + 1} пропущен: не удалось нормализовать (нужны id/name/baseStyle/patch).`)
      return
    }
    if (indexById.has(t.id)) {
      out[indexById.get(t.id)] = t
      if (!build) warn(`Дубликат тембра «${t.id}» — оставлен последний вариант.`)
    } else {
      indexById.set(t.id, out.length)
      out.push(t)
    }
  })
  // Активный тембр обязан присутствовать в списке «Мои тембры».
  const active = project.customTimbre
  if (active && typeof active === "object") {
    const idx = indexById.get(active.id)
    if (idx === undefined) {
      out.push(clone(active))
      if (!build) warn(`Активный тембр «${active.name}» добавлен в список «Мои тембры».`)
    } else if (!deepEqual(out[idx], active)) {
      out[idx] = clone(active)
      if (!build) warn(`Активный тембр «${active.name}» синхронизирован со списком «Мои тембры».`)
    }
  }
  // Лимит 100 тембров: при добавлении активного к полному списку вытесняем
  // последний неактивный тембр (активный обязан остаться в списке).
  if (out.length > MAX_COMPOSITION_TIMBRES) {
    const activeId = active && typeof active === "object" ? active.id : null
    while (out.length > MAX_COMPOSITION_TIMBRES) {
      let idx = out.length - 1
      if (activeId && out[idx] && out[idx].id === activeId) idx -= 1
      if (idx < 0) break
      out.splice(idx, 1)
    }
    if (!build) warn(`Список «Мои тембры» обрезан до ${MAX_COMPOSITION_TIMBRES} (активный тембр сохранён).`)
  }
  return out
}

// ────────────────────────────────────────────────────────────────────────────
//  Строгая проверка событий/клипов/проекта
// ────────────────────────────────────────────────────────────────────────────

function fieldsError(where, obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fileError("invalid-project", `${where}: неизвестное поле «${key}».`)
  }
}

function canonicalMidi(raw, where, { required = false } = {}) {
  if (raw === undefined || raw === null) {
    if (required) fileError("invalid-project", `${where}: отсутствует midi.`)
    return { value: undefined, fixes: [] }
  }
  const fixes = []
  const one = (v, label) => {
    if (!isFiniteNumber(v)) fileError("invalid-project", `${where}: ${label} должен быть числом 0..127.`)
    const n = clamp(Math.round(v), 0, 127)
    if (n !== v) fixes.push(`${label} ${v} → ${n}`)
    return n
  }
  if (Array.isArray(raw)) {
    const value = raw.map((v, i) => one(v, `midi[${i}]`))
    if (fixes.length) fixes.splice(0, fixes.length, `midi [${raw.join(", ")}] → [${value.join(", ")}]`)
    return { value, fixes }
  }
  return { value: one(raw, "midi"), fixes }
}

function validateEventList(trackId, rawEvents, len, ctx, warnings) {
  if (!Array.isArray(rawEvents)) fileError("invalid-project", `${ctx.where}: список событий должен быть массивом.`)
  const canonical = []
  rawEvents.forEach((raw, i) => {
    const evWhere = `${ctx.where}: событие №${i + 1}`
    if (!isPlainObject(raw)) fileError("invalid-project", `${evWhere} не является объектом.`)
    if (typeof raw.kind !== "string" || raw.kind === "") fileError("invalid-project", `${evWhere}: отсутствует kind.`)
    const fixes = []
    const kind = raw.kind
    let event
    if (trackId === "drums") {
      fieldsError(evWhere, raw, ["beat", "drum", "kind", "vel"])
      if (kind !== "drum") fileError("invalid-project", `${evWhere}: для дорожки drums ожидается kind «drum», получено ${humanValue(kind)}.`)
      if (!DRUM_KINDS.includes(raw.drum)) fileError("invalid-project", `${evWhere}: недопустимый барабан ${humanValue(raw.drum)}.`)
      event = { kind: "drum", beat: 0, drum: raw.drum, vel: 0 }
    } else if (trackId === "perc") {
      fieldsError(evWhere, raw, ["beat", "drum", "dur", "kind", "vel"])
      if (kind !== "drum") fileError("invalid-project", `${evWhere}: для дорожки perc ожидается kind «drum», получено ${humanValue(kind)}.`)
      if (!PERC_KINDS.includes(raw.drum)) fileError("invalid-project", `${evWhere}: недопустимая перкуссия ${humanValue(raw.drum)}.`)
      if (raw.dur !== 0.25) fileError("invalid-project", `${evWhere}: dur перкуссии должен быть 0.25.`)
      event = { kind: "drum", beat: 0, dur: 0.25, drum: raw.drum, vel: 0 }
    } else if (NOTE_TRACKS.includes(trackId)) {
      fieldsError(evWhere, raw, ["beat", "dur", "kind", "midi", "vel"])
      if (kind !== "note") fileError("invalid-project", `${evWhere}: для дорожки ${trackId} ожидается kind «note», получено ${humanValue(kind)}.`)
      if (!has(raw, "midi")) fileError("invalid-project", `${evWhere}: отсутствует midi.`)
      const m = canonicalMidi(raw.midi, evWhere, { required: true })
      fixes.push(...m.fixes)
      event = { kind: "note", beat: 0, dur: 0, midi: m.value, vel: 0 }
    } else if (FX_TRACKS.includes(trackId)) {
      fieldsError(evWhere, raw, ["beat", "dur", "fx", "kind", "midi", "vel"])
      if (kind !== "fx") fileError("invalid-project", `${evWhere}: для дорожки ${trackId} ожидается kind «fx», получено ${humanValue(kind)}.`)
      if (!FX_KINDS.includes(raw.fx)) fileError("invalid-project", `${evWhere}: недопустимый вид перехода ${humanValue(raw.fx)}.`)
      const m = canonicalMidi(raw.midi, evWhere, { required: raw.fx === "chime" })
      fixes.push(...m.fixes)
      event = { kind: "fx", beat: 0, dur: 0, fx: raw.fx, vel: 0 }
      if (m.value !== undefined) event.midi = m.value
    } else {
      fileError("invalid-project", `${evWhere}: неизвестная дорожка ${humanValue(trackId)}.`)
    }

    // beat: конечное ≥0, внутри клипа; снэп к 0.25-сетке и clamp к [0, len−0.25] с warning.
    if (!isFiniteNumber(raw.beat)) fileError("invalid-project", `${evWhere}: beat должен быть числом.`)
    if (raw.beat < 0 || raw.beat >= len) fileError("invalid-project", `${evWhere}: beat ${raw.beat} вне клипа [0, ${len}).`)
    const beat = r3(clamp(Math.round(raw.beat * 4) / 4, 0, Math.max(0, len - 0.25)))
    if (Math.abs(beat - raw.beat) > 1e-9) fixes.push(`beat ${raw.beat} → ${beat}`)
    event.beat = beat

    // vel: clamp 0.05..1 (модель не хранит vel < 0.05).
    if (!isFiniteNumber(raw.vel)) fileError("invalid-project", `${evWhere}: vel должен быть числом.`)
    const vel = r3(clamp(raw.vel, 0.05, 1))
    if (Math.abs(vel - raw.vel) > 1e-9) fixes.push(`vel ${raw.vel} → ${vel}`)
    event.vel = vel

    if (kind !== "drum") {
      if (!isFiniteNumber(raw.dur)) fileError("invalid-project", `${evWhere}: dur должен быть числом.`)
      if (raw.dur <= 0) fileError("invalid-project", `${evWhere}: dur должен быть больше 0.`)
      const dur = r3(clamp(raw.dur, 0.05, Math.max(0.05, len - beat)))
      if (Math.abs(dur - raw.dur) > 1e-9) fixes.push(`dur ${raw.dur} → ${dur}`)
      event.dur = dur
    }

    if (fixes.length) {
      warnings.push(`${ctx.where}: событие №${i + 1} (${trackId}) исправлено: ${fixes.join("; ")}.`)
    }
    canonical.push(event)
  })

  // Нормализация сортирует события по beat (устойчиво). Для канонического файла
  // порядок уже правильный; если нет — сортируем и предупреждаем (не теряем события).
  const sorted = canonical
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.beat - b.event.beat || a.index - b.index)
    .map((item) => item.event)
  if (!deepEqual(sorted, canonical)) {
    warnings.push(`${ctx.where}: события были не по порядку — отсортированы по beat.`)
  }
  return sorted
}

function validateClip(raw, index, projectSeed, warnings) {
  const num = index + 1
  if (!isPlainObject(raw)) fileError("invalid-project", `Клип №${num} не является объектом.`)
  fieldsError(`Клип №${num}`, raw, CLIP_FIELDS)
  const where = `Клип №${num}${typeof raw.id === "string" && raw.id.trim() !== "" ? ` «${raw.id}»` : ""}`
  if (typeof raw.id !== "string" || raw.id.trim() === "") fileError("invalid-project", `${where}: id должен быть непустой строкой.`)
  const id = raw.id
  if (!TRACK_IDS.includes(raw.trackId)) fileError("invalid-project", `${where}: неизвестная дорожка ${humanValue(raw.trackId)}.`)
  const trackId = raw.trackId
  if (!Number.isInteger(raw.bars) || !CLIP_BARS.includes(raw.bars)) {
    fileError("invalid-project", `${where}: bars клипа должен быть целым 1, 2, 4 или 8 (получено ${humanValue(raw.bars)}).`)
  }
  const bars = raw.bars
  if (!SECTION_TYPES[raw.character]) fileError("invalid-project", `${where}: неизвестный характер секции ${humanValue(raw.character)}.`)
  const character = raw.character
  if (!isFiniteNumber(raw.startBeat)) fileError("invalid-project", `${where}: startBeat должен быть числом.`)
  if (raw.startBeat < 0) fileError("invalid-project", `${where}: startBeat не может быть отрицательным.`)
  const maxStart = (STUDIO_MAX_BARS - bars) * 4
  const startBeat = r3(clamp(Math.round(raw.startBeat * 2) / 2, 0, maxStart))
  if (Math.abs(startBeat - raw.startBeat) > 1e-9) {
    warnings.push(`${where}: startBeat ${raw.startBeat} → ${startBeat} (сетка 0.5 и предел ${STUDIO_MAX_BARS} тактов).`)
  }
  // seed: при отсутствии — производный (как в normalizeStudioProject), с предупреждением.
  let seed
  if (raw.seed === undefined || raw.seed === null) {
    seed = deriveClipSeed(projectSeed, trackId, id, "studio")
    warnings.push(`${where}: seed отсутствовал — вычислен производный (${seed}).`)
  } else if (!isFiniteNumber(raw.seed)) {
    fileError("invalid-project", `${where}: seed должен быть числом 0..999999.`)
  } else {
    seed = clamp(Math.trunc(raw.seed), 0, 999999)
    if (seed !== raw.seed) warnings.push(`${where}: seed ${humanValue(raw.seed)} → ${seed}.`)
  }
  let density
  if (raw.density === undefined || raw.density === null) {
    density = 0.62
    warnings.push(`${where}: density отсутствовала — взято ${density}.`)
  } else if (!isFiniteNumber(raw.density)) fileError("invalid-project", `${where}: density должна быть числом 0..1.`)
  else {
    density = clamp(raw.density, 0, 1)
    if (density !== raw.density) warnings.push(`${where}: density ${raw.density} → ${density}.`)
  }
  let variation
  if (raw.variation === undefined || raw.variation === null) {
    variation = 0.45
    warnings.push(`${where}: variation отсутствовала — взято ${variation}.`)
  } else if (!isFiniteNumber(raw.variation)) fileError("invalid-project", `${where}: variation должна быть числом 0..1.`)
  else {
    variation = clamp(raw.variation, 0, 1)
    if (variation !== raw.variation) warnings.push(`${where}: variation ${raw.variation} → ${variation}.`)
  }
  if (!has(raw, "events")) fileError("invalid-project", `${where}: отсутствует массив events.`)
  const len = bars * 4
  if (!Array.isArray(raw.events)) fileError("invalid-project", `${where}: events должен быть массивом.`)
  if (raw.generatedEvents !== undefined && raw.generatedEvents !== null && !Array.isArray(raw.generatedEvents)) {
    fileError("invalid-project", `${where}: generatedEvents должен быть массивом.`)
  }
  const events = validateEventList(trackId, raw.events, len, { where: `${where} / events` }, warnings)
  let generatedEvents
  if (raw.generatedEvents === undefined || raw.generatedEvents === null) {
    generatedEvents = clone(events)
    warnings.push(`${where}: generatedEvents отсутствовал — восстановлен из events.`)
  } else if (raw.generatedEvents.length === 0 && events.length > 0) {
    // normalizeStudioProject заменяет пустой снимок копией events — делаем это явно и с предупреждением.
    generatedEvents = clone(events)
    warnings.push(`${where}: generatedEvents был пуст при непустых events — восстановлен из events.`)
  } else {
    generatedEvents = validateEventList(trackId, raw.generatedEvents, len, { where: `${where} / generatedEvents` }, warnings)
  }
  let edited
  if (raw.edited === undefined || raw.edited === null) {
    edited = false
    warnings.push(`${where}: edited отсутствовал — считается false.`)
  } else if (typeof raw.edited !== "boolean") {
    fileError("invalid-project", `${where}: edited должен быть булевым.`)
  } else edited = raw.edited
  return { id, trackId, startBeat, bars, character, seed, density, variation, events, generatedEvents, edited }
}

function validateCustomTimbre(raw, warnings) {
  if (raw === undefined || raw === null) return null
  if (!isPlainObject(raw)) fileError("invalid-project", "Активный свой тембр повреждён: ожидается объект или null.")
  fieldsError("Активный свой тембр", raw, TIMBRE_FIELDS)
  if (typeof raw.name !== "string" || raw.name.trim() === "") fileError("invalid-project", "Активный свой тембр повреждён: отсутствует имя.")
  if (!STYLES[raw.baseStyle]) fileError("invalid-project", `Активный свой тембр повреждён: неизвестный базовый стиль ${humanValue(raw.baseStyle)}.`)
  if (raw.id !== undefined && (typeof raw.id !== "string" || raw.id.trim() === "")) {
    fileError("invalid-project", "Активный свой тембр повреждён: id должен быть непустой строкой.")
  }
  if (!isPlainObject(raw.patch)) fileError("invalid-project", "Активный свой тембр повреждён: patch должен быть объектом.")
  const patchIn = raw.patch
  for (const key of Object.keys(patchIn)) {
    if (!CUSTOM_TIMBRE_PATCH_KEYS.includes(key)) fileError("invalid-project", `Активный свой тембр повреждён: неизвестное поле патча «${key}».`)
  }
  const patch = {}
  const fixes = []
  for (const key of CUSTOM_TIMBRE_PATCH_KEYS) {
    if (!has(patchIn, key) || patchIn[key] === undefined || patchIn[key] === null) {
      patch[key] = 0.5
      fixes.push(`${key} → 0.5 по умолчанию`)
      continue
    }
    if (!isFiniteNumber(patchIn[key])) fileError("invalid-project", `Активный свой тембр повреждён: параметр «${key}» должен быть числом 0..1.`)
    const v = clamp(patchIn[key], 0, 1)
    patch[key] = v
    if (v !== patchIn[key]) fixes.push(`${key} ${patchIn[key]} → ${v}`)
  }
  const prepared = { ...raw, patch }
  if (raw.id === undefined) delete prepared.id
  const normalized = normalizeCustomTimbre(prepared)
  if (!normalized) fileError("invalid-project", "Активный свой тембр повреждён: не удалось нормализовать.")
  if (fixes.length) warnings.push(`Активный свой тембр «${normalized.name}» исправлен: ${fixes.join("; ")}.`)
  if (raw.id === undefined) warnings.push(`Активный свой тембр «${normalized.name}»: id отсутствовал — сгенерирован (${normalized.id}).`)
  return normalized
}

function validateMix(raw, warnings) {
  if (raw === undefined || raw === null) {
    warnings.push("Микс отсутствовал — взяты значения по умолчанию.")
    return defaultMix()
  }
  if (!isPlainObject(raw)) fileError("invalid-project", "Поле project.mix (микс) повреждено: ожидается объект.")
  const defaults = defaultMix()
  // Неизвестные поля микса игнорируем (forward-compat, как и в normalizeMix).
  const clean = { volumes: {}, muted: [], solo: [], master: defaults.master }
  if (raw.volumes !== undefined && raw.volumes !== null) {
    if (!isPlainObject(raw.volumes)) fileError("invalid-project", "Поле project.mix.volumes повреждено: ожидается объект.")
    for (const track of TRACKS) {
      if (!has(raw.volumes, track.id) || raw.volumes[track.id] === undefined || raw.volumes[track.id] === null) {
        clean.volumes[track.id] = track.defaultVolume
        continue
      }
      const v = raw.volumes[track.id]
      if (!isFiniteNumber(v)) fileError("invalid-project", `Микс повреждён: громкость дорожки «${track.id}» должна быть числом 0..1.`)
      clean.volumes[track.id] = clamp(v, 0, 1)
      if (clean.volumes[track.id] !== v) warnings.push(`Микс: громкость «${track.id}» ${v} → ${clean.volumes[track.id]}.`)
    }
  } else {
    clean.volumes = { ...defaults.volumes }
  }
  for (const field of ["muted", "solo"]) {
    if (raw[field] === undefined || raw[field] === null) {
      clean[field] = []
      continue
    }
    if (!Array.isArray(raw[field])) fileError("invalid-project", `Микс повреждён: ${field} должен быть массивом дорожек.`)
    const out = []
    for (const item of raw[field]) {
      if (typeof item === "string" && TRACK_IDS.includes(item)) {
        if (!out.includes(item)) out.push(item)
      } else {
        warnings.push(`Микс: неизвестная дорожка ${humanValue(item)} в ${field} проигнорирована.`)
      }
    }
    clean[field] = out
  }
  if (raw.master !== undefined && raw.master !== null) {
    if (!isFiniteNumber(raw.master)) fileError("invalid-project", "Микс повреждён: master должен быть числом 0..1.")
    clean.master = clamp(raw.master, 0, 1)
    if (clean.master !== raw.master) warnings.push(`Микс: master ${raw.master} → ${clean.master}.`)
  }
  return clean
}

function validateProject(raw, warnings) {
  if (!isPlainObject(raw)) fileError("invalid-project", "Поле project отсутствует или повреждено: ожидается объект проекта.")
  if (!Array.isArray(raw.clips)) fileError("invalid-project", "Поле project.clips отсутствует или не является массивом клипов.")
  if (raw.clips.length > MAX_COMPOSITION_CLIPS) {
    fileError("too-large", `Слишком много клипов: ${raw.clips.length} (максимум ${MAX_COMPOSITION_CLIPS}).`)
  }
  // Ранний лимит событий (events + generatedEvents), чтобы не обрабатывать гигантские файлы.
  let rawEventCount = 0
  for (const clip of raw.clips) {
    if (!isPlainObject(clip)) continue
    if (Array.isArray(clip.events)) rawEventCount += clip.events.length
    if (Array.isArray(clip.generatedEvents)) rawEventCount += clip.generatedEvents.length
    if (rawEventCount > MAX_COMPOSITION_EVENTS) {
      fileError("too-large", `Слишком много событий: больше ${MAX_COMPOSITION_EVENTS} (events + generatedEvents).`)
    }
  }
  if (!STYLES[raw.style]) fileError("invalid-project", `Неизвестный стиль ${humanValue(raw.style)}.`)
  const style = raw.style
  if (!KEYS[raw.key]) fileError("invalid-project", `Неизвестная тональность ${humanValue(raw.key)}.`)
  const key = raw.key
  if (!SCALES[raw.scale]) fileError("invalid-project", `Неизвестный лад ${humanValue(raw.scale)}.`)
  const scale = raw.scale
  if (!FORMS[raw.form]) fileError("invalid-project", `Неизвестная форма ${humanValue(raw.form)}.`)
  const form = raw.form
  if (!Number.isInteger(raw.bars) || raw.bars < STUDIO_MIN_BARS || raw.bars > STUDIO_MAX_BARS) {
    fileError("invalid-project", `Поле project.bars должно быть целым ${STUDIO_MIN_BARS}..${STUDIO_MAX_BARS} (получено ${humanValue(raw.bars)}).`)
  }
  const bars = raw.bars
  // version/mode: допускаем отсутствие/старые — приводим к актуальным с warning.
  let serviceFix = false
  if (raw.version !== undefined && raw.version !== 2) serviceFix = true
  if (raw.mode !== undefined && raw.mode !== "studio") serviceFix = true
  if (raw.version === undefined || raw.mode === undefined) serviceFix = true
  if (serviceFix) warnings.push("Служебные поля проекта (version/mode) восстановлены до актуальных (version 2, mode «studio»).")

  let bpm
  if (raw.bpm === undefined || raw.bpm === null) {
    bpm = STYLES[style].bpm
    warnings.push(`Поле project.bpm отсутствовало — взято значение стиля (${bpm}).`)
  } else if (!isFiniteNumber(raw.bpm)) fileError("invalid-project", `Поле project.bpm должно быть числом 72..150 (получено ${humanValue(raw.bpm)}).`)
  else {
    bpm = clamp(Math.round(raw.bpm), 72, 150)
    if (bpm !== raw.bpm) warnings.push(`Поле project.bpm исправлено (${raw.bpm} → ${bpm}).`)
  }

  let seed
  if (raw.seed === undefined || raw.seed === null) {
    seed = 4821
    warnings.push(`Поле project.seed отсутствовало — взято ${seed}.`)
  } else if (!isFiniteNumber(raw.seed)) fileError("invalid-project", `Поле project.seed должно быть целым 0..999999 (получено ${humanValue(raw.seed)}).`)
  else {
    seed = clamp(Math.trunc(raw.seed), 0, 999999)
    if (seed !== raw.seed) warnings.push(`Поле project.seed исправлено (${humanValue(raw.seed)} → ${seed}).`)
  }

  let progression
  if (raw.progression === undefined || raw.progression === null) {
    progression = chooseProgression(seed, style)
    warnings.push("Поле project.progression отсутствовало — прогрессия подобрана по стилю и сиду.")
  } else if (!Array.isArray(raw.progression) || raw.progression.length !== 4 || !raw.progression.every((v) => isFiniteNumber(v))) {
    fileError("invalid-project", "Поле project.progression должно быть массивом из 4 ступеней 0..6.")
  } else {
    progression = raw.progression.map((v) => clamp(Math.floor(v), 0, 6))
    if (!deepEqual(progression, raw.progression)) warnings.push(`Поле project.progression исправлено: [${raw.progression.join(", ")}] → [${progression.join(", ")}].`)
  }

  const customTimbre = validateCustomTimbre(raw.customTimbre, warnings)
  // Свой тембр задаёт базовый стиль: normalizeStudioProject выставит style = baseStyle.
  let effectiveStyle = style
  if (customTimbre && customTimbre.baseStyle !== style) {
    effectiveStyle = customTimbre.baseStyle
    warnings.push(`Стиль проекта заменён на базовый стиль своего тембра «${STYLES[effectiveStyle].label}» (${effectiveStyle}).`)
  }
  const mix = validateMix(raw.mix, warnings)

  const clips = []
  const usedIds = new Set()
  raw.clips.forEach((rc, index) => {
    const clip = validateClip(rc, index, seed, warnings)
    if (usedIds.has(clip.id)) fileError("invalid-project", `Клип №${index + 1}: id «${clip.id}» повторяется — идентификаторы клипов должны быть уникальными.`)
    usedIds.add(clip.id)
    clips.push(clip)
  })

  // Такты проекта: уважаем project.bars, но если клипы выходят за его пределы —
  // увеличиваем (как normalizeStudioProject), с предупреждением, а не ошибкой.
  let requiredBars = STUDIO_MIN_BARS
  for (const clip of clips) requiredBars = Math.max(requiredBars, Math.ceil((clip.startBeat + clip.bars * 4) / 4))
  const effectiveBars = clamp(Math.max(bars, requiredBars), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  if (effectiveBars !== bars) {
    warnings.push(`Поле project.bars увеличено до ${effectiveBars}, чтобы вместить клипы.`)
  }

  // nextClipId: целое ≥1; если меньше максимального числового clip-N + 1 — увеличиваем (warning).
  let maxNumeric = 0
  for (const clip of clips) {
    const match = /^clip-(\d+)$/.exec(clip.id)
    if (match) maxNumeric = Math.max(maxNumeric, Number.parseInt(match[1], 10) || 0)
  }
  const minNext = Math.max(maxNumeric + 1, 1)
  let rawNext = null
  if (raw.nextClipId !== undefined && raw.nextClipId !== null) {
    if (Number.isInteger(raw.nextClipId) && raw.nextClipId >= 1) rawNext = raw.nextClipId
    else warnings.push(`Поле project.nextClipId было некорректным (${humanValue(raw.nextClipId)}) — пересчитано по клипам.`)
  } else {
    warnings.push("Поле project.nextClipId отсутствовало — пересчитано по клипам.")
  }
  const nextClipId = Math.max(rawNext ?? 1, minNext, 1)
  if (rawNext !== null && nextClipId !== rawNext) {
    warnings.push(`Поле project.nextClipId увеличено до ${nextClipId} (по максимальному id клипа).`)
  }

  const cleaned = {
    version: 2,
    mode: "studio",
    style: effectiveStyle,
    key,
    scale,
    bpm,
    progression,
    seed,
    form,
    bars: effectiveBars,
    clips,
    nextClipId,
    customTimbre,
    mix,
  }
  let normalized
  try {
    normalized = normalizeStudioProject(cleaned)
  } catch (err) {
    fileError("invalid-project", "Не удалось нормализовать проект композиции.")
  }
  if (!normalized) fileError("invalid-project", "Проект композиции не прошёл нормализацию.")

  // Контроль «без молчаливой потери»: normalize обязан вернуть ровно то, что мы
  // провалидировали (клипы/события/edited/микс/тембр/поля). Иначе — ошибка.
  const problems = []
  for (const field of ["style", "key", "scale", "bpm", "progression", "seed", "form", "bars", "nextClipId"]) {
    if (!deepEqual(normalized[field], cleaned[field])) problems.push(field)
  }
  if (!deepEqual(normalized.customTimbre, cleaned.customTimbre)) problems.push("customTimbre")
  if (!deepEqual(normalized.mix, cleaned.mix)) problems.push("mix")
  if (!Array.isArray(normalized.clips) || normalized.clips.length !== clips.length) problems.push("clips")
  else {
    for (let i = 0; i < clips.length; i += 1) {
      if (!deepEqual(normalized.clips[i], clips[i])) {
        problems.push(`клип «${clips[i].id}»`)
        break
      }
    }
  }
  if (problems.length) {
    fileError(
      "invalid-project",
      `Проект не удалось нормализовать без потери данных (${problems.slice(0, 4).join(", ")}). Проверьте события, клипы и поля проекта.`
    )
  }
  return normalized
}

// ────────────────────────────────────────────────────────────────────────────
//  Имя файла / экспорт
// ────────────────────────────────────────────────────────────────────────────

/** Безопасное имя файла: svobodnaya-studiya-<style>-<seed>.gstudio.json (slug [a-z0-9-]). */
export function compositionFileName(project) {
  const p = isPlainObject(project) ? project : {}
  const rawStyle = typeof p.style === "string" ? p.style : ""
  let slug = rawStyle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
  if (!slug) slug = "night"
  let seed = 4821
  if (isFiniteNumber(p.seed)) seed = clamp(Math.trunc(p.seed), 0, 999999)
  else if (typeof p.seed === "string" && p.seed.trim() !== "" && Number.isFinite(Number(p.seed))) seed = clamp(Math.trunc(Number(p.seed)), 0, 999999)
  return `svobodnaya-studiya-${slug}-${seed}${COMPOSITION_FILE_EXT}`
}

/**
 * Собрать конверт файла композиции (новый объект; вход не мутируется).
 * options: { ui, customTimbres, exportedAt, appVersion }.
 */
export function buildCompositionFile(project, options = {}) {
  if (!isPlainObject(project)) throw new TypeError("buildCompositionFile: ожидается объект проекта")
  const opts = isPlainObject(options) ? options : {}
  let normalized
  try {
    normalized = normalizeStudioProject(project)
  } catch (err) {
    throw new Error("buildCompositionFile: не удалось нормализовать проект")
  }
  if (!normalized) throw new Error("buildCompositionFile: проект не прошёл проверку и не может быть сохранён")
  const ui = normalizeUi(opts.ui, normalized, null)
  const customTimbres = normalizeTimbreList(opts.customTimbres, normalized, null, { build: true })
  const exportedAt =
    typeof opts.exportedAt === "string" && opts.exportedAt.trim() !== "" ? opts.exportedAt : new Date().toISOString()
  const appVersion =
    typeof opts.appVersion === "string" && opts.appVersion.trim() !== "" ? opts.appVersion : COMPOSITION_APP_VERSION
  return {
    format: COMPOSITION_FILE_FORMAT,
    schemaVersion: COMPOSITION_SCHEMA_VERSION,
    kind: COMPOSITION_KIND,
    appVersion,
    exportedAt,
    project: normalized,
    ui,
    customTimbres,
  }
}

/** Красивый JSON файла композиции (2 пробела). */
export function stringifyCompositionFile(project, options = {}) {
  return JSON.stringify(buildCompositionFile(project, options), null, 2)
}

// ────────────────────────────────────────────────────────────────────────────
//  Импорт
// ────────────────────────────────────────────────────────────────────────────

function parseEnvelope(envelope, warnings) {
  if (!isPlainObject(envelope)) {
    return fail("not-composition", "Это не файл композиции «Генеративной студии»: нет метки формата.")
  }
  if (envelope.format === undefined || envelope.format === null || envelope.format === "") {
    return fail("not-composition", "Это не файл композиции «Генеративной студии»: нет метки формата.")
  }
  if (envelope.format !== COMPOSITION_FILE_FORMAT) {
    return fail("not-composition", "Это не файл композиции «Генеративной студии» (неизвестный формат).")
  }
  if (envelope.kind !== COMPOSITION_KIND) {
    const kind = envelope.kind
    if (kind === "composer") {
      return fail(
        "unsupported-kind",
        "Файл создан в «Композиторе» (kind: composer). Поддерживается только «Песочница» (kind: studio); импорт из «Композитора» пока не поддерживается."
      )
    }
    return fail(
      "unsupported-kind",
      `Неподдерживаемый тип файла (kind: ${kind === undefined ? "не указан" : humanValue(kind)}). Поддерживается только «Песочница» (kind: studio).`
    )
  }
  const version = envelope.schemaVersion
  if (!Number.isInteger(version) || version <= 0) {
    return fail("invalid-version", "Поле schemaVersion отсутствует или некорректно: ожидается целое число 1.")
  }
  if (version > COMPOSITION_SCHEMA_VERSION) {
    return fail(
      "unsupported-version",
      `Файл создан более новой версией студии (схема ${version}). Обновите страницу и попробуйте снова.`
    )
  }
  if (version !== COMPOSITION_SCHEMA_VERSION) {
    return fail("invalid-version", `Неподдерживаемая версия схемы файла: ${version}. Ожидается ${COMPOSITION_SCHEMA_VERSION}.`)
  }

  let project
  try {
    project = validateProject(envelope.project, warnings)
  } catch (err) {
    if (err instanceof CompositionFileError) return fail(err.code, err.message)
    return fail("invalid-project", "Не удалось проверить проект композиции: файл повреждён.")
  }

  // ui — мягкая нормализация: при отсутствии/невалидности возвращаем null + warning.
  let ui = null
  if (envelope.ui === undefined || envelope.ui === null || !isPlainObject(envelope.ui)) {
    warnings.push("Настройки генерации отсутствовали — взяты значения по умолчанию.")
  } else {
    ui = normalizeUi(envelope.ui, project, warnings)
  }

  let customTimbres
  try {
    customTimbres = normalizeTimbreList(envelope.customTimbres, project, warnings)
  } catch (err) {
    if (err instanceof CompositionFileError) return fail(err.code, err.message)
    return fail("invalid-project", "Не удалось проверить список «Мои тембры».")
  }

  let appVersion = envelope.appVersion
  if (typeof appVersion !== "string" || appVersion.trim() === "") {
    appVersion = COMPOSITION_APP_VERSION
    warnings.push(`Версия приложения не указана — подставлена ${appVersion}.`)
  }
  let exportedAt = envelope.exportedAt
  if (typeof exportedAt !== "string" || exportedAt.trim() === "") {
    exportedAt = new Date().toISOString()
    warnings.push("Дата экспорта отсутствовала — подставлена текущая.")
  }

  const file = {
    format: COMPOSITION_FILE_FORMAT,
    schemaVersion: COMPOSITION_SCHEMA_VERSION,
    kind: COMPOSITION_KIND,
    appVersion,
    exportedAt,
    project,
    ui,
    customTimbres,
  }
  const summary = {
    clips: project.clips.length,
    events: project.clips.reduce((sum, clip) => sum + clip.events.length, 0),
    bars: project.bars,
    style: project.style,
    styleLabel: STYLES[project.style].label,
    key: project.key,
    keyLabel: KEYS[project.key].label,
    seed: project.seed,
    form: project.form,
    customTimbres: customTimbres.length,
    editedClips: project.clips.filter((clip) => clip.edited).length,
    hasCustomTimbre: project.customTimbre !== null && project.customTimbre !== undefined,
  }
  return { ok: true, file, project, ui, customTimbres, warnings, summary }
}

/**
 * Разобрать файл композиции (JSON-строку или уже готовый envelope-объект).
 * Никогда не бросает на плохом вводе: возвращает {ok:true,...} либо {ok:false,error,code}.
 * Коды ошибок: empty, too-large, invalid-json, not-composition, unsupported-kind,
 * invalid-version, unsupported-version, invalid-project.
 */
export function parseCompositionFile(input) {
  try {
    let envelope
    if (typeof input === "string") {
      if (input.trim() === "") return fail("empty", "Файл пустой.")
      const bytes = utf8ByteLength(input)
      if (bytes > MAX_COMPOSITION_FILE_BYTES) return tooLargeBytes(bytes)
      try {
        envelope = JSON.parse(input)
      } catch (err) {
        return fail("invalid-json", "Не удалось прочитать JSON: файл повреждён или это не текст JSON.")
      }
    } else if (isPlainObject(input)) {
      try {
        const bytes = utf8ByteLength(JSON.stringify(input))
        if (bytes > MAX_COMPOSITION_FILE_BYTES) return tooLargeBytes(bytes)
      } catch (err) {
        return fail("not-composition", "Это не файл композиции «Генеративной студии»: нет метки формата.")
      }
      envelope = input
    } else {
      return fail("not-composition", "Это не файл композиции «Генеративной студии»: нет метки формата.")
    }
    const warnings = []
    return parseEnvelope(envelope, warnings)
  } catch (err) {
    if (err instanceof CompositionFileError) return fail(err.code, err.message)
    return fail("invalid-project", "Не удалось разобрать файл композиции: проверьте структуру проекта и событий.")
  }
}
