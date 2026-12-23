/**
 * Тесты «Свободной студии» (v2): модель свободных клипов и событий.
 * Запуск из корня сайта: `node --test` (или `node --test tests/studio.test.mjs`).
 */
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

import { makeRng } from "../assets/js/rng.js"
import {
  STYLES,
  KEYS,
  SCALES,
  FORMS,
  SECTION_TYPES,
  TRACKS,
  TRACK_IDS,
  DRUM_KINDS,
  PERC_KINDS,
  FX_KINDS,
  isTrackInStyle,
  TRACK_STYLES,
  DEFAULT_CLIP_DENSITY,
  DEFAULT_CLIP_VARIATION,
  defaultMix,
  generateStructure,
  compileScore as compileV1Score,
  chooseProgression,
} from "../assets/js/daw/generator.js"
import { createProject, newSeed } from "../assets/js/daw/model.js"
import * as Studio from "../assets/js/studio/model.js"
import {
  STUDIO_STORAGE_KEY,
  STUDIO_MIN_BARS,
  STUDIO_MAX_BARS,
  STUDIO_SNAP_BEATS,
  EVENT_SNAP_BEATS,
  BASE_BARS_OPTIONS,
  normalizeCustomTimbre,
  setCustomTimbre,
  clearCustomTimbre,
  planClipGroupMove,
  moveClips,
  removeClips,
  planEventGroupMove,
  moveEvents,
  removeEvents,
  createStudioProject,
  normalizeStudioProject,
  buildBaseProject,
  clearStudioClips,
  resetStudioProject,
  generateClipPreview,
  addGeneratedClip,
  addGeneratedSection,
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
  clearClipEvents,
  compileStudioScore,
  getMix,
  setMix,
  toggleMute,
  toggleSolo,
  setTrackVolume,
  setMaster,
  transposeComposition,
  transposeClips,
  transposeEvents,
  clipAuditionStartBeat,
  shiftKey,
} from "../assets/js/studio/model.js"

// ────────────────────────────────────────────────────────────────────────────
//  Помощники
// ────────────────────────────────────────────────────────────────────────────

const clone = (value) => JSON.parse(JSON.stringify(value))
const r3 = (value) => Math.round(value * 1000) / 1000
const tonicOf = (project) => 48 + (KEYS[project.key] || KEYS.C).semitone
const clipById = (project, id) => project.clips.find((clip) => clip.id === id)
const firstClipOfTrack = (project, trackId) => project.clips.find((clip) => clip.trackId === trackId)
const chorusClipOfTrack = (project, trackId) => project.clips.find((clip) => clip.trackId === trackId && clip.character === "chorus")

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

function assertValidEvent(trackId, event, len, tag = "") {
  assert.ok(event && typeof event === "object" && !Array.isArray(event), `${tag}: событие не объект`)
  assert.ok(Number.isFinite(event.beat) && event.beat >= 0, `${tag}: beat ${event.beat}`)
  assert.ok(event.beat < len, `${tag}: beat ${event.beat} вне [0, ${len})`)
  assert.ok(Math.abs(event.beat * 4 - Math.round(event.beat * 4)) < 1e-9, `${tag}: beat ${event.beat} не на 0.25-сетке`)
  assert.ok(Number.isFinite(event.vel) && event.vel >= 0.05 - 1e-9 && event.vel <= 1 + 1e-9, `${tag}: vel ${event.vel}`)

  if (trackId === "drums") {
    assert.equal(event.kind, "drum", `${tag}: kind`)
    assert.ok(DRUM_KINDS.includes(event.drum), `${tag}: барабан ${event.drum}`)
    assert.deepEqual(Object.keys(event).sort(), ["beat", "drum", "kind", "vel"], `${tag}: поля drum`)
    return
  }
  if (trackId === "perc") {
    assert.equal(event.kind, "drum", `${tag}: kind`)
    assert.ok(PERC_KINDS.includes(event.drum), `${tag}: перкуссия ${event.drum}`)
    assert.equal(event.dur, 0.25, `${tag}: perc dur`)
    assert.deepEqual(Object.keys(event).sort(), ["beat", "drum", "dur", "kind", "vel"], `${tag}: поля perc`)
    return
  }
  if (trackId === "texture" || trackId === "fx") {
    assert.equal(event.kind, "fx", `${tag}: kind`)
    assert.ok(FX_KINDS.includes(event.fx), `${tag}: fx ${event.fx}`)
    assert.ok(Number.isFinite(event.dur) && event.dur > 0, `${tag}: dur ${event.dur}`)
    assert.ok(event.beat + event.dur <= len + 1e-9, `${tag}: ${event.fx} выходит за клип (${event.beat}+${event.dur} > ${len})`)
    const keys = ["beat", "dur", "fx", "kind", "vel"]
    if (event.midi !== undefined) keys.push("midi")
    assert.deepEqual(Object.keys(event).sort(), keys.sort(), `${tag}: поля fx`)
    if (event.fx === "chime") {
      assert.ok(Number.isInteger(event.midi), `${tag}: chime без целого midi`)
    }
    if (event.midi !== undefined) assert.ok(Number.isInteger(event.midi) && event.midi >= 0 && event.midi <= 127, `${tag}: midi ${event.midi}`)
    return
  }
  assert.equal(event.kind, "note", `${tag}: kind`)
  assert.ok(Number.isInteger(event.midi) && event.midi >= 0 && event.midi <= 127, `${tag}: midi ${event.midi}`)
  assert.ok(Number.isFinite(event.dur) && event.dur > 0, `${tag}: dur ${event.dur}`)
  assert.ok(event.beat + event.dur <= len + 1e-9, `${tag}: нота выходит за клип (${event.beat}+${event.dur} > ${len})`)
  assert.deepEqual(Object.keys(event).sort(), ["beat", "dur", "kind", "midi", "vel"], `${tag}: поля note`)
}

function assertEventsArray(trackId, events, len, tag = "") {
  assert.ok(Array.isArray(events), `${tag}: events не массив`)
  for (let i = 0; i < events.length; i += 1) {
    assertValidEvent(trackId, events[i], len, `${tag}[${i}]`)
    if (i > 0) assert.ok(events[i].beat >= events[i - 1].beat - 1e-9, `${tag}: события не отсортированы по beat`)
  }
}

/** Полная проверка инвариантов studio-проекта + round-trip normalize. */
function assertStudioProject(project, tag = "") {
  assert.ok(project && typeof project === "object" && !Array.isArray(project), `${tag}: проект не объект`)
  assert.deepEqual(
    Object.keys(project).sort(),
    ["bars", "bpm", "clips", "customTimbre", "form", "key", "mix", "mode", "nextClipId", "progression", "scale", "seed", "style", "version"].sort(),
    `${tag}: поля проекта`
  )
  // v2.6: customTimbre — null или валидный нормализованный пресет; style = baseStyle.
  if (project.customTimbre === null) {
    // ок
  } else {
    assert.ok(project.customTimbre && typeof project.customTimbre === "object", `${tag}: customTimbre не объект`)
    assert.deepEqual(normalizeCustomTimbre(project.customTimbre), project.customTimbre, `${tag}: customTimbre не нормализован`)
    assert.equal(project.style, project.customTimbre.baseStyle, `${tag}: style должен совпадать с customTimbre.baseStyle`)
  }
  assert.equal(project.version, 2, `${tag}: version`)
  assert.equal(project.mode, "studio", `${tag}: mode`)
  assert.ok(STYLES[project.style], `${tag}: style ${project.style}`)
  assert.ok(KEYS[project.key], `${tag}: key ${project.key}`)
  assert.ok(SCALES[project.scale], `${tag}: scale ${project.scale}`)
  assert.ok(FORMS[project.form], `${tag}: form ${project.form}`)
  assert.ok(Number.isInteger(project.bpm) && project.bpm >= 72 && project.bpm <= 150, `${tag}: bpm ${project.bpm}`)
  assert.ok(Number.isInteger(project.seed) && project.seed >= 0 && project.seed <= 999999, `${tag}: seed ${project.seed}`)
  assert.ok(Array.isArray(project.progression) && project.progression.length === 4, `${tag}: progression`)
  for (const degree of project.progression) assert.ok(Number.isInteger(degree) && degree >= 0 && degree <= 6, `${tag}: ступень ${degree}`)
  assert.ok(Number.isInteger(project.bars) && project.bars >= STUDIO_MIN_BARS && project.bars <= STUDIO_MAX_BARS, `${tag}: bars ${project.bars}`)
  assert.ok(Array.isArray(project.clips), `${tag}: clips не массив`)
  assert.ok(Number.isInteger(project.nextClipId) && project.nextClipId >= 1, `${tag}: nextClipId ${project.nextClipId}`)

  const ids = new Set()
  let maxEndBeat = 0
  for (const clip of project.clips) {
    assert.ok(clip && typeof clip === "object", `${tag}: клип не объект`)
    assert.deepEqual(
      Object.keys(clip).sort(),
      ["bars", "character", "density", "edited", "events", "generatedEvents", "id", "seed", "startBeat", "trackId", "variation"].sort(),
      `${tag}: поля клипа ${clip.id}`
    )
    assert.equal(typeof clip.id, "string")
    assert.ok(clip.id.length > 0, `${tag}: пустой id клипа`)
    assert.ok(!ids.has(clip.id), `${tag}: дубль id клипа ${clip.id}`)
    ids.add(clip.id)
    assert.ok(TRACK_IDS.includes(clip.trackId), `${tag}: trackId ${clip.trackId}`)
    assert.ok([1, 2, 4, 8].includes(clip.bars), `${tag}: bars клипа ${clip.bars}`)
    const len = clip.bars * 4
    assert.ok(Number.isFinite(clip.startBeat) && clip.startBeat >= 0, `${tag}: startBeat ${clip.startBeat}`)
    assert.ok(Math.abs(clip.startBeat * 2 - Math.round(clip.startBeat * 2)) < 1e-9, `${tag}: startBeat ${clip.startBeat} не на 0.5-сетке`)
    assert.ok(clip.startBeat <= (STUDIO_MAX_BARS - clip.bars) * 4 + 1e-9, `${tag}: startBeat ${clip.startBeat} выходит за 64 такта`)
    assert.ok(SECTION_TYPES[clip.character], `${tag}: character ${clip.character}`)
    assert.ok(Number.isInteger(clip.seed) && clip.seed >= 0 && clip.seed <= 999999, `${tag}: seed клипа ${clip.seed}`)
    assert.ok(typeof clip.density === "number" && clip.density >= 0 && clip.density <= 1, `${tag}: density ${clip.density}`)
    assert.ok(typeof clip.variation === "number" && clip.variation >= 0 && clip.variation <= 1, `${tag}: variation ${clip.variation}`)
    assert.equal(typeof clip.edited, "boolean", `${tag}: edited`)
    assertEventsArray(clip.trackId, clip.events, len, `${tag}/${clip.id}/events`)
    assertEventsArray(clip.trackId, clip.generatedEvents, len, `${tag}/${clip.id}/generatedEvents`)
    maxEndBeat = Math.max(maxEndBeat, clip.startBeat + len)

    const numeric = /^clip-(\d+)$/.exec(clip.id)
    if (numeric) assert.ok(project.nextClipId > Number(numeric[1]), `${tag}: nextClipId ${project.nextClipId} должен быть > ${clip.id}`)
  }
  assert.ok(Math.ceil(maxEndBeat / 4) <= project.bars, `${tag}: bars ${project.bars} не покрывает клипы (нужно ${Math.ceil(maxEndBeat / 4)})`)

  // Микс всегда полный и валидный.
  assert.ok(project.mix && typeof project.mix === "object", `${tag}: mix`)
  assert.deepEqual(Object.keys(project.mix).sort(), ["master", "muted", "solo", "volumes"], `${tag}: поля mix`)
  for (const trackId of TRACK_IDS) {
    assert.ok(typeof project.mix.volumes[trackId] === "number" && project.mix.volumes[trackId] >= 0 && project.mix.volumes[trackId] <= 1, `${tag}: громкость ${trackId}`)
  }
  assert.ok(Array.isArray(project.mix.muted) && project.mix.muted.every((id) => TRACK_IDS.includes(id)), `${tag}: muted`)
  assert.ok(Array.isArray(project.mix.solo) && project.mix.solo.every((id) => TRACK_IDS.includes(id)), `${tag}: solo`)
  assert.equal(new Set(project.mix.muted).size, project.mix.muted.length, `${tag}: дубли muted`)
  assert.equal(new Set(project.mix.solo).size, project.mix.solo.length, `${tag}: дубли solo`)
  assert.ok(typeof project.mix.master === "number" && project.mix.master >= 0 && project.mix.master <= 1, `${tag}: master`)

  // Партитура собирается и согласована с bars.
  const score = compileStudioScore(project)
  assert.equal(score.mode, "studio", `${tag}: mode партитуры`)
  assert.equal(score.totalBeats, project.bars * 4, `${tag}: totalBeats`)
  assert.ok(Array.isArray(score.events), `${tag}: events партитуры`)

  // Валидный проект проходит normalize без изменений (round-trip).
  assert.deepEqual(normalizeStudioProject(clone(project)), project, `${tag}: normalize(round-trip)`)
}

const countByTrack = (events) => {
  const out = Object.fromEntries(TRACK_IDS.map((id) => [id, 0]))
  for (const event of events) out[event.track] += 1
  return out
}

// ────────────────────────────────────────────────────────────────────────────
//  Константы, экспорты, ESM
// ────────────────────────────────────────────────────────────────────────────

test("константы и обязательные экспорты studio/model.js", () => {
  assert.equal(STUDIO_STORAGE_KEY, "iteration8:daw-studio:v2")
  assert.equal(STUDIO_MIN_BARS, 4)
  assert.equal(STUDIO_MAX_BARS, 64)
  assert.equal(STUDIO_SNAP_BEATS, 0.5)
  assert.equal(EVENT_SNAP_BEATS, 0.25)
  assert.deepEqual(BASE_BARS_OPTIONS, [8, 12, 16, 20, 24, 28, 32, 40, 48], "v2.5: варианты длины основы")
  const fns = [
    "createStudioProject", "normalizeStudioProject", "buildBaseProject", "clearStudioClips", "resetStudioProject",
    "generateClipPreview", "addGeneratedClip", "duplicateClip", "regenerateClip", "removeClip", "moveClip",
    "setBars", "setStyle", "setBpm", "addEvent", "updateEvent", "removeEvent", "restoreClipEvents",
    "compileStudioScore", "getMix", "setMix", "toggleMute", "toggleSolo", "setTrackVolume", "setMaster",
    "addGeneratedSection", "clearClipEvents",
    "normalizeCustomTimbre", "setCustomTimbre", "clearCustomTimbre",
    "planClipGroupMove", "moveClips", "removeClips",
    "planEventGroupMove", "moveEvents", "removeEvents",
    "transposeComposition", "transposeClips", "transposeEvents", "shiftKey",
  ]
  for (const name of fns) assert.equal(typeof Studio[name], "function", `экспорт ${name}`)
  assert.notEqual(STUDIO_STORAGE_KEY, "iteration8:daw:v1", "ключ localStorage отдельный от v1")
})

test("studio/model.js — чистый ESM: только относительные импорты, без DOM/Node", () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(join(here, "..", "assets", "js", "studio", "model.js"), "utf8")
  const imports = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1])
  assert.deepEqual(imports.slice().sort(), ["../daw/generator.js", "../daw/model.js"])
  for (const specifier of imports) {
    assert.ok(specifier.startsWith("./") || specifier.startsWith("../"), `импорт ${specifier}`)
    assert.ok(specifier.endsWith(".js"))
  }
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
  for (const banned of ["document.", "window.", "localStorage", "sessionStorage", "require(", "process.", "fetch(", "XMLHttpRequest", "node:", "import("]) {
    assert.ok(!code.includes(banned), `найдено «${banned}» — модуль должен быть пригоден для браузера и Node`)
  }
  assert.ok(!/\bfrom\s+["'](?!\.)/.test(source), "bare-импорты запрещены")
})

// ────────────────────────────────────────────────────────────────────────────
//  createStudioProject
// ────────────────────────────────────────────────────────────────────────────

test("createStudioProject: v2.9 дефолт — 32 клипа, 9 дорожек, 20 тактов, 707 событий; night-палитра без perc", () => {
  const project = createStudioProject()
  assertStudioProject(project, "default")
  assert.equal(project.version, 2)
  assert.equal(project.mode, "studio")
  assert.equal(project.seed, 4821)
  assert.equal(project.style, "night")
  assert.equal(project.form, "classic")
  assert.equal(project.key, "A")
  assert.equal(project.scale, "minor")
  assert.equal(project.bpm, 100)
  assert.deepEqual(project.progression, [0, 5, 2, 6])
  assert.equal(project.bars, 20)
  assert.deepEqual(project.mix, defaultMix())

  assert.equal(project.clips.length, 32, "32 активных клипа на дефолте")
  assert.equal(project.nextClipId, 33)
  assert.deepEqual(project.clips.map((c) => c.id), Array.from({ length: 32 }, (_, i) => `clip-${i + 1}`))
  // Состав по секциям (v2.9): intro 3 (bass/chords/fx), verse 5 (+fx), chorus 8 (+keys+fx; без perc — night),
  // outro 3. Итого 3 + 5 + 8 + 5 + 8 + 3 = 32 клипа.
  const perSection = {}
  for (const clip of project.clips) {
    perSection[clip.character] = perSection[clip.character] || []
    perSection[clip.character].push(clip.trackId)
  }
  assert.deepEqual(perSection.intro, ["bass", "chords", "fx"])
  assert.deepEqual(perSection.verse, ["drums", "bass", "chords", "fx", "texture", "drums", "bass", "chords", "fx", "texture"], "два куплета по 5 клипов (добавлен fx)")
  const chorusNight = ["drums", "bass", "chords", "keys", "arp", "melody", "fx", "texture"]
  assert.deepEqual(perSection.chorus, [...chorusNight, ...chorusNight], "два припева: 7 непрерывных слоёв (без perc в night) + fx")
  assert.deepEqual(perSection.outro, ["bass", "chords", "fx"])
  assert.deepEqual(project.clips.map((c) => [c.character, c.startBeat, c.bars]).filter((_, i) => [0, 3, 8, 16, 21, 29].includes(i)), [
    ["intro", 0, 2],
    ["verse", 8, 4],
    ["chorus", 24, 4],
    ["verse", 40, 4],
    ["chorus", 56, 4],
    ["outro", 72, 2],
  ])
  // Клипы не пересекаются и покрывают таймлайн до 20 тактов.
  let cursor = 0
  assert.deepEqual(project.clips.map((c) => c.startBeat).sort((a, b) => a - b).filter((v, i, arr) => i === 0 || v !== arr[i - 1]), [0, 8, 24, 40, 56, 72])
  for (const clip of project.clips) {
    assert.equal(clip.edited, false)
    assert.ok(clip.events.length > 0, `${clip.id}: пустой клип`)
    assert.deepEqual(clip.generatedEvents, clip.events)
    assert.notEqual(clip.generatedEvents, clip.events, "events и generatedEvents — независимые копии")
    assert.ok(Number.isInteger(clip.seed) && clip.seed >= 1 && clip.seed <= 999999)
    assert.equal(clip.density, DEFAULT_CLIP_DENSITY)
    assert.equal(clip.variation, DEFAULT_CLIP_VARIATION)
    cursor = Math.max(cursor, clip.startBeat + clip.bars * 4)
  }
  assert.equal(cursor, 80)

  // События = v1-основа без perc (night-палитра студии не содержит перкуссию); остальные дорожки совпадают.
  const v1 = createProject()
  const v1Score = compileV1Score(v1)
  const studioScore = compileStudioScore(project)
  assert.equal(studioScore.events.length, 707)
  assert.equal(studioScore.totalBeats, 80)
  assert.equal(studioScore.mode, "studio")
  assert.equal(studioScore.style, "night")
  assert.equal(studioScore.bpm, 100)
  assert.equal(studioScore.key, "A")
  assert.equal(studioScore.scale, "minor")
  assert.equal(studioScore.form, "classic")
  assert.equal(studioScore.seed, 4821)
  assert.deepEqual(studioScore.progression, [0, 5, 2, 6])
  assert.deepEqual(countByTrack(studioScore.events), { drums: 249, perc: 0, bass: 126, chords: 70, keys: 128, arp: 72, melody: 39, fx: 6, texture: 17 })
  assert.equal(v1Score.events.length, 792, "v1: все 9 дорожек, включая perc в chorus/части куплетов")
  assert.deepEqual(countByTrack(v1Score.events), { drums: 249, perc: 85, bass: 126, chords: 70, keys: 128, arp: 72, melody: 39, fx: 6, texture: 17 })
  const normalizeEvent = (event) =>
    JSON.stringify({ kind: event.kind, beat: r3(event.beat), dur: event.dur, midi: event.midi, drum: event.drum, fx: event.fx, vel: event.vel, track: event.track })
  assert.deepEqual(
    studioScore.events.map(normalizeEvent).sort(),
    v1Score.events.filter((e) => e.track !== "perc").map(normalizeEvent).sort(),
    "мультимножество событий базы совпадает с v1 без perc"
  )
  // Никакого energy-gating: в партитуре есть клипы intro (мелодия/барабаны там не звучали бы в v1).
  const introTracks = new Set(studioScore.events.filter((e) => clipById(project, e.clipId).startBeat === 0 && clipById(project, e.clipId).character === "intro").map((e) => e.track))
  assert.deepEqual([...introTracks].sort(), ["bass", "chords", "fx"])
  assert.equal(new Set(studioScore.events.map((e) => e.clipId)).size, 32, "в партитуре участвуют все 32 клипа")
  for (const event of studioScore.events) {
    assert.ok(TRACK_IDS.includes(event.track), "track")
    assert.equal(typeof event.clipId, "string")
    assert.ok(event.beat >= 0 && event.beat < 80)
  }
})

test("createStudioProject: опции, дефолты стиля, нормализация seed и выбор формы", () => {
  assert.deepEqual(createStudioProject(), createStudioProject(), "детерминизм")
  const forest = createStudioProject({ style: "forest" })
  assertStudioProject(forest, "forest")
  assert.equal(forest.style, "forest")
  assert.equal(forest.form, "wave", "форма по умолчанию — style.form")
  assert.equal(forest.key, "D")
  assert.equal(forest.scale, "dorian")
  assert.equal(forest.bpm, 86)
  assert.ok(STYLES.forest.progressionOptions.some((o) => o.join() === forest.progression.join()))
  assert.equal(forest.seed, 4821)
  const battle = createStudioProject({ seed: 7, style: "battle", form: "random" })
  assertStudioProject(battle, "battle")
  assert.equal(battle.style, "battle")
  assert.equal(battle.form, "random")
  assert.equal(battle.key, "E")
  assert.equal(battle.scale, "phrygian")
  assert.equal(battle.bpm, 132)
  assert.equal(battle.seed, 7)
  assert.ok(STYLES.battle.progressionOptions.some((o) => o.join() === battle.progression.join()))
  // v2.8: основа строится вариативным планировщиком, а не v1 generateStructure.
  assert.equal(battle.bars, 20)
  assert.ok(battle.clips.length > 0)
  assert.deepEqual(battle.progression, chooseProgression(7, "battle"))
  assertBaseInvariants(battle, { target: 20, form: "random", tag: "battle/random" })

  // seed: 0 валиден, отрицательный → 0, дробный → trunc, мусор → 4821.
  assert.equal(createStudioProject({ seed: 0 }).seed, 0)
  assert.equal(createStudioProject({ seed: -5 }).seed, 0)
  assert.equal(createStudioProject({ seed: 12.9 }).seed, 12)
  assert.equal(createStudioProject({ seed: 999999 }).seed, 999999)
  assert.equal(createStudioProject({ seed: 1e9 }).seed, 999999)
  assert.equal(createStudioProject({ seed: "abc" }).seed, 4821)
  assert.equal(createStudioProject({ seed: "" }).seed, 4821)
  assert.equal(createStudioProject({ seed: "12345" }).seed, 12345)
  assert.equal(createStudioProject({ style: "nope" }).style, "night")
  assert.equal(createStudioProject({ style: "nope", form: "nope" }).form, "classic")
  assert.equal(createStudioProject({ style: "forest", form: "nope" }).form, "wave")
  assert.deepEqual(createStudioProject(null), createStudioProject())
  // Другой сид/форма/стиль — другая основа.
  assert.notDeepEqual(createStudioProject({ seed: 7 }).clips, createStudioProject({ seed: 8 }).clips)
  assert.notDeepEqual(createStudioProject({ style: "forest" }).clips, createStudioProject().clips)
  assert.notDeepEqual(createStudioProject({ form: "wave" }).clips, createStudioProject().clips)
})

test("createStudioProject: вариативная основа на 20 тактов; клипы только для активных слоёв (v2.8)", () => {
  for (const style of Object.keys(STYLES)) {
    for (const form of Object.keys(FORMS)) {
      for (let seed = 1; seed <= 6; seed += 1) {
        const project = createStudioProject({ seed: seed * 37, style, form })
        assert.equal(project.bars, 20, `${style}/${form}/${seed}: 20 тактов`)
        assertBaseInvariants(project, { target: 20, form, tag: `${style}/${form}/${seed}` })
      }
    }
  }
})

// ────────────────────────────────────────────────────────────────────────────
//  buildBaseProject / clearStudioClips / resetStudioProject
// ────────────────────────────────────────────────────────────────────────────

test("buildBaseProject: новая основа, настройки стиля, свежие клипы; mix сохраняется", () => {
  const base = createStudioProject()
  let edited = setMix(base, { trackId: "drums", volume: 0.31, muted: true, master: 0.42 })
  edited = toggleSolo(edited, "melody")
  edited = setTrackVolume(edited, "arp", 0.17)
  edited = updateEvent(edited, "clip-9", 0, { vel: 0.5 })
  edited = removeClip(edited, "clip-31")
  edited = addGeneratedClip(edited, { trackId: "melody", character: "chorus", bars: 2, seed: 5, startBeat: 20 })
  const snapshot = clone(edited)

  const rebuilt = buildBaseProject(edited)
  assert.deepEqual(edited, snapshot, "buildBaseProject не мутирует вход")
  assertStudioProject(rebuilt, "buildBase(default)")
  const fresh = createStudioProject()
  assert.deepEqual({ ...rebuilt, mix: fresh.mix }, fresh, "без опций — как новая заготовка (кроме микса)")
  assert.equal(rebuilt.mix.volumes.drums, 0.31, "громкость сохраняется")
  assert.equal(rebuilt.mix.volumes.arp, 0.17)
  assert.equal(rebuilt.mix.master, 0.42, "мастер сохраняется")
  assert.deepEqual(rebuilt.mix.muted, ["drums"], "mute сохраняется")
  assert.deepEqual(rebuilt.mix.solo, ["melody"], "solo сохраняется")
  assert.equal(rebuilt.mix.volumes.bass, 0.78)
  assert.equal(rebuilt.clips.length, 32)
  assert.equal(rebuilt.nextClipId, 33)
  assert.equal(rebuilt.clips[8].edited, false, "клипы свежие")
  assert.deepEqual(rebuilt.clips, fresh.clips)

  // Явные seed/style/form: настройки — из выбранного стиля, форма — переданная.
  const custom = buildBaseProject(edited, { seed: 42, form: "wave", style: "battle" })
  assertStudioProject(custom, "buildBase(custom)")
  assert.equal(custom.seed, 42)
  assert.equal(custom.style, "battle")
  assert.equal(custom.key, "E")
  assert.equal(custom.scale, "phrygian")
  assert.equal(custom.bpm, 132)
  assert.equal(custom.form, "wave")
  assert.deepEqual(custom.progression, chooseProgression(42, "battle"))
  assert.deepEqual(custom.mix, getMix(edited), "mix сохраняется и при явных опциях")
  assert.equal(custom.bars, 20, "без bars — target 20")
  assert.equal(custom.clips[0].startBeat, 0)
  assertBaseInvariants(custom, { target: 20, form: "wave", tag: "buildBase(custom)" })

  // style передан без form → форма остаётся текущей (project.form), а не style.form.
  let withForm = setFormForTest(edited, "contrast")
  const styleOnly = buildBaseProject(withForm, { style: "forest" })
  assert.equal(styleOnly.style, "forest")
  assert.equal(styleOnly.form, "contrast", "form по умолчанию — текущий project.form")
  assert.equal(styleOnly.key, "D")
  assert.equal(styleOnly.scale, "dorian")
  assert.equal(styleOnly.bpm, 86)
  assert.deepEqual(styleOnly.progression, chooseProgression(edited.seed, "forest"))
  assert.deepEqual(styleOnly.mix, getMix(edited))

  // seed/form по умолчанию — текущие; невалидные опции игнорируются.
  const fallback = buildBaseProject(edited, { seed: "abc", form: "nope", style: "nope" })
  assert.equal(fallback.seed, edited.seed)
  assert.equal(fallback.form, edited.form)
  assert.equal(fallback.style, edited.style)
  assert.deepEqual(fallback.mix, getMix(edited))
  assert.throws(() => buildBaseProject(null), TypeError)
  assert.throws(() => buildBaseProject("x"), TypeError)
})

// setForm есть только в v1-модели; для теста формы в studio-проекте меняем поле явно на клоне.
function setFormForTest(project, form) {
  const next = clone(project)
  next.form = form
  return next
}

test("clearStudioClips: убирает клипы, сохраняет bars/nextClipId/настройки/mix", () => {
  let project = createStudioProject({ seed: 9, style: "forest" })
  project = setMix(project, { trackId: "chords", volume: 0.27, muted: true, master: 0.33 })
  project = toggleSolo(project, "arp")
  project = addGeneratedClip(project, { trackId: "melody", character: "chorus", bars: 2, seed: 11, startBeat: 24 })
  project = setBars(project, 24)
  const snapshot = clone(project)
  const next = clearStudioClips(project)
  assert.deepEqual(project, snapshot, "clearStudioClips не мутирует вход")
  assertStudioProject(next, "cleared")
  assert.deepEqual(next.clips, [])
  assert.equal(next.bars, 24, "bars сохраняется")
  assert.equal(next.nextClipId, project.nextClipId, "nextClipId сохраняется")
  assert.equal(next.style, project.style)
  assert.equal(next.key, project.key)
  assert.equal(next.scale, project.scale)
  assert.equal(next.bpm, project.bpm)
  assert.equal(next.form, project.form)
  assert.equal(next.seed, project.seed)
  assert.deepEqual(next.progression, project.progression)
  assert.deepEqual(next.mix, project.mix, "mix сохраняется")
  const score = compileStudioScore(next)
  assert.deepEqual(score.events, [])
  assert.equal(score.totalBeats, 96)
  // После очистки можно уменьшить таймлайн; nextClipId не сбрасывается.
  const smaller = setBars(next, 8)
  assert.equal(smaller.bars, 8)
  const added = addGeneratedClip(next, { trackId: "bass", character: "intro", bars: 2, seed: 3, startBeat: 0 })
  const newClip = added.clips[added.clips.length - 1]
  assert.equal(newClip.id, `clip-${project.nextClipId}`, "id нового клипа продолжает нумерацию")
  assert.equal(added.nextClipId, project.nextClipId + 1)
  assert.deepEqual(added.mix, project.mix)
  assert.throws(() => clearStudioClips(null), TypeError)
})

test("resetStudioProject: сохраняет выбранный тембр и весь mix; сид/форма/клипы — заново", () => {
  let project = createStudioProject({ seed: 77, style: "forest", form: "wave" })
  project = buildBaseProject(project, { seed: 77, style: "forest", form: "wave" })
  project = setMix(project, { trackId: "drums", volume: 0.28, muted: true, master: 0.36 })
  project = toggleSolo(project, "bass")
  project = setTrackVolume(project, "texture", 0.19)
  project = removeClip(project, project.clips[0].id)
  project = addGeneratedClip(project, { trackId: "melody", character: "chorus", bars: 4, seed: 5, startBeat: 40 })
  project = setBars(project, 30)
  project = setBpm(project, 120)
  const snapshot = clone(project)

  const reset = resetStudioProject(project)
  assert.deepEqual(project, snapshot, "resetStudioProject не мутирует вход")
  assertStudioProject(reset, "reset")
  // forest сохраняется; форма — classic; key/scale/bpm — дефолты forest; seed 4821; клипы заново.
  const expectedForest = buildBaseProject(
    { ...createStudioProject({ style: "forest" }), mix: getMix(project) },
    { seed: 4821, style: "forest", form: "classic" }
  )
  assert.deepEqual(reset, expectedForest, "reset = composeBase(seed 4821, style forest, form classic, mix входа)")
  assert.equal(reset.seed, 4821)
  assert.equal(reset.style, "forest", "выбранный тембр сохраняется")
  assert.equal(reset.form, "classic")
  assert.equal(reset.key, "D")
  assert.equal(reset.scale, "dorian")
  assert.equal(reset.bpm, 86)
  assert.ok(STYLES.forest.progressionOptions.some((o) => o.join() === reset.progression.join()), "прогрессия — из options forest")
  assert.equal(reset.bars, 20)
  assert.ok(reset.clips.length > 0)
  assert.equal(reset.nextClipId, reset.clips.length + 1)
  assert.deepEqual(reset.mix, getMix(project), "mix сохраняется полностью")
  assert.equal(reset.mix.master, 0.36)
  assert.equal(reset.mix.volumes.drums, 0.28)
  assert.equal(reset.mix.volumes.texture, 0.19)
  assert.equal(reset.mix.volumes.bass, 0.78)
  assert.deepEqual(reset.mix.muted, ["drums"])
  assert.deepEqual(reset.mix.solo, ["bass"])

  // Каждый из 8 тембров: стиль/ключ/лад/темп сохраняются, форма classic, сид 4821, клипы заново, mix цел.
  for (const style of ["night", "forest", "battle", "cosmos", "noir", "cavern", "festival", "tundra"]) {
    const base = createStudioProject({ seed: 19, style, form: STYLES[style].form })
    let dirty = setMix(base, { trackId: "drums", volume: 0.3, muted: true, master: 0.41 })
    dirty = setBars(dirty, 30)
    dirty = addGeneratedClip(dirty, { trackId: "melody", character: "chorus", bars: 2, seed: 5, startBeat: 40 })
    const dirtySnapshot = clone(dirty)
    const r = resetStudioProject(dirty)
    assert.deepEqual(dirty, dirtySnapshot, `${style}: resetStudioProject не мутирует вход`)
    const expected = buildBaseProject(
      { ...createStudioProject({ style }), mix: getMix(dirty) },
      { seed: 4821, style, form: "classic" }
    )
    assert.deepEqual(r, expected, `${style}: reset = composeBase(4821, style, classic, mix)`)
    assert.equal(r.style, style, `${style}: тембр сохраняется`)
    assert.equal(r.key, STYLES[style].key, `${style}: key стиля`)
    assert.equal(r.scale, STYLES[style].scale, `${style}: scale стиля`)
    assert.equal(r.bpm, STYLES[style].bpm, `${style}: bpm стиля`)
    assert.equal(r.form, "classic", `${style}: форма classic`)
    assert.equal(r.seed, 4821, `${style}: seed 4821`)
    assert.ok(STYLES[style].progressionOptions.some((o) => o.join() === r.progression.join()), `${style}: прогрессия из options`)
    assert.equal(r.bars, 20, `${style}: reset — 20 тактов (новая классика, target 20)`)
    assert.ok(r.clips.length > 0, `${style}: клипы заново`)
    assert.equal(r.nextClipId, r.clips.length + 1, `${style}: nextClipId сброшен`)
    assert.deepEqual(r.mix, getMix(dirty), `${style}: mix сохранён`)
    assert.equal(r.mix.master, 0.41)
    assert.equal(r.mix.volumes.drums, 0.3)
    assert.deepEqual(r.mix.muted, ["drums"])
    assertStudioProject(r, `reset ${style}`)
  }
  // night/по умолчанию — ровно как createStudioProject(): 20 тактов, 32 клипа, nextClipId 25.
  const nightReset = resetStudioProject(createStudioProject({ seed: 9, style: "night", form: "contrast" }))
  const freshNight = createStudioProject()
  assert.deepEqual({ ...nightReset, mix: freshNight.mix }, freshNight, "night → как createStudioProject()")
  assert.equal(nightReset.bars, 20)
  assert.equal(nightReset.clips.length, 32)
  assert.equal(nightReset.nextClipId, 33)

  // Неизвестный/отсутствующий/нестроковый style → night.
  for (const badStyle of ["nope", undefined, null, 42, {}, []]) {
    const r = resetStudioProject({ style: badStyle, mix: { master: 0.33 } })
    assert.equal(r.style, "night", `стиль ${String(badStyle)} → night`)
    assert.equal(r.key, "A")
    assert.equal(r.scale, "minor")
    assert.equal(r.bpm, 100)
    assert.equal(r.form, "classic")
    assert.equal(r.seed, 4821)
    assert.equal(r.mix.master, 0.33, "mix сохраняется и при неизвестном стиле")
  }

  // Частичный/битый микс → дефолты + клампы; без микса — defaultMix.
  const partial = resetStudioProject({ mix: { volumes: { drums: 5, bass: -1 }, muted: ["drums", "drums", "nope"], solo: "x", master: 2 } })
  assert.equal(partial.mix.volumes.drums, 1)
  assert.equal(partial.mix.volumes.bass, 0)
  assert.equal(partial.mix.volumes.chords, 0.68)
  assert.deepEqual(partial.mix.muted, ["drums"])
  assert.deepEqual(partial.mix.solo, [])
  assert.equal(partial.mix.master, 1)
  assert.deepEqual(resetStudioProject({}).mix, defaultMix())
  assert.equal(resetStudioProject({}).style, "night")
  assert.equal(resetStudioProject({ seed: 1 }).seed, 4821, "reset всегда даёт сид 4821")
  assert.throws(() => resetStudioProject(null), TypeError)
  assert.throws(() => resetStudioProject(undefined), TypeError)
})

