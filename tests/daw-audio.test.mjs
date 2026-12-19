import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

import {
  WAV_HEADER_BYTES,
  analyzeWav,
  clamp,
  encodeWav,
  floatToInt16,
  interleavePcm16,
  parseWavHeader,
} from "../assets/js/daw/wav.js"
import {
  DEFAULT_PATCH,
  DEFAULT_VOLUMES,
  DRUM_KINDS,
  ENGINE_TRACKS,
  FX_KINDS,
  PATCH_KEYS,
  STYLE_TIMBRE,
  STYLE_IDS,
  DawEngine,
  applyPatchToTrackGains,
  computeTrackGains,
  finalizeChannels,
  isNeutralPatch,
  midiToFrequency,
  normalizeCustomTimbre,
  normalizeMix,
  normalizePatch,
  normalizeScore,
  patchSendMultiplier,
  patchTrackMultiplier,
  peakOf,
  rmsOf,
} from "../assets/js/daw/audio.js"

// ───────────────────────────── WAV-кодер ─────────────────────────────

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.slice(offset, offset + length))
}

test("encodeWav: моно 44.1 кГц — корректный RIFF/WAVE-заголовок и размеры", () => {
  const frames = 1000
  const input = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) input[i] = Math.sin((i / frames) * Math.PI * 2) * 0.5
  const bytes = encodeWav([input], 44100)
  const view = viewOf(bytes)
  const dataBytes = frames * 2

  assert.ok(bytes instanceof Uint8Array)
  assert.equal(bytes.length, WAV_HEADER_BYTES + dataBytes)
  assert.equal(ascii(bytes, 0, 4), "RIFF")
  assert.equal(ascii(bytes, 8, 4), "WAVE")
  assert.equal(ascii(bytes, 12, 4), "fmt ")
  assert.equal(ascii(bytes, 36, 4), "data")
  assert.equal(view.getUint32(4, true), bytes.length - 8, "RIFF size = размер файла минус 8")
  assert.equal(view.getUint32(16, true), 16, "размер fmt-чанка")
  assert.equal(view.getUint16(20, true), 1, "PCM")
  assert.equal(view.getUint16(22, true), 1, "1 канал")
  assert.equal(view.getUint32(24, true), 44100)
  assert.equal(view.getUint32(28, true), 44100 * 1 * 2, "byteRate")
  assert.equal(view.getUint16(32, true), 2, "blockAlign")
  assert.equal(view.getUint16(34, true), 16, "bitsPerSample")
  assert.equal(view.getUint32(40, true), dataBytes, "data size")

  const info = parseWavHeader(bytes)
  assert.equal(info.channels, 1)
  assert.equal(info.sampleRate, 44100)
  assert.equal(info.frames, 1000)
  assert.equal(info.durationSec, 1000 / 44100)
  assert.equal(info.dataOffset, 44)
  assert.equal(info.dataSize, dataBytes)
})

test("encodeWav: стерео — чередование L/R и корректные byteRate/blockAlign", () => {
  const left = new Float32Array([0.5, -0.5, 0.25])
  const right = new Float32Array([-1, 1, 0])
  const bytes = encodeWav([left, right], 48000)
  const view = viewOf(bytes)

  assert.equal(bytes.length, 44 + 3 * 2 * 2)
  assert.equal(view.getUint16(22, true), 2)
  assert.equal(view.getUint32(24, true), 48000)
  assert.equal(view.getUint32(28, true), 48000 * 4)
  assert.equal(view.getUint16(32, true), 4)
  assert.equal(view.getUint32(40, true), 12)
  assert.equal(view.getUint32(4, true), bytes.length - 8)

  // Пары (L, R) идут подряд: L0 R0 L1 R1 L2 R2.
  const expected = [
    floatToInt16(0.5), floatToInt16(-1),
    floatToInt16(-0.5), floatToInt16(1),
    floatToInt16(0.25), floatToInt16(0),
  ]
  for (let i = 0; i < expected.length; i += 1) {
    assert.equal(view.getInt16(44 + i * 2, true), expected[i], `сэмпл ${i}`)
  }
  const info = parseWavHeader(bytes)
  assert.equal(info.channels, 2)
  assert.equal(info.frames, 3)
  assert.equal(info.blockAlign, 4)
  assert.equal(info.durationSec, 3 / 48000)
})

test("floatToInt16: округление, крайние значения и клиппинг", () => {
  assert.equal(floatToInt16(0), 0)
  assert.equal(floatToInt16(1), 32767)
  assert.equal(floatToInt16(-1), -32768)
  assert.equal(floatToInt16(2), 32767, "клиппинг сверху")
  assert.equal(floatToInt16(123), 32767)
  assert.equal(floatToInt16(-2), -32768, "клиппинг снизу")
  assert.equal(floatToInt16(-123), -32768)
  // Округление к ближайшему целому: 0.5*32767 = 16383.5 → 16384; -0.5*32768 = -16384.
  assert.equal(floatToInt16(0.5), 16384)
  assert.equal(floatToInt16(-0.5), -16384)
  assert.equal(floatToInt16(0.25), 8192) // 8191.75 → 8192
  assert.equal(floatToInt16(-0.25), -8192)
  assert.equal(floatToInt16(1 / 32767), 1)
  assert.equal(floatToInt16(-1 / 32768), -1)
  assert.equal(floatToInt16(1e-9), 0)
  // NaN и бесконечности не должны давать «мусор»:
  assert.equal(floatToInt16(NaN), 0)
  assert.equal(floatToInt16(Infinity), 32767)
  assert.equal(floatToInt16(-Infinity), -32768)
  assert.ok(Object.is(floatToInt16(-0), 0), "минус ноль нормализуется к 0")
})

test("encodeWav: 0.6 и дробные значения округляются по Math.round, а не усекаются", () => {
  // 0.6 * 32767 = 19660.2 → 19660; 0.7 * 32767 = 22936.9 → 22937.
  assert.equal(floatToInt16(0.6), Math.round(0.6 * 32767))
  assert.equal(floatToInt16(0.7), Math.round(0.7 * 32767))
  // -0.6 * 32768 = -19660.8 → -19661.
  assert.equal(floatToInt16(-0.6), Math.round(-0.6 * 32768))
  const bytes = encodeWav([new Float32Array([0.7, -0.6])], 44100)
  const view = viewOf(bytes)
  assert.equal(view.getInt16(44, true), 22937)
  assert.equal(view.getInt16(46, true), -19661)
  // Округление вверх на .5: 1.5/32767 ... проверим через прямое значение.
  assert.equal(floatToInt16(16384.5 / 32767), 16385)
})

test("encodeWav: входные значения вне [-1,1] клиппируются без переполнения Int16", () => {
  const loud = new Float32Array([2, 1.2, 1, 0.999, -0.999, -1, -1.2, -3, 0])
  const bytes = encodeWav([loud], 44100)
  const view = viewOf(bytes)
  const expected = [32767, 32767, 32767, 32734, -32735, -32768, -32768, -32768, 0]
  for (let i = 0; i < expected.length; i += 1) {
    const value = view.getInt16(44 + i * 2, true)
    assert.equal(value, expected[i], `сэмпл ${i}`)
    assert.ok(value >= -32768 && value <= 32767)
  }
})

