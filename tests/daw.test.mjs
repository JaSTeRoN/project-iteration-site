/**
 * Тесты мини-DAW «Итерация»: генератор (теория, структура, клипы, партитура)
 * и модель проекта (чистые операции, нормализация, замки, микшер).
 *
 * Запуск из корня сайта: `node --test` (или `node --test tests/daw.test.mjs`).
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
  shiftKey,
  SCALES,
  FORMS,
  SECTION_TYPES,
  FORM_TEMPLATES,
  TRACKS,
  TRACK_IDS,
  SCORE_EVENT_KINDS,
  DRUM_KINDS,
  PERC_KINDS,
  FX_KINDS,
  ATMOSPHERE_FX_KINDS,
  TRANSITION_FX_KINDS,
  TRACK_STYLES,
  isTrackInStyle,
  DEFAULT_CLIP_DENSITY,
  DEFAULT_CLIP_VARIATION,
  noteName,
  buildChord,
  generateStructure,
  generateClip,
  compileScore,
  getTrack,
  chooseProgression,
  deriveClipSeeds,
  defaultMix,
} from "../assets/js/daw/generator.js"
import {
  STORAGE_KEY,
  newSeed,
  createProject,
  normalizeProject,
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
  setMix,
  toggleMute,
  toggleSolo,
  setTrackVolume,
  setMaster,
  countClipLocks,
  resetProject,
} from "../assets/js/daw/model.js"

// ────────────────────────────────────────────────────────────────────────────
//  Помощники тестов
// ────────────────────────────────────────────────────────────────────────────

const clone = (value) => JSON.parse(JSON.stringify(value))
const pc = (midi) => ((Math.round(midi) % 12) + 12) % 12
const STYLE_IDS = Object.keys(STYLES)
const FORM_IDS = Object.keys(FORMS)
const NEW_FORM_IDS = ["rondo", "ballad", "cinematic", "loop", "anthem"]
const SCALE_IDS = Object.keys(SCALES)
const KEY_IDS = Object.keys(KEYS)
const SEED_MATRIX = [0, 1, 42, 4821, 12345, 999999]
const TRACK_INDEX = Object.fromEntries(TRACK_IDS.map((id, i) => [id, i]))

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

function tonicOf(project) {
  return 48 + KEYS[project.key].semitone
}

function scalePcsOf(project) {
  return new Set(SCALES[project.scale].steps.map((step) => pc(tonicOf(project) + step)))
}

/**
 * Аккорд такта в той же октаве, что использует генератор: корень в C3..B3
 * (48..59), остальные тоны — диатонические терция и квинта над ним.
 */
function chordAt(project, bar) {
  const tonic = tonicOf(project)
  const degree = project.progression[bar % project.progression.length]
  const raw = buildChord(tonic, project.scale, degree)
  let shift = 0
  while (raw[0] + shift > 59) shift -= 12
  while (raw[0] + shift < 48) shift += 12
  const notes = raw.map((note) => note + shift)
  return { degree, root: notes[0], notes, pcs: new Set(notes.map(pc)) }
}

function scaleStackForTest(root, steps, index) {
  const len = steps.length
  const octave = Math.floor(index / len)
  const step = ((index % len) + len) % len
  return root + steps[step] + octave * 12
}

/**
 * Допустимые высоты аккордовой дорожки: трезвучие + диатонические 7-я/9-я
 * ступени (degree+6 и degree+8 лада — во фригийском 9-я ступень «малая»,
 * поэтому считаем её так же, как генератор, а не как «корень+2»).
 */
function allowedChordPcs(project, chord) {
  const allowed = new Set(chord.notes.map(pc))
  const steps = SCALES[project.scale].steps
  if (steps.length >= 7) {
    for (const offset of [6, 8]) {
      allowed.add(pc(scaleStackForTest(tonicOf(project), steps, chord.degree + offset)))
    }
  }
  return allowed
}

function assertStructureInvariants(structure, style, form, tag = "") {
  assert.ok(FORMS[form], `${tag}: неизвестная форма ${form}`)
  assert.equal(structure.form, form, tag)
  assert.deepEqual(Object.keys(structure).sort(), ["form", "progression", "sections"], tag)
  assert.ok(Array.isArray(structure.progression) && structure.progression.length === 4, `${tag}: прогрессия`)
  for (const degree of structure.progression) {
    assert.ok(Number.isInteger(degree) && degree >= 0 && degree <= 6, `${tag}: ступень ${degree}`)
  }
  assert.ok(
    STYLES[style].progressionOptions.some((option) => option.join() === structure.progression.join()),
    `${tag}: прогрессия не из STYLES.${style}.progressionOptions`
  )

  const { sections } = structure
  assert.ok(sections.length >= 5 && sections.length <= 8, `${tag}: секций ${sections.length}`)
  assert.equal(sections[0].type, "intro", `${tag}: первая секция`)
  assert.equal(sections[sections.length - 1].type, "outro", `${tag}: последняя секция`)
  let totalBars = 0
  let maxEnergy = -Infinity
  let minEnergy = Infinity
  let hasLoudChorus = false
  sections.forEach((section, index) => {
    assert.equal(section.id, `s${index}`, tag)
    const spec = SECTION_TYPES[section.type]
    assert.ok(spec, `${tag}: неизвестный тип «${section.type}»`)
    assert.equal(section.label, spec.label, tag)
    assert.ok([2, 4, 8].includes(section.bars), `${tag}: bars ${section.bars}`)
    assert.ok(spec.bars.includes(section.bars), `${tag}: bars ${section.type}:${section.bars}`)
    assert.ok(section.energy >= 0 && section.energy <= 1, `${tag}: energy ${section.energy}`)
    assert.ok(
      section.energy >= spec.energy[0] - 1e-9 && section.energy <= spec.energy[1] + 1e-9,
      `${tag}: energy ${section.energy} вне диапазона ${section.type}`
    )
    if (section.type === "chorus" && section.energy >= 0.7) hasLoudChorus = true
    totalBars += section.bars
    maxEnergy = Math.max(maxEnergy, section.energy)
    minEnergy = Math.min(minEnergy, section.energy)
  })
  assert.ok(totalBars >= 16 && totalBars <= 24, `${tag}: суммарно тактов ${totalBars}`)
  assert.ok(hasLoudChorus, `${tag}: нет chorus с энергией ≥ 0.70`)
  assert.ok(maxEnergy - minEnergy >= 0.35 - 1e-9, `${tag}: контраст ${maxEnergy - minEnergy}`)
  assert.equal(new Set(sections.map((s) => s.id)).size, sections.length, `${tag}: id секций не уникальны`)
}

/** Проверка формата и границ событий клипа. Возвращает события. */
function assertClipShape(project, section, trackId, result, tag) {
  assert.ok(result && typeof result === "object", `${tag}: нет результата`)
  assert.ok(Array.isArray(result.events), `${tag}: events не массив`)
  assert.equal(typeof result.info?.algorithm, "string", `${tag}: info.algorithm`)
  assert.ok(result.info.algorithm.length > 0, `${tag}: пустой info.algorithm`)
  assert.equal(typeof result.info?.summary, "string", `${tag}: info.summary`)
  assert.ok(result.info.summary.length > 10, `${tag}: короткий info.summary`)

  const endBeat = section.bars * 4
  const events = result.events
  const allowsEmpty = trackId === "fx" || (trackId === "perc" && (section.type === "intro" || section.type === "outro"))
  if (!allowsEmpty) assert.ok(events.length > 0, `${tag}: пустой клип`)
  const scalePcs = scalePcsOf(project)

  for (const event of events) {
    assert.ok(Number.isFinite(event.beat), `${tag}: beat не число`)
    assert.ok(event.beat >= 0 && event.beat < endBeat, `${tag}: beat ${event.beat} вне [0, ${endBeat})`)
    assert.ok(Math.abs(event.beat * 4 - Math.round(event.beat * 4)) < 1e-9, `${tag}: beat ${event.beat} не на 16-й сетке`)
    assert.ok(Number.isFinite(event.vel) && event.vel >= 0.05 && event.vel <= 1, `${tag}: vel ${event.vel}`)

    if (trackId === "drums") {
      assert.equal(event.kind, "drum", `${tag}: kind`)
      assert.ok(DRUM_KINDS.includes(event.drum), `${tag}: барабан ${event.drum}`)
      assert.deepEqual(Object.keys(event).sort(), ["beat", "drum", "kind", "vel"], `${tag}: поля drum`)
    } else if (trackId === "perc") {
      assert.equal(event.kind, "drum", `${tag}: kind`)
      assert.ok(PERC_KINDS.includes(event.drum), `${tag}: перкуссия ${event.drum}`)
      assert.equal(event.dur, 0.25, `${tag}: perc dur`)
      assert.deepEqual(Object.keys(event).sort(), ["beat", "drum", "dur", "kind", "vel"], `${tag}: поля perc`)
    } else if (trackId === "fx") {
      assert.equal(event.kind, "fx", `${tag}: kind`)
      assert.ok(TRANSITION_FX_KINDS.includes(event.fx), `${tag}: переход ${event.fx}`)
      assert.ok(Number.isFinite(event.dur) && event.dur > 0, `${tag}: dur ${event.dur}`)
      assert.ok(event.beat + event.dur <= endBeat + 1e-9, `${tag}: fx ${event.fx} выходит за секцию`)
      assert.ok(event.vel >= 0.5 - 1e-9 && event.vel <= 0.9 + 1e-9, `${tag}: fx vel ${event.vel} вне 0.5–0.9`)
      assert.deepEqual(Object.keys(event).sort(), ["beat", "dur", "fx", "kind", "vel"], `${tag}: поля fx`)
    } else if (trackId === "texture") {
      assert.equal(event.kind, "fx", `${tag}: kind`)
      assert.ok(FX_KINDS.includes(event.fx), `${tag}: fx ${event.fx}`)
      assert.ok(Number.isFinite(event.dur) && event.dur > 0, `${tag}: dur ${event.dur}`)
      assert.ok(event.beat + event.dur <= endBeat + 1e-9, `${tag}: fx ${event.fx} выходит за секцию (${event.beat}+${event.dur} > ${endBeat})`)
      assert.ok(event.vel >= 0.2 - 1e-9 && event.vel <= 0.55 + 1e-9, `${tag}: fx vel ${event.vel} вне 0.2–0.55`)
      if (event.fx === "chime") {
        assert.ok(Number.isInteger(event.midi), `${tag}: chime без целого midi`)
        assert.ok(scalePcs.has(pc(event.midi)), `${tag}: chime ${event.midi} не в ладу`)
        assert.ok(event.midi <= 95, `${tag}: chime слишком высокий ${event.midi}`)
      } else if (event.fx === "drone") {
        assert.equal(event.midi, tonicOf(project) - 12, `${tag}: drone не на тонике`)
      } else {
        assert.equal(event.midi, undefined, `${tag}: лишний midi у ${event.fx}`)
      }
    } else {
      assert.equal(event.kind, "note", `${tag}: kind`)
      assert.ok(Number.isInteger(event.midi), `${tag}: midi ${event.midi} не целое`)
      if (trackId === "keys") {
        assert.ok(event.midi >= 48 && event.midi <= 88, `${tag}: keys midi ${event.midi} вне 48..88`)
      } else {
        assert.ok(event.midi >= 24 && event.midi <= 96, `${tag}: midi ${event.midi} вне 24..96`)
      }
      assert.ok(Number.isFinite(event.dur) && event.dur > 0, `${tag}: dur ${event.dur}`)
      assert.ok(event.beat + event.dur <= endBeat + 1e-9, `${tag}: нота выходит за секцию (${event.beat}+${event.dur} > ${endBeat})`)
      assert.deepEqual(Object.keys(event).sort(), ["beat", "dur", "kind", "midi", "vel"], `${tag}: поля note`)
    }
  }

  for (let i = 1; i < events.length; i += 1) {
    assert.ok(events[i].beat >= events[i - 1].beat - 1e-9, `${tag}: события не отсортированы по beat`)
  }
  if (trackId === "bass" || trackId === "arp" || trackId === "melody") {
    for (let i = 1; i < events.length; i += 1) {
      assert.ok(
        events[i - 1].beat + events[i - 1].dur <= events[i].beat + 1e-9,
        `${tag}: наложение нот ${events[i - 1].beat}+${events[i - 1].dur} > ${events[i].beat}`
      )
    }
  }
  return events
}

/** Проверка высот и гармонии для note-дорожек (bass, chords, arp, melody). */
function assertHarmony(project, section, trackId, events, tag) {
  const tonic = tonicOf(project)
  const scalePcs = scalePcsOf(project)
  for (const event of events) {
    const bar = Math.floor(event.beat / 4)
    const chord = chordAt(project, bar)
    if (trackId === "bass") {
      assert.ok(chord.pcs.has(pc(event.midi)), `${tag}: бас ${noteName(event.midi)} не тон аккорда (такт ${bar})`)
      assert.ok(event.midi >= chord.root - 12 && event.midi <= chord.root, `${tag}: бас ${event.midi} вне октавы корня ${chord.root}`)
    } else if (trackId === "arp") {
      assert.ok(chord.pcs.has(pc(event.midi)), `${tag}: арп ${noteName(event.midi)} не тон аккорда (такт ${bar})`)
      assert.ok(event.midi >= tonic + 12 - 1e-9 && event.midi <= tonic + 36 + 1e-9, `${tag}: арп ${event.midi} вне диапазона`)
    } else if (trackId === "chords") {
      assert.ok(scalePcs.has(pc(event.midi)), `${tag}: аккорд ${noteName(event.midi)} не в ладу`)
      assert.ok(allowedChordPcs(project, chord).has(pc(event.midi)), `${tag}: аккорд ${noteName(event.midi)} не трезвучие и не 7/9 (такт ${bar})`)
    } else if (trackId === "melody") {
      assert.ok(scalePcs.has(pc(event.midi)), `${tag}: мелодия ${noteName(event.midi)} не в ладу`)
      assert.ok(event.midi >= tonic + 12 - 1e-9 && event.midi <= tonic + 26 + 1e-9, `${tag}: мелодия ${event.midi} вне root+12..root+26`)
      if (Math.abs(event.beat - Math.round(event.beat)) < 1e-9) {
        assert.ok(chord.pcs.has(pc(event.midi)), `${tag}: мелодия на доле ${event.beat} (${noteName(event.midi)}) не тон аккорда`)
      }
    } else if (trackId === "keys") {
      assert.ok(event.midi >= 48 && event.midi <= 88, `${tag}: клавишные ${event.midi} вне 48..88`)
      assert.ok(allowedChordPcs(project, chord).has(pc(event.midi)), `${tag}: клавишные ${noteName(event.midi)} не в аккорде (такт ${bar})`)
    }
  }

  if (trackId === "bass") {
    for (let bar = 0; bar < section.bars; bar += 1) {
      const chord = chordAt(project, bar)
      const barStart = events.find((e) => Math.abs(e.beat - bar * 4) < 1e-9)
      assert.ok(barStart, `${tag}: в такте ${bar} нет баса на начале такта`)
      assert.equal(barStart.midi, chord.root - 12, `${tag}: бас в такте ${bar} должен быть корнем на октаву ниже`)
    }
  } else if (trackId === "chords") {
    for (let bar = 0; bar < section.bars; bar += 1) {
      const chord = chordAt(project, bar)
      const atStart = events.filter((e) => Math.abs(e.beat - bar * 4) < 1e-9)
      for (const note of chord.notes) {
        assert.ok(atStart.some((e) => pc(e.midi) === pc(note)), `${tag}: в такте ${bar} на сильной доле нет тона ${noteName(note)}`)
      }
      for (const strongBeat of [bar * 4, bar * 4 + 2]) {
        const sounding = events.some((e) => e.beat <= strongBeat + 1e-9 && e.beat + e.dur > strongBeat + 1e-9)
        assert.ok(sounding, `${tag}: аккорд не звучит на сильной доле ${strongBeat}`)
      }
    }
  } else if (trackId === "melody") {
    const phraseCount = section.bars / 2
    for (let phrase = 0; phrase < phraseCount; phrase += 1) {
      const phraseStart = phrase * 8
      const phraseEnd = phraseStart + 8
      const inPhrase = events.filter((e) => e.beat >= phraseStart - 1e-9 && e.beat < phraseEnd - 1e-9)
      assert.ok(inPhrase.length >= 4, `${tag}: фраза ${phrase} слишком короткая`)
      for (const beat of [0, 2, 4, 6]) {
        const anchor = inPhrase.find((e) => Math.abs(e.beat - (phraseStart + beat)) < 1e-9)
        assert.ok(anchor, `${tag}: во фразе ${phrase} нет якоря на доле ${beat}`)
        const bar = Math.floor(anchor.beat / 4)
        assert.ok(chordAt(project, bar).pcs.has(pc(anchor.midi)), `${tag}: якорь фразы ${phrase} на доле ${beat} не тон аккорда`)
      }
      const last = inPhrase[inPhrase.length - 1]
      const lastChord = chordAt(project, Math.floor(last.beat / 4))
      assert.ok(
        pc(last.midi) === pc(lastChord.root) || pc(last.midi) === pc(lastChord.notes[2]),
        `${tag}: фраза ${phrase} завершается неустойчиво (${noteName(last.midi)})`
      )
      assert.ok(last.dur >= 1.85, `${tag}: финальная нота фразы ${phrase} должна быть выдержанной (dur ${last.dur})`)
    }
  }
}

function findProject(predicate, { style = "night", forms = ["classic", "wave", "contrast"] } = {}) {
  for (let seed = 1; seed <= 150; seed += 1) {
    for (const form of forms) {
      const project = createProject({ seed, style, form })
      if (predicate(project)) return project
    }
  }
  throw new Error("Не удалось найти проект под условие теста")
}

// ────────────────────────────────────────────────────────────────────────────
//  Константы и теория
// ────────────────────────────────────────────────────────────────────────────