// ────────────────────────────────────────────────────────────────────────────
//  generateClipPreview / addGeneratedClip
// ────────────────────────────────────────────────────────────────────────────

function syntheticFor(project, { trackId, character, bars, seed, density = DEFAULT_CLIP_DENSITY, variation = DEFAULT_CLIP_VARIATION }) {
  return {
    seed,
    style: project.style,
    key: project.key,
    scale: project.scale,
    bpm: project.bpm,
    progression: project.progression,
    sections: [{ id: "preview", type: character, label: SECTION_TYPES[character].label, bars, energy: 1 }],
    clips: { [`${trackId}:preview`]: { seed, density, variation } },
  }
}

test("generateClipPreview: ровно как generateClip через synthetic project; {events, info}", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  for (const trackId of TRACK_IDS) {
    for (const character of ["intro", "verse", "build", "chorus", "bridge", "outro"]) {
      for (const bars of [2, 4]) {
        const opts = { trackId, character, bars, seed: 4242, density: 0.55, variation: 0.6 }
        const preview = generateClipPreview(project, opts)
        assert.deepEqual(Object.keys(preview).sort(), ["events", "info"], "превью возвращает {events, info}")
        // Синтетический проект — точно по спеке; generateClip импортируем из generator.js.
        const direct = generateStudioClipDirect(project, opts)
        assert.deepEqual(preview.events, direct.events, `${trackId}/${character}/${bars}: события`)
        assert.deepEqual(preview.info, direct.info)
        assertEventsArray(trackId, preview.events, bars * 4, `${trackId}/${character}/${bars}`)
        assert.ok(preview.events.length > 0, `${trackId}/${character}/${bars}: пустой превью`)
        assert.ok(typeof preview.info.algorithm === "string" && preview.info.algorithm.length > 0)
        assert.ok(typeof preview.info.summary === "string" && preview.info.summary.length > 10)
        // Дефолтные density/variation — 0.62/0.45: без них результат равен явным 0.62/0.45.
        const withExplicitDefaults = generateClipPreview(project, { ...opts, density: 0.62, variation: 0.45 })
        const withOmittedDefaults = generateClipPreview(project, { ...opts, density: undefined, variation: undefined })
        assert.deepEqual(withOmittedDefaults.events, withExplicitDefaults.events, "дефолтные density/variation — 0.62/0.45")
      }
    }
  }
  assert.deepEqual(project, snapshot, "generateClipPreview не мутирует проект")
  // Возвращённые события — копии: мутация не влияет на следующие вызовы.
  const first = generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 1 })
  first.events[0].midi = 1
  assert.notEqual(generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 1 }).events[0].midi, 1)
  // Другой сид → другой паттерн; один сид → один и тот же.
  assert.deepEqual(generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 5 }), generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 5 }))
  assert.notDeepEqual(generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 5 }).events, generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 6 }).events)
})

// Отдельная копия synthetic-вызова (как в спеке), чтобы не зависеть от внутренних функций модели.
import { generateClip as generateClipFromGenerator } from "../assets/js/daw/generator.js"
function generateStudioClipDirect(project, { trackId, character, bars, seed, density = DEFAULT_CLIP_DENSITY, variation = DEFAULT_CLIP_VARIATION }) {
  const synth = syntheticFor(project, { trackId, character, bars, seed, density, variation })
  return generateClipFromGenerator(synth, trackId, "preview")
}

test("generateClipPreview: 1 такт — первые 4 доли паттерна; всё в границах; info поясняет", () => {
  const project = createStudioProject()
  for (const trackId of TRACK_IDS) {
    for (const character of ["verse", "chorus", "build"]) {
      const preview = generateClipPreview(project, { trackId, character, bars: 1, seed: 31, density: 0.7, variation: 0.5 })
      assertEventsArray(trackId, preview.events, 4, `1-bar ${trackId}/${character}`)
      assert.ok(preview.events.length > 0)
      assert.ok(preview.events.every((e) => e.beat < 4))
      assert.ok(preview.events.every((e) => e.dur === undefined || e.beat + e.dur <= 4 + 1e-9))
      assert.ok(preview.info.algorithm.includes("1 такт"))
      assert.ok(preview.info.summary.includes("1 такт") || preview.info.summary.includes("первая половина"))
      // Первые 4 доли совпадают с двухтактовым паттерном (та же секция/сид/параметры).
      const twoBars = generateClipPreview(project, { trackId, character, bars: 2, seed: 31, density: 0.7, variation: 0.5 })
      // Событие на 3.75 в 2-тактовом паттерне может иметь dur > 0.25 — в 1-тактовом он подрезан; сравниваем без dur для note/fx.
      const strip = (e) => JSON.stringify({ kind: e.kind, beat: e.beat, midi: e.midi, drum: e.drum, fx: e.fx, vel: e.vel })
      // v2.9: fx для 1 такта считается нативно (переход у границы), это не префикс 2-тактового.
      if (trackId !== "fx") {
        assert.deepEqual(preview.events.map(strip), twoBars.events.filter((e) => e.beat < 4).map(strip), `${trackId}/${character}: 1 такт = префикс 2-тактового`)
      }
    }
  }
  for (const bars of [2, 4, 8]) {
    for (const trackId of TRACK_IDS) {
      const preview = generateClipPreview(project, { trackId, character: "chorus", bars, seed: 12, density: 0.62, variation: 0.45 })
      assertEventsArray(trackId, preview.events, bars * 4, `${trackId}/bars ${bars}`)
      assert.ok(preview.events.every((e) => e.beat < bars * 4))
    }
  }
})

test("generateClipPreview: зависит от стиля/тональности/параметров; мусорные опции не роняют", () => {
  const project = createStudioProject()
  // Стиль проекта (тембр/генерация) влияет на превью.
  const battle = setStyleForTest(project, "battle")
  const a = generateClipPreview(project, { trackId: "drums", character: "chorus", bars: 2, seed: 7 })
  const b = generateClipPreview(battle, { trackId: "drums", character: "chorus", bars: 2, seed: 7 })
  assert.notDeepEqual(a.events, b.events, "стиль влияет на генерацию превью")
  // Тональность (через buildBaseProject: style/key/scale меняются вместе) — другая высота.
  const forest = buildBaseProject(project, { seed: 4821, style: "forest", form: "classic" })
  assert.notDeepEqual(generateClipPreview(forest, { trackId: "bass", character: "verse", bars: 2, seed: 7 }).events, generateClipPreview(project, { trackId: "bass", character: "verse", bars: 2, seed: 7 }).events)
  // Плотность и вариация влияют.
  const low = generateClipPreview(project, { trackId: "arp", character: "chorus", bars: 4, seed: 3, density: 0.1, variation: 0.1 })
  const high = generateClipPreview(project, { trackId: "arp", character: "chorus", bars: 4, seed: 3, density: 0.95, variation: 0.9 })
  assert.ok(high.events.length > low.events.length, "плотность влияет на превью")
  assert.notDeepEqual(high.events, low.events)
  // Мусорные опции: неизвестная дорожка → пустые события без исключения.
  const badTrack = generateClipPreview(project, { trackId: "nope", character: "verse", bars: 2, seed: 1 })
  assert.deepEqual(badTrack.events, [])
  assert.equal(typeof badTrack.info.algorithm, "string")
  assert.equal(typeof badTrack.info.summary, "string")
  // Неизвестный character/bars → fallback verse/2 (не бросает).
  const fallback = generateClipPreview(project, { trackId: "melody", character: "nope", bars: 3, seed: 9 })
  assert.ok(fallback.events.length > 0)
  assertEventsArray("melody", fallback.events, 16)
  // Нечисловые density/variation → дефолты; seed клэмпится.
  const garbage = generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 1, density: "abc", variation: 7 })
  assertEventsArray("melody", garbage.events, 8)
  assert.throws(() => generateClipPreview(null, {}), TypeError)
  assert.throws(() => generateClipPreview("x", {}), TypeError)
})

function setStyleForTest(project, style) {
  return setStyle(project, style)
}

test("generateClipPreview без сида: детерминированный производный сид; preview→add совпадает; после add — другой", () => {
  const project = createStudioProject()
  const options = { trackId: "arp", character: "build", bars: 2, density: 0.7, variation: 0.3 }
  const first = generateClipPreview(project, options)
  const second = generateClipPreview(project, options)
  assert.deepEqual(first.events, second.events, "без сида превью детерминировано")
  assert.deepEqual(first.info, second.info)

  const added = addGeneratedClip(project, options)
  const clip = added.clips[added.clips.length - 1]
  assert.equal(clip.id, "clip-33")
  assert.deepEqual(clip.events, first.events, "add без сида даёт тот же паттерн, что preview")
  assert.ok(Number.isInteger(clip.seed) && clip.seed >= 1 && clip.seed <= 999999)
  assert.equal(clip.character, "build")
  assert.equal(clip.bars, 2)
  assert.equal(clip.startBeat, 0)

  const after = generateClipPreview(added, options)
  assert.notDeepEqual(after.events, first.events, "после добавления nextClipId изменился → новый производный сид/паттерн")
  // Тот же расчёт на копии проекта детерминирован.
  assert.deepEqual(generateClipPreview(added, options).events, after.events)
  // Явный сид перекрывает производный.
  const explicit = generateClipPreview(project, { ...options, seed: 555 })
  const addedExplicit = addGeneratedClip(project, { ...options, seed: 555 })
  assert.deepEqual(addedExplicit.clips[addedExplicit.clips.length - 1].events, explicit.events)
  assert.equal(addedExplicit.clips[addedExplicit.clips.length - 1].seed, 555)
})

test("addGeneratedClip: новый клип, id, startBeat, авто-продление, микс и остальные клипы целы", () => {
  let project = createStudioProject()
  project = setMix(project, { trackId: "drums", volume: 0.4, muted: true, master: 0.5 })
  project = toggleSolo(project, "melody")
  const snapshot = clone(project)
  const beforeClips = clone(project.clips)
  const beforeScore = compileStudioScore(project)

  const added = addGeneratedClip(project, { trackId: "melody", character: "chorus", bars: 2, seed: 111, density: 0.5, variation: 0.7, startBeat: 20 })
  assert.deepEqual(project, snapshot, "addGeneratedClip не мутирует вход")
  assertStudioProject(added, "after add")
  assert.equal(added.clips.length, 33)
  assert.equal(added.nextClipId, 34)
  const clip = added.clips[32]
  assert.equal(clip.id, "clip-33")
  assert.equal(clip.trackId, "melody")
  assert.equal(clip.character, "chorus")
  assert.equal(clip.startBeat, 20)
  assert.equal(clip.bars, 2)
  assert.equal(clip.seed, 111)
  assert.equal(clip.density, 0.5)
  assert.equal(clip.variation, 0.7)
  assert.equal(clip.edited, false)
  assert.deepEqual(clip.generatedEvents, clip.events)
  assert.notEqual(clip.generatedEvents, clip.events)
  assertEventsArray("melody", clip.events, 8, "added clip")
  assert.ok(clip.events.length > 0)
  assert.deepEqual(clip.events, generateClipPreview(project, { trackId: "melody", character: "chorus", bars: 2, seed: 111, density: 0.5, variation: 0.7 }).events)
  // Остальные клипы, микс, настройки и границы таймлайна сохранены.
  assert.deepEqual(added.clips.slice(0, 32), beforeClips)
  assert.deepEqual(added.mix, project.mix)
  assert.equal(added.style, project.style)
  assert.equal(added.bars, 20, "клип [20,28) помещается в 20 тактов? нет: 28 долей = 7 тактов, таймлайн 20 тактов = 80 долей — помещается")
  // Партитура: прежние события + новые на абсолютных долях.
  const score = compileStudioScore(added)
  assert.equal(score.events.length, beforeScore.events.length + clip.events.length)
  const newEvents = score.events.filter((e) => e.clipId === "clip-33")
  assert.equal(newEvents.length, clip.events.length)
  assert.deepEqual(newEvents.map((e) => e.beat), clip.events.map((e) => r3(20 + e.beat)))
  for (const event of newEvents) {
    assert.equal(event.track, "melody")
    assert.equal(event.clipId, "clip-33")
  }

  // Авто-продление: startBeat 80 (такт 21), bars 4 → конец 96 → bars 24.
  const extended = addGeneratedClip(project, { trackId: "drums", character: "chorus", bars: 4, seed: 8, startBeat: 80 })
  assert.equal(extended.clips[32].startBeat, 80)
  assert.equal(extended.bars, 24)
  assertStudioProject(extended, "extended")
  assert.equal(compileStudioScore(extended).totalBeats, 96)
  // startBeat снэпится к 0.5 и клампится; дробный/отрицательный/огромный.
  assert.equal(addGeneratedClip(project, { trackId: "arp", character: "verse", bars: 2, seed: 1, startBeat: 7.26 }).clips[32].startBeat, 7.5)
  assert.equal(addGeneratedClip(project, { trackId: "arp", character: "verse", bars: 2, seed: 1, startBeat: 7.24 }).clips[32].startBeat, 7)
  assert.equal(addGeneratedClip(project, { trackId: "arp", character: "verse", bars: 2, seed: 1, startBeat: -9 }).clips[32].startBeat, 0)
  const clampedStart = addGeneratedClip(project, { trackId: "arp", character: "verse", bars: 2, seed: 1, startBeat: 9999 })
  assert.equal(clampedStart.clips[32].startBeat, (64 - 2) * 4, "startBeat клампится к (64 - bars)*4")
  assert.equal(clampedStart.bars, 64)

  // Дефолты: character=verse, bars=2, startBeat=0; сид/плотность/вариация — производные/дефолтные.
  const defaults = addGeneratedClip(project, { trackId: "bass" })
  const defClip = defaults.clips[32]
  assert.equal(defClip.character, "verse")
  assert.equal(defClip.bars, 2)
  assert.equal(defClip.startBeat, 0)
  assert.equal(defClip.density, DEFAULT_CLIP_DENSITY)
  assert.equal(defClip.variation, DEFAULT_CLIP_VARIATION)
  assert.ok(Number.isInteger(defClip.seed) && defClip.seed >= 1 && defClip.seed <= 999999)
  // Клэмпы переданных density/variation и seed.
  const clamped = addGeneratedClip(project, { trackId: "chords", character: "intro", bars: 1, seed: -5, density: 5, variation: -2 })
  assert.equal(clamped.clips[32].seed, 0)
  assert.equal(clamped.clips[32].density, 1)
  assert.equal(clamped.clips[32].variation, 0)
  assertEventsArray("chords", clamped.clips[32].events, 4, "1-bar chords add")
  assert.equal(addGeneratedClip(project, { trackId: "chords", character: "intro", bars: 1, seed: 1e9 }).clips[32].seed, 999999)
  assert.equal(addGeneratedClip(project, { trackId: "chords", character: "intro", bars: 1, seed: 12.9 }).clips[32].seed, 12)

  // Наложение разрешено: два клипа на одной дорожке в одном месте.
  const dup = addGeneratedClip(added, { trackId: "melody", character: "chorus", bars: 2, seed: 111, density: 0.5, variation: 0.7, startBeat: 20 })
  const overlapping = dup.clips.filter((c) => c.trackId === "melody" && c.startBeat === 20)
  assert.equal(overlapping.length, 2)
  assert.equal(compileStudioScore(dup).events.filter((e) => e.clipId === "clip-33" || e.clipId === "clip-34").length, overlapping[0].events.length + overlapping[1].events.length, "события наложенных клипов суммируются")
  assertStudioProject(dup, "overlap")
  // Неизвестные/невалидные данные → проект без изменений.
  assert.deepEqual(addGeneratedClip(project, { trackId: "nope", character: "verse", bars: 2 }), project)
  assert.deepEqual(addGeneratedClip(project, { trackId: "bass", character: "nope", bars: 2 }), project)
  assert.deepEqual(addGeneratedClip(project, { trackId: "bass", character: "verse", bars: 3 }), project)
  assert.deepEqual(addGeneratedClip(project, { trackId: "bass", character: "verse", bars: 2, startBeat: "abc" }), project)
  assert.deepEqual(addGeneratedClip(project, {}), project)
  assert.deepEqual(addGeneratedClip(project, null), project)
  assert.throws(() => addGeneratedClip(null, { trackId: "bass" }), TypeError)
})

// ────────────────────────────────────────────────────────────────────────────
//  duplicateClip / regenerateClip / removeClip
// ────────────────────────────────────────────────────────────────────────────

test("duplicateClip: копия с новым id; startBeat по умолчанию — сразу после исходного; авто-продление", () => {
  let project = createStudioProject()
  project = setMix(project, { trackId: "bass", volume: 0.4, muted: true, master: 0.6 })
  const src = clipById(project, "clip-10") // bass, chorus, start 24, bars 4, len 16
  const snapshot = clone(project)

  const copy = duplicateClip(project, "clip-10")
  assert.deepEqual(project, snapshot, "duplicateClip не мутирует вход")
  assertStudioProject(copy, "duplicate")
  assert.equal(copy.clips.length, 33)
  assert.equal(copy.nextClipId, 34)
  const dup = copy.clips[32]
  assert.equal(dup.id, "clip-33")
  assert.equal(dup.trackId, src.trackId)
  assert.equal(dup.bars, src.bars)
  assert.equal(dup.character, src.character)
  assert.equal(dup.seed, src.seed)
  assert.equal(dup.density, src.density)
  assert.equal(dup.variation, src.variation)
  assert.equal(dup.startBeat, src.startBeat + src.bars * 4, "по умолчанию — сразу после исходного")
  assert.equal(dup.edited, false)
  assert.deepEqual(dup.events, src.events, "события копируются (тот же рисунок)")
  assert.notEqual(dup.events, src.events)
  assert.deepEqual(dup.generatedEvents, src.generatedEvents)
  assert.notEqual(dup.generatedEvents, src.generatedEvents)
  assert.equal(dup.generatedEvents === dup.events, false)
  assert.deepEqual(copy.clips.slice(0, 32), project.clips)
  assert.deepEqual(copy.mix, project.mix)
  assert.equal(copy.bars, 20, "копия [40,56) помещается в 20 тактов")
  // Партитура: события копии на абсолютных долях.
  const score = compileStudioScore(copy)
  const dupEvents = score.events.filter((e) => e.clipId === "clip-33")
  assert.equal(dupEvents.length, dup.events.length)
  assert.deepEqual(dupEvents.map((e) => e.beat), dup.events.map((e) => r3(dup.startBeat + e.beat)))
  assert.equal(score.events.length, compileStudioScore(project).events.length + dup.events.length)

  // Копия последнего клипа выходит за 20 тактов → авто-продление.
  const last = project.clips[project.clips.length - 1] // clip-31: chords outro @72+2 → конец 80
  const extended = duplicateClip(project, last.id)
  const extDup = extended.clips[extended.clips.length - 1]
  assert.equal(extDup.startBeat, 80)
  assert.equal(extDup.bars, 2)
  assert.equal(extended.bars, 22, "авто-продление до 22 тактов")
  assertStudioProject(extended, "duplicate extended")

  // Явный startBeat: снэп 0.5, clamp, авто-продление.
  const placed = duplicateClip(project, "clip-10", { startBeat: 3.26 })
  assert.equal(placed.clips[32].startBeat, 3.5)
  const late = duplicateClip(project, "clip-10", { startBeat: 90 })
  assert.equal(late.clips[32].startBeat, 90)
  assert.equal(late.bars, Math.ceil((90 + 16) / 4), "конец 106 → 27 тактов")
  const tooLate = duplicateClip(project, "clip-10", { startBeat: 9999 })
  assert.equal(tooLate.clips[32].startBeat, (64 - 4) * 4)
  assert.equal(tooLate.bars, 64)
  // edited копируется.
  const editedProject = updateEvent(project, "clip-10", 0, { vel: 0.5 })
  const editedCopy = duplicateClip(editedProject, "clip-10", { startBeat: 0 })
  assert.equal(editedCopy.clips[32].edited, true)
  assert.deepEqual(editedCopy.clips[32].events, clipById(editedProject, "clip-10").events)
  assert.deepEqual(editedCopy.clips[32].generatedEvents, clipById(editedProject, "clip-10").generatedEvents)
  // Неизвестный id → без изменений.
  assert.deepEqual(duplicateClip(project, "nope"), project)
  assert.deepEqual(duplicateClip(project, "nope", { startBeat: 5 }), project)
  assert.throws(() => duplicateClip(null, "clip-1"), TypeError)
})

test("regenerateClip: новый сид/события, edited=false; позиция/дорожка/параметры сохраняются", () => {
  let project = createStudioProject()
  project = setMix(project, { trackId: "drums", volume: 0.3, muted: true, master: 0.45 })
  project = updateEvent(project, "clip-9", 0, { vel: 0.5 })
  project = updateEvent(project, "clip-9", 1, { drum: "snare", vel: 0.4 })
  const src = clipById(project, "clip-9")
  assert.equal(src.edited, true)
  const snapshot = clone(project)
  const otherClips = clone(project.clips.filter((c) => c.id !== "clip-9"))

  const regen = regenerateClip(project, "clip-9", { seed: 777 })
  assert.deepEqual(project, snapshot, "regenerateClip не мутирует вход")
  assertStudioProject(regen, "regen")
  const clip = clipById(regen, "clip-9")
  assert.equal(clip.seed, 777)
  assert.equal(clip.trackId, src.trackId)
  assert.equal(clip.startBeat, src.startBeat)
  assert.equal(clip.bars, src.bars)
  assert.equal(clip.character, src.character)
  assert.equal(clip.density, src.density)
  assert.equal(clip.variation, src.variation)
  assert.equal(clip.id, "clip-9")
  assert.equal(clip.edited, false)
  assert.deepEqual(clip.generatedEvents, clip.events)
  assert.notEqual(clip.generatedEvents, clip.events)
  assert.notDeepEqual(clip.events, src.events)
  const expected = generateClipPreview(project, { trackId: "drums", character: "chorus", bars: 4, seed: 777, density: src.density, variation: src.variation })
  assert.deepEqual(clip.events, expected.events, "регенерация = превью с теми же параметрами и новым сидом")
  assert.deepEqual(regen.clips.filter((c) => c.id !== "clip-9"), otherClips, "другие клипы не тронуты")
  assert.deepEqual(regen.mix, project.mix)
  assert.equal(regen.nextClipId, project.nextClipId)
  // Тот же сид → тот же результат (детерминизм); сид 0 валиден.
  assert.deepEqual(regenerateClip(project, "clip-9", { seed: 777 }), regen)
  assert.equal(regenerateClip(project, "clip-9", { seed: 0 }).clips.find((c) => c.id === "clip-9").seed, 0)
  assert.equal(regenerateClip(project, "clip-9", { seed: 12.9 }).clips.find((c) => c.id === "clip-9").seed, 12)
  assert.equal(regenerateClip(project, "clip-9", { seed: 1e9 }).clips.find((c) => c.id === "clip-9").seed, 999999)
  // Kонтекст/style проекта учитывается (после setStyle паттерн меняется при том же сиде).
  const styled = setStyle(project, "battle")
  const regenStyled = regenerateClip(styled, "clip-9", { seed: 777 })
  assert.notDeepEqual(clipById(regenStyled, "clip-9").events, clipById(regen, "clip-9").events)

  // Без seed — случайный сид, отличный от текущего; rng для тестов даёт детерминизм.
  const fresh = createStudioProject()
  const oldSeed = clipById(fresh, "clip-9").seed
  const r1 = regenerateClip(fresh, "clip-9", { rng: makeRng(5) })
  const s1 = clipById(r1, "clip-9").seed
  assert.ok(Number.isInteger(s1) && s1 >= 1 && s1 <= 999999)
  assert.notEqual(s1, oldSeed, "новый сид не равен старому")
  assert.deepEqual(regenerateClip(fresh, "clip-9", { rng: makeRng(5) }), r1, "rng детерминирует регенерацию")
  assert.notEqual(clipById(regenerateClip(fresh, "clip-9", { rng: makeRng(6) }), "clip-9").seed, s1)
  const again = regenerateClip(r1, "clip-9", { rng: makeRng(5) })
  assert.notEqual(clipById(again, "clip-9").seed, s1, "повторная регенерация снова меняет сид")
  // Некорректный seed → случайный новый.
  const badSeed = regenerateClip(fresh, "clip-9", { seed: "abc", rng: makeRng(9) })
  assert.ok(Number.isInteger(clipById(badSeed, "clip-9").seed))
  // Неизвестный id → без изменений.
  assert.deepEqual(regenerateClip(project, "nope", { seed: 1 }), project)
  assert.throws(() => regenerateClip(null, "clip-9"), TypeError)
})

test("removeClip: удаляет только выбранный; nextClipId/bars/mix сохраняются", () => {
  let project = createStudioProject()
  project = setMix(project, { trackId: "drums", volume: 0.3, master: 0.4 })
  const snapshot = clone(project)
  const removed = removeClip(project, "clip-13")
  assert.deepEqual(project, snapshot, "removeClip не мутирует вход")
  assertStudioProject(removed, "removed")
  assert.equal(removed.clips.length, 31)
  assert.equal(clipById(removed, "clip-13"), undefined)
  assert.deepEqual(removed.clips, project.clips.filter((c) => c.id !== "clip-13"))
  assert.equal(removed.nextClipId, 33, "nextClipId не уменьшается")
  assert.equal(removed.bars, 20, "bars не пересчитывается")
  assert.deepEqual(removed.mix, project.mix)
  const score = compileStudioScore(removed)
  assert.equal(score.events.filter((e) => e.clipId === "clip-13").length, 0)
  assert.equal(score.events.length, compileStudioScore(project).events.length - clipById(project, "clip-13").events.length)
  // Удалить все клипы по одному — валидный пустой проект.
  let empty = project
  for (const clip of project.clips) empty = removeClip(empty, clip.id)
  assert.deepEqual(empty.clips, [])
  assert.equal(empty.bars, 20)
  assert.equal(empty.nextClipId, 33)
  assertStudioProject(empty, "removed all")
  // Неизвестный id → без изменений.
  assert.deepEqual(removeClip(project, "nope"), project)
  assert.throws(() => removeClip(null, "clip-1"), TypeError)
})

// ────────────────────────────────────────────────────────────────────────────
//  moveClip
// ────────────────────────────────────────────────────────────────────────────

test("moveClip по времени: снэп 0.5, clamp, авто-продление; события/edited не трогаются на той же дорожке", () => {
  let project = createStudioProject()
  project = setMix(project, { trackId: "bass", volume: 0.35, muted: true, master: 0.5 })
  project = updateEvent(project, "clip-4", 0, { vel: 0.5 }) // drums verse @8
  const snapshot = clone(project)
  const src = clipById(project, "clip-4")
  assert.equal(src.edited, true)

  const moved = moveClip(project, "clip-4", { startBeat: 12.26 })
  assert.deepEqual(project, snapshot, "moveClip не мутирует вход")
  assertStudioProject(moved, "move by time")
  const clip = clipById(moved, "clip-4")
  assert.equal(clip.startBeat, 12.5, "снэп к 0.5")
  assert.equal(clip.trackId, "drums")
  assert.equal(clip.bars, src.bars)
  assert.deepEqual(clip.events, src.events, "на той же дорожке события не трогаются")
  assert.deepEqual(clip.generatedEvents, src.generatedEvents)
  assert.equal(clip.edited, true, "edited сохраняется при перемещении по времени")
  assert.deepEqual(moved.mix, project.mix)
  assert.equal(moved.nextClipId, project.nextClipId)
  assert.deepEqual(moved.clips.filter((c) => c.id !== "clip-4"), project.clips.filter((c) => c.id !== "clip-4"))
  const score = compileStudioScore(moved)
  assert.deepEqual(score.events.filter((e) => e.clipId === "clip-4").map((e) => e.beat), src.events.map((e) => r3(12.5 + e.beat)))

  // Снэп: 7.24 → 7.0; 7.26 → 7.5; отрицательный → 0; нечисловой — игнор (остаётся прежний).
  assert.equal(clipById(moveClip(project, "clip-4", { startBeat: 7.24 }), "clip-4").startBeat, 7)
  assert.equal(clipById(moveClip(project, "clip-4", { startBeat: 7.26 }), "clip-4").startBeat, 7.5)
  assert.equal(clipById(moveClip(project, "clip-4", { startBeat: -50 }), "clip-4").startBeat, 0)
  assert.equal(clipById(moveClip(project, "clip-4", { startBeat: "abc" }), "clip-4").startBeat, 8, "нечисловой startBeat игнорируется")
  assert.equal(clipById(moveClip(project, "clip-4", {}), "clip-4").startBeat, 8)

  // Кламп к (64 - bars)*4; авто-продление bars до покрытия.
  const late = moveClip(project, "clip-4", { startBeat: 100 })
  assert.equal(clipById(late, "clip-4").startBeat, 100)
  assert.equal(late.bars, Math.ceil((100 + 16) / 4), "конец 116 → 29 тактов")
  assertStudioProject(late, "move late")
  const tooLate = moveClip(project, "clip-4", { startBeat: 9999 })
  assert.equal(clipById(tooLate, "clip-4").startBeat, (64 - 4) * 4)
  assert.equal(tooLate.bars, 64)
  // Неизвестный id / недопустимый trackId → без изменений.
  assert.deepEqual(moveClip(project, "nope", { startBeat: 5 }), project)
  assert.deepEqual(moveClip(project, "clip-4", { trackId: "nope" }), project)
  assert.deepEqual(moveClip(project, "clip-4", { trackId: "nope", startBeat: 20 }), project, "недопустимый trackId → проект без изменений")
  assert.throws(() => moveClip(null, "clip-1", {}), TypeError)
})

test("moveClip: drums→melody — конвертация по §3.5 (все события note, биты/vel сохранены)", () => {
  const project = createStudioProject()
  const tonic = tonicOf(project)
  const src = clipById(project, "clip-9") // drums, chorus, bars 4, len 16
  const len = src.bars * 4
  const editedProject = updateEvent(project, "clip-9", 0, { vel: 0.5 })
  const srcEdited = clipById(editedProject, "clip-9")
  assert.equal(srcEdited.edited, true)
  const snapshot = clone(editedProject)

  const moved = moveClip(editedProject, "clip-9", { trackId: "melody" })
  assert.deepEqual(editedProject, snapshot, "исходный проект не мутирован")
  assertStudioProject(moved, "drums->melody")
  const clip = clipById(moved, "clip-9")
  assert.equal(clip.trackId, "melody")
  assert.equal(clip.startBeat, src.startBeat)
  assert.equal(clip.bars, src.bars)
  assert.equal(clip.character, "chorus")
  assert.equal(clip.seed, src.seed)
  assert.equal(clip.edited, false, "после конвертации edited=false")
  assert.deepEqual(clip.generatedEvents, clip.events)
  assert.notEqual(clip.generatedEvents, clip.events)
  assert.equal(clip.events.length, srcEdited.events.length, "количество событий сохраняется")
  const map = { kick: tonic - 12, tom: tonic - 5, snare: tonic, clap: tonic, rim: tonic + 7, hat: tonic + 24, openhat: tonic + 24, shaker: tonic + 24, crash: tonic + 36 }
  const expected = srcEdited.events.map((e) => ({ kind: "note", beat: r3(e.beat), dur: r3(Math.min(0.5, len - e.beat)), midi: map[e.drum], vel: r3(e.vel) }))
  assert.deepEqual(clip.events, expected)
  for (const event of clip.events) assertValidEvent("melody", event, len, "drums->melody event")
  // Все виды барабанов из припева реально сконвертированы (есть kick/snare/hat/...).
  assert.ok(clip.events.some((e) => e.midi === tonic - 12), "kick → tonic-12")
  assert.ok(clip.events.some((e) => e.midi === tonic + 24), "hat → tonic+24")
  assert.ok(clip.events.some((e) => e.dur === 0.5))
  // Остальные клипы и mix не тронуты.
  assert.deepEqual(moved.clips.filter((c) => c.id !== "clip-9"), editedProject.clips.filter((c) => c.id !== "clip-9"))
  assert.deepEqual(moved.mix, editedProject.mix)
  // Биты/vel/порядок сохранены один-в-один.
  assert.deepEqual(clip.events.map((e) => [e.beat, e.vel]), srcEdited.events.map((e) => [r3(e.beat), r3(e.vel)]))
})

test("moveClip: melody→drums — маппинг высот в барабаны (kick/snare/hat/openhat)", () => {
  const project = createStudioProject()
  const tonic = tonicOf(project)
  const src = clipById(project, "clip-14") // melody, chorus, bars 4
  const len = src.bars * 4
  const moved = moveClip(project, "clip-14", { trackId: "drums" })
  assertStudioProject(moved, "melody->drums")
  const clip = clipById(moved, "clip-14")
  assert.equal(clip.trackId, "drums")
  assert.equal(clip.startBeat, src.startBeat)
  assert.equal(clip.bars, src.bars)
  assert.equal(clip.edited, false)
  assert.equal(clip.events.length, src.events.length)
  assert.deepEqual(clip.generatedEvents, clip.events)
  const expected = src.events.map((e) => {
    let drum
    if (e.midi < tonic - 4) drum = "kick"
    else if (e.midi < tonic + 5) drum = "snare"
    else if (e.midi >= tonic + 24) drum = "openhat"
    else drum = "hat"
    return { kind: "drum", beat: r3(e.beat), drum, vel: r3(e.vel) }
  })
  assert.deepEqual(clip.events, expected)
  assert.deepEqual(clip.events.map((e) => [e.beat, e.vel]), src.events.map((e) => [r3(e.beat), r3(e.vel)]), "биты и vel сохраняются")
  for (const event of clip.events) assertValidEvent("drums", event, len, "melody->drums event")
  assert.ok(clip.events.every((e) => DRUM_KINDS.includes(e.drum)))
  // В мелодии есть ноты ниже tonic+5 и выше — значит есть snare/hat (и, возможно, kick/openhat).
  assert.ok(clip.events.some((e) => e.drum === "snare" || e.drum === "hat"))
  assert.ok(clip.events.some((e) => e.drum === "hat" || e.drum === "openhat"))
  // Остальные клипы не тронуты.
  assert.deepEqual(moved.clips.filter((c) => c.id !== "clip-14"), project.clips.filter((c) => c.id !== "clip-14"))
})

test("moveClip: chords→texture — note→fx (impact ниже тоники, chime с тем же midi), dur clamp 0.25..4", () => {
  const project = createStudioProject()
  const tonic = tonicOf(project)
  const src = clipById(project, "clip-11") // chords, chorus, bars 4, len 16
  const len = src.bars * 4
  const moved = moveClip(project, "clip-11", { trackId: "texture" })
  assertStudioProject(moved, "chords->texture")
  const clip = clipById(moved, "clip-11")
  assert.equal(clip.trackId, "texture")
  assert.equal(clip.startBeat, src.startBeat)
  assert.equal(clip.bars, src.bars)
  assert.equal(clip.edited, false)
  assert.equal(clip.events.length, src.events.length)
  assert.deepEqual(clip.generatedEvents, clip.events)

  const expected = src.events.map((e) => {
    const dur = r3(Math.min(Math.max(Math.min(Math.max(e.dur, 0.25), 4), 0.25), Math.max(0.25, len - e.beat)))
    if (e.midi < tonic) return { kind: "fx", beat: r3(e.beat), dur, fx: "impact", vel: r3(e.vel) }
    return { kind: "fx", beat: r3(e.beat), dur, fx: "chime", vel: r3(e.vel), midi: e.midi }
  })
  assert.deepEqual(clip.events, expected)
  for (const event of clip.events) assertValidEvent("texture", event, len, "chords->texture event")
  assert.ok(clip.events.some((e) => e.fx === "impact"), "ноты ниже тоники → impact")
  assert.ok(clip.events.some((e) => e.fx === "chime"), "ноты не ниже тоники → chime")
  for (const event of clip.events) {
    assert.ok(event.dur >= 0.25 - 1e-9 && event.dur <= 4 + 1e-9, `dur ${event.dur} в 0.25..4`)
    if (event.fx === "chime") assert.ok(Number.isInteger(event.midi) && event.midi >= tonic)
    else assert.equal(event.midi, undefined, "у impact нет midi")
  }
  assert.deepEqual(clip.events.map((e) => [e.beat, e.vel]), src.events.map((e) => [r3(e.beat), r3(e.vel)]))
  assert.deepEqual(moved.clips.filter((c) => c.id !== "clip-11"), project.clips.filter((c) => c.id !== "clip-11"))
})