test("encodeWav: NaN/Infinity в данных не ломают файл (NaN → 0, ±Inf → край)", () => {
  const weird = new Float32Array([NaN, Infinity, -Infinity, 0.5])
  const bytes = encodeWav([weird], 44100)
  const view = viewOf(bytes)
  assert.equal(view.getInt16(44, true), 0)
  assert.equal(view.getInt16(46, true), 32767)
  assert.equal(view.getInt16(48, true), -32768)
  assert.equal(view.getInt16(50, true), 16384)
})

test("encodeWav: данные little-endian (байты 0x00 0x80 = -32768)", () => {
  const bytes = encodeWav([new Float32Array([-1, 1])], 44100)
  assert.equal(bytes[44], 0x00)
  assert.equal(bytes[45], 0x80)
  assert.equal(bytes[46], 0xff)
  assert.equal(bytes[47], 0x7f)
})

test("encodeWav: пустые каналы дают валидный 44-байтный заголовок", () => {
  for (const channels of [[new Float32Array(0)], [new Float32Array(0), new Float32Array(0)]]) {
    const bytes = encodeWav(channels, 44100)
    assert.equal(bytes.length, 44)
    const info = parseWavHeader(bytes)
    assert.equal(info.frames, 0)
    assert.equal(info.dataSize, 0)
    assert.equal(info.durationSec, 0)
    assert.equal(info.channels, channels.length)
  }
})

test("encodeWav: одинаковый вход → побайтово одинаковый результат, вход не мутируется", () => {
  const left = new Float32Array([0.1, -0.2, 0.3, -0.4])
  const right = new Float32Array([-0.1, 0.2, -0.3, 0.4])
  const leftCopy = Float32Array.from(left)
  const rightCopy = Float32Array.from(right)
  const a = encodeWav([left, right], 44100)
  const b = encodeWav([left, right], 44100)
  assert.deepEqual(Array.from(a), Array.from(b))
  assert.deepEqual(Array.from(left), Array.from(leftCopy))
  assert.deepEqual(Array.from(right), Array.from(rightCopy))
  assert.equal(a[0], 0x52) // 'R'
})

test("encodeWav: понятные ошибки на некорректные аргументы", () => {
  assert.throws(() => encodeWav([], 44100), /1 или 2 канала/i)
  assert.throws(() => encodeWav([new Float32Array(2), new Float32Array(2), new Float32Array(2)], 44100), /1 или 2 канала/i)
  assert.throws(() => encodeWav([new Float32Array(2), new Float32Array(3)], 44100), /одинаковой длины/i)
  assert.throws(() => encodeWav([new Float32Array(2)], 0), /частот/i)
  assert.throws(() => encodeWav([new Float32Array(2)], -44100), /частот/i)
  assert.throws(() => encodeWav([new Float32Array(2)], 44100.5), /частот/i)
  assert.throws(() => encodeWav([new Float32Array(2)], NaN), /частот/i)
  assert.throws(() => encodeWav(null, 44100), /массив каналов/i)
  assert.throws(() => encodeWav("nope", 44100), /массив каналов/i)
  assert.throws(() => encodeWav([null], 44100), /канал/i)
})

test("interleavePcm16: моно/стерео и защита от несовпадения длин", () => {
  assert.deepEqual(Array.from(interleavePcm16([new Float32Array([0, 1, -1])], 44100)), [0, 32767, -32768])
  assert.deepEqual(
    Array.from(interleavePcm16([new Float32Array([0, 1]), new Float32Array([-1, 0])], 44100)),
    [0, -32768, 32767, 0],
  )
  assert.throws(() => interleavePcm16([new Float32Array(2), new Float32Array(1)], 44100), /одинаковой длины/i)
})

test("parseWavHeader/analyzeWav: пик, RMS и подсчёт крайних сэмплов", () => {
  const channels = [new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]), new Float32Array([0, 0, 0, 0, 0, 0])]
  const bytes = encodeWav(channels, 44100)
  const info = parseWavHeader(bytes)
  assert.equal(info.channels, 2)
  assert.equal(info.frames, 6)
  const stats = analyzeWav(bytes)
  assert.equal(stats.samples, 12)
  assert.equal(stats.atMax, 1) // 1 → 32767
  assert.equal(stats.atMin, 1) // -1 → -32768
  assert.equal(stats.clippedSamples, 2)
  assert.ok(Math.abs(stats.peak - 32768 / 32768) < 1e-9)
  // RMS считается по нормированным значениям int16/32768.
  const expectedSquares = [
    0, 0,
    (16384 / 32768) ** 2, 0,
    (-16384 / 32768) ** 2, 0,
    (32767 / 32768) ** 2, 0,
    (-32768 / 32768) ** 2, 0,
    (8192 / 32768) ** 2, 0,
  ]
  const expectedRms = Math.sqrt(expectedSquares.reduce((a, b) => a + b, 0) / expectedSquares.length)
  assert.ok(Math.abs(stats.rms - expectedRms) < 1e-9)
})

test("analyzeWav: тишина даёт нулевые peak/RMS, без деления на ноль", () => {
  const bytes = encodeWav([new Float32Array(32), new Float32Array(32)], 44100)
  const stats = analyzeWav(bytes)
  assert.equal(stats.peak, 0)
  assert.equal(stats.rms, 0)
  assert.equal(stats.peakDbfs, -Infinity)
  assert.equal(stats.rmsDbfs, -Infinity)
  assert.equal(stats.clippedSamples, 0)
})

test("parseWavHeader: отклоняет битые/чужие файлы с понятной ошибкой", () => {
  const good = encodeWav([new Float32Array([0.1, 0.2])], 44100)
  const badRiff = Uint8Array.from(good)
  badRiff[0] = 0x58
  assert.throws(() => parseWavHeader(badRiff), /RIFF/i)

  const truncated = good.slice(0, good.length - 2)
  assert.throws(() => parseWavHeader(truncated), /RIFF|длиной|размер/i)

  assert.throws(() => parseWavHeader(new Uint8Array(4)), /слишком короткий/i)
  assert.throws(() => parseWavHeader(null), /Uint8Array|ArrayBuffer/i)
  assert.throws(() => analyzeWav(new Uint8Array(10)), /слишком короткий/i)
})

// ─────────────────────── Чистые хелперы audio.js ───────────────────────

test("midiToFrequency: A4 = 440 Гц, октавы и полутона", () => {
  assert.equal(midiToFrequency(69), 440)
  assert.ok(Math.abs(midiToFrequency(57) - 220) < 1e-9)
  assert.ok(Math.abs(midiToFrequency(81) - 880) < 1e-9)
  assert.ok(Math.abs(midiToFrequency(60) - 261.6255653) < 1e-6)
  assert.ok(Math.abs(midiToFrequency(61) / midiToFrequency(60) - 2 ** (1 / 12)) < 1e-12)
  assert.equal(midiToFrequency(NaN), 440, "нечисловой midi не должен давать NaN-частоту")
  assert.ok(Number.isFinite(midiToFrequency(-1000)))
})

test("константы движка согласованы со спецификацией", () => {
  assert.deepEqual([...ENGINE_TRACKS], ["drums", "bass", "chords", "arp", "melody", "texture"])
  assert.deepEqual([...STYLE_IDS], ["night", "forest", "battle", "cosmos", "noir", "cavern", "festival", "tundra", "ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra"])
  assert.deepEqual([...DRUM_KINDS], ["kick", "snare", "clap", "rim", "hat", "openhat", "tom", "shaker", "crash"])
  assert.deepEqual([...FX_KINDS], ["air", "chime", "riser", "impact", "drone"])
  assert.equal(DEFAULT_VOLUMES.drums, 0.82)
  assert.equal(DEFAULT_VOLUMES.texture, 0.55)
})

