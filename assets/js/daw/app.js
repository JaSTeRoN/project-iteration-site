/**
 * Мини-DAW «Итерация» — интерфейс и логика страницы daw.html.
 *
 * Вся работа с проектом идёт через чистые функции model.js, паттерны строятся
 * generator.js, звук и WAV — через DawEngine из audio.js. Пользовательские
 * строки никогда не вставляются как HTML: только textContent и создание узлов.
 */

import {
  STYLES,
  KEYS,
  SCALES,
  FORMS,
  SECTION_TYPES,
  TRACKS,
  generateClip,
  compileScore,
} from "./generator.js"
import {
  STORAGE_KEY,
  createProject,
  normalizeProject,
  resetProject,
  regenerateStructure,
  regenerateAllClips,
  rerollClip,
  setClipParams,
  setClipLocked,
  rerollSection,
  setSectionParams,
  setStyle,
  setKey,
  setScale,
  setBpm,
  setForm,
  getMix,
  newSeed,
  toggleMute,
  toggleSolo,
  setTrackVolume,
  setMaster,
} from "./model.js"
import { DawEngine } from "./audio.js"
import { SHOW_LEARNING_LAYER } from "./config.js"

/* ------------------------------------------------------------------ */
/* Мелкие помощники                                                    */
/* ------------------------------------------------------------------ */

const SVG_NS = "http://www.w3.org/2000/svg"

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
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

function eventsWord(count) {
  return plural(count, "событие", "события", "событий")
}

function barsWord(count) {
  return plural(count, "такт", "такта", "тактов")
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(".", ",")} МБ`
  if (n >= 1024) return `${Math.round(n / 1024)} КБ`
  return `${Math.max(0, Math.round(n))} Б`
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${pad2(s)}`
}

function errMessage(error) {
  if (error && typeof error === "object" && "message" in error && error.message) return String(error.message)
  if (error === undefined || error === null) return "неизвестная ошибка"
  return String(error)
}

function prefersReducedMotion() {
  try {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  } catch {
    return false
  }
}

function parseSeed(raw) {
  const text = String(raw === undefined || raw === null ? "" : raw).trim()
  if (text === "") return null
  const num = Number(text)
  if (!Number.isFinite(num)) return null
  return clamp(Math.trunc(num), 0, 999999)
}

function parseHex(hex) {
  let h = String(hex || "").trim().replace("#", "")
  if (h.length === 3) h = h.split("").map((c) => c + c).join("")
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return [160, 200, 255]
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function mixHex(hex, target, amount) {
  const a = parseHex(hex)
  const b = parseHex(target)
  const mixed = a.map((value, index) => clamp(Math.round(value + (b[index] - value) * amount), 0, 255))
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`
}

function lighten(hex, amount = 0.55) {
  return mixHex(hex, "#ffffff", amount)
}

const TRACK_BY_ID = new Map(TRACKS.map((track) => [track.id, track]))
const SECTION_TYPE_IDS = Object.keys(SECTION_TYPES)

/* ------------------------------------------------------------------ */
/* DOM-помощники                                                       */
/* ------------------------------------------------------------------ */

function appendChildren(parent, children) {
  if (children === undefined || children === null || children === false) return
  if (!Array.isArray(children)) {
    parent.append(children instanceof Node ? children : document.createTextNode(String(children)))
    return
  }
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === "class") {
      node.className = value
    } else if (key === "text") {
      node.textContent = value
    } else if (key === "dataset") {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        if (dataValue !== undefined && dataValue !== null) node.dataset[dataKey] = String(dataValue)
      }
    } else if (key === "style") {
      for (const [styleKey, styleValue] of Object.entries(value)) node.style.setProperty(styleKey, String(styleValue))
    } else if (key === "attrs") {
      for (const [attrKey, attrValue] of Object.entries(value)) {
        if (attrValue === undefined || attrValue === null || attrValue === false) continue
        node.setAttribute(attrKey, attrValue === true ? "" : String(attrValue))
      }
    } else if (key === "on") {
      for (const [eventName, handler] of Object.entries(value)) node.addEventListener(eventName, handler)
    } else if (key in node) {
      try {
        node[key] = value
      } catch {
        node.setAttribute(key, String(value))
      }
    } else {
      node.setAttribute(key, String(value))
    }
  }
  appendChildren(node, children)
  return node
}

function span(className, text) {
  return el("span", { class: className, text })
}

function icon(name, className = "daw-icon") {
  const svg = document.createElementNS(SVG_NS, "svg")
  svg.setAttribute("class", className)
  svg.setAttribute("aria-hidden", "true")
  svg.setAttribute("focusable", "false")
  const use = document.createElementNS(SVG_NS, "use")
  use.setAttribute("href", `#daw-i-${name}`)
  svg.append(use)
  return svg
}

function svgEl(name, attributes) {
  const node = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  return node
}

/* ------------------------------------------------------------------ */
/* Состояние                                                           */
/* ------------------------------------------------------------------ */

const state = {
  project: null,
  score: null,
  selection: { kind: "clip", trackId: "chords", sectionId: "s0" },
  loop: false,
  playing: false,
  playPending: false,
  exporting: null,
  currentSectionId: null,
  soundingSectionId: null,
  soundingEventKey: "",
  gridLayout: null,
  playheadX: 0,
  currentSectionX: 0,
  currentSectionEndX: 0,
  followPausedUntil: 0,
  saveErrorShown: false,
}

const dom = {}
let engine = null
let audioAvailable = false
let clipCache = new Map()
let rafId = 0
let playToken = 0
let syncTimer = 0
let syncChain = Promise.resolve()
let saveTimer = 0
let toastTimer = 0
let resizeRaf = 0
let lastSyncErrorAt = 0
const exportUrls = []

/* ------------------------------------------------------------------ */
/* Кэш клипов и мини-паттерны                                          */
/* ------------------------------------------------------------------ */

function clipSignature(project, trackId, sectionId) {
  const section = project.sections.find((item) => item.id === sectionId)
  const clip = project.clips[`${trackId}:${sectionId}`]
  if (!section || !clip) return ""
  // Контекст, от которого зависит generateClip. Явно перечисляем поля, чтобы
  // правки микшера и замков не сбрасывали кэш.
  return [
    project.seed,
    project.style,
    project.form,
    project.key,
    project.scale,
    project.bpm,
    (project.progression || []).join(","),
    section.id,
    section.type,
    section.bars,
    section.energy,
    trackId,
    clip.seed,
    clip.density,
    clip.variation,
  ].join("|")
}

function getClipData(trackId, sectionId) {
  const project = state.project
  if (!project) return null
  const key = `${trackId}:${sectionId}`
  const signature = clipSignature(project, trackId, sectionId)
  if (!signature) {
    clipCache.delete(key)
    return null
  }
  const cached = clipCache.get(key)
  if (cached && cached.signature === signature) return cached
  let raw = null
  try {
    raw = generateClip(project, trackId, sectionId)
  } catch (error) {
    console.warn("[daw] generateClip failed", error)
  }
  const entry = {
    signature,
    events: raw && Array.isArray(raw.events) ? raw.events : [],
    info: {
      algorithm: raw && raw.info && raw.info.algorithm ? String(raw.info.algorithm) : "Алгоритм",
      summary: raw && raw.info && raw.info.summary ? String(raw.info.summary) : "",
    },
  }
  clipCache.set(key, entry)
  return entry
}

const VIEW_HEIGHT = 42
const DRUM_Y = { kick: 33, snare: 23, clap: 22, rim: 17, tom: 28, hat: 5, openhat: 5, shaker: 4, crash: 2 }
// v2.9: второй ритмический слой (Перкуссия) — свои строки по PERC_KINDS.
const PERC_Y = { conga: 32, bongo: 26, tambourine: 5, clave: 14, woodblock: 10 }
// v2.9: FX-переходы (riser/impact/reverse/downlift) + атмосфера (air/chime/drone).
const FX_Y = { air: 29, drone: 25, chime: 7, riser: 17, impact: 32, reverse: 11, downlift: 21 }

/**
 * Рисует мини-паттерн клипа в SVG (viewBox 100 × 42, без сохранения пропорций).
 * События — из generateClip: note, drum, fx.
 */
function buildPatternSvg(events, bars, options = {}) {
  const large = !!options.large
  const totalBeats = Math.max(1, (Number(bars) || 4) * 4)
  const svg = svgEl("svg", {
    viewBox: `0 0 100 ${VIEW_HEIGHT}`,
    preserveAspectRatio: "none",
    "aria-hidden": "true",
    focusable: "false",
  })
  if (large) svg.setAttribute("class", "daw-preview-svg")

  const grid = svgEl("g", {})
  for (let beat = 0; beat <= totalBeats; beat += 1) {
    const isBar = beat % 4 === 0
    const x = (beat / totalBeats) * 100
    grid.append(
      svgEl("line", {
        x1: x,
        y1: 0,
        x2: x,
        y2: VIEW_HEIGHT,
        stroke: "currentColor",
        "stroke-opacity": isBar ? 0.3 : 0.12,
        "stroke-width": isBar ? 1 : 0.6,
        "vector-effect": "non-scaling-stroke",
      }),
    )
  }
  svg.append(grid)

  const shapes = svgEl("g", {})
  const list = Array.isArray(events) ? events : []

  const clampPosition = (beat) => clamp((Number(beat) || 0) / totalBeats, 0, 1) * 100
  const minWidth = large ? 0.55 : 1.05

  // Атмосфера и эффекты — позади остальных событий.
  for (const [index, ev] of list.entries()) {
    if (!ev || ev.kind !== "fx") continue
    const name = String(ev.fx || "")
    const x = clampPosition(ev.beat)
    const width = Math.max(minWidth, Math.min(100 - x, ((Number(ev.dur) || 0.5) / totalBeats) * 100))
    const y = FX_Y[name] === undefined ? 20 : FX_Y[name]
    const velocity = clamp(Number(ev.vel) || 0.4, 0, 1)
    shapes.append(
      svgEl("rect", {
        "data-ev-index": String(index),
        x: x.toFixed(3),
        y: y.toFixed(2),
        width: width.toFixed(3),
        height: large ? 2.4 : 2.2,
        rx: 0.8,
        fill: "currentColor",
        opacity: (0.16 + velocity * 0.34).toFixed(2),
      }),
    )
  }

  // Ударные — короткие штрихи на своей высоте.
  for (const [index, ev] of list.entries()) {
    if (!ev || ev.kind !== "drum") continue
    const name = String(ev.drum || "")
    const x = clampPosition(ev.beat)
    const y = PERC_Y[name] !== undefined ? PERC_Y[name] : DRUM_Y[name] === undefined ? 20 : DRUM_Y[name]
    const velocity = clamp(Number(ev.vel) || 0.7, 0, 1)
    const isPerc = PERC_Y[name] !== undefined
    const height = name === "kick" || name === "conga" ? 3.4 : name === "snare" || name === "clap" || name === "tom" || name === "bongo" ? 2.8 : isPerc ? 2.2 : 2.1
    const width = name === "kick" ? 1.7 : name === "snare" || name === "clap" ? 1.4 : name === "conga" ? 1.5 : name === "bongo" ? 1.3 : isPerc ? 1.15 : 1.15
    shapes.append(
      svgEl("rect", {
        "data-ev-index": String(index),
        x: clamp(x, 0, 100 - width).toFixed(3),
        y: y.toFixed(2),
        width: width.toFixed(2),
        height: height.toFixed(2),
        rx: 0.6,
        fill: "currentColor",
        opacity: (0.4 + velocity * 0.6).toFixed(2),
      }),
    )
  }

  // Ноты — полоски по высоте тона, длина = длительности.
  const noteEntries = []
  list.forEach((ev, index) => {
    if (ev && ev.kind === "note" && Number.isFinite(Number(ev.midi))) noteEntries.push({ ev, index })
  })
  if (noteEntries.length) {
    let low = Infinity
    let high = -Infinity
    for (const { ev } of noteEntries) {
      const midi = Number(ev.midi)
      if (midi < low) low = midi
      if (midi > high) high = midi
    }
    if (!Number.isFinite(low) || !Number.isFinite(high)) {
      low = 48
      high = 72
    }
    if (high - low < 5) {
      const mid = (high + low) / 2
      low = mid - 3
      high = mid + 3
    }
    const padTop = 3.2
    const padBottom = 4.4
    const noteHeight = large ? 2.7 : 2.5
    for (const { ev, index } of noteEntries) {
      const midi = Number(ev.midi)
      const x = clampPosition(ev.beat)
      const dur = Number(ev.dur)
      const width = Math.max(minWidth, Math.min(100 - x, ((Number.isFinite(dur) && dur > 0 ? dur : 0.25) / totalBeats) * 100))
      const ratio = clamp((midi - low) / (high - low), 0, 1)
      const y = VIEW_HEIGHT - padBottom - ratio * (VIEW_HEIGHT - padTop - padBottom) - noteHeight
      const velocity = clamp(Number(ev.vel) || 0.7, 0, 1)
      shapes.append(
        svgEl("rect", {
          "data-ev-index": String(index),
          x: x.toFixed(3),
          y: clamp(y, 1, VIEW_HEIGHT - 2).toFixed(2),
          width: clamp(width, minWidth, 100 - x).toFixed(3),
          height: noteHeight.toFixed(2),
          rx: 0.6,
          fill: "currentColor",
          opacity: (0.38 + velocity * 0.62).toFixed(2),
        }),
      )
    }
  }

  svg.append(shapes)
  return svg
}

/* ------------------------------------------------------------------ */
/* Загрузка, сохранение, инициализация                                 */
/* ------------------------------------------------------------------ */

function cacheDom() {
  const byId = (id) => document.getElementById(id)
  dom.save = document.querySelector(".daw-save")
  dom.saveStatus = byId("daw-save-status")
  dom.notice = byId("daw-notice")
  dom.play = byId("daw-play")
  dom.playIcon = byId("daw-play-icon")
  dom.playLabel = byId("daw-play-label")
  dom.stop = byId("daw-stop")
  dom.loop = byId("daw-loop")
  dom.currentSection = byId("daw-current-section")
  dom.position = byId("daw-position")
  dom.posMain = byId("daw-pos-main")
  dom.posSub = byId("daw-pos-sub")
  dom.seek = byId("daw-seek")
  dom.seekNote = byId("daw-seek-note")
  dom.master = byId("daw-master")
  dom.masterOut = byId("daw-master-out")
  dom.export = byId("daw-export")
  dom.exportLabel = byId("daw-export-label")
  dom.exportMp3 = byId("daw-export-mp3")
  dom.exportMp3Label = byId("daw-export-mp3-label")
  dom.exportFlac = byId("daw-export-flac")
  dom.exportFlacLabel = byId("daw-export-flac-label")
  dom.styleSelect = byId("daw-style-select")
  dom.styleMeta = byId("daw-style-meta")
  dom.form = byId("daw-form")
  dom.key = byId("daw-key")
  dom.scale = byId("daw-scale")
  dom.seed = byId("daw-seed")
  dom.newSeed = byId("daw-new-seed")
  dom.generate = byId("daw-generate")
  dom.bpm = byId("daw-bpm")
  dom.bpmOut = byId("daw-bpm-out")
  dom.rerollClips = byId("daw-reroll-clips")
  dom.reset = byId("daw-reset")
  dom.gridScroll = byId("daw-grid-scroll")
  dom.grid = byId("daw-grid")
  dom.swipeHint = byId("daw-swipe-hint")
  dom.inspectorBody = byId("daw-inspector-body")
  dom.formula = byId("daw-formula")
  dom.toast = byId("daw-toast")
  dom.help = byId("daw-help")
  dom.helpDialog = byId("daw-help-dialog")
  dom.helpClose = byId("daw-help-close")
}

function setSaveState(kind) {
  if (dom.save) dom.save.dataset.state = kind
}

function saveNow() {
  if (!state.project) return false
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.project))
    if (dom.saveStatus) dom.saveStatus.textContent = "Сохранено в браузере"
    setSaveState("saved")
    return true
  } catch (error) {
    console.warn("[daw] save failed", error)
    if (dom.saveStatus) dom.saveStatus.textContent = "Не удалось сохранить"
    setSaveState("error")
    if (!state.saveErrorShown) {
      state.saveErrorShown = true
      toast("Браузер не даёт сохранить проект (localStorage недоступен или переполнен). Скачай WAV, чтобы не потерять трек.", "error")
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
    raw = localStorage.getItem(STORAGE_KEY)
  } catch (error) {
    console.warn("[daw] localStorage read failed", error)
    raw = null
  }
  let project = null
  if (raw) {
    try {
      project = normalizeProject(JSON.parse(raw))
    } catch (error) {
      console.warn("[daw] stored project is broken, starting fresh", error)
      project = null
    }
  }
  if (!project) {
    try {
      project = createProject()
    } catch (error) {
      console.error("[daw] createProject failed", error)
      project = null
    }
  }
  if (!project) {
    throw new Error("Не удалось создать проект мини-студии.")
  }
  state.project = project
  state.score = compileScore(project)
  state.selection = pickDefaultSelection(project)
  state.currentSectionId = null
  clipCache = new Map()
}

