/**
 * v2.11: файл композиции «Песочницы» `.gstudio.json` — проект, ui-снимок,
 * «Мои тембры», строгая валидация и ошибки импорта.
 *
 * Запуск из корня сайта: `node --test` (или `node --test tests/studio-project-file.test.mjs`).
 */
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

import {
  STYLES,
  KEYS,
  SCALES,
  FORMS,
  SECTION_TYPES,
  TRACK_IDS,
  defaultMix,
} from "../assets/js/daw/generator.js"
import {
  createStudioProject,
  normalizeStudioProject,
  clearStudioClips,
  addGeneratedClip,
  removeClip,
  updateEvent,
  addEvent,
  clearClipEvents,
  restoreClipEvents,
  setMix,
  getMix,
  setCustomTimbre,
  normalizeCustomTimbre,
  transposeComposition,
  compileStudioScore,
} from "../assets/js/studio/model.js"
import * as PF from "../assets/js/studio/project-file.js"

const clone = (value) => JSON.parse(JSON.stringify(value))
const FIXED = "2026-12-20T13:30:00.000Z"
const TIMBRE_A = {
  id: "my-timbre-a",
  name: "Мой космос",
  baseStyle: "cosmos",
  patch: { brightness: 0.8, space: 0.7, bass: 0.6, punch: 0.4, shimmer: 0.9, drive: 0.2 },
}
const TIMBRE_B = {
  id: "my-timbre-b",
  name: "Мой фестиваль",
  baseStyle: "festival",
  patch: { brightness: 0.3, space: 0.4, bass: 0.5, punch: 0.7, shimmer: 0.6, drive: 0.8 },
}
const TIMBRE_PATCH_KEYS = ["brightness", "space", "bass", "punch", "shimmer", "drive"]
const fullPatch = (v = 0.5) => Object.fromEntries(TIMBRE_PATCH_KEYS.map((k) => [k, v]))
const timbre = (id, extra = {}) => ({ id, name: `Тембр ${id}`, baseStyle: "night", patch: fullPatch(), ...extra })

const makeEnvelope = (project, options = {}) =>
  PF.buildCompositionFile(project, { exportedAt: FIXED, appVersion: PF.COMPOSITION_APP_VERSION, ...options })

function expectFail(result, code, pattern) {
  assert.equal(result.ok, false, `ожидалась ошибка ${code}`)
  assert.equal(result.code, code)
  assert.equal(typeof result.error, "string")
  assert.ok(result.error.length > 5, "русское сообщение об ошибке")
  if (pattern) assert.match(result.error, pattern)
  assert.equal(result.project, undefined)
}

/** Взять чистый envelope по умолчанию и применить мутацию (clone → mutate → parse object). */
function mutateEnvelope(mutator, project = null, options = {}) {
  const env = clone(makeEnvelope(project || createStudioProject(), options))
  mutator(env)
  return PF.parseCompositionFile(env)
}

const clipOf = (env, trackId, character = null) =>
  env.project.clips.find((c) => c.trackId === trackId && (character === null || c.character === character))

// ────────────────────────────────────────────────────────────────────────────
//  Константы, экспорты, чистота модуля
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 константы и экспорты; project-file.js — чистый ESM без DOM/Node/хранилищ/timbre-builder", () => {
  assert.equal(PF.COMPOSITION_FILE_FORMAT, "iteration8.generative-studio.composition")
  assert.equal(PF.COMPOSITION_SCHEMA_VERSION, 1)
  assert.equal(PF.COMPOSITION_KIND, "studio")
  assert.equal(PF.COMPOSITION_APP_VERSION, "v2.11")
  assert.equal(PF.COMPOSITION_FILE_EXT, ".gstudio.json")
  assert.equal(PF.MAX_COMPOSITION_FILE_BYTES, 8 * 1024 * 1024)
  for (const name of ["compositionFileName", "buildCompositionFile", "stringifyCompositionFile", "parseCompositionFile"]) {
    assert.equal(typeof PF[name], "function", `экспорт ${name}`)
  }
  const here = dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(join(here, "..", "assets", "js", "studio", "project-file.js"), "utf8")
  const imports = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1])
  assert.deepEqual(imports.slice().sort(), ["../daw/generator.js", "./model.js"], "только чистые относительные импорты")
  for (const specifier of imports) {
    assert.ok(specifier.startsWith("./") || specifier.startsWith("../"), `импорт ${specifier}`)
    assert.ok(specifier.endsWith(".js"))
  }
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
  for (const banned of ["document.", "window.", "localStorage", "sessionStorage", "require(", "process.", "fetch(", "XMLHttpRequest", "node:", "import(", "timbre-builder", "Blob(", "URL.createObjectURL"]) {
    assert.ok(!code.includes(banned), `найдено «${banned}» — модуль должен быть чистым и Node-тестируемым`)
  }
  assert.ok(!/\bfrom\s+["'](?!\.)/.test(source), "bare-импорты запрещены")
})

test("v2.11 compositionFileName: безопасный slug [a-z0-9-], стиль и seed", () => {
  assert.equal(PF.compositionFileName(createStudioProject()), "gstudio_sandbox-night-4821.gstudio.json")
  assert.equal(PF.compositionFileName({ style: "cosmos", seed: 777 }), "gstudio_sandbox-cosmos-777.gstudio.json")
  assert.equal(PF.compositionFileName({ style: "My Style!", seed: 42 }), "gstudio_sandbox-my-style-42.gstudio.json")
  assert.equal(PF.compositionFileName({ style: "  ", seed: 42 }), "gstudio_sandbox-night-42.gstudio.json")
  assert.equal(PF.compositionFileName({ style: "night", seed: -5 }), "gstudio_sandbox-night-0.gstudio.json")
  assert.equal(PF.compositionFileName({ style: "night", seed: 1000000 }), "gstudio_sandbox-night-999999.gstudio.json")
  assert.equal(PF.compositionFileName({ style: "night", seed: 12.9 }), "gstudio_sandbox-night-12.gstudio.json")
  assert.equal(PF.compositionFileName({ style: "night", seed: "77" }), "gstudio_sandbox-night-77.gstudio.json")
  for (const p of [{ style: "Night!@#", seed: 1 }, { style: "РОК", seed: 2 }, {}]) {
    const name = PF.compositionFileName(p)
    assert.match(name, /^gstudio_sandbox-[a-z0-9-]+-\d+\.gstudio\.json$/, name)
    assert.doesNotMatch(name, /svobodnaya/i)
  }
  assert.equal(PF.compositionFileName({ style: "night", seed: 4821 }).endsWith(".gstudio.json"), true)
})

