/**
 * «Песочница» (Генеративная студия, v2) — интерфейс страницы daw-studio.html.
 *
 * Проект живёт в localStorage под отдельным ключом STUDIO_STORAGE_KEY.
 * Все изменения идут через чистые функции studio/model.js; звук и экспорт —
 * через DawEngine из daw/audio.js. Пользовательские строки не вставляются
 * как HTML: только textContent и создание DOM-узлов.
 */

import {
  STYLES,
  KEYS,
  SCALES,
  FORMS,
  SECTION_TYPES,
  TRACKS,
  TRACK_IDS,
  DRUM_KINDS,
  FX_KINDS,
  noteName,
} from "../daw/generator.js"
import * as GeneratorNS from "../daw/generator.js"
import * as StudioModel from "./model.js"
import {
  STUDIO_STORAGE_KEY,
  STUDIO_MIN_BARS,
  STUDIO_MAX_BARS,
  STUDIO_SNAP_BEATS,
  EVENT_SNAP_BEATS,
  BASE_BARS_OPTIONS,
  createStudioProject,
  normalizeStudioProject,
  buildBaseProject,
  clearStudioClips,
  resetStudioProject,
  generateClipPreview,
  addGeneratedClip,
  addGeneratedSection,
  clearClipEvents,
  duplicateClip,
  regenerateClip,
  removeClip,
  moveClip,
  setBars,
  setStyle,
  setBpm,
  addEvent,
  updateEvent,
  removeEvent,
  restoreClipEvents,
  compileStudioScore,
  getMix,
  toggleMute,
  toggleSolo,
  setTrackVolume,
  setMaster,
  clipAuditionStartBeat,
} from "./model.js"
import { DawEngine } from "../daw/audio.js"
import { SHOW_LEARNING_LAYER } from "../daw/config.js"

// v2.2: единая переменная учебного слоя и примечания внизу (значение — в config.js).
// false → скрываем .studio-learn и .daw-footnote (HTML остаётся), true → всё видно.
if (!SHOW_LEARNING_LAYER) {
  document.documentElement.classList.add("studio-no-learning")
  document.body.classList.add("studio-no-learning")
}

// v2.3: embed-режим (хаб открывает студию в iframe с ?embed=1; класс ставит inline-скрипт в <head>).
const EMBEDDED = document.documentElement.classList.contains("daw-embed") || new URLSearchParams(location.search).has("embed")

/* ------------------------------------------------------------------ */
/* Константы и подписи                                                 */
/* ------------------------------------------------------------------ */

const SVG_NS = "http://www.w3.org/2000/svg"
const TRACK_BY_ID = new Map(TRACKS.map((track) => [track.id, track]))
const TRACK_INDEX = Object.fromEntries(TRACK_IDS.map((id, index) => [id, index]))

/** Тембр из STYLES динамически (никаких хардкодов трёх стилей). */
function getStyleInfo(styleId) {
  if (styleId && STYLES[styleId]) return STYLES[styleId]
  if (STYLES.night) return STYLES.night
  const first = Object.keys(STYLES)[0]
  return first ? STYLES[first] : { id: "night", label: "Ночной город", tagline: "" }
}

function styleSelectEntries() {
  return Object.entries(STYLES).map(([id, style]) => [id, style.label || id])
}

/* ------------------------------------------------------------------ */
/* v2.6: свои тембры (конструктор) — список, select, применение         */
/* ------------------------------------------------------------------ */

let timbreBuilderModule = undefined
let customTimbreList = []
const TIMBRES_STORAGE_KEY = `${STUDIO_STORAGE_KEY}:timbres`
const TIMBRE_PATCH_KEYS = ["brightness", "space", "bass", "punch", "shimmer", "drive"]

/** Резервная нормализация пресета, если модуль конструктора ещё не загружен. */
function fallbackNormalizeCustomTimbre(raw) {
  if (!raw || typeof raw !== "object") return null
  const baseStyle = STYLES[raw.baseStyle] ? raw.baseStyle : null
  if (!baseStyle) return null
  const name = String(raw.name === undefined || raw.name === null ? "" : raw.name).trim().slice(0, 40)
  if (!name) return null
  const src = raw.patch && typeof raw.patch === "object" ? raw.patch : {}
  const patch = {}
  for (const key of TIMBRE_PATCH_KEYS) {
    const n = Number(src[key])
    patch[key] = Number.isFinite(n) ? clamp(n, 0, 1) : 0.5
  }
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `custom-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
  return { id, name, baseStyle, patch }
}

async function getTimbreBuilderModule() {
  if (timbreBuilderModule !== undefined) return timbreBuilderModule
  // Сначала проверяем наличие файла fetch'ем: если модуль ещё не поставлен,
  // не хотим шумного 404 от динамического import в консоли.
  const url = new URL("./timbre-builder.js", import.meta.url)
  try {
    const probe = await fetch(url.href, { cache: "no-store" })
    if (!probe || !probe.ok) {
      timbreBuilderModule = null
      return null
    }
  } catch {
    timbreBuilderModule = null
    return null
  }
  try {
    timbreBuilderModule = await import(/* @vite-ignore */ url.href)
  } catch (error) {
    timbreBuilderModule = null
  }
  return timbreBuilderModule
}

/** Перечитать список своих тембров (модуль → localStorage fallback) и перестроить select. */
async function refreshCustomTimbres() {
  const mod = await getTimbreBuilderModule()
  let list = []
  if (mod && typeof mod.loadCustomTimbres === "function") {
    try {
      list = mod.loadCustomTimbres()
    } catch {
      list = []
    }
  } else {
    try {
      const raw = localStorage.getItem(TIMBRES_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        const arr = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.timbres) ? parsed.timbres : []
        list = arr.map(fallbackNormalizeCustomTimbre).filter(Boolean)
      }
    } catch {
      list = []
    }
  }
  customTimbreList = Array.isArray(list) ? list.map(fallbackNormalizeCustomTimbre).filter(Boolean) : []
  renderStyleSelectOptions()
}

function selectedStyleValue() {
  const project = state.project
  if (!project) return STYLES.night ? "night" : (Object.keys(STYLES)[0] || "")
  if (project.customTimbre && project.customTimbre.id) return `custom:${project.customTimbre.id}`
  return STYLES[project.style] ? project.style : getStyleInfo(project.style).id
}

/** Select тембров: 15 встроенных + <optgroup label="Свои тембры"> (value custom:<id>). */
function renderStyleSelectOptions() {
  if (!dom.styleSelect) return
  const current = selectedStyleValue()
  dom.styleSelect.replaceChildren()
  for (const [id, style] of Object.entries(STYLES)) {
    const option = document.createElement("option")
    option.value = id
    option.textContent = style.label || id
    dom.styleSelect.append(option)
  }
  if (customTimbreList.length) {
    const group = document.createElement("optgroup")
    group.label = "Свои тембры"
    for (const preset of customTimbreList) {
      const option = document.createElement("option")
      option.value = `custom:${preset.id}`
      option.textContent = preset.name
      group.append(option)
    }
    dom.styleSelect.append(group)
  }
  dom.styleSelect.value = current
  if (dom.styleSelect.value !== current) {
    dom.styleSelect.value = STYLES.night ? "night" : (Object.keys(STYLES)[0] || "")
  }
}

/** Имя тембра для confirm/тостов: у своего — его название. */
function timbreDisplayName(project) {
  const p = project || state.project
  if (p && p.customTimbre && p.customTimbre.name) return p.customTimbre.name
  return getStyleInfo(p && p.style).label
}

/** Применить свой тембр: style=baseStyle, customTimbre=preset; key/scale/bpm/клипы не трогаем. */
function applyCustomTimbrePreset(preset) {
  const normalized = fallbackNormalizeCustomTimbre(preset)
  if (!normalized || !state.project) {
    toast("Не удалось применить свой тембр: неполные данные.", "error")
    renderBaseControls()
    return
  }
  let next = null
  try {
    const fn = modelV26("setCustomTimbre")
    next = fn ? fn(state.project, normalized) : null
  } catch (error) {
    toast(`Не удалось применить свой тембр: ${errMessage(error)}`, "error")
    renderBaseControls()
    return
  }
  if (!next || !next.customTimbre) {
    toast("Не удалось применить свой тембр.", "error")
    renderBaseControls()
    return
  }
  const base = getStyleInfo(normalized.baseStyle)
  applyProject(next, {
    sync: true,
    save: true,
    refreshPreview: true,
    toast: `Свой тембр «${normalized.name}» (на основе «${base.label}»). Звучание изменилось, клипы остались на месте.`,
  })
}

/** Открыть конструктор тембров; обработать saved / deleted / closed. */
async function handleOpenTimbreBuilder() {
  if (!state.project) return
  const mod = await getTimbreBuilderModule()
  if (!mod || typeof mod.openTimbreBuilder !== "function") {
    toast("Конструктор тембров пока недоступен в этой сборке.", "info")
    return
  }
  const currentCustom = state.project.customTimbre ? JSON.parse(JSON.stringify(state.project.customTimbre)) : null
  let presetList = customTimbreList.slice()
  try {
    if (typeof mod.loadCustomTimbres === "function") presetList = mod.loadCustomTimbres()
  } catch {
    /* используем текущий список */
  }
  let result = null
  try {
    result = await mod.openTimbreBuilder({ initial: currentCustom, baseStyle: state.project.style, customTimbres: presetList })
  } catch (error) {
    console.warn("[studio] timbre builder failed", error)
    toast(`Не удалось открыть конструктор тембров: ${errMessage(error)}`, "error")
    return
  }
  await refreshCustomTimbres()
  if (!result || result.action === "closed") return
  if (result.action === "saved" && result.timbre) {
    const normalized = fallbackNormalizeCustomTimbre(result.timbre)
    if (!normalized) {
      toast("Не удалось применить свой тембр.", "error")
      return
    }
    if (!customTimbreList.some((t) => t.id === normalized.id)) {
      customTimbreList.push(normalized)
      try {
        if (typeof mod.saveCustomTimbres === "function") mod.saveCustomTimbres(customTimbreList)
      } catch {
        /* список уже обновлён локально */
      }
    }
    renderStyleSelectOptions()
    applyCustomTimbrePreset(normalized)
    return
  }
  if (result.action === "deleted") {
    const current = state.project.customTimbre
    if (current && current.id === result.id) {
      let next = null
      try {
        const fn = modelV26("clearCustomTimbre")
        next = fn ? fn(state.project) : null
      } catch {
        next = null
      }
      if (next) {
        const baseLabel = getStyleInfo(next.style).label
        applyProject(next, {
          sync: true,
          save: true,
          refreshPreview: true,
          toast: `Свой тембр удалён — выбран встроенный «${baseLabel}».`,
        })
        return
      }
    }
    renderBaseControls()
    toast("Свой тембр удалён из списка.", "info")
  }
}


const SECTION_LABELS = Object.fromEntries(
  Object.entries(SECTION_TYPES).map(([id, value]) => [id, value.label]),
)
const DRUM_LABELS = {
  kick: "Бочка",
  snare: "Малый барабан",
  clap: "Хлопок",
  rim: "Римшот",
  hat: "Хай-хэт",
  openhat: "Открытый хэт",
  tom: "Том",
  shaker: "Шейкер",
  crash: "Тарелка",
}
const FX_LABELS = {
  air: "Воздух",
  chime: "Колокольчик",
  riser: "Райзер",
  impact: "Удар",
  drone: "Дрон",
  reverse: "Реверс-тарелка",
  downlift: "Спадающий свип",
}
const NOTE_RU = ["До", "До#", "Ре", "Ре#", "Ми", "Фа", "Фа#", "Соль", "Соль#", "Ля", "Ля#", "Си"]

/** v2.7: три системы записи нот (русская слоговая / западная / немецкая). */
const NOTE_WEST = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
const NOTE_GERMAN = ["C", "Cis", "D", "Dis", "E", "F", "Fis", "G", "Gis", "A", "B", "H"]
function formatNoteName(midi, notation = state.noteNotation) {
  const n = Number(midi)
  if (!Number.isFinite(n)) return ""
  const m = Math.round(n)
  const pc = ((m % 12) + 12) % 12
  const oct = Math.floor(m / 12) - 1
  if (notation === "ru") return `${NOTE_RU[pc].replace("#", "-диез").toLowerCase()}${oct}`
  if (notation === "german") return `${NOTE_GERMAN[pc]}${oct}`
  return `${NOTE_WEST[pc]}${oct}`
}
const NOTE_MIN = 36
const NOTE_MAX = 96

/** Ступени масштаба таймлайна: пикселей на такт (обзор → детально). */
const ZOOM_STEPS = [48, 72, 100, 132]
const DEFAULT_ZOOM_INDEX = 1

const DRUM_ROW = {
  kick: 0,
  snare: 1,
  clap: 2,
  rim: 3,
  hat: 4,
  openhat: 5,
  tom: 6,
  shaker: 7,
  crash: 8,
}

/* ------------------------------------------------------------------ */
/* v2.9: три новые дорожки — Перкуссия, Клавишные, Переходы/FX          */
/* ------------------------------------------------------------------ */

// Константы берём из generator.js (v2.9); fallback — на случай старой сборки.
const PERC_KINDS = Array.isArray(GeneratorNS.PERC_KINDS) && GeneratorNS.PERC_KINDS.length
  ? GeneratorNS.PERC_KINDS
  : ["conga", "bongo", "tambourine", "clave", "woodblock"]
const TRANSITION_FX_KINDS = Array.isArray(GeneratorNS.TRANSITION_FX_KINDS) && GeneratorNS.TRANSITION_FX_KINDS.length
  ? GeneratorNS.TRANSITION_FX_KINDS
  : ["riser", "impact", "reverse", "downlift"]
const ATMOSPHERE_FX_KINDS = Array.isArray(GeneratorNS.ATMOSPHERE_FX_KINDS) && GeneratorNS.ATMOSPHERE_FX_KINDS.length
  ? GeneratorNS.ATMOSPHERE_FX_KINDS
  : ["air", "chime", "drone"]
const FX_KINDS_V29 = Array.isArray(GeneratorNS.FX_KINDS) && GeneratorNS.FX_KINDS.length >= 7
  ? GeneratorNS.FX_KINDS
  : ["air", "chime", "drone", "riser", "impact", "reverse", "downlift"]

const PERC_LABELS = {
  conga: "Конга",
  bongo: "Бонго",
  tambourine: "Тамбурин",
  clave: "Клаве",
  woodblock: "Вудблок",
}
const PERC_ROW = { conga: 0, bongo: 1, tambourine: 2, clave: 3, woodblock: 4 }
const TRANSITION_FX_LABELS = {
  riser: "Райзер",
  impact: "Импакт",
  reverse: "Реверс-тарелка",
  downlift: "Спадающий свип",
}
const TRANSITION_FX_SHORT = {
  riser: "Riser",
  impact: "Impact",
  reverse: "Реверс-тарелка",
  downlift: "Спадающий свип",
}

function isDrumLikeTrack(trackId) {
  return trackId === "drums" || trackId === "perc"
}

function isFxLikeTrack(trackId) {
  return trackId === "texture" || trackId === "fx"
}

function drumKindList(trackId) {
  return trackId === "perc" ? PERC_KINDS : DRUM_KINDS
}

function drumLabel(trackId, id) {
  if (trackId === "perc") return PERC_LABELS[id] || String(id || "удар")
  return DRUM_LABELS[id] || String(id || "удар")
}

function fxLabel(trackId, fx) {
  if (trackId === "fx") return TRANSITION_FX_LABELS[fx] || FX_LABELS[fx] || String(fx || "переход")
  return FX_LABELS[fx] || TRANSITION_FX_LABELS[fx] || String(fx || "эффект")
}

function fxShort(trackId, fx) {
  if (trackId === "fx") return TRANSITION_FX_SHORT[fx] || fxLabel("fx", fx)
  return FX_SHORT[fx] || FX_LABELS[fx] || TRANSITION_FX_SHORT[fx] || String(fx || "эффект")
}

/** Допустимые FX-типы для дорожки: fx — только переходы; texture — air/chime/drone + реально присутствующие старые. */
function fxKindListFor(trackId, clip, extraId) {
  if (trackId === "fx") return TRANSITION_FX_KINDS.slice()
  const base = ATMOSPHERE_FX_KINDS.slice()
  const present = new Set()
  if (clip && Array.isArray(clip.events)) {
    for (const ev of clip.events) {
      if (ev && ev.kind === "fx" && ev.fx) present.add(ev.fx)
    }
  }
  if (extraId) present.add(extraId)
  const extras = []
  for (const k of FX_KINDS_V29) if (!base.includes(k) && present.has(k) && !extras.includes(k)) extras.push(k)
  for (const k of present) if (!base.includes(k) && !extras.includes(k) && !FX_KINDS_V29.includes(k)) extras.push(k)
  return base.concat(extras)
}

/* ------------------------------------------------------------------ */
/* Мелкие помощники                                                    */
/* ------------------------------------------------------------------ */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100
}

function trim(value) {
  return String(Math.round(Number(value) * 100) / 100)
}

function pad2(value) {
  return String(Math.max(0, Math.trunc(value))).padStart(2, "0")
}

function plural(count, one, few, many) {
  const n = Math.abs(Math.trunc(Number(count) || 0)) % 100
  const last = n % 10
  if (n > 10 && n < 20) return many
  if (last === 1) return one
  if (last >= 2 && last <= 4) return few
  return many
}

function barsWord(count) {
  return plural(count, "такт", "такта", "тактов")
}

function eventsWord(count) {
  return plural(count, "событие", "события", "событий")
}

function clipsWord(count) {
  return plural(count, "клип", "клипа", "клипов")
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(".", ",")} МБ`
  if (n >= 1024) return `${Math.round(n / 1024)} КБ`
  return `${Math.max(0, Math.round(n))} Б`
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  return `${Math.floor(total / 60)}:${pad2(total % 60)}`
}

function errMessage(error) {
  if (error && typeof error === "object" && "message" in error && error.message) return String(error.message)
  if (error === undefined || error === null) return "неизвестная ошибка"
  return String(error)
}

function randomSeed() {
  return Math.floor(Math.random() * 999999) + 1
}

function sameJSON(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === "className") node.className = value
    else if (key === "textContent") node.textContent = value
    else if (key === "dataset") Object.assign(node.dataset, value)
    else if (key === "style") Object.assign(node.style, value)
    else if (key === "hidden") node.hidden = Boolean(value)
    else if (key === "value" || key === "disabled" || key === "selected" || key === "checked") node[key] = value
    else if (key === "htmlFor") node.htmlFor = value
    else node.setAttribute(key, value === true ? "" : String(value))
  }
  appendChildren(node, children)
  return node
}

function appendChildren(parent, children) {
  if (children === null || children === undefined || children === false) return
  const list = Array.isArray(children) ? children : [children]
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
}

function svgIcon(name, className = "daw-icon") {
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("class", className)
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("focusable", "false")
  const use = document.createElementNS(SVG_NS, "use")
  use.setAttribute("href", `#${name}`)
  svg.append(use)
  return svg
}

function fillSelect(select, entries, current) {
  if (!select) return
  select.replaceChildren()
  for (const [value, label] of entries) {
    const option = document.createElement("option")
    option.value = value
    option.textContent = label
    if (String(current) === String(value)) option.selected = true
    select.append(option)
  }
  if (current !== undefined && current !== null) select.value = String(current)
}

/* ------------------------------------------------------------------ */
/* Состояние                                                           */
/* ------------------------------------------------------------------ */

const state = {
  project: null,
  score: null,
  selection: null,
  playhead: 0,
  playing: false,
  loop: false,
  playPending: false,
  exporting: false,
  exportKind: "",
  audioAvailable: false,
  seeking: false,
  seekDrag: null,
  pendingClipPointer: null,
  pendingLane: null,
  drag: null,
  selectedEvent: null,
  evPending: null,
  evDrag: null,
  followPausedUntil: 0,
  seekHoldUntil: 0,
  zoomIndex: DEFAULT_ZOOM_INDEX,
  baseSeed: 4821,
  baseForm: "classic",
  baseBars: 20,
  baseBarsSyncedFor: null,
  deleteClipsWithoutConfirm: false,
  noteNotation: "ru",
  selectedClipIds: [],
  selectedEventIndexes: [],
  lastTranspose: null,
  soundingSig: "",
  evSeekDrag: null,
  evSeekSuppressClick: false,
  gen: {
    trackId: "melody",
    character: "verse",
    bars: 2,
    seed: 0,
    density: 0.62,
    variation: 0.45,
  },
  preview: null,
  previewTimer: 0,
  toastText: "",
  saveErrorShown: false,
}

const audition = {
  engine: null,
  active: false,
  playing: false,
  pending: false,
  token: 0,
  kind: null,
  trackId: null,
  clipId: null,
  label: "",
  totalBeats: 0,
}

let helpReturnFocus = null
let auditionHeadTimer = 0
let engine = null
let playbackToken = 0
let rafId = 0
let dragRaf = 0
let syncTimer = 0
let syncChain = Promise.resolve()
let lastSyncErrorAt = 0
let saveTimer = 0
let toastTimer = 0
let previewTimer = 0
let resizeRaf = 0
const exportUrls = []

const dom = {}

function cacheDom() {
  const byId = (id) => document.getElementById(id)
  dom.save = byId("studio-save")
  dom.saveStatus = byId("studio-save-status")
  dom.notice = byId("studio-notice")
  dom.play = byId("st-play")
  dom.playIcon = byId("st-play-icon")
  dom.playLabel = byId("st-play-label")
  dom.stop = byId("st-stop")
  dom.loop = byId("st-loop")
  dom.mode = byId("st-mode")
  dom.position = byId("st-position")
  dom.posMain = byId("st-pos-main")
  dom.posSub = byId("st-pos-sub")
  dom.master = byId("st-master")
  dom.masterOut = byId("st-master-out")
  dom.export = byId("st-export")
  dom.exportLabel = byId("st-export-label")
  dom.exportMp3 = byId("st-export-mp3")
  dom.exportMp3Label = byId("st-export-mp3-label")
  dom.exportFlac = byId("st-export-flac")
  dom.exportFlacLabel = byId("st-export-flac-label")
  dom.seek = byId("st-seek")

  dom.styleSelect = byId("st-style")
  dom.styleTagline = byId("st-style-tagline")
  dom.styleMeta = byId("st-style-meta")
  dom.styleCount = byId("st-style-count")
  dom.timbreOpen = byId("st-timbre-open")
  dom.bpm = byId("st-bpm")
  dom.bpmOut = byId("st-bpm-out")
  dom.baseSeed = byId("st-base-seed")
  dom.baseSeedDice = byId("st-base-seed-dice")
  dom.baseBars = byId("st-base-bars")
  dom.baseForm = byId("st-base-form")
  dom.baseFormNote = byId("st-base-form-note")
  dom.buildBase = byId("st-build-base")
  dom.clearClips = byId("st-clear-clips")
  dom.reset = byId("st-reset")

  dom.barsAdd = byId("st-bars-add")
  dom.barsRemove = byId("st-bars-remove")
  dom.barsCount = byId("st-bars-count")
  dom.zoomOut = byId("st-zoom-out")
  dom.zoomIn = byId("st-zoom-in")
  dom.zoomCount = byId("st-zoom-count")
  dom.deletePref = byId("st-delete-without-confirm")
  dom.noteNotation = byId("st-note-notation")
  dom.timelineScroll = byId("st-timeline-scroll")
  dom.timeline = byId("st-timeline")
  dom.ruler = null
  dom.playhead = null

  dom.genTrack = byId("st-gen-track")
  dom.genCharacter = byId("st-gen-character")
  dom.genBars = byId("st-gen-bars")
  dom.genSeed = byId("st-gen-seed")
  dom.genSeedDice = byId("st-gen-seed-dice")
  dom.genDensity = byId("st-gen-density")
  dom.genDensityOut = byId("st-gen-density-out")
  dom.genVariation = byId("st-gen-variation")
  dom.genVariationOut = byId("st-gen-variation-out")
  dom.genAdd = byId("st-gen-add")
  dom.genAddSection = byId("st-gen-add-section")
  dom.genAudition = byId("st-gen-audition")
  dom.genAuditionLabel = byId("st-gen-audition-label")
  dom.genAuditionIcon = byId("st-gen-audition-icon")
  dom.genPreview = byId("st-gen-preview")
  dom.genPattern = byId("st-gen-pattern")
  dom.genCount = byId("st-gen-count")
  dom.genAlgorithm = byId("st-gen-algorithm")

  dom.inspectorBody = byId("st-inspector-body")
  dom.toast = byId("studio-toast")
  dom.helpButton = byId("st-help")
  dom.helpDialog = byId("st-help-dialog")
  dom.helpClose = byId("st-help-close")

  // v2.11: файл композиции (.gstudio.json)
  dom.projectExport = byId("st-project-export")
  dom.projectImport = byId("st-project-import")
  dom.projectFile = byId("st-project-file")
  dom.projectRestore = byId("st-project-restore")
  dom.projectFileHint = dom.projectFile && dom.projectFile.closest ? dom.projectFile.closest(".studio-project-file") : null
}

/* ------------------------------------------------------------------ */
/* Мини-паттерн (SVG)                                                  */
/* ------------------------------------------------------------------ */

/**
 * Рисует компактный рисунок событий в viewBox 200×40 (растягивается по
 * ширине клипа). Только фигуры, без текста; цвет наследуется (currentColor).
 */