test("константы: 15 тембров, 12 тональностей, 5 ладов, 9 форм, 9 дорожек", () => {
  assert.deepEqual(Object.keys(STYLES), [
    "night", "forest", "battle", "cosmos", "noir", "cavern", "festival", "tundra",
    "ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra",
  ])
  for (const [id, style] of Object.entries(STYLES)) {
    assert.equal(style.id, id)
    assert.ok(style.label.length > 2 && style.tagline.length > 10, `стиль ${id}: подписи`)
    assert.ok(KEYS[style.key], `стиль ${id}: key`)
    assert.ok(SCALES[style.scale], `стиль ${id}: scale`)
    assert.ok(FORMS[style.form], `стиль ${id}: form`)
    assert.ok(style.bpm >= 72 && style.bpm <= 150, `стиль ${id}: bpm ${style.bpm}`)
    assert.ok(Array.isArray(style.progressionOptions) && style.progressionOptions.length >= 3)
    for (const option of style.progressionOptions) {
      assert.equal(option.length, 4)
      for (const degree of option) assert.ok(Number.isInteger(degree) && degree >= 0 && degree <= 6)
    }
  }
  // v2.4 + v2.6: двенадцать новых тембров — id/подписи/параметры по таблицам спеки.
  const expectedNew = {
    cosmos: ["Космический дрейф", 82, "D", "minor", "wave"],
    noir: ["Ночной нуар", 104, "C", "minor", "contrast"],
    cavern: ["Подземелье", 88, "G", "phrygian", "wave"],
    festival: ["Летний фестиваль", 124, "G", "major", "classic"],
    tundra: ["Полярное сияние", 92, "B", "minor", "contrast"],
    ice: ["Ледяной дворец", 86, "F", "minor", "wave"],
    arcade: ["Ретро-аркада", 138, "C", "major", "classic"],
    western: ["Дикий запад", 108, "A", "minor", "contrast"],
    bazaar: ["Восточный базар", 112, "D", "phrygian", "wave"],
    lullaby: ["Колыбельная", 76, "F", "major", "wave"],
    cyber: ["Киберпанк", 130, "B", "minor", "contrast"],
    orchestra: ["Оркестровая увертюра", 116, "C", "major", "classic"],
  }
  for (const [id, [label, bpm, key, scale, form]] of Object.entries(expectedNew)) {
    const style = STYLES[id]
    assert.ok(style, `нет тембра ${id}`)
    assert.equal(style.label, label, `${id}: label`)
    assert.equal(style.bpm, bpm, `${id}: bpm`)
    assert.equal(style.key, key, `${id}: key`)
    assert.equal(style.scale, scale, `${id}: scale`)
    assert.equal(style.form, form, `${id}: form`)
    assert.ok(style.progressionOptions.length >= 5 && style.progressionOptions.length <= 6, `${id}: 5–6 прогрессий`)
    assert.equal(new Set(style.progressionOptions.map((o) => o.join())).size, style.progressionOptions.length, `${id}: прогрессии уникальны`)
  }
  // 12 новых тембров (v2.4 + v2.6) не должны повторять три исходных и друг друга.
  const oldOptions = new Set(["night", "forest", "battle"].flatMap((id) => STYLES[id].progressionOptions.map((o) => o.join())))
  for (const id of Object.keys(expectedNew)) {
    for (const option of STYLES[id].progressionOptions) {
      assert.ok(!oldOptions.has(option.join()), `${id}: прогрессия ${option.join()} дублирует старый тембр`)
    }
  }
  const newOptionList = Object.keys(expectedNew).flatMap((id) => STYLES[id].progressionOptions.map((o) => o.join()))
  assert.equal(new Set(newOptionList).size, newOptionList.length, "прогрессии новых тембров не дублируют друг друга")
  assert.ok(STYLES.night.tagline.length > 10 && STYLES.cosmos.tagline.includes("пэд"), "tagline — короткое описание")
  for (const id of ["ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra"]) {
    assert.ok(STYLES[id].tagline.length > 10, `${id}: tagline`)
  }
  assert.deepEqual(Object.keys(STYLES), [
    "night", "forest", "battle", "cosmos", "noir", "cavern", "festival", "tundra",
    "ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra",
  ], "порядок тембров = порядок таблицы (для select)")
  assert.deepEqual(STYLES.night.progressionOptions[0], [0, 5, 2, 6])
  assert.deepEqual(STYLES.forest.progressionOptions[0], [0, 3, 6, 4])
  assert.deepEqual(STYLES.battle.progressionOptions[0], [0, 5, 6, 4])
  assert.equal(STYLES.night.bpm, 100)
  assert.equal(STYLES.forest.bpm, 86)
  assert.equal(STYLES.battle.bpm, 132)
  assert.deepEqual([STYLES.night.key, STYLES.forest.key, STYLES.battle.key], ["A", "D", "E"])
  assert.deepEqual([STYLES.night.scale, STYLES.forest.scale, STYLES.battle.scale], ["minor", "dorian", "phrygian"])
  assert.deepEqual([STYLES.night.form, STYLES.forest.form, STYLES.battle.form], ["classic", "wave", "contrast"])

  assert.deepEqual(Object.keys(KEYS), ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"])
  assert.deepEqual(Object.keys(KEYS).map((k) => KEYS[k].semitone), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  assert.deepEqual(
    Object.values(KEYS).map((k) => k.label),
    ["До", "До-диез", "Ре", "Ре-диез", "Ми", "Фа", "Фа-диез", "Соль", "Соль-диез", "Ля", "Ля-диез", "Си"]
  )
  for (const style of Object.values(STYLES)) assert.ok(!String(style.key).includes("#"), `style.key ${style.key} остаётся натуральным`)

  assert.deepEqual(Object.keys(SCALES), ["major", "minor", "dorian", "phrygian", "pentatonic"])
  assert.deepEqual(SCALES.major.steps, [0, 2, 4, 5, 7, 9, 11])
  assert.deepEqual(SCALES.minor.steps, [0, 2, 3, 5, 7, 8, 10])
  assert.deepEqual(SCALES.dorian.steps, [0, 2, 3, 5, 7, 9, 10])
  assert.deepEqual(SCALES.phrygian.steps, [0, 1, 3, 5, 7, 8, 10])
  assert.deepEqual(SCALES.pentatonic.steps, [0, 2, 4, 7, 9])
  for (const [id, scale] of Object.entries(SCALES)) {
    assert.ok(scale.label.length > 2, `лад ${id}: label`)
    assert.equal(scale.steps[0], 0)
    assert.equal(scale.steps.length, id === "pentatonic" ? 5 : 7)
    for (let i = 1; i < scale.steps.length; i += 1) assert.ok(scale.steps[i] > scale.steps[i - 1])
  }

  assert.deepEqual(Object.keys(FORMS), ["classic", "wave", "contrast", "rondo", "ballad", "cinematic", "loop", "anthem", "random"])
  for (const [id, form] of Object.entries(FORMS)) {
    assert.ok(form.label.length > 1, `форма ${id}: label`)
    assert.ok(form.hint.length > 10, `форма ${id}: hint`)
  }
  // v2.8: у новых форм — шаблоны v1 (5–8 секций, intro/outro/chorus; rondo — ≥3 припева).
  for (const id of NEW_FORM_IDS) {
    assert.ok(Array.isArray(FORM_TEMPLATES[id]) && FORM_TEMPLATES[id].length >= 3, `форма ${id}: маловато шаблонов`)
    for (const tpl of FORM_TEMPLATES[id]) {
      assert.ok(tpl.length >= 5 && tpl.length <= 8, `${id}: секций ${tpl.length}`)
      assert.equal(tpl[0], "intro", `${id}: первый intro`)
      assert.equal(tpl[tpl.length - 1], "outro", `${id}: последний outro`)
      assert.ok(tpl.includes("chorus"), `${id}: нет chorus`)
      for (const type of tpl) assert.ok(SECTION_TYPES[type], `${id}: тип ${type}`)
    }
  }
  assert.ok(FORM_TEMPLATES.rondo.every((tpl) => tpl.filter((t) => t === "chorus").length >= 3), "rondo: ≥3 припева в шаблонах")
  assert.deepEqual(Object.keys(FORM_TEMPLATES).sort(), ["anthem", "ballad", "cinematic", "classic", "contrast", "loop", "rondo", "wave"], "шаблоны для всех форм кроме random")

  assert.deepEqual(Object.keys(SECTION_TYPES), ["intro", "verse", "build", "chorus", "bridge", "outro"])
  assert.deepEqual(SECTION_TYPES.intro, { label: "Вступление", energy: [0.22, 0.28], bars: [2] })
  assert.deepEqual(SECTION_TYPES.verse, { label: "Куплет", energy: [0.46, 0.54], bars: [4] })
  assert.deepEqual(SECTION_TYPES.build, { label: "Разгон", energy: [0.6, 0.68], bars: [2, 4] })
  assert.deepEqual(SECTION_TYPES.chorus, { label: "Припев", energy: [0.82, 0.94], bars: [4] })
  assert.deepEqual(SECTION_TYPES.bridge, { label: "Бридж", energy: [0.38, 0.48], bars: [2, 4] })
  assert.deepEqual(SECTION_TYPES.outro, { label: "Финал", energy: [0.2, 0.26], bars: [2] })
  for (const spec of Object.values(SECTION_TYPES)) {
    assert.ok(spec.energy[0] < spec.energy[1] && spec.energy[0] >= 0 && spec.energy[1] <= 1)
    for (const bars of spec.bars) assert.ok([2, 4, 8].includes(bars))
  }

  assert.equal(TRACKS.length, 9)
  assert.deepEqual(TRACK_IDS, ["drums", "perc", "bass", "chords", "keys", "arp", "melody", "fx", "texture"])
  assert.deepEqual(TRACKS.map((t) => t.id), TRACK_IDS)
  assert.deepEqual(
    Object.fromEntries(TRACKS.map((t) => [t.id, t.minEnergy])),
    { drums: 0.35, perc: 0.48, bass: 0.2, chords: 0, keys: 0.55, arp: 0.55, melody: 0.7, fx: 0, texture: 0.4 }
  )
  assert.deepEqual(
    Object.fromEntries(TRACKS.map((t) => [t.id, t.defaultVolume])),
    { drums: 0.82, perc: 0.58, bass: 0.78, chords: 0.68, keys: 0.64, arp: 0.62, melody: 0.72, fx: 0.62, texture: 0.55 }
  )
  assert.deepEqual(
    Object.fromEntries(TRACKS.map((t) => [t.id, t.color])),
    { drums: "#f2a65a", perc: "#ffcf5a", bass: "#5aa7ff", chords: "#b68cff", keys: "#8fb8ff", arp: "#36d6c3", melody: "#65d68a", fx: "#c9f26e", texture: "#ff82b2" }
  )
  assert.deepEqual(
    Object.fromEntries(TRACKS.map((t) => [t.id, t.label])),
    { drums: "Ударные", perc: "Перкуссия", bass: "Бас", chords: "Гармония", keys: "Клавишные", arp: "Арпеджио", melody: "Мелодия", fx: "Переходы", texture: "Атмосфера" }
  )
  for (const track of TRACKS) {
    assert.ok(track.label.length > 1, `${track.id}: label`)
    assert.match(track.color, /^#[0-9a-fA-F]{6}$/, `${track.id}: color`)
  }
  assert.deepEqual(SCORE_EVENT_KINDS, ["note", "drum", "fx"])
  assert.deepEqual(DRUM_KINDS, ["kick", "snare", "clap", "rim", "hat", "openhat", "tom", "shaker", "crash"])
  assert.deepEqual(PERC_KINDS, ["conga", "bongo", "tambourine", "clave", "woodblock"])
  assert.deepEqual(ATMOSPHERE_FX_KINDS, ["air", "chime", "drone"])
  assert.deepEqual(TRANSITION_FX_KINDS, ["riser", "impact", "reverse", "downlift"])
  assert.deepEqual(FX_KINDS, ["air", "chime", "drone", "riser", "impact", "reverse", "downlift"])
  // Стилевые палитры: perc — 8 стилей, keys — 10, fx — все 15; остальные — без ограничений.
  assert.deepEqual(TRACK_STYLES.perc, ["battle", "festival", "ice", "arcade", "western", "bazaar", "cyber", "tundra"])
  assert.deepEqual(TRACK_STYLES.keys, ["night", "noir", "cavern", "festival", "ice", "arcade", "western", "lullaby", "cyber", "orchestra"])
  assert.equal(TRACK_STYLES.fx.length, 15)
  assert.equal(isTrackInStyle("perc", "night"), false)
  assert.equal(isTrackInStyle("perc", "battle"), true)
  assert.equal(isTrackInStyle("keys", "night"), true)
  assert.equal(isTrackInStyle("keys", "battle"), false)
  assert.equal(isTrackInStyle("fx", "orchestra"), true)
  assert.equal(isTrackInStyle("drums", "any-style"), true)
  assert.equal(isTrackInStyle("texture", "night"), true)
  assert.equal(DEFAULT_CLIP_DENSITY, 0.62)
  assert.equal(DEFAULT_CLIP_VARIATION, 0.45)
  assert.equal(STORAGE_KEY, "iteration8:daw:v1")
  assert.equal(getTrack("bass").label, "Бас")
  assert.equal(getTrack("nope"), null)
  assert.deepEqual(defaultMix(), {
    volumes: { drums: 0.82, perc: 0.58, bass: 0.78, chords: 0.68, keys: 0.64, arp: 0.62, melody: 0.72, fx: 0.62, texture: 0.55 },
    muted: [],
    solo: [],
    master: 0.85,
  })
})

test("noteName: имена нот, диезы и границы октав", () => {
  assert.equal(noteName(60), "C4")
  assert.equal(noteName(57), "A3")
  assert.equal(noteName(61), "C#4")
  assert.equal(noteName(63), "D#4")
  assert.equal(noteName(69), "A4")
  assert.equal(noteName(48), "C3")
  assert.equal(noteName(59), "B3")
  assert.equal(noteName(71), "B4")
  assert.equal(noteName(0), "C-1")
  assert.equal(noteName(127), "G9")
})

test("buildChord: диатонические трезвучия от ступеней лада, включая пентатонику", () => {
  assert.deepEqual(buildChord(60, "major", 0), [60, 64, 67])
  assert.deepEqual(buildChord(60, "major", 1), [62, 65, 69])
  assert.deepEqual(buildChord(60, "major", 4), [67, 71, 74])
  assert.deepEqual(buildChord(60, "major", 5), [69, 72, 76])
  assert.deepEqual(buildChord(57, "minor", 0), [57, 60, 64])
  assert.deepEqual(buildChord(57, "minor", 5), [65, 69, 72])
  assert.deepEqual(buildChord(57, "minor", 2), [60, 64, 67])
  assert.deepEqual(buildChord(50, "dorian", 3), [55, 59, 62])
  assert.deepEqual(buildChord(52, "phrygian", 1), [53, 57, 60])

  for (const scaleId of SCALE_IDS) {
    const steps = SCALES[scaleId].steps
    const scalePcs = new Set(steps.map((step) => pc(57 + step)))
    for (const degree of [0, 1, 2, 3, 4, 5, 6, 8]) {
      const chord = buildChord(57, scaleId, degree)
      assert.equal(chord.length, 3, `${scaleId}/${degree}`)
      assert.ok(chord[0] < chord[1] && chord[1] < chord[2], `${scaleId}/${degree}: порядок`)
      const root = 57 + steps[degree % steps.length] + 12 * Math.floor(degree / steps.length)
      assert.equal(chord[0], root, `${scaleId}/${degree}: корень`)
      for (const note of chord) assert.ok(scalePcs.has(pc(note)), `${scaleId}/${degree}: ${note} не в ладу`)
    }
  }
  // Пентатоника: аккорд из её ступеней, без «чужих» нот.
  const penta = buildChord(57, "pentatonic", 3)
  for (const note of penta) assert.ok([0, 2, 4, 7, 9].includes(((note - 57) % 12 + 12) % 12))
})

test("generateStructure: детерминирована для (seed, style, form) и реагирует на каждый параметр", () => {
  const base = generateStructure({ seed: 4821, style: "night", form: "classic" })
  assert.deepEqual(generateStructure({ seed: 4821, style: "night", form: "classic" }), base)
  assert.deepEqual(generateStructure({ seed: 4821, style: "night", form: "classic" }), generateStructure(JSON.parse('{"seed":4821,"style":"night","form":"classic"}')))

  const otherSeed = generateStructure({ seed: 4830, style: "night", form: "classic" })
  assert.notDeepEqual(otherSeed, base, "другой сид должен менять структуру")
  const otherStyle = generateStructure({ seed: 4821, style: "forest", form: "classic" })
  assert.notDeepEqual(otherStyle, base, "другой стиль должен менять структуру")
  const otherForm = generateStructure({ seed: 4821, style: "night", form: "contrast" })
  assert.notDeepEqual(otherForm, base, "другая форма должна менять структуру")
  assert.ok(STYLES.forest.progressionOptions.some((o) => o.join() === otherStyle.progression.join()))

  // Некорректные входы не роняют генератор: fallback на night/classic/4821.
  assert.deepEqual(generateStructure({ seed: "abc", style: "nope", form: "nope" }), base)
  assert.deepEqual(generateStructure({}), base)
  assert.deepEqual(generateStructure(), base)
  assert.equal(generateStructure({ seed: 4821, style: "night", form: "random" }).form, "random")
  assert.deepEqual(generateStructure({ seed: -10, style: "night", form: "classic" }), generateStructure({ seed: 0, style: "night", form: "classic" }))
})

test("generateStructure: инварианты формы для всех стилей, форм и сидов", () => {
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of SEED_MATRIX) {
        assertStructureInvariants(generateStructure({ seed, style, form }), style, form, `${style}/${form}/${seed}`)
      }
      for (let i = 1; i <= 12; i += 1) {
        const seed = i * 7919
        assertStructureInvariants(generateStructure({ seed, style, form }), style, form, `${style}/${form}/#${seed}`)
      }
    }
  }
})

test("форма «Случайная»: цепь Маркова, 5–8 секций, припев и разнообразие", () => {
  const lengths = new Set()
  const signatures = new Set()
  for (let seed = 1; seed <= 40; seed += 1) {
    const structure = generateStructure({ seed, style: "battle", form: "random" })
    lengths.add(structure.sections.length)
    signatures.add(structure.sections.map((s) => `${s.type}:${s.bars}`).join("|"))
    assert.equal(structure.form, "random")
    assertStructureInvariants(structure, "battle", "random", `random/${seed}`)
    assert.ok(structure.sections.some((s) => s.type === "chorus"))
    assert.equal(structure.sections[0].type, "intro")
    assert.equal(structure.sections[structure.sections.length - 1].type, "outro")
  }
  assert.ok(lengths.size >= 3, `случайная форма должна давать разную длину: ${[...lengths]}`)
  assert.ok(signatures.size >= 15, `случайных структур слишком мало: ${signatures.size}/40`)
})

test("структура периодически меняется от сида; прогрессия — из опций стиля", () => {
  const structureSignatures = new Set()
  const progressions = new Set()
  for (let seed = 1; seed <= 30; seed += 1) {
    const structure = generateStructure({ seed, style: "night", form: "classic" })
    structureSignatures.add(structure.sections.map((s) => `${s.type}:${s.bars}`).join("|"))
    progressions.add(structure.progression.join())
  }
  assert.ok(structureSignatures.size >= 10, `разных структур: ${structureSignatures.size}/30`)
  assert.ok(progressions.size >= 3, `разных прогрессий: ${progressions.size}`)

  for (const style of STYLE_IDS) {
    for (const seed of [...SEED_MATRIX, 7, 100, 31337]) {
      const progression = chooseProgression(seed, style)
      assert.equal(progression.length, 4)
      assert.ok(STYLES[style].progressionOptions.some((option) => option.join() === progression.join()))
      assert.deepEqual(chooseProgression(seed, style), progression, "chooseProgression детерминирована")
      for (const form of FORM_IDS) {
        assert.deepEqual(
          generateStructure({ seed, style, form }).progression,
          progression,
          "прогрессия не должна зависеть от формы"
        )
      }
    }
  }
  assert.deepEqual(chooseProgression(4821, "night"), [0, 5, 2, 6])
  assert.deepEqual(chooseProgression(4821, "forest"), [0, 3, 6, 4])
  assert.deepEqual(chooseProgression(4821, "battle"), [0, 5, 6, 4])
  // Возвращается копия: мутация результата не портит константы и следующие вызовы.
  const copy = chooseProgression(4821, "night")
  copy[0] = 99
  assert.deepEqual(chooseProgression(4821, "night"), [0, 5, 2, 6])
})

// ────────────────────────────────────────────────────────────────────────────
//  createProject / newSeed
// ────────────────────────────────────────────────────────────────────────────

test("createProject: заготовка по умолчанию — сид 4821, night, classic, 20 тактов", () => {
  const project = createProject()
  assert.equal(project.version, 1)
  assert.equal(project.seed, 4821)
  assert.equal(project.style, "night")
  assert.equal(project.form, "classic")
  assert.equal(project.key, "A")
  assert.equal(project.scale, "minor")
  assert.equal(project.bpm, 100)
  assert.deepEqual(project.progression, [0, 5, 2, 6])
  assert.deepEqual(project.sections, generateStructure({ seed: 4821, style: "night", form: "classic" }).sections)
  assert.deepEqual(project.sections.map((s) => s.type), ["intro", "verse", "chorus", "verse", "chorus", "outro"])
  assert.equal(project.sections.reduce((sum, s) => sum + s.bars, 0), 20)

  const expectedKeys = []
  for (const section of project.sections) for (const trackId of TRACK_IDS) expectedKeys.push(`${trackId}:${section.id}`)
  assert.deepEqual(Object.keys(project.clips).sort(), expectedKeys.sort(), "ровно TRACKS × sections клипов")
  const seeds = deriveClipSeeds(4821, project.sections, "classic")
  for (const [key, clip] of Object.entries(project.clips)) {
    assert.deepEqual(Object.keys(clip).sort(), ["density", "locked", "seed", "variation"])
    assert.ok(Number.isInteger(clip.seed) && clip.seed >= 1 && clip.seed <= 999999, `${key}: сид ${clip.seed}`)
    assert.equal(clip.seed, seeds[key], `${key}: сид должен выводиться из base seed`)
    assert.equal(clip.density, DEFAULT_CLIP_DENSITY)
    assert.equal(clip.variation, DEFAULT_CLIP_VARIATION)
    assert.equal(clip.locked, false)
  }
  assert.deepEqual(project.mix, defaultMix())
  assert.equal(project.mix.master, 0.85)
  assert.deepEqual(project.mix.muted, [])
  assert.deepEqual(project.mix.solo, [])
  assert.deepEqual(project.mix.volumes, Object.fromEntries(TRACKS.map((t) => [t.id, t.defaultVolume])))
  assert.deepEqual(createProject(), project, "createProject детерминирован")
})

test("createProject: опции, дефолты стиля и нормализация сида", () => {
  const forest = createProject({ style: "forest", seed: 7 })
  assert.equal(forest.style, "forest")
  assert.equal(forest.form, "wave", "форма по умолчанию — style.form")
  assert.equal(forest.key, "D")
  assert.equal(forest.scale, "dorian")
  assert.equal(forest.bpm, 86)
  assert.equal(forest.seed, 7)
  assert.deepEqual(forest.sections, generateStructure({ seed: 7, style: "forest", form: "wave" }).sections)
  assert.ok(STYLES.forest.progressionOptions.some((o) => o.join() === forest.progression.join()))

  const battle = createProject({ style: "battle", form: "random" })
  assert.equal(battle.style, "battle")
  assert.equal(battle.form, "random")
  assert.equal(battle.key, "E")
  assert.equal(battle.scale, "phrygian")
  assert.equal(battle.bpm, 132)
  assert.equal(battle.seed, 4821)

  assert.equal(createProject({ seed: 0 }).seed, 0, "0 — валидный сид")
  assert.equal(createProject({ seed: -5 }).seed, 0, "отрицательный сид зажимается в 0")
  assert.equal(createProject({ seed: 12.9 }).seed, 12, "дробный сид → Math.trunc")
  assert.equal(createProject({ seed: 999999 }).seed, 999999)
  assert.equal(createProject({ seed: 1e9 }).seed, 999999)
  assert.equal(createProject({ seed: "abc" }).seed, 4821, "нечисловой сид → 4821")
  assert.equal(createProject({ seed: "" }).seed, 4821)
  assert.equal(createProject({ seed: null }).seed, 4821)
  assert.equal(createProject({ seed: "12345" }).seed, 12345, "числовая строка допустима")
  assert.equal(createProject({ style: "nope", form: "nope" }).style, "night")
  assert.equal(createProject({ style: "nope", form: "nope" }).form, "classic")
})