// ────────────────────────────────────────────────────────────────────────────
//  build / stringify / метаданные / неизменность входа
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 buildCompositionFile: метаданные, нормализованный project, ui по умолчанию, pretty JSON, вход не мутируется", () => {
  const project = createStudioProject()
  const snapshot = clone(project)
  const env = PF.buildCompositionFile(project, { exportedAt: FIXED })
  assert.deepEqual(project, snapshot, "build не мутирует проект")
  assert.deepEqual(Object.keys(env), ["format", "schemaVersion", "kind", "appVersion", "exportedAt", "project", "ui", "customTimbres"])
  assert.equal(env.format, PF.COMPOSITION_FILE_FORMAT)
  assert.equal(env.schemaVersion, 1)
  assert.equal(env.kind, "studio")
  assert.equal(env.appVersion, "v2.11")
  assert.equal(env.exportedAt, FIXED)
  assert.equal(env.project.clips.length, 32)
  assert.equal(env.project.bars, 20)
  assert.equal(env.project.key, "A")
  assert.equal(env.project.nextClipId, 33)
  assert.equal(env.project.customTimbre, null)
  assert.deepEqual(env.project, normalizeStudioProject(project), "project нормализован")
  assert.notEqual(env.project, project, "project — новый объект")
  // ui по умолчанию: значения из проекта + дефолтный генератор.
  assert.deepEqual(env.ui, {
    baseSeed: 4821,
    baseForm: "classic",
    baseBars: 20,
    generator: { trackId: "melody", character: "verse", bars: 2, seed: 4242, density: 0.62, variation: 0.45 },
  })
  assert.deepEqual(env.customTimbres, [])
  // exportedAt/appVersion по умолчанию.
  const auto = PF.buildCompositionFile(project)
  assert.match(auto.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.equal(auto.appVersion, "v2.11")
  // stringify: читаемый JSON, 2 пробела, парсится обратно; вход не мутируется.
  const text = PF.stringifyCompositionFile(project, { exportedAt: FIXED })
  assert.ok(text.startsWith('{\n  "format": "iteration8.generative-studio.composition",\n'))
  assert.ok(text.includes('\n  "project": {'))
  assert.ok(text.length > 100000, "файл читаемый и полный")
  assert.deepEqual(JSON.parse(text), env)
  assert.deepEqual(project, snapshot, "stringify не мутирует проект")
  // Кастомные exportedAt/appVersion сохраняются.
  const custom = PF.buildCompositionFile(project, { exportedAt: "2020-01-02T03:04:05.000Z", appVersion: "v9.9-test" })
  assert.equal(custom.exportedAt, "2020-01-02T03:04:05.000Z")
  assert.equal(custom.appVersion, "v9.9-test")
  // Невалидный проект — TypeError/Error, не молчаливый пропуск.
  assert.throws(() => PF.buildCompositionFile(null), TypeError)
  assert.throws(() => PF.buildCompositionFile([]), TypeError)
  assert.throws(() => PF.buildCompositionFile("x"), TypeError)
  assert.throws(() => PF.buildCompositionFile({ clips: "oops" }), /проект/i)
})

// ────────────────────────────────────────────────────────────────────────────
//  Round-trip: default / изменённый / свой тембр / микс / пустой / транспонированный
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 round-trip default: stringify→parse без потерь; file/project/ui/summary/warnings", () => {
  const project = createStudioProject()
  const env = makeEnvelope(project)
  const text = PF.stringifyCompositionFile(project, { exportedAt: FIXED })
  const res = PF.parseCompositionFile(text)
  assert.equal(res.ok, true, res.ok ? "" : res.error)
  assert.deepEqual(res.warnings, [], "чистый файл — без предупреждений")
  assert.deepEqual(res.file, env, "file = нормализованный envelope (deepEqual)")
  assert.deepEqual(res.project, normalizeStudioProject(project), "project = нормализованный исходный проект")
  assert.deepEqual(res.project, env.project, "project = project из envelope")
  assert.deepEqual(res.ui, env.ui)
  assert.deepEqual(res.customTimbres, [])
  assert.deepEqual(res.summary, {
    clips: 32,
    events: 707,
    bars: 20,
    style: "night",
    styleLabel: STYLES.night.label,
    key: "A",
    keyLabel: "Ля",
    seed: 4821,
    form: "classic",
    customTimbres: 0,
    editedClips: 0,
    hasCustomTimbre: false,
  })
  // Порядок клипов и id сохранены; events/generatedEvents/edited/nextClipId на месте.
  assert.deepEqual(res.project.clips.map((c) => c.id), project.clips.map((c) => c.id))
  assert.equal(res.project.nextClipId, 33)
  for (const c of res.project.clips) {
    assert.equal(c.edited, false)
    assert.deepEqual(c.events, c.generatedEvents)
  }
  // Приём готового envelope-объекта (для тестов/удобства); вход не мутируется.
  const envSnapshot = clone(env)
  const fromObj = PF.parseCompositionFile(env)
  assert.equal(fromObj.ok, true)
  assert.deepEqual(fromObj.file, env)
  assert.deepEqual(env, envSnapshot, "parse не мутирует входной объект")
})

test("v2.11 round-trip изменённый: ручные правки, edited, generatedEvents, новый клип, микс, ui и customTimbres", () => {
  let p = createStudioProject()
  const melody = clipOf({ project: p }, "melody", "chorus")
  p = updateEvent(p, melody.id, 0, { midi: 70, vel: 0.5 })
  const keysClip = clipOf({ project: p }, "keys")
  p = addEvent(p, keysClip.id, { beat: 1.5, midi: 64, dur: 0.5, vel: 0.8 })
  p = addGeneratedClip(p, { trackId: "keys", character: "build", bars: 2, seed: 55, startBeat: 36 })
  p = setMix(p, { trackId: "drums", volume: 0.31, muted: true, master: 0.44 })
  p = setCustomTimbre(p, TIMBRE_A)
  const normalized = normalizeStudioProject(p)
  const ui = { baseSeed: 77, baseForm: "rondo", baseBars: 24, generator: { trackId: "keys", character: "build", bars: 4, seed: 909, density: 0.8, variation: 0.2 } }
  const customTimbres = [TIMBRE_A, TIMBRE_B]
  const pSnap = clone(p)
  const uiSnap = clone(ui)
  const ctSnap = clone(customTimbres)
  const env = PF.buildCompositionFile(p, { ui, customTimbres, exportedAt: FIXED })
  assert.deepEqual(p, pSnap, "build не мутирует проект")
  assert.deepEqual(ui, uiSnap, "build не мутирует ui")
  assert.deepEqual(customTimbres, ctSnap, "build не мутирует customTimbres")
  const res = PF.parseCompositionFile(PF.stringifyCompositionFile(p, { ui, customTimbres, exportedAt: FIXED }))
  assert.equal(res.ok, true, res.ok ? "" : res.error)
  assert.deepEqual(res.warnings, [])
  assert.deepEqual(res.file, env)
  assert.deepEqual(res.project, normalized, "проект восстановлен без потерь")
  assert.deepEqual(res.ui, ui, "ui-снимок восстановлен")
  // Правки и снимок генерации: у melody events изменились, generatedEvents — исходный.
  const mel = res.project.clips.find((c) => c.id === melody.id)
  assert.equal(mel.edited, true)
  assert.notDeepEqual(mel.events, mel.generatedEvents)
  assert.equal(mel.events[0].midi, 70)
  assert.equal(mel.generatedEvents[0].midi, normalized.clips.find((c) => c.id === melody.id).generatedEvents[0].midi)
  assert.equal(res.project.clips.find((c) => c.id === keysClip.id).edited, true)
  // Новый клип сохранён с тем же id, nextClipId и параметрами.
  const added = res.project.clips.find((c) => c.id === "clip-33")
  assert.ok(added, "клип clip-33 сохранён")
  assert.equal(added.trackId, "keys")
  assert.equal(added.character, "build")
  assert.equal(added.startBeat, 36)
  assert.equal(added.bars, 2)
  assert.equal(added.seed, 55)
  assert.equal(res.project.nextClipId, 34)
  // Микс/тембр/стиль/ключ/сид/форма/такты.
  assert.equal(res.project.mix.volumes.drums, 0.31)
  assert.deepEqual(res.project.mix.muted, ["drums"])
  assert.equal(res.project.mix.master, 0.44)
  assert.equal(res.project.customTimbre.id, TIMBRE_A.id)
  assert.equal(res.project.style, "cosmos")
  assert.equal(res.project.key, "A")
  assert.equal(res.project.seed, 4821)
  assert.equal(res.project.form, "classic")
  assert.equal(res.project.bars, 20)
  assert.equal(res.summary.editedClips, 2)
  assert.equal(res.summary.hasCustomTimbre, true)
  assert.equal(res.summary.customTimbres, 2)
  assert.equal(res.summary.style, "cosmos")
  assert.equal(res.summary.styleLabel, STYLES.cosmos.label)
  assert.equal(res.summary.events, res.project.clips.reduce((n, c) => n + c.events.length, 0))
  // «Сбросить события» после импорта возвращает generatedEvents (исходный снимок), key не меняется.
  const restored = restoreClipEvents(res.project, melody.id)
  const rm = restored.clips.find((c) => c.id === melody.id)
  assert.equal(rm.edited, false)
  assert.deepEqual(rm.events, rm.generatedEvents)
  assert.equal(restored.key, "A")
})