function buildPatternSvg(events, totalBeats, trackId) {
  const W = 200
  const H = 40
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`)
  svg.setAttribute("preserveAspectRatio", "none")
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("focusable", "false")
  const list = Array.isArray(events) ? events : []
  const len = Math.max(0.25, Number(totalBeats) || 1)
  const xOf = (beat) => clamp((Number(beat) / len) * W, 0, W)

  // v2.6: каждая фигура события помечается data-ev-index — по ней подсвечиваем звучащее
  const rect = (x, y, w, h, opacity, rx = 0.7, evIndex = -1) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !(w > 0) || !(h > 0)) return
    const node = document.createElementNS(SVG_NS, "rect")
    node.setAttribute("x", x.toFixed(2))
    node.setAttribute("y", y.toFixed(2))
    node.setAttribute("width", Math.max(0.7, w).toFixed(2))
    node.setAttribute("height", h.toFixed(2))
    node.setAttribute("rx", String(rx))
    node.setAttribute("fill", "currentColor")
    node.setAttribute("opacity", clamp(opacity, 0.25, 1).toFixed(2))
    if (evIndex >= 0) node.setAttribute("data-ev-index", String(evIndex))
    svg.append(node)
  }

  if (isDrumLikeTrack(trackId)) {
    // v2.9: drums — 9 строк DRUM_KINDS (снизу вверх), perc — 5 строк PERC_KINDS (сверху вниз).
    const isPerc = trackId === "perc"
    const rowMap = isPerc ? PERC_ROW : DRUM_ROW
    const rowCount = isPerc ? PERC_KINDS.length : 9
    for (let evIndex = 0; evIndex < list.length; evIndex += 1) {
      const ev = list[evIndex]
      if (!ev || ev.kind !== "drum") continue
      const row = rowMap[ev.drum] ?? (isPerc ? 2 : 4)
      const x = xOf(ev.beat)
      const y = isPerc ? 3 + row * ((H - 7) / rowCount) : 3 + (rowCount - 1 - row) * ((H - 7) / rowCount)
      rect(x, y, 2.4, (H - 8) / rowCount * 0.78, 0.4 + 0.6 * clamp(Number(ev.vel) || 0.7, 0, 1), 0.6, evIndex)
    }
    return svg
  }

  if (trackId === "fx") {
    // v2.9: четыре вида переходов рисуются по-разному.
    for (let evIndex = 0; evIndex < list.length; evIndex += 1) {
      const ev = list[evIndex]
      if (!ev || ev.kind !== "fx") continue
      const x = xOf(ev.beat)
      const durW = Math.max(2.2, ((Number(ev.dur) || 0.5) / len) * W)
      const vel = clamp(Number(ev.vel) || 0.5, 0, 1)
      if (ev.fx === "riser") {
        // восходящая полоса: тонкий луч, поднимается к правому краю
        const bandH = (H - 10) * 0.2
        for (let k = 0; k < 4; k += 1) {
          const top = H - 5 - ((k + 1) / 4) * (H - 12)
          rect(x + (durW * k) / 4, top - bandH / 2, durW / 4, bandH, 0.38 + 0.36 * ((k + 1) / 4) + 0.14 * vel, 1.2, evIndex)
        }
      } else if (ev.fx === "impact") {
        // низкий блок + искра на входе
        rect(x, H * 0.68, Math.max(3, durW), H * 0.24, 0.6 + 0.4 * vel, 1, evIndex)
        rect(x + 0.6, 3.5, 2.4, 2.4, 0.65 + 0.35 * vel, 0.6, evIndex)
      } else if (ev.fx === "reverse") {
        // нарастающий клин: чем ближе к концу, тем выше и ярче
        for (let k = 0; k < 4; k += 1) {
          const h = (H - 10) * (0.18 + 0.72 * ((k + 1) / 4))
          rect(x + (durW * k) / 4, H - 4 - h, durW / 4, h, 0.32 + 0.55 * ((k + 1) / 4) + 0.1 * vel, 0.8, evIndex)
        }
      } else if (ev.fx === "downlift") {
        // нисходящая полоса: высота и яркость падают к правому краю
        for (let k = 0; k < 4; k += 1) {
          const h = (H - 10) * (0.86 - 0.64 * (k / 4))
          rect(x + (durW * k) / 4, 4, durW / 4, h, 0.64 - 0.42 * (k / 4) + 0.12 * vel, 0.8, evIndex)
        }
      } else {
        rect(x, H * 0.58, durW, H * 0.2, 0.25 + 0.32 * vel, 1.4, evIndex)
      }
    }
    return svg
  }

  if (trackId === "texture") {
    for (let evIndex = 0; evIndex < list.length; evIndex += 1) {
      const ev = list[evIndex]
      if (!ev || ev.kind !== "fx") continue
      const x = xOf(ev.beat)
      const durW = Math.max(1.8, ((Number(ev.dur) || 0.5) / len) * W)
      const vel = clamp(Number(ev.vel) || 0.5, 0, 1)
      if (ev.fx === "chime") {
        const midi = Number.isFinite(Number(ev.midi)) ? Number(ev.midi) : 72
        const t = clamp((midi - 36) / 60, 0, 1)
        rect(x, 3 + (1 - t) * (H - 12), 2.6, 3.6, 0.55 + 0.45 * vel, 0.9, evIndex)
      } else if (ev.fx === "riser") {
        rect(x, H * 0.5, durW, H * 0.22, 0.26 + 0.3 * vel, 1.4, evIndex)
        rect(x, H * 0.56, durW, H * 0.1, 0.34 + 0.4 * vel, 1, evIndex)
      } else if (ev.fx === "impact") {
        rect(x, H * 0.74, Math.max(2.8, durW * 0.6), H * 0.16, 0.55 + 0.45 * vel, 1, evIndex)
      } else if (ev.fx === "reverse") {
        // старые проекты: реверс-тарелка в texture остаётся валидной — рисуем нарастающий клин
        for (let k = 0; k < 4; k += 1) {
          const h = (H - 10) * (0.18 + 0.7 * ((k + 1) / 4))
          rect(x + (durW * k) / 4, H - 4 - h, durW / 4, h, 0.32 + 0.5 * ((k + 1) / 4) + 0.1 * vel, 0.8, evIndex)
        }
      } else if (ev.fx === "downlift") {
        // старые проекты: спадающий свип в texture
        for (let k = 0; k < 4; k += 1) {
          const h = (H - 10) * (0.8 - 0.58 * (k / 4))
          rect(x + (durW * k) / 4, 4, durW / 4, h, 0.6 - 0.4 * (k / 4) + 0.12 * vel, 0.8, evIndex)
        }
      } else if (ev.fx === "drone") {
        rect(x, H * 0.68, durW, H * 0.16, 0.3 + 0.3 * vel, 1.4, evIndex)
      } else {
        rect(x, H * 0.58, durW, H * 0.2, 0.25 + 0.32 * vel, 1.4, evIndex)
      }
    }
    return svg
  }

  // Мелодические дорожки: ноты прямоугольниками; высота — от диапазона нот.
  const notes = list.map((ev, index) => ({ ev, index })).filter((item) => item.ev && item.ev.kind === "note")
  if (!notes.length) return svg
  let lo = Infinity
  let hi = -Infinity
  for (const { ev } of notes) {
    const midi = Number(ev.midi)
    if (!Number.isFinite(midi)) continue
    lo = Math.min(lo, midi)
    hi = Math.max(hi, midi)
  }
  if (!Number.isFinite(lo)) return svg
  if (hi - lo < 7) {
    const mid = (hi + lo) / 2
    lo = mid - 4
    hi = mid + 4
  }
  for (const { ev, index: evIndex } of notes) {
    const midi = Number(ev.midi)
    if (!Number.isFinite(midi)) continue
    const x = xOf(ev.beat)
    const durW = Math.max(1.9, ((Number(ev.dur) || 0.25) / len) * W)
    const t = clamp((midi - lo) / (hi - lo), 0, 1)
    const y = 4 + (1 - t) * (H - 11)
    const vel = clamp(Number(ev.vel) || 0.6, 0, 1)
    rect(x, y, durW, 2.7, 0.42 + 0.58 * vel, 0.8, evIndex)
  }
  return svg
}

/* ------------------------------------------------------------------ */
/* Тексты и метрики                                                    */
/* ------------------------------------------------------------------ */

function getClipById(project, clipId) {
  if (!project || !Array.isArray(project.clips)) return null
  return project.clips.find((clip) => clip.id === clipId) || null
}

function getSelectedClip() {
  return getClipById(state.project, state.selection)
}

/* ------------------------------------------------------------------ */
/* v2.6: множественный выбор клипов и событий                          */
/* ------------------------------------------------------------------ */

/** Доступ к новым функциям модели (v2.6) без падения, если модуль ещё старый. */
function modelV26(name) {
  return typeof StudioModel[name] === "function" ? StudioModel[name] : null
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

/** Выбранные клипы: порядок выбора, последний — главный (state.selection). */
function getSelectedClipIds() {
  if (!state.project) return []
  const list = []
  const raw = Array.isArray(state.selectedClipIds) ? state.selectedClipIds : []
  for (const id of raw) {
    if (id && getClipById(state.project, id) && !list.includes(id)) list.push(id)
  }
  if (state.selection && getClipById(state.project, state.selection) && !list.includes(state.selection)) list.push(state.selection)
  return list
}

function setSelectedClipIds(ids, primary) {
  const list = []
  for (const id of Array.isArray(ids) ? ids : []) {
    if (id && getClipById(state.project, id) && !list.includes(id)) list.push(id)
  }
  let prim = primary && list.includes(primary) ? primary : (list.length ? list[list.length - 1] : null)
  if (prim) {
    const i = list.indexOf(prim)
    if (i >= 0 && i !== list.length - 1) {
      list.splice(i, 1)
      list.push(prim)
    }
  }
  state.selectedClipIds = list
  state.selection = prim
  return list
}

function getSelectedEventIndexes() {
  const clip = getSelectedClip()
  if (!clip) return []
  const out = []
  const raw = Array.isArray(state.selectedEventIndexes) ? state.selectedEventIndexes : []
  for (const i of raw) {
    if (Number.isInteger(i) && i >= 0 && i < clip.events.length && !out.includes(i)) out.push(i)
  }
  if (
    state.selectedEvent &&
    state.selectedEvent.clipId === clip.id &&
    Number.isInteger(state.selectedEvent.index) &&
    state.selectedEvent.index >= 0 &&
    state.selectedEvent.index < clip.events.length &&
    !out.includes(state.selectedEvent.index)
  ) {
    out.push(state.selectedEvent.index)
  }
  return out.sort((a, b) => a - b)
}

function buildDeletePrefRow() {
  const row = el("label", { className: "studio-delete-pref" })
  const input = el("input", { type: "checkbox", id: "st-delete-without-confirm", "data-testid": "delete-without-confirm" })
  input.checked = !!state.deleteClipsWithoutConfirm
  row.append(input, el("span", { textContent: "Удалять клипы без подтверждения" }))
  return row
}

function buildMultiClipCard(clips) {
  const card = el("div", { className: "studio-inspector-card studio-multi-card", id: "st-multi-clips", "data-testid": "multi-clip-panel" })
  const head = el("div", { className: "studio-insp-head" })
  const heading = el("div", { className: "studio-insp-heading" })
  heading.append(
    el("p", { className: "studio-insp-kicker", textContent: "Множественный выбор" }),
    el("h4", { className: "studio-insp-title", textContent: `Выбрано ${clips.length} ${clipsWord(clips.length)}` }),
  )
  head.append(heading)
  card.append(head)
  const chips = el("div", { className: "studio-multi-chips" })
  for (const c of clips) chips.append(el("span", { className: "studio-multi-chip", textContent: clipTitle(c) }))
  card.append(chips)
  card.append(el("p", {
    className: "studio-multi-hint",
    textContent: "Тяни любой выделенный клип, чтобы сдвинуть группу; Ctrl/Cmd+клик — добавить/убрать, Shift+клик — добавить.",
  }))
  const actions = el("div", { className: "studio-multi-actions" })
  const del = el("button", { type: "button", className: "daw-btn studio-btn-del-selected", "data-testid": "delete-selected-clips", title: "Удалить все выбранные клипы с таймлайна" })
  del.append(svgIcon("daw-i-trash"), el("span", { textContent: "Удалить выбранные" }))
  const des = el("button", { type: "button", className: "daw-btn", "data-testid": "deselect-clips", title: "Снять выделение со всех клипов" })
  des.append(svgIcon("daw-i-reset"), el("span", { textContent: "Снять выделение" }))
  actions.append(del, des)
  card.append(actions)
  /* v2.7: чекбокс удаления перенесён в шапку таймлайна */
  return card
}

function buildEventMultiPanel(indexes) {
  const clip = getSelectedClip()
  const wrap = el("div", { className: "studio-event-multi", id: "st-event-multi", "data-testid": "event-multi-panel" })
  const head = el("div", { className: "studio-event-multi-head" })
  head.append(
    el("strong", { className: "studio-event-multi-title", textContent: `Выбрано ${indexes.length} ${eventsWord(indexes.length)}` }),
    el("span", { className: "studio-event-multi-note", textContent: clip ? `в клипе «${clipTitle(clip)}»` : "" }),
  )
  wrap.append(head)
  wrap.append(el("p", {
    className: "studio-multi-hint",
    textContent: "Тяни любой выделенный блок, чтобы сдвинуть группу по времени; Delete/Backspace — удалить выбранные; ПКМ по выделенному — удалить выбранные. Ctrl/Cmd+клик — добавить/убрать, Shift+клик — добавить.",
  }))
  const actions = el("div", { className: "studio-multi-actions" })
  const del = el("button", { type: "button", className: "daw-btn studio-btn-del-selected", "data-testid": "event-delete-selected", title: "Удалить все выбранные события" })
  del.append(svgIcon("daw-i-trash"), el("span", { textContent: "Удалить выбранные" }))
  const des = el("button", { type: "button", className: "daw-btn", "data-testid": "event-deselect", title: "Снять выделение с событий" })
  des.append(svgIcon("daw-i-reset"), el("span", { textContent: "Снять выделение" }))
  actions.append(del, des)
  wrap.append(actions)
  return wrap
}

function deselectClips() {
  state.selectedClipIds = []
  state.selection = null
  clearEventSelection()
  state.evPending = null
  if (state.evDrag) cancelEventDrag()
  renderTimeline()
  renderInspector()
}

function deselectEvents() {
  clearEventSelection()
  renderEventGrid()
  renderSelectedEvent()
}

/** Фактический сдвиг клипов: модель v2.6, иначе локальный план по тем же правилам. */
function planClipGroup(project, clipIds, deltaBeat, deltaRow) {
  const fn = modelV26("planClipGroupMove")
  if (fn) {
    try {
      return fn(project, clipIds, deltaBeat, deltaRow)
    } catch {
      /* fallback */
    }
  }
  const ids = Array.isArray(clipIds) ? clipIds.filter((id, i, a) => id && a.indexOf(id) === i) : []
  const clips = ids.map((id) => getClipById(project, id)).filter(Boolean)
  if (!clips.length) return { deltaBeat: 0, deltaRow: 0 }
  let rows = Math.round(Number(deltaRow) || 0)
  if (!Number.isFinite(rows)) rows = 0
  const idxs = clips.map((c) => TRACK_INDEX[c.trackId] ?? 0)
  rows = clamp(rows, -Math.min(...idxs), TRACK_IDS.length - 1 - Math.max(...idxs))
  if (!Number.isFinite(rows)) rows = 0
  let beats = Math.round((Number(deltaBeat) || 0) / STUDIO_SNAP_BEATS) * STUDIO_SNAP_BEATS
  if (!Number.isFinite(beats)) beats = 0
  const minStart = Math.min(...clips.map((c) => c.startBeat))
  const maxEnd = Math.max(...clips.map((c) => c.startBeat + c.bars * 4))
  beats = clamp(round2(beats), -minStart, Math.max(0, STUDIO_MAX_BARS * 4 - maxEnd))
  return { deltaBeat: beats, deltaRow: rows }
}

function groupMoveClips(project, clipIds, deltaBeat, deltaRow) {
  const fn = modelV26("moveClips")
  if (fn) return fn(project, clipIds, deltaBeat, deltaRow)
  // fallback: последовательно moveClip (конвертация дорожки — как в одиночном переносе)
  let next = project
  for (const id of clipIds) {
    const c = getClipById(next, id)
    if (!c) continue
    const rowNow = TRACK_INDEX[c.trackId] ?? 0
    const targetIndex = clamp(rowNow + deltaRow, 0, TRACK_IDS.length - 1)
    const patch = { startBeat: c.startBeat + deltaBeat }
    if (targetIndex !== rowNow) patch.trackId = TRACK_IDS[targetIndex]
    next = moveClip(next, id, patch)
  }
  return next
}

function groupRemoveClips(project, clipIds) {
  const fn = modelV26("removeClips")
  if (fn) return fn(project, clipIds)
  let next = project
  for (const id of clipIds) next = removeClip(next, id)
  return next
}

/** План группового сдвига событий (beat-сдвиг с clamp по длине клипа). */
function planEventGroup(project, clipId, indexes, deltaBeat) {
  const fn = modelV26("planEventGroupMove")
  if (fn) {
    try {
      const res = fn(project, clipId, indexes, deltaBeat)
      if (res && typeof res === "object") return res
    } catch {
      /* fallback */
    }
  }
  const clip = getClipById(project, clipId)
  if (!clip) return { deltaBeat: 0 }
  const idxs = Array.isArray(indexes) ? indexes.filter((i, k, a) => Number.isInteger(i) && i >= 0 && i < clip.events.length && a.indexOf(i) === k) : []
  if (!idxs.length) return { deltaBeat: 0 }
  let delta = Math.round((Number(deltaBeat) || 0) / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS
  if (!Number.isFinite(delta)) delta = 0
  const len = clip.bars * 4
  let minBeat = Infinity
  let maxEnd = -Infinity
  for (const i of idxs) {
    const ev = clip.events[i]
    if (!ev) continue
    const dur = isDrumLikeTrack(clip.trackId) ? 0.25 : Math.max(0.25, Number(ev.dur) || 0.25)
    minBeat = Math.min(minBeat, Number(ev.beat) || 0)
    maxEnd = Math.max(maxEnd, (Number(ev.beat) || 0) + Math.min(dur, len - (Number(ev.beat) || 0)))
  }
  if (!Number.isFinite(minBeat)) return { deltaBeat: 0 }
  delta = clamp(round2(delta), -minBeat, Math.max(0, len - maxEnd))
  return { deltaBeat: delta }
}

function fallbackMoveEvents(project, clipId, indexes, deltaBeat) {
  const fn = modelV26("moveEvents")
  if (fn) return fn(project, clipId, indexes, deltaBeat)
  const clip = getClipById(project, clipId)
  if (!clip) return project
  const idxs = [...new Set(indexes.filter((i) => Number.isInteger(i) && i >= 0 && i < clip.events.length))].sort((a, b) => a - b)
  let next = project
  for (const i of idxs) {
    const cur = getClipById(next, clipId)
    const ev = cur && cur.events[i]
    if (!ev) continue
    next = updateEvent(next, clipId, i, { beat: round2(Number(ev.beat) + deltaBeat) })
  }
  return next
}

function groupRemoveEvents(project, clipId, indexes) {
  const fn = modelV26("removeEvents")
  if (fn) return fn(project, clipId, indexes)
  const clip = getClipById(project, clipId)
  if (!clip) return project
  const idxs = [...new Set(indexes.filter((i) => Number.isInteger(i) && i >= 0 && i < clip.events.length))].sort((a, b) => b - a)
  let next = project
  for (const i of idxs) next = removeEvent(next, clipId, i)
  return next
}

/** Удаление выбранных клипов (мультивыбор); confirm — если чекбокс выключен. */
function handleDeleteSelectedClips() {
  const ids = getSelectedClipIds()
  if (ids.length < 1) return
  const count = ids.length
  if (!state.deleteClipsWithoutConfirm) {
    const ok = window.confirm(`Удалить выбранные клипы (${count})? Это действие нельзя отменить.`)
    if (!ok) return
  }
  let next
  try {
    next = groupRemoveClips(state.project, ids)
  } catch (error) {
    toast(`Не удалось удалить выбранные клипы: ${errMessage(error)}`, "error")
    return
  }
  if (!next || next.clips.length !== state.project.clips.length - count) {
    toast("Не удалось удалить выбранные клипы.", "error")
    return
  }
  const fallback = pickDefaultSelection(next)
  applyProject(next, {
    selection: fallback,
    resetEvent: true,
    sync: true,
    save: true,
    refreshPreview: false,
    toast: `Удалено клипов: ${count}.`,
    focusSelector: "#st-timeline-scroll",
  })
}

/** Удаление выбранных событий (мультивыбор / ПКМ по выделенному). */
function handleEventDeleteSelected(options = {}) {
  const clip = getSelectedClip()
  if (!clip) return
  const indexes = getSelectedEventIndexes()
  if (indexes.length < 1) return
  const viaContext = !!(options && options.via === "context")
  stopAudition({ silent: true })
  const count = indexes.length
  const before = clip.events.length
  let next
  try {
    next = groupRemoveEvents(state.project, clip.id, indexes)
  } catch (error) {
    toast(`Не удалось удалить события: ${errMessage(error)}`, "error")
    return
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh || fresh.events.length !== before - count) {
    toast("Не удалось удалить выбранные события.", "error")
    return
  }
  state.project = next
  state.score = compileStudioScore(next)
  state.selectedEvent = null
  state.selectedEventIndexes = []
  renderEventGrid()
  renderSelectedEvent()
  refreshInspectorMeta()
  renderTimeline()
  enqueueSync()
  scheduleSave()
  toast(`Удалено событий: ${count}${viaContext ? " (ПКМ)" : ""}. Клип помечен как «правлено».`, "info")
  requestAnimationFrame(() => {
    const grid = document.getElementById("st-event-grid")
    if (grid) {
      try {
        grid.focus({ preventScroll: true })
      } catch {
        grid.focus()
      }
    }
  })
}


function clipTitle(clip) {
  const track = TRACK_BY_ID.get(clip.trackId)
  return `${track ? track.label : clip.trackId} · ${SECTION_LABELS[clip.character] || clip.character}`
}

function clipNumber(clip) {
  const m = /^clip-(\d+)$/.exec(String(clip.id))
  return m ? Number(m[1]) : clip.id
}

function clipBarsRange(clip) {
  const startBar = Math.floor(clip.startBeat / 4 + 1e-7) + 1
  const endBeat = clip.startBeat + clip.bars * 4
  const endBar = Math.max(startBar, Math.ceil(endBeat / 4 - 1e-7))
  return { startBar, endBar, text: startBar === endBar ? `такт ${startBar}` : `такты ${startBar}–${endBar}` }
}

function positionInBarText(beat) {
  const b = Number(beat) || 0
  return `такт ${Math.floor(b / 4 + 1e-7) + 1} · доля ${trim((b % 4) + 1)}`
}

function displayPosition(rawBeat) {
  const bars = Math.max(1, Number(state.project?.bars) || 20)
  const total = state.score ? Number(state.score.totalBeats) || bars * 4 : bars * 4
  const eff = clamp(Number(rawBeat) || 0, 0, Math.max(0, total - 1e-4))
  const bar = Math.min(bars, Math.floor(eff / 4 + 1e-9) + 1)
  const within = eff - (bar - 1) * 4
  // Показываем ТОЛЬКО целую часть доли (1..4): при игре цифры меняются
  // лишь на границе доли. Точные дробные значения остаются в state.playhead,
  // data-beat, полотне событий и подписях полей/тостов.
  const wholeBeat = clamp(Math.floor(within + 1e-9) + 1, 1, 4)
  return {
    bar,
    beat: String(wholeBeat),
    main: `Такт ${pad2(bar)} · доля ${wholeBeat}`,
    sub: `${pad2(bar)}.${wholeBeat} / ${bars} ${barsWord(bars)}`,
  }
}

function getMetrics() {
  const bars = Math.max(1, Number(state.project?.bars) || 20)
  let labelW = 196
  let barW = 132
  try {
    if (dom.ruler && dom.ruler.offsetWidth > 0) {
      const rect = dom.ruler.getBoundingClientRect()
      if (rect.width > 0) barW = rect.width / bars
      if (dom.timeline && dom.ruler.offsetParent === dom.timeline) labelW = dom.ruler.offsetLeft
      else labelW = dom.timeline ? dom.timeline.offsetLeft + (dom.ruler.offsetLeft || 0) : 196
    } else if (dom.timeline) {
      const cs = getComputedStyle(dom.timeline)
      const lw = parseFloat(cs.getPropertyValue("--studio-label-w"))
      const bw = parseFloat(cs.getPropertyValue("--studio-bar-w"))
      if (Number.isFinite(lw) && lw > 0) labelW = lw
      if (Number.isFinite(bw) && bw > 0) barW = bw
    }
  } catch {
    /* оставляем запасные значения */
  }
  if (!Number.isFinite(barW) || barW <= 0) barW = 132
  return { labelW, barW, beatW: barW / 4, totalBeats: bars * 4 }
}

function normalizePlayhead(rawBeat) {
  const total = Math.max(0, (state.project?.bars || 20) * 4)
  const n = Number(rawBeat)
  const safe = Number.isFinite(n) ? n : 0
  const snapped = Math.round(safe / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS
  return clamp(round2(snapped), 0, total)
}

/* ------------------------------------------------------------------ */
/* Сохранение                                                          */
/* ------------------------------------------------------------------ */

function setSaveState(kind) {
  if (dom.save) dom.save.dataset.state = kind
}

function saveNow() {
  if (!state.project) return false
  try {
    localStorage.setItem(STUDIO_STORAGE_KEY, JSON.stringify(state.project))
    if (dom.saveStatus) dom.saveStatus.textContent = "Сохранено в браузере"
    setSaveState("saved")
    return true
  } catch (error) {
    console.warn("[studio] save failed", error)
    if (dom.saveStatus) dom.saveStatus.textContent = "Не удалось сохранить"
    setSaveState("error")
    if (!state.saveErrorShown) {
      state.saveErrorShown = true
      toast("Браузер не даёт сохранить студию (localStorage недоступен или переполнен). Скачай WAV или MP3, чтобы не потерять трек.", "error")
    }
    return false
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer)
  if (dom.saveStatus) dom.saveStatus.textContent = "Сохраняем…"
  setSaveState("saving")
  saveTimer = setTimeout(() => {
    saveTimer = 0
    saveNow()
  }, 150)
}

/* v2.5: «Сид основы» (и выбранная форма) — это UI-состояние, а не поля
   проекта: кубик не пересобирает основу. Чтобы значение пережило reload,
   храним его отдельным маленьким ключом рядом с проектом. Основной ключ
   iteration8:daw-studio:v2 не меняется. */
const STUDIO_UI_STORAGE_KEY = `${STUDIO_STORAGE_KEY}:ui`

/**
 * v2.11: санитизированный снимок настроек генератора/основы для UI-prefs и файла композиции.
 * Все поля приведены к допустимым значениям; используется и при экспорте, и при restore.
 */
function compositionUiSnapshot() {
  const gen = state.gen || {}
  return {
    baseSeed: clamp(Math.trunc(Number(state.baseSeed) || 0), 0, 999999),
    baseForm: FORMS[state.baseForm] ? state.baseForm : (FORMS[state.project && state.project.form] ? state.project.form : "classic"),
    baseBars: clamp(Math.trunc(Number(state.baseBars) || (state.project && state.project.bars) || 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS),
    generator: {
      trackId: TRACK_BY_ID.has(gen.trackId) ? gen.trackId : "melody",
      character: SECTION_LABELS[gen.character] ? gen.character : "verse",
      bars: [1, 2, 4, 8].includes(Number(gen.bars)) ? Number(gen.bars) : 2,
      seed: clamp(Math.round(Number.isFinite(Number(gen.seed)) ? Number(gen.seed) : 0), 0, 999999),
      density: clamp(Number.isFinite(Number(gen.density)) ? Number(gen.density) : 0.62, 0, 1),
      variation: clamp(Number.isFinite(Number(gen.variation)) ? Number(gen.variation) : 0.45, 0, 1),
    },
  }
}

function saveUiPrefs() {
  if (!state.project) return
  try {
    const ui = compositionUiSnapshot()
    localStorage.setItem(
      STUDIO_UI_STORAGE_KEY,
      JSON.stringify({
        baseSeed: ui.baseSeed,
        baseForm: ui.baseForm,
        baseBars: ui.baseBars,
        generator: ui.generator,
        projectSeed: Number(state.project.seed),
        deleteClipsWithoutConfirm: !!state.deleteClipsWithoutConfirm,
        noteNotation: state.noteNotation === "west" || state.noteNotation === "german" ? state.noteNotation : "ru",
      }),
    )
  } catch {
    /* не критично: проект сохраняется отдельно */
  }
}

function restoreUiPrefs(project) {
  try {
    const raw = localStorage.getItem(STUDIO_UI_STORAGE_KEY)
    if (!raw) return
    const ui = JSON.parse(raw)
    if (ui && (ui.noteNotation === "ru" || ui.noteNotation === "west" || ui.noteNotation === "german")) {
      state.noteNotation = ui.noteNotation
    }
    if (ui && typeof ui.deleteClipsWithoutConfirm === "boolean") {
      state.deleteClipsWithoutConfirm = ui.deleteClipsWithoutConfirm
    }
    if (ui && Number.isFinite(Number(ui.baseSeed)) && Number(ui.projectSeed) === Number(project.seed)) {
      state.baseSeed = clamp(Math.trunc(Number(ui.baseSeed)), 0, 999999)
      // v2.11: форма/длина основы и настройки генератора тоже переживают reload.
      if (ui.baseForm && FORMS[ui.baseForm]) state.baseForm = ui.baseForm
      if (Number.isFinite(Number(ui.baseBars))) {
        const b = clamp(Math.trunc(Number(ui.baseBars)), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
        const allowed = new Set((Array.isArray(BASE_BARS_OPTIONS) ? BASE_BARS_OPTIONS : []).map((n) => Number(n)).filter((n) => Number.isFinite(n)))
        if (!allowed.size || allowed.has(b)) {
          state.baseBars = b
          state.baseBarsSyncedFor = clamp(Math.trunc(Number(project.bars) || 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
        }
      }
    }
    if (ui && ui.generator && typeof ui.generator === "object") {
      const g = ui.generator
      const cur = state.gen || {}
      state.gen = {
        trackId: TRACK_BY_ID.has(g.trackId) ? g.trackId : cur.trackId,
        character: SECTION_LABELS[g.character] ? g.character : cur.character,
        bars: [1, 2, 4, 8].includes(Number(g.bars)) ? Number(g.bars) : cur.bars,
        seed: Number.isFinite(Number(g.seed)) ? clamp(Math.round(Number(g.seed)), 0, 999999) : cur.seed,
        density: Number.isFinite(Number(g.density)) ? clamp(Number(g.density), 0, 1) : cur.density,
        variation: Number.isFinite(Number(g.variation)) ? clamp(Number(g.variation), 0, 1) : cur.variation,
      }
    }
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* v2.11: файл композиции .gstudio.json — экспорт, импорт, backup         */
/* ------------------------------------------------------------------ */

const STUDIO_IMPORT_BACKUP_KEY = "iteration8:daw-studio:v2:import-backup"
const PROJECT_FILE_FORMAT_FALLBACK = "iteration8.generative-studio.composition"
const PROJECT_FILE_MAX_BYTES_FALLBACK = 8 * 1024 * 1024
let projectFileModule = undefined
let projectImportBusy = false

/** Модуль project-file.js грузим динамически (как конструктор тембров): без файла страница не падает. */
async function getProjectFileModule() {
  if (projectFileModule !== undefined) return projectFileModule
  const url = new URL("./project-file.js", import.meta.url)
  try {
    const probe = await fetch(url.href, { cache: "no-store" })
    if (!probe || !probe.ok) {
      projectFileModule = null
      return null
    }
  } catch {
    projectFileModule = null
    return null
  }
  try {
    projectFileModule = await import(/* @vite-ignore */ url.href)
  } catch {
    projectFileModule = null
  }
  return projectFileModule
}

function keyLabelFor(project) {
  const raw = project && project.key
  const info = KEYS[raw]
  return info && info.label ? info.label : String(raw || "")
}

function summarizeOpenedProject(project) {
  const clips = Array.isArray(project && project.clips) ? project.clips : []
  const events = clips.reduce((n, c) => n + (c && Array.isArray(c.events) ? c.events.length : 0), 0)
  return { clips: clips.length, events, bars: Number(project && project.bars) || 0, keyLabel: keyLabelFor(project), styleName: timbreDisplayName(project) }
}

/** Слить импортируемые «Мои тембры» с локальными: по id импортируемый заменяет локальный, новые добавляются; активный — в списке. */
function mergeImportedCustomTimbres(imported, activeCustom) {
  const list = []
  const index = new Map()
  for (const raw of customTimbreList) {
    const normalized = fallbackNormalizeCustomTimbre(raw)
    if (normalized && !index.has(normalized.id)) {
      index.set(normalized.id, list.length)
      list.push(normalized)
    }
  }
  for (const raw of Array.isArray(imported) ? imported : []) {
    const normalized = fallbackNormalizeCustomTimbre(raw)
    if (!normalized) continue
    if (index.has(normalized.id)) list[index.get(normalized.id)] = normalized
    else { index.set(normalized.id, list.length); list.push(normalized) }
  }
  if (activeCustom) {
    const normalized = fallbackNormalizeCustomTimbre(activeCustom)
    if (normalized && !index.has(normalized.id)) { index.set(normalized.id, list.length); list.push(normalized) }
  }
  return list
}

/** Сохранить список «Моих тембров» в localStorage (через модуль конструктора, иначе — fallback-формат). */
async function persistCustomTimbresList(list) {
  try {
    const mod = await getTimbreBuilderModule()
    if (mod && typeof mod.saveCustomTimbres === "function") {
      mod.saveCustomTimbres(list)
      return true
    }
  } catch (error) {
    console.warn("[studio] saveCustomTimbres failed", error)
  }
  try {
    localStorage.setItem(TIMBRES_STORAGE_KEY, JSON.stringify(list))
    return true
  } catch (error) {
    console.warn("[studio] timbres fallback save failed", error)
    return false
  }
}

function readProjectBackupRaw() {
  try {
    const raw = localStorage.getItem(STUDIO_IMPORT_BACKUP_KEY)
    if (!raw) return null
    const obj = JSON.parse(raw)
    return obj && typeof obj === "object" ? obj : null
  } catch {
    return null
  }
}

/** Структурная проверка backup: {savedAt, file: envelope формата .gstudio.json}. */
function getProjectBackupInfo() {
  const wrapper = readProjectBackupRaw()
  if (!wrapper || typeof wrapper !== "object") return null
  let env = wrapper.file
  if (typeof env === "string") {
    try { env = JSON.parse(env) } catch { return null }
  }
  if (!env || typeof env !== "object") return null
  const format = env.format === PROJECT_FILE_FORMAT_FALLBACK || (env.format && String(env.format).includes("generative-studio.composition"))
  if (!format || env.kind !== "studio" || env.schemaVersion !== 1 || !env.project || typeof env.project !== "object") return null
  return { savedAt: wrapper.savedAt || null, file: env }
}

function clearProjectBackup() {
  try { localStorage.removeItem(STUDIO_IMPORT_BACKUP_KEY) } catch { /* ignore */ }
}

function updateProjectBackupButton() {
  if (!dom.projectRestore) return
  dom.projectRestore.hidden = !getProjectBackupInfo()
}

/** При загрузке: backup показываем только если он реально разбирается парсером; битый — чистим. */
async function refreshProjectBackupState() {
  const raw = readProjectBackupRaw()
  if (!raw) {
    try { if (localStorage.getItem(STUDIO_IMPORT_BACKUP_KEY)) clearProjectBackup() } catch { /* ignore */ }
    updateProjectBackupButton()
    return
  }
  let ok = false
  const mod = await getProjectFileModule()
  if (mod && typeof mod.parseCompositionFile === "function") {
    try { const parsed = mod.parseCompositionFile(raw.file); ok = !!(parsed && parsed.ok) } catch { ok = false }
  } else {
    ok = !!getProjectBackupInfo()
  }
  if (!ok) clearProjectBackup()
  updateProjectBackupButton()
}

/**
 * Применить разобранный файл композиции: остановить звук, выставить UI-настройки,
 * слить тембры, применить проект (selection — первый по умолчанию, playhead 0).
 * Возвращает применённый проект; toast ставит applyProject.
 */
async function applyOpenedComposition(parsed, options = {}) {
  if (!parsed || parsed.ok === false || !parsed.project) throw new Error("файл композиции не разобран")
  const nextProject = parsed.project
  const ui = sanitizeImportedUi(parsed)
  const mergedTimbres = mergeImportedCustomTimbres(parsed.customTimbres, nextProject.customTimbre)
  stopPlayback()
  stopAudition({ silent: true })
  // Всё, что можно вычислить заранее, вычисляем до изменения состояния.
  const summary = summarizeOpenedProject(nextProject)
  const warnings = Array.isArray(parsed.warnings) ? parsed.warnings : []
  const prefix = options.prefix || "Композиция открыта"
  let toastText = `${prefix}: «${summary.styleName}» · ${summary.keyLabel} · ${summary.bars} ${barsWord(summary.bars)} · ${summary.clips} ${clipsWord(summary.clips)} · ${summary.events} ${eventsWord(summary.events)}.`
  if (options.withWarnings && warnings.length) toastText += ` Замечаний: ${warnings.length}.`
  // UI-состояние до applyProject, чтобы renderAll показал импортированные значения.
  state.lastTranspose = null
  state.baseSeed = ui.baseSeed
  state.baseForm = ui.baseForm
  state.baseBars = ui.baseBars
  state.baseBarsSyncedFor = clamp(Math.trunc(Number(nextProject.bars) || 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  state.gen = { ...ui.generator }
  customTimbreList = mergedTimbres.map((t) => JSON.parse(JSON.stringify(t)))
  renderStyleSelectOptions()
  await persistCustomTimbresList(customTimbreList)
  syncGenInputs()
  applyProject(nextProject, {
    selection: pickDefaultSelection(nextProject),
    preserveClipSelection: false,
    resetEvent: true,
    sync: true,
    save: true,
    refreshPreview: true,
    playhead: 0,
    toast: toastText,
    toastKind: "success",
  })
  syncGenInputs()
  renderBaseControls()
  saveUiPrefs()
  try { flushSave() } catch { /* ignore */ }
  updateProjectBackupButton()
  return nextProject
}

/** UI-настройки из разобранного файла: значения уже санитизированы модулем, но проверяем и здесь. */
function sanitizeImportedUi(parsed) {
  const project = parsed.project || {}
  const ui = parsed.ui && typeof parsed.ui === "object" ? parsed.ui : null
  const seedFallback = clamp(Math.round(Number(project.seed) || 4821), 0, 999999)
  const baseSeed = ui && Number.isFinite(Number(ui.baseSeed)) ? clamp(Math.trunc(Number(ui.baseSeed)), 0, 999999) : seedFallback
  const baseForm = ui && FORMS[ui.baseForm] ? ui.baseForm : (FORMS[project.form] ? project.form : "classic")
  const barsFallback = clamp(Math.trunc(Number(project.bars) || 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  let baseBars = barsFallback
  if (ui && Number.isFinite(Number(ui.baseBars))) {
    const b = clamp(Math.trunc(Number(ui.baseBars)), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
    const allowed = new Set((Array.isArray(BASE_BARS_OPTIONS) ? BASE_BARS_OPTIONS : []).map((n) => Number(n)).filter((n) => Number.isFinite(n)))
    baseBars = !allowed.size || allowed.has(b) ? b : barsFallback
  }
  const g = ui && ui.generator && typeof ui.generator === "object" ? ui.generator : {}
  const generator = {
    trackId: TRACK_BY_ID.has(g.trackId) ? g.trackId : "melody",
    character: SECTION_LABELS[g.character] ? g.character : "verse",
    bars: [1, 2, 4, 8].includes(Number(g.bars)) ? Number(g.bars) : 2,
    seed: Number.isFinite(Number(g.seed)) ? clamp(Math.round(Number(g.seed)), 0, 999999) : seedFallback,
    density: Number.isFinite(Number(g.density)) ? clamp(Number(g.density), 0, 1) : 0.62,
    variation: Number.isFinite(Number(g.variation)) ? clamp(Number(g.variation), 0, 1) : 0.45,
  }
  return { baseSeed, baseForm, baseBars, generator }
}

async function handleProjectExport() {
  if (!state.project) return
  const mod = await getProjectFileModule()
  if (!mod || typeof mod.buildCompositionFile !== "function" || typeof mod.compositionFileName !== "function") {
    toast("Не удалось сохранить композицию: модуль файла проекта не загружен.", "error")
    return
  }
  try {
    const ui = compositionUiSnapshot()
    const customTimbres = customTimbreList.map((t) => JSON.parse(JSON.stringify(t)))
    const options = { ui, customTimbres }
    const text = typeof mod.stringifyCompositionFile === "function"
      ? mod.stringifyCompositionFile(state.project, options)
      : JSON.stringify(mod.buildCompositionFile(state.project, options), null, 2)
    const name = mod.compositionFileName(state.project)
    const blob = new Blob([text], { type: "application/json;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = name
    link.rel = "noopener"
    link.style.display = "none"
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 1500)
    const summary = summarizeOpenedProject(state.project)
    toast(`Композиция сохранена в файл: ${name} (${summary.clips} клипов, ${summary.events} событий).`, "success")
  } catch (error) {
    toast(`Не удалось сохранить композицию: ${errMessage(error)}`, "error")
  }
}

function handleProjectImportClick() {
  if (dom.projectFile) dom.projectFile.click()
}

async function handleProjectFileChange(event) {
  const input = event && event.target ? event.target : dom.projectFile
  const files = input && input.files ? input.files : null
  const file = files && files[0] ? files[0] : null
  if (!file) { return }
  try { if (input) input.value = "" } catch { /* ignore */ }
  if (projectImportBusy) return
  projectImportBusy = true
  try {
    const mod = await getProjectFileModule()
    if (!mod || typeof mod.parseCompositionFile !== "function") {
      toast("Не удалось открыть композицию: модуль файла проекта не загружен.", "error")
      return
    }
    const maxBytes = Number.isFinite(Number(mod.MAX_COMPOSITION_FILE_BYTES)) ? Number(mod.MAX_COMPOSITION_FILE_BYTES) : PROJECT_FILE_MAX_BYTES_FALLBACK
    if (file.size > maxBytes) {
      toast(`Файл слишком большой (${(file.size / (1024 * 1024)).toFixed(1)} МБ). Максимум 8 МБ.`, "error")
      return
    }
    let text = ""
    try {
      text = await file.text()
    } catch (error) {
      toast(`Не удалось прочитать файл: ${errMessage(error)}`, "error")
      return
    }
    let parsed = null
    try {
      parsed = mod.parseCompositionFile(text)
    } catch (error) {
      parsed = { ok: false, error: errMessage(error) }
    }
    if (!parsed || !parsed.ok) {
      toast(parsed && parsed.error ? parsed.error : "Не удалось открыть композицию: файл не подходит.", "error")
      return
    }
    const ok = window.confirm(`Открыть композицию из файла «${file.name}»? Текущая композиция заменится; её можно будет вернуть кнопкой «Вернуть прежнюю».`)
    if (!ok) return
    // Backup текущей композиции — только последняя предыдущая, отдельным ключом (не автосейв).
    try {
      const previous = mod.buildCompositionFile(state.project, { ui: compositionUiSnapshot(), customTimbres: customTimbreList.map((t) => JSON.parse(JSON.stringify(t))) })
      localStorage.setItem(STUDIO_IMPORT_BACKUP_KEY, JSON.stringify({ savedAt: new Date().toISOString(), file: previous }))
    } catch (error) {
      console.warn("[studio] project backup failed", error)
    }
    try {
      await applyOpenedComposition(parsed, { prefix: "Композиция открыта", withWarnings: true })
    } catch (error) {
      toast(`Не удалось открыть композицию: ${errMessage(error)}`, "error")
      return
    }
    await refreshProjectBackupState()
  } finally {
    projectImportBusy = false
    if (input) { try { input.value = "" } catch { /* ignore */ } }
  }
}

async function handleProjectRestoreBackup() {
  const info = getProjectBackupInfo()
  if (!info) {
    updateProjectBackupButton()
    toast("Прежняя композиция не найдена: резерв пуст.", "info")
    return
  }
  const mod = await getProjectFileModule()
  if (!mod || typeof mod.parseCompositionFile !== "function") {
    toast("Не удалось вернуть прежнюю композицию: модуль файла проекта не загружен.", "error")
    return
  }
  let parsed = null
  try {
    parsed = mod.parseCompositionFile(info.file)
  } catch (error) {
    parsed = { ok: false, error: errMessage(error) }
  }
  if (!parsed || !parsed.ok) {
    clearProjectBackup()
    updateProjectBackupButton()
    toast(`Не удалось вернуть прежнюю композицию: ${parsed && parsed.error ? parsed.error : "резерв повреждён."}`, "error")
    return
  }
  try {
    await applyOpenedComposition(parsed, { prefix: "Возвращена предыдущая композиция", withWarnings: false })
  } catch (error) {
    toast(`Не удалось вернуть прежнюю композицию: ${errMessage(error)}`, "error")
    return
  }
  clearProjectBackup()
  updateProjectBackupButton()
}

function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = 0
    saveNow()
  }
}

function loadProject() {
  let raw = null
  try {
    raw = localStorage.getItem(STUDIO_STORAGE_KEY)
  } catch (error) {
    console.warn("[studio] localStorage read failed", error)
    raw = null
  }
  let project = null
  if (raw) {
    try {
      project = normalizeStudioProject(raw)
    } catch (error) {
      console.warn("[studio] stored project is broken, starting fresh", error)
      project = null
    }
  }
  if (!project) {
    try {
      project = createStudioProject()
    } catch (error) {
      console.error("[studio] createStudioProject failed", error)
      project = null
    }
  }
  if (!project) throw new Error("Не удалось создать проект песочницы.")
  state.project = project
  state.score = compileStudioScore(project)
  state.selection = pickDefaultSelection(project)
  state.baseSeed = Number.isFinite(Number(project.seed)) ? clamp(Math.round(Number(project.seed)), 0, 999999) : 4821
  state.baseForm = FORMS[project.form] ? project.form : "classic"
  state.baseBarsSyncedFor = null
  restoreUiPrefs(project)
  state.playhead = 0
  state.loop = false
}

function pickDefaultSelection(project) {
  const clips = Array.isArray(project?.clips) ? project.clips : []
  if (!clips.length) return null
  const chords = clips.find((clip) => clip.trackId === "chords")
  return (chords || clips[0]).id
}

/* ------------------------------------------------------------------ */
/* Движок, синхронизация, тосты                                        */
/* ------------------------------------------------------------------ */

function createEngine() {
  state.audioAvailable = false
  engine = null
  try {
    engine = new DawEngine({ onEnded: handleEnded, onError: handleEngineError })
    try {
      state.audioAvailable = !!engine.supported
    } catch (error) {
      console.warn("[studio] engine.supported failed", error)
      state.audioAvailable = false
    }
  } catch (error) {
    console.warn("[studio] audio engine unavailable", error)
    engine = null
    state.audioAvailable = false
  }
  if (!state.audioAvailable && dom.notice) {
    dom.notice.hidden = false
    dom.notice.textContent =
      "В этом браузере не получилось запустить Web Audio, поэтому слушать трек и скачивать WAV/MP3 пока нельзя. Редактор, таймлайн и генератор работают: можно собирать аранжировку. Попробуй открыть страницу в свежем Chrome, Edge, Firefox или Safari."
  }
}

function readPosition() {
  if (!engine) return 0
  let pos = 0
  try {
    pos = Number(engine.getPosition())
  } catch {
    pos = 0
  }
  if (!Number.isFinite(pos)) pos = 0
  const total = state.score ? Number(state.score.totalBeats) || 0 : 0
  return clamp(pos, 0, total)
}

function enqueueSync() {
  if (!engine || !state.audioAvailable || !state.score) return syncChain
  const score = state.score
  const mix = getMix(state.project)
  syncChain = syncChain.then(async () => {
    try {
      await engine.sync(score, mix)
      if (!state.playing) {
        const total = Number(score.totalBeats) || 0
        const beat = clamp(state.playhead, 0, total)
        if (typeof engine.seek === "function") engine.seek(beat)
        if (!state.seeking && !state.seekDrag) updatePlayheadUI()
      }
    } catch (error) {
      console.warn("[studio] engine.sync failed", error)
      const now = Date.now()
      if (now - lastSyncErrorAt > 1500) {
        lastSyncErrorAt = now
        toast(`Не удалось обновить звук: ${errMessage(error)}`, "error")
      }
    }
  })
  return syncChain
}

function requestSync(delay = 0) {
  if (!engine || !state.audioAvailable) return syncChain
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = 0
  }
  if (delay > 0) {
    syncTimer = setTimeout(() => {
      syncTimer = 0
      enqueueSync()
    }, delay)
    return syncChain
  }
  return enqueueSync()
}

function flushSync() {
  if (syncTimer) {
    clearTimeout(syncTimer)
    syncTimer = 0
    enqueueSync()
  }
  return syncChain
}

function toast(message, kind = "success") {
  if (!dom.toast) return
  if (toastTimer) clearTimeout(toastTimer)
  const text = String(message)
  state.toastText = text
  dom.toast.textContent = text
  dom.toast.classList.remove("is-error", "is-info")
  if (kind === "error") dom.toast.classList.add("is-error")
  else if (kind === "info") dom.toast.classList.add("is-info")
  dom.toast.classList.add("is-visible")
  const duration = kind === "error" ? 5600 : 3800
  toastTimer = setTimeout(() => {
    toastTimer = 0
    dom.toast.classList.remove("is-visible")
  }, duration)
}

/* ------------------------------------------------------------------ */
/* Транспорт                                                           */
/* ------------------------------------------------------------------ */

function updateTransportUI() {
  const playing = state.playing
  if (dom.play) {
    dom.play.dataset.state = playing ? "playing" : "idle"
    dom.play.setAttribute("aria-label", playing ? "Пауза" : "Слушать с текущей позиции")
    dom.play.title = playing ? "Пауза" : "Слушать с текущей позиции"
    if (dom.playLabel) dom.playLabel.textContent = playing ? "Пауза" : "Слушать"
    if (dom.playIcon) dom.playIcon.setAttribute("href", playing ? "#daw-i-pause" : "#daw-i-play")
    dom.play.disabled = !state.audioAvailable || state.playPending
  }
  if (dom.stop) dom.stop.disabled = !state.audioAvailable
  if (dom.loop) {
    dom.loop.disabled = !state.audioAvailable
    dom.loop.setAttribute("aria-pressed", String(state.loop))
    dom.loop.setAttribute("aria-label", state.loop ? "Цикл включён — выключить повтор" : "Цикл: повторять трек по кругу")
    dom.loop.title = state.loop ? "Цикл включён — нажми, чтобы выключить" : "Повторять по кругу"
  }

  const exporting = state.exporting
  const wavBusy = exporting && state.exportKind === "wav"
  const mp3Busy = exporting && state.exportKind === "mp3"
  if (dom.export) {
    dom.export.disabled = !state.audioAvailable || exporting
    dom.export.classList.toggle("is-busy", wavBusy)
    dom.export.setAttribute("aria-busy", String(wavBusy))
    dom.export.setAttribute("aria-label", wavBusy ? "Собираем WAV…" : "Скачать WAV — трек без сжатия")
    if (dom.exportLabel) dom.exportLabel.textContent = wavBusy ? "Собираем WAV…" : "Скачать WAV"
  }
  if (dom.exportMp3) {
    dom.exportMp3.disabled = !state.audioAvailable || exporting
    dom.exportMp3.classList.toggle("is-busy", mp3Busy)
    dom.exportMp3.setAttribute("aria-busy", String(mp3Busy))
    dom.exportMp3.setAttribute("aria-label", mp3Busy ? "Собираем MP3…" : "Скачать MP3 — 192 кбит/с")
    if (dom.exportMp3Label) dom.exportMp3Label.textContent = mp3Busy ? "Собираем MP3…" : "Скачать MP3"
  }
  const flacBusy = exporting && state.exportKind === "flac"
  if (dom.exportFlac) {
    dom.exportFlac.disabled = !state.audioAvailable || exporting
    dom.exportFlac.classList.toggle("is-busy", flacBusy)
    dom.exportFlac.setAttribute("aria-busy", String(flacBusy))
    dom.exportFlac.setAttribute("aria-label", flacBusy ? "Собираем FLAC…" : "Скачать FLAC — сжатый WAV без потерь")
    if (dom.exportFlacLabel) dom.exportFlacLabel.textContent = flacBusy ? "Собираем FLAC…" : "Скачать FLAC"
  }

  if (dom.mode) {
    let mode = "stopped"
    let label = "Остановлено"
    // В DawEngine isPaused/isPlaying — геттеры-булевы (не методы); поддержим оба варианта.
    let enginePaused = false
    try {
      if (engine) enginePaused = typeof engine.isPaused === "function" ? !!engine.isPaused() : !!engine.isPaused
    } catch {
      enginePaused = false
    }
    if (exporting) {
      mode = "exporting"
      label = state.exportKind === "mp3" ? "Собираем MP3…" : state.exportKind === "flac" ? "Собираем FLAC…" : "Собираем WAV…"
    } else if (playing) {
      mode = "playing"
      label = "Играет"
    } else if (enginePaused) {
      mode = "paused"
      label = "Пауза"
    } else if (!state.audioAvailable) {
      mode = "stopped"
      label = "Без звука"
    }
    dom.mode.dataset.state = mode
    dom.mode.textContent = label
  }
  // v2.5: пауза/стоп/старт — сразу снять/поставить подсветку и обновить головку полотна
  updateSoundingHighlights()
  updateEventPlayheadUI()
}

/* ------------------------------------------------------------------ */
/* v2.5: плейхед полотна событий и подсветка звучащего                  */
/* ------------------------------------------------------------------ */

function eventGridBeatW() {
  return EV_STEP_W * 4
}

/**
 * Локальная позиция головки полотна событий:
 *  - clip-аудит выбранного клипа → audition.position (по кругу);
 *  - иначе main playhead − clip.startBeat, если playhead внутри клипа;
 *  - null — вне клипа (головка скрыта, линейка активна).
 */
function eventPlayheadLocal(clip) {
  if (!clip) return null
  const len = clip.bars * 4
  if (audition.active && audition.playing && audition.kind === "clip" && audition.clipId === clip.id) {
    const pos = auditionCurrentPosition()
    return ((pos % len) + len) % len
  }
  const ph = Number(state.playhead) || 0
  if (ph >= clip.startBeat - 1e-6 && ph <= clip.startBeat + len + 1e-6) {
    return clamp(ph - clip.startBeat, 0, len)
  }
  return null
}

function updateEventPlayheadUI() {
  if (typeof document === "undefined") return
  const grid = document.getElementById("st-event-grid")
  if (!grid) return
  const line = grid.querySelector('[data-testid="event-playhead"]')
  const handle = grid.querySelector('[data-testid="event-playhead-handle"]')
  if (!line || !handle) return
  const clip = getSelectedClip()
  const local = clip ? eventPlayheadLocal(clip) : null
  const show = local !== null
  if (line.hidden !== !show) line.hidden = !show
  if (handle.hidden !== !show) handle.hidden = !show
  if (!show || !clip) return
  const left = `calc(var(--label-w) + ${(local * eventGridBeatW()).toFixed(2)}px)`
  if (line.style.left !== left) line.style.left = left
  if (handle.style.left !== left) handle.style.left = left
  const nowText = trim(local)
  if (line.dataset.beat !== nowText) line.dataset.beat = nowText
  const len = clip.bars * 4
  if (handle.getAttribute("aria-valuemin") !== "0") handle.setAttribute("aria-valuemin", "0")
  if (handle.getAttribute("aria-valuemax") !== String(len)) handle.setAttribute("aria-valuemax", String(len))
  const vtText = `${positionInBarText(local)} в клипе · ${positionInBarText(clip.startBeat + local)} на таймлайне`
  if (handle.getAttribute("aria-valuenow") !== nowText) handle.setAttribute("aria-valuenow", nowText)
  if (handle.getAttribute("aria-valuetext") !== vtText) handle.setAttribute("aria-valuetext", vtText)
}

/** X указателя → локальная доля клипа (snap 0.25, clamp 0..len); учитывает скролл и ширину подписей. */
function beatFromEventGridClientX(clientX, clip) {
  const grid = document.getElementById("st-event-grid")
  if (!grid || !clip) return null
  const rect = grid.getBoundingClientRect()
  if (!rect.width) return null
  const labelW = parseFloat(getComputedStyle(grid).getPropertyValue("--label-w")) || 56
  const len = clip.bars * 4
  const raw = (clientX - rect.left - labelW) / eventGridBeatW()
  const snapped = Math.round(raw / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS
  return clamp(snapped, 0, len)
}

/**
 * Pointerdown по ручке/линейке полотна событий: как seek на общем
 * таймлайне — во время движения обновляем state.playhead и UI, на
 * pointerup вызываем applySeek (игра продолжается, аудит остановлен).
 */
function beginEventSeek(event, clip, source) {
  if (!clip || !state.project) return
  if (event.button !== undefined && event.button !== 0) return
  stopAudition({ silent: true })
  const local = beatFromEventGridClientX(event.clientX, clip)
  if (local === null) return
  event.preventDefault()
  state.evSeekDrag = {
    pointerId: event.pointerId,
    clipId: clip.id,
    startClientX: event.clientX,
    moved: false,
    source: source || "ruler",
  }
  state.seeking = true
  state.followPausedUntil = Date.now() + 3000
  state.playhead = normalizePlayhead(clip.startBeat + local)
  updatePlayheadUI()
  const grid = document.getElementById("st-event-grid")
  try {
    if (grid) grid.setPointerCapture(event.pointerId)
  } catch {
    /* noop */
  }
}

/**
 * Подсветка звучащего: .studio-clip.is-sounding на таймлайне (main playback)
 * и .studio-ev-block.is-sounding на полотне (main playback или clip-аудит).
 * Классы переключаются только при смене активного набора; подпись набора
 * хранится в dataset элемента, поэтому перерисовка сама сбрасывает кэш.
 */
function updateSoundingHighlights() {
  if (typeof document === "undefined") return
  // --- Общий таймлайн: клипы (едва заметно) + звучащие события в SVG-паттернах ---
  const tl = dom.timeline
  if (tl && state.project) {
    let ids = []
    let evPairs = []
    if (state.playing && !(audition.active && audition.kind === "clip")) {
      const ph = Number(state.playhead) || 0
      for (const c of state.project.clips) {
        if (!(ph >= c.startBeat - 1e-9 && ph < c.startBeat + c.bars * 4 - 1e-9)) continue
        ids.push(c.id)
        const local = ph - c.startBeat
        const trackId = c.trackId
        c.events.forEach((ev, index) => {
          const dur = isDrumLikeTrack(trackId) ? 0.25 : Math.max(0.25, Number(ev.dur) || 0.25)
          if (local >= Number(ev.beat) - 1e-9 && local < Number(ev.beat) + dur - 1e-9) evPairs.push(`${c.id}:${index}`)
        })
      }
      ids = ids.sort()
      evPairs = evPairs.sort()
    }
    const key = ids.join(",")
    if (tl.dataset.soundingSet !== key) {
      tl.dataset.soundingSet = key
      const active = new Set(ids)
      for (const node of tl.querySelectorAll(".studio-clip")) {
        const on = active.has(node.dataset.clipId)
        if (node.classList.contains("is-sounding") !== on) node.classList.toggle("is-sounding", on)
      }
    }
    const evKey = evPairs.join("|")
    if (tl.dataset.soundingEvSet !== evKey) {
      tl.dataset.soundingEvSet = evKey
      const onSet = new Set(evPairs)
      for (const fig of tl.querySelectorAll(".studio-clip-pattern svg [data-ev-index]")) {
        const host = fig.closest(".studio-clip")
        const cid = host ? host.dataset.clipId : ""
        const on = onSet.has(`${cid}:${fig.getAttribute("data-ev-index")}`)
        if (fig.classList.contains("is-sounding") !== on) fig.classList.toggle("is-sounding", on)
      }
    }
  }
  // --- Блоки событий выбранного клипа: main или clip-аудит ---
  const grid = document.getElementById("st-event-grid")
  const clip = getSelectedClip()
  if (grid && clip) {
    let local = null
    if (audition.active && audition.playing && audition.kind === "clip" && audition.clipId === clip.id) {
      const len = clip.bars * 4
      local = ((auditionCurrentPosition() % len) + len) % len
    } else if (state.playing) {
      const ph = Number(state.playhead) || 0
      const len = clip.bars * 4
      if (ph >= clip.startBeat - 1e-9 && ph < clip.startBeat + len - 1e-9) local = ph - clip.startBeat
    }
    let key = ""
    const active = new Set()
    if (local !== null) {
      const trackId = clip.trackId
      clip.events.forEach((ev, index) => {
        const dur = isDrumLikeTrack(trackId) ? 0.25 : Math.max(0.25, Number(ev.dur) || 0.25)
        if (local >= Number(ev.beat) - 1e-9 && local < Number(ev.beat) + dur - 1e-9) active.add(String(index))
      })
      key = Array.from(active).sort((a, b) => Number(a) - Number(b)).join(",")
    }
    if (grid.dataset.soundingSet !== key) {
      grid.dataset.soundingSet = key
      for (const node of grid.querySelectorAll(".studio-ev-block")) {
        const on = active.has(node.dataset.index)
        if (node.classList.contains("is-sounding") !== on) node.classList.toggle("is-sounding", on)
      }
    }
  }
}

function updatePlayheadUI() {
  if (!state.project || !state.score) return
  const total = Number(state.score.totalBeats) || state.project.bars * 4
  const beat = clamp(Number(state.playhead) || 0, 0, total)
  state.playhead = beat
  const pos = displayPosition(beat)
  if (dom.posMain) dom.posMain.textContent = pos.main
  if (dom.posSub) dom.posSub.textContent = pos.sub
  if (dom.playhead) {
    const m = getMetrics()
    dom.playhead.style.left = `${(m.labelW + beat * m.beatW).toFixed(2)}px`
    dom.playhead.dataset.beat = trim(beat)
  }
  // aria-valuetext — ровно целочисленная строка displayPosition(...).main
  const valuetext = pos.main
  if (dom.ruler) {
    dom.ruler.setAttribute("aria-valuemin", "0")
    dom.ruler.setAttribute("aria-valuemax", String(total))
    dom.ruler.setAttribute("aria-valuenow", trim(beat))
    dom.ruler.setAttribute("aria-valuetext", valuetext)
  }
  if (dom.seek) {
    dom.seek.max = String(total)
    if (!state.seeking) dom.seek.value = String(beat)
    dom.seek.setAttribute("aria-valuetext", valuetext)
  }
  updateSoundingHighlights()
  updateEventPlayheadUI()
}

function applySeek(rawBeat) {
  stopAudition({ silent: true })
  const beat = normalizePlayhead(rawBeat)
  state.playhead = beat
  updatePlayheadUI()
  if (engine && state.audioAvailable) {
    try {
      engine.seek(beat)
    } catch (error) {
      console.warn("[studio] engine.seek failed", error)
    }
  }
  if (state.playing) {
    state.seekHoldUntil = performance.now() + 150
    ensurePlayheadVisible()
  }
}

function startTick() {
  stopTick()
  const tick = () => {
    if (!state.playing) {
      rafId = 0
      return
    }
    const now = performance.now()
    if (!state.seeking && !state.seekDrag && now >= state.seekHoldUntil) {
      const total = state.score ? state.score.totalBeats : 0
      state.playhead = clamp(readPosition(), 0, total)
      updatePlayheadUI()
      autoFollow()
    }
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
}

function stopTick() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function autoFollow() {
  if (!state.playing || state.seeking || state.seekDrag) return
  if (Date.now() < state.followPausedUntil) return
  const scroller = dom.timelineScroll
  if (!scroller) return
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
  if (maxScroll <= 0) return
  const m = getMetrics()
  const x = m.labelW + state.playhead * m.beatW
  const left = scroller.scrollLeft
  if (x > left + scroller.clientWidth - 40) {
    const target = clamp(x - scroller.clientWidth + 100, 0, maxScroll)
    scroller.scrollLeft = left + (target - left) * 0.22
  } else if (x < left + m.labelW + 18) {
    const target = clamp(x - m.labelW - 26, 0, maxScroll)
    scroller.scrollLeft = left + (target - left) * 0.3
  }
}

function ensurePlayheadVisible() {
  const scroller = dom.timelineScroll
  if (!scroller) return
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
  if (maxScroll <= 0) return
  const m = getMetrics()
  const x = m.labelW + state.playhead * m.beatW
  if (x > scroller.scrollLeft + scroller.clientWidth - 24) {
    scroller.scrollLeft = clamp(x - scroller.clientWidth + 80, 0, maxScroll)
  } else if (x < scroller.scrollLeft + m.labelW + 16) {
    scroller.scrollLeft = clamp(x - m.labelW - 16, 0, maxScroll)
  }
}

function revealClip(clipId) {
  if (!clipId || !dom.timelineScroll) return
  requestAnimationFrame(() => {
    const node = dom.timeline ? dom.timeline.querySelector(`.studio-clip[data-clip-id="${clipId}"]`) : null
    if (!node) return
    const scroller = dom.timelineScroll
    const rect = node.getBoundingClientRect()
    const srect = scroller.getBoundingClientRect()
    const m = getMetrics()
    const viewLeft = srect.left + m.labelW + 8
    const viewRight = srect.right - 14
    if (rect.left < viewLeft) scroller.scrollLeft = Math.max(0, scroller.scrollLeft + (rect.left - viewLeft) - 14)
    else if (rect.right > viewRight) scroller.scrollLeft = scroller.scrollLeft + (rect.right - viewRight) + 14
  })
}

function restoreClipFocus(clipId) {
  if (!clipId) return
  requestAnimationFrame(() => {
    const node = dom.timeline ? dom.timeline.querySelector(`.studio-clip[data-clip-id="${clipId}"]`) : null
    if (node) {
      try {
        node.focus({ preventScroll: true })
      } catch {
        node.focus()
      }
    }
  })
}

async function handlePlayClick() {
  if (!engine || !state.audioAvailable) {
    toast("Web Audio недоступен: слушать трек в этом браузере не получится.", "error")
    return
  }
  // старт основного воспроизведения всегда останавливает аудит
  stopAudition({ silent: true })
  if (state.playPending) return
  if (state.playing) {
    pausePlayback()
    return
  }
  state.playPending = true
  updateTransportUI()
  const token = ++playbackToken
  try {
    await flushSync()
    if (token !== playbackToken) return
    const total = Number(state.score?.totalBeats) || 0
    if (!(state.playhead >= 0 && state.playhead < total)) state.playhead = 0
    if (typeof engine.seek === "function") engine.seek(state.playhead)
    await engine.play(state.score, getMix(state.project))
    if (token !== playbackToken) {
      try {
        engine.stop()
      } catch {
        /* noop */
      }
      return
    }
    state.playing = true
    state.playPending = false
    state.followPausedUntil = 0
    state.seekHoldUntil = performance.now() + 120
    updateTransportUI()
    startTick()
    ensurePlayheadVisible()
  } catch (error) {
    state.playing = false
    state.playPending = false
    updateTransportUI()
    updatePlayheadUI()
    toast(`Не удалось включить звук: ${errMessage(error)}`, "error")
  }
}

function pausePlayback() {
  if (!engine) return
  try {
    engine.pause()
  } catch (error) {
    console.warn("[studio] pause failed", error)
  }
  state.playing = false
  state.playPending = false
  state.seeking = false
  stopTick()
  state.playhead = clamp(readPosition(), 0, state.score ? state.score.totalBeats : 0)
  updateTransportUI()
  updatePlayheadUI()
}

function stopPlayback() {
  playbackToken += 1
  stopAudition({ silent: true })
  state.playing = false
  state.playPending = false
  state.seeking = false
  state.seekDrag = null
  state.pendingClipPointer = null
  state.pendingLane = null
  stopTick()
  if (state.drag) cancelClipDrag()
  if (engine) {
    try {
      engine.stop()
    } catch (error) {
      console.warn("[studio] stop failed", error)
    }
  }
  state.playhead = 0
  updateTransportUI()
  updatePlayheadUI()
}

function handleEnded() {
  state.playing = false
  state.playPending = false
  stopTick()
  state.playhead = 0
  updateTransportUI()
  updatePlayheadUI()
  toast("Трек доиграл до конца. Playhead вернулся в начало — можно послушать ещё раз или скачать файл.", "info")
}

function handleEngineError(error) {
  console.warn("[studio] engine error", error)
  state.playing = false
  state.playPending = false
  stopTick()
  updateTransportUI()
  state.playhead = clamp(readPosition(), 0, state.score ? state.score.totalBeats : 0)
  updatePlayheadUI()
  toast(`Звук остановился: ${errMessage(error)}`, "error")
}

function handleLoopClick() {
  state.loop = !state.loop
  if (engine && state.audioAvailable) {
    try {
      engine.setLoop(state.loop)
    } catch (error) {
      console.warn("[studio] setLoop failed", error)
    }
  }
  updateTransportUI()
  toast(state.loop ? "Цикл включён: трек будет повторяться по кругу." : "Цикл выключен.", "info")
}

/* ------------------------------------------------------------------ */
/* Отрисовка: основа, таймлайн                                         */
/* ------------------------------------------------------------------ */

/** Отметить/добавить текущее значение и перерисовать select «Длина основы». */
function fillBaseBarsOptions(projectBars) {
  const current = Number(projectBars) || 20
  const values = new Set(BASE_BARS_OPTIONS.map((n) => Number(n)).filter((n) => Number.isFinite(n)))
  values.add(current)
  values.add(clamp(Math.trunc(Number(state.baseBars) || current), STUDIO_MIN_BARS, STUDIO_MAX_BARS))
  const list = Array.from(values).sort((a, b) => a - b)
  const sig = list.join(",")
  if (dom.baseBars.dataset.sig !== sig) {
    fillSelect(
      dom.baseBars,
      list.map((n) => [String(n), `${n} ${barsWord(n)}`]),
      String(state.baseBars),
    )
    dom.baseBars.dataset.sig = sig
  }
  if (dom.baseBars.value !== String(state.baseBars)) dom.baseBars.value = String(state.baseBars)
}

/**
 * state.baseBars — целевая длина для «Собрать основу». Синхронизируем её с
 * project.bars при загрузке, сборке, сбросе и изменении bars; ручной выбор
 * длины (без сборки) сохраняется при смене тембра/формы/сида.
 */
function syncBaseBarsControl(projectBars) {
  const bars = clamp(Math.trunc(Number(projectBars) || 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  if (state.baseBarsSyncedFor !== bars || !Number.isFinite(Number(state.baseBars))) {
    state.baseBars = bars
    state.baseBarsSyncedFor = bars
  }
  if (dom.baseBars) {
    fillBaseBarsOptions(bars)
  }
}

/** Текущая арка проекта по клипам: уникальные (startBeat, bars, character) → подписи секций. */
function projectArcText(project) {
  const clips = project && Array.isArray(project.clips) ? project.clips : []
  if (!clips.length) return "пока пусто"
  const seen = new Map()
  clips.forEach((clip, order) => {
    if (!clip) return
    const startBeat = Number(clip.startBeat) || 0
    const bars = Number(clip.bars) || 0
    const character = String(clip.character || "")
    const key = `${startBeat}|${bars}|${character}`
    if (!seen.has(key)) seen.set(key, { startBeat, bars, character, order })
  })
  return Array.from(seen.values())
    .sort((a, b) => a.startBeat - b.startBeat || a.bars - b.bars || a.order - b.order)
    .map((item) => (SECTION_TYPES[item.character] && SECTION_TYPES[item.character].label) || SECTION_LABELS[item.character] || item.character || "секция")
    .join(" → ")
}

/**
 * v2.8: строка под «Формой основы» — hint выбранной формы + текущая арка проекта.
 * При смене формы до сборки показываем hint новой формы и арку текущего проекта;
 * после «Собрать основу»/сброса/загрузки арка уже соответствует новой форме.
 */
function renderBaseFormNote(projectMaybe) {
  if (!dom.baseFormNote) return
  const project = projectMaybe || state.project
  const selectedId = state.baseForm && FORMS[state.baseForm] ? state.baseForm : (project && FORMS[project.form] ? project.form : "classic")
  const form = FORMS[selectedId] || {}
  const hint = form.hint || ""
  const arc = projectArcText(project)
  const text = `${hint ? hint + " " : ""}Сейчас: ${arc}.`
  if (dom.baseFormNote.textContent !== text) dom.baseFormNote.textContent = text
  dom.baseFormNote.dataset.form = selectedId
  dom.baseFormNote.dataset.arc = arc
}

function renderBaseControls() {
  const project = state.project
  if (!project) return
  const styleInfo = getStyleInfo(project.style)
  if (dom.styleSelect) {
    const want = selectedStyleValue()
    const customCount = dom.styleSelect.querySelectorAll("optgroup option").length
    if (customCount !== customTimbreList.length || dom.styleSelect.options.length !== Object.keys(STYLES).length + customTimbreList.length) {
      renderStyleSelectOptions()
    } else if (dom.styleSelect.value !== want) {
      dom.styleSelect.value = want
    }
  }
  if (dom.styleMeta) {
    const keyLabel = KEYS[project.key] ? KEYS[project.key].label : String(project.key || "")
    const scaleLabel = SCALES[project.scale] ? SCALES[project.scale].label : String(project.scale || "")
    const formLabel = FORMS[project.form] ? FORMS[project.form].label : String(project.form || "")
    const metaTail = `${project.bpm} BPM · ${keyLabel} ${String(scaleLabel).toLowerCase()} · форма «${formLabel}»`
    // v2.6: у заготовленных тембров описаний (tagline) в UI нет; для своего — строка «Свой тембр · на основе «…»»
    const custom = project.customTimbre
    if (custom && custom.name) {
      const base = getStyleInfo(custom.baseStyle)
      dom.styleMeta.textContent = `Свой тембр «${custom.name}» · на основе «${base.label}» · ${metaTail}`
    } else {
      dom.styleMeta.textContent = metaTail
    }
  }
  if (dom.bpm) {
    dom.bpm.value = String(project.bpm)
    dom.bpm.setAttribute("aria-valuetext", `${project.bpm} ударов в минуту`)
  }
  if (dom.bpmOut) dom.bpmOut.textContent = `${project.bpm} BPM`
  if (dom.baseSeed) dom.baseSeed.value = String(state.baseSeed)
  if (dom.baseForm) dom.baseForm.value = FORMS[state.baseForm] ? state.baseForm : "classic"
  syncBaseBarsControl(project.bars)
  renderBaseFormNote(project)
  if (dom.barsCount) {
    dom.barsCount.textContent = `${project.bars} ${barsWord(project.bars)}`
    dom.barsCount.dataset.bars = String(project.bars)
    dom.barsCount.setAttribute("aria-label", `Длина таймлайна: ${project.bars} ${barsWord(project.bars)}`)
  }
  if (dom.timeline) dom.timeline.style.setProperty("--bars", String(project.bars))
  const mix = getMix(project)
  const masterPct = Math.round(clamp(Number(mix.master) || 0, 0, 1) * 100)
  if (dom.master && document.activeElement !== dom.master) dom.master.value = String(masterPct)
  if (dom.masterOut) dom.masterOut.textContent = `${masterPct}%`
}

function currentZoomBarW() {
  const index = clamp(Math.round(Number(state.zoomIndex) || 0), 0, ZOOM_STEPS.length - 1)
  return ZOOM_STEPS[index]
}

function applyTimelineZoom() {
  const barW = currentZoomBarW()
  if (dom.timeline) dom.timeline.style.setProperty("--studio-bar-w", `${barW}px`)
  if (dom.zoomCount) dom.zoomCount.textContent = `${barW} px`
  return barW
}

function handleZoom(delta) {
  if (!state.project) return
  const nextIndex = clamp((Number(state.zoomIndex) || 0) + delta, 0, ZOOM_STEPS.length - 1)
  if (nextIndex === state.zoomIndex) {
    toast(delta > 0 ? "Это максимальный масштаб: клипы уже крупнее не станут." : "Это минимальный масштаб: видно максимально много тактов.", "info")
    return
  }
  state.zoomIndex = nextIndex
  state.followPausedUntil = 0
  renderTimeline()
  // После смены масштаба держим в кадре выбранный клип, а если выбора нет — playhead.
  requestAnimationFrame(() => {
    if (state.selection) revealClip(state.selection)
    else ensurePlayheadVisible()
  })
  toast(`Масштаб таймлайна: ${ZOOM_STEPS[nextIndex]} px на такт.`, "info")
}

function buildClipNode(clip, mix, soloing) {
  const track = TRACK_BY_ID.get(clip.trackId)
  const color = track ? track.color : "#65d68a"
  const selected = state.selection === clip.id
  const multiSelected = !selected && getSelectedClipIds().includes(clip.id)
  const muted = Array.isArray(mix.muted) && mix.muted.includes(clip.trackId)
  const solo = Array.isArray(mix.solo) && mix.solo.includes(clip.trackId)
  const dim = muted || (soloing && !solo)
  const title = clipTitle(clip)
  const range = clipBarsRange(clip)
  const className = [
    "studio-clip",
    selected ? "is-selected" : multiSelected ? "is-multi-selected" : "",
    dim ? "is-dim" : "",
    clip.edited ? "is-edited" : "",
  ].filter(Boolean).join(" ")

  const node = el("div", {
    className,
    "data-testid": "studio-clip",
    "data-clip-id": clip.id,
    "data-track": clip.trackId,
    "data-start": String(clip.startBeat),
    "data-bars": String(clip.bars),
    "data-edited": String(!!clip.edited),
    role: "button",
    tabindex: "0",
    "aria-pressed": String(selected || multiSelected),
    "aria-label": `${title}${clip.edited ? " правлено" : ""}, ${range.text}, начало ${positionInBarText(clip.startBeat)}.${clip.edited ? " Изменено вручную." : ""} Enter — выбрать, Ctrl/Cmd+клик — множественный выбор, стрелки — двигать, Delete — удалить.`,
    title: `${title} · ${range.text} · сид ${clip.seed} · ${clip.events.length} ${eventsWord(clip.events.length)}${clip.edited ? " · правлено вручную" : ""}`,
  })
  node.style.setProperty("--clip-color", color)
  node.style.left = `calc(${clip.startBeat} * var(--studio-bar-w) / 4 + 2px)`
  node.style.width = `calc(${clip.bars} * var(--studio-bar-w) - 4px)`

  const top = el("div", { className: "studio-clip-top" })
  top.append(el("span", { className: "studio-clip-title", textContent: title }))
  // Бейдж дублирует состояние «правлено», которое уже есть в aria-label клипа,
  // поэтому для скринридера он декоративен (иначе axe ловит mismatch из-за text-transform).
  // Пробел между названием и бейджем: axe сравнивает склеенный видимый текст
  // («Вступлениеправлено») с accessible name — без пробела это mismatch.
  if (clip.edited) top.append(document.createTextNode(" "), el("span", { className: "studio-clip-badge", textContent: "правлено", "aria-hidden": "true" }))
  const pattern = el("div", { className: "studio-clip-pattern", "aria-hidden": "true" })
  pattern.append(buildPatternSvg(clip.events, clip.bars * 4, clip.trackId))
  node.append(top, pattern)
  return node
}

function renderTimeline() {
  if (!dom.timeline || !state.project) return
  // новая вёрстка клипов: сбрасываем кэш подсветки, следующий кадр расставит классы заново
  dom.timeline.dataset.soundingSet = ""
  dom.timeline.dataset.soundingEvSet = ""
  const project = state.project
  const mix = getMix(project)
  const bars = project.bars
  const totalBeats = bars * 4
  const scroller = dom.timelineScroll
  const prevScroll = scroller ? scroller.scrollLeft : 0
  const active = document.activeElement
  const focusedClipId = active && active.closest ? (active.closest(".studio-clip")?.dataset.clipId || null) : null
  const soloing = Array.isArray(mix.solo) && mix.solo.length > 0

  const frag = document.createDocumentFragment()

  const head = el("div", { className: "studio-timeline-head" })
  head.append(el("div", { className: "studio-corner", textContent: "Дорожки" }))
  const ruler = el("div", {
    className: "studio-ruler",
    id: "st-ruler",
    "data-testid": "ruler",
    role: "slider",
    tabindex: "0",
    "aria-label": "Линейка таймлайна: клик, протяжка или стрелки двигают считывающую головку",
    "aria-valuemin": "0",
    "aria-valuemax": String(totalBeats),
    "aria-valuenow": trim(state.playhead),
    "aria-valuetext": displayPosition(state.playhead).main,
  })
  for (let i = 0; i < bars; i += 1) {
    const mark = el("span", { className: "studio-ruler-bar", "aria-hidden": "true", textContent: String(i + 1) })
    mark.style.setProperty("--i", String(i))
    ruler.append(mark)
  }
  head.append(ruler)
  frag.append(head)

  for (const track of TRACKS) {
    const trackId = track.id
    const muted = Array.isArray(mix.muted) && mix.muted.includes(trackId)
    const solo = Array.isArray(mix.solo) && mix.solo.includes(trackId)
    const dim = muted || (soloing && !solo)
    const volume = clamp(Number(mix.volumes && mix.volumes[trackId] !== undefined ? mix.volumes[trackId] : track.defaultVolume ?? 0.7), 0, 1)
    const volPct = Math.round(volume * 100)

    const row = el("div", { className: `studio-track${dim ? " is-dim" : ""}`, "data-track": trackId })
    const label = el("div", { className: "studio-track-label" })
    const name = el("div", { className: "studio-track-name" })
    const dot = el("span", { className: "studio-track-dot", "aria-hidden": "true" })
    dot.style.setProperty("--track-color", track.color)
    name.append(dot, el("span", { className: "studio-track-name-text", textContent: track.label }))

    const ctl = el("div", { className: "studio-track-ctl" })
    const muteBtn = el("button", {
      type: "button",
      className: "studio-ms",
      "data-testid": "track-mute",
      "data-kind": "mute",
      "data-track": trackId,
      "aria-pressed": String(muted),
      "aria-label": `Заглушить дорожку «${track.label}»`,
      title: muted ? `Включить звук дорожки «${track.label}» (M)` : `Заглушить дорожку «${track.label}» (M)`,
      textContent: "M",
    })
    const soloBtn = el("button", {
      type: "button",
      className: "studio-ms",
      "data-testid": "track-solo",
      "data-kind": "solo",
      "data-track": trackId,
      "aria-pressed": String(solo),
      "aria-label": `Солировать дорожку «${track.label}»`,
      title: solo ? `Снять соло с дорожки «${track.label}» (S)` : `Солировать дорожку «${track.label}» (S)`,
      textContent: "S",
    })
    const vol = el("input", {
      type: "range",
      className: "studio-track-vol",
      "data-testid": "track-volume",
      "data-track": trackId,
      min: "0",
      max: "100",
      step: "1",
      value: String(volPct),
      "aria-label": `Громкость дорожки «${track.label}», проценты`,
    })
    const volOut = el("output", { className: "studio-track-vol-out", "aria-hidden": "true", textContent: `${volPct}%` })
    ctl.append(muteBtn, soloBtn, vol, volOut)
    label.append(name, ctl)

    const lane = el("div", { className: "studio-lane", "data-testid": "lane", "data-track": trackId })
    for (const clip of project.clips) {
      if (clip.trackId === trackId) lane.append(buildClipNode(clip, mix, soloing))
    }
    row.append(label, lane)
    frag.append(row)
  }

  const playhead = el("div", { className: "studio-playhead", id: "st-playhead", "data-testid": "playhead" })
  const grip = el("button", {
    type: "button",
    className: "studio-playhead-grip",
    id: "st-playhead-grip",
    "aria-label": "Считывающая головка: перетаскивай или двигай стрелками влево и вправо",
    title: "Перетащи головку или используй стрелки ← → (Shift — шаг в долю)",
  })
  playhead.append(grip)
  frag.append(playhead)

  dom.timeline.style.setProperty("--bars", String(bars))
  dom.timeline.style.setProperty("--studio-bar-w", `${currentZoomBarW()}px`)
  if (dom.zoomCount) dom.zoomCount.textContent = `${currentZoomBarW()} px`
  dom.timeline.replaceChildren(frag)
  // После смены масштаба/длины пересчитываем метрики заново (ширина линейки уже новая).
  dom.ruler = ruler
  dom.playhead = playhead
  if (scroller) scroller.scrollLeft = prevScroll
  updatePlayheadUI()
  if (focusedClipId) restoreClipFocus(focusedClipId)
}

/* ------------------------------------------------------------------ */
/* Отрисовка: генератор                                                */
/* ------------------------------------------------------------------ */

function syncGenInputs() {
  const g = state.gen
  if (dom.genTrack) dom.genTrack.value = g.trackId
  if (dom.genCharacter) dom.genCharacter.value = g.character
  if (dom.genBars) dom.genBars.value = String(g.bars)
  if (dom.genSeed) dom.genSeed.value = String(g.seed)
  if (dom.genDensity) dom.genDensity.value = String(Math.round(g.density * 100))
  if (dom.genDensityOut) dom.genDensityOut.textContent = `${Math.round(g.density * 100)}%`
  if (dom.genVariation) dom.genVariation.value = String(Math.round(g.variation * 100))
  if (dom.genVariationOut) dom.genVariationOut.textContent = `${Math.round(g.variation * 100)}%`
}

function schedulePreview(delay = 160) {
  if (previewTimer) clearTimeout(previewTimer)
  previewTimer = setTimeout(() => {
    previewTimer = 0
    refreshPreviewNow()
  }, delay)
}

function refreshPreviewNow() {
  if (previewTimer) {
    clearTimeout(previewTimer)
    previewTimer = 0
  }
  if (!state.project) return
  const g = state.gen
  let result = null
  try {
    result = generateClipPreview(state.project, {
      trackId: g.trackId,
      character: g.character,
      bars: g.bars,
      seed: g.seed,
      density: g.density,
      variation: g.variation,
    })
  } catch (error) {
    console.warn("[studio] preview failed", error)
    state.preview = { events: [], info: { algorithm: "—", summary: "Не удалось построить превью." }, error: true }
    renderGenPreview()
    return
  }
  state.preview = result && Array.isArray(result.events)
    ? result
    : { events: [], info: { algorithm: "—", summary: "" } }
  renderGenPreview()
}

function renderGenPreview() {
  if (!dom.genPattern) return
  const pv = state.preview
  if (!pv) {
    dom.genPattern.replaceChildren(el("p", { className: "studio-panel-empty", textContent: "Готовим превью…" }))
    appendGenAuditionHead()
    updateAuditionHeads()
    return
  }
  const events = Array.isArray(pv.events) ? pv.events : []
  const g = state.gen
  dom.genPattern.replaceChildren(buildPatternSvg(events, g.bars * 4, g.trackId))
  appendGenAuditionHead()
  updateAuditionHeads()
  if (dom.genCount) dom.genCount.textContent = `${events.length} ${eventsWord(events.length)}`
  const info = pv.info || {}
  const algorithm = info.algorithm || "—"
  if (dom.genAlgorithm) {
    dom.genAlgorithm.textContent = algorithm
    dom.genAlgorithm.title = info.summary || algorithm
  }
  if (dom.genPreview) {
    dom.genPreview.dataset.events = String(events.length)
    dom.genPreview.dataset.track = g.trackId
    dom.genPreview.dataset.seed = String(g.seed)
    dom.genPreview.dataset.character = g.character
    dom.genPreview.dataset.bars = String(g.bars)
  }
}

function rerollGenSeed(showToast = true) {
  stopGenAudition()
  const previous = state.gen.seed
  let seed = randomSeed()
  let guard = 0
  while (seed === previous && guard < 12) {
    seed = randomSeed()
    guard += 1
  }
  state.gen.seed = seed
  if (dom.genSeed) dom.genSeed.value = String(seed)
  saveUiPrefs()
  refreshPreviewNow()
  if (showToast) toast(`Новый сид: ${seed}. Превью пересчитано — жми «Добавить клип».`, "info")
}

function handleGenAdd() {
  if (previewTimer) {
    clearTimeout(previewTimer)
    previewTimer = 0
  }
  refreshPreviewNow()
  const g = state.gen
  const project = state.project
  const oldIds = new Set(project.clips.map((clip) => clip.id))
  let next
  try {
    next = addGeneratedClip(project, {
      trackId: g.trackId,
      character: g.character,
      bars: g.bars,
      seed: g.seed,
      density: g.density,
      variation: g.variation,
      startBeat: state.playhead,
    })
  } catch (error) {
    toast(`Не удалось добавить клип: ${errMessage(error)}`, "error")
    return
  }
  const added = next.clips.find((clip) => !oldIds.has(clip.id))
  if (!added) {
    toast("Не удалось добавить клип: проверь дорожку, характер и длину в генераторе.", "error")
    return
  }
  const track = TRACK_BY_ID.get(added.trackId)
  const range = clipBarsRange(added)
  state.selection = added.id
  applyProject(next, {
    selection: added.id,
    sync: true,
    save: true,
    reveal: true,
    refreshPreview: false,
    toast: `Клип «${track ? track.label : added.trackId} · ${SECTION_LABELS[added.character] || added.character}» добавлен: ${range.text}, ${added.bars} ${barsWord(added.bars)}, сид ${added.seed}.`,
  })
}

/**
 * «Добавить секцию»: пакет из 9 клипов (по одному на каждую дорожку) на
 * текущую позицию playhead с текущими character/bars/seed/density/variation.
 * Удобно догенерировать основу, поставив головку в конец.
 */
function handleGenAddSection() {
  if (!state.project) return
  const g = state.gen
  const project = state.project
  const oldIds = new Set(project.clips.map((clip) => clip.id))
  const startBeat = Number(state.playhead) || 0
  let next
  try {
    next = addGeneratedSection(project, {
      character: g.character,
      bars: g.bars,
      seed: g.seed,
      density: g.density,
      variation: g.variation,
      startBeat,
    })
  } catch (error) {
    toast(`Не удалось добавить секцию: ${errMessage(error)}`, "error")
    return
  }
  const added = next && Array.isArray(next.clips) ? next.clips.filter((clip) => !oldIds.has(clip.id)) : []
  if (added.length !== TRACK_IDS.length) {
    toast("Не удалось добавить секцию: модель вернула неполный набор дорожек.", "error")
    return
  }
  const first = added.find((clip) => clip.trackId === "drums") || added[0]
  const bars = Number(first.bars) || g.bars
  const from = Number(first.startBeat) || 0
  const firstBar = Math.floor(from / 4) + 1
  const lastBar = Math.max(firstBar, Math.ceil((from + bars * 4 - 1e-6) / 4))
  const extended = Number(next.bars) > Number(project.bars)
  state.selection = first.id
  applyProject(next, {
    selection: first.id,
    sync: true,
    save: true,
    reveal: true,
    focusClip: true,
    refreshPreview: false,
    toast: `Секция «${SECTION_LABELS[first.character] || first.character}» добавлена: ${added.length} клипов, ${bars} ${barsWord(bars)}, такты ${firstBar}–${lastBar}${extended ? `; таймлайн продлён до ${next.bars} ${barsWord(next.bars)}` : ""}.`,
  })
}

/* ------------------------------------------------------------------ */
/* Отрисовка: инспектор и редактор событий                             */
/* ------------------------------------------------------------------ */

function renderInspector() {
  if (!dom.inspectorBody) return
  const clips = getSelectedClipIds()
  if (!clips.length) {
    dom.inspectorBody.replaceChildren(
      el("p", { className: "studio-panel-empty", textContent: "Выбери клип на таймлайне или добавь новый из генератора — здесь появятся его параметры и события." }),
    )
    return
  }
  if (clips.length > 1) {
    dom.inspectorBody.replaceChildren(buildMultiClipCard(clips.map((id) => getClipById(state.project, id)).filter(Boolean)))
    updateAuditionUi()
    return
  }
  const clip = getClipById(state.project, clips[0]) || getSelectedClip()
  if (!clip) return
  dom.inspectorBody.replaceChildren(buildInspector(clip))
  buildSelectedEventPanel()
  updateAuditionUi()
}

function noteOptionEntries(currentMidi) {
  const set = new Set()
  for (let midi = NOTE_MIN; midi <= NOTE_MAX; midi += 1) set.add(midi)
  const current = Number(currentMidi)
  if (Number.isInteger(current) && current >= 0 && current <= 127) set.add(current)
  return Array.from(set).sort((a, b) => a - b).map((midi) => [
    String(midi),
    `${formatNoteName(midi)}${state.noteNotation === "west" ? "" : ` · ${noteName(midi)}`}`,
  ])
}

function makeSelect(testid, ariaLabel, entries, value, extra = {}) {
  const select = el("select", {
    "data-testid": testid,
    "aria-label": ariaLabel,
    ...extra,
  })
  for (const [val, label] of entries) {
    const option = document.createElement("option")
    option.value = val
    option.textContent = label
    if (String(val) === String(value)) option.selected = true
    select.append(option)
  }
  select.value = String(value)
  return select
}

function buildInspector(clip) {
  const track = TRACK_BY_ID.get(clip.trackId)
  const title = clipTitle(clip)
  const range = clipBarsRange(clip)
  const hintStart = positionInBarText(clip.startBeat)
  const len = clip.bars * 4
  const maxStart = Math.max(0, (STUDIO_MAX_BARS - clip.bars) * 4)

  const card = el("div", { className: "studio-inspector-card" })

  // Заголовок
  const head = el("div", { className: "studio-insp-head" })
  const heading = el("div", { className: "studio-insp-heading" })
  heading.append(
    el("p", { className: "studio-insp-kicker", textContent: `Клип ${clipNumber(clip)} · ${range.text} · ${clip.bars} ${barsWord(clip.bars)}` }),
    el("h4", { className: "studio-insp-title", textContent: title }),
  )
  const badge = el("span", { className: "studio-badge-edited", id: "st-edited-badge", hidden: !clip.edited })
  badge.append(svgIcon("daw-i-spark"), document.createTextNode("правлено вручную"))
  head.append(heading, badge)
  card.append(head)

  // Поля «Начало» и «Дорожка»
  const fields = el("div", { className: "studio-insp-fields" })
  const startField = el("label", { className: "daw-field", for: "st-clip-start" })
  startField.append(
    el("span", { className: "daw-field-label" }, ["Начало", el("span", { className: "daw-hint", textContent: "доли от старта" })]),
    el("input", {
      type: "number",
      id: "st-clip-start",
      "data-testid": "clip-start",
      min: "0",
      max: String(maxStart),
      step: String(STUDIO_SNAP_BEATS),
      value: String(clip.startBeat),
      inputmode: "decimal",
      autocomplete: "off",
      "aria-label": "Начало клипа, в долях от старта таймлайна",
    }),
    el("span", { className: "studio-field-hint", id: "st-clip-start-hint", textContent: hintStart }),
  )
  const trackField = el("label", { className: "daw-field", for: "st-clip-track" })
  const trackSelect = makeSelect(
    "clip-track",
    "Дорожка клипа",
    TRACKS.map((item) => [item.id, item.label]),
    clip.trackId,
    { id: "st-clip-track" },
  )
  trackField.append(
    el("span", { className: "daw-field-label" }, ["Дорожка", el("span", { className: "daw-hint", textContent: "смена конвертирует события" })]),
    trackSelect,
  )
  fields.append(startField, trackField)
  card.append(fields)

  // Действия с клипом
  const actions = el("div", { className: "studio-insp-actions" })
  const auditionGroup = el("div", {
    className: "studio-audition-controls",
    role: "group",
    "aria-label": "Прослушивание выбранного клипа",
  })
  const playBtn = el("button", {
    type: "button",
    className: "daw-btn studio-btn-audition",
    "data-testid": "clip-audition",
    "aria-pressed": "false",
    "aria-label": "Слушать — запустить клип с текущей позиции",
    title: "Слушать — прослушать клип изолированно, с текущей позиции",
  })
  playBtn.append(svgIcon("daw-i-play"), el("span", { "data-role": "audition-label", textContent: "Слушать" }))
  const pauseBtn = el("button", {
    type: "button",
    className: "daw-btn studio-btn-audition",
    "data-testid": "clip-audition-pause",
    "aria-label": "Пауза — приостановить прослушивание клипа",
    title: "Пауза — остановить на текущем месте",
  })
  pauseBtn.append(svgIcon("daw-i-pause"), el("span", { textContent: "Пауза" }))
  const stopBtn = el("button", {
    type: "button",
    className: "daw-btn studio-btn-audition",
    "data-testid": "clip-audition-stop",
    "aria-label": "Стоп — остановить и вернуть в начало клипа",
    title: "Стоп — остановить и вернуть в начало клипа",
  })
  stopBtn.append(svgIcon("daw-i-stop"), el("span", { textContent: "Стоп" }))
  auditionGroup.append(playBtn, pauseBtn, stopBtn)
  const dupBtn = el("button", { type: "button", className: "daw-btn", "data-testid": "clip-duplicate", title: "Дублировать клип сразу после оригинала" })
  dupBtn.append(svgIcon("daw-i-copy"), el("span", { textContent: "Дублировать" }))
  const regenBtn = el("button", { type: "button", className: "daw-btn", "data-testid": "clip-regenerate", title: "Новый сид и новые события; ручные правки сбросятся" })
  regenBtn.append(svgIcon("daw-i-refresh"), el("span", { textContent: "Перегенерировать" }))
  const delBtn = el("button", { type: "button", className: "daw-btn studio-btn-del", "data-testid": "clip-delete", title: "Удалить клип с таймлайна" })
  delBtn.append(svgIcon("daw-i-trash"), el("span", { textContent: "Удалить" }))
  const restoreBtn = el("button", {
    type: "button",
    className: "daw-btn studio-btn-restore",
    "data-testid": "clip-restore",
    disabled: !clip.edited,
    title: clip.edited ? "Вернуть последний сгенерированный рисунок событий" : "События ещё не менялись вручную",
  })
  restoreBtn.append(svgIcon("daw-i-reset"), el("span", { textContent: "Сбросить события" }))
  actions.append(auditionGroup, dupBtn, regenBtn, delBtn, restoreBtn)
  card.append(actions)
  /* v2.7: чекбокс удаления перенесён в шапку таймлайна */

  const editedNote = el("p", {
    className: "studio-insp-note",
    id: "st-edited-note",
    hidden: !clip.edited,
    textContent: "События изменены вручную. «Сбросить события» вернёт последний сгенерированный рисунок.",
  })
  card.append(editedNote)

  // Мини-превью выбранного клипа
  const preview = el("div", { className: "studio-insp-preview" })
  const previewPattern = el("div", { className: "studio-insp-preview-pattern", id: "st-insp-pattern", "aria-hidden": "true" })
  previewPattern.append(buildPatternSvg(clip.events, len, clip.trackId))
  appendClipAuditionHead(previewPattern)
  const previewMeta = el("div", { className: "studio-insp-preview-meta", id: "st-insp-meta" })
  fillInspectorMeta(previewMeta, clip)
  preview.append(previewPattern, previewMeta)
  card.append(preview)

  // Список событий
  const eventsHead = el("div", { className: "studio-events-head" })
  eventsHead.append(
    el("h4", { textContent: "События" }),
    el("span", { textContent: "доли от начала клипа · шаг 0.25" }),
  )
  card.append(eventsHead)

  const hint = el("p", {
    className: "studio-ev-hint",
    id: "st-event-hint",
    textContent: "Нажми на пустом месте, чтобы добавить событие. События можно перетаскивать горизонтально и вертикально. Тяни за правый край, чтобы управлять длительностью события. Delete/Backspace/ПКМ - удалить; Ctrl/Cmd+ЛКМ - выбрать несколько.",
  })
  card.append(hint)

  const shell = el("div", { className: "studio-ev-shell" })
  const scroller = el("div", {
    className: "studio-ev-scroller",
    id: "st-event-grid-scroll",
    "data-testid": "event-grid-scroll",
    tabindex: "0",
    role: "region",
    "aria-label": "Полотно событий: прокручивается по горизонтали и вертикали",
  })
  scroller.append(buildEventGrid(clip))
  shell.append(scroller)
  card.append(shell)

  const selectedRoot = el("div", {
    className: "studio-sel-event",
    id: "st-selected-event",
    "data-testid": "selected-event",
  })
  card.append(selectedRoot)

  const foot = el("div", { className: "studio-events-foot" })
  foot.append(el("span", { className: "studio-events-count", id: "st-events-count", textContent: `Событий: ${clip.events.length}` }))
  const addBtn = el("button", { type: "button", className: "daw-btn studio-btn-add-event", "data-testid": "event-add", title: "Добавить событие по умолчанию в позицию считывающей головки (если она внутри клипа) или в начало клипа" })
  addBtn.append(svgIcon("daw-i-plus"), el("span", { textContent: "Добавить событие" }))
  const clearBtn = el("button", {
    type: "button",
    className: "daw-btn studio-btn-clear-event",
    id: "st-event-clear",
    "data-testid": "event-clear",
    title: clip.events.length ? "Удалить все события выбранного клипа, чтобы нарисовать их с нуля" : "Событий пока нет — очищать нечего",
    disabled: clip.events.length === 0,
  })
  clearBtn.append(svgIcon("daw-i-trash"), el("span", { textContent: "Очистить полотно" }))
  foot.append(addBtn, clearBtn)
  card.append(foot)

  return card
}


function fillInspectorMeta(container, clip) {
  const count = clip.events.length
  container.replaceChildren(
    el("strong", { textContent: `${count} ${eventsWord(count)}` }),
    el("span", { textContent: `сид ${clip.seed}` }),
    el("span", { textContent: `плотность ${Math.round(clip.density * 100)}% · вариация ${Math.round(clip.variation * 100)}%` }),
  )
}

function eventSummary(ev, trackId) {
  if (!ev) return ""
  if (isDrumLikeTrack(trackId)) return drumLabel(trackId, ev.drum)
  if (isFxLikeTrack(trackId)) {
    const name = fxLabel(trackId, ev.fx)
    return ev.fx === "chime" && Number.isFinite(Number(ev.midi)) ? `${name} · ${formatNoteName(ev.midi)}` : name
  }
  return `${formatNoteName(ev.midi)} · длительность ${trim(ev.dur)}`
}

/* ------------------------------------------------------------------ */
/* Графический редактор событий: пиано-ролл / шаговая сетка            */
/* ------------------------------------------------------------------ */

const EV_STEP_W = 18          // ширина 16-й доли (0.25 beat), px
const EV_HEAD_H = 30          // высота линейки тактов/долей, px
const EV_MIN_ROWS = 12
const EV_MAX_ROWS = 30
const EV_DEFAULT_VEL = 0.7
const FX_SHORT = { air: "Air", chime: "Chime", riser: "Riser", impact: "Impact", drone: "Drone", reverse: "Реверс", downlift: "Свип" }
const EV_FX_DEFAULT_DUR = { air: 4, drone: 4, chime: 1, riser: 2, impact: 2, reverse: 2, downlift: 2 }

function evRowHeight(trackId) {
  return isDrumLikeTrack(trackId) || isFxLikeTrack(trackId) ? 28 : 18
}

function evBlockHeight(trackId) {
  if (isDrumLikeTrack(trackId)) return 20
  return isFxLikeTrack(trackId) ? 18 : 13
}

function evTrackKind(trackId) {
  if (isDrumLikeTrack(trackId)) return "drum"
  if (isFxLikeTrack(trackId)) return "fx"
  return "note"
}

function eventLongSummary(ev, trackId) {
  const pct = Math.round(clamp(Number(ev.vel) || 0, 0, 1) * 100)
  if (isDrumLikeTrack(trackId)) {
    return `${drumLabel(trackId, ev.drum)} (${ev.drum}) · доля ${trim(ev.beat)} · громкость ${pct}%`
  }
  if (isFxLikeTrack(trackId)) {
    const name = fxShort(trackId, ev.fx)
    const note = ev.fx === "chime" && Number.isFinite(Number(ev.midi)) ? ` · ${formatNoteName(ev.midi)}` : ""
    return `${name}${note} · доля ${trim(ev.beat)} · длительность ${trim(ev.dur)} · громкость ${pct}%`
  }
  return `${formatNoteName(ev.midi)} · доля ${trim(ev.beat)} · длительность ${trim(ev.dur)} · громкость ${pct}%`
}

function eventShortName(ev, trackId) {
  if (!ev) return ""
  if (isDrumLikeTrack(trackId)) return `${drumLabel(trackId, ev.drum)} (${ev.drum})`
  if (isFxLikeTrack(trackId)) {
    const name = fxShort(trackId, ev.fx)
    return ev.fx === "chime" && Number.isFinite(Number(ev.midi)) ? `${name} · ${formatNoteName(ev.midi)}` : name
  }
  return formatNoteName(ev.midi)
}

function getSelectedEvent() {
  const clip = getSelectedClip()
  if (!clip || !state.selectedEvent || state.selectedEvent.clipId !== clip.id) return null
  const index = state.selectedEvent.index
  if (!Number.isInteger(index) || index < 0 || index >= clip.events.length) return null
  return { clip, index, ev: clip.events[index] }
}

function ensureSelectedEvent() {
  if (state.selectedEvent && !getSelectedEvent()) state.selectedEvent = null
  const clip = getSelectedClip()
  if (!clip) {
    state.selectedEventIndexes = []
    return
  }
  const list = Array.isArray(state.selectedEventIndexes) ? state.selectedEventIndexes : []
  const next = [...new Set(list.filter((i) => Number.isInteger(i) && i >= 0 && i < clip.events.length))]
  if (state.selectedEvent && state.selectedEvent.clipId === clip.id && !next.includes(state.selectedEvent.index)) next.push(state.selectedEvent.index)
  state.selectedEventIndexes = next.sort((a, b) => a - b)
}

function clearEventSelection() {
  state.selectedEvent = null
  state.selectedEventIndexes = []
}

/**
 * Строки полотна: для melodic — MIDI-высоты (высокие сверху), для drums —
 * 9 типов удара, для texture — 5 FX. Диапазон нот: min−2..max+2, 12..30 строк;
 * без событий — типовой диапазон дорожки.
 */
function eventRowsModel(clip) {
  const trackId = clip.trackId
  const len = clip.bars * 4
  if (isDrumLikeTrack(trackId)) {
    return {
      kind: "drum",
      len,
      rows: drumKindList(trackId).map((id, index) => ({ index, id, label: drumLabel(trackId, id) })),
    }
  }
  if (isFxLikeTrack(trackId)) {
    const ids = fxKindListFor(trackId, clip)
    return {
      kind: "fx",
      len,
      rows: ids.map((id, index) => ({ index, id, label: fxLabel(trackId, id) })),
    }
  }
  const midis = (clip.events || [])
    .filter((ev) => ev && ev.kind === "note" && Number.isFinite(Number(ev.midi)))
    .map((ev) => Math.round(Number(ev.midi)))
  let lo
  let hi
  if (midis.length) {
    lo = Math.min(...midis) - 2
    hi = Math.max(...midis) + 2
  } else {
    const defaults = { bass: [36, 60], chords: [48, 76], keys: [52, 84], arp: [60, 96], melody: [60, 96] }
    const range = defaults[trackId] || [60, 84]
    lo = range[0]
    hi = range[1]
  }
  if (hi - lo + 1 < EV_MIN_ROWS) {
    const center = Math.round((lo + hi) / 2)
    lo = center - 6
    hi = lo + (EV_MIN_ROWS - 1)
  }
  if (hi - lo + 1 > EV_MAX_ROWS) {
    const center = Math.round((lo + hi) / 2)
    lo = center - 15
    hi = lo + (EV_MAX_ROWS - 1)
  }
  if (lo < 0) {
    hi -= lo
    lo = 0
  }
  if (hi > 127) {
    lo -= hi - 127
    hi = 127
  }
  lo = Math.max(0, lo)
  hi = Math.min(127, hi)
  const rows = []
  for (let midi = hi; midi >= lo; midi -= 1) {
    rows.push({ index: rows.length, midi, label: formatNoteName(midi) })
  }
  return { kind: "note", len, lo, hi, rows }
}

function eventRowIndexFor(model, ev, trackId) {
  if (!ev) return -1
  if (model.kind === "drum") {
    const i = model.rows.findIndex((row) => row.id === ev.drum)
    return i >= 0 ? i : 0
  }
  if (model.kind === "fx") {
    const i = model.rows.findIndex((row) => row.id === ev.fx)
    return i >= 0 ? i : 0
  }
  return model.rows.findIndex((row) => row.midi === Number(ev.midi))
}

function eventBlockAria(ev, trackId) {
  if (isDrumLikeTrack(trackId)) {
    return `${drumLabel(trackId, ev.drum)} (${ev.drum}), доля ${trim(ev.beat)}; Enter — выбрать, стрелки — двигать, Delete — удалить`
  }
  if (isFxLikeTrack(trackId)) {
    const note = ev.fx === "chime" && Number.isFinite(Number(ev.midi)) ? `, ${formatNoteName(ev.midi)}` : ""
    return `${fxLabel(trackId, ev.fx)} (${ev.fx})${note}, доля ${trim(ev.beat)}, длительность ${trim(ev.dur)}; Enter — выбрать, стрелки — двигать, Shift+стрелки — длительность, Delete — удалить`
  }
  return `${formatNoteName(ev.midi)}, доля ${trim(ev.beat)}, длительность ${trim(ev.dur)}; Enter — выбрать, стрелки — двигать, Shift+стрелки — длительность, Delete — удалить`
}

function buildEventBlock(clip, ev, index, model, trackId) {
  const track = TRACK_BY_ID.get(trackId) || { color: "#65d68a" }
  const rowH = evRowHeight(trackId)
  const blockH = evBlockHeight(trackId)
  const beatW = EV_STEP_W * 4
  const rowIndex = Math.max(0, eventRowIndexFor(model, ev, trackId))
  const selected = !!(state.selectedEvent && state.selectedEvent.clipId === clip.id && state.selectedEvent.index === index)
  const selectedAll = selected || getSelectedEventIndexes().includes(index)
  const multiSelected = selectedAll && !selected
  const kind = evTrackKind(trackId)
  const left = ev.beat * beatW + 1
  const width = isDrumLikeTrack(trackId) ? EV_STEP_W - 2 : Math.max(EV_STEP_W - 2, Number(ev.dur) * beatW - 2)
  const top = (rowH - blockH) / 2
  const labelText = isDrumLikeTrack(trackId) ? "" : isFxLikeTrack(trackId) ? fxLabel(trackId, ev.fx) : formatNoteName(ev.midi)
  const showLabel = !isDrumLikeTrack(trackId) && width >= 28
  const block = el("div", {
    className: `studio-ev-block${selected ? " is-selected" : multiSelected ? " is-multi-selected" : ""}`,
    "data-testid": "event-block",
    "data-index": String(index),
    "data-kind": kind,
    "data-row": String(rowIndex),
    "data-beat": trim(ev.beat),
    "data-dur": ev.dur !== undefined ? trim(ev.dur) : "",
    role: "button",
    tabindex: "0",
    "aria-pressed": String(selectedAll),
    "aria-label": eventBlockAria(ev, trackId),
    title: eventLongSummary(ev, trackId),
    style: { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${blockH}px` },
  })
  block.style.setProperty("--ev-color", track.color)
  if (showLabel) block.append(el("span", { className: "studio-ev-block-label", textContent: labelText, "aria-hidden": "true" }))
  return block
}