test("resetProject: сброс сохраняет выбранный тембр и весь микс (volumes, muted, solo, master)", () => {
  let project = createProject({ seed: 777, style: "forest", form: "wave" })
  project = setClipLocked(project, "drums", "s0", true)
  project = setClipParams(project, "bass", "s1", { seed: 1234, density: 0.2, variation: 0.9 })
  project = setMix(project, { trackId: "drums", volume: 0.41, muted: true, solo: false, master: 0.37 })
  project = toggleSolo(project, "melody")
  project = setTrackVolume(project, "arp", 0.13)
  const snapshot = clone(project)

  const reset = resetProject(project)
  assert.deepEqual(project, snapshot, "resetProject не мутирует вход")
  assert.notEqual(reset, project)
  assert.notEqual(reset.clips, project.clips)

  // Всё, кроме микса, — как у новой заготовки ВЫБРАННОГО тембра (forest, форма style.form = wave).
  const fresh = createProject({ style: "forest" })
  assert.deepEqual({ ...reset, mix: fresh.mix }, fresh, "структура, клипы и настройки — как у createProject({style:'forest'})")
  assert.equal(reset.seed, 4821)
  assert.equal(reset.style, "forest", "выбранный тембр сохраняется")
  assert.equal(reset.form, "wave", "форма — style.form выбранного тембра")
  assert.equal(reset.key, "D")
  assert.equal(reset.scale, "dorian")
  assert.equal(reset.bpm, 86)
  assert.deepEqual(reset.progression, fresh.progression, "прогрессия — из progressionOptions выбранного тембра")
  assert.ok(STYLES.forest.progressionOptions.some((o) => o.join() === reset.progression.join()))
  assert.equal(reset.sections.length, fresh.sections.length)
  assert.equal(reset.sections.reduce((sum, s) => sum + s.bars, 0), 16)
  assert.equal(reset.clips["drums:s0"].locked, false, "замки сбрасываются")
  assert.equal(reset.clips["bass:s1"].seed, fresh.clips["bass:s1"].seed, "сиды клипов — новые, как у заготовки")
  assert.equal(reset.clips["bass:s1"].density, DEFAULT_CLIP_DENSITY)

  // Микс — ровно из входного проекта.
  assert.equal(reset.mix.master, 0.37, "мастер сохраняется")
  assert.equal(reset.mix.volumes.drums, 0.41)
  assert.equal(reset.mix.volumes.arp, 0.13)
  assert.equal(reset.mix.volumes.bass, 0.78, "нетронутые громкости остаются прежними")
  assert.deepEqual(reset.mix.muted, ["drums"], "mute сохраняется")
  assert.deepEqual(reset.mix.solo, ["melody"], "solo сохраняется")
  assert.ok(compileScore(reset).events.length > 0)

  // night — как createProject(); fmt/ключ/лад/темп — дефолты каждого тембра.
  const nightReset = resetProject(createProject({ seed: 9, style: "night", form: "contrast" }))
  assert.deepEqual({ ...nightReset, mix: createProject().mix }, createProject(), "night → как createProject()")
  for (const style of ["forest", "battle", "cosmos", "noir", "cavern", "festival", "tundra"]) {
    const src = createProject({ seed: 99, style, form: "random" })
    const srcSnapshot = clone(src)
    const r = resetProject(src)
    assert.deepEqual(src, srcSnapshot, `${style}: resetProject не мутирует вход`)
    assert.equal(r.style, style, `${style}: тембр сохраняется`)
    assert.equal(r.form, STYLES[style].form, `${style}: форма = style.form`)
    assert.equal(r.key, STYLES[style].key, `${style}: key`)
    assert.equal(r.scale, STYLES[style].scale, `${style}: scale`)
    assert.equal(r.bpm, STYLES[style].bpm, `${style}: bpm`)
    assert.equal(r.seed, 4821, `${style}: seed сброшен`)
    assert.ok(STYLES[style].progressionOptions.some((o) => o.join() === r.progression.join()), `${style}: прогрессия из options`)
    const expected = createProject({ style })
    assert.deepEqual({ ...r, mix: expected.mix }, expected, `${style}: структура/клипы заново, как createProject({style})`)
    assert.deepEqual(r.mix, defaultMix(), `${style}: без микса — дефолтный`)
  }

  // Неизвестный/отсутствующий/нестроковый style → night.
  for (const badStyle of ["nope", undefined, null, 42, {}, []]) {
    const r = resetProject({ style: badStyle, mix: { master: 0.33 } })
    assert.equal(r.style, "night", `стиль ${String(badStyle)} → night`)
    assert.equal(r.key, "A")
    assert.equal(r.bpm, 100)
    assert.equal(r.seed, 4821)
    assert.equal(r.mix.master, 0.33, "микс сохраняется и при неизвестном стиле")
  }

  // Частичный/битый микс: недостающее — дефолты, значения зажаты, дубли/мусор чистятся.
  const partial = resetProject({ mix: { volumes: { drums: 5, bass: -1 }, muted: ["drums", "drums", "nope"], solo: "x", master: 2 } })
  assert.equal(partial.mix.volumes.drums, 1)
  assert.equal(partial.mix.volumes.bass, 0)
  assert.equal(partial.mix.volumes.chords, 0.68)
  assert.equal(partial.mix.volumes.melody, 0.72)
  assert.equal(partial.mix.volumes.texture, 0.55)
  assert.deepEqual(partial.mix.muted, ["drums"])
  assert.deepEqual(partial.mix.solo, [])
  assert.equal(partial.mix.master, 1)
  assert.deepEqual(resetProject(undefined).mix, defaultMix())
  assert.deepEqual(resetProject({}), createProject(), "без микса — заготовка с дефолтным миксом")
  assert.equal(resetProject({}).style, "night")
  assert.equal(resetProject(null).seed, 4821)
  assert.equal(resetProject(null).mix.master, 0.85)
  // Вход с произвольными полями не ломает сброс.
  assert.equal(resetProject({ style: "cosmos", seed: 0, bpm: 200, key: "C", scale: "major", form: "random", sections: [], clips: {} }).style, "cosmos")
})

test("newSeed: целое 1..999999, воспроизводимо от rng", () => {
  const rng = makeRng(11)
  const values = Array.from({ length: 50 }, () => newSeed(rng))
  for (const value of values) {
    assert.ok(Number.isInteger(value) && value >= 1 && value <= 999999, `сид ${value}`)
  }
  assert.ok(new Set(values).size > 30, "сиды должны быть разнообразными")
  const repeatRng = makeRng(11)
  assert.deepEqual(values, Array.from({ length: 50 }, () => newSeed(repeatRng)))
  assert.equal(newSeed(() => 0), 1)
  assert.equal(newSeed(() => 0.9999999), 999999)
  assert.equal(newSeed(() => 1), 999999)
  assert.ok(Number.isInteger(newSeed()))
})

// ────────────────────────────────────────────────────────────────────────────
//  Клипы: формат, детерминизм, теория
// ────────────────────────────────────────────────────────────────────────────

test("generateClip: формат событий, сетка, границы и vel для всех дорожек", () => {
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of [42, 4821, 999999]) {
        const project = createProject({ seed, style, form })
        for (const section of project.sections) {
          for (const trackId of TRACK_IDS) {
            const tag = `${style}/${form}/${seed}/${trackId}/${section.id}`
            const result = generateClip(project, trackId, section.id)
            assertClipShape(project, section, trackId, result, tag)
          }
        }
      }
    }
  }
})

test("generateClip: детерминирован; info содержит алгоритм и человеческое описание", () => {
  const project = createProject({ seed: 777, style: "battle", form: "contrast" })
  for (const section of project.sections) {
    for (const trackId of TRACK_IDS) {
      const first = generateClip(project, trackId, section.id)
      const second = generateClip(project, trackId, section.id)
      assert.deepEqual(first, second, `${trackId}/${section.id}: не детерминирован`)
      assert.equal(typeof first.info.algorithm, "string")
      assert.equal(typeof first.info.summary, "string")
      assert.ok(first.info.algorithm.length > 0)
      assert.ok(first.info.summary.length > 20)
      assert.ok(first.info.summary.includes(String(first.events.length)), "summary упоминает число событий")
      assert.deepEqual(Object.keys(first.info).sort(), ["algorithm", "summary"])
      assert.deepEqual(Object.keys(first).sort(), ["events", "info"])
    }
  }
  // Смена только clip.seed меняет только этот клип.
  const base = createProject({ seed: 4821 })
  const chorus = base.sections.find((s) => s.type === "chorus")
  for (const trackId of TRACK_IDS) {
    const before = generateClip(base, trackId, chorus.id).events
    const changed = setClipParams(base, trackId, chorus.id, { seed: 424242 })
    const after = generateClip(changed, trackId, chorus.id).events
    if (trackId === "fx") {
      // v2.9: переходы form-aware и от сида клипа не зависят (только от секции/соседей/вариации).
      assert.deepEqual(after, before, "fx: смена сида клипа не меняет переход")
    } else {
      assert.notDeepEqual(after, before, `${trackId}: смена сида должна менять паттерн`)
    }
    for (const other of TRACK_IDS) {
      if (other === trackId) continue
      assert.deepEqual(
        generateClip(changed, other, chorus.id).events,
        generateClip(base, other, chorus.id).events,
        `смена сида ${trackId} не должна менять клип ${other}`
      )
    }
    // Другие секции той же дорожки не изменились.
    for (const otherSection of base.sections) {
      if (otherSection.id === chorus.id) continue
      assert.deepEqual(
        generateClip(changed, trackId, otherSection.id).events,
        generateClip(base, trackId, otherSection.id).events,
        `смена сида клипа не должна менять ${trackId}/${otherSection.id}`
      )
    }
  }
})

test("generateClip: разные сиды дают заметно разные паттерны в рамках стиля", () => {
  for (const trackId of TRACK_IDS) {
    for (const style of STYLE_IDS) {
      const signatures = new Set()
      for (let i = 0; i < 12; i += 1) {
        const base = createProject({ seed: 100 + i * 37, style, form: "classic" })
        const chorus = base.sections.find((s) => s.type === "chorus")
        const project = setClipParams(base, trackId, chorus.id, { seed: 1000 + i * 131 })
        const events = generateClip(project, trackId, chorus.id).events
        signatures.add(JSON.stringify(events.map((e) => [e.beat, e.dur, e.midi ?? e.drum ?? e.fx, e.vel])))
      }
      if (trackId === "fx") {
        assert.ok(signatures.size >= 1, `${style}/fx: переходы детерминированы формой`)
      } else {
        assert.ok(signatures.size >= 10, `${style}/${trackId}: различных паттернов ${signatures.size}/12`)
      }
    }
  }
})

test("generateClip: понятные ошибки на неизвестные дорожку/секцию и не-проект", () => {
  const project = createProject()
  assert.throws(() => generateClip(project, "nope", "s0"), /неизвестная дорожка/i)
  assert.throws(() => generateClip(project, "drums", "s999"), /неизвестная секция/i)
  assert.throws(() => generateClip(null, "drums", "s0"), /проект/i)
  assert.throws(() => generateClip(project, 42, "s0"), /неизвестная дорожка/i)
})

test("generateClip не фильтрует по энергии: паттерн есть у каждого клипа, gating — в compileScore", () => {
  const project = createProject({ seed: 4821 })
  const intro = project.sections[0]
  assert.ok(intro.energy < 0.35, "во вступлении барабаны должны спать")
  // v2.9: перкуссия молчит в intro/outro, fx может быть пустым на тихом стыке — это нормально.
  const mayBeEmpty = (trackId) => trackId === "perc" || trackId === "fx"
  for (const trackId of TRACK_IDS) {
    if (!mayBeEmpty(trackId)) assert.ok(generateClip(project, trackId, intro.id).events.length > 0, `пустой клип ${trackId} во вступлении`)
  }
  const silent = setSectionParams(project, intro.id, { energy: 0 })
  for (const trackId of TRACK_IDS) {
    if (!mayBeEmpty(trackId)) assert.ok(generateClip(silent, trackId, intro.id).events.length > 0, `при энергии 0 клип ${trackId} не должен исчезать`)
  }
  const score = compileScore(silent)
  assert.deepEqual(score.sections[0].activeTracks, ["chords", "fx"])
  const introEvents = score.events.filter((e) => e.sectionId === intro.id)
  assert.ok(introEvents.length > 0)
  assert.ok(introEvents.every((e) => e.track === "chords" || e.track === "fx"))
})

test("ударные: стилевые грувы — night, forest, battle", () => {
  for (const seed of [4821, 12345, 777]) {
    // night: бочка на каждую четверть; один основной бэкбит на секцию
    // (куплет — клэп, припев — снейр; второй — лишь редкий слой в припеве),
    // 8-е хэты в каждом такте.
    const night = createProject({ seed, style: "night", form: "classic" })
    for (const section of night.sections) {
      const events = generateClip(night, "drums", section.id).events
      const at = (beat, drum) => events.some((e) => Math.abs(e.beat - beat) < 1e-9 && e.drum === drum)
      for (let bar = 0; bar < section.bars; bar += 1) {
        for (const quarter of [0, 1, 2, 3]) {
          assert.ok(at(bar * 4 + quarter, "kick"), `night/${seed}/${section.id}: нет бочки на доле ${quarter + 1} такта ${bar}`)
        }
        for (const backbeat of [1, 3]) {
          const beat = bar * 4 + backbeat
          assert.ok(at(beat, "clap") || at(beat, "snare"), `night/${seed}/${section.id}: нет бэкбита на ${backbeat + 1}-й доле такта ${bar}`)
          if (section.type === "chorus") {
            assert.ok(at(beat, "snare"), `night/${seed}/${section.id}: в припеве основной бэкбит — снейр`)
          } else {
            assert.ok(at(beat, "clap"), `night/${seed}/${section.id}: в куплете/бридже основной бэкбит — клэп`)
            if (section.type !== "build") {
              // В build снейр-ролл в конце секции законно накрывает бэкбит;
              // в остальных не-припевных секциях снейр — только призвук/филл.
              assert.ok(!at(beat, "snare"), `night/${seed}/${section.id}: снейр не должен дублировать клэп на ${backbeat + 1}-й доле (только призвуки/филлы)`)
            }
          }
        }
        assert.ok(
          events.some((e) => (e.drum === "hat" || e.drum === "openhat") && e.beat >= bar * 4 && e.beat < bar * 4 + 4),
          `night/${seed}/${section.id}: нет хэтов в такте ${bar}`
        )
      }
    }

    // forest: мягкий грув — бочка, шейкер, рим, томы.
    const forest = createProject({ seed, style: "forest", form: "wave" })
    let forestHasTom = false
    for (const section of forest.sections) {
      const events = generateClip(forest, "drums", section.id).events
      const at = (beat, drum) => events.some((e) => Math.abs(e.beat - beat) < 1e-9 && e.drum === drum)
      for (let bar = 0; bar < section.bars; bar += 1) {
        assert.ok(at(bar * 4, "kick"), `forest/${seed}/${section.id}: нет мягкой бочки в такте ${bar}`)
        assert.ok(at(bar * 4 + 1, "rim"), `forest: нет рима на 2-й доле в такте ${bar}`)
        assert.ok(at(bar * 4 + 3, "rim"), `forest: нет рима на 4-й доле в такте ${bar}`)
        assert.ok(
          events.some((e) => e.drum === "shaker" && e.beat >= bar * 4 && e.beat < bar * 4 + 4),
          `forest/${seed}/${section.id}: нет шейкера в такте ${bar}`
        )
      }
      if (events.some((e) => e.drum === "tom")) forestHasTom = true
      assert.ok(!events.some((e) => e.drum === "crash" && section.type !== "chorus"), "forest: крэш только в припеве")
    }
    assert.ok(forestHasTom, `forest/${seed}: томы — характерный элемент лесного грува, но их нет во всём треке`)

    // battle: двойная бочка 8-ми (в куплете/бридже один подхват снят — 7 из 8),
    // снейр на 2 и 4, томы; в припеве — полная бочка и том на 4-й доле.
    const battle = createProject({ seed, style: "battle", form: "contrast" })
    let battleHasTom = false
    for (const section of battle.sections) {
      const events = generateClip(battle, "drums", section.id).events
      const at = (beat, drum) => events.some((e) => Math.abs(e.beat - beat) < 1e-9 && e.drum === drum)
      const isFullKick = section.type === "chorus" || section.type === "build"
      for (let bar = 0; bar < section.bars; bar += 1) {
        const kickOffsets = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].filter((offset) => at(bar * 4 + offset, "kick"))
        if (isFullKick) {
          assert.equal(kickOffsets.length, 8, `battle/${seed}/${section.id}: в ${section.type} нужна полная двойная бочка 8-ми в такте ${bar}`)
        } else {
          assert.ok(kickOffsets.length >= 7, `battle/${seed}/${section.id}: в такте ${bar} мало двойной бочки (${kickOffsets.length} из 8)`)
        }
        for (const backbeat of [1, 3]) assert.ok(at(bar * 4 + backbeat, "snare"), `battle: нет снейра на бэкбите`)
        if (section.type === "chorus") {
          assert.ok(at(bar * 4 + 3.5, "tom"), `battle/${seed}/${section.id}: в припеве нет тома на 4-й доле такта ${bar}`)
        }
        assert.ok(
          events.some((e) => (e.drum === "hat" || e.drum === "openhat") && e.beat >= bar * 4 && e.beat < bar * 4 + 4),
          `battle/${seed}/${section.id}: нет хэтов в такте ${bar}`
        )
      }
      if (events.some((e) => e.drum === "tom")) battleHasTom = true
    }
    assert.ok(battleHasTom, `battle/${seed}: томы должны быть слышны`)
  }
})

test("ударные: build нарастает снейр-роллом, chorus полнее куплета", () => {
  for (const style of STYLE_IDS) {
    const project = findProject((p) => p.sections.some((s) => s.type === "build") && p.sections.some((s) => s.type === "chorus"), { style })
    const build = project.sections.find((s) => s.type === "build")
    const endBeat = build.bars * 4
    const roll = generateClip(project, "drums", build.id).events.filter((e) => e.drum === "snare" && e.beat >= endBeat - 2 && e.beat < endBeat)
    assert.ok(roll.length >= 7, `${style}: в build мало снейров в последних 2 долях (${roll.length})`)
    assert.ok(
      generateClip(project, "fx", build.id).events.some((e) => e.fx === "riser"),
      `${style}: в build нет riser (теперь на дорожке fx)`
    )
  }

  for (const style of STYLE_IDS) {
    for (const seed of [1, 2, 3]) {
      const project = createProject({ seed, style, form: "classic" })
      const verse = project.sections.find((s) => s.type === "verse" && s.bars === 4)
      assert.ok(verse, `${style}/${seed}: нет 4-тактового куплета`)
      const chorusProject = setSectionParams(project, verse.id, { type: "chorus" })
      assert.equal(chorusProject.sections.find((s) => s.id === verse.id).bars, verse.bars, "смена типа не должна менять такты")
      const verseDrums = generateClip(project, "drums", verse.id).events
      const chorusDrums = generateClip(chorusProject, "drums", verse.id).events
      assert.ok(chorusDrums.length > verseDrums.length, `${style}/${seed}: припев должен быть полнее (${verseDrums.length} → ${chorusDrums.length})`)
      assert.ok(chorusDrums.some((e) => e.drum === "crash" && e.beat < 0.01), `${style}/${seed}: в припеве нет крэша в начале`)
      assert.ok(chorusDrums.some((e) => e.drum === "snare" && (Math.abs(e.beat % 4 - 1) < 1e-9 || Math.abs(e.beat % 4 - 3) < 1e-9)), `${style}/${seed}: в припеве нет снейра на 2/4`)
    }
  }
})

test("бас: корень на начале каждого такта октавой ниже, только тоны аккорда, монофония", () => {
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of [4821, 12345]) {
        const project = createProject({ seed, style, form })
        for (const section of project.sections) {
          const tag = `${style}/${form}/${seed}/bass/${section.id}`
          const events = assertClipShape(project, section, "bass", generateClip(project, "bass", section.id), tag)
          assertHarmony(project, section, "bass", events, tag)
        }
      }
    }
  }
})

test("гармония: трезвучие на сильной доле каждого такта; 7/9 — по стилю и вариации; перевзятия по плотности", () => {
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of [4821, 12345]) {
        const project = createProject({ seed, style, form })
        for (const section of project.sections) {
          const tag = `${style}/${form}/${seed}/chords/${section.id}`
          const events = assertClipShape(project, section, "chords", generateClip(project, "chords", section.id), tag)
          assertHarmony(project, section, "chords", events, tag)
        }
      }
    }
  }

  // Стилевые расширения: forest — add9, night/battle — 7-я ступень; при высокой вариации их больше.
  const base = createProject({ seed: 4821, style: "forest", form: "classic" })
  const chorus = base.sections.find((s) => s.type === "chorus")
  const extCount = (variation) => {
    const key = `chords:${chorus.id}`
    const p = { ...base, clips: { ...base.clips, [key]: { ...base.clips[key], variation } } }
    const events = generateClip(p, "chords", chorus.id).events
    return events.filter((e) => {
      const triad = new Set(chordAt(base, Math.floor(e.beat / 4)).notes.map(pc))
      return !triad.has(pc(e.midi))
    }).length
  }
  assert.ok(extCount(0.95) > extCount(0.05), "вариация должна увеличивать число расширенных аккордов")

  // Плотность: повторные взятия и октавные удвоения добавляют ноты.
  const night = createProject({ seed: 4821, style: "night", form: "classic" })
  const nightChorus = night.sections.find((s) => s.type === "chorus")
  const withDensity = (density) => {
    const key = `chords:${nightChorus.id}`
    return { ...night, clips: { ...night.clips, [key]: { ...night.clips[key], density, variation: 0.45 } } }
  }
  const lowChords = generateClip(withDensity(0.1), "chords", nightChorus.id).events
  const highChords = generateClip(withDensity(0.9), "chords", nightChorus.id).events
  assert.ok(highChords.length > lowChords.length, "высокая плотность должна добавлять аккордовые ноты")
  assert.ok(lowChords.length >= nightChorus.bars * 3, "в каждом такте звучит трезвучие")
})