test("moveClip: texture→bass — fx→note (chime/riser/impact/air/drone), dur clamp 0.25..4", () => {
  const project = createStudioProject()
  const tonic = tonicOf(project)
  const src = clipById(project, "clip-16") // texture, chorus, bars 4, len 16
  const len = src.bars * 4
  const moved = moveClip(project, "clip-16", { trackId: "bass" })
  assertStudioProject(moved, "texture->bass")
  const clip = clipById(moved, "clip-16")
  assert.equal(clip.trackId, "bass")
  assert.equal(clip.edited, false)
  assert.equal(clip.events.length, src.events.length)
  assert.deepEqual(clip.generatedEvents, clip.events)
  const expected = src.events.map((e) => {
    let midi
    if (e.fx === "chime") midi = e.midi ?? tonic + 24
    else if (e.fx === "riser") midi = tonic + 12
    else if (e.fx === "impact") midi = tonic - 12
    else midi = tonic
    const desired = Math.min(Math.max(e.dur, 0.25), 4)
    const dur = r3(Math.min(Math.max(desired, 0.05), Math.max(0.05, len - e.beat)))
    return { kind: "note", beat: r3(e.beat), dur, midi, vel: r3(e.vel) }
  })
  assert.deepEqual(clip.events, expected)
  for (const event of clip.events) assertValidEvent("bass", event, len, "texture->bass event")
  // В текстурном припеве v2.9 есть drone/air (→ тоника, dur=4) и chime (→ свои midi); riser/impact ушли в fx.
  assert.ok(clip.events.some((e) => e.midi === tonic && e.dur === 4), "air/drone → тоника с длительностью 4")
  assert.ok(clip.events.some((e) => e.midi >= tonic + 24), "chime → свой midi")
  assert.deepEqual(clip.events.map((e) => [e.beat, e.vel]), src.events.map((e) => [r3(e.beat), r3(e.vel)]))
  assert.deepEqual(moved.clips.filter((c) => c.id !== "clip-16"), project.clips.filter((c) => c.id !== "clip-16"))
})

test("moveClip: drums→texture (маппинг fx/dur) и texture→drums (fx→drum)", () => {
  const project = createStudioProject()
  const tonic = tonicOf(project)
  // drums → texture
  const drums = clipById(project, "clip-9")
  const lenD = drums.bars * 4
  const toTexture = moveClip(project, "clip-9", { trackId: "texture" })
  assertStudioProject(toTexture, "drums->texture")
  const tex = clipById(toTexture, "clip-9")
  assert.equal(tex.trackId, "texture")
  assert.equal(tex.events.length, drums.events.length)
  const expectedTex = drums.events.map((e) => {
    let fx = "impact"
    let dur = 1
    let midi
    if (e.drum === "kick" || e.drum === "tom") { fx = "impact"; dur = 1 }
    else if (e.drum === "snare" || e.drum === "rim") { fx = "chime"; dur = 1; midi = tonic + 24 }
    else if (e.drum === "clap") { fx = "chime"; dur = 1; midi = tonic + 12 }
    else if (e.drum === "hat" || e.drum === "openhat" || e.drum === "shaker") { fx = "chime"; dur = 0.75; midi = tonic + 24 }
    else if (e.drum === "crash") { fx = "riser"; dur = 1.5 }
    const finalDur = r3(Math.min(Math.max(dur, 0.25), Math.max(0.25, lenD - e.beat)))
    const event = { kind: "fx", beat: r3(e.beat), dur: finalDur, fx, vel: r3(e.vel) }
    if (fx === "chime") event.midi = midi
    return event
  })
  assert.deepEqual(tex.events, expectedTex)
  for (const event of tex.events) assertValidEvent("texture", event, lenD, "drums->texture event")
  assert.ok(tex.events.some((e) => e.fx === "impact"))
  assert.ok(tex.events.some((e) => e.fx === "chime"))
  assert.ok(tex.events.some((e) => e.fx === "riser" || e.fx === "impact"))
  assert.ok(tex.events.every((e) => e.fx === "chime" ? Number.isInteger(e.midi) : e.midi === undefined))

  // texture → drums (v2.9): chime→hat, air→shaker, drone→tom (riser/impact в texture больше не генерируются).
  const texture = clipById(project, "clip-16")
  const toDrums = moveClip(project, "clip-16", { trackId: "drums" })
  assertStudioProject(toDrums, "texture->drums")
  const dr = clipById(toDrums, "clip-16")
  assert.equal(dr.trackId, "drums")
  assert.equal(dr.events.length, texture.events.length)
  const map = { chime: "hat", air: "shaker", drone: "tom", riser: "crash", impact: "kick", reverse: "crash", downlift: "tom" }
  const expectedDr = texture.events.map((e) => ({ kind: "drum", beat: r3(e.beat), drum: map[e.fx], vel: r3(e.vel) }))
  assert.deepEqual(dr.events, expectedDr)
  for (const event of dr.events) assertValidEvent("drums", event, texture.bars * 4, "texture->drums event")
  assert.ok(dr.events.some((e) => e.drum === "hat"))
  assert.ok(dr.events.some((e) => e.drum === "shaker"))
  assert.ok(dr.events.some((e) => e.drum === "tom"))
})

test("moveClip: матрица конвертаций всех дорожек — события валидны, биты/vel/количество сохранены", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  const sources = ["clip-9", "clip-10", "clip-11", "clip-12", "clip-13", "clip-14", "clip-15", "clip-16"] // chorus: drums,bass,chords,keys,arp,melody,fx,texture
  for (const clipId of sources) {
    const src = clipById(project, clipId)
    const len = src.bars * 4
    for (const dest of TRACK_IDS) {
      const moved = moveClip(project, clipId, { trackId: dest })
      assertStudioProject(moved, `${src.trackId}->${dest}`)
      const clip = clipById(moved, clipId)
      assert.equal(clip.trackId, dest)
      assert.equal(clip.events.length, src.events.length, `${src.trackId}->${dest}: число событий`)
      assertEventsArray(dest, clip.events, len, `${src.trackId}->${dest}`)
      // Биты и vel сохраняются; порядок стабилен (сортировка по beat устойчива).
      assert.deepEqual(clip.events.map((e) => r3(e.beat)), src.events.map((e) => r3(e.beat)), `${src.trackId}->${dest}: beat`)
      assert.deepEqual(clip.events.map((e) => r3(e.vel)), src.events.map((e) => r3(e.vel)), `${src.trackId}->${dest}: vel`)
      // generatedEvents = копия результата, edited=false (кроме той же дорожки — там не трогаем).
      assert.deepEqual(clip.generatedEvents, clip.events)
      assert.notEqual(clip.generatedEvents, clip.events)
      if (dest === src.trackId) {
        assert.deepEqual(clip.events, src.events, "та же дорожка — события не трогаются")
        assert.deepEqual(clip.generatedEvents, src.generatedEvents)
        assert.equal(clip.edited, src.edited)
      } else {
        assert.equal(clip.edited, false)
      }
      // Другие клипы и mix не тронуты.
      assert.deepEqual(moved.clips.filter((c) => c.id !== clipId), project.clips.filter((c) => c.id !== clipId))
      assert.deepEqual(moved.mix, project.mix)
    }
  }
  assert.deepEqual(project, snapshot, "матрица moveClip не мутирует исходный проект")
})

test("moveClip: одновременные startBeat + trackId, ручные правки и конвертация edited→false", () => {
  let project = createStudioProject()
  project = updateEvent(project, "clip-10", 0, { vel: 0.5 })
  project = addEvent(project, "clip-10", { beat: 2, dur: 0.5, midi: 60, vel: 0.8 })
  assert.equal(clipById(project, "clip-10").edited, true)
  const src = clipById(project, "clip-10")
  const moved = moveClip(project, "clip-10", { startBeat: 30.26, trackId: "arp" })
  assertStudioProject(moved, "move both")
  const clip = clipById(moved, "clip-10")
  assert.equal(clip.trackId, "arp")
  assert.equal(clip.startBeat, 30.5)
  assert.equal(clip.edited, false)
  assert.equal(clip.events.length, src.events.length)
  assert.ok(clip.events.every((e) => e.kind === "note"))
  // Ручная правка (midi 60, dur .5) перенесена как note→note без изменений (кроме позиции/длительности).
  assert.ok(clip.events.some((e) => e.midi === 60 && e.dur === 0.5), "ручная нота сохранилась при note→note")
  assert.deepEqual(clip.events.map((e) => [e.beat, e.midi]), src.events.map((e) => [r3(e.beat), e.midi]))
  assert.equal(moved.bars, 20, "30.5 + 16 = 46.5 долей → 12 тактов, укладывается в 20")
  // Обратный перенос arp→texture: note→fx, а не исходные note.
  const back = moveClip(moved, "clip-10", { trackId: "texture" })
  assert.ok(clipById(back, "clip-10").events.every((e) => e.kind === "fx"))
  assertStudioProject(back, "turn back")
})

// ────────────────────────────────────────────────────────────────────────────
//  setBars / setStyle / setBpm
// ────────────────────────────────────────────────────────────────────────────

test("setBars: целое 4..64, не меньше покрытия клипами; нечисловое — без изменений", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  assert.equal(setBars(project, 24).bars, 24)
  assert.equal(setBars(project, 64).bars, 64)
  assert.equal(setBars(project, 100).bars, 64)
  assert.equal(setBars(project, 8).bars, 20, "клипы занимают 20 тактов — меньше нельзя")
  assert.equal(setBars(project, 4).bars, 20)
  assert.equal(setBars(project, 10.4).bars, 20)
  assert.equal(setBars(project, "abc").bars, 20)
  assert.equal(setBars(project, NaN).bars, 20)
  assert.equal(setBars(setBars(project, 24), 20).bars, 20, "уменьшение до покрытия разрешено")
  const cleared = clearStudioClips(project)
  assert.equal(setBars(cleared, 8).bars, 8)
  assert.equal(setBars(cleared, 2).bars, 4)
  assert.equal(setBars(cleared, 1000).bars, 64)
  assert.equal(setBars(cleared, 4.6).bars, 5)
  assert.equal(setBars(cleared, "abc").bars, cleared.bars)
  assert.deepEqual(project, snapshot, "setBars не мутирует вход")
  // Покрытие клипами: добавляем клип далеко → bars растёт; потом уменьшить ниже нельзя.
  const extended = addGeneratedClip(project, { trackId: "arp", character: "verse", bars: 4, seed: 3, startBeat: 80 })
  assert.equal(extended.bars, 24, "клип [80,96) → 24 такта")
  assert.equal(setBars(extended, 8).bars, 24, "не меньше покрытия клипами")
  assert.equal(setBars(extended, 28).bars, 28)
  assert.equal(setBars(extended, 26).bars, 26)
  assertStudioProject(setBars(extended, 30), "setBars 30")
  const late = addGeneratedClip(project, { trackId: "arp", character: "verse", bars: 4, seed: 3, startBeat: 92 })
  assert.equal(late.bars, Math.ceil((92 + 16) / 4), "конец 108 долей → 27 тактов")
  assert.equal(setBars(late, 4).bars, late.bars)
  assert.throws(() => setBars(null, 8), TypeError)
})

test("setStyle: меняет только style (тембр), не key/scale/bpm/progression/клипы; setBpm — round/clamp", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  const styled = setStyle(project, "battle")
  assertStudioProject(styled, "setStyle")
  assert.equal(styled.style, "battle")
  for (const field of ["key", "scale", "bpm", "progression", "seed", "form", "bars", "nextClipId", "clips", "mix"]) {
    assert.deepEqual(styled[field], project[field], `setStyle не меняет ${field}`)
  }
  assert.deepEqual(project, snapshot, "setStyle не мутирует вход")
  assert.equal(setStyle(project, "nope").style, project.style)
  assert.equal(setStyle(project, "forest").style, "forest")
  // События хранятся в клипах и не пересчитываются: меняется только тембр в партитуре.
  assert.equal(compileStudioScore(styled).style, "battle")
  assert.deepEqual(compileStudioScore(styled).events, compileStudioScore(project).events)

  // BPM
  assert.equal(setBpm(project, 100.6).bpm, 101)
  assert.equal(setBpm(project, 100.4).bpm, 100)
  assert.equal(setBpm(project, 10).bpm, 72)
  assert.equal(setBpm(project, 999).bpm, 150)
  assert.equal(setBpm(project, "120").bpm, 120)
  assert.equal(setBpm(project, "abc").bpm, project.bpm)
  assert.equal(setBpm(project, NaN).bpm, project.bpm)
  assert.equal(setBpm(project, Infinity).bpm, project.bpm)
  const faster = setBpm(project, 128)
  assert.deepEqual({ ...faster, bpm: project.bpm }, project, "setBpm меняет только bpm")
  assert.equal(compileStudioScore(faster).bpm, 128)
  assert.deepEqual(faster.clips, project.clips, "BPM не трогает события/клипы")
  assert.deepEqual(project, snapshot, "setBpm не мутирует вход")
  assert.throws(() => setStyle(null, "night"), TypeError)
  assert.throws(() => setBpm(null, 100), TypeError)
})

// ────────────────────────────────────────────────────────────────────────────
//  Редактор событий
// ────────────────────────────────────────────────────────────────────────────

test("addEvent: дефолты для каждой дорожки (drums/note/texture)", () => {
  const project = createStudioProject()
  const tonic = tonicOf(project)
  const snapshot = clone(project)
  const cases = [
    ["clip-9", "drums", { kind: "drum", beat: 0, drum: "snare", vel: 0.7 }],
    ["clip-10", "bass", { kind: "note", beat: 0, dur: 0.5, midi: tonic - 12, vel: 0.75 }],
    ["clip-11", "chords", { kind: "note", beat: 0, dur: 2, midi: tonic, vel: 0.55 }],
    ["clip-13", "arp", { kind: "note", beat: 0, dur: 0.25, midi: tonic + 12, vel: 0.6 }],
    ["clip-14", "melody", { kind: "note", beat: 0, dur: 1, midi: tonic + 12, vel: 0.7 }],
    ["clip-16", "texture", { kind: "fx", beat: 0, dur: 1, fx: "chime", midi: tonic + 24, vel: 0.4 }],
  ]
  for (const [clipId, trackId, expected] of cases) {
    const before = clipById(project, clipId)
    const after = addEvent(project, clipId, {})
    assertStudioProject(after, `addEvent default ${trackId}`)
    const clip = clipById(after, clipId)
    assert.equal(clip.edited, true, `${trackId}: edited=true`)
    assert.equal(clip.events.length, before.events.length + 1, `${trackId}: +1 событие`)
    // Новое событие с beat 0 встаёт после существующих событий с beat 0 (стабильная сортировка).
    const list = before.events.map((e) => clone(e))
    let pos = 0
    while (pos < list.length && list[pos].beat <= expected.beat + 1e-9) pos += 1
    list.splice(pos, 0, expected)
    assert.deepEqual(clip.events, list, `${trackId}: дефолтное событие и порядок`)
    assert.deepEqual(clip.generatedEvents, before.generatedEvents, `${trackId}: generatedEvents (снимок) не меняется`)
    assert.deepEqual(after.clips.filter((c) => c.id !== clipId), project.clips.filter((c) => c.id !== clipId), "другие клипы не тронуты")
    assert.deepEqual(after.mix, project.mix)
  }
  // Пять добавлений подряд: сортировка по beat сохраняется.
  let many = project
  for (const beat of [3.5, 0.25, 2, 1.75, 0]) many = addEvent(many, "clip-14", { beat, midi: 69 })
  const evs = clipById(many, "clip-14").events
  assertEventsArray("melody", evs, 16, "many additions")
  assert.deepEqual(evs.map((e) => e.beat), evs.map((e) => e.beat).slice().sort((a, b) => a - b))
  assert.deepEqual(project, snapshot, "addEvent не мутирует вход")
  assert.deepEqual(addEvent(project, "nope", {}), project, "неизвестный клип → без изменений")
  assert.throws(() => addEvent(null, "clip-1", {}), TypeError)
})

test("addEvent: частичные поля, снэп beat/dur к 0.25, клампы; drums/texture — особые правила", () => {
  const project = createStudioProject() // tonic 57
  const tonic = tonicOf(project)
  const lenM = clipById(project, "clip-14").bars * 4 // melody chorus bars 4 → 16
  const addMel = (event) => {
    const next = addEvent(project, "clip-14", event)
    const clip = clipById(next, "clip-14")
    // Новое событие — последнее добавленное: ищем событие с ожидаемыми полями среди результата.
    return { next, clip }
  }
  // Снэп и клампы: beat 2.13 → 2.25; dur 0.6 → 0.5; midi 70.6 → 71; vel 1.5 → 1.
  const a = addMel({ beat: 2.13, dur: 0.6, midi: 70.6, vel: 1.5 })
  assert.ok(a.clip.events.some((e) => e.beat === 2.25 && e.dur === 0.5 && e.midi === 71 && e.vel === 1), JSON.stringify(a.clip.events.filter((e) => e.beat === 2.25)))
  // beat 100 → 15.75; dur 100 → 0.25 (len - beat); midi 200 → 127; vel -1 → 0.05.
  const b = addMel({ beat: 100, dur: 100, midi: 200, vel: -1 })
  assert.ok(b.clip.events.some((e) => e.beat === 15.75 && e.dur === 0.25 && e.midi === 127 && e.vel === 0.05), "верхние клампы")
  // beat -5 → 0; dur -2 → 0.25; midi -5 → 0; vel 0 → 0.05.
  const c = addMel({ beat: -5, dur: -2, midi: -5, vel: 0 })
  assert.ok(c.clip.events.some((e) => e.beat === 0 && e.dur === 0.25 && e.midi === 0 && e.vel === 0.05), "нижние клампы")
  // dur 1.3 → 1.25; dur 0.1 → 0.25.
  assert.ok(addMel({ beat: 4, dur: 1.3, midi: 69 }).clip.events.some((e) => e.beat === 4 && e.dur === 1.25))
  assert.ok(addMel({ beat: 4, dur: 0.1, midi: 69 }).clip.events.some((e) => e.beat === 4 && e.dur === 0.25))
  // Дробный beat 1.12 → 1.0; 1.13 → 1.25.
  assert.ok(addMel({ beat: 1.12, midi: 69 }).clip.events.some((e) => e.beat === 1 && e.midi === 69))
  assert.ok(addMel({ beat: 1.13, midi: 69 }).clip.events.some((e) => e.beat === 1.25 && e.midi === 69))
  // Некорректные значения → дефолты.
  const garbage = addMel({ beat: "abc", dur: "abc", midi: "abc", vel: "abc" })
  assert.ok(garbage.clip.events.some((e) => e.beat === 0 && e.dur === 1 && e.midi === tonic + 12 && e.vel === 0.7))

  // texture: только air/chime/drone; chime — midi обязателен/по умолчанию tonic+24; riser/impact в texture
  // больше не добавляются (неизвестный fx → chime).
  const texClip = clipById(project, "clip-16")
  const texLen = texClip.bars * 4
  const t1 = addEvent(project, "clip-16", { fx: "riser", dur: 1.3, midi: 60, vel: 0.3 })
  const riser = clipById(t1, "clip-16").events.filter((e) => e.fx === "chime" && e.beat === 0 && e.vel === 0.3).pop()
  assert.deepEqual(riser, { kind: "fx", beat: 0, dur: 1.25, fx: "chime", midi: 60, vel: 0.3 }, "riser в texture → chime с переданным midi; dur снэпнут")
  const t2 = addEvent(project, "clip-16", { fx: "chime", beat: 6, vel: 0.5 })
  const chime = clipById(t2, "clip-16").events.find((e) => e.fx === "chime" && e.beat === 6 && e.vel === 0.5)
  assert.deepEqual(chime, { kind: "fx", beat: 6, dur: 1, fx: "chime", midi: tonic + 24, vel: 0.5 })
  const t3 = addEvent(project, "clip-16", { fx: "chime", beat: 6, midi: 300, vel: 0.5 })
  assert.equal(clipById(t3, "clip-16").events.find((e) => e.fx === "chime" && e.beat === 6 && e.midi === 127)?.midi, 127, "midi chime клампится")
  const t4 = addEvent(project, "clip-16", { fx: "nope", midi: 99 })
  const fxDefault = clipById(t4, "clip-16").events.find((e) => e.fx === "chime" && e.midi === 99)
  assert.equal(fxDefault.fx, "chime", "неизвестный fx → chime")
  assert.equal(fxDefault.midi, 99, "переданный midi учитывается у chime")
  assert.ok(clipById(t4, "clip-16").events.every((e) => e.vel >= 0.05 && e.vel <= 1))
  for (const event of clipById(t4, "clip-16").events) assertValidEvent("texture", event, texLen, "texture add")

  // drums: dur/midi игнорируются; неизвестный drum → snare; dur=0.25-снэп не применяется.
  const d1 = addEvent(project, "clip-9", { drum: "kick", dur: 5, midi: 60, vel: 0.9, beat: 2.2 })
  const kick = clipById(d1, "clip-9").events.filter((e) => e.drum === "kick" && e.beat === 2.25 && e.vel === 0.9).pop()
  assert.deepEqual(kick, { kind: "drum", beat: 2.25, drum: "kick", vel: 0.9 })
  const d2 = addEvent(project, "clip-9", { drum: "cowbell" })
  assert.deepEqual(clipById(d2, "clip-9").events.filter((e) => e.beat === 0 && e.drum === "snare").length >= 1, true)
  for (const event of clipById(d2, "clip-9").events) assertValidEvent("drums", event, clipById(project, "clip-9").bars * 4, "drums add")
  // addEvent с не-объектом event → дефолтное событие (не падает).
  const nonObj = addEvent(project, "clip-14", null)
  assert.equal(clipById(nonObj, "clip-14").events.length, clipById(project, "clip-14").events.length + 1)
  assert.ok(clipById(nonObj, "clip-14").events.some((e) => e.midi === tonic + 12 && e.dur === 1 && e.vel === 0.7))
})

test("updateEvent: нота — beat/dur/midi/vel, снэп, клампы, пересортировка, edited; kind/track не меняются", () => {
  const project = createStudioProject() // tonic 57
  const tonic = tonicOf(project)
  const srcClip = clipById(project, "clip-14") // melody chorus, 4 bars, len 16
  const len = srcClip.bars * 4
  const snapshot = clone(project)
  // Берём событие с индексом 1, чтобы увидеть пересортировку.
  const beforeEvents = srcClip.events.map((e) => clone(e))
  const target = beforeEvents[1]
  let next = updateEvent(project, "clip-14", 1, { beat: 10.26, dur: 100, midi: 200.4, vel: 2 })
  assert.deepEqual(project, snapshot, "updateEvent не мутирует вход")
  assertStudioProject(next, "update note")
  const clip = clipById(next, "clip-14")
  assert.equal(clip.edited, true)
  assert.equal(clip.events.length, beforeEvents.length)
  assertEventsArray("melody", clip.events, len, "updated melody")
  const updated = clip.events.find((e) => e.midi === 127 && e.vel === 1)
  assert.ok(updated, "обновлённое событие найдено по midi=127/vel=1")
  assert.equal(updated.beat, 10.25, "beat снэпнут к 0.25")
  assert.equal(updated.dur, len - updated.beat, "dur зажат в len - beat")
  assert.equal(updated.kind, "note")
  assert.deepEqual(Object.keys(updated).sort(), ["beat", "dur", "kind", "midi", "vel"])
  // Остальные события не изменились (мультимножество), исходное событие исчезло.
  const restBefore = beforeEvents.filter((_, i) => i !== 1).map((e) => JSON.stringify(e)).sort()
  const restAfter = clip.events.filter((e) => e !== updated).map((e) => JSON.stringify(e)).sort()
  assert.deepEqual(restAfter, restBefore)
  assert.equal(clip.events.some((e) => e.midi === target.midi && e.beat === target.beat && e.dur === target.dur && e.vel === target.vel), false, "исходное событие заменено")
  assert.deepEqual(clip.generatedEvents, srcClip.generatedEvents, "generatedEvents — снимок, не меняется")
  assert.equal(JSON.stringify(clip.events), JSON.stringify(clip.events.slice().sort((a, b) => a.beat - b.beat)), "после смены beat массив отсортирован")
  assert.equal(clipById(updateEvent(project, "clip-14", 1, { beat: 10.26, dur: 100, midi: 200.4, vel: 2 }), "clip-14").events.length, beforeEvents.length)

  // dur patch: 0.1 → 0.25; 1.3 → 1.25; dur без patch сохраняет исходную длительность (0.27/1.9 не квантуются).
  const src0 = clone(srcClip.events)
  const ev0 = src0.findIndex((e) => e.dur !== Math.round(e.dur * 4) / 4)
  if (ev0 >= 0) {
    const kept = updateEvent(project, "clip-14", ev0, { vel: 0.5 })
    const still = clipById(kept, "clip-14").events.find((e) => e.midi === src0[ev0].midi && e.beat === src0[ev0].beat && e.vel === 0.5)
    assert.equal(still.dur, src0[ev0].dur, "длительность генераторского события сохраняется, если patch.dur не передан")
  }
  const idxTiny = src0.findIndex((e) => e.beat < len - 2)
  const tiny = updateEvent(project, "clip-14", idxTiny, { dur: 0.1 })
  assert.equal(clipById(tiny, "clip-14").events.find((e) => e.vel === src0[idxTiny].vel && e.midi === src0[idxTiny].midi && e.beat === src0[idxTiny].beat && e.dur === 0.25)?.dur, 0.25)
  const big = updateEvent(project, "clip-14", idxTiny, { dur: 1.3 })
  assert.equal(clipById(big, "clip-14").events.find((e) => e.beat === src0[idxTiny].beat && e.vel === src0[idxTiny].vel && e.midi === src0[idxTiny].midi && e.dur === 1.25)?.dur, 1.25)
  // Сдвиг beat к концу подрезает существующую dur под len - beat.
  const late = updateEvent(project, "clip-14", 0, { beat: len - 0.25 })
  const lateEv = clipById(late, "clip-14").events.find((e) => e.beat === len - 0.25)
  assert.equal(lateEv.dur, 0.25, "dur подрезан под len - beat при сдвиге")
  // Клампы полей: midi 999 → 127; midi -5 → 0; vel 0 → 0.05; нечисловые значения игнорируются.
  const clampHi = updateEvent(project, "clip-14", 0, { midi: 999, vel: 0 })
  const hiEv = clipById(clampHi, "clip-14").events[0]
  assert.equal(hiEv.midi, 127)
  assert.equal(hiEv.vel, 0.05)
  const clampLo = updateEvent(project, "clip-14", 0, { midi: -5 })
  assert.equal(clipById(clampLo, "clip-14").events[0].midi, 0)
  const ignored = updateEvent(project, "clip-14", 0, { midi: "abc", drum: "kick", fx: "air", kind: "drum", track: "drums", beat: "abc" })
  assert.deepEqual(clipById(ignored, "clip-14").events[0], clone(srcClip.events[0]), "нерелевантные/нечисловые поля игнорируются, kind/track не меняются")
  // Пустой patch ничего не меняет и не выставляет edited.
  const noop = updateEvent(project, "clip-14", 0, {})
  assert.deepEqual(noop, project, "пустой patch → без изменений (edited остаётся false)")
  assert.equal(clipById(noop, "clip-14").edited, false)
  // Некорректный индекс / patch.
  for (const badIndex of [-1, 999, 1.5, "abc", null, undefined]) {
    assert.deepEqual(updateEvent(project, "clip-14", badIndex, { vel: 0.5 }), project, `индекс ${String(badIndex)} → без изменений`)
  }
  assert.deepEqual(updateEvent(project, "clip-14", 0, null), project)
  assert.deepEqual(updateEvent(project, "clip-14", 0, "x"), project)
  assert.deepEqual(updateEvent(project, "nope", 0, { vel: 0.5 }), project)
  assert.throws(() => updateEvent(null, "clip-14", 0, {}), TypeError)
  void tonic
})

test("updateEvent: drums — только beat/drum/vel; texture — fx/midi правила", () => {
  const project = createStudioProject() // tonic 57
  const tonic = tonicOf(project)
  const drums = clipById(project, "clip-9")
  const dlen = drums.bars * 4
  const dBefore = drums.events.map((e) => clone(e))
  const firstDrum = dBefore[0]
  const updatedDrums = updateEvent(project, "clip-9", 0, { drum: "tom", vel: 0.5, beat: 1.25, dur: 9, midi: 60 })
  const dAfter = clipById(updatedDrums, "clip-9").events
  assert.deepEqual(dAfter.filter((e) => e.beat === 1.25 && e.drum === "tom" && e.vel === 0.5).length, 1)
  for (const event of dAfter) assertValidEvent("drums", event, dlen, "updated drum")
  // dur/midi не появились; количество событий не изменилось.
  assert.equal(dAfter.length, dBefore.length)
  assert.ok(dAfter.every((e) => !("dur" in e) && !("midi" in e)))
  // Неизвестный drum игнорируется (остаётся прежний), а не сбрасывается в snare.
  const badDrum = updateEvent(project, "clip-9", 0, { drum: "cowbell", vel: 0.42 })
  const badEv = clipById(badDrum, "clip-9").events.find((e) => e.vel === 0.42)
  assert.equal(badEv.drum, firstDrum.drum)
  const badDrumOnly = updateEvent(project, "clip-9", 0, { drum: "cowbell" })
  assert.deepEqual(badDrumOnly, project, "только невалидный drum → без фактических изменений")

  // texture: chime → midi можно менять; fx→не-chime удаляет midi; не-chime→chime без midi даёт tonic+24.
  const tex = clipById(project, "clip-16")
  const texLen = tex.bars * 4
  const chimeIdx = tex.events.findIndex((e) => e.fx === "chime")
  assert.ok(chimeIdx >= 0)
  const chimeEv = tex.events[chimeIdx]
  const chimeEdited = updateEvent(project, "clip-16", chimeIdx, { midi: 90, vel: 0.42 })
  const ce = clipById(chimeEdited, "clip-16").events.find((e) => e.fx === "chime" && e.vel === 0.42)
  assert.ok(ce)
  assert.equal(ce.midi, 90)
  assert.equal(ce.beat, chimeEv.beat)
  // chime → impact: midi удаляется.
  const impactEdit = updateEvent(project, "clip-16", chimeIdx, { fx: "impact", dur: 3.3 })
  const ie = clipById(impactEdit, "clip-16").events.find((e) => e.fx === "impact" && e.beat === chimeEv.beat && e.vel === chimeEv.vel)
  assert.ok(ie)
  assert.equal(ie.midi, undefined, "у impact нет midi")
  assert.equal(ie.dur, 3.25, "dur снэпнут к 0.25")
  assert.equal("midi" in ie, false)
  // не-chime (drone/air/impact) + patch {vel} → midi удаляется (даже если был).
  const droneIdx = tex.events.findIndex((e) => e.fx === "drone")
  assert.ok(droneIdx >= 0)
  const droneEdit = updateEvent(project, "clip-16", droneIdx, { vel: 0.33 })
  const de = clipById(droneEdit, "clip-16").events.find((e) => e.fx === "drone")
  assert.equal(de.vel, 0.33)
  assert.equal("midi" in de, false, "updateEvent удаляет midi у не-chime fx")
  // не-chime → chime без midi → tonic+24.
  const airIdx = tex.events.findIndex((e) => e.fx === "air")
  assert.ok(airIdx >= 0)
  const airToChime = updateEvent(project, "clip-16", airIdx, { fx: "chime" })
  const ac = clipById(airToChime, "clip-16").events.find((e) => e.fx === "chime" && e.beat === tex.events[airIdx].beat && e.vel === tex.events[airIdx].vel)
  assert.ok(ac)
  assert.equal(ac.midi, tonic + 24, "chime без midi → tonic+24")
  // chime → chime c patch.midi "abc": старое midi сохраняется.
  const keepMidi = updateEvent(project, "clip-16", chimeIdx, { midi: "abc", vel: 0.37 })
  const km = clipById(keepMidi, "clip-16").events.find((e) => e.fx === "chime" && e.vel === 0.37)
  assert.equal(km.midi, chimeEv.midi)
  // Все события после правок валидны.
  for (const p of [chimeEdited, impactEdit, droneEdit, airToChime, keepMidi]) {
    for (const event of clipById(p, "clip-16").events) assertValidEvent("texture", event, texLen, "updated texture")
    assertStudioProject(p, "texture edit")
  }
  // fx: patch dur на не-chime тоже работает; beat clamp.
  const impactBeat = updateEvent(project, "clip-16", droneIdx, { beat: 999, dur: 0.1 })
  const ib = clipById(impactBeat, "clip-16").events.find((e) => e.fx === "drone")
  assert.equal(ib.beat, texLen - 0.25)
  assert.equal(ib.dur, 0.25, "dur подрезан и минимум 0.25")
})

test("removeEvent и restoreClipEvents: удаление/сброс, edited, невалидные индексы", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  const srcClip = clipById(project, "clip-14")
  const before = srcClip.events.map((e) => clone(e))
  const removed = removeEvent(project, "clip-14", 2)
  assert.deepEqual(project, snapshot, "removeEvent не мутирует вход")
  assertStudioProject(removed, "removeEvent")
  const afterRemove = clipById(removed, "clip-14")
  assert.equal(afterRemove.events.length, before.length - 1)
  assert.equal(afterRemove.edited, true)
  assert.deepEqual(afterRemove.events, before.filter((_, i) => i !== 2))
  assert.deepEqual(afterRemove.generatedEvents, srcClip.generatedEvents, "generatedEvents не меняется")
  assert.deepEqual(removed.clips.filter((c) => c.id !== "clip-14"), project.clips.filter((c) => c.id !== "clip-14"))

  // restore → events := generatedEvents, edited=false.
  const restored = restoreClipEvents(removed, "clip-14")
  assertStudioProject(restored, "restored")
  const clipRestored = clipById(restored, "clip-14")
  assert.deepEqual(clipRestored.events, srcClip.generatedEvents)
  assert.notEqual(clipRestored.events, clipRestored.generatedEvents)
  assert.equal(clipRestored.edited, false)
  assert.deepEqual(restored, project, "после restore проект совпадает с исходным")

  // Невалидные индексы → без изменений.
  for (const badIndex of [-1, 999, 1.5, "abc", null, undefined]) {
    assert.deepEqual(removeEvent(project, "clip-14", badIndex), project, `removeEvent индекс ${String(badIndex)}`)
  }
  assert.deepEqual(removeEvent(project, "nope", 0), project)
  assert.deepEqual(removeEvent(restored, "nope", 0), restored)
  // restore на неотредактированном клипе и на неизвестном id.
  assert.deepEqual(restoreClipEvents(project, "clip-14"), project)
  assert.deepEqual(restoreClipEvents(project, "nope"), project)
  assert.throws(() => removeEvent(null, "clip-14", 0), TypeError)
  assert.throws(() => restoreClipEvents(null, "clip-14"), TypeError)

  // Удалить все события клипа → пустой список (валидно), restore возвращает.
  let empty = project
  const count = before.length
  for (let i = 0; i < count; i += 1) empty = removeEvent(empty, "clip-14", 0)
  assert.deepEqual(clipById(empty, "clip-14").events, [])
  assert.equal(clipById(empty, "clip-14").edited, true)
  assertStudioProject(empty, "all events removed")
  assert.deepEqual(compileStudioScore(empty).events.filter((e) => e.clipId === "clip-14"), [], "пустой клип не даёт событий в партитуре")
  const back = restoreClipEvents(empty, "clip-14")
  assert.deepEqual(clipById(back, "clip-14").events, before)
})

test("свобода ручных правок: наложения и не-аккордовые ноты разрешены; формат и партитура валидны", () => {
  const project = createStudioProject() // tonic 57, A minor
  // Мелодия: два перекрывающихся события и нота вне лада (C# = 61).
  let p = addEvent(project, "clip-14", { beat: 1, dur: 2, midi: 61, vel: 0.8 })
  p = addEvent(p, "clip-14", { beat: 1.5, dur: 2, midi: 62.7, vel: 0.7 })
  const mel = clipById(p, "clip-14")
  assert.ok(mel.events.some((e) => e.beat === 1 && e.dur === 2 && e.midi === 61))
  assert.ok(mel.events.some((e) => e.beat === 1.5 && e.dur === 2 && e.midi === 63))
  assertStudioProject(p, "free melody")
  // Гармония: одиночная нота и аккорд из двух нот — можно; drums: нестандартный набор — можно.
  p = addEvent(p, "clip-11", { beat: 0.25, dur: 3, midi: 40, vel: 0.6 })
  p = addEvent(p, "clip-11", { beat: 0.25, dur: 0.25, midi: 80, vel: 0.9 })
  p = addEvent(p, "clip-9", { beat: 3.25, drum: "shaker", vel: 0.5 })
  p = addEvent(p, "clip-9", { beat: 3.25, drum: "kick", vel: 0.9 })
  assertStudioProject(p, "free edits")
  // Партитура включает все ручные события (включая наложения) на абсолютных долях.
  const score = compileStudioScore(p)
  const manual = score.events.filter((e) => e.clipId === "clip-11" && e.midi === 40)
  assert.equal(manual.length, 1)
  assert.equal(manual[0].beat, 24 + 0.25, "clip-11 стоит на 24-й доле")
  assert.equal(manual[0].track, "chords")
  assert.ok(score.events.some((e) => e.clipId === "clip-14" && e.midi === 61 && e.beat === 24 + 1))
  assert.ok(score.events.some((e) => e.clipId === "clip-14" && e.midi === 63 && e.beat === 24 + 1.5))
  // Наложения не схлопываются и не удаляются normalize.
  assert.equal(normalizeStudioProject(clone(p)).clips.find((c) => c.id === "clip-14").events.filter((e) => e.beat === 1).length >= 1, true)
  // updateEvent может увести ноту в любой midi 0..127 и любую долю; монофония не проверяется.
  let q = updateEvent(p, "clip-14", 0, { midi: 12, beat: 5.5, dur: 4 })
  assert.ok(clipById(q, "clip-14").events.some((e) => e.midi === 12 && e.beat === 5.5 && e.dur === 4))
  q = updateEvent(q, "clip-14", 0, { midi: 127, beat: 12, dur: 3.5 })
  assert.ok(clipById(q, "clip-14").events.some((e) => e.midi === 127 && e.beat === 12 && e.dur === 3.5))
  assertStudioProject(q, "free update extreme")
})