function buildEventGrid(clip) {
  const trackId = clip.trackId
  const model = eventRowsModel(clip)
  const len = model.len
  const cols = len * 4
  const beatW = EV_STEP_W * 4
  const rowH = evRowHeight(trackId)
  const track = TRACK_BY_ID.get(trackId)

  const grid = el("div", {
    className: "studio-ev-grid",
    id: "st-event-grid",
    "data-testid": "event-grid",
    "data-track": trackId,
    "data-rows": String(model.rows.length),
    role: "application",
    tabindex: "0",
    "aria-label": `Полотно событий клипа: ${model.rows.length} строк, ${clip.bars} ${barsWord(clip.bars)}. Клик по пустому месту добавляет событие; блоки можно перетаскивать, тянуть за правый край для длительности; Delete удаляет выбранное.`,
  })
  grid.style.setProperty("--cols", String(cols))
  grid.style.setProperty("--step-w", `${EV_STEP_W}px`)
  if (track) grid.style.setProperty("--ev-color", track.color)

  const head = el("div", { className: "studio-ev-head" })
  head.append(el("div", {
    className: "studio-ev-corner",
    textContent: isDrumLikeTrack(trackId) ? "Удар" : trackId === "fx" ? "Переход" : trackId === "texture" ? "Эффект" : "Нота",
  }))
  const ruler = el("div", { className: "studio-ev-ruler", "aria-hidden": "true" })
  for (let bar = 0; bar < clip.bars; bar += 1) {
    const barLabel = el("span", { className: "studio-ev-bar-label", textContent: String(bar + 1) })
    barLabel.style.left = `${bar * 16 * EV_STEP_W + 4}px`
    ruler.append(barLabel)
    for (let beat = 1; beat < 4; beat += 1) {
      const beatLabel = el("span", { className: "studio-ev-beat-label", textContent: String(beat + 1) })
      beatLabel.style.left = `${(bar * 4 + beat) * beatW + 3}px`
      ruler.append(beatLabel)
    }
  }
  head.append(ruler)
  grid.append(head)

  model.rows.forEach((rowInfo, rowIndex) => {
    const row = el("div", { className: `studio-ev-row${rowIndex % 2 ? " is-alt" : ""}`, "data-row": String(rowIndex) })
    row.style.height = `${rowH}px`
    const label = el("div", { className: "studio-ev-lane-label", title: rowInfo.label, textContent: rowInfo.label })
    const lane = el("div", {
      className: "studio-ev-lane",
      "data-testid": "event-lane",
      "data-row": String(rowIndex),
      "data-key": String(rowInfo.midi !== undefined ? rowInfo.midi : rowInfo.id),
    })
    lane.style.height = `${rowH}px`
    clip.events.forEach((ev, index) => {
      if (eventRowIndexFor(model, ev, trackId) !== rowIndex) return
      lane.append(buildEventBlock(clip, ev, index, model, trackId))
    })
    row.append(label, lane)
    grid.append(row)
  })

  // Ручка изменения длительности — отдельный элемент сетки (не внутри
  // role=button), только у выбранного note/fx-события; у ударных её нет.
  const sel = getSelectedEvent()
  if (sel && sel.clip.id === clip.id && !isDrumLikeTrack(trackId)) {
    const ev = sel.ev
    const rowIndex = Math.max(0, eventRowIndexFor(model, ev, trackId))
    const left = ev.beat * beatW + 1
    const width = Math.max(EV_STEP_W - 2, ev.dur * beatW - 2)
    const handle = el("button", {
      type: "button",
      className: "studio-ev-resize",
      "data-testid": "event-resize-handle",
      "data-index": String(sel.index),
      tabindex: "-1",
      "aria-label": "Изменить длительность выбранного события: потяни вправо или влево",
      title: "Потяни, чтобы изменить длительность",
    })
    handle.style.left = `calc(var(--label-w) + ${left + width - 8}px)`
    handle.style.top = `${EV_HEAD_H + rowIndex * rowH + rowH / 2 - 14}px`
    grid.append(handle)
  }

  // v2.5: считывающая головка полотна событий — линия поверх строк и ручка в линейке.
  const evHeadLine = el("div", {
    className: "studio-ev-playhead",
    id: "st-event-playhead",
    "data-testid": "event-playhead",
    "aria-hidden": "true",
    hidden: true,
  })
  const evHeadHandle = el("button", {
    type: "button",
    className: "studio-ev-playhead-handle",
    id: "st-event-playhead-handle",
    "data-testid": "event-playhead-handle",
    role: "slider",
    "aria-label": "Считывающая головка полотна событий: перемотка внутри выбранного клипа",
    "aria-valuemin": "0",
    "aria-valuemax": String(len),
    "aria-valuenow": "0",
    "aria-valuetext": "",
    title: "Потяни или кликни по линейке полотна, чтобы перемотать внутри клипа; ←/→ ±0.25 доли, Home/End — начало/конец",
    hidden: true,
  })
  evHeadHandle.append(el("span", { className: "studio-ev-playhead-knob", "aria-hidden": "true" }))
  grid.append(evHeadLine, evHeadHandle)
  return grid
}