test("v2.11 round-trip: пустой проект (0 клипов), очищенные события, нечисловые id, микс", () => {
  const base = createStudioProject()
  // 1) «Очистить клипы» — 0 клипов допустим.
  const empty = clearStudioClips(base)
  const env = makeEnvelope(empty)
  const res = PF.parseCompositionFile(PF.stringifyCompositionFile(empty, { exportedAt: FIXED }))
  assert.equal(res.ok, true, res.ok ? "" : res.error)
  assert.deepEqual(res.warnings, [])
  assert.equal(res.project.clips.length, 0)
  assert.equal(res.summary.clips, 0)
  assert.equal(res.summary.events, 0)
  assert.equal(res.project.bars, 20)
  assert.equal(res.project.nextClipId, 33)
  assert.deepEqual(res.file, env)
  // 2) Очищенные события клипа (events=[], generatedEvents сохранён, edited=true).
  let p = createStudioProject()
  const target = clipOf({ project: p }, "melody", "chorus")
  p = clearClipEvents(p, target.id)
  const cleared = clipOf({ project: p }, "melody", "chorus")
  assert.deepEqual(cleared.events, [])
  assert.ok(cleared.generatedEvents.length > 0)
  // 3) Нечисловой id и частичный микс (только drums + master) — нормализуются/сохраняются.
  p = clone(p)
  p.clips[0].id = "my-intro"
  p.clips[0].generatedEvents = clone(p.clips[0].events)
  p.mix = { volumes: { drums: 0.33 }, muted: ["drums"], solo: [], master: 0.77 }
  const r2 = PF.parseCompositionFile(PF.stringifyCompositionFile(p, { exportedAt: FIXED }))
  assert.equal(r2.ok, true, r2.ok ? "" : r2.error)
  const c2 = r2.project.clips.find((c) => c.id === target.id)
  assert.equal(c2.edited, true)
  assert.deepEqual(c2.events, [])
  assert.ok(c2.generatedEvents.length > 0, "generatedEvents сохранён для «Сбросить события»")
  assert.equal(r2.project.clips[0].id, "my-intro", "нечисловой id сохранён")
  assert.equal(r2.project.mix.volumes.drums, 0.33)
  assert.equal(r2.project.mix.volumes.bass, 0.78, "недостающие громкости — дефолтные")
  assert.equal(r2.project.mix.master, 0.77)
  assert.deepEqual(r2.project.mix.muted, ["drums"])
  assert.equal(r2.summary.editedClips, 1)
  const restored = restoreClipEvents(r2.project, target.id)
  assert.deepEqual(restored.clips.find((c) => c.id === target.id).events, c2.generatedEvents)
})

test("v2.11 round-trip транспонированных: диезные ключи (A#), +12 (keys >88), массивы midi", () => {
  const base = createStudioProject()
  // +1: key A → A#, все тональные события +1 (edited не меняется).
  const up = transposeComposition(base, 1).project
  const env = makeEnvelope(up)
  const res = PF.parseCompositionFile(PF.stringifyCompositionFile(up, { exportedAt: FIXED }))
  assert.equal(res.ok, true, res.ok ? "" : res.error)
  assert.deepEqual(res.warnings, [])
  assert.deepEqual(res.project, normalizeStudioProject(up))
  assert.equal(res.project.key, "A#")
  assert.equal(res.summary.key, "A#")
  assert.equal(res.summary.keyLabel, "Ля-диез")
  assert.deepEqual(res.file, env)
  // +12: key остаётся A, keys выходят за 88 (clamp 0..127) — round-trip без отката.
  const up12 = transposeComposition(base, 12).project
  const r12 = PF.parseCompositionFile(PF.stringifyCompositionFile(up12, { exportedAt: FIXED }))
  assert.equal(r12.ok, true, r12.ok ? "" : r12.error)
  assert.deepEqual(r12.warnings, [])
  assert.deepEqual(r12.project, normalizeStudioProject(up12))
  assert.equal(r12.project.key, "A")
  const keysEvents = compileStudioScore(r12.project).events.filter((e) => e.track === "keys")
  assert.ok(keysEvents.some((e) => e.midi > 88), "keys >88 сохранены после round-trip")
  // Массивы midi (note и fx/chime) сохраняются normalize и файлом.
  let arr = clone(base)
  const mel = arr.clips.find((c) => c.trackId === "melody" && c.character === "chorus")
  const tex = arr.clips.find((c) => c.trackId === "texture" && c.character === "chorus")
  const arrNote = { kind: "note", beat: 7.75, dur: 0.25, midi: [60, 64, 67], vel: 0.7 }
  const arrChime = { kind: "fx", beat: 15.5, dur: 0.25, fx: "chime", midi: [72, 76], vel: 0.5 }
  mel.events.push(clone(arrNote))
  mel.events.sort((a, b) => a.beat - b.beat)
  mel.generatedEvents.push(clone(arrNote))
  mel.generatedEvents.sort((a, b) => a.beat - b.beat)
  mel.edited = true
  tex.events.push(clone(arrChime))
  tex.events.sort((a, b) => a.beat - b.beat)
  tex.generatedEvents.push(clone(arrChime))
  tex.generatedEvents.sort((a, b) => a.beat - b.beat)
  tex.edited = true
  const arrNorm = normalizeStudioProject(arr)
  assert.deepEqual(arrNorm.clips.find((c) => c.id === mel.id).events.find((e) => e.beat === 7.75).midi, [60, 64, 67], "normalize сохраняет массив midi note")
  const rArr = PF.parseCompositionFile(PF.stringifyCompositionFile(arr, { exportedAt: FIXED }))
  assert.equal(rArr.ok, true, rArr.ok ? "" : rArr.error)
  assert.deepEqual(rArr.warnings, [])
  assert.deepEqual(rArr.project, arrNorm)
  assert.deepEqual(rArr.project.clips.find((c) => c.id === mel.id).events.find((e) => e.beat === 7.75).midi, [60, 64, 67])
  assert.deepEqual(rArr.project.clips.find((c) => c.id === tex.id).events.find((e) => e.beat === 15.5).midi, [72, 76])
})