test("addEvent/updateEvent/removeEvent/restore отражаются в compileStudioScore", () => {
  const project = createStudioProject()
  const baseScore = compileStudioScore(project)
  const baseCount = baseScore.events.filter((e) => e.clipId === "clip-14").length
  // add → +1 событие в партитуре на абсолютной доле.
  const added = addEvent(project, "clip-14", { beat: 2.25, dur: 0.5, midi: 79, vel: 0.8 })
  const scoreAdd = compileStudioScore(added)
  const newEv = scoreAdd.events.find((e) => e.clipId === "clip-14" && e.midi === 79 && e.vel === 0.8)
  assert.ok(newEv)
  assert.equal(newEv.beat, 24 + 2.25, "абсолютная доля = startBeat + beat")
  assert.equal(newEv.track, "melody")
  assert.equal(scoreAdd.events.filter((e) => e.clipId === "clip-14").length, baseCount + 1)
  // update → то же событие с новыми полями.
  const updated = updateEvent(added, "clip-14", clipById(added, "clip-14").events.findIndex((e) => e.midi === 79 && e.vel === 0.8), { midi: 80, beat: 3, dur: 1.25, vel: 0.6 })
  const scoreUpd = compileStudioScore(updated)
  assert.ok(scoreUpd.events.some((e) => e.clipId === "clip-14" && e.midi === 80 && e.beat === 27 && e.dur === 1.25 && e.vel === 0.6))
  assert.equal(
    scoreUpd.events.some((e) => e.clipId === "clip-14" && e.midi === 79 && e.vel === 0.8 && e.beat === 24 + 2.25),
    false,
    "добавленное событие заменено обновлённым"
  )
  assert.equal(scoreUpd.events.filter((e) => e.clipId === "clip-14").length, baseCount + 1)
  // remove → −1.
  const removed = removeEvent(updated, "clip-14", clipById(updated, "clip-14").events.findIndex((e) => e.midi === 80 && e.beat === 3 && e.dur === 1.25 && e.vel === 0.6))
  assert.equal(compileStudioScore(removed).events.filter((e) => e.clipId === "clip-14").length, baseCount)
  // restore → ровно как базовая партитура.
  const restored = restoreClipEvents(removed, "clip-14")
  assert.deepEqual(compileStudioScore(restored).events, baseScore.events)
  // Изменения затронули только выбранный клип: остальные события партитуры совпадают.
  assert.deepEqual(compileStudioScore(added).events.filter((e) => e.clipId !== "clip-14"), baseScore.events.filter((e) => e.clipId !== "clip-14"))
})

// ────────────────────────────────────────────────────────────────────────────
//  compileStudioScore
// ────────────────────────────────────────────────────────────────────────────

test("compileStudioScore: поля, totalBeats, сортировка beat → TRACK_IDS → clipId → индекс", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  const score = compileStudioScore(project)
  assert.deepEqual(project, snapshot, "compileStudioScore не мутирует проект")
  assert.deepEqual(Object.keys(score).sort(), ["bpm", "customTimbre", "events", "form", "key", "mode", "progression", "scale", "seed", "style", "totalBeats"].sort())
  assert.equal(score.customTimbre, null, "у встроенного тембра customTimbre в партитуре — null")
  assert.equal(score.mode, "studio")
  assert.equal(score.style, "night")
  assert.equal(score.bpm, 100)
  assert.equal(score.totalBeats, 80)
  assert.equal(score.key, "A")
  assert.equal(score.scale, "minor")
  assert.equal(score.form, "classic")
  assert.equal(score.seed, 4821)
  assert.deepEqual(score.progression, [0, 5, 2, 6])
  assert.deepEqual(compileStudioScore(project), score, "детерминизм")

  // Каждое событие: поля клипа + абсолютный beat, track, clipId.
  for (const event of score.events) {
    assert.ok(Number.isFinite(event.beat) && event.beat >= 0 && event.beat < 80)
    assert.ok(TRACK_IDS.includes(event.track))
    assert.equal(typeof event.clipId, "string")
    assert.ok(clipById(project, event.clipId), `clipId ${event.clipId} существует`)
    assert.equal(clipById(project, event.clipId).trackId, event.track, "track = дорожка клипа")
  }
  // Сортировка: beat ↑, затем порядок TRACK_IDS, затем clipId, затем индекс события в клипе.
  const trackOrder = Object.fromEntries(TRACK_IDS.map((id, i) => [id, i]))
  const clipIdNum = (id) => {
    const m = /^clip-(\d+)$/.exec(id)
    return m ? Number(m[1]) : null
  }
  for (let i = 1; i < score.events.length; i += 1) {
    const a = score.events[i - 1]
    const b = score.events[i]
    assert.ok(a.beat <= b.beat + 1e-9, `beat не убывает на ${i}`)
    if (Math.abs(a.beat - b.beat) < 1e-9) {
      assert.ok(trackOrder[a.track] <= trackOrder[b.track], `порядок дорожек на ${i}`)
      if (a.track === b.track && a.clipId !== b.clipId) {
        const na = clipIdNum(a.clipId)
        const nb = clipIdNum(b.clipId)
        if (na !== null && nb !== null) assert.ok(na < nb, `clipId по номеру на ${i}: ${a.clipId} → ${b.clipId}`)
        else assert.ok(String(a.clipId) < String(b.clipId), `clipId строкой на ${i}`)
      }
    }
  }
  // События — копии: мутация результата не меняет проект и последующие компиляции.
  const pristine = compileStudioScore(project)
  const firstEvent = score.events[0]
  firstEvent.midi = 1
  firstEvent.beat = 0
  firstEvent.kind = "drum"
  assert.deepEqual(project, snapshot, "мутация партитуры не меняет проект")
  assert.deepEqual(compileStudioScore(project), pristine, "повторная компиляция не зависит от мутированной копии")
  // Компиляция не зависит от порядка клипов в массиве (сортирует по beat/track/clipId).
  const shuffled = clone(project)
  shuffled.clips = shuffled.clips.slice().reverse()
  assert.deepEqual(compileStudioScore(shuffled).events, pristine.events, "порядок массива клипов не влияет на партитуру")
})

test("compileStudioScore: наложения и дубли клипов суммируются; tie-break по clipId (числовой суффикс)", () => {
  const project = createStudioProject()
  const src = clipById(project, "clip-10") // bass @24, bars 4
  // Второй клип на той же дорожке и с тем же startBeat (пересечение разрешено).
  const withOverlap = duplicateClip(project, "clip-10", { startBeat: src.startBeat })
  assert.equal(withOverlap.clips.length, 33)
  assert.equal(withOverlap.clips[32].id, "clip-33")
  const baseScore = compileStudioScore(project)
  const score = compileStudioScore(withOverlap)
  const baseBass = baseScore.events.filter((e) => e.track === "bass")
  const overlapEvents = score.events.filter((e) => e.track === "bass")
  assert.equal(overlapEvents.length, baseBass.length + src.events.length, "события наложенного клипа добавляются")
  assert.equal(score.events.length, baseScore.events.length + src.events.length)
  // При равных beat/track сначала идёт клип с меньшим номером (clip-10), затем clip-33.
  const at24 = score.events.filter((e) => e.track === "bass" && e.beat === 24)
  const ids = at24.map((e) => e.clipId)
  assert.ok(ids.includes("clip-10") && ids.includes("clip-33"))
  const first25 = ids.indexOf("clip-33")
  assert.ok(ids.slice(first25).every((id) => id === "clip-33"), "clip-33 идёт после clip-10")
  assert.ok(ids.slice(0, first25).every((id) => id === "clip-10"))
  // События внутри одного клипа с равным beat сохраняют исходный порядок.
  const c8 = at24.filter((e) => e.clipId === "clip-10")
  const origin8 = src.events.filter((e) => e.beat === 0)
  assert.deepEqual(c8.map((e) => [e.midi, e.dur, e.vel]), origin8.map((e) => [e.midi, e.dur, e.vel]))
  const c25 = at24.filter((e) => e.clipId === "clip-33")
  assert.deepEqual(c25.map((e) => [e.midi, e.dur, e.vel]), origin8.map((e) => [e.midi, e.dur, e.vel]), "копия имеет те же события")
  assertStudioProject(withOverlap, "overlap duplicate")
})

test("compileStudioScore: фильтрует невалидные события, клипы и события за пределами totalBeats", () => {
  const project = createStudioProject()
  const baseCount = compileStudioScore(project).events.length
  // Портим копию: невалидные события и клип с неизвестной дорожкой.
  const broken = clone(project)
  const drumClip = broken.clips.find((c) => c.id === "clip-9")
  drumClip.events.push({ kind: "note", beat: 0, dur: 1, midi: 60, vel: 0.5 }) // не тот kind
  drumClip.events.push({ kind: "drum", beat: 0, drum: "cowbell", vel: 0.5 }) // не тот барабан
  drumClip.events.push({ kind: "drum", beat: 0, drum: "kick", vel: 9 }) // vel вне диапазона
  drumClip.events.push({ kind: "drum", beat: -1, drum: "kick", vel: 0.5 }) // отрицательный beat
  const melClip = broken.clips.find((c) => c.id === "clip-14")
  melClip.events.push({ kind: "note", beat: 0, dur: 1, midi: 300, vel: 0.5 }) // midi вне
  melClip.events.push({ kind: "note", beat: 0, dur: 0, midi: 60, vel: 0.5 }) // dur <= 0
  melClip.events.push({ kind: "note", beat: 0, dur: 1, vel: 0.5 }) // нет midi
  melClip.events.push({ kind: "drum", beat: 0, drum: "kick", vel: 0.5 }) // не тот kind
  const texClip = broken.clips.find((c) => c.id === "clip-16")
  texClip.events.push({ kind: "fx", beat: 0, dur: 1, fx: "chime", vel: 0.5 }) // chime без midi
  texClip.events.push({ kind: "fx", beat: 0, dur: 1, fx: "nope", vel: 0.5 }) // неизвестный fx
  texClip.events.push({ kind: "note", beat: 0, dur: 1, midi: 60, vel: 0.5 })
  broken.clips.push({ id: "ghost", trackId: "nope", startBeat: 0, bars: 2, character: "verse", seed: 1, density: 0.5, variation: 0.5, events: [{ kind: "note", beat: 0, dur: 1, midi: 60, vel: 0.5 }], generatedEvents: [], edited: false })
  const filtered = compileStudioScore(broken)
  assert.equal(filtered.events.length, baseCount, "все невалидные события/клипы отфильтрованы")
  assert.equal(filtered.events.some((e) => e.clipId === "ghost"), false)
  assert.equal(filtered.events.some((e) => e.track === "texture" && e.fx === "nope"), false)

  // totalBeats меньше длины клипов: события с абсолютным beat >= totalBeats отбрасываются.
  const short = clone(project)
  short.bars = 4 // 16 долей; клипы остаются на местах (невалидное состояние, но compile должен фильтровать)
  const shortScore = compileStudioScore(short)
  assert.equal(shortScore.totalBeats, 16)
  assert.ok(shortScore.events.length > 0)
  assert.ok(shortScore.events.every((e) => e.beat < 16), "в партитуре только beat < totalBeats")
  // Ожидаемое число — события клипов, начинающихся до 16 долей, с абсолютным beat < 16.
  let expectedCount = 0
  for (const clip of project.clips) {
    for (const event of clip.events) {
      if (clip.startBeat + event.beat < 16) expectedCount += 1
    }
  }
  assert.equal(shortScore.events.length, expectedCount)
  // bars = 0 → totalBeats 0, событий нет.
  const zero = clone(project)
  zero.bars = 0
  assert.deepEqual(compileStudioScore(zero).events, [])
  assert.equal(compileStudioScore(zero).totalBeats, 0)
  // Не-объект → TypeError.
  assert.throws(() => compileStudioScore(null), TypeError)
  assert.throws(() => compileStudioScore("x"), TypeError)
})

test("compileStudioScore: устойчив к «сырому» проекту — события вне [0, clip.bars*4) и с dur за границей клипа отбрасываются", () => {
  const project = createStudioProject()
  const baseScore = compileStudioScore(project)
  const baseCount = baseScore.events.length
  // Сырой проект в обход normalizeStudioProject: в клипы добавлены события за границами.
  const raw = clone(project)
  const melody = raw.clips.find((c) => c.id === "clip-14") // bars 4 → len 16, start 24
  const len = melody.bars * 4
  const melodyBefore = melody.events.length
  melody.events.push(
    { kind: "note", beat: len, dur: 0.5, midi: 2, vel: 0.8 }, // ровно на границе — вне [0, len)
    { kind: "note", beat: len + 2, dur: 0.5, midi: 3, vel: 0.8 }, // за границей клипа
    { kind: "note", beat: 20, dur: 0.5, midi: 4, vel: 0.8 }, // внутри таймлайна (24+20<80), но вне клипа
    { kind: "note", beat: -0.25, dur: 0.5, midi: 5, vel: 0.8 }, // отрицательный beat
    { kind: "note", beat: len - 0.5, dur: 1.5, midi: 6, vel: 0.8 }, // beat ок, но dur выходит за клип
    { kind: "fx", beat: len - 0.25, dur: 0.5, fx: "chime", midi: 81, vel: 0.5 }, // fx на melody-дорожке — не тот тип
    { kind: "note", beat: len - 0.25, dur: 0.25, midi: 12, vel: 0.8 }, // валидная последняя граница → включается
    { kind: "note", beat: 2.25, dur: 0.5, midi: 13, vel: 0.8 } // валидное внутри → включается
  )
  const drums = raw.clips.find((c) => c.id === "clip-9") // drums, bars 4 → len 16, start 24
  const drumsLen = drums.bars * 4
  const drumsBefore = drums.events.length
  drums.events.push(
    { kind: "drum", beat: drumsLen, drum: "crash", vel: 0.83 }, // ровно на границе клипа → вне
    { kind: "drum", beat: 15.75, drum: "crash", vel: 0.83 } // последняя допустимая доля → включается
  )
  const rawSnapshot = clone(raw)

  const score = compileStudioScore(raw)
  assert.deepEqual(raw, rawSnapshot, "compileStudioScore не мутирует сырой проект")
  // Из добавленных событий включены только 2 валидных note в melody и 1 drum в drums.
  assert.equal(score.events.length, baseCount + 3, "события за границами клипов не попали в партитуру")
  const melodyAdded = score.events.filter((e) => e.clipId === "clip-14" && (e.midi === 12 || e.midi === 13))
  assert.equal(melodyAdded.length, 2)
  assert.equal(score.events.filter((e) => e.clipId === "clip-14").length, melodyBefore + 2)
  for (const badMidi of [2, 3, 4, 5, 6]) {
    assert.equal(score.events.some((e) => e.clipId === "clip-14" && e.midi === badMidi), false, `событие midi ${badMidi} вне клипа отброшено`)
  }
  const boundary = melodyAdded.find((e) => e.midi === 12)
  assert.equal(boundary.beat, 24 + len - 0.25, "последняя допустимая доля клипа: startBeat + len − 0.25")
  assert.equal(boundary.dur, 0.25)
  assert.ok(melodyAdded.some((e) => e.midi === 13 && e.beat === 24 + 2.25))
  // drums: beat == len отброшен, beat == len − 0.25 включён.
  assert.equal(score.events.filter((e) => e.clipId === "clip-9").length, drumsBefore + 1)
  assert.equal(score.events.some((e) => e.clipId === "clip-9" && e.beat === 24 + drumsLen), false, "drum на границе len отброшен")
  assert.ok(score.events.some((e) => e.clipId === "clip-9" && e.beat === 24 + 15.75 && e.drum === "crash" && e.vel === 0.83), "drum на len − 0.25 включён")
  // Общий инвариант партитуры: каждое событие лежит внутри своего клипа (и по dur — для note/fx).
  for (const event of score.events) {
    const clip = raw.clips.find((c) => c.id === event.clipId)
    assert.ok(clip, `clipId ${event.clipId}`)
    const rel = event.beat - clip.startBeat
    const clipLen = clip.bars * 4
    assert.ok(rel >= 0 && rel < clipLen - 1e-9, `${event.clipId}: beat ${event.beat} вне клипа [${clip.startBeat}, ${clip.startBeat + clipLen})`)
    if (event.kind !== "drum") assert.ok(rel + event.dur <= clipLen + 1e-6, `${event.clipId}: dur выходит за клип`)
    assert.ok(event.beat >= 0 && event.beat < score.totalBeats)
  }
  // Валидный проект компилируется как прежде.
  assert.deepEqual(compileStudioScore(project), baseScore)
  // Для сравнения: normalize зажимает «сырые» события в границы клипа, и уже они попадают в партитуру.
  const normalized = normalizeStudioProject(clone(raw))
  const normalizedScore = compileStudioScore(normalized)
  assert.equal(normalizedScore.events.length, baseCount + 9, "normalize зажал 7 melody-событий (fx отброшен) и 2 drum-события в границы клипов")
  assert.equal(normalized.clips.find((c) => c.id === "clip-14").events.length, melodyBefore + 7, "normalize: 7 melody-событий зажаты в границы клипа, fx отброшен")
  assert.equal(normalized.clips.find((c) => c.id === "clip-9").events.length, drumsBefore + 2, "normalize: оба drum-события зажаты в границы клипа")
  assertStudioProject(normalized, "normalize raw out-of-bounds")
  // Сырой проект после всех проверок не изменён.
  assert.deepEqual(raw, rawSnapshot)
})

// ────────────────────────────────────────────────────────────────────────────
//  normalizeStudioProject
// ────────────────────────────────────────────────────────────────────────────

test("normalizeStudioProject: валидный проект (объект/JSON-строка) проходит round-trip; вход не мутируется", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  assert.deepEqual(normalizeStudioProject(project), project)
  assert.deepEqual(project, snapshot, "normalize не мутирует вход")
  assert.deepEqual(normalizeStudioProject(clone(project)), project)
  assert.deepEqual(normalizeStudioProject(JSON.stringify(project)), project)
  // Сложный отредактированный проект тоже проходит round-trip.
  let edited = setMix(project, { trackId: "drums", volume: 0.21, muted: true, master: 0.4 })
  edited = toggleSolo(edited, "melody")
  edited = setStyle(edited, "forest")
  edited = setBpm(edited, 92)
  edited = setBars(edited, 26)
  edited = addGeneratedClip(edited, { trackId: "drums", character: "build", bars: 1, seed: 31, density: 0.8, variation: 0.9, startBeat: 12.5 })
  edited = duplicateClip(edited, "clip-10", { startBeat: 40 })
  edited = updateEvent(edited, "clip-9", 0, { drum: "kick", vel: 0.4 })
  edited = addEvent(edited, "clip-16", { fx: "riser", beat: 2, dur: 1.5, vel: 0.3 })
  edited = moveClip(edited, "clip-13", { startBeat: 30.5, trackId: "melody" })
  edited = regenerateClip(edited, "clip-14", { seed: 88 })
  edited = removeClip(edited, "clip-31")
  const snap2 = clone(edited)
  assert.deepEqual(normalizeStudioProject(JSON.parse(JSON.stringify(edited))), edited)
  assert.deepEqual(edited, snap2, "normalize не мутирует сложный вход")
  assertStudioProject(edited, "complex edited")
})

test("normalizeStudioProject: фатальные случаи → null; version 2 без остального — валидный проект", () => {
  const project = createStudioProject()
  const fatal = [
    null, undefined, 0, 1, true, "x", "{bad json", "[]", "null", "42", [], [project],
    {}, { version: 1, clips: [] }, { version: 3 }, { version: "2" }, { version: null },
    { version: 2, clips: "oops" }, { version: 2, clips: {} }, { version: 2, clips: 42 },
  ]
  for (const raw of fatal) {
    assert.equal(normalizeStudioProject(raw), null, `ожидали null для ${typeof raw === "string" ? raw.slice(0, 20) : JSON.stringify(raw)?.slice(0, 40)}`)
  }
  const empty = normalizeStudioProject({ version: 2 })
  assert.ok(empty, "{version:2} должен восстановиться")
  assertStudioProject(empty, "normalize {version:2}")
  assert.equal(empty.version, 2)
  assert.equal(empty.mode, "studio")
  assert.equal(empty.style, "night")
  assert.equal(empty.key, "A")
  assert.equal(empty.scale, "minor")
  assert.equal(empty.bpm, 100)
  assert.equal(empty.seed, 4821)
  assert.equal(empty.form, "classic")
  assert.equal(empty.bars, 20)
  assert.deepEqual(empty.clips, [])
  assert.equal(empty.nextClipId, 1)
  assert.deepEqual(empty.progression, chooseProgression(4821, "night"))
  assert.deepEqual(empty.mix, defaultMix())
  // clips: null / отсутствует → [] (не фатально).
  for (const raw of [{ version: 2, clips: null }, { version: 2, clips: undefined }]) {
    const p = normalizeStudioProject(raw)
    assert.ok(p)
    assert.deepEqual(p.clips, [])
  }
})

test("normalizeStudioProject: чинит поля верхнего уровня (style/key/scale/bpm/seed/form/progression/mix/nextClipId/bars)", () => {
  const raw = {
    version: 2,
    style: "nope",
    key: "Q",
    scale: "x",
    bpm: 9999,
    seed: "abc",
    form: "nope",
    progression: [0, 1],
    bars: 2,
    nextClipId: -3,
    clips: [],
    mix: { volumes: { drums: 5, bass: -1, nope: 0.3 }, muted: ["drums", "drums", "nope"], solo: "x", master: 2 },
    extra: "drop me",
  }
  const snapshot = clone(raw)
  const p = normalizeStudioProject(raw)
  assert.deepEqual(raw, snapshot, "normalize не мутирует вход")
  assertStudioProject(p, "normalize top-level junk")
  assert.equal(p.style, "night")
  assert.equal(p.key, "A")
  assert.equal(p.scale, "minor")
  assert.equal(p.bpm, 150)
  assert.equal(p.seed, 4821)
  assert.equal(p.form, "classic")
  assert.deepEqual(p.progression, chooseProgression(4821, "night"))
  assert.equal(p.bars, 4)
  assert.equal(p.nextClipId, 1)
  assert.equal("extra" in p, false, "лишние поля отбрасываются")
  assert.equal(p.mix.volumes.drums, 1)
  assert.equal(p.mix.volumes.bass, 0)
  assert.equal(p.mix.volumes.chords, 0.68)
  assert.equal("nope" in p.mix.volumes, false)
  assert.deepEqual(p.mix.muted, ["drums"])
  assert.deepEqual(p.mix.solo, [])
  assert.equal(p.mix.master, 1)

  // Валидные значения сохраняются; style определяет дефолты key/scale/bpm/form.
  const forest = normalizeStudioProject({ version: 2, style: "forest", seed: 7, key: "B", scale: "major", bpm: "90.6", form: "random", progression: [0, 3, 6, 4], nextClipId: 100, bars: 30, clips: [] })
  assert.equal(forest.style, "forest")
  assert.equal(forest.key, "B")
  assert.equal(forest.scale, "major")
  assert.equal(forest.bpm, 91)
  assert.equal(forest.seed, 7)
  assert.equal(forest.form, "random")
  assert.deepEqual(forest.progression, [0, 3, 6, 4])
  assert.equal(forest.nextClipId, 100)
  assert.equal(forest.bars, 30)
  assert.equal(normalizeStudioProject({ version: 2, style: "battle" }).bpm, 132)
  assert.equal(normalizeStudioProject({ version: 2, style: "battle" }).key, "E")
  assert.equal(normalizeStudioProject({ version: 2, style: "battle" }).scale, "phrygian")
  assert.equal(normalizeStudioProject({ version: 2, style: "battle" }).form, "contrast")
  // seed: 0 валиден; отрицательный → 0; дробный → trunc.
  assert.equal(normalizeStudioProject({ version: 2, seed: 0 }).seed, 0)
  assert.equal(normalizeStudioProject({ version: 2, seed: -5 }).seed, 0)
  assert.equal(normalizeStudioProject({ version: 2, seed: 12.9 }).seed, 12)
  assert.equal(normalizeStudioProject({ version: 2, seed: 1e9 }).seed, 999999)
  // Прогрессия: нечисловые/не 4 ступени → из стиля по сиду.
  assert.deepEqual(normalizeStudioProject({ version: 2, progression: ["a", 1, 2, 3] }).progression, chooseProgression(4821, "night"))
  assert.deepEqual(normalizeStudioProject({ version: 2, progression: [0, 1, 2, 3, 4] }).progression, chooseProgression(4821, "night"))
  assert.deepEqual(normalizeStudioProject({ version: 2, progression: [9, -1, 2.9, 6] }).progression, [6, 0, 2, 6], "ступени клампятся/округляются вниз")
})

test("normalizeStudioProject: клипы — фильтр дорожек, id, bars, startBeat, character, seed, density/variation", () => {
  const tonic = 57
  const rawClip = (over) => ({
    id: "clip-1", trackId: "melody", startBeat: 0, bars: 2, character: "verse", seed: 42, density: 0.5, variation: 0.5,
    events: [{ kind: "note", beat: 0, dur: 1, midi: tonic + 12, vel: 0.7 }],
    generatedEvents: [{ kind: "note", beat: 0, dur: 1, midi: tonic + 12, vel: 0.7 }], edited: false, ...over,
  })
  const raw = {
    version: 2,
    clips: [
      rawClip({ id: "custom-A", trackId: "drums", startBeat: 10, bars: 4, character: "chorus", seed: 0 }),
      rawClip({ id: "bad-track", trackId: "nope", events: [], generatedEvents: [] }),
      "garbage",
      null,
      rawClip({ id: "", trackId: "melody", startBeat: 7.26, bars: 3, character: "nope", seed: "abc", density: "abc", variation: 2 }),
      rawClip({ id: "custom-A", trackId: "bass", startBeat: -99, bars: 0, character: "intro", seed: -5, density: -1, variation: "abc" }),
      rawClip({ id: "clip-9", trackId: "chords", startBeat: 9999, bars: 3, seed: 1e9 }),
      rawClip({ id: "clip-10", trackId: "arp", startBeat: 0, bars: 100, seed: 0 }),
    ],
  }
  const snapshot = clone(raw)
  const p = normalizeStudioProject(raw)
  assert.deepEqual(raw, snapshot, "normalize не мутирует вход")
  assertStudioProject(p, "normalize clips")
  // bad-track/garbage/null отброшены.
  assert.equal(p.clips.length, 5)
  assert.equal(p.clips.some((c) => c.trackId === "nope"), false)
  // custom-A сохранён; drums, startBeat 10 (0.5-сетка), bars 4, character chorus, seed 0.
  const a = p.clips[0]
  assert.equal(a.id, "custom-A")
  assert.equal(a.trackId, "drums")
  assert.equal(a.startBeat, 10)
  assert.equal(a.bars, 4)
  assert.equal(a.character, "chorus")
  assert.equal(a.seed, 0, "seed 0 валиден")
  // Пустой id + дробный startBeat + bars 3 → 2 (ближайшее; 3 < 6 → 4? см. реализацию: 3 → 4)
  const b = p.clips[1]
  assert.ok(/^clip-\d+$/.test(b.id), `пустой id → clip-N, получено ${b.id}`)
  assert.equal(b.trackId, "melody")
  assert.equal(b.startBeat, 7.5, "startBeat 7.26 → 7.5")
  assert.ok([2, 4].includes(b.bars))
  assert.equal(b.character, "verse", "неизвестный character → verse")
  assert.ok(Number.isInteger(b.seed) && b.seed >= 1 && b.seed <= 999999, "нечисловой seed → производный")
  assert.equal(b.density, DEFAULT_CLIP_DENSITY, "нечисловая density → 0.62")
  assert.equal(b.variation, 1, "variation 2 → 1")
  // Дубль custom-A → новый уникальный id; отрицательные значения зажаты.
  const c = p.clips[2]
  assert.notEqual(c.id, "custom-A")
  assert.notEqual(c.id, p.clips[0].id)
  assert.equal(c.trackId, "bass")
  assert.equal(c.startBeat, 0)
  assert.equal(c.bars, 1, "bars 0 → 1")
  assert.equal(c.character, "intro")
  assert.equal(c.seed, 0, "отрицательный сид → 0")
  assert.equal(c.density, 0)
  assert.equal(c.variation, DEFAULT_CLIP_VARIATION)
  // clip-9: startBeat 9999 → clamp (64 - bars)*4; seed 1e9 → 999999.
  const d = p.clips.find((x) => x.id === "clip-9")
  assert.equal(d.startBeat, (64 - d.bars) * 4)
  assert.equal(d.seed, 999999)
  assert.equal(d.bars, 4, "bars 3 → 4")
  // clip-10: bars 100 → 8.
  assert.equal(p.clips.find((x) => x.id === "clip-10").bars, 8)
  // nextClipId = max(текущий, max numeric id + 1); новые id не конфликтуют.
  assert.ok(p.nextClipId >= 9, `nextClipId ${p.nextClipId}`)
  const ids = p.clips.map((x) => x.id)
  assert.equal(new Set(ids).size, ids.length, "id уникальны")
  for (const clip of p.clips) {
    const m = /^clip-(\d+)$/.exec(clip.id)
    if (m) assert.ok(p.nextClipId > Number(m[1]), `nextClipId > ${clip.id}`)
  }
  // events/generatedEvents: отсутствующие/битые → копия events.
  const raw2 = { version: 2, clips: [rawClip({ id: "clip-1", generatedEvents: "oops" }), rawClip({ id: "clip-2", events: [], generatedEvents: [] }), rawClip({ id: "clip-4", generatedEvents: [] })] }
  const p2 = normalizeStudioProject(raw2)
  assert.deepEqual(p2.clips[0].generatedEvents, p2.clips[0].events, "битый generatedEvents → копия events")
  assert.deepEqual(p2.clips[1].events, [])
  assert.deepEqual(p2.clips[1].generatedEvents, [])
  assert.equal(p2.clips[2].events.length, 1)
  assert.deepEqual(p2.clips[2].generatedEvents, p2.clips[2].events, "пустой generatedEvents при непустых events → копия events")
  assert.equal(p2.nextClipId, 5, "nextClipId = max numeric id + 1")
  // nextClipId: max(текущий, max numeric+1).
  const p3 = normalizeStudioProject({ version: 2, nextClipId: 2, clips: [rawClip({ id: "clip-9" })] })
  assert.equal(p3.nextClipId, 10, "max numeric id 9 + 1")
  const p4 = normalizeStudioProject({ version: 2, nextClipId: 100, clips: [rawClip({ id: "clip-9" })] })
  assert.equal(p4.nextClipId, 100)
  const p5 = normalizeStudioProject({ version: 2, nextClipId: "abc", clips: [] })
  assert.equal(p5.nextClipId, 1)
})

test("normalizeStudioProject: события — фильтр по дорожке, снэп beat, клампы dur/midi/vel, сортировка", () => {
  const tonic = 57
  const melodyEvents = [
    { kind: "note", beat: 2.13, dur: 100, midi: 70.6, vel: 2, extra: "x" }, // → beat 2.25, dur ≤ len−beat, midi 71, vel 1
    { kind: "drum", beat: 0, drum: "kick", vel: 0.5 }, // не тот kind → drop
    { kind: "note", beat: 0, dur: 1, vel: 0.5 }, // нет midi → drop
    { kind: "note", beat: 999, dur: 0.2, midi: -5, vel: 0.01 }, // beat → len−0.25, midi 0, vel 0.05
    { kind: "note", beat: -4, dur: -1, midi: 60, vel: 0.6 }, // beat → 0, dur → дефолт 1 (≤ len)
    "garbage", null,
    { kind: "note", beat: 1, dur: 0.27, midi: 61, vel: 0.5 }, // длительность 0.27 сохраняется
  ]
  const raw = {
    version: 2,
    clips: [
      { id: "clip-1", trackId: "melody", startBeat: 0, bars: 2, character: "verse", seed: 1, density: 0.5, variation: 0.5, events: melodyEvents, generatedEvents: "bad" },
      { id: "clip-2", trackId: "drums", startBeat: 0, bars: 2, character: "verse", seed: 1, density: 0.5, variation: 0.5, events: [{ kind: "drum", beat: 0.1, drum: "kick", vel: 0.9 }, { kind: "drum", beat: 0.4, drum: "cowbell", vel: 0.4 }, { kind: "note", beat: 0, dur: 1, midi: 60, vel: 0.5 }, { kind: "drum", beat: 99, drum: "snare", vel: 0.7, dur: 5, midi: 60 }], generatedEvents: [] },
      { id: "clip-4", trackId: "texture", startBeat: 0, bars: 2, character: "verse", seed: 1, density: 0.5, variation: 0.5, events: [
        { kind: "fx", beat: 0, dur: 100, fx: "drone", midi: 45, vel: 0.3 },
        { kind: "fx", beat: 0, dur: 1, fx: "chime", vel: 0.4 },
        { kind: "fx", beat: 0, dur: 1, fx: "chime", midi: 300, vel: 0.4 },
        { kind: "fx", beat: 0, dur: 1, fx: "impact", midi: 5.5, vel: 0.4 },
        { kind: "fx", beat: 0, dur: 1, fx: "nope", vel: 0.4 },
        { kind: "note", beat: 0, dur: 1, midi: 60, vel: 0.4 },
        { kind: "fx", beat: 0.1, dur: -3, fx: "air", vel: 2 },
      ], generatedEvents: [] },
    ],
  }
  const snapshot = clone(raw)
  const p = normalizeStudioProject(raw)
  assert.deepEqual(raw, snapshot, "normalize не мутирует вход")
  assertStudioProject(p, "normalize events")
  const len = 8 // bars 2 → 8 долей
  // melody: 4 валидных события (2 note-мусора отброшено + 2 не-объекта).
  const mel = p.clips.find((c) => c.id === "clip-1")
  assert.equal(mel.events.length, 4)
  assert.deepEqual(mel.events.map((e) => e.beat), [0, 1, 2.25, 7.75], "сортировка и снэп/кламп beat (beat 999 → 7.75)")
  const ev0 = mel.events[0]
  assert.deepEqual(ev0, { kind: "note", beat: 0, dur: 1, midi: 60, vel: 0.6 }, "отрицательный beat → 0; dur<0 → дефолт 1")
  const ev1 = mel.events[1]
  assert.deepEqual(ev1, { kind: "note", beat: 1, dur: 0.27, midi: 61, vel: 0.5 }, "длительность 0.27 сохраняется (не квантуется)")
  const ev2 = mel.events[2]
  assert.equal(ev2.beat, 2.25)
  assert.equal(ev2.midi, 71)
  assert.equal(ev2.vel, 1)
  assert.equal(ev2.dur, len - 2.25, "dur 100 → кламп len−beat")
  assert.equal("extra" in ev2, false, "лишние поля отбрасываются")
  const ev3 = mel.events[3]
  assert.equal(ev3.beat, len - 0.25)
  assert.equal(ev3.midi, 0)
  // dur 0.2 положителен и меньше len−beat=0.25 → остаётся 0.2 (клампится только к [0.05, len−beat]).
  assert.equal(ev3.dur, 0.2)
  assert.ok(ev3.dur > 0 && ev3.beat + ev3.dur <= len + 1e-9)
  assert.equal(mel.generatedEvents.length, 4, "битый generatedEvents → копия events")
  assert.deepEqual(mel.generatedEvents, mel.events)
  assert.notEqual(mel.generatedEvents, mel.events)

  // drums: beat 0.1 → 0; cowbell → snare; note → drop; beat 99 → len−0.25, лишние dur/midi убраны.
  const dr = p.clips.find((c) => c.id === "clip-2")
  assert.equal(dr.events.length, 3)
  assert.deepEqual(dr.events.map((e) => [e.beat, e.drum, e.vel]), [[0, "kick", 0.9], [0.5, "snare", 0.4], [7.75, "snare", 0.7]])
  for (const event of dr.events) assert.deepEqual(Object.keys(event).sort(), ["beat", "drum", "kind", "vel"])

  // texture: drone с midi 45 и dur → кламп; chime без midi → tonic+24; chime midi 300 → 127;
  // impact с нецелым midi → midi убран; nope → chime (с midi tonic+24); note → drop; air dur<0 → дефолт 1, vel 2 → 1, beat 0.1 → 0.
  const tx = p.clips.find((c) => c.id === "clip-4")
  assert.equal(tx.events.length, 6, "note и nope→chime: 7 записей − note = 6")
  const fxKinds = tx.events.map((e) => e.fx)
  assert.deepEqual(fxKinds.slice().sort(), ["air", "chime", "chime", "chime", "drone", "impact"].sort())
  const drone = tx.events.find((e) => e.fx === "drone")
  assert.equal(drone.beat, 0)
  assert.equal(drone.midi, 45, "необязательный midi drone сохраняется")
  assert.equal(drone.dur, len, "dur 100 → кламп len−beat = 8")
  assert.equal(drone.vel, 0.3)
  const chimes = tx.events.filter((e) => e.fx === "chime")
  assert.equal(chimes.length, 3)
  assert.ok(chimes.some((e) => e.midi === tonic + 24), "chime без midi → tonic+24")
  assert.ok(chimes.some((e) => e.midi === 127), "chime midi 300 → 127")
  assert.ok(chimes.some((e) => e.midi === tonic + 24 && e.beat === 0 && e.vel === 0.4), "неизвестный fx → chime с дефолтным midi")
  const impact = tx.events.find((e) => e.fx === "impact")
  assert.equal(impact.midi, undefined, "нецелый midi у не-chime отбрасывается")
  const air = tx.events.find((e) => e.fx === "air")
  assert.deepEqual(air, { kind: "fx", beat: 0, dur: 1, fx: "air", vel: 1 }, "beat 0.1 → 0; dur<0 → 1; vel 2 → 1")
  for (const event of tx.events) assertValidEvent("texture", event, len, "normalized texture")

  // 1-тактовый клип: события на границе 3.75/4.0 зажимаются.
  const oneBar = normalizeStudioProject({
    version: 2,
    clips: [{ id: "clip-1", trackId: "bass", startBeat: 0, bars: 1, character: "verse", seed: 1, density: 0.5, variation: 0.5, events: [{ kind: "note", beat: 3.75, dur: 0.5, midi: 45, vel: 0.7 }, { kind: "note", beat: 4, dur: 2, midi: 45, vel: 0.7 }], generatedEvents: [] }],
  })
  assertStudioProject(oneBar, "normalize 1-bar")
  const oneBarEvents = oneBar.clips[0].events
  assert.equal(oneBarEvents.length, 2)
  assert.deepEqual(oneBarEvents.map((e) => [e.beat, e.dur]), [[3.75, 0.25], [3.75, 0.25]], "beat 4 → 3.75, dur подрезан до 0.25")
})

