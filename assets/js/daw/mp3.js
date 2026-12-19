/**
 * Мини-DAW «Итерация» / «Свободная студия» — MP3-энкодер (обёртка lamejs).
 *
 *   encodeMp3(channels, sampleRate = 44100, { bitrate = 192 } = {})
 *     → { bytes: Uint8Array, blob: Blob, bitrate, sampleRate, channels: 2, frames }
 *
 * Каналы: 1–2 массива Float32Array (значения -1..1). Моно дублируется в стерео.
 * Кодировщик LAME (@breezystack/lamejs 1.2.7, LGPL-3.0) лежит в
 * `assets/vendor/lame/lamejs.js` и загружается динамически только при вызове
 * encodeMp3 — на загрузку страницы и WAV-экспорт он не влияет.
 *
 * Модуль не обращается к DOM/window: работает и в браузере, и в Node (для
 * тестов). Blob создаётся глобальным конструктором Blob (есть в Node 26).
 */

import { floatToInt16 } from "./wav.js"

/** Допустимые битрейты MP3 для этой студии (кбит/с). */
export const MP3_BITRATES = [128, 192, 256, 320]
export const MP3_DEFAULT_BITRATE = 192
/** MPEG-1 Layer III: 1152 сэмпла на кадр; кодируем блоками кратно этому. */
export const MP3_BLOCK_FRAMES = 1152
export const MP3_SAMPLE_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000]
export const MP3_MIME = "audio/mpeg"

/**
 * Приводит битрейт к допустимому: число зажимается в 128..320 и округляется
 * к ближайшему из 128/192/256/320; нечисловое/пустое → 192 по умолчанию.
 */
export function normalizeMp3Bitrate(value) {
  if (value === undefined || value === null || value === "") return MP3_DEFAULT_BITRATE
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return MP3_DEFAULT_BITRATE
  const clamped = Math.min(320, Math.max(128, n))
  let best = MP3_BITRATES[0]
  let bestDiff = Infinity
  for (const candidate of MP3_BITRATES) {
    const diff = Math.abs(candidate - clamped)
    if (diff < bestDiff) {
      best = candidate
      bestDiff = diff
    }
  }
  return best
}

function describeValue(value) {
  if (ArrayBuffer.isView(value)) return `${value.constructor?.name || "TypedArray"}[${value.length}]`
  if (Array.isArray(value)) return `Array[${value.length}]`
  return typeof value
}

/**
 * Проверяет аргументы encodeMp3 и возвращает нормализованное описание.
 * Бросает Error с понятным русским сообщением (async-функция → reject).
 */
function validateMp3Input(channels, sampleRate, options) {
  if (!channels || typeof channels !== "object" || typeof channels.length !== "number") {
    throw new Error("encodeMp3: нужен массив каналов [Float32Array] (1–2 канала).")
  }
  const channelCount = channels.length
  if (channelCount < 1 || channelCount > 2) {
    throw new Error(`encodeMp3: поддерживается только 1 или 2 канала, получено ${channelCount}.`)
  }
  const rate = Number(sampleRate)
  if (!Number.isFinite(rate) || !Number.isInteger(rate) || !MP3_SAMPLE_RATES.includes(rate)) {
    throw new Error(
      `encodeMp3: неподдерживаемая частота дискретизации ${String(sampleRate)} (MP3 поддерживает ${MP3_SAMPLE_RATES.join(", ")} Гц).`,
    )
  }
  const frames = channels[0]?.length
  if (typeof frames !== "number" || !Number.isInteger(frames)) {
    throw new Error("encodeMp3: каждый канал должен быть массивом сэмплов (Float32Array).")
  }
  if (frames <= 0) {
    throw new Error("encodeMp3: пустой звук — нет сэмплов для кодирования.")
  }
  for (let c = 0; c < channelCount; c += 1) {
    const channel = channels[c]
    if (!channel || typeof channel !== "object" || typeof channel.length !== "number") {
      throw new Error(`encodeMp3: канал ${c} не является массивом сэмплов (${describeValue(channel)}).`)
    }
    if (channel.length !== frames) {
      throw new Error(
        `encodeMp3: все каналы должны быть одинаковой длины (канал 0 — ${frames}, канал ${c} — ${channel.length}).`,
      )
    }
  }
  const bitrate = normalizeMp3Bitrate(options && typeof options === "object" ? options.bitrate : undefined)
  return { channelCount, frames, sampleRate: rate, bitrate }
}

