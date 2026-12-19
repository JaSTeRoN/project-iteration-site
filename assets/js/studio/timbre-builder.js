/**
 * «Конструктор тембров» для «Песочницы» (Генеративная студия, v2.6).
 *
 * Отдельный модуль: модальное окно (role=dialog, aria-modal), список «Мои тембры»,
 * форма (название, основа из 15 встроенных STYLES, 6 ползунков 0..100%),
 * 8-тактовое демо на собственном ленивом DawEngine, сохранение в localStorage.
 *
 * Публичный API:
 *   CUSTOM_TIMBRES_KEY             — ключ localStorage
 *   loadCustomTimbres()            — массив нормализованных своих тембров
 *   saveCustomTimbres(list)        — нормализовать и записать массив
 *   openTimbreBuilder({initial, baseStyle, customTimbres}) → Promise<
 *       {action:"saved", timbre} | {action:"deleted", id} | {action:"closed"}>
 *   closeTimbreBuilder()           — программно закрыть (для тестов)
 *   normalizeCustomTimbre(value)   — нормализация (доп. экспорт для тестов/интеграции)
 *   normalizeTimbrePatch(raw)      — patch 0..1 (доп. экспорт)
 *   TIMBRE_PARAMS, TIMBRE_PATCH_KEYS, TIMBRE_NAME_MAX, DEMO_BARS, DEMO_SEED
 *
 * Модуль не редактирует приложение: только читает модель/генератор/движок.
 * CSS (`../../css/timbre-builder.css`) подключается сам при первом открытии.
 *
 * Важно для embed (iframe хаба): position:fixed внутри высокого iframe
 * центрируется по всему документу. Поэтому окно само вычисляет видимую область
 * родителя (window.parent.scrollY/innerHeight + frame.getBoundingClientRect())
 * и обновляет её при прокрутке/ресайзе родителя; в standalone — обычный центр.
 */

import * as studioModel from "./model.js"
import { STYLES } from "../daw/generator.js"

export const CUSTOM_TIMBRES_KEY = "iteration8:daw-studio:v2:timbres"
export const TIMBRE_NAME_MAX = 40
export const TIMBRE_PATCH_KEYS = Object.freeze(["brightness", "space", "bass", "punch", "shimmer", "drive"])
export const DEMO_BARS = 8
export const DEMO_SEED = 4821

/** Порядок и подписи ползунков. 50% = нейтрально (звук как у выбранной основы). */
export const TIMBRE_PARAMS = Object.freeze([
  Object.freeze({
    key: "brightness",
    title: "Яркость",
    low: "Тускло",
    high: "Звонко",
    lowWord: "тускло",
    highWord: "звонко",
    color: "#ffd166",
    description: "Темнее и глуше — или ярче и звонче.",
    ariaLabel: "Яркость: от «тускло» до «звонко»",
  }),
  Object.freeze({
    key: "space",
    title: "Пространство",
    low: "Сухо",
    high: "Просторно",
    lowWord: "сухо",
    highWord: "просторно",
    color: "#8fc7ff",
    description: "Сухо и близко — или просторно, с эхом и ревербом.",
    ariaLabel: "Пространство: от «сухо» до «просторно»",
  }),
  Object.freeze({
    key: "bass",
    title: "Глубина баса",
    low: "Тонко",
    high: "Мощно",
    lowWord: "тонко",
    highWord: "мощно",
    color: "#b9a4ff",
    description: "Тонкий и лёгкий низ — или мощный и плотный.",
    ariaLabel: "Глубина баса: от «тонко» до «мощно»",
  }),
  Object.freeze({
    key: "punch",
    title: "Ударность",
    low: "Мягко",
    high: "Хлёстко",
    lowWord: "мягко",
    highWord: "хлёстко",
    color: "#ff9e8a",
    description: "Мягкие и сглаженные удары — или хлёсткие и упругие.",
    ariaLabel: "Ударность: от «мягко» до «хлёстко»",
  }),
  Object.freeze({
    key: "shimmer",
    title: "Мерцание",
    low: "Сдержанно",
    high: "Волшебно",
    lowWord: "сдержанно",
    highWord: "волшебно",
    color: "#f2b8ff",
    description: "Сдержанный верх — или воздушный, звенящий, волшебный.",
    ariaLabel: "Мерцание: от «сдержанно» до «волшебно»",
  }),
  Object.freeze({
    key: "drive",
    title: "Драйв",
    low: "Чисто",
    high: "Насыщенно",
    lowWord: "чисто",
    highWord: "насыщенно",
    color: "#ffb066",
    description: "Чисто и прозрачно — или горячо, с драйвом и перегрузом.",
    ariaLabel: "Драйв: от «чисто» до «насыщенно»",
  }),
])

const PARAM_BY_KEY = Object.fromEntries(TIMBRE_PARAMS.map((param) => [param.key, param]))
const RESTART_DEBOUNCE_MS = 200
const EMBED_POLL_MS = 250
const DEFAULT_BASE_STYLE = "night"
const CSS_HREF = new URL("../../css/timbre-builder.css", import.meta.url).href
const KEY_RU = {
  C: "до",
  "C#": "до-диез",
  D: "ре",
  "D#": "ре-диез",
  E: "ми",
  F: "фа",
  "F#": "фа-диез",
  G: "соль",
  "G#": "соль-диез",
  A: "ля",
  "A#": "ля-диез",
  B: "си",
}
const SCALE_RU = {
  major: "мажор",
  minor: "минор",
  dorian: "дорийский",
  phrygian: "фригийский",
  lydian: "лидийский",
  mixolydian: "миксолидийский",
  locrian: "локрийский",
  harmonicMinor: "гармонический минор",
  melodicMinor: "мелодический минор",
}

// ────────────────────────────────────────────────────────────────────────────
//  Мелкие утилиты
// ────────────────────────────────────────────────────────────────────────────

const clamp01 = (value) => Math.min(1, Math.max(0, value))

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function clone(value) {
  if (value === null || value === undefined) return value
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value)
    } catch {
      /* fall through */
    }
  }
  return JSON.parse(JSON.stringify(value))
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function styleLabel(styleId) {
  return STYLES[styleId]?.label || "Ночной город"
}

function styleMeta(styleId) {
  const style = STYLES[styleId] || STYLES.night || {}
  const key = KEY_RU[style.key] || style.key || ""
  const scale = SCALE_RU[style.scale] || style.scale || ""
  return `${Number(style.bpm) || 100} BPM · ${key} ${scale}`.trim()
}

function defaultPatch() {
  const patch = {}
  for (const key of TIMBRE_PATCH_KEYS) patch[key] = 0.5
  return patch
}

function cleanName(raw) {
  if (typeof raw !== "string") return ""
  return raw.trim().slice(0, TIMBRE_NAME_MAX).trim()
}

function makeId(seen) {
  let id = ""
  do {
    id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  } while (seen && seen.has(id))
  return id
}

function safeStyleId(styleId) {
  return typeof styleId === "string" && Object.prototype.hasOwnProperty.call(STYLES, styleId) ? styleId : null
}

