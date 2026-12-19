/**
 * Мини-DAW «Итерация» / «Свободная студия» — lossless FLAC-энкодер.
 *
 *   encodeFlac(channels, sampleRate = 44100, { compression = 5 } = {})
 *     → { bytes: Uint8Array, blob: Blob, sampleRate, channels: 2, compression, frames }
 *
 * Каналы: 1–2 массива Float32Array (-1..1), 16 бит. Моно дублируется в стерео.
 * Сэмплы перед кодированием квантуются ровно так же, как в WAV-энкодере
 * (`floatToInt16` из wav.js), поэтому декодированный FLAC побитно совпадает с
 * PCM-данными WAV, собранного из тех же Float32-каналов (lossless / «сжатый WAV»).
 *
 * Важно: два отдельных экспорта (WAV↔WAV, FLAC↔FLAC, WAV↔FLAC) — это два
 * независимых офлайн-рендера. Chrome даёт float-флуктуации на уровне 1 ULP,
 * поэтому их PCM может разойтись на ±1 LSB в долях процента сэмплов (замер:
 * WAV#1 vs WAV#2 — 848 из 1 861 020 сэмплов, maxDiff=1; WAV vs FLAC — 1032;
 * при кодировании одних и тех же каналов — 0 отличий). Это НЕ ошибка
 * округления libFLAC: на одних и тех же Float32-каналах квантование совпадает
 * с WAV бит-в-бит. Для сравнения «одного снимка» двумя форматами нужен общий
 * PCM (один _renderOffline), а не два последовательных экспорта.
 *
 * Кодировщик @audio/encode-flac 1.4.4 (libFLAC в WASM, MIT/BSD) лежит в
 * `assets/vendor/flac/` и загружается динамически только при вызове
 * encodeFlac: на загрузку страницы и WAV/MP3-экспорт он не влияет.
 * Модуль не обращается к DOM/window: работает в браузере и в Node (тесты).
 */

import { floatToInt16 } from "./wav.js"

export const FLAC_MIME = "audio/flac"
export const FLAC_DEFAULT_COMPRESSION = 5
export const FLAC_MIN_COMPRESSION = 0
export const FLAC_MAX_COMPRESSION = 8
/** Блок сэмплов, отдаваемый кодировщику за один вызов (меньше пиковая память). */
export const FLAC_BLOCK_FRAMES = 1 << 16

/**
 * Приводит уровень сжатия к целому 0..8 (0 — быстро, 8 — максимальное сжатие).
 * Нечисловое/пустое → 5 по умолчанию; дробное округляется; выход за диапазон зажимается.
 */
export function normalizeFlacCompression(value) {
  if (value === undefined || value === null || value === "") return FLAC_DEFAULT_COMPRESSION
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return FLAC_DEFAULT_COMPRESSION
  return Math.min(FLAC_MAX_COMPRESSION, Math.max(FLAC_MIN_COMPRESSION, Math.round(n)))
}

function describeValue(value) {
  if (ArrayBuffer.isView(value)) return `${value.constructor?.name || "TypedArray"}[${value.length}]`
  if (Array.isArray(value)) return `Array[${value.length}]`
  return typeof value
}

/** Проверка аргументов encodeFlac; бросает Error с понятным русским сообщением. */
function validateFlacInput(channels, sampleRate, options) {
  if (!channels || typeof channels !== "object" || typeof channels.length !== "number") {
    throw new Error("encodeFlac: нужен массив каналов [Float32Array] (1–2 канала).")
  }
  const channelCount = channels.length
  if (channelCount < 1 || channelCount > 2) {
    throw new Error(`encodeFlac: поддерживается только 1 или 2 канала, получено ${channelCount}.`)
  }
  const rate = Number(sampleRate)
  if (!Number.isFinite(rate) || !Number.isInteger(rate) || rate < 8000 || rate > 192000) {
    throw new Error(
      `encodeFlac: неподдерживаемая частота дискретизации ${String(sampleRate)} (ожидается целое число 8000..192000 Гц).`,
    )
  }
  const frames = channels[0]?.length
  if (typeof frames !== "number" || !Number.isInteger(frames)) {
    throw new Error("encodeFlac: каждый канал должен быть массивом сэмплов (Float32Array).")
  }
  if (frames <= 0) {
    throw new Error("encodeFlac: пустой звук — нет сэмплов для кодирования.")
  }
  for (let c = 0; c < channelCount; c += 1) {
    const channel = channels[c]
    if (!channel || typeof channel !== "object" || typeof channel.length !== "number") {
      throw new Error(`encodeFlac: канал ${c} не является массивом сэмплов (${describeValue(channel)}).`)
    }
    if (channel.length !== frames) {
      throw new Error(
        `encodeFlac: все каналы должны быть одинаковой длины (канал 0 — ${frames}, канал ${c} — ${channel.length}).`,
      )
    }
  }
  const compression = normalizeFlacCompression(options && typeof options === "object" ? options.compression : undefined)
  return { channelCount, frames, sampleRate: rate, compression }
}