// ────────────────────────────────────────────────────────────────────────────
//  Ошибки формата/версий
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 ошибки: empty, too-large (строка >8 МБ), invalid-json, not-composition, unsupported-kind, версии", () => {
  expectFail(PF.parseCompositionFile(""), "empty", /пуст/i)
  expectFail(PF.parseCompositionFile("   \n\t "), "empty", /пуст/i)
  expectFail(PF.parseCompositionFile("x".repeat(PF.MAX_COMPOSITION_FILE_BYTES + 1)), "too-large", /8 МБ/)
  expectFail(PF.parseCompositionFile("{oops"), "invalid-json", /JSON/i)
  expectFail(PF.parseCompositionFile("not a json"), "invalid-json", /JSON/i)
  for (const input of [null, undefined, 42, true, [], "[]", "null", "{}"]) {
    expectFail(PF.parseCompositionFile(input), "not-composition", /не файл композиции/i)
  }
  const env = makeEnvelope(createStudioProject())
  expectFail(PF.parseCompositionFile({ ...env, format: "other.format" }), "not-composition", /неизвестный формат/i)
  expectFail(PF.parseCompositionFile({ ...env, format: 42 }), "not-composition", /неизвестный формат/i)
  const composer = { ...env, kind: "composer" }
  expectFail(PF.parseCompositionFile(composer), "unsupported-kind", /Композитор/i)
  assert.match(PF.parseCompositionFile(composer).error, /Песочница|studio/i)
  expectFail(PF.parseCompositionFile({ ...env, kind: "daw" }), "unsupported-kind", /studio/i)
  expectFail(PF.parseCompositionFile({ ...env, kind: undefined }), "unsupported-kind", /studio/i)
  expectFail(PF.parseCompositionFile({ ...env, schemaVersion: 2 }), "unsupported-version", /схема 2/i)
  assert.match(PF.parseCompositionFile({ ...env, schemaVersion: 2 }).error, /Обновите страницу/)
  expectFail(PF.parseCompositionFile({ ...env, schemaVersion: 99 }), "unsupported-version", /схема 99/i)
  for (const bad of [0, -1, 1.5, "1", null, undefined, NaN, "abc"]) {
    expectFail(PF.parseCompositionFile({ ...env, schemaVersion: bad }), "invalid-version")
  }
  // Ни один вызов не бросил исключение; все ошибки — с русским сообщением.
  for (const input of [null, "", "{", "{}", { ...env, kind: "composer" }, { ...env, schemaVersion: 5 }]) {
    const r = PF.parseCompositionFile(input)
    assert.equal(r.ok, false)
    assert.match(r.error, /[А-Яа-яЁё]/)
  }
})

// ────────────────────────────────────────────────────────────────────────────
//  Ошибки invalid-project: структура проекта, клипы, события, поля, тембр, микс
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 invalid-project: project/clips/клипы (id, дорожки, bars, характер, поля)", () => {
  const badCases = [
    ["project null", (e) => { e.project = null }],
    ["project array", (e) => { e.project = [] }],
    ["project missing", (e) => { delete e.project }],
    ["clips missing", (e) => { delete e.project.clips }],
    ["clips not array", (e) => { e.project.clips = "oops" }],
    ["clip not object", (e) => { e.project.clips[0] = "oops" }],
    ["clip trackId unknown", (e) => { e.project.clips[0].trackId = "bogus" }],
    ["clip id empty", (e) => { e.project.clips[0].id = "  " }],
    ["clip id duplicate", (e) => { e.project.clips[1].id = e.project.clips[0].id }],
    ["clip bars 0", (e) => { e.project.clips[0].bars = 0 }],
    ["clip bars 3", (e) => { e.project.clips[0].bars = 3 }],
    ["clip bars 16", (e) => { e.project.clips[0].bars = 16 }],
    ["clip bars 33", (e) => { e.project.clips[0].bars = 33 }],
    ["clip bars string", (e) => { e.project.clips[0].bars = "4" }],
    ["clip character bad", (e) => { e.project.clips[0].character = "nope" }],
    ["clip startBeat string", (e) => { e.project.clips[0].startBeat = "abc" }],
    ["clip startBeat negative", (e) => { e.project.clips[0].startBeat = -1 }],
    ["clip seed string", (e) => { e.project.clips[0].seed = "abc" }],
    ["clip density string", (e) => { e.project.clips[0].density = "x" }],
    ["clip variation string", (e) => { e.project.clips[0].variation = "x" }],
    ["clip edited string", (e) => { e.project.clips[0].edited = "yes" }],
    ["clip unknown field", (e) => { e.project.clips[0].locked = true }],
    ["clip events missing", (e) => { delete e.project.clips[0].events }],
    ["clip events not array", (e) => { e.project.clips[0].events = "oops" }],
    ["clip generatedEvents not array", (e) => { e.project.clips[0].generatedEvents = "oops" }],
  ]
  for (const [name, mutator] of badCases) {
    const r = mutateEnvelope(mutator)
    expectFail(r, "invalid-project", /[А-Яа-яЁё]/)
    assert.ok(r.error.length > 8, `${name}: сообщение`)
  }
  // Сообщения указывают на суть проблемы.
  assert.match(mutateEnvelope((e) => { e.project.clips[0].trackId = "bogus" }).error, /дорожк/i)
  assert.match(mutateEnvelope((e) => { e.project.clips[1].id = e.project.clips[0].id }).error, /повтор|уникальн/i)
  assert.match(mutateEnvelope((e) => { e.project.clips[0].bars = 3 }).error, /bars/i)
})

