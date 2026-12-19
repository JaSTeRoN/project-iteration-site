/**
 * Мини-DAW «Итерация» — кодировщик WAV (PCM16, RIFF/WAVE, little-endian).
 *
 * Модуль чистый: не обращается к DOM/Web Audio и работает в Node, поэтому
 * заголовок, округление и клиппинг проверяются обычными unit-тестами.
 *
 *   encodeWav(channels, sampleRate) -> Uint8Array
 *   channels: Float32Array[] (1 или 2 канала одинаковой длины), значения -1..1.
 *
 * Дополнительно экспортируются хелперы для тестов и браузерной проверки:
 *   floatToInt16, parseWavHeader, analyzeWav, interleavePcm16.
 */

export const WAV_HEADER_BYTES = 44
export const WAV_BITS_PER_SAMPLE = 16
export const WAV_FORMAT_PCM = 1

const UINT32_MAX = 0xffffffff

/** Зажимает число в отрезок [min, max]; нечисловое значение превращает в min. */
export function clamp(value, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return min
  return n < min ? min : n > max ? max : n
}

/**
 * Округляет float-сэмпл (-1..1) в знаковое 16-битное целое.
 *  - значения вне диапазона клиппируются: -1 -> -32768, +1 -> 32767;
 *  - отрицательная полуволна масштабируется на 32768, положительная на 32767,
 *    поэтому крайние точки достигаются без переполнения;
 *  - NaN -> 0, ±Infinity -> крайние значения.
 * Округление — Math.round (к ближайшему целому, .5 — вверх).
 */
export function floatToInt16(value) {
  const n = Number(value)
  if (Number.isNaN(n)) return 0
  const x = n <= -1 ? -1 : n >= 1 ? 1 : n
  const out = x < 0 ? Math.round(x * 32768) : Math.round(x * 32767)
  // Нормализуем -0 к 0, чтобы тесты и сериализация были предсказуемы.
  return out === 0 ? 0 : out < -32768 ? -32768 : out > 32767 ? 32767 : out
}

function describeValue(value) {
  if (ArrayBuffer.isView(value)) return `${value.constructor?.name || "TypedArray"}[${value.length}]`
  if (Array.isArray(value)) return `Array[${value.length}]`
  return typeof value
}

/**
 * Проверяет вход encodeWav и возвращает нормализованное описание.
 * Бросает Error с понятным русским сообщением.
 */
function validateChannels(channels, sampleRate) {
  if (!channels || typeof channels !== "object" || typeof channels.length !== "number") {
    throw new Error("encodeWav: нужен массив каналов [Float32Array] (1–2 канала).")
  }
  const channelCount = channels.length
  if (channelCount < 1 || channelCount > 2) {
    throw new Error(`encodeWav: поддерживается только 1 или 2 канала, получено ${channelCount}.`)
  }
  const rate = Number(sampleRate)
  if (!Number.isFinite(rate) || !Number.isInteger(rate) || rate <= 0 || rate > 768000) {
    throw new Error(`encodeWav: некорректная частота дискретизации ${String(sampleRate)} (ожидается целое число 1..768000).`)
  }
  const frames = channels[0]?.length
  if (typeof frames !== "number" || !Number.isInteger(frames) || frames < 0) {
    throw new Error("encodeWav: каждый канал должен быть массивом сэмплов (Float32Array).")
  }
  for (let c = 0; c < channelCount; c += 1) {
    const ch = channels[c]
    if (!ch || typeof ch !== "object" || typeof ch.length !== "number") {
      throw new Error(`encodeWav: канал ${c} не является массивом сэмплов (${describeValue(ch)}).`)
    }
    if (ch.length !== frames) {
      throw new Error(`encodeWav: все каналы должны быть одинаковой длины (канал 0 — ${frames}, канал ${c} — ${ch.length}).`)
    }
  }
  return { channelCount, frames, sampleRate: rate }
}

/** Чередует каналы в Int16Array (L0, R0, L1, R1, … для стерео). */
export function interleavePcm16(channels, sampleRate) {
  const { channelCount, frames } = validateChannels(channels, sampleRate)
  const out = new Int16Array(frames * channelCount)
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < channelCount; c += 1) {
      out[i * channelCount + c] = floatToInt16(channels[c][i])
    }
  }
  return out
}

/**
 * Кодирует каналы в WAV PCM16.
 * @param {ArrayLike<number>[]} channels 1–2 канала одинаковой длины
 * @param {number} sampleRate целая частота дискретизации (например, 44100)
 * @returns {Uint8Array} готовый файл: 44-байтный заголовок + data
 */