function scrollEventBlockIntoView(index) {
  const scroller = document.getElementById("st-event-grid-scroll")
  const grid = document.getElementById("st-event-grid")
  if (!scroller || !grid) return
  const block = grid.querySelector(`.studio-ev-block[data-index="${index}"]`)
  if (!block) return
  const labelW = parseFloat(getComputedStyle(grid).getPropertyValue("--label-w")) || 70
  const br = block.getBoundingClientRect()
  const sr = scroller.getBoundingClientRect()
  if (br.left < sr.left + labelW + 8) scroller.scrollLeft = Math.max(0, scroller.scrollLeft + br.left - (sr.left + labelW + 8))
  else if (br.right > sr.right - 14) scroller.scrollLeft += br.right - (sr.right - 14)
  if (br.top < sr.top + EV_HEAD_H + 4) scroller.scrollTop = Math.max(0, scroller.scrollTop + br.top - (sr.top + EV_HEAD_H + 4))
  else if (br.bottom > sr.bottom - 6) scroller.scrollTop += br.bottom - (sr.bottom - 6)
}

function renderEventGrid(options = {}) {
  const clip = getSelectedClip()
  const scroller = document.getElementById("st-event-grid-scroll")
  if (!clip || !scroller) return
  ensureSelectedEvent()
  const prevLeft = scroller.scrollLeft
  const prevTop = scroller.scrollTop
  const grid = buildEventGrid(clip)
  const old = document.getElementById("st-event-grid")
  if (old && old.parentNode === scroller) scroller.replaceChild(grid, old)
  else scroller.replaceChildren(grid)
  scroller.scrollLeft = prevLeft
  scroller.scrollTop = prevTop
  // новая сетка: сбрасываем кэш подсветки и сразу пересчитываем головку/звучащее
  grid.dataset.soundingSet = ""
  updateSoundingHighlights()
  updateEventPlayheadUI()

  if (Number.isInteger(options.highlightIndex)) {
    const block = grid.querySelector(`.studio-ev-block[data-index="${options.highlightIndex}"]`)
    if (block) block.dataset.new = "true"
  }
  const focusIndex = Number.isInteger(options.focusIndex) ? options.focusIndex : null
  const scrollIndex = Number.isInteger(options.scrollToIndex) ? options.scrollToIndex : (focusIndex !== null ? focusIndex : null)
  if (scrollIndex !== null) {
    requestAnimationFrame(() => {
      scrollEventBlockIntoView(scrollIndex)
      if (focusIndex !== null) {
        const block = document.querySelector(`.studio-ev-block[data-index="${focusIndex}"]`)
        if (block) {
          try {
            block.focus({ preventScroll: true })
          } catch {
            block.focus()
          }
        }
      }
    })
  }
}

/* --- Панель выбранного события ------------------------------------ */

function updateSelectedSummary(ev) {
  const clip = getSelectedClip()
  if (!clip) return
  const panel = document.getElementById("st-selected-event")
  if (!panel) return
  const sum = panel.querySelector(".studio-sel-summary")
  if (sum) sum.textContent = eventLongSummary(ev, clip.trackId)
  const durOut = panel.querySelector('[data-role="dur-out"]')
  if (durOut && ev.dur !== undefined) durOut.textContent = trim(ev.dur)
}

function buildSelectedEventPanel() {
  const root = document.getElementById("st-selected-event")
  if (!root) return
  const sel = getSelectedEvent()
  const selectedIdxs = getSelectedEventIndexes()
  if (selectedIdxs.length > 1) {
    root.replaceChildren(buildEventMultiPanel(selectedIdxs))
    return
  }
  if (!sel) {
    root.replaceChildren(el("p", {
      className: "studio-sel-empty",
      textContent: "Выбери событие на полотне или кликни по пустому месту, чтобы создать.",
    }))
    return
  }
  const { clip, index, ev } = sel
  const trackId = clip.trackId
  const card = el("div", { className: "studio-sel-card" })

  const head = el("div", { className: "studio-sel-head" })
  head.append(
    el("span", { className: "studio-sel-pill", textContent: `Событие #${index + 1}` }),
    el("p", { className: "studio-sel-summary", textContent: eventLongSummary(ev, trackId) }),
  )
  card.append(head)

  const fields = el("div", { className: "studio-sel-fields" })
  if (isDrumLikeTrack(trackId)) {
    const isPerc = trackId === "perc"
    const field = el("label", { className: "studio-ev-field" })
    field.append(
      el("span", { className: "studio-ev-label", textContent: isPerc ? "Инструмент" : "Тип удара" }),
      makeSelect("event-drum", isPerc ? "Инструмент перкуссии выбранного события" : "Тип удара выбранного события", drumKindList(trackId).map((id) => [id, drumLabel(trackId, id)]), ev.drum),
    )
    fields.append(field)
  } else if (isFxLikeTrack(trackId)) {
    const isFx = trackId === "fx"
    const fxField = el("label", { className: "studio-ev-field" })
    fxField.append(
      el("span", { className: "studio-ev-label", textContent: isFx ? "Переход" : "Эффект" }),
      makeSelect("event-fx", isFx ? "Тип перехода выбранного события" : "Тип FX выбранного события", fxKindListFor(trackId, clip, ev.fx).map((id) => [id, fxLabel(trackId, id)]), ev.fx),
    )
    fields.append(fxField)
    if (ev.fx === "chime") {
      const noteField = el("label", { className: "studio-ev-field" })
      noteField.append(
        el("span", { className: "studio-ev-label", textContent: "Нота колокольчика" }),
        makeSelect("event-note", "Нота колокольчика выбранного события", noteOptionEntries(ev.midi), ev.midi),
      )
      fields.append(noteField)
    }
  } else {
    const noteField = el("label", { className: "studio-ev-field" })
    noteField.append(
      el("span", { className: "studio-ev-label", textContent: "Нота" }),
      makeSelect("event-note", "Нота выбранного события", noteOptionEntries(ev.midi), ev.midi),
    )
    fields.append(noteField)
  }

  const velPct = Math.round(clamp(Number(ev.vel) || 0, 0, 1) * 100)
  const velField = el("label", { className: "studio-ev-field studio-sel-vel" })
  const velTop = el("span", { className: "studio-ev-label" })
  velTop.append(document.createTextNode("Громкость"), el("output", { "data-role": "vel-out", textContent: `${velPct}%` }))
  velField.append(velTop, el("input", {
    type: "range",
    "data-testid": "event-velocity",
    "data-role": "event-velocity",
    min: "0",
    max: "100",
    step: "1",
    value: String(velPct),
    "aria-label": "Громкость выбранного события, проценты",
  }))
  fields.append(velField)

  if (!isDrumLikeTrack(trackId)) {
    const durField = el("div", { className: "studio-ev-field studio-sel-dur" })
    const durTop = el("span", { className: "studio-ev-label" })
    durTop.append(document.createTextNode("Длительность"), el("output", { "data-role": "dur-out", textContent: trim(ev.dur) }))
    const ctl = el("div", { className: "studio-dur-ctl" })
    ctl.append(
      el("button", { type: "button", className: "studio-dur-btn", "data-testid": "event-duration-minus", "aria-label": "Уменьшить длительность на 0.25 доли", title: "−0.25 доли", textContent: "−0.25" }),
      el("button", { type: "button", className: "studio-dur-btn", "data-testid": "event-duration-plus", "aria-label": "Увеличить длительность на 0.25 доли", title: "+0.25 доли", textContent: "+0.25" }),
    )
    durField.append(durTop, ctl)
    fields.append(durField)
  }
  // Удалить — в той же сетке полей: панель выбранного компактнее на ~40px.
  const del = el("button", { type: "button", className: "daw-btn studio-btn-del studio-sel-del", "data-testid": "event-delete" })
  del.append(svgIcon("daw-i-trash"), el("span", { textContent: "Удалить событие" }))
  fields.append(del)
  card.append(fields)
  root.replaceChildren(card)
}

