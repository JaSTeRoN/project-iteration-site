import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import {
  FLAC_DEFAULT_COMPRESSION,
  FLAC_MIME,
  encodeFlac,
  normalizeFlacCompression,
} from "../assets/js/daw/flac.js"
import { encodeWav, floatToInt16 } from "../assets/js/daw/wav.js"
import { DEFAULT_VOLUMES, DawEngine } from "../assets/js/daw/audio.js"

// ─────────────────────────── FLAC: разбор заголовка ───────────────────────────

/**
 * Разбирает обязательный блок STREAMINFO (RFC 9639 §8.2) из начала FLAC-потока.
 * Проверяет сигнатуру fLaC, цепочку metadata-блоков и границы.
 */
function parseFlacStreamInfo(bytes) {
  assert.ok(bytes instanceof Uint8Array, "ожидается Uint8Array")
  assert.ok(bytes.length >= 42, "FLAC слишком короткий")
  assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), "fLaC", "magic fLaC")
  let offset = 4
  let streamInfo = null
  let last = false
  let blocks = 0
  while (!last) {
    assert.ok(offset + 4 <= bytes.length, "обрыв metadata-заголовка")
    const head = bytes[offset]
    last = (head & 0x80) !== 0
    const type = head & 0x7f
    const size = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]
    const body = offset + 4
    assert.ok(body + size <= bytes.length, "metadata-блок выходит за пределы файла")
    if (type === 0) {
      assert.equal(size, 34, "STREAMINFO должен быть 34 байта")
      const b = (i) => bytes[body + i]
      const minBlock = (b(0) << 8) | b(1)
      const maxBlock = (b(2) << 8) | b(3)
      const minFrame = (b(4) << 16) | (b(5) << 8) | b(6)
      const maxFrame = (b(7) << 16) | (b(8) << 8) | b(9)
      const sampleRate = (b(10) << 12) | (b(11) << 4) | (b(12) >> 4)
      const channels = ((b(12) >> 1) & 0x07) + 1
      const bitsPerSample = (((b(12) & 0x01) << 4) | (b(13) >> 4)) + 1
      const totalSamples = (b(13) & 0x0f) * 2 ** 32 + ((b(14) << 24) | (b(15) << 16) | (b(16) << 8) | b(17))
      const md5 = Buffer.from(bytes.slice(body + 18, body + 34)).toString("hex")
      streamInfo = { minBlock, maxBlock, minFrame, maxFrame, sampleRate, channels, bitsPerSample, totalSamples, md5 }
    }
    blocks += 1
    offset = body + size
  }
  assert.ok(streamInfo, "нет блока STREAMINFO")
  return { streamInfo, blocks, audioOffset: offset }
}

/** Стерео-синус: L 440 Гц, R 660 Гц. */
function makeStereo(seconds, sampleRate = 44100, amp = 0.5) {
  const frames = Math.round(seconds * sampleRate)
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate
    left[i] = amp * Math.sin(2 * Math.PI * 440 * t)
    right[i] = amp * 0.8 * Math.sin(2 * Math.PI * 660 * t)
  }
  return [left, right]
}

/** Ожидаемые PCM16-сэмплы (как их квантует WAV-энкодер) в виде сырого s16le. */
function expectedPcm16le(channels) {
  const frames = channels[0].length
  const out = Buffer.alloc(frames * 4)
  for (let i = 0; i < frames; i += 1) {
    out.writeInt16LE(floatToInt16(channels[0][i]), i * 4)
    out.writeInt16LE(floatToInt16(channels[1] ? channels[1][i] : channels[0][i]), i * 4 + 2)
  }
  return out
}

const hasFfmpeg = (() => {
  try {
    return spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0
  } catch {
    return false
  }
})()

// ─────────────────────────── encodeFlac (Node) ───────────────────────────

