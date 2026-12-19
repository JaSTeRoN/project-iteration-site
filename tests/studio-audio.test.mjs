import assert from "node:assert/strict"
import test from "node:test"

import {
  MP3_BITRATES,
  MP3_BLOCK_FRAMES,
  MP3_DEFAULT_BITRATE,
  MP3_SAMPLE_RATES,
  encodeMp3,
  normalizeMp3Bitrate,
} from "../assets/js/daw/mp3.js"
import { DawEngine, DEFAULT_VOLUMES } from "../assets/js/daw/audio.js"

// ─────────────────── MP3: разбор кадров MPEG-1 Layer III ───────────────────

const BITRATES_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
const SAMPLE_RATES_MPEG1 = [44100, 48000, 32000]

/**
 * Разбирает поток кадров MPEG-1 Layer III (CBR, без ID3-тегов — lamejs пишет
 * «сырой» поток). Возвращает массив заголовков кадров; бросает, если поток
 * не является цепочкой валидных MP3-кадров.
 */
function parseMp3Frames(bytes) {
  assert.ok(bytes instanceof Uint8Array, "ожидается Uint8Array")
  const frames = []
  let offset = 0
  while (offset + 4 <= bytes.length) {
    const b0 = bytes[offset]
    const b1 = bytes[offset + 1]
    const b2 = bytes[offset + 2]
    const b3 = bytes[offset + 3]
    assert.equal(b0, 0xff, `кадр ${frames.length}: нет sync-байта 0xFF по смещению ${offset}`)
    assert.equal(b1 & 0xe0, 0xe0, "нет 11-битного sync-слова")
    const version = (b1 >> 3) & 0x03 // 3 = MPEG-1
    const layer = (b1 >> 1) & 0x03 // 1 = Layer III
    const protection = b1 & 0x01 // 1 = без CRC
    const bitrateIndex = (b2 >> 4) & 0x0f
    const sampleRateIndex = (b2 >> 2) & 0x03
    const padding = (b2 >> 1) & 0x01
    const channelMode = (b3 >> 6) & 0x03
    assert.equal(version, 3, "ожидается MPEG-1")
    assert.equal(layer, 1, "ожидается Layer III")
    assert.equal(protection, 1, "ожидается поток без CRC")
    assert.ok(bitrateIndex >= 1 && bitrateIndex <= 14, `некорректный индекс битрейта ${bitrateIndex}`)
    assert.ok(sampleRateIndex < 3, `некорректный индекс частоты ${sampleRateIndex}`)
    const bitrate = BITRATES_MPEG1_L3[bitrateIndex]
    const sampleRate = SAMPLE_RATES_MPEG1[sampleRateIndex]
    const frameSize = Math.floor((144 * bitrate * 1000) / sampleRate) + padding
    assert.ok(frameSize > 100, "некорректный размер кадра")
    assert.ok(offset + frameSize <= bytes.length, `кадр ${frames.length} выходит за пределы потока`)
    frames.push({ offset, bitrate, sampleRate, padding, channelMode, frameSize, size: frameSize })
    offset += frameSize
  }
  assert.equal(offset, bytes.length, "поток должен состоять ровно из целых MP3-кадров")
  return frames
}

/** Стерео-синус: L — 440 Гц, R — 660 Гц (разные каналы, чтобы проверить стерео). */
function makeStereo(seconds, sampleRate = 44100, amp = 0.4) {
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

function makeMono(seconds, sampleRate = 44100) {
  const frames = Math.round(seconds * sampleRate)
  const mono = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) mono[i] = 0.35 * Math.sin((2 * Math.PI * 330 * i) / sampleRate)
  return mono
}

async function firstBytes(bytes, count = 8) {
  return Array.from(bytes.slice(0, count))
}

// ───────────────────────────── encodeMp3 (Node) ─────────────────────────────