function renderSelectedEvent() {
  buildSelectedEventPanel()
}

/** Счётчик и disabled кнопки «Очистить полотно» в футере «События». */
function updateEventsFootState(clipMaybe) {
  const clip = clipMaybe || getSelectedClip()
  const count = document.getElementById("st-events-count")
  if (count && clip) count.textContent = `Событий: ${clip.events.length}`
  const clear = document.getElementById("st-event-clear")
  if (clear) {
    const none = !clip || !clip.events.length
    clear.disabled = none
    clear.title = none ? "Событий пока нет — очищать нечего" : "Удалить все события выбранного клипа, чтобы нарисовать их с нуля"
  }
}

function refreshInspectorMeta() {
  const clip = getSelectedClip()
  if (!clip) return
  const badge = document.getElementById("st-edited-badge")
  if (badge) badge.hidden = !clip.edited
  const note = document.getElementById("st-edited-note")
  if (note) note.hidden = !clip.edited
  const restore = dom.inspectorBody ? dom.inspectorBody.querySelector('[data-testid="clip-restore"]') : null
  if (restore) {
    restore.disabled = !clip.edited
    restore.title = clip.edited ? "Вернуть последний сгенерированный рисунок событий" : "События ещё не менялись вручную"
  }
  updateEventsFootState(clip)
  const pattern = document.getElementById("st-insp-pattern")
  if (pattern) {
    pattern.replaceChildren(buildPatternSvg(clip.events, clip.bars * 4, clip.trackId))
    appendClipAuditionHead(pattern)
    updateAuditionHeads()
  }
  const meta = document.getElementById("st-insp-meta")
  if (meta) fillInspectorMeta(meta, clip)
}

/* ------------------------------------------------------------------ */
/* Применение проекта                                                  */
/* ------------------------------------------------------------------ */