test("v2.11 invalid-project: события (kind, drum/perc/fx kinds, midi, beat/dur/vel, лишние поля)", () => {
  const base = makeEnvelope(createStudioProject())
  const bassClip = clone(base.project.clips.find((c) => c.trackId === "bass"))
  const drumsClip = clone(base.project.clips.find((c) => c.trackId === "drums"))
  const fxClip = clone(base.project.clips.find((c) => c.trackId === "fx" && c.character === "chorus"))
  const texClip = clone(base.project.clips.find((c) => c.trackId === "texture" && c.character === "chorus"))
  const festEnv = makeEnvelope(createStudioProject({ style: "festival", form: "classic" }))
  const percClip = clone(festEnv.project.clips.find((c) => c.trackId === "perc" && c.character === "chorus"))

  // helper: подставить клип в клонированный envelope и распарсить.
  const withClip = (env, clip) => {
    const e = clone(env)
    const idx = e.project.clips.findIndex((c) => c.id === clip.id)
    e.project.clips[idx] = clone(clip)
    return PF.parseCompositionFile(e)
  }
  const cases = []
  // note-клип (bass)
  cases.push(["event not object", bassClip, (c) => { c.events[0] = "oops" }])
  cases.push(["kind missing", bassClip, (c) => { delete c.events[0].kind }])
  cases.push(["kind unknown", bassClip, (c) => { c.events[0].kind = "nope" }])
  cases.push(["note kind on bass bad", bassClip, (c) => { c.events[0].kind = "drum" }])
  cases.push(["midi missing", bassClip, (c) => { delete c.events[0].midi }])
  cases.push(["midi string", bassClip, (c) => { c.events[0].midi = "abc" }])
  cases.push(["midi array bad element", bassClip, (c) => { c.events[0].midi = [60, "x"] }])
  cases.push(["extra event field", bassClip, (c) => { c.events[0].extra = 1 }])
  cases.push(["beat negative", bassClip, (c) => { c.events[0].beat = -1 }])
  cases.push(["beat outside clip", bassClip, (c) => { c.events[0].beat = 999 }])
  cases.push(["beat string", bassClip, (c) => { c.events[0].beat = "abc" }])
  cases.push(["dur zero", bassClip, (c) => { c.events[0].dur = 0 }])
  cases.push(["dur negative", bassClip, (c) => { c.events[0].dur = -1 }])
  cases.push(["dur string", bassClip, (c) => { c.events[0].dur = "x" }])
  cases.push(["vel string", bassClip, (c) => { c.events[0].vel = "x" }])
  // drums
  cases.push(["drum kind bad", drumsClip, (c) => { c.events[0].kind = "note" }])
  cases.push(["drum kind invalid", drumsClip, (c) => { c.events[0].drum = "conga" }])
  cases.push(["drum extra dur", drumsClip, (c) => { c.events[0].dur = 0.25 }])
  // perc
  cases.push(["perc drum invalid", percClip, (c) => { c.events[0].drum = "kick" }])
  cases.push(["perc dur bad", percClip, (c) => { c.events[0].dur = 0.5 }])
  // fx
  cases.push(["fx kind bad", fxClip, (c) => { c.events[0].kind = "note" }])
  cases.push(["fx unknown fx", fxClip, (c) => { c.events[0].fx = "nope" }])
  // texture chime
  cases.push(["chime no midi", texClip, (c) => { const e = c.events.find((x) => x.fx === "chime"); delete e.midi }])
  cases.push(["chime midi string", texClip, (c) => { const e = c.events.find((x) => x.fx === "chime"); e.midi = "x" }])
  for (const [name, clip, mutate] of cases) {
    const c = clone(clip)
    mutate(c)
    // ошибки могут быть в events или generatedEvents — мутируем оба одинаково (иначе снимок может не совпасть).
    const r = withClip(clip.id.startsWith("clip-") && clip.trackId === "perc" ? festEnv : base, c)
    expectFail(r, "invalid-project", /[А-Яа-яЁё]/)
    assert.ok(r.error.length > 8, `${name}: сообщение`)
  }
  // Неизвестный вид перехода у texture тоже ошибка.
  const badTex = clone(texClip)
  badTex.events[0].fx = "nope"
  expectFail(withClip(base, badTex), "invalid-project", /переход|fx/i)
})

test("v2.11 invalid-project: поля проекта (style/key/scale/form/bars/bpm/progression), customTimbre, mix", () => {
  const cases = [
    ["style", (e) => { e.project.style = "nope" }],
    ["key", (e) => { e.project.key = "H" }],
    ["key number", (e) => { e.project.key = 5 }],
    ["scale", (e) => { e.project.scale = "nope" }],
    ["form", (e) => { e.project.form = "nope" }],
    ["bars 0", (e) => { e.project.bars = 0 }],
    ["bars 65", (e) => { e.project.bars = 65 }],
    ["bars string", (e) => { e.project.bars = "20" }],
    ["bars fraction", (e) => { e.project.bars = 20.5 }],
    ["bpm string", (e) => { e.project.bpm = "fast" }],
    ["bpm object", (e) => { e.project.bpm = {} }],
    ["progression string", (e) => { e.project.progression = "x" }],
    ["progression short", (e) => { e.project.progression = [0, 1, 2] }],
    ["progression letters", (e) => { e.project.progression = [0, "x", 2, 3] }],
    ["seed string", (e) => { e.project.seed = "abc" }],
    ["customTimbre string", (e) => { e.project.customTimbre = "oops" }],
    ["customTimbre no name", (e) => { e.project.customTimbre = { id: "t", baseStyle: "night", patch: fullPatch() } }],
    ["customTimbre bad baseStyle", (e) => { e.project.customTimbre = { ...TIMBRE_A, baseStyle: "nope" } }],
    ["customTimbre patch string", (e) => { e.project.customTimbre = { ...TIMBRE_A, patch: "oops" } }],
    ["customTimbre patch value", (e) => { e.project.customTimbre = { ...TIMBRE_A, patch: { ...fullPatch(), drive: "x" } } }],
    ["customTimbre patch unknown key", (e) => { e.project.customTimbre = { ...TIMBRE_A, patch: { ...fullPatch(), unknown: 1 } } }],
    ["customTimbre extra field", (e) => { e.project.customTimbre = { ...TIMBRE_A, foo: 1 } }],
    ["mix string", (e) => { e.project.mix = "oops" }],
    ["mix volumes string", (e) => { e.project.mix = { volumes: "x" } }],
    ["mix drum volume string", (e) => { e.project.mix.volumes.drums = "x" }],
    ["mix master string", (e) => { e.project.mix.master = "x" }],
    ["mix muted string", (e) => { e.project.mix.muted = "x" }],
  ]
  for (const [name, mutator] of cases) {
    const r = mutateEnvelope(mutator)
    expectFail(r, "invalid-project", /[А-Яа-яЁё]/)
    assert.ok(r.error.length > 8, `${name}: сообщение`)
  }
  assert.match(mutateEnvelope((e) => { e.project.key = "H" }).error, /тональност/i)
  assert.match(mutateEnvelope((e) => { e.project.style = "nope" }).error, /стил/i)
  assert.match(mutateEnvelope((e) => { e.project.customTimbre = { ...TIMBRE_A, patch: "oops" } }).error, /тембр/i)
  assert.match(mutateEnvelope((e) => { e.project.mix = "oops" }).error, /микс/i)
})

// ────────────────────────────────────────────────────────────────────────────
//  Лимиты
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 лимиты: >8 МБ строка, >600 клипов, >40000 событий (events+generated), >100 тембров; ровно 100 тембров — ок", () => {
  const env = makeEnvelope(createStudioProject())
  const text = JSON.stringify(env)
  expectFail(PF.parseCompositionFile(text + " ".repeat(PF.MAX_COMPOSITION_FILE_BYTES + 1)), "too-large", /8 МБ/)
  // 601 клип — too-large до валидации клипов.
  const manyClips = clone(env)
  manyClips.project.clips = Array.from({ length: PF.MAX_COMPOSITION_CLIPS + 1 }, () => ({}))
  const rClips = PF.parseCompositionFile(manyClips)
  expectFail(rClips, "too-large", /600/)
  // >40000 событий (events + generatedEvents).
  const manyEvents = clone(env)
  manyEvents.project.clips = [
    { ...manyEvents.project.clips[0], events: new Array(20001), generatedEvents: new Array(20001) },
  ]
  const rEvents = PF.parseCompositionFile(manyEvents)
  expectFail(rEvents, "too-large", /40000/)
  // >100 тембров.
  const manyTimbres = clone(env)
  manyTimbres.customTimbres = Array.from({ length: PF.MAX_COMPOSITION_TIMBRES + 1 }, (_, i) => timbre(`t-${i}`))
  expectFail(PF.parseCompositionFile(manyTimbres), "too-large", /100/)
  // Ровно 100 тембров — допустимо.
  const exactly = clone(env)
  exactly.customTimbres = Array.from({ length: PF.MAX_COMPOSITION_TIMBRES }, (_, i) => timbre(`t-${i}`))
  const r100 = PF.parseCompositionFile(exactly)
  assert.equal(r100.ok, true, r100.ok ? "" : r100.error)
  assert.equal(r100.customTimbres.length, 100)
  assert.equal(r100.summary.customTimbres, 100)
  // 600 клипов с валидными пустыми событиями? Проверяем только, что граница не too-large по числу клипов
  // (валидацию структуры пройдёт/не пройдёт — но код не too-large).
  const exactlyClips = clone(env)
  exactlyClips.project.clips = Array.from({ length: PF.MAX_COMPOSITION_CLIPS }, (_, i) => ({
    id: `c-${i}`,
    trackId: "bass",
    startBeat: 0,
    bars: 1,
    character: "verse",
    seed: 1,
    density: 0.62,
    variation: 0.45,
    events: [],
    generatedEvents: [],
    edited: false,
  }))
  const r600 = PF.parseCompositionFile(exactlyClips)
  assert.equal(r600.ok, true, r600.ok ? "" : r600.error)
  assert.equal(r600.project.clips.length, 600)
  assert.equal(r600.summary.events, 0)
})