test("все голоса создаются только на существующих шинах дорожек (регресс на 'lead' вместо 'melody')", () => {
  // Синтез нельзя выполнить в Node без Web Audio, поэтому проверяем исходник:
  // каждый литерал дорожки в `_newVoice(ctx, graph, "…")` должен входить в ENGINE_TRACKS.
  const source = readFileSync(new URL("../assets/js/daw/audio.js", import.meta.url), "utf8")
  const ids = [...source.matchAll(/_newVoice\(ctx,\s*graph,\s*"([a-z]+)"/g)].map((match) => match[1])
  const expectedOrder = ["drums", "bass", "chords", "arp", "melody", "texture"]
  assert.ok(ids.length >= 17, `найдено вызовов _newVoice: ${ids.length}`)
  for (const id of ids) assert.ok(ENGINE_TRACKS.includes(id), `неизвестная шина дорожки: ${id}`)
  for (const track of expectedOrder) assert.ok(ids.includes(track), `нет голосов для дорожки ${track}`)
  // lead/melody: голос мелодии обязан идти в шину melody (а не в несуществующую lead).
  assert.ok(source.includes('_newVoice(ctx, graph, "melody"'), "мелодия должна использовать шину melody")
  assert.ok(!/_newVoice\(ctx,\s*graph,\s*"lead"/.test(source), "шины lead не существует")
})

test("normalizeMix: заполняет пропуски, зажимает значения и чистит списки", () => {
  const empty = normalizeMix()
  assert.deepEqual(empty.volumes, { ...DEFAULT_VOLUMES })
  assert.deepEqual(empty.muted, [])
  assert.deepEqual(empty.solo, [])
  assert.equal(empty.master, 0.85)

  const full = normalizeMix({
    volumes: { drums: 2, bass: -1, chords: 0.5, arp: "0.3", melody: null, texture: 1, ghost: 0.9 },
    muted: ["drums", "drums", "ghost", 42],
    solo: ["melody", "nope"],
    master: 7,
  })
  assert.equal(full.volumes.drums, 1)
  assert.equal(full.volumes.bass, 0)
  assert.equal(full.volumes.chords, 0.5)
  assert.equal(full.volumes.arp, 0.3)
  assert.equal(full.volumes.melody, DEFAULT_VOLUMES.melody, "null → значение по умолчанию")
  assert.equal(full.volumes.texture, 1)
  assert.deepEqual(Object.keys(full.volumes).sort(), [...ENGINE_TRACKS].sort())
  assert.deepEqual(full.muted, ["drums"])
  assert.deepEqual(full.solo, ["melody"])
  assert.equal(full.master, 1)

  assert.equal(normalizeMix({ master: -3 }).master, 0)
  assert.deepEqual(normalizeMix({ muted: "drums", solo: null }).muted, [])
  // вход не мутируется
  const source = { volumes: { drums: 5 }, muted: ["bass"], master: 3 }
  const snapshot = JSON.stringify(source)
  normalizeMix(source)
  assert.equal(JSON.stringify(source), snapshot)
})

test("computeTrackGains: громкости, mute и solo (mute сильнее solo)", () => {
  const base = computeTrackGains({ volumes: { drums: 0.8, bass: 0.7, chords: 0.6, arp: 0.5, melody: 0.4, texture: 0.3 }, muted: [], solo: [], master: 1 })
  assert.deepEqual(base, { drums: 0.8, bass: 0.7, chords: 0.6, arp: 0.5, melody: 0.4, texture: 0.3 })

  const muted = computeTrackGains({ volumes: { drums: 0.8, bass: 0.7, chords: 0.6, arp: 0.5, melody: 0.4, texture: 0.3 }, muted: ["drums", "texture"], solo: [], master: 1 })
  assert.equal(muted.drums, 0)
  assert.equal(muted.texture, 0)
  assert.equal(muted.bass, 0.7)

  const solo = computeTrackGains({ volumes: { drums: 0.8, bass: 0.7, chords: 0.6, arp: 0.5, melody: 0.4, texture: 0.3 }, muted: ["bass"], solo: ["bass", "melody"], master: 1 })
  assert.equal(solo.drums, 0)
  assert.equal(solo.bass, 0, "mute сильнее solo")
  assert.equal(solo.melody, 0.4)
  assert.equal(solo.arp, 0)
  assert.equal(solo.texture, 0)

  // Без аргументов — дефолтный микс, все дорожки слышны.
  const defaults = computeTrackGains()
  assert.deepEqual(defaults, { ...DEFAULT_VOLUMES })
  // Нулевая громкость = тишина.
  assert.equal(computeTrackGains({ volumes: { drums: 0 }, muted: [], solo: [], master: 1 }).drums, 0)
})

test("normalizeScore: сортирует события, чистит мусор и не мутирует вход", () => {
  const score = {
    style: "forest",
    bpm: 86,
    totalBeats: 8,
    extra: "ignored",
    events: [
      { kind: "note", track: "melody", beat: 4, dur: 0.5, midi: 72, vel: 0.8, sectionId: "s1" },
      { kind: "drum", track: "drums", beat: 1.5, drum: "hat", vel: 0.5 },
      { kind: "note", track: "chords", beat: 0, dur: 4, midi: 50, vel: 0.6 },
      { kind: "note", track: "chords", beat: 0, dur: 4, midi: 53, vel: 0.6 },
      { kind: "fx", track: "texture", beat: 0, dur: 8, fx: "air", vel: 0.25 },
      { kind: "fx", track: "texture", beat: 6, dur: 2, fx: "riser", vel: 0.4 },
      { kind: "note", track: "chords", beat: 0, dur: 1 / 3, midi: 57, vel: 0.7 },
      // мусор, который должен отфильтроваться:
      { kind: "drum", track: "drums", beat: 2, drum: "cowbell", vel: 0.9 },
      { kind: "drum", track: "bass", beat: 2, drum: "kick", vel: 0.9 },
      { kind: "note", track: "texture", beat: 1, dur: 1, midi: 60, vel: 0.5 },
      { kind: "fx", track: "texture", beat: 1, dur: 0, fx: "air", vel: 0.3 },
      { kind: "note", track: "arp", beat: 9, dur: 0.25, midi: 70, vel: 0.5 },
      { kind: "note", track: "arp", beat: -1, dur: 0.25, midi: 70, vel: 0.5 },
      { kind: "note", track: "arp", beat: 3, dur: 0, midi: 70, vel: 0.5 },
      { kind: "note", track: "arp", beat: 3, dur: 0.25, midi: "oops", vel: 0.5 },
      { kind: "noise", track: "arp", beat: 1, dur: 0.25, midi: 70, vel: 0.5 },
      { kind: "note", track: "ghost", beat: 1, dur: 0.25, midi: 70, vel: 0.5 },
      null,
      42,
      "строка",
    ],
  }
  const snapshot = JSON.stringify(score)
  const normalized = normalizeScore(score)
  assert.equal(JSON.stringify(score), snapshot, "вход не изменён")
  assert.equal(normalized.style, "forest")
  assert.equal(normalized.bpm, 86)
  assert.equal(normalized.totalBeats, 8)

  const beats = normalized.events.map((event) => event.beat)
  assert.deepEqual(beats, [...beats].sort((a, b) => a - b), "события отсортированы по beat")
  assert.equal(normalized.events.length, 7)
  assert.deepEqual(normalized.events.map((event) => event.track), ["chords", "chords", "texture", "chords", "drums", "melody", "texture"])
  assert.equal(normalized.events.filter((event) => event.track === "chords").length, 3, "все три ноты аккорда сохранены")
  assert.ok(normalized.events.every((event) => !("sectionId" in event) && !("extra" in event)))
})

test("normalizeScore: значения зажимаются, поддерживаются midi-массивы и запасные поля", () => {
  const score = {
    style: "unknown",
    bpm: 9999,
    totalBeats: 4,
    events: [
      { kind: "note", track: "chords", beat: 0, dur: 4, midi: [48, 52, 55], vel: 5 },
      { kind: "note", track: "chords", beat: 0, dur: 4, midi: 60, vel: -3 },
      { kind: "note", track: "arp", beat: 1, dur: 0.25, midi: 2000, vel: 0.5 },
      { kind: "note", track: "melody", beat: 2, dur: 0.5, midi: [61, 64], vel: 0.6 },
      { kind: "fx", track: "texture", beat: 0, dur: 4, fx: "chime", midi: 999, vel: 0.3 },
      { kind: "note", track: "bass", beat: 0.5, dur: 1, midis: [36, 43], vel: 0.7 },
    ],
  }
  const normalized = normalizeScore(score)
  assert.equal(normalized.style, "night", "неизвестный стиль → night")
  assert.equal(normalized.bpm, 320, "BPM зажимается")
  const chord = normalized.events.find((event) => event.track === "chords" && Array.isArray(event.midi))
  assert.deepEqual(chord.midi, [48, 52, 55])
  assert.equal(chord.vel, 1)
  const single = normalized.events.find((event) => event.track === "chords" && typeof event.midi === "number")
  assert.equal(single.vel, 0.05)
  assert.equal(normalized.events.find((event) => event.track === "arp").midi, 127)
  assert.equal(normalized.events.find((event) => event.track === "melody").midi, 61, "для моно-дорожки берётся первая нота")
  assert.equal(normalized.events.find((event) => event.fx === "chime").midi, 127)
  assert.equal(normalized.events.find((event) => event.track === "bass").midi, 36)
})

test("normalizeScore: отсутствие totalBeats оценивается по событиям; ошибки — по-русски", () => {
  const normalized = normalizeScore({
    style: "battle",
    bpm: 132,
    events: [
      { kind: "note", track: "bass", beat: 5, dur: 1, midi: 40, vel: 0.7 },
      { kind: "drum", track: "drums", beat: 0, drum: "kick", vel: 0.9 },
      { kind: "fx", track: "texture", beat: 0, dur: 8, fx: "drone", vel: 0.3 },
    ],
  })
  assert.equal(normalized.totalBeats, 8, "max(beat+dur)=8, кратно 4")
  assert.equal(normalized.style, "battle")
  assert.equal(normalized.bpm, 132)

  assert.throws(() => normalizeScore(null), /Партитура не передана/i)
  assert.throws(() => normalizeScore("score"), /Партитура не передана/i)
  assert.throws(() => normalizeScore({}), /events/i)
  assert.throws(() => normalizeScore({ events: "nope" }), /events/i)
  assert.equal(normalizeScore({ events: [] }).totalBeats, 4)
  assert.equal(normalizeScore({ events: [], bpm: NaN }).bpm, 100)
  assert.equal(normalizeScore({ events: [], bpm: 10 }).bpm, 30)
})

test("finalizeChannels: нормализация к пику 0.9 без fade и неизменность входа", () => {
  const left = new Float32Array([0, 0.2, -0.2, 0.1])
  const right = new Float32Array([0, -0.2, 0.2, 0.05])
  const snapshotLeft = Float32Array.from(left)
  const result = finalizeChannels([left, right], 44100, { peak: 0.9, fadeSec: 0 })
  assert.ok(Math.abs(result.peakBeforeNormalize - 0.2) < 1e-6)
  assert.ok(Math.abs(result.gain - 4.5) < 1e-6)
  assert.ok(Math.abs(result.peak - 0.9) < 1e-6)
  assert.ok(Math.abs(result.channels[0][1] - 0.9) < 1e-6)
  assert.ok(Math.abs(result.channels[0][2] + 0.9) < 1e-6)
  assert.ok(Math.abs(result.channels[1][1] + 0.9) < 1e-6)
  assert.equal(result.channels[0][0], 0)
  assert.deepEqual(Array.from(left), Array.from(snapshotLeft), "входной канал не мутирован")
  assert.ok(result.rms > 0 && result.rms < result.peak)
  assert.equal(result.fadeFrames, 0)
  assert.equal(result.frames, 4)
  assert.equal(result.channels.length, 2)
})

test("finalizeChannels: fade-out косинусом до нуля на последнем сэмпле", () => {
  const frames = 1000
  const left = new Float32Array(frames).fill(0.5)
  const right = new Float32Array(frames).fill(-0.25)
  const result = finalizeChannels([left, right], 1000, { peak: 0.9, fadeSec: 0.1 })
  // До начала fade (первые 900 сэмплов) — ровный нормализованный уровень.
  assert.ok(Math.abs(result.channels[0][0] - 0.9) < 1e-6)
  assert.ok(Math.abs(result.channels[0][899] - 0.9) < 1e-6)
  // Последний сэмпл — ровно ноль; в середине fade — между нулём и 0.9, монотонно вниз.
  assert.equal(result.channels[0][frames - 1], 0)
  assert.equal(result.channels[1][frames - 1], 0)
  let previous = Infinity
  for (let i = 900; i < frames; i += 25) {
    const value = result.channels[0][i]
    assert.ok(value >= 0 && value <= 0.9 + 1e-9)
    assert.ok(value <= previous + 1e-9, "fade монотонно убывает")
    previous = value
  }
  assert.equal(result.fadeFrames, 100)
  assert.ok(result.peak <= 0.9 + 1e-9)
  assert.ok(result.rms > 0)
})

test("finalizeChannels: тишина, кастомный пик и валидация", () => {
  const silent = finalizeChannels([new Float32Array(16), new Float32Array(16)], 44100, { fadeSec: 0 })
  assert.equal(silent.peak, 0)
  assert.equal(silent.rms, 0)
  assert.equal(silent.gain, 1)
  assert.equal(silent.peakBeforeNormalize, 0)

  const custom = finalizeChannels([new Float32Array([0.05, -0.05, 0.01])], 44100, { peak: 0.5, fadeSec: 0 })
  assert.ok(Math.abs(custom.peak - 0.5) < 1e-9)
  assert.ok(Math.abs(custom.channels[0][0] - 0.5) < 1e-9)

  const clamped = finalizeChannels([new Float32Array([2, -2])], 44100, { peak: 5, fadeSec: 0 })
  assert.ok(Math.abs(clamped.peak - 1) < 1e-9, "целевой пик зажимается в 0.05..1")
  assert.equal(clamped.channels[0][0], 1)
  assert.equal(clamped.channels[0][1], -1)

  const nasty = finalizeChannels([new Float32Array([NaN, Infinity, -Infinity, 0.1])], 44100, { fadeSec: 0 })
  assert.ok(Number.isFinite(nasty.peak))
  assert.equal(nasty.channels[0][0], 0, "NaN → 0")
  assert.equal(nasty.channels[0][1], 0, "Infinity → 0")
  assert.equal(nasty.channels[0][2], 0, "-Infinity → 0")
  assert.ok(Math.abs(nasty.channels[0][3] - 0.9) < 1e-6)
  assert.ok(Math.abs(nasty.peak - 0.9) < 1e-6)
  assert.throws(() => finalizeChannels([], 44100), /каналов/i)
  assert.throws(() => finalizeChannels([new Float32Array(2), new Float32Array(3)], 44100), /одинаковой длины/i)
  assert.throws(() => finalizeChannels([new Float32Array(0)], 44100), /непуст/i)
  assert.throws(() => finalizeChannels([new Float32Array(2)], 0), /частот/i)
})

test("peakOf/rmsOf: крайние случаи", () => {
  assert.equal(peakOf(new Float32Array([0, -0.5, 0.25])), 0.5)
  assert.equal(peakOf(new Float32Array(0)), 0)
  assert.equal(rmsOf(new Float32Array(0)), 0)
  assert.equal(rmsOf(new Float32Array([0.5, -0.5, 0.5, -0.5])), 0.5)
  assert.ok(Math.abs(rmsOf(new Float32Array([0.3, 0.4])) - Math.sqrt((0.09 + 0.16) / 2)) < 1e-7)
  assert.equal(clamp(5, 0, 1), 1)
  assert.equal(clamp(NaN, 0, 1), 0)
})

// ─────────────────────── API движка без Web Audio ───────────────────────

test("DawEngine: полный набор методов и геттеров по контракту", () => {
  const engine = new DawEngine()
  for (const method of ["play", "pause", "stop", "sync", "setMix", "setLoop", "getPosition", "exportWav", "dispose"]) {
    assert.equal(typeof engine[method], "function", `метод ${method}`)
  }
  assert.equal(engine.supported, false, "в Node нет window/AudioContext")
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false)
  assert.equal(engine.isLooping, false)
  assert.equal(engine.getPosition(), 0)
  // setMix/setLoop/stop/dispose не должны бросать вне браузера.
  engine.setMix({ volumes: { drums: 0.5 }, muted: ["bass"], solo: [], master: 0.5 })
  engine.setLoop(true)
  assert.equal(engine.isLooping, true)
  engine.setLoop(false)
  assert.equal(engine.isLooping, false)
  assert.equal(engine.getPosition(), 0)
  engine.pause()
  engine.stop()
  engine.dispose()
  engine.dispose()
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false)
})