test("mp3.js: константы и normalizeMp3Bitrate (128/192/256/320, кламп, дефолт 192)", () => {
  assert.deepEqual([...MP3_BITRATES], [128, 192, 256, 320])
  assert.equal(MP3_DEFAULT_BITRATE, 192)
  assert.equal(MP3_BLOCK_FRAMES, 1152)
  assert.ok(MP3_SAMPLE_RATES.includes(44100) && MP3_SAMPLE_RATES.includes(48000))

  assert.equal(normalizeMp3Bitrate(undefined), 192)
  assert.equal(normalizeMp3Bitrate(null), 192)
  assert.equal(normalizeMp3Bitrate(""), 192)
  assert.equal(normalizeMp3Bitrate("abc"), 192)
  assert.equal(normalizeMp3Bitrate(NaN), 192)
  assert.equal(normalizeMp3Bitrate(Infinity), 192, "нечисловое → дефолт 192")
  for (const rate of MP3_BITRATES) assert.equal(normalizeMp3Bitrate(rate), rate)
  assert.equal(normalizeMp3Bitrate("256"), 256, "числовая строка")
  assert.equal(normalizeMp3Bitrate(64), 128, "нижний кламп")
  assert.equal(normalizeMp3Bitrate(0), 128)
  assert.equal(normalizeMp3Bitrate(500), 320, "верхний кламп")
  assert.equal(normalizeMp3Bitrate(150), 128, "ближайший допустимый")
  assert.equal(normalizeMp3Bitrate(170), 192)
  assert.equal(normalizeMp3Bitrate(300), 320)
  assert.equal(normalizeMp3Bitrate(128.6), 128)
})

test("encodeMp3: 0.75 c стерео 44.1 кГц, 192 кбит/с → валидный MP3-поток, Blob audio/mpeg", async () => {
  const channels = makeStereo(0.75, 44100)
  const result = await encodeMp3(channels, 44100)
  assert.ok(result.bytes instanceof Uint8Array)
  assert.ok(result.bytes.length > 5000, `маловато байт: ${result.bytes.length}`)
  assert.equal(result.bitrate, 192, "битрейт по умолчанию")
  assert.equal(result.sampleRate, 44100)
  assert.equal(result.channels, 2)
  assert.equal(result.frames, 33075)

  // Blob: тип, размер, содержимое совпадает с bytes
  assert.ok(result.blob instanceof Blob)
  assert.equal(result.blob.type, "audio/mpeg")
  assert.equal(result.blob.size, result.bytes.length)
  const blobBytes = new Uint8Array(await result.blob.arrayBuffer())
  assert.deepEqual(await firstBytes(blobBytes, 16), await firstBytes(result.bytes, 16))
  assert.equal(blobBytes.length, result.bytes.length)

  // MPEG sync-слово в начале (0xFF 0xFB/0xF3/0xFA) или ID3
  assert.equal(result.bytes[0], 0xff)
  assert.equal(result.bytes[1] & 0xe0, 0xe0)
  const isId3 = result.bytes[0] === 0x49 && result.bytes[1] === 0x44 && result.bytes[2] === 0x33
  assert.ok(isId3 || result.bytes[0] === 0xff, "поток должен начинаться с MPEG sync или ID3")

  // Все кадры — MPEG-1 Layer III, 192 кбит/с, 44100 Гц, стерео
  const frames = parseMp3Frames(result.bytes)
  assert.ok(frames.length > 20, `кадров: ${frames.length}`)
  for (const frame of frames) {
    assert.equal(frame.bitrate, 192, "CBR 192 кбит/с")
    assert.equal(frame.sampleRate, 44100)
    assert.ok(frame.channelMode === 0 || frame.channelMode === 1, "стерео/joint stereo, не моно")
  }
  // Длительность по кадрам ≈ длительность входа (+ encoder delay/padding ≤ ~0.15 c)
  const encodedSec = (frames.length * 1152) / 44100
  assert.ok(encodedSec >= 0.75 - 0.01 && encodedSec <= 0.75 + 0.2, `длительность по кадрам: ${encodedSec.toFixed(3)} c`)

  // Размер соответствует CBR: bitrate/8 * duration (±30%)
  const expectedBytes = (192 * 1000 / 8) * encodedSec
  assert.ok(result.bytes.length >= expectedBytes * 0.8 && result.bytes.length <= expectedBytes * 1.25, `bytes=${result.bytes.length}, expected≈${Math.round(expectedBytes)}`)
})