// ────────────────────────────────────────────────────────────────────────────
//  Микшер
// ────────────────────────────────────────────────────────────────────────────

test("studio mix: getMix/setMix/хелперы работают с studio-проектом; клипы и поля не трогаются", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  assert.deepEqual(getMix(project), defaultMix())
  const mix = getMix(project)
  mix.volumes.drums = 0
  mix.muted.push("drums")
  assert.equal(project.mix.volumes.drums, 0.82, "getMix возвращает копию")
  assert.deepEqual(project.mix.muted, [])

  let p = toggleMute(project, "drums")
  assert.deepEqual(p.mix.muted, ["drums"])
  p = toggleSolo(p, "melody")
  assert.deepEqual(p.mix.solo, ["melody"])
  p = toggleMute(p, "drums")
  assert.deepEqual(p.mix.muted, [])
  p = toggleSolo(p, "melody")
  assert.deepEqual(p.mix.solo, [])
  assert.equal(setTrackVolume(project, "bass", 0.25).mix.volumes.bass, 0.25)
  assert.equal(setTrackVolume(project, "bass", 9).mix.volumes.bass, 1)
  assert.equal(setTrackVolume(project, "bass", -9).mix.volumes.bass, 0)
  assert.equal(setTrackVolume(project, "nope", 0.2).mix.volumes.bass, project.mix.volumes.bass)
  assert.equal(setMaster(project, 0.4).mix.master, 0.4)
  assert.equal(setMaster(project, 2).mix.master, 1)
  assert.equal(setMaster(project, "abc").mix.master, project.mix.master)
  assert.deepEqual(toggleMute(project, "nope").mix, project.mix)
  const mixed = setMix(project, { trackId: "drums", volume: 0.3, muted: true, solo: true, master: 0.5 })
  assert.equal(mixed.mix.volumes.drums, 0.3)
  assert.deepEqual(mixed.mix.muted, ["drums"])
  assert.deepEqual(mixed.mix.solo, ["drums"])
  assert.equal(mixed.mix.master, 0.5)
  const batch = setMix(project, { volumes: { arp: 0.2, nope: 0.5 }, muted: ["texture", "texture", "nope"], solo: "x", master: 2 })
  assert.equal(batch.mix.volumes.arp, 0.2)
  assert.equal("nope" in batch.mix.volumes, false)
  assert.deepEqual(batch.mix.muted, ["texture"])
  assert.deepEqual(batch.mix.solo, [])
  assert.equal(batch.mix.master, 1)
  for (const result of [p, mixed, batch]) {
    assertStudioProject(result, "mix helper result")
    assert.deepEqual(result.clips, project.clips, "микшер не меняет клипы")
    assert.equal(result.bars, project.bars)
    assert.equal(result.nextClipId, project.nextClipId)
    assert.equal(result.style, project.style)
    assert.equal(result.bpm, project.bpm)
  }
  assert.deepEqual(project, snapshot, "микшер не мутирует вход")
})

test("mix сохраняется через все пересборки: add/duplicate/move/regenerate/edit/remove/setBars/style/bpm/base/clear/reset", () => {
  const project = createStudioProject()
  const custom = {
    volumes: { drums: 0.21, perc: 0.58, bass: 0.32, chords: 0.43, keys: 0.64, arp: 0.54, melody: 0.65, fx: 0.62, texture: 0.16 },
    muted: ["texture"],
    solo: ["drums", "melody"],
    master: 0.37,
  }
  const start = setMix(project, custom)
  assert.deepEqual(start.mix, custom, "setMix выставляет точный микс")
  const keep = (label, p) => assert.deepEqual(p.mix, custom, `${label}: mix сохранён`)
  let p = addGeneratedClip(start, { trackId: "melody", character: "chorus", bars: 2, seed: 5, startBeat: 20 })
  keep("addGeneratedClip", p)
  p = duplicateClip(p, "clip-10", { startBeat: 40 })
  keep("duplicateClip", p)
  p = moveClip(p, "clip-14", { startBeat: 60, trackId: "arp" })
  keep("moveClip", p)
  p = regenerateClip(p, "clip-9", { seed: 77 })
  keep("regenerateClip", p)
  p = updateEvent(p, "clip-9", 0, { drum: "kick", vel: 0.4 })
  keep("updateEvent", p)
  p = addEvent(p, "clip-16", { fx: "riser", beat: 1, dur: 1.5, vel: 0.3 })
  keep("addEvent", p)
  p = removeEvent(p, "clip-16", 0)
  keep("removeEvent", p)
  p = removeClip(p, "clip-31")
  keep("removeClip", p)
  p = setBars(p, 28)
  keep("setBars", p)
  p = setStyle(p, "battle")
  keep("setStyle", p)
  p = setBpm(p, 120)
  keep("setBpm", p)
  keep("buildBaseProject", buildBaseProject(p))
  keep("buildBaseProject custom", buildBaseProject(p, { seed: 42, form: "wave", style: "forest" }))
  keep("clearStudioClips", clearStudioClips(p))
  keep("resetStudioProject", resetStudioProject(p))
  keep("normalizeStudioProject", normalizeStudioProject(JSON.parse(JSON.stringify(p))))
  keep("base after all", buildBaseProject(p, { seed: 7, style: "battle", form: "contrast" }))
  // wipe-операции не трогают исходный start.
  assert.deepEqual(start.mix, custom, "исходный проект не мутирован")
  assert.equal(start.clips.length, 32)
})

// ────────────────────────────────────────────────────────────────────────────
//  Чистота, ошибки, комплексные сценарии
// ────────────────────────────────────────────────────────────────────────────

test("все операции model.js чистые: замороженный проект не мутируется и не бросает", () => {
  const frozen = deepFreeze(createStudioProject())
  const snapshot = JSON.stringify(frozen)
  assert.doesNotThrow(() => {
    compileStudioScore(frozen)
    for (const trackId of TRACK_IDS) generateClipPreview(frozen, { trackId, character: "chorus", bars: 2, seed: 5 })
    generateClipPreview(frozen, { trackId: "melody", character: "chorus", bars: 2 })
    addGeneratedClip(frozen, { trackId: "melody", character: "chorus", bars: 2, seed: 5, startBeat: 20 })
    duplicateClip(frozen, "clip-10")
    regenerateClip(frozen, "clip-9", { seed: 5 })
    regenerateClip(frozen, "clip-9", { rng: makeRng(3) })
    removeClip(frozen, "clip-9")
    moveClip(frozen, "clip-9", { startBeat: 30.5, trackId: "melody" })
    setBars(frozen, 24)
    setStyle(frozen, "forest")
    setBpm(frozen, 110)
    addEvent(frozen, "clip-14", {})
    updateEvent(frozen, "clip-14", 0, { vel: 0.5 })
    removeEvent(frozen, "clip-14", 0)
    restoreClipEvents(frozen, "clip-14")
    buildBaseProject(frozen, { seed: 42, style: "battle", form: "wave" })
    clearStudioClips(frozen)
    resetStudioProject(frozen)
    normalizeStudioProject(frozen)
    getMix(frozen)
    setMix(frozen, { trackId: "drums", volume: 0.2, muted: true })
    toggleMute(frozen, "drums")
    toggleSolo(frozen, "bass")
    setTrackVolume(frozen, "bass", 0.4)
    setMaster(frozen, 0.5)
  })
  assert.equal(JSON.stringify(frozen), snapshot, "замороженный проект не изменился")
  // createStudioProject регенерирует превью/клипы без обращения к Math.random — детерминизм.
  const a = addGeneratedClip(frozen, { trackId: "arp", character: "build", bars: 1 })
  const b = addGeneratedClip(frozen, { trackId: "arp", character: "build", bars: 1 })
  assert.deepEqual(a, b, "addGeneratedClip без seed детерминирован")
})

test("TypeError только на не-объект project; неизвестные id/невалидные данные → проект без изменений", () => {
  const project = createStudioProject()
  const calls = [
    [buildBaseProject, [null]], [clearStudioClips, [null]], [resetStudioProject, [null]],
    [generateClipPreview, [null, {}]], [addGeneratedClip, [null, { trackId: "bass" }]],
    [duplicateClip, [null, "clip-1"]], [regenerateClip, [null, "clip-1"]], [removeClip, [null, "clip-1"]],
    [moveClip, [null, "clip-1", {}]], [setBars, [null, 8]], [setStyle, [null, "night"]], [setBpm, [null, 100]],
    [addEvent, [null, "clip-1", {}]], [updateEvent, [null, "clip-1", 0, {}]], [removeEvent, [null, "clip-1", 0]],
    [restoreClipEvents, [null, "clip-1"]], [compileStudioScore, [null]],
  ]
  for (const [fn, args] of calls) {
    assert.throws(() => fn(...args), TypeError, `${fn.name} на null должен бросать TypeError`)
    assert.throws(() => fn(...args.map((arg, i) => (i === 0 ? "not-an-object" : arg))), TypeError, `${fn.name} на строке должен бросать TypeError`)
    assert.throws(() => fn(...args.map((arg, i) => (i === 0 ? [] : arg))), TypeError, `${fn.name} на массиве должен бросать TypeError`)
  }
  const snapshot = clone(project)
  // Неизвестные id / невалидные опции — копия проекта без изменений.
  assert.deepEqual(duplicateClip(project, "nope"), project)
  assert.deepEqual(regenerateClip(project, "nope", { seed: 1 }), project)
  assert.deepEqual(removeClip(project, "nope"), project)
  assert.deepEqual(moveClip(project, "nope", { startBeat: 4 }), project)
  assert.deepEqual(moveClip(project, "clip-9", { trackId: "nope" }), project)
  assert.deepEqual(addEvent(project, "nope", {}), project)
  assert.deepEqual(updateEvent(project, "nope", 0, {}), project)
  assert.deepEqual(removeEvent(project, "nope", 0), project)
  assert.deepEqual(restoreClipEvents(project, "nope"), project)
  assert.deepEqual(addGeneratedClip(project, { trackId: "nope", character: "verse", bars: 2 }), project)
  assert.deepEqual(addGeneratedClip(project, { trackId: "bass", character: "nope", bars: 2 }), project)
  assert.deepEqual(addGeneratedClip(project, { trackId: "bass", character: "verse", bars: 5 }), project)
  assert.deepEqual(addGeneratedClip(project, { trackId: "bass", character: "verse", bars: 2, startBeat: "abc" }), project)
  assert.equal(setStyle(project, "nope").style, project.style)
  assert.equal(setBpm(project, "abc").bpm, project.bpm)
  assert.equal(setBars(project, "abc").bars, project.bars)
  assert.deepEqual(project, snapshot, "невалидные вызовы не мутируют вход")
  // Возвращаемые «без изменений» проекты — новые объекты, а не та же ссылка.
  const unchanged = removeClip(project, "nope")
  assert.notEqual(unchanged, project)
  assert.notEqual(unchanged.clips, project.clips)
  // createStudioProject и normalizeStudioProject не бросают на мусор.
  assert.deepEqual(createStudioProject(null), createStudioProject())
  assert.equal(normalizeStudioProject(null), null)
  assert.equal(normalizeStudioProject("not json"), null)
})

test("комплексный сценарий: основа → правки → перемещение → генерация → правка событий → партитура", () => {
  // 1. Стартуем с основы; настраиваем микс.
  let project = setMix(createStudioProject(), { volumes: { drums: 0.7, bass: 0.8 }, trackId: "arp", master: 0.6 })
  const mixBefore = clone(project.mix)
  // 2. Перетаскиваем мелодию припева вверх на 2 такта (8 долей) и на дорожку arp.
  const melody = clipById(project, "clip-14")
  project = moveClip(project, "clip-14", { startBeat: melody.startBeat + 8, trackId: "arp" })
  let clip = clipById(project, "clip-14")
  assert.equal(clip.startBeat, 32)
  assert.equal(clip.trackId, "arp")
  assert.equal(clip.edited, false)
  assert.equal(clip.events.length, melody.events.length)
  // 3. Добавляем сгенерированный клип в playhead (позиция 10) на melody.
  project = addGeneratedClip(project, { trackId: "melody", character: "build", bars: 2, seed: 1234, startBeat: 10 })
  const addedId = `clip-${project.nextClipId - 1}`
  clip = clipById(project, addedId)
  assert.equal(clip.trackId, "melody")
  assert.equal(clip.startBeat, 10)
  assert.ok(clip.events.length > 0)
  // 4. Правим события: меняем первую ноту, добавляем свою, удаляем последнюю.
  project = updateEvent(project, addedId, 0, { midi: 81, dur: 0.5, vel: 0.9 })
  project = removeEvent(project, addedId, clipById(project, addedId).events.length - 1)
  project = addEvent(project, addedId, { beat: 7.75, dur: 0.25, midi: 69, vel: 0.8 })
  clip = clipById(project, addedId)
  assert.equal(clip.edited, true)
  assert.ok(clip.events.some((e) => e.midi === 81 && e.dur === 0.5 && e.vel === 0.9))
  assert.ok(clip.events.some((e) => e.midi === 69 && e.beat === 7.75))
  // 5. Дублируем и сдвигаем дубль; регенерируем основной.
  project = duplicateClip(project, "clip-9", { startBeat: 44 })
  const dupId = `clip-${project.nextClipId - 1}`
  project = moveClip(project, dupId, { startBeat: 46.26 })
  assert.equal(clipById(project, dupId).startBeat, 46.5)
  project = regenerateClip(project, "clip-9", { seed: 4321 })
  assert.equal(clipById(project, "clip-9").seed, 4321)
  assert.equal(clipById(project, "clip-9").edited, false)
  // 6. Меняем тембр и темп; собираем партитуру; проверяем микс и консистентность.
  project = setStyle(project, "battle")
  project = setBpm(project, 124)
  project = setBars(project, 28)
  const score = compileStudioScore(project)
  assert.equal(score.style, "battle")
  assert.equal(score.bpm, 124)
  assert.equal(score.totalBeats, 112)
  assert.ok(score.events.length > 0)
  assert.ok(score.events.every((e) => e.beat < 112))
  assert.deepEqual(project.mix, mixBefore, "микс пережил весь сценарий")
  assertStudioProject(project, "scenario final")
  // 7. Сохранение/восстановление: normalize(JSON) даёт тот же проект и ту же партитуру.
  const restored = normalizeStudioProject(JSON.stringify(project))
  assert.deepEqual(restored, project)
  assert.deepEqual(compileStudioScore(restored).events, score.events)
  // 8. Сброс студии: выбранный тембр (battle) и микс сохраняются; форма classic, сид 4821, клипы заново.
  const reset = resetStudioProject(project)
  assert.deepEqual(reset.mix, mixBefore)
  assert.equal(reset.style, "battle", "выбранный тембр сохраняется при сбросе")
  assert.equal(reset.form, "classic")
  assert.equal(reset.key, "E")
  assert.equal(reset.scale, "phrygian")
  assert.equal(reset.bpm, 132)
  assert.equal(reset.seed, 4821)
  const expectedReset = buildBaseProject(
    { ...createStudioProject({ style: "battle" }), mix: mixBefore },
    { seed: 4821, style: "battle", form: "classic" }
  )
  assert.deepEqual(reset, expectedReset, "reset = composeBase(4821, style battle, form classic, mix)")
  assert.equal(reset.clips.length, expectedReset.clips.length)
  assert.equal(reset.bars, expectedReset.bars)
  assert.ok(reset.bars >= 20)
  assertStudioProject(reset, "scenario reset")
})