test("DawEngine без Web Audio: play/exportWav отклоняют Promise с понятной ошибкой", async () => {
  const engine = new DawEngine()
  const score = {
    style: "night",
    bpm: 100,
    totalBeats: 4,
    events: [{ kind: "drum", track: "drums", beat: 0, drum: "kick", vel: 0.9 }],
  }
  const mix = { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 }
  await assert.rejects(() => engine.play(score, mix), (error) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /Web Audio/i)
    assert.match(error.message, /[А-Яа-яЁё]/)
    return true
  })
  await assert.rejects(() => engine.exportWav(score, mix), (error) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /OfflineAudioContext|Web Audio/i)
    assert.match(error.message, /[А-Яа-яЁё]/)
    return true
  })
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.getPosition(), 0)

  // Без партитуры play тоже отклоняется понятной ошибкой, а не падает синхронно.
  const fresh = new DawEngine()
  await assert.rejects(() => fresh.play(), /партитур/i)
  // Битый score отклоняется, состояние не ломается.
  await assert.rejects(() => engine.exportWav({ style: "night", events: "oops" }, mix), /events/i)
})

test("DawEngine: sync/stop/setLoop безопасны вне браузера и не запускают таймеры", async () => {
  const engine = new DawEngine()
  const score = { style: "forest", bpm: 86, totalBeats: 8, events: [] }
  await engine.sync(score, { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.8 })
  await engine.sync({ style: "battle", bpm: 132, totalBeats: 16, events: [] })
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false)
  assert.equal(engine.getPosition(), 0)
  engine.stop()
  engine.dispose()
  assert.equal(engine.getPosition(), 0)
})