export function encodeWav(channels, sampleRate) {
  const { channelCount, frames, sampleRate: rate } = validateChannels(channels, sampleRate)
  const dataBytes = frames * channelCount * 2
  const totalBytes = WAV_HEADER_BYTES + dataBytes
  if (totalBytes > UINT32_MAX) {
    throw new Error("encodeWav: слишком длинная запись для формата RIFF (более 4 ГБ).")
  }

  const buffer = new ArrayBuffer(totalBytes)
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)

  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i) & 0xff
  }

  // RIFF-заголовок
  writeAscii(0, "RIFF")
  view.setUint32(4, totalBytes - 8, true) // размер всего файла минус 8 байт
  writeAscii(8, "WAVE")

  // chunk "fmt "
  writeAscii(12, "fmt ")
  view.setUint32(16, 16, true) // размер fmt-чанка для PCM
  view.setUint16(20, WAV_FORMAT_PCM, true) // audioFormat = PCM
  view.setUint16(22, channelCount, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * channelCount * 2, true) // byteRate
  view.setUint16(32, channelCount * 2, true) // blockAlign
  view.setUint16(34, WAV_BITS_PER_SAMPLE, true)

  // chunk "data"
  writeAscii(36, "data")
  view.setUint32(40, dataBytes, true)

  let offset = WAV_HEADER_BYTES
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < channelCount; c += 1) {
      view.setInt16(offset, floatToInt16(channels[c][i]), true)
      offset += 2
    }
  }
  return bytes
}

function readAscii(bytes, offset, length) {
  let out = ""
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i])
  return out
}

/**
 * Разбирает заголовок WAV (ищет чанки fmt/data, как это делает большинство
 * плееров) и возвращает описание. Бросает Error, если файл не PCM16 RIFF/WAVE.
 */
export function parseWavHeader(input) {
  let bytes
  if (input instanceof Uint8Array) bytes = input
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input)
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  else throw new Error("parseWavHeader: ожидается Uint8Array или ArrayBuffer.")

  if (bytes.length < 12) throw new Error("parseWavHeader: файл слишком короткий для WAV.")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (readAscii(bytes, 0, 4) !== "RIFF") throw new Error("parseWavHeader: нет сигнатуры RIFF.")
  if (readAscii(bytes, 8, 4) !== "WAVE") throw new Error("parseWavHeader: нет сигнатуры WAVE.")
  const riffSize = view.getUint32(4, true)
  if (riffSize + 8 !== bytes.length) {
    throw new Error(`parseWavHeader: размер RIFF (${riffSize + 8}) не совпадает с длиной файла (${bytes.length}).`)
  }

  let fmt = null
  let dataOffset = -1
  let dataSize = 0
  let cursor = 12
  while (cursor + 8 <= bytes.length) {
    const id = readAscii(bytes, cursor, 4)
    const size = view.getUint32(cursor + 4, true)
    const body = cursor + 8
    if (body + size > bytes.length) throw new Error(`parseWavHeader: чанк ${id} выходит за пределы файла.`)
    if (id === "fmt ") {
      if (size < 16) throw new Error("parseWavHeader: слишком короткий чанк fmt.")
      fmt = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        byteRate: view.getUint32(body + 8, true),
        blockAlign: view.getUint16(body + 12, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (id === "data") {
      dataOffset = body
      dataSize = size
      break
    }
    cursor = body + size + (size % 2) // чанки выравниваются по 2 байта
  }
  if (!fmt) throw new Error("parseWavHeader: не найден чанк fmt.")
  if (dataOffset < 0) throw new Error("parseWavHeader: не найден чанк data.")
  if (fmt.audioFormat !== WAV_FORMAT_PCM) throw new Error("parseWavHeader: поддерживается только PCM (format 1).")
  if (fmt.bitsPerSample !== 16) throw new Error("parseWavHeader: поддерживается только 16 бит на сэмпл.")
  if (fmt.channels < 1 || fmt.channels > 2) throw new Error("parseWavHeader: поддерживается 1–2 канала.")
  if (fmt.blockAlign !== fmt.channels * 2) throw new Error("parseWavHeader: некорректный blockAlign.")
  const frames = dataSize / fmt.blockAlign
  if (!Number.isInteger(frames)) throw new Error("parseWavHeader: размер data не кратен размеру кадра.")
  return {
    ...fmt,
    riffSize,
    dataOffset,
    dataSize,
    frames,
    durationSec: frames / fmt.sampleRate,
    totalBytes: bytes.length,
  }
}

/**
 * Анализирует PCM16 WAV: пик и RMS в долях полной шкалы, число сэмплов на
 * границе клиппинга. Удобно для браузерной проверки экспорта.
 */
export function analyzeWav(input) {
  let bytes
  if (input instanceof Uint8Array) bytes = input
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input)
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  else throw new Error("analyzeWav: ожидается Uint8Array или ArrayBuffer.")

  const info = parseWavHeader(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let peak = 0
  let sumSquares = 0
  let count = 0
  let atMin = 0
  let atMax = 0
  for (let off = info.dataOffset; off + 1 < info.dataOffset + info.dataSize; off += 2) {
    const sample = view.getInt16(off, true)
    const abs = Math.abs(sample)
    if (abs > peak) peak = abs
    if (sample === -32768) atMin += 1
    if (sample === 32767) atMax += 1
    sumSquares += (sample / 32768) ** 2
    count += 1
  }
  const peakNorm = peak / 32768
  const rms = count > 0 ? Math.sqrt(sumSquares / count) : 0
  return {
    ...info,
    peak: peakNorm,
    peakDbfs: peakNorm > 0 ? 20 * Math.log10(peakNorm) : -Infinity,
    rms,
    rmsDbfs: rms > 0 ? 20 * Math.log10(rms) : -Infinity,
    samples: count,
    atMin,
    atMax,
    // Сэмплы, упёршиеся в самый край шкалы, — признак возможного клиппинга.
    clippedSamples: atMin + atMax,
  }
}