function pickDefaultSelection(project) {
  const sections = Array.isArray(project && project.sections) ? project.sections : []
  const first = sections[0]
  if (!first) return { kind: "clip", trackId: "chords", sectionId: "s0" }
  const chordsKey = `chords:${first.id}`
  if (project.clips && project.clips[chordsKey]) return { kind: "clip", trackId: "chords", sectionId: first.id }
  const active = TRACKS.find((track) => first.energy >= track.minEnergy && project.clips && project.clips[`${track.id}:${first.id}`])
  return { kind: "clip", trackId: active ? active.id : TRACKS[0].id, sectionId: first.id }
}

function ensureSelection(project, selection) {
  const sections = Array.isArray(project && project.sections) ? project.sections : []
  if (!sections.length) return { kind: "clip", trackId: "chords", sectionId: "s0" }
  const hasSection = (id) => sections.some((section) => section.id === id)
  if (selection && selection.kind === "section" && hasSection(selection.sectionId)) {
    return { kind: "section", sectionId: selection.sectionId }
  }
  if (
    selection &&
    selection.kind === "clip" &&
    hasSection(selection.sectionId) &&
    TRACK_BY_ID.has(selection.trackId) &&
    project.clips &&
    project.clips[`${selection.trackId}:${selection.sectionId}`]
  ) {
    return { kind: "clip", trackId: selection.trackId, sectionId: selection.sectionId }
  }
  return pickDefaultSelection(project)
}

/* ------------------------------------------------------------------ */
/* Инициализация движка и транспорта                                   */
/* ------------------------------------------------------------------ */

function createEngine() {
  audioAvailable = false
  try {
    engine = new DawEngine({ onEnded: handleEnded, onError: handleEngineError })
    try {
      audioAvailable = !!engine.supported
    } catch (error) {
      console.warn("[daw] engine.supported failed", error)
      audioAvailable = false
    }
  } catch (error) {
    console.warn("[daw] audio engine unavailable", error)
    engine = null
    audioAvailable = false
  }
  if (!audioAvailable) {
    dom.notice.hidden = false
    dom.notice.textContent =
      "В этом браузере не получилось запустить Web Audio, поэтому слушать трек и скачивать WAV пока нельзя. Редактор и генератор работают: можно собирать аранжировку. Попробуй открыть страницу в свежем Chrome, Edge, Firefox или Safari."
  }
}

function readPosition() {
  if (!engine) return 0
  let pos = 0
  try {
    pos = Number(engine.getPosition())
  } catch (error) {
    pos = 0
  }
  if (!Number.isFinite(pos)) pos = 0
  const total = state.score ? state.score.totalBeats : 0
  return clamp(pos, 0, total)
}