// ─────────────────────── v2: seek() (без Web Audio) ───────────────────────

function scoreOf(totalBeats, bpm = 100) {
  return {
    style: "night",
    bpm,
    totalBeats,
    events: [
      { kind: "drum", track: "drums", beat: 0, drum: "kick", vel: 0.9 },
      { kind: "note", track: "bass", beat: 0, dur: 1, midi: 45, vel: 0.8 },
    ],
  }
}

test("seek: метод есть в API; без партитуры и на нечисловых аргументах — безопасный no-op", () => {
  const engine = new DawEngine()
  assert.equal(typeof engine.seek, "function")
  engine.seek(2) // партитуры ещё нет — no-op
  assert.equal(engine.getPosition(), 0)
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false)

  engine.setLoop(true)
  engine.seek(0) // нет score — даже с loop ничего не происходит
  assert.equal(engine.getPosition(), 0)
  engine.setLoop(false)

  engine.dispose()
  engine.seek(3) // после dispose (score не задан) — no-op, не бросает
  assert.equal(engine.getPosition(), 0)
})

test("seek в stopped: запоминает позицию, клампит 0..totalBeats, остаётся stopped (не paused)", async () => {
  const engine = new DawEngine()
  await engine.sync(scoreOf(8), { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })

  engine.seek(3.5)
  assert.equal(engine.getPosition(), 3.5)
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false, "stopped после seek — не paused")

  engine.seek(999)
  assert.equal(engine.getPosition(), 8, "верхний кламп к totalBeats")
  engine.seek(-5)
  assert.equal(engine.getPosition(), 0, "нижний кламп к 0")

  engine.seek(2.25)
  assert.equal(engine.getPosition(), 2.25)

  // нечисловые значения не меняют позицию
  for (const bad of [NaN, Infinity, -Infinity, "abc", "", null, undefined, {}, [], true]) {
    engine.seek(bad)
    assert.equal(engine.getPosition(), 2.25, `аргумент ${String(bad)} должен игнорироваться`)
  }

  // numeric string — допустим (удобно для data-атрибутов/полей ввода)
  engine.seek("4.5")
  assert.equal(engine.getPosition(), 4.5)
  engine.dispose()
})

test("seek в stopped переживает sync: позиция сохраняется/зажимается; stop() и finish сбрасывают в 0", async () => {
  const engine = new DawEngine()
  await engine.sync(scoreOf(16), { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })
  engine.seek(6)
  assert.equal(engine.getPosition(), 6)

  // sync на более длинную партитуру — позиция сохраняется
  await engine.sync(scoreOf(20), { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })
  assert.equal(engine.getPosition(), 6)

  // sync на более короткую: позиция в пределах новой длины — сохраняется
  await engine.sync(scoreOf(10), { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })
  assert.equal(engine.getPosition(), 6)

  // позиция за новой длиной → сброс в 0
  await engine.sync(scoreOf(4), { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })
  assert.equal(engine.getPosition(), 0, "после sync с более короткой партитурой позиция вне длины → 0")

  // позиция ровно на конце → 0
  engine.seek(4)
  assert.equal(engine.getPosition(), 4)
  await engine.sync(scoreOf(4), { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })
  assert.equal(engine.getPosition(), 0, "позиция == total после sync → 0")

  // снова seek и stop() → 0
  engine.seek(2.5)
  assert.equal(engine.getPosition(), 2.5)
  engine.stop()
  assert.equal(engine.getPosition(), 0, "stop() сбрасывает позицию, даже если она была выставлена seek()")
  assert.equal(engine.isPaused, false)
  assert.equal(engine.isPlaying, false)
  engine.dispose()
})