test("арпеджио: только тоны аккорда, лестница из двух октав, монофония, паузы", () => {
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of [4821, 12345]) {
        const project = createProject({ seed, style, form })
        for (const section of project.sections) {
          const tag = `${style}/${form}/${seed}/arp/${section.id}`
          const events = assertClipShape(project, section, "arp", generateClip(project, "arp", section.id), tag)
          assertHarmony(project, section, "arp", events, tag)
          for (let bar = 0; bar < section.bars; bar += 1) {
            assert.ok(events.some((e) => Math.abs(e.beat - bar * 4) < 1e-9), `${tag}: нет арпеджио на начале такта ${bar}`)
          }
        }
      }
    }
  }
  // При плотности 0.1 есть паузы (не все 16-е заняты), при 0.95 — почти все.
  const base = createProject({ seed: 4821, style: "night", form: "classic" })
  const chorus = base.sections.find((s) => s.type === "chorus")
  const densityEvents = (density) => {
    const key = `arp:${chorus.id}`
    return generateClip({ ...base, clips: { ...base.clips, [key]: { ...base.clips[key], density, variation: 0.45 } } }, "arp", chorus.id).events
  }
  const low = densityEvents(0.1)
  const high = densityEvents(0.95)
  assert.ok(high.length > low.length, "плотность должна добавлять ноты арпеджио")
  assert.ok(low.length < chorus.bars * 16 - 8, "при низкой плотности должны быть паузы")
})

test("мелодия: диапазон, лад, сильные доли — тоны аккорда, устойчивые финалы фраз, мотив", () => {
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of [4821, 12345]) {
        const project = createProject({ seed, style, form })
        for (const section of project.sections) {
          const tag = `${style}/${form}/${seed}/melody/${section.id}`
          const events = assertClipShape(project, section, "melody", generateClip(project, "melody", section.id), tag)
          assertHarmony(project, section, "melody", events, tag)
          // Каждая фраза (2 такта) завершается выдержанной устойчивой нотой.
          const finals = events.filter((e, i) => i === events.length - 1 || Math.floor(events[i + 1].beat / 8) !== Math.floor(e.beat / 8))
          assert.equal(finals.length, section.bars / 2, `${tag}: число фраз`)
          for (const final of finals) assert.ok(final.dur >= 1.85, `${tag}: финал фразы короткий (${final.dur})`)
        }
      }
    }
  }

  // План мотива отражается в info.algorithm: A; A A'; A A' B A''.
  const project = createProject({ seed: 4821 })
  const verse = project.sections.find((s) => s.type === "verse" && s.bars === 4)
  const algorithmFor = (bars) => {
    const p = setSectionParams(project, verse.id, { bars })
    return generateClip(p, "melody", verse.id).info.algorithm
  }
  assert.ok(algorithmFor(2).includes("A") && !algorithmFor(2).includes("→"), `2 такта: ${algorithmFor(2)}`)
  assert.ok(algorithmFor(4).includes("A → A′"), `4 такта: ${algorithmFor(4)}`)
  assert.ok(algorithmFor(8).includes("A → A′ → B → A″"), `8 тактов: ${algorithmFor(8)}`)
})

test("атмосфера: дрон и воздух на всю секцию, chime в ладу, только air/chime/drone, vel 0.2–0.55", () => {
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of [42, 4821, 999999]) {
        const project = createProject({ seed, style, form })
        for (const section of project.sections) {
          const tag = `${style}/${form}/${seed}/texture/${section.id}`
          const events = assertClipShape(project, section, "texture", generateClip(project, "texture", section.id), tag)
          const endBeat = section.bars * 4
          const drone = events.filter((e) => e.fx === "drone")
          const air = events.filter((e) => e.fx === "air")
          assert.equal(drone.length, 1, `${tag}: ровно один дрон`)
          assert.equal(air.length, 1, `${tag}: ровно один air`)
          assert.equal(drone[0].beat, 0)
          assert.equal(air[0].beat, 0)
          assert.ok(Math.abs(drone[0].dur - endBeat) < 1e-9, `${tag}: дрон не на всю секцию`)
          assert.ok(Math.abs(air[0].dur - endBeat) < 1e-9, `${tag}: air не на всю секцию`)
          assert.equal(drone[0].midi, tonicOf(project) - 12, `${tag}: дрон не на тонике`)

          const chimes = events.filter((e) => e.fx === "chime")
          assert.ok(chimes.length >= 1, `${tag}: нет chime`)
          assert.ok(chimes.length <= 6, `${tag}: chime должны быть редкими (${chimes.length})`)
          for (const chime of chimes) assert.ok(pc(chime.midi) >= 0 && scalePcsOf(project).has(pc(chime.midi)))

          // v2.9: riser/impact/reverse/downlift ушли в дорожку fx; texture — только air/chime/drone.
          for (const e of events) assert.ok(["air", "chime", "drone"].includes(e.fx), `${tag}: texture не должна содержать ${e.fx}`)
        }
      }
    }
  }
})

test("generateClip: все тональности и лады дают валидные связные события", () => {
  for (const style of STYLE_IDS) {
    for (const scaleId of SCALE_IDS) {
      for (const keyId of KEY_IDS) {
        let project = createProject({ seed: 4821 + keyId.charCodeAt(0), style })
        project = setScale(project, scaleId)
        project = setKey(project, keyId)
        const scalePcs = scalePcsOf(project)
        for (const section of project.sections) {
          for (const trackId of ["bass", "chords", "arp", "melody"]) {
            const tag = `${style}/${keyId}/${scaleId}/${trackId}/${section.id}`
            const events = generateClip(project, trackId, section.id).events
            assert.ok(events.length > 0, `${tag}: пустой клип`)
            for (const event of events) {
              assert.ok(scalePcs.has(pc(event.midi)), `${tag}: ${noteName(event.midi)} не в ладу`)
              assert.ok(event.beat >= 0 && event.beat < section.bars * 4, `${tag}: beat`)
              assert.ok(event.beat + event.dur <= section.bars * 4 + 1e-9, `${tag}: выход за секцию`)
              if (trackId === "bass") assert.ok(chordAt(project, Math.floor(event.beat / 4)).pcs.has(pc(event.midi)), `${tag}: бас не тон аккорда`)
              if (trackId === "arp") assert.ok(chordAt(project, Math.floor(event.beat / 4)).pcs.has(pc(event.midi)), `${tag}: арп не тон аккорда`)
              if (trackId === "melody" && Math.abs(event.beat - Math.round(event.beat)) < 1e-9) {
                assert.ok(chordAt(project, Math.floor(event.beat / 4)).pcs.has(pc(event.midi)), `${tag}: мелодия на доле не тон аккорда`)
              }
            }
          }
          const texture = generateClip(project, "texture", section.id).events
          for (const chime of texture.filter((e) => e.fx === "chime")) assert.ok(scalePcs.has(pc(chime.midi)), `${style}/${keyId}/${scaleId}: chime вне лада`)
        }
        const score = compileScore(project)
        assert.ok(score.events.length > 0)
        for (const event of score.events) {
          if (event.track === "drums" || event.track === "perc" || event.track === "fx" || event.track === "texture") continue
          assert.ok(scalePcs.has(pc(event.midi)), `${style}/${keyId}/${scaleId}: событие партитуры вне лада`)
        }
      }
    }
  }
})

test("density: высокая плотность добавляет события, низкая — разрежает; gating не зависит от плотности", () => {
  // Монотонность: высокая плотность — надмножество низкой (для всех дорожек/секций/стилей/форм).
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (const seed of [42, 4821, 12345]) {
        const base = createProject({ seed, style, form })
        for (const section of base.sections) {
          for (const trackId of TRACK_IDS) {
            const key = `${trackId}:${section.id}`
            const withDensity = (density) => ({ ...base, clips: { ...base.clips, [key]: { ...base.clips[key], density, variation: 0.45 } } })
            const low = generateClip(withDensity(0.1), trackId, section.id).events
            const high = generateClip(withDensity(0.9), trackId, section.id).events
            // Легаси-барабаны (battle) изредка не монотонны из-за условных бросков rng;
            // на новых формах допускаем для drums расхождение ≤2 событий, остальные — строго.
            const tolerance = NEW_FORM_IDS.includes(form) && trackId === "drums" ? 2 : 0
            assert.ok(
              high.length >= low.length - tolerance,
              `${style}/${form}/${seed} ${key}: плотность 0.9 дала меньше событий (${low.length} → ${high.length})`
            )
          }
        }
      }
    }
  }

  // На припевах прирост строгий у ритмических/мелодических дорожек; у атмосферы — хотя бы иногда.
  let textureStrict = 0
  for (const style of STYLE_IDS) {
    for (let seed = 1; seed <= 6; seed += 1) {
      const base = createProject({ seed, style })
      const chorus = base.sections.find((s) => s.type === "chorus")
      assert.ok(chorus, `${style}/${seed}: нет припева`)
      for (const trackId of TRACK_IDS) {
        const key = `${trackId}:${chorus.id}`
        const withDensity = (density) => ({ ...base, clips: { ...base.clips, [key]: { ...base.clips[key], density, variation: 0.45 } } })
        const low = generateClip(withDensity(0.05), trackId, chorus.id).events
        const high = generateClip(withDensity(0.95), trackId, chorus.id).events
        if (trackId === "fx") {
          // fx form-aware: плотность клипа на переходы не влияет.
          assert.ok(high.length >= low.length, `${style}/${seed}/chorus/fx: плотность не должна уменьшать переходы`)
        } else if (trackId === "texture") {
          if (high.length > low.length) textureStrict += 1
        } else {
          assert.ok(high.length > low.length, `${style}/${seed}/chorus/${trackId}: плотность не добавила событий (${low.length} → ${high.length})`)
        }
      }
    }
  }
  assert.ok(textureStrict >= 3, `плотность почти не влияет на атмосферу (${textureStrict} из 18)`)

  // Явный пример: 4-тактовый припев night — больше событий на всех дорожках.
  const base = createProject({ seed: 1, style: "night" })
  const chorus = base.sections.find((s) => s.type === "chorus")
  for (const trackId of ["drums", "bass", "chords", "arp", "melody"]) {
    const key = `${trackId}:${chorus.id}`
    const withDensity = (density) => ({ ...base, clips: { ...base.clips, [key]: { ...base.clips[key], density, variation: 0.45 } } })
    assert.ok(generateClip(withDensity(0.95), trackId, chorus.id).events.length > generateClip(withDensity(0.05), trackId, chorus.id).events.length)
  }
})

test("variation: меняет рисунок, контур и украшения, а не только громкость", () => {
  for (const style of STYLE_IDS) {
    const changed = Object.fromEntries(TRACK_IDS.map((trackId) => [trackId, 0]))
    for (let seed = 1; seed <= 8; seed += 1) {
      const base = createProject({ seed, style })
      const chorus = base.sections.find((s) => s.type === "chorus")
      for (const trackId of TRACK_IDS) {
        const key = `${trackId}:${chorus.id}`
        const withVariation = (variation) => ({ ...base, clips: { ...base.clips, [key]: { ...base.clips[key], density: 0.62, variation } } })
        const low = generateClip(withVariation(0.05), trackId, chorus.id).events
        const high = generateClip(withVariation(0.95), trackId, chorus.id).events
        if (JSON.stringify(low) !== JSON.stringify(high)) changed[trackId] += 1
      }
    }
    for (const trackId of ["drums", "bass", "chords", "arp", "melody"]) {
      assert.equal(changed[trackId], 8, `${style}/${trackId}: вариация должна менять паттерн во всех 8 сидах (изменилось ${changed[trackId]})`)
    }
    assert.ok(changed.texture >= 2, `${style}/texture: вариация почти не влияет (${changed.texture}/8)`)
  }

  // Арпеджио: количество нот от вариации не растёт (это делает плотность), но
  // направление/октавы меняются — последовательность высот другая.
  const base = createProject({ seed: 3, style: "night" })
  const chorus = base.sections.find((s) => s.type === "chorus")
  const key = `arp:${chorus.id}`
  const withVariation = (variation) => ({ ...base, clips: { ...base.clips, [key]: { ...base.clips[key], variation } } })
  const low = generateClip(withVariation(0.05), "arp", chorus.id).events
  const high = generateClip(withVariation(0.95), "arp", chorus.id).events
  assert.notDeepEqual(low.map((e) => e.midi), high.map((e) => e.midi), "вариация должна менять рисунок арпеджио")
})

test("бюджет событий: v2.9 дефолт 792 (9 дорожек), длинные треки ≤ ~1350; плотность — рычаг", () => {
  // Дефолтный проект v2.9 (сид 4821, 20 тактов, 9 дорожек): 792 события.
  // К старым 575 добавились: perc 85, keys 128, fx 6; texture 19→17 (ушли riser/impact).
  const project = createProject()
  const score = compileScore(project)
  const byTrack = Object.fromEntries(TRACK_IDS.map((id) => [id, 0]))
  for (const event of score.events) byTrack[event.track] += 1
  assert.equal(score.totalBars, 20)
  assert.equal(score.events.length, 792, "дефолтный проект v2.9: 792 события")
  assert.deepEqual(byTrack, { drums: 249, perc: 85, bass: 126, chords: 70, keys: 128, arp: 72, melody: 39, fx: 6, texture: 17 })
  assert.ok(score.events.length >= 730 && score.events.length <= 860, `цель 730–860, получено ${score.events.length}`)
  assert.ok(byTrack.drums >= 240 && byTrack.drums <= 280, `drums ${byTrack.drums}`)
  assert.ok(byTrack.bass >= 120 && byTrack.bass <= 150, `bass ${byTrack.bass}`)
  assert.ok(byTrack.chords >= 70 && byTrack.chords <= 90, `chords ${byTrack.chords}`)
  assert.ok(byTrack.arp >= 70 && byTrack.arp <= 85, `arp ${byTrack.arp}`)
  assert.ok(byTrack.melody >= 25 && byTrack.melody <= 55, `melody ${byTrack.melody}`)
  assert.ok(byTrack.texture >= 10 && byTrack.texture <= 25, `texture ${byTrack.texture}`)
  assert.ok(byTrack.perc >= 60 && byTrack.perc <= 110, `perc ${byTrack.perc}`)
  assert.ok(byTrack.keys >= 90 && byTrack.keys <= 150, `keys ${byTrack.keys}`)
  assert.ok(byTrack.fx >= 4 && byTrack.fx <= 10, `fx ${byTrack.fx}`)

  // Ударные по тактам: куплет 10–17, припев 14–19 (а не 21–23, как при старой плотности).
  for (const section of project.sections) {
    if (section.type !== "verse" && section.type !== "chorus") continue
    const perBar = generateClip(project, "drums", section.id).events.length / section.bars
    if (section.type === "verse") assert.ok(perBar >= 10 && perBar <= 17, `куплет ${section.id}: ${perBar.toFixed(1)} ударов/такт`)
    else assert.ok(perBar >= 14 && perBar <= 19, `припев ${section.id}: ${perBar.toFixed(1)} ударов/такт`)
  }

  // Плотность — по-прежнему сильный рычаг: весь трек на 0.1/0.9 заметно беднее/богаче.
  const withDensity = (density) => ({
    ...project,
    clips: Object.fromEntries(Object.entries(project.clips).map(([key, clip]) => [key, { ...clip, density }])),
  })
  const low = compileScore(withDensity(0.1)).events.length
  const high = compileScore(withDensity(0.9)).events.length
  assert.ok(low < score.events.length, `низкая плотность: ${low} vs ${score.events.length}`)
  assert.ok(high > score.events.length, `высокая плотность: ${high} vs ${score.events.length}`)
  assert.ok(high >= low * 1.4, `плотность должна заметно менять число событий: ${low} → ${high}`)
  assert.ok(high >= 680, `на высокой плотности трек должен оставаться полным: ${high}`)

  // Бюджет длинных треков: выборка 3 стиля × 4 формы × 50 сидов.
  let max20 = 0
  let max24 = 0
  let count20 = 0
  let count24 = 0
  for (const style of STYLE_IDS) {
    for (const form of FORM_IDS) {
      for (let i = 1; i <= 50; i += 1) {
        const p = createProject({ seed: i * 13, style, form })
        const total = compileScore(p).events.length
        const bars = p.sections.reduce((sum, s) => sum + s.bars, 0)
        if (bars === 20) {
          max20 = Math.max(max20, total)
          count20 += 1
        }
        if (bars === 24) {
          max24 = Math.max(max24, total)
          count24 += 1
        }
      }
    }
  }
  assert.ok(count20 >= 50 && count24 >= 100, `в выборке мало 20/24-тактовых проектов: ${count20}/${count24}`)
  // v2.9: 9 дорожек (perc/keys/fx) поднимают бюджет: 20 тактов ≤ ~1100, 24 такта ≤ ~1250.
  assert.ok(max20 <= 1200, `20 тактов: максимум ${max20} событий (цель ≤ ~1200)`)
  assert.ok(max24 <= 1350, `24 такта: максимум ${max24} событий (цель ≤ ~1350)`)
})

// ────────────────────────────────────────────────────────────────────────────
//  compileScore
// ────────────────────────────────────────────────────────────────────────────

test("compileScore: только активные слои, абсолютные доли, track/sectionId, сортировка", () => {
  const project = createProject({ seed: 4821 })
  assert.deepEqual(project.sections.map((s) => s.activeTracks ?? null), project.sections.map(() => null))

  const snapshot = clone(project)
  const score = compileScore(project)
  assert.deepEqual(project, snapshot, "compileScore не должна мутировать проект")
  assert.deepEqual(compileScore(project), score, "compileScore детерминирована")

  assert.equal(score.style, "night")
  assert.equal(score.bpm, 100)
  assert.equal(score.key, "A")
  assert.equal(score.scale, "minor")
  assert.equal(score.form, "classic")
  assert.deepEqual(score.progression, [0, 5, 2, 6])
  assert.equal(score.seed, 4821)
  assert.equal(score.totalBars, 20)
  assert.equal(score.totalBeats, 80)

  // Ожидаемая активность по порогам.
  const expectedActive = project.sections.map((section) => TRACKS.filter((t) => section.energy >= t.minEnergy).map((t) => t.id))
  assert.deepEqual(score.sections.map((s) => s.activeTracks), expectedActive)
  assert.deepEqual(expectedActive[0], ["bass", "chords", "fx"], "intro: бас, гармония и fx (minEnergy 0)")
  assert.deepEqual(expectedActive[1], ["drums", "perc", "bass", "chords", "fx", "texture"], "verse .51: +perc (≥.48)")
  assert.deepEqual(expectedActive[2], ["drums", "perc", "bass", "chords", "keys", "arp", "melody", "fx", "texture"], "chorus: все 9 дорожек")
  assert.deepEqual(expectedActive[3], ["drums", "bass", "chords", "fx", "texture"], "verse .47: без perc/keys")
  assert.deepEqual(expectedActive[5], ["bass", "chords", "fx"], "outro")

  // Секции: startBeat/endBeat/activeTracks + исходные поля.
  let cursor = 0
  score.sections.forEach((section, index) => {
    const source = project.sections[index]
    assert.equal(section.startBeat, cursor)
    assert.equal(section.endBeat, cursor + source.bars * 4)
    cursor = section.endBeat
    assert.deepEqual(section, { ...source, startBeat: section.startBeat, endBeat: section.endBeat, activeTracks: expectedActive[index] })
  })
  assert.equal(cursor, score.totalBeats)

  // События: ровно объединение активных клипов с абсолютными долями.
  const expectedEvents = []
  for (const section of score.sections) {
    for (const trackId of section.activeTracks) {
      for (const event of generateClip(project, trackId, section.id).events) {
        expectedEvents.push({ ...event, beat: event.beat + section.startBeat, track: trackId, sectionId: section.id })
      }
    }
  }
  expectedEvents.sort((a, b) => a.beat - b.beat || TRACK_INDEX[a.track] - TRACK_INDEX[b.track])
  assert.deepEqual(score.events, expectedEvents, "события партитуры должны совпадать с активными клипами")

  // Сортировка: beat, затем порядок дорожек (TRACK_IDS).
  for (let i = 1; i < score.events.length; i += 1) {
    const prev = score.events[i - 1]
    const cur = score.events[i]
    assert.ok(prev.beat <= cur.beat + 1e-9, `события не по beat на позиции ${i}`)
    if (Math.abs(prev.beat - cur.beat) < 1e-9) {
      assert.ok(TRACK_INDEX[prev.track] <= TRACK_INDEX[cur.track], `при равном beat нарушен порядок дорожек на позиции ${i}`)
    }
  }
  // В партитуре нет неактивных дорожек; у каждой активной дорожки есть события.
  for (const section of score.sections) {
    const inSection = score.events.filter((e) => e.sectionId === section.id)
    for (const event of inSection) assert.ok(section.activeTracks.includes(event.track), `неактивная дорожка ${event.track} в ${section.id}`)
    for (const trackId of section.activeTracks) assert.ok(inSection.some((e) => e.track === trackId), `активная дорожка ${trackId} без событий в ${section.id}`)
    for (const event of inSection) {
      assert.ok(event.beat >= section.startBeat && event.beat < section.endBeat, `beat ${event.beat} вне секции ${section.id}`)
      assert.equal(event.track, event.track)
      assert.ok(Number.isFinite(event.beat))
    }
  }
})