test("flac.js: константы и normalizeFlacCompression (0..8, дефолт 5, кламп/округление)", () => {
  assert.equal(FLAC_MIME, "audio/flac")
  assert.equal(FLAC_DEFAULT_COMPRESSION, 5)
  assert.equal(normalizeFlacCompression(undefined), 5)
  assert.equal(normalizeFlacCompression(null), 5)
  assert.equal(normalizeFlacCompression(""), 5)
  assert.equal(normalizeFlacCompression("abc"), 5)
  assert.equal(normalizeFlacCompression(NaN), 5)
  assert.equal(normalizeFlacCompression(Infinity), 5)
  for (let level = 0; level <= 8; level += 1) assert.equal(normalizeFlacCompression(level), level)
  assert.equal(normalizeFlacCompression("7"), 7, "числовая строка")
  assert.equal(normalizeFlacCompression(5.4), 5)
  assert.equal(normalizeFlacCompression(5.6), 6)
  assert.equal(normalizeFlacCompression(-3), 0, "нижний кламп")
  assert.equal(normalizeFlacCompression(99), 8, "верхний кламп")
})

test("encodeFlac: 0.5 c стерео 44.1 кГц → fLaC, STREAMINFO (44100/2ch/16bit/22050 сэмплов), Blob audio/flac", async () => {
  const channels = makeStereo(0.5, 44100)
  const snapshotL = Float32Array.from(channels[0])
  const snapshotR = Float32Array.from(channels[1])
  const result = await encodeFlac(channels, 44100)

  assert.ok(result.bytes instanceof Uint8Array)
  assert.ok(result.blob instanceof Blob)
  assert.equal(result.blob.type, "audio/flac")
  assert.equal(result.blob.size, result.bytes.length)
  assert.equal(result.sampleRate, 44100)
  assert.equal(result.channels, 2)
  assert.equal(result.compression, 5, "сжатие по умолчанию — 5")
  assert.equal(result.frames, 22050)

  // magic «fLaC» (0x66 0x4C 0x61 0x43)
  assert.deepEqual(Array.from(result.bytes.slice(0, 4)), [0x66, 0x4c, 0x61, 0x43])

  // Blob содержит тот же поток
  const blobBytes = new Uint8Array(await result.blob.arrayBuffer())
  assert.equal(blobBytes.length, result.bytes.length)
  assert.deepEqual(Array.from(blobBytes.slice(0, 8)), Array.from(result.bytes.slice(0, 8)))

  const { streamInfo, blocks, audioOffset } = parseFlacStreamInfo(result.bytes)
  assert.equal(streamInfo.sampleRate, 44100)
  assert.equal(streamInfo.channels, 2)
  assert.equal(streamInfo.bitsPerSample, 16)
  assert.equal(streamInfo.totalSamples, 22050)
  assert.ok(streamInfo.minBlock > 0 && streamInfo.maxBlock >= streamInfo.minBlock, "blocksize задан")
  assert.ok(streamInfo.maxFrame > 0 || streamInfo.minFrame === 0, "frame size поле присутствует")
  assert.ok(blocks >= 1)
  assert.ok(result.bytes.length > audioOffset + 16, "после метаданных есть аудиокадры")

  // FLAC меньше сырого PCM WAV (сжатие без потерь)
  const wav = encodeWav(channels, 44100)
  assert.ok(result.bytes.length < wav.length, `FLAC ${result.bytes.length} Б должен быть меньше WAV ${wav.length} Б`)
  assert.ok(result.bytes.length < 22050 * 4, "FLAC меньше несжатого PCM (22050×2 канала×2 байта)")

  // вход не мутирован
  assert.deepEqual(Array.from(channels[0]), Array.from(snapshotL))
  assert.deepEqual(Array.from(channels[1]), Array.from(snapshotR))
})

test("encodeFlac: compression 0..8 — все уровни валидны; 8 сжимает не хуже 0; уровень применяется/клампится", async () => {
  const channels = makeStereo(0.4, 44100)
  const sizes = {}
  for (const level of [0, 5, 8]) {
    const res = await encodeFlac(channels, 44100, { compression: level })
    assert.equal(res.compression, level)
    assert.deepEqual(Array.from(res.bytes.slice(0, 4)), [0x66, 0x4c, 0x61, 0x43])
    const { streamInfo } = parseFlacStreamInfo(res.bytes)
    assert.equal(streamInfo.totalSamples, 17640)
    assert.equal(streamInfo.sampleRate, 44100)
    sizes[level] = res.bytes.length
  }
  assert.ok(sizes[8] <= sizes[0], `level 8 (${sizes[8]} Б) должен быть не больше level 0 (${sizes[0]} Б)`)
  assert.ok(sizes[5] <= sizes[0])

  assert.equal((await encodeFlac(channels, 44100, { compression: 99 })).compression, 8)
  assert.equal((await encodeFlac(channels, 44100, { compression: -5 })).compression, 0)
  assert.equal((await encodeFlac(channels, 44100, { compression: "7" })).compression, 7)
  assert.equal((await encodeFlac(channels, 44100, { compression: "oops" })).compression, 5)
})