test("граничные значения: 64 такта, startBeat у предела, пустой клип, пустой проект", () => {
  const project = createStudioProject()
  // Клип в самом конце 64-тактового таймлайна.
  let p = setBars(project, 64)
  p = addGeneratedClip(p, { trackId: "drums", character: "outro", bars: 2, seed: 7, startBeat: 248 })
  const endClip = p.clips[p.clips.length - 1]
  assert.equal(endClip.startBeat, 248)
  assert.equal(endClip.startBeat + endClip.bars * 4, 256)
  assert.equal(p.bars, 64)
  assertStudioProject(p, "end clip")
  assert.equal(compileStudioScore(p).events.filter((e) => e.clipId === endClip.id).length, endClip.events.length)
  assert.equal(compileStudioScore(p).totalBeats, 256)
  // startBeat за пределом → clamp к 248 (для bars 2).
  const tooFar = addGeneratedClip(project, { trackId: "drums", character: "outro", bars: 2, seed: 7, startBeat: 500 })
  assert.equal(tooFar.clips[32].startBeat, 248)
  // Клип на 8 тактов в конце: maxStart = (64-8)*4 = 224.
  const big = addGeneratedClip(project, { trackId: "drums", character: "outro", bars: 8, seed: 7, startBeat: 1000 })
  assert.equal(big.clips[32].startBeat, 224)
  assert.equal(big.bars, 64)
  // Пустой клип (все события удалены) валиден; его можно перемещать/дублировать/регенерировать.
  let emptyClip = clearStudioClips(project) // 0 клипов
  assertStudioProject(emptyClip, "empty clipped project")
  emptyClip = addGeneratedClip(emptyClip, { trackId: "bass", character: "intro", bars: 2, seed: 5, startBeat: 0 })
  const onlyId = emptyClip.clips[0].id
  let i = 0
  while (clipById(emptyClip, onlyId).events.length > 0) {
    emptyClip = removeEvent(emptyClip, onlyId, 0)
    i += 1
    assert.ok(i < 1000)
  }
  assert.deepEqual(clipById(emptyClip, onlyId).events, [])
  assert.equal(clipById(emptyClip, onlyId).edited, true)
  assertStudioProject(emptyClip, "empty-events clip")
  assert.deepEqual(compileStudioScore(emptyClip).events, [])
  const movedEmpty = moveClip(emptyClip, onlyId, { startBeat: 12, trackId: "melody" })
  assert.deepEqual(clipById(movedEmpty, onlyId).events, [])
  assert.equal(clipById(movedEmpty, onlyId).trackId, "melody")
  assert.equal(clipById(movedEmpty, onlyId).edited, false)
  assertStudioProject(movedEmpty, "moved empty clip")
  // Пустой проект (0 клипов, дефолтные настройки) — валиден и после clear, и после normalize.
  assertStudioProject(normalizeStudioProject({ version: 2 }), "empty project")
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.4: восемь тембров в «Песочнице»
// ────────────────────────────────────────────────────────────────────────────

test("v2.4/v2.6: все 15 тембров в студии — createStudioProject/buildBaseProject/setStyle/normalize/preview/add/move", () => {
  const allStyles = Object.keys(STYLES)
  assert.deepEqual(allStyles, [
    "night", "forest", "battle", "cosmos", "noir", "cavern", "festival", "tundra",
    "ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra",
  ])
  const newStyles = ["cosmos", "noir", "cavern", "festival", "tundra"]
  for (const style of allStyles) {
    const meta = STYLES[style]
    const project = createStudioProject({ style })
    assertStudioProject(project, `style ${style}`)
    assert.equal(project.style, style)
    assert.equal(project.key, meta.key)
    assert.equal(project.scale, meta.scale)
    assert.equal(project.bpm, meta.bpm)
    assert.equal(project.form, meta.form)
    assert.equal(project.seed, 4821)
    assert.ok(meta.progressionOptions.some((o) => o.join() === project.progression.join()), `${style}: прогрессия из options`)
    assert.ok(project.clips.length > 0, `${style}: пустая основа`)
    assert.ok(project.clips.every((clip) => clip.events.length > 0), `${style}: пустой клип в основе`)
    const score = compileStudioScore(project)
    assert.equal(score.style, style)
    assert.equal(score.key, meta.key)
    assert.equal(score.scale, meta.scale)
    assert.equal(score.bpm, meta.bpm)
    assert.equal(score.form, meta.form)
    assert.ok(score.events.length > 0, `${style}: пустая партитура`)
    assert.deepEqual([...new Set(score.events.map((e) => e.track))].sort(), TRACK_IDS.filter((t) => isTrackInStyle(t, style)).sort(), `${style}: звучат все дорожки стилевой палитры`)
    // Детерминизм.
    assert.deepEqual(createStudioProject({ style }), project, `${style}: детерминизм createStudioProject`)
    // buildBaseProject с любым тембром.
    const built = buildBaseProject(createStudioProject(), { seed: 42, style, form: meta.form })
    assertStudioProject(built, `build ${style}`)
    assert.equal(built.style, style)
    assert.equal(built.key, meta.key)
    assert.equal(built.scale, meta.scale)
    assert.equal(built.bpm, meta.bpm)
    assert.equal(built.form, meta.form)
    assert.ok(compileStudioScore(built).events.length > 0, `${style}: пустая партитура buildBaseProject`)
    // setStyle: только style, без пересчёта key/scale/bpm/progression/клипов/событий.
    const night = createStudioProject()
    const styled = setStyle(night, style)
    assertStudioProject(styled, `setStyle ${style}`)
    assert.equal(styled.style, style)
    for (const field of ["key", "scale", "bpm", "progression", "seed", "form", "bars", "clips", "nextClipId", "mix"]) {
      assert.deepEqual(styled[field], night[field], `setStyle(${style}) не меняет ${field}`)
    }
    assert.equal(compileStudioScore(styled).style, style)
    assert.deepEqual(compileStudioScore(styled).events, compileStudioScore(night).events, "setStyle не пересчитывает события")
    // normalize round-trip (объект и JSON-строка).
    assert.deepEqual(normalizeStudioProject(clone(project)), project, `${style}: normalize round-trip`)
    assert.deepEqual(normalizeStudioProject(JSON.stringify(styled)), styled, `${style}: normalize JSON`)
  }

  // Превью для новых тембров: непустые, валидные (включая 1-тактовые), зависят от тембра.
  const nightProject = createStudioProject()
  for (const style of newStyles) {
    const project = setStyle(nightProject, style)
    for (const trackId of TRACK_IDS) {
      for (const bars of [1, 2, 4]) {
        const pv = generateClipPreview(project, { trackId, character: "chorus", bars, seed: 21, density: 0.62, variation: 0.45 })
        assert.equal(typeof pv.info.algorithm, "string")
        assert.ok(pv.events.length > 0, `${style}/${trackId}/bars ${bars}: пустое превью`)
        assertEventsArray(trackId, pv.events, bars * 4, `${style}/${trackId}/bars ${bars}`)
      }
    }
    const dr = generateClipPreview(project, { trackId: "drums", character: "chorus", bars: 2, seed: 7 })
    const nightDr = generateClipPreview(nightProject, { trackId: "drums", character: "chorus", bars: 2, seed: 7 })
    assert.notDeepEqual(dr.events, nightDr.events, `${style}: превью не должно падать в night`)
    // addGeneratedClip/regenerateClip/moveClip в новом тембре.
    const added = addGeneratedClip(project, { trackId: "melody", character: "chorus", bars: 2, seed: 33, startBeat: 8 })
    assertStudioProject(added, `add ${style}`)
    const addedClip = added.clips[added.clips.length - 1]
    assert.equal(addedClip.id, "clip-33")
    assert.ok(addedClip.events.length > 0)
    const regen = regenerateClip(added, addedClip.id, { seed: 44 })
    assertStudioProject(regen, `regen ${style}`)
    assert.ok(clipById(regen, addedClip.id).events.length > 0)
    const moved = moveClip(regen, addedClip.id, { trackId: "texture" })
    assertStudioProject(moved, `move ${style}`)
    assert.equal(clipById(moved, addedClip.id).trackId, "texture")
    assert.ok(clipById(moved, addedClip.id).events.length > 0)
    assert.equal(clipById(moved, addedClip.id).edited, false)
  }
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.5: длина основы, «Добавить секцию» (6 клипов), очистка полотна клипа
// ────────────────────────────────────────────────────────────────────────────

/** Секции, восстановленные по клипам: одинаковый startBeat = одна секция. */
function sectionGroups(project) {
  const groups = []
  for (const clip of project.clips) {
    let group = groups.find((g) => g.startBeat === clip.startBeat)
    if (!group) {
      group = { startBeat: clip.startBeat, bars: clip.bars, character: clip.character, tracks: [] }
      groups.push(group)
    }
    assert.equal(clip.bars, group.bars, `клип ${clip.id}: bars не совпадает с секцией @${clip.startBeat}`)
    assert.equal(clip.character, group.character, `клип ${clip.id}: character не совпадает с секцией @${clip.startBeat}`)
    group.tracks.push(clip.trackId)
  }
  groups.sort((a, b) => a.startBeat - b.startBeat)
  for (const group of groups) {
    assert.equal(new Set(group.tracks).size, group.tracks.length, `секция @${group.startBeat}: дубли дорожек`)
    assert.deepEqual(group.tracks, TRACK_IDS.filter((t) => group.tracks.includes(t)), `секция @${group.startBeat}: порядок дорожек TRACK_IDS`)
  }
  return groups
}

function assertEnergyLayers(group, tag) {
  // v2.9: в группах появились perc/keys/fx. Убираем fx (переходы — всегда minEnergy 0),
  // perc допускаем в verse/build/chorus/bridge (палитра/энергия), keys — в build/chorus;
  // в intro/outro — только прежние слои (perc/keys туда не попадают).
  const all = group.tracks.slice().sort()
  const core = all.filter((t) => t !== "fx")
  const without = (arr, t) => arr.filter((x) => x !== t)
  let c = core
  let allowedPerc = false
  let allowedKeys = false
  let allowed
  if (group.character === "intro") {
    allowed = [["bass", "chords"], ["chords"], ["bass", "chords", "drums", "texture"]]
  } else if (group.character === "outro") {
    allowed = [["bass", "chords"], ["chords"], ["arp", "bass", "chords", "drums", "texture"], ["arp", "bass", "chords", "drums", "melody", "texture"]]
  } else if (group.character === "verse") {
    allowedPerc = true
    c = without(core, "perc")
    allowed = [["bass", "chords", "drums", "texture"]]
  } else if (group.character === "build") {
    allowedPerc = true
    allowedKeys = true
    c = without(without(core, "perc"), "keys")
    allowed = [["arp", "bass", "chords", "drums", "texture"]]
  } else if (group.character === "chorus") {
    allowedPerc = true
    allowedKeys = true
    c = without(without(core, "perc"), "keys")
    allowed = [["arp", "bass", "chords", "drums", "melody", "texture"]]
  } else if (group.character === "bridge") {
    allowedPerc = true
    c = without(core, "perc")
    allowed = [["bass", "chords", "drums"], ["bass", "chords", "drums", "texture"]]
  } else {
    assert.fail(`${tag}: неизвестный character ${group.character}`)
  }
  if (!allowedPerc) assert.ok(!core.includes("perc"), `${tag}: perc недопустима в ${group.character} (${all.join(",")})`)
  if (!allowedKeys) assert.ok(!core.includes("keys"), `${tag}: keys недопустимы в ${group.character} (${all.join(",")})`)
  assert.ok(allowed.some((a) => a.join(",") === c.join(",")), `${tag}: ${group.character} tracks ${all.join(",")}`)
}

/** Инварианты вариативной основы v2.8 (по восстановленным из клипов секциям). */
function assertBaseInvariants(project, { target, form, tag = "" }) {
  assertStudioProject(project, tag)
  assert.equal(project.bars, target, `${tag}: project.bars = target`)
  assert.equal(Math.max(...project.clips.map((c) => c.startBeat + c.bars * 4)), target * 4, `${tag}: покрытие 0..target*4`)
  assert.equal(project.nextClipId, project.clips.length + 1, `${tag}: nextClipId`)
  assert.deepEqual(project.clips.map((c) => c.id), Array.from({ length: project.clips.length }, (_, i) => `clip-${i + 1}`), `${tag}: id`)
  const groups = sectionGroups(project)
  assert.ok(groups.length >= 2 && groups.length <= 12, `${tag}: секций ${groups.length}`)
  assert.equal(groups[0].startBeat, 0, `${tag}: первый клип с нуля`)
  let cursor = 0
  for (const group of groups) {
    assert.equal(group.startBeat, cursor, `${tag}: секции идут подряд`)
    cursor += group.bars * 4
    assertEnergyLayers(group, `${tag}/${group.character}@${group.startBeat}`)
  }
  assert.equal(cursor, target * 4, `${tag}: сумма bars секций = target`)
  const chars = groups.map((g) => g.character)
  assert.ok(chars.includes("chorus"), `${tag}: нет припева`)
  assert.ok(["outro", "chorus"].includes(chars[chars.length - 1]), `${tag}: финал — ${chars[chars.length - 1]}`)
  assert.notEqual(chars[chars.length - 1], "build")
  // Длины секций по правилам (петля — короткие мотивы).
  for (const group of groups) {
    if (group.character === "intro" || group.character === "outro") assert.ok([2, 4].includes(group.bars), `${tag}: ${group.character} bars ${group.bars}`)
    else if (form === "loop") assert.ok((target > 48 ? [2, 4, 8] : [2, 4]).includes(group.bars), `${tag}: loop ${group.character} bars ${group.bars}`)
    else if (form === "random") assert.ok([2, 4, 8].includes(group.bars), `${tag}: random ${group.character} bars ${group.bars}`)
    else if (group.character === "build") assert.ok([2, 4].includes(group.bars), `${tag}: build bars ${group.bars}`)
    else assert.ok([4, 8].includes(group.bars), `${tag}: ${group.character} bars ${group.bars}`)
  }
  assert.ok(chars.filter((c) => c === "bridge").length <= 2, `${tag}: >2 bridge`)
  chars.forEach((c, i) => {
    if (c === "build") assert.equal(chars[i + 1], "chorus", `${tag}: build → ${chars[i + 1]}`)
    if (c === "bridge") {
      assert.ok(i > 0 && i < chars.length - 1, `${tag}: bridge на краю: ${chars.join(" → ")}`)
      assert.notEqual(chars[i - 1], "bridge", `${tag}: bridge подряд`)
      assert.notEqual(chars[i + 1], "bridge", `${tag}: bridge подряд`)
      assert.ok(["verse", "build", "chorus"].includes(chars[i + 1]), `${tag}: после bridge — ${chars[i + 1]}`)
    }
  })
  if (target >= 12) {
    const last = groups[groups.length - 1]
    const lastKey = last.tracks.filter((t) => t !== "fx").slice().sort().join(",")
    if (last.character === "outro" && (lastKey === "bass,chords" || lastKey === "chords")) {
      assert.equal(groups[groups.length - 2].character, "chorus", `${tag}: тихий финал должен идти после припева`)
    }
  }
  return groups
}

test("v2.5 buildBaseProject({bars}): 8/12/16/20/24/28/32/40/48 — ровно target, секции/клипы согласованы", () => {
  let project = createStudioProject({ seed: 4242, style: "night", form: "classic" })
  project = setMix(project, { trackId: "drums", volume: 0.31, muted: true, master: 0.44 })
  project = toggleSolo(project, "melody")
  project = updateEvent(project, "clip-9", 0, { vel: 0.5 })
  project = addGeneratedClip(project, { trackId: "melody", character: "chorus", bars: 2, seed: 5, startBeat: 40 })
  const snapshot = clone(project)
  for (const target of [8, 12, 16, 20, 24, 28, 32, 40, 48]) {
    const built = buildBaseProject(project, { bars: target })
    const tag = `bars ${target}`
    assert.deepEqual(project, snapshot, `${tag}: вход не мутирован`)
    assertStudioProject(built, tag)
    assert.equal(built.bars, target, `${tag}: project.bars === target`)
    assert.equal(built.seed, project.seed, `${tag}: seed сохраняется`)
    assert.equal(built.style, "night")
    assert.equal(built.form, "classic")
    assert.equal(built.key, "A"); assert.equal(built.scale, "minor"); assert.equal(built.bpm, 100)
    assert.deepEqual(built.progression, chooseProgression(project.seed, "night"), `${tag}: прогрессия из стиля по сиду`)
    assert.deepEqual(built.mix, project.mix, `${tag}: mix сохраняется`)
    assert.equal(built.clips.some((c) => c.edited), false, `${tag}: клипы свежие`)

    const groups = assertBaseInvariants(built, { target, form: "classic", tag })
    let cursor = 0
    for (const group of groups) {
      assert.equal(group.startBeat, cursor, `${tag}: startBeat секции от предыдущих`)
      cursor += group.bars * 4
    }
    assert.equal(cursor, target * 4, `${tag}: сумма тактов секций = target`)
    assert.equal(target * 4, groups.reduce((sum, g) => sum + g.bars * 4, 0))
    const maxEnd = Math.max(...built.clips.map((c) => c.startBeat + c.bars * 4))
    assert.equal(maxEnd, target * 4, `${tag}: клипы покрывают весь таймлайн`)
    assert.equal(built.nextClipId, built.clips.length + 1)
    assert.deepEqual(built.clips.map((c) => c.id), Array.from({ length: built.clips.length }, (_, i) => `clip-${i + 1}`))
    // клипы идут по секциям, внутри секции — в порядке TRACK_IDS
    const startOrder = built.clips.map((c) => c.startBeat)
    assert.deepEqual(startOrder, startOrder.slice().sort((a, b) => a - b), `${tag}: клипы упорядочены по времени`)
    for (const group of groups) {
      assert.deepEqual(built.clips.filter((c) => c.startBeat === group.startBeat).map((c) => c.trackId), TRACK_IDS.filter((t) => group.tracks.includes(t)))
    }
    const score = compileStudioScore(built)
    assert.equal(score.totalBeats, target * 4)
    assert.ok(score.events.length > 0, `${tag}: пустая партитура`)
    assert.deepEqual(buildBaseProject(project, { bars: target }), built, `${tag}: детерминизм`)
  }
  assert.deepEqual(project, snapshot, "после всех сборок вход не мутирован")
})

test("v2.5 buildBaseProject({bars}): все 8 тембров × 4 формы × длины; opts seed/style/form/mix", () => {
  const base = createStudioProject() // night/classic с дефолтным миксом
  for (const style of Object.keys(STYLES)) {
    for (const form of Object.keys(FORMS)) {
      for (const bars of [8, 24, 48]) {
        const tag = `${style}/${form}/${bars}`
        const opts = { bars, seed: 777, style, form }
        const built = buildBaseProject(base, opts)
        assertStudioProject(built, tag)
        assert.equal(built.bars, bars, `${tag}: bars`)
        assert.equal(built.style, style, `${tag}: style`)
        assert.equal(built.form, form, `${tag}: form`)
        assert.equal(built.seed, 777, `${tag}: seed`)
        assert.equal(built.key, STYLES[style].key, `${tag}: key стиля`)
        assert.equal(built.scale, STYLES[style].scale, `${tag}: scale стиля`)
        assert.equal(built.bpm, STYLES[style].bpm, `${tag}: bpm стиля`)
        assert.ok(STYLES[style].progressionOptions.some((o) => o.join() === built.progression.join()), `${tag}: прогрессия из options стиля`)
        assert.deepEqual(built.mix, base.mix, `${tag}: mix сохраняется`)
        const groups = sectionGroups(built)
        assert.equal(groups[0].startBeat, 0)
        assert.ok(groups.some((g) => g.character === "chorus"), `${tag}: есть припев`)
        assert.ok(["outro", "chorus"].includes(groups[groups.length - 1].character), `${tag}: финал — chorus/outro`)
        assert.ok(groups.length >= 2 && groups.length <= 12, `${tag}: число секций`)
        let cursor = 0
        for (const group of groups) {
          assert.equal(group.startBeat, cursor, `${tag}: startBeat секции`)
          assertEnergyLayers(group, `${tag}/${group.character}`)
          cursor += group.bars * 4
        }
        assert.equal(cursor, bars * 4, `${tag}: секции идут подряд до конца`)
        assert.equal(cursor, bars * 4, `${tag}: сумма тактов = bars`)
        assert.equal(built.bars, bars, `${tag}: project.bars = target`)
        assert.equal(Math.max(...built.clips.map((c) => c.startBeat + c.bars * 4)), bars * 4, `${tag}: покрытие`)
        assert.equal(built.nextClipId, built.clips.length + 1)
        assert.ok(compileStudioScore(built).events.length > 0)
        assert.deepEqual(buildBaseProject(base, opts), built, `${tag}: детерминизм`)
      }
    }
  }
})

test("v2.5 buildBaseProject({bars}): крайние/мусор; без bars — прежнее поведение", () => {
  const base = createStudioProject()
  const old = buildBaseProject(base)
  assert.deepEqual(old, base, "без bars — как раньше: для дефолта = createStudioProject()")
  assert.deepEqual(buildBaseProject(base, {}), old)
  assert.deepEqual(buildBaseProject(base, { bars: undefined }), old)
  assert.deepEqual(buildBaseProject(base, { bars: null }), old)
  // Некорректная длина → как без bars (прежняя v1-структура, bars = 20 для night/classic).
  for (const bad of [3, 65, 20.5, "abc", true, {}, [], NaN, Infinity, -4, -8, 1, 7, 100.5]) {
    const res = buildBaseProject(base, { bars: bad })
    assert.deepEqual(res, old, `bars ${String(bad)} → как без bars`)
    assert.equal(res.bars, 20)
  }
  // Валидные: clamp 4..64; целое, кратное 4; числовая строка принимается.
  const valid = [
    [0, 4], [4, 4], ["4", 4], [8, 8], [36, 36], [44, 44], [52, 52], [60, 60], [64, 64], [68, 64], [100, 64],
  ]
  for (const [input, expected] of valid) {
    const p = buildBaseProject(base, { bars: input })
    assertStudioProject(p, `bars ${input}`)
    assert.equal(p.bars, expected, `bars ${input} → ${expected}`)
    const groups = sectionGroups(p)
    assert.equal(groups.reduce((sum, g) => sum + g.bars, 0), expected, `bars ${input}: сумма секций`)
    assert.equal(groups[0].startBeat, 0)
    assert.equal(Math.max(...p.clips.map((c) => c.startBeat + c.bars * 4)), expected * 4, `bars ${input}: покрытие`)
    if (expected >= 8) {
      assertBaseInvariants(p, { target: expected, form: base.form, tag: `bars ${input}` })
    } else {
      assert.equal(expected, 4)
      assert.equal(groups.length, 1)
      assert.equal(groups[0].character, "chorus")
      assert.equal(p.clips.length, 8)
    }
    assert.deepEqual(buildBaseProject(base, { bars: input }), p, `bars ${input}: детерминизм`)
  }
  // 4 такта — минимальная основа: один припев (в петле — verse+chorus).
  const four = buildBaseProject(base, { bars: 4 })
  assert.equal(four.bars, 4)
  assert.deepEqual(sectionGroups(four).map((g) => g.character), ["chorus"])
  assert.equal(four.clips.length, 8)
  // Кастомные 36/44/52/56/60/64 — арка продолжается, сумма = target.
  for (const target of [36, 44, 52, 56, 60, 64]) {
    const p = buildBaseProject(base, { bars: target })
    assert.equal(p.bars, target)
    assertBaseInvariants(p, { target, form: base.form, tag: `bars ${target}` })
  }
  // Без bars — прежние значения для разных тембров/форм (deepEqual с createStudioProject).
  for (const style of ["forest", "cosmos", "festival"]) {
    assert.deepEqual(buildBaseProject(createStudioProject({ style })), createStudioProject({ style }), `${style}: без bars — как раньше`)
  }
  // Вход не мутируется; результат — новый объект.
  const snap = clone(base)
  const built = buildBaseProject(base, { bars: 48 })
  assert.deepEqual(base, snap, "buildBaseProject({bars}) не мутирует вход")
  assert.notEqual(built, base)
  assert.throws(() => buildBaseProject(null, { bars: 8 }), TypeError)
})

test("v2.5 addGeneratedSection: 6 клипов (все дорожки), общие параметры, id/nextClipId, авто-продление, детерминизм", () => {
  let project = createStudioProject()
  project = setMix(project, { trackId: "drums", volume: 0.3, muted: true, master: 0.41 })
  project = updateEvent(project, "clip-9", 0, { vel: 0.5 })
  const snapshot = clone(project)
  const beforeClips = clone(project.clips)
  const beforeBars = project.bars

  const added = addGeneratedSection(project, { character: "chorus", bars: 4, seed: 777, density: 0.7, variation: 0.3, startBeat: 20.26 })
  assert.deepEqual(project, snapshot, "addGeneratedSection не мутирует вход")
  assertStudioProject(added, "addGeneratedSection")
  assert.equal(added.clips.length, beforeClips.length + 9, "+6 клипов")
  assert.deepEqual(added.clips.slice(0, beforeClips.length), beforeClips, "старые клипы не тронуты")
  const six = added.clips.slice(-9)
  assert.deepEqual(six.map((c) => c.trackId), TRACK_IDS, "по одному клипу на каждую из 9 дорожек (порядок TRACK_IDS)")
  assert.deepEqual(six.map((c) => c.id), ["clip-33", "clip-34", "clip-35", "clip-36", "clip-37", "clip-38", "clip-39", "clip-40", "clip-41"])
  assert.equal(added.nextClipId, 42, "nextClipId += 9")
  for (const clip of six) {
    assert.equal(clip.startBeat, 20.5, "startBeat: снэп 0.5")
    assert.equal(clip.bars, 4, "одинаковые bars")
    assert.equal(clip.character, "chorus", "одинаковый character")
    assert.equal(clip.seed, 777, "один seed на все 9")
    assert.equal(clip.density, 0.7)
    assert.equal(clip.variation, 0.3)
    assert.equal(clip.edited, false)
    assert.ok(clip.events.length > 0, `${clip.trackId}: пустые события`)
    assert.deepEqual(clip.generatedEvents, clip.events)
    assert.notEqual(clip.generatedEvents, clip.events)
    assertEventsArray(clip.trackId, clip.events, 16, `addSection ${clip.trackId}`)
  }
  assert.deepEqual(six.map((c) => c.startBeat), [20.5, 20.5, 20.5, 20.5, 20.5, 20.5, 20.5, 20.5, 20.5], "одинаковый startBeat")
  assert.equal(new Set(six.map((c) => JSON.stringify(c.events))).size, 9, "события дорожек не идентичны")
  // Все midi — в ладу проекта (общий key/scale для всех дорожек).
  const scalePcs = new Set(SCALES[added.scale].steps.map((s) => (48 + KEYS[added.key].semitone + s) % 12))
  for (const clip of six) {
    for (const event of clip.events) if (event.midi !== undefined) assert.ok(scalePcs.has(((event.midi % 12) + 12) % 12), `${clip.trackId}: midi ${event.midi} вне лада`)
  }
  assert.deepEqual(added.mix, project.mix, "mix сохраняется")
  assert.equal(added.seed, project.seed, "seed проекта не меняется")
  assert.equal(added.style, project.style)
  // 20.5 + 4*4 = 36.5 долей → 10 тактов; таймлайн 20 тактов сохраняется.
  assert.equal(added.bars, beforeBars)
  assert.equal(added.bars, 20)
  // Детерминизм при том же seed/опциях.
  assert.deepEqual(addGeneratedSection(project, { character: "chorus", bars: 4, seed: 777, density: 0.7, variation: 0.3, startBeat: 20.26 }), added)

  // Дефолты: character=verse, bars=4, startBeat=0, density .62/variation .45, производный seed 1..999999.
  const def = addGeneratedSection(createStudioProject())
  assert.equal(def.clips.length, 41)
  const defSix = def.clips.slice(-9)
  assert.deepEqual(defSix.map((c) => c.trackId), TRACK_IDS)
  assert.deepEqual(defSix.map((c) => c.id), ["clip-33", "clip-34", "clip-35", "clip-36", "clip-37", "clip-38", "clip-39", "clip-40", "clip-41"])
  for (const clip of defSix) {
    assert.equal(clip.character, "verse")
    assert.equal(clip.bars, 4)
    assert.equal(clip.startBeat, 0)
    assert.equal(clip.density, DEFAULT_CLIP_DENSITY)
    assert.equal(clip.variation, DEFAULT_CLIP_VARIATION)
    assert.ok(clip.events.length > 0, `${clip.trackId}: пустые события по умолчанию`)
  }
  assert.equal(new Set(defSix.map((c) => c.seed)).size, 1, "один seed на все 9")
  assert.ok(Number.isInteger(defSix[0].seed) && defSix[0].seed >= 1 && defSix[0].seed <= 999999)
  assert.deepEqual(addGeneratedSection(createStudioProject()), def, "без seed — детерминировано от состояния проекта")
  // Повторный вызов +6; без seed — новый производный seed/события.
  const again = addGeneratedSection(def)
  assert.equal(again.clips.length, 50)
  assert.deepEqual(again.clips.slice(-9).map((c) => c.id), ["clip-42", "clip-43", "clip-44", "clip-45", "clip-46", "clip-47", "clip-48", "clip-49", "clip-50"])
  assert.equal(again.nextClipId, 51)
  assert.notEqual(again.clips[again.clips.length - 1].seed, def.clips[def.clips.length - 1].seed, "новый вызов без seed — новый производный сид")
  assert.notDeepEqual(again.clips[again.clips.length - 1].events, def.clips[def.clips.length - 1].events)

  // Пересечения разрешены: второй пакет на ту же позицию и пакет поверх существующих клипов.
  const twice = addGeneratedSection(added, { character: "chorus", bars: 4, seed: 777, density: 0.7, variation: 0.3, startBeat: 20.26 })
  assert.equal(twice.clips.length, added.clips.length + 9)
  assert.equal(twice.nextClipId, added.nextClipId + 9)
  assert.equal(twice.clips.filter((c) => c.startBeat === 20.5).length, 18, "оба пакета на одной позиции (пересечение разрешено)")
  assert.equal(twice.clips.filter((c) => c.startBeat === 20.5 && c.character === "chorus").length, 18)
  const overlap = addGeneratedSection(project, { character: "verse", bars: 4, seed: 5, startBeat: 8 })
  assert.equal(overlap.clips.filter((c) => c.startBeat === 8).length, 14, "9 новых поверх 5 существующих клипов @8")
  assert.equal(overlap.clips.length, 41)
  assert.equal(compileStudioScore(overlap).totalBeats, overlap.bars * 4)
  assert.ok(compileStudioScore(overlap).events.length > compileStudioScore(project).events.length, "события наложенных клипов попадают в партитуру")

  // Авто-продление у конца таймлайна: 78 + 2*4 = 86 долей → 22 такта.
  const late = addGeneratedSection(project, { character: "verse", bars: 2, seed: 5, startBeat: 78 })
  assert.equal(late.clips.length, 41)
  assert.equal(late.clips[late.clips.length - 9].startBeat, 78)
  assert.equal(late.bars, Math.ceil((78 + 8) / 4))
  assert.equal(late.bars, 22)
  assertStudioProject(late, "add section late")
  // clamp старта к (64 - bars)*4; огромный → 64 такта.
  const tooLate = addGeneratedSection(project, { character: "verse", bars: 4, seed: 5, startBeat: 9999 })
  assert.equal(tooLate.clips[tooLate.clips.length - 9].startBeat, (64 - 4) * 4)
  assert.equal(tooLate.bars, 64)
  assertStudioProject(tooLate, "add section too late")
  // Снэп 0.5 / отрицательный → 0.
  assert.equal(addGeneratedSection(project, { character: "verse", bars: 2, seed: 1, startBeat: 7.26 }).clips.at(-9).startBeat, 7.5)
  assert.equal(addGeneratedSection(project, { character: "verse", bars: 2, seed: 1, startBeat: 7.24 }).clips.at(-9).startBeat, 7)
  assert.equal(addGeneratedSection(project, { character: "verse", bars: 2, seed: 1, startBeat: -9 }).clips.at(-9).startBeat, 0)
  assert.equal(addGeneratedSection(project, { character: "verse", bars: 1, seed: 1, startBeat: 3.3 }).clips.at(-9).startBeat, 3.5)
})

test("v2.5 addGeneratedSection: invalid → no-op; новые стили × character × bars — 6 непустых разных клипов", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  const invalidOptions = [
    { character: "nope" }, { character: null }, { character: 42 },
    { bars: 3 }, { bars: 0 }, { bars: 16 }, { bars: 2.5 }, { bars: "abc" }, { bars: null },
    { startBeat: "abc" }, { startBeat: NaN }, { startBeat: Infinity },
    { character: "nope", bars: 4, startBeat: 0 }, { bars: 3, startBeat: 0, seed: 1 },
  ]
  for (const options of invalidOptions) {
    const res = addGeneratedSection(project, options)
    assert.deepEqual(res, project, `invalid ${JSON.stringify(options)} → проект без изменений`)
    assert.notEqual(res, project, "возвращается клон, а не та же ссылка")
  }
  assert.deepEqual(project, snapshot, "невалидные вызовы не мутируют вход")
  assert.throws(() => addGeneratedSection(null, {}), TypeError)
  assert.throws(() => addGeneratedSection("x"), TypeError)
  // null/мусор options → дефолты, как {}.
  assert.deepEqual(addGeneratedSection(project, null), addGeneratedSection(project, {}))
  assert.deepEqual(addGeneratedSection(project, "x"), addGeneratedSection(project, {}))

  const base = createStudioProject() // night, 32 клипа, nextClipId 25, bars 20
  for (const style of Object.keys(STYLES)) {
    for (const character of Object.keys(SECTION_TYPES)) {
      for (const bars of [1, 2, 4, 8]) {
        const tag = `${style}/${character}/${bars}`
        const styled = setStyle(base, style)
        const res = addGeneratedSection(styled, { character, bars, seed: 4242, startBeat: 12 })
        assertStudioProject(res, tag)
        assert.equal(res.clips.length, 41, `${tag}: +9`)
        assert.equal(res.nextClipId, 42, `${tag}: nextClipId`)
        const six = res.clips.slice(-9)
        assert.deepEqual(six.map((c) => c.trackId), TRACK_IDS, `${tag}: все 6 дорожек`)
        assert.deepEqual(six.map((c) => c.id), ["clip-33", "clip-34", "clip-35", "clip-36", "clip-37", "clip-38", "clip-39", "clip-40", "clip-41"])
        assert.equal(new Set(six.map((c) => JSON.stringify(c.events))).size, 9, `${tag}: события дорожек должны различаться`)
        for (const clip of six) {
          assert.equal(clip.character, character, `${tag}: character`)
          assert.equal(clip.bars, bars, `${tag}: bars`)
          assert.equal(clip.startBeat, 12, `${tag}: startBeat`)
          assert.equal(clip.seed, 4242, `${tag}: seed`)
          assert.ok(clip.events.length > 0, `${tag}/${clip.trackId}: пустые события`)
          assertEventsArray(clip.trackId, clip.events, bars * 4, `${tag}/${clip.trackId}`)
          assert.deepEqual(clip.generatedEvents, clip.events)
        }
        // 12 долей + bars*4 ≤ 44 → таймлайн 20 тактов сохраняется.
        assert.equal(res.bars, 20, `${tag}: bars проекта`)
        assert.deepEqual(res.mix, base.mix)
        assert.equal(res.style, style)
        assert.equal(res.key, base.key)
        // Детерминизм при тех же аргументах.
        assert.deepEqual(addGeneratedSection(styled, { character, bars, seed: 4242, startBeat: 12 }), res, `${tag}: детерминизм`)
      }
    }
  }
})

test("v2.5 clearClipEvents: events=[], edited=true, generatedEvents цел; restore/идемпотентность/независимость", () => {
  let project = createStudioProject()
  project = setMix(project, { trackId: "bass", volume: 0.4, muted: true, master: 0.5 })
  project = updateEvent(project, "clip-11", 0, { vel: 0.33 })
  const snapshot = clone(project)
  const target = clipById(project, "clip-11") // chords, chorus @24
  assert.ok(target.events.length > 0)
  const origEvents = clone(target.events)

  const cleared = clearClipEvents(project, "clip-11")
  assert.deepEqual(project, snapshot, "clearClipEvents не мутирует вход")
  assertStudioProject(cleared, "cleared")
  const clip = clipById(cleared, "clip-11")
  assert.deepEqual(clip.events, [], "events очищены")
  assert.equal(clip.edited, true, "edited=true")
  assert.deepEqual(clip.generatedEvents, target.generatedEvents, "generatedEvents сохраняется")
  for (const field of ["id", "trackId", "startBeat", "bars", "character", "seed", "density", "variation", "generatedEvents"]) {
    assert.deepEqual(clip[field], target[field], `поле ${field} не изменилось`)
  }
  assert.deepEqual(cleared.mix, project.mix, "mix не изменился")
  assert.equal(cleared.bars, project.bars)
  assert.equal(cleared.nextClipId, project.nextClipId)
  assert.deepEqual(cleared.clips.filter((c) => c.id !== "clip-11"), project.clips.filter((c) => c.id !== "clip-11"), "другие клипы не тронуты")
  assert.equal(compileStudioScore(cleared).events.filter((e) => e.clipId === "clip-11").length, 0, "события клипа исчезли из партитуры")
  assert.equal(compileStudioScore(cleared).events.length, compileStudioScore(project).events.length - target.events.length)
  // Идемпотентность.
  assert.deepEqual(clearClipEvents(cleared, "clip-11"), cleared, "повторная очистка идемпотентна")
  assert.equal(clipById(clearClipEvents(cleared, "clip-11"), "clip-11").edited, true)

  // restore возвращает generatedEvents (снимок генерации, не ручные правки) и edited=false.
  const restored = restoreClipEvents(cleared, "clip-11")
  assertStudioProject(restored, "restored after clear")
  assert.deepEqual(clipById(restored, "clip-11").events, target.generatedEvents, "restore вернул generatedEvents")
  assert.equal(clipById(restored, "clip-11").edited, false)
  assert.deepEqual(clipById(restored, "clip-11").generatedEvents, target.generatedEvents)
  assert.deepEqual(restored.clips.filter((c) => c.id !== "clip-11"), project.clips.filter((c) => c.id !== "clip-11"))
  assert.deepEqual(restored.mix, project.mix)
  assert.notDeepEqual(clipById(restored, "clip-11").events, origEvents, "ручная правка (vel .33) не вернулась — вернулся снимок генерации")

  // У неотредактированного клипа clear + restore = исходный проект.
  const plain = createStudioProject()
  const plainCleared = clearClipEvents(plain, "clip-14")
  assert.deepEqual(clipById(plainCleared, "clip-14").events, [])
  assert.deepEqual(restoreClipEvents(plainCleared, "clip-14"), plain, "clear + restore = исходный проект (неотредактированный клип)")

  // Неизвестный id / мусор → клон без изменений.
  for (const badId of ["nope", "", null, undefined, 42, {}]) {
    const res = clearClipEvents(project, badId)
    assert.deepEqual(res, project, `неизвестный id ${String(badId)} → без изменений`)
    assert.notEqual(res, project)
  }
  assert.throws(() => clearClipEvents(null, "clip-11"), TypeError)
  assert.throws(() => clearClipEvents("x", "clip-11"), TypeError)

  // После очистки полотно можно заполнить с нуля; restore возвращает сгенерированное.
  const fromScratch = addEvent(cleared, "clip-11", { beat: 0, dur: 1, midi: tonicOf(cleared), vel: 0.7 })
  assert.equal(clipById(fromScratch, "clip-11").events.length, 1, "новое событие добавляется в пустой клип")
  assert.equal(clipById(fromScratch, "clip-11").edited, true)
  assert.deepEqual(clipById(fromScratch, "clip-11").generatedEvents, target.generatedEvents, "снимок генерации по-прежнему цел")
  assert.ok(
    compileStudioScore(fromScratch).events.some((e) => e.clipId === "clip-11" && e.beat === target.startBeat && e.midi === tonicOf(cleared)),
    "новое событие попало в партитуру на абсолютной доле startBeat"
  )
  const restored2 = restoreClipEvents(fromScratch, "clip-11")
  assert.deepEqual(clipById(restored2, "clip-11").events, target.generatedEvents)
  assert.equal(clipById(restored2, "clip-11").edited, false)
  assert.notDeepEqual(clipById(restored2, "clip-11").events, origEvents, "после правки и restore вернулся снимок генерации, а не ручная правка")
  // Очистка клипа с уже пустыми событиями (edited=false) — становится edited=true, остальное как было.
  const emptyEventsProject = clearClipEvents(createStudioProject(), "clip-14")
  const twiceCleared = clearClipEvents(emptyEventsProject, "clip-14")
  assert.deepEqual(twiceCleared, emptyEventsProject)
  // clear после ручных правок: снимок генерации не меняется.
  const editedProject = updateEvent(project, "clip-11", 0, { vel: 0.5 })
  const editedCleared = clearClipEvents(editedProject, "clip-11")
  assert.deepEqual(clipById(editedCleared, "clip-11").generatedEvents, target.generatedEvents)
  assert.equal(clipById(editedCleared, "clip-11").edited, true)
  assert.deepEqual(clipById(restoreClipEvents(editedCleared, "clip-11"), "clip-11").events, target.generatedEvents)

  // Цикл по всем дорожкам: clear + restore возвращает клип как был.
  for (const trackId of TRACK_IDS) {
    if (trackId === "perc") continue // night-палитра без перкуссии; perc проверяется в v2.9-тестах
    const p = createStudioProject()
    const sample = firstClipOfTrack(p, trackId)
    assert.ok(sample && sample.events.length > 0, `${trackId}: нет клипа с событиями`)
    const c = clearClipEvents(p, sample.id)
    assert.deepEqual(clipById(c, sample.id).events, [], `${trackId}: events пуст`)
    assert.deepEqual(clipById(c, sample.id).generatedEvents, sample.generatedEvents, `${trackId}: снимок цел`)
    assert.deepEqual(clipById(restoreClipEvents(c, sample.id), sample.id).events, sample.events, `${trackId}: restore вернул события`)
    assert.deepEqual(restoreClipEvents(c, sample.id), p, `${trackId}: clear + restore = исходный проект`)
  }
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.6: кастомный тембр и мультивыбор (групповые операции)
// ────────────────────────────────────────────────────────────────────────────

test("v2.6 normalizeCustomTimbre: валидация, patch 0..1, name trim/40, id, без мутаций", () => {
  const raw = {
    id: "  my-1  ",
    name: "  Мой ночной город  ",
    baseStyle: "cosmos",
    patch: { brightness: 2, space: -1, bass: "0.3", punch: "abc", shimmer: 0.7777 },
    extra: "drop",
  }
  const snap = clone(raw)
  const t = normalizeCustomTimbre(raw)
  assert.deepEqual(raw, snap, "normalizeCustomTimbre не мутирует вход")
  assert.deepEqual(Object.keys(t).sort(), ["baseStyle", "id", "name", "patch"])
  assert.equal(t.id, "my-1")
  assert.equal(t.name, "Мой ночной город")
  assert.equal(t.baseStyle, "cosmos")
  assert.deepEqual(Object.keys(t.patch), ["brightness", "space", "bass", "punch", "shimmer", "drive"], "ровно 6 полей patch")
  assert.deepEqual(t.patch, { brightness: 1, space: 0, bass: 0.3, punch: 0.5, shimmer: 0.778, drive: 0.5 }, "clamp/round/дефолт 0.5")
  // Все 15 встроенных тембров допустимы как основа.
  for (const style of Object.keys(STYLES)) assert.equal(normalizeCustomTimbre({ name: "X", baseStyle: style }).baseStyle, style)
  // Дефолтный patch — все 0.5; id генерируется детерминированно.
  const a = normalizeCustomTimbre({ name: "  Тест  ", baseStyle: "ice" })
  const b = normalizeCustomTimbre({ name: "Тест", baseStyle: "ice" })
  assert.equal(a.name, "Тест")
  assert.deepEqual(a.patch, { brightness: 0.5, space: 0.5, bass: 0.5, punch: 0.5, shimmer: 0.5, drive: 0.5 })
  assert.ok(typeof a.id === "string" && a.id.startsWith("custom-") && a.id.length > 5, "id сгенерирован")
  assert.deepEqual(a, b, "детерминированный id и нормализация")
  assert.notEqual(normalizeCustomTimbre({ name: "Тест 2", baseStyle: "ice" }).id, a.id)
  // patch не объект → дефолты; крайние значения clamp.
  assert.deepEqual(normalizeCustomTimbre({ name: "X", baseStyle: "night", patch: "oops" }).patch, a.patch)
  assert.deepEqual(
    normalizeCustomTimbre({ name: "X", baseStyle: "night", patch: { brightness: 5, space: -5, bass: 0.25, punch: 0, shimmer: 1, drive: "0.6" } }).patch,
    { brightness: 1, space: 0, bass: 0.25, punch: 0, shimmer: 1, drive: 0.6 }
  )
  assert.deepEqual(normalizeCustomTimbre({ name: "X", baseStyle: "night", patch: null }).patch, a.patch)
  // name: trim и обрезка до 40 символов.
  const long = normalizeCustomTimbre({ name: "  " + "Я".repeat(60) + "  ", baseStyle: "night" })
  assert.equal(long.name.length, 40)
  assert.equal(long.name, "Я".repeat(40))
  // Невалидные → null.
  const bad = [
    null, undefined, 0, 1, true, "x", [], {},
    { name: "X" }, { name: "X", baseStyle: "nope" }, { name: "X", baseStyle: null },
    { name: "   ", baseStyle: "night" }, { name: "", baseStyle: "night" }, { name: 42, baseStyle: "night" },
    { baseStyle: "night" }, { name: "X", baseStyle: [] },
  ]
  for (const value of bad) assert.equal(normalizeCustomTimbre(value), null, `ожидали null для ${JSON.stringify(value)}`)
})

test("v2.6 customTimbre: set/clear/setStyle/build/reset/normalize/compile — сохранение и очистка", () => {
  const base = createStudioProject({ seed: 4821, style: "night", form: "classic" })
  assert.equal(base.customTimbre, null, "встроенный проект: customTimbre = null")
  const timbre = { id: "my-timbre", name: "Мой космос", baseStyle: "cosmos", patch: { brightness: 0.8, space: 0.7, bass: 0.6, punch: 0.4, shimmer: 0.9, drive: 0.2 } }
  const baseSnap = clone(base)
  const custom = setCustomTimbre(base, timbre)
  assert.deepEqual(base, baseSnap, "setCustomTimbre не мутирует вход")
  assert.deepEqual(custom.customTimbre, timbre)
  assert.equal(custom.style, "cosmos", "style = baseStyle")
  for (const field of ["key", "scale", "bpm", "progression", "form", "seed", "clips", "bars", "nextClipId", "mix"]) {
    assert.deepEqual(custom[field], base[field], `setCustomTimbre не меняет ${field}`)
  }
  assertStudioProject(custom, "custom set")
  // Невалидный timbre → без изменений.
  for (const bad of [null, undefined, {}, { name: "X", baseStyle: "nope" }, { name: "", baseStyle: "cosmos" }]) {
    assert.deepEqual(setCustomTimbre(custom, bad), custom, "невалидный timbre → клон без изменений")
  }
  // clear: custom=null, style остаётся, остальное не тронуто.
  const cleared = clearCustomTimbre(custom)
  assert.equal(cleared.customTimbre, null)
  assert.equal(cleared.style, "cosmos")
  for (const field of ["key", "scale", "bpm", "progression", "form", "seed", "clips", "bars", "nextClipId", "mix"]) {
    assert.deepEqual(cleared[field], custom[field], `clearCustomTimbre не меняет ${field}`)
  }
  assert.deepEqual(custom.customTimbre, timbre, "clearCustomTimbre не мутирует вход")
  assert.deepEqual(clearCustomTimbre(base), base)
  // setStyle встроенного очищает custom; невалидный — нет.
  const restyled = setStyle(custom, "battle")
  assert.equal(restyled.style, "battle")
  assert.equal(restyled.customTimbre, null)
  for (const field of ["key", "scale", "bpm", "progression", "form", "seed", "clips"]) {
    assert.deepEqual(restyled[field], custom[field], `setStyle не меняет ${field}`)
  }
  assert.equal(setStyle(custom, "nope").customTimbre.id, "my-timbre", "невалидный setStyle не чистит custom")
  assert.equal(setStyle(custom, "nope").style, "cosmos")

  // compileStudioScore несёт customTimbre (клон) или null.
  const score = compileStudioScore(custom)
  assert.deepEqual(score.customTimbre, timbre)
  assert.notEqual(score.customTimbre, custom.customTimbre)
  score.customTimbre.patch.brightness = 0
  assert.equal(custom.customTimbre.patch.brightness, 0.8, "score.customTimbre — клон")
  assert.equal(compileStudioScore(base).customTimbre, null)
  assert.equal(compileStudioScore(cleared).customTimbre, null)
  assert.deepEqual(compileStudioScore(custom), compileStudioScore(custom), "детерминизм")

  // buildBaseProject сохраняет customTimbre (без opts, seed/form/bars).
  for (const opts of [{}, { seed: 777 }, { form: "wave" }, { seed: 7, form: "contrast" }, { bars: 24 }, { seed: 7, bars: 48 }]) {
    const built = buildBaseProject(custom, opts)
    const tag = `build ${JSON.stringify(opts)}`
    assert.deepEqual(built.customTimbre, timbre, `${tag}: customTimbre сохранён`)
    assert.equal(built.style, "cosmos", `${tag}: style от baseStyle`)
    assert.ok(built.clips.length > 0)
    assertStudioProject(built, tag)
    if (opts.bars !== undefined) assert.equal(built.bars, opts.bars, `${tag}: bars target`)
    else assert.ok(built.bars >= 20)
    if (opts.seed !== undefined) assert.equal(built.seed, opts.seed)
    if (opts.form !== undefined) assert.equal(built.form, opts.form)
    assert.equal(compileStudioScore(built).customTimbre.id, "my-timbre")
  }
  // resetStudioProject: custom сохраняется; style = custom.baseStyle; форма classic, seed 4821; key/scale/bpm/прогрессия — от baseStyle; mix сохранён.
  let dirty = setMix(custom, { trackId: "drums", volume: 0.3, muted: true, master: 0.4 })
  dirty = setBars(dirty, 30)
  dirty = addGeneratedClip(dirty, { trackId: "melody", character: "chorus", bars: 2, seed: 9, startBeat: 40 })
  const dirtySnap = clone(dirty)
  const reset = resetStudioProject(dirty)
  assert.deepEqual(dirty, dirtySnap, "resetStudioProject не мутирует вход")
  assert.deepEqual(reset.customTimbre, timbre)
  assert.equal(reset.style, "cosmos")
  assert.equal(reset.form, "classic")
  assert.equal(reset.seed, 4821)
  assert.equal(reset.key, STYLES.cosmos.key)
  assert.equal(reset.scale, STYLES.cosmos.scale)
  assert.equal(reset.bpm, STYLES.cosmos.bpm)
  assert.ok(STYLES.cosmos.progressionOptions.some((o) => o.join() === reset.progression.join()))
  assert.ok(reset.clips.every((c) => !c.edited), "клипы свежие")
  assert.equal(reset.nextClipId, reset.clips.length + 1)
  assert.equal(reset.mix.master, 0.4)
  assert.equal(reset.mix.volumes.drums, 0.3)
  assert.deepEqual(reset.mix.muted, ["drums"])
  assertStudioProject(reset, "reset custom")
  const expectedReset = buildBaseProject(
    { ...createStudioProject({ style: "cosmos" }), customTimbre: timbre, mix: getMix(dirty) },
    { seed: 4821, style: "cosmos", form: "classic" }
  )
  assert.deepEqual(reset, expectedReset, "reset = composeBase(4821, baseStyle, classic, mix, customTimbre)")
  // Расхождение style и baseStyle → reset берёт стиль от baseStyle.
  const mismatch = resetStudioProject({ ...custom, style: "ice" })
  assert.equal(mismatch.style, "cosmos")
  assert.deepEqual(mismatch.customTimbre, timbre)

  // normalizeStudioProject: сохраняет валидный custom, style → baseStyle; битый → null.
  const norm = normalizeStudioProject({ version: 2, style: "ice", customTimbre: timbre, clips: [], mix: defaultMix() })
  assert.deepEqual(norm.customTimbre, timbre)
  assert.equal(norm.style, "cosmos", "normalize: style = customTimbre.baseStyle")
  assert.equal(norm.key, STYLES.cosmos.key)
  assert.equal(norm.scale, STYLES.cosmos.scale)
  assert.equal(norm.bpm, STYLES.cosmos.bpm)
  assert.equal(normalizeStudioProject({ version: 2, style: "forest", customTimbre: { name: "X", baseStyle: "nope" } }).customTimbre, null)
  const broken = normalizeStudioProject({ version: 2, style: "forest", customTimbre: "oops" })
  assert.equal(broken.customTimbre, null)
  assert.equal(broken.style, "forest")
  assert.equal(normalizeStudioProject({ version: 2 }).customTimbre, null)
  const fixed = normalizeStudioProject({ version: 2, style: "night", customTimbre: { name: "  X  ", baseStyle: "ice", patch: { brightness: 9, drive: "abc" } } })
  assert.equal(fixed.customTimbre.name, "X")
  assert.equal(fixed.style, "ice")
  assert.equal(fixed.customTimbre.patch.brightness, 1)
  assert.equal(fixed.customTimbre.patch.drive, 0.5)
  assert.deepEqual(normalizeStudioProject(clone(custom)), custom, "normalize round-trip с custom")
  // Прочие операции сохраняют custom (clone).
  assert.deepEqual(setBpm(custom, 101).customTimbre, timbre)
  assert.deepEqual(addEvent(custom, "clip-14", {}).customTimbre, timbre)
  assert.deepEqual(clearClipEvents(custom, "clip-11").customTimbre, timbre)
  assert.deepEqual(moveClip(custom, "clip-4", { startBeat: 10 }).customTimbre, timbre)
  assert.deepEqual(addGeneratedSection(custom).customTimbre, timbre)
  // Ошибки на не-объект.
  assert.throws(() => setCustomTimbre(null, timbre), TypeError)
  assert.throws(() => clearCustomTimbre(null), TypeError)
})

test("v2.6 planClipGroupMove / moveClips: групповой сдвиг, конвертация дорожек, clamp, авто-продление", () => {
  const base = createStudioProject()
  const row = (trackId) => TRACK_IDS.indexOf(trackId)
  const ids = ["clip-4", "clip-6", "clip-10"] // drums@8 (row0), chords@8 (row2), bass@24 (row1); +1 → bass, arp, chords
  const snapshot = clone(base)
  const plan = planClipGroupMove(base, ids, 3.26, 1)
  assert.deepEqual(plan, { deltaBeat: 3.5, deltaRow: 1 })
  assert.deepEqual(base, snapshot, "planClipGroupMove не мутирует вход")

  const moved = moveClips(base, ids, 3.26, 1)
  assert.deepEqual(base, snapshot, "moveClips не мутирует вход")
  assertStudioProject(moved, "moveClips")
  for (const id of ids) {
    const before = clipById(base, id)
    const after = clipById(moved, id)
    assert.equal(after.startBeat, before.startBeat + 3.5, `${id}: общий сдвиг startBeat`)
    assert.equal(row(after.trackId), row(before.trackId) + 1, `${id}: дорожка +1`)
    assert.notEqual(after.trackId, before.trackId)
    assert.equal(after.bars, before.bars)
    assert.equal(after.edited, false, `${id}: после конвертации edited=false`)
    assert.equal(after.generatedEvents === after.events, false)
    assert.deepEqual(after.generatedEvents, after.events)
    assertEventsArray(after.trackId, after.events, after.bars * 4, `group moved ${id}`)
  }
  assert.deepEqual(moved.clips.filter((c) => !ids.includes(c.id)), base.clips.filter((c) => !ids.includes(c.id)), "другие клипы не тронуты")
  assert.deepEqual(moved.clips.map((c) => c.id), base.clips.map((c) => c.id), "id/порядок не меняются")
  assert.equal(moved.nextClipId, base.nextClipId)
  assert.equal(moved.bars, base.bars, "27.5+16=43.5 < 80 → таймлайн не растёт")
  assert.deepEqual(moved.mix, base.mix)
  assert.deepEqual(moveClips(base, ids, 3.26, 1), moved, "детерминизм")

  // Та же дорожка (deltaRow 0): события и edited сохраняются.
  const editedBase = updateEvent(base, "clip-6", 0, { vel: 0.5 })
  assert.equal(clipById(editedBase, "clip-6").edited, true)
  const sameTrack = moveClips(editedBase, ids, 2, 0)
  for (const id of ids) {
    const before = clipById(editedBase, id)
    const after = clipById(sameTrack, id)
    assert.equal(after.trackId, before.trackId)
    assert.equal(after.startBeat, before.startBeat + 2)
    assert.deepEqual(after.events, before.events, `${id}: события не трогаются на той же дорожке`)
    assert.equal(after.edited, before.edited, `${id}: edited сохраняется`)
    assert.deepEqual(after.generatedEvents, before.generatedEvents)
  }

  // Строки: deltaRow целое −5..5; clamp к диапазону дорожек 0..8 (9 дорожек v2.9).
  assert.deepEqual(planClipGroupMove(base, ["clip-4"], 0, 9), { deltaBeat: 0, deltaRow: 5 }, "clamp +5 (drums row0→texture row5)")
  assert.deepEqual(planClipGroupMove(base, ["clip-4"], 0, -9), { deltaBeat: 0, deltaRow: 0 }, "drums вверх → нельзя")
  assert.deepEqual(planClipGroupMove(base, ["clip-8"], 0, 1), { deltaBeat: 0, deltaRow: 0 }, "texture вниз → нельзя")
  assert.deepEqual(planClipGroupMove(base, ["clip-1"], 0, 1), { deltaBeat: 0, deltaRow: 1 }, "bass row1 → chords row2")
  assert.deepEqual(planClipGroupMove(base, ["clip-4", "clip-5"], 0, 9), { deltaBeat: 0, deltaRow: 5 }, "clamp +5: drums→row5, bass→row7 (в пределах 0..8)")
  assert.deepEqual(planClipGroupMove(base, ["clip-4"], 0, 1.5), { deltaBeat: 0, deltaRow: 0 }, "дробный deltaRow → 0")
  assert.deepEqual(planClipGroupMove(base, ["clip-4"], 0, "abc"), { deltaBeat: 0, deltaRow: 0 })
  assert.deepEqual(planClipGroupMove(base, ["clip-4", "clip-5"], 0, 5), { deltaBeat: 0, deltaRow: 5 }, "+5 допустим: bass row2→7 ≤ 8")
  // Снэп к 0.5.
  assert.equal(planClipGroupMove(base, ["clip-4"], 0.26, 0).deltaBeat, 0.5)
  assert.equal(planClipGroupMove(base, ["clip-4"], 0.24, 0).deltaBeat, 0)
  assert.equal(planClipGroupMove(base, ["clip-4"], 1.26, 0).deltaBeat, 1.5)
  assert.equal(planClipGroupMove(base, ["clip-4"], 1.13, 0).deltaBeat, 1)
  // Clamp по краям: отрицательный — min startBeat к 0; положительный — конец к 64 тактам.
  assert.deepEqual(planClipGroupMove(base, ["clip-4", "clip-10"], -100, 0), { deltaBeat: -8, deltaRow: 0 })
  const back = moveClips(base, ["clip-4", "clip-10"], -100, 0)
  assert.equal(clipById(back, "clip-4").startBeat, 0)
  assert.equal(clipById(back, "clip-10").startBeat, 16)
  assertStudioProject(back, "moveClips back")
  assert.deepEqual(planClipGroupMove(base, ["clip-9", "clip-10"], 1000, 0), { deltaBeat: 216, deltaRow: 0 })
  const far = moveClips(base, ["clip-9", "clip-10"], 1000, 0)
  assert.equal(far.bars, 64, "авто-продление до 64 тактов")
  for (const id of ["clip-9", "clip-10"]) {
    const c = clipById(far, id)
    assert.equal(c.startBeat + c.bars * 4, 256, `${id}: конец = 64 такта`)
  }
  assertStudioProject(far, "moveClips far")
  assert.equal(clipById(far, "clip-4").startBeat, clipById(base, "clip-4").startBeat, "невыбранные клипы не сдвинуты")
  // Пустые/невалидные id / нулевой план → клон без изменений.
  for (const bad of [[], ["nope"], null, undefined, "nope", [42, null]]) {
    assert.deepEqual(planClipGroupMove(base, bad, 4, 1), { deltaBeat: 0, deltaRow: 0 })
    const res = moveClips(base, bad, 4, 1)
    assert.deepEqual(res, base)
    assert.notEqual(res, base)
  }
  assert.deepEqual(moveClips(base, ids, 0, 0), base)
  assert.deepEqual(moveClips(base, ids, 0.1, 0), base, "снэп к 0 → без изменений")
  assert.throws(() => planClipGroupMove(null, ids, 1, 0), TypeError)
  assert.throws(() => moveClips(null, ids, 1, 0), TypeError)
  // removeClips
  const removed = removeClips(base, ["clip-4", "clip-10", "nope", "clip-4", 42])
  assert.deepEqual(base, snapshot, "removeClips не мутирует вход")
  assertStudioProject(removed, "removeClips")
  assert.equal(removed.clips.length, 30)
  assert.deepEqual(removed.clips, base.clips.filter((c) => !["clip-4", "clip-10"].includes(c.id)))
  assert.equal(removed.nextClipId, base.nextClipId, "nextClipId не уменьшается")
  assert.equal(removed.bars, base.bars, "bars не уменьшается")
  assert.deepEqual(removed.mix, base.mix)
  assert.equal(
    compileStudioScore(removed).events.length,
    compileStudioScore(base).events.length - clipById(base, "clip-4").events.length - clipById(base, "clip-10").events.length
  )
  for (const bad of [[], ["nope"], null, undefined, "nope", [null, 42]]) {
    const res = removeClips(base, bad)
    assert.deepEqual(res, base)
    assert.notEqual(res, base)
  }
  assert.equal(removeClips(base, "clip-4").clips.length, 31, "одиночный id строкой")
  const all = removeClips(base, base.clips.map((c) => c.id))
  assert.deepEqual(all.clips, [])
  assert.equal(all.bars, 20)
  assert.equal(all.nextClipId, 33)
  assertStudioProject(all, "removeClips all")
  assert.throws(() => removeClips(null, []), TypeError)
})

test("v2.6 planEventGroupMove / moveEvents / removeEvents: групповой сдвиг событий, clamp, drums/note/fx", () => {
  const base = createStudioProject()
  const baseSnap = clone(base)
  const mel = clipById(base, "clip-14") // melody chorus @24, len 16
  const evs = mel.events
  const len = mel.bars * 4
  const zeroIdxs = evs.map((e, i) => ({ e, i })).filter((x) => x.e.beat === 0).map((x) => x.i).slice(0, 2)
  assert.ok(zeroIdxs.length >= 1, "в melody есть события на beat 0")
  const zeroSet = new Set(zeroIdxs)

  // Планы: отрицательный clamp к 0 (minBeat=0 → 0), положительный clamp к концу.
  assert.deepEqual(planEventGroupMove(base, "clip-14", zeroIdxs, -100), { deltaBeat: 0 })
  const maxEnd0 = Math.max(...zeroIdxs.map((i) => evs[i].beat + evs[i].dur))
  const upper0 = Math.floor((len - maxEnd0 + 1e-9) / 0.25) * 0.25
  assert.deepEqual(planEventGroupMove(base, "clip-14", zeroIdxs, 100), { deltaBeat: upper0 })
  assert.equal(upper0 > 0.5, true)

  // Чистый сдвиг +0.5 выбранных событий (остальные на месте), сортировка, edited, generatedEvents цел.
  const moved = moveEvents(base, "clip-14", zeroIdxs, 0.5)
  assert.deepEqual(base, baseSnap, "moveEvents не мутирует вход")
  assertStudioProject(moved, "moveEvents note")
  assert.equal(clipById(moved, "clip-14").edited, true)
  assert.deepEqual(clipById(moved, "clip-14").generatedEvents, mel.generatedEvents, "generatedEvents не меняется")
  const expected = evs.map((e, i) => (zeroSet.has(i) ? { ...e, beat: r3(e.beat + 0.5) } : e))
  expected.sort((a, b) => a.beat - b.beat)
  assert.deepEqual(clipById(moved, "clip-14").events, expected, "сдвинуты только выбранные события; порядок по beat")
  assert.deepEqual(compileStudioScore(moved).events.filter((e) => e.clipId === "clip-14").map((e) => e.beat), expected.map((e) => r3(24 + e.beat)))
  assert.deepEqual(restoreClipEvents(moved, "clip-14"), base, "restore после moveEvents возвращает исходные события")
  // Пустой/нулевой сдвиг → клон без изменений.
  assert.deepEqual(moveEvents(base, "clip-14", zeroIdxs, 0), base)
  assert.deepEqual(moveEvents(base, "clip-14", zeroIdxs, 0.1), base, "снэп 0.1 → 0 → без изменений")
  assert.deepEqual(moveEvents(base, "clip-14", [], 5), base)
  assert.deepEqual(moveEvents(base, "nope", [0], 5), base)
  assert.deepEqual(moveEvents(base, "clip-14", [999, -1, "abc"], 5), base)

  // Снэп 0.25: индекс с запасом по краям.
  const roomIdx = evs.findIndex((e) => e.beat >= 1 && e.beat + e.dur <= len - 1)
  assert.ok(roomIdx >= 0)
  assert.equal(planEventGroupMove(base, "clip-14", [roomIdx], 0.26).deltaBeat, 0.25)
  assert.equal(planEventGroupMove(base, "clip-14", [roomIdx], 0.12).deltaBeat, 0)
  assert.equal(planEventGroupMove(base, "clip-14", [roomIdx], 0.4).deltaBeat, 0.5)
  assert.equal(planEventGroupMove(base, "clip-14", [roomIdx], -0.26).deltaBeat, -0.25)
  assert.equal(planEventGroupMove(base, "clip-14", [roomIdx], -0.12).deltaBeat, 0)
  const movedSnap = moveEvents(base, "clip-14", [roomIdx], 0.25)
  assert.ok(clipById(movedSnap, "clip-14").events.some((e) => e.beat === evs[roomIdx].beat + 0.25 && e.midi === evs[roomIdx].midi && e.dur === evs[roomIdx].dur && e.vel === evs[roomIdx].vel))
  // Кламп к концу: последние события, +100 → факт. сдвиг не выводит за len; повторный план = 0.
  const lastIdxs = evs.map((e, i) => ({ e, i })).sort((a, b) => b.e.beat - a.e.beat || b.i - a.i).slice(0, 2).map((x) => x.i)
  const lastMaxEnd = Math.max(...lastIdxs.map((i) => evs[i].beat + evs[i].dur))
  const lastMinBeat = Math.min(...lastIdxs.map((i) => evs[i].beat))
  const lastUpper = Math.max(0, Math.floor((len - lastMaxEnd + 1e-9) / 0.25) * 0.25)
  assert.equal(planEventGroupMove(base, "clip-14", lastIdxs, 100).deltaBeat, lastUpper, "clamp к концу клипа")
  if (lastUpper > 0) {
    const atEnd = moveEvents(base, "clip-14", lastIdxs, 100)
    for (const i of lastIdxs) {
      const src = evs[i]
      assert.ok(clipById(atEnd, "clip-14").events.some((e) => e.beat === r3(src.beat + lastUpper) && e.midi === src.midi && e.vel === src.vel && e.dur === src.dur), "событие у конца сдвинуто на фактический сдвиг")
    }
    for (const e of clipById(atEnd, "clip-14").events) assert.ok(e.beat + e.dur <= len + 1e-9, "события не выходят за клип")
  } else {
    assert.deepEqual(moveEvents(base, "clip-14", lastIdxs, 100), base, "уже у конца — нулевой сдвиг")
  }
  const backPlan = planEventGroupMove(base, "clip-14", lastIdxs, -100)
  assert.equal(backPlan.deltaBeat, -lastMinBeat, "clamp к началу клипа")

  // Drums: окно 0.25; note/fx — ev.dur.
  const drums = clipById(base, "clip-9")
  const kickIdx = drums.events.findIndex((e) => e.beat === 4 && e.drum === "kick")
  assert.ok(kickIdx >= 0, "в drums-клипе есть kick на beat 4")
  assert.equal(planEventGroupMove(base, "clip-9", [kickIdx], 0.25).deltaBeat, 0.25)
  const drumMoved = moveEvents(base, "clip-9", [kickIdx], 0.25)
  assertStudioProject(drumMoved, "moveEvents drums")
  assert.equal(clipById(drumMoved, "clip-9").edited, true)
  assert.ok(!clipById(drumMoved, "clip-9").events.some((e) => e.beat === 4 && e.drum === "kick" && e.vel === drums.events[kickIdx].vel), "старое положение kick освободилось")
  assert.ok(clipById(drumMoved, "clip-9").events.some((e) => e.beat === 4.25 && e.drum === "kick" && e.vel === drums.events[kickIdx].vel), "kick сдвинут на 0.25")
  const drumLastIdx = drums.events.length - 1
  const drumLastBeat = drums.events[drumLastIdx].beat
  const drumUpper = Math.max(0, Math.floor((16 - (drumLastBeat + 0.25) + 1e-9) / 0.25) * 0.25)
  assert.equal(planEventGroupMove(base, "clip-9", [drumLastIdx], 100).deltaBeat, drumUpper, "drums: окно 0.25 у конца")
  assert.deepEqual(clipById(drumMoved, "clip-9").generatedEvents, drums.generatedEvents, "generatedEvents drums не меняется")
  // Выбор последнего события и сдвиг вправо: конец окна ≤ 16.
  if (drumUpper > 0) {
    const lastMoved = moveEvents(base, "clip-9", [drumLastIdx], 100)
    const movedLast = clipById(lastMoved, "clip-9").events.find((e) => e.vel === drums.events[drumLastIdx].vel && e.drum === drums.events[drumLastIdx].drum && e.beat === r3(drumLastBeat + drumUpper))
    assert.ok(movedLast)
    assert.ok(movedLast.beat + 0.25 <= 16 + 1e-9)
  }
  // texture: длинный drone (dur = len) не двигается; chime с dur двигается, beat+dur ≤ len.
  const tex = clipById(base, "clip-16")
  const droneIdx = tex.events.findIndex((e) => e.fx === "drone")
  assert.ok(droneIdx >= 0)
  assert.deepEqual(planEventGroupMove(base, "clip-16", [droneIdx], 1), { deltaBeat: 0 }, "drone на всю длину: сдвиг невозможен")
  assert.deepEqual(moveEvents(base, "clip-16", [droneIdx], 1), base, "нулевой сдвиг → без изменений")
  const chimeIdx = tex.events.findIndex((e) => e.fx === "chime" && e.beat >= 1 && e.beat + e.dur <= 16 - 1)
  assert.ok(chimeIdx >= 0)
  assert.equal(planEventGroupMove(base, "clip-16", [chimeIdx], 0.25).deltaBeat, 0.25)
  const texMoved = moveEvents(base, "clip-16", [chimeIdx], 0.25)
  const movedChime = clipById(texMoved, "clip-16").events.find((e) => e.fx === "chime" && e.beat === r3(tex.events[chimeIdx].beat + 0.25) && e.dur === tex.events[chimeIdx].dur && e.midi === tex.events[chimeIdx].midi)
  assert.ok(movedChime, "chime сдвинут на 0.25")
  assert.ok(movedChime.beat + movedChime.dur <= 16 + 1e-9, "chime не выходит за клип")
  assert.equal(planEventGroupMove(base, "clip-16", [chimeIdx], -100).deltaBeat, -tex.events[chimeIdx].beat, "chime clamp к началу")
  assert.equal(planEventGroupMove(base, "clip-16", [chimeIdx], 100).deltaBeat, Math.floor((16 - (tex.events[chimeIdx].beat + tex.events[chimeIdx].dur) + 1e-9) / 0.25) * 0.25, "chime clamp к концу по dur")

  // removeEvents: несколько индексов, дубликаты/мусор, edited, generatedEvents цел, restore.
  const removed = removeEvents(base, "clip-14", [1, 3, 3, "bad", 999, -1])
  assert.deepEqual(base, baseSnap, "removeEvents не мутирует вход")
  assertStudioProject(removed, "removeEvents")
  assert.deepEqual(clipById(removed, "clip-14").events, evs.filter((_, i) => i !== 1 && i !== 3))
  assert.equal(clipById(removed, "clip-14").edited, true)
  assert.deepEqual(clipById(removed, "clip-14").generatedEvents, mel.generatedEvents)
  assert.deepEqual(restoreClipEvents(removed, "clip-14"), base, "restore после removeEvents возвращает исходные события")
  for (const bad of [[], [999], ["abc"], [-1], null, undefined]) {
    assert.deepEqual(removeEvents(base, "clip-14", bad), base, `removeEvents(${JSON.stringify(bad)}) → без изменений`)
  }
  assert.deepEqual(removeEvents(base, "nope", [0]), base)
  const allRemoved = removeEvents(base, "clip-14", evs.map((_, i) => i))
  assert.deepEqual(clipById(allRemoved, "clip-14").events, [])
  assert.equal(clipById(allRemoved, "clip-14").edited, true)
  assert.deepEqual(restoreClipEvents(allRemoved, "clip-14"), base)
  assert.deepEqual(removeEvents(removed, "clip-14", [999]), removed, "повторное удаление несуществующего индекса — без изменений")
  assert.throws(() => planEventGroupMove(null, "clip-14", [0], 1), TypeError)
  assert.throws(() => moveEvents(null, "clip-14", [0], 1), TypeError)
  assert.throws(() => removeEvents(null, "clip-14", [0]), TypeError)
  assert.deepEqual(base, baseSnap, "вход не мутирован после всех операций")
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.8: 9 форм и вариативный планировщик основ
// ────────────────────────────────────────────────────────────────────────────

test("v2.8 основы: инварианты 9 форм × target 8..48 × стили × сиды + fallback 52..64", () => {
  const base = createStudioProject()
  const targets = [8, 12, 16, 20, 24, 28, 32, 40, 48]
  // 9 форм × все target × 3 контрастных стиля × 3 сида.
  for (const form of Object.keys(FORMS)) {
    for (const target of targets) {
      for (const style of ["night", "ice", "loop"]) {
        for (const seed of [0, 4821, 12345]) {
          const p = buildBaseProject(base, { bars: target, form, style, seed })
          assertBaseInvariants(p, { target, form, tag: `${form}/${target}/${style}/${seed}` })
        }
      }
    }
  }
  // Все 15 стилей × 9 форм на 8/20/48.
  for (const style of Object.keys(STYLES)) {
    for (const form of Object.keys(FORMS)) {
      for (const target of [8, 20, 48]) {
        assertBaseInvariants(buildBaseProject(base, { bars: target, form, style, seed: 4821 }), { target, form, tag: `all/${style}/${form}/${target}` })
      }
    }
  }
  // 52..64: fallback-арки (в т.ч. loop, где длинные секции разрешены только в fallback).
  for (const form of Object.keys(FORMS)) {
    for (const style of ["night", "loop"]) {
      for (const target of [52, 56, 60, 64]) {
        for (const seed of [7, 4821]) {
          assertBaseInvariants(buildBaseProject(base, { bars: target, form, style, seed }), { target, form, tag: `fallback ${form}/${style}/${target}/${seed}` })
        }
      }
    }
  }
})

test("v2.8 вариативность: последовательности, бридж, длинные секции, края и режимы", () => {
  const base = createStudioProject()
  const seqOf = (project) => sectionGroups(project).map((g) => `${g.character}${g.bars}`).join("-")
  const build = (bars, form, seed) => sectionGroups(buildBaseProject(base, { bars, form, seed, style: "night" }))

  // classic/20: ≥3 разных последовательностей; есть и с бриджем, и без; длинное intro; холодный старт; 8-тактовые секции.
  const classic20 = []
  for (let seed = 0; seed < 30; seed += 1) classic20.push(build(20, "classic", seed))
  const classicSeqs = new Set(classic20.map((gs) => gs.map((g) => `${g.character}${g.bars}`).join("-")))
  assert.ok(classicSeqs.size >= 3, `classic/20: разных последовательностей ${classicSeqs.size} (нужно ≥3)`)
  assert.ok(classic20.some((gs) => gs.some((g) => g.character === "bridge")), "classic/20: есть бридж")
  assert.ok(classic20.some((gs) => !gs.some((g) => g.character === "bridge")), "classic/20: есть без бриджа")
  assert.ok(classic20.some((gs) => gs[0].character === "intro" && gs[0].bars === 4), "classic/20: длинное intro (4)")
  assert.ok(classic20.some((gs) => gs[0].character !== "intro"), "classic/20: холодный старт")
  assert.ok(classic20.some((gs) => gs.some((g) => g.bars === 8)), "classic/20: 8-тактовые секции")
  const c20Bridge = classic20.filter((gs) => gs.some((g) => g.character === "bridge")).length
  assert.ok(c20Bridge / classic20.length >= 0.45, `classic/20 с бриджем: ${c20Bridge}/${classic20.length}`)

  // Формы различимы и вариативны на 24 тактах.
  const formSeqs = {}
  for (const form of ["classic", "wave", "contrast", "rondo", "ballad", "cinematic", "loop", "anthem"]) {
    const set = new Set()
    for (let seed = 0; seed < 12; seed += 1) set.add(seqOf(buildBaseProject(base, { bars: 24, form, seed, style: "night" })))
    formSeqs[form] = set
    assert.ok(set.size >= 5, `${form}/24: разных последовательностей ${set.size} (нужно ≥5)`)
  }
  const formNames = Object.keys(formSeqs)
  for (let i = 0; i < formNames.length; i += 1) {
    for (let j = i + 1; j < formNames.length; j += 1) {
      const a = formNames[i]
      const b = formNames[j]
      const same = formSeqs[a].size === formSeqs[b].size && [...formSeqs[a]].every((x) => formSeqs[b].has(x))
      assert.ok(!same, `формы ${a} и ${b} дают одинаковый набор последовательностей`)
    }
  }
  // Бридж-покрытие по «сюжетным» формам на 20+ тактах (выборка 10 сидов × 4 длины).
  let tot = 0
  let bridged = 0
  for (const form of ["classic", "wave", "contrast", "rondo", "ballad", "cinematic", "anthem"]) {
    for (const target of [20, 24, 32, 48]) {
      for (let seed = 0; seed < 10; seed += 1) {
        const gs = build(target, form, seed)
        tot += 1
        if (gs.some((g) => g.character === "bridge")) bridged += 1
      }
    }
  }
  assert.ok(bridged / tot >= 0.65, `бридж-покрытие ${Math.round((bridged / tot) * 100)}% (нужно ≥65%)`)

  // Форменные особенности: rondo (≥3 припева), ballad/cinematic (8-тактовые + бридж), loop (короткие), anthem (≥2 припева, build).
  let anthemBridge = 0
  let balladBridge = 0
  let cinematicBridge = 0
  for (let seed = 0; seed < 12; seed += 1) {
    const r24 = build(24, "rondo", seed)
    assert.ok(r24.filter((g) => g.character === "chorus").length >= 3, `rondo/24/${seed}: припевов ${r24.filter((g) => g.character === "chorus").length}`)
    const r20 = build(20, "rondo", seed)
    assert.ok(r20.filter((g) => g.character === "chorus").length >= 3, `rondo/20/${seed}: припевов <3`)
    assert.ok(!r20.some((g, i) => g.character === "chorus" && i + 1 < r20.length && r20[i + 1].character === "chorus"), "rondo: припевы не подряд")
    for (const form of ["ballad", "cinematic"]) {
      const gs = build(24, form, seed)
      assert.ok(gs.some((g) => g.bars === 8), `${form}/24/${seed}: нет 8-тактовой секции`)
      if (gs.some((g) => g.character === "bridge")) {
        if (form === "ballad") balladBridge += 1
        else cinematicBridge += 1
      }
    }
    const loopGs = build(24, "loop", seed)
    assert.ok(loopGs.length >= 4, "loop: короткие мотивы — много секций")
    for (const g of loopGs) assert.ok([2, 4].includes(g.bars), `loop bars ${g.bars}`)
    const anthem = build(24, "anthem", seed)
    assert.ok(anthem.filter((g) => g.character === "chorus").length >= 2, "anthem: ≥2 припева")
    assert.ok(anthem.some((g) => g.character === "build"), "anthem: есть разгон")
    assert.ok(
      anthem[anthem.length - 1].character === "chorus" ||
        (anthem[anthem.length - 1].character === "outro" && anthem[anthem.length - 2].character === "chorus"),
      "anthem: кульминация в конце (финальный припев/после него outro)"
    )
    if (anthem.some((g) => g.character === "bridge")) anthemBridge += 1
  }
  assert.ok(balladBridge >= 6, `ballad: бридж у ${balladBridge}/12 сидов`)
  assert.ok(cinematicBridge >= 8, `cinematic: бридж у ${cinematicBridge}/12 сидов`)
  assert.ok(anthemBridge >= 6, `anthem: бридж у ${anthemBridge}/12 сидов`)

  // Края и длины: встречаются атмосферное и тихое intro, холодный старт, открытый финал, полный/финальный outro,
  // длинные intro/outro и 8-тактовые секции; intro/outro не всегда только бас+гармония.
  const edge = { total: 0, introAtmo: 0, introQuiet: 0, cold: 0, open: 0, fullFinalOutro: 0, longIntro: 0, longOutro: 0, longSection: 0, nonBassIntro: 0, nonBassOutro: 0 }
  for (const form of Object.keys(FORMS)) {
    for (const target of [8, 20, 32, 48]) {
      for (let seed = 0; seed < 8; seed += 1) {
        const gs = build(target, form, seed)
        edge.total += 1
        const first = gs[0]
        const last = gs[gs.length - 1]
        const fk = first.tracks.slice().sort().join(",")
        const lk = last.tracks.slice().sort().join(",")
        if (first.character === "intro") {
          if (first.tracks.includes("drums")) edge.introAtmo += 1
          else edge.introQuiet += 1
          if (first.bars === 4) edge.longIntro += 1
          if (fk !== "bass,chords") edge.nonBassIntro += 1
        } else edge.cold += 1
        if (last.character === "outro") {
          if (lk.includes("arp") || lk.includes("melody")) edge.fullFinalOutro += 1
          if (last.bars === 4) edge.longOutro += 1
          if (lk !== "bass,chords") edge.nonBassOutro += 1
        } else edge.open += 1
        if (gs.some((g) => g.bars === 8)) edge.longSection += 1
      }
    }
  }
  for (const key of ["introAtmo", "introQuiet", "cold", "open", "fullFinalOutro", "longIntro", "longOutro", "longSection", "nonBassIntro", "nonBassOutro"]) {
    assert.ok(edge[key] > 0, `edge-режим ${key} не встретился`)
  }
  assert.ok(edge.cold / edge.total >= 0.1 && edge.cold / edge.total <= 0.3, `холодный старт ${Math.round((edge.cold / edge.total) * 100)}% (нужно 10–30%)`)
  assert.ok((edge.longIntro + edge.longOutro) / edge.total >= 0.25, `длинные края ${Math.round(((edge.longIntro + edge.longOutro) / edge.total) * 100)}%`)
  assert.ok(edge.longSection / edge.total >= 0.25, `8-тактовые секции ${Math.round((edge.longSection / edge.total) * 100)}%`)
  assert.ok(edge.nonBassIntro / edge.total >= 0.2, "intro не всегда только бас+гармония")
  assert.ok(edge.nonBassOutro / edge.total >= 0.2, "outro не всегда только бас+гармония")
})

test("v2.8 где применяется: create/build/reset через новый планировщик; дефолт/регрессия/детерминизм", () => {
  const base = createStudioProject()
  // Дефолт (night/classic/4821/20) — прежняя классическая арка; v2.9: 32 клипа, 707 событий, 20 тактов.
  assert.equal(base.clips.length, 32)
  assert.equal(compileStudioScore(base).events.length, 707)
  assert.equal(base.bars, 20)
  assert.deepEqual(sectionGroups(base).map((g) => `${g.character}${g.bars}`), ["intro2", "verse4", "chorus4", "verse4", "chorus4", "outro2"])
  // buildBaseProject без bars → новый генератор target 20; с bars:20 — то же самое.
  assert.deepEqual(buildBaseProject(base), buildBaseProject(base, { bars: 20 }))
  assert.deepEqual(buildBaseProject(base), createStudioProject(), "дефолт: buildBaseProject = createStudioProject")
  // Невалидный bars → как без bars (target 20).
  for (const bad of [3, 65, 20.5, "abc", true, {}, [], NaN, -4]) {
    assert.deepEqual(buildBaseProject(base, { bars: bad }), buildBaseProject(base), `bars ${String(bad)} → как без bars`)
  }
  // reset: classic/4821/target 20; для night — ровно дефолт; для остальных — 20 тактов, стиль/ключ/лад/темп сохранены.
  const nightReset = resetStudioProject(createStudioProject({ seed: 9, style: "night", form: "contrast" }))
  assert.deepEqual(nightReset, createStudioProject(), "reset night = дефолтная классика")
  let forestReset = setMix(createStudioProject({ seed: 19, style: "forest", form: "wave" }), { trackId: "drums", volume: 0.3, muted: true, master: 0.41 })
  forestReset = setBars(forestReset, 30)
  const fSnap = clone(forestReset)
  const resetForest = resetStudioProject(forestReset)
  assert.deepEqual(forestReset, fSnap, "reset не мутирует вход")
  assert.equal(resetForest.style, "forest")
  assert.equal(resetForest.form, "classic")
  assert.equal(resetForest.seed, 4821)
  assert.equal(resetForest.bars, 20)
  assert.equal(resetForest.key, STYLES.forest.key)
  assert.equal(resetForest.scale, STYLES.forest.scale)
  assert.equal(resetForest.bpm, STYLES.forest.bpm)
  assert.deepEqual(resetForest.mix, getMix(forestReset))
  assert.deepEqual(
    resetForest,
    buildBaseProject({ ...createStudioProject({ style: "forest" }), mix: getMix(forestReset) }, { seed: 4821, style: "forest", form: "classic", bars: 20 }),
    "reset = новая классика (seed 4821, target 20, style, mix)"
  )
  assertBaseInvariants(resetForest, { target: 20, form: "classic", tag: "reset forest v2.8" })
  // Детерминизм: один seed/style/form/target → одинаковый результат; вход не мутируется.
  const snap = clone(base)
  for (const form of ["classic", "rondo", "ballad", "cinematic", "loop", "anthem", "random"]) {
    for (const seed of [0, 4821]) {
      const a = buildBaseProject(base, { bars: 24, form, seed, style: "night" })
      const b = buildBaseProject(base, { bars: 24, form, seed, style: "night" })
      assert.deepEqual(a, b, `${form}/${seed}: детерминизм`)
      assert.deepEqual(a, buildBaseProject(base, { bars: 24, form, seed, style: "night" }), `${form}/${seed}: повторный вызов`)
    }
  }
  assert.deepEqual(base, snap, "buildBaseProject не мутирует вход")
  // buildBaseProject({bars}) без style/form/seed использует текущие стиль/форму/сид.
  const customCtx = { ...createStudioProject({ seed: 77, style: "battle", form: "rondo" }) }
  const built = buildBaseProject(customCtx, { bars: 32 })
  assert.equal(built.style, "battle")
  assert.equal(built.form, "rondo")
  assert.equal(built.seed, 77)
  assert.equal(built.bars, 32)
  assertBaseInvariants(built, { target: 32, form: "rondo", tag: "context rondo" })
  // Подмена формы только в опциях: project.form в результате = выбранная форма.
  for (const form of Object.keys(FORMS)) {
    const p = buildBaseProject(base, { form, bars: 24 })
    assert.equal(p.form, form, `form ${form} сохраняется в проекте`)
    assertBaseInvariants(p, { target: 24, form, tag: `form ${form}` })
  }
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.9: Перкуссия, Клавишные, Переходы/FX (9 дорожек)
// ────────────────────────────────────────────────────────────────────────────

const TRANSITION = ["riser", "impact", "reverse", "downlift"]

test("v2.9: 9 дорожек — палитры, section pack 9, fx-переходы, микс и конвертации", () => {
  const base = createStudioProject()
  // Дефолт night: keys есть, perc нет; fx — 6 непустых клипов-переходов.
  assert.ok(sectionGroups(base).every((g) => !g.tracks.includes("perc")), "night без perc")
  assert.ok(sectionGroups(base).filter((g) => g.character === "chorus").every((g) => g.tracks.includes("keys")), "night chorus с keys")
  const fxClips = base.clips.filter((c) => c.trackId === "fx")
  assert.equal(fxClips.length, 6)
  assert.ok(fxClips.every((c) => c.events.length > 0 && c.events.every((e) => e.kind === "fx" && TRANSITION.includes(e.fx))))

  // Все 15 стилей: палитры perc/keys, ≤8 непрерывных слоёв в припеве, fx только с событиями, riser у конца build.
  for (const style of Object.keys(STYLES)) {
    const p = createStudioProject({ seed: 4821, style })
    assert.ok(p.clips.every((c) => c.events.length > 0), `${style}: пустые клипы в основе`)
    const percOk = TRACK_STYLES.perc.includes(style)
    const keysOk = TRACK_STYLES.keys.includes(style)
    const used = new Set(p.clips.map((c) => c.trackId))
    assert.equal(used.has("perc"), percOk, `${style}: perc по палитре`)
    assert.equal(used.has("keys"), keysOk, `${style}: keys по палитре`)
    assert.ok(used.has("fx"), `${style}: fx есть`)
    const groups = sectionGroups(p)
    for (const g of groups.filter((x) => x.character === "chorus")) {
      const cont = g.tracks.filter((t) => t !== "fx")
      assert.equal(cont.length, 6 + (keysOk ? 1 : 0) + (percOk ? 1 : 0), `${style}: непрерывных слоёв в припеве`)
      assert.ok(cont.length <= 8, `${style}: >8 одновременных слоёв`)
      // impact — только на входе в припев (не после chorus→chorus); соседний припев без fx-клипа.
      const prevChar = groups[groups.indexOf(g) - 1]?.character ?? null
      assert.equal(g.tracks.includes("fx"), prevChar !== "chorus", `${style}: fx в припеве после ${prevChar}`)
    }
    for (const g of groups.filter((x) => x.character === "build")) {
      const fx = p.clips.find((c) => c.startBeat === g.startBeat && c.trackId === "fx")
      assert.ok(fx && fx.events.some((e) => e.fx === "riser"), `${style}: в build нет riser`)
      for (const e of fx.events) assert.ok(Math.abs(e.beat + e.dur - g.bars * 4) < 1e-6, `${style}: riser не у конца build`)
    }
  }

  // «Добавить секцию целиком»: 9 клипов, все непустые, nextClipId +9; в forest (без палитр) тоже.
  for (const style of ["night", "forest", "battle"]) {
    const p = setStyle(base, style)
    const res = addGeneratedSection(p, { character: "chorus", bars: 4, seed: 777, startBeat: 80 })
    assert.equal(res.clips.length, p.clips.length + 9)
    assert.equal(res.nextClipId, p.nextClipId + 9)
    const nine = res.clips.slice(-9)
    assert.deepEqual(nine.map((c) => c.trackId), TRACK_IDS)
    assert.ok(nine.every((c) => c.events.length > 0), `${style}: пустой клип в пакете`)
  }
  // Ручное добавление perc/keys/fx вне палитры (forest) — fallback-паттерны непустые.
  const forest = createStudioProject({ style: "forest" })
  for (const t of ["perc", "keys", "fx"]) {
    const r = addGeneratedClip(forest, { trackId: t, character: "build", bars: 4, seed: 5, startBeat: 12 })
    const clip = r.clips.at(-1)
    assert.equal(clip.trackId, t)
    assert.ok(clip.events.length > 0, `${t}: пустой fallback`)
  }

  // Микс: новые дорожки с defaultVolume; старый сохранённый микс без них получает дефолты.
  const dm = defaultMix()
  assert.deepEqual(Object.keys(dm.volumes).sort(), TRACK_IDS.slice().sort())
  assert.equal(dm.volumes.perc, 0.58)
  assert.equal(dm.volumes.keys, 0.64)
  assert.equal(dm.volumes.fx, 0.62)
  const oldMix = {
    ...base,
    mix: { volumes: { drums: 0.5, bass: 0.4, chords: 0.6, arp: 0.7, melody: 0.8, texture: 0.3 }, muted: ["bass"], solo: [], master: 0.9 },
  }
  const nm = normalizeStudioProject(oldMix)
  assert.equal(nm.mix.volumes.perc, 0.58)
  assert.equal(nm.mix.volumes.keys, 0.64)
  assert.equal(nm.mix.volumes.fx, 0.62)
  assert.equal(nm.mix.volumes.drums, 0.5)
  assert.deepEqual(nm.mix.muted, ["bass"])

  // Конвертации: drums↔perc, keys→arp, fx↔texture.
  const drumsClip = base.clips.find((c) => c.trackId === "drums" && c.character === "chorus")
  const toPerc = moveClip(base, drumsClip.id, { trackId: "perc", startBeat: drumsClip.startBeat })
  const pc = clipById(toPerc, drumsClip.id)
  assert.equal(pc.events.length, drumsClip.events.length)
  assert.ok(pc.events.every((e) => e.kind === "drum" && PERC_KINDS.includes(e.drum) && e.dur === 0.25))
  const toDrums = moveClip(toPerc, drumsClip.id, { trackId: "drums", startBeat: drumsClip.startBeat })
  assert.ok(clipById(toDrums, drumsClip.id).events.every((e) => DRUM_KINDS.includes(e.drum)))
  const keysClip = base.clips.find((c) => c.trackId === "keys" && c.character === "chorus")
  const toArp = moveClip(base, keysClip.id, { trackId: "arp", startBeat: keysClip.startBeat })
  assert.ok(clipById(toArp, keysClip.id).events.every((e) => e.kind === "note"))
  const fxClip = base.clips.find((c) => c.trackId === "fx" && c.character === "chorus")
  const toTex = moveClip(base, fxClip.id, { trackId: "texture", startBeat: fxClip.startBeat })
  assert.ok(clipById(toTex, fxClip.id).events.every((e) => e.kind === "fx" && FX_KINDS.includes(e.fx)))
  const texClip = base.clips.find((c) => c.trackId === "texture" && c.character === "chorus")
  const toFx = moveClip(base, texClip.id, { trackId: "fx", startBeat: texClip.startBeat })
  assert.ok(clipById(toFx, texClip.id).events.every((e) => e.kind === "fx" && FX_KINDS.includes(e.fx)))

  // Ручные события: perc по умолчанию conga/dur .25; fx в build — riser.
  let p = addGeneratedClip(base, { trackId: "perc", character: "chorus", bars: 2, seed: 1, startBeat: 20 })
  const pid = p.clips.at(-1).id
  const plen = p.clips.at(-1).events.length
  p = addEvent(p, pid, {})
  assert.equal(p.clips.find((c) => c.id === pid).events.length, plen + 1)
  assert.ok(p.clips.find((c) => c.id === pid).events.some((e) => e.beat === 0 && e.drum === "conga" && e.dur === 0.25 && e.vel === 0.7))
  let q = addGeneratedClip(base, { trackId: "fx", character: "build", bars: 2, seed: 1, startBeat: 20 })
  const qid = q.clips.at(-1).id
  q = addEvent(q, qid, {})
  assert.ok(q.clips.find((c) => c.id === qid).events.some((e) => e.beat === 0 && e.fx === "riser" && e.dur === 1.5))
  // Ручное keys: midi клампится в 48..88.
  let k = addGeneratedClip(base, { trackId: "keys", character: "chorus", bars: 2, seed: 1, startBeat: 20 })
  const kid = k.clips.at(-1).id
  k = addEvent(k, kid, { beat: 1, midi: 200, dur: 0.5 })
  const kadd = k.clips.find((c) => c.id === kid).events.filter((e) => e.beat === 1 && e.midi === 88)
  assert.ok(kadd.length >= 1, "keys midi клампится к 88")

  // v2.9: legacy-проект с riser/impact в texture остаётся валидным (normalize не удаляет).
  const legacy = clone(base)
  const tclip = legacy.clips.find((c) => c.trackId === "texture" && c.character === "chorus")
  tclip.events.push({ kind: "fx", beat: 12.5, dur: 2, fx: "riser", vel: 0.4 })
  tclip.events.sort((a, b) => a.beat - b.beat)
  tclip.generatedEvents = clone(tclip.events)
  assert.deepEqual(normalizeStudioProject(legacy), legacy, "legacy riser в texture остаётся валидным")
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.10: транспонирование (вся композиция / клипы / события) и 12 тональностей
// ────────────────────────────────────────────────────────────────────────────

const hasMidi = (e) => e && typeof e === "object" && (typeof e.midi === "number" || Array.isArray(e.midi))

function midiShifted(midi, shift) {
  const one = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(127, v + shift)) : v)
  return Array.isArray(midi) ? midi.map(one) : one(midi)
}

function shiftedEvent(src, shift) {
  if (!src || typeof src !== "object" || src.midi === undefined || src.midi === null) return src
  const nextMidi = midiShifted(src.midi, shift)
  if (JSON.stringify(nextMidi) === JSON.stringify(src.midi)) return src
  return { ...src, midi: nextMidi }
}

function changedInEvents(events, shift) {
  return (Array.isArray(events) ? events : []).reduce((n, e) => n + (JSON.stringify(shiftedEvent(e, shift)) !== JSON.stringify(e) ? 1 : 0), 0)
}

function changedInProject(project, shift) {
  return project.clips.reduce((n, c) => n + changedInEvents(c.events, shift), 0)
}

function festivalBase() {
  return createStudioProject({ seed: 4821, style: "festival", form: "classic" })
}

test("v2.10 transposeComposition: вся композиция +1/−1, все типы событий, key, generatedEvents, edited", () => {
  const timbre = { id: "my-timbre", name: "Мой фестиваль", baseStyle: "festival", patch: { brightness: 0.8, space: 0.7, bass: 0.6, punch: 0.4, shimmer: 0.9, drive: 0.2 } }
  let base = festivalBase()
  base = setCustomTimbre(base, timbre)
  base = setMix(base, { trackId: "drums", volume: 0.4, muted: true, master: 0.5 })
  const snapshot = clone(base)
  const expected = changedInProject(base, 1)
  assert.ok(expected > 200, `тональных событий достаточно: ${expected}`)
  const res = transposeComposition(base, 1)
  assert.deepEqual(base, snapshot, "вход не мутирован")
  assert.equal(res.semitones, 1)
  assert.equal(res.previousKey, "G")
  assert.equal(res.key, "G#")
  assert.equal(res.project.key, "G#")
  assert.equal(res.changed, expected, "changed = число событий с изменённым midi")
  for (const f of ["style", "scale", "bpm", "progression", "form", "seed", "bars", "nextClipId", "customTimbre", "mix", "version", "mode"]) {
    assert.deepEqual(res.project[f], base[f], `поле ${f} сохранено`)
  }
  assert.ok(res.project.customTimbre && res.project.customTimbre.id === "my-timbre")
  assert.equal(res.project.clips.length, base.clips.length)
  res.project.clips.forEach((clip, ci) => {
    const src = base.clips[ci]
    for (const f of ["id", "trackId", "startBeat", "bars", "character", "seed", "density", "variation", "edited"]) {
      assert.deepEqual(clip[f], src[f], `${clip.id}.${f} сохранён`)
    }
    assert.deepEqual(clip.events, src.events.map((e) => shiftedEvent(e, 1)), `${clip.id}: events +1`)
    assert.deepEqual(clip.generatedEvents, src.generatedEvents.map((e) => shiftedEvent(e, 1)), `${clip.id}: generatedEvents +1`)
  })
  // Все типы: бас/гармония/клавишные/арп/мелодия/chime/drone сдвинуты; drums/perc/переходы — нет.
  for (const t of ["bass", "chords", "keys", "arp", "melody", "texture"]) {
    assert.ok(res.project.clips.some((c) => c.trackId === t && c.events.some((e) => e.midi !== undefined)), `${t}: есть midi`)
  }
  for (const c of res.project.clips.filter((c) => c.trackId === "drums" || c.trackId === "perc")) {
    assert.deepEqual(c.events, clipById(base, c.id).events, `${c.trackId}: без изменений`)
  }
  for (const c of res.project.clips.filter((c) => c.trackId === "fx")) {
    assert.deepEqual(c.events, clipById(base, c.id).events, "fx-переходы без изменений")
    assert.ok(c.events.every((e) => e.midi === undefined))
  }
  const tex = res.project.clips.filter((c) => c.trackId === "texture")
  assert.ok(tex.some((c) => c.events.some((e) => e.fx === "chime" && e.midi !== undefined)), "chime сдвинут")
  assert.ok(tex.some((c) => c.events.some((e) => e.fx === "drone" && e.midi !== undefined)), "drone сдвинут")
  assert.ok(tex.some((c) => c.events.some((e) => e.fx === "air" && e.midi === undefined)), "air без midi остаётся")
  // compileStudioScore играет новые midi; key новый; beat/vel/порядок те же.
  const oldScore = compileStudioScore(base)
  const newScore = compileStudioScore(res.project)
  assert.equal(newScore.key, "G#")
  assert.equal(newScore.events.length, oldScore.events.length)
  assert.deepEqual(newScore.events, oldScore.events.map((e) => shiftedEvent(e, 1)))
  // Повторный +1 и −1: G→G#→A→G#→G; midi возвращаются.
  const up2 = transposeComposition(res.project, 1)
  assert.equal(up2.key, "A")
  assert.equal(up2.previousKey, "G#")
  assert.equal(up2.changed, changedInProject(res.project, 1))
  const down1 = transposeComposition(up2.project, -1)
  assert.equal(down1.key, "G#")
  const down2 = transposeComposition(down1.project, -1)
  assert.equal(down2.key, "G")
  assert.equal(down2.previousKey, "G#")
  assert.deepEqual(down2.project, base, "roundtrip +1+1−1−1 возвращает исходный проект")
  // A → A# → A на night-дефолте.
  const night = createStudioProject()
  const n1 = transposeComposition(night, 1)
  const n2 = transposeComposition(n1.project, -1)
  assert.equal(n1.previousKey, "A")
  assert.equal(n1.key, "A#")
  assert.equal(n1.project.key, "A#")
  assert.equal(n1.changed, changedInProject(night, 1))
  assert.equal(n2.key, "A")
  assert.deepEqual(n2.project, night)
  // −1, trunc (2.9 → 2), key по модулю.
  assert.equal(transposeComposition(base, -1).key, "F#")
  const tr = transposeComposition(base, 2.9)
  assert.equal(tr.semitones, 2)
  assert.equal(tr.key, "A")
  assert.deepEqual(tr.project.clips, transposeComposition(base, 2).project.clips)
  // invalid semitones → клон, changed 0, key не меняется.
  for (const bad of [0, NaN, undefined, null, "abc", Infinity, true, {}, []]) {
    const r = transposeComposition(base, bad)
    assert.equal(r.changed, 0, `semitones ${String(bad)}: changed 0`)
    assert.equal(r.semitones, 0)
    assert.equal(r.key, "G")
    assert.equal(r.previousKey, "G")
    assert.equal(r.project.key, "G")
    assert.deepEqual(r.project, base)
    assert.notEqual(r.project, base)
  }
  assert.throws(() => transposeComposition(null, 1), TypeError)
  assert.throws(() => transposeComposition("x", 1), TypeError)
  assert.throws(() => transposeComposition([], 1), TypeError)
})

test("v2.10 transposeComposition: clamp 0..127, массивы midi, add/regenerate/section/restore/reset после сдвига", () => {
  // --- clamp + массивы midi на синтетическом одно-клиповом проекте ---
  const mini = clone(festivalBase())
  const clip = mini.clips.find((c) => c.trackId === "texture" && c.character === "chorus")
  const synth = [
    { kind: "note", beat: 0, dur: 0.25, midi: 0, vel: 0.7 },
    { kind: "note", beat: 0.5, dur: 0.25, midi: 127, vel: 0.7 },
    { kind: "note", beat: 1, dur: 0.25, midi: 126, vel: 0.7 },
    { kind: "fx", beat: 1.5, dur: 1, fx: "chime", midi: [0, 63, 125, 999], vel: 0.5 },
    { kind: "fx", beat: 2, dur: 1, fx: "chime", midi: [], vel: 0.5 },
    { kind: "fx", beat: 3, dur: 1, fx: "drone", midi: 127, vel: 0.5 },
    { kind: "fx", beat: 4, dur: 1, fx: "impact", vel: 0.6 },
    { kind: "drum", beat: 5, drum: "kick", vel: 0.8 },
  ]
  clip.events = clone(synth)
  clip.generatedEvents = clone(synth)
  clip.edited = true
  mini.clips = [clip]
  const miniSnap = clone(mini)
  const r = transposeComposition(mini, 5)
  assert.deepEqual(mini, miniSnap, "вход не мутирован")
  assert.equal(r.semitones, 5)
  assert.equal(r.previousKey, "G")
  assert.equal(r.key, "C")
  assert.equal(r.changed, 3, "изменены: 0→5, 126→127, массив; 127/[]/без midi — нет")
  const out = r.project.clips[0]
  assert.deepEqual(out.events, [
    { kind: "note", beat: 0, dur: 0.25, midi: 5, vel: 0.7 },
    { kind: "note", beat: 0.5, dur: 0.25, midi: 127, vel: 0.7 },
    { kind: "note", beat: 1, dur: 0.25, midi: 127, vel: 0.7 },
    { kind: "fx", beat: 1.5, dur: 1, fx: "chime", midi: [5, 68, 127, 127], vel: 0.5 },
    { kind: "fx", beat: 2, dur: 1, fx: "chime", midi: [], vel: 0.5 },
    { kind: "fx", beat: 3, dur: 1, fx: "drone", midi: 127, vel: 0.5 },
    { kind: "fx", beat: 4, dur: 1, fx: "impact", vel: 0.6 },
    { kind: "drum", beat: 5, drum: "kick", vel: 0.8 },
  ])
  assert.deepEqual(out.generatedEvents, out.events, "generatedEvents сдвинут идентично")
  assert.equal(out.edited, true, "edited не меняется")
  // clamp вниз: 2→0 (changed), 0→0 (не changed); G −5 → D.
  const mini2 = clone(mini)
  mini2.clips[0].events = [
    { kind: "note", beat: 0, dur: 0.25, midi: 2, vel: 0.7 },
    { kind: "note", beat: 1, dur: 0.25, midi: 0, vel: 0.7 },
  ]
  mini2.clips[0].generatedEvents = clone(mini2.clips[0].events)
  const d2 = transposeComposition(mini2, -5)
  assert.deepEqual(d2.project.clips[0].events.map((e) => e.midi), [0, 0])
  assert.equal(d2.changed, 1)
  assert.equal(d2.key, "D")
  // G −10 → A (по модулю 12), midi 0 → 0 (clamp), 5 → 0? 5−10=−5→0; 9→0? 9−10=−1→0; 15→5.
  const mini3 = clone(mini)
  mini3.clips[0].events = [
    { kind: "note", beat: 0, dur: 0.25, midi: 5, vel: 0.7 },
    { kind: "note", beat: 1, dur: 0.25, midi: 15, vel: 0.7 },
  ]
  mini3.clips[0].generatedEvents = clone(mini3.clips[0].events)
  const d3 = transposeComposition(mini3, -10)
  assert.deepEqual(d3.project.clips[0].events.map((e) => e.midi), [0, 5])
  assert.equal(d3.changed, 2)
  assert.equal(d3.key, "A")
  // key по модулю: +13 = +1 по тональности, но midi +13; key G→G#.
  const plus13 = transposeComposition(mini, 13)
  assert.equal(plus13.key, "G#")
  assert.equal(plus13.previousKey, "G")

  // --- Консистентность после whole-comp: orig G → up A (+2) ---
  const orig = festivalBase()
  const up = transposeComposition(orig, 2)
  assert.equal(up.key, "A")
  const opts = { trackId: "melody", character: "chorus", bars: 2, seed: 11, density: 0.62, variation: 0.45, startBeat: 20 }
  const added = addGeneratedClip(up.project, opts)
  const newClip = added.clips.at(-1)
  const newPreview = generateClipPreview(up.project, opts).events
  const oldPreview = generateClipPreview(orig, opts).events
  assert.deepEqual(newClip.events, newPreview, "addGeneratedClip — в новой тональности")
  assert.deepEqual(newPreview.map((e) => e.midi), oldPreview.map((e) => e.midi + 2), "мелодия в A = мелодия в G + 2")
  assert.notDeepEqual(newClip.events, oldPreview, "не в старой тональности")
  // regenerateClip — в новой тональности.
  const melClip = up.project.clips.find((c) => c.trackId === "melody" && c.character === "chorus")
  const regenOpts = { trackId: "melody", character: melClip.character, bars: melClip.bars, seed: 999, density: melClip.density, variation: melClip.variation }
  const regenProject = regenerateClip(up.project, melClip.id, { seed: 999 })
  const regenClip = clipById(regenProject, melClip.id)
  const regenNew = generateClipPreview(up.project, regenOpts).events
  const regenOld = generateClipPreview(orig, regenOpts).events
  assert.equal(regenProject.key, "A")
  assert.deepEqual(regenClip.events, regenNew, "regenerateClip — новый ключ")
  assert.deepEqual(regenClip.generatedEvents, regenNew)
  assert.deepEqual(regenNew.map((e) => e.midi), regenOld.map((e) => e.midi + 2), "регенерация в A = в G + 2")
  assert.equal(regenClip.edited, false)
  // addGeneratedSection — 9 клипов в новой тональности.
  const sec = addGeneratedSection(up.project, { character: "chorus", bars: 2, seed: 77, startBeat: 24 })
  const nine = sec.clips.slice(-9)
  assert.equal(nine.length, 9)
  assert.equal(sec.nextClipId, up.project.nextClipId + 9)
  assert.equal(sec.key, "A")
  for (const c of nine) {
    const expected = generateClipPreview(up.project, { trackId: c.trackId, character: "chorus", bars: 2, seed: 77, density: c.density, variation: c.variation }).events
    assert.deepEqual(c.events, expected, `${c.trackId}: новая тональность`)
    assert.ok(c.events.length > 0)
  }
  const secMel = nine.find((c) => c.trackId === "melody")
  const secOld = generateClipPreview(orig, { trackId: "melody", character: "chorus", bars: 2, seed: 77, density: secMel.density, variation: secMel.variation }).events
  assert.deepEqual(secMel.events.map((e) => e.midi), secOld.map((e) => e.midi + 2))
  // «Сбросить события» после whole-comp возвращает сдвинутый generatedEvents (новая тональность).
  const targetClip = up.project.clips.find((c) => c.trackId === "melody" && c.character === "chorus")
  const editedAfter = updateEvent(up.project, targetClip.id, 0, { vel: 0.5 })
  const restored = restoreClipEvents(editedAfter, targetClip.id)
  assert.equal(clipById(restored, targetClip.id).edited, false)
  assert.deepEqual(clipById(restored, targetClip.id).events, targetClip.generatedEvents, "restore = сдвинутый generated")
  assert.deepEqual(restored, up.project, "restore после whole-comp = транспонированный проект")
  assert.equal(restored.key, "A")
  assert.notDeepEqual(clipById(restored, targetClip.id).events, clipById(orig, targetClip.id).events, "не исходная тональность")
  // reset после whole-comp — сброс к стилю (G), классика, 20 тактов.
  const rst = resetStudioProject(up.project)
  assert.equal(rst.key, "G")
  assert.equal(rst.form, "classic")
  assert.equal(rst.bars, 20)
  assert.deepEqual(rst, createStudioProject({ style: "festival" }), "reset = свежая основа стиля")
  assertStudioProject(rst, "reset after transpose")
})

test("v2.10 transposeClips: выбранные клипы, только events, generated нет, edited, key не меняется", () => {
  const base = festivalBase()
  const snapshot = clone(base)
  const melody = base.clips.find((c) => c.trackId === "melody" && c.character === "chorus")
  const keysClip = base.clips.find((c) => c.trackId === "keys")
  const drumsClip = base.clips.find((c) => c.trackId === "drums" && c.character === "chorus")
  const percClip = base.clips.find((c) => c.trackId === "perc" && c.character === "chorus")
  const fxClip = base.clips.find((c) => c.trackId === "fx" && c.character === "chorus")
  const textureClip = base.clips.find((c) => c.trackId === "texture" && c.character === "chorus")
  assert.ok(melody && keysClip && drumsClip && percClip && fxClip && textureClip)
  assert.ok(melody.events.length > 0 && melody.events.every((e) => typeof e.midi === "number"))

  // 1) один клип (строкой): events +1, generatedEvents нет, edited=true, key тот же.
  const one = transposeClips(base, melody.id, 1)
  assert.deepEqual(base, snapshot, "вход не мутирован")
  assert.equal(one.semitones, 1)
  assert.deepEqual(one.clipIds, [melody.id])
  assert.equal(one.project.key, "G")
  assert.equal(one.changed, melody.events.length)
  const moved = clipById(one.project, melody.id)
  assert.equal(moved.edited, true)
  assert.deepEqual(moved.events, melody.events.map((e) => shiftedEvent(e, 1)))
  assert.deepEqual(moved.generatedEvents, melody.generatedEvents, "generatedEvents не сдвинут")
  assert.equal(moved.generatedEvents[0].midi, melody.events[0].midi)
  for (const c of one.project.clips) if (c.id !== melody.id) assert.deepEqual(c, clipById(base, c.id), "остальные клипы не тронуты")

  // 2) несколько: mixed (melody, keys, texture — тональные; drums, perc, fx — нет), дубли/неизвестные игнорируются.
  const ids = [melody.id, keysClip.id, drumsClip.id, percClip.id, fxClip.id, textureClip.id, "nope", melody.id]
  const multi = transposeClips(base, ids, -1)
  assert.deepEqual(multi.clipIds, [melody.id, keysClip.id, drumsClip.id, percClip.id, fxClip.id, textureClip.id], "уникальные существующие id в порядке входа")
  assert.equal(multi.project.key, "G")
  assert.equal(multi.semitones, -1)
  const expectedChanged = changedInEvents(melody.events, -1) + changedInEvents(keysClip.events, -1) + changedInEvents(textureClip.events, -1)
  assert.equal(multi.changed, expectedChanged)
  for (const id of [melody.id, keysClip.id, textureClip.id]) {
    const c = clipById(multi.project, id)
    const src = clipById(base, id)
    assert.equal(c.edited, true, `${id}: edited=true (изменён)`)
    assert.deepEqual(c.events, src.events.map((e) => shiftedEvent(e, -1)), `${id}: events −1`)
    assert.deepEqual(c.generatedEvents, src.generatedEvents, `${id}: generatedEvents исходный`)
  }
  for (const id of [drumsClip.id, percClip.id, fxClip.id]) {
    const c = clipById(multi.project, id)
    const src = clipById(base, id)
    assert.equal(c.edited, src.edited, `${id}: unpitched → edited не меняется`)
    assert.deepEqual(c.events, src.events, `${id}: без изменений`)
    assert.deepEqual(c.generatedEvents, src.generatedEvents)
  }
  for (const c of multi.project.clips) if (!multi.clipIds.includes(c.id)) assert.deepEqual(c, clipById(base, c.id), "невыбранные не тронуты")
  for (const f of ["key", "style", "scale", "bpm", "progression", "form", "seed", "bars", "nextClipId", "customTimbre", "mix"]) {
    assert.deepEqual(multi.project[f], base[f], `поле ${f} сохранено`)
  }

  // 3) drums-only / fx-only / perc-only → changed 0, клон без изменений.
  for (const [id, label] of [[drumsClip.id, "drums"], [fxClip.id, "fx"], [percClip.id, "perc"]]) {
    const r = transposeClips(base, [id], 3)
    assert.equal(r.changed, 0, `${label}: changed 0`)
    assert.equal(r.semitones, 3)
    assert.deepEqual(r.clipIds, [id])
    assert.deepEqual(r.project, base, `${label}: проект без изменений`)
    assert.notEqual(r.project, base)
  }

  // 4) повтор +1: events сдвигаются дальше (на +2), generatedEvents — исходный, edited=true.
  const twice = transposeClips(one.project, [melody.id], 1)
  assert.equal(twice.changed, changedInEvents(melody.events, 2))
  const c2 = clipById(twice.project, melody.id)
  assert.deepEqual(c2.events, melody.events.map((e) => shiftedEvent(e, 2)))
  assert.deepEqual(c2.generatedEvents, melody.generatedEvents)
  assert.equal(c2.edited, true)

  // 5) restore возвращает исходный (несдвинутый) generated; key не менялся.
  const restored = restoreClipEvents(one.project, melody.id)
  assert.equal(clipById(restored, melody.id).edited, false)
  assert.deepEqual(clipById(restored, melody.id).events, melody.generatedEvents)
  assert.deepEqual(clipById(restored, melody.id).generatedEvents, melody.generatedEvents)
  assert.equal(restored.key, "G")
  assert.deepEqual(restored, base, "restore после clip-transpose возвращает исходный проект")

  // 6) edited: у уже отредактированного клипа без midi edited сохраняется; тональный остаётся edited=true.
  const ebase = updateEvent(base, melody.id, 0, { vel: 0.5 })
  assert.equal(clipById(ebase, melody.id).edited, true)
  const onlyDrums = transposeClips(ebase, [drumsClip.id], 1)
  assert.equal(onlyDrums.changed, 0)
  assert.equal(clipById(onlyDrums.project, drumsClip.id).edited, false, "drums edited не меняется")
  assert.equal(clipById(onlyDrums.project, melody.id).edited, true, "невыбранный edited сохраняется")
  const editedMelody = transposeClips(ebase, [melody.id], 1)
  assert.equal(editedMelody.changed, changedInEvents(clipById(ebase, melody.id).events, 1))
  assert.equal(clipById(editedMelody.project, melody.id).edited, true)
  assert.deepEqual(clipById(editedMelody.project, melody.id).generatedEvents, melody.generatedEvents, "generated — исходный снимок")

  // 7) invalid: пусто/мусор/неизвестные → клон, changed 0; semitones 0/NaN → клон.
  for (const bad of [[], ["nope"], null, undefined, "nope", [42, null], {}, 42]) {
    const r = transposeClips(base, bad, 2)
    assert.equal(r.changed, 0)
    assert.deepEqual(r.clipIds, [])
    assert.equal(r.semitones, 2)
    assert.deepEqual(r.project, base)
  }
  for (const s of [0, NaN, "abc", null, undefined, Infinity]) {
    const r = transposeClips(base, [melody.id], s)
    assert.equal(r.changed, 0)
    assert.equal(r.semitones, 0)
    assert.deepEqual(r.project, base)
    assert.deepEqual(r.clipIds, [melody.id])
  }
  assert.throws(() => transposeClips(null, [melody.id], 1), TypeError)
  assert.throws(() => transposeClips("x", melody.id, 1), TypeError)
  // строка-одиночный id
  const strRes = transposeClips(base, melody.id, 1)
  assert.deepEqual(strRes.clipIds, [melody.id])
  assert.equal(strRes.changed, melody.events.length)
})

test("v2.10 transposeEvents: выбранные события, порядок/индексы, generated нет, unpitched, массивы", () => {
  const base = festivalBase()
  const snapshot = clone(base)
  const melody = base.clips.find((c) => c.trackId === "melody" && c.character === "chorus")
  const textureClip = base.clips.find((c) => c.trackId === "texture" && c.character === "chorus")
  const drumsClip = base.clips.find((c) => c.trackId === "drums" && c.character === "chorus")
  const fxClip = base.clips.find((c) => c.trackId === "fx" && c.character === "chorus")
  assert.ok(melody && textureClip && drumsClip && fxClip)
  assert.ok(melody.events.length >= 6)
  assert.ok(melody.events.every((e) => typeof e.midi === "number"))

  // 1) один индекс: меняется только выбранное событие; порядок/индексы те же.
  const one = transposeEvents(base, melody.id, [0], 1)
  assert.deepEqual(base, snapshot, "вход не мутирован")
  assert.equal(one.semitones, 1)
  assert.deepEqual(one.indexes, [0])
  assert.equal(one.changed, 1)
  assert.equal(one.project.key, "G")
  const c1 = clipById(one.project, melody.id)
  assert.equal(c1.edited, true)
  assert.deepEqual(c1.events, melody.events.map((e, i) => (i === 0 ? shiftedEvent(e, 1) : e)), "только выбранное событие")
  assert.equal(c1.events.length, melody.events.length)
  assert.deepEqual(c1.events.map((e) => e.beat), melody.events.map((e) => e.beat), "порядок/индексы не изменились")
  assert.deepEqual(c1.generatedEvents, melody.generatedEvents, "generatedEvents не тронут")
  for (const c of one.project.clips) if (c.id !== melody.id) assert.deepEqual(c, clipById(base, c.id), "другие клипы не тронуты")

  // 2) несколько индексов + дубли/невалидные: валидные уникальные в порядке входа [1,3,5].
  const multi = transposeEvents(base, melody.id, [1, 3, 3, -1, 999, "5", 1.5, null, "abc"], -1)
  assert.deepEqual(multi.indexes, [1, 3, 5])
  assert.equal(multi.changed, 3)
  assert.equal(multi.project.key, "G")
  assert.deepEqual(multi.indexes, [...multi.indexes].sort((a, b) => a - b), "порядок индексов сохранён")
  const cm = clipById(multi.project, melody.id)
  assert.deepEqual(cm.events, melody.events.map((e, i) => ([1, 3, 5].includes(i) ? shiftedEvent(e, -1) : e)))
  assert.deepEqual(cm.generatedEvents, melody.generatedEvents)
  assert.equal(cm.edited, true)
  assert.deepEqual(cm.events.map((e) => e.beat), melody.events.map((e) => e.beat), "порядок/индексы")

  // 3) смешанные: texture — air (без midi) + chime (midi) + drone (midi); air пропускаются.
  const airIdxs = textureClip.events.map((e, i) => (e.fx === "air" ? i : -1)).filter((i) => i >= 0)
  const chimeIdxs = textureClip.events.map((e, i) => (e.fx === "chime" && e.midi !== undefined ? i : -1)).filter((i) => i >= 0).slice(0, 2)
  const droneIdx = textureClip.events.findIndex((e) => e.fx === "drone")
  assert.ok(airIdxs.length >= 1 && chimeIdxs.length >= 1 && droneIdx >= 0)
  const mixedIdx = [...airIdxs, ...chimeIdxs, droneIdx]
  const mixed = transposeEvents(base, textureClip.id, mixedIdx, 2)
  assert.deepEqual(mixed.indexes, mixedIdx)
  assert.equal(mixed.changed, chimeIdxs.length + 1, "air без midi пропущены; chime/drone сдвинуты")
  const t2 = clipById(mixed.project, textureClip.id)
  assert.deepEqual(t2.events, textureClip.events.map((e, i) => (mixedIdx.includes(i) && e.midi !== undefined ? shiftedEvent(e, 2) : e)), "только выбранные тональные события")
  assert.deepEqual(t2.generatedEvents, textureClip.generatedEvents)
  assert.equal(t2.edited, true)
  assert.equal(mixed.project.key, "G")

  // 4) только unpitched: drums / fx → changed 0, edited не меняется, проект равен base.
  const drumsIdxs = drumsClip.events.map((e, i) => i).slice(0, 3)
  const rd = transposeEvents(base, drumsClip.id, drumsIdxs, 1)
  assert.equal(rd.changed, 0)
  assert.equal(rd.semitones, 1)
  assert.deepEqual(rd.indexes, drumsIdxs)
  assert.deepEqual(rd.project, base, "drums: проект без изменений")
  assert.equal(clipById(rd.project, drumsClip.id).edited, drumsClip.edited)
  const fxIdxs = fxClip.events.map((e, i) => i)
  const rf = transposeEvents(base, fxClip.id, fxIdxs, 1)
  assert.equal(rf.changed, 0)
  assert.deepEqual(rf.project, base, "fx-переходы: проект без изменений")
  // ранее отредактированный drums-клип: edited=true сохраняется при changed 0.
  const ebase = updateEvent(base, drumsClip.id, 0, { vel: 0.5 })
  const rde = transposeEvents(ebase, drumsClip.id, [0], 1)
  assert.equal(rde.changed, 0)
  assert.equal(clipById(rde.project, drumsClip.id).edited, true)

  // 5) повтор +1 на тот же индекс: сдвиг накапливается; generatedEvents — исходный.
  const twice = transposeEvents(one.project, melody.id, [0], 1)
  assert.equal(twice.changed, 1)
  assert.deepEqual(clipById(twice.project, melody.id).events, melody.events.map((e, i) => (i === 0 ? shiftedEvent(e, 2) : e)))
  assert.deepEqual(clipById(twice.project, melody.id).generatedEvents, melody.generatedEvents)

  // 6) restore возвращает исходный клип; key не менялся.
  const restored = restoreClipEvents(multi.project, melody.id)
  assert.equal(clipById(restored, melody.id).edited, false)
  assert.deepEqual(clipById(restored, melody.id).events, melody.generatedEvents)
  assert.equal(restored.key, "G")
  assert.deepEqual(restored, base, "restore после event-transpose возвращает исходный проект")

  // 7) invalid: неизвестный клип, пустые/мусорные индексы, invalid semitones.
  for (const [clipId, idxs] of [[null, [0]], [undefined, [0]], ["nope", [0]], [42, [0]]]) {
    const r = transposeEvents(base, clipId, idxs, 1)
    assert.equal(r.changed, 0)
    assert.equal(r.semitones, 1)
    assert.deepEqual(r.indexes, [])
    assert.deepEqual(r.project, base)
  }
  for (const bad of [[], null, undefined, ["abc"], [-1], [9999], [1.5], {}]) {
    const r = transposeEvents(base, melody.id, bad, 2)
    assert.equal(r.changed, 0)
    assert.equal(r.semitones, 2)
    assert.deepEqual(r.indexes, [])
    assert.deepEqual(r.project, base)
  }
  for (const s of [0, NaN, "abc", null, undefined, Infinity]) {
    const r = transposeEvents(base, melody.id, [0], s)
    assert.equal(r.changed, 0)
    assert.equal(r.semitones, 0)
    assert.deepEqual(r.indexes, [0])
    assert.deepEqual(r.project, base)
  }
  assert.throws(() => transposeEvents(null, melody.id, [0], 1), TypeError)
  assert.throws(() => transposeEvents("x", melody.id, [0], 1), TypeError)

  // 8) массивы midi: событие с midi-массивом в texture; сдвигается только оно, generated — нет.
  const arrEvent = { kind: "fx", beat: 7.5, dur: 1, fx: "chime", midi: [60, 64, 127], vel: 0.5 }
  const withArr = clone(base)
  const tc = clipById(withArr, textureClip.id)
  tc.events.push(clone(arrEvent))
  tc.generatedEvents.push(clone(arrEvent))
  tc.edited = false
  const idxArr = tc.events.length - 1
  const rArr = transposeEvents(withArr, textureClip.id, [idxArr], 2)
  assert.equal(rArr.changed, 1)
  assert.deepEqual(clipById(rArr.project, textureClip.id).events[idxArr], { ...arrEvent, midi: [62, 66, 127] }, "массив midi сдвинут с clamp")
  assert.deepEqual(clipById(rArr.project, textureClip.id).generatedEvents[idxArr].midi, [60, 64, 127], "generated массив не тронут")
  assert.equal(clipById(rArr.project, textureClip.id).edited, true)
})

test("clip audition starts from the playhead inside the clip", () => {
  const clip = { startBeat: 8, bars: 2 }
  assert.equal(clipAuditionStartBeat(clip, 0), 0, "playhead до клипа — с начала")
  assert.equal(clipAuditionStartBeat(clip, 8), 0, "в самом начале клипа")
  assert.equal(clipAuditionStartBeat(clip, 9.5), 1.5, "слайдер внутри клипа задаёт старт")
  assert.equal(clipAuditionStartBeat(clip, 15.75), 7.75, "позиция ближе к концу")
  assert.equal(clipAuditionStartBeat(clip, 16), 0, "ровно на конце — с начала по циклу")
  assert.equal(clipAuditionStartBeat(clip, 20), 0, "playhead после клипа — с начала")
  assert.equal(clipAuditionStartBeat(null, 9), 0)
})

test("v2.10 studio: KEYS 12 / shiftKey, normalizeStudioProject и compile с диезами, customTimbre", () => {
  assert.equal(Object.keys(KEYS).length, 12)
  assert.equal(shiftKey("A", 1), "A#")
  assert.equal(shiftKey("B", 1), "C")
  assert.equal(shiftKey("C", -1), "B")
  assert.equal(shiftKey("F#", 1), "G")
  assert.equal(shiftKey("nope", 1), null)
  const base = createStudioProject()
  assert.equal(base.key, "A")
  for (const key of ["C#", "D#", "F#", "G#", "A#"]) {
    const raw = clone(base)
    raw.key = key
    const norm = normalizeStudioProject(raw)
    assert.equal(norm.key, key, `${key}: normalizeStudioProject принимает диез`)
    assert.deepEqual(norm, raw, `${key}: roundtrip`)
    assert.equal(compileStudioScore(norm).key, key)
    assertStudioProject(norm, `sharp key ${key}`)
  }
  const bad = clone(base)
  bad.key = "H"
  assert.equal(normalizeStudioProject(bad).key, "A", "невалидный ключ → style.key")
  // Сдвинутый проект с диезом проходит roundtrip и играет новые midi.
  const up = transposeComposition(base, 1)
  assert.equal(up.project.key, "A#")
  assert.deepEqual(normalizeStudioProject(up.project), up.project, "сдвинутый проект проходит roundtrip")
  assert.equal(compileStudioScore(up.project).key, "A#")
  assert.notDeepEqual(compileStudioScore(up.project).events, compileStudioScore(base).events)
  // buildBaseProject берёт key стиля (натуральный), не key проекта.
  const built = buildBaseProject(up.project, { seed: 4821, style: "night", form: "classic" })
  assert.equal(built.key, "A")
  // customTimbre + диез: key сохраняется, roundtrip валиден.
  const timbre = { id: "t-sharp", name: "Диезный тембр", baseStyle: "festival", patch: { brightness: 0.7, space: 0.6, bass: 0.5, punch: 0.4, shimmer: 0.8, drive: 0.3 } }
  const custom = setCustomTimbre(festivalBase(), timbre)
  const ct = transposeComposition(custom, 1)
  assert.equal(ct.project.key, "G#")
  assert.equal(ct.project.style, "festival")
  assert.deepEqual(ct.project.customTimbre, custom.customTimbre)
  assert.deepEqual(normalizeStudioProject(ct.project), ct.project, "customTimbre + диез roundtrip")
  assertStudioProject(ct.project, "custom + sharp")
  // Крайние сдвиги: keys могут выйти за 48..88 (clamp 0..127) — normalize не откатывает.
  const up12 = transposeComposition(base, 12)
  assert.equal(up12.project.key, "A")
  assert.deepEqual(normalizeStudioProject(up12.project), up12.project, "octave-shift keys проходит roundtrip")
  assert.ok(compileStudioScore(up12.project).events.some((e) => e.track === "keys" && e.midi > 88), "keys после +12 могут быть >88")
})