test("encodeMp3: моно дублируется в стерео; 48000 Гц поддерживается", async () => {
  const mono = makeMono(0.5, 44100)
  const monoResult = await encodeMp3([mono], 44100, { bitrate: 192 })
  assert.equal(monoResult.frames, 22050)
  assert.equal(monoResult.channels, 2)
  const monoFrames = parseMp3Frames(monoResult.bytes)
  assert.ok(monoFrames.length > 10)
  for (const frame of monoFrames) {
    assert.equal(frame.bitrate, 192)
    assert.equal(frame.sampleRate, 44100)
    assert.ok(frame.channelMode === 0 || frame.channelMode === 1, "моно-вход → стерео-поток")
  }

  // 48 кГц (fallback-частота экспорта): MPEG-1 Layer III поддерживает 48000
  const hi = makeStereo(0.4, 48000)
  const hiResult = await encodeMp3(hi, 48000, { bitrate: 192 })
  const hiFrames = parseMp3Frames(hiResult.bytes)
  assert.ok(hiFrames.length > 10)
  for (const frame of hiFrames) {
    assert.equal(frame.sampleRate, 48000)
    assert.equal(frame.bitrate, 192)
  }
  assert.equal(hiResult.sampleRate, 48000)
  assert.equal(hiResult.frames, 19200)
})

test("encodeMp3: битрейты 128/192/256/320 учитываются в заголовках и размере; кламп/округление", async () => {
  const channels = makeStereo(0.5, 44100)
  const results = {}
  for (const bitrate of [128, 192, 256, 320]) {
    const res = await encodeMp3(channels, 44100, { bitrate })
    assert.equal(res.bitrate, bitrate)
    const frames = parseMp3Frames(res.bytes)
    assert.ok(frames.length > 10)
    for (const frame of frames) assert.equal(frame.bitrate, bitrate, `кадр должен быть ${bitrate} кбит/с`)
    results[bitrate] = res
    assert.ok(res.blob instanceof Blob && res.blob.type === "audio/mpeg")
  }
  assert.ok(results[320].bytes.length > results[128].bytes.length * 2, "320 кбит/с должен быть заметно больше 128")
  assert.ok(results[256].bytes.length > results[192].bytes.length && results[192].bytes.length > results[128].bytes.length)

  // Выход за диапазон зажимается, "256" как строка работает, мусор → 192
  assert.equal((await encodeMp3(channels, 44100, { bitrate: 500 })).bitrate, 320)
  assert.equal((await encodeMp3(channels, 44100, { bitrate: 10 })).bitrate, 128)
  assert.equal((await encodeMp3(channels, 44100, { bitrate: "256" })).bitrate, 256)
  assert.equal((await encodeMp3(channels, 44100, { bitrate: "oops" })).bitrate, 192)
  const clamped = await encodeMp3(channels, 44100, { bitrate: 500 })
  for (const frame of parseMp3Frames(clamped.bytes)) assert.equal(frame.bitrate, 320)
})

test("encodeMp3: NaN/Infinity/выход за [-1,1] не ломают кодирование (клиппинг/округление)", async () => {
  const frames = 12000
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  for (let i = 0; i < frames; i += 1) {
    if (i % 7 === 0) left[i] = NaN
    else if (i % 11 === 0) left[i] = Infinity
    else if (i % 13 === 0) left[i] = -Infinity
    else left[i] = i % 2 ? 2.5 : -2.5 // сильный клиппинг
    right[i] = i % 3 === 0 ? -1.5 : 0.5
  }
  const res = await encodeMp3([left, right], 44100, { bitrate: 128 })
  const parsed = parseMp3Frames(res.bytes)
  assert.ok(parsed.length > 10)
  for (const frame of parsed) assert.equal(frame.bitrate, 128)
  assert.equal(res.blob.type, "audio/mpeg")
  assert.ok(res.bytes.length > 1000)
})