test("encodeFlac: моно дублируется в стерео; 48000 Гц и 32000 Гц поддержаны", async () => {
  const mono = new Float32Array(11025)
  for (let i = 0; i < mono.length; i += 1) mono[i] = 0.4 * Math.sin((2 * Math.PI * 330 * i) / 44100)
  const monoRes = await encodeFlac([mono], 44100)
  const monoInfo = parseFlacStreamInfo(monoRes.bytes).streamInfo
  assert.equal(monoRes.channels, 2)
  assert.equal(monoInfo.channels, 2, "моно-вход → стерео-поток")
  assert.equal(monoInfo.totalSamples, 11025)
  assert.equal(monoInfo.sampleRate, 44100)

  for (const rate of [48000, 32000]) {
    const stereo = makeStereo(0.2, rate)
    const res = await encodeFlac(stereo, rate)
    const info = parseFlacStreamInfo(res.bytes).streamInfo
    assert.equal(info.sampleRate, rate)
    assert.equal(info.channels, 2)
    assert.equal(info.bitsPerSample, 16)
    assert.equal(info.totalSamples, Math.round(0.2 * rate))
    assert.equal(res.sampleRate, rate)
  }
})

test("encodeFlac: NaN/Infinity/выход за [-1,1] — клиппинг и округление без падения", async () => {
  const frames = 8000
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) {
    if (i % 7 === 0) left[i] = NaN
    else if (i % 11 === 0) left[i] = Infinity
    else if (i % 13 === 0) left[i] = -Infinity
    else left[i] = i % 2 ? 2.5 : -2.5
    right[i] = i % 3 === 0 ? -1.5 : 1.5
  }
  const res = await encodeFlac([left, right], 44100, { compression: 0 })
  const info = parseFlacStreamInfo(res.bytes).streamInfo
  assert.equal(info.totalSamples, frames)
  assert.equal(info.channels, 2)
  assert.equal(info.bitsPerSample, 16)
  assert.equal(res.blob.type, "audio/flac")
})

test("encodeFlac: понятные русские ошибки на некорректный вход", async () => {
  const good = makeStereo(0.2)
  const expectReject = async (fn, regex) => {
    await assert.rejects(fn, (error) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /[А-Яа-яЁё]/, "сообщение на русском")
      assert.match(error.message, regex)
      return true
    })
  }
  await expectReject(() => encodeFlac(null, 44100), /массив каналов/i)
  await expectReject(() => encodeFlac("nope", 44100), /массив каналов/i)
  await expectReject(() => encodeFlac([], 44100), /1 или 2 канала/i)
  await expectReject(() => encodeFlac([good[0], good[1], good[0]], 44100), /1 или 2 канала/i)
  await expectReject(() => encodeFlac([good[0], new Float32Array(10)], 44100), /одинаковой длины/i)
  await expectReject(() => encodeFlac([new Float32Array(0)], 44100), /пуст/i)
  await expectReject(() => encodeFlac([null], 44100), /канал/i)
  await expectReject(() => encodeFlac([good[0]], 0), /частот/i)
  await expectReject(() => encodeFlac([good[0]], 44100.5), /частот/i)
  await expectReject(() => encodeFlac([good[0]], NaN), /частот/i)
  await expectReject(() => encodeFlac([good[0]], "abc"), /частот/i)
  await expectReject(() => encodeFlac([good[0]], 100), /частот/i)
  await expectReject(() => encodeFlac([good[0]], 999999), /частот/i)
})

// ─────────── Lossless: ffmpeg-декодирование (если ffmpeg доступен) ───────────