test("compileScore: пороги энергии — включительно (>=), энергия меняет состав слоёв", () => {
  const base = createProject({ seed: 5 })
  const sectionId = "s1" // 4-тактовый куплет
  const cases = [
    [0, ["chords", "fx"]],
    [0.19, ["chords", "fx"]],
    [0.2, ["bass", "chords", "fx"]],
    [0.34, ["bass", "chords", "fx"]],
    [0.35, ["drums", "bass", "chords", "fx"]],
    [0.39, ["drums", "bass", "chords", "fx"]],
    [0.4, ["drums", "bass", "chords", "fx", "texture"]],
    [0.47, ["drums", "bass", "chords", "fx", "texture"]],
    [0.48, ["drums", "perc", "bass", "chords", "fx", "texture"]],
    [0.54, ["drums", "perc", "bass", "chords", "fx", "texture"]],
    [0.55, ["drums", "perc", "bass", "chords", "keys", "arp", "fx", "texture"]],
    [0.69, ["drums", "perc", "bass", "chords", "keys", "arp", "fx", "texture"]],
    [0.7, ["drums", "perc", "bass", "chords", "keys", "arp", "melody", "fx", "texture"]],
    [1, ["drums", "perc", "bass", "chords", "keys", "arp", "melody", "fx", "texture"]],
  ]
  let previousCount = -1
  for (const [energy, expected] of cases) {
    const project = setSectionParams(base, sectionId, { energy })
    assert.equal(project.sections[1].energy, energy)
    const score = compileScore(project)
    const section = score.sections[1]
    assert.deepEqual(section.activeTracks, expected, `энергия ${energy}`)
    assert.equal(section.energy, energy)
    const events = score.events.filter((e) => e.sectionId === sectionId)
    assert.ok(events.every((e) => expected.includes(e.track)), `энергия ${energy}: событие неактивной дорожки`)
    for (const trackId of expected) assert.ok(events.some((e) => e.track === trackId), `энергия ${energy}: нет событий ${trackId}`)
    const expectedCount = expected.reduce((sum, trackId) => sum + generateClip(project, trackId, sectionId).events.length, 0)
    assert.equal(events.length, expectedCount, `энергия ${energy}: число событий`)
    assert.ok(events.length >= previousCount, "рост энергии не должен уменьшать число событий")
    previousCount = events.length
  }
})

test("compileScore: смена энергии/тактов/темпа/стиля отражается в партитуре", () => {
  const base = createProject({ seed: 4821 })
  const quiet = compileScore(setSectionParams(base, "s2", { energy: 0.3 }))
  const loud = compileScore(base)
  assert.ok(quiet.events.length < loud.events.length, "снижение энергии припева должно убирать слои")
  assert.deepEqual(quiet.sections[2].activeTracks, ["bass", "chords", "fx"])
  assert.equal(quiet.sections[2].energy, 0.3)

  const longer = setSectionParams(base, "s1", { bars: 8 })
  const longerScore = compileScore(longer)
  assert.equal(longerScore.totalBars, 24)
  assert.equal(longerScore.totalBeats, 96)
  assert.equal(longerScore.sections[2].startBeat, 8 + 32, "следующая секция сдвигается на 4 такта")
  assert.equal(longerScore.sections[2].endBeat - longerScore.sections[2].startBeat, 16)
  assert.ok(longerScore.events.length > loud.events.length)

  const faster = compileScore(setBpm(base, 140))
  assert.equal(faster.bpm, 140)
  assert.equal(faster.totalBeats, loud.totalBeats)
  assert.deepEqual(faster.events, loud.events, "BPM не меняет ноты, только скорость")

  const battle = compileScore(setStyle(base, "battle"))
  assert.equal(battle.style, "battle")
  assert.equal(battle.bpm, 132)
  assert.equal(battle.key, "E")
  assert.equal(battle.scale, "phrygian")
  assert.deepEqual(battle.sections.map((s) => [s.id, s.bars, s.energy]), loud.sections.map((s) => [s.id, s.bars, s.energy]))
  assert.notDeepEqual(battle.events, loud.events, "смена стиля должна пересчитать события")
})

// ────────────────────────────────────────────────────────────────────────────
//  normalizeProject
// ────────────────────────────────────────────────────────────────────────────

test("normalizeProject: валидный проект (объект или JSON-строка) проходит без изменений", () => {
  const project = createProject({ seed: 4821 })
  const snapshot = clone(project)
  assert.deepEqual(normalizeProject(project), project)
  assert.deepEqual(normalizeProject(clone(project)), project)
  assert.deepEqual(normalizeProject(JSON.stringify(project)), project)
  assert.deepEqual(project, snapshot, "normalizeProject не мутирует вход")
  // Ручные, но валидные изменения сохраняются.
  let manual = setBpm(project, 123)
  manual = setScale(manual, "major")
  manual = setKey(manual, "C")
  manual = setClipParams(manual, "drums", "s0", { seed: 55, density: 0.3, variation: 0.8 })
  manual = setClipLocked(manual, "drums", "s0", true)
  assert.deepEqual(normalizeProject(manual), manual)
})

test("normalizeProject: фатальные случаи возвращают null", () => {
  const project = createProject()
  const fatal = [null, undefined, 0, 1, true, "x", "{bad json", "[]", "null", [], [project], {}, { seed: 1 }, { version: 2, seed: 1 }, { version: "1" }, { version: null }]
  for (const raw of fatal) {
    assert.equal(normalizeProject(raw), null, `ожидали null для ${typeof raw === "string" ? raw.slice(0, 20) : JSON.stringify(raw)}`)
  }
  // version === 1 — уже «наш» формат, даже если всё остальное потеряно.
  const empty = normalizeProject({ version: 1 })
  assert.ok(empty)
  assert.equal(empty.version, 1)
  assert.equal(empty.seed, 4821)
  assert.equal(empty.style, "night")
  assert.equal(empty.form, "classic")
  assert.ok(empty.sections.length >= 5 && empty.sections.length <= 8)
  assert.equal(Object.keys(empty.clips).length, empty.sections.length * TRACK_IDS.length)
})

test("normalizeProject: заполняет пропуски, чинит мусор и удаляет лишние клипы", () => {
  const raw = {
    version: 1,
    seed: 777,
    style: "forest",
    clips: {
      "drums:s0": { seed: 55, density: 0.2, variation: 0.3, locked: true },
      "bogus:zz": { seed: 1, density: 1, variation: 1, locked: true },
    "bass:s1": { seed: "abc", density: 9, variation: "abc", locked: 1 },
    "arp:s0": { seed: -10, density: -3, variation: 2, locked: 0 },
    },
    mix: { volumes: { drums: 0.4, arp: 5, nope: 1 }, muted: ["drums", "drums", "bogus"], solo: ["nope"], master: 2 },
  }
  const snapshot = clone(raw)
  const project = normalizeProject(raw)
  assert.ok(project, "частичный проект должен восстановиться")
  assert.deepEqual(raw, snapshot, "normalizeProject не мутирует вход")
  assert.equal(project.seed, 777)
  assert.equal(project.style, "forest")
  assert.equal(project.form, "wave", "форма по умолчанию из стиля")
  assert.equal(project.key, "D")
  assert.equal(project.scale, "dorian")
  assert.equal(project.bpm, 86)
  assert.deepEqual(project.progression, chooseProgression(777, "forest"), "прогрессия по сиду и стилю")
  assert.deepEqual(project.sections, generateStructure({ seed: 777, style: "forest", form: "wave" }).sections)

  const expectedKeys = []
  for (const section of project.sections) for (const trackId of TRACK_IDS) expectedKeys.push(`${trackId}:${section.id}`)
  assert.deepEqual(Object.keys(project.clips).sort(), expectedKeys.sort(), "все пары дорожка×секция, без лишних")
  assert.equal(project.clips["drums:s0"].seed, 55)
  assert.equal(project.clips["drums:s0"].density, 0.2)
  assert.equal(project.clips["drums:s0"].variation, 0.3)
  assert.equal(project.clips["drums:s0"].locked, true)
  // Некорректный сид → производный; density/variation зажаты; locked — булево.
  const derived = deriveClipSeeds(777, project.sections, "wave")
  const bassS1 = project.clips["bass:s1"]
  assert.ok(Number.isInteger(bassS1.seed) && bassS1.seed >= 1 && bassS1.seed <= 999999)
  assert.equal(bassS1.seed, derived["bass:s1"], "битый сид заменяется производным")
  assert.equal(bassS1.density, 1)
  assert.equal(bassS1.variation, DEFAULT_CLIP_VARIATION)
  assert.equal(bassS1.locked, true, "locked = Boolean(raw.locked)")
  assert.equal(project.clips["arp:s0"].seed, 0, "отрицательный сид зажимается в 0 (0 — валидный сид)")
  assert.equal(project.clips["arp:s0"].density, 0)
  assert.equal(project.clips["arp:s0"].variation, 1)
  assert.equal(project.clips["arp:s0"].locked, false)
  for (const [key, clip] of Object.entries(project.clips)) {
    assert.ok(Number.isInteger(clip.seed) && clip.seed >= 0 && clip.seed <= 999999, `${key}: сид`)
    assert.ok(clip.density >= 0 && clip.density <= 1, `${key}: density`)
    assert.ok(clip.variation >= 0 && clip.variation <= 1, `${key}: variation`)
    assert.equal(typeof clip.locked, "boolean")
    if (key !== "drums:s0" && key !== "bass:s1" && key !== "arp:s0") assert.equal(clip.seed, derived[key], `${key}: сид по умолчанию`)
  }
  assert.deepEqual(project.mix, {
    volumes: { drums: 0.4, perc: 0.58, bass: 0.78, chords: 0.68, keys: 0.64, arp: 1, melody: 0.72, fx: 0.62, texture: 0.55 },
    muted: ["drums"],
    solo: [],
    master: 1,
  })
  // Такой проект должен собираться в партитуру.
  assert.ok(compileScore(project).events.length > 0)
})

test("normalizeProject: ремонтирует края, типы, такты, энергию, id и слишком короткие/длинные структуры", () => {
  const base = createProject({ seed: 4821 })
  const mess = clone(base)
  mess.sections[0].type = "verse"
  mess.sections[1].type = "intro"
  mess.sections[mess.sections.length - 1].type = "chorus"
  mess.sections[2].bars = 5
  mess.sections[3].energy = 9
  mess.sections[1].id = "s0"
  const fixed = normalizeProject(mess)
  assert.ok(fixed, "повреждённые секции должны чиниться, а не ронять загрузку")
  assert.equal(fixed.sections[0].type, "intro")
  assert.equal(fixed.sections[0].label, "Вступление")
  assert.equal(fixed.sections[1].type, "verse")
  assert.equal(fixed.sections[1].label, "Куплет")
  assert.equal(fixed.sections[fixed.sections.length - 1].type, "outro")
  assert.equal(fixed.sections[fixed.sections.length - 1].label, "Финал")
  assert.equal(fixed.sections[2].bars, 4, "bars=5 → ближайшие 4")
  assert.equal(fixed.sections[3].energy, 1, "energy=9 → 1")
  const ids = fixed.sections.map((s) => s.id)
  assert.equal(new Set(ids).size, ids.length, "id уникальны")
  assert.equal(ids[0], "s0")
  for (const section of fixed.sections) {
    assert.ok([2, 4, 8].includes(section.bars))
    assert.ok(section.energy >= 0 && section.energy <= 1)
    assert.equal(section.label, SECTION_TYPES[section.type].label)
  }
  assert.equal(fixed.clips && Object.keys(fixed.clips).length, fixed.sections.length * TRACK_IDS.length)
  assert.ok(compileScore(fixed).events.length > 0)

  // Мало секций / слишком много тактов → структура генерируется заново, проект валиден.
  for (const mutate of [
    (p) => { p.sections = p.sections.slice(0, 3) },
    (p) => { p.sections = [...p.sections, ...p.sections.map((s, i) => ({ ...s, id: `x${i}` }))] },
    (p) => { p.sections = "broken" },
    (p) => { p.sections = null },
    (p) => { for (const s of p.sections) s.bars = 8; for (const s of p.sections.slice(0, 2)) s.bars = 8 },
  ]) {
    const raw = clone(base)
    mutate(raw)
    const project = normalizeProject(raw)
    assert.ok(project, "должен вернуться валидный проект")
    assertStructureInvariants(
      { form: project.form, progression: project.progression, sections: project.sections },
      project.style,
      project.form,
      "normalize-regen"
    )
    assert.equal(Object.keys(project.clips).length, project.sections.length * TRACK_IDS.length)
    assert.ok(compileScore(project).events.length > 0)
  }

  // Мусорные типы полей верхнего уровня → fallback.
  const junk = {
    version: 1,
    seed: "abc",
    style: "nope",
    key: "Q",
    scale: "x",
    bpm: 9999,
    form: "nope",
    progression: [0, 1],
    sections: [1, 2, 3],
    clips: "x",
    mix: 7,
  }
  const fromJunk = normalizeProject(junk)
  assert.ok(fromJunk)
  assert.equal(fromJunk.seed, 4821)
  assert.equal(fromJunk.style, "night")
  assert.equal(fromJunk.key, "A")
  assert.equal(fromJunk.scale, "minor")
  assert.equal(fromJunk.bpm, 150)
  assert.equal(fromJunk.form, "classic")
  assert.equal(fromJunk.mix.master, 0.85)
  assert.deepEqual(fromJunk.mix.muted, [])
})

test("normalizeProject: сохраняет валидную ручную структуру с суммой 8..32 без припева и контраста", () => {
  const base = createProject({ seed: 4821 }) // 20 тактов
  // Убираем оба припева и делаем ровную тихую энергию: инварианты генератора
  // нарушены, но ручная структура валидна (5–8 секций, intro/outro, bars 2/4/8, сумма 8..32).
  let manual = setSectionParams(base, "s2", { type: "verse" })
  manual = setSectionParams(manual, "s4", { type: "verse" })
  manual = setSectionParams(manual, "s1", { energy: 0.2 })
  manual = setSectionParams(manual, "s2", { energy: 0.38 })
  manual = setSectionParams(manual, "s3", { energy: 0.3 })
  manual = setSectionParams(manual, "s4", { energy: 0.36 })
  manual = setSectionParams(manual, "s0", { energy: 0.1 })
  assert.ok(!manual.sections.some((s) => s.type === "chorus"))
  const energies = manual.sections.map((s) => s.energy)
  assert.ok(Math.max(...energies) - Math.min(...energies) < 0.35)
  const normalized = normalizeProject(clone(manual))
  assert.ok(normalized, "ручной проект не должен отклоняться")
  assert.deepEqual(normalized.sections, manual.sections, "ручные типы/такты/энергия сохраняются")
  assert.deepEqual(normalized.clips, manual.clips, "сиды/замки/параметры клипов сохраняются")
  assert.equal(normalized.sections.reduce((sum, s) => sum + s.bars, 0), 20)

  // Ручное расширение до 32 тактов тоже сохраняется (а не сбрасывается к 16–24).
  let wide = setSectionParams(base, "s1", { bars: 8 })
  wide = setSectionParams(wide, "s3", { bars: 8 })
  wide = setSectionParams(wide, "s4", { bars: 8 })
  assert.equal(wide.sections.reduce((sum, s) => sum + s.bars, 0), 32)
  const normalizedWide = normalizeProject(clone(wide))
  assert.ok(normalizedWide)
  assert.deepEqual(normalizedWide.sections, wide.sections)
  assert.equal(normalizedWide.sections.reduce((sum, s) => sum + s.bars, 0), 32)

  // А сумма вне 8..32 — уже не валидная ручная структура → пересборка.
  const tooLong = clone(base)
  for (const section of tooLong.sections) section.bars = 8
  assert.equal(tooLong.sections.reduce((sum, s) => sum + s.bars, 0), 48)
  const rebuilt = normalizeProject(tooLong)
  assert.ok(rebuilt)
  assertStructureInvariants(
    { form: rebuilt.form, progression: rebuilt.progression, sections: rebuilt.sections },
    rebuilt.style,
    rebuilt.form,
    "normalize-too-long"
  )
})

// ────────────────────────────────────────────────────────────────────────────
//  regenerateStructure / regenerateAllClips / rerollClip
// ────────────────────────────────────────────────────────────────────────────

test("regenerateStructure: новая структура и клипы из base seed, замки сброшены, микс сохранён", () => {
  let project = createProject({ seed: 321, style: "night", form: "classic" })
  project = setClipLocked(project, "drums", "s0", true)
  project = setMix(project, { trackId: "drums", volume: 0.21, muted: ["arp"], master: 0.42 })
  const snapshot = clone(project)

  const next = regenerateStructure(project, { seed: 654, form: "wave" })
  assert.deepEqual(project, snapshot, "regenerateStructure не мутирует вход")
  assert.equal(next.seed, 654)
  assert.equal(next.form, "wave")
  assert.equal(next.style, "night")
  assert.equal(next.key, "A")
  assert.equal(next.scale, "minor")
  assert.equal(next.bpm, 100)
  assert.deepEqual(next.sections, generateStructure({ seed: 654, style: "night", form: "wave" }).sections)
  assert.deepEqual(next.progression, generateStructure({ seed: 654, style: "night", form: "wave" }).progression)

  // Все клипы новые: незаблокированные, дефолтные параметры, сиды из base seed и формы.
  const expectedSeeds = deriveClipSeeds(654, next.sections, "wave")
  const expectedKeys = []
  for (const section of next.sections) for (const trackId of TRACK_IDS) expectedKeys.push(`${trackId}:${section.id}`)
  assert.deepEqual(Object.keys(next.clips).sort(), expectedKeys.sort())
  for (const [key, clip] of Object.entries(next.clips)) {
    assert.equal(clip.locked, false, `${key}: замки сбрасываются`)
    assert.equal(clip.density, DEFAULT_CLIP_DENSITY)
    assert.equal(clip.variation, DEFAULT_CLIP_VARIATION)
    assert.equal(clip.seed, expectedSeeds[key], `${key}: сид производный от base seed`)
    assert.ok(clip.seed >= 1 && clip.seed <= 999999)
  }

  // Микс сохраняется, остальные поля — да.
  assert.equal(next.mix.volumes.drums, 0.21)
  assert.deepEqual(next.mix.muted, ["arp"])
  assert.equal(next.mix.master, 0.42)
  assert.deepEqual(next.clips, Object.fromEntries(Object.entries(next.clips)))

  // Детерминированность и независимость от предыдущих сидов/замков.
  assert.deepEqual(regenerateStructure(project, { seed: 654, form: "wave" }), next)
  const otherBase = createProject({ seed: 999 })
  const rebuilt = regenerateStructure(otherBase, { seed: 654, form: "wave" })
  const seedsOf = (p) => Object.fromEntries(Object.entries(p.clips).map(([k, c]) => [k, c.seed]))
  assert.deepEqual(seedsOf(rebuilt), seedsOf(next), "сиды зависят от base seed, а не от прошлого проекта")
  assert.deepEqual(rebuilt.sections, next.sections)

  // По умолчанию seed/form берутся из проекта; seed меняет сиды, форма — структуру.
  const same = regenerateStructure(project)
  assert.equal(same.seed, 321)
  assert.equal(same.form, "classic")
  assert.equal(Object.values(same.clips).some((c) => c.locked), false)
  const sameAgain = regenerateStructure(project, { seed: 321, form: "classic" })
  assert.deepEqual(same, sameAgain)
  // Некорректные seed/form → текущие значения.
  const fallback = regenerateStructure(project, { seed: "abc", form: "nope" })
  assert.equal(fallback.seed, 321)
  assert.equal(fallback.form, "classic")
  // Замки сбрасываются и тогда, когда seed совпадает.
  assert.equal(same.clips["drums:s0"].seed, deriveClipSeeds(321, same.sections, "classic")["drums:s0"])
})

test("regenerateAllClips: locked сохраняют сид, остальные получают новые; структура/параметры/микс на месте", () => {
  let project = createProject({ seed: 4821 })
  project = setClipParams(project, "drums", "s0", { density: 0.31, variation: 0.77 })
  project = setClipParams(project, "bass", "s1", { density: 0.9, variation: 0.12 })
  project = setClipLocked(project, "drums", "s0", true)
  project = setClipLocked(project, "melody", "s2", true)
  project = setMix(project, { trackId: "arp", volume: 0.25, muted: ["texture"], master: 0.5 })
  const snapshot = clone(project)

  const next = regenerateAllClips(project, { rng: makeRng(777) })
  assert.deepEqual(project, snapshot, "regenerateAllClips не мутирует вход")
  assert.equal(JSON.stringify(next.sections), JSON.stringify(project.sections), "структура сохраняется")
  assert.equal(JSON.stringify(next.progression), JSON.stringify(project.progression))
  assert.equal(JSON.stringify(next.mix), JSON.stringify(project.mix), "микс сохраняется")
  assert.equal(next.seed, project.seed)
  assert.equal(next.style, project.style)
  assert.equal(next.key, project.key)
  assert.equal(next.scale, project.scale)
  assert.equal(next.bpm, project.bpm)
  assert.equal(next.form, project.form)

  const changed = []
  for (const [key, before] of Object.entries(project.clips)) {
    const after = next.clips[key]
    assert.equal(after.locked, before.locked, `${key}: замок сохраняется`)
    assert.equal(after.density, before.density, `${key}: density сохраняется`)
    assert.equal(after.variation, before.variation, `${key}: variation сохраняется`)
    assert.ok(Number.isInteger(after.seed) && after.seed >= 1 && after.seed <= 999999, `${key}: сид`)
    if (before.locked) {
      assert.equal(after.seed, before.seed, `${key}: locked-клип не должен менять сид`)
    } else {
      assert.notEqual(after.seed, before.seed, `${key}: незаблокированный клип должен получить новый сид`)
      changed.push(key)
    }
  }
  assert.equal(changed.length, Object.keys(project.clips).length - 2)
  assert.equal(next.clips["drums:s0"].seed, project.clips["drums:s0"].seed)
  assert.equal(next.clips["melody:s2"].seed, project.clips["melody:s2"].seed)

  // Детерминированность при одинаковом rng; другой rng — другие сиды.
  assert.deepEqual(regenerateAllClips(project, { rng: makeRng(777) }), next)
  const other = regenerateAllClips(project, { rng: makeRng(778) })
  assert.notDeepEqual(Object.fromEntries(Object.entries(other.clips).map(([k, c]) => [k, c.seed])), Object.fromEntries(Object.entries(next.clips).map(([k, c]) => [k, c.seed])))

  // Паттерны locked-клипов не изменились; партитура собирается.
  assert.deepEqual(generateClip(next, "drums", "s0").events, generateClip(project, "drums", "s0").events)
  assert.deepEqual(generateClip(next, "melody", "s2").events, generateClip(project, "melody", "s2").events)
  assert.ok(compileScore(next).events.length > 0)

  // Все под замком → пересобирать нечего: проект равен исходному.
  let allLocked = project
  for (const section of allLocked.sections) for (const trackId of TRACK_IDS) allLocked = setClipLocked(allLocked, trackId, section.id, true)
  const lockedCopy = regenerateAllClips(allLocked, { rng: makeRng(5) })
  assert.deepEqual(lockedCopy, allLocked)
  assert.deepEqual(countClipLocks(allLocked), { total: Object.keys(allLocked.clips).length, locked: Object.keys(allLocked.clips).length, unlocked: 0 })
  assert.deepEqual(countClipLocks(next), { total: Object.keys(next.clips).length, locked: 2, unlocked: Object.keys(next.clips).length - 2 })
})