// ────────────────────────────────────────────────────────────────────────────
//  Мягкие исправления с warnings (не ошибки)
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 мягкие исправления: clamp чисел, порядок событий, пропущенные поля, nextClipId, version/mode, progression/mix", () => {
  const env = clone(makeEnvelope(createStudioProject()))
  const raw = env.project
  raw.bpm = 999
  raw.seed = 1000000
  delete raw.version
  delete raw.mode
  delete raw.progression
  delete raw.mix
  raw.nextClipId = 2
  const mel = raw.clips.find((c) => c.trackId === "melody" && c.character === "chorus")
  mel.seed = -10
  mel.density = 2
  mel.variation = -1
  mel.startBeat = 24.26
  mel.events[0].beat = 2.13
  mel.events[0].dur = 100
  mel.events[0].vel = 1.5
  mel.events[0].midi = 200
  mel.events[1].midi = 60.6
  mel.events[2].midi = -5
  mel.events.reverse() // не по порядку → сортировка с warning
  const keysClip = raw.clips.find((c) => c.trackId === "keys")
  delete keysClip.generatedEvents
  delete keysClip.edited
  const r = PF.parseCompositionFile(env)
  assert.equal(r.ok, true, r.ok ? "" : r.error)
  assert.ok(r.warnings.length >= 8, `должны быть предупреждения (${r.warnings.length})`)
  assert.ok(r.warnings.some((w) => /bpm/i.test(w)), "warning про bpm")
  assert.ok(r.warnings.some((w) => /seed/i.test(w)), "warning про seed")
  assert.ok(r.warnings.some((w) => /events|событ/i.test(w)), "warning про события")
  assert.ok(r.warnings.some((w) => /nextClipId/i.test(w)), "warning про nextClipId")
  assert.ok(r.warnings.some((w) => /version|mode|Служебные/i.test(w)), "warning про version/mode")
  assert.ok(r.warnings.some((w) => /generatedEvents/i.test(w)), "warning про generatedEvents")
  assert.ok(r.warnings.some((w) => /edited/i.test(w)), "warning про edited")
  // Результат совпадает с normalizeStudioProject над исправленным «как модель» проектом.
  const rawForModel = clone(env.project)
  rawForModel.version = 2
  rawForModel.mode = "studio"
  delete rawForModel.mix
  delete rawForModel.progression
  const expected = normalizeStudioProject(rawForModel)
  assert.deepEqual(r.project, expected, "нормализованный результат = normalizeStudioProject")
  // Ключевые значения.
  assert.equal(r.project.bpm, 150)
  assert.equal(r.project.seed, 999999)
  assert.equal(r.project.key, "A")
  assert.equal(r.project.form, "classic")
  assert.equal(r.project.nextClipId, 33)
  assert.equal(r.project.progression.length, 4)
  assert.equal(r.project.mix.master, defaultMix().master)
  assert.equal(r.project.version, 2)
  assert.equal(r.project.mode, "studio")
  const m = r.project.clips.find((c) => c.id === mel.id)
  assert.equal(m.seed, 0)
  assert.equal(m.density, 1)
  assert.equal(m.variation, 0)
  assert.equal(m.startBeat, 24.5)
  assert.ok(m.events.some((e) => e.midi === 127))
  assert.ok(m.events.some((e) => e.midi === 61))
  assert.ok(m.events.some((e) => e.midi === 0))
  assert.ok(m.events.some((e) => e.vel === 1))
  assert.ok(m.events.some((e) => e.dur === 13.75), "dur clamp к границе клипа (16 − 2.25)")
  assert.ok(m.events.some((e) => e.beat === 2.25))
  // events отсортированы по beat.
  for (let i = 1; i < m.events.length; i += 1) assert.ok(m.events[i].beat >= m.events[i - 1].beat)
  const k = r.project.clips.find((c) => c.id === keysClip.id)
  assert.equal(k.edited, false)
  assert.deepEqual(k.events, k.generatedEvents)
  assert.ok(k.generatedEvents.length > 0)
  // startBeat > предела → clamp к (64 − bars)*4 с warning.
  const far = clone(makeEnvelope(createStudioProject()))
  far.project.clips[0].startBeat = 9999
  const rf = PF.parseCompositionFile(far)
  assert.equal(rf.ok, true, rf.ok ? "" : rf.error)
  const bars = far.project.clips[0].bars
  assert.equal(rf.project.clips[0].startBeat, (64 - bars) * 4)
  assert.ok(rf.warnings.some((w) => /startBeat/i.test(w)))
})

// ────────────────────────────────────────────────────────────────────────────
//  ui — мягкая нормализация
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 ui: отсутствие → null + warning; кривые поля → clamp/дефолты с warnings, не ошибка", () => {
  const env = makeEnvelope(createStudioProject())
  // нет ui
  const noUi = clone(env)
  delete noUi.ui
  const r0 = PF.parseCompositionFile(noUi)
  assert.equal(r0.ok, true)
  assert.equal(r0.ui, null)
  assert.equal(r0.file.ui, null)
  assert.ok(r0.warnings.some((w) => /Настройки генерации отсутствовали/.test(w)))
  // ui не объект
  const badUi = { ...env, ui: "oops" }
  const r1 = PF.parseCompositionFile(badUi)
  assert.equal(r1.ok, true)
  assert.equal(r1.ui, null)
  assert.ok(r1.warnings.some((w) => /Настройки генерации отсутствовали/.test(w)))
  // кривые значения → clamp/дефолты/ближайшие; не ошибка.
  const weird = clone(env)
  weird.ui = { baseSeed: -5, baseForm: "nope", baseBars: 19, generator: { trackId: "nope", character: "nope", bars: 3, seed: 1e9, density: 2, variation: -1 } }
  const r2 = PF.parseCompositionFile(weird)
  assert.equal(r2.ok, true, r2.ok ? "" : r2.error)
  assert.deepEqual(r2.ui, {
    baseSeed: 0,
    baseForm: "classic",
    baseBars: 20,
    generator: { trackId: "melody", character: "verse", bars: 2, seed: 999999, density: 1, variation: 0 },
  })
  assert.ok(r2.warnings.length >= 4)
  // частичный ui → недостающее по умолчанию, baseSeed сохраняется.
  const partial = clone(env)
  partial.ui = { baseSeed: 77, generator: { trackId: "keys", character: "chorus" } }
  const r3 = PF.parseCompositionFile(partial)
  assert.equal(r3.ok, true)
  assert.equal(r3.ui.baseSeed, 77)
  assert.equal(r3.ui.baseForm, "classic")
  assert.equal(r3.ui.baseBars, 20)
  assert.deepEqual(r3.ui.generator, { trackId: "keys", character: "chorus", bars: 2, seed: 4242, density: 0.62, variation: 0.45 })
  assert.ok(r3.warnings.length >= 1)
  // валидный ui → без warnings.
  const good = clone(env)
  good.ui = { baseSeed: 42, baseForm: "rondo", baseBars: 32, generator: { trackId: "perc", character: "build", bars: 4, seed: 7, density: 0.5, variation: 0.9 } }
  const r4 = PF.parseCompositionFile(good)
  assert.equal(r4.ok, true)
  assert.deepEqual(r4.ui, good.ui)
  assert.deepEqual(r4.warnings, [])
  // baseForm/baseBars по умолчанию — из проекта: rondo/20.
  const proj = createStudioProject({ style: "battle", form: "rondo" })
  const uiFromProject = clone(env)
  uiFromProject.project = normalizeStudioProject(proj)
  uiFromProject.ui = { baseSeed: 1, baseForm: 123, baseBars: "x" }
  const r5 = PF.parseCompositionFile(uiFromProject)
  assert.equal(r5.ok, true)
  assert.equal(r5.ui.baseForm, "rondo")
  assert.equal(r5.ui.baseBars, 20)
})