test("encodeFlac → ffmpeg decode: PCM bit-exact совпадает с WAV-квантованием (lossless)", { skip: !hasFfmpeg && "ffmpeg не найден в PATH" }, async () => {
  const sr = 44100
  const seconds = 0.4
  const frames = Math.round(seconds * sr)
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  // Смесь синусов + шум + крайние значения, чтобы проверить и знак, и округление.
  let seed = 12345
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
  for (let i = 0; i < frames; i += 1) {
    left[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr) + 0.15 * rnd()
    right[i] = 0.4 * Math.sin((2 * Math.PI * 660 * i) / sr) + 0.15 * rnd()
  }
  // крайние точки (после normalize в реальном экспорте их нет, но кодер должен быть точен)
  left[0] = 1
  left[1] = -1
  right[0] = -1
  right[1] = 1

  const res = await encodeFlac([left, right], sr, { compression: 5 })
  const dir = mkdtempSync(path.join(tmpdir(), "daw-flac-"))
  try {
    const flacPath = path.join(dir, "test.flac")
    const rawPath = path.join(dir, "decoded.s16le")
    writeFileSync(flacPath, res.bytes)
    const run = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", flacPath, "-f", "s16le", "-acodec", "pcm_s16le", rawPath], { encoding: "utf8" })
    assert.equal(run.status, 0, `ffmpeg decode failed: ${run.stderr}`)
    assert.equal(String(run.stderr || "").trim(), "", "ffmpeg не должен ругаться")
    const decoded = readFileSync(rawPath)
    const expected = expectedPcm16le([left, right])
    assert.equal(decoded.length, expected.length, "длина декодированного PCM = frames×2 канала×2 байта")
    assert.equal(Buffer.compare(decoded, expected), 0, "декодированный FLAC должен побитно совпасть с PCM16 WAV-квантованием")

    // И для «обычного» синуса без экстремумов — тоже bit-exact.
    const clean = makeStereo(0.25, sr)
    const cleanRes = await encodeFlac(clean, sr, { compression: 8 })
    const flac2 = path.join(dir, "clean.flac")
    const raw2 = path.join(dir, "clean.s16le")
    writeFileSync(flac2, cleanRes.bytes)
    const run2 = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", flac2, "-f", "s16le", "-acodec", "pcm_s16le", raw2], { encoding: "utf8" })
    assert.equal(run2.status, 0, `ffmpeg decode failed: ${run2.stderr}`)
    assert.equal(Buffer.compare(readFileSync(raw2), expectedPcm16le(clean)), 0, "clean-сигнал: bit-exact")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ───────────────────── DawEngine.exportFlac: контракт без Web Audio ─────────────────────

test("DawEngine: exportFlac есть в API; без Web Audio отклоняется русской ошибкой; WAV/MP3/seek не сломаны", async () => {
  const engine = new DawEngine()
  assert.equal(typeof engine.exportFlac, "function")
  for (const method of ["exportWav", "exportMp3", "seek", "play", "pause", "stop", "sync", "setMix", "setLoop", "getPosition", "dispose"]) {
    assert.equal(typeof engine[method], "function", `метод ${method}`)
  }
  const score = {
    style: "night",
    bpm: 100,
    totalBeats: 4,
    events: [{ kind: "drum", track: "drums", beat: 0, drum: "kick", vel: 0.9 }],
  }
  const mix = { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 }

  await assert.rejects(() => engine.exportFlac(score, mix), (error) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /[А-Яа-яЁё]/)
    assert.match(error.message, /FLAC|OfflineAudioContext|Web Audio/i)
    return true
  })
  // битый score / пустая партитура — русские ошибки, как у WAV/MP3
  await assert.rejects(() => engine.exportFlac({ style: "night", events: "oops" }, mix), /events/i)
  await assert.rejects(() => engine.exportFlac(null, mix), /Партитура не передана/i)
  // прежние методы по-прежнему отклоняются осмысленно (не «нет метода»)
  await assert.rejects(() => engine.exportWav(score, mix), /WAV|OfflineAudioContext|Web Audio/i)
  await assert.rejects(() => engine.exportMp3(score, mix), /MP3|OfflineAudioContext|Web Audio/i)
  engine.dispose()
})