test("rerollClip: меняет только выбранный клип; работает и под замком, сохраняя locked", () => {
  let project = createProject({ seed: 4821 })
  project = setClipLocked(project, "drums", "s1", true)
  project = setClipParams(project, "drums", "s1", { density: 0.25, variation: 0.7 })
  const snapshot = clone(project)

  // Заблокированный клип: явное действие пользователя работает.
  const lockedReroll = rerollClip(project, "drums", "s1", { rng: makeRng(9) })
  assert.deepEqual(project, snapshot, "rerollClip не мутирует вход")
  assert.notEqual(lockedReroll.clips["drums:s1"].seed, project.clips["drums:s1"].seed, "rerollClip должен менять сид и под замком")
  assert.equal(lockedReroll.clips["drums:s1"].locked, true, "замок остаётся включённым")
  assert.equal(lockedReroll.clips["drums:s1"].density, 0.25)
  assert.equal(lockedReroll.clips["drums:s1"].variation, 0.7)
  for (const [key, clip] of Object.entries(project.clips)) {
    if (key === "drums:s1") continue
    assert.deepEqual(lockedReroll.clips[key], clip, `${key}: другие клипы не меняются`)
  }
  assert.deepEqual(lockedReroll.sections, project.sections)
  assert.deepEqual(lockedReroll.mix, project.mix)
  assert.deepEqual(lockedReroll.progression, project.progression)
  const otherSeed = rerollClip(project, "drums", "s1", { rng: makeRng(9) })
  assert.deepEqual(otherSeed, lockedReroll, "rerollClip детерминирован от rng")

  // Не заблокированный: меняется только он.
  const rerolled = rerollClip(project, "bass", "s2", { rng: makeRng(17) })
  assert.notEqual(rerolled.clips["bass:s2"].seed, project.clips["bass:s2"].seed)
  assert.equal(rerolled.clips["bass:s2"].locked, false)
  for (const [key, clip] of Object.entries(project.clips)) {
    if (key === "bass:s2") continue
    assert.deepEqual(rerolled.clips[key], clip, `${key}: другие клипы не меняются`)
  }
  assert.ok(compileScore(rerolled).events.length > 0)

  // Неизвестные id → проект без изменений (новая копия).
  assert.deepEqual(rerollClip(project, "nope", "s0"), project)
  assert.deepEqual(rerollClip(project, "drums", "s999"), project)
  assert.deepEqual(rerollClip(project, "drums", undefined), project)
})

// ────────────────────────────────────────────────────────────────────────────
//  setClipParams / setClipLocked
// ────────────────────────────────────────────────────────────────────────────

test("setClipParams: сид/плотность/вариация, клампы, ручные правки под замком", () => {
  let project = createProject({ seed: 4821 })
  project = setClipLocked(project, "drums", "s1", true)
  const snapshot = clone(project)

  const edited = setClipParams(project, "drums", "s1", { seed: 123456, density: 0.33, variation: 0.77 })
  assert.deepEqual(project, snapshot, "setClipParams не мутирует вход")
  assert.deepEqual(edited.clips["drums:s1"], { seed: 123456, density: 0.33, variation: 0.77, locked: true }, "замок остаётся, параметры применяются")
  for (const [key, clip] of Object.entries(project.clips)) {
    if (key === "drums:s1") continue
    assert.deepEqual(edited.clips[key], clip, `${key}: другие клипы не меняются`)
  }
  assert.deepEqual(edited.sections, project.sections)
  assert.deepEqual(edited.mix, project.mix)

  // Клампы и Math.trunc для сида.
  const clamped = setClipParams(project, "drums", "s1", { seed: -5, density: 5, variation: -2 })
  assert.equal(clamped.clips["drums:s1"].seed, 0, "отрицательный сид → 0; 0 — валидный сид")
  assert.equal(clamped.clips["drums:s1"].density, 1)
  assert.equal(clamped.clips["drums:s1"].variation, 0)
  assert.equal(clamped.clips["drums:s1"].locked, true)
  assert.equal(setClipParams(project, "drums", "s1", { seed: 12.9 }).clips["drums:s1"].seed, 12, "дробный сид → Math.trunc")
  assert.equal(setClipParams(project, "drums", "s1", { seed: 1e9 }).clips["drums:s1"].seed, 999999)
  assert.equal(setClipParams(project, "drums", "s1", { seed: 999999 }).clips["drums:s1"].seed, 999999)
  assert.equal(setClipParams(project, "drums", "s1", { seed: "777" }).clips["drums:s1"].seed, 777)
  // Некорректные значения не ломают текущие.
  assert.equal(setClipParams(project, "drums", "s1", { seed: "abc" }).clips["drums:s1"].seed, project.clips["drums:s1"].seed)
  assert.equal(setClipParams(project, "drums", "s1", { seed: "" }).clips["drums:s1"].seed, project.clips["drums:s1"].seed)
  assert.equal(setClipParams(project, "drums", "s1", { density: NaN }).clips["drums:s1"].density, project.clips["drums:s1"].density)
  assert.equal(setClipParams(project, "drums", "s1", { variation: "abc" }).clips["drums:s1"].variation, project.clips["drums:s1"].variation)
  // Ручной сид 0 валиден и не заменяется.
  assert.equal(setClipParams(project, "bass", "s0", { seed: 0 }).clips["bass:s0"].seed, 0)
  // Пустой/чужой патч и неизвестный id — без изменений.
  assert.deepEqual(setClipParams(project, "drums", "s1", {}), project)
  assert.deepEqual(setClipParams(project, "drums", "s1", { locked: false }), project, "setClipParams не снимает замок")
  assert.deepEqual(setClipParams(project, "nope", "s0", { seed: 5 }), project)
  // Смена сида меняет паттерн именно этого клипа.
  const a = generateClip(project, "drums", "s1").events
  const b = generateClip(setClipParams(project, "drums", "s1", { seed: 4242 }), "drums", "s1").events
  assert.notDeepEqual(b, a)
})

test("setClipLocked: ставит и снимает замок, не трогая остальное", () => {
  const project = createProject({ seed: 4821 })
  const snapshot = clone(project)
  const locked = setClipLocked(project, "drums", "s0", true)
  assert.equal(locked.clips["drums:s0"].locked, true)
  assert.deepEqual(locked.clips["drums:s0"], { ...project.clips["drums:s0"], locked: true })
  assert.deepEqual(project, snapshot, "setClipLocked не мутирует вход")
  for (const [key, clip] of Object.entries(project.clips)) {
    if (key === "drums:s0") continue
    assert.deepEqual(locked.clips[key], clip)
  }
  const unlocked = setClipLocked(locked, "drums", "s0", false)
  assert.equal(unlocked.clips["drums:s0"].locked, false)
  assert.deepEqual(unlocked.clips["drums:s0"], project.clips["drums:s0"])
  assert.equal(setClipLocked(project, "drums", "s0", 1).clips["drums:s0"].locked, true, "locked = Boolean(locked)")
  assert.equal(setClipLocked(project, "drums", "s0", 0).clips["drums:s0"].locked, false)
  assert.deepEqual(setClipLocked(project, "nope", "s0", true), project)
  assert.deepEqual(setClipLocked(project, "drums", "s999", true), project)
  // Замок переживает сериализацию.
  const roundtrip = normalizeProject(JSON.parse(JSON.stringify(locked)))
  assert.deepEqual(roundtrip, locked)
})

// ────────────────────────────────────────────────────────────────────────────
//  rerollSection / setSectionParams
// ────────────────────────────────────────────────────────────────────────────

test("rerollSection: число и id секций сохраняются; intro/outro — на месте; сиды и параметры — по правилам", () => {
  let project = createProject({ seed: 4821 })
  project = setClipLocked(project, "drums", "s1", true)
  project = setClipParams(project, "bass", "s1", { density: 0.21, variation: 0.66 })
  const snapshot = clone(project)
  const sectionIndex = 1
  const oldSection = project.sections[sectionIndex]
  const oldTotal = project.sections.reduce((sum, s) => sum + s.bars, 0)
  assert.equal(oldSection.type, "verse")

  const next = rerollSection(project, "s1", { rng: makeRng(31415) })
  assert.deepEqual(project, snapshot, "rerollSection не мутирует вход")
  assert.equal(next.sections.length, project.sections.length, "число секций не меняется")
  assert.deepEqual(next.sections.map((s) => s.id), project.sections.map((s) => s.id), "id секций не меняются")
  assert.equal(next.sections[0].type, "intro")
  assert.equal(next.sections[next.sections.length - 1].type, "outro")

  const section = next.sections[sectionIndex]
  assert.notEqual(section.type, oldSection.type, "тип средней секции должен измениться")
  assert.equal(section.label, SECTION_TYPES[section.type].label, "label соответствует новому типу")
  assert.ok(SECTION_TYPES[section.type].bars.includes(section.bars), `${section.type}: такты ${section.bars} должны быть типичными`)
  const spec = SECTION_TYPES[section.type]
  assert.ok(section.energy >= spec.energy[0] - 1e-9 && section.energy <= spec.energy[1] + 1e-9, "энергия в диапазоне нового типа")
  assert.notEqual(section.energy, oldSection.energy, "энергия должна пересчитаться")
  const newTotal = next.sections.reduce((sum, s) => sum + s.bars, 0)
  assert.ok(newTotal >= 16 && newTotal <= 24, `суммарные такты ${newTotal}`)
  assert.equal(next.sections.filter((s) => s.id !== "s1").every((s, i) => JSON.stringify(s) === JSON.stringify(project.sections.filter((x) => x.id !== "s1")[i])), true, "другие секции не трогаются")

  // Клипы секции: locked сохраняет сид и параметры; остальные получают новые сиды; параметры и замки сохраняются.
  for (const trackId of TRACK_IDS) {
    const key = `${trackId}:s1`
    const before = project.clips[key]
    const after = next.clips[key]
    assert.equal(after.locked, before.locked, `${key}: замок`)
    assert.equal(after.density, before.density, `${key}: density сохраняется`)
    assert.equal(after.variation, before.variation, `${key}: variation сохраняется`)
    assert.ok(Number.isInteger(after.seed) && after.seed >= 1 && after.seed <= 999999, `${key}: сид`)
    if (trackId === "drums") {
      assert.equal(after.seed, before.seed, "locked-клип сохраняет сид")
    } else if (trackId === "bass" && key === "bass:s1") {
      assert.equal(after.density, 0.21)
      assert.equal(after.variation, 0.66)
    }
  }
  assert.notEqual(next.clips["bass:s1"].seed, project.clips["bass:s1"].seed, "незаблокированный клип секции получает новый сид")
  // Клипы других секций не меняются.
  for (const key of Object.keys(project.clips)) {
    if (key.endsWith(":s1")) continue
    assert.deepEqual(next.clips[key], project.clips[key], `${key}: клип другой секции не должен меняться`)
  }
  assert.deepEqual(next.mix, project.mix)
  assert.deepEqual(next.progression, project.progression)
  assert.ok(compileScore(next).events.length > 0)

  // Детерминированность при одинаковом rng.
  assert.deepEqual(rerollSection(project, "s1", { rng: makeRng(31415) }), next)

  // intro/outro: тип не меняется, но энергия и сиды пересобираются.
  const intro = next.sections[0]
  const outro = next.sections[next.sections.length - 1]
  const rerolledEdges = rerollSection(project, intro.id, { rng: makeRng(5) })
  assert.equal(rerolledEdges.sections[0].type, "intro")
  assert.equal(rerolledEdges.sections[0].label, "Вступление")
  assert.ok(rerolledEdges.sections[0].energy >= SECTION_TYPES.intro.energy[0] && rerolledEdges.sections[0].energy <= SECTION_TYPES.intro.energy[1])
  assert.notEqual(rerolledEdges.clips["drums:s0"].seed, project.clips["drums:s0"].seed, "сиды клипов intro пересобираются")
  const rerolledOutro = rerollSection(project, outro.id, { rng: makeRng(6) })
  assert.equal(rerolledOutro.sections[rerolledOutro.sections.length - 1].type, "outro")
  assert.equal(rerolledOutro.sections[rerolledOutro.sections.length - 1].label, "Финал")
  assert.notEqual(rerolledOutro.clips[`drums:${outro.id}`].seed, project.clips[`drums:${outro.id}`].seed)
  assert.ok(rerolledOutro.sections.reduce((sum, s) => sum + s.bars, 0) >= 16)
  assert.deepEqual(rerollSection(project, "nope"), project)

  // Прогон по множеству сидов: инварианты держатся, единственный припев не теряется.
  for (let seed = 1; seed <= 30; seed += 1) {
    const base = createProject({ seed: 100 + seed })
    const chorusIdx = base.sections.findIndex((s) => s.type === "chorus")
    assert.ok(chorusIdx >= 0, `сид ${100 + seed}: нет припева`)
    const single = base.sections.filter((s) => s.type === "chorus").length === 1
    const r = rerollSection(base, base.sections[chorusIdx].id, { rng: makeRng(1000 + seed) })
    assert.equal(r.sections.length, base.sections.length)
    assert.deepEqual(r.sections.map((s) => s.id), base.sections.map((s) => s.id))
    assert.equal(r.sections[0].type, "intro")
    assert.equal(r.sections[r.sections.length - 1].type, "outro")
    const total = r.sections.reduce((sum, s) => sum + s.bars, 0)
    assert.ok(total >= 16 && total <= 24, `сид ${100 + seed}: суммарно ${total} тактов`)
    const choruses = r.sections.filter((s) => s.type === "chorus")
    assert.ok(choruses.length >= 1, `сид ${100 + seed}: пропали все припевы`)
    if (single) assert.equal(r.sections[chorusIdx].type, "chorus", `сид ${100 + seed}: единственный припев должен остаться припевом`)
    const chorus = choruses.find((s) => s.energy >= 0.7) || choruses[0]
    assert.ok(chorus.energy >= 0.7, `сид ${100 + seed}: припев тихий (${chorus.energy})`)
    const energies = r.sections.map((s) => s.energy)
    assert.ok(Math.max(...energies) - Math.min(...energies) >= 0.35, `сид ${100 + seed}: потерян контраст`)
    for (const s of r.sections) {
      assert.ok([2, 4, 8].includes(s.bars))
      assert.equal(s.label, SECTION_TYPES[s.type].label)
      assert.ok(s.energy >= 0 && s.energy <= 1)
    }
    assert.ok(compileScore(r).events.length > 0)
  }
})

test("setSectionParams: type меняет label и типичную энергию, такты подгоняются; края и сумма тактов защищены", () => {
  const base = createProject({ seed: 4821 })
  const snapshot = clone(base)

  // Смена типа средней секции: label + типичная энергия; такты 4 допустимы для build.
  const asBuild = setSectionParams(base, "s1", { type: "build" })
  assert.deepEqual(base, snapshot, "setSectionParams не мутирует вход")
  assert.equal(asBuild.sections[1].type, "build")
  assert.equal(asBuild.sections[1].label, "Разгон")
  assert.equal(asBuild.sections[1].bars, 4, "такты сохраняются, если допустимы для нового типа")
  assert.equal(asBuild.sections[1].energy, 0.64, "энергия — середина диапазона нового типа")
  assert.equal(JSON.stringify(asBuild.clips), JSON.stringify(base.clips), "клипы и их сиды не пересоздаются")
  assert.equal(JSON.stringify(asBuild.mix), JSON.stringify(base.mix))
  assert.equal(JSON.stringify(asBuild.progression), JSON.stringify(base.progression))

  // Явная энергия важнее типичной.
  const loud = setSectionParams(base, "s1", { type: "chorus", energy: 0.9 })
  assert.equal(loud.sections[1].type, "chorus")
  assert.equal(loud.sections[1].energy, 0.9)
  assert.equal(loud.sections[1].label, "Припев")

  // Смена только энергии: тип/label не трогаются, значение зажимается.
  assert.equal(setSectionParams(base, "s1", { energy: 1.7 }).sections[1].energy, 1)
  assert.equal(setSectionParams(base, "s1", { energy: -0.5 }).sections[1].energy, 0)
  const sameType = setSectionParams(base, "s1", { type: "verse" })
  assert.equal(sameType.sections[1].energy, base.sections[1].energy, "без смены типа энергия не сбрасывается")

  // Края: intro остаётся intro, outro — outro; средним нельзя intro/outro.
  assert.equal(setSectionParams(base, "s0", { type: "chorus" }).sections[0].type, "intro")
  const lastId = base.sections[base.sections.length - 1].id
  assert.equal(setSectionParams(base, lastId, { type: "verse" }).sections[base.sections.length - 1].type, "outro")
  assert.equal(setSectionParams(base, "s1", { type: "intro" }).sections[1].type, "verse")
  assert.equal(setSectionParams(base, "s1", { type: "outro" }).sections[1].type, "verse")
  assert.equal(setSectionParams(base, "s1", { type: "nope" }).sections[1].type, "verse")
  assert.equal(setSectionParams(base, "s0", { type: "intro" }).sections[0].type, "intro")

  // Такты: только 2/4/8, суммарно 8..32.
  const eight = setSectionParams(base, "s1", { bars: 8 })
  assert.equal(eight.sections[1].bars, 8)
  const twentyFour = setSectionParams(eight, "s3", { bars: 8 })
  assert.equal(twentyFour.sections[3].bars, 8)
  const thirtyTwo = setSectionParams(twentyFour, "s4", { bars: 8 })
  assert.equal(thirtyTwo.sections.reduce((sum, s) => sum + s.bars, 0), 32)
  const over = setSectionParams(thirtyTwo, "s2", { bars: 8 })
  assert.equal(over.sections[2].bars, 4, "нельзя выйти за 32 такта — изменение игнорируется")
  assert.equal(over.sections.reduce((sum, s) => sum + s.bars, 0), 32)
  // Некорректные bars → ближайшие допустимые или игнор.
  assert.equal(setSectionParams(base, "s1", { bars: 3 }).sections[1].bars, 4)
  assert.equal(setSectionParams(base, "s1", { bars: "abc" }).sections[1].bars, 4)
  // 8 тактов у куплета вручную допустимы (ручная правка не ограничена типом).
  assert.equal(eight.sections[1].type, "verse")
  assert.equal(eight.sections[1].label, "Куплет")

  // Смена типа с недопустимыми для него тактами → ближайшие допустимые: 8 → bridge [2,4] → 4.
  const bridge = setSectionParams(eight, "s1", { type: "bridge" })
  assert.equal(bridge.sections[1].type, "bridge")
  assert.equal(bridge.sections[1].label, "Бридж")
  assert.equal(bridge.sections[1].bars, 4)
  assert.equal(bridge.sections[1].energy, 0.43)
  assert.equal(bridge.sections.reduce((sum, s) => sum + s.bars, 0), 20)
  // 2-тактовый build → chorus: chorus требует [4] → 4; сумма держится.
  const build2 = setSectionParams(base, "s2", { type: "build", bars: 2 })
  assert.equal(build2.sections[2].bars, 2)
  assert.equal(build2.sections.reduce((sum, s) => sum + s.bars, 0), 18)
  const build2chorus = setSectionParams(build2, "s2", { type: "chorus" })
  assert.equal(build2chorus.sections[2].bars, 4)
  assert.ok(build2chorus.sections.reduce((sum, s) => sum + s.bars, 0) <= 32)

  // Явные type+bars: побеждают подобранные такты.
  const explicit = setSectionParams(base, "s1", { type: "build", bars: 2, energy: 0.6 })
  assert.equal(explicit.sections[1].type, "build")
  assert.equal(explicit.sections[1].bars, 2)
  assert.equal(explicit.sections[1].energy, 0.6)
  assert.equal(explicit.sections.reduce((sum, s) => sum + s.bars, 0), 18)

  // Неизвестная секция / пустой патч → проект без изменений.
  assert.deepEqual(setSectionParams(base, "nope", { energy: 0.5 }), base)
  assert.deepEqual(setSectionParams(base, "s1", {}), base)

  // После любых правок проект собирается и остаётся валидным.
  for (const project of [asBuild, loud, eight, twentyFour, thirtyTwo, over, bridge, build2chorus, explicit]) {
    assert.ok(project.sections.length >= 5 && project.sections.length <= 8)
    assert.equal(project.sections[0].type, "intro")
    assert.equal(project.sections[project.sections.length - 1].type, "outro")
    for (const s of project.sections) {
      assert.ok([2, 4, 8].includes(s.bars))
      assert.ok(s.energy >= 0 && s.energy <= 1)
      assert.equal(s.label, SECTION_TYPES[s.type].label)
    }
    const total = project.sections.reduce((sum, s) => sum + s.bars, 0)
    assert.ok(total >= 8 && total <= 32, `суммарно ${total}`)
    assert.ok(compileScore(project).events.length > 0)
  }
})

// ────────────────────────────────────────────────────────────────────────────
//  setStyle / setKey / setScale / setBpm / setForm
// ────────────────────────────────────────────────────────────────────────────