function rectOf(element) {
  if (!element || typeof element.getBoundingClientRect !== "function") return null
  const r = element.getBoundingClientRect()
  return {
    top: Math.round(r.top * 10) / 10,
    left: Math.round(r.left * 10) / 10,
    right: Math.round(r.right * 10) / 10,
    bottom: Math.round(r.bottom * 10) / 10,
    width: Math.round(r.width * 10) / 10,
    height: Math.round(r.height * 10) / 10,
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  Нормализация и хранилище (localStorage: iteration8:daw-studio:v2:timbres)
// ────────────────────────────────────────────────────────────────────────────

/** patch → { brightness, space, bass, punch, shimmer, drive }, каждое 0..1; отсутствующее/битое → 0.5. */
export function normalizeTimbrePatch(raw) {
  const source = isPlainObject(raw) ? raw : {}
  const patch = {}
  for (const key of TIMBRE_PATCH_KEYS) {
    let value = source[key]
    if (typeof value !== "number") {
      if (typeof value === "string" && value.trim() !== "") value = Number(value)
      else value = NaN
    }
    patch[key] = Number.isFinite(value) ? clamp01(value) : 0.5
  }
  return patch
}

/**
 * Нормализовать свой тембр. Невалидный baseStyle / пустое имя / не объект → null.
 * name: trim, обрезка до 40; patch: clamp/дефолт 0.5; id: строка или генерируется.
 */
export function normalizeCustomTimbre(value, options = {}) {
  if (!isPlainObject(value)) return null
  const baseStyle = safeStyleId(value.baseStyle)
  if (!baseStyle) return null
  const name = cleanName(value.name)
  if (!name) return null
  const seen = options && options.seen instanceof Set ? options.seen : null
  const rawId = typeof value.id === "string" ? value.id.trim() : ""
  const id = rawId ? rawId.slice(0, 96) : makeId(seen)
  return { id, name, baseStyle, patch: normalizeTimbrePatch(value.patch) }
}

function normalizeTimbreList(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const timbre = normalizeCustomTimbre(item, { seen })
    if (!timbre) continue
    if (seen.has(timbre.id)) timbre.id = makeId(seen)
    seen.add(timbre.id)
    out.push(timbre)
  }
  return out
}

// В Node (unit-тесты без DOM/localStorage) — маленький memory-fallback.
let memoryStore = null

function getLocalStorage() {
  try {
    if (typeof localStorage !== "undefined" && localStorage) return localStorage
  } catch {
    /* SecurityError / disabled */
  }
  return null
}

function readStoredRaw() {
  const storage = getLocalStorage()
  if (!storage) {
    try {
      return memoryStore ? JSON.parse(memoryStore) : null
    } catch {
      return null
    }
  }
  try {
    const text = storage.getItem(CUSTOM_TIMBRES_KEY)
    if (!text) return null
    return JSON.parse(text)
  } catch {
    return null
  }
}

function writeStoredRaw(list) {
  const text = JSON.stringify(list)
  const storage = getLocalStorage()
  if (!storage) {
    memoryStore = text
    return
  }
  storage.setItem(CUSTOM_TIMBRES_KEY, text)
  memoryStore = text
}

/** Загрузить свои тембры. Возвращает массив нормализованных пресетов (битые/чужие отбрасываются). */
export function loadCustomTimbres() {
  const raw = readStoredRaw()
  let list = []
  if (Array.isArray(raw)) list = raw
  else if (isPlainObject(raw) && Array.isArray(raw.timbres)) list = raw.timbres
  return normalizeTimbreList(list).map(clone)
}

/**
 * Сохранить список своих тембров (полная замена). Нормализует, пишет JSON-массив
 * в localStorage; возвращает записанный нормализованный массив.
 */
export function saveCustomTimbres(list) {
  const normalized = normalizeTimbreList(list)
  writeStoredRaw(normalized)
  return normalized.map(clone)
}

// ────────────────────────────────────────────────────────────────────────────
//  Состояние сессии (одно окно за раз)
// ────────────────────────────────────────────────────────────────────────────

let session = null

/** Открыто ли окно конструктора (для тестов/интеграции). */
export function isTimbreBuilderOpen() {
  return Boolean(session && !session.finished)
}

/**
 * Открыть «Конструктор тембров».
 * @param {{ initial?: object|null, baseStyle?: string, customTimbres?: Array }} [options]
 * @returns {Promise<{action:"saved", timbre:object} | {action:"deleted", id:string} | {action:"closed"}>}
 */
export function openTimbreBuilder(options = {}) {
  if (session && !session.finished) {
    try {
      session.dialog.focus({ preventScroll: true })
    } catch {
      /* ignore */
    }
    return session.promise
  }
  if (typeof document === "undefined" || !document.body) return Promise.resolve({ action: "closed" })
  const opts = isPlainObject(options) ? options : {}
  let resolvePromise = () => {}
  const promise = new Promise((resolve) => {
    resolvePromise = resolve
  })
  let s
  try {
    s = createSession(opts, promise, resolvePromise)
    session = s
    mountSession(s)
  } catch (error) {
    console.error("[timbre-builder] не удалось открыть конструктор тембров", error)
    try {
      if (s) {
        s.finished = true
        s.root?.remove()
        restoreInert(s)
        restoreScrollLock(s)
        cleanupEmbed(s)
      }
    } catch {
      /* ignore */
    }
    if (session === s) session = null
    resolvePromise({ action: "closed" })
  }
  return promise
}

/** Закрыть окно без сохранения (для тестов/программно); промис резолвится `{action:"closed"}`. */
export function closeTimbreBuilder() {
  if (session && !session.finished) finishSession(session, { action: "closed" })
}

function createSession(opts, promise, resolve) {
  const customInput = Array.isArray(opts.customTimbres) ? normalizeTimbreList(opts.customTimbres) : loadCustomTimbres()
  const fallbackBase = safeStyleId(opts.baseStyle) || DEFAULT_BASE_STYLE
  const initial = opts.initial === null || opts.initial === undefined ? null : normalizeCustomTimbre(opts.initial)
  const draft = initial
    ? { name: initial.name, baseStyle: initial.baseStyle, patch: { ...initial.patch } }
    : { name: "", baseStyle: fallbackBase, patch: defaultPatch() }
  return {
    promise,
    resolve,
    opts,
    timbres: customInput,
    initial,
    editingId: initial ? initial.id : null,
    draft,
    finished: false,
    saving: false,
    nameError: "",
    backdropDown: false,
    returnFocus: typeof document !== "undefined" ? document.activeElement : null,
    root: null,
    dialog: null,
    els: {},
    preview: {
      want: false,
      loading: false,
      playing: false,
      engine: null,
      enginePromise: null,
      token: 0,
      timer: 0,
      raf: 0,
      totalBeats: DEMO_BARS * 4,
      position: 0,
      error: "",
      lastScore: null,
      baseStyle: null,
    },
    embed: null,
    embedRaf: 0,
    embedGeo: null,
    cleanupFns: [],
    lock: null,
    inerted: [],
    debugPrev: undefined,
    debugInstalled: false,
  }
}

function on(s, target, type, handler, options) {
  if (!target || typeof target.addEventListener !== "function") return
  target.addEventListener(type, handler, options)
  s.cleanupFns.push(() => {
    try {
      target.removeEventListener(type, handler, options)
    } catch {
      /* ignore */
    }
  })
}

// ────────────────────────────────────────────────────────────────────────────
//  Разметка окна
// ────────────────────────────────────────────────────────────────────────────

const SVG_OPEN = '<svg class="tmb-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
const SVG_CLOSE = "</svg>"
const ICONS = {
  close: `${SVG_OPEN}<path d="M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6"/>${SVG_CLOSE}`,
  plus: `${SVG_OPEN}<path d="M12 5.2v13.6M5.2 12h13.6"/>${SVG_CLOSE}`,
  play: `<svg class="tmb-svg tmb-ic-play" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5.4v13.2a.8.8 0 0 0 1.22.68l10.6-6.6a.8.8 0 0 0 0-1.36L9.22 4.72A.8.8 0 0 0 8 5.4Z" fill="currentColor" stroke="none"/></svg>`,
  stop: `<svg class="tmb-svg tmb-ic-stop" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2.2" fill="currentColor" stroke="none"/></svg>`,
  trash: `${SVG_OPEN}<path d="M4.4 7h15.2"/><path d="M9.4 7V5.2a1.6 1.6 0 0 1 1.6-1.6h2a1.6 1.6 0 0 1 1.6 1.6V7"/><path d="M6.4 7l.9 12.2a1.8 1.8 0 0 0 1.8 1.6h5.8a1.8 1.8 0 0 0 1.8-1.6L17.6 7"/><path d="M10.2 11v5.6"/><path d="M13.8 11v5.6"/>${SVG_CLOSE}`,
  check: `${SVG_OPEN}<path d="m5 12.6 4.4 4.4L19 7.4"/>${SVG_CLOSE}`,
  spark: `${SVG_OPEN}<path d="M12 3.4 13.9 9l5.6 1.9-5.6 1.9L12 18.4l-1.9-5.6L4.5 10.9 10.1 9 12 3.4Z"/><path d="M18.6 16.4v3.2"/><path d="M17 18h3.2"/>${SVG_CLOSE}`,
}

function sliderCardTemplate(param) {
  const key = param.key
  const descId = `tmb-desc-${key}`
  const rangeId = `tmb-range-${key}`
  return `
    <div class="tmb-slider" data-param="${key}" style="--param-color:${param.color}">
      <div class="tmb-slider-head">
        <label class="tmb-slider-name" for="${rangeId}">${escapeHtml(param.title)}</label>
        <output class="tmb-slider-output" for="${rangeId}" data-output="${key}" data-testid="timbre-output-${key}">50%</output>
      </div>
      <p class="tmb-slider-desc" id="${descId}">${escapeHtml(param.description)}</p>
      <div class="tmb-range-row">
        <span class="tmb-pole tmb-pole-low" aria-hidden="true">${escapeHtml(param.low)}</span>
        <input class="tmb-range" type="range" id="${rangeId}" name="${key}" data-param="${key}"
          data-testid="timbre-range-${key}" min="0" max="100" step="1" value="50"
          aria-label="${escapeHtml(param.ariaLabel)}" aria-describedby="${descId}" aria-valuetext="50%, как основа">
        <span class="tmb-pole tmb-pole-high" aria-hidden="true">${escapeHtml(param.high)}</span>
      </div>
    </div>`
}

function overlayTemplate() {
  const options = Object.values(STYLES)
    .map((style) => `<option value="${escapeHtml(style.id)}">${escapeHtml(style.label)}</option>`)
    .join("")
  const sliders = TIMBRE_PARAMS.map(sliderCardTemplate).join("")
  return `
<div class="tmb-dialog" role="dialog" aria-modal="true" aria-labelledby="tmb-title" aria-describedby="tmb-lead" tabindex="-1" data-testid="timbre-builder">
  <header class="tmb-head">
    <div class="tmb-head-text">
      <p class="tmb-eyebrow">${ICONS.spark}<span>Своё звучание</span></p>
      <h2 class="tmb-title" id="tmb-title">Конструктор тембров</h2>
      <p class="tmb-lead" id="tmb-lead">Возьми готовый тембр за основу и настрой его шестью ползунками. Сохрани — и он появится в «Моих тембрах» и в студии.</p>
    </div>
    <button type="button" class="tmb-icon-btn tmb-close" data-action="close" data-testid="timbre-close" aria-label="Закрыть конструктор тембров" title="Закрыть (Esc)">${ICONS.close}</button>
  </header>
  <form class="tmb-form" id="tmb-form" novalidate autocomplete="off">
    <div class="tmb-body">
      <aside class="tmb-side" aria-labelledby="tmb-side-title">
        <div class="tmb-side-head">
          <h3 class="tmb-side-title" id="tmb-side-title">Мои тембры</h3>
          <span class="tmb-count" data-role="count" aria-hidden="true">0</span>
        </div>
        <button type="button" class="tmb-btn tmb-new" data-action="new" data-testid="timbre-new">${ICONS.plus}<span>Новый тембр</span></button>
        <ul class="tmb-list" data-role="list" data-testid="timbre-list"></ul>
        <p class="tmb-empty" data-role="empty" data-testid="timbre-empty" hidden>Пока здесь пусто. Настрой ползунки и нажми «Сохранить тембр» — он появится в списке «Мои тембры».</p>
        <p class="tmb-side-note">Свои тембры хранятся в этом браузере и выбираются в «Основе и звучании».</p>
      </aside>
      <div class="tmb-main" data-role="main">
        <div class="tmb-field">
          <div class="tmb-label-row">
            <label class="tmb-label" for="tmb-name">Название тембра</label>
            <span class="tmb-counter" data-role="name-count" data-testid="timbre-name-count" aria-hidden="true">0 / ${TIMBRE_NAME_MAX}</span>
          </div>
          <input class="tmb-input" id="tmb-name" name="timbre-name" type="text" maxlength="${TIMBRE_NAME_MAX}" inputmode="text" autocomplete="off" spellcheck="false" placeholder="Например: Мой ночной город" data-testid="timbre-name" aria-describedby="tmb-name-hint" aria-required="true">
          <p class="tmb-hint" id="tmb-name-hint">Например: Мой ночной город</p>
          <p class="tmb-error" id="tmb-name-error" data-role="name-error" data-testid="timbre-name-error" role="alert" hidden></p>
        </div>
        <div class="tmb-field">
          <label class="tmb-label" for="tmb-base">Основа</label>
          <select class="tmb-select" id="tmb-base" name="base-style" data-testid="timbre-base" aria-describedby="tmb-base-meta tmb-base-hint">${options}</select>
          <p class="tmb-base-meta" id="tmb-base-meta" data-role="base-meta" data-testid="timbre-base-meta"></p>
          <p class="tmb-hint" id="tmb-base-hint">Возьми готовый тембр за основу — инструменты, ритм и характер останутся его, а звучание настроишь ползунками.</p>
        </div>
        <div class="tmb-sliders">
          <div class="tmb-sliders-head">
            <h3 class="tmb-subtitle">Звучание</h3>
            <p class="tmb-hint tmb-hint-strong" id="tmb-sliders-hint">50% — звучит как выбранная основа; двигай ползунки и слушай.</p>
          </div>
          <div class="tmb-sliders-grid" data-role="sliders">${sliders}</div>
          <div class="tmb-sliders-foot">
            <button type="button" class="tmb-link-btn" data-action="reset" data-testid="timbre-reset">Вернуть все ползунки на 50%</button>
            <span class="tmb-summary" data-role="summary" data-testid="timbre-summary">Как основа</span>
          </div>
        </div>
      </div>
    </div>
    <footer class="tmb-foot">
      <div class="tmb-alerts">
        <p class="tmb-alert" data-role="alert" data-testid="timbre-alert" role="alert" hidden></p>
        <p class="tmb-audition-error" data-role="audition-error" data-testid="timbre-audition-error" role="alert" hidden></p>
      </div>
      <div class="tmb-foot-row">
        <div class="tmb-audition">
          <button type="button" class="tmb-btn tmb-audition-btn" data-action="audition" data-testid="timbre-audition" aria-pressed="false" aria-describedby="tmb-audition-hint">
            ${ICONS.play}${ICONS.stop}<span data-role="audition-label">Послушать пример</span>
          </button>
          <div class="tmb-audition-info">
            <div class="tmb-audition-text">
              <span class="tmb-audition-state" data-role="audition-state" data-testid="timbre-audition-state" role="status" aria-live="polite">8 тактов · по кругу</span>
              <span class="tmb-audition-pos" data-role="audition-pos" data-testid="timbre-audition-position" aria-hidden="true">Такт 01 · доля 1 / 8</span>
            </div>
            <div class="tmb-progress" aria-hidden="true"><span class="tmb-progress-fill" data-role="progress"></span></div>
          </div>
          <span class="tmb-sr-only" id="tmb-audition-hint">Короткое демо из 8 тактов на выбранной основе с твоими настройками. Играет по кругу; при изменении ползунков или основы звук обновляется.</span>
        </div>
        <div class="tmb-actions">
          <button type="button" class="tmb-btn tmb-btn-danger" data-action="delete" data-testid="timbre-delete" title="Удалить этот тембр из «Моих тембров»" hidden>${ICONS.trash}<span>Удалить</span></button>
          <span class="tmb-actions-spacer" aria-hidden="true"></span>
          <button type="button" class="tmb-btn tmb-btn-ghost" data-action="cancel" data-testid="timbre-cancel">Отмена</button>
          <button type="submit" class="tmb-btn tmb-btn-primary" data-testid="timbre-save">${ICONS.check}<span data-role="save-label">Сохранить тембр</span></button>
        </div>
      </div>
    </footer>
  </form>
</div>`
}

function ensureStylesheet() {
  if (typeof document === "undefined") return
  try {
    const existing = document.querySelector('link[data-timbre-builder-css], link[href*="timbre-builder.css"]')
    if (existing) return
    const link = document.createElement("link")
    link.rel = "stylesheet"
    link.href = CSS_HREF
    link.setAttribute("data-timbre-builder-css", "")
    document.head.appendChild(link)
  } catch {
    /* некритично */
  }
}

function buildDom(s) {
  const root = document.createElement("div")
  root.className = "tmb-overlay"
  root.setAttribute("data-timbre-builder-root", "")
  root.setAttribute("data-testid", "timbre-overlay")
  root.innerHTML = overlayTemplate()
  document.body.appendChild(root)
  s.root = root
  s.dialog = root.querySelector(".tmb-dialog")
  const q = (selector) => root.querySelector(selector)
  const qa = (selector) => Array.from(root.querySelectorAll(selector))
  s.els = {
    form: q("#tmb-form"),
    head: q(".tmb-head"),
    main: q('[data-role="main"]'),
    close: q('[data-action="close"]'),
    name: q("#tmb-name"),
    nameError: q('[data-role="name-error"]'),
    nameCount: q('[data-role="name-count"]'),
    base: q("#tmb-base"),
    baseMeta: q('[data-role="base-meta"]'),
    sliders: qa(".tmb-range"),
    outputs: Object.fromEntries(qa("[data-output]").map((output) => [output.dataset.output, output])),
    summary: q('[data-role="summary"]'),
    list: q('[data-role="list"]'),
    empty: q('[data-role="empty"]'),
    count: q('[data-role="count"]'),
    audition: q('[data-action="audition"]'),
    auditionLabel: q('[data-role="audition-label"]'),
    auditionState: q('[data-role="audition-state"]'),
    auditionPos: q('[data-role="audition-pos"]'),
    progress: q('[data-role="progress"]'),
    auditionError: q('[data-role="audition-error"]'),
    deleteBtn: q('[data-action="delete"]'),
    cancel: q('[data-action="cancel"]'),
    save: q('[data-testid="timbre-save"]'),
    alert: q('[data-role="alert"]'),
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  Монтирование / снятие
// ────────────────────────────────────────────────────────────────────────────

function mountSession(s) {
  ensureStylesheet()
  s.returnFocus = document.activeElement
  buildDom(s)
  bindEvents(s)
  applyInert(s)
  lockScroll(s)
  renderList(s)
  syncFormFromDraft(s)
  clearNameError(s)
  clearAlert(s)
  updatePreviewUI(s)
  setupEmbed(s)
  installDebug(s)
  try {
    s.dialog.focus({ preventScroll: true })
  } catch {
    /* ignore */
  }
}

function finishSession(s, result) {
  if (!s || s.finished) return
  s.finished = true
  // 1. Останавливаем и уничтожаем собственный аудиодвижок превью.
  const p = s.preview
  p.want = false
  p.loading = false
  p.playing = false
  if (p.timer) {
    clearTimeout(p.timer)
    p.timer = 0
  }
  p.token += 1
  stopPreviewLoop(s)
  const engine = p.engine
  p.engine = null
  p.enginePromise = null
  if (engine) {
    try {
      engine.stop()
    } catch {
      /* ignore */
    }
    try {
      engine.dispose()
    } catch {
      /* ignore */
    }
  }
  // 2. Снимаем слушатели/наблюдатели.
  cleanupEmbed(s)
  for (const off of s.cleanupFns.splice(0)) {
    try {
      off()
    } catch {
      /* ignore */
    }
  }
  // 3. Возвращаем фон и прокрутку.
  restoreInert(s)
  restoreScrollLock(s)
  // 4. Отладочный хук.
  if (s.debugInstalled) {
    try {
      if (s.debugPrev === undefined) delete window.__timbreBuilder
      else window.__timbreBuilder = s.debugPrev
    } catch {
      /* ignore */
    }
    s.debugInstalled = false
  }
  // 5. Убираем DOM и только потом возвращаем фокус (иначе focusin-ловушка вернёт его в окно).
  try {
    s.root?.remove()
  } catch {
    /* ignore */
  }
  if (session === s) session = null
  const target = s.returnFocus
  if (target && target !== document.body && typeof target.focus === "function" && target.isConnected) {
    try {
      target.focus({ preventScroll: true })
    } catch {
      try {
        target.focus()
      } catch {
        /* ignore */
      }
    }
  }
  // 6. Резолвим промис последним: к этому моменту окно уже закрыто, звук остановлен.
  try {
    s.resolve(result)
  } catch (error) {
    console.error("[timbre-builder] ошибка обработчика результата", error)
  }
}

function applyInert(s) {
  try {
    for (const child of Array.from(document.body.children)) {
      if (child === s.root) continue
      const tag = String(child.tagName || "").toUpperCase()
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "LINK" || tag === "TEMPLATE" || tag === "NOSCRIPT") continue
      if ("inert" in child) {
        s.inerted.push({ el: child, kind: "prop", prev: child.inert })
        child.inert = true
      } else {
        s.inerted.push({ el: child, kind: "attr", prev: child.getAttribute("inert") })
        child.setAttribute("inert", "")
      }
    }
  } catch {
    /* ignore */
  }
}

function restoreInert(s) {
  for (const item of s.inerted || []) {
    try {
      if (item.kind === "prop") item.el.inert = item.prev
      else if (item.prev === null) item.el.removeAttribute("inert")
      else item.el.setAttribute("inert", item.prev)
    } catch {
      /* ignore */
    }
  }
  s.inerted = []
}

function isEmbedFrame() {
  try {
    return Boolean(window.parent && window.parent !== window)
  } catch {
    return true
  }
}

function lockScroll(s) {
  // В embed не трогаем overflow: родитель измеряет высоту body для авто-высоты iframe.
  if (isEmbedFrame()) return
  try {
    s.lock = {
      htmlOverflow: document.documentElement.style.overflow,
      bodyOverflow: document.body.style.overflow,
    }
    document.documentElement.style.overflow = "hidden"
    document.body.style.overflow = "hidden"
  } catch {
    s.lock = null
  }
}

function restoreScrollLock(s) {
  if (!s.lock) return
  try {
    document.documentElement.style.overflow = s.lock.htmlOverflow
    document.body.style.overflow = s.lock.bodyOverflow
  } catch {
    /* ignore */
  }
  s.lock = null
}

// ────────────────────────────────────────────────────────────────────────────
//  Embed: окно должно жить в видимой области родителя (iframe хаба высокий)
// ────────────────────────────────────────────────────────────────────────────

function setupEmbed(s) {
  if (!isEmbedFrame()) return
  let parent
  let frame
  try {
    parent = window.parent
    frame = window.frameElement
    if (!parent || !frame) return
    void parent.document.documentElement // проверка same-origin
    void frame.getBoundingClientRect()
  } catch {
    return // кросс-доменный родитель — остаётся обычный fixed-центр
  }
  const schedule = () => {
    if (s.embedRaf) return
    try {
      s.embedRaf = requestAnimationFrame(() => {
        s.embedRaf = 0
        if (session === s && !s.finished) updateEmbedPosition(s)
      })
    } catch {
      s.embedRaf = 0
    }
  }
  const embed = { parent, frame, schedule, poll: 0, resizeObserver: null }
  s.embed = embed
  on(s, parent, "scroll", schedule, { passive: true, capture: true })
  on(s, parent, "resize", schedule)
  on(s, window, "resize", schedule)
  on(s, window, "scroll", schedule, { passive: true })
  try {
    if (typeof ResizeObserver !== "undefined") {
      embed.resizeObserver = new ResizeObserver(schedule)
      embed.resizeObserver.observe(frame)
      embed.resizeObserver.observe(document.documentElement)
    }
  } catch {
    /* ignore */
  }
  embed.poll = setInterval(() => {
    if (session === s && !s.finished) updateEmbedPosition(s)
  }, EMBED_POLL_MS)
  updateEmbedPosition(s)
  schedule()
}

function cleanupEmbed(s) {
  if (s.embedRaf) {
    try {
      cancelAnimationFrame(s.embedRaf)
    } catch {
      /* ignore */
    }
    s.embedRaf = 0
  }
  const embed = s.embed
  if (!embed) return
  s.embed = null
  try {
    clearInterval(embed.poll)
  } catch {
    /* ignore */
  }
  try {
    embed.resizeObserver?.disconnect()
  } catch {
    /* ignore */
  }
}

function resetEmbedGeometry(s) {
  const root = s.root
  s.embedGeo = null
  if (!root) return
  root.classList.remove("tmb-overlay--embed")
  root.style.top = ""
  root.style.left = ""
  root.style.width = ""
  root.style.height = ""
  root.style.right = ""
  root.style.bottom = ""
}

/**
 * Позиция оверлея = пересечение видимой области родителя с прямоугольником iframe.
 * Оверлей — position:fixed внутри iframe (то есть относительно вьюпорта iframe),
 * поэтому координаты считаем от frame.getBoundingClientRect() и parent.scrollY.
 */
function updateEmbedPosition(s) {
  if (!s || s.finished || !s.root || !s.embed) return
  const { parent, frame } = s.embed
  let geo = null
  try {
    const rect = frame.getBoundingClientRect()
    const docEl = parent.document.documentElement
    const pScrollY = Number.isFinite(parent.scrollY) ? parent.scrollY : Number(parent.pageYOffset) || 0
    const pInnerH = Number(parent.innerHeight) || Number(docEl?.clientHeight) || 0
    const frameHeight = Math.max(1, rect.height)
    const frameTopDoc = rect.top + pScrollY
    const frameBottomDoc = frameTopDoc + frameHeight
    // Резервируем место под нижний мини-бар хаба (он в родительском документе,
    // z-index 57, поэтому «перекрыть» его из iframe нельзя — не наезжаем на него).
    let miniReserve = 0
    try {
      const mini = parent.document.getElementById("daw-hub-mini")
      if (mini && !mini.hidden) {
        const mr = mini.getBoundingClientRect()
        if (mr.height > 0 && mr.bottom > 0 && mr.top < pInnerH) {
          miniReserve = Math.min(Math.round(pInnerH * 0.35), Math.max(0, Math.round(pInnerH - mr.top + 8)))
        }
      }
    } catch {
      miniReserve = 0
    }
    // Шапка/панели родителя (sticky/fixed сверху, например .site-header хаба)
    // рисуются поверх iframe — тоже резервируем место, чтобы не прятать за ними окно.
    let topReserve = 0
    try {
      const parentDoc = parent.document
      const frameLeft = rect.left
      const frameRight = rect.left + Math.max(1, rect.width)
      let best = 0
      const candidates = parentDoc.querySelectorAll("header, nav, [role='banner'], [role='navigation'], [class*='header'], [class*='toolbar'], [class*='tabs']")
      for (const el of candidates) {
        const cs = parent.getComputedStyle(el)
        if (cs.position !== "sticky" && cs.position !== "fixed") continue
        if (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0") continue
        const mr = el.getBoundingClientRect()
        if (mr.height <= 0 || mr.width <= 0 || mr.height > pInnerH * 0.5) continue
        if (mr.right <= frameLeft + 1 || mr.left >= frameRight - 1) continue
        if (mr.top <= 1 && mr.bottom > 0) best = Math.max(best, mr.bottom + 8)
      }
      topReserve = Math.min(Math.round(pInnerH * 0.35), Math.round(best))
    } catch {
      topReserve = 0
    }
    const viewTop = pScrollY + topReserve
    const viewBottom = pScrollY + pInnerH - miniReserve
    const frameLeftDoc = rect.left + (Number.isFinite(parent.scrollX) ? parent.scrollX : 0)
    const frameRightDoc = frameLeftDoc + Math.max(1, rect.width)
    const viewLeft = Number.isFinite(parent.scrollX) ? parent.scrollX : 0
    const viewRight = viewLeft + (Number(parent.innerWidth) || 0)
    const visTopDoc = Math.max(viewTop, frameTopDoc)
    const visBottomDoc = Math.min(viewBottom, frameBottomDoc)
    const avail = Math.max(0, Math.round(visBottomDoc - visTopDoc))
    const height = Math.round(Math.min(frameHeight, Math.max(200, avail)))
    const top = Math.round(Math.min(Math.max(0, visTopDoc - frameTopDoc), Math.max(0, frameHeight - height)))
    let width = Math.round(rect.width)
    let left = 0
    if (viewRight > viewLeft) {
      const visLeftDoc = Math.max(viewLeft, frameLeftDoc)
      const visRightDoc = Math.min(viewRight, frameRightDoc)
      const availW = Math.round(visRightDoc - visLeftDoc)
      if (availW > 0 && availW < width) {
        width = Math.max(200, availW)
        left = Math.round(Math.max(0, visLeftDoc - frameLeftDoc))
      }
    }
    geo = { top, left, width, height, avail, miniReserve, topReserve, frameHeight: Math.round(frameHeight), parentScrollY: Math.round(pScrollY), parentInnerHeight: Math.round(pInnerH), frameTop: Math.round(rect.top) }
  } catch {
    geo = null
  }
  if (!geo) {
    resetEmbedGeometry(s)
    return
  }
  s.embedGeo = geo
  s.root.classList.add("tmb-overlay--embed")
  s.root.style.top = `${geo.top}px`
  s.root.style.left = `${geo.left}px`
  s.root.style.width = `${geo.width}px`
  s.root.style.height = `${geo.height}px`
  s.root.style.right = "auto"
  s.root.style.bottom = "auto"
}

// ────────────────────────────────────────────────────────────────────────────
//  Список «Мои тембры» и форма
// ────────────────────────────────────────────────────────────────────────────

function renderList(s) {
  const { list, empty, count } = s.els
  list.replaceChildren()
  const items = s.timbres
  count.textContent = String(items.length)
  empty.hidden = items.length > 0
  list.hidden = items.length === 0
  for (const timbre of items) {
    const li = document.createElement("li")
    li.className = "tmb-list-item"
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "tmb-item"
    btn.dataset.action = "select"
    btn.dataset.id = timbre.id
    btn.setAttribute("data-testid", "timbre-item")
    btn.setAttribute("data-timbre-id", timbre.id)
    const avatar = document.createElement("span")
    avatar.className = "tmb-item-avatar"
    avatar.setAttribute("aria-hidden", "true")
    const chars = Array.from(String(timbre.name || "").trim())
    avatar.textContent = (chars[0] || "♪").toUpperCase()
    const text = document.createElement("span")
    text.className = "tmb-item-text"
    const name = document.createElement("span")
    name.className = "tmb-item-name"
    name.textContent = timbre.name
    const sub = document.createElement("span")
    sub.className = "tmb-item-sub"
    sub.textContent = `на основе «${styleLabel(timbre.baseStyle)}»`
    text.append(name, sub)
    btn.append(avatar, text)
    li.append(btn)
    list.append(li)
  }
  syncListSelection(s)
}

function syncListSelection(s) {
  if (!s.els.list) return
  for (const btn of s.els.list.querySelectorAll(".tmb-item")) {
    const active = Boolean(s.editingId) && btn.dataset.id === s.editingId
    btn.classList.toggle("is-active", active)
    if (active) btn.setAttribute("aria-current", "true")
    else btn.removeAttribute("aria-current")
  }
  syncDeleteButton(s)
}

function syncDeleteButton(s) {
  if (!s.els.deleteBtn) return
  const canDelete = Boolean(s.editingId) && s.timbres.some((timbre) => timbre.id === s.editingId)
  s.els.deleteBtn.hidden = !canDelete
}

function styleValueWord(param, pct) {
  if (pct === 50) return "как основа"
  const side = pct < 50 ? param.lowWord : param.highWord
  const distance = Math.abs(pct - 50)
  if (distance <= 10) return "почти как основа"
  if (distance <= 30) return `ближе к «${side}»`
  return `«${side}»`
}

function applySliderUI(s, input, pct) {
  const key = input.dataset.param
  const param = PARAM_BY_KEY[key]
  if (!param) return
  const output = s.els.outputs[key]
  if (output) {
    output.textContent = `${pct}%`
    output.value = `${pct}%`
  }
  input.style.setProperty("--fill", `${pct}%`)
  input.setAttribute("aria-valuetext", `${pct}%, ${styleValueWord(param, pct)}`)
}

function updateSummary(s) {
  const changed = []
  for (const param of TIMBRE_PARAMS) {
    const raw = Number(s.draft.patch[param.key])
    const pct = Number.isFinite(raw) ? Math.round(clamp01(raw) * 100) : 50
    if (pct !== 50) changed.push(param.title)
  }
  if (s.els.summary) {
    s.els.summary.textContent = changed.length ? `Изменено: ${changed.join(", ")}` : "Как основа"
    s.els.summary.dataset.changed = String(changed.length)
  }
}

function syncSlidersFromDraft(s) {
  for (const input of s.els.sliders || []) {
    const key = input.dataset.param
    const raw = Number(s.draft.patch[key])
    const pct = Number.isFinite(raw) ? Math.round(clamp01(raw) * 100) : 50
    input.value = String(pct)
    applySliderUI(s, input, pct)
  }
  updateSummary(s)
}

function syncFormFromDraft(s) {
  const name = String(s.draft.name || "")
  s.els.name.value = name
  s.els.nameCount.textContent = `${name.length} / ${TIMBRE_NAME_MAX}`
  s.els.base.value = s.draft.baseStyle
  s.els.baseMeta.textContent = styleMeta(s.draft.baseStyle)
  syncSlidersFromDraft(s)
}

function setNameError(s, message) {
  s.nameError = message || ""
  const el = s.els.nameError
  if (!el) return
  if (message) {
    el.textContent = message
    el.hidden = false
    s.els.name.setAttribute("aria-invalid", "true")
    s.els.name.setAttribute("aria-describedby", "tmb-name-hint tmb-name-error")
  } else {
    el.textContent = ""
    el.hidden = true
    s.els.name.removeAttribute("aria-invalid")
    s.els.name.setAttribute("aria-describedby", "tmb-name-hint")
  }
}

function clearNameError(s) {
  setNameError(s, "")
}

function setAlert(s, message) {
  const el = s.els.alert
  if (!el) return
  if (message) {
    el.textContent = message
    el.hidden = false
  } else {
    el.textContent = ""
    el.hidden = true
  }
}

function clearAlert(s) {
  setAlert(s, "")
}

function setAuditionError(s, message) {
  const el = s.els.auditionError
  if (!el) return
  if (message) {
    el.textContent = message
    el.hidden = false
  } else {
    el.textContent = ""
    el.hidden = true
  }
}

function focusName(s) {
  try {
    s.els.name.focus()
  } catch {
    /* ignore */
  }
  try {
    s.els.name.select?.()
  } catch {
    /* ignore */
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  Действия формы
// ────────────────────────────────────────────────────────────────────────────

function selectTimbre(s, id) {
  const timbre = s.timbres.find((item) => item.id === id)
  if (!timbre) return
  s.editingId = timbre.id
  s.draft = { name: timbre.name, baseStyle: timbre.baseStyle, patch: { ...timbre.patch } }
  clearNameError(s)
  clearAlert(s)
  syncFormFromDraft(s)
  syncListSelection(s)
  if (s.preview.want) schedulePreviewRestart(s)
}

function newDraft(s) {
  const keepBase = safeStyleId(s.draft.baseStyle) || safeStyleId(s.opts.baseStyle) || DEFAULT_BASE_STYLE
  s.editingId = null
  s.draft = { name: "", baseStyle: keepBase, patch: defaultPatch() }
  clearNameError(s)
  clearAlert(s)
  syncFormFromDraft(s)
  syncListSelection(s)
  if (s.preview.want) schedulePreviewRestart(s)
  focusName(s)
}

function resetSliders(s) {
  s.draft.patch = defaultPatch()
  syncSlidersFromDraft(s)
  if (s.preview.want) schedulePreviewRestart(s)
}

function readDraftFromForm(s) {
  // Перед сохранением берём актуальные значения прямо из контролов.
  s.draft.name = s.els.name.value
  const style = safeStyleId(s.els.base.value)
  if (style) s.draft.baseStyle = style
  for (const input of s.els.sliders || []) {
    const key = input.dataset.param
    if (!PARAM_BY_KEY[key]) continue
    const pct = Math.round(Number(input.value))
    if (Number.isFinite(pct)) s.draft.patch[key] = Math.min(100, Math.max(0, pct)) / 100
  }
}

function handleSave(s) {
  if (s.finished || s.saving) return
  readDraftFromForm(s)
  clearAlert(s)
  const name = s.els.name.value.trim()
  if (!name) {
    setNameError(s, "Придумай название тембра — например, «Мой ночной город».")
    focusName(s)
    return
  }
  if (name.length > TIMBRE_NAME_MAX) {
    setNameError(s, `Название должно быть короче: не больше ${TIMBRE_NAME_MAX} символов.`)
    focusName(s)
    return
  }
  clearNameError(s)
  const baseStyle = safeStyleId(s.draft.baseStyle) || DEFAULT_BASE_STYLE
  const patch = {}
  for (const key of TIMBRE_PATCH_KEYS) {
    const raw = Number(s.draft.patch[key])
    patch[key] = Number.isFinite(raw) ? Math.round(clamp01(raw) * 100) / 100 : 0.5
  }
  const existing = s.editingId ? s.timbres.find((timbre) => timbre.id === s.editingId) : null
  const id = existing ? existing.id : s.editingId || makeId(new Set(s.timbres.map((timbre) => timbre.id)))
  const timbre = { id, name, baseStyle, patch }
  const nextList = s.timbres.map((item) => ({ ...item, patch: { ...item.patch } }))
  if (existing) {
    const index = nextList.findIndex((item) => item.id === existing.id)
    nextList[index] = clone(timbre)
  } else {
    nextList.push(clone(timbre))
  }
  s.saving = true
  let savedList
  try {
    savedList = saveCustomTimbres(nextList)
  } catch (error) {
    s.saving = false
    console.warn("[timbre-builder] не удалось сохранить тембр", error)
    setAlert(s, "Не получилось сохранить тембр в память браузера. Проверь, не запрещено ли хранилище сайта, и попробуй ещё раз.")
    return
  }
  s.saving = false
  s.timbres = savedList
  const saved = savedList.find((item) => item.id === id) || clone(timbre)
  finishSession(s, { action: "saved", timbre: clone(saved) })
}

function handleDelete(s) {
  if (s.finished) return
  const id = s.editingId
  if (!id) return
  const existing = s.timbres.find((timbre) => timbre.id === id)
  if (!existing) return
  let confirmed = false
  try {
    confirmed = typeof window.confirm === "function" ? window.confirm(`Удалить тембр «${existing.name}»? Его нельзя будет вернуть.`) : true
  } catch {
    confirmed = false
  }
  if (!confirmed) {
    try {
      s.els.deleteBtn.focus({ preventScroll: true })
    } catch {
      /* ignore */
    }
    return
  }
  const nextList = s.timbres.filter((timbre) => timbre.id !== id)
  let savedList
  try {
    savedList = saveCustomTimbres(nextList)
  } catch (error) {
    console.warn("[timbre-builder] не удалось удалить тембр", error)
    setAlert(s, "Не получилось удалить тембр: память браузера недоступна. Попробуй ещё раз.")
    return
  }
  s.timbres = savedList
  finishSession(s, { action: "deleted", id })
}

function handleFieldEvent(s, event) {
  if (s.finished) return
  const target = event.target
  if (!target || typeof target.closest !== "function") return
  if (target === s.els.name) {
    s.draft.name = target.value
    if (s.els.nameCount) s.els.nameCount.textContent = `${target.value.length} / ${TIMBRE_NAME_MAX}`
    if (s.nameError && target.value.trim() && target.value.trim().length <= TIMBRE_NAME_MAX) clearNameError(s)
    return
  }
  if (target === s.els.base) {
    const next = safeStyleId(target.value)
    if (s.els.baseMeta) s.els.baseMeta.textContent = styleMeta(next || s.draft.baseStyle)
    if (!next || next === s.draft.baseStyle) return
    s.draft.baseStyle = next
    if (s.preview.want) schedulePreviewRestart(s)
    return
  }
  if (target.classList && target.classList.contains("tmb-range")) {
    const key = target.dataset.param
    if (!PARAM_BY_KEY[key]) return
    let pct = Math.round(Number(target.value))
    if (!Number.isFinite(pct)) pct = 50
    pct = Math.min(100, Math.max(0, pct))
    if (target.value !== String(pct)) target.value = String(pct)
    applySliderUI(s, target, pct)
    const previousRaw = Number(s.draft.patch[key])
    const previous = Number.isFinite(previousRaw) ? Math.round(clamp01(previousRaw) * 100) : 50
    if (previous === pct) return
    s.draft.patch[key] = pct / 100
    updateSummary(s)
    if (s.preview.want) schedulePreviewRestart(s)
  }
}

// ────────────────────────────────────────────────────────────────────────────
//  Превью: 8-тактовое демо на собственном ленивом DawEngine, по кругу
// ────────────────────────────────────────────────────────────────────────────

function applyCustomTimbre(project, timbre) {
  if (typeof studioModel.setCustomTimbre === "function") {
    try {
      return studioModel.setCustomTimbre(project, timbre)
    } catch {
      /* ниже — локальный fallback */
    }
  }
  const next = clone(project)
  next.customTimbre = clone(timbre)
  if (safeStyleId(timbre.baseStyle)) next.style = timbre.baseStyle
  return next
}

/** Собрать 8-тактовую демо-партитуру: основа + текущий patch. */
function buildPreviewScore(baseStyle, patch) {
  const styleId = safeStyleId(baseStyle) || DEFAULT_BASE_STYLE
  let project = studioModel.createStudioProject({ style: styleId, seed: DEMO_SEED })
  if (typeof studioModel.buildBaseProject === "function") {
    const built = studioModel.buildBaseProject(project, { style: styleId, seed: DEMO_SEED, bars: DEMO_BARS })
    if (built) project = built
  }
  const timbre = { id: "timbre-demo", name: "Пример", baseStyle: styleId, patch: normalizeTimbrePatch(patch) }
  project = applyCustomTimbre(project, timbre)
  let score = studioModel.compileStudioScore(project)
  if (!score || !Array.isArray(score.events)) throw new Error("Не удалось собрать демо-фрагмент.")
  if (!score.customTimbre) score = { ...score, customTimbre: clone(timbre) }
  const totalBeats = Number(score.totalBeats) > 0 ? Number(score.totalBeats) : DEMO_BARS * 4
  return { score, mix: project.mix || undefined, totalBeats }
}

function describePreviewError(error) {
  let text = error && error.message ? String(error.message) : "не получилось включить звук"
  if (text === "closed") text = "окно закрыто"
  text = text.replace(/\s+/g, " ").trim().slice(0, 220)
  if (!text) text = "не получилось включить звук"
  return `Прослушивание не запустилось: ${text}. Ползунки и сохранение работают и без него.`
}

function ensurePreviewEngine(s) {
  const p = s.preview
  if (p.engine) return Promise.resolve(p.engine)
  if (!p.enginePromise) {
    p.enginePromise = (async () => {
      let mod
      try {
        mod = await import("../daw/audio.js")
      } catch {
        throw new Error("не удалось загрузить звуковой движок")
      }
      if (s.finished) throw new Error("closed")
      const Engine = mod && mod.DawEngine
      if (typeof Engine !== "function") throw new Error("звуковой движок недоступен")
      let engine
      try {
        engine = new Engine({
          onEnded: () => {
            if (session === s) handlePreviewEnded(s)
          },
          onError: (error) => {
            if (session === s) handlePreviewError(s, error)
          },
        })
      } catch {
        throw new Error("не удалось создать аудиодвижок")
      }
      let supported = true
      try {
        supported = Boolean(engine.supported)
      } catch {
        supported = false
      }
      if (!supported) {
        try {
          engine.dispose?.()
        } catch {
          /* ignore */
        }
        throw new Error("этот браузер не умеет воспроизводить звук через Web Audio")
      }
      if (s.finished) {
        try {
          engine.dispose?.()
        } catch {
          /* ignore */
        }
        throw new Error("closed")
      }
      p.engine = engine
      return engine
    })().catch((error) => {
      p.enginePromise = null
      throw error
    })
  }
  return p.enginePromise
}

function startPreview(s) {
  const p = s.preview
  p.want = true
  p.error = ""
  if (p.timer) {
    clearTimeout(p.timer)
    p.timer = 0
  }
  void runPreview(s)
}

function stopPreview(s) {
  const p = s.preview
  p.want = false
  p.loading = false
  p.playing = false
  if (p.timer) {
    clearTimeout(p.timer)
    p.timer = 0
  }
  p.token += 1
  stopPreviewLoop(s)
  try {
    p.engine?.stop?.()
  } catch {
    /* ignore */
  }
  p.error = ""
  updatePreviewUI(s)
}

function togglePreview(s) {
  const p = s.preview
  if (p.want || p.loading || p.playing) stopPreview(s)
  else startPreview(s)
}

async function runPreview(s) {
  const p = s.preview
  if (s.finished || !p.want) return
  const token = ++p.token
  p.loading = true
  p.playing = false
  p.error = ""
  updatePreviewUI(s)
  let engine
  try {
    engine = await ensurePreviewEngine(s)
  } catch (error) {
    if (session !== s || s.finished || p.token !== token) return
    p.loading = false
    p.playing = false
    p.want = false
    p.error = describePreviewError(error)
    updatePreviewUI(s)
    return
  }
  if (session !== s || s.finished || p.token !== token || !p.want) return
  let built
  try {
    built = buildPreviewScore(s.draft.baseStyle, s.draft.patch)
  } catch (error) {
    if (session !== s || s.finished || p.token !== token) return
    p.loading = false
    p.playing = false
    p.want = false
    p.error = describePreviewError(error)
    updatePreviewUI(s)
    return
  }
  p.baseStyle = s.draft.baseStyle
  p.lastScore = built.score
  p.totalBeats = built.totalBeats
  try {
    engine.stop()
    if (typeof engine.setLoop === "function") engine.setLoop(true)
    await engine.play(built.score, built.mix)
  } catch (error) {
    if (session !== s || s.finished || p.token !== token) return
    p.loading = false
    p.playing = false
    p.want = false
    p.error = describePreviewError(error)
    updatePreviewUI(s)
    return
  }
  if (session !== s || s.finished || p.token !== token || !p.want) {
    if (session === s && !s.finished && p.token === token && !p.want) {
      try {
        engine.stop()
      } catch {
        /* ignore */
      }
    }
    return
  }
  p.loading = false
  p.playing = true
  p.position = 0
  updatePreviewUI(s)
  startPreviewLoop(s)
}

function schedulePreviewRestart(s) {
  const p = s.preview
  if (!p.want) return
  if (p.timer) clearTimeout(p.timer)
  p.timer = setTimeout(() => {
    p.timer = 0
    if (session !== s || s.finished || !p.want) return
    void runPreview(s)
  }, RESTART_DEBOUNCE_MS)
}

function handlePreviewEnded(s) {
  if (s.finished || session !== s) return
  const p = s.preview
  p.loading = false
  p.playing = false
  p.want = false
  stopPreviewLoop(s)
  updatePreviewUI(s)
}

function handlePreviewError(s, error) {
  if (s.finished || session !== s) return
  const p = s.preview
  p.token += 1
  p.loading = false
  p.playing = false
  p.want = false
  stopPreviewLoop(s)
  try {
    p.engine?.stop?.()
  } catch {
    /* ignore */
  }
  p.error = describePreviewError(error)
  updatePreviewUI(s)
}

function stopPreviewLoop(s) {
  const p = s.preview
  if (p.raf) {
    try {
      cancelAnimationFrame(p.raf)
    } catch {
      /* ignore */
    }
    p.raf = 0
  }
}

function startPreviewLoop(s) {
  const p = s.preview
  stopPreviewLoop(s)
  const tick = () => {
    if (session !== s || s.finished || !p.playing) return
    const engine = p.engine
    if (!engine) return
    let playingNow = true
    try {
      playingNow = typeof engine.isPlaying === "boolean" ? engine.isPlaying : true
    } catch {
      playingNow = true
    }
    if (!playingNow) {
      p.playing = false
      p.want = false
      updatePreviewUI(s)
      return
    }
    let raw = 0
    try {
      raw = Number(engine.getPosition())
    } catch {
      raw = 0
    }
    updatePreviewPosition(s, Number.isFinite(raw) ? raw : 0)
    try {
      p.raf = requestAnimationFrame(tick)
    } catch {
      p.raf = 0
    }
  }
  updatePreviewPosition(s, 0)
  try {
    p.raf = requestAnimationFrame(tick)
  } catch {
    p.raf = 0
  }
}

function updatePreviewPosition(s, beat) {
  const p = s.preview
  if (!s.els.auditionPos || !s.els.progress) return
  const total = p.totalBeats > 0 ? p.totalBeats : DEMO_BARS * 4
  const totalBars = Math.max(1, Math.round(total / 4))
  let pos = Number(beat)
  if (!Number.isFinite(pos) || pos < 0) pos = 0
  if (pos > total) pos = ((pos % total) + total) % total
  const bar = Math.floor(pos / 4) + 1
  const beatInBar = Math.floor(pos % 4) + 1
  const text = `Такт ${String(bar).padStart(2, "0")} · доля ${beatInBar} / ${totalBars}`
  if (s.els.auditionPos.textContent !== text) s.els.auditionPos.textContent = text
  const pct = Math.max(0, Math.min(100, (pos / total) * 100))
  s.els.progress.style.width = `${pct.toFixed(2)}%`
  s.els.audition.dataset.position = pos.toFixed(2)
  s.els.audition.dataset.bar = String(bar)
  p.position = pos
}

function updatePreviewUI(s) {
  const p = s.preview
  const btn = s.els.audition
  if (!btn) return
  const active = Boolean(p.want || p.loading || p.playing)
  btn.classList.toggle("is-playing", active)
  btn.setAttribute("aria-pressed", String(active))
  btn.dataset.playing = p.playing ? "true" : "false"
  btn.dataset.loading = p.loading ? "true" : "false"
  btn.setAttribute("aria-label", active ? "Остановить пример" : "Послушать пример — 8 тактов")
  if (s.els.auditionLabel) s.els.auditionLabel.textContent = active ? "Остановить" : "Послушать пример"
  let state
  if (p.loading) state = "Готовим звук…"
  else if (p.playing) state = "Играет · 8 тактов по кругу"
  else state = "8 тактов · по кругу"
  if (s.els.auditionState && s.els.auditionState.textContent !== state) s.els.auditionState.textContent = state
  setAuditionError(s, p.error)
  if (!p.playing && !p.loading) updatePreviewPosition(s, 0)
}

// ────────────────────────────────────────────────────────────────────────────
//  События окна
// ────────────────────────────────────────────────────────────────────────────

function getFocusable(s) {
  if (!s.dialog) return []
  const nodes = Array.from(s.dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
  return nodes.filter((el) => {
    if (el.disabled) return false
    if (typeof el.tabIndex === "number" && el.tabIndex < 0) return false
    if (el.getAttribute("type") === "hidden") return false
    if (el.closest("[hidden]")) return false
    if (el.getAttribute("aria-hidden") === "true") return false
    if (el.getClientRects().length === 0) return false
    let style
    try {
      style = window.getComputedStyle(el)
    } catch {
      return true
    }
    return style.visibility !== "hidden" && style.display !== "none"
  })
}

function moveFocusInDialog(s, backwards) {
  const list = getFocusable(s)
  if (!list.length) {
    try {
      s.dialog.focus({ preventScroll: true })
    } catch {
      /* ignore */
    }
    return
  }
  const active = document.activeElement
  const index = list.indexOf(active)
  let next
  if (backwards) next = index <= 0 ? list[list.length - 1] : list[index - 1]
  else next = index < 0 || index >= list.length - 1 ? list[0] : list[index + 1]
  try {
    next.focus()
  } catch {
    try {
      next.focus()
    } catch {
      /* ignore */
    }
  }
}

function bindEvents(s) {
  const { root, dialog } = s
  const form = s.els.form
  if (!root || !dialog || !form) throw new Error("timbre-builder: не найдены элементы окна")

  // Клик по подложке: только если и pointerdown, и click пришлись на саму подложку
  // (чтобы отпускание ползунка за пределами окна не закрывало его).
  on(s, root, "pointerdown", (event) => {
    s.backdropDown = event.target === root
  })
  on(s, root, "click", (event) => {
    const wasBackdrop = s.backdropDown
    s.backdropDown = false
    if (event.target === root && wasBackdrop) finishSession(s, { action: "closed" })
  })

  on(s, dialog, "keydown", (event) => {
    if (s.finished) return
    if (event.key === "Escape" || event.code === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) finishSession(s, { action: "closed" })
      return
    }
    if (event.key === "Tab") {
      event.preventDefault()
      event.stopPropagation()
      moveFocusInDialog(s, event.shiftKey)
      return
    }
    // Не даём глобальным хоткеям студии (Пробел/P/L/стрелки/Esc/?) срабатывать,
    // пока открыт конструктор; поведение самих контролов внутри окна сохраняется.
    event.stopPropagation()
  })

  // Escape, если фокус вдруг оказался вне окна (inert/focusin-ловушка обычно не дают).
  on(s, window, "keydown", (event) => {
    if (s.finished || session !== s) return
    if (event.defaultPrevented) return
    if (event.key !== "Escape" && event.code !== "Escape") return
    event.preventDefault()
    finishSession(s, { action: "closed" })
  })

  on(s, document, "focusin", (event) => {
    if (s.finished || session !== s || !s.root) return
    if (s.root.contains(event.target)) return
    const list = getFocusable(s)
    const target = list[0] || s.dialog
    try {
      target.focus({ preventScroll: true })
    } catch {
      /* ignore */
    }
  })

  on(s, dialog, "click", (event) => {
    if (s.finished) return
    const target = event.target && typeof event.target.closest === "function" ? event.target.closest("[data-action]") : null
    if (!target || !dialog.contains(target)) return
    const action = target.dataset.action
    if (action === "audition") {
      event.preventDefault()
      togglePreview(s)
      return
    }
    if (action === "close" || action === "cancel") {
      event.preventDefault()
      finishSession(s, { action: "closed" })
      return
    }
    if (action === "new") {
      event.preventDefault()
      newDraft(s)
      return
    }
    if (action === "select") {
      event.preventDefault()
      selectTimbre(s, target.dataset.id || "")
      return
    }
    if (action === "reset") {
      event.preventDefault()
      resetSliders(s)
      return
    }
    if (action === "delete") {
      event.preventDefault()
      handleDelete(s)
    }
  })

  on(s, form, "submit", (event) => {
    event.preventDefault()
    handleSave(s)
  })
  on(s, form, "input", (event) => handleFieldEvent(s, event))
  on(s, form, "change", (event) => handleFieldEvent(s, event))
}

// ────────────────────────────────────────────────────────────────────────────
//  Отладочный хук для e2e (window.__timbreBuilder), только пока окно открыто
// ────────────────────────────────────────────────────────────────────────────

function snapshotState(s) {
  const p = s.preview
  const score = p.lastScore
  return {
    open: true,
    embed: Boolean(s.embed),
    geo: s.embedGeo ? { ...s.embedGeo } : null,
    playing: p.playing,
    loading: p.loading,
    wantPlaying: p.want,
    looping: Boolean(p.engine && p.engine.isLooping === true),
    position: Math.round(p.position * 1000) / 1000,
    totalBeats: p.totalBeats,
    bars: DEMO_BARS,
    previewError: p.error,
    previewScore: score
      ? {
          totalBeats: score.totalBeats,
          eventCount: Array.isArray(score.events) ? score.events.length : 0,
          style: score.style || null,
          customTimbre: score.customTimbre ? clone(score.customTimbre) : null,
        }
      : null,
    editingId: s.editingId,
    baseStyle: s.draft.baseStyle,
    name: s.draft.name,
    patch: { ...s.draft.patch },
    nameError: s.nameError,
    count: s.timbres.length,
    timbres: s.timbres.map((timbre) => ({ id: timbre.id, name: timbre.name, baseStyle: timbre.baseStyle })),
    positionText: s.els.auditionPos ? s.els.auditionPos.textContent : "",
    stateText: s.els.auditionState ? s.els.auditionState.textContent : "",
    auditionLabel: s.els.auditionLabel ? s.els.auditionLabel.textContent : "",
    dialogRect: rectOf(s.dialog),
    overlayRect: rectOf(s.root),
    viewport: { width: window.innerWidth, height: window.innerHeight },
  }
}

function installDebug(s) {
  if (typeof window === "undefined") return
  try {
    s.debugPrev = window.__timbreBuilder
    s.debugInstalled = true
    window.__timbreBuilder = {
      getState: () => (session === s && !s.finished ? snapshotState(s) : { open: false }),
      close: () => closeTimbreBuilder(),
      stopPreview: () => {
        if (session === s) stopPreview(s)
      },
    }
  } catch {
    s.debugInstalled = false
  }
}