function enqueueSync() {
  if (!engine || !audioAvailable) return syncChain
  const score = state.score
  if (!score) return syncChain
  const mix = getMix(state.project)
  syncChain = syncChain.then(async () => {
    try {
      await engine.sync(score, mix)
      if (!state.playing && state.project) updatePosition(readPosition())
    } catch (error) {
      console.warn("[daw] engine.sync failed", error)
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
  if (!engine || !audioAvailable) return syncChain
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

function updatePlayButton() {
  if (!dom.play) return
  const playing = state.playing
  dom.play.dataset.state = playing ? "playing" : "idle"
  dom.playLabel.textContent = playing ? "Пауза" : "Слушать"
    dom.play.setAttribute("aria-label", playing ? "Пауза" : "Слушать с текущей позиции")
    dom.play.title = playing ? "Пауза" : "Слушать с текущей позиции"
  if (dom.playIcon) dom.playIcon.setAttribute("href", playing ? "#daw-i-pause" : "#daw-i-play")
  dom.play.disabled = !audioAvailable || state.playPending
  if (dom.stop) dom.stop.disabled = !audioAvailable
  if (dom.loop) dom.loop.disabled = !audioAvailable
  updateExportButtons()
}

function mp3Available() {
  return !!(engine && typeof engine.exportMp3 === "function")
}

function flacAvailable() {
  return !!(engine && typeof engine.exportFlac === "function")
}

/**
 * Состояние кнопок экспорта: во время любого рендера заблокированы все три,
 * MP3/FLAC дополнительно недоступны, если движок ещё не умеет их экспорт.
 */
function updateExportButtons() {
  const busy = !!state.exporting
  if (dom.export) {
    dom.export.disabled = !audioAvailable || busy
    dom.export.classList.toggle("is-busy", state.exporting === "wav")
  }
  if (dom.exportMp3) {
    const canMp3 = audioAvailable && mp3Available()
    dom.exportMp3.disabled = !canMp3 || busy
    dom.exportMp3.classList.toggle("is-busy", state.exporting === "mp3")
    dom.exportMp3.title = canMp3
      ? "Скачать MP3 (192 кбит/с; кодировщик LAME загрузится при первом экспорте)"
      : "MP3-экспорт пока недоступен в этой сборке аудиодвижка"
  }
  if (dom.exportFlac) {
    const canFlac = audioAvailable && flacAvailable()
    dom.exportFlac.disabled = !canFlac || busy
    dom.exportFlac.classList.toggle("is-busy", state.exporting === "flac")
    dom.exportFlac.title = canFlac
      ? "FLAC — сжатый WAV без потерь (~50–55% размера)"
      : "FLAC-экспорт пока недоступен в этой сборке аудиодвижка"
  }
}

function updateLoopButton() {
  if (!dom.loop) return
  dom.loop.setAttribute("aria-pressed", String(state.loop))
  dom.loop.title = state.loop ? "Цикл включён — нажми, чтобы выключить" : "Повторять трек по кругу"
  dom.loop.setAttribute("aria-label", state.loop ? "Выключить повтор трека по кругу" : "Повторять трек по кругу")
}

async function handlePlayClick() {
  if (!engine || !audioAvailable || state.playPending) {
    if (!audioAvailable) toast("Web Audio недоступен: слушать трек в этом браузере не получится.", "error")
    return
  }
  if (engine.isPlaying) {
    pausePlayback()
    return
  }
  state.playPending = true
  updatePlayButton()
  const token = ++playToken
  try {
    await flushSync()
    await engine.play(state.score, getMix(state.project))
    if (token !== playToken) {
      // Пока запускались, пользователь нажал «Стоп» — не начинаем.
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
    updatePlayButton()
    startTick()
    ensurePlayheadVisible()
  } catch (error) {
    state.playing = false
    state.playPending = false
    updatePlayButton()
    updatePosition(readPosition())
    toast(`Не удалось включить звук: ${errMessage(error)}`, "error")
  }
}

function pausePlayback() {
  if (!engine) return
  try {
    engine.pause()
  } catch (error) {
    console.warn("[daw] pause failed", error)
  }
  state.playing = false
  state.playPending = false
  stopTick()
  updatePlayButton()
  updatePosition(readPosition())
}

function stopPlayback() {
  playToken += 1
  state.playing = false
  state.playPending = false
  stopTick()
  if (engine) {
    try {
      engine.stop()
    } catch (error) {
      console.warn("[daw] stop failed", error)
    }
  }
  updatePlayButton()
  updatePosition(0)
}

function startTick() {
  stopTick()
  const tick = () => {
    if (!state.playing) {
      rafId = 0
      return
    }
    updatePosition(readPosition())
    followPlayhead()
    rafId = requestAnimationFrame(tick)
  }
  rafId = requestAnimationFrame(tick)
}

/**
 * Во время воспроизведения мягко подтягивает сетку к бегунку, если он ушёл
 * за видимую область (актуально на телефоне и планшете). Если пользователь
 * сам трогает сетку (касание, колесо, клавиши) — на 4 секунды отстаём.
 */
function followPlayhead() {
  if (!state.playing || !dom.gridScroll) return
  if (Date.now() < state.followPausedUntil) return
  const layout = state.gridLayout
  if (!layout) return
  const scroller = dom.gridScroll
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
  if (maxScroll <= 0) return
  const trackLeft = scroller.scrollLeft + layout.labelW
  const trackRight = scroller.scrollLeft + scroller.clientWidth
  const visible = scroller.clientWidth - layout.labelW
  const sectionLeft = state.currentSectionX
  const sectionRight = state.currentSectionEndX
  if (!Number.isFinite(sectionLeft) || !Number.isFinite(sectionRight)) return
  let desired = scroller.scrollLeft
  if (sectionRight - sectionLeft <= visible + 1) {
    // Секция целиком помещается в видимую часть сетки — показываем её от начала.
    if (sectionLeft < trackLeft - 2 || sectionRight > trackRight + 2) desired = sectionLeft - layout.labelW
  } else {
    // Широкая секция: держим бегунок внутри видимой части.
    if (state.playheadX > trackRight - 22) desired = state.playheadX - scroller.clientWidth + 22
    else if (state.playheadX < trackLeft + 16) desired = state.playheadX - layout.labelW - 16
  }
  desired = clamp(desired, 0, maxScroll)
  const diff = desired - scroller.scrollLeft
  if (Math.abs(diff) < 0.6) return
  scroller.scrollLeft += diff * 0.16
}

function stopTick() {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
}

function handleEnded() {
  state.playing = false
  state.playPending = false
  stopTick()
  updatePlayButton()
  updatePosition(0)
  toast("Трек доиграл до конца. Можно послушать ещё раз или скачать WAV.", "info")
}

function handleEngineError(error) {
  console.warn("[daw] engine error", error)
  state.playing = false
  state.playPending = false
  stopTick()
  updatePlayButton()
  updatePosition(readPosition())
  toast(`Звук остановился: ${errMessage(error)}`, "error")
}

function handleLoopClick() {
  state.loop = !state.loop
  if (engine && audioAvailable) {
    try {
      engine.setLoop(state.loop)
    } catch (error) {
      console.warn("[daw] setLoop failed", error)
    }
  }
  updateLoopButton()
  toast(state.loop ? "Цикл включён: трек будет повторяться по кругу." : "Цикл выключен.", "info")
}

/* ------------------------------------------------------------------ */
/* Позиция, секция, playhead                                           */
/* ------------------------------------------------------------------ */

/**
 * v2.6: перемотка. DawEngine.seek сам различает stopped / paused / playing:
 *  • stopped/paused — запоминает позицию (play() затем стартует с неё);
 *  • playing — перезапускает партитуру с target (loop сохраняется, onEnded — нет).
 * Readout, playhead и range обновляются сразу; при игре tick продолжает работу.
 */
function seekToBeat(rawBeat) {
  if (!state.project || !state.score) return false
  const totalBeats = Number(state.score.totalBeats) || 0
  const target = clamp(Number(rawBeat) || 0, 0, totalBeats)
  if (engine) {
    try {
      engine.seek(target)
    } catch (error) {
      console.warn("[daw] seek failed", error)
      return false
    }
  }
  state.followPausedUntil = 0
  updatePosition(target)
  ensurePlayheadVisible()
  return true
}

function seekBy(delta) {
  return seekToBeat(readPosition() + (Number(delta) || 0))
}

function sectionAtBeat(beat) {
  const sections = state.score && Array.isArray(state.score.sections) ? state.score.sections : []
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index]
    if (beat < section.endBeat - 1e-9) return { section, index }
  }
  if (sections.length) return { section: sections[sections.length - 1], index: sections.length - 1 }
  return { section: null, index: -1 }
}

function updatePosition(rawBeat) {
  if (!state.project || !state.score) return
  const totalBeats = Number(state.score.totalBeats) || 0
  const totalBars = Number(state.score.totalBars) || state.project.sections.reduce((sum, item) => sum + item.bars, 0)
  const beat = clamp(Number(rawBeat) || 0, 0, totalBeats)
  const { section, index } = sectionAtBeat(beat)
  let seekBar = 1
  let seekStep = 1

  if (totalBeats > 0) {
    const b = Math.min(beat, totalBeats - 1e-4)
    const barIndex = Math.floor(b / 4 + 1e-7)
    const bar = barIndex + 1
    const withinBar = b - barIndex * 4
    const step = clamp(Math.floor(withinBar + 1e-6), 0, 3) + 1
    seekBar = bar
    seekStep = step
    dom.posMain.textContent = `Такт ${pad2(bar)} · доля ${step}`
    dom.posSub.textContent = `${pad2(bar)}.${step} / ${totalBars} ${barsWord(totalBars)}`
  } else {
    dom.posMain.textContent = "Такт 01 · доля 1"
    dom.posSub.textContent = `01.1 / ${totalBars} ${barsWord(totalBars)}`
  }

  // v2.6: range перемотки синхронизируется с позицией (stopped/paused/playing)
  // и получает человекочитаемый aria-valuetext «Такт N, доля M».
  if (dom.seek) {
    const max = Math.max(0, totalBeats)
    if (dom.seek.max !== String(max)) dom.seek.max = String(max)
    const rounded = clamp(Math.round(beat * 4) / 4, 0, max)
    if (Number(dom.seek.value) !== rounded) dom.seek.value = String(rounded)
    dom.seek.setAttribute("aria-valuetext", `Такт ${seekBar}, доля ${seekStep}`)
  }

  if (section && section.id !== state.currentSectionId) {
    state.currentSectionId = section.id
    dom.currentSection.textContent = `Секция ${index + 1} · ${section.label}`
    for (const wrap of dom.grid.querySelectorAll(".daw-sec-head-wrap")) {
      wrap.classList.toggle("is-current", wrap.dataset.section === section.id)
    }
  }

  // v2.5: подсветка звучащих сейчас клипов и заголовка активной секции.
  // Только позиционная логика: все клипы секции, чей диапазон покрывает playhead.
  applySoundingSection(state.playing ? (section ? section.id : null) : null)
  // v2.6: подсветка именно звучащих событий в мини-паттернах.
  applySoundingEvents(beat, section)

  const layout = state.gridLayout
  if (layout && Array.isArray(layout.widths) && layout.widths.length === (state.score.sections || []).length && section) {
    let x = layout.labelW
    for (let i = 0; i < index; i += 1) x += layout.widths[i]
    state.currentSectionX = x
    state.currentSectionEndX = x + layout.widths[index]
    const length = Math.max(1e-6, section.endBeat - section.startBeat)
    const fraction = clamp((beat - section.startBeat) / length, 0, 1)
    x += fraction * layout.widths[index]
    state.playheadX = x
  if (dom.playhead) dom.playhead.style.setProperty("--daw-playhead-x", `${x.toFixed(2)}px`)
  }
}

/**
 * v2.5: тёплая подсветка звучащей секции (класс .is-sounding на .daw-cell,
 * вложенном .daw-clip и .daw-sec-head-wrap). Вызывается из updatePosition в
 * существующем rAF-цикле позиции; меняет DOM только при смене секции/состояния.
 * При паузе, стопе, onEnded и ошибке state.playing=false → классы снимаются.
 */
function applySoundingSection(sectionId) {
  const target = sectionId || null
  if (state.soundingSectionId === target) return
  state.soundingSectionId = target
  state.soundingEventKey = ""
  if (!dom.grid) return
  for (const node of dom.grid.querySelectorAll(".is-sounding")) node.classList.remove("is-sounding")
  if (!target) return
  for (const wrap of dom.grid.querySelectorAll(".daw-sec-head-wrap")) {
    if (wrap.dataset.section === target) wrap.classList.add("is-sounding")
  }
  for (const cell of dom.grid.querySelectorAll(".daw-cell")) {
    if (cell.dataset.section !== target) continue
    cell.classList.add("is-sounding")
    const clip = cell.querySelector(".daw-clip")
    if (clip) clip.classList.add("is-sounding")
  }
}

/**
 * v2.6: подсветка именно звучащих событий в мини-паттернах (SVG) активной
 * секции. Окно как в «Песочнице»: drums — 0.25 доли, остальные — max(0.25, dur).
 * Считается в том же updatePosition; DOM меняется только при смене набора событий.
 */
function applySoundingEvents(beat, section) {
  if (!dom.grid) return
  let key = ""
  if (state.playing && section && state.project) {
    const local = beat - section.startBeat
    const pairs = []
    for (const track of TRACKS) {
      const data = getClipData(track.id, section.id)
      const events = data && Array.isArray(data.events) ? data.events : []
      for (let index = 0; index < events.length; index += 1) {
        const ev = events[index]
        if (!ev) continue
        const dur = track.id === "drums" || track.id === "perc" ? 0.25 : Math.max(0.25, Number(ev.dur) || 0.25)
        const start = Number(ev.beat) || 0
        if (local >= start - 1e-9 && local < start + dur - 1e-9) pairs.push(`${track.id}:${section.id}:${index}`)
      }
    }
    key = pairs.join("|")
  }
  if (state.soundingEventKey === key) return
  state.soundingEventKey = key
  const active = new Set(key ? key.split("|") : [])
  for (const clip of dom.grid.querySelectorAll(".daw-clip")) {
    const trackId = clip.dataset.track
    const sectionId = clip.dataset.section
    for (const shape of clip.querySelectorAll("[data-ev-index]")) {
      const on = active.has(`${trackId}:${sectionId}:${shape.getAttribute("data-ev-index")}`)
      if (shape.classList.contains("is-sounding") !== on) shape.classList.toggle("is-sounding", on)
    }
  }
}

function ensurePlayheadVisible() {
  const layout = state.gridLayout
  if (!layout || !dom.gridScroll) return
  const scroller = dom.gridScroll
  const x = state.playheadX
  const left = scroller.scrollLeft
  const right = left + scroller.clientWidth
  if (x < left + layout.labelW + 10 || x > right - 14) {
    const target = Math.max(0, x - layout.labelW - 14)
    try {
      if (typeof scroller.scrollTo === "function") {
        scroller.scrollTo({ left: target, behavior: prefersReducedMotion() ? "auto" : "smooth" })
      } else {
        scroller.scrollLeft = target
      }
    } catch {
      scroller.scrollLeft = target
    }
  }
}

function revealSelection() {
  const selection = state.selection
  const layout = state.gridLayout
  if (!selection || !layout || !dom.grid || !dom.gridScroll) return
  let node = null
  if (selection.kind === "clip") {
    node = dom.grid.querySelector(`.daw-clip[data-track="${selection.trackId}"][data-section="${selection.sectionId}"]`)
  } else {
    node = dom.grid.querySelector(`.daw-sec-head[data-section="${selection.sectionId}"]`)
  }
  if (!node) return
  const scroller = dom.gridScroll
  const gridRect = dom.grid.getBoundingClientRect()
  const rect = node.getBoundingClientRect()
  const left = rect.left - gridRect.left
  const right = rect.right - gridRect.left
  const viewLeft = scroller.scrollLeft + layout.labelW
  const viewRight = scroller.scrollLeft + scroller.clientWidth
  if (left < viewLeft + 2) scroller.scrollLeft = Math.max(0, left - layout.labelW - 4)
  else if (right > viewRight - 2) scroller.scrollLeft = Math.max(0, right - scroller.clientWidth + 8)
}

/* ------------------------------------------------------------------ */
/* Отрисовка: генератор, сетка, инспектор, формула                     */
/* ------------------------------------------------------------------ */

function renderTransportMeta() {
  if (!state.project) return
  const mix = getMix(state.project)
  const masterPct = Math.round(clamp(Number(mix.master) || 0, 0, 1) * 100)
  if (dom.master && document.activeElement !== dom.master) dom.master.value = String(masterPct)
  if (dom.masterOut) dom.masterOut.textContent = `${masterPct}%`
  updateLoopButton()
  updatePlayButton()
  updatePosition(readPosition())
}

function renderGenerator() {
  const project = state.project
  if (!project) return
  if (dom.styleSelect && dom.styleSelect.value !== project.style) dom.styleSelect.value = project.style
  if (dom.styleMeta) {
    const keyLabel = (KEYS[project.key] && KEYS[project.key].label) || project.key
    const scaleLabel = (SCALES[project.scale] && SCALES[project.scale].label) || project.scale
    const formLabel = (FORMS[project.form] && FORMS[project.form].label) || project.form
    dom.styleMeta.textContent = `${project.bpm} BPM · ${keyLabel} · ${scaleLabel} · ${formLabel}`
  }
  if (dom.form) {
    dom.form.value = project.form
    const hint = FORMS[project.form] && FORMS[project.form].hint
    if (hint) dom.form.title = hint
    else dom.form.removeAttribute("title")
  }
  if (dom.key) dom.key.value = project.key
  if (dom.scale) dom.scale.value = project.scale
  if (dom.bpm) dom.bpm.value = String(project.bpm)
  if (dom.bpmOut) dom.bpmOut.textContent = `${project.bpm} BPM`
  if (dom.seed && document.activeElement !== dom.seed) dom.seed.value = String(project.seed)
}

function layoutGrid() {
  const grid = dom.grid
  const project = state.project
  if (!grid || !project || !dom.gridScroll) return
  const styles = getComputedStyle(grid)
  const labelW = parseFloat(styles.getPropertyValue("--daw-label-w")) || 184
  const minCol = parseFloat(styles.getPropertyValue("--daw-min-col")) || 146
  const sections = project.sections
  const totalBars = sections.reduce((sum, section) => sum + (Number(section.bars) || 0), 0) || 1
  const viewport = dom.gridScroll.clientWidth || 0
  const available = Math.max(0, viewport - labelW)
  const extra = available - minCol * sections.length
  const widths = sections.map((section) => minCol + (extra > 0 ? extra * ((Number(section.bars) || 0) / totalBars) : 0))
  state.gridLayout = { labelW, widths }
  grid.style.gridTemplateColumns = `${labelW}px ${widths.map((width) => `${width.toFixed(2)}px`).join(" ")}`
  const contentWidth = labelW + widths.reduce((sum, width) => sum + width, 0)
  // Ширина самой сетки должна совпадать с шириной всех колонок: иначе sticky-
  // подписи дорожек «упираются» в правый край контейнера и уезжают при скролле
  // к дальним секциям (containing block sticky-элемента — эта сетка).
  grid.style.width = `${Math.max(viewport, contentWidth)}px`
  if (dom.swipeHint) dom.swipeHint.classList.toggle("is-visible", contentWidth > viewport + 1)
}

function fillSelect(select, entries) {
  if (!select) return
  select.replaceChildren(
    ...entries.map(([value, label]) => el("option", { value, text: label })),
  )
}

function buildStaticControls() {
  // Тембры: список строится из STYLES динамически (сейчас 8), без хардкода.
  fillSelect(
    dom.styleSelect,
    Object.entries(STYLES || {}).map(([styleId, style]) => [styleId, (style && style.label) || styleId]),
  )

  fillSelect(
    dom.form,
    Object.entries(FORMS || {}).map(([id, info]) => [id, (info && info.label) || id]),
  )
  fillSelect(
    dom.key,
    Object.entries(KEYS || {}).map(([id, info]) => [id, info && info.label ? `${info.label} (${id})` : id]),
  )
  fillSelect(
    dom.scale,
    Object.entries(SCALES || {}).map(([id, info]) => [id, (info && info.label) || id]),
  )
}

function buildSectionHeader(section, index) {
  const selected = state.selection.kind === "section" && state.selection.sectionId === section.id
  const energyPct = Math.round(clamp(Number(section.energy) || 0, 0, 1) * 100)
  const wrap = el("div", {
    class: `daw-sec-head-wrap${selected ? " is-selected" : ""}`,
    dataset: { section: section.id },
  })
  const main = el(
    "button",
    {
      type: "button",
      class: "daw-sec-head",
      dataset: { section: section.id },
      attrs: {
        "data-testid": "section-header",
        "aria-pressed": String(selected),
        "aria-label": `Секция ${index + 1}: ${section.label}, ${section.bars} ${barsWord(section.bars)}, энергия ${energyPct}%. Открыть инспектор секции`,
      },
    },
    [
      el("span", { class: "daw-sec-index", text: `Секция ${index + 1}` }),
      el("span", { class: "daw-sec-name", text: section.label }),
      el("span", { class: "daw-sec-meta" }, [
        el("span", { text: `${section.bars} ${barsWord(section.bars)}` }),
        el("span", { class: "daw-sec-energy" }, [
          el("span", { class: "daw-sec-energy-bar", attrs: { "aria-hidden": "true" } }, [
            el("b", { style: { width: `${energyPct}%` } }),
          ]),
          el("span", { text: `${energyPct}%` }),
        ]),
      ]),
    ],
  )
  main.addEventListener("click", () => selectSection(section.id))

  const dice = el(
    "button",
    {
      type: "button",
      class: "daw-iconbtn daw-sec-dice",
      dataset: { section: section.id },
      attrs: {
        "data-testid": "section-reroll",
        "aria-label": `Пересобрать секцию ${index + 1}: ${section.label}`,
        title: "Пересобрать секцию: новый тип, такты, энергия и новые сиды незаблокированных клипов",
      },
    },
    [icon("dice")],
  )
  dice.addEventListener("click", (event) => {
    event.stopPropagation()
    handleRerollSection(section.id, { focus: "grid" })
  })

  wrap.append(main, dice)
  return wrap
}

function buildTrackLabel(track, mix) {
  const muted = mix.muted.includes(track.id)
  const solo = mix.solo.includes(track.id)
  const volume = clamp(Number(mix.volumes[track.id] ?? track.defaultVolume) || 0, 0, 1)
  const pct = Math.round(volume * 100)
  const row = el("div", {
    class: `daw-track${muted ? " is-muted" : ""}${solo ? " is-solo" : ""}`,
    dataset: { track: track.id },
    style: { "--track-color": track.color, "--track-ink": lighten(track.color, 0.55) },
  })

  const muteBtn = el("button", {
    type: "button",
    class: "daw-ms daw-track-mute",
    attrs: {
      "data-testid": "track-mute",
      "aria-pressed": String(muted),
      "aria-label": `Заглушить дорожку «${track.label}» (M)`,
      title: `M — заглушить дорожку «${track.label}»`,
    },
    text: "M",
  })
  muteBtn.addEventListener("click", () => handleToggleMute(track.id))

  const soloBtn = el("button", {
    type: "button",
    class: "daw-ms daw-track-solo",
    attrs: {
      "data-testid": "track-solo",
      "aria-pressed": String(solo),
      "aria-label": `Солировать дорожку «${track.label}» (S)`,
      title: `S — солировать дорожку «${track.label}»`,
    },
    text: "S",
  })
  soloBtn.addEventListener("click", () => handleToggleSolo(track.id))

  const volInput = el("input", {
    type: "range",
    min: "0",
    max: "100",
    step: "1",
    value: String(pct),
    attrs: {
      "data-testid": "track-volume",
      "aria-label": `Громкость дорожки «${track.label}»`,
      title: `Громкость дорожки «${track.label}»`,
    },
  })
  const volOut = el("output", { attrs: { "aria-hidden": "true" }, text: `${pct}%` })
  volInput.addEventListener("input", () => handleTrackVolumeInput(track.id, volInput.value, volOut))
  volInput.addEventListener("change", () => flushSave())

  row.append(
    el("div", { class: "daw-track-top" }, [
      el("span", { class: "daw-track-dot", attrs: { "aria-hidden": "true" } }),
      el("span", { class: "daw-track-name", text: track.label }),
      el("span", { class: "daw-track-ms" }, [muteBtn, soloBtn]),
    ]),
    el("div", { class: "daw-track-vol" }, [volInput, volOut]),
  )
  return row
}

function buildClipCell(track, section, sectionIndex, mix, soloing) {
  const key = `${track.id}:${section.id}`
  const clip = state.project.clips[key]
  const data = getClipData(track.id, section.id) || { events: [], info: { algorithm: "", summary: "" } }
  const count = data.events.length
  const awake = section.energy >= track.minEnergy
  const selected = state.selection.kind === "clip" && state.selection.trackId === track.id && state.selection.sectionId === section.id
  const locked = !!(clip && clip.locked)
  const muted = mix.muted.includes(track.id)
  const mixOff = muted || (soloing && !mix.solo.includes(track.id))
  const energyPct = Math.round(clamp(Number(section.energy) || 0, 0, 1) * 100)
  const thrPct = Math.round(clamp(Number(track.minEnergy) || 0, 0, 1) * 100)

  const cell = el("div", {
    class: `daw-cell${awake ? "" : " is-sleeping"}${mixOff ? " is-mix-off" : ""}`,
    dataset: { track: track.id, section: section.id },
    style: {
      "--track-color": track.color,
      "--track-ink": lighten(track.color, 0.55),
      "--daw-beats": String((Number(section.bars) || 4) * 4),
    },
  })

  const sleepReason = awake ? "" : ` Спит: энергия секции ${energyPct}% ниже порога ${thrPct}%.`
  const clipLabel = `${track.label}, секция ${sectionIndex + 1} «${section.label}»: ${count} ${eventsWord(count)}, сид ${clip ? clip.seed : "—"}${awake ? "" : ", спит"}${locked ? ", под замком" : ""}. Открыть инспектор клипа`
  const clipButton = el("button", {
    type: "button",
    class: `daw-clip${selected ? " is-selected" : ""}`,
    dataset: { track: track.id, section: section.id },
    attrs: {
      "data-testid": "clip-cell",
      "aria-pressed": String(selected),
      "aria-label": clipLabel,
      title: `${track.label} · ${section.label}: ${count} ${eventsWord(count)}${awake ? "" : ". Спит"}. Сид клипа ${clip ? clip.seed : "—"}.${sleepReason}`,
    },
  })
  clipButton.append(buildPatternSvg(data.events, section.bars))
  clipButton.append(
    el(
      "span",
      { class: `daw-clip-foot${awake ? "" : " is-sleep"}`, attrs: { "aria-hidden": "true" } },
      awake ? [el("span", { text: `${count} ${eventsWord(count)}` })] : [icon("moon"), el("span", { text: "спит" })],
    ),
  )
  clipButton.addEventListener("click", () => selectClip(track.id, section.id))

  const lockButton = el(
    "button",
    {
      type: "button",
      class: `daw-iconbtn daw-clip-lock${locked ? " is-locked" : ""}`,
      dataset: { track: track.id, section: section.id },
      attrs: {
        "data-testid": "clip-lock",
        "aria-pressed": String(locked),
        "aria-label": locked ? `Разблокировать клип «${track.label} · ${section.label}»` : `Заблокировать клип «${track.label} · ${section.label}» от пакетной пересборки`,
        title: locked
          ? "Замок включён: сид защищён от «Пересобрать клипы» и «Пересобрать секцию». Нажми, чтобы снять."
          : "Замок защищает сид от «Пересобрать клипы» и «Пересобрать секцию». Кубик и ручной сид работают и под замком.",
      },
    },
    [icon(locked ? "lock" : "unlock")],
  )
  lockButton.addEventListener("click", (event) => {
    event.stopPropagation()
    handleToggleLock(track.id, section.id, { focus: "grid" })
  })

  const diceButton = el(
    "button",
    {
      type: "button",
      class: "daw-iconbtn daw-clip-dice",
      dataset: { track: track.id, section: section.id },
      attrs: {
        "data-testid": "clip-reroll",
        "aria-label": `Новый сид клипа «${track.label} · ${section.label}»`,
        title: "Кубик: новый сид клипа (работает и под замком)",
      },
    },
    [icon("dice")],
  )
  diceButton.addEventListener("click", (event) => {
    event.stopPropagation()
    handleRerollClip(track.id, section.id, { focus: "grid" })
  })

  cell.append(clipButton, lockButton, diceButton)
  return cell
}

function renderGrid() {
  const project = state.project
  if (!project || !dom.grid) return
  layoutGrid()
  const sections = project.sections
  const mix = getMix(project)
  const soloing = mix.solo.length > 0
  const fragment = document.createDocumentFragment()

  fragment.append(
    el("div", { class: "daw-corner", attrs: { "aria-hidden": "true" } }, [
      el("span", { class: "daw-corner-title", text: "Дорожки" }),
      el("span", { class: "daw-corner-sub", text: "M / S · громкость" }),
    ]),
  )
  sections.forEach((section, index) => fragment.append(buildSectionHeader(section, index)))
  for (const track of TRACKS) {
    fragment.append(buildTrackLabel(track, mix))
    sections.forEach((section, index) => fragment.append(buildClipCell(track, section, index, mix, soloing)))
  }
  const playhead = el("div", { class: "daw-playhead", attrs: { "aria-hidden": "true" } })
  dom.playhead = playhead
  fragment.append(playhead)

  dom.grid.replaceChildren(fragment)
  state.currentSectionId = null
  state.soundingSectionId = null
  state.soundingEventKey = ""
  updatePosition(readPosition())
}

function statusChip(text, on) {
  return el("span", { class: `daw-chip ${on ? "daw-chip-on" : "daw-chip-off"}`, text })
}

function clipChips(track, section, count, locked) {
  const awake = section.energy >= track.minEnergy
  const chips = [
    el("span", { class: `daw-chip ${awake ? "daw-chip-on" : "daw-chip-off"}`, text: awake ? "Звучит" : "Спит" }),
    el("span", { class: "daw-chip", text: `энергия ${Math.round(section.energy * 100)}%` }),
    el("span", { class: "daw-chip", text: `порог ${Math.round(track.minEnergy * 100)}%` }),
  ]
  if (locked) chips.push(el("span", { class: "daw-chip daw-chip-lock" }, [icon("lock"), el("span", { text: "под замком" })]))
  return chips
}

function sectionChips(section) {
  const active = TRACKS.filter((track) => section.energy >= track.minEnergy).length
  return [
    el("span", { class: `daw-chip ${active ? "daw-chip-on" : "daw-chip-off"}`, text: `Звучат ${active} из ${TRACKS.length} дорожек` }),
    el("span", { class: "daw-chip", text: `энергия ${Math.round(section.energy * 100)}%` }),
    el("span", { class: "daw-chip", text: `${section.bars} ${barsWord(section.bars)}` }),
  ]
}

function totalBarsNote(project) {
  const total = (project.sections || []).reduce((sum, section) => sum + (Number(section.bars) || 0), 0)
  if (total >= 16 && total <= 24) return ""
  return `Суммарно в треке ${total} ${barsWord(total)} — это вне рекомендуемых 16–24 тактов. Так тоже можно: трек будет просто ${total < 16 ? "короче" : "длиннее"} обычного.`
}

function sectionBarsTotal(project) {
  return (project.sections || []).reduce((sum, section) => sum + (Number(section.bars) || 0), 0)
}

function wouldBeBarsTotal(project, section, bars) {
  return sectionBarsTotal(project) - (Number(section.bars) || 0) + (Number(bars) || 0)
}

function barsBlockedReason(project, section, bars) {
  const total = wouldBeBarsTotal(project, section, bars)
  if (total > 32) return `Нельзя: суммарно получится ${total} тактов при лимите 32.`
  if (total < 8) return `Нельзя: суммарно получится ${total} тактов при минимуме 8.`
  return ""
}

function barsLimitHint(project, section) {
  const total = sectionBarsTotal(project)
  const blocked = [2, 4, 8].filter(
    (bars) => Number(bars) !== Number(section.bars) && barsBlockedReason(project, section, bars),
  )
  if (!blocked.length) return ""
  return `Суммарно уже ${total} ${barsWord(total)}: варианты, которые выйдут за 8–32 такта, недоступны.`
}

function buildThresholdRows(section) {
  const energyPct = Math.round(clamp(Number(section.energy) || 0, 0, 1) * 100)
  return TRACKS.map((track) => {
    const awake = section.energy >= track.minEnergy
    const data = getClipData(track.id, section.id)
    const count = data ? data.events.length : 0
    const thrPct = Math.round(clamp(Number(track.minEnergy) || 0, 0, 1) * 100)
    return el(
      "li",
      {
        class: `daw-thresh-row ${awake ? "is-on" : "is-off"}`,
        dataset: { track: track.id },
        style: { "--track-color": track.color },
      },
      [
        el("span", { class: "daw-thresh-name" }, [
          el("i", { class: "daw-track-dot", attrs: { "aria-hidden": "true" } }),
          el("span", { text: track.label }),
        ]),
        el("span", { class: "daw-thresh-state", text: awake ? "звучит" : "спит" }),
        el("span", { class: "daw-thresh-bar", attrs: { "aria-hidden": "true" } }, [
          el("i", { style: { width: `${thrPct}%` } }),
          el("b", { style: { left: `${energyPct}%` } }),
        ]),
        el("span", { class: "daw-thresh-meta", text: `порог ${thrPct}% · ${count} ${eventsWord(count)}` }),
      ],
    )
  })
}

function buildClipInspector(track, section, sectionIndex, clip) {
  const project = state.project
  const data = getClipData(track.id, section.id) || { events: [], info: { algorithm: "—", summary: "" } }
  const count = data.events.length
  const energyPct = Math.round(clamp(Number(section.energy) || 0, 0, 1) * 100)
  const thrPct = Math.round(clamp(Number(track.minEnergy) || 0, 0, 1) * 100)
  const awake = section.energy >= track.minEnergy
  const locked = !!clip.locked
  const root = el("div", {
    class: "daw-insp daw-insp-clip",
    style: {
      "--track-color": track.color,
      "--track-ink": lighten(track.color, 0.55),
      "--daw-beats": String((Number(section.bars) || 4) * 4),
    },
  })

  const preview = el("div", {
    class: "daw-preview",
    attrs: {
      "data-insp": "clip-preview",
      role: "img",
      "aria-label": `Паттерн клипа: ${count} ${eventsWord(count)}`,
    },
  })
  preview.append(buildPatternSvg(data.events, section.bars, { large: true }))

  const seedInput = el("input", {
    type: "number",
    id: "daw-clip-seed",
    class: "daw-input",
    min: "0",
    max: "999999",
    step: "1",
    value: String(clip.seed),
    attrs: {
      "data-testid": "clip-seed",
      "data-insp": "clip-seed-input",
      inputmode: "numeric",
      autocomplete: "off",
      "aria-label": "Сид клипа, целое число от 0 до 999999",
    },
  })
  seedInput.addEventListener("change", () => handleClipSeedChange(track.id, section.id, seedInput.value, seedInput))
  seedInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      handleClipSeedChange(track.id, section.id, seedInput.value, seedInput)
    }
  })

  const seedDice = el(
    "button",
    {
      type: "button",
      class: "daw-btn daw-btn-dice",
      attrs: {
        "data-testid": "clip-seed-dice",
        "aria-label": "Новый сид клипа",
        title: "Новый сид клипа (работает и под замком)",
      },
    },
    [icon("dice")],
  )
  seedDice.addEventListener("click", () => handleRerollClip(track.id, section.id, { focus: "seed-dice" }))

  const seedRow = el("div", { class: "daw-control" }, [
    el("label", { class: "daw-control-label", attrs: { for: "daw-clip-seed" } }, [
      el("span", { text: "Сид клипа" }),
      el("span", { class: "daw-hint", text: "кубик работает и под замком" }),
    ]),
    el("span", { class: "daw-seed-controls" }, [seedInput, seedDice]),
  ])

  function rangeControl(param, label, testId) {
    const value = clamp(Number(clip[param]) || 0, 0, 1)
    const pct = Math.round(value * 100)
    const id = `daw-clip-${param}`
    const input = el("input", {
      type: "range",
      id,
      min: "0",
      max: "100",
      step: "1",
      value: String(pct),
      attrs: {
        "data-testid": testId,
        "data-insp": `${param}-input`,
        "aria-label": `${label} клипа, от 0 до 100 процентов`,
      },
    })
    input.addEventListener("input", () => handleClipParamInput(param, input.value))
    input.addEventListener("change", () => requestSync(0))
    return el("div", { class: "daw-control" }, [
      el("label", { class: "daw-control-label", attrs: { for: id } }, [
        el("span", { text: label }),
        el("output", { attrs: { for: id, "data-insp": `${param}-out` }, text: `${pct}%` }),
      ]),
      input,
    ])
  }

  const rerollBtn = el(
    "button",
    {
      type: "button",
      class: "daw-btn daw-btn-primary",
      attrs: { "data-testid": "clip-reroll-inspector" },
    },
    [icon("dice"), el("span", { text: "Перегенерировать" })],
  )
  rerollBtn.addEventListener("click", () => handleRerollClip(track.id, section.id, { focus: "inspector" }))

  const lockBtn = el(
    "button",
    {
      type: "button",
      class: `daw-btn${locked ? " daw-btn-warn" : ""}`,
      attrs: { "data-testid": "clip-lock-inspector", "aria-pressed": String(locked) },
    },
    [icon(locked ? "unlock" : "lock"), el("span", { text: locked ? "Разблокировать" : "Заблокировать" })],
  )
  lockBtn.addEventListener("click", () => handleToggleLock(track.id, section.id, { focus: "inspector" }))

  root.append(
    el("p", { class: "daw-insp-kicker", text: "Выбран клип" }),
    el("h4", { class: "daw-insp-title" }, [
      el("span", { class: "daw-track-dot", attrs: { "aria-hidden": "true" } }),
      el("span", { text: `${track.label} · ${section.label}` }),
    ]),
    el("p", {
      class: "daw-insp-sub",
      text: `Дорожка «${track.label}» в секции ${sectionIndex + 1} из ${project.sections.length}. Клип хранит свой сид, плотность и вариацию и не зависит от соседей.`,
    }),
    el("div", { class: "daw-chips", attrs: { "data-insp": "clip-chips" } }, clipChips(track, section, count, locked)),
    preview,
    el("div", { class: "daw-clip-info" }, [
      el("div", { class: "daw-fact" }, [
        el("span", { class: "daw-fact-label", text: "Событий" }),
        el("span", { class: "daw-fact-value", attrs: { "data-insp": "clip-count" }, text: `${count} ${eventsWord(count)}` }),
      ]),
      el("div", { class: "daw-fact" }, [
        el("span", { class: "daw-fact-label", text: "Порог дорожки" }),
        el("span", { class: "daw-fact-value", text: `${thrPct}%` }),
      ]),
      el("div", { class: "daw-fact" }, [
        el("span", { class: "daw-fact-label", text: "Энергия секции" }),
        el("span", { class: "daw-fact-value", text: `${energyPct}%` }),
      ]),
    ]),
    el("div", { class: "daw-algo" }, [
      el("p", { class: "daw-algo-label", text: "Алгоритм" }),
      el("p", { class: "daw-algo-name", attrs: { "data-insp": "algo-name" }, text: data.info.algorithm || "—" }),
      el("p", { class: "daw-algo-summary", attrs: { "data-insp": "algo-summary" }, text: data.info.summary || "" }),
    ]),
  )

  if (!awake) {
    root.append(
      el("div", { class: "daw-sleep-note" }, [
        icon("moon"),
        el("p", {
          text: `Спит: энергия секции ${energyPct}% ниже порога дорожки ${thrPct}%. Открой инспектор секции (кликни по её заголовку) и подними энергию — события сразу попадут в партитуру.`,
        }),
      ]),
    )
  }

  root.append(
    el("div", { class: "daw-controls" }, [seedRow, el("div", { class: "daw-controls-row" }, [rangeControl("density", "Плотность", "clip-density"), rangeControl("variation", "Вариация", "clip-variation")])]),
    el("div", { class: "daw-insp-actions" }, [rerollBtn, lockBtn]),
    el("p", { class: "daw-insp-hint" }, [
      el("strong", { text: "Замок защищает сид" }),
      " только от «Пересобрать клипы» и «Пересобрать секцию». Кубик, ручной сид, плотность и вариация — явные действия: они работают и под замком.",
    ]),
  )
  return root
}