test("encodeMp3: понятные русские ошибки на некорректный вход", async () => {
  const good = makeStereo(0.25)
  const expectReject = async (fn, regex) => {
    await assert.rejects(fn, (error) => {
      assert.ok(error instanceof Error, "должен быть Error")
      assert.match(error.message, /[А-Яа-яЁё]/, "сообщение на русском")
      assert.match(error.message, regex)
      return true
    })
  }
  await expectReject(() => encodeMp3(null, 44100), /массив каналов/i)
  await expectReject(() => encodeMp3("nope", 44100), /массив каналов/i)
  await expectReject(() => encodeMp3([], 44100), /1 или 2 канала/i)
  await expectReject(() => encodeMp3([good[0], good[1], good[0]], 44100), /1 или 2 канала/i)
  await expectReject(() => encodeMp3([good[0], new Float32Array(10)], 44100), /одинаковой длины/i)
  await expectReject(() => encodeMp3([new Float32Array(0)], 44100), /пуст/i)
  await expectReject(() => encodeMp3([null], 44100), /канал/i)
  await expectReject(() => encodeMp3([good[0]], 12345), /частот/i)
  await expectReject(() => encodeMp3([good[0]], 44100.5), /частот/i)
  await expectReject(() => encodeMp3([good[0]], 0), /частот/i)
  await expectReject(() => encodeMp3([good[0]], NaN), /частот/i)
  await expectReject(() => encodeMp3([good[0]], "abc"), /частот/i)
  // 8000..48000 из поддерживаемого списка — ок (проверим, что не падает на 32000)
  const res = await encodeMp3([makeMono(0.3, 32000)], 32000)
  assert.equal(res.sampleRate, 32000)
  for (const frame of parseMp3Frames(res.bytes)) assert.equal(frame.sampleRate, 32000)
})

// ───────────────────── DawEngine.exportMp3: контракт без Web Audio ─────────────────────

test("DawEngine: exportMp3 есть в API; без Web Audio отклоняется русской ошибкой (WAV-поведение сохранено)", async () => {
  const engine = new DawEngine()
  assert.equal(typeof engine.exportMp3, "function")
  const score = {
    style: "night",
    bpm: 100,
    totalBeats: 4,
    events: [{ kind: "drum", track: "drums", beat: 0, drum: "kick", vel: 0.9 }],
  }
  const mix = { volumes: { ...DEFAULT_VOLUMES }, muted: [], solo: [], master: 0.85 }

  await assert.rejects(() => engine.exportMp3(score, mix), (error) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /[А-Яа-яЁё]/)
    assert.match(error.message, /MP3|OfflineAudioContext|Web Audio/i)
    return true
  })
  // WAV-ошибки не изменились
  await assert.rejects(() => engine.exportWav(score, mix), /WAV|OfflineAudioContext|Web Audio/i)
  // битый score — понятная русская ошибка и для MP3
  await assert.rejects(() => engine.exportMp3({ style: "night", events: "oops" }, mix), /events/i)
  await assert.rejects(() => engine.exportMp3(null, mix), /Партитура не передана/i)
  engine.dispose()
})

test("DawEngine: v1-API и поведение сохранены после добавления seek/exportMp3", () => {
  const engine = new DawEngine()
  for (const method of ["play", "pause", "stop", "sync", "setMix", "setLoop", "getPosition", "exportWav", "exportMp3", "seek", "dispose"]) {
    assert.equal(typeof engine[method], "function", `метод ${method}`)
  }
  assert.equal(engine.isPlaying, false)
  assert.equal(engine.isPaused, false)
  assert.equal(engine.getPosition(), 0)
  engine.seek(2)
  engine.stop()
  assert.equal(engine.getPosition(), 0)
  engine.dispose()
})