function applyProject(next, options = {}) {
  if (!next || typeof next !== "object") return
  // любое изменение проекта (стиль, темп, клипы, regenerate/restore/base/clear/reset) — стоп аудиту
  stopAudition({ silent: true })
  const prev = state.project
  state.project = next
  state.score = compileStudioScore(next)

  const prevSelection = state.selection
  if (Object.prototype.hasOwnProperty.call(options, "selection")) {
    state.selection = options.selection || null
  } else if (state.selection && !getClipById(next, state.selection)) {
    state.selection = pickDefaultSelection(next)
  }
  // v2.6: синхронизация множественного выбора клипов
  if (options.preserveClipSelection) {
    const keep = getSelectedClipIds().filter((id) => getClipById(next, id))
    if (state.selection && getClipById(next, state.selection) && !keep.includes(state.selection)) keep.push(state.selection)
    state.selectedClipIds = keep
    if (!state.selection || !getClipById(next, state.selection)) state.selection = keep.length ? keep[keep.length - 1] : null
  } else {
    state.selectedClipIds = state.selection && getClipById(next, state.selection) ? [state.selection] : []
  }
  // Выбор события сбрасывается при смене клипа, restore/regenerate и т.п.
  if (options.resetEvent || prevSelection !== state.selection || (state.selectedEvent && state.selectedEvent.clipId !== state.selection)) {
    state.selectedEvent = null
    state.selectedEventIndexes = []
  } else {
    ensureSelectedEvent()
  }

  const total = Number(state.score.totalBeats) || next.bars * 4
  if (options.playhead !== undefined) state.playhead = clamp(Number(options.playhead) || 0, 0, total)
  else if (!Number.isFinite(state.playhead) || state.playhead > total) state.playhead = total

  if (options.resetBase) {
    state.baseSeed = Number.isFinite(Number(next.seed)) ? clamp(Math.round(Number(next.seed)), 0, 999999) : state.baseSeed
    state.baseForm = FORMS[next.form] ? next.form : state.baseForm
    const resetBars = clamp(Math.trunc(Number(next.bars) || 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
    state.baseBars = resetBars
    state.baseBarsSyncedFor = resetBars
    saveUiPrefs()
  }

  renderAll()

  if (options.sync !== false) enqueueSync()
  if (options.save !== false) scheduleSave()
  if (options.refreshPreview && prev && (prev.style !== next.style || prev.key !== next.key || prev.scale !== next.scale)) refreshPreviewNow()
  else if (options.refreshPreview) refreshPreviewNow()

  if (options.toast) toast(options.toast, options.toastKind || "success")
  if (options.focusClip && state.selection) restoreClipFocus(state.selection)
  if (options.reveal && state.selection) revealClip(state.selection)
  if (options.focusTestId) {
    const testId = options.focusTestId
    requestAnimationFrame(() => {
      const node = dom.inspectorBody ? dom.inspectorBody.querySelector(`[data-testid="${testId}"]`) : null
      if (node) {
        try {
          node.focus({ preventScroll: true })
        } catch {
          node.focus()
        }
      }
    })
  }
  if (options.focusSelector) {
    const selector = options.focusSelector
    requestAnimationFrame(() => {
      const node = document.querySelector(selector)
      if (node && typeof node.focus === "function") {
        try {
          node.focus({ preventScroll: true })
        } catch {
          node.focus()
        }
      }
    })
  }
}

function renderAll() {
  renderBaseControls()
  renderTimeline()
  renderInspector()
  updateTransportUI()
  updatePlayheadUI()
  updateAuditionUi()
}

/* ------------------------------------------------------------------ */
/* Действия: тембр, темп, основа, длина                                */
/* ------------------------------------------------------------------ */

function handleStyleClick(styleId) {
  if (!state.project) return
  const value = String(styleId || "")
  // Свой тембр из списка: custom:<id>
  if (value.startsWith("custom:")) {
    const id = value.slice("custom:".length)
    const preset = customTimbreList.find((t) => t.id === id)
    if (!preset) {
      toast("Свой тембр не найден — возможно, он удалён.", "info")
      renderBaseControls()
      return
    }
    applyCustomTimbrePreset(preset)
    return
  }
  const sameBuiltin = state.project.style === value && !state.project.customTimbre
  if (!STYLES[value] || sameBuiltin) {
    // некорректное/текущее значение — возвращаем select к фактическому тембру
    if (dom.styleSelect) dom.styleSelect.value = selectedStyleValue()
    return
  }
  let next
  try {
    next = setStyle(state.project, value)
  } catch (error) {
    toast(`Не удалось сменить тембр: ${errMessage(error)}`, "error")
    renderBaseControls()
    return
  }
  const style = getStyleInfo(value)
  applyProject(next, {
    sync: true,
    save: true,
    refreshPreview: true,
    toast: `Тембр: «${style.label}». Звучание изменилось, клипы остались на месте.`,
  })
}

function handleBpmInput(raw) {
  if (!state.project) return
  stopAudition({ silent: true })
  const parsed = Number(raw)
  const value = clamp(Math.round(Number.isFinite(parsed) ? parsed : state.project.bpm), 72, 150)
  if (dom.bpmOut) dom.bpmOut.textContent = `${value} BPM`
  if (dom.bpm) dom.bpm.setAttribute("aria-valuetext", `${value} ударов в минуту`)
  if (value === state.project.bpm) return
  let next
  try {
    next = setBpm(state.project, value)
  } catch (error) {
    console.warn("[studio] setBpm failed", error)
    return
  }
  state.project = next
  state.score = compileStudioScore(next)
  scheduleSave()
  if (!state.playing) requestSync(180)
}

function handleBpmChange() {
  if (!state.project) return
  stopAudition({ silent: true })
  const parsed = Number(dom.bpm ? dom.bpm.value : state.project.bpm)
  const value = clamp(Math.round(Number.isFinite(parsed) ? parsed : state.project.bpm), 72, 150)
  try {
    state.project = setBpm(state.project, value)
    state.score = compileStudioScore(state.project)
  } catch (error) {
    console.warn("[studio] setBpm failed", error)
  }
  if (dom.bpm) dom.bpm.value = String(state.project.bpm)
  if (dom.bpmOut) dom.bpmOut.textContent = `${state.project.bpm} BPM`
  if (state.playing) {
    if (syncTimer) {
      clearTimeout(syncTimer)
      syncTimer = 0
    }
    enqueueSync()
  } else {
    flushSync()
  }
  flushSave()
  toast(`Темп: ${state.project.bpm} BPM. Звук пересчитан с текущей позиции.`, "info")
}

function handleBaseSeedInput() {
  if (!dom.baseSeed) return
  const raw = String(dom.baseSeed.value).trim()
  // Пустое поле — это «ещё печатаю», а не ноль: не трогаем сохранённый сид.
  if (raw === "") return
  const n = Number(raw)
  if (!Number.isFinite(n)) return
  state.baseSeed = clamp(Math.trunc(n), 0, 999999)
  saveUiPrefs()
}

function handleBaseSeedChange() {
  if (!dom.baseSeed) return
  const raw = String(dom.baseSeed.value).trim()
  const n = Number(raw)
  if (raw === "" || !Number.isFinite(n)) {
    // Пустое/нечисловое значение по blur не превращаем в 0 — возвращаем
    // фактический сид текущего проекта (как gen-seed возвращает свой сид).
    state.baseSeed = clamp(Math.trunc(Number(state.project?.seed) || 0), 0, 999999)
  } else {
    state.baseSeed = clamp(Math.trunc(n), 0, 999999)
  }
  dom.baseSeed.value = String(state.baseSeed)
  saveUiPrefs()
}

/** Кубик сида основы: случайное 0..999999, только поле и state, без пересборки. */
function handleBaseSeedDice() {
  if (!dom.baseSeed) return
  const previous = Number(state.baseSeed)
  let value = Math.floor(Math.random() * 1000000)
  let guard = 0
  while (value === previous && guard < 12) {
    value = Math.floor(Math.random() * 1000000)
    guard += 1
  }
  state.baseSeed = value
  dom.baseSeed.value = String(value)
  dom.baseSeed.setAttribute("aria-valuetext", String(value))
  saveUiPrefs()
  scheduleSave()
  toast(`Сид основы: ${value}. Основа не пересобрана — нажми «Собрать основу», чтобы применить.`, "info")
}

function handleBaseBarsChange(raw) {
  const n = clamp(Math.trunc(Number(raw)), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  if (!Number.isFinite(n)) return
  state.baseBars = n
  if (dom.baseBars) dom.baseBars.value = String(n)
  saveUiPrefs()
}

function handleBaseFormChange() {
  const value = dom.baseForm ? dom.baseForm.value : state.baseForm
  if (FORMS[value]) state.baseForm = value
  // hint новой формы + текущая арка проекта (обновится после «Собрать основу»)
  renderBaseFormNote()
  saveUiPrefs()
}

function handleBuildBase() {
  if (!state.project) return
  let seed = Number(state.baseSeed)
  if (!Number.isFinite(seed)) seed = Number(state.project.seed) || 4821
  seed = clamp(Math.trunc(seed), 0, 999999)
  const form = FORMS[state.baseForm] ? state.baseForm : (FORMS[state.project.form] ? state.project.form : "classic")
  const targetBars = clamp(Math.trunc(Number(state.baseBars) || Number(state.project.bars) || 20), STUDIO_MIN_BARS, STUDIO_MAX_BARS)
  const count = state.project.clips.length
  const styleLabel = timbreDisplayName(state.project)
  const ok = window.confirm(
    `Собрать новую основу? Текущие клипы (${count}) будут заменены новой аранжировкой по сиду ${seed}, форме «${FORMS[form].label}» и длине ${targetBars} ${barsWord(targetBars)} в тембре «${styleLabel}». Микшер и общая громкость сохранятся.`,
  )
  if (!ok) {
    renderBaseControls()
    return
  }
  stopPlayback()
  let next
  try {
    next = buildBaseProject(state.project, { seed, form, bars: targetBars })
  } catch (error) {
    toast(`Не удалось собрать основу: ${errMessage(error)}`, "error")
    return
  }
  if (!next || !Array.isArray(next.clips) || !next.clips.length) {
    toast("Не удалось собрать основу: модель вернула пустую аранжировку.", "error")
    return
  }
  state.baseSeed = Number.isFinite(Number(next.seed)) ? clamp(Math.round(Number(next.seed)), 0, 999999) : seed
  state.baseForm = FORMS[next.form] ? next.form : form
  state.baseBars = Number.isFinite(Number(next.bars)) ? Number(next.bars) : targetBars
  state.baseBarsSyncedFor = state.baseBars
  state.selection = pickDefaultSelection(next)
  applyProject(next, {
    selection: state.selection,
    playhead: 0,
    resetBase: true,
    resetEvent: true,
    sync: true,
    save: true,
    refreshPreview: true,
    toast: `Основа собрана: «${timbreDisplayName(next)}», ${next.bars} ${barsWord(next.bars)} (сид ${next.seed}, форма «${FORMS[next.form]?.label || next.form}»), ${next.clips.length} ${clipsWord(next.clips.length)}. Микшер и мастер сохранены.`,
    focusSelector: "#st-timeline-scroll",
  })
}

function handleClearClips() {
  if (!state.project) return
  const ok = window.confirm(
    "Убрать все клипы с таймлайна? Дорожки, темп, тембр, микшер и общая громкость сохранятся; клипы можно будет добавить заново из генератора. Это действие нельзя отменить.",
  )
  if (!ok) return
  stopPlayback()
  let next
  try {
    next = clearStudioClips(state.project)
  } catch (error) {
    toast(`Не удалось очистить клипы: ${errMessage(error)}`, "error")
    return
  }
  state.selection = null
  applyProject(next, {
    selection: null,
    playhead: 0,
    sync: true,
    save: true,
    refreshPreview: false,
    toast: "Клипы убраны. Таймлайн, тембр, темп, микшер и мастер на месте — добавь новые клипы из генератора.",
    focusSelector: "#st-gen-add",
  })
}

function handleReset() {
  if (!state.project) return
  const currentStyle = { label: timbreDisplayName(state.project) }
  const ok = window.confirm(
    `Сбросить студию? Клипы и настройки вернутся к основе «${currentStyle.label}» с формой «Классика» (сид 4821); выбранный тембр и микшер сохранятся. Это действие нельзя отменить.`,
  )
  if (!ok) return
  stopPlayback()
  let next
  try {
    next = resetStudioProject(state.project)
  } catch (error) {
    toast(`Не удалось сбросить студию: ${errMessage(error)}`, "error")
    return
  }
  state.baseSeed = Number.isFinite(Number(next.seed)) ? clamp(Math.round(Number(next.seed)), 0, 999999) : 4821
  state.baseForm = FORMS[next.form] ? next.form : "classic"
  state.selection = pickDefaultSelection(next)
  const resetStyle = { label: timbreDisplayName(next) }
  applyProject(next, {
    selection: state.selection,
    playhead: 0,
    resetBase: true,
    resetEvent: true,
    sync: true,
    save: true,
    refreshPreview: true,
    toast: `Студия сброшена: основа «${resetStyle.label}», ${next.clips.length} ${clipsWord(next.clips.length)}. Микшер, мастер и выбранный тембр сохранены.`,
    focusSelector: "#st-timeline-scroll",
  })
}

function handleBarsDelta(delta) {
  if (!state.project) return
  const current = state.project.bars
  let next
  try {
    next = setBars(state.project, current + delta)
  } catch (error) {
    toast(`Не удалось изменить длину таймлайна: ${errMessage(error)}`, "error")
    return
  }
  if (!next || next.bars === current) {
    if (delta > 0) {
      toast(`Таймлайн уже максимальной длины — ${STUDIO_MAX_BARS} ${barsWord(STUDIO_MAX_BARS)}.`, "info")
    } else {
      toast(`Нельзя сократить: клипы занимают ${current} ${barsWord(current)}. Сдвинь или удали клипы у конца таймлайна.`, "info")
    }
    return
  }
  const total = next.bars * 4
  applyProject(next, {
    playhead: Math.min(state.playhead, total),
    sync: true,
    save: true,
    refreshPreview: false,
    toast: delta > 0 ? `Таймлайн продлён: ${next.bars} ${barsWord(next.bars)}.` : `Таймлайн сокращён: ${next.bars} ${barsWord(next.bars)}.`,
  })
}

/* ------------------------------------------------------------------ */
/* Действия: микшер                                                    */
/* ------------------------------------------------------------------ */

function applyMixLive(next, { save = true } = {}) {
  state.project = next
  const mix = getMix(next)
  if (engine && state.audioAvailable) {
    try {
      engine.setMix(mix)
    } catch (error) {
      console.warn("[studio] setMix failed", error)
    }
  }
  // Аудит изолирован: solo=[его дорожка], но мастер и громкость дорожки — из текущего микса.
  if (audition.active && audition.engine && audition.trackId) {
    try {
      audition.engine.setMix(auditionMix(audition.trackId))
    } catch (error) {
      console.warn("[studio] audition setMix failed", error)
    }
  }
  if (save) scheduleSave()
}

function updateMixUiInPlace() {
  if (!state.project || !dom.timeline) return
  const mix = getMix(state.project)
  const soloing = Array.isArray(mix.solo) && mix.solo.length > 0
  for (const track of TRACKS) {
    const muted = Array.isArray(mix.muted) && mix.muted.includes(track.id)
    const solo = Array.isArray(mix.solo) && mix.solo.includes(track.id)
    const dim = muted || (soloing && !solo)
    const row = dom.timeline.querySelector(`.studio-track[data-track="${track.id}"]`)
    if (!row) continue
    row.classList.toggle("is-dim", dim)
    for (const clipNode of row.querySelectorAll(".studio-clip")) clipNode.classList.toggle("is-dim", dim)
    const muteBtn = row.querySelector('[data-testid="track-mute"]')
    if (muteBtn) {
      muteBtn.setAttribute("aria-pressed", String(muted))
      muteBtn.title = muted ? `Включить звук дорожки «${track.label}» (M)` : `Заглушить дорожку «${track.label}» (M)`
    }
    const soloBtn = row.querySelector('[data-testid="track-solo"]')
    if (soloBtn) {
      soloBtn.setAttribute("aria-pressed", String(solo))
      soloBtn.title = solo ? `Снять соло с дорожки «${track.label}» (S)` : `Солировать дорожку «${track.label}» (S)`
    }
    const vol = row.querySelector('[data-testid="track-volume"]')
    const volOut = row.querySelector(".studio-track-vol-out")
    const pct = Math.round(clamp(Number(mix.volumes && mix.volumes[track.id] !== undefined ? mix.volumes[track.id] : track.defaultVolume ?? 0.7), 0, 1) * 100)
    if (vol && document.activeElement !== vol) vol.value = String(pct)
    if (volOut) volOut.textContent = `${pct}%`
  }
}

function handleTrackToggle(kind, trackId) {
  if (!state.project || !TRACK_BY_ID.has(trackId)) return
  const before = getMix(state.project)
  const wasOn = kind === "mute" ? before.muted.includes(trackId) : before.solo.includes(trackId)
  let next
  try {
    next = kind === "mute" ? toggleMute(state.project, trackId) : toggleSolo(state.project, trackId)
  } catch (error) {
    toast(`Не удалось изменить микшер: ${errMessage(error)}`, "error")
    return
  }
  applyMixLive(next)
  updateMixUiInPlace()
  const track = TRACK_BY_ID.get(trackId)
  if (kind === "mute") {
    toast(wasOn ? `Дорожка «${track.label}»: звук включён.` : `Дорожка «${track.label}»: заглушена (M).`, "info")
  } else {
    toast(wasOn ? `Дорожка «${track.label}»: соло снято.` : `Дорожка «${track.label}»: солирует (S).`, "info")
  }
}

function handleTrackVolumeInput(input, final) {
  if (!state.project) return
  const trackId = input.dataset.track
  const track = TRACK_BY_ID.get(trackId)
  if (!track) return
  const pct = clamp(Math.round(Number(input.value) || 0), 0, 100)
  let next
  try {
    next = setTrackVolume(state.project, trackId, pct / 100)
  } catch (error) {
    console.warn("[studio] setTrackVolume failed", error)
    return
  }
  applyMixLive(next, { save: true })
  const row = input.closest ? input.closest(".studio-track") : null
  const out = row ? row.querySelector(".studio-track-vol-out") : null
  if (out) out.textContent = `${pct}%`
  if (final) flushSave()
}

function handleMasterInput(final) {
  if (!state.project || !dom.master) return
  const pct = clamp(Math.round(Number(dom.master.value) || 0), 0, 100)
  if (dom.masterOut) dom.masterOut.textContent = `${pct}%`
  let next
  try {
    next = setMaster(state.project, pct / 100)
  } catch (error) {
    console.warn("[studio] setMaster failed", error)
    return
  }
  applyMixLive(next, { save: true })
  if (final) {
    const canonical = Math.round(clamp(Number(getMix(state.project).master) || 0, 0, 1) * 100)
    dom.master.value = String(canonical)
    if (dom.masterOut) dom.masterOut.textContent = `${canonical}%`
    flushSave()
  }
}

/* ------------------------------------------------------------------ */
/* Действия: выбор клипа, перенос, кнопки инспектора                   */
/* ------------------------------------------------------------------ */

function selectClip(clipId, options = {}) {
  if (clipId && !getClipById(state.project, clipId)) clipId = null
  const mode = options.mode || "single"
  if (clipId === null) {
    if (state.selection === null && state.selectedClipIds.length === 0) {
      if (options.focusClip) restoreClipFocus(null)
      return
    }
    stopAudition({ silent: true })
    setSelectedClipIds([], null)
    clearEventSelection()
    state.evPending = null
    if (state.evDrag) cancelEventDrag()
    renderTimeline()
    renderInspector()
    return
  }
  // Одиночный клик по уже выбранному единственному клипу — ничего не меняем.
  if (mode === "single" && state.selection === clipId && state.selectedClipIds.length <= 1) {
    setSelectedClipIds([clipId], clipId)
    if (options.focusClip) restoreClipFocus(clipId)
    return
  }
  const before = getSelectedClipIds()
  let nextIds = []
  if (mode === "toggle") {
    nextIds = before.includes(clipId) ? before.filter((id) => id !== clipId) : [...before, clipId]
  } else if (mode === "add") {
    nextIds = before.includes(clipId) ? before : [...before, clipId]
  } else {
    nextIds = [clipId]
  }
  // смена клипа/выделения останавливает изолированное прослушивание
  stopAudition({ silent: true })
  const primary = mode === "toggle" && !nextIds.includes(clipId) ? (nextIds.length ? nextIds[nextIds.length - 1] : null) : clipId
  setSelectedClipIds(nextIds, primary)
  clearEventSelection()
  state.evPending = null
  if (state.evDrag) cancelEventDrag()
  renderTimeline()
  renderInspector()
  if (options.focusClip && state.selection) restoreClipFocus(state.selection)
}

function handleClipStartChange(input) {
  const clip = getSelectedClip()
  if (!clip) return
  const raw = Number(input.value)
  if (!Number.isFinite(raw) || String(input.value).trim() === "") {
    input.value = String(clip.startBeat)
    toast("Начало клипа должно быть числом долей, например 4 или 6.5.", "error")
    return
  }
  const maxStart = Math.max(0, (STUDIO_MAX_BARS - clip.bars) * 4)
  const target = clamp(Math.round(raw / STUDIO_SNAP_BEATS) * STUDIO_SNAP_BEATS, 0, maxStart)
  let next
  try {
    next = moveClip(state.project, clip.id, { startBeat: target })
  } catch (error) {
    toast(`Не удалось перенести клип: ${errMessage(error)}`, "error")
    input.value = String(clip.startBeat)
    return
  }
  const moved = getClipById(next, clip.id)
  if (!moved || moved.startBeat === clip.startBeat) {
    input.value = String(clip.startBeat)
    if (moved && moved.startBeat !== target) toast(`Начало подтянуто к сетке: ${moved.startBeat} долей.`, "info")
    return
  }
  applyProject(next, {
    selection: clip.id,
    sync: true,
    save: true,
    reveal: true,
    focusTestId: "clip-start",
    toast: `Клип перенесён: ${positionInBarText(moved.startBeat)} (начало ${trim(moved.startBeat)} долей).`,
  })
}

function handleClipTrackChange(select) {
  const clip = getSelectedClip()
  if (!clip) return
  const trackId = select.value
  if (!TRACK_BY_ID.has(trackId) || trackId === clip.trackId) {
    select.value = clip.trackId
    return
  }
  let next
  try {
    next = moveClip(state.project, clip.id, { trackId })
  } catch (error) {
    toast(`Не удалось сменить дорожку: ${errMessage(error)}`, "error")
    select.value = clip.trackId
    return
  }
  const moved = getClipById(next, clip.id)
  if (!moved || moved.trackId !== trackId) {
    select.value = clip.trackId
    toast("Не удалось сменить дорожку клипа.", "error")
    return
  }
  const track = TRACK_BY_ID.get(trackId)
  applyProject(next, {
    selection: clip.id,
    sync: true,
    save: true,
    reveal: true,
    focusTestId: "clip-track",
    toast: `Клип перенесён на дорожку «${track.label}»: события сконвертированы под её тип.`,
  })
}

/**
 * Первый свободный слот после оригинала на той же дорожке: идём вправо от
 * конца клипа и перескакиваем занятые интервалы. Если справа до 64 тактов
 * места нет — ищем первый зазор с начала дорожки. null — свободного места нет
 * (тогда дубль ставится по умолчанию и остаётся выбранным поверх остальных).
 */
function findFreeSlotAfter(project, clip) {
  const len = clip.bars * 4
  const snapUp = (value) => Math.ceil(value / STUDIO_SNAP_BEATS - 1e-9) * STUDIO_SNAP_BEATS
  const maxStart = Math.max(0, (STUDIO_MAX_BARS - clip.bars) * 4)
  const others = project.clips
    .filter((item) => item.id !== clip.id && item.trackId === clip.trackId)
    .map((item) => ({ start: item.startBeat, end: item.startBeat + item.bars * 4 }))
    .sort((a, b) => a.start - b.start)
  const overlaps = (start) => others.find((o) => start < o.end - 1e-9 && start + len > o.start + 1e-9)

  let candidate = snapUp(clip.startBeat + len)
  let guard = 0
  while (candidate <= maxStart && guard < 200) {
    guard += 1
    const hit = overlaps(candidate)
    if (!hit) return candidate
    const nextCandidate = snapUp(hit.end)
    if (nextCandidate <= candidate) break
    candidate = nextCandidate
  }

  // Справа места нет — ищем первый зазор с начала дорожки.
  candidate = 0
  guard = 0
  while (candidate <= maxStart && guard < 200) {
    guard += 1
    const hit = overlaps(candidate)
    if (!hit) return candidate
    const nextCandidate = snapUp(hit.end)
    if (nextCandidate <= candidate) break
    candidate = nextCandidate
  }
  return null
}

function handleDuplicateClip() {
  const clip = getSelectedClip()
  if (!clip) return
  const oldIds = new Set(state.project.clips.map((item) => item.id))
  const freeStart = findFreeSlotAfter(state.project, clip)
  let next
  try {
    next = duplicateClip(state.project, clip.id, freeStart === null ? {} : { startBeat: freeStart })
  } catch (error) {
    toast(`Не удалось дублировать клип: ${errMessage(error)}`, "error")
    return
  }
  const copy = next.clips.find((item) => !oldIds.has(item.id))
  if (!copy) {
    toast("Не удалось дублировать клип.", "error")
    return
  }
  const range = clipBarsRange(copy)
  const shifted = freeStart !== null && freeStart !== clip.startBeat + clip.bars * 4
  const placedOnFreeSlot = freeStart !== null
  state.selection = copy.id
  applyProject(next, {
    selection: copy.id,
    sync: true,
    save: true,
    reveal: true,
    focusClip: true,
    refreshPreview: false,
    toast: `Клип «${clipTitle(copy)}» продублирован: ${range.text}, ${copy.bars} ${barsWord(copy.bars)}${placedOnFreeSlot ? (shifted ? " — на первый свободный слот на дорожке" : " — сразу после оригинала") : " — свободного слота не нашлось, дубль лёг поверх и выбран"}.`,
  })
}

function handleRegenerateClip() {
  const clip = getSelectedClip()
  if (!clip) return
  if (clip.edited) {
    const ok = window.confirm(
      "Перегенерировать клип? Ручные правки событий будут потеряны — вернуть их можно только новой правкой. Позиция и дорожка останутся прежними.",
    )
    if (!ok) return
  }
  let next
  try {
    next = regenerateClip(state.project, clip.id)
  } catch (error) {
    toast(`Не удалось перегенерировать клип: ${errMessage(error)}`, "error")
    return
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh) {
    toast("Не удалось перегенерировать клип.", "error")
    return
  }
  applyProject(next, {
    selection: clip.id,
    sync: true,
    save: true,
    focusClip: true,
    resetEvent: true,
    refreshPreview: false,
    toast: `Клип «${clipTitle(fresh)}» перегенерирован: новый сид ${fresh.seed}, событий ${fresh.events.length}. Правки сброшены.`,
  })
}

function handleDeleteClip() {
  const clip = getSelectedClip()
  if (!clip) return
  const title = clipTitle(clip)
  if (!state.deleteClipsWithoutConfirm) {
    const ok = window.confirm(`Удалить клип «${title}» с таймлайна? Это действие нельзя отменить.`)
    if (!ok) return
  }
  const before = state.project.clips.length
  let next
  try {
    next = removeClip(state.project, clip.id)
  } catch (error) {
    toast(`Не удалось удалить клип: ${errMessage(error)}`, "error")
    return
  }
  if (!next || next.clips.length !== before - 1) {
    toast("Не удалось удалить клип.", "error")
    return
  }
  state.selection = null
  applyProject(next, {
    selection: null,
    sync: true,
    save: true,
    refreshPreview: false,
    toast: `Клип «${title}» удалён.`,
    focusSelector: "#st-timeline-scroll",
  })
}

function handleRestoreEvents() {
  const clip = getSelectedClip()
  if (!clip) return
  if (!clip.edited) {
    toast("События клипа ещё не менялись — сбрасывать нечего.", "info")
    return
  }
  let next
  try {
    next = restoreClipEvents(state.project, clip.id)
  } catch (error) {
    toast(`Не удалось сбросить события: ${errMessage(error)}`, "error")
    return
  }
  const restored = getClipById(next, clip.id)
  if (!restored) return
  applyProject(next, {
    selection: clip.id,
    sync: true,
    save: true,
    refreshPreview: false,
    resetEvent: true,
    focusSelector: "#st-event-grid",
    toast: `События клипа «${clipTitle(restored)}» сброшены к сгенерированным: ${restored.events.length} ${eventsWord(restored.events.length)}.`,
  })
}

/* ------------------------------------------------------------------ */
/* Действия: события                                                   */
/* ------------------------------------------------------------------ */

function findAddedEventIndex(oldEvents, newEvents) {
  const counts = new Map()
  for (const ev of oldEvents) {
    const key = JSON.stringify(ev)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  for (let i = 0; i < newEvents.length; i += 1) {
    const key = JSON.stringify(newEvents[i])
    const remaining = counts.get(key) || 0
    if (remaining > 0) counts.set(key, remaining - 1)
    else return i
  }
  return Math.max(0, newEvents.length - 1)
}

function defaultMelodicDuration(trackId) {
  if (trackId === "chords") return 2
  if (trackId === "keys") return 0.5
  return 0.5
}

function defaultCreateDuration(trackId, rowInfo) {
  if (isDrumLikeTrack(trackId)) return undefined
  if (isFxLikeTrack(trackId)) return EV_FX_DEFAULT_DUR[rowInfo.id] || 1
  return defaultMelodicDuration(trackId)
}

let evTipEl = null
let evDragRaf = 0

function ensureEvTip() {
  if (!evTipEl) {
    evTipEl = el("div", { className: "studio-drag-tip studio-ev-tip", hidden: true })
    document.body.append(evTipEl)
  }
  return evTipEl
}

function showEvTip(text, clientX, clientY) {
  const tip = ensureEvTip()
  tip.textContent = text
  tip.hidden = false
  const w = tip.offsetWidth || 170
  const h = tip.offsetHeight || 30
  tip.style.left = `${Math.round(clamp(clientX + 14, 8, Math.max(8, window.innerWidth - w - 8)))}px`
  tip.style.top = `${Math.round(clamp(clientY + 18, 8, Math.max(8, window.innerHeight - h - 8)))}px`
}

function hideEvTip() {
  if (evTipEl) evTipEl.hidden = true
}

/* --- Выбор события ------------------------------------------------- */

function selectEvent(index, options = {}) {
  const clip = getSelectedClip()
  if (!clip) return
  const idx = Number.isInteger(index) && index >= 0 && index < clip.events.length ? index : null
  const mode = options.mode || "single"
  let list = getSelectedEventIndexes()
  if (idx === null) list = []
  else if (mode === "toggle") list = list.includes(idx) ? list.filter((i) => i !== idx) : [...list, idx]
  else if (mode === "add") list = list.includes(idx) ? list : [...list, idx]
  else list = [idx]
  list = [...new Set(list)].sort((a, b) => a - b)
  let primary = null
  if (idx !== null && list.includes(idx) && mode !== "toggle") primary = idx
  else if (idx !== null && list.includes(idx) && mode === "toggle") primary = idx
  else if (idx !== null && list.includes(idx)) primary = idx
  else if (list.length) primary = list[list.length - 1]
  state.selectedEventIndexes = list
  state.selectedEvent = primary === null ? null : { clipId: clip.id, index: primary }
  renderEventGrid({
    focusIndex: options.focus ? idx : undefined,
    scrollToIndex: options.focus ? idx : undefined,
  })
  renderSelectedEvent()
}

/* --- Добавление события ------------------------------------------- */

function createEventFromGesture(opts) {
  stopAudition({ silent: true })
  const clip = getSelectedClip()
  if (!clip || clip.id !== opts.clipId) return
  const trackId = clip.trackId
  const model = eventRowsModel(clip)
  const rowInfo = model.rows[opts.rowIndex]
  if (!rowInfo) return
  const len = clip.bars * 4
  const beat = clamp(Math.round(Number(opts.beat) / 0.25) * 0.25, 0, len - 0.25)
  const input = { beat, vel: EV_DEFAULT_VEL }
  if (isDrumLikeTrack(trackId)) {
    input.drum = rowInfo.id
  } else if (isFxLikeTrack(trackId)) {
    // Новые события «Атмосферы» — только air/chime/drone. Старые строки riser/impact/reverse/downlift
    // остаются видимыми для редактирования уже существующих событий, но не для создания новых.
    if (trackId === "texture" && !ATMOSPHERE_FX_KINDS.includes(rowInfo.id)) {
      toast("Новые события «Атмосферы» — только Воздух, Колокольчик и Дрон. Райзеры, импакты, реверс и даунлифт создавай на дорожке «Переходы».", "info")
      return
    }
    input.fx = rowInfo.id
    const rawDur = Number(opts.duration) || EV_FX_DEFAULT_DUR[rowInfo.id] || 1
    input.dur = clamp(Math.round(rawDur / 0.25) * 0.25, 0.25, len - beat)
  } else {
    input.midi = rowInfo.midi
    const rawDur = Number(opts.duration) || defaultMelodicDuration(trackId)
    input.dur = clamp(Math.round(rawDur / 0.25) * 0.25, 0.25, len - beat)
  }
  const oldEvents = clip.events
  let next
  try {
    next = addEvent(state.project, clip.id, input)
  } catch (error) {
    toast(`Не удалось добавить событие: ${errMessage(error)}`, "error")
    renderEventGrid()
    return
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh || fresh.events.length !== oldEvents.length + 1) {
    toast("Не удалось добавить событие в клип.", "error")
    renderEventGrid()
    return
  }
  const newIndex = findAddedEventIndex(oldEvents, fresh.events)
  state.project = next
  state.score = compileStudioScore(next)
  state.selectedEvent = { clipId: clip.id, index: newIndex }
  state.selectedEventIndexes = [newIndex]
  const newEv = fresh.events[newIndex]
  renderEventGrid({ focusIndex: newIndex, scrollToIndex: newIndex, highlightIndex: newIndex })
  renderSelectedEvent()
  refreshInspectorMeta()
  renderTimeline()
  enqueueSync()
  scheduleSave()
  const durText = newEv.dur !== undefined ? ` · длительность ${trim(newEv.dur)}` : ""
  toast(`Событие добавлено: ${eventShortName(newEv, trackId)} · доля ${trim(newEv.beat)}${durText}.`, "success")
}

function handleEventAdd() {
  stopAudition({ silent: true })
  const clip = getSelectedClip()
  if (!clip) {
    toast("Сначала выбери клип на таймлайне — событие добавится в него.", "info")
    return
  }
  const len = clip.bars * 4
  let beat = 0
  let atPlayhead = false
  const ph = Number(state.playhead) || 0
  if (ph >= clip.startBeat - 1e-9 && ph < clip.startBeat + len - 1e-9) {
    beat = clamp(Math.round((ph - clip.startBeat) / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS, 0, len - 0.25)
    atPlayhead = true
  }
  const oldEvents = clip.events
  let next
  try {
    next = addEvent(state.project, clip.id, { beat })
  } catch (error) {
    toast(`Не удалось добавить событие: ${errMessage(error)}`, "error")
    return
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh || fresh.events.length !== oldEvents.length + 1) {
    toast("Не удалось добавить событие в клип.", "error")
    return
  }
  const newIndex = findAddedEventIndex(oldEvents, fresh.events)
  state.project = next
  state.score = compileStudioScore(next)
  state.selectedEvent = { clipId: clip.id, index: newIndex }
  state.selectedEventIndexes = [newIndex]
  const newEv = fresh.events[newIndex]
  renderEventGrid({ focusIndex: newIndex, scrollToIndex: newIndex, highlightIndex: newIndex })
  renderSelectedEvent()
  refreshInspectorMeta()
  renderTimeline()
  enqueueSync()
  scheduleSave()
  const durText = newEv.dur !== undefined ? ` · длительность ${trim(newEv.dur)}` : ""
  toast(`Событие добавлено: ${eventShortName(newEv, clip.trackId)} · доля ${trim(newEv.beat)}${durText}${atPlayhead ? " (позиция playhead)" : " (начало клипа)"}.`, "success")
}

/* --- Удаление события --------------------------------------------- */

function handleEventDelete(index, options = {}) {
  const viaContext = !!(options && options.via === "context")
  stopAudition({ silent: true })
  const clip = getSelectedClip()
  if (!clip) return
  const sel = getSelectedEvent()
  const idx = Number.isInteger(index) ? index : (sel ? sel.index : NaN)
  if (!Number.isInteger(idx) || idx < 0 || idx >= clip.events.length) return
  const ev = clip.events[idx]
  const before = clip.events.length
  const prevIndexes = getSelectedEventIndexes()
  const prevPrimary = state.selectedEvent ? state.selectedEvent.index : null
  let next
  try {
    next = removeEvent(state.project, clip.id, idx)
  } catch (error) {
    toast(`Не удалось удалить событие: ${errMessage(error)}`, "error")
    return
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh || fresh.events.length !== before - 1) {
    toast("Не удалось удалить событие.", "error")
    return
  }
  state.project = next
  state.score = compileStudioScore(next)
  const newLen = fresh.events.length
  let mapped
  if (prevIndexes.length <= 1) {
    mapped = newLen ? [Math.min(idx, newLen - 1)] : []
  } else {
    mapped = prevIndexes.filter((j) => j !== idx).map((j) => (j > idx ? j - 1 : j))
  }
  const prevPrimaryMapped = prevPrimary === null ? null : (prevPrimary === idx ? (newLen ? Math.min(idx, newLen - 1) : null) : (prevPrimary > idx ? prevPrimary - 1 : prevPrimary))
  const primaryIdx = mapped.includes(prevPrimaryMapped) ? prevPrimaryMapped : (mapped.length ? mapped[mapped.length - 1] : null)
  state.selectedEventIndexes = mapped
  state.selectedEvent = primaryIdx === null ? null : { clipId: clip.id, index: primaryIdx }
  if (state.selectedEvent) renderEventGrid({ focusIndex: state.selectedEvent.index, scrollToIndex: state.selectedEvent.index })
  else renderEventGrid()
  renderSelectedEvent()
  refreshInspectorMeta()
  renderTimeline()
  enqueueSync()
  scheduleSave()
  toast(`Событие удалено${viaContext ? " (ПКМ)" : ""} (${eventShortName(ev, clip.trackId)}). Клип помечен как «правлено».`, "info")
  if (!state.selectedEvent) {
    requestAnimationFrame(() => {
      const grid = document.getElementById("st-event-grid")
      if (grid) {
        try {
          grid.focus({ preventScroll: true })
        } catch {
          grid.focus()
        }
      }
    })
  }
}

/** «Очистить полотно»: убрать все события выбранного клипа (вернёт «Сбросить события»). */
function handleEventClear() {
  stopAudition({ silent: true })
  const clip = getSelectedClip()
  if (!clip || !clip.events.length) return
  let next
  try {
    next = clearClipEvents(state.project, clip.id)
  } catch (error) {
    toast(`Не удалось очистить полотно: ${errMessage(error)}`, "error")
    return
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh || fresh.events.length !== 0) {
    toast("Не удалось очистить полотно.", "error")
    return
  }
  state.project = next
  state.score = compileStudioScore(next)
  state.selectedEvent = null
  state.selectedEventIndexes = []
  renderEventGrid()
  renderSelectedEvent()
  refreshInspectorMeta()
  renderTimeline()
  enqueueSync()
  scheduleSave()
  updateEventPlayheadUI()
  updateSoundingHighlights()
  toast("Полотно очищено: события клипа удалены. «Сбросить события» вернёт сгенерированные.", "info")
}

/* --- Общий путь изменения события --------------------------------- */

function expectedEventAfterPatch(oldEv, patch, trackId, len) {
  const exp = { ...oldEv }
  const snap = (value) => Math.round(Number(value) / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS
  if (patch.beat !== undefined) exp.beat = clamp(snap(patch.beat), 0, len - 0.25)
  if (isDrumLikeTrack(trackId)) {
    delete exp.dur
    delete exp.midi
    if (patch.drum !== undefined) exp.drum = patch.drum
  } else {
    if (patch.dur !== undefined) {
      exp.dur = clamp(snap(patch.dur), 0.25, Math.max(0.25, len - exp.beat))
    } else if (exp.dur !== undefined) {
      // При сдвиге beat без patch.dur модель подрезает существующую длительность.
      exp.dur = Math.min(exp.dur, Math.max(0.05, len - exp.beat))
    }
    if (patch.midi !== undefined) exp.midi = clamp(Math.round(Number(patch.midi)), 0, 127)
    if (patch.fx !== undefined) {
      exp.fx = patch.fx
      if (patch.fx !== "chime") delete exp.midi
      else if (exp.midi === undefined) {
        const semitone = KEYS[state.project.key] ? KEYS[state.project.key].semitone : 9
        exp.midi = 48 + semitone + 24
      }
    }
    if (isFxLikeTrack(trackId) && exp.fx !== "chime") delete exp.midi
  }
  if (patch.vel !== undefined) exp.vel = clamp(Number(patch.vel), 0.05, 1)
  return exp
}

function findEventIndexAfterUpdate(events, expected, oldIndex) {
  const close = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-6
  let best = -1
  let bestDist = Infinity
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]
    if (ev.kind !== expected.kind) continue
    if (!close(ev.beat, expected.beat)) continue
    if ((ev.drum ?? null) !== (expected.drum ?? null)) continue
    if ((ev.fx ?? null) !== (expected.fx ?? null)) continue
    if ((ev.midi ?? null) !== (expected.midi ?? null)) continue
    if ((ev.dur === undefined) !== (expected.dur === undefined)) continue
    if (ev.dur !== undefined && !close(ev.dur, expected.dur)) continue
    if (Math.abs(Number(ev.vel) - Number(expected.vel)) > 0.006) continue
    const dist = Math.abs(i - oldIndex)
    if (dist < bestDist) {
      bestDist = dist
      best = i
    }
  }
  return best >= 0 ? best : Math.min(oldIndex, Math.max(0, events.length - 1))
}

function focusPanelAfter(testid) {
  if (!testid) return
  requestAnimationFrame(() => {
    const node = document.querySelector(`#st-selected-event [data-testid="${testid}"]`)
    if (!node) return
    try {
      node.focus({ preventScroll: true })
    } catch {
      node.focus()
    }
  })
}

/**
 * Единый путь для panel-контролов, клавиатуры и drag/resize: один вызов
 * updateEvent, пересчёт индекса выбранного события (сортировка по beat),
 * перерисовка сетки/панели/превью/таймлайна, sync и автосохранение.
 */
function applyEventPatch(index, patch, opts = {}) {
  stopAudition({ silent: true })
  const clip = getSelectedClip()
  if (!clip) return null
  const oldEv = clip.events[index]
  if (!oldEv) return null
  const oldEvents = clip.events
  let next
  try {
    next = updateEvent(state.project, clip.id, index, patch)
  } catch (error) {
    toast(`Не удалось изменить событие: ${errMessage(error)}`, "error")
    renderEventGrid({ focusIndex: index })
    return null
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh) return null
  const changed = !sameJSON(fresh.events, oldEvents)
  if (!changed) {
    if (opts.rerender !== false) {
      renderEventGrid({ focusIndex: opts.focusBlock === false ? undefined : index })
      renderSelectedEvent()
    }
    focusPanelAfter(opts.focusPanel)
    return { changed: false, index, fresh }
  }
  const expected = expectedEventAfterPatch(oldEv, patch, clip.trackId, clip.bars * 4)
  const newIndex = findEventIndexAfterUpdate(fresh.events, expected, index)
  state.project = next
  state.score = compileStudioScore(next)
  state.selectedEvent = { clipId: clip.id, index: newIndex }
  state.selectedEventIndexes = [newIndex]
  if (opts.rerender !== false) {
    const focus = opts.focusBlock === false ? undefined : newIndex
    renderEventGrid({ focusIndex: focus, scrollToIndex: focus })
    renderSelectedEvent()
    refreshInspectorMeta()
    renderTimeline()
  }
  if (opts.sync !== false) enqueueSync()
  if (opts.save !== false) scheduleSave()
  if (opts.toastText) toast(opts.toastText, opts.toastKind || "success")
  focusPanelAfter(opts.focusPanel)
  return { changed: true, index: newIndex, fresh }
}

/* --- Панель выбранного события ------------------------------------ */

function handlePanelSelectChange(input) {
  const sel = getSelectedEvent()
  if (!sel) return
  const testid = input.dataset ? input.dataset.testid : ""
  const patch = {}
  let valid = true
  if (testid === "event-drum") {
    if (drumKindList(sel.clip.trackId).includes(input.value)) patch.drum = input.value
    else valid = false
  } else if (testid === "event-fx") {
    if (fxKindListFor(sel.clip.trackId, sel.clip, sel.ev.fx).includes(input.value)) patch.fx = input.value
    else valid = false
  } else if (testid === "event-note") {
    const n = Number(input.value)
    if (Number.isFinite(n)) patch.midi = Math.round(n)
    else valid = false
  } else {
    return
  }
  if (!valid) {
    toast("Некорректное значение — оставляю событие как было.", "error")
    renderSelectedEvent()
    return
  }
  const result = applyEventPatch(sel.index, patch, { focusBlock: false, focusPanel: testid, toastKind: "info" })
  if (result && result.changed) {
    const evNow = result.fresh.events[result.index]
    toast(`Событие изменено: ${eventLongSummary(evNow, sel.clip.trackId)}.`, "info")
  }
}

function handleEventVelocityInput(input, final) {
  stopAudition({ silent: true })
  const sel = getSelectedEvent()
  if (!sel) return
  const clip = sel.clip
  const oldEvents = clip.events
  const raw = Number(input.value)
  if (!Number.isFinite(raw)) return
  const wanted = clamp(Math.round(raw), 0, 100) / 100
  let next
  try {
    next = updateEvent(state.project, clip.id, sel.index, { vel: wanted })
  } catch (error) {
    toast(`Не удалось изменить громкость: ${errMessage(error)}`, "error")
    renderSelectedEvent()
    return
  }
  const fresh = getClipById(next, clip.id)
  if (!fresh) return
  const field = input.closest ? input.closest(".studio-ev-field") : null
  const out = field ? field.querySelector('[data-role="vel-out"]') : null
  if (sameJSON(fresh.events, oldEvents)) {
    const canon = Math.round(clamp(Number(sel.ev.vel) || 0, 0, 1) * 100)
    input.value = String(canon)
    if (out) out.textContent = `${canon}%`
    return
  }
  state.project = next
  state.score = compileStudioScore(next)
  state.selectedEvent = { clipId: clip.id, index: sel.index }
  state.selectedEventIndexes = [sel.index]
  const evNow = fresh.events[sel.index]
  const pct = Math.round(clamp(Number(evNow.vel) || 0, 0, 1) * 100)
  if (out) out.textContent = `${pct}%`
  if (final) {
    input.value = String(pct)
    enqueueSync()
    scheduleSave()
    flushSave()
  } else {
    scheduleSave()
  }
  updateSelectedSummary(evNow)
  refreshInspectorMeta()
  renderTimeline()
}

function handleEventDurationStep(delta, opts = {}) {
  const sel = getSelectedEvent()
  if (!sel) return
  const clip = sel.clip
  if (isDrumLikeTrack(clip.trackId)) return
  const len = clip.bars * 4
  const maxDur = Math.max(0.25, Math.round((len - sel.ev.beat) / 0.25) * 0.25)
  const target = clamp(Math.round((Number(sel.ev.dur) + delta) / 0.25) * 0.25, 0.25, maxDur)
  if (Math.abs(target - Number(sel.ev.dur)) < 1e-9) {
    toast(delta > 0 ? `Длительность уже максимальная для этой позиции: ${trim(target)} доли.` : "Минимальная длительность — 0.25 доли.", "info")
    return
  }
  applyEventPatch(sel.index, { dur: target }, {
    focusBlock: opts.focusBlock === true,
    focusPanel: opts.focusPanel,
    toastText: `Длительность события: ${trim(target)} доли.`,
    toastKind: "info",
  })
}

/* --- Перенос и ресайз блоков (pointer events: мышь + тач) ---------- */

const EV_DRAG_THRESHOLD = 5

function onInspectorPointerDown(event) {
  if (!state.project) return
  const target = event.target
  if (!(target instanceof Element)) return
  const grid = target.closest("#st-event-grid")
  if (!grid) return
  if (event.button !== undefined && event.button !== 0) return
  if (state.evDrag || state.evPending || state.evSeekDrag) return
  if (state.drag || state.pendingClipPointer || state.seekDrag) return
  const clip = getSelectedClip()
  if (!clip) return
  const trackId = clip.trackId
  const model = eventRowsModel(clip)
  const scroller = document.getElementById("st-event-grid-scroll")
  const base = {
    pointerId: event.pointerId,
    pointerType: event.pointerType || "mouse",
    clipId: clip.id,
    trackId,
    len: clip.bars * 4,
    rowH: evRowHeight(trackId),
    beatW: EV_STEP_W * 4,
    model,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    startScrollX: scroller ? scroller.scrollLeft : 0,
    startScrollY: scroller ? scroller.scrollTop : 0,
  }

  // v2.5: ручка/линейка полотна — перемотка внутри выбранного клипа (не мешает событиям)
  const seekKnob = target.closest('[data-testid="event-playhead-handle"]')
  const ruler = target.closest(".studio-ev-ruler")
  if (seekKnob || ruler) {
    beginEventSeek(event, clip, seekKnob ? "handle" : "ruler")
    return
  }

  const handle = target.closest(".studio-ev-resize")
  if (handle) {
    const index = Number(handle.dataset.index)
    const sel = getSelectedEvent()
    if (!sel || sel.index !== index || isDrumLikeTrack(trackId)) return
    event.preventDefault()
    state.evPending = {
      ...base,
      kind: "resize",
      index,
      handleEl: handle,
      blockEl: grid.querySelector(`.studio-ev-block[data-index="${index}"]`),
      originBeat: sel.ev.beat,
      originDur: sel.ev.dur,
      originRow: eventRowIndexFor(model, sel.ev, trackId),
    }
    try {
      handle.setPointerCapture(event.pointerId)
    } catch {
      /* noop */
    }
    return
  }

  const block = target.closest(".studio-ev-block")
  if (block) {
    const index = Number(block.dataset.index)
    const ev = clip.events[index]
    if (!ev) return
    const evSelMode = event.ctrlKey || event.metaKey ? "toggle" : event.shiftKey ? "add" : "single"
    const curSel = getSelectedEventIndexes()
    const blockSelected = curSel.includes(index)
    const dragKind = evSelMode === "single" && blockSelected && curSel.length > 1 ? "group" : "move"
    event.preventDefault()
    try {
      block.focus({ preventScroll: true })
    } catch {
      /* noop */
    }
    state.evPending = {
      ...base,
      kind: dragKind,
      index,
      blockEl: block,
      originBeat: ev.beat,
      originDur: ev.dur,
      originRow: eventRowIndexFor(model, ev, trackId),
      evSelectionMode: evSelMode,
      indexes: curSel,
    }
    try {
      block.setPointerCapture(event.pointerId)
    } catch {
      /* noop */
    }
    return
  }

  const lane = target.closest(".studio-ev-lane")
  if (lane && target === lane) {
    const rowIndex = Number(lane.dataset.row)
    if (!model.rows[rowIndex]) return
    // с Ctrl/Cmd/Shift клик по пустому месту не создаёт событие
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    const rect = lane.getBoundingClientRect()
    const rawSteps = Math.floor((event.clientX - rect.left) / EV_STEP_W + 1e-9)
    const steps = clamp(rawSteps, 0, clip.bars * 16 - 1)
    const beat = round2(steps * 0.25)
    // preventDefault не даёт браузеру «подфокусить» сетку и сдвинуть страницу
    // при тапе; прокрутку свайпом по пустой сетке по-прежнему решает touch-action.
    event.preventDefault()
    state.evPending = { ...base, kind: "create", rowIndex, laneEl: lane, startBeat: beat }
    try {
      lane.setPointerCapture(event.pointerId)
    } catch {
      /* noop */
    }
  }
}

function onEventPointerMove(event) {
  const pending = state.evPending
  const drag = state.evDrag
  if (pending && event.pointerId === pending.pointerId) {
    pending.lastX = event.clientX
    pending.lastY = event.clientY
    const dist = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY)
    if (dist < EV_DRAG_THRESHOLD) return
    if (pending.kind === "create") {
      // Тач: свайп по пустому полотну — это прокрутка сетки, не рисование.
      // Ударные длительности не имеют — перетаскивание пустого не создаёт событие.
      if (pending.pointerType === "touch" || isDrumLikeTrack(pending.trackId)) return
      beginEventDrag(pending, "create")
      updateEventDrag(state.evDrag)
      return
    }
    if ((pending.kind === "move" || pending.kind === "group") && pending.evSelectionMode && pending.evSelectionMode !== "single") return
    beginEventDrag(pending, pending.kind)
    updateEventDrag(state.evDrag)
    return
  }
  if (drag && event.pointerId === drag.pointerId) {
    drag.lastX = event.clientX
    drag.lastY = event.clientY
    updateEventDrag(drag)
  }
}

/** Зафиксировать групповой сдвиг выбранных событий (модель moveEvents; выбор сохраняется). */
function commitEventGroupMove(clipId, indexes, delta) {
  const clip = getClipById(state.project, clipId)
  if (!clip) {
    renderEventGrid()
    return
  }
  if (!delta) {
    renderEventGrid()
    renderSelectedEvent()
    return
  }
  const idxs = Array.isArray(indexes) ? [...new Set(indexes)].filter((i) => Number.isInteger(i) && i >= 0 && i < clip.events.length) : []
  if (!idxs.length) {
    renderEventGrid()
    return
  }
  const beforePrimary = state.selectedEvent && state.selectedEvent.clipId === clipId ? state.selectedEvent.index : null
  const expectedKeys = idxs.map((i) => stableStringify({ ...clip.events[i], beat: round2(Number(clip.events[i].beat) + delta) }))
  let next
  try {
    next = fallbackMoveEvents(state.project, clipId, idxs, delta)
  } catch (error) {
    renderEventGrid()
    toast(`Не удалось сдвинуть события: ${errMessage(error)}`, "error")
    return
  }
  const fresh = getClipById(next, clipId)
  if (!fresh || fresh.events.length !== clip.events.length) {
    renderEventGrid()
    return
  }
  const used = new Set()
  const mapped = []
  for (const key of expectedKeys) {
    const at = fresh.events.findIndex((ev, i) => !used.has(i) && stableStringify(ev) === key)
    if (at >= 0) {
      used.add(at)
      mapped.push(at)
    }
  }
  mapped.sort((a, b) => a - b)
  state.project = next
  state.score = compileStudioScore(next)
  state.selectedEventIndexes = mapped
  let primary = null
  if (mapped.length) {
    const pos = idxs.indexOf(beforePrimary)
    if (pos >= 0 && mapped[pos] !== undefined) primary = mapped[pos]
    else if (beforePrimary !== null && mapped.includes(beforePrimary)) primary = beforePrimary
    else primary = mapped[mapped.length - 1]
    if (!mapped.includes(primary)) primary = mapped[mapped.length - 1]
  }
  state.selectedEvent = primary === null ? null : { clipId, index: primary }
  renderEventGrid()
  renderSelectedEvent()
  refreshInspectorMeta()
  renderTimeline()
  enqueueSync()
  scheduleSave()
  // вернуть фокус на главный блок, чтобы Delete/стрелки работали сразу после drag
  if (primary !== null) {
    requestAnimationFrame(() => {
      const node = document.querySelector(`.studio-ev-block[data-index="${primary}"]`)
      if (node) {
        try {
          node.focus({ preventScroll: true })
        } catch {
          node.focus()
        }
      }
    })
  }
  toast(`События сдвинуты: ${mapped.length || idxs.length} шт. на ${delta > 0 ? "+" : ""}${trim(delta)} доли.`, "info")
}

function beginEventDrag(pending, mode) {
  state.evPending = null
  const drag = { ...pending, mode, tip: null, draftEl: null, newBeat: pending.originBeat, newRow: pending.originRow, newDur: pending.originDur }
  state.evDrag = drag
  document.body.classList.add("is-dragging-event")
  ensureEvTip()
  if (mode === "group") {
    const gridEl = document.getElementById("st-event-grid")
    drag.groupEls = gridEl ? Array.from(gridEl.querySelectorAll(".studio-ev-block.is-selected, .studio-ev-block.is-multi-selected")) : []
    drag.indexes = getSelectedEventIndexes()
    for (const node of drag.groupEls) node.classList.add("is-dragging")
  } else if (mode === "move") {
    if (drag.blockEl) {
      drag.blockEl.classList.add("is-dragging")
      drag.originLeft = parseFloat(drag.blockEl.style.left) || (drag.originBeat * drag.beatW + 1)
      drag.originWidth = parseFloat(drag.blockEl.style.width) || 16
    }
    if (drag.handleEl) drag.handleEl.style.display = "none"
  } else if (mode === "resize") {
    if (drag.blockEl) {
      drag.originLeft = parseFloat(drag.blockEl.style.left) || (drag.originBeat * drag.beatW + 1)
      drag.originWidth = parseFloat(drag.blockEl.style.width) || 16
    }
    if (drag.handleEl) drag.handleEl.classList.add("is-dragging")
  } else if (mode === "create") {
    const blockH = evBlockHeight(drag.trackId)
    const draft = el("div", { className: "studio-ev-draft", "aria-hidden": "true" })
    draft.style.left = `${drag.startBeat * drag.beatW + 1}px`
    draft.style.top = `${(drag.rowH - blockH) / 2}px`
    draft.style.height = `${blockH}px`
    draft.style.width = `${EV_STEP_W - 2}px`
    drag.draftEl = draft
    drag.originWidth = EV_STEP_W - 2
    if (drag.laneEl) drag.laneEl.append(draft)
  }
  const loop = () => {
    if (state.evDrag !== drag) {
      evDragRaf = 0
      return
    }
    autoScrollEventDrag(drag)
    updateEventDrag(drag)
    evDragRaf = requestAnimationFrame(loop)
  }
  evDragRaf = requestAnimationFrame(loop)
}

function autoScrollEventDrag(drag) {
  // При ресайзе у правого края авто-скролл не нужен и искажал бы длительность.
  if (drag.mode === "resize") return
  const scroller = document.getElementById("st-event-grid-scroll")
  if (!scroller) return
  const sr = scroller.getBoundingClientRect()
  const edge = 24
  let dx = 0
  let dy = 0
  if (drag.lastX < sr.left + edge) dx = -1
  else if (drag.lastX > sr.right - edge) dx = 1
  if (drag.lastY < sr.top + EV_HEAD_H + edge) dy = -1
  else if (drag.lastY > sr.bottom - edge) dy = 1
  if (dx) {
    const maxL = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    if (maxL > 0) scroller.scrollLeft = clamp(scroller.scrollLeft + dx * 10, 0, maxL)
  }
  if (dy) {
    const maxT = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    if (maxT > 0) scroller.scrollTop = clamp(scroller.scrollTop + dy * 8, 0, maxT)
  }
}

function updateEventDrag(drag) {
  if (!drag) return
  const scroller = document.getElementById("st-event-grid-scroll")
  const scrollDX = scroller ? scroller.scrollLeft - drag.startScrollX : 0
  const scrollDY = scroller ? scroller.scrollTop - drag.startScrollY : 0
  const dx = drag.lastX - drag.startX + scrollDX
  const dy = drag.lastY - drag.startY + scrollDY
  const beatW = drag.beatW

  if (drag.mode === "resize") {
    const rawDx = drag.lastX - drag.startX
    const newDur = clamp(Math.round((drag.originDur + rawDx / beatW) / 0.25) * 0.25, 0.25, drag.len - drag.originBeat)
    drag.newDur = newDur
    const w = Math.max(EV_STEP_W - 2, newDur * beatW - 2)
    if (drag.blockEl) drag.blockEl.style.width = `${w}px`
    if (drag.handleEl) drag.handleEl.style.left = `calc(var(--label-w) + ${(drag.originLeft || 0) + w - 8}px)`
    showEvTip(`Длительность: ${trim(newDur)} · доля ${trim(drag.originBeat)}`, drag.lastX, drag.lastY)
    return
  }

  if (drag.mode === "create") {
    const rawSteps = Math.round((drag.lastX - drag.startX + scrollDX) / EV_STEP_W)
    const maxSteps = Math.max(1, Math.round((drag.len - drag.startBeat) / 0.25))
    const steps = clamp(rawSteps, 1, maxSteps)
    drag.newDur = steps * 0.25
    if (drag.draftEl) drag.draftEl.style.width = `${Math.max(EV_STEP_W - 2, drag.newDur * beatW - 2)}px`
    const rowInfo = drag.model.rows[drag.rowIndex]
    const what = isFxLikeTrack(drag.trackId) ? fxLabel(drag.trackId, rowInfo.id) : formatNoteName(rowInfo.midi)
    showEvTip(`${what} · доля ${trim(drag.startBeat)} · длительность ${trim(drag.newDur)}`, drag.lastX, drag.lastY)
    return
  }

  if (drag.mode === "group") {
    const rawDelta = Math.round((dx / beatW) / 0.25) * 0.25
    const plan = planEventGroup(state.project, drag.clipId, drag.indexes, rawDelta)
    const delta = Number(plan && plan.deltaBeat) || 0
    drag.newDelta = delta
    drag.newBeat = delta
    const dxSnap = delta * beatW
    for (const node of drag.groupEls || []) node.style.transform = `translate(${dxSnap.toFixed(1)}px, 0px)`
    showEvTip(
      delta === 0
        ? `Сдвиг 0 — край клипа · ${drag.indexes.length} ${eventsWord(drag.indexes.length)}`
        : `Сдвиг: ${delta > 0 ? "+" : ""}${trim(delta)} доли · ${drag.indexes.length} ${eventsWord(drag.indexes.length)}`,
      drag.lastX,
      drag.lastY,
    )
    return
  }

  // move
  const newBeat = clamp(Math.round((drag.originBeat + dx / beatW) / 0.25) * 0.25, 0, drag.len - 0.25)
  const newRow = clamp(drag.originRow + Math.round(dy / drag.rowH), 0, drag.model.rows.length - 1)
  drag.newBeat = newBeat
  drag.newRow = newRow
  const previewDur = Math.min(drag.originDur, drag.len - newBeat)
  drag.newDur = previewDur
  const dxSnap = (newBeat - drag.originBeat) * beatW
  const dySnap = (newRow - drag.originRow) * drag.rowH
  if (drag.blockEl) {
    drag.blockEl.style.transform = `translate(${dxSnap.toFixed(1)}px, ${dySnap.toFixed(1)}px)`
    if (!isDrumLikeTrack(drag.trackId)) drag.blockEl.style.width = `${Math.max(EV_STEP_W - 2, previewDur * beatW - 2)}px`
  }
  const rowInfo = drag.model.rows[newRow]
  const what = isDrumLikeTrack(drag.trackId)
    ? drumLabel(drag.trackId, rowInfo.id)
    : isFxLikeTrack(drag.trackId)
      ? fxLabel(drag.trackId, rowInfo.id)
      : formatNoteName(rowInfo.midi)
  showEvTip(`доля ${trim(newBeat)} · ${what}`, drag.lastX, drag.lastY)
}

function cancelEventDrag() {
  const drag = state.evDrag
  if (state.evPending) {
    state.evPending = null
  }
  if (!drag) return
  state.evDrag = null
  if (evDragRaf) {
    cancelAnimationFrame(evDragRaf)
    evDragRaf = 0
  }
  hideEvTip()
  document.body.classList.remove("is-dragging-event")
  if (drag.draftEl) drag.draftEl.remove()
  renderEventGrid()
}

function finishEventDrag(cancelled, event) {
  const drag = state.evDrag
  if (!drag) return
  if (event) {
    drag.lastX = event.clientX
    drag.lastY = event.clientY
    updateEventDrag(drag)
  }
  state.evDrag = null
  if (evDragRaf) {
    cancelAnimationFrame(evDragRaf)
    evDragRaf = 0
  }
  hideEvTip()
  document.body.classList.remove("is-dragging-event")
  if (drag.draftEl) drag.draftEl.remove()
  const clip = getClipById(state.project, drag.clipId)
  if (cancelled || !clip) {
    renderEventGrid()
    return
  }
  if (drag.mode === "group") {
    commitEventGroupMove(drag.clipId, drag.indexes, Number(drag.newDelta) || 0)
    return
  }
  if (drag.mode === "create") {
    const rowInfo = drag.model.rows[drag.rowIndex]
    createEventFromGesture({
      clipId: drag.clipId,
      trackId: drag.trackId,
      rowIndex: drag.rowIndex,
      beat: drag.startBeat,
      duration: drag.newDur || defaultCreateDuration(drag.trackId, rowInfo),
    })
    return
  }
  const index = drag.index
  const oldEv = clip.events[index]
  if (!oldEv) {
    renderEventGrid()
    return
  }
  if (drag.mode === "resize") {
    const newDur = drag.newDur
    if (newDur === undefined || Math.abs(newDur - drag.originDur) < 1e-9) {
      renderEventGrid({ focusIndex: index })
      return
    }
    applyEventPatch(index, { dur: newDur }, {
      focusBlock: true,
      toastText: `Длительность события: ${trim(newDur)} доли.`,
      toastKind: "info",
    })
    return
  }
  // move
  const newBeat = drag.newBeat
  const newRow = drag.newRow
  const rowInfo = drag.model.rows[newRow]
  let patch = null
  let what = ""
  if (isDrumLikeTrack(drag.trackId)) {
    if (newBeat !== drag.originBeat || rowInfo.id !== oldEv.drum) {
      patch = { beat: newBeat, drum: rowInfo.id }
      what = `${drumLabel(drag.trackId, rowInfo.id)} (${rowInfo.id})`
    }
  } else if (isFxLikeTrack(drag.trackId)) {
    if (newBeat !== drag.originBeat || rowInfo.id !== oldEv.fx) {
      patch = { beat: newBeat, fx: rowInfo.id }
      what = fxShort(drag.trackId, rowInfo.id)
    }
  } else if (newBeat !== drag.originBeat || rowInfo.midi !== Number(oldEv.midi)) {
    patch = { beat: newBeat, midi: rowInfo.midi }
    what = formatNoteName(rowInfo.midi)
  }
  if (!patch) {
    renderEventGrid({ focusIndex: index })
    return
  }
  applyEventPatch(index, patch, {
    focusBlock: true,
    toastText: `Событие перенесено: доля ${trim(newBeat)} · ${what}.`,
    toastKind: "info",
  })
}

function onEventPointerUp(event) {
  const pending = state.evPending
  const drag = state.evDrag
  if (pending && event.pointerId === pending.pointerId) {
    state.evPending = null
    if (event.type === "pointercancel") return
    const dist = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY)
    if (dist >= EV_DRAG_THRESHOLD) return
    if (pending.kind === "create") {
      const rowInfo = pending.model.rows[pending.rowIndex]
      if (!rowInfo) return
      createEventFromGesture({
        clipId: pending.clipId,
        trackId: pending.trackId,
        rowIndex: pending.rowIndex,
        beat: pending.startBeat,
        duration: defaultCreateDuration(pending.trackId, rowInfo),
      })
    } else if (pending.kind === "move" || pending.kind === "group") {
      selectEvent(pending.index, { focus: true, mode: pending.evSelectionMode || "single" })
    }
    return
  }
  if (drag && event.pointerId === drag.pointerId) {
    finishEventDrag(event.type === "pointercancel", event)
  }
}

/* --- Клавиатура полотна ------------------------------------------- */

function handleEventGridKeyDown(event, target, grid) {
  // v2.10: Alt+↑/↓ — транспонирование; обрабатывает onGlobalKeyDown (не полотно).
  if (event.altKey) return
  const clip = getSelectedClip()
  if (!clip) return
  // v2.5: ручка головки полотна — своя клавиатура (←/→ ±0.25, Home/End)
  const evKnob = target.closest('[data-testid="event-playhead-handle"]')
  if (evKnob) {
    const lenK = clip.bars * 4
    const cur = eventPlayheadLocal(clip)
    const base = cur === null ? 0 : cur
    let next = null
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = base - EVENT_SNAP_BEATS
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") next = base + EVENT_SNAP_BEATS
    else if (event.key === "Home") next = 0
    else if (event.key === "End") next = lenK
    if (next === null) return
    event.preventDefault()
    const snapped = clamp(Math.round(next / EVENT_SNAP_BEATS) * EVENT_SNAP_BEATS, 0, lenK)
    applySeek(clip.startBeat + snapped)
    return
  }
  const block = target.closest(".studio-ev-block")
  const sel = getSelectedEvent()
  const index = block ? Number(block.dataset.index) : (sel ? sel.index : NaN)
  const hasSel = Number.isInteger(index) && index >= 0 && index < clip.events.length
  const key = event.key

  if (key === "Delete" || key === "Backspace") {
    if (!hasSel) return
    event.preventDefault()
    if (getSelectedEventIndexes().length > 1) handleEventDeleteSelected()
    else handleEventDelete(index)
    return
  }
  if (key === "Escape") {
    event.preventDefault()
    clearEventSelection()
    renderEventGrid()
    renderSelectedEvent()
    const g = document.getElementById("st-event-grid")
    if (g) {
      try {
        g.focus({ preventScroll: true })
      } catch {
        g.focus()
      }
    }
    return
  }
  if (key === "Enter" || key === " ") {
    if (block && hasSel) {
      event.preventDefault()
      selectEvent(index, { focus: true })
      return
    }
    if (target === grid && !hasSel) {
      event.preventDefault()
      handleEventAdd()
    }
    return
  }
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown") return
  if (!hasSel) return
  event.preventDefault()
  if (!sel) return
  const ev = sel.ev
  const len = clip.bars * 4

  if ((key === "ArrowLeft" || key === "ArrowRight") && event.shiftKey) {
    if (isDrumLikeTrack(clip.trackId)) return
    handleEventDurationStep(key === "ArrowRight" ? 0.25 : -0.25, { focusBlock: true })
    return
  }
  // v2.10: Shift+↑/↓ в полотне — тоже длительность (↑ +0.25, ↓ −0.25); у ударных/перкуссии её нет.
  if ((key === "ArrowUp" || key === "ArrowDown") && event.shiftKey) {
    if (isDrumLikeTrack(clip.trackId)) return
    handleEventDurationStep(key === "ArrowUp" ? 0.25 : -0.25, { focusBlock: true })
    return
  }
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const dir = key === "ArrowRight" ? 1 : -1
    const newBeat = clamp(Math.round((ev.beat + dir * 0.25) / 0.25) * 0.25, 0, len - 0.25)
    if (newBeat === ev.beat) return
    const durText = ev.dur !== undefined ? ` · длительность ${trim(Math.min(ev.dur, len - newBeat))}` : ""
    applyEventPatch(index, { beat: newBeat }, {
      focusBlock: true,
      toastText: `Событие сдвинуто: доля ${trim(newBeat)}${durText}.`,
      toastKind: "info",
    })
    return
  }
  // ArrowUp / ArrowDown — на соседнюю строку (нота / тип удара / FX)
  const model = eventRowsModel(clip)
  const rowNow = eventRowIndexFor(model, ev, clip.trackId)
  const newRow = clamp(rowNow + (key === "ArrowUp" ? -1 : 1), 0, model.rows.length - 1)
  if (newRow === rowNow) return
  const rowInfo = model.rows[newRow]
  let patch = null
  let what = ""
  if (isDrumLikeTrack(clip.trackId)) {
    if (rowInfo.id !== ev.drum) {
      patch = { drum: rowInfo.id }
      what = `${drumLabel(clip.trackId, rowInfo.id)} (${rowInfo.id})`
    }
  } else if (isFxLikeTrack(clip.trackId)) {
    if (rowInfo.id !== ev.fx) {
      patch = { fx: rowInfo.id }
      what = fxShort(clip.trackId, rowInfo.id)
    }
  } else if (rowInfo.midi !== Number(ev.midi)) {
    patch = { midi: rowInfo.midi }
    what = formatNoteName(rowInfo.midi)
  }
  if (!patch) return
  applyEventPatch(index, patch, {
    focusBlock: true,
    toastText: `Событие перенесено: доля ${trim(ev.beat)} · ${what}.`,
    toastKind: "info",
  })
}

/* ------------------------------------------------------------------ */
/* Перенос клипов (pointer events: мышь + тач)                         */
/* ------------------------------------------------------------------ */

function setDragTip(text, clientX, clientY) {
  const drag = state.drag
  if (!drag || !drag.tip) return
  drag.tip.textContent = text
  drag.tip.hidden = false
  const w = drag.tip.offsetWidth || 160
  const h = drag.tip.offsetHeight || 30
  const left = clamp(clientX + 14, 8, Math.max(8, window.innerWidth - w - 8))
  const top = clamp(clientY + 18, 8, Math.max(8, window.innerHeight - h - 8))
  drag.tip.style.left = `${Math.round(left)}px`
  drag.tip.style.top = `${Math.round(top)}px`
}

function startClipDrag(drag) {
  state.drag = drag
  state.pendingClipPointer = null
  const selectedIds = getSelectedClipIds()
  drag.groupIds = selectedIds.length > 1 && selectedIds.includes(drag.clipId) ? selectedIds : [drag.clipId]
  drag.isGroup = drag.groupIds.length > 1
  drag.groupEls = []
  if (drag.isGroup) {
    drag.groupEls = drag.groupIds.map((id) => dom.timeline.querySelector(`.studio-clip[data-clip-id="${id}"]`)).filter(Boolean)
    const cents = drag.rowRects.map((r) => r.center)
    if (cents.length > 1) drag.rowH = Math.abs(cents[1] - cents[0]) || 82
  }
  for (const node of drag.isGroup ? drag.groupEls : [drag.clipEl]) {
    if (node) node.classList.add("is-dragging")
  }
  document.body.classList.add("is-dragging-clip")
  drag.tip = el("div", { className: "studio-drag-tip", hidden: true })
  document.body.append(drag.tip)
  const loop = () => {
    if (state.drag !== drag) {
      dragRaf = 0
      return
    }
    autoScrollDuringDrag(drag)
    updateClipDrag(drag)
    dragRaf = requestAnimationFrame(loop)
  }
  dragRaf = requestAnimationFrame(loop)
}

function autoScrollDuringDrag(drag) {
  const scroller = dom.timelineScroll
  if (!scroller) return
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
  if (maxScroll <= 0) return
  const rect = scroller.getBoundingClientRect()
  const edge = 46
  let dir = 0
  if (drag.lastClientX < rect.left + edge) dir = -1
  else if (drag.lastClientX > rect.right - edge) dir = 1
  if (!dir) return
  const before = scroller.scrollLeft
  scroller.scrollLeft = clamp(before + dir * 12, 0, maxScroll)
  if (scroller.scrollLeft !== before) {
    state.followPausedUntil = Date.now() + 2000
  }
}

function computeClipDragTarget(drag) {
  const scroller = dom.timelineScroll
  const scrollDelta = scroller ? scroller.scrollLeft - drag.startScrollLeft : 0
  drag.scrollDelta = scrollDelta
  const dx = drag.lastClientX - drag.startX + scrollDelta
  const rawStart = drag.originStartBeat + dx / drag.beatW
  const maxStart = Math.max(0, (STUDIO_MAX_BARS - drag.bars) * 4)
  const snapped = Math.round(rawStart / STUDIO_SNAP_BEATS) * STUDIO_SNAP_BEATS
  drag.targetStartBeat = clamp(round2(snapped), 0, maxStart)
  let targetTrackId = drag.originTrackId
  let targetCenter = drag.originRowCenter
  if (drag.rowRects.length) {
    let best = null
    let bestDist = Infinity
    for (const row of drag.rowRects) {
      const dist = Math.abs(drag.lastClientY - row.center)
      if (dist < bestDist) {
        bestDist = dist
        best = row
      }
    }
    if (best) {
      targetTrackId = best.trackId
      targetCenter = best.center
    }
  }
  drag.targetTrackId = targetTrackId
  drag.targetRowCenter = targetCenter
}

function updateClipDrag(drag) {
  if (!drag || state.drag !== drag) return
  if (drag.isGroup) {
    const scroller = dom.timelineScroll
    const scrollDelta = scroller ? scroller.scrollLeft - drag.startScrollLeft : 0
    const dx = drag.lastClientX - drag.startX + scrollDelta
    const rawBeat = Math.round((dx / drag.beatW) / STUDIO_SNAP_BEATS) * STUDIO_SNAP_BEATS
    let targetRowIdx = 0
    let best = Infinity
    for (let i = 0; i < drag.rowRects.length; i += 1) {
      const d = Math.abs(drag.lastClientY - drag.rowRects[i].center)
      if (d < best) { best = d; targetRowIdx = i }
    }
    const originRowIdx = TRACK_INDEX[drag.originTrackId] ?? 0
    const plan = planClipGroup(state.project, drag.groupIds, rawBeat, targetRowIdx - originRowIdx)
    drag.groupPlan = plan
    const dxSnap = plan.deltaBeat * drag.beatW
    const dySnap = plan.deltaRow * (drag.rowH || 82)
    if (!drag.groupEls || !drag.groupEls.length) drag.groupEls = drag.groupIds.map((id) => dom.timeline.querySelector(`.studio-clip[data-clip-id="${id}"]`)).filter(Boolean)
    for (const node of drag.groupEls) node.style.transform = `translate(${dxSnap.toFixed(1)}px, ${dySnap.toFixed(1)}px)`
    const rowText = plan.deltaRow ? ` · дорожки ${plan.deltaRow > 0 ? "+" : ""}${plan.deltaRow}` : ""
    setDragTip(`Клипов: ${drag.groupIds.length} · ${plan.deltaBeat > 0 ? "+" : ""}${trim(plan.deltaBeat)} доли${rowText}`, drag.lastClientX, drag.lastClientY)
    return
  }
  computeClipDragTarget(drag)
  const dxSnap = (drag.targetStartBeat - drag.originStartBeat) * drag.beatW
  const dy = drag.targetRowCenter - drag.originRowCenter
  drag.clipEl.style.transform = `translate(${dxSnap.toFixed(1)}px, ${dy.toFixed(1)}px)`
  const track = TRACK_BY_ID.get(drag.targetTrackId)
  const trackChanged = drag.targetTrackId !== drag.originTrackId
  const range = positionInBarText(drag.targetStartBeat)
  setDragTip(`${track ? track.label : drag.targetTrackId} · ${range}${trackChanged ? " · конвертация" : ""}`, drag.lastClientX, drag.lastClientY)
}

function cancelClipDrag() {
  const drag = state.drag
  if (!drag) return
  state.drag = null
  if (dragRaf) {
    cancelAnimationFrame(dragRaf)
    dragRaf = 0
  }
  const cleanupEls = drag.isGroup && drag.groupEls && drag.groupEls.length ? drag.groupEls : [drag.clipEl]
  for (const node of cleanupEls) {
    if (!node) continue
    node.classList.remove("is-dragging")
    node.style.transform = ""
  }
  if (drag.tip) drag.tip.remove()
  document.body.classList.remove("is-dragging-clip")
  renderTimeline()
}

function finishClipDrag(cancelled) {
  const drag = state.drag
  if (!drag) return
  state.drag = null
  if (dragRaf) {
    cancelAnimationFrame(dragRaf)
    dragRaf = 0
  }
  const clipId = drag.clipId
  const dragEls = drag.isGroup && drag.groupEls && drag.groupEls.length ? drag.groupEls : [drag.clipEl]
  for (const node of dragEls) { if (node) { node.classList.remove("is-dragging"); node.style.transform = "" } }
  if (drag.tip) drag.tip.remove()
  document.body.classList.remove("is-dragging-clip")

  if (cancelled) {
    renderTimeline()
    return
  }
  if (drag.isGroup) {
    const scroller = dom.timelineScroll
    const scrollDelta = scroller ? scroller.scrollLeft - drag.startScrollLeft : 0
    const dx = drag.lastClientX - drag.startX + scrollDelta
    const rawBeat = Math.round((dx / drag.beatW) / STUDIO_SNAP_BEATS) * STUDIO_SNAP_BEATS
    let targetRowIdx = 0
    let best = Infinity
    for (let i = 0; i < drag.rowRects.length; i += 1) {
      const d = Math.abs(drag.lastClientY - drag.rowRects[i].center)
      if (d < best) { best = d; targetRowIdx = i }
    }
    const originRowIdx = TRACK_INDEX[drag.originTrackId] ?? 0
    const plan = planClipGroup(state.project, drag.groupIds, rawBeat, targetRowIdx - originRowIdx)
    if (plan.deltaBeat === 0 && plan.deltaRow === 0) {
      renderTimeline()
      selectClip(drag.clipId, { focusClip: true })
      return
    }
    const beforeBars = state.project.bars
    let next
    try {
      next = groupMoveClips(state.project, drag.groupIds, plan.deltaBeat, plan.deltaRow)
    } catch (error) {
      renderTimeline()
      toast(`Не удалось перенести клипы: ${errMessage(error)}`, "error")
      return
    }
    const extended = next.bars > beforeBars
    const n = drag.groupIds.length
    const rowText = plan.deltaRow ? ` · дорожки ${plan.deltaRow > 0 ? "+" : ""}${plan.deltaRow}` : ""
    applyProject(next, {
      selection: drag.clipId,
      preserveClipSelection: true,
      sync: true,
      save: true,
      reveal: true,
      focusClip: true,
      refreshPreview: false,
      toast: `Клипов перенесено: ${n} · сдвиг ${plan.deltaBeat > 0 ? "+" : ""}${trim(plan.deltaBeat)} доли${rowText}${plan.deltaRow ? " (события сконвертированы под новые дорожки)" : ""}.${extended ? ` Таймлайн продлён до ${next.bars} ${barsWord(next.bars)}.` : ""}`,
    })
    return
  }
  computeClipDragTarget(drag)
  const { originStartBeat, originTrackId, targetStartBeat, targetTrackId } = drag
  if (targetStartBeat === originStartBeat && targetTrackId === originTrackId) {
    renderTimeline()
    selectClip(clipId)
    return
  }
  const clip = getClipById(state.project, clipId)
  if (!clip) {
    renderTimeline()
    return
  }
  const beforeBars = state.project.bars
  let next
  try {
    next = moveClip(state.project, clipId, { startBeat: targetStartBeat, trackId: targetTrackId })
  } catch (error) {
    renderTimeline()
    toast(`Не удалось перенести клип: ${errMessage(error)}`, "error")
    return
  }
  const moved = getClipById(next, clipId)
  if (!moved) {
    renderTimeline()
    return
  }
  const trackChanged = originTrackId !== targetTrackId
  const track = TRACK_BY_ID.get(moved.trackId)
  const range = clipBarsRange(moved)
  const extended = next.bars > beforeBars
  const baseToast = trackChanged
    ? `Клип «${clipTitle(moved)}» перенесён на дорожку «${track ? track.label : moved.trackId}»: события сконвертированы под её тип. ${range.text.charAt(0).toUpperCase() + range.text.slice(1)}.`
    : `Клип «${clipTitle(moved)}» перенесён: ${range.text} (начало ${trim(moved.startBeat)} долей).`
  applyProject(next, {
    selection: clipId,
    sync: true,
    save: true,
    reveal: true,
    focusClip: true,
    refreshPreview: false,
    toast: `${baseToast}${extended ? ` Таймлайн продлён до ${next.bars} ${barsWord(next.bars)}.` : ""}`,
  })
}

function onClipPointerDown(event, clipEl) {
  if (state.drag || state.pendingClipPointer || state.seekDrag) return
  if (event.button !== undefined && event.button !== 0) return
  const clipId = clipEl.dataset.clipId
  const clip = getClipById(state.project, clipId)
  if (!clip) return
  event.preventDefault()
  try {
    clipEl.focus({ preventScroll: true })
  } catch {
    /* noop */
  }
  const m = getMetrics()
  const scroller = dom.timelineScroll
  const rows = Array.from(dom.timeline.querySelectorAll(".studio-track"))
  const rowRects = rows.map((row) => {
    const rect = row.getBoundingClientRect()
    return { trackId: row.dataset.track, top: rect.top, bottom: rect.bottom, center: rect.top + rect.height / 2 }
  })
  const originRow = rowRects.find((row) => row.trackId === clip.trackId)
  state.pendingClipPointer = {
    pointerId: event.pointerId,
    clipId,
    clipEl,
    startX: event.clientX,
    startY: event.clientY,
    lastClientX: event.clientX,
    lastClientY: event.clientY,
    startScrollLeft: scroller ? scroller.scrollLeft : 0,
    originStartBeat: clip.startBeat,
    originTrackId: clip.trackId,
    originRowCenter: originRow ? originRow.center : event.clientY,
    targetStartBeat: clip.startBeat,
    targetTrackId: clip.trackId,
    targetRowCenter: originRow ? originRow.center : event.clientY,
    rowRects,
    bars: clip.bars,
    beatW: m.beatW,
    active: false,
    multiMode: event.ctrlKey || event.metaKey ? "toggle" : event.shiftKey ? "add" : "single",
  }
  try {
    clipEl.setPointerCapture(event.pointerId)
  } catch {
    /* noop */
  }
}

function onTimelinePointerDown(event) {
  if (!state.project) return
  if (state.drag || state.pendingClipPointer || state.seekDrag || state.pendingLane) return
  if (event.button !== undefined && event.button !== 0) return
  const target = event.target
  if (!(target instanceof Element)) return
  const grip = target.closest(".studio-playhead-grip")
  if (grip) {
    onSeekPointerDown(event, "grip")
    return
  }
  const ruler = target.closest(".studio-ruler")
  if (ruler) {
    onSeekPointerDown(event, "ruler")
    return
  }
  const clipEl = target.closest(".studio-clip")
  if (clipEl && dom.timeline.contains(clipEl)) {
    onClipPointerDown(event, clipEl)
    return
  }
  const lane = target.closest(".studio-lane")
  if (lane && target === lane) {
    state.pendingLane = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
  }
}

function onSeekPointerDown(event, mode) {
  if (!dom.ruler || !state.project) return
  stopAudition({ silent: true })
  if (event.button !== undefined && event.button !== 0) return
  event.preventDefault()
  const rect = dom.ruler.getBoundingClientRect()
  if (!rect.width) return
  state.seekDrag = {
    mode,
    pointerId: event.pointerId,
    rectLeft: rect.left,
    rectWidth: rect.width,
    startClientX: event.clientX,
    moved: false,
  }
  state.seeking = true
  state.followPausedUntil = Date.now() + 3000
  if (mode === "ruler") {
    state.playhead = beatFromRulerClientX(event.clientX)
  }
  updatePlayheadUI()
  try {
    dom.ruler.setPointerCapture(event.pointerId)
  } catch {
    /* noop */
  }
}

function beatFromRulerClientX(clientX) {
  if (!dom.ruler) return state.playhead
  const rect = dom.ruler.getBoundingClientRect()
  if (!rect.width) return state.playhead
  const total = state.score ? Number(state.score.totalBeats) || state.project.bars * 4 : state.project.bars * 4
  const frac = clamp((clientX - rect.left) / rect.width, 0, 1)
  return normalizePlayhead(frac * total)
}

function finishSeekDrag(cancelled) {
  const seekDrag = state.seekDrag
  if (!seekDrag) return
  state.seekDrag = null
  state.seeking = false
  if (cancelled) {
    updatePlayheadUI()
    return
  }
  applySeek(state.playhead)
  if (state.playing) {
    state.followPausedUntil = 0
    ensurePlayheadVisible()
  }
}

/* ------------------------------------------------------------------ */
/* Клавиатура таймлайна                                                */
/* ------------------------------------------------------------------ */

function onTimelineKeyDown(event) {
  // v2.10: Alt+↑/↓ — транспонирование; обрабатывает onGlobalKeyDown (не таймлайн).
  if (event.altKey) return
  const target = event.target
  if (!(target instanceof Element)) return
  const grip = target.closest(".studio-playhead-grip")
  const ruler = target.closest(".studio-ruler")

  if (grip || ruler) {
    const total = state.score ? Number(state.score.totalBeats) || 0 : 0
    let delta = 0
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") delta = -1
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") delta = 1
    else if (event.key === "Home") {
      event.preventDefault()
      applySeek(0)
      return
    } else if (event.key === "End") {
      event.preventDefault()
      applySeek(total)
      return
    } else if (event.key === "PageUp") {
      event.preventDefault()
      applySeek(state.playhead + 4)
      return
    } else if (event.key === "PageDown") {
      event.preventDefault()
      applySeek(state.playhead - 4)
      return
    }
    if (delta !== 0) {
      event.preventDefault()
      const step = event.shiftKey ? 1 : EVENT_SNAP_BEATS
      applySeek(state.playhead + delta * step)
    }
    return
  }

  const clipEl = target.closest(".studio-clip")
  if (!clipEl) return
  const clipId = clipEl.dataset.clipId
  const clip = getClipById(state.project, clipId)
  if (!clip) return

  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault()
    selectClip(clipId, { focusClip: true })
    return
  }

  if (event.key === "Delete" || event.key === "Backspace") {
    // Не перехватываем Delete в полях ввода (там свои обработчики).
    if (target !== clipEl) return
    event.preventDefault()
    const selectedIds = getSelectedClipIds()
    if (selectedIds.length > 1 && selectedIds.includes(clipId)) {
      handleDeleteSelectedClips()
    } else {
      selectClip(clipId)
      handleDeleteClip()
    }
    return
  }

  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault()
    const step = event.shiftKey ? 4 : STUDIO_SNAP_BEATS
    const dir = event.key === "ArrowRight" ? 1 : -1
    let next
    try {
      next = moveClip(state.project, clipId, { startBeat: clip.startBeat + dir * step })
    } catch (error) {
      toast(`Не удалось сдвинуть клип: ${errMessage(error)}`, "error")
      return
    }
    const moved = getClipById(next, clipId)
    if (!moved || moved.startBeat === clip.startBeat) {
      toast(event.key === "ArrowLeft" && clip.startBeat === 0 ? "Клип уже в начале таймлайна." : "Клип дальше не сдвигается: предел таймлайна.", "info")
      return
    }
    applyProject(next, {
      selection: clipId,
      sync: true,
      save: true,
      focusClip: true,
      reveal: true,
      refreshPreview: false,
      toast: `Клип «${clipTitle(moved)}» сдвинут: ${positionInBarText(moved.startBeat)}.`,
    })
    return
  }

  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault()
    const currentIndex = TRACK_INDEX[clip.trackId] ?? 0
    const dir = event.key === "ArrowDown" ? 1 : -1
    const targetIndex = clamp(currentIndex + dir, 0, TRACK_IDS.length - 1)
    if (targetIndex === currentIndex) return
    const targetTrackId = TRACK_IDS[targetIndex]
    let next
    try {
      next = moveClip(state.project, clipId, { trackId: targetTrackId })
    } catch (error) {
      toast(`Не удалось сменить дорожку: ${errMessage(error)}`, "error")
      return
    }
    const moved = getClipById(next, clipId)
    if (!moved || moved.trackId !== targetTrackId) return
    const track = TRACK_BY_ID.get(targetTrackId)
    applyProject(next, {
      selection: clipId,
      sync: true,
      save: true,
      focusClip: true,
      reveal: true,
      refreshPreview: false,
      toast: `Клип «${clipTitle(moved)}» перенесён на дорожку «${track.label}»: события сконвертированы.`,
    })
  }
}