function allowedSectionTypes(index, count, currentType) {
  if (index === 0) return ["intro"]
  if (index === count - 1) return ["outro"]
  const list = ["verse", "build", "chorus", "bridge"]
  if (currentType && !list.includes(currentType) && SECTION_TYPES[currentType]) list.push(currentType)
  return list
}

function buildSectionInspector(section, sectionIndex) {
  const project = state.project
  const count = project.sections.length
  const allowed = allowedSectionTypes(sectionIndex, count, section.type)
  const energyPct = Math.round(clamp(Number(section.energy) || 0, 0, 1) * 100)
  const root = el("div", { class: "daw-insp daw-insp-section" })

  const typeSelect = el("select", {
    id: "daw-sec-type",
    class: "daw-input daw-select",
    attrs: { "data-testid": "section-type", "data-insp": "section-type", "aria-label": "Тип секции" },
  })
  for (const typeId of allowed) {
    typeSelect.append(el("option", { value: typeId, text: (SECTION_TYPES[typeId] && SECTION_TYPES[typeId].label) || typeId }))
  }
  typeSelect.value = section.type
  typeSelect.addEventListener("change", () => handleSectionTypeChange(typeSelect.value))

  const barsGroup = el("div", {
    class: "daw-bars",
    attrs: { role: "group", "aria-label": "Длина секции в тактах" },
  })
  for (const bars of [2, 4, 8]) {
    const blocked = barsBlockedReason(project, section, bars)
    const button = el("button", {
      type: "button",
      disabled: !!blocked,
      attrs: {
        "data-testid": "section-bars",
        "data-bars": String(bars),
        "aria-pressed": String(section.bars === bars),
        "aria-label": blocked ? `${bars} ${barsWord(bars)}. ${blocked}` : `${bars} ${barsWord(bars)}`,
        title: blocked || `${bars} ${barsWord(bars)}`,
      },
      text: String(bars),
    })
    button.addEventListener("click", () => handleSectionBarsChange(bars))
    barsGroup.append(button)
  }
  const barsHintText = barsLimitHint(project, section)
  const barsHint = el("span", { class: "daw-hint", attrs: { "data-insp": "bars-hint" }, text: barsHintText })
  if (!barsHintText) barsHint.hidden = true

  const energyInput = el("input", {
    type: "range",
    id: "daw-sec-energy",
    min: "0",
    max: "100",
    step: "1",
    value: String(energyPct),
    attrs: {
      "data-testid": "energy",
      "data-insp": "energy-input",
      "aria-label": "Энергия секции, от 0 до 100 процентов",
    },
  })
  energyInput.addEventListener("input", () => handleSectionEnergyInput(energyInput.value))
  energyInput.addEventListener("change", () => requestSync(0))

  const threshList = el("ul", {
    class: "daw-thresh",
    attrs: { "data-insp": "thresh-list", "aria-label": "Дорожки, их пороги и энергия секции" },
  })
  threshList.append(...buildThresholdRows(section))

  const rerollBtn = el(
    "button",
    {
      type: "button",
      class: "daw-btn",
      attrs: { "data-testid": "section-reroll-inspector" },
    },
    [icon("dice"), el("span", { text: "Пересобрать секцию" })],
  )
  rerollBtn.addEventListener("click", () => handleRerollSection(section.id, { focus: "inspector" }))

  root.append(
    el("p", { class: "daw-insp-kicker is-section", text: "Выбрана секция" }),
    el("h4", { class: "daw-insp-title" }, [el("span", { attrs: { "data-insp": "title-text" }, text: `Секция ${sectionIndex + 1} · ${section.label}` })]),
    el("p", {
      class: "daw-insp-sub",
      text: `Секция ${sectionIndex + 1} из ${count}. Тип, такты и энергия применяются сразу; клипы при этом не пересоздаются.`,
    }),
    el("div", { class: "daw-chips", attrs: { "data-insp": "section-chips" } }, sectionChips(section)),
    el("div", { class: "daw-sec-controls" }, [
      el("label", { class: "daw-control", attrs: { for: "daw-sec-type" } }, [
        el("span", { class: "daw-control-label" }, [el("span", { text: "Тип секции" })]),
        typeSelect,
      ]),
      el("div", { class: "daw-control" }, [
        el("span", { class: "daw-control-label" }, [el("span", { text: "Такты" })]),
        barsGroup,
        barsHint,
      ]),
    ]),
    el("div", { class: "daw-energy-box" }, [
      el("label", { class: "daw-energy-head", attrs: { for: "daw-sec-energy" } }, [
        el("span", { text: "Энергия секции" }),
        el("output", { attrs: { for: "daw-sec-energy", "data-insp": "energy-out" }, text: `${energyPct}%` }),
      ]),
      energyInput,
      el("div", { class: "daw-energy-scale", attrs: { "aria-hidden": "true" } }, [
        el("span", { text: "0% — только гармония" }),
        el("span", { text: "100% — все слои" }),
      ]),
    ]),
    (() => {
      const note = totalBarsNote(project)
      const node = el("p", { class: "daw-total-note", attrs: { "data-insp": "total-note" }, text: note })
      if (!note) node.hidden = true
      return node
    })(),
    threshList,
    el("p", { class: "daw-thresh-legend", text: "Полоса — порог дорожки, белая метка — энергия секции. События спящих дорожек не попадают в партитуру." }),
    el("div", { class: "daw-insp-actions" }, [rerollBtn]),
    el("p", { class: "daw-insp-hint" }, [
      el("strong", { text: "Энергия — это состав аранжировки, а не громкость." }),
      " Дорожка звучит, если её порог не выше энергии секции. Замки защищают сиды клипов от пересборки секции.",
    ]),
  )
  return root
}