test("seek: после sync в stopped play() пытается стартовать (в Node отклоняется из-за Web Audio, а не из-за партитуры)", async () => {
  const engine = new DawEngine()
  const score = scoreOf(8)
  await engine.sync(score, { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })
  engine.seek(3)
  assert.equal(engine.getPosition(), 3)
  // В Node нет AudioContext: play отклоняется сообщением про Web Audio.
  // Важно, что это не ошибка «нет партитуры» и состояние не портится.
  await assert.rejects(() => engine.play(score), /Web Audio/i)
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false)
  assert.equal(engine.getPosition(), 3, "неудачный play не должен сбрасывать позицию seek")
  engine.dispose()
})

test("seek: v1-поведение не сломано — новый движок без seek стоит на 0, dispose обнуляет", async () => {
  const engine = new DawEngine()
  await engine.sync(scoreOf(8))
  assert.equal(engine.getPosition(), 0)
  engine.seek(2)
  engine.stop()
  assert.equal(engine.getPosition(), 0)
  engine.seek(3)
  engine.dispose()
  assert.equal(engine.getPosition(), 0, "dispose сбрасывает позицию")
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false)
})

// ─────────────────────── v2.4–v2.6: 15 тембров ───────────────────────

const LEGACY3 = ["night", "forest", "battle"]
const V24_STYLES = ["cosmos", "noir", "cavern", "festival", "tundra"]
const V26_STYLES = ["ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra"]
const NEW_STYLES = [...V24_STYLES, ...V26_STYLES] // 12 не-legacy тембров с профилями STYLE_TIMBRE
const STYLE_BPM_V24 = {
  night: 100, forest: 86, battle: 132, cosmos: 82, noir: 104, cavern: 88, festival: 124, tundra: 92,
  ice: 86, arcade: 138, western: 108, bazaar: 112, lullaby: 76, cyber: 130, orchestra: 116,
}

test("v2.4–v2.6: STYLE_IDS — ровно 15 тембров; новые ID валидны и сохраняются normalizeScore", () => {
  assert.deepEqual([...STYLE_IDS], ["night", "forest", "battle", ...NEW_STYLES])
  assert.deepEqual([...STYLE_IDS].slice(8), V26_STYLES, "порядок новых 7 — как в ТЗ")
  assert.equal(new Set(STYLE_IDS).size, 15, "ID уникальны")
  for (const style of STYLE_IDS) {
    const normalized = normalizeScore({
      style,
      bpm: STYLE_BPM_V24[style],
      totalBeats: 8,
      events: [
        { kind: "note", track: "chords", beat: 0, dur: 3, midi: 57, vel: 0.6 },
        { kind: "drum", track: "drums", beat: 0, drum: "kick", vel: 0.8 },
        { kind: "fx", track: "texture", beat: 0, dur: 8, fx: "air", vel: 0.3 },
      ],
    })
    assert.equal(normalized.style, style, `стиль ${style} должен сохраняться, а не падать в night`)
    assert.equal(normalized.events.length, 3)
    assert.equal(normalized.bpm, STYLE_BPM_V24[style])
    assert.equal(normalized.customTimbre, null, "без customTimbre → null")
  }
  // неизвестный стиль по-прежнему → night
  assert.equal(normalizeScore({ style: "polka", events: [] }).style, "night")
})

test("v2.4–v2.6: STYLE_TIMBRE — профили ударных/атмосферы для всех 12 не-legacy тембров полны и различны", () => {
  assert.deepEqual(Object.keys(STYLE_TIMBRE).sort(), [...NEW_STYLES].sort())
  const required = ["kick", "snare", "clap", "rim", "hatClosed", "hatOpen", "tom", "tomBases", "shaker", "crash", "chime", "air", "drone", "riser", "impact"]
  const fingerprints = new Set()
  for (const style of NEW_STYLES) {
    const profile = STYLE_TIMBRE[style]
    for (const key of required) assert.ok(profile[key], `${style}: нет профиля ${key}`)
    assert.ok(Array.isArray(profile.tomBases) && profile.tomBases.length === 3, `${style}: tomBases`)
    assert.ok(Array.isArray(profile.chime) && profile.chime.length >= 3, `${style}: chime-партиалы`)
    // Числовые параметры конечны и положительны там, где это частоты/громкости
    for (const [name, val] of Object.entries(profile)) {
      if (typeof val === "number") assert.ok(Number.isFinite(val), `${style}.${name} — не число`)
    }
    fingerprints.add(JSON.stringify(profile))
  }
  assert.equal(fingerprints.size, NEW_STYLES.length, "все 12 профилей ударных/атмосферы разные (не копии)")
  // характерные отличия: у cosmos — глубокий саб-кик, у cavern — самые низкие томы,
  // у festival — яркий открытый хэт/клэп, у tundra — высокий лёгкий шейкер, у noir — рим-«щётка».
  assert.ok(STYLE_TIMBRE.cosmos.kick.f1 < STYLE_TIMBRE.festival.kick.f1, "cosmos: более глубокий кик, чем festival")
  assert.ok(Math.min(...STYLE_TIMBRE.cavern.tomBases) < Math.min(...STYLE_TIMBRE.noir.tomBases), "cavern: самые низкие томы")
  assert.ok(STYLE_TIMBRE.festival.clap.peak > STYLE_TIMBRE.tundra.clap.peak, "festival: громкий клэп")
  assert.ok(STYLE_TIMBRE.tundra.shaker.freq > STYLE_TIMBRE.noir.shaker.freq, "tundra: самый высокий шейкер")
  assert.ok(STYLE_TIMBRE.noir.rim.peak > STYLE_TIMBRE.cosmos.rim.peak, "noir: заметный рим")
  // v2.6: новые 7 — собственные профили, а не копии прежних
  assert.ok(Math.max(...STYLE_TIMBRE.arcade.tomBases) > Math.max(...STYLE_TIMBRE.orchestra.tomBases), "arcade: высокие «электро»-томы")
  assert.ok(Math.min(...STYLE_TIMBRE.orchestra.tomBases) < Math.min(...STYLE_TIMBRE.bazaar.tomBases), "orchestra: низкие литавры-томы")
  assert.ok(STYLE_TIMBRE.cyber.kick.click > STYLE_TIMBRE.lullaby.kick.click * 5, "cyber: жёсткий клик бочки vs мягкая колыбельная")
  assert.ok(STYLE_TIMBRE.orchestra.crash.peak > STYLE_TIMBRE.lullaby.crash.peak, "orchestra: большие тарелки")
  assert.ok(STYLE_TIMBRE.ice.chime.length >= 5 && STYLE_TIMBRE.lullaby.chime.length >= 4, "ice/lullaby: хрустальные колокольчики")
  for (const style of V26_STYLES) assert.ok(STYLE_TIMBRE[style], `${style}: нет профиля`)
})