/* ------------------------------------------------------------------ */
/* Делегированные события инспектора                                   */
/* ------------------------------------------------------------------ */

/** ПКМ по блоку события — удалить именно это событие; по пустому/ручке — не трогаем. */
function onInspectorContextMenu(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target || !state.project) return
  const block = target.closest(".studio-ev-block")
  if (!block || !block.closest("#st-event-grid")) return
  if (!dom.inspectorBody || !dom.inspectorBody.contains(block)) return
  event.preventDefault()
  const index = Number(block.dataset.index)
  const clip = getSelectedClip()
  if (!clip || !Number.isInteger(index) || index < 0 || index >= clip.events.length) return
  const selectedIdxs = getSelectedEventIndexes()
  if (selectedIdxs.length > 1 && selectedIdxs.includes(index)) handleEventDeleteSelected({ via: "context" })
  else handleEventDelete(index, { via: "context" })
}

function onInspectorClick(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  const trigger = target.closest("[data-testid]")
  if (!trigger || !dom.inspectorBody || !dom.inspectorBody.contains(trigger)) return
  const id = trigger.dataset.testid
  if (id === "event-add") {
    event.preventDefault()
    handleEventAdd()
    return
  }
  if (id === "event-clear") {
    event.preventDefault()
    handleEventClear()
    return
  }
  if (id === "clip-duplicate") {
    event.preventDefault()
    handleDuplicateClip()
    return
  }
  if (id === "clip-regenerate") {
    event.preventDefault()
    handleRegenerateClip()
    return
  }
  if (id === "clip-delete") {
    event.preventDefault()
    handleDeleteClip()
    return
  }
  if (id === "clip-restore") {
    event.preventDefault()
    handleRestoreEvents()
    return
  }
  if (id === "clip-audition") {
    event.preventDefault()
    playClipAudition()
    return
  }
  if (id === "clip-audition-pause") {
    event.preventDefault()
    pauseClipAudition()
    return
  }
  if (id === "clip-audition-stop") {
    event.preventDefault()
    stopClipAudition()
    return
  }
  if (id === "delete-selected-clips") {
    event.preventDefault()
    handleDeleteSelectedClips()
    return
  }
  if (id === "deselect-clips") {
    event.preventDefault()
    deselectClips()
    return
  }
  if (id === "event-delete-selected") {
    event.preventDefault()
    handleEventDeleteSelected()
    return
  }
  if (id === "event-deselect") {
    event.preventDefault()
    deselectEvents()
    return
  }
  if (id === "event-delete") {
    event.preventDefault()
    const sel = getSelectedEvent()
    if (sel) handleEventDelete(sel.index)
    return
  }
  if (id === "event-duration-minus") {
    event.preventDefault()
    handleEventDurationStep(-0.25, { focusPanel: "event-duration-minus" })
    return
  }
  if (id === "event-duration-plus") {
    event.preventDefault()
    handleEventDurationStep(0.25, { focusPanel: "event-duration-plus" })
  }
}

function onInspectorChange(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  const testid = target.dataset ? target.dataset.testid : ""
  if (testid === "delete-without-confirm") {
    state.deleteClipsWithoutConfirm = !!target.checked
    saveUiPrefs()
    return
  }
  if (testid === "clip-start") {
    handleClipStartChange(target)
    return
  }
  if (testid === "clip-track") {
    handleClipTrackChange(target)
    return
  }
  if (testid === "event-drum" || testid === "event-fx" || testid === "event-note") {
    handlePanelSelectChange(target)
    return
  }
  if (testid === "event-velocity") {
    handleEventVelocityInput(target, true)
  }
}

function onInspectorInput(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.dataset && target.dataset.testid === "event-velocity") {
    handleEventVelocityInput(target, false)
  }
}

function onInspectorKeyDown(event) {
  const target = event.target
  if (!(target instanceof Element)) return
  const grid = typeof target.closest === "function" ? target.closest("#st-event-grid") : null
  if (grid) {
    handleEventGridKeyDown(event, target, grid)
    return
  }
  if (!target.matches || !target.matches('input[type="number"]')) return
  if (event.key === "Enter") {
    event.preventDefault()
    target.blur()
  } else if (event.key === "Escape") {
    event.preventDefault()
    target.blur()
  }
}

/* ------------------------------------------------------------------ */
/* v2.2: изолированное прослушивание превью и выбранного клипа          */
/* ------------------------------------------------------------------ */

function auditionMix(trackId) {
  const base = getMix(state.project)
  return {
    volumes: { ...base.volumes },
    muted: [],
    solo: [trackId],
    master: Number.isFinite(Number(base.master)) ? Number(base.master) : 0.85,
  }
}

function auditionScore(trackId, clipId, events, totalBeats) {
  const p = state.project
  const len = Math.max(1, Number(totalBeats) || 4)
  return {
    mode: "studio",
    style: p.style,
    bpm: p.bpm,
    totalBeats: len,
    events: (events || []).map((ev) => ({
      ...ev,
      beat: clamp(Number(ev.beat) || 0, 0, Math.max(0, len - 0.25)),
      track: trackId,
      clipId: clipId || "preview",
    })),
    key: p.key,
    scale: p.scale,
    form: p.form,
    seed: p.seed,
    progression: p.progression,
    // v2.6: аудит обязан нести патч своего тембра
    customTimbre: p.customTimbre ? JSON.parse(JSON.stringify(p.customTimbre)) : null,
  }
}

function getAuditionEngine() {
  if (!audition.engine) {
    audition.engine = new DawEngine({
      onEnded: handleAuditionEnded,
      onError: handleAuditionError,
    })
  }
  return audition.engine
}

/* ------------------------------------------------------------------ */
/* v2.4: локальные головки прослушивания над превью (генератор/клип)    */
/* ------------------------------------------------------------------ */

function auditionCurrentPosition() {
  if (!audition.engine || !audition.active) return 0
  try {
    return Number(audition.engine.getPosition()) || 0
  } catch {
    return 0
  }
}

function auditionHeadRatio(totalBeats) {
  const total = Number(totalBeats) || 0
  if (total <= 0) return 0
  const pos = ((auditionCurrentPosition() % total) + total) % total
  return clamp(pos / total, 0, 1)
}

function makeAuditionHead(kind) {
  return el("div", {
    className: "studio-audition-head",
    id: kind === "gen" ? "st-gen-audition-head" : "st-clip-audition-head",
    "data-testid": kind === "gen" ? "gen-audition-head" : "clip-audition-head",
    "aria-hidden": "true",
    hidden: true,
  })
}

/** Головка живёт последним ребёнком контейнера превью (renderGenPreview). */
function appendGenAuditionHead() {
  if (!dom.genPattern) return
  dom.genPattern.append(makeAuditionHead("gen"))
}

function appendClipAuditionHead(pattern) {
  if (!pattern) return
  pattern.append(makeAuditionHead("clip"))
}

/** Показать/спрятать и передвинуть локальные головки по позиции аудита. */
function updateAuditionHeads() {
  if (typeof document === "undefined") return
  const genOn = !!(audition.active && audition.playing && audition.kind === "gen" && !audition.pending)
  const genHead = document.getElementById("st-gen-audition-head")
  if (genHead) {
    genHead.hidden = !genOn
    if (genOn) {
      const total = Math.max(1, Number(state.gen.bars) * 4)
      genHead.style.left = `${(auditionHeadRatio(total) * 100).toFixed(2)}%`
    }
  }
  const clipSel = getSelectedClip()
  const clipOn = !!(audition.active && audition.playing && audition.kind === "clip" && clipSel && audition.clipId === clipSel.id && !audition.pending)
  const clipHead = document.getElementById("st-clip-audition-head")
  if (clipHead) {
    clipHead.hidden = !clipOn
    if (clipOn) {
      const total = Math.max(1, Number(clipSel.bars) * 4)
      clipHead.style.left = `${(auditionHeadRatio(total) * 100).toFixed(2)}%`
    }
  }
  // v2.5: локальная головка полотна и подсветка звучащего идут по аудиту
  updateEventPlayheadUI()
  updateSoundingHighlights()
}

function stopAuditionHeadLoop() {
  if (auditionHeadTimer) {
    clearInterval(auditionHeadTimer)
    auditionHeadTimer = 0
  }
}

/**
 * Шаг ~40 мс (ТЗ: rAF или 30–50 мс). Интервал, а не rAF: в фоновой вкладке
 * и в headless rAF может засыпать, и головка отставала бы от звука.
 * CSS-анимаций нет — при prefers-reduced-motion движение такое же.
 */
function startAuditionHeadLoop() {
  stopAuditionHeadLoop()
  updateAuditionHeads()
  auditionHeadTimer = setInterval(() => {
    if (!(audition.active && audition.playing)) {
      stopAuditionHeadLoop()
      updateAuditionHeads()
      return
    }
    updateAuditionHeads()
  }, 40)
}

function resetAuditionState() {
  stopAuditionHeadLoop()
  audition.active = false
  audition.playing = false
  audition.pending = false
  audition.kind = null
  audition.trackId = null
  audition.clipId = null
  audition.label = ""
  audition.totalBeats = 0
}

function updateAuditionUi() {
  const genActive = !!(audition.active && audition.kind === "gen")
  if (dom.genAudition) {
    dom.genAudition.disabled = !state.audioAvailable
    dom.genAudition.setAttribute("aria-pressed", String(genActive))
    dom.genAudition.setAttribute("aria-label", genActive ? "Остановить прослушивание превью" : "Прослушать превью изолированно, по кругу")
    dom.genAudition.title = genActive ? "Остановить прослушивание" : "Прослушать текущее превью изолированно, в цикле"
    if (dom.genAuditionLabel) dom.genAuditionLabel.textContent = genActive ? "Остановить" : "Прослушать"
    if (dom.genAuditionIcon) dom.genAuditionIcon.setAttribute("href", genActive ? "#daw-i-pause" : "#daw-i-play")
  }
  const clipForButtons = getSelectedClip()
  const clipPlay = dom.inspectorBody ? dom.inspectorBody.querySelector('[data-testid="clip-audition"]') : null
  const clipPause = dom.inspectorBody ? dom.inspectorBody.querySelector('[data-testid="clip-audition-pause"]') : null
  const clipStop = dom.inspectorBody ? dom.inspectorBody.querySelector('[data-testid="clip-audition-stop"]') : null
  const clipActive = !!(audition.active && audition.kind === "clip" && audition.clipId === state.selection)
  const clipPlaying = !!(clipActive && audition.playing && !audition.pending)
  const clipPending = !!(clipActive && audition.pending)
  if (clipPlay) {
    clipPlay.disabled = !state.audioAvailable || !clipForButtons || clipPlaying || clipPending
    clipPlay.setAttribute("aria-pressed", String(clipPlaying))
    clipPlay.setAttribute("aria-label", "Слушать — запустить клип с текущей позиции")
    clipPlay.title = clipPlaying ? "Клип уже играет" : "Слушать — прослушать клип изолированно, с текущей позиции"
  }
  if (clipPause) {
    clipPause.disabled = !state.audioAvailable || !clipPlaying
    clipPause.title = clipPlaying ? "Пауза — остановить на текущем месте" : "Пауза доступна во время прослушивания"
  }
  if (clipStop) {
    clipStop.disabled = !clipForButtons
    clipStop.title = "Стоп — остановить и вернуть в начало клипа"
  }
  updateAuditionHeads()
}

/** Остановить аудит. silent=true — без тоста (основной транспорт, правки, смена вкладки). */
function stopAudition(options = {}) {
  const silent = options.silent !== false
  const wasActive = audition.active || audition.pending
  audition.token += 1
  const eng = audition.engine
  if (eng) {
    try {
      eng.stop()
    } catch (error) {
      console.warn("[studio] audition stop failed", error)
    }
  }
  resetAuditionState()
  updateAuditionUi()
  if (!silent && wasActive) toast(options.toastText || "Прослушивание остановлено.", "info")
  return wasActive
}

/** Параметры генератора изменились — останавливаем только аудит превью. */
function stopGenAudition() {
  if (audition.active && audition.kind === "gen") stopAudition({ silent: true })
}

function handleAuditionEnded() {
  if (!audition.active && !audition.pending) return
  resetAuditionState()
  updateAuditionUi()
}

function handleAuditionError(error) {
  if (!audition.active && !audition.pending) return
  console.warn("[studio] audition engine error", error)
  resetAuditionState()
  updateAuditionUi()
  toast(`Прослушивание остановилось: ${errMessage(error)}`, "error")
}

/** Перед аудитом ставим основной транспорт на паузу (позиция сохраняется). */
function pauseMainForAudition() {
  playbackToken += 1
  if (state.playing) {
    if (engine) {
      try {
        engine.pause()
      } catch (error) {
        console.warn("[studio] pause for audition failed", error)
      }
    }
    stopTick()
    state.playing = false
    state.playPending = false
    state.seeking = false
    state.playhead = clamp(readPosition(), 0, state.score ? state.score.totalBeats : 0)
    updateTransportUI()
    updatePlayheadUI()
  } else if (state.playPending) {
    state.playPending = false
    if (engine) {
      try {
        engine.stop()
      } catch {
        /* noop */
      }
    }
    updateTransportUI()
    updatePlayheadUI()
  }
}

function syncMainPlayheadFromAudition(beat) {
  state.playhead = normalizePlayhead(beat)
  updatePlayheadUI()
  if (engine && !state.playing && typeof engine.seek === "function") {
    try {
      engine.seek(state.playhead)
    } catch {
      /* noop */
    }
  }
}

function playClipAudition() {
  if (!state.audioAvailable) {
    toast("Web Audio недоступен: прослушивание в этом браузере не получится.", "error")
    return
  }
  if (!getSelectedClip()) {
    toast("Сначала выбери клип на таймлайне.", "info")
    return
  }
  if (audition.active && audition.kind === "clip" && audition.clipId === state.selection && !audition.pending) return
  if (audition.active || audition.pending) stopAudition({ silent: true })
  startAudition("clip")
}

function pauseClipAudition() {
  if (!(audition.active && audition.kind === "clip" && audition.playing && !audition.pending)) return
  const clip = getSelectedClip()
  const len = clip ? clip.bars * 4 : 0
  const pos = len > 0 ? (((auditionCurrentPosition() % len) + len) % len) : 0
  stopAudition({ silent: true })
  if (clip && len > 0) {
    syncMainPlayheadFromAudition(clip.startBeat + pos)
    updateAuditionUi()
  }
}

function stopClipAudition() {
  const clip = getSelectedClip()
  if (audition.active || audition.pending) stopAudition({ silent: true })
  if (clip) {
    syncMainPlayheadFromAudition(clip.startBeat)
    updateAuditionUi()
  }
}

function toggleAudition(kind) {
  if (!state.audioAvailable) {
    toast("Web Audio недоступен: прослушивание в этом браузере не получится.", "error")
    return
  }
  const activeSame = audition.active && audition.kind === kind && (kind === "gen" || audition.clipId === state.selection)
  if (activeSame) {
    stopAudition({ silent: false, toastText: "Прослушивание остановлено." })
    return
  }
  startAudition(kind)
}

async function startAudition(kind) {
  if (!state.audioAvailable) {
    toast("Web Audio недоступен: прослушивание в этом браузере не получится.", "error")
    return
  }
  if (!state.project) return
  let trackId = null
  let clipId = null
  let events = []
  let totalBeats = 0
  let label = ""
  let startBeat = 0

  if (kind === "gen") {
    // Превью должно соответствовать текущим полям генератора (сбросим debounce).
    if (previewTimer) {
      clearTimeout(previewTimer)
      previewTimer = 0
    }
    refreshPreviewNow()
    events = state.preview && Array.isArray(state.preview.events) ? state.preview.events : []
    trackId = state.gen.trackId
    totalBeats = state.gen.bars * 4
    const track = TRACK_BY_ID.get(trackId)
    label = `превью · ${track ? track.label : trackId} · ${SECTION_LABELS[state.gen.character] || state.gen.character}`
    if (!events.length) {
      toast("В превью пока нет событий — измени параметры генератора.", "info")
      return
    }
  } else {
    const clip = getSelectedClip()
    if (!clip) {
      toast("Сначала выбери клип на таймлайне.", "info")
      return
    }
    trackId = clip.trackId
    clipId = clip.id
    events = Array.isArray(clip.events) ? clip.events : []
    totalBeats = clip.bars * 4
    label = `${clipTitle(clip)} · клип ${clipNumber(clip)}`
    startBeat = clipAuditionStartBeat(clip, state.playhead)
    if (!events.length) {
      toast("В клипе нет событий — добавь их на полотне.", "info")
      return
    }
  }

  // 1) основной транспорт — на паузу (позиция сохраняется); 2) прошлый аудит — стоп.
  pauseMainForAudition()
  if (kind === "clip") {
    const selected = getSelectedClip()
    if (selected) startBeat = clipAuditionStartBeat(selected, state.playhead)
  }
  let audEngine = null
  try {
    audEngine = getAuditionEngine()
  } catch (error) {
    console.warn("[studio] audition engine unavailable", error)
  }
  if (!audEngine) {
    toast("Не удалось создать движок прослушивания.", "error")
    return
  }
  try {
    audEngine.stop()
  } catch {
    /* noop */
  }

  const token = ++audition.token
  audition.active = true
  audition.playing = false
  audition.pending = true
  audition.kind = kind
  audition.trackId = trackId
  audition.clipId = clipId
  audition.label = label
  audition.totalBeats = totalBeats
  updateAuditionUi()

  const score = auditionScore(trackId, clipId, events, totalBeats)
  audition.lastScore = score
  const mix = auditionMix(trackId)
  try {
    audEngine.setLoop(true)
    if (typeof audEngine.sync === "function") {
      await audEngine.sync(score, mix)
      if (token !== audition.token) {
        try {
          audEngine.stop()
        } catch {
          /* noop */
        }
        return
      }
    }
    if (typeof audEngine.seek === "function") audEngine.seek(startBeat)
    await audEngine.play(score, mix)
    if (token !== audition.token) {
      try {
        audEngine.stop()
      } catch {
        /* noop */
      }
      return
    }
    audition.pending = false
    audition.playing = true
    updateAuditionUi()
    startAuditionHeadLoop()
    toast(`Звучит: ${label} (изолированно, по кругу).`, "info")
  } catch (error) {
    if (token !== audition.token) return
    resetAuditionState()
    updateAuditionUi()
    console.warn("[studio] audition failed", error)
    toast(`Не удалось включить прослушивание: ${errMessage(error)}`, "error")
  }
}