function renderInspector() {
  const project = state.project
  if (!project || !dom.inspectorBody) return
  const selection = state.selection
  if (selection.kind === "clip") {
    const track = TRACK_BY_ID.get(selection.trackId)
    const sectionIndex = project.sections.findIndex((section) => section.id === selection.sectionId)
    const section = project.sections[sectionIndex]
    const clip = project.clips[`${selection.trackId}:${selection.sectionId}`]
    if (!track || !section || !clip) {
      state.selection = pickDefaultSelection(project)
      renderInspector()
      return
    }
    dom.inspectorBody.replaceChildren(buildClipInspector(track, section, sectionIndex, clip))
  } else {
    const sectionIndex = project.sections.findIndex((section) => section.id === selection.sectionId)
    const section = project.sections[sectionIndex]
    if (!section) {
      state.selection = pickDefaultSelection(project)
      renderInspector()
      return
    }
    dom.inspectorBody.replaceChildren(buildSectionInspector(section, sectionIndex))
  }
}

/**
 * Точечное обновление открытого инспектора после изменения параметров его же
 * ползунками/полями: сам DOM не пересобирается, поэтому фокус и перетаскивание
 * не теряются.
 */
function refreshInspectorLive() {
  const project = state.project
  const selection = state.selection
  if (!project || !dom.inspectorBody) return
  const q = (name) => dom.inspectorBody.querySelector(`[data-insp="${name}"]`)

  if (selection.kind === "clip") {
    const track = TRACK_BY_ID.get(selection.trackId)
    const section = project.sections.find((item) => item.id === selection.sectionId)
    const clip = project.clips[`${selection.trackId}:${selection.sectionId}`]
    if (!track || !section || !clip) return
    const data = getClipData(selection.trackId, selection.sectionId) || { events: [], info: { algorithm: "—", summary: "" } }
    const count = data.events.length
    const chips = q("clip-chips")
    if (chips) chips.replaceChildren(...clipChips(track, section, count, !!clip.locked))
    const preview = q("clip-preview")
    if (preview) {
      preview.replaceChildren(buildPatternSvg(data.events, section.bars, { large: true }))
      preview.setAttribute("aria-label", `Паттерн клипа: ${count} ${eventsWord(count)}`)
    }
    const countEl = q("clip-count")
    if (countEl) countEl.textContent = `${count} ${eventsWord(count)}`
    const algoName = q("algo-name")
    if (algoName) algoName.textContent = data.info.algorithm || "—"
    const algoSummary = q("algo-summary")
    if (algoSummary) algoSummary.textContent = data.info.summary || ""
    const densityValue = Math.round(clamp(Number(clip.density) || 0, 0, 1) * 100)
    const variationValue = Math.round(clamp(Number(clip.variation) || 0, 0, 1) * 100)
    const densityInput = q("density-input")
    if (densityInput) densityInput.value = String(densityValue)
    const variationInput = q("variation-input")
    if (variationInput) variationInput.value = String(variationValue)
    const densityOut = q("density-out")
    if (densityOut) densityOut.textContent = `${densityValue}%`
    const variationOut = q("variation-out")
    if (variationOut) variationOut.textContent = `${variationValue}%`
    const seedInput = q("clip-seed-input")
    if (seedInput && document.activeElement !== seedInput) seedInput.value = String(clip.seed)
    return
  }

  const sectionIndex = project.sections.findIndex((item) => item.id === selection.sectionId)
  const section = project.sections[sectionIndex]
  if (!section) return
  const title = q("title-text")
  if (title) title.textContent = `Секция ${sectionIndex + 1} · ${section.label}`
  const chips = q("section-chips")
  if (chips) chips.replaceChildren(...sectionChips(section))
  const energyValue = Math.round(clamp(Number(section.energy) || 0, 0, 1) * 100)
  const energyInput = q("energy-input")
  if (energyInput) energyInput.value = String(energyValue)
  const energyOut = q("energy-out")
  if (energyOut) energyOut.textContent = `${energyValue}%`
  const totalNote = q("total-note")
  if (totalNote) {
    const text = totalBarsNote(project)
    totalNote.textContent = text
    totalNote.hidden = !text
  }
  const typeSelect = q("section-type")
  if (typeSelect) typeSelect.value = section.type
  for (const button of dom.inspectorBody.querySelectorAll("[data-bars]")) {
    const bars = Number(button.dataset.bars)
    const blocked = barsBlockedReason(project, section, bars)
    button.disabled = !!blocked
    button.setAttribute("aria-pressed", String(bars === section.bars))
    button.setAttribute("aria-label", blocked ? `${bars} ${barsWord(bars)}. ${blocked}` : `${bars} ${barsWord(bars)}`)
    button.title = blocked || `${bars} ${barsWord(bars)}`
  }
  const barsHint = q("bars-hint")
  if (barsHint) {
    const hintText = barsLimitHint(project, section)
    barsHint.textContent = hintText
    barsHint.hidden = !hintText
  }
  const threshList = q("thresh-list")
  if (threshList) threshList.replaceChildren(...buildThresholdRows(section))
}

function renderFormula() {
  const project = state.project
  const selection = state.selection
  if (!project || !dom.formula) return
  const fragment = document.createDocumentFragment()

  if (selection.kind === "clip") {
    const track = TRACK_BY_ID.get(selection.trackId)
    const sectionIndex = project.sections.findIndex((item) => item.id === selection.sectionId)
    const section = project.sections[sectionIndex]
    const clip = project.clips[`${selection.trackId}:${selection.sectionId}`]
    if (!track || !section || !clip) {
      dom.formula.replaceChildren()
      return
    }
    const data = getClipData(selection.trackId, selection.sectionId) || { events: [], info: { algorithm: "—", summary: "" } }
    const count = data.events.length
    const wake = section.energy >= track.minEnergy
    fragment.append(
      el("p", { class: "daw-f-title", text: "Формула клипа" }),
      el("p", {}, [
        span("daw-f-key", "seed"),
        ` ${clip.seed} · `,
        span("daw-f-key", "density"),
        ` ${Number(clip.density).toFixed(2)} · `,
        span("daw-f-key", "variation"),
        ` ${Number(clip.variation).toFixed(2)}`,
      ]),
      el("p", {}, [
        span("daw-f-fn", "generateClip"),
        `(${track.id}, ${section.id}) → `,
        span("daw-f-key", "алгоритм"),
        ` «${data.info.algorithm || "—"}»`,
      ]),
      el("p", {}, [
        span("daw-f-key", "событий"),
        `: ${count} · `,
        span("daw-f-key", "порог"),
        ` ${Number(track.minEnergy).toFixed(2)} · `,
        span("daw-f-key", "энергия"),
        ` ${Number(section.energy).toFixed(2)} → `,
        span(wake ? "daw-f-on" : "daw-f-off", wake ? "звучит" : "спит"),
      ]),
    )
    if (data.info.summary) {
      fragment.append(el("p", { class: "daw-f-note" }, [el("strong", { text: "Результат: " }), data.info.summary]))
    }
  } else {
    const sectionIndex = project.sections.findIndex((item) => item.id === selection.sectionId)
    const section = project.sections[sectionIndex]
    if (!section) {
      dom.formula.replaceChildren()
      return
    }
    const onTracks = TRACKS.filter((track) => section.energy >= track.minEnergy)
    const offTracks = TRACKS.filter((track) => section.energy < track.minEnergy)
    const compiled = state.score && Array.isArray(state.score.events) ? state.score.events : []
    const count = compiled.reduce((sum, ev) => sum + (ev.sectionId === section.id ? 1 : 0), 0)
    const describe = (track) => `${track.label} ${Number(track.minEnergy).toFixed(2)}`
    fragment.append(
      el("p", { class: "daw-f-title", text: "Формула секции" }),
      el("p", {}, [
        span("daw-f-key", "type"),
        ` ${section.type} · `,
        span("daw-f-key", "bars"),
        ` ${section.bars} · `,
        span("daw-f-key", "energy"),
        ` ${Number(section.energy).toFixed(2)}`,
      ]),
      el("p", {}, [span("daw-f-key", "звучат"), `: ${onTracks.length ? onTracks.map(describe).join(" · ") : "—"}`]),
      el("p", {}, [span("daw-f-key", "спят"), `: ${offTracks.length ? offTracks.map(describe).join(" · ") : "—"}`]),
      el("p", {}, [span("daw-f-key", "событий"), ` в партитуре: ${count}`]),
      el("p", { class: "daw-f-note" }, [
        el("strong", { text: "Итог: " }),
        `${section.label}, ${section.bars} ${barsWord(section.bars)}, звучат ${onTracks.length} из ${TRACKS.length} дорожек. Дорожка звучит, если её порог не выше энергии секции.`,
      ]),
    )
  }
  // v2.8: подсказка выбранной формы (из FORMS[form].hint — теперь 9 форм).
  const currentForm = state.project ? FORMS[state.project.form] : null
  if (currentForm && currentForm.hint) {
    fragment.append(
      el("p", { class: "daw-f-note daw-f-form", attrs: { "data-insp": "form-hint" } }, [
        el("strong", { text: `Форма «${currentForm.label}»: ` }),
        currentForm.hint,
      ]),
    )
  }
  dom.formula.replaceChildren(fragment)
}