// ────────────────────────────────────────────────────────────────────────────
//  customTimbres: фильтрация, дубли, активный тембр, лимит
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 customTimbres: фильтрация/дубли/активный тембр; merge-семантика по id; build гарантирует активный", () => {
  let p = setCustomTimbre(createStudioProject(), TIMBRE_A) // style → cosmos
  const pSnap = clone(p)
  // build: невалидные отфильтрованы, дубли (по id) — последний, активный добавлен/синхронизирован, ≤100.
  const dup = { ...TIMBRE_A, name: "Дубль из списка", patch: fullPatch(0.1) }
  const other = timbre("t-other", { name: "Другой" })
  const env = PF.buildCompositionFile(p, { exportedAt: FIXED, customTimbres: [null, { name: "без id" }, dup, other, TIMBRE_B, dup] })
  assert.deepEqual(p, pSnap, "build не мутирует проект")
  assert.equal(env.project.style, "cosmos")
  assert.deepEqual(env.project.customTimbre, normalizeCustomTimbre(TIMBRE_A))
  const ids = env.customTimbres.map((t) => t.id)
  assert.equal(new Set(ids).size, ids.length, "без дублей")
  assert.ok(ids.includes("t-other") && ids.includes(TIMBRE_B.id), "валидные сохранены")
  assert.ok(!ids.some((id) => id === "undefined"), "невалидные отфильтрованы")
  const activeInList = env.customTimbres.find((t) => t.id === TIMBRE_A.id)
  assert.ok(activeInList, "активный тембр в списке")
  assert.equal(activeInList.name, TIMBRE_A.name, "активный тембр синхронизирован (не дубль)")
  assert.deepEqual(activeInList.patch, normalizeCustomTimbre(TIMBRE_A).patch)
  // parse этого envelope → warnings [] и тот же файл.
  const res = PF.parseCompositionFile(PF.stringifyCompositionFile(p, { exportedAt: FIXED, customTimbres: [null, { name: "без id" }, dup, other, TIMBRE_B, dup] }))
  assert.equal(res.ok, true, res.ok ? "" : res.error)
  assert.deepEqual(res.warnings, [])
  assert.deepEqual(res.file, env)
  assert.deepEqual(res.project.customTimbre, normalizeCustomTimbre(TIMBRE_A))
  assert.equal(res.summary.customTimbres, env.customTimbres.length)
  assert.equal(res.summary.hasCustomTimbre, true)

  // parse «грязного» файла: невалидные → warning, дубли → последний, активный отсутствует → добавлен, расходится → синхронизирован.
  const dirty = clone(env)
  dirty.customTimbres = [
    null,
    { id: "bad", name: "Плохой", baseStyle: "nope", patch: fullPatch() },
    TIMBRE_B,
    { ...TIMBRE_B, name: "Дубль B" },
    { ...TIMBRE_A, name: "Чужой активный", patch: fullPatch(0.9) },
    { id: "t-extra", name: "Лишний", baseStyle: "night", patch: fullPatch(0.3) },
  ]
  const rd = PF.parseCompositionFile(dirty)
  assert.equal(rd.ok, true, rd.ok ? "" : rd.error)
  const dIds = rd.customTimbres.map((t) => t.id)
  assert.equal(new Set(dIds).size, dIds.length)
  assert.ok(!dIds.includes("bad"), "невалидный отфильтрован")
  assert.ok(dIds.includes(TIMBRE_B.id) && dIds.includes("t-extra"))
  assert.equal(rd.customTimbres.find((t) => t.id === TIMBRE_B.id).name, "Дубль B", "дубль → последний вариант")
  assert.equal(rd.customTimbres.find((t) => t.id === TIMBRE_A.id).name, TIMBRE_A.name, "активный тембр синхронизирован с project.customTimbre")
  assert.ok(rd.warnings.some((w) => /пропущен/i.test(w)), "warning о невалидном тембре")
  assert.ok(rd.warnings.some((w) => /Дубликат/i.test(w)), "warning о дубле")
  assert.ok(rd.warnings.some((w) => /синхронизирован/i.test(w)), "warning о синхронизации активного")
  // активный отсутствует в списке → добавлен.
  const missingActive = clone(env)
  missingActive.customTimbres = [TIMBRE_B]
  const rm = PF.parseCompositionFile(missingActive)
  assert.equal(rm.ok, true)
  assert.ok(rm.customTimbres.some((t) => t.id === TIMBRE_A.id), "активный добавлен")
  assert.ok(rm.warnings.some((w) => /Активный тембр/i.test(w) && /добавлен/i.test(w)))
  // список отсутствует → [] + warning; активный всё равно добавлен.
  const noList = clone(env)
  delete noList.customTimbres
  const rn = PF.parseCompositionFile(noList)
  assert.equal(rn.ok, true)
  assert.deepEqual(rn.customTimbres.map((t) => t.id), [TIMBRE_A.id])
  assert.ok(rn.warnings.some((w) => /Список «Мои тембры»/i.test(w)))
  // 100 тембров + активный не в списке → 100 (активный сохранён, вытеснен последний неактивный).
  const many = clone(makeEnvelope(createStudioProject()))
  many.project.customTimbre = normalizeCustomTimbre(TIMBRE_A)
  many.project.style = TIMBRE_A.baseStyle
  many.customTimbres = Array.from({ length: 100 }, (_, i) => timbre(`t-${i}`))
  const rMany = PF.parseCompositionFile(many)
  assert.equal(rMany.ok, true, rMany.ok ? "" : rMany.error)
  assert.equal(rMany.customTimbres.length, 100)
  assert.ok(rMany.customTimbres.some((t) => t.id === TIMBRE_A.id))
  assert.ok(rMany.warnings.some((w) => /100/.test(w)))
  // build: 100 в списке + активный вне → тоже ≤100.
  const bMany = PF.buildCompositionFile(p, { exportedAt: FIXED, customTimbres: Array.from({ length: 100 }, (_, i) => timbre(`t-${i}`)) })
  assert.equal(bMany.customTimbres.length, 100)
  assert.ok(bMany.customTimbres.some((t) => t.id === TIMBRE_A.id))
})