test("setStyle: стиль, дефолтные key/scale/bpm и прогрессия; структура, сиды, замки, форма сохраняются", () => {
  let base = createProject({ seed: 4821, form: "wave" })
  base = setClipLocked(base, "drums", "s0", true)
  base = setMix(base, { trackId: "bass", volume: 0.3, muted: ["arp"], master: 0.6 })
  const snapshot = clone(base)

  const next = setStyle(base, "battle")
  assert.deepEqual(base, snapshot, "setStyle не мутирует вход")
  assert.equal(next.style, "battle")
  assert.equal(next.key, "E")
  assert.equal(next.scale, "phrygian")
  assert.equal(next.bpm, 132)
  assert.deepEqual(next.progression, chooseProgression(4821, "battle"))
  assert.ok(STYLES.battle.progressionOptions.some((o) => o.join() === next.progression.join()))
  assert.equal(next.form, "wave", "выбранная пользователем форма сохраняется, а не заменяется style.form")
  assert.equal(next.seed, 4821)
  assert.deepEqual(next.sections, base.sections, "структура и id секций сохраняются")
  assert.deepEqual(next.clips, base.clips, "сиды, плотность, вариация и замки сохраняются")
  assert.deepEqual(next.mix, base.mix)
  assert.deepEqual(next.sections.map((s) => [s.id, s.type, s.bars, s.energy]), base.sections.map((s) => [s.id, s.type, s.bars, s.energy]))

  // События пересчитываются в новом контексте.
  assert.notDeepEqual(generateClip(next, "chords", next.sections[1].id).events, generateClip(base, "chords", base.sections[1].id).events)
  assert.notDeepEqual(compileScore(next).events, compileScore(base).events)
  const score = compileScore(next)
  assert.equal(score.style, "battle")
  assert.equal(score.bpm, 132)
  assert.equal(score.key, "E")
  assert.equal(score.scale, "phrygian")
  assert.ok(score.events.length > 0)

  // forest → свои дефолты; неверный стиль — без изменений.
  const forest = setStyle(base, "forest")
  assert.equal(forest.style, "forest")
  assert.equal(forest.key, "D")
  assert.equal(forest.scale, "dorian")
  assert.equal(forest.bpm, 86)
  assert.deepEqual(forest.progression, chooseProgression(4821, "forest"))
  assert.deepEqual(setStyle(base, "nope"), base)
  // Смена стиля туда-обратно возвращает ту же прогрессию и дефолты.
  assert.deepEqual(setStyle(setStyle(base, "forest"), "night").progression, base.progression)
})

test("setKey: транспонирует события, не меняя структуру, сиды и ритм", () => {
  const base = createProject({ seed: 4821, style: "night", form: "classic" })
  const snapshot = clone(base)
  const baseTonic = tonicOf(base)
  for (const keyId of KEY_IDS) {
    if (keyId === base.key) continue
    const changed = setKey(base, keyId)
    assert.equal(changed.key, keyId)
    const delta = ((KEYS[keyId].semitone - KEYS[base.key].semitone) % 12 + 12) % 12
    assert.deepEqual(changed.sections, base.sections, "структура не меняется")
    assert.deepEqual(changed.clips, base.clips, "сиды клипов не меняются")
    assert.equal(changed.mix.master, base.mix.master)
    for (const section of base.sections) {
      for (const trackId of TRACK_IDS) {
        const before = generateClip(base, trackId, section.id).events
        const after = generateClip(changed, trackId, section.id).events
        assert.equal(after.length, before.length, `${keyId}/${trackId}/${section.id}: число событий`)
        for (let i = 0; i < before.length; i += 1) {
          assert.equal(after[i].beat, before[i].beat, `${keyId}/${trackId}/${section.id}: ритм`)
          assert.equal(after[i].dur, before[i].dur, `${keyId}/${trackId}/${section.id}: длительности`)
          assert.equal(after[i].kind, before[i].kind)
          assert.equal(after[i].drum, before[i].drum)
          assert.equal(after[i].fx, before[i].fx)
          if (trackId === "drums") {
            assert.deepEqual(after[i], before[i], "барабаны не зависят от тональности")
          } else if (before[i].midi !== undefined) {
            assert.equal(pc(after[i].midi), (pc(before[i].midi) + delta) % 12, `${keyId}/${trackId}: высота должна сдвинуться на ${delta}`)
          }
        }
      }
    }
    // compileScore всё ещё валиден.
    const score = compileScore(changed)
    assert.equal(score.key, keyId)
    assert.ok(score.events.length > 0)
    assert.equal(score.totalBeats, 80)
  }
  assert.deepEqual(base, snapshot, "setKey не мутирует вход")
  assert.deepEqual(setKey(base, "H"), base)
  assert.deepEqual(setKey(base, "C"), setKey(base, "C"))
  assert.equal(tonicOf(setKey(base, "C")), 48)
})

test("setScale: меняет лад и высоты, не меняя структуру/сиды; мелодия остаётся в новом ладу", () => {
  const base = createProject({ seed: 4821, style: "night", form: "classic" })
  const snapshot = clone(base)
  for (const scaleId of SCALE_IDS) {
    if (scaleId === base.scale) continue
    const changed = setScale(base, scaleId)
    assert.equal(changed.scale, scaleId)
    assert.deepEqual(changed.sections, base.sections)
    assert.deepEqual(changed.clips, base.clips, "смена лада не пересоздаёт сиды")
    assert.deepEqual(changed.key, base.key)
    const scalePcs = scalePcsOf(changed)
    for (const section of base.sections) {
      for (const trackId of ["bass", "chords", "arp", "melody"]) {
        const events = generateClip(changed, trackId, section.id).events
        assert.ok(events.length > 0, `${scaleId}/${trackId}/${section.id}`)
        for (const event of events) assert.ok(scalePcs.has(pc(event.midi)), `${scaleId}/${trackId}/${section.id}: ${noteName(event.midi)} не в ладу`)
      }
      const melody = generateClip(changed, "melody", section.id).events
      for (const event of melody) {
        assert.ok(event.midi >= tonicOf(changed) + 12 - 1e-9 && event.midi <= tonicOf(changed) + 26 + 1e-9, `${scaleId}: мелодия вне диапазона`)
        if (Math.abs(event.beat - Math.round(event.beat)) < 1e-9) {
          assert.ok(chordAt(changed, Math.floor(event.beat / 4)).pcs.has(pc(event.midi)), `${scaleId}: мелодия на доле не тон аккорда`)
        }
      }
      const chimes = generateClip(changed, "texture", section.id).events.filter((e) => e.fx === "chime")
      for (const chime of chimes) assert.ok(scalePcs.has(pc(chime.midi)), `${scaleId}: chime вне лада`)
    }
    const score = compileScore(changed)
    assert.equal(score.scale, scaleId)
    assert.ok(score.events.length > 0)
    assert.notDeepEqual(score.events, compileScore(base).events, `лад ${scaleId} должен менять события`)
  }
  assert.deepEqual(base, snapshot, "setScale не мутирует вход")
  assert.deepEqual(setScale(base, "nope"), base)
  // Ритм мелодии при смене minor → major сохраняется (7-ступенный лад на 7-ступенный).
  const major = setScale(base, "major")
  for (const section of base.sections) {
    const before = generateClip(base, "melody", section.id).events.map((e) => e.beat)
    const after = generateClip(major, "melody", section.id).events.map((e) => e.beat)
    assert.deepEqual(after, before, "смена лада не должна ломать ритм мотива")
  }
})

test("setBpm и setForm: только своё поле, клампы и валидация", () => {
  const base = createProject({ seed: 4821 })
  const snapshot = clone(base)
  assert.equal(setBpm(base, 999).bpm, 150)
  assert.equal(setBpm(base, 10).bpm, 72)
  assert.equal(setBpm(base, 100.6).bpm, 101, "BPM округляется")
  assert.equal(setBpm(base, 100.4).bpm, 100)
  assert.equal(setBpm(base, "120").bpm, 120)
  assert.equal(setBpm(base, 0).bpm, 72)
  assert.equal(setBpm(base, -50).bpm, 72)
  assert.equal(setBpm(base, "abc").bpm, base.bpm)
  assert.equal(setBpm(base, NaN).bpm, base.bpm)
  assert.equal(setBpm(base, Infinity).bpm, base.bpm)
  const slow = setBpm(base, 88)
  assert.deepEqual({ ...slow, bpm: base.bpm }, base, "setBpm меняет только bpm")

  const wave = setForm(base, "wave")
  assert.equal(wave.form, "wave")
  assert.deepEqual({ ...wave, form: base.form }, base, "setForm меняет только form")
  assert.deepEqual(wave.sections, base.sections, "setForm не пересобирает структуру")
  assert.deepEqual(wave.clips, base.clips, "setForm не меняет сиды")
  for (const form of FORM_IDS) assert.equal(setForm(base, form).form, form)
  assert.deepEqual(setForm(base, "nope"), base)

  assert.deepEqual(base, snapshot, "setBpm/setForm не мутируют вход")
  // BPM и форма попадают в партитуру.
  const score = compileScore(wave)
  assert.equal(score.form, "wave")
  assert.equal(compileScore(slow).bpm, 88)
})

// ────────────────────────────────────────────────────────────────────────────
//  Микшер
// ────────────────────────────────────────────────────────────────────────────

test("микшер: getMix/setMix, mute/solo/volume/master, без дублей и без мутации", () => {
  const base = createProject({ seed: 4821 })
  const snapshot = clone(base)

  // getMix возвращает свежий объект (мутация не влияет на проект).
  const mix = getMix(base)
  assert.deepEqual(mix, defaultMix())
  mix.volumes.drums = 0
  mix.muted.push("drums")
  mix.solo.push("bass")
  assert.equal(base.mix.volumes.drums, 0.82)
  assert.deepEqual(base.mix.muted, [])
  assert.deepEqual(base.mix.solo, [])

  // toggleMute / toggleSolo.
  let p = toggleMute(base, "drums")
  assert.deepEqual(p.mix.muted, ["drums"])
  assert.deepEqual(p.mix.solo, [])
  p = toggleMute(p, "drums")
  assert.deepEqual(p.mix.muted, [])
  p = toggleSolo(base, "melody")
  assert.deepEqual(p.mix.solo, ["melody"])
  p = toggleSolo(p, "melody")
  assert.deepEqual(p.mix.solo, [])
  p = toggleMute(toggleSolo(toggleSolo(base, "drums"), "bass"), "drums")
  assert.deepEqual(p.mix.muted, ["drums"])
  assert.deepEqual(p.mix.solo, ["drums", "bass"], "solo хранится в порядке TRACK_IDS")
  assert.deepEqual(toggleMute(p, "drums").mix.muted, [], "mute и solo независимы; приоритет mute — в audio.js")
  assert.equal(toggleMute(p, "drums").mix.solo.includes("drums"), true)
  assert.deepEqual(toggleMute(base, "nope").mix, base.mix)
  assert.deepEqual(toggleSolo(base, "nope").mix, base.mix)

  // Громкости и мастер: клампы.
  assert.equal(setTrackVolume(base, "bass", 1.5).mix.volumes.bass, 1)
  assert.equal(setTrackVolume(base, "bass", -1).mix.volumes.bass, 0)
  assert.equal(setTrackVolume(base, "bass", 0.123).mix.volumes.bass, 0.123)
  assert.equal(setTrackVolume(base, "bass", "abc").mix.volumes.bass, base.mix.volumes.bass)
  assert.deepEqual(setTrackVolume(base, "nope", 0.2).mix, base.mix)
  assert.equal(setMaster(base, 2).mix.master, 1)
  assert.equal(setMaster(base, -2).mix.master, 0)
  assert.equal(setMaster(base, 0.44).mix.master, 0.44)
  assert.equal(setMaster(base, "abc").mix.master, base.mix.master)

  // setMix: разные формы патча.
  let q = setMix(base, { trackId: "drums", volume: 0.33, muted: true, solo: true, master: 0.5 })
  assert.equal(q.mix.volumes.drums, 0.33)
  assert.deepEqual(q.mix.muted, ["drums"])
  assert.deepEqual(q.mix.solo, ["drums"])
  assert.equal(q.mix.master, 0.5)
  q = setMix(base, { volumes: { arp: 0.2, melody: 0.9, nope: 0.4 }, muted: ["texture", "texture", "nope"], solo: ["drums", "drums"], master: 2 })
  assert.equal(q.mix.volumes.arp, 0.2)
  assert.equal(q.mix.volumes.melody, 0.9)
  assert.equal(q.mix.volumes.nope, undefined)
  assert.deepEqual(q.mix.muted, ["texture"])
  assert.deepEqual(q.mix.solo, ["drums"])
  assert.equal(q.mix.master, 1)
  q = setMix(base, { trackId: "drums", muted: false, solo: false })
  assert.deepEqual(q.mix.muted, [])
  assert.deepEqual(q.mix.solo, [])
  q = setMix(base, { muted: ["drums", "bass"], solo: [] })
  assert.deepEqual(q.mix.muted, ["drums", "bass"], "порядок — как в TRACK_IDS")
  assert.deepEqual(q.mix.solo, [])
  q = setMix(base, { muted: "bad", solo: null, volumes: "bad", master: "bad" })
  assert.deepEqual(q.mix, base.mix, "некорректный патч не портит микс")
  q = setMix(q, { trackId: "drums", volume: 5 })
  assert.equal(q.mix.volumes.drums, 1)
  assert.equal(setMix(base, { trackId: "nope", volume: 0 }).mix.volumes.drums, base.mix.volumes.drums)
  assert.equal(setMix(base, { master: "abc" }).mix.master, base.mix.master)

  // Вход не мутирован, микс сохраняется остальными операциями.
  assert.deepEqual(base, snapshot, "микшер не мутирует вход")
  assert.deepEqual(setMix(base, {}).mix, base.mix)
  assert.deepEqual(setBpm(setMix(base, { trackId: "drums", volume: 0.5 }), 120).mix, { ...base.mix, volumes: { ...base.mix.volumes, drums: 0.5 } })
})

// ────────────────────────────────────────────────────────────────────────────
//  Чистота, сериализация, ESM
// ────────────────────────────────────────────────────────────────────────────

test("все операции model.js чистые: замороженный проект не мутируется и не бросает", () => {
  const frozen = deepFreeze(createProject({ seed: 4821 }))
  const snapshot = JSON.stringify(frozen)
  const rng = makeRng(123)
  assert.doesNotThrow(() => {
    compileScore(frozen)
    for (const section of frozen.sections) for (const trackId of TRACK_IDS) generateClip(frozen, trackId, section.id)
    newSeed(rng)
    regenerateStructure(frozen, { seed: 99, form: "wave" })
    regenerateAllClips(frozen, { rng })
    rerollClip(frozen, "drums", "s1", { rng })
    setClipParams(frozen, "drums", "s1", { seed: 5, density: 0.5, variation: 0.5 })
    setClipLocked(frozen, "drums", "s1", true)
    rerollSection(frozen, "s1", { rng })
    setSectionParams(frozen, "s1", { type: "build", bars: 2, energy: 0.5 })
    setStyle(frozen, "forest")
    setKey(frozen, "C")
    setScale(frozen, "dorian")
    setBpm(frozen, 111)
    setForm(frozen, "contrast")
    getMix(frozen)
    setMix(frozen, { trackId: "drums", volume: 0.4, muted: true })
    toggleMute(frozen, "drums")
    toggleSolo(frozen, "bass")
    setTrackVolume(frozen, "bass", 0.4)
    setMaster(frozen, 0.5)
    countClipLocks(frozen)
  })
  assert.equal(JSON.stringify(frozen), snapshot, "замороженный проект не должен меняться")
})

test("сериализация: project и normalizeProject переживают JSON round-trip (включая замки, сид, микс)", () => {
  let project = createProject({ seed: 31415, style: "forest", form: "random" })
  project = setClipParams(project, "drums", project.sections[1].id, { seed: 7, density: 0.71, variation: 0.23 })
  project = setClipLocked(project, "drums", project.sections[1].id, true)
  project = setClipLocked(project, "arp", project.sections[0].id, true)
  project = setMix(project, { trackId: "texture", volume: 0.4, muted: ["arp"], master: 0.7 })
  project = setSectionParams(project, project.sections[2].id, { energy: 0.92, bars: 8 })
  project = setKey(project, "B")
  project = setScale(project, "pentatonic")
  project = setBpm(project, 95)

  const json = JSON.stringify(project)
  const restored = normalizeProject(JSON.parse(json))
  assert.ok(restored, "сохранённый проект должен восстановиться")
  assert.deepEqual(restored, project, "round-trip не должен терять данные")
  assert.deepEqual(normalizeProject(json), project, "normalizeProject принимает и JSON-строку")
  assert.deepEqual(compileScore(restored).events, compileScore(project).events, "после восстановления партитура та же")
  assert.equal(restored.clips["drums:" + project.sections[1].id].locked, true)
  assert.equal(restored.clips["arp:" + project.sections[0].id].locked, true)
})