/* ------------------------------------------------------------------ */
/* Экспорт WAV / MP3                                                   */
/* ------------------------------------------------------------------ */

function releaseExportUrls() {
  for (const url of exportUrls.splice(0)) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* noop */
    }
  }
}

function snapshotForExport(kind) {
  const project = state.project
  const ext = kind === "mp3" ? "mp3" : kind === "flac" ? "flac" : "wav"
  return {
    score: state.score,
    mix: getMix(project),
    style: project.style,
    seed: project.seed,
    bpm: project.bpm,
    bars: project.bars,
    ext,
    filename: `gstudio_sandbox-${project.style}-${project.seed}.${ext}`,
  }
}

function formatMegabytes(bytes) {
  const n = Number(bytes) || 0
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2).replace(".", ",")} МБ`
  return formatBytes(n)
}

async function handleExport(kind) {
  const isMp3 = kind === "mp3"
  const isFlac = kind === "flac"
  const fmt = isMp3 ? "MP3" : isFlac ? "FLAC" : "WAV"
  if (!engine || !state.audioAvailable) {
    toast(`Web Audio недоступен: собрать ${fmt} в этом браузере не получится.`, "error")
    return
  }
  if (state.exporting) return
  const snapshot = snapshotForExport(kind)
  state.exporting = true
  state.exportKind = kind
  updateTransportUI()
  const started = performance.now()

  try {
    // Даём браузеру нарисовать состояние «Собираем…» до тяжёлого офлайн-рендера.
    await new Promise((resolve) => setTimeout(resolve, 30))
    let result
    if (isMp3) result = await engine.exportMp3(snapshot.score, snapshot.mix, { bitrate: 192 })
    else if (isFlac) {
      if (typeof engine.exportFlac !== "function") throw new Error("движок не поддерживает экспорт FLAC")
      result = await engine.exportFlac(snapshot.score, snapshot.mix)
    } else result = await engine.exportWav(snapshot.score, snapshot.mix)
    if (!result || !result.blob) throw new Error("движок не вернул аудиофайл")
    const blob = result.blob
    const bytes = Number.isFinite(Number(result.bytes)) ? Number(result.bytes) : blob.size
    const durationSec = Number.isFinite(Number(result.durationSec))
      ? Number(result.durationSec)
      : (snapshot.score.totalBeats * 60) / snapshot.score.bpm + 1.9
    const sampleRate = Number(result.sampleRate) || 44100
    const url = URL.createObjectURL(blob)
    exportUrls.push(url)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = snapshot.filename
    anchor.rel = "noopener"
    anchor.style.display = "none"
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url)
      } catch {
        /* noop */
      }
      const index = exportUrls.indexOf(url)
      if (index >= 0) exportUrls.splice(index, 1)
    }, 4000)
    const elapsed = Math.round(performance.now() - started)
    const khz = (sampleRate / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 1 })
    if (isMp3) {
      const bitrate = Number(result.bitrate) || 192
      toast(
        `MP3 готов: ${formatDuration(durationSec)} · ${formatBytes(bytes)} · ${bitrate} кбит/с · ${khz} кГц, стерео. Файл ${snapshot.filename} скачивается (сборка ${elapsed} мс).`,
        "success",
      )
    } else if (isFlac) {
      // WAV из того же PCM-снимка: 44 байта заголовка + frames × 2 канала × 2 байта.
      const frames = Number.isFinite(Number(result.frames)) ? Number(result.frames) : Math.round(durationSec * sampleRate)
      const wavBytes = Math.max(1, frames * 4 + 44)
      const ratio = Math.round((bytes / wavBytes) * 100)
      toast(
        `FLAC (WAV без потерь) готов: ${formatMegabytes(bytes)} (≈${ratio}% от WAV), ${khz} кГц, стерео. Файл ${snapshot.filename} скачивается (сборка ${elapsed} мс).`,
        "success",
      )
    } else {
      toast(
        `WAV готов: ${formatDuration(durationSec)} · ${formatBytes(bytes)} · ${khz} кГц, стерео, без сжатия. Файл ${snapshot.filename} скачивается (сборка ${elapsed} мс).`,
        "success",
      )
    }
  } catch (error) {
    console.warn(`[studio] export ${fmt} failed`, error)
    toast(`Не удалось собрать ${fmt}: ${errMessage(error)}`, "error")
  } finally {
    state.exporting = false
    state.exportKind = ""
    updateTransportUI()
  }
}

/* ------------------------------------------------------------------ */
/* Глобальные pointer-события (drag, seek, клик по пустой дорожке)     */
/* ------------------------------------------------------------------ */

function onWindowPointerMove(event) {
  if (state.evPending && event.pointerId === state.evPending.pointerId) {
    onEventPointerMove(event)
    return
  }
  if (state.evDrag && event.pointerId === state.evDrag.pointerId) {
    onEventPointerMove(event)
    return
  }
  const evSeek = state.evSeekDrag
  if (evSeek && event.pointerId === evSeek.pointerId) {
    const clip = getClipById(state.project, evSeek.clipId)
    if (!clip) return
    if (Math.abs(event.clientX - evSeek.startClientX) > 2) evSeek.moved = true
    const local = beatFromEventGridClientX(event.clientX, clip)
    if (local === null) return
    state.playhead = normalizePlayhead(clip.startBeat + local)
    updatePlayheadUI()
    return
  }
  const pending = state.pendingClipPointer
  if (pending && event.pointerId === pending.pointerId) {
    pending.lastClientX = event.clientX
    pending.lastClientY = event.clientY
    const dx = event.clientX - pending.startX
    const dy = event.clientY - pending.startY
    if (!pending.active) {
      if (Math.hypot(dx, dy) < 6) return
      if (pending.multiMode && pending.multiMode !== "single") return
      pending.active = true
      startClipDrag(pending)
    }
    updateClipDrag(pending)
    return
  }
  const drag = state.drag
  if (drag && event.pointerId === drag.pointerId) {
    drag.lastClientX = event.clientX
    drag.lastClientY = event.clientY
    updateClipDrag(drag)
    return
  }
  const seekDrag = state.seekDrag
  if (seekDrag && event.pointerId === seekDrag.pointerId) {
    if (seekDrag.mode === "ruler") {
      if (Math.abs(event.clientX - seekDrag.startClientX) > 2) seekDrag.moved = true
      state.playhead = beatFromRulerClientX(event.clientX)
      updatePlayheadUI()
    } else {
      if (Math.abs(event.clientX - seekDrag.startClientX) > 2) seekDrag.moved = true
      state.playhead = beatFromRulerClientX(event.clientX)
      updatePlayheadUI()
    }
  }
}

function onWindowPointerUp(event) {
  if (state.evPending && event.pointerId === state.evPending.pointerId) {
    onEventPointerUp(event)
    return
  }
  if (state.evDrag && event.pointerId === state.evDrag.pointerId) {
    onEventPointerUp(event)
    return
  }
  const pendingLane = state.pendingLane
  if (pendingLane && event.pointerId === pendingLane.pointerId) {
    state.pendingLane = null
    if (event.type === "pointerup" && Math.hypot(event.clientX - pendingLane.x, event.clientY - pendingLane.y) < 8) {
      if (state.selection !== null && !state.drag) selectClip(null)
    }
    return
  }
  const pending = state.pendingClipPointer
  if (pending && event.pointerId === pending.pointerId) {
    state.pendingClipPointer = null
    if (event.type === "pointercancel") return
    // Клик без движения — выбор клипа (порог 6 px не пройден); Ctrl/Cmd — toggle, Shift — add.
    selectClip(pending.clipId, { focusClip: true, mode: pending.multiMode || "single" })
    return
  }
  const drag = state.drag
  if (drag && event.pointerId === drag.pointerId) {
    finishClipDrag(event.type === "pointercancel")
    return
  }
  const evSeek = state.evSeekDrag
  if (evSeek && event.pointerId === evSeek.pointerId) {
    state.evSeekDrag = null
    state.seeking = false
    if (event.type === "pointercancel") {
      updatePlayheadUI()
    } else {
      // applySeek: нормализует позицию, шлёт engine.seek; при игре звук продолжается
      applySeek(state.playhead)
      if (state.playing) {
        state.followPausedUntil = 0
        ensurePlayheadVisible()
      }
    }
    return
  }
  const seekDrag = state.seekDrag
  if (seekDrag && event.pointerId === seekDrag.pointerId) {
    finishSeekDrag(event.type === "pointercancel")
  }
}

function onWindowBlur() {
  stopAudition({ silent: true })
  if (state.evPending) state.evPending = null
  if (state.evDrag) cancelEventDrag()
  if (state.pendingClipPointer) state.pendingClipPointer = null
  if (state.pendingLane) state.pendingLane = null
  if (state.drag) cancelClipDrag()
  if (state.seekDrag) finishSeekDrag(true)
  if (state.evSeekDrag) {
    state.evSeekDrag = null
    state.seeking = false
    updatePlayheadUI()
  }
}

/* ------------------------------------------------------------------ */
/* v2.3: горячие клавиши, справка и команды нижней панели хаба          */
/* ------------------------------------------------------------------ */

function isHelpOpen() {
  return !!(dom.helpDialog && dom.helpDialog.open)
}

function openHelp() {
  // В embed-режиме модалка внутри высокого iframe не видна — просим хаб.
  if (EMBEDDED) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: "daw-studio", type: "show-help" }, "*")
      }
    } catch (error) {
      console.warn("[studio] show-help postMessage failed", error)
    }
    return
  }
  if (!dom.helpDialog || dom.helpDialog.open) return
  helpReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  try {
    if (typeof dom.helpDialog.showModal === "function") dom.helpDialog.showModal()
    else dom.helpDialog.setAttribute("open", "")
  } catch {
    dom.helpDialog.setAttribute("open", "")
  }
  try {
    dom.helpClose.focus({ preventScroll: true })
  } catch {
    try {
      dom.helpClose.focus()
    } catch {
      /* noop */
    }
  }
}

function restoreHelpFocus() {
  let target = helpReturnFocus
  helpReturnFocus = null
  if (!target || target === document.body || !document.contains(target) || typeof target.focus !== "function") {
    target = dom.helpButton || null
  }
  if (target && typeof target.focus === "function") {
    try {
      target.focus({ preventScroll: true })
    } catch {
      try {
        target.focus()
      } catch {
        /* noop */
      }
    }
  }
}

function closeHelp() {
  const dialog = dom.helpDialog
  if (!dialog || !dialog.open) {
    restoreHelpFocus()
    return
  }
  try {
    if (typeof dialog.close === "function") dialog.close()
    else dialog.removeAttribute("open")
  } catch {
    dialog.removeAttribute("open")
  }
  restoreHelpFocus()
}

/** Перемотка на delta долей (снэп 0.25, clamp); при игре звук продолжается. */
function seekByBeats(delta) {
  if (!state.project || !state.score) return false
  const n = Number(delta)
  if (!Number.isFinite(n) || n === 0) return false
  const total = Number(state.score.totalBeats) || 0
  applySeek(clamp(state.playhead + n, 0, total))
  return true
}

function seekHome() {
  if (!state.project || !state.score) return false
  applySeek(0)
  return true
}

/** Команды нижней панели хаба — те же обработчики, что у кнопок/хоткеев. */
function hubCommand(action, value) {
  switch (String(action || "")) {
    case "play-toggle":
      if (!state.audioAvailable) {
        handlePlayClick()
        return false
      }
      handlePlayClick()
      return true
    case "stop":
      stopPlayback()
      return true
    case "loop-toggle":
      handleLoopClick()
      return true
    case "seek-step":
      return seekByBeats(value)
    case "seek-home":
      return seekHome()
    case "transpose": {
      const details = value && typeof value === "object" ? value : { semitones: value }
      const step = Math.trunc(Number(details.semitones)) || 0
      if (!step) return false
      handleTranspose(step, { whole: !!details.whole })
      return true
    }
    default:
      return false
  }
}

function isTextEntryTarget(el) {
  if (!el || !(el instanceof Element)) return false
  const tag = el.tagName
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return true
  if (el.isContentEditable) return true
  return !!el.closest('[contenteditable=""], [contenteditable="true"]')
}

/** v2.10: открыт конструктор тембров (его overlay монтируется в body). */
function isTimbreBuilderOpen() {
  return !!document.querySelector(".tmb-overlay, [data-testid='timbre-overlay'], [data-timbre-builder-root]")
}

function isInteractiveTarget(el) {
  if (!el || !(el instanceof Element)) return false
  return !!el.closest(
    'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="slider"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"], [role="textbox"], [role="combobox"], [role="spinbutton"]',
  )
}

/** Таймлайн и полотно событий обрабатывают стрелки/Space/Delete/Esc сами. */
function isStudioOwnKeysTarget(el) {
  if (!el || !(el instanceof Element)) return false
  return !!el.closest("#st-timeline-scroll, #st-event-grid-scroll")
}

/**
 * v2.10: транспонирование.
 * Приоритет: выбранные события → выбранные клипы → вся композиция.
 * whole=true (Alt+Shift) — всегда вся композиция, даже при выбранных событиях.
 */
function handleTranspose(semitones, options = {}) {
  const project = state.project
  if (!project) return
  const step = Math.trunc(Number(semitones)) || 0
  if (!step) return
  const forceWhole = !!options.whole
  const selectedClip = getSelectedClip()
  const eventIndexes = forceWhole ? [] : getSelectedEventIndexes()
  const clipIds = forceWhole ? [] : getSelectedClipIds()
  let kind = "composition"
  if (!forceWhole) {
    if (eventIndexes.length && selectedClip) kind = "events"
    else if (clipIds.length) kind = "clips"
  }
  const fnName = kind === "events" ? "transposeEvents" : kind === "clips" ? "transposeClips" : "transposeComposition"
  const fn = typeof StudioModel[fnName] === "function" ? StudioModel[fnName] : null
  const sign = step > 0 ? "+" : "−"
  const abs = Math.abs(step)
  let result
  try {
    if (!fn) throw new Error("функция транспонирования недоступна — обнови модуль модели")
    if (kind === "events") result = fn(project, selectedClip.id, eventIndexes, step)
    else if (kind === "clips") result = fn(project, clipIds, step)
    else result = fn(project, step)
  } catch (error) {
    toast(`Не удалось транспонировать: ${errMessage(error)}`, "error")
    return
  }
  if (!result || !result.project) {
    toast("Не удалось транспонировать: модель не вернула проект.", "error")
    return
  }
  const changed = Math.max(0, Number(result.changed) || 0)
  const toastKind = changed > 0 ? "success" : "info"
  let message = ""
  if (kind === "composition") {
    const keyId = result.key !== undefined && result.key !== null ? result.key : result.project.key
    const keyInfo = KEYS[keyId]
    const keyText = keyInfo && keyInfo.label ? keyInfo.label : String(keyId || "")
    message = changed > 0
      ? `Вся композиция: ${sign}${abs} полутон → «${keyText}». Изменено нот: ${changed}.`
      : `Вся композиция: ${sign}${abs} полутон → «${keyText}». Нот для сдвига нет.`
  } else if (kind === "clips") {
    const prevClips = new Map(project.clips.map((clip) => [clip.id, clip]))
    const ids = Array.isArray(result.clipIds) && result.clipIds.length ? result.clipIds : clipIds
    let touched = 0
    for (const id of ids) {
      const before = prevClips.get(id)
      const after = result.project.clips.find((clip) => clip.id === id)
      if (before && after && JSON.stringify(before.events) !== JSON.stringify(after.events)) touched += 1
    }
    message = changed > 0
      ? `Выделенные клипы: ${sign}${abs} полутон. Изменено нот: ${changed} (в ${touched} ${plural(touched, "клипе", "клипах", "клипах")}).`
      : "В выделенных клипах нет нот для транспонирования: ударные, перкуссия и переходы не меняются."
  } else {
    message = changed > 0
      ? `Выделенные события: ${sign}${abs} полутон. Изменено событий: ${changed}.`
      : "Среди выбранных событий нет нот или колокольчиков для транспонирования."
  }
  state.lastTranspose = {
    kind,
    desired: step,
    actual: Number.isFinite(Number(result.semitones)) ? Number(result.semitones) : step,
    changed,
    key: result.key !== undefined && result.key !== null ? result.key : null,
    previousKey: result.previousKey !== undefined && result.previousKey !== null ? result.previousKey : null,
  }
  applyProject(result.project, {
    sync: true,
    save: true,
    preserveClipSelection: true,
    refreshPreview: kind === "composition",
    toast: message,
    toastKind,
  })
}

function onGlobalKeyDown(event) {
  if (event.defaultPrevented) return
  // Открытая справка: Esc закрывает, остальные хоткеи не срабатывают.
  if (isHelpOpen()) {
    if (event.key === "Escape") {
      event.preventDefault()
      closeHelp()
    }
    return
  }
  // v2.10: Alt+↑/↓ — транспонирование (Alt+Shift — всегда вся композиция).
  // Обрабатываем ДО Ctrl/Cmd/Alt-фильтра и до блокировок таймлайна/полотна/интерактивных
  // элементов — работает с фокусом на таймлайне, клипе, полотне, ручке и пустом месте.
  // В полях ввода/селектах/textarea/contenteditable — нативное поведение; в открытом
  // конструкторе тембров и справке не срабатывает (справка обработана выше).
  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    const isUp = event.key === "ArrowUp" || event.code === "ArrowUp"
    const isDown = event.key === "ArrowDown" || event.code === "ArrowDown"
    if (isUp || isDown) {
      const altTarget = event.target instanceof Element ? event.target : null
      if (isTextEntryTarget(altTarget)) return
      if (isTimbreBuilderOpen()) return
      event.preventDefault()
      if (event.repeat) return
      handleTranspose(isUp ? 1 : -1, { whole: !!event.shiftKey })
      return
    }
  }
  // Ctrl/Cmd/Alt-сочетания не перехватываем (Shift нужен для ? и Shift+стрелок).
  if (event.ctrlKey || event.metaKey || event.altKey) return

  const target = event.target instanceof Element ? event.target : null
  if (target) {
    if (isTextEntryTarget(target)) return
    if (isStudioOwnKeysTarget(target)) return
    if (isInteractiveTarget(target)) return
  }

  const key = event.key
  const code = event.code || ""
  const isSpace = code === "Space" || key === " "
  const isP = code === "KeyP" || key === "p" || key === "P"
  const isL = code === "KeyL" || key === "l" || key === "L"
  const isHelpKey = key === "?" || (key === "/" && event.shiftKey) || (code === "Slash" && event.shiftKey) || key === "F1" || code === "F1"

  let handled = false
  if (isSpace || isP) {
    if (event.repeat) return
    handled = true
    handlePlayClick()
  } else if (isL) {
    if (event.repeat) return
    handled = true
    handleLoopClick()
  } else if (key === "Escape" || code === "Escape") {
    if (event.repeat) return
    handled = true
    stopPlayback()
  } else if (isHelpKey) {
    if (event.repeat) return
    handled = true
    openHelp()
  } else if (key === "Home" || code === "Home") {
    if (event.repeat) return
    handled = seekHome()
  } else if (key === "ArrowLeft" || key === "ArrowRight") {
    const step = event.shiftKey ? 4 : 1
    handled = seekByBeats(key === "ArrowRight" ? step : -step)
  }
  if (handled) event.preventDefault()
}

/* ------------------------------------------------------------------ */
/* Привязка событий                                                    */
/* ------------------------------------------------------------------ */

function bindStaticEvents() {
  dom.play.addEventListener("click", handlePlayClick)
  dom.stop.addEventListener("click", stopPlayback)
  dom.loop.addEventListener("click", handleLoopClick)
  dom.export.addEventListener("click", () => handleExport("wav"))
  dom.exportMp3.addEventListener("click", () => handleExport("mp3"))
  dom.exportFlac.addEventListener("click", () => handleExport("flac"))

  // Справка «Горячие клавиши» (в embed открывается силами хаба по postMessage)
  if (dom.timbreOpen) dom.timbreOpen.addEventListener("click", handleOpenTimbreBuilder)
  dom.helpButton.addEventListener("click", openHelp)
  dom.helpClose.addEventListener("click", closeHelp)
  dom.helpDialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    closeHelp()
  })
  dom.helpDialog.addEventListener("close", () => {
    if (helpReturnFocus) restoreHelpFocus()
  })
  dom.helpDialog.addEventListener("click", (event) => {
    if (event.target === dom.helpDialog) closeHelp()
  })

  dom.master.addEventListener("input", () => handleMasterInput(false))
  dom.master.addEventListener("change", () => handleMasterInput(true))

  dom.bpm.addEventListener("input", () => handleBpmInput(dom.bpm.value))
  dom.bpm.addEventListener("change", handleBpmChange)

  dom.seek.addEventListener("input", () => {
    stopAudition({ silent: true })
    state.seeking = true
    state.playhead = normalizePlayhead(dom.seek.value)
    updatePlayheadUI()
    if (!state.playing && engine && state.audioAvailable) {
      try {
        engine.seek(state.playhead)
      } catch {
        /* noop */
      }
    }
  })
  dom.seek.addEventListener("change", () => {
    state.seeking = false
    applySeek(dom.seek.value)
  })

  if (dom.styleSelect) {
    dom.styleSelect.addEventListener("change", () => {
      handleStyleClick(dom.styleSelect.value)
    })
  }

  dom.baseSeed.addEventListener("input", handleBaseSeedInput)
  dom.baseSeed.addEventListener("change", handleBaseSeedChange)
  if (dom.baseSeedDice) dom.baseSeedDice.addEventListener("click", handleBaseSeedDice)
  if (dom.baseBars) dom.baseBars.addEventListener("change", () => handleBaseBarsChange(dom.baseBars.value))
  dom.baseForm.addEventListener("change", handleBaseFormChange)
  dom.buildBase.addEventListener("click", handleBuildBase)
  dom.clearClips.addEventListener("click", handleClearClips)
  dom.reset.addEventListener("click", handleReset)

  // v2.11: файл композиции
  if (dom.projectExport) dom.projectExport.addEventListener("click", handleProjectExport)
  if (dom.projectImport) dom.projectImport.addEventListener("click", handleProjectImportClick)
  if (dom.projectFile) dom.projectFile.addEventListener("change", handleProjectFileChange)
  if (dom.projectRestore) dom.projectRestore.addEventListener("click", handleProjectRestoreBackup)

  dom.barsAdd.addEventListener("click", () => handleBarsDelta(4))
  dom.barsRemove.addEventListener("click", () => handleBarsDelta(-4))
  dom.zoomOut.addEventListener("click", () => handleZoom(-1))
  dom.zoomIn.addEventListener("click", () => handleZoom(1))

  // v2.7: настройки отображения нот и удаления клипов без подтверждения (живут в шапке таймлайна)
  if (dom.deletePref) {
    dom.deletePref.checked = !!state.deleteClipsWithoutConfirm
    dom.deletePref.addEventListener("change", () => {
      state.deleteClipsWithoutConfirm = !!dom.deletePref.checked
      saveUiPrefs()
    })
  }
  if (dom.noteNotation) {
    dom.noteNotation.value = state.noteNotation
    dom.noteNotation.addEventListener("change", () => {
      const value = dom.noteNotation.value
      state.noteNotation = value === "west" || value === "german" ? value : "ru"
      saveUiPrefs()
      renderInspector()
    })
  }

  // Генератор
  dom.genTrack.addEventListener("change", () => {
    stopGenAudition()
    const value = dom.genTrack.value
    if (!TRACK_BY_ID.has(value)) return
    state.gen.trackId = value
    saveUiPrefs()
    schedulePreview(140)
  })
  dom.genCharacter.addEventListener("change", () => {
    stopGenAudition()
    const value = dom.genCharacter.value
    if (!SECTION_LABELS[value]) return
    state.gen.character = value
    saveUiPrefs()
    schedulePreview(140)
  })
  dom.genBars.addEventListener("change", () => {
    stopGenAudition()
    const value = Number(dom.genBars.value)
    if (![1, 2, 4, 8].includes(value)) return
    state.gen.bars = value
    saveUiPrefs()
    schedulePreview(140)
  })
  dom.genSeed.addEventListener("input", () => {
    stopGenAudition()
    const n = Number(dom.genSeed.value)
    if (Number.isFinite(n) && String(dom.genSeed.value).trim() !== "") {
      state.gen.seed = clamp(Math.round(n), 0, 999999)
      saveUiPrefs()
    }
  })
  dom.genSeed.addEventListener("change", () => {
    stopGenAudition()
    let n = Number(dom.genSeed.value)
    if (!Number.isFinite(n) || String(dom.genSeed.value).trim() === "") n = state.gen.seed
    state.gen.seed = clamp(Math.round(n), 0, 999999)
    dom.genSeed.value = String(state.gen.seed)
    saveUiPrefs()
    schedulePreview(120)
  })
  dom.genSeedDice.addEventListener("click", () => rerollGenSeed(true))
  dom.genDensity.addEventListener("input", () => {
    stopGenAudition()
    const pct = clamp(Math.round(Number(dom.genDensity.value) || 0), 0, 100)
    state.gen.density = pct / 100
    if (dom.genDensityOut) dom.genDensityOut.textContent = `${pct}%`
    saveUiPrefs()
    schedulePreview(160)
  })
  dom.genVariation.addEventListener("input", () => {
    stopGenAudition()
    const pct = clamp(Math.round(Number(dom.genVariation.value) || 0), 0, 100)
    state.gen.variation = pct / 100
    if (dom.genVariationOut) dom.genVariationOut.textContent = `${pct}%`
    saveUiPrefs()
    schedulePreview(160)
  })
  dom.genAdd.addEventListener("click", handleGenAdd)
  if (dom.genAddSection) dom.genAddSection.addEventListener("click", handleGenAddSection)
  dom.genAudition.addEventListener("click", () => toggleAudition("gen"))

  // Таймлайн: делегирование (DOM перерисовывается)
  dom.timeline.addEventListener("pointerdown", onTimelinePointerDown)
  dom.timeline.addEventListener("keydown", onTimelineKeyDown)
  dom.timeline.addEventListener("click", (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const ms = target.closest(".studio-ms[data-kind]")
    if (ms && dom.timeline.contains(ms)) {
      handleTrackToggle(ms.dataset.kind, ms.dataset.track)
    }
  })
  dom.timeline.addEventListener("input", (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.matches && target.matches('.studio-track-vol[data-testid="track-volume"]')) {
      handleTrackVolumeInput(target, false)
    }
  })
  dom.timeline.addEventListener("change", (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.matches && target.matches('.studio-track-vol[data-testid="track-volume"]')) {
      handleTrackVolumeInput(target, true)
    }
  })

  dom.inspectorBody.addEventListener("contextmenu", onInspectorContextMenu)
  // Инспектор: делегирование
  dom.inspectorBody.addEventListener("pointerdown", onInspectorPointerDown)
  dom.inspectorBody.addEventListener("click", onInspectorClick)
  dom.inspectorBody.addEventListener("change", onInspectorChange)
  dom.inspectorBody.addEventListener("input", onInspectorInput)
  dom.inspectorBody.addEventListener("keydown", onInspectorKeyDown)

  // Пользовательская прокрутка/касание таймлайна приостанавливает авто-следование
  for (const eventName of ["wheel", "touchstart"]) {
    dom.timelineScroll.addEventListener(
      eventName,
      () => {
        state.followPausedUntil = Date.now() + 2800
      },
      { passive: true },
    )
  }
  dom.timelineScroll.addEventListener("pointerdown", () => {
    // Ручное взаимодействие с таймлайном (в т.ч. скроллбаром) ненадолго
    // приостанавливает авто-следование; программный скролл его не глушит.
    if (state.playing) state.followPausedUntil = Date.now() + 2800
  }, { passive: true })
}

function bindWindowEvents() {
  document.addEventListener("keydown", onGlobalKeyDown)
  window.addEventListener("pointermove", onWindowPointerMove)
  window.addEventListener("pointerup", onWindowPointerUp)
  window.addEventListener("pointercancel", onWindowPointerUp)
  window.addEventListener("blur", onWindowBlur)

  window.addEventListener("resize", () => {
    if (resizeRaf) return
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0
      if (!state.project) return
      updatePlayheadUI()
    })
  })

  if (typeof ResizeObserver !== "undefined" && dom.timelineScroll) {
    try {
      const observer = new ResizeObserver(() => {
        if (resizeRaf) return
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0
          if (state.project) updatePlayheadUI()
        })
      })
      observer.observe(dom.timelineScroll)
    } catch {
      /* noop */
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      stopAudition({ silent: true })
      flushSave()
    }
  })

  window.addEventListener("pagehide", () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = 0
    }
    if (state.project) saveNow()
    stopAudition({ silent: true })
    if (audition.engine) {
      try {
        audition.engine.dispose()
      } catch {
        /* noop */
      }
    }
    releaseExportUrls()
    try {
      if (engine && typeof engine.dispose === "function") engine.dispose()
    } catch {
      /* noop */
    }
  })
}

/* ------------------------------------------------------------------ */
/* Старт                                                               */
/* ------------------------------------------------------------------ */

function buildStaticControls() {
  if (dom.styleCount) dom.styleCount.textContent = `${Object.keys(STYLES).length} заготовок и свои`
  renderStyleSelectOptions()
  fillSelect(
    dom.baseForm,
    Object.entries(FORMS).map(([id, form]) => [id, form.label]),
    state.baseForm,
  )
  if (dom.baseForm) {
    const formNames = Object.values(FORMS).map((form) => form.label).join(", ")
    dom.baseForm.setAttribute("aria-label", `Форма основы: ${formNames}`)
    dom.baseForm.title = `Форма основы: ${formNames}`
  }
  renderBaseFormNote()
  fillSelect(
    dom.genTrack,
    TRACKS.map((track) => [track.id, track.label]),
    state.gen.trackId,
  )
  fillSelect(
    dom.genCharacter,
    Object.entries(SECTION_TYPES).map(([id, type]) => [id, type.label]),
    state.gen.character,
  )
  state.gen.seed = randomSeed()
  syncGenInputs()
}

function createDebugObject() {
  return {
    get project() {
      return state.project ? JSON.parse(JSON.stringify(state.project)) : null
    },
    get score() {
      return state.score
    },
    get selection() {
      return state.selection
    },
    get selectedClipIds() {
      return Array.isArray(state.selectedClipIds) ? state.selectedClipIds.slice() : []
    },
    get selectedEventIndexes() {
      const clip = getSelectedClip()
      if (!clip) return []
      const list = Array.isArray(state.selectedEventIndexes) ? state.selectedEventIndexes : []
      if (list.length) return list.filter((i) => Number.isInteger(i) && i >= 0 && i < clip.events.length)
      return state.selectedEvent ? [state.selectedEvent.index] : []
    },
    get deleteClipsWithoutConfirm() {
      return !!state.deleteClipsWithoutConfirm
    },
    get customTimbre() {
      return state.project && state.project.customTimbre ? JSON.parse(JSON.stringify(state.project.customTimbre)) : null
    },
    get customTimbres() {
      return customTimbreList.map((t) => JSON.parse(JSON.stringify(t)))
    },
    get auditionScore() {
      return audition.lastScore ? JSON.parse(JSON.stringify(audition.lastScore)) : null
    },
    get lastTranspose() {
      return state.lastTranspose ? JSON.parse(JSON.stringify(state.lastTranspose)) : null
    },
    get projectBackup() {
      const info = getProjectBackupInfo()
      return info ? JSON.parse(JSON.stringify(info)) : null
    },
    get hasProjectBackup() {
      return !!getProjectBackupInfo()
    },
    get compositionUi() {
      return compositionUiSnapshot()
    },
    get selectedEvent() {
      const sel = getSelectedEvent()
      return sel ? { clipId: sel.clip.id, index: sel.index, event: JSON.parse(JSON.stringify(sel.ev)) } : null
    },
    get helpOpen() {
      return isHelpOpen()
    },
    get embedded() {
      return EMBEDDED
    },
    positionAt(beat) {
      return displayPosition(beat)
    },
    get selectedClipId() {
      return state.selection
    },
    get playhead() {
      return state.playhead
    },
    get playing() {
      return state.playing
    },
    get loop() {
      return state.loop
    },
    get audioAvailable() {
      return state.audioAvailable
    },
    get engineState() {
      if (!engine) return null
      try {
        const playing = !!engine.isPlaying
        const paused = !!engine.isPaused
        return {
          supported: !!engine.supported,
          playing,
          paused,
          looping: typeof engine.isLooping === "boolean" ? engine.isLooping : undefined,
          position: Number(engine.getPosition()) || 0,
          state: playing ? "playing" : paused ? "paused" : "stopped",
        }
      } catch {
        return null
      }
    },
    get toastText() {
      return dom.toast ? dom.toast.textContent : state.toastText
    },
    get scoreEvents() {
      return state.score && Array.isArray(state.score.events) ? state.score.events.length : 0
    },
    get scoreEventList() {
      return state.score && Array.isArray(state.score.events) ? state.score.events : []
    },
    get exporting() {
      return state.exporting
    },
    get audition() {
      let playing = false
      let position = 0
      if (audition.active && audition.engine) {
        try {
          playing = !!audition.engine.isPlaying
          position = Number(audition.engine.getPosition()) || 0
        } catch {
          /* noop */
        }
      }
      return {
        kind: audition.kind,
        trackId: audition.trackId,
        clipId: audition.clipId,
        playing: !!(audition.active && playing),
        active: !!audition.active,
        pending: !!audition.pending,
        label: audition.label,
        totalBeats: audition.totalBeats,
        position,
      }
    },
    get exportKind() {
      return state.exportKind
    },
    get gen() {
      return { ...state.gen }
    },
    get previewEvents() {
      return state.preview && Array.isArray(state.preview.events) ? state.preview.events.length : 0
    },
    get selectionEvents() {
      const clip = getSelectedClip()
      return clip ? clip.events.length : 0
    },
    get bars() {
      return state.project ? state.project.bars : 0
    },
    get zoomPx() {
      return currentZoomBarW()
    },
    get clipCount() {
      return state.project && Array.isArray(state.project.clips) ? state.project.clips.length : 0
    },
  }
}

async function init() {
  cacheDom()
  buildStaticControls()
  loadProject()
  await refreshCustomTimbres()
  // v2.11: после restoreUiPrefs синхронизируем контролы генератора и кнопку backup
  syncGenInputs()
  await refreshProjectBackupState()
  // На узких экранах стартуем с обзорного масштаба (48 px/такт), чтобы было
  // видно больше тактов; пользователь может приблизить кнопкой «+».
  try {
    state.zoomIndex = window.innerWidth <= 600 ? 0 : DEFAULT_ZOOM_INDEX
  } catch {
    state.zoomIndex = DEFAULT_ZOOM_INDEX
  }
  bindStaticEvents()
  createEngine()
  renderAll()
  refreshPreviewNow()
  window.__studio = createDebugObject()
  window.__studioHubCommand = hubCommand
  const initialSync = enqueueSync()
  bindWindowEvents()
  saveNow()

  // Ждём первую синхронизацию движка (но не дольше 1.5 с), затем объявляем готовность.
  try {
    await Promise.race([initialSync, new Promise((resolve) => setTimeout(resolve, 1500))])
  } catch {
    /* enqueueSync сам сообщает об ошибках */
  }
  document.documentElement.dataset.studioReady = "true"
  try {
    document.dispatchEvent(
      new CustomEvent("studio:ready", {
        bubbles: true,
        detail: {
          clips: state.project.clips.length,
          bars: state.project.bars,
          audioAvailable: state.audioAvailable,
        },
      }),
    )
  } catch (error) {
    console.warn("[studio] ready event failed", error)
  }
}

init().catch((error) => {
  console.error("[studio] init failed", error)
  try {
    if (dom.notice) {
      dom.notice.hidden = false
      dom.notice.textContent = `Не удалось запустить песочницу: ${errMessage(error)}. Обнови страницу или открой её в свежем браузере.`
    }
    if (dom.saveStatus) dom.saveStatus.textContent = "Ошибка запуска"
    if (dom.inspectorBody) dom.inspectorBody.replaceChildren(el("p", { className: "studio-panel-empty", textContent: "Студия не загрузилась. Обнови страницу." }))
  } catch {
    /* noop */
  }
})