/**
 * Кодирует Float32-каналы в lossless FLAC (16 бит, MPEG-подобной потери нет:
 * PCM восстанавливается 1:1).
 *
 * @param {ArrayLike<number>[]} channels 1–2 канала Float32Array одинаковой длины, -1..1
 * @param {number} [sampleRate=44100] целое 8000..192000 (обычно 44100/48000)
 * @param {{ compression?: number }} [options] уровень 0..8 (по умолчанию 5)
 * @returns {Promise<{ bytes: Uint8Array, blob: Blob, sampleRate: number, channels: 2, compression: number, frames: number }>}
 */
export async function encodeFlac(channels, sampleRate = 44100, options = {}) {
  const { channelCount, frames, sampleRate: rate, compression } = validateFlacInput(channels, sampleRate, options)

  let flacFactory
  try {
    const mod = await import("../../vendor/flac/flac-encode.js")
    flacFactory = mod.default || mod.encodeFlac || mod.flac
  } catch (err) {
    throw new Error(
      "Не удалось загрузить FLAC-кодировщик (assets/vendor/flac/flac-encode.js): " +
        (err?.message || "модуль недоступен. Проверьте, что файлы вендора на месте."),
    )
  }
  if (typeof flacFactory !== "function") {
    throw new Error("FLAC-кодировщик недоступен: модуль вендора не экспортирует функцию кодирования.")
  }

  // Квантуем ровно как WAV-энкодер (floatToInt16: -1→-32768, +1→32767, клиппинг,
  // округление, NaN→0), затем возвращаем в Float32 как s/32768. libFLAC округляет
  // floor(x*32768+0.5) — для таких значений это восстанавливает ровно код s,
  // поэтому FLAC и WAV несут одинаковые PCM-сэмплы (bit-exact lossless).
  const sourceLeft = channels[0]
  const sourceRight = channelCount === 2 ? channels[1] : channels[0]
  const quantizedLeft = new Float32Array(frames)
  const quantizedRight = channelCount === 2 ? new Float32Array(frames) : quantizedLeft
  for (let i = 0; i < frames; i += 1) {
    quantizedLeft[i] = floatToInt16(sourceLeft[i]) / 32768
    if (channelCount === 2) quantizedRight[i] = floatToInt16(sourceRight[i]) / 32768
  }

  let encoder = null
  const chunks = []
  let totalBytes = 0
  try {
    // frames передаём заранее: STREAMINFO (частота, каналы, 16 бит, число сэмплов)
    // корректен с самого начала файла, без патча заголовка.
    encoder = await flacFactory({ sampleRate: rate, channels: 2, bitDepth: 16, compression, frames })
    if (!encoder || typeof encoder.encode !== "function" || typeof encoder.flush !== "function") {
      throw new Error("FLAC-кодировщик вернул некорректный объект (нет encode/flush).")
    }
    for (let start = 0; start < frames; start += FLAC_BLOCK_FRAMES) {
      const count = Math.min(FLAC_BLOCK_FRAMES, frames - start)
      const left = quantizedLeft.subarray(start, start + count)
      const right = quantizedRight.subarray(start, start + count)
      const chunk = encoder.encode([left, right])
      if (chunk && chunk.length > 0) {
        // Вендор возвращает новый Uint8Array на каждый вызов — можно хранить как есть.
        const copy = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
        chunks.push(copy)
        totalBytes += copy.length
      }
    }
    const tail = encoder.flush()
    if (tail && tail.length > 0) {
      const copy = tail instanceof Uint8Array ? tail : new Uint8Array(tail)
      chunks.push(copy)
      totalBytes += copy.length
    }
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    if (/^encodeFlac:/.test(message)) throw err
    throw new Error("Ошибка FLAC-кодировщика: " + message)
  } finally {
    try {
      if (encoder && typeof encoder.free === "function") encoder.free()
    } catch {
      /* освобождение WASM-ресурсов не должно маскировать результат/ошибку */
    }
  }

  if (totalBytes < 42) {
    throw new Error("FLAC-кодировщик вернул слишком короткий результат: не удалось закодировать звук.")
  }
  const bytes = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }

  // Контроль: поток FLAC начинается с magic «fLaC».
  const isFlac = bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43
  if (!isFlac) {
    throw new Error("FLAC-кодировщик вернул данные без сигнатуры fLaC — результат не является FLAC.")
  }

  let blob
  try {
    if (typeof Blob === "undefined") throw new Error("конструктор Blob недоступен в этом окружении")
    blob = new Blob([bytes], { type: FLAC_MIME })
  } catch (err) {
    throw new Error("Не удалось собрать FLAC-файл для скачивания: " + (err?.message || "ошибка Blob."))
  }

  return { bytes, blob, sampleRate: rate, channels: 2, compression, frames }
}