test("модули — чистые ES-модули: только относительные импорты, без DOM и Node-специфики", () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const dir = join(here, "..", "assets", "js", "daw")
  const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
  const importsOf = (source) => [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((m) => m[1])

  const generatorSource = readFileSync(join(dir, "generator.js"), "utf8")
  const modelSource = readFileSync(join(dir, "model.js"), "utf8")

  assert.deepEqual(importsOf(generatorSource), ["../rng.js"], "generator импортирует только ../rng.js")
  assert.deepEqual(importsOf(modelSource).sort(), ["../rng.js", "./generator.js"], "model импортирует только rng и generator")

  for (const [name, source] of [["generator.js", generatorSource], ["model.js", modelSource]]) {
    const code = stripComments(source)
    for (const specifier of importsOf(source)) {
      assert.ok(specifier.startsWith("./") || specifier.startsWith("../"), `${name}: импорт «${specifier}» должен быть относительным`)
      assert.ok(specifier.endsWith(".js"), `${name}: импорт «${specifier}» должен указывать на .js (браузерный ESM)`)
    }
    for (const banned of ["document.", "window.", "localStorage", "sessionStorage", "require(", "process.", "fetch(", "XMLHttpRequest", "node:", "import("]) {
      assert.ok(!code.includes(banned), `${name}: найдено «${banned}» — модуль должен быть пригоден для браузера и Node без DOM`)
    }
    assert.ok(!/\bfrom\s+["'](?!\.)/.test(source), `${name}: найден bare-импорт (нужен относительный путь)`)
    assert.ok(!/\bimport\s*\(/.test(code), `${name}: динамические импорты не нужны`)
  }
  // Ключевые имена, на которые опирается UI/аудио, реально экспортируются.
  const modelExports = [
    "STORAGE_KEY", "newSeed", "createProject", "normalizeProject", "regenerateStructure", "regenerateAllClips",
    "rerollClip", "setClipParams", "setClipLocked", "rerollSection", "setSectionParams", "setStyle", "setKey",
    "setScale", "setBpm", "setForm", "getMix", "setMix", "toggleMute", "toggleSolo", "setTrackVolume", "setMaster",
  ]
  for (const name of modelExports) {
    assert.match(modelSource, new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\b|export\\s+const\\s+${name}\\b`), `model.js должен экспортировать ${name}`)
  }
  assert.match(generatorSource, /export\s+function\s+generateClip\b/)
  assert.match(generatorSource, /export\s+function\s+compileScore\b/)
  assert.match(generatorSource, /export\s+function\s+generateStructure\b/)
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.4: восемь тембров
// ────────────────────────────────────────────────────────────────────────────

test("v2.4: все 8 тембров — структура, createProject/compileScore/setStyle/normalize", () => {
  for (const style of STYLE_IDS) {
    const meta = STYLES[style]
    for (const form of FORM_IDS) {
      for (const seed of [0, 42, 4821, 999999]) {
        const structure = generateStructure({ seed, style, form })
        assertStructureInvariants(structure, style, form, `${style}/${form}/${seed}`)
        assert.equal(structure.form, form, `${style}/${form}/${seed}: form`)
      }
    }
    for (const seed of [7, 4821]) {
      const project = createProject({ seed, style })
      assert.equal(project.style, style)
      assert.equal(project.key, meta.key)
      assert.equal(project.scale, meta.scale)
      assert.equal(project.bpm, meta.bpm)
      assert.equal(project.form, meta.form, "createProject: форма по умолчанию = style.form")
      assert.equal(project.seed, seed)
      assert.ok(meta.progressionOptions.some((o) => o.join() === project.progression.join()), `${style}: progression из options`)
      assert.deepEqual(project.sections, generateStructure({ seed, style, form: meta.form }).sections)
      const score = compileScore(project)
      assert.equal(score.style, style)
      assert.equal(score.key, meta.key)
      assert.equal(score.scale, meta.scale)
      assert.equal(score.bpm, meta.bpm)
      assert.equal(score.form, meta.form)
      assert.equal(score.seed, seed)
      assert.ok(score.events.length > 0, `${style}: пустая партитура`)
      // normalizeProject сохраняет новый стиль и проект целиком.
      assert.deepEqual(normalizeProject(clone(project)), project, `${style}: normalize round-trip`)
      assert.deepEqual(normalizeProject(JSON.stringify(project)), project, `${style}: normalize JSON`)
      // normalize только со style подставляет дефолты выбранного тембра.
      const onlyStyle = normalizeProject({ version: 1, style })
      assert.equal(onlyStyle.style, style)
      assert.equal(onlyStyle.key, meta.key)
      assert.equal(onlyStyle.scale, meta.scale)
      assert.equal(onlyStyle.bpm, meta.bpm)
      assert.equal(onlyStyle.form, meta.form)
      assert.ok(meta.progressionOptions.some((o) => o.join() === onlyStyle.progression.join()))
    }
    // chooseProgression для всех сидов — только из options этого тембра.
    for (let seed = 0; seed < 12; seed += 1) {
      const prog = chooseProgression(seed, style)
      assert.equal(prog.length, 4)
      assert.ok(meta.progressionOptions.some((o) => o.join() === prog.join()), `${style}: chooseProgression(${seed})`)
    }
    // v1 setStyle: style + дефолтные key/scale/bpm/progression выбранного тембра;
    // структура, форма, сиды клипов и микс сохраняются; звучание пересчитывается.
    const p = createProject({ seed: 4821, style })
    const other = style === "cosmos" ? "tundra" : "cosmos"
    const styled = setStyle(p, other)
    assert.equal(styled.style, other)
    assert.equal(styled.key, STYLES[other].key)
    assert.equal(styled.scale, STYLES[other].scale)
    assert.equal(styled.bpm, STYLES[other].bpm)
    assert.ok(STYLES[other].progressionOptions.some((o) => o.join() === styled.progression.join()), "прогрессия — из options нового тембра")
    for (const field of ["form", "sections", "seed", "mix"]) {
      assert.deepEqual(styled[field], p[field], `${style}→${other}: setStyle не меняет ${field}`)
    }
    assert.deepEqual(Object.keys(styled.clips), Object.keys(p.clips), "клипы/сиды/замки сохраняются")
    for (const key of Object.keys(p.clips)) {
      assert.equal(styled.clips[key].seed, p.clips[key].seed, `${style}→${other}: сид клипа ${key}`)
      assert.equal(styled.clips[key].locked, p.clips[key].locked, `${style}→${other}: замок ${key}`)
    }
    assert.equal(compileScore(styled).style, other)
    assert.ok(compileScore(styled).events.length > 0)
    assert.notDeepEqual(compileScore(styled).events, compileScore(p).events, "v1 setStyle пересчитывает звучание в новом контексте")
  }
})

test("v2.4/v2.6: все 15 тембров — непустые валидные клипы всех дорожек, детерминизм, разные характеры", () => {
  const signatureByStyle = new Map()
  for (const style of STYLE_IDS) {
    for (const seed of [7, 4821]) {
      const project = createProject({ seed, style })
      let total = 0
      for (const section of project.sections) {
        for (const trackId of TRACK_IDS) {
          const tag = `${style}/${seed}/${section.id}/${trackId}`
          const res = generateClip(project, trackId, section.id)
          const events = assertClipShape(project, section, trackId, res, tag)
          if (!["drums", "perc", "fx", "texture"].includes(trackId)) assertHarmony(project, section, trackId, events, tag)
          if (trackId === "texture") {
            const scalePcs = scalePcsOf(project)
            for (const chime of events.filter((e) => e.fx === "chime")) assert.ok(scalePcs.has(pc(chime.midi)), `${tag}: chime вне лада`)
            assert.ok(events.some((e) => e.fx === "drone"), `${tag}: нет дрона`)
            assert.ok(events.some((e) => e.fx === "air"), `${tag}: нет воздуха`)
          }
          // v2.9: перкуссия молчит в intro/outro, fx бывает пустым на тихом стыке.
          if (!(trackId === "fx" || (trackId === "perc" && (section.type === "intro" || section.type === "outro")))) {
            assert.ok(events.length > 0, `${tag}: пустой клип`)
          }
          const trackSpec = TRACKS.find((t) => t.id === trackId)
          if (section.energy >= trackSpec.minEnergy) total += events.length
          assert.deepEqual(generateClip(project, trackId, section.id), res, `${tag}: детерминизм`)
        }
      }
      assert.ok(total > 0)
      assert.equal(compileScore(project).events.length, total, `${style}/${seed}: партитура = сумма событий активных слоёв`)
    }
    // При одном сиде все 15 тембров дают разные партитуры (уникальные key/ритм/тембр).
    const project = createProject({ seed: 4821, style, form: STYLES[style].form })
    const score = compileScore(project)
    signatureByStyle.set(
      style,
      JSON.stringify(score.events.map((e) => [e.track, e.kind, e.beat, e.dur ?? null, e.midi ?? null, e.drum ?? null, e.fx ?? null, e.vel]))
    )
    const chorus = project.sections.find((s) => s.type === "chorus")
    assert.ok(chorus, `${style}: нет припева`)
    signatureByStyle.set(`${style}:drumsAlg`, generateClip(project, "drums", chorus.id).info.algorithm)
    signatureByStyle.set(`${style}:bassAlg`, generateClip(project, "bass", chorus.id).info.algorithm)
    signatureByStyle.set(`${style}:chordAlg`, generateClip(project, "chords", chorus.id).info.algorithm)
  }
  assert.equal(new Set(STYLE_IDS.map((s) => signatureByStyle.get(s))).size, 15, "все 15 тембров дают разные партитуры при одном сиде")
  assert.equal(new Set(STYLE_IDS.map((s) => signatureByStyle.get(`${s}:drumsAlg`))).size, 15, "у каждого тембра свой барабанный алгоритм")
  assert.equal(new Set(STYLE_IDS.map((s) => signatureByStyle.get(`${s}:bassAlg`))).size, 15, "у каждого тембра свой басовый алгоритм")
  assert.equal(new Set(STYLE_IDS.map((s) => signatureByStyle.get(`${s}:chordAlg`))).size, 15, "у каждого тембра своя гармония/расширения")

  // Новые тембры: собственные алгоритмы атмосферы (не «Атмосфера: …» из night) и характерные события.
  const newIds = ["cosmos", "noir", "cavern", "festival", "tundra", "ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra"]
  const texAlgs = newIds.map((style) => {
    const p = createProject({ seed: 4821, style })
    const chorus = p.sections.find((s) => s.type === "chorus")
    return generateClip(p, "texture", chorus.id).info.algorithm
  })
  assert.equal(new Set(texAlgs).size, 12, "у новых тембров разные алгоритмы атмосферы")
  for (const alg of texAlgs) assert.ok(!alg.startsWith("Атмосфера:"), `новый тембр не должен падать в дефолтную атмосферу: ${alg}`)

  const eventsOf = (style, track) => compileScore(createProject({ style })).events.filter((e) => e.track === track)
  // cosmos: редкие удары, саб-бас, арпеджио и колокольчики.
  assert.ok(eventsOf("cosmos", "drums").length < 200, `cosmos: редкие удары (${eventsOf("cosmos", "drums").length})`)
  assert.ok(eventsOf("cosmos", "drums").some((e) => e.drum === "kick"))
  assert.ok(eventsOf("cosmos", "bass").length > 0 && eventsOf("cosmos", "arp").length > 0)
  assert.ok(eventsOf("cosmos", "texture").some((e) => e.fx === "chime"))
  // noir: тихие ударные с римом/щётками, шагающий бас.
  assert.ok(eventsOf("noir", "drums").some((e) => e.drum === "rim"))
  assert.ok(eventsOf("noir", "drums").some((e) => e.drum === "snare"))
  assert.ok(eventsOf("noir", "drums").every((e) => e.vel <= 0.9), "noir: приглушённые ударные")
  assert.ok(eventsOf("noir", "bass").length > 40, "noir: шагающий контрабас")
  // cavern: томов больше, чем снейров; тёмная атмосфера.
  const cavernDrums = eventsOf("cavern", "drums")
  assert.ok(cavernDrums.some((e) => e.drum === "tom"))
  assert.ok(cavernDrums.filter((e) => e.drum === "tom").length > cavernDrums.filter((e) => e.drum === "snare").length, "cavern: гулкие томы — основа грува")
  assert.ok(eventsOf("cavern", "texture").some((e) => e.fx === "chime"), "cavern: капли-колокольчики")
  // festival: хлопки и открытые хэты, яркие плаки/арпеджио.
  assert.ok(eventsOf("festival", "drums").some((e) => e.drum === "clap"))
  assert.ok(eventsOf("festival", "drums").some((e) => e.drum === "openhat"))
  assert.ok(eventsOf("festival", "arp").length > 60, "festival: яркие арпеджио")
  // tundra: шейкер и хрустальные колокольчики.
  assert.ok(eventsOf("tundra", "drums").some((e) => e.drum === "shaker"))
  assert.ok(eventsOf("tundra", "texture").some((e) => e.fx === "chime"))
  assert.ok(eventsOf("tundra", "arp").length > 0)
  // v2.6: характеры семи новых тембров.
  // ice: редкие удары с римом и хрустальные колокольчики.
  assert.ok(eventsOf("ice", "drums").some((e) => e.drum === "rim"))
  assert.ok(eventsOf("ice", "drums").length < 220, "ice: редкие удары")
  assert.ok(eventsOf("ice", "texture").some((e) => e.fx === "chime"))
  // arcade: быстрый бас/арпеджио, упругие электроудары, много событий.
  assert.ok(eventsOf("arcade", "drums").some((e) => e.drum === "snare"))
  assert.ok(eventsOf("arcade", "bass").length > 60, "arcade: быстрый бас")
  assert.ok(eventsOf("arcade", "arp").length > 60, "arcade: аркадные арпеджио")
  // western: шейкер, рим, «рысящий» бас.
  assert.ok(eventsOf("western", "drums").some((e) => e.drum === "shaker"))
  assert.ok(eventsOf("western", "drums").some((e) => e.drum === "rim"))
  assert.ok(eventsOf("western", "bass").length > 40)
  // bazaar: ручные томы/рим/шейкер, узорчатый бас.
  const bazaarDrums = eventsOf("bazaar", "drums")
  assert.ok(bazaarDrums.some((e) => e.drum === "tom"))
  assert.ok(bazaarDrums.some((e) => e.drum === "shaker"))
  assert.ok(bazaarDrums.some((e) => e.drum === "rim"))
  // lullaby: тихие ударные, без громких жёстких ударов; шкатулочные арпеджио.
  const lullabyDrums = eventsOf("lullaby", "drums")
  assert.ok(lullabyDrums.some((e) => e.drum === "kick"))
  assert.ok(lullabyDrums.every((e) => e.vel <= 0.75), `lullaby: мягкие удары (max vel ${Math.max(...lullabyDrums.map((e) => e.vel))})`)
  assert.ok(lullabyDrums.length < 180, "lullaby: без густых ударов")
  assert.ok(eventsOf("lullaby", "arp").length > 0 && eventsOf("lullaby", "texture").some((e) => e.fx === "chime"))
  // cyber: индустриальные удары (клэп/снейр/том), плотный бас, глитч-арп.
  assert.ok(eventsOf("cyber", "drums").some((e) => e.drum === "clap"))
  assert.ok(eventsOf("cyber", "drums").some((e) => e.drum === "snare"))
  assert.ok(eventsOf("cyber", "bass").length > 60)
  assert.ok(eventsOf("cyber", "arp").length > 60)
  // orchestra: литавры-бочка, томы, снейр, торжественные аккорды.
  const orchestraDrums = eventsOf("orchestra", "drums")
  assert.ok(orchestraDrums.some((e) => e.drum === "kick"))
  assert.ok(orchestraDrums.some((e) => e.drum === "tom"))
  assert.ok(orchestraDrums.some((e) => e.drum === "snare"))
  assert.ok(eventsOf("orchestra", "chords").length > 40)
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.9: Перкуссия, Клавишные, Переходы/FX
// ────────────────────────────────────────────────────────────────────────────

test("v2.9: перкуссия, клавишные, FX-переходы; texture — только air/chime/drone", () => {
  // Перкуссия: 8 стилей палитры, все PERC_KINDS, пусто в intro/outro, куплет разреженнее припева.
  const seenPerc = new Set()
  for (const style of TRACK_STYLES.perc) {
    const p = createProject({ seed: 4821 + style.length, style, form: "classic" })
    const intro = p.sections[0]
    const outro = p.sections[p.sections.length - 1]
    assert.equal(generateClip(p, "perc", intro.id).events.length, 0, `${style}: perc в intro`)
    assert.equal(generateClip(p, "perc", outro.id).events.length, 0, `${style}: perc в outro`)
    const chorus = p.sections.find((s) => s.type === "chorus")
    const ce = generateClip(p, "perc", chorus.id).events
    assert.ok(ce.length > 0, `${style}: perc в припеве пуст`)
    for (const e of ce) {
      assert.equal(e.kind, "drum")
      assert.ok(PERC_KINDS.includes(e.drum), `${style}: perc drum ${e.drum}`)
      assert.equal(e.dur, 0.25)
      assert.ok(e.beat >= 0 && e.beat < chorus.bars * 4)
      assert.ok(e.vel >= 0.05 && e.vel <= 1)
      seenPerc.add(e.drum)
    }
    const verse = p.sections.find((s) => s.type === "verse" && s.bars === 4)
    if (verse) {
      const ve = generateClip(p, "perc", verse.id).events
      assert.ok(ve.length > 0, `${style}: perc в куплете пуст`)
      assert.ok(ve.length / verse.bars < ce.length / chorus.bars, `${style}: куплет не разреженнее припева`)
    }
    const sc = compileScore(p)
    assert.ok(sc.events.some((e) => e.track === "perc" && e.sectionId === chorus.id), `${style}: perc не в партитуре припева`)
  }
  assert.deepEqual([...seenPerc].sort(), PERC_KINDS.slice().sort(), "все PERC_KINDS используются по стилям")

  // Клавишные: 15 стилей; тоны аккорда, midi 48–88, dur ≤ 2; плотность добавляет события; build/chorus звучат.
  for (const style of STYLE_IDS) {
    const p = createProject({ seed: 4821, style, form: "classic" })
    const chorus = p.sections.find((s) => s.type === "chorus")
    const ev = generateClip(p, "keys", chorus.id).events
    assert.ok(ev.length > 0, `${style}: keys в припеве пуст`)
    for (const e of ev) {
      assert.equal(e.kind, "note")
      assert.ok(Number.isInteger(e.midi) && e.midi >= 48 && e.midi <= 88, `${style}: keys midi ${e.midi}`)
      assert.ok(allowedChordPcs(p, chordAt(p, Math.floor(e.beat / 4))).has(pc(e.midi)), `${style}: keys ${noteName(e.midi)} не в аккорде`)
      assert.ok(e.dur > 0 && e.dur <= 2, `${style}: keys dur ${e.dur}`)
      assert.ok(e.beat + e.dur <= chorus.bars * 4 + 1e-9)
      assert.ok(e.vel >= 0.05 && e.vel <= 1)
    }
    const build = p.sections.find((s) => s.type === "build")
    if (build) assert.ok(generateClip(p, "keys", build.id).events.length > 0, `${style}: keys в build пуст`)
    const key = `keys:${chorus.id}`
    const withD = (d) => ({ ...p, clips: { ...p.clips, [key]: { ...p.clips[key], density: d, variation: 0.45 } } })
    assert.ok(
      generateClip(withD(0.95), "keys", chorus.id).events.length > generateClip(withD(0.05), "keys", chorus.id).events.length,
      `${style}: keys density не добавляет событий`
    )
  }

  // FX: form-aware по формам/сидам; texture — только air/chime/drone.
  const allFx = new Set()
  for (const form of FORM_IDS) {
    for (const seed of [42, 4821, 12345]) {
      const p = createProject({ seed, style: "night", form })
      const score = compileScore(p)
      const fx = score.events.filter((e) => e.track === "fx")
      assert.ok(fx.length >= 2 && fx.length <= 10, `${form}/${seed}: fx ${fx.length}`)
      for (const e of fx) {
        assert.equal(e.kind, "fx")
        assert.ok(TRANSITION_FX_KINDS.includes(e.fx), `${form}/${seed}: fx ${e.fx}`)
        assert.ok(e.vel >= 0.5 && e.vel <= 0.9)
        assert.ok(e.dur > 0)
        allFx.add(e.fx)
      }
      for (const sec of score.sections) {
        const idx = score.sections.indexOf(sec)
        const prev = score.sections[idx - 1]
        const next = score.sections[idx + 1]
        const evs = fx.filter((e) => e.sectionId === sec.id)
        const len = sec.bars * 4
        assert.ok(evs.length <= 2, `${form}/${seed}/${sec.id}: >2 fx в секции`)
        for (const e of evs) {
          assert.ok(e.beat >= sec.startBeat && e.beat + e.dur <= sec.endBeat + 1e-9, `${form}/${seed}/${sec.id}: fx вне секции`)
          const rel = e.beat - sec.startBeat
          const end = rel + e.dur
          if (e.fx === "riser") {
            assert.equal(sec.type, "build", `${form}/${seed}: riser не в build`)
            assert.ok(Math.abs(end - len) < 1e-6, `${form}/${seed}: riser не заканчивается на границе build`)
            assert.ok([2, 4].includes(e.dur), `${form}/${seed}: riser dur ${e.dur}`)
          } else if (e.fx === "impact") {
            assert.equal(sec.type, "chorus", `${form}/${seed}: impact не в chorus`)
            assert.equal(rel, 0, `${form}/${seed}: impact не в начале припева`)
            assert.ok(!prev || prev.type !== "chorus", `${form}/${seed}: impact после chorus→chorus`)
          } else if (e.fx === "reverse") {
            assert.ok(["intro", "verse", "bridge", "outro"].includes(sec.type), `${form}/${seed}: reverse в ${sec.type}`)
            if (sec.type !== "outro") {
              assert.ok(
                next && (sec.type === "intro" ? ["verse", "build", "chorus"] : ["chorus", "build"]).includes(next.type),
                `${form}/${seed}: reverse не перед chorus/build (${sec.type}→${next && next.type})`
              )
            }
            assert.ok(Math.abs(end - len) < 1e-6, `${form}/${seed}: reverse не заканчивается на границе секции`)
          } else if (e.fx === "downlift") {
            assert.equal(rel, 0, `${form}/${seed}: downlift не в начале секции`)
            assert.ok(["verse", "bridge", "outro"].includes(sec.type), `${form}/${seed}: downlift в ${sec.type}`)
          }
        }
      }
      for (const sec of p.sections) {
        for (const e of generateClip(p, "texture", sec.id).events) {
          assert.ok(ATMOSPHERE_FX_KINDS.includes(e.fx), `${form}/${seed}: texture не должна содержать ${e.fx}`)
        }
      }
    }
  }
  assert.ok(["riser", "impact", "reverse", "downlift"].every((k) => allFx.has(k)), "все 4 вида переходов встречаются")

  // Дефолт night/classic/4821: 6 переходов на 6 секций: reverse, reverse, impact, downlift, impact, downlift.
  const def = createProject({ seed: 4821, style: "night", form: "classic" })
  assert.deepEqual(compileScore(def).events.filter((e) => e.track === "fx").map((e) => e.fx), ["reverse", "reverse", "impact", "downlift", "impact", "downlift"])
})

// ────────────────────────────────────────────────────────────────────────────
//  v2.10: 12 тональностей, shiftKey, v1 с диезами
// ────────────────────────────────────────────────────────────────────────────

test("v2.10: 12 тональностей — shiftKey, v1 setKey/normalize с диезами", () => {
  const ids = Object.keys(KEYS)
  assert.equal(ids.length, 12)
  for (let i = 0; i < 12; i += 1) {
    const key = ids[i]
    assert.equal(shiftKey(key, 0), key)
    assert.equal(shiftKey(key, 1), ids[(i + 1) % 12], `${key}+1`)
    assert.equal(shiftKey(key, -1), ids[(i + 11) % 12], `${key}−1`)
    assert.equal(shiftKey(key, 12), key)
    assert.equal(shiftKey(key, -13), ids[(i + 11) % 12])
    assert.equal(shiftKey(key, 2.9), ids[(i + 2) % 12], "trunc")
    assert.equal(KEYS[key].semitone, i)
  }
  assert.equal(shiftKey("H", 1), null)
  assert.equal(shiftKey(null, 1), null)
  assert.equal(shiftKey("C#", "abc"), "C#")
  assert.equal(shiftKey("A", 1), "A#")
  assert.equal(shiftKey("C", -1), "B")

  const base = createProject({ seed: 4821, style: "night" })
  assert.equal(compileScore(base).key, "A", "дефолт night остаётся A")
  for (const key of ids) {
    const p = setKey(base, key)
    assert.equal(p.key, key)
    const sc = compileScore(p)
    assert.equal(sc.key, key)
    assert.deepEqual(p.sections, base.sections, `${key}: структура не зависит от тональности`)
    assert.ok(sc.events.length > 0)
    for (const e of sc.events) {
      if (e.track === "drums" || e.track === "perc" || e.track === "fx" || e.track === "texture") continue
      assert.ok(Number.isInteger(e.midi) && e.midi >= 20 && e.midi <= 100, `${key}: midi ${e.midi}`)
    }
    // normalizeProject принимает диез/натурал и сохраняет ключ.
    const raw = clone(p)
    raw.key = key
    const norm = normalizeProject(raw)
    assert.equal(norm.key, key)
    assert.deepEqual(compileScore(norm).events, sc.events, `${key}: normalize сохраняет звучание`)
  }
  // Диезные ключи реально меняют высоты относительно C; все 12 дают разные партитуры (по midi).
  const signatures = new Set(ids.map((k) => JSON.stringify(compileScore(setKey(base, k)).events.map((e) => [e.track, e.beat, e.midi ?? null, e.drum ?? null, e.fx ?? null]))))
  assert.equal(signatures.size, 12, "12 тональностей дают 12 разных партитур")
  // v1 setKey с диезом работает во всех стилях.
  for (const style of STYLE_IDS) {
    const p = setKey(createProject({ seed: 7, style }), "F#")
    assert.equal(p.key, "F#")
    assert.equal(compileScore(p).key, "F#")
  }
  // normalizeProject: невалидный ключ → style.key; naturals и диезы валидны.
  assert.equal(normalizeProject({ ...clone(base), key: "H" }).key, "A")
  for (const key of ["G#", "D#", "A#", "C#", "F#"]) {
    assert.equal(normalizeProject({ ...clone(base), key }).key, key)
  }
})