test("v2.4–v2.6: таблицы синтеза (STYLE_CONFIG/BASS/PAD/ARP/LEAD) содержат все 15 стилей; новые ветки используют STYLE_TIMBRE", () => {
  const source = readFileSync(new URL("../assets/js/daw/audio.js", import.meta.url), "utf8")
  const blockOf = (name) => {
    const start = source.indexOf(`const ${name} = {`)
    assert.ok(start >= 0, `нет таблицы ${name}`)
    const end = source.indexOf("\n}\n", start)
    return source.slice(start, end)
  }
  for (const table of ["STYLE_CONFIG", "BASS_CONFIG", "PAD_CONFIG", "ARP_CONFIG", "LEAD_CONFIG"]) {
    const block = blockOf(table)
    for (const style of STYLE_IDS) {
      assert.match(block, new RegExp(`\\n  ${style}: \\{`), `${table}: нет ветки для ${style}`)
    }
  }
  // новые стили не проваливаются в legacy-ветки: в методах барабанов/атмосферы
  // параметры берутся из STYLE_TIMBRE[style] (kick/snare/…/impact), а не только ternary.
  const usages = [...source.matchAll(/STYLE_TIMBRE\[style\]/g)].length
  assert.ok(usages >= 15, `STYLE_TIMBRE[style] используется в синтезе (${usages} раз)`)
  for (const key of ["kick", "snare", "clap", "rim", "shaker", "crash", "chime", "air", "drone", "riser", "impact"]) {
    assert.ok(source.includes(`custom.${key}`) || source.includes(`STYLE_TIMBRE[style].${key}`), `новый профиль ${key} не подключён в синтезе`)
  }
  assert.ok(source.includes("custom.hatClosed") && source.includes("custom.hatOpen"), "хэты используют новые профили")
  assert.ok(source.includes("custom.tomBases") && source.includes("custom.tom"), "томы используют новый профиль")
  // legacy-ветки night/forest/battle сохранены
  for (const legacy of ["forest", "battle"]) {
    assert.ok(source.includes(`style === "${legacy}"`), `legacy-ветка ${legacy} должна сохраниться`)
  }
  // танцевальные/тёмные/светлые характеры: конфиги новых стилей отличаются друг от друга
  const padBlock = blockOf("PAD_CONFIG")
  const newPadFingerprints = new Set(NEW_STYLES.map((style) => {
    const m = padBlock.match(new RegExp(`\\n  ${style}: \\{([\\s\\S]*?)\\n  \\},`))
    assert.ok(m, `PAD_CONFIG.${style}`)
    return m[1]
  }))
  assert.equal(newPadFingerprints.size, NEW_STYLES.length, "PAD_CONFIG новых стилей различаются")
  // v2.6: 7 новых характеров отражены в конфигах (примеры различий)
  const leadBlock = blockOf("LEAD_CONFIG")
  const leadOf = (style) => leadBlock.match(new RegExp(`\\n  ${style}: \\{([\\s\\S]*?)\\n  \\},`))?.[1] || ""
  assert.ok(leadOf("cyber").includes("drive: 1"), "cyber: грязный drive у лида")
  assert.ok(leadOf("arcade").includes("square"), "arcade: квадратные волны в лиде")
  assert.ok(leadOf("orchestra").includes("sawtooth"), "orchestra: «медные» saw-лиды")
  assert.ok(leadOf("western").includes("vibCents: 11"), "western: губная гармошка с широким вибрато")
  const bassBlock = blockOf("BASS_CONFIG")
  assert.ok(bassBlock.match(/\n  arcade: \{[\s\S]*?type: "square"/), "arcade: быстрый square-бас")
  assert.ok(bassBlock.match(/\n  cyber: \{[\s\S]*?drive: 1\.2/), "cyber: грязный saw-бас с drive")
  assert.ok(bassBlock.match(/\n  orchestra: \{[\s\S]*?type: "triangle"/), "orchestra: струнно-контрабасовый бас")
})

// ─────────────────────── v2.6: кастомный тембр (patch) ───────────────────────

test("v2.6: normalizePatch — 6 ползунков 0..1, дефолт 0.5, clamp/округление строк, мусор→0.5", () => {
  assert.deepEqual([...PATCH_KEYS], ["brightness", "space", "bass", "punch", "shimmer", "drive"])
  assert.deepEqual(DEFAULT_PATCH, { brightness: 0.5, space: 0.5, bass: 0.5, punch: 0.5, shimmer: 0.5, drive: 0.5 })
  assert.deepEqual(normalizePatch(undefined), { ...DEFAULT_PATCH })
  assert.deepEqual(normalizePatch(null), { ...DEFAULT_PATCH })
  assert.deepEqual(normalizePatch("oops"), { ...DEFAULT_PATCH })
  assert.deepEqual(normalizePatch({ brightness: 99, space: -3, bass: "0.25", punch: "oops", shimmer: null, drive: NaN }), {
    brightness: 1, space: 0, bass: 0.25, punch: 0.5, shimmer: 0.5, drive: 0.5,
  })
  assert.equal(isNeutralPatch(normalizePatch({})), true)
  assert.equal(isNeutralPatch(normalizePatch({ brightness: 0.5001 })), false)
  assert.equal(isNeutralPatch(null), true)
})

test("v2.6: normalizeCustomTimbre — валидный объект, id/name, baseStyle из 15, patch; невалидный → null", () => {
  const base = { id: "my-1", name: "  Мой нуар  ", baseStyle: "noir", patch: { brightness: 0.8, space: 0.3, bass: 0.6, punch: 0.4, shimmer: 0.7, drive: 0.2 } }
  const t = normalizeCustomTimbre(base)
  assert.equal(t.id, "my-1")
  assert.equal(t.name, "Мой нуар")
  assert.equal(t.baseStyle, "noir")
  assert.deepEqual(t.patch, base.patch)
  assert.notEqual(t, base, "клон")
  assert.notEqual(t.patch, base.patch, "patch — клон")
  // все 15 baseStyle допустимы
  for (const style of STYLE_IDS) assert.equal(normalizeCustomTimbre({ baseStyle: style }).baseStyle, style)
  // patch по умолчанию / кламп
  assert.deepEqual(normalizeCustomTimbre({ baseStyle: "ice" }).patch, { ...DEFAULT_PATCH })
  assert.equal(normalizeCustomTimbre({ baseStyle: "ice", patch: { bass: 5, drive: -5 } }).patch.bass, 1)
  assert.equal(normalizeCustomTimbre({ baseStyle: "ice", patch: { bass: 5, drive: -5 } }).patch.drive, 0)
  // невалидное
  for (const bad of [null, undefined, "x", 42, [], {}, { baseStyle: "polka" }, { baseStyle: "night " }, { baseStyle: 42 }]) {
    assert.equal(normalizeCustomTimbre(bad), null, `должно быть null: ${JSON.stringify(bad)}`)
  }
  // длинное имя обрезается до 40, id не из строки → ""
  assert.equal(normalizeCustomTimbre({ name: "x".repeat(100), baseStyle: "night" }).name.length, 40)
  assert.equal(normalizeCustomTimbre({ id: 7, baseStyle: "night" }).id, "")
})

test("v2.6: normalizeScore сохраняет customTimbre; effective style = baseStyle; невалидный/отсутствующий → null и прежнее поведение", () => {
  const events = [{ kind: "note", track: "chords", beat: 0, dur: 3, midi: [57, 60, 64], vel: 0.6 }]
  const timbre = { id: "t", name: "Тест", baseStyle: "arcade", patch: { brightness: 1, space: 0, bass: 0.25, punch: 0.9, shimmer: 0.8, drive: 0.6 } }
  const normalized = normalizeScore({ style: "night", bpm: 120, totalBeats: 8, events, customTimbre: timbre })
  assert.equal(normalized.style, "arcade", "звук/база — от baseStyle кастомного тембра")
  assert.equal(normalized.bpm, 120, "bpm не подменяется")
  assert.deepEqual(normalized.customTimbre.patch, timbre.patch)
  assert.equal(normalized.customTimbre.baseStyle, "arcade")
  assert.equal(normalized.events.length, 1)
  // вход не мутирован
  assert.equal(timbre.name, "Тест")
  // невалидный customTimbre → null, style как у score
  const badTimbre = normalizeScore({ style: "forest", events: [], customTimbre: { baseStyle: "nope", patch: {} } })
  assert.equal(badTimbre.customTimbre, null)
  assert.equal(badTimbre.style, "forest")
  // отсутствует → null
  assert.equal(normalizeScore({ style: "battle", events: [] }).customTimbre, null)
  // patch невалидный/частичный → дефолт/кламп, но customTimbre остаётся
  const partial = normalizeScore({ style: "night", events: [], customTimbre: { baseStyle: "ice", patch: { brightness: 2, space: -1 } } })
  assert.equal(partial.customTimbre.baseStyle, "ice")
  assert.deepEqual(partial.customTimbre.patch, { brightness: 1, space: 0, bass: 0.5, punch: 0.5, shimmer: 0.5, drive: 0.5 })
  assert.equal(partial.style, "ice")
})

test("v2.6: patch-множители — нейтрально 1 (звук = база), extremes меняют дороги/посылы, монотонно, без NaN", () => {
  const neutral = normalizePatch({})
  const zero = normalizePatch({ brightness: 0, space: 0, bass: 0, punch: 0, shimmer: 0, drive: 0 })
  const one = normalizePatch({ brightness: 1, space: 1, bass: 1, punch: 1, shimmer: 1, drive: 1 })
  for (const track of ENGINE_TRACKS) {
    assert.equal(patchTrackMultiplier(track, neutral), 1, `${track}: нейтрально 1`)
    assert.equal(patchTrackMultiplier(track, null), 1)
    const lo = patchTrackMultiplier(track, zero)
    const hi = patchTrackMultiplier(track, one)
    assert.ok(Number.isFinite(lo) && Number.isFinite(hi))
    if (track === "drums" || track === "bass" || track === "arp" || track === "melody" || track === "texture") {
      assert.ok(lo < 1 && hi > 1, `${track}: extremes меняют громкость (${lo}..${hi})`)
      assert.ok(lo >= 0.4 && hi <= 1.6, `${track}: без экстрима/клиппинга (${lo}..${hi})`)
    } else {
      assert.equal(lo, 1)
      assert.equal(hi, 1)
    }
  }
  // конкретные направления
  assert.ok(patchTrackMultiplier("drums", one) > patchTrackMultiplier("drums", neutral), "punch↑ → барабаны громче")
  assert.ok(patchTrackMultiplier("bass", one) > patchTrackMultiplier("bass", zero), "bass↑ → бас громче")
  assert.ok(patchTrackMultiplier("arp", one) > patchTrackMultiplier("arp", zero), "shimmer↑ → арп/лид/атмосфера громче")
  // посылы: space 0 → 15% сухости, 1 → 2.25×; shimmer усиливает delay arp/melody/texture
  for (const track of ENGINE_TRACKS) {
    assert.equal(patchSendMultiplier(track, "delay", neutral), 1)
    assert.equal(patchSendMultiplier(track, "reverb", neutral), 1)
    // space 0/1 — на всех дорогах; shimmer держим нейтральным, чтобы изолировать space
    assert.ok(Math.abs(patchSendMultiplier(track, "reverb", { ...zero, shimmer: 0.5 }) - 0.15) < 1e-9)
    assert.ok(Math.abs(patchSendMultiplier(track, "reverb", { ...one, shimmer: 0.5 }) - 2.25) < 1e-9)
  }
  // shimmer=0: arp/melody/texture посылы ослаблены (×0.5 delay, ×0.7 reverb), drums — нет
  assert.ok(Math.abs(patchSendMultiplier("arp", "delay", { ...neutral, shimmer: 0 }) - 0.5) < 1e-9)
  assert.ok(Math.abs(patchSendMultiplier("melody", "reverb", { ...neutral, shimmer: 0 }) - 0.7) < 1e-9)
  assert.ok(Math.abs(patchSendMultiplier("drums", "reverb", { ...neutral, shimmer: 0 }) - 1) < 1e-9)
  assert.equal(patchSendMultiplier("arp", "delay", { ...zero, shimmer: 0.5 }), 0.15)
  assert.equal(patchSendMultiplier("arp", "delay", { ...one, shimmer: 0.5 }), 2.25)
  assert.equal(patchSendMultiplier("drums", "delay", { ...neutral, shimmer: 1 }), 1, "shimmer не трогает барабаны")
  assert.ok(patchSendMultiplier("arp", "delay", { ...neutral, shimmer: 1 }) > 1)
  // applyPatchToTrackGains: нейтрально → те же значения (та же ссылка), extremes масштабируют, вход не мутирован
  const base = computeTrackGains({ volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 })
  const baseCopy = { ...base }
  assert.equal(applyPatchToTrackGains(base, neutral), base, "нейтральный patch → без изменений")
  const patched = applyPatchToTrackGains(base, one)
  for (const track of ENGINE_TRACKS) {
    assert.ok(Number.isFinite(patched[track]) && patched[track] >= 0)
    assert.ok(Math.abs(patched[track] - base[track] * patchTrackMultiplier(track, one)) < 1e-12)
  }
  assert.deepEqual(base, baseCopy, "вход не мутирован")
  // muted остаётся нулём даже при patch
  const mutedBase = computeTrackGains({ volumes: { ...DEFAULT_VOLUMES }, muted: ["drums"], solo: [], master: 0.85 })
  assert.equal(applyPatchToTrackGains(mutedBase, one).drums, 0)
})

test("v2.6: граф применяет patch (фильтры/shaper/посылы/компрессор) и _applyMixToGraph помнит patch; контракты seek/export на месте", () => {
  const source = readFileSync(new URL("../assets/js/daw/audio.js", import.meta.url), "utf8")
  assert.ok(source.includes("applyPatchToTrackGains(computeTrackGains(this._mix), graph.patch || null)"), "_applyMixToGraph учитывает patch")
  assert.ok(source.includes("graph.patch") || source.includes("patch: patchActive ? patch : null"), "граф хранит patch")
  for (const token of ["createWaveShaper", '"lowshelf"', '"highshelf"', '"lowpass"', "patchSendMultiplier", "normalizeCustomTimbre(score.customTimbre)", "Math.tanh"]) {
    assert.ok(source.includes(token), `в графе нет ${token}`)
  }
  // нейтральный/отсутствующий patch не добавляет узлов (условие patchActive)
  assert.ok(source.includes("const patchActive = Boolean(patch) && !isNeutralPatch(patch)"))
  // API не сломано
  const engine = new DawEngine()
  for (const method of ["play", "pause", "stop", "sync", "seek", "setMix", "setLoop", "getPosition", "exportWav", "exportMp3", "exportFlac", "dispose"]) {
    assert.equal(typeof engine[method], "function", `метод ${method}`)
  }
  const score = { style: "night", bpm: 100, totalBeats: 4, events: [{ kind: "drum", track: "drums", beat: 0, drum: "kick", vel: 0.9 }], customTimbre: { id: "t", name: "Т", baseStyle: "cyber", patch: { brightness: 1, drive: 1 } } }
  const mix = { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 }
  // в Node без Web Audio экспорт отклоняется русской ошибкой (а не падает в normalizeCustomTimbre)
  return Promise.all([
    assert.rejects(() => engine.exportWav(score, mix), /WAV|OfflineAudioContext|Web Audio/i),
    assert.rejects(() => engine.exportMp3(score, mix), /MP3|OfflineAudioContext|Web Audio/i),
    assert.rejects(() => engine.exportFlac(score, mix), /FLAC|OfflineAudioContext|Web Audio/i),
  ]).then(() => engine.dispose())
})