function renderAll() {
  if (!state.project) return
  renderGenerator()
  renderGrid()
  renderInspector()
  renderFormula()
  renderTransportMeta()
}

/**
 * Единая точка применения нового проекта: обновляет кэш, партитуру, DOM,
 * автосохранение и (при необходимости) синхронизирует звук.
 */
function applyProject(next, options = {}) {
  if (!next) return
  const {
    selection = state.selection,
    sync = true,
    syncDelay = 0,
    save = true,
    grid = true,
    inspector = true,
    formula = true,
    generator = true,
  } = options
  let score
  try {
    score = compileScore(next)
  } catch (error) {
    console.error("[daw] compileScore failed", error)
    toast(`Не удалось пересобрать партитуру: ${errMessage(error)}`, "error")
    return
  }
  state.project = next
  state.selection = ensureSelection(next, selection)
  state.score = score
  if (generator) renderGenerator()
  if (grid) renderGrid()
  if (inspector) renderInspector()
  else refreshInspectorLive()
  if (formula) renderFormula()
  renderTransportMeta()
  if (save) scheduleSave()
  if (sync) requestSync(syncDelay)
}

/* ------------------------------------------------------------------ */
/* Выбор клипа / секции                                                */
/* ------------------------------------------------------------------ */

function updateSelectionUi() {
  const selection = state.selection
  if (!state.project || !dom.grid) return
  for (const button of dom.grid.querySelectorAll('[data-testid="clip-cell"]')) {
    const active = selection.kind === "clip" && button.dataset.track === selection.trackId && button.dataset.section === selection.sectionId
    button.classList.toggle("is-selected", active)
    button.setAttribute("aria-pressed", String(active))
  }
  for (const button of dom.grid.querySelectorAll('[data-testid="section-header"]')) {
    const active = selection.kind === "section" && button.dataset.section === selection.sectionId
    button.setAttribute("aria-pressed", String(active))
    const wrap = button.closest(".daw-sec-head-wrap")
    if (wrap) wrap.classList.toggle("is-selected", active)
  }
}

function selectClip(trackId, sectionId) {
  if (!state.project || !TRACK_BY_ID.has(trackId) || !state.project.clips[`${trackId}:${sectionId}`]) return
  const selection = { kind: "clip", trackId, sectionId }
  if (
    state.selection.kind === selection.kind &&
    state.selection.trackId === selection.trackId &&
    state.selection.sectionId === selection.sectionId
  ) {
    return
  }
  state.selection = selection
  updateSelectionUi()
  renderInspector()
  renderFormula()
}

function selectSection(sectionId) {
  if (!state.project || !state.project.sections.some((section) => section.id === sectionId)) return
  const selection = { kind: "section", sectionId }
  if (state.selection.kind === "section" && state.selection.sectionId === sectionId) return
  state.selection = selection
  updateSelectionUi()
  renderInspector()
  renderFormula()
}

function focusGridControl(testId, trackId, sectionId) {
  requestAnimationFrame(() => {
    if (!dom.grid) return
    for (const node of dom.grid.querySelectorAll(`[data-testid="${testId}"]`)) {
      if (trackId !== undefined && trackId !== null && node.dataset.track !== trackId) continue
      if (sectionId !== undefined && sectionId !== null && node.dataset.section !== sectionId) continue
      try {
        node.focus({ preventScroll: true })
      } catch {
        node.focus()
      }
      return
    }
  })
}

function focusInspector(testId) {
  requestAnimationFrame(() => {
    if (!dom.inspectorBody) return
    const node = dom.inspectorBody.querySelector(`[data-testid="${testId}"]`)
    if (node && !node.disabled) {
      try {
        node.focus({ preventScroll: true })
      } catch {
        node.focus()
      }
    }
  })
}

/* ------------------------------------------------------------------ */
/* Обработчики: структура, стиль, форма, сид, BPM                      */
/* ------------------------------------------------------------------ */

function applyStructure(seed, note = "") {
  const previous = state.project
  let next
  try {
    next = regenerateStructure(previous, { seed, form: previous.form })
  } catch (error) {
    console.error("[daw] regenerateStructure failed", error)
    toast(`Не удалось пересобрать структуру: ${errMessage(error)}`, "error")
    return
  }
  state.selection = pickDefaultSelection(next)
  applyProject(next, { selection: state.selection })
  if (dom.seed) dom.seed.value = String(next.seed)
  if (dom.gridScroll) dom.gridScroll.scrollLeft = 0
  revealSelection()
  const formLabel = (FORMS[next.form] && FORMS[next.form].label) || next.form
  toast(
    `${note ? `${note} ` : ""}Структура пересобрана: сид ${next.seed}, форма «${formLabel}», ${next.sections.length} секций. Замки, плотность и вариация сброшены; микс сохранён.`,
    "success",
  )
}

function handleGenerate() {
  const parsed = parseSeed(dom.seed && dom.seed.value)
  const seed = parsed === null ? state.project.seed : parsed
  if (dom.seed) dom.seed.value = String(seed)
  applyStructure(seed)
}

function handleSeedChange() {
  const parsed = parseSeed(dom.seed && dom.seed.value)
  if (parsed === null) {
    if (dom.seed) dom.seed.value = String(state.project.seed)
    toast("Сид — целое число от 0 до 999999. Оставили текущий.", "info")
    return
  }
  if (parsed === state.project.seed) {
    if (dom.seed) dom.seed.value = String(parsed)
    return
  }
  if (dom.seed) dom.seed.value = String(parsed)
  applyStructure(parsed)
}

function handleNewSeed() {
  let candidate = null
  try {
    if (typeof newSeed === "function") candidate = Number(newSeed())
  } catch (error) {
    candidate = null
  }
  if (!Number.isFinite(candidate)) candidate = Math.floor(Math.random() * 1000000)
  let seed = clamp(Math.trunc(candidate), 0, 999999)
  if (seed === state.project.seed) seed = (seed + 7919) % 1000000
  if (dom.seed) dom.seed.value = String(seed)
  applyStructure(seed, "Кубик брошен.")
}

function handleStyleChange(styleId) {
  const style = STYLES[styleId]
  if (!style || styleId === state.project.style) return
  let next
  try {
    next = setStyle(state.project, styleId)
  } catch (error) {
    console.error("[daw] setStyle failed", error)
    if (dom.styleSelect) dom.styleSelect.value = state.project.style
    toast(`Не удалось сменить тембр: ${errMessage(error)}`, "error")
    return
  }
  applyProject(next, { selection: state.selection })
  toast(
    `Тембр: «${style.label || styleId}». Тональность, лад и темп выставлены по умолчанию тембра; секции, сиды клипов и микшер сохранены.`,
    "success",
  )
}

function handleFormChange(formId) {
  const previous = state.project
  if (!FORMS[formId] || formId === previous.form) return
  let next
  try {
    next = setForm(previous, formId)
    next = regenerateStructure(next, { seed: previous.seed, form: formId })
  } catch (error) {
    console.error("[daw] form change failed", error)
    toast(`Не удалось сменить форму: ${errMessage(error)}`, "error")
    return
  }
  state.selection = pickDefaultSelection(next)
  applyProject(next, { selection: state.selection })
  if (dom.seed) dom.seed.value = String(next.seed)
  if (dom.gridScroll) dom.gridScroll.scrollLeft = 0
  revealSelection()
  toast(
    `Форма «${FORMS[formId].label}»: структура и клипы пересобраны под сид ${next.seed}. Замки, плотность и вариация сброшены; микс сохранён.`,
    "success",
  )
}

function handleKeyChange(keyId) {
  if (!KEYS[keyId] || keyId === state.project.key) return
  let next
  try {
    next = setKey(state.project, keyId)
  } catch (error) {
    console.error("[daw] setKey failed", error)
    toast(`Не удалось сменить тональность: ${errMessage(error)}`, "error")
    return
  }
  applyProject(next, { selection: state.selection })
}

function handleScaleChange(scaleId) {
  if (!SCALES[scaleId] || scaleId === state.project.scale) return
  let next
  try {
    next = setScale(state.project, scaleId)
  } catch (error) {
    console.error("[daw] setScale failed", error)
    toast(`Не удалось сменить лад: ${errMessage(error)}`, "error")
    return
  }
  applyProject(next, { selection: state.selection })
}

function handleBpmInput(raw) {
  const value = clamp(Math.round(Number(raw) || 0), 72, 150)
  const next = setBpm(state.project, value)
  applyProject(next, { selection: state.selection, grid: false, inspector: false, syncDelay: 60 })
}

function handleBpmChange() {
  requestSync(0)
  flushSave()
}

function handleRerollAll() {
  const previous = state.project
  const clips = Object.values(previous.clips || {})
  const unlocked = clips.filter((clip) => !clip.locked).length
  const locked = clips.length - unlocked
  let next
  try {
    next = regenerateAllClips(previous)
  } catch (error) {
    console.error("[daw] regenerateAllClips failed", error)
    toast(`Не удалось пересобрать клипы: ${errMessage(error)}`, "error")
    return
  }
  applyProject(next, { selection: state.selection })
  if (unlocked === 0) {
    toast(`Все ${clips.length} клипов под замком — пересобирать нечего. Сними замок хотя бы с одного.`, "info")
  } else {
    toast(`Пересобрано клипов: ${unlocked}. Защищено замком: ${locked}. Структура, плотность и вариация сохранены.`, "success")
  }
}

function handleReset() {
  const previous = state.project
  const confirmed = window.confirm(
    "Сбросить проект? Секции, клипы и замки будут заменены заготовкой выбранного тембра. Громкость, микшер, мастер и выбранный тембр сохранятся. Это действие нельзя отменить.",
  )
  if (!confirmed) return
  stopPlayback()
  playToken += 1
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch (error) {
    console.warn("[daw] localStorage remove failed", error)
  }
  let next
  try {
    // resetProject из model.js: новая заготовка выбранного тембра, прежний
    // микс (громкости дорожек, mute/solo и мастер) переносится без изменений.
    next = resetProject(previous)
    // Страховка на случай старой модели без сохранения тембра: сброс обязан
    // оставить выбранный тембр и его ключ/лад/темп. Со свежей model.js ветка не срабатывает.
    if (next.style !== previous.style && STYLES[previous.style]) next = setStyle(next, previous.style)
  } catch (error) {
    console.error("[daw] reset project failed", error)
    toast(`Не удалось сбросить проект: ${errMessage(error)}`, "error")
    return
  }
  clipCache = new Map()
  state.loop = false
  if (engine && audioAvailable) {
    try {
      engine.setLoop(false)
    } catch (error) {
      console.warn("[daw] setLoop failed", error)
    }
  }
  state.selection = pickDefaultSelection(next)
  applyProject(next, { selection: state.selection })
  // Синхронизируем мастер, громкости дорожек и M/S после сброса: микс
  // сохраняется, поэтому UI должен показать именно его, а не дефолтные 85%.
  syncMixUi(getMix(next))
  if (dom.seed) dom.seed.value = String(next.seed)
  if (dom.gridScroll) dom.gridScroll.scrollLeft = 0
  revealSelection()
  updateLoopButton()
  const styleLabel = (STYLES[next.style] && STYLES[next.style].label) || next.style
  const formLabel = (FORMS[next.form] && FORMS[next.form].label) || next.form
  toast(
    `Проект сброшен: основа «${styleLabel}», форма «${formLabel}», сид ${next.seed}. Громкость, микшер, мастер и выбранный тембр сохранены.`,
    "info",
  )
}

/* ------------------------------------------------------------------ */
/* Обработчики: клипы                                                  */
/* ------------------------------------------------------------------ */

function handleRerollClip(trackId, sectionId, options = {}) {
  const previous = state.project
  const key = `${trackId}:${sectionId}`
  const track = TRACK_BY_ID.get(trackId)
  const section = previous.sections.find((item) => item.id === sectionId)
  const oldClip = previous.clips[key]
  if (!track || !section || !oldClip) return
  const wasLocked = !!oldClip.locked
  let next
  try {
    next = rerollClip(previous, trackId, sectionId)
  } catch (error) {
    console.error("[daw] rerollClip failed", error)
    toast(`Не удалось перегенерировать клип: ${errMessage(error)}`, "error")
    return
  }
  const freshClip = next.clips[key]
  state.selection = { kind: "clip", trackId, sectionId }
  applyProject(next, { selection: state.selection })
  const newSeedValue = freshClip ? freshClip.seed : oldClip.seed
  if (wasLocked) {
    toast(`Клип под замком: сид изменён явным действием — «${track.label} · ${section.label}» → ${newSeedValue}. Замок остался включён.`, "info")
  } else {
    toast(`Клип «${track.label} · ${section.label}» перегенерирован: новый сид ${newSeedValue}.`, "success")
  }
  if (options.focus === "grid") focusGridControl("clip-reroll", trackId, sectionId)
  else if (options.focus === "seed-dice") focusInspector("clip-seed-dice")
  else if (options.focus === "inspector") focusInspector("clip-reroll-inspector")
}