/**
 * Кодирует PCM во Float32 в MP3 (MPEG-1 Layer III, CBR) через lamejs.
 *
 * @param {ArrayLike<number>[]} channels 1–2 канала Float32Array одинаковой длины, -1..1
 * @param {number} [sampleRate=44100] одна из поддерживаемых частот MP3
 * @param {{ bitrate?: number }} [options] битрейт 128/192/256/320 кбит/с (по умолчанию 192)
 * @returns {Promise<{ bytes: Uint8Array, blob: Blob, bitrate: number, sampleRate: number, channels: 2, frames: number }>}
 */
export async function encodeMp3(channels, sampleRate = 44100, options = {}) {
  const { channelCount, frames, sampleRate: rate, bitrate } = validateMp3Input(channels, sampleRate, options)

  let lame
  try {
    lame = await import("../../vendor/lame/lamejs.js")
  } catch (err) {
    throw new Error(
      "Не удалось загрузить MP3-кодировщик LAME (assets/vendor/lame/lamejs.js): " +
        (err?.message || "модуль недоступен. Проверьте, что файл вендора на месте."),
    )
  }
  const Mp3Encoder = lame.Mp3Encoder || (lame.default && lame.default.Mp3Encoder)
  if (typeof Mp3Encoder !== "function") {
    throw new Error("MP3-кодировщик LAME недоступен: в модуле вендора нет Mp3Encoder.")
  }

  let encoder
  try {
    encoder = new Mp3Encoder(2, rate, bitrate)
  } catch (err) {
    throw new Error("Не удалось инициализировать MP3-кодировщик LAME: " + (err?.message || "неизвестная ошибка."))
  }

  // Моно дублируем в оба канала; стерео — как есть.
  const sourceLeft = channels[0]
  const sourceRight = channelCount === 2 ? channels[1] : channels[0]
  const left = new Int16Array(MP3_BLOCK_FRAMES)
  const right = new Int16Array(MP3_BLOCK_FRAMES)
  const chunks = []
  let totalBytes = 0

  try {
    for (let start = 0; start < frames; start += MP3_BLOCK_FRAMES) {
      const count = Math.min(MP3_BLOCK_FRAMES, frames - start)
      for (let i = 0; i < count; i += 1) {
        left[i] = floatToInt16(sourceLeft[start + i])
        right[i] = floatToInt16(sourceRight[start + i])
      }
      // Хвост прошлого блока не должен попасть в неполный последний блок.
      if (count < MP3_BLOCK_FRAMES) {
        left.fill(0, count)
        right.fill(0, count)
      }
      // encodeBuffer возвращает Int8Array-вид на внутренний буфер энкодера —
      // копируем сразу, иначе следующий вызов перезапишет данные.
      const encoded = encoder.encodeBuffer(left.subarray(0, count), right.subarray(0, count))
      if (encoded && encoded.length > 0) {
        const copy = new Uint8Array(encoded.length)
        copy.set(encoded)
        chunks.push(copy)
        totalBytes += copy.length
      }
    }
    const tail = encoder.flush()
    if (tail && tail.length > 0) {
      const copy = new Uint8Array(tail.length)
      copy.set(tail)
      chunks.push(copy)
      totalBytes += copy.length
    }
  } catch (err) {
    throw new Error("Ошибка MP3-кодировщика LAME: " + (err?.message || "неизвестная ошибка кодирования."))
  }

  if (totalBytes <= 0) {
    throw new Error("MP3-кодировщик LAME вернул пустой результат: не удалось закодировать звук.")
  }

  const bytes = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }

  // Контрольная проверка: поток должен начинаться с MPEG-синхрослова
  // (0xFF 0xEx/0xFx) или тега ID3 — иначе кодировщик вернул не MP3.
  const hasId3 = bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33
  const hasSync = bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0
  if (!hasId3 && !hasSync) {
    throw new Error("MP3-кодировщик LAME вернул данные без MPEG-синхрослова — результат не является MP3.")
  }

  let blob
  try {
    if (typeof Blob === "undefined") throw new Error("конструктор Blob недоступен в этом окружении")
    blob = new Blob([bytes], { type: MP3_MIME })
  } catch (err) {
    throw new Error("Не удалось собрать MP3-файл для скачивания: " + (err?.message || "ошибка Blob."))
  }

  return { bytes, blob, bitrate, sampleRate: rate, channels: 2, frames }
}