// ────────────────────────────────────────────────────────────────────────────
//  Прототипы / безопасность
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 prototype pollution: __proto__/constructor в envelope/project/mix/ui/тембрах безопасны", () => {
  const env = makeEnvelope(createStudioProject())
  const json = JSON.stringify(env)
  // Вставляем __proto__/constructor на верхний уровень, в project, mix.volumes, ui и элемент customTimbres.
  let polluted = json.replace(
    /^\{/,
    '{"__proto__":{"pollutedTop":true},"constructor":{"prototype":{"pollutedCtor":true}},'
  )
  polluted = polluted.replace('"project":{', '"project":{"__proto__":{"pollutedProject":true},"constructor":{"prototype":{"pollutedProject2":true}},')
  polluted = polluted.replace('"volumes":{', '"volumes":{"__proto__":{"pollutedMix":true},')
  polluted = polluted.replace('"ui":{', '"ui":{"__proto__":{"pollutedUi":true},')
  polluted = polluted.replace('"customTimbres":[]', '"customTimbres":[{"__proto__":{"pollutedTimbre":true},"constructor":{"prototype":{"pollutedTimbre2":true}},"id":"t-polluted","name":"Защищённый","baseStyle":"night","patch":{"brightness":0.5,"space":0.5,"bass":0.5,"punch":0.5,"shimmer":0.5,"drive":0.5}}]')
  const parsed = JSON.parse(polluted)
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, "__proto__"), true, "проверка теста: own __proto__ есть")
  const res = PF.parseCompositionFile(polluted)
  assert.equal(res.ok, true, res.ok ? "" : res.error)
  assert.equal({}.pollutedTop, undefined)
  assert.equal({}.pollutedProject, undefined)
  assert.equal({}.pollutedCtor, undefined)
  assert.equal({}.pollutedMix, undefined)
  assert.equal(Object.prototype.pollutedTop, undefined)
  assert.equal(Object.prototype.pollutedCtor, undefined)
  assert.equal(Object.prototype.pollutedProject, undefined)
  assert.equal(Object.prototype.pollutedMix, undefined)
  assert.equal(Object.prototype.pollutedUi, undefined)
  assert.equal(Object.prototype.pollutedTimbre, undefined)
  assert.deepEqual(res.warnings, [])
  assert.equal(res.project.pollutedProject, undefined)
  assert.equal(res.project.mix.volumes.pollutedMix, undefined)
  assert.equal(res.ui.pollutedUi, undefined)
  assert.equal(Object.getPrototypeOf(res.project), Object.prototype)
  assert.equal(res.customTimbres.length, 1)
  assert.equal(res.customTimbres[0].id, "t-polluted")
  assert.equal(res.customTimbres[0].pollutedTimbre, undefined)
  assert.equal(Object.getPrototypeOf(res.customTimbres[0]), Object.prototype)
  // __proto__/constructor в клипе или событии — неизвестные поля → invalid-project (и без загрязнения).
  const baseJson = JSON.stringify(env)
  const firstClipId = env.project.clips[0].id
  const clipPolluted = baseJson.replace(`"id":"${firstClipId}"`, `"id":"${firstClipId}","__proto__":{"pollutedClip":true}`)
  expectFail(PF.parseCompositionFile(clipPolluted), "invalid-project")
  assert.equal(Object.prototype.pollutedClip, undefined)
  const eventPolluted = baseJson.replace('"kind":"note","beat":0,', '"kind":"note","__proto__":{"pollutedEvent":true},"beat":0,')
  expectFail(PF.parseCompositionFile(eventPolluted), "invalid-project")
  assert.equal(Object.prototype.pollutedEvent, undefined)
  // JSON-строка с constructor.prototype на верхнем уровне тоже не отравляет Object.prototype.
  const res2 = PF.parseCompositionFile(polluted)
  assert.equal(res2.ok, true)
  assert.equal(({}).polluted, undefined)
})

// ────────────────────────────────────────────────────────────────────────────
//  Объектный вход, метаданные, round-trip через разные стили
// ────────────────────────────────────────────────────────────────────────────

test("v2.11 object-вход, метаданные appVersion/exportedAt, round-trip festival/battle (perc/keys/fx) и диезного ключа", () => {
  // Объектный вход + метаданные по умолчанию (без appVersion/exportedAt).
  const env = makeEnvelope(createStudioProject())
  delete env.appVersion
  delete env.exportedAt
  const envSnap = clone(env)
  const res = PF.parseCompositionFile(env)
  assert.equal(res.ok, true, res.ok ? "" : res.error)
  assert.equal(res.file.appVersion, "v2.11")
  assert.match(res.file.exportedAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.ok(res.warnings.some((w) => /Версия приложения/i.test(w)))
  assert.ok(res.warnings.some((w) => /Дата экспорта/i.test(w)))
  assert.deepEqual(env, envSnap, "объектный вход не мутируется")
  // round-trip для всех 15 стилей × 9 форм (выборка: 15 стилей на classic + 9 форм на night/festival).
  for (const style of Object.keys(STYLES)) {
    const p = createStudioProject({ seed: 42 + style.length, style, form: "classic" })
    const r = PF.parseCompositionFile(PF.stringifyCompositionFile(p, { exportedAt: FIXED }))
    assert.equal(r.ok, true, `${style}: ${r.ok ? "" : r.error}`)
    assert.deepEqual(r.warnings, [], `${style}: warnings`)
    assert.deepEqual(r.project, normalizeStudioProject(p), `${style}: project`)
    assert.equal(r.project.style, style)
    assert.equal(r.summary.style, style)
    assert.equal(r.summary.styleLabel, STYLES[style].label)
  }
  for (const form of Object.keys(FORMS)) {
    const p = createStudioProject({ seed: 7 + form.length, style: "festival", form })
    const r = PF.parseCompositionFile(PF.stringifyCompositionFile(p, { exportedAt: FIXED }))
    assert.equal(r.ok, true, `${form}: ${r.ok ? "" : r.error}`)
    assert.deepEqual(r.warnings, [], `${form}: warnings`)
    assert.deepEqual(r.project, normalizeStudioProject(p), `${form}: project`)
  }
  // Диезная тональность (C#/F#) через transpose: key/keyLabel/summary + round-trip.
  const night = createStudioProject()
  const sharp = transposeComposition(night, 4).project // A + 4 = C#
  const rs = PF.parseCompositionFile(PF.stringifyCompositionFile(sharp, { exportedAt: FIXED }))
  assert.equal(rs.ok, true)
  assert.equal(rs.project.key, "C#")
  assert.equal(rs.summary.keyLabel, "До-диез")
  assert.deepEqual(rs.warnings, [])
  assert.deepEqual(rs.project, normalizeStudioProject(sharp))
  // Без изменений: build/parse не трогают исходный проект.
  const before = clone(night)
  PF.buildCompositionFile(night, { exportedAt: FIXED })
  PF.parseCompositionFile(PF.stringifyCompositionFile(night, { exportedAt: FIXED }))
  assert.deepEqual(night, before)
})