function handleToggleLock(trackId, sectionId, options = {}) {
  const previous = state.project
  const key = `${trackId}:${sectionId}`
  const oldClip = previous.clips[key]
  if (!oldClip) return
  const locked = !oldClip.locked
  let next
  try {
    next = setClipLocked(previous, trackId, sectionId, locked)
  } catch (error) {
    console.error("[daw] setClipLocked failed", error)
    toast(`Не удалось переключить замок: ${errMessage(error)}`, "error")
    return
  }
  applyProject(next, { selection: state.selection, sync: false })
  if (locked) {
    toast("Клип под замком: сид защищён от «Пересобрать клипы» и «Пересобрать секцию». Кубик и ручные правки работают.", "info")
  } else {
    toast("Замок снят: клип снова участвует в общей пересборке.", "success")
  }
  if (options.focus === "grid") focusGridControl("clip-lock", trackId, sectionId)
  else if (options.focus === "inspector") focusInspector("clip-lock-inspector")
}

function handleClipSeedChange(trackId, sectionId, raw, inputNode) {
  const previous = state.project
  const key = `${trackId}:${sectionId}`
  const clip = previous.clips[key]
  if (!clip) return
  const parsed = parseSeed(raw)
  const seed = parsed === null ? clip.seed : parsed
  if (seed === clip.seed) {
    if (inputNode) inputNode.value = String(clip.seed)
    if (parsed === null) toast("Сид — целое число от 0 до 999999. Оставили прежний.", "info")
    return
  }
  let next
  try {
    next = setClipParams(previous, trackId, sectionId, { seed })
  } catch (error) {
    console.error("[daw] setClipParams(seed) failed", error)
    toast(`Не удалось изменить сид: ${errMessage(error)}`, "error")
    return
  }
  const applied = next.clips[key] ? next.clips[key].seed : clip.seed
  applyProject(next, { selection: { kind: "clip", trackId, sectionId }, inspector: false })
  if (inputNode) inputNode.value = String(applied)
  else {
    const node = dom.inspectorBody.querySelector('[data-insp="clip-seed-input"]')
    if (node) node.value = String(applied)
  }
  if (parsed === null) toast("Сид — целое число от 0 до 999999. Оставили прежний.", "info")
  else toast(`Сид клипа изменён вручную: ${applied}.`, "success")
}

function handleClipParamInput(param, raw) {
  const selection = state.selection
  if (selection.kind !== "clip") return
  const value = clamp(Number(raw) / 100, 0, 1)
  if (!Number.isFinite(value)) return
  let next
  try {
    next = setClipParams(state.project, selection.trackId, selection.sectionId, { [param]: value })
  } catch (error) {
    console.error("[daw] setClipParams failed", error)
    toast(`Не удалось изменить параметр клипа: ${errMessage(error)}`, "error")
    return
  }
  applyProject(next, { selection, inspector: false, syncDelay: 70 })
}

/* ------------------------------------------------------------------ */
/* Обработчики: секция                                                 */
/* ------------------------------------------------------------------ */

function handleRerollSection(sectionId, options = {}) {
  const previous = state.project
  const sectionIndex = previous.sections.findIndex((item) => item.id === sectionId)
  if (sectionIndex < 0) return
  const lockedCount = TRACKS.filter((track) => previous.clips[`${track.id}:${sectionId}`] && previous.clips[`${track.id}:${sectionId}`].locked).length
  let next
  try {
    next = rerollSection(previous, sectionId)
  } catch (error) {
    console.error("[daw] rerollSection failed", error)
    toast(`Не удалось пересобрать секцию: ${errMessage(error)}`, "error")
    return
  }
  state.selection = { kind: "section", sectionId }
  applyProject(next, { selection: state.selection })
  const section = next.sections.find((item) => item.id === sectionId)
  if (section) {
    const energyPct = Math.round(section.energy * 100)
    toast(
      `Секция ${sectionIndex + 1} пересобрана: «${section.label}», ${section.bars} ${barsWord(section.bars)}, энергия ${energyPct}%. Замков сохранено: ${lockedCount}.`,
      "success",
    )
  }
  if (options.focus === "grid") focusGridControl("section-reroll", undefined, sectionId)
  else if (options.focus === "inspector") focusInspector("section-reroll-inspector")
}

function handleSectionTypeChange(typeId) {
  const selection = state.selection
  if (selection.kind !== "section") return
  const previous = state.project
  const sectionIndex = previous.sections.findIndex((item) => item.id === selection.sectionId)
  if (sectionIndex < 0) return
  const current = previous.sections[sectionIndex]
  if (current.type === typeId) return
  const allowed = allowedSectionTypes(sectionIndex, previous.sections.length, current.type)
  if (!allowed.includes(typeId)) {
    refreshInspectorLive()
    return
  }
  let next
  try {
    next = setSectionParams(previous, selection.sectionId, { type: typeId })
  } catch (error) {
    console.error("[daw] setSectionParams(type) failed", error)
    toast(`Не удалось сменить тип секции: ${errMessage(error)}`, "error")
    refreshInspectorLive()
    return
  }
  const applied = next.sections[sectionIndex]
  applyProject(next, { selection, inspector: false })
  refreshInspectorLive()
  if (applied) {
    const energyPct = Math.round(applied.energy * 100)
    toast(
      `Секция ${sectionIndex + 1}: тип «${applied.label}», энергия ${energyPct}%, ${applied.bars} ${barsWord(applied.bars)}. Клипы не пересозданы.`,
      "success",
    )
  }
}

function handleSectionBarsChange(bars) {
  const selection = state.selection
  if (selection.kind !== "section") return
  const previous = state.project
  const sectionIndex = previous.sections.findIndex((item) => item.id === selection.sectionId)
  if (sectionIndex < 0) return
  const current = previous.sections[sectionIndex]
  if (Number(current.bars) === Number(bars)) return
  const blockedMessage = barsBlockedReason(previous, current, bars)
  if (blockedMessage) {
    refreshInspectorLive()
    toast(blockedMessage, "info")
    return
  }
  let next
  try {
    next = setSectionParams(previous, selection.sectionId, { bars: Number(bars) })
  } catch (error) {
    console.error("[daw] setSectionParams(bars) failed", error)
    toast(`Не удалось изменить длину секции: ${errMessage(error)}`, "error")
    refreshInspectorLive()
    return
  }
  const applied = next.sections[sectionIndex]
  applyProject(next, { selection, inspector: false })
  refreshInspectorLive()
  if (!applied || Number(applied.bars) !== Number(bars)) {
    toast(`Нельзя: суммарно получится ${wouldBeBarsTotal(previous, current, bars)} тактов — допустимо от 8 до 32.`, "info")
    return
  }
  toast(`Длина секции ${sectionIndex + 1}: ${applied.bars} ${barsWord(applied.bars)}. Таймлайн пересчитан.`, "success")
}

function handleSectionEnergyInput(raw) {
  const selection = state.selection
  if (selection.kind !== "section") return
  const value = clamp(Number(raw) / 100, 0, 1)
  if (!Number.isFinite(value)) return
  let next
  try {
    next = setSectionParams(state.project, selection.sectionId, { energy: value })
  } catch (error) {
    console.error("[daw] setSectionParams(energy) failed", error)
    toast(`Не удалось изменить энергию: ${errMessage(error)}`, "error")
    return
  }
  applyProject(next, { selection, inspector: false, syncDelay: 70 })
}

/* ------------------------------------------------------------------ */
/* Обработчики: микшер (живой, без перерисовки сетки)                  */
/* ------------------------------------------------------------------ */

function syncMixUi(mix) {
  if (!state.project || !dom.grid) return
  const current = mix || getMix(state.project)
  const masterPct = Math.round(clamp(Number(current.master) || 0, 0, 1) * 100)
  if (dom.master && document.activeElement !== dom.master) dom.master.value = String(masterPct)
  if (dom.masterOut) dom.masterOut.textContent = `${masterPct}%`
  const soloing = current.solo.length > 0
  for (const track of TRACKS) {
    const muted = current.muted.includes(track.id)
    const solo = current.solo.includes(track.id)
    const silent = muted || (soloing && !solo)
    const row = dom.grid.querySelector(`.daw-track[data-track="${track.id}"]`)
    if (row) {
      row.classList.toggle("is-muted", muted)
      row.classList.toggle("is-solo", solo)
      const muteBtn = row.querySelector('[data-testid="track-mute"]')
      if (muteBtn) muteBtn.setAttribute("aria-pressed", String(muted))
      const soloBtn = row.querySelector('[data-testid="track-solo"]')
      if (soloBtn) soloBtn.setAttribute("aria-pressed", String(solo))
      const volume = clamp(Number(current.volumes[track.id] ?? track.defaultVolume) || 0, 0, 1)
      const volumeInput = row.querySelector('input[type="range"]')
      if (volumeInput && document.activeElement !== volumeInput) volumeInput.value = String(Math.round(volume * 100))
      const volumeOut = row.querySelector("output")
      if (volumeOut) volumeOut.textContent = `${Math.round(volume * 100)}%`
    }
    for (const cell of dom.grid.querySelectorAll(`.daw-cell[data-track="${track.id}"]`)) {
      cell.classList.toggle("is-mix-off", silent)
    }
  }
}

function applyMix(next) {
  if (!next) return
  state.project = next
  const mix = getMix(next)
  if (engine && audioAvailable) {
    try {
      engine.setMix(mix)
    } catch (error) {
      console.warn("[daw] setMix failed", error)
    }
  }
  syncMixUi(mix)
  scheduleSave()
}

function handleToggleMute(trackId) {
  const track = TRACK_BY_ID.get(trackId)
  if (!track) return
  const wasMuted = getMix(state.project).muted.includes(trackId)
  let next
  try {
    next = toggleMute(state.project, trackId)
  } catch (error) {
    console.error("[daw] toggleMute failed", error)
    return
  }
  applyMix(next)
  toast(`Дорожка «${track.label}»: ${wasMuted ? "звук включён" : "заглушена (M)"}.`, "info")
}

function handleToggleSolo(trackId) {
  const track = TRACK_BY_ID.get(trackId)
  if (!track) return
  const wasSolo = getMix(state.project).solo.includes(trackId)
  let next
  try {
    next = toggleSolo(state.project, trackId)
  } catch (error) {
    console.error("[daw] toggleSolo failed", error)
    return
  }
  applyMix(next)
  toast(`Дорожка «${track.label}»: ${wasSolo ? "соло снято" : "солирует (S)"}.`, "info")
}

function handleTrackVolumeInput(trackId, raw, outputNode) {
  const value = clamp(Number(raw) / 100, 0, 1)
  if (!Number.isFinite(value)) return
  let next
  try {
    next = setTrackVolume(state.project, trackId, value)
  } catch (error) {
    console.error("[daw] setTrackVolume failed", error)
    return
  }
  const applied = getMix(next).volumes[trackId]
  if (outputNode) outputNode.textContent = `${Math.round((Number(applied) || 0) * 100)}%`
  applyMix(next)
}

function handleMasterInput(raw) {
  const value = clamp(Number(raw) / 100, 0, 1)
  if (!Number.isFinite(value)) return
  let next
  try {
    next = setMaster(state.project, value)
  } catch (error) {
    console.error("[daw] setMaster failed", error)
    return
  }
  applyMix(next)
}

/* ------------------------------------------------------------------ */
/* Экспорт WAV                                                         */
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

async function handleExportClick(kind = "wav") {
  const isMp3 = kind === "mp3"
  const isFlac = kind === "flac"
  const format = isMp3 ? "MP3" : isFlac ? "FLAC" : "WAV"
  const extension = isMp3 ? "mp3" : isFlac ? "flac" : "wav"
  if (!engine || !audioAvailable) {
    toast(`Web Audio недоступен: собрать ${format} в этом браузере не получится.`, "error")
    return
  }
  if (state.exporting) return
  if (isMp3 && typeof engine.exportMp3 !== "function") {
    toast("MP3-экспорт пока недоступен в этой сборке аудиодвижка. Попробуй скачать WAV.", "error")
    updateExportButtons()
    return
  }
  if (isFlac && typeof engine.exportFlac !== "function") {
    toast("FLAC-экспорт пока недоступен в этой сборке аудиодвижка. Попробуй скачать WAV.", "error")
    updateExportButtons()
    return
  }
  const button = isMp3 ? dom.exportMp3 : isFlac ? dom.exportFlac : dom.export
  const labelNode = isMp3 ? dom.exportMp3Label : isFlac ? dom.exportFlacLabel : dom.exportLabel
  const fallbackLabel = isMp3 ? "Скачать MP3" : isFlac ? "Скачать FLAC" : "Скачать WAV"
  if (!button) return

  state.exporting = kind
  const previousLabel = labelNode ? labelNode.textContent : fallbackLabel
  updateExportButtons()
  button.classList.add("is-busy")
  button.setAttribute("aria-busy", "true")
  if (labelNode) labelNode.textContent = `Собираем ${format}…`

  // Снимок на момент клика: имя файла и тост должны описывать именно те
  // style/seed/партитуру/микс, из которых собран звук, даже если пользователь
  // успеет что-то поменять, пока идёт офлайн-рендер.
  const exportStyle = state.project.style
  const exportSeed = state.project.seed
  const exportScore = state.score
  const exportMix = getMix(state.project)
  const started = performance.now()

  try {
    await flushSync()
    const result = isMp3
      ? await engine.exportMp3(exportScore, exportMix)
      : isFlac
        ? await engine.exportFlac(exportScore, exportMix)
        : await engine.exportWav(exportScore, exportMix)
    if (!result || !result.blob) throw new Error("движок не вернул аудиофайл")
    const blob = result.blob
    const bytes = Number.isFinite(Number(result.bytes)) ? Number(result.bytes) : blob.size
    const durationSec = Number.isFinite(Number(result.durationSec))
      ? Number(result.durationSec)
      : (exportScore.totalBeats * 60) / exportScore.bpm + 1.9
    const sampleRate = Number(result.sampleRate) || 44100
    const filename = `iteraciya-${exportStyle}-${exportSeed}.${extension}`
    const url = URL.createObjectURL(blob)
    exportUrls.push(url)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = filename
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
    if (isMp3) {
      const bitrate = Number(result.bitrate) || 192
      toast(
        `MP3 готов: ${formatDuration(durationSec)} · ${formatBytes(bytes)} · ${bitrate} кбит/с. Файл ${filename} скачивается (сборка ${elapsed} мс).`,
        "success",
      )
    } else if (isFlac) {
      // WAV-эквивалент того же снимка: PCM16 stereo → 4 байта на кадр + 44 байта заголовка.
      const wavBytes = Number(result.wavBytes) || Math.round(44 + durationSec * sampleRate * 4)
      const ratioPct = clamp(Math.round((bytes / Math.max(1, wavBytes)) * 100), 1, 999)
      const khz = (sampleRate / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 1 })
      toast(
        `FLAC (WAV без потерь) готов: ${formatBytes(bytes)} (≈${ratioPct}% от WAV), ${khz} кГц, стерео. Файл ${filename} скачивается (сборка ${elapsed} мс).`,
        "success",
      )
    } else {
      toast(
        `WAV готов: ${formatDuration(durationSec)} · ${formatBytes(bytes)} · ${(sampleRate / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} кГц. Файл ${filename} скачивается (сборка ${elapsed} мс).`,
        "success",
      )
    }
  } catch (error) {
    console.warn(`[daw] export${isMp3 ? "Mp3" : isFlac ? "Flac" : "Wav"} failed`, error)
    toast(`Не удалось собрать ${format}: ${errMessage(error)}`, "error")
  } finally {
    state.exporting = null
    button.classList.remove("is-busy")
    button.removeAttribute("aria-busy")
    if (labelNode) labelNode.textContent = previousLabel || fallbackLabel
    updatePlayButton()
    updateExportButtons()
  }
}

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */

function toast(message, kind = "success") {
  if (!dom.toast) return
  if (toastTimer) clearTimeout(toastTimer)
  dom.toast.textContent = String(message)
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
/* v2.3: горячие клавиши, справка и команды нижней панели хаба         */
/* ------------------------------------------------------------------ */

let helpReturnFocus = null

function isEmbeddedMode() {
  return !!(document.documentElement && document.documentElement.classList.contains("daw-embed"))
}

/**
 * Единая точка для кнопок, горячих клавиш и API нижней панели хаба.
 * Никакой своей логики транспорта: только существующие обработчики.
 */
function runTransportCommand(action, value) {
  if (!state.project) return false
  if (action === "play-toggle") {
    if (!audioAvailable) {
      void handlePlayClick()
      return false
    }
    void handlePlayClick()
    return true
  }
  if (action === "stop") {
    if (!audioAvailable) return false
    stopPlayback()
    return true
  }
  if (action === "loop-toggle") {
    if (!audioAvailable) return false
    handleLoopClick()
    return true
  }
  if (action === "seek-step" || action === "seek-home") {
    if (!state.score) return false
    if (action === "seek-home") return seekToBeat(0)
    const delta = Number(value)
    if (!Number.isFinite(delta)) return false
    return seekBy(delta)
  }
  return false
}

function showHelp() {
  if (isEmbeddedMode()) {
    // В embed модалка внутри высокого iframe центрировалась бы по всему
    // документу — справку показывает хаб.
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: "daw-base", type: "show-help" }, "*")
      }
    } catch {
      /* noop */
    }
    return
  }
  const dialog = dom.helpDialog
  if (!dialog || dialog.open) return
  helpReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  try {
    if (typeof dialog.showModal === "function") dialog.showModal()
    else dialog.setAttribute("open", "")
  } catch {
    dialog.setAttribute("open", "")
  }
  requestAnimationFrame(() => {
    if (dialog.open && dom.helpClose) {
      try {
        dom.helpClose.focus({ preventScroll: true })
      } catch {
        dom.helpClose.focus()
      }
    }
  })
}

function closeHelpDialog() {
  const dialog = dom.helpDialog
  if (!dialog || !dialog.open) return
  try {
    if (typeof dialog.close === "function") dialog.close()
    else dialog.removeAttribute("open")
  } catch {
    dialog.removeAttribute("open")
  }
}

function restoreFocusAfterHelp() {
  const dialog = dom.helpDialog
  if (dialog && dialog.open) return
  const candidate = helpReturnFocus
  helpReturnFocus = null
  const target =
    candidate && candidate.isConnected && candidate !== document.body && typeof candidate.focus === "function"
      ? candidate
      : dom.help
  if (target && typeof target.focus === "function") {
    try {
      target.focus({ preventScroll: true })
    } catch {
      target.focus()
    }
  }
}

const HOTKEY_BLOCK_SELECTOR =
  "button, a, summary, input, select, textarea, [role='button'], [role='textbox'], [role='combobox'], [role='searchbox'], [role='slider'], [contenteditable='true'], [contenteditable='']"

function isHotkeyBlockedTarget(target) {
  if (!(target instanceof Element)) return false
  if (target.isContentEditable) return true
  try {
    return !!target.closest(HOTKEY_BLOCK_SELECTOR)
  } catch {
    return false
  }
}

function isSeekBlockedTarget(target) {
  if (!(target instanceof Element)) return false
  try {
    return !!target.closest("#daw-grid, #daw-grid-scroll, .daw-grid, .daw-cell, .daw-clip, input[type='range']")
  } catch {
    return false
  }
}

function handleGlobalKeydown(event) {
  if (!event || event.defaultPrevented || event.isComposing) return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const dialog = dom.helpDialog
  const dialogOpen = !!(dialog && dialog.open)
  const isEscape = event.key === "Escape" || event.code === "Escape"

  // Esc: сначала закрывает справку; иначе останавливает трек (если фокус не в поле/на кнопке).
  if (isEscape) {
    if (dialogOpen) {
      event.preventDefault()
      closeHelpDialog()
      return
    }
    if (event.repeat || isHotkeyBlockedTarget(event.target)) return
    if (!state.project) return
    event.preventDefault()
    runTransportCommand("stop")
    return
  }

  // Пока открыта модальная справка, остальные горячие клавиши не управляют треком.
  // Tab/Shift+Tab удерживаем внутри диалога (в нём может быть одна кнопка «Закрыть»).
  if (dialogOpen) {
    if (event.key === "Tab" && dialog) {
      const focusables = Array.from(
        dialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      ).filter((node) => node.getClientRects().length > 0)
      if (focusables.length) {
        event.preventDefault()
        const current = focusables.indexOf(document.activeElement)
        const next = event.shiftKey
          ? current <= 0
            ? focusables.length - 1
            : current - 1
          : current === -1 || current === focusables.length - 1
            ? 0
            : current + 1
        try {
          focusables[next].focus({ preventScroll: true })
        } catch {
          focusables[next].focus()
        }
      }
    }
    return
  }
  // v2.6: перемотка ←/→ (±1 доля), Shift+←/→ (±1 такт), Home (0). Не мешаем
  // полям, range, кнопкам и сетке (там стрелки/Home — свои); repeat разрешён.
  const isArrowKey = event.code === "ArrowLeft" || event.code === "ArrowRight"
  const isHomeKey = event.code === "Home" || event.key === "Home"
  if (isArrowKey || isHomeKey) {
    if (isHotkeyBlockedTarget(event.target) || isSeekBlockedTarget(event.target)) return
    if (!state.project || !state.score) return
    event.preventDefault()
    if (isHomeKey) runTransportCommand("seek-home")
    else runTransportCommand("seek-step", (event.code === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 4 : 1))
    return
  }
  if (event.repeat) return

  const isHelpKey = event.key === "?" || event.code === "F1" || (event.code === "Slash" && event.shiftKey)
  const isPlayKey = event.code === "Space" || event.code === "KeyP"
  const isLoopKey = event.code === "KeyL"
  if (!isHelpKey && !isPlayKey && !isLoopKey) return
  if (isHotkeyBlockedTarget(event.target)) return
  if (!state.project) return

  if (isHelpKey) {
    event.preventDefault()
    showHelp()
    return
  }
  if (isPlayKey) {
    event.preventDefault()
    runTransportCommand("play-toggle")
    return
  }
  if (isLoopKey) {
    event.preventDefault()
    runTransportCommand("loop-toggle")
  }
}

/* ------------------------------------------------------------------ */
/* События страницы                                                    */
/* ------------------------------------------------------------------ */

function bindStaticEvents() {
  dom.play.addEventListener("click", handlePlayClick)
  dom.stop.addEventListener("click", stopPlayback)
  dom.loop.addEventListener("click", handleLoopClick)
  dom.export.addEventListener("click", () => handleExportClick("wav"))
  if (dom.exportMp3) dom.exportMp3.addEventListener("click", () => handleExportClick("mp3"))
  if (dom.exportFlac) dom.exportFlac.addEventListener("click", () => handleExportClick("flac"))

  dom.master.addEventListener("input", () => handleMasterInput(dom.master.value))
  dom.master.addEventListener("change", () => flushSave())
  if (dom.seek) dom.seek.addEventListener("input", () => seekToBeat(dom.seek.value))

  dom.form.addEventListener("change", () => handleFormChange(dom.form.value))
  if (dom.styleSelect) dom.styleSelect.addEventListener("change", () => handleStyleChange(dom.styleSelect.value))
  dom.key.addEventListener("change", () => handleKeyChange(dom.key.value))
  dom.scale.addEventListener("change", () => handleScaleChange(dom.scale.value))
  dom.bpm.addEventListener("input", () => handleBpmInput(dom.bpm.value))
  dom.bpm.addEventListener("change", handleBpmChange)

  dom.seed.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      handleGenerate()
    }
  })
  dom.seed.addEventListener("change", handleSeedChange)
  dom.newSeed.addEventListener("click", handleNewSeed)
  dom.generate.addEventListener("click", handleGenerate)
  dom.rerollClips.addEventListener("click", handleRerollAll)
  dom.reset.addEventListener("click", handleReset)

  // Справка по горячим клавишам (standalone — <dialog>, embed — postMessage хабу).
  if (dom.help) dom.help.addEventListener("click", showHelp)
  if (dom.helpClose) dom.helpClose.addEventListener("click", closeHelpDialog)
  if (dom.helpDialog) {
    dom.helpDialog.addEventListener("close", restoreFocusAfterHelp)
    dom.helpDialog.addEventListener("click", (event) => {
      if (event.target === dom.helpDialog) closeHelpDialog()
    })
  }
}

function handleResize() {
  if (resizeRaf) return
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0
    if (!state.project) return
    layoutGrid()
    updatePosition(readPosition())
  })
}

function bindWindowEvents() {
  window.addEventListener("resize", handleResize, { passive: true })
  // Capture: «?» должен успеть раньше сайтового поиска (он слушает «/» на document
  // и открывает поиск по event.code === "Slash"). Наш обработчик не трогает
  // обычный «/», а для «?»/F1 вызывает preventDefault — поиск видит defaultPrevented.
  window.addEventListener("keydown", handleGlobalKeydown, true)
  if (dom.gridScroll) {
    for (const eventName of ["pointerdown", "wheel", "touchstart", "keydown"]) {
      dom.gridScroll.addEventListener(
        eventName,
        () => {
          state.followPausedUntil = Date.now() + 4000
        },
        { passive: true },
      )
    }
  }
  if (typeof ResizeObserver !== "undefined" && dom.gridScroll) {
    try {
      const observer = new ResizeObserver(handleResize)
      observer.observe(dom.gridScroll)
    } catch {
      /* noop */
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushSave()
      if (saveTimer) {
        clearTimeout(saveTimer)
        saveTimer = 0
      }
    }
  })
  window.addEventListener("pagehide", () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = 0
    }
    if (state.project) saveNow()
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

function applyLearningLayerPreference() {
  const hideLearning = SHOW_LEARNING_LAYER === false
  if (document.body) document.body.classList.toggle("daw-no-learning", hideLearning)
  if (document.body) document.body.dataset.learningLayer = hideLearning ? "hidden" : "shown"
}

function init() {
  // Одна переменная из config.js управляет учебным слоем и длинным примечанием:
  // при false они скрыты (HTML остаётся), инспектор занимает всю ширину.
  applyLearningLayerPreference()
  cacheDom()
  buildStaticControls()
  bindStaticEvents()
  loadProject()
  createEngine()
  renderAll()
  enqueueSync()
  bindWindowEvents()

  // Нормализованный проект сразу кладём в хранилище: статус «Сохранено» честный.
  if (saveNow()) {
    setSaveState("saved")
  }

  const debug = {
    get learningLayer() {
      return SHOW_LEARNING_LAYER !== false
    },
    get project() {
      return state.project ? JSON.parse(JSON.stringify(state.project)) : null
    },
    get score() {
      return state.score
    },
    get selection() {
      return { ...state.selection }
    },
    get position() {
      return readPosition()
    },
    get playing() {
      return state.playing
    },
    get loop() {
      return state.loop
    },
    get soundingSection() {
      return state.soundingSectionId || null
    },
    get bars() {
      return state.score ? state.score.totalBars : 0
    },
    get playhead() {
      return readPosition()
    },
    get totalBeats() {
      return state.score ? Number(state.score.totalBeats) || 0 : 0
    },
    get soundingEvents() {
      return dom.grid ? dom.grid.querySelectorAll("[data-ev-index].is-sounding").length : 0
    },
    seek(beat) {
      return seekToBeat(beat)
    },
    get audioAvailable() {
      return audioAvailable
    },
    get engineState() {
      if (!engine) return null
      try {
        return {
          supported: engine.supported,
          playing: engine.isPlaying,
          paused: engine.isPaused,
          looping: typeof engine.isLooping === "boolean" ? engine.isLooping : undefined,
          position: engine.getPosition(),
        }
      } catch {
        return null
      }
    },
    get exportSupport() {
      return {
        wav: !!(engine && typeof engine.exportWav === "function"),
        mp3: mp3Available(),
        flac: flacAvailable(),
        exporting: state.exporting,
      }
    },
    clipData(trackId, sectionId) {
      return getClipData(trackId, sectionId)
    },
    get toastText() {
      return dom.toast ? dom.toast.textContent : ""
    },
  }
  try {
    window.__daw = debug
  } catch {
    /* noop */
  }
  try {
    // API для нижней панели хаба: те же обработчики, что у кнопок и хоткеев.
    window.__dawHubCommand = (action, value) => {
      try {
        return runTransportCommand(action, value) === true
      } catch (error) {
        console.warn("[daw] hub command failed", error)
        return false
      }
    }
  } catch {
    /* noop */
  }

  document.documentElement.dataset.dawReady = "true"
  if (document.body) document.body.dataset.dawReady = "true"
  try {
    window.dispatchEvent(new CustomEvent("daw:ready", { detail: { seed: state.project.seed, style: state.project.style } }))
  } catch {
    /* noop */
  }
}

try {
  init()
} catch (error) {
  console.error("[daw] init failed", error)
  const notice = document.getElementById("daw-notice")
  if (notice) {
    notice.hidden = false
    notice.textContent = `Не удалось запустить мини-студию: ${errMessage(error)}. Обнови страницу; если ошибка повторится, открой её в другом браузере.`
  }
  const body = document.getElementById("daw-inspector-body")
  if (body) body.textContent = "Студия не запустилась. Проверь консоль браузера."
}
