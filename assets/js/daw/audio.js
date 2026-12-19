/**
 * Мини-DAW «Итерация» — аудиодвижок: живой планировщик + офлайн-рендер WAV.
 *
 * Модуль не импортирует generator.js: движок принимает готовый score
 * (результат compileScore) и mix (результат getMix):
 *
 *   score = { style:'night'|'forest'|'battle', bpm, totalBeats,
 *             events:[ {kind:'note', track, beat, dur, midi, vel},
 *                      {kind:'drum', track:'drums', beat, drum, vel},
 *                      {kind:'fx', track:'texture', beat, dur, fx, midi?, vel} ] }
 *   mix   = { volumes:{drums,bass,chords,arp,melody,texture}, muted:[], solo:[], master }
 *
 * Публичный API:
 *   export class DawEngine {
 *     constructor({ onEnded, onError } = {})
 *     get supported, isPlaying, isPaused, isLooping
 *     async play(score, mix), pause(), stop(), async sync(score, mix)
 *     setMix(mix), setLoop(value), getPosition(), seek(beat)
 *     async exportWav(score, mix), async exportMp3(score, mix, options?)
 *     async exportFlac(score, mix, options?)
 *     dispose()
 *   }
 *
 * Чистые хелперы (тестируются в Node без Web Audio):
 *   midiToFrequency, normalizeScore, normalizeMix, computeTrackGains,
 *   finalizeChannels, peakOf, rmsOf
 *
 * Синтез — только встроенные узлы Web Audio (без сэмплов и сети):
 *   барабаны kick/snare/clap/rim/hat/openhat/tom/shaker/crash;
 *   bass, chords (pad), arp (pluck), melody (lead);
 *   атмосфера air/chime/riser/impact/drone.
 * Тембры, громкости, посылы на delay/reverb и характер грува зависят от
 * score.style; темп — от score.bpm. Всё детерминировано (шум и импульсы
 * реверберации генерируются seeded-PRNG), поэтому экспорт воспроизводим.
 */

import { encodeWav, clamp } from "./wav.js"
import { encodeMp3, normalizeMp3Bitrate } from "./mp3.js"
import { encodeFlac, normalizeFlacCompression } from "./flac.js"

// ───────────────────────────── Константы ─────────────────────────────

export const STYLE_IDS = [
  "night", "forest", "battle", "cosmos", "noir", "cavern", "festival", "tundra",
  "ice", "arcade", "western", "bazaar", "lullaby", "cyber", "orchestra",
]
export const PATCH_KEYS = ["brightness", "space", "bass", "punch", "shimmer", "drive"]
export const DEFAULT_PATCH = Object.freeze({ brightness: 0.5, space: 0.5, bass: 0.5, punch: 0.5, shimmer: 0.5, drive: 0.5 })

// ───────────────────── Кастомный тембр (v2.6): патч поверх baseStyle ─────────────────────
//
// score.customTimbre = { id, name, baseStyle, patch } от модели. 0.5 — нейтрально к
// baseStyle (звук ровно как у основы), 0 и 1 — заметно меняют характер:
//   brightness — мастер-тон: LP + high-shelf (тёмно ↔ ярко/звонко);
//   space      — масштаб посылов на delay/reverb (сухо ↔ просторно/эхо);
//   bass       — low-shelf 140 Гц + громкость бас-дороги (тонко ↔ глубокий низ);
//   punch      — громкость drums+perc + attack/ratio компрессора (мягко ↔ хлёстко);
//   shimmer    — high-shelf 6 кГц + громкость arp/melody/texture/keys + их delay/reverb (сдержанно ↔ мерцание);
//   drive      — waveshaper tanh после лимитера (чисто ↔ насыщенно/драйв; 0..0.5 = чисто).
// Все эффекты — на мастер-шине/дорогах/посылах, поэтому работают одинаково в live,
// seek, sync, audition и офлайн-экспорте WAV/FLAC/MP3 (один и тот же _buildGraph).

/** Нормализует patch: каждое поле — число 0..1; отсутствующее/нечисловое → 0.5. */
export function normalizePatch(patch) {
  const src = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {}
  const out = {}
  for (const key of PATCH_KEYS) {
    const raw = src[key]
    let n = NaN
    if (raw !== undefined && raw !== null && raw !== "") n = typeof raw === "number" ? raw : Number(raw)
    out[key] = Number.isFinite(n) ? clamp(n, 0, 1) : 0.5
  }
  return out
}

/** Нормализует customTimbre из score: невалидный baseStyle/не объект → null. */
export function normalizeCustomTimbre(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  if (!STYLE_IDS.includes(value.baseStyle)) return null
  return {
    id: typeof value.id === "string" ? value.id : "",
    name: typeof value.name === "string" ? value.name.trim().slice(0, 40) : "",
    baseStyle: value.baseStyle,
    patch: normalizePatch(value.patch),
  }
}

/** true, если все шесть ползунков в нейтральной позиции (0.5) — звук равен baseStyle. */
export function isNeutralPatch(patch) {
  if (!patch) return true
  return PATCH_KEYS.every((key) => Math.abs((Number.isFinite(Number(patch[key])) ? Number(patch[key]) : 0.5) - 0.5) < 1e-9)
}

/** Множитель громкости дороги от patch (1 — нейтрально). */
export function patchTrackMultiplier(track, patch) {
  if (!patch || isNeutralPatch(patch)) return 1
  if (track === "bass") return 0.7 + 0.6 * (patch.bass ?? 0.5)
  if (track === "drums" || track === "perc") return 0.6 + 0.8 * (patch.punch ?? 0.5)
  if (track === "arp") return 0.55 + 0.9 * (patch.shimmer ?? 0.5)
  if (track === "melody" || track === "texture" || track === "keys") return 0.6 + 0.8 * (patch.shimmer ?? 0.5)
  return 1
}

/** Применяет patch к гейнам дорог (чистая функция; вход не мутирует). */
export function applyPatchToTrackGains(values, patch) {
  if (!patch || isNeutralPatch(patch)) return values
  const out = {}
  for (const track of ENGINE_TRACKS) out[track] = (values[track] ?? 0) * patchTrackMultiplier(track, patch)
  return out
}

/** Множитель посыла дороги на delay/reverb: space (глобально, все 9 дорог) × shimmer (arp/melody/texture/keys). */
export function patchSendMultiplier(track, kind, patch) {
  if (!patch || isNeutralPatch(patch)) return 1
  const space = patch.space ?? 0.5
  const spaceFactor = Math.abs(space - 0.5) < 1e-9 ? 1 : space <= 0.5 ? 0.15 + (space / 0.5) * 0.85 : 1 + ((space - 0.5) / 0.5) * 1.25
  let shimmer = 1
  const sh = patch.shimmer ?? 0.5
  if ((track === "arp" || track === "melody" || track === "texture" || track === "keys") && Math.abs(sh - 0.5) >= 1e-9) {
    shimmer = kind === "delay" ? 0.5 + sh : 0.7 + 0.6 * sh
  }
  return spaceFactor * shimmer
}
// v2.9: 9 дорожек в порядке TRACKS (drums, perc, bass, chords, keys, arp, melody, fx, texture).
export const ENGINE_TRACKS = ["drums", "perc", "bass", "chords", "keys", "arp", "melody", "fx", "texture"]
export const DRUM_KINDS = ["kick", "snare", "clap", "rim", "hat", "openhat", "tom", "shaker", "crash"]
export const PERC_KINDS = ["conga", "bongo", "tambourine", "clave", "woodblock"]
export const ATMOSPHERE_FX_KINDS = ["air", "chime", "drone"]
export const TRANSITION_FX_KINDS = ["riser", "impact", "reverse", "downlift"]
/** Все FX-виды (для UI/совместимости); на texture допустимы ATMOSPHERE + старые riser/impact. */
export const FX_KINDS = ["air", "chime", "drone", "riser", "impact", "reverse", "downlift"]

export const LOOKAHEAD_SEC = 0.22
export const TIMER_MS = 25
export const PREROLL_SEC = 0.07
export const PAUSE_FADE_SEC = 0.045
export const STOP_FADE_SEC = 0.045
export const SYNC_FADE_SEC = 0.045
export const EXPORT_TAIL_SEC = 1.9
export const EXPORT_FADE_SEC = 0.35
export const EXPORT_PEAK = 0.9

/** Запас по уровню для живого тракта (экспорт нормализуется отдельно). */
const MASTER_GAIN = 1.26

export const DEFAULT_VOLUMES = {
  drums: 0.82,
  perc: 0.58,
  bass: 0.78,
  chords: 0.68,
  keys: 0.64,
  arp: 0.62,
  melody: 0.72,
  fx: 0.62,
  texture: 0.55,
}

export const DEFAULT_MIX = Object.freeze({
  volumes: Object.freeze({ ...DEFAULT_VOLUMES }),
  muted: Object.freeze([]),
  solo: Object.freeze([]),
  master: 0.85,
})

const TWO_PI = Math.PI * 2

// ───────────────────── Чистые вспомогательные функции ─────────────────────

/** MIDI-нота → частота в герцах (A4 = 69 → 440 Гц). */
export function midiToFrequency(midi) {
  const n = Number(midi)
  if (!Number.isFinite(n)) return 440
  return 440 * 2 ** ((clamp(n, -24, 160) - 69) / 12)
}

/**
 * Мягкое приведение к числу: null/undefined/пустая строка/объекты → NaN,
 * чтобы `Number(null) === 0` не превращал пропуск в ноль.
 */
function toFiniteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value)
    return Number.isFinite(n) ? n : NaN
  }
  return NaN
}

/**
 * Приводит mix к полному валидному виду: громкости 0..1, master 0..1,
 * muted/solo — только известные дорожки без дублей. Ничего не мутирует.
 */
export function normalizeMix(mix) {
  const src = mix && typeof mix === "object" ? mix : {}
  const rawVolumes = src.volumes && typeof src.volumes === "object" ? src.volumes : {}
  const volumes = {}
  for (const track of ENGINE_TRACKS) {
    const raw = toFiniteNumber(rawVolumes[track])
    volumes[track] = Number.isFinite(raw) ? clamp(raw, 0, 1) : DEFAULT_VOLUMES[track]
  }
  const cleanList = (value) => {
    if (!Array.isArray(value)) return []
    return [...new Set(value.filter((id) => ENGINE_TRACKS.includes(id)))]
  }
  const masterRaw = toFiniteNumber(src.master)
  return {
    volumes,
    muted: cleanList(src.muted),
    solo: cleanList(src.solo),
    master: Number.isFinite(masterRaw) ? clamp(masterRaw, 0, 1) : DEFAULT_MIX.master,
  }
}

/**
 * Итоговые гейны дорожек (0..1) с учётом M/S.
 * Семантика: если solo непуст — звучат только solo-дорожки; mute сильнее solo
 * (замьюченная дорожка молчит, даже если она в solo).
 */
export function computeTrackGains(mix) {
  const m = normalizeMix(mix)
  const soloActive = m.solo.length > 0
  const out = {}
  for (const track of ENGINE_TRACKS) {
    const audible = soloActive ? m.solo.includes(track) : true
    const muted = m.muted.includes(track)
    out[track] = audible && !muted ? m.volumes[track] : 0
  }
  return out
}

/**
 * Нормализует и валидирует партитуру, не мутируя вход.
 * Сортирует события по beat (стабильно), отбрасывает неизвестные дорожки/
 * инструменты, события вне [0, totalBeats), чинит мелкие огрехи данных.
 * Для chords допускается как число в midi, так и массив midi/midis/chord.
 */
export function normalizeScore(score) {
  if (!score || typeof score !== "object") {
    throw new Error("Партитура не передана: ожидается объект score.")
  }
  if (!Array.isArray(score.events)) {
    throw new Error("Некорректная партитура: поле events должно быть массивом событий.")
  }
  // Кастомный тембр (v2.6): валидный customTimbre задаёт базу (baseStyle), а patch
  // накладывается на графе; при нейтральном patch звук = baseStyle. Без customTimbre —
  // прежнее поведение (неизвестный style → night).
  const customTimbre = normalizeCustomTimbre(score.customTimbre)
  const style = customTimbre ? customTimbre.baseStyle : STYLE_IDS.includes(score.style) ? score.style : "night"

  let bpm = toFiniteNumber(score.bpm)
  if (!Number.isFinite(bpm)) bpm = 100
  bpm = clamp(bpm, 30, 320)

  let totalBeats = toFiniteNumber(score.totalBeats)
  if (!Number.isFinite(totalBeats) || totalBeats <= 0) {
    let maxEnd = 0
    for (const raw of score.events) {
      if (!raw || typeof raw !== "object") continue
      const beat = toFiniteNumber(raw.beat)
      if (!Number.isFinite(beat)) continue
      const dur = toFiniteNumber(raw.dur)
      maxEnd = Math.max(maxEnd, beat + (Number.isFinite(dur) && dur > 0 ? dur : 0))
    }
    totalBeats = Math.max(4, Math.ceil(maxEnd / 4) * 4)
  }
  totalBeats = Math.min(totalBeats, 20000)

  const events = []
  let order = 0
  for (const raw of score.events) {
    order += 1
    if (!raw || typeof raw !== "object") continue
    const kind = raw.kind
    const track = raw.track
    if (!ENGINE_TRACKS.includes(track)) continue
    if (kind !== "note" && kind !== "drum" && kind !== "fx") continue
    const beat = toFiniteNumber(raw.beat)
    if (!Number.isFinite(beat) || beat < 0 || beat >= totalBeats) continue
    let vel = toFiniteNumber(raw.vel)
    if (!Number.isFinite(vel)) vel = 0.7
    vel = clamp(vel, 0.05, 1)

    if (kind === "drum") {
      // v2.9: drums — только старые DRUM_KINDS; perc — только PERC_KINDS.
      if (track === "drums") {
        if (!DRUM_KINDS.includes(raw.drum)) continue
        events.push({ kind, track, beat, drum: raw.drum, vel, _order: order })
      } else if (track === "perc") {
        if (!PERC_KINDS.includes(raw.drum)) continue
        events.push({ kind, track, beat, drum: raw.drum, vel, _order: order })
      }
      continue
    }
    if (kind === "fx") {
      // v2.9: fx-дорожка — только переходы (riser/impact/reverse/downlift); texture —
      // атмосфера air/chime/drone + старые riser/impact (совместимость проектов v2.8-).
      const allowedFx =
        track === "fx" ? TRANSITION_FX_KINDS : track === "texture" ? ["air", "chime", "drone", "riser", "impact"] : null
      if (!allowedFx || !allowedFx.includes(raw.fx)) continue
      const dur = toFiniteNumber(raw.dur)
      if (!Number.isFinite(dur) || dur <= 0) continue
      const event = { kind, track, beat, dur, fx: raw.fx, vel, _order: order }
      const midi = toFiniteNumber(raw.midi)
      if (Number.isFinite(midi)) event.midi = clamp(midi, 0, 127)
      events.push(event)
      continue
    }

    // note: bass / chords / arp / melody
    if (track === "drums" || track === "perc" || track === "fx" || track === "texture") continue
    const dur = toFiniteNumber(raw.dur)
    if (!Number.isFinite(dur) || dur <= 0) continue
    const rawMidi = raw.midi ?? raw.midis ?? raw.chord
    let midi
    if (Array.isArray(rawMidi)) {
      midi = rawMidi.map(toFiniteNumber).filter(Number.isFinite).map((n) => clamp(n, 0, 127))
    } else if (Number.isFinite(toFiniteNumber(rawMidi))) {
      midi = clamp(toFiniteNumber(rawMidi), 0, 127)
    } else {
      continue
    }
    if (Array.isArray(midi)) {
      if (!midi.length) continue
      if (track === "keys") midi = midi.slice(0, 4) // keys: 1–4-нотные аккорды/фигурации
      else if (track !== "chords") midi = midi[0]
    }
    events.push({ kind, track, beat, dur, midi, vel, _order: order })
  }
  events.sort((a, b) => a.beat - b.beat || a._order - b._order)
  for (const event of events) delete event._order
  return { style, bpm, totalBeats, events, customTimbre: customTimbre || null }
}

function sanitizeChannels(channels) {
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new Error("finalizeChannels: нужен непустой массив каналов (Float32Array[]).")
  }
  const frames = channels[0]?.length
  if (!Number.isInteger(frames) || frames <= 0) {
    throw new Error("finalizeChannels: каналы должны быть непустыми массивами одинаковой длины.")
  }
  const out = []
  for (const channel of channels) {
    if (!channel || channel.length !== frames) {
      throw new Error("finalizeChannels: все каналы должны быть одинаковой длины.")
    }
    const copy = new Float32Array(frames)
    for (let i = 0; i < frames; i += 1) {
      const value = Number(channel[i])
      copy[i] = Number.isFinite(value) ? value : 0
    }
    out.push(copy)
  }
  return out
}

/** Пик (максимум модуля) по массиву сэмплов. */
export function peakOf(samples) {
  let peak = 0
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.abs(samples[i])
    if (value > peak) peak = value
  }
  return peak
}

/** RMS по массиву сэмплов. */
export function rmsOf(samples) {
  if (!samples.length) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/**
 * Пост-обработка офлайн-рендера: нормализация к целевому пику, fade-out
 * (косинусный, к нулю на последнем сэмпле) и статистика. Чистая функция:
 * входные каналы не изменяются.
 *
 * @param {Float32Array[]} channels
 * @param {number} sampleRate
 * @param {{ peak?: number, fadeSec?: number }} [options]
 * @returns {{ channels: Float32Array[], peak: number, rms: number,
 *             peakBeforeNormalize: number, gain: number, fadeFrames: number, frames: number }}
 */
export function finalizeChannels(channels, sampleRate, options = {}) {
  const rate = Number(sampleRate)
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("finalizeChannels: некорректная частота дискретизации.")
  }
  const out = sanitizeChannels(channels)
  const frames = out[0].length
  const rawPeak = Number(options.peak)
  const targetPeak = clamp(Number.isFinite(rawPeak) ? rawPeak : EXPORT_PEAK, 0.05, 1)
  const rawFade = Number(options.fadeSec)
  const fadeSec = clamp(Number.isFinite(rawFade) ? rawFade : EXPORT_FADE_SEC, 0, 5)

  let peakBefore = 0
  let preSum = 0
  let preCount = 0
  for (const channel of out) {
    for (let i = 0; i < frames; i += 1) {
      const raw = channel[i]
      const value = Math.abs(raw)
      if (value > peakBefore) peakBefore = value
      preSum += raw * raw
      preCount += 1
    }
  }
  const rmsBeforeNormalize = preCount > 0 ? Math.sqrt(preSum / preCount) : 0
  const gain = peakBefore > 1e-7 ? targetPeak / peakBefore : 1
  if (gain !== 1) {
    for (const channel of out) {
      for (let i = 0; i < frames; i += 1) channel[i] *= gain
    }
  }

  const fadeFrames = fadeSec > 0 ? Math.min(frames, Math.round(fadeSec * rate)) : 0
  if (fadeFrames > 1) {
    const start = frames - fadeFrames
    for (let i = 0; i < fadeFrames; i += 1) {
      // Последний сэмпл — ровно ноль (cos(π/2) в float не даёт точного нуля).
      const factor = i === fadeFrames - 1 ? 0 : Math.cos((Math.PI / 2) * (i / (fadeFrames - 1)))
      if (factor >= 1) continue
      if (factor === 0) {
        for (const channel of out) channel[start + i] = 0
      } else {
        for (const channel of out) channel[start + i] *= factor
      }
    }
  }

  let peak = 0
  let sum = 0
  let count = 0
  for (const channel of out) {
    for (let i = 0; i < frames; i += 1) {
      const value = channel[i]
      const abs = Math.abs(value)
      if (abs > peak) peak = abs
      sum += value * value
      count += 1
    }
  }
  return {
    channels: out,
    peak,
    rms: count > 0 ? Math.sqrt(sum / count) : 0,
    peakBeforeNormalize: peakBefore,
    rmsBeforeNormalize,
    gain,
    fadeFrames,
    frames,
  }
}

// ─────────────────────────── DSP-хелперы ───────────────────────────

/** Детерминированный PRNG (mulberry32) для шума и импульсов реверберации. */
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Быстрый детерминированный хэш → [0,1); используется для вариаций (pan, том). */
function hash01(seed) {
  let x = (seed | 0) + 0x9e3779b9
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad)
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97)
  x ^= x >>> 15
  return (x >>> 0) / 4294967296
}

const driveCache = new Map()
/** Кривая мягкого насыщения (tanh) для баса/кика/лида; кэшируется. */
function driveCurve(amount) {
  const key = amount.toFixed(2)
  let curve = driveCache.get(key)
  if (!curve) {
    const size = 1025
    curve = new Float32Array(size)
    const norm = Math.tanh(amount) || 1
    for (let i = 0; i < size; i += 1) {
      const x = (i / (size - 1)) * 2 - 1
      curve[i] = Math.tanh(amount * x) / norm
    }
    driveCache.set(key, curve)
  }
  return curve
}

function makeWhiteNoiseData(length, seed) {
  const data = new Float32Array(length)
  const rng = mulberry32(seed)
  for (let i = 0; i < length; i += 1) data[i] = rng() * 2 - 1
  return data
}

/** Розовый шум (аппроксимация Пола Келлета) для «воздуха» и шейкера. */
function makePinkNoiseData(length, seed) {
  const data = new Float32Array(length)
  const rng = mulberry32(seed)
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let b3 = 0
  let b4 = 0
  let b5 = 0
  let b6 = 0
  for (let i = 0; i < length; i += 1) {
    const white = rng() * 2 - 1
    b0 = 0.99886 * b0 + white * 0.0555179
    b1 = 0.99332 * b1 + white * 0.0750759
    b2 = 0.969 * b2 + white * 0.153852
    b3 = 0.8665 * b3 + white * 0.3104856
    b4 = 0.55 * b4 + white * 0.5329522
    b5 = -0.7616 * b5 - white * 0.016898
    data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11
    b6 = white * 0.115926
  }
  return data
}

function makeNoiseBuffer(ctx, kind) {
  const seconds = kind === "pink" ? 3.2 : 2.6
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds))
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
  const data = kind === "pink"
    ? makePinkNoiseData(length, 0x51f15e)
    : makeWhiteNoiseData(length, 0x9e3779b9)
  buffer.getChannelData(0).set(data)
  return buffer
}

/** Импульсный отклик реверберации: стерео-шум с экспоненциальным спадом. */
function makeReverbBuffer(ctx, cfg) {
  const length = Math.max(1, Math.floor(ctx.sampleRate * cfg.seconds))
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate)
  const rng = mulberry32(cfg.seed)
  const attack = 0.012
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel)
    let lp = 0
    for (let i = 0; i < length; i += 1) {
      const t = i / ctx.sampleRate
      const noise = rng() * 2 - 1
      lp += (noise - lp) * cfg.damp
      const fadeIn = t < attack ? t / attack : 1
      data[i] = lp * Math.exp(-t * cfg.decay) * fadeIn
    }
  }
  return buffer
}

/**
 * Огибающая «атака → спад → sustain → release» для тональных инструментов.
 * Возвращает момент окончания звучания (t + hold + release).
 */
function toneEnvelope(param, t, holdSec, options) {
  const peak = Math.max(0.0002, options.peak)
  const hold = Math.max(0.02, holdSec)
  const attack = Math.min(Math.max(0.002, options.attack ?? 0.01), hold * 0.7)
  const decay = Math.max(0.004, options.decay ?? 0.1)
  const sustainRatio = clamp(options.sustain ?? 0.7, 0, 1)
  const sustainLevel = Math.max(0.0002, peak * sustainRatio)
  const release = Math.max(0.015, options.release ?? 0.15)
  const attackEnd = t + attack
  const releaseStart = t + hold
  const decayEnd = attackEnd + decay

  param.setValueAtTime(0.0001, t)
  param.linearRampToValueAtTime(peak, attackEnd)
  if (decayEnd <= releaseStart) {
    param.exponentialRampToValueAtTime(sustainLevel, decayEnd)
    if (releaseStart > decayEnd + 0.001) param.setValueAtTime(sustainLevel, releaseStart)
  } else {
    // Короткая нота: спадаем лишь до уровня, который успели бы достичь к release.
    const frac = clamp((releaseStart - attackEnd) / decay, 0, 1)
    const level = Math.max(0.0002, sustainLevel + (peak - sustainLevel) * Math.exp(-4.2 * frac))
    param.exponentialRampToValueAtTime(level, releaseStart)
  }
  param.exponentialRampToValueAtTime(0.0001, releaseStart + release)
  return releaseStart + release
}

/** Огибающая щипка/плука: быстрая атака и экспоненциальный спад до нуля. */
function pluckEnvelope(param, t, decaySec, options) {
  const peak = Math.max(0.0002, options.peak)
  const attack = Math.max(0.002, options.attack ?? 0.004)
  const end = t + Math.max(attack + 0.03, decaySec)
  param.setValueAtTime(0.0001, t)
  param.linearRampToValueAtTime(peak, t + attack)
  param.exponentialRampToValueAtTime(0.0001, end)
  return end
}

/** Огибающая для перкуссионного шума: атака → спад. Возвращает конец. */
function hitEnvelope(param, t, peak, attack, decayEnd) {
  const safePeak = Math.max(0.0002, peak)
  const safeAttack = Math.max(0.001, Math.min(attack, Math.max(0.002, decayEnd - t) * 0.5))
  param.setValueAtTime(0.0001, t)
  param.linearRampToValueAtTime(safePeak, t + safeAttack)
  param.exponentialRampToValueAtTime(0.0001, Math.max(t + safeAttack + 0.01, decayEnd))
}

function safeParam(param, fn) {
  try {
    fn(param)
  } catch {
    /* паранойя: кривая автоматизация не должна ронять планировщик */
  }
}

// ─────────────────────── Конфигурация стилей ───────────────────────

/**
 * Характер стилей: посылы на ping-pong delay и свёрточный ревербератор,
 * времена/обратная связь, а также «сухость» отдельных дорожек.
 */
const STYLE_CONFIG = {
  night: {
    // синтвейв: тёплый пэд, яркий арп с заметной задержкой, плотный бас
    delay: { beats: 0.75, feedback: 0.32, tone: 2800, return: 1.0},
    reverb: { seconds: 2.7, decay: 2.3, damp: 0.34, return: 1.0, seed: 0x11a7},
    sends: {
      delay: { drums: 0.04, bass: 0, chords: 0.16, arp: 0.36, melody: 0.3, texture: 0.3 , perc: 0.04, keys: 0.06, fx: 0.07},
      reverb: { drums: 0.07, bass: 0, chords: 0.28, arp: 0.32, melody: 0.34, texture: 0.5 , perc: 0.16, keys: 0.12, fx: 0.28},
    },
  },
  forest: {
    // тёплый эмбиент/фэнтези: длинный реверб, мягкая задержка, меньше «драйва»
    delay: { beats: 0.5, feedback: 0.26, tone: 2200, return: 0.85},
    reverb: { seconds: 3.6, decay: 1.6, damp: 0.24, return: 1.18, seed: 0x0f0e57},
    sends: {
      delay: { drums: 0, bass: 0, chords: 0.16, arp: 0.32, melody: 0.3, texture: 0.28 , perc: 0.04, keys: 0.1, fx: 0.07},
      reverb: { drums: 0.05, bass: 0, chords: 0.36, arp: 0.36, melody: 0.4, texture: 0.52 , perc: 0.2, keys: 0.12, fx: 0.32},
    },
  },
  battle: {
    // плотный экшен: суше, короче реверб, агрессивнее драйв и транзиенты
    delay: { beats: 0.75, feedback: 0.22, tone: 3200, return: 0.8},
    reverb: { seconds: 1.9, decay: 3.4, damp: 0.42, return: 0.9, seed: 0xba771e},
    sends: {
      delay: { drums: 0.04, bass: 0, chords: 0.08, arp: 0.24, melody: 0.22, texture: 0.24 , perc: 0.05, keys: 0.07, fx: 0.06},
      reverb: { drums: 0.1, bass: 0, chords: 0.16, arp: 0.24, melody: 0.24, texture: 0.38 , perc: 0.1, keys: 0.1, fx: 0.2},
    },
  },
  cosmos: {
    // космический дрейф: длинное эхо и огромный реверб, пэд/арп/лид «в тумане»
    delay: { beats: 0.75, feedback: 0.42, tone: 2800, return: 1.05},
    reverb: { seconds: 4.0, decay: 1.25, damp: 0.22, return: 1.35, seed: 0xc05a05},
    sends: {
      delay: { drums: 0.12, bass: 0, chords: 0.28, arp: 0.5, melody: 0.45, texture: 0.4 , perc: 0.05, keys: 0.14, fx: 0.08},
      reverb: { drums: 0.12, bass: 0, chords: 0.42, arp: 0.5, melody: 0.5, texture: 0.6 , perc: 0.24, keys: 0.14, fx: 0.34},
    },
  },
  noir: {
    // ночной нуар: сухой короткий дилей, небольшой «клубный» реверб
    delay: { beats: 0.5, feedback: 0.2, tone: 1800, return: 0.7},
    reverb: { seconds: 1.7, decay: 2.6, damp: 0.4, return: 0.85, seed: 0x0a0112},
    sends: {
      delay: { drums: 0.05, bass: 0, chords: 0.1, arp: 0.12, melody: 0.14, texture: 0.12 , perc: 0.04, keys: 0.08, fx: 0.08},
      reverb: { drums: 0.1, bass: 0.02, chords: 0.18, arp: 0.16, melody: 0.2, texture: 0.24 , perc: 0.16, keys: 0.08, fx: 0.2},
    },
  },
  cavern: {
    // подземелье: самый длинный реверб, гулкие низы, тёмное эхо
    delay: { beats: 0.75, feedback: 0.3, tone: 1700, return: 0.8},
    reverb: { seconds: 5.0, decay: 1.05, damp: 0.18, return: 1.4, seed: 0xca7e12},
    sends: {
      delay: { drums: 0.1, bass: 0, chords: 0.16, arp: 0.34, melody: 0.28, texture: 0.3 , perc: 0.06, keys: 0.16, fx: 0.09},
      reverb: { drums: 0.2, bass: 0.03, chords: 0.42, arp: 0.46, melody: 0.46, texture: 0.62 , perc: 0.26, keys: 0.14, fx: 0.36},
    },
  },
  festival: {
    // летний фестиваль: ярче и суше, короткий реверб, звонкое эхо
    delay: { beats: 0.75, feedback: 0.24, tone: 3200, return: 0.78},
    reverb: { seconds: 2.0, decay: 2.6, damp: 0.36, return: 0.95, seed: 0xfe57aa},
    sends: {
      delay: { drums: 0.04, bass: 0, chords: 0.1, arp: 0.24, melody: 0.2, texture: 0.2 , perc: 0.05, keys: 0.07, fx: 0.09},
      reverb: { drums: 0.09, bass: 0, chords: 0.18, arp: 0.24, melody: 0.24, texture: 0.34 , perc: 0.14, keys: 0.12, fx: 0.22},
    },
  },
  tundra: {
    // полярное сияние: хрустальное эхо и воздушный длинный реверб
    delay: { beats: 0.75, feedback: 0.38, tone: 3600, return: 0.95},
    reverb: { seconds: 4.2, decay: 1.35, damp: 0.2, return: 1.25, seed: 0x7a0d4a},
    sends: {
      delay: { drums: 0.08, bass: 0, chords: 0.22, arp: 0.42, melody: 0.36, texture: 0.36 , perc: 0.05, keys: 0.12, fx: 0.08},
      reverb: { drums: 0.1, bass: 0, chords: 0.36, arp: 0.46, melody: 0.46, texture: 0.56 , perc: 0.24, keys: 0.14, fx: 0.34},
    },
  },
  ice: {
    // ледяной дворец: кристальное эхо, огромный холодный реверб
    delay: { beats: 0.75, feedback: 0.42, tone: 4200, return: 1.0},
    reverb: { seconds: 4.6, decay: 1.25, damp: 0.16, return: 1.3, seed: 0x1ce001},
    sends: {
      delay: { drums: 0.1, bass: 0, chords: 0.24, arp: 0.46, melody: 0.4, texture: 0.38 , perc: 0.06, keys: 0.14, fx: 0.09},
      reverb: { drums: 0.1, bass: 0, chords: 0.4, arp: 0.5, melody: 0.5, texture: 0.6 , perc: 0.24, keys: 0.14, fx: 0.32},
    },
  },
  arcade: {
    // ретро-аркада: короткий «комнатный» реверб, быстрое эхо под 8-бит
    delay: { beats: 0.5, feedback: 0.22, tone: 3600, return: 0.65},
    reverb: { seconds: 1.2, decay: 3.8, damp: 0.45, return: 0.75, seed: 0xa2cade},
    sends: {
      delay: { drums: 0.05, bass: 0, chords: 0.06, arp: 0.26, melody: 0.16, texture: 0.1 , perc: 0.03, keys: 0.05, fx: 0.06},
      reverb: { drums: 0.08, bass: 0, chords: 0.08, arp: 0.16, melody: 0.14, texture: 0.14 , perc: 0.1, keys: 0.08, fx: 0.16},
    },
  },
  western: {
    // дикий запад: тёплое деревянное эхо и «салунный» реверб
    delay: { beats: 0.5, feedback: 0.22, tone: 2200, return: 0.72},
    reverb: { seconds: 2.2, decay: 2.2, damp: 0.36, return: 0.95, seed: 0x3e57e2},
    sends: {
      delay: { drums: 0.06, bass: 0, chords: 0.12, arp: 0.24, melody: 0.2, texture: 0.14 , perc: 0.05, keys: 0.08, fx: 0.07},
      reverb: { drums: 0.08, bass: 0, chords: 0.2, arp: 0.24, melody: 0.26, texture: 0.28 , perc: 0.14, keys: 0.1, fx: 0.2},
    },
  },
  bazaar: {
    // восточный базар: широкое эхо и тёплый каменный реверб
    delay: { beats: 0.75, feedback: 0.28, tone: 2600, return: 0.78},
    reverb: { seconds: 3.0, decay: 1.7, damp: 0.26, return: 1.1, seed: 0xba2a4a},
    sends: {
      delay: { drums: 0.08, bass: 0, chords: 0.16, arp: 0.3, melody: 0.28, texture: 0.22 , perc: 0.08, keys: 0.1, fx: 0.08},
      reverb: { drums: 0.1, bass: 0, chords: 0.28, arp: 0.32, melody: 0.32, texture: 0.4 , perc: 0.2, keys: 0.12, fx: 0.28},
    },
  },
  lullaby: {
    // колыбельная: мягкий шлейф шкатулки, почти без эха
    delay: { beats: 0.75, feedback: 0.3, tone: 2400, return: 0.72},
    reverb: { seconds: 3.2, decay: 1.6, damp: 0.22, return: 1.15, seed: 0x1a11ab},
    sends: {
      delay: { drums: 0.05, bass: 0, chords: 0.2, arp: 0.3, melody: 0.22, texture: 0.22 , perc: 0.04, keys: 0.1, fx: 0.09},
      reverb: { drums: 0.08, bass: 0, chords: 0.32, arp: 0.36, melody: 0.34, texture: 0.42 , perc: 0.24, keys: 0.08, fx: 0.24},
    },
  },
  cyber: {
    // киберпанк: короткое «глитч»-эхо и металлический реверб
    delay: { beats: 0.375, feedback: 0.38, tone: 3400, return: 0.85},
    reverb: { seconds: 1.6, decay: 3.2, damp: 0.34, return: 0.85, seed: 0xc1be12},
    sends: {
      delay: { drums: 0.06, bass: 0, chords: 0.1, arp: 0.34, melody: 0.24, texture: 0.28 , perc: 0.05, keys: 0.08, fx: 0.07},
      reverb: { drums: 0.12, bass: 0, chords: 0.16, arp: 0.24, melody: 0.22, texture: 0.34 , perc: 0.14, keys: 0.1, fx: 0.24},
    },
  },
  orchestra: {
    // оркестровая увертюра: большой зал, сдержанное эхо
    delay: { beats: 0.5, feedback: 0.2, tone: 2600, return: 0.6},
    reverb: { seconds: 3.4, decay: 1.5, damp: 0.28, return: 1.25, seed: 0x0c4e57},
    sends: {
      delay: { drums: 0.05, bass: 0, chords: 0.08, arp: 0.14, melody: 0.12, texture: 0.14 , perc: 0.06, keys: 0.14, fx: 0.08},
      reverb: { drums: 0.18, bass: 0.02, chords: 0.34, arp: 0.36, melody: 0.36, texture: 0.44 , perc: 0.22, keys: 0.12, fx: 0.32},
    },
  },
}

const BASS_CONFIG = {
  night: {
    gain: 0.085, cutoff: 520, q: 1.9, envStart: 2.8, envTime: 0.12,
    attack: 0.006, decay: 0.16, sustain: 0.72, release: 0.08, drive: 0.55, pan: 0,
    layers: [{ type: "sawtooth", detune: -6, gain: 0.5 }, { type: "square", detune: 7, gain: 0.26 }, { type: "sine", gain: 0.62 }],
  },
  forest: {
    gain: 0.1, cutoff: 720, q: 0.6, envStart: 1.7, envTime: 0.3,
    attack: 0.028, decay: 0.28, sustain: 0.62, release: 0.24, drive: 0, pan: 0,
    layers: [{ type: "triangle", detune: 0, gain: 0.68 }, { type: "sine", gain: 0.55 }, { type: "sine", ratio: 2, gain: 0.12 }],
  },
  battle: {
    gain: 0.065, cutoff: 820, q: 2.2, envStart: 3.2, envTime: 0.1,
    attack: 0.004, decay: 0.12, sustain: 0.8, release: 0.06, drive: 0.95, pan: 0,
    layers: [{ type: "sawtooth", detune: -8, gain: 0.52 }, { type: "sawtooth", detune: 8, gain: 0.3 }, { type: "square", gain: 0.28 }, { type: "sine", gain: 0.5 }],
  },
  cosmos: {
    gain: 0.125, cutoff: 260, q: 0.7, envStart: 1.7, envTime: 0.28,
    attack: 0.05, decay: 0.3, sustain: 0.85, release: 0.45, drive: 0, pan: 0,
    layers: [{ type: "sine", gain: 0.85 }, { type: "triangle", gain: 0.42 }, { type: "sine", ratio: 0.5, gain: 0.3 }, { type: "sawtooth", detune: 4, gain: 0.14 }],
  },
  noir: {
    gain: 0.14, cutoff: 560, q: 0.7, envStart: 1.5, envTime: 0.2,
    attack: 0.012, decay: 0.22, sustain: 0.55, release: 0.18, drive: 0, pan: 0.02,
    layers: [{ type: "triangle", gain: 0.8 }, { type: "sine", gain: 0.6 }, { type: "sawtooth", gain: 0.14 }],
  },
  cavern: {
    gain: 0.12, cutoff: 290, q: 1.0, envStart: 2.2, envTime: 0.3,
    attack: 0.06, decay: 0.3, sustain: 0.8, release: 0.42, drive: 0, pan: 0,
    layers: [{ type: "sine", gain: 0.8 }, { type: "triangle", gain: 0.45 }, { type: "sawtooth", detune: 5, gain: 0.2 }],
  },
  festival: {
    gain: 0.085, cutoff: 780, q: 2.0, envStart: 2.8, envTime: 0.11,
    attack: 0.005, decay: 0.13, sustain: 0.7, release: 0.08, drive: 0.5, pan: 0,
    layers: [{ type: "sawtooth", detune: -6, gain: 0.5 }, { type: "square", detune: 6, gain: 0.26 }, { type: "sine", gain: 0.55 }],
  },
  tundra: {
    gain: 0.115, cutoff: 430, q: 0.6, envStart: 1.6, envTime: 0.32,
    attack: 0.03, decay: 0.3, sustain: 0.65, release: 0.3, drive: 0, pan: 0,
    layers: [{ type: "sine", gain: 0.78 }, { type: "triangle", gain: 0.42 }, { type: "sine", ratio: 2, gain: 0.12 }],
  },
  ice: {
    gain: 0.105, cutoff: 380, q: 0.6, envStart: 1.7, envTime: 0.32,
    attack: 0.035, decay: 0.3, sustain: 0.68, release: 0.34, drive: 0, pan: 0,
    layers: [{ type: "sine", gain: 0.82 }, { type: "triangle", gain: 0.38 }, { type: "sine", ratio: 2, gain: 0.1 }],
  },
  arcade: {
    gain: 0.075, cutoff: 980, q: 2.4, envStart: 2.6, envTime: 0.08,
    attack: 0.003, decay: 0.1, sustain: 0.6, release: 0.06, drive: 0.6, pan: 0,
    layers: [{ type: "square", gain: 0.55 }, { type: "sawtooth", gain: 0.25 }, { type: "triangle", gain: 0.4 }, { type: "sine", gain: 0.3 }],
  },
  western: {
    gain: 0.11, cutoff: 560, q: 1.1, envStart: 2.2, envTime: 0.12,
    attack: 0.008, decay: 0.16, sustain: 0.52, release: 0.12, drive: 0.2, pan: 0,
    layers: [{ type: "triangle", gain: 0.8 }, { type: "sawtooth", gain: 0.2 }, { type: "sine", gain: 0.5 }],
  },
  bazaar: {
    gain: 0.085, cutoff: 460, q: 1.4, envStart: 2.0, envTime: 0.14,
    attack: 0.012, decay: 0.2, sustain: 0.62, release: 0.16, drive: 0.15, pan: 0,
    layers: [{ type: "triangle", gain: 0.72 }, { type: "sawtooth", gain: 0.25 }, { type: "sine", gain: 0.55 }],
  },
  lullaby: {
    gain: 0.105, cutoff: 340, q: 0.5, envStart: 1.6, envTime: 0.35,
    attack: 0.04, decay: 0.3, sustain: 0.7, release: 0.35, drive: 0, pan: 0,
    layers: [{ type: "sine", gain: 0.85 }, { type: "triangle", gain: 0.32 }],
  },
  cyber: {
    gain: 0.085, cutoff: 900, q: 2.8, envStart: 3.0, envTime: 0.09,
    attack: 0.003, decay: 0.1, sustain: 0.78, release: 0.06, drive: 1.2, pan: 0,
    layers: [{ type: "sawtooth", gain: 0.56 }, { type: "sawtooth", detune: -14, gain: 0.3 }, { type: "square", gain: 0.3 }, { type: "sine", gain: 0.45 }],
  },
  orchestra: {
    gain: 0.12, cutoff: 520, q: 1.1, envStart: 1.8, envTime: 0.16,
    attack: 0.03, decay: 0.3, sustain: 0.72, release: 0.24, drive: 0.15, pan: 0,
    layers: [{ type: "sawtooth", gain: 0.42 }, { type: "triangle", gain: 0.55 }, { type: "sine", gain: 0.5 }],
  },
}

const PAD_CONFIG = {
  night: {
    gain: 0.2, cutoff: 1750, q: 0.8, envStart: 0.8, envTime: 1.2,
    attack: 0.22, decay: 0.5, sustain: 0.82, release: 0.6,
    layers: [{ type: "sawtooth", detune: -7, gain: 0.34 }, { type: "sawtooth", detune: 7, gain: 0.34 }, { type: "sine", gain: 0.55 }],
  },
  forest: {
    gain: 0.16, cutoff: 2400, q: 0.5, envStart: 0.75, envTime: 1.6,
    attack: 0.45, decay: 0.8, sustain: 0.8, release: 1.1,
    layers: [{ type: "triangle", detune: -4, gain: 0.5 }, { type: "triangle", detune: 4, gain: 0.5 }, { type: "sine", gain: 0.45 }, { type: "sine", ratio: 2, gain: 0.1 }],
  },
  battle: {
    gain: 0.25, cutoff: 2900, q: 1.0, envStart: 2.0, envTime: 0.35,
    attack: 0.045, decay: 0.22, sustain: 0.72, release: 0.22,
    layers: [{ type: "sawtooth", detune: -9, gain: 0.4 }, { type: "sawtooth", detune: 9, gain: 0.4 }, { type: "square", gain: 0.2 }],
  },
  cosmos: {
    gain: 0.17, cutoff: 1750, q: 0.6, envStart: 0.7, envTime: 2.0,
    attack: 0.85, decay: 0.9, sustain: 0.84, release: 1.7,
    layers: [{ type: "sawtooth", detune: -9, gain: 0.3 }, { type: "sawtooth", detune: 9, gain: 0.3 }, { type: "sine", gain: 0.55 }, { type: "sine", ratio: 2, gain: 0.1 }],
  },
  noir: {
    gain: 0.16, cutoff: 1900, q: 0.45, envStart: 0.9, envTime: 0.5,
    attack: 0.014, decay: 0.5, sustain: 0.36, release: 0.42,
    layers: [{ type: "triangle", gain: 0.56 }, { type: "sine", gain: 0.56 }, { type: "sine", ratio: 2, gain: 0.14 }, { type: "square", gain: 0.06 }],
  },
  cavern: {
    gain: 0.21, cutoff: 470, q: 1.3, envStart: 0.8, envTime: 2.2,
    attack: 0.8, decay: 1.0, sustain: 0.86, release: 1.8,
    layers: [{ type: "sawtooth", detune: -5, gain: 0.34 }, { type: "sawtooth", detune: 5, gain: 0.34 }, { type: "square", gain: 0.12 }, { type: "sine", gain: 0.55 }],
  },
  festival: {
    gain: 0.14, cutoff: 2600, q: 0.8, envStart: 1.4, envTime: 0.4,
    attack: 0.05, decay: 0.3, sustain: 0.58, release: 0.3,
    layers: [{ type: "sawtooth", detune: -7, gain: 0.34 }, { type: "sawtooth", detune: 7, gain: 0.34 }, { type: "square", gain: 0.16 }, { type: "sine", gain: 0.42 }],
  },
  tundra: {
    gain: 0.17, cutoff: 2800, q: 0.4, envStart: 0.7, envTime: 1.8,
    attack: 0.6, decay: 0.9, sustain: 0.8, release: 1.5,
    layers: [{ type: "sine", gain: 0.58 }, { type: "triangle", detune: -4, gain: 0.3 }, { type: "triangle", detune: 4, gain: 0.3 }, { type: "sine", ratio: 2, gain: 0.16 }, { type: "sawtooth", gain: 0.07 }],
  },
  ice: {
    gain: 0.18, cutoff: 3600, q: 0.35, envStart: 0.7, envTime: 1.9,
    attack: 0.55, decay: 0.9, sustain: 0.78, release: 1.6,
    layers: [{ type: "sine", gain: 0.55 }, { type: "triangle", gain: 0.28 }, { type: "sine", ratio: 2, gain: 0.2 }, { type: "sawtooth", gain: 0.06 }],
  },
  arcade: {
    gain: 0.125, cutoff: 3000, q: 0.9, envStart: 1.6, envTime: 0.25,
    attack: 0.02, decay: 0.2, sustain: 0.5, release: 0.18,
    layers: [{ type: "square", gain: 0.45 }, { type: "square", detune: 6, gain: 0.25 }, { type: "triangle", gain: 0.3 }, { type: "sine", gain: 0.25 }],
  },
  western: {
    gain: 0.15, cutoff: 1500, q: 0.7, envStart: 0.9, envTime: 0.8,
    attack: 0.1, decay: 0.35, sustain: 0.5, release: 0.35,
    layers: [{ type: "triangle", gain: 0.5 }, { type: "triangle", detune: 4, gain: 0.3 }, { type: "sine", gain: 0.4 }, { type: "sawtooth", gain: 0.1 }],
  },
  bazaar: {
    gain: 0.15, cutoff: 1600, q: 1.3, envStart: 0.8, envTime: 1.2,
    attack: 0.35, decay: 0.6, sustain: 0.72, release: 0.8,
    layers: [{ type: "sawtooth", gain: 0.28 }, { type: "sawtooth", detune: 11, gain: 0.28 }, { type: "triangle", gain: 0.4 }, { type: "sine", gain: 0.4 }],
  },
  lullaby: {
    gain: 0.17, cutoff: 1600, q: 0.4, envStart: 0.8, envTime: 1.4,
    attack: 0.5, decay: 0.8, sustain: 0.8, release: 1.4,
    layers: [{ type: "sine", gain: 0.6 }, { type: "triangle", gain: 0.32 }, { type: "sine", ratio: 2, gain: 0.12 }, { type: "triangle", detune: 4, gain: 0.2 }],
  },
  cyber: {
    gain: 0.17, cutoff: 2200, q: 1.6, envStart: 2.0, envTime: 0.3,
    attack: 0.03, decay: 0.22, sustain: 0.62, release: 0.2,
    layers: [{ type: "sawtooth", gain: 0.38 }, { type: "sawtooth", detune: -10, gain: 0.32 }, { type: "square", gain: 0.22 }, { type: "sawtooth", detune: 12, gain: 0.18 }],
  },
  orchestra: {
    gain: 0.19, cutoff: 2400, q: 0.7, envStart: 0.9, envTime: 0.8,
    attack: 0.18, decay: 0.5, sustain: 0.8, release: 0.6,
    layers: [{ type: "sawtooth", gain: 0.34 }, { type: "sawtooth", detune: -8, gain: 0.3 }, { type: "sawtooth", detune: 8, gain: 0.3 }, { type: "triangle", gain: 0.3 }, { type: "sine", gain: 0.25 }],
  },
}

const ARP_CONFIG = {
  night: {
    gain: 0.85, cutoff: 1800, q: 3.2, envStart: 4.8, envTime: 0.13,
    attack: 0.004, release: 0.16, maxHold: 0.45, pan: 0.58, detune: 4,
    layers: [{ type: "sawtooth", gain: 0.5 }, { type: "square", gain: 0.24 }],
  },
  forest: {
    gain: 0.72, cutoff: 6000, q: 0.6, envStart: 2.2, envTime: 0.2,
    attack: 0.005, release: 0.3, maxHold: 0.7, pan: 0.6, detune: 3,
    layers: [{ type: "triangle", gain: 0.58 }, { type: "sine", gain: 0.34 }, { type: "sawtooth", gain: 0.2 }],
  },
  battle: {
    gain: 1.0, cutoff: 3200, q: 2.8, envStart: 4.0, envTime: 0.09,
    attack: 0.003, release: 0.1, maxHold: 0.32, pan: 0.6, detune: 5,
    layers: [{ type: "square", gain: 0.5 }, { type: "sawtooth", gain: 0.3 }],
  },
  cosmos: {
    gain: 0.78, cutoff: 5400, q: 0.8, envStart: 2.4, envTime: 0.3,
    attack: 0.006, release: 0.55, maxHold: 0.8, pan: 0.64, detune: 3,
    layers: [{ type: "triangle", gain: 0.52 }, { type: "sine", gain: 0.46 }, { type: "sine", ratio: 2, gain: 0.14 }],
  },
  noir: {
    gain: 0.5, cutoff: 2200, q: 0.9, envStart: 2.0, envTime: 0.1,
    attack: 0.004, release: 0.2, maxHold: 0.36, pan: 0.46, detune: 2,
    layers: [{ type: "triangle", gain: 0.6 }, { type: "sine", gain: 0.42 }],
  },
  cavern: {
    gain: 0.34, cutoff: 3800, q: 0.6, envStart: 1.4, envTime: 0.22,
    attack: 0.004, release: 0.55, maxHold: 0.85, pan: 0.56, detune: 3,
    layers: [{ type: "sine", gain: 0.55 }, { type: "triangle", gain: 0.42 }, { type: "sine", ratio: 2, gain: 0.12 }],
  },
  festival: {
    gain: 0.42, cutoff: 3600, q: 2.2, envStart: 3.6, envTime: 0.1,
    attack: 0.003, release: 0.18, maxHold: 0.34, pan: 0.56, detune: 5,
    layers: [{ type: "sawtooth", gain: 0.42 }, { type: "square", gain: 0.24 }, { type: "triangle", gain: 0.28 }],
  },
  tundra: {
    gain: 0.54, cutoff: 6500, q: 0.55, envStart: 1.35, envTime: 0.2,
    attack: 0.004, release: 0.5, maxHold: 0.78, pan: 0.64, detune: 3,
    layers: [{ type: "sine", gain: 0.56 }, { type: "triangle", gain: 0.36 }, { type: "sine", ratio: 2, gain: 0.18 }],
  },
  ice: {
    gain: 0.58, cutoff: 7500, q: 0.5, envStart: 1.3, envTime: 0.2,
    attack: 0.004, release: 0.55, maxHold: 0.8, pan: 0.68, detune: 3,
    layers: [{ type: "sine", gain: 0.55 }, { type: "triangle", gain: 0.35 }, { type: "sine", ratio: 2, gain: 0.24 }, { type: "sine", ratio: 3, gain: 0.08 }],
  },
  arcade: {
    gain: 0.62, cutoff: 5400, q: 2.0, envStart: 3.0, envTime: 0.08,
    attack: 0.002, release: 0.1, maxHold: 0.2, pan: 0.68, detune: 4,
    layers: [{ type: "square", gain: 0.55 }, { type: "square", detune: 5, gain: 0.22 }, { type: "triangle", gain: 0.2 }],
  },
  western: {
    gain: 0.50, cutoff: 3000, q: 1.6, envStart: 2.8, envTime: 0.12,
    attack: 0.003, release: 0.22, maxHold: 0.38, pan: 0.5, detune: 5,
    layers: [{ type: "triangle", gain: 0.66 }, { type: "sawtooth", gain: 0.22 }, { type: "sine", gain: 0.26 }],
  },
  bazaar: {
    gain: 0.68, cutoff: 4200, q: 2.4, envStart: 3.2, envTime: 0.12,
    attack: 0.003, release: 0.24, maxHold: 0.4, pan: 0.68, detune: 9,
    layers: [{ type: "sawtooth", gain: 0.32 }, { type: "triangle", gain: 0.5 }, { type: "sine", gain: 0.35 }],
  },
  lullaby: {
    gain: 0.55, cutoff: 5200, q: 0.5, envStart: 1.4, envTime: 0.2,
    attack: 0.004, release: 0.5, maxHold: 0.8, pan: 0.55, detune: 3,
    layers: [{ type: "sine", gain: 0.58 }, { type: "triangle", gain: 0.34 }, { type: "sine", ratio: 2, gain: 0.26 }, { type: "sine", ratio: 3, gain: 0.08 }],
  },
  cyber: {
    gain: 0.50, cutoff: 3200, q: 3.4, envStart: 4.6, envTime: 0.07,
    attack: 0.002, release: 0.09, maxHold: 0.22, pan: 0.62, detune: 9,
    layers: [{ type: "sawtooth", gain: 0.4 }, { type: "square", gain: 0.32 }, { type: "sawtooth", detune: 12, gain: 0.22 }],
  },
  orchestra: {
    gain: 0.42, cutoff: 3600, q: 1.2, envStart: 2.4, envTime: 0.16,
    attack: 0.004, release: 0.3, maxHold: 0.55, pan: 0.52, detune: 5,
    layers: [{ type: "sawtooth", gain: 0.36 }, { type: "triangle", gain: 0.42 }, { type: "sine", gain: 0.3 }],
  },
}

const LEAD_CONFIG = {
  night: {
    gain: 0.58, cutoff: 3600, q: 1.2, envStart: 1.8, envTime: 0.25,
    attack: 0.012, decay: 0.2, sustain: 0.7, release: 0.24,
    vibRate: 5.2, vibCents: 7, drive: 0, breath: 0, pan: 0.16, detune: 5,
    layers: [{ type: "sawtooth", gain: 0.42 }, { type: "square", gain: 0.2 }],
  },
  forest: {
    gain: 0.25, cutoff: 4200, q: 0.5, envStart: 1.5, envTime: 0.4,
    attack: 0.05, decay: 0.22, sustain: 0.78, release: 0.36,
    vibRate: 4.6, vibCents: 8, drive: 0, breath: 0.03, pan: -0.14, detune: 4,
    layers: [{ type: "sine", gain: 0.55 }, { type: "triangle", gain: 0.22 }, { type: "sine", ratio: 2, gain: 0.1 }, { type: "sawtooth", gain: 0.16 }],
  },
  battle: {
    gain: 0.55, cutoff: 5200, q: 1.6, envStart: 2.2, envTime: 0.14,
    attack: 0.008, decay: 0.15, sustain: 0.74, release: 0.17,
    vibRate: 5.8, vibCents: 7, drive: 0.8, breath: 0, pan: 0.12, detune: 6,
    layers: [{ type: "sawtooth", gain: 0.42 }, { type: "square", gain: 0.22 }],
  },
  cosmos: {
    gain: 0.32, cutoff: 3000, q: 0.6, envStart: 1.5, envTime: 0.45,
    attack: 0.06, decay: 0.25, sustain: 0.78, release: 0.55,
    vibRate: 4.2, vibCents: 8, drive: 0, breath: 0.018, pan: 0.1, detune: 4,
    layers: [{ type: "sine", gain: 0.58 }, { type: "triangle", gain: 0.3 }, { type: "sine", ratio: 2, gain: 0.12 }, { type: "sawtooth", gain: 0.08 }],
  },
  noir: {
    gain: 0.4, cutoff: 2400, q: 0.9, envStart: 1.5, envTime: 0.18,
    attack: 0.022, decay: 0.16, sustain: 0.62, release: 0.24,
    vibRate: 4.8, vibCents: 6, drive: 0, breath: 0.015, pan: 0.12, detune: 3,
    layers: [{ type: "triangle", gain: 0.55 }, { type: "square", gain: 0.18 }, { type: "sine", gain: 0.36 }],
  },
  cavern: {
    gain: 0.3, cutoff: 1800, q: 0.8, envStart: 1.4, envTime: 0.4,
    attack: 0.07, decay: 0.22, sustain: 0.78, release: 0.55,
    vibRate: 3.8, vibCents: 9, drive: 0, breath: 0.03, pan: 0.08, detune: 4,
    layers: [{ type: "sine", gain: 0.62 }, { type: "triangle", gain: 0.3 }, { type: "square", gain: 0.1 }, { type: "sine", ratio: 2, gain: 0.1 }],
  },
  festival: {
    gain: 0.38, cutoff: 3800, q: 1.2, envStart: 1.9, envTime: 0.16,
    attack: 0.01, decay: 0.15, sustain: 0.7, release: 0.2,
    vibRate: 5.4, vibCents: 6, drive: 0.35, breath: 0, pan: 0.12, detune: 5,
    layers: [{ type: "sawtooth", gain: 0.42 }, { type: "square", gain: 0.24 }, { type: "triangle", gain: 0.2 }, { type: "sine", gain: 0.22 }],
  },
  tundra: {
    gain: 0.36, cutoff: 4200, q: 0.5, envStart: 1.4, envTime: 0.3,
    attack: 0.03, decay: 0.2, sustain: 0.76, release: 0.46,
    vibRate: 4.2, vibCents: 7, drive: 0, breath: 0.018, pan: -0.12, detune: 4,
    layers: [{ type: "sine", gain: 0.58 }, { type: "triangle", gain: 0.26 }, { type: "sine", ratio: 2, gain: 0.2 }, { type: "sawtooth", gain: 0.06 }],
  },
  ice: {
    gain: 0.38, cutoff: 5000, q: 0.5, envStart: 1.4, envTime: 0.3,
    attack: 0.035, decay: 0.2, sustain: 0.76, release: 0.5,
    vibRate: 4.4, vibCents: 7, drive: 0, breath: 0.02, pan: -0.14, detune: 4,
    layers: [{ type: "sine", gain: 0.6 }, { type: "triangle", gain: 0.24 }, { type: "sine", ratio: 2, gain: 0.22 }, { type: "sine", ratio: 3, gain: 0.06 }],
  },
  arcade: {
    gain: 0.46, cutoff: 5600, q: 1.5, envStart: 2.2, envTime: 0.08,
    attack: 0.004, decay: 0.1, sustain: 0.72, release: 0.1,
    vibRate: 6.2, vibCents: 4, drive: 0.35, breath: 0, pan: -0.18, detune: 5,
    layers: [{ type: "square", gain: 0.6 }, { type: "square", detune: 7, gain: 0.22 }, { type: "sawtooth", gain: 0.18 }, { type: "triangle", gain: 0.2 }],
  },
  western: {
    gain: 0.36, cutoff: 2600, q: 1.0, envStart: 1.7, envTime: 0.16,
    attack: 0.03, decay: 0.18, sustain: 0.74, release: 0.24,
    vibRate: 5.0, vibCents: 11, drive: 0.25, breath: 0.02, pan: 0.12, detune: 4,
    layers: [{ type: "square", gain: 0.3 }, { type: "sawtooth", gain: 0.26 }, { type: "triangle", gain: 0.35 }, { type: "sine", gain: 0.3 }],
  },
  bazaar: {
    gain: 0.46, cutoff: 3600, q: 1.8, envStart: 2.0, envTime: 0.14,
    attack: 0.018, decay: 0.2, sustain: 0.64, release: 0.25,
    vibRate: 5.6, vibCents: 14, drive: 0.2, breath: 0.012, pan: -0.16, detune: 6,
    layers: [{ type: "sawtooth", gain: 0.34 }, { type: "triangle", gain: 0.4 }, { type: "sine", gain: 0.34 }, { type: "square", gain: 0.1 }],
  },
  lullaby: {
    gain: 0.36, cutoff: 3000, q: 0.4, envStart: 1.5, envTime: 0.35,
    attack: 0.04, decay: 0.22, sustain: 0.76, release: 0.45,
    vibRate: 4.6, vibCents: 6, drive: 0, breath: 0.022, pan: -0.1, detune: 3,
    layers: [{ type: "sine", gain: 0.58 }, { type: "sine", ratio: 2, gain: 0.2 }, { type: "triangle", gain: 0.26 }],
  },
  cyber: {
    gain: 0.40, cutoff: 4600, q: 2.0, envStart: 2.6, envTime: 0.1,
    attack: 0.006, decay: 0.12, sustain: 0.72, release: 0.14,
    vibRate: 6.4, vibCents: 9, drive: 1.0, breath: 0, pan: 0.14, detune: 8,
    layers: [{ type: "sawtooth", gain: 0.45 }, { type: "square", gain: 0.25 }, { type: "sawtooth", detune: -12, gain: 0.2 }],
  },
  orchestra: {
    gain: 0.38, cutoff: 3400, q: 1.2, envStart: 2.0, envTime: 0.14,
    attack: 0.02, decay: 0.16, sustain: 0.76, release: 0.22,
    vibRate: 5.2, vibCents: 8, drive: 0.55, breath: 0.012, pan: 0.1, detune: 6,
    layers: [{ type: "sawtooth", gain: 0.44 }, { type: "sawtooth", detune: 7, gain: 0.22 }, { type: "sawtooth", detune: -7, gain: 0.22 }, { type: "square", gain: 0.18 }, { type: "triangle", gain: 0.2 }],
  },
}

/**
 * v2.9: Клавишные (keys) — полифонические стилевые клавишные: короткая/средняя
 * атака, ритмическая гармония (не пэд). Один голос на ноту, все ноты аккорда
 * звучат одновременно. gain — на одну ноту.
 * night synth keys, noir Rhodes/EP, cavern орган, festival piano/pluck, ice glass,
 * arcade square, western honky-tonk, bazaar santur, lullaby celesta, cyber clav/saw,
 * orchestra strings/harpsichord; forest/battle/cosmos/tundra — свои оттенки.
 */
const KEYS_CONFIG = {
  night: {
    gain: 0.15, cutoff: 3800, q: 1.0, envStart: 2.0, envTime: 0.16,
    attack: 0.008, decay: 0.24, sustain: 0.46, release: 0.22, pan: 0.28,
    layers: [{ type: "sawtooth", detune: -5, gain: 0.46 }, { type: "triangle", detune: 4, gain: 0.32 }, { type: "square", gain: 0.2 }, { type: "sine", gain: 0.26 }],
  },
  forest: {
    gain: 0.14, cutoff: 3400, q: 0.6, envStart: 1.4, envTime: 0.2,
    attack: 0.012, decay: 0.3, sustain: 0.4, release: 0.28, pan: 0.24,
    layers: [{ type: "triangle", gain: 0.42 }, { type: "sine", gain: 0.28 }, { type: "sawtooth", gain: 0.2 }, { type: "sine", ratio: 2, gain: 0.14 }],
  },
  battle: {
    gain: 0.15, cutoff: 5600, q: 1.5, envStart: 2.6, envTime: 0.1,
    attack: 0.005, decay: 0.16, sustain: 0.42, release: 0.15, pan: 0.22,
    layers: [{ type: "sawtooth", detune: -6, gain: 0.5 }, { type: "square", gain: 0.42 }, { type: "triangle", gain: 0.24 }],
  },
  cosmos: {
    gain: 0.14, cutoff: 4200, q: 0.6, envStart: 1.2, envTime: 0.3,
    attack: 0.02, decay: 0.35, sustain: 0.38, release: 0.4, pan: 0.32,
    layers: [{ type: "sine", gain: 0.36 }, { type: "triangle", gain: 0.24 }, { type: "sine", ratio: 2, gain: 0.32 }, { type: "triangle", ratio: 3, gain: 0.12 }],
  },
  noir: {
    // Rhodes/EP: sine + triangle + light 2nd harmonic, soft attack and long decay
    gain: 0.16, cutoff: 800, q: 0.6, envStart: 1.5, envTime: 0.18,
    attack: 0.006, decay: 0.5, sustain: 0.28, release: 0.3, pan: 0.25,
    layers: [{ type: "sine", gain: 0.72 }, { type: "triangle", gain: 0.26 }, { type: "sine", ratio: 2, gain: 0.07 }],
  },
  cavern: {
    // dark organ: square+triangle+sine, fast attack, high sustain
    gain: 0.15, cutoff: 900, q: 1.1, envStart: 1.2, envTime: 0.12,
    attack: 0.008, decay: 0.2, sustain: 0.72, release: 0.16, pan: 0.26,
    layers: [{ type: "square", gain: 0.48 }, { type: "triangle", gain: 0.24 }, { type: "sine", gain: 0.24 }, { type: "sawtooth", gain: 0.12 }],
  },
  festival: {
    // bright piano/pluck: short attack, quick decay, rich highs
    gain: 0.15, cutoff: 7000, q: 0.9, envStart: 2.6, envTime: 0.12,
    attack: 0.003, decay: 0.16, sustain: 0.24, release: 0.18, pan: 0.28,
    layers: [{ type: "sawtooth", gain: 0.44 }, { type: "triangle", gain: 0.3 }, { type: "sine", gain: 0.2 }, { type: "square", gain: 0.3 }],
  },
  tundra: {
    gain: 0.14, cutoff: 6500, q: 0.5, envStart: 1.2, envTime: 0.22,
    attack: 0.01, decay: 0.3, sustain: 0.32, release: 0.34, pan: 0.3,
    layers: [{ type: "sine", gain: 0.34 }, { type: "triangle", gain: 0.18 }, { type: "sine", ratio: 2, gain: 0.34 }, { type: "sine", ratio: 3, gain: 0.22 }, { type: "sine", ratio: 4, gain: 0.1 }],
  },
  ice: {
    // glass keys: sine + 2/3/4 harmonics, crystal ring
    gain: 0.14, cutoff: 11000, q: 0.5, envStart: 1.4, envTime: 0.2,
    attack: 0.005, decay: 0.48, sustain: 0.26, release: 0.4, pan: 0.32,
    layers: [{ type: "sine", gain: 0.22 }, { type: "triangle", gain: 0.12 }, { type: "sine", ratio: 2, gain: 0.5 }, { type: "sine", ratio: 3, gain: 0.34 }, { type: "sine", ratio: 4, gain: 0.2 }, { type: "sine", ratio: 5, gain: 0.1 }],
  },
  arcade: {
    // 8-bit square keys: lots of odd harmonics
    gain: 0.13, cutoff: 9000, q: 1.8, envStart: 2.8, envTime: 0.08,
    attack: 0.003, decay: 0.12, sustain: 0.5, release: 0.08, pan: 0.26,
    layers: [{ type: "square", gain: 0.46 }, { type: "square", detune: 5, gain: 0.2 }, { type: "square", ratio: 2, gain: 0.3 }, { type: "square", ratio: 3, gain: 0.16 }, { type: "sawtooth", gain: 0.2 }],
  },
  western: {
    // detuned honky-tonk piano: two triangles +-6 cents + saw/square
    gain: 0.15, cutoff: 4600, q: 1.1, envStart: 2.2, envTime: 0.1,
    attack: 0.003, decay: 0.2, sustain: 0.24, release: 0.13, pan: 0.26,
    layers: [{ type: "triangle", detune: -6, gain: 0.42 }, { type: "triangle", detune: 6, gain: 0.32 }, { type: "sawtooth", gain: 0.36 }, { type: "square", gain: 0.24 }, { type: "sine", gain: 0.16 }],
  },
  bazaar: {
    // santur/plucked keys: triangle plink + saw/square edge
    gain: 0.14, cutoff: 6200, q: 2.0, envStart: 2.8, envTime: 0.1,
    attack: 0.003, decay: 0.16, sustain: 0.22, release: 0.15, pan: 0.3,
    layers: [{ type: "triangle", gain: 0.36 }, { type: "sawtooth", gain: 0.42 }, { type: "square", gain: 0.22 }, { type: "sine", gain: 0.2 }],
  },
  lullaby: {
    // celesta/music box: sine + 2/3/4 harmonics
    gain: 0.14, cutoff: 9000, q: 0.5, envStart: 1.4, envTime: 0.18,
    attack: 0.004, decay: 0.46, sustain: 0.2, release: 0.4, pan: 0.28,
    layers: [{ type: "sine", gain: 0.24 }, { type: "sine", ratio: 2, gain: 0.5 }, { type: "sine", ratio: 3, gain: 0.34 }, { type: "sine", ratio: 4, gain: 0.18 }, { type: "triangle", gain: 0.12 }],
  },
  cyber: {
    // clav/saw: sharp saw+square detuned, high Q, short decay
    gain: 0.14, cutoff: 6500, q: 2.2, envStart: 3.0, envTime: 0.08,
    attack: 0.003, decay: 0.14, sustain: 0.34, release: 0.1, pan: 0.3,
    layers: [{ type: "sawtooth", gain: 0.4 }, { type: "square", gain: 0.3 }, { type: "sawtooth", detune: 10, gain: 0.28 }, { type: "square", ratio: 2, gain: 0.26 }, { type: "sawtooth", ratio: 3, gain: 0.12 }],
  },
  orchestra: {
    // strings/harpsichord: dense saw +-7 cents + square, medium attack
    gain: 0.15, cutoff: 5200, q: 1.0, envStart: 1.8, envTime: 0.14,
    attack: 0.016, decay: 0.2, sustain: 0.5, release: 0.18, pan: 0.26,
    layers: [{ type: "sawtooth", detune: -7, gain: 0.38 }, { type: "sawtooth", detune: 7, gain: 0.38 }, { type: "square", gain: 0.28 }, { type: "triangle", gain: 0.2 }],
  },
}

/**
 * v2.9: Перкуссия (perc) — второй ритмический слой. 5 голосов:
 * conga/bongo (мембраны с питч-бендом), tambourine (шумовые джинглы),
 * clave (деревянный клик ~2.3 кГц), woodblock (деревянный ~1 кГц).
 */
const PERC_CONFIG = {
  conga: { f0: 175, f1: 112, drop: 0.12, dur: 0.36, gain: 0.5, attack: 0.004, click: 0.12, clickF: 900, pan: -0.16 },
  bongo: { f0: 320, f1: 225, drop: 0.08, dur: 0.26, gain: 0.4, attack: 0.003, click: 0.16, clickF: 1500, pan: 0.22 },
  tambourine: { hp: 4800, bp: 7200, q: 1.1, dur: 0.3, gain: 0.55, attack: 0.004, pan: 0.3 },
  clave: { freq: 2350, ratio: 2.02, dur: 0.075, gain: 0.55, pan: 0.12 },
  woodblock: { freq: 1020, ratio: 2.6, dur: 0.095, gain: 0.5, pan: -0.22 },
}

/**
 * Профили ударных и атмосферы для НОВЫХ тембров v2.4 (cosmos/noir/cavern/festival/tundra).
 * night/forest/battle по-прежнему используют свои ветки в методах _playKick/_playSnare/… —
 * это гарантирует неизменность их звучания. Для новых стилей параметры берутся отсюда:
 *   STYLE_TIMBRE[style].kick / snare / clap / rim / hatClosed / hatOpen / tom / tomBases /
 *   shaker / crash / chime / air / drone / riser / impact.
 * Формы профилей совпадают с параметрами legacy-веток, поэтому один и тот же код синтеза
 * обслуживает все 8 тембров.
 */
export const STYLE_TIMBRE = {
  cosmos: {
    // мягкие глубокие удары, почти без «щелчка»; редкие, но весомые
    kick: { f0: 94, f1: 36, drop: 0.16, dur: 0.52, gain: 0.36, attack: 0.008, click: 0.05, clickF: 520, drive: 0, pan: 0 },
    snare: { hp: 700, lp: 4200, noise: 0.42, tone: 0.08, bodyF: 150, dur: 0.3, bodyDur: 0.14, pan: -0.06 },
    clap: { freq: 900, q: 1.1, peak: 0.36, tail: 0.16, hp: 420 },
    rim: { freq: 1150, dur: 0.09, peak: 0.34, wave: "sine", bp: 1200, noise: 0.06 },
    hatClosed: { hp: 6200, dur: 0.055, peak: 0.75, pan: 0.34 },
    hatOpen: { hp: 6000, dur: 0.36, peak: 0.75, pan: 0.36 },
    tom: { gain: 0.3, dur: 0.5, drop: 0.24, noise: 0.07 },
    tomBases: [160, 128, 100],
    shaker: { freq: 5600, q: 1.3, peak: 0.55, attack: 0.014, dur: 0.09 },
    crash: { peak: 0.52, dur: 2.2, hp: 3800, lp: 11000, attack: 0.02 },
    chime: [[1, 0.55, 1], [2.0, 0.3, 0.8], [3.0, 0.13, 0.6], [5.4, 0.08, 0.42], [8.05, 0.04, 0.26]],
    air: { freq: 3800, q: 0.45, peak: 1.75, lfo: 0.06, depth: 0.4, hp: 600 },
    drone: { peak: 0.085, cutoff: 700, q: 1.2, lfo: 0.04, depth: 0.35, layers: [{ type: "sawtooth", detune: -5, gain: 0.28 }, { type: "sawtooth", detune: 5, gain: 0.28 }, { type: "sine", gain: 0.55 }, { type: "sine", ratio: 2, gain: 0.1 }] },
    riser: { peak: 0.3, f0: 300, f1: 6000, q: 1.2, hp: 200, tone0: 130, tone1: 520, toneGain: 0.26 },
    impact: { boom: 54, end: 28, boomGain: 0.28, noise: 0.14, splash: 0.12, dur: 1.35 },
  },
  noir: {
    // джазовые щётки/рим/тихий хэт, короткий мягкий бочковой удар
    kick: { f0: 112, f1: 46, drop: 0.1, dur: 0.32, gain: 0.36, attack: 0.005, click: 0.12, clickF: 700, drive: 0, pan: 0 },
    snare: { hp: 1500, lp: 5600, noise: 0.55, tone: 0.08, bodyF: 170, dur: 0.17, bodyDur: 0.09, pan: -0.1 },
    clap: { freq: 1150, q: 1.3, peak: 0.5, tail: 0.13, hp: 600 },
    rim: { freq: 980, dur: 0.08, peak: 0.72, wave: "sine", bp: 980, noise: 0.1 },
    hatClosed: { hp: 6600, dur: 0.048, peak: 0.5, pan: 0.32 },
    hatOpen: { hp: 6400, dur: 0.2, peak: 0.42, pan: 0.34 },
    tom: { gain: 0.3, dur: 0.34, drop: 0.16, noise: 0.08 },
    tomBases: [180, 150, 124],
    shaker: { freq: 5800, q: 1.1, peak: 0.55, attack: 0.012, dur: 0.085 },
    crash: { peak: 0.36, dur: 1.4, hp: 3600, lp: 9500, attack: 0.016 },
    chime: [[1, 0.75, 1], [2.0, 0.2, 0.72], [4.0, 0.16, 0.48], [5.4, 0.04, 0.3]],
    air: { freq: 2400, q: 0.5, peak: 0.55, lfo: 0.07, depth: 0.3, hp: 480 },
    drone: { peak: 0.075, cutoff: 800, q: 0.8, lfo: 0.04, depth: 0.25, layers: [{ type: "triangle", gain: 0.6 }, { type: "sine", gain: 0.5 }, { type: "sawtooth", gain: 0.14 }] },
    riser: { peak: 0.26, f0: 350, f1: 3600, q: 1.1, hp: 220, tone0: 155, tone1: 466, toneGain: 0.22 },
    impact: { boom: 60, end: 30, boomGain: 0.26, noise: 0.15, splash: 0.08, dur: 1.1 },
  },
  cavern: {
    // гулкие низкие томы, тяжёлая бочка, тёмные «капли»-рим, тихие хэты
    kick: { f0: 88, f1: 34, drop: 0.18, dur: 0.62, gain: 0.46, attack: 0.007, click: 0.04, clickF: 480, drive: 0, pan: 0 },
    snare: { hp: 650, lp: 4200, noise: 0.5, tone: 0.2, bodyF: 140, dur: 0.34, bodyDur: 0.16, pan: -0.04 },
    clap: { freq: 820, q: 1.1, peak: 0.42, tail: 0.2, hp: 380 },
    rim: { freq: 1550, dur: 0.11, peak: 0.42, wave: "sine", bp: 1650, noise: 0.08 },
    hatClosed: { hp: 5200, dur: 0.06, peak: 0.34, pan: 0.3 },
    hatOpen: { hp: 5200, dur: 0.34, peak: 0.34, pan: 0.32 },
    tom: { gain: 0.64, dur: 0.56, drop: 0.26, noise: 0.14 },
    tomBases: [138, 112, 88],
    shaker: { freq: 5000, q: 1.2, peak: 0.3, attack: 0.014, dur: 0.09 },
    crash: { peak: 0.42, dur: 2.3, hp: 3400, lp: 9500, attack: 0.02 },
    chime: [[1, 0.62, 1], [2.4, 0.28, 0.72], [3.9, 0.12, 0.52], [5.2, 0.06, 0.36]],
    air: { freq: 820, q: 0.55, peak: 0.95, lfo: 0.045, depth: 0.4, hp: 140 },
    drone: { peak: 0.16, cutoff: 400, q: 2.2, lfo: 0.035, depth: 0.32, layers: [{ type: "sawtooth", detune: -7, gain: 0.34 }, { type: "sawtooth", detune: 7, gain: 0.34 }, { type: "square", gain: 0.18 }, { type: "sine", gain: 0.62 }] },
    riser: { peak: 0.3, f0: 140, f1: 2400, q: 1.4, hp: 110, tone0: 92, tone1: 370, toneGain: 0.32 },
    impact: { boom: 52, end: 26, boomGain: 0.4, noise: 0.2, splash: 0.1, dur: 1.5 },
  },
  festival: {
    // яркие панч-бочка/снейр/клэп/открытый хэт, звонкая тарелка
    kick: { f0: 170, f1: 52, drop: 0.09, dur: 0.34, gain: 0.42, attack: 0.003, click: 0.42, clickF: 1100, drive: 0.4, pan: 0 },
    snare: { hp: 1500, lp: 9500, noise: 0.9, tone: 0.22, bodyF: 200, dur: 0.22, bodyDur: 0.11, pan: 0.08 },
    clap: { freq: 1500, q: 1.1, peak: 0.95, tail: 0.19, hp: 650 },
    rim: { freq: 2050, dur: 0.05, peak: 0.55, wave: "triangle", bp: 2200, noise: 0.16 },
    hatClosed: { hp: 7600, dur: 0.04, peak: 1.0, pan: 0.34 },
    hatOpen: { hp: 7000, dur: 0.28, peak: 0.95, pan: 0.34 },
    tom: { gain: 0.38, dur: 0.32, drop: 0.16, noise: 0.16 },
    tomBases: [220, 182, 148],
    shaker: { freq: 6900, q: 1.4, peak: 0.5, attack: 0.008, dur: 0.065 },
    crash: { peak: 0.6, dur: 1.8, hp: 4200, lp: 13000, attack: 0.006 },
    chime: [[1, 0.7, 1], [2.0, 0.28, 0.62], [3.0, 0.12, 0.46], [5.0, 0.05, 0.3]],
    air: { freq: 3200, q: 0.5, peak: 1.1, lfo: 0.1, depth: 0.35, hp: 700 },
    drone: { peak: 0.07, cutoff: 1000, q: 0.8, lfo: 0.06, depth: 0.25, layers: [{ type: "sawtooth", detune: -5, gain: 0.25 }, { type: "triangle", gain: 0.5 }, { type: "sine", gain: 0.5 }] },
    riser: { peak: 0.38, f0: 320, f1: 6500, q: 1.2, hp: 200, tone0: 147, tone1: 588, toneGain: 0.3 },
    impact: { boom: 68, end: 32, boomGain: 0.3, noise: 0.2, splash: 0.16, dur: 1.15 },
  },
  tundra: {
    // лёгкие редкие удары, хрустальный шейкер, воздушные тарелки
    kick: { f0: 105, f1: 42, drop: 0.13, dur: 0.44, gain: 0.34, attack: 0.006, click: 0.1, clickF: 700, drive: 0, pan: 0 },
    snare: { hp: 1800, lp: 8200, noise: 0.42, tone: 0.08, bodyF: 180, dur: 0.17, bodyDur: 0.1, pan: -0.06 },
    clap: { freq: 1300, q: 1.2, peak: 0.52, tail: 0.14, hp: 600 },
    rim: { freq: 1750, dur: 0.075, peak: 0.5, wave: "sine", bp: 1900, noise: 0.1 },
    hatClosed: { hp: 8000, dur: 0.038, peak: 0.55, pan: 0.36 },
    hatOpen: { hp: 7600, dur: 0.22, peak: 0.5, pan: 0.36 },
    tom: { gain: 0.28, dur: 0.42, drop: 0.2, noise: 0.07 },
    tomBases: [190, 158, 128],
    shaker: { freq: 6900, q: 1.2, peak: 0.65, attack: 0.012, dur: 0.075 },
    crash: { peak: 0.45, dur: 2.0, hp: 4600, lp: 12500, attack: 0.012 },
    chime: [[1, 0.62, 1], [2.0, 0.28, 0.76], [3.0, 0.14, 0.56], [4.2, 0.08, 0.4], [6.5, 0.04, 0.28]],
    air: { freq: 3600, q: 0.45, peak: 1.3, lfo: 0.055, depth: 0.36, hp: 720 },
    drone: { peak: 0.06, cutoff: 1200, q: 0.5, lfo: 0.045, depth: 0.22, layers: [{ type: "sine", gain: 0.6 }, { type: "triangle", detune: 4, gain: 0.35 }, { type: "sine", ratio: 2, gain: 0.15 }] },
    riser: { peak: 0.3, f0: 520, f1: 7200, q: 1.0, hp: 320, tone0: 247, tone1: 988, toneGain: 0.2 },
    impact: { boom: 58, end: 30, boomGain: 0.26, noise: 0.14, splash: 0.14, dur: 1.35 },
  },
  ice: {
    // «льдинки»: тонкие высокие удары, стеклянные хэты/тарелки, хрустальные колокольчики
    kick: { f0: 122, f1: 44, drop: 0.14, dur: 0.44, gain: 0.28, attack: 0.008, click: 0.14, clickF: 1400, drive: 0, pan: 0 },
    snare: { hp: 2400, lp: 10000, noise: 0.42, tone: 0.06, bodyF: 200, dur: 0.16, bodyDur: 0.09, pan: -0.08 },
    clap: { freq: 1700, q: 1.3, peak: 0.45, tail: 0.16, hp: 900 },
    rim: { freq: 2400, dur: 0.12, peak: 0.55, wave: "sine", bp: 2600, noise: 0.12 },
    hatClosed: { hp: 8600, dur: 0.04, peak: 0.6, pan: 0.36 },
    hatOpen: { hp: 8000, dur: 0.28, peak: 0.6, pan: 0.36 },
    tom: { gain: 0.26, dur: 0.42, drop: 0.2, noise: 0.07 },
    tomBases: [210, 175, 140],
    shaker: { freq: 7800, q: 1.2, peak: 0.6, attack: 0.01, dur: 0.07 },
    crash: { peak: 0.5, dur: 2.4, hp: 5000, lp: 14000, attack: 0.01 },
    chime: [[1, 0.58, 1], [2.0, 0.28, 0.8], [3.0, 0.16, 0.62], [4.2, 0.1, 0.46], [6.6, 0.06, 0.32], [9.2, 0.03, 0.2]],
    air: { freq: 4400, q: 0.4, peak: 1.35, lfo: 0.05, depth: 0.35, hp: 900 },
    drone: { peak: 0.06, cutoff: 1500, q: 0.5, lfo: 0.045, depth: 0.22, layers: [{ type: "sine", gain: 0.6 }, { type: "triangle", detune: 4, gain: 0.35 }, { type: "sine", ratio: 2, gain: 0.15 }] },
    riser: { peak: 0.3, f0: 600, f1: 8000, q: 1.0, hp: 380, tone0: 330, tone1: 1320, toneGain: 0.18 },
    impact: { boom: 58, end: 30, boomGain: 0.24, noise: 0.12, splash: 0.18, dur: 1.35 },
  },
  arcade: {
    // 8-бит: упругая бочка, резкий снейр, звонкие хэты/клэп, короткие томы
    kick: { f0: 180, f1: 55, drop: 0.07, dur: 0.26, gain: 0.44, attack: 0.003, click: 0.4, clickF: 1300, drive: 0.3, pan: 0 },
    snare: { hp: 1400, lp: 9000, noise: 0.95, tone: 0.25, bodyF: 210, dur: 0.18, bodyDur: 0.09, pan: 0.06 },
    clap: { freq: 1500, q: 1.2, peak: 0.8, tail: 0.14, hp: 650 },
    rim: { freq: 1800, dur: 0.05, peak: 0.5, wave: "square", bp: 1900, noise: 0.16 },
    hatClosed: { hp: 8000, dur: 0.03, peak: 1.05, pan: 0.34 },
    hatOpen: { hp: 7600, dur: 0.18, peak: 1.0, pan: 0.34 },
    tom: { gain: 0.3, dur: 0.24, drop: 0.12, noise: 0.14 },
    tomBases: [260, 215, 170],
    shaker: { freq: 7500, q: 1.4, peak: 0.35, attack: 0.006, dur: 0.05 },
    crash: { peak: 0.65, dur: 1.2, hp: 5000, lp: 13000, attack: 0.005 },
    chime: [[1, 0.5, 0.9], [2.0, 0.3, 0.6], [3.0, 0.2, 0.4], [4.0, 0.08, 0.28]],
    air: { freq: 3600, q: 0.6, peak: 0.6, lfo: 0.14, depth: 0.4, hp: 800 },
    drone: { peak: 0.055, cutoff: 1200, q: 1.0, lfo: 0.08, depth: 0.3, layers: [{ type: "square", gain: 0.25 }, { type: "square", detune: 8, gain: 0.2 }, { type: "triangle", gain: 0.4 }, { type: "sine", gain: 0.35 }] },
    riser: { peak: 0.3, f0: 500, f1: 7500, q: 1.5, hp: 260, tone0: 330, tone1: 1320, toneGain: 0.3 },
    impact: { boom: 70, end: 36, boomGain: 0.26, noise: 0.18, splash: 0.16, dur: 1.0 },
  },
  western: {
    // салун: деревянный рим, щётки/шейкер, мягкая бочка
    kick: { f0: 120, f1: 48, drop: 0.11, dur: 0.32, gain: 0.4, attack: 0.004, click: 0.2, clickF: 800, drive: 0, pan: 0 },
    snare: { hp: 1100, lp: 6000, noise: 0.6, tone: 0.16, bodyF: 180, dur: 0.2, bodyDur: 0.11, pan: -0.08 },
    clap: { freq: 1100, q: 1.2, peak: 0.55, tail: 0.15, hp: 500 },
    rim: { freq: 1050, dur: 0.07, peak: 0.9, wave: "sine", bp: 1100, noise: 0.12 },
    hatClosed: { hp: 6800, dur: 0.045, peak: 0.55, pan: 0.32 },
    hatOpen: { hp: 6600, dur: 0.22, peak: 0.5, pan: 0.34 },
    tom: { gain: 0.36, dur: 0.36, drop: 0.18, noise: 0.12 },
    tomBases: [190, 158, 126],
    shaker: { freq: 6000, q: 1.2, peak: 0.7, attack: 0.012, dur: 0.08 },
    crash: { peak: 0.4, dur: 1.6, hp: 3800, lp: 10000, attack: 0.014 },
    chime: [[1, 0.7, 1], [2.4, 0.22, 0.6], [3.8, 0.1, 0.42], [5.2, 0.04, 0.3]],
    air: { freq: 1800, q: 0.5, peak: 0.55, lfo: 0.07, depth: 0.3, hp: 320 },
    drone: { peak: 0.075, cutoff: 800, q: 0.8, lfo: 0.05, depth: 0.25, layers: [{ type: "triangle", gain: 0.55 }, { type: "sine", gain: 0.5 }, { type: "sawtooth", gain: 0.14 }] },
    riser: { peak: 0.28, f0: 280, f1: 4200, q: 1.1, hp: 220, tone0: 165, tone1: 495, toneGain: 0.25 },
    impact: { boom: 62, end: 32, boomGain: 0.26, noise: 0.16, splash: 0.1, dur: 1.15 },
  },
  bazaar: {
    // ручные барабаны: томы-думбеки, звонкий рим, шейкер, мягкая бочка
    kick: { f0: 100, f1: 40, drop: 0.14, dur: 0.4, gain: 0.37, attack: 0.005, click: 0.08, clickF: 560, drive: 0, pan: 0 },
    snare: { hp: 800, lp: 5000, noise: 0.5, tone: 0.3, bodyF: 220, dur: 0.2, bodyDur: 0.12, pan: -0.06 },
    clap: { freq: 1400, q: 1.3, peak: 0.5, tail: 0.16, hp: 600 },
    rim: { freq: 1200, dur: 0.06, peak: 0.95, wave: "sine", bp: 1250, noise: 0.08 },
    hatClosed: { hp: 6500, dur: 0.05, peak: 0.8, pan: 0.34 },
    hatOpen: { hp: 6400, dur: 0.24, peak: 0.55, pan: 0.34 },
    tom: { gain: 0.62, dur: 0.38, drop: 0.22, noise: 0.12 },
    tomBases: [185, 148, 112],
    shaker: { freq: 6100, q: 1.3, peak: 0.95, attack: 0.01, dur: 0.075 },
    crash: { peak: 0.5, dur: 1.8, hp: 4200, lp: 11000, attack: 0.012 },
    chime: [[1, 0.68, 1], [2.2, 0.26, 0.65], [3.1, 0.14, 0.48], [4.7, 0.08, 0.34], [6.1, 0.04, 0.24]],
    air: { freq: 1600, q: 0.6, peak: 0.6, lfo: 0.07, depth: 0.32, hp: 240 },
    drone: { peak: 0.11, cutoff: 650, q: 1.8, lfo: 0.055, depth: 0.3, layers: [{ type: "sawtooth", detune: -9, gain: 0.25 }, { type: "sawtooth", detune: 9, gain: 0.25 }, { type: "triangle", gain: 0.35 }, { type: "sine", gain: 0.5 }, { type: "sine", ratio: 1.5, gain: 0.14 }] },
    riser: { peak: 0.3, f0: 300, f1: 5200, q: 1.3, hp: 180, tone0: 165, tone1: 660, toneGain: 0.34 },
    impact: { boom: 58, end: 30, boomGain: 0.3, noise: 0.17, splash: 0.1, dur: 1.25 },
  },
  lullaby: {
    // колыбельная: самые мягкие удары, почти без клика; шкатулочные колокольчики
    kick: { f0: 96, f1: 40, drop: 0.15, dur: 0.4, gain: 0.26, attack: 0.01, click: 0.03, clickF: 420, drive: 0, pan: 0 },
    snare: { hp: 900, lp: 4200, noise: 0.3, tone: 0.06, bodyF: 160, dur: 0.2, bodyDur: 0.1, pan: -0.05 },
    clap: { freq: 1100, q: 1.4, peak: 0.32, tail: 0.14, hp: 450 },
    rim: { freq: 1400, dur: 0.09, peak: 0.4, wave: "sine", bp: 1500, noise: 0.05 },
    hatClosed: { hp: 6400, dur: 0.045, peak: 0.34, pan: 0.32 },
    hatOpen: { hp: 6200, dur: 0.24, peak: 0.34, pan: 0.34 },
    tom: { gain: 0.22, dur: 0.44, drop: 0.2, noise: 0.06 },
    tomBases: [170, 140, 112],
    shaker: { freq: 5800, q: 1.2, peak: 0.3, attack: 0.016, dur: 0.1 },
    crash: { peak: 0.22, dur: 2.0, hp: 3600, lp: 9500, attack: 0.02 },
    chime: [[1, 0.62, 1], [2.0, 0.3, 0.82], [3.0, 0.14, 0.62], [4.0, 0.08, 0.46], [5.2, 0.05, 0.34]],
    air: { freq: 2000, q: 0.5, peak: 0.7, lfo: 0.06, depth: 0.3, hp: 300 },
    drone: { peak: 0.065, cutoff: 900, q: 0.6, lfo: 0.045, depth: 0.22, layers: [{ type: "sine", gain: 0.6 }, { type: "triangle", gain: 0.4 }, { type: "sine", ratio: 2, gain: 0.1 }] },
    riser: { peak: 0.2, f0: 300, f1: 3200, q: 0.9, hp: 260, tone0: 262, tone1: 784, toneGain: 0.16 },
    impact: { boom: 52, end: 28, boomGain: 0.2, noise: 0.1, splash: 0.06, dur: 1.2 },
  },
  cyber: {
    // индастриал: жёсткая бочка с кликом и драйвом, грязный снейр, металлический рим/хэты
    kick: { f0: 210, f1: 48, drop: 0.07, dur: 0.3, gain: 0.5, attack: 0.003, click: 0.7, clickF: 1600, drive: 1.5, pan: 0 },
    snare: { hp: 1400, lp: 9500, noise: 1.0, tone: 0.32, bodyF: 210, dur: 0.24, bodyDur: 0.12, pan: 0.08 },
    clap: { freq: 1600, q: 1.1, peak: 0.9, tail: 0.2, hp: 650 },
    rim: { freq: 2500, dur: 0.045, peak: 0.7, wave: "square", bp: 2700, noise: 0.3 },
    hatClosed: { hp: 8200, dur: 0.03, peak: 1.1, pan: 0.34 },
    hatOpen: { hp: 7800, dur: 0.18, peak: 0.95, pan: 0.34 },
    tom: { gain: 0.42, dur: 0.28, drop: 0.14, noise: 0.2 },
    tomBases: [200, 160, 125],
    shaker: { freq: 7600, q: 1.4, peak: 0.55, attack: 0.006, dur: 0.055 },
    crash: { peak: 0.6, dur: 2.0, hp: 4200, lp: 13000, attack: 0.006 },
    chime: [[1, 0.5, 0.8], [2.0, 0.3, 0.55], [3.0, 0.2, 0.4], [4.6, 0.1, 0.3], [7.1, 0.06, 0.2]],
    air: { freq: 1800, q: 0.7, peak: 1.1, lfo: 0.14, depth: 0.5, hp: 260 },
    drone: { peak: 0.1, cutoff: 600, q: 2.6, lfo: 0.08, depth: 0.4, layers: [{ type: "sawtooth", detune: -12, gain: 0.34 }, { type: "sawtooth", detune: 12, gain: 0.34 }, { type: "square", gain: 0.24 }, { type: "sine", gain: 0.45 }] },
    riser: { peak: 0.4, f0: 200, f1: 7500, q: 2.0, hp: 140, tone0: 110, tone1: 880, toneGain: 0.4 },
    impact: { boom: 72, end: 34, boomGain: 0.4, noise: 0.26, splash: 0.2, dur: 1.15 },
  },
  orchestra: {
    // литавры-бочка, оркестровый снейр, большие тарелки, глубокие томы
    kick: { f0: 92, f1: 38, drop: 0.2, dur: 0.6, gain: 0.55, attack: 0.005, click: 0.12, clickF: 520, drive: 0.25, pan: 0 },
    snare: { hp: 1000, lp: 7500, noise: 0.7, tone: 0.26, bodyF: 190, dur: 0.26, bodyDur: 0.13, pan: 0.04 },
    clap: { freq: 1100, q: 1.2, peak: 0.55, tail: 0.2, hp: 500 },
    rim: { freq: 1800, dur: 0.06, peak: 0.45, wave: "triangle", bp: 1900, noise: 0.12 },
    hatClosed: { hp: 7000, dur: 0.04, peak: 0.55, pan: 0.3 },
    hatOpen: { hp: 6800, dur: 0.26, peak: 0.55, pan: 0.32 },
    tom: { gain: 0.5, dur: 0.5, drop: 0.24, noise: 0.14 },
    tomBases: [165, 132, 102],
    shaker: { freq: 5800, q: 1.2, peak: 0.3, attack: 0.014, dur: 0.085 },
    crash: { peak: 0.75, dur: 2.2, hp: 3600, lp: 12000, attack: 0.01 },
    chime: [[1, 0.66, 1], [2.0, 0.26, 0.66], [3.0, 0.14, 0.5], [4.2, 0.08, 0.36]],
    air: { freq: 2600, q: 0.5, peak: 0.8, lfo: 0.06, depth: 0.3, hp: 420 },
    drone: { peak: 0.08, cutoff: 900, q: 0.8, lfo: 0.05, depth: 0.25, layers: [{ type: "sawtooth", detune: -6, gain: 0.3 }, { type: "sawtooth", detune: 6, gain: 0.3 }, { type: "sine", gain: 0.55 }, { type: "triangle", gain: 0.3 }] },
    riser: { peak: 0.36, f0: 280, f1: 5200, q: 1.2, hp: 200, tone0: 131, tone1: 523, toneGain: 0.3 },
    impact: { boom: 66, end: 32, boomGain: 0.36, noise: 0.22, splash: 0.16, dur: 1.3 },
  },
}

// ─────────────────── Процедурные one-shot буферы ───────────────────
//
// Узкое место офлайн-рендера в Chromium — не сам звук, а количество и
// сложность узлов на голос: каждый фильтр/осциллятор/огибающая на событие
// стоит миллисекунды процессорного времени на длинном рендере. Поэтому
// «атомарные» голоса (барабаны, короткие бас/арп/лид-ноты, пэды, атмосфера)
// один раз синтезируются в AudioBuffer'ы (тем же кодом Web Audio-синтеза) и
// затем каждый событие — это один AudioBufferSourceNode + gain.
//
// Буферы генерируются кодом в браузере (никаких внешних сэмплов), кэшируются
// по (стиль, sampleRate, параметры ноты) и переиспользуются живым движком и
// экспортом. При отсутствии OfflineAudioContext движок откатывается на
// исходный потоковый Web Audio-синтез (useSamples=false).

const SAMPLE_CACHE = new Map()
const SAMPLE_CACHE_MAX_BYTES = 96 * 1024 * 1024
let sampleCacheBytes = 0

function sampleCacheGet(key) {
  const entry = SAMPLE_CACHE.get(key)
  if (!entry) return null
  SAMPLE_CACHE.delete(key)
  SAMPLE_CACHE.set(key, entry) // LRU: свежие — в конце
  return entry.buffer
}

function sampleCachePut(key, buffer) {
  const bytes = buffer.length * buffer.numberOfChannels * 4 + 256
  const old = SAMPLE_CACHE.get(key)
  if (old) {
    sampleCacheBytes -= old.bytes
    SAMPLE_CACHE.delete(key)
  }
  SAMPLE_CACHE.set(key, { buffer, bytes })
  sampleCacheBytes += bytes
  while (sampleCacheBytes > SAMPLE_CACHE_MAX_BYTES && SAMPLE_CACHE.size > 1) {
    const oldestKey = SAMPLE_CACHE.keys().next().value
    const entry = SAMPLE_CACHE.get(oldestKey)
    SAMPLE_CACHE.delete(oldestKey)
    sampleCacheBytes -= entry.bytes
  }
  return buffer
}

/** Округление длительности к шагу (сек), чтобы вариантов буферов было мало. */
function quantizeSeconds(value, step) {
  return Math.round(value / step) * step
}

/** Идентификатор барабанного one-shot'а; у тома три высоты (по хэшу события). */
function drumSampleId(event) {
  if (event.drum !== "tom") return event.drum
  const h = hash01(Math.round(event.beat * 480) * 31 + 101)
  return "tom:" + Math.min(2, Math.floor(h * 3))
}

/** Найти beat, дающий нужную высоту тома (для рендера буфера). */
function tomBeatForVariant(variant) {
  for (let step = 0; step < 8192; step += 1) {
    const beat = step * 0.25
    const h = hash01(Math.round(beat * 480) * 31 + 101)
    if (Math.min(2, Math.floor(h * 3)) === variant) return beat
  }
  return 0
}

/** Максимальная длительность аккорда в долях (для «длинного» pad-буфера). */
function padMaxHold(score) {
  const spb = 60 / score.bpm
  let maxHold = 0.5
  for (const event of score.events) {
    if (event.kind !== "note" || event.track !== "chords") continue
    const hasMidi = Array.isArray(event.midi) ? event.midi.length > 0 : event.midi != null
    if (!hasMidi) continue
    maxHold = Math.max(maxHold, clamp(Number(event.dur) * spb, 0.05, 24))
  }
  return maxHold
}

/**
 * Длина pad-буфера: максимальный hold + release + запас. Пэд-буфер содержит
 * атаку, спад и sustain без release; release применяется при воспроизведении
 * автоматизацией gain — так один буфер на (стиль, midi) обслуживает любые
 * длительности аккордов.
 */
function padBufferHold(score) {
  return quantizeSeconds(padMaxHold(score) + PAD_CONFIG[score.style].release + 0.12, 0.05)
}

/**
 * Спецификация буфера для одного события (или одной ноты аккорда).
 * Одинаково используется при подготовке кэша и при планировании.
 */
function sampleSpecFor(event, style, spb, sr, padHold, midiOverride) {
  if (event.kind === "drum") {
    // v2.9: перкуссия — отдельная шина perc и свои one-shot буферы.
    if (event.track === "perc") {
      return { key: `q|${style}|${sr}|${event.drum}`, family: "perc", id: event.drum, track: "perc" }
    }
    const id = drumSampleId(event)
    return { key: `d|${style}|${sr}|${id}`, family: "drum", id, track: "drums" }
  }
  if (event.kind === "fx") {
    switch (event.fx) {
      case "chime": {
        const midi = Number.isFinite(Number(event.midi)) ? Number(event.midi) : 76
        const total = Math.max(
          1.3,
          Math.min(3.0, quantizeSeconds(Math.max(1.3, (Number(event.dur) > 0 ? Number(event.dur) : 2) * spb + 0.6), 0.02)),
        )
        return { key: `x|${style}|${sr}|chime|${midi}|${total}`, family: "chime", midi, total, track: "texture" }
      }
      case "air": {
        const hold = clamp(quantizeSeconds(clamp((Number(event.dur) || 4) * spb, 0.8, 40), 0.05), 0.05, 40)
        return { key: `x|${style}|${sr}|air|${hold}`, family: "air", hold, track: "texture" }
      }
      case "drone": {
        const midi = Number.isFinite(Number(event.midi)) ? Number(event.midi) : 45
        const hold = clamp(quantizeSeconds(clamp((Number(event.dur) || 8) * spb, 1.0, 60), 0.05), 0.05, 60)
        return { key: `x|${style}|${sr}|drone|${midi}|${hold}`, family: "drone", midi, hold, track: "texture" }
      }
      case "riser": {
        const hold = clamp(quantizeSeconds(clamp((Number(event.dur) || 4) * spb, 0.6, 16), 0.02), 0.02, 16)
        return { key: `x|${style}|${sr}|riser|${hold}`, family: "riser", hold, track: event.track === "fx" ? "fx" : "texture" }
      }
      case "impact":
        return { key: `x|${style}|${sr}|impact`, family: "impact", track: event.track === "fx" ? "fx" : "texture" }
      case "reverse": {
        const hold = clamp(quantizeSeconds(clamp((Number(event.dur) || 2) * spb, 0.3, 8), 0.02), 0.02, 8)
        return { key: `x|${style}|${sr}|reverse|${hold}`, family: "reverse", hold, track: "fx" }
      }
      case "downlift": {
        const hold = clamp(quantizeSeconds(clamp((Number(event.dur) || 2) * spb, 0.4, 8), 0.02), 0.02, 8)
        return { key: `x|${style}|${sr}|downlift|${hold}`, family: "downlift", hold, track: "fx" }
      }
      default:
        return null
    }
  }
  if (event.kind !== "note") return null
  const track = event.track
  if (track === "chords") {
    if (!Number.isFinite(midiOverride)) return null
    return { key: `c|${style}|${sr}|${midiOverride}|${padHold}`, family: "chords", midi: midiOverride, hold: padHold, track: "chords" }
  }
  if (track === "keys") {
    if (!Number.isFinite(midiOverride)) return null
    const hold = clamp(quantizeSeconds(clamp(Number(event.dur) * spb, 0.05, 8), 0.05), 0.05, 8)
    return { key: `k|${style}|${sr}|${midiOverride}|${hold}`, family: "keys", midi: midiOverride, hold, track: "keys" }
  }
  const midi = midiOverride !== undefined ? midiOverride : Number(event.midi)
  if (!Number.isFinite(midi)) return null
  if (track === "bass") {
    const hold = clamp(quantizeSeconds(clamp(Number(event.dur) * spb, 0.05, 12), 0.05), 0.05, 12)
    return { key: `b|${style}|${sr}|${midi}|${hold}`, family: "bass", midi, hold, track: "bass" }
  }
  if (track === "arp") {
    const hold = Math.min(
      clamp(quantizeSeconds(clamp(Number(event.dur) * spb, 0.04, 6), 0.02), 0.02, 6),
      ARP_CONFIG[style].maxHold,
    )
    return { key: `a|${style}|${sr}|${midi}|${hold}`, family: "arp", midi, hold, track: "arp" }
  }
  if (track === "melody") {
    const hold = clamp(quantizeSeconds(clamp(Number(event.dur) * spb, 0.05, 12), 0.05), 0.05, 12)
    return { key: `m|${style}|${sr}|${midi}|${hold}`, family: "lead", midi, hold, track: "melody" }
  }
  return null
}

/** Все буферы, нужные для партитуры (Map: key → job). */
function collectSampleJobs(score, sampleRate) {
  const style = score.style
  const spb = 60 / score.bpm
  const padHold = padBufferHold(score)
  const jobs = new Map()
  const add = (spec) => {
    if (spec && !jobs.has(spec.key)) jobs.set(spec.key, { ...spec, style, spb })
  }
  for (const event of score.events) {
    if (event.kind === "note" && (event.track === "chords" || event.track === "keys")) {
      const midis = Array.isArray(event.midi) ? event.midi : [event.midi]
      for (const midi of midis) add(sampleSpecFor(event, style, spb, sampleRate, padHold, Number(midi)))
    } else {
      add(sampleSpecFor(event, style, spb, sampleRate, padHold))
    }
  }
  return jobs
}

/** Длительность и число каналов буфера для job'а. */
function sampleRenderSpec(style, job) {
  switch (job.family) {
    case "drum": {
      const seconds = { kick: 0.62, snare: 0.55, clap: 0.48, rim: 0.2, hat: 0.16, openhat: 0.55, shaker: 0.25, crash: 2.35 }
      const base = job.id.startsWith("tom") ? "tom" : job.id
      return { channels: 2, seconds: seconds[base] ?? 0.62 }
    }
    case "perc": {
      const seconds = { conga: 0.5, bongo: 0.4, tambourine: 0.55, clave: 0.16, woodblock: 0.18 }
      return { channels: 2, seconds: seconds[job.id] ?? 0.45 }
    }
    case "keys":
      return { channels: 2, seconds: job.hold + KEYS_CONFIG[style].release + 0.18 }
    case "chords":
      return { channels: 2, seconds: job.hold + 0.2 }
    case "bass":
      return { channels: 1, seconds: job.hold + BASS_CONFIG[style].release + 0.14 }
    case "arp":
      return { channels: 2, seconds: job.hold + ARP_CONFIG[style].release + 0.12 }
    case "lead":
      return { channels: 1, seconds: job.hold + LEAD_CONFIG[style].release + 0.18 }
    case "chime":
      return { channels: 2, seconds: job.total + 0.15 }
    case "air": {
      const release = Math.min(job.hold * 0.3, 1.5)
      return { channels: 2, seconds: job.hold + release + 0.2 }
    }
    case "drone": {
      const release = Math.min(job.hold * 0.35, 2.0)
      return { channels: 2, seconds: job.hold + release + 0.2 }
    }
    case "riser":
      return { channels: 1, seconds: job.hold + 0.32 }
    case "impact":
      return { channels: 1, seconds: 1.45 }
    case "reverse":
      return { channels: 2, seconds: job.hold + 0.3 }
    case "downlift":
      return { channels: 2, seconds: job.hold + 0.34 }
    default:
      return null
  }
}

/**
 * Разреженный импульс эха для ConvolverNode: 6 затухающих откликов,
 * чередующих левый/правый канал (пинг-понг): delayTime, 2*delayTime, …
 * с амплитудами 1, feedback, feedback², …
 *
 * Почему свёртка, а не DelayNode-цепочка: в Chromium DelayNode-циклы и
 * длинные цепочки задержек в OfflineAudioContext периодически дают
 * недетерминированный результат (в переиспользованной памяти звена задержки
 * оказывается «мусор» — лишнее эхо). Свёртка с фиксированным импульсом
 * линейна, детерминирована и дешевле по числу узлов.
 */
function makeEchoImpulse(ctx, delayCfg, spb) {
  const delayTime = clamp(delayCfg.beats * spb, 0.05, 1.9)
  const taps = 6
  const sr = ctx.sampleRate
  const length = Math.max(1, Math.ceil((taps * delayTime + 0.06) * sr))
  const buffer = ctx.createBuffer(2, length, sr)
  const left = buffer.getChannelData(0)
  const right = buffer.getChannelData(1)
  for (let k = 0; k < taps; k += 1) {
    const index = Math.round((k + 1) * delayTime * sr)
    if (index >= length) continue
    const amp = delayCfg.feedback ** k
    if (k % 2 === 0) left[index] += amp
    else right[index] += amp
  }
  return buffer
}

// ───────────────────────── Движок ─────────────────────────

export class DawEngine {
  /**
   * @param {{ onEnded?: () => void, onError?: (error: Error) => void }} [callbacks]
   */
  constructor(callbacks = {}) {
    const options = callbacks && typeof callbacks === "object" ? callbacks : {}
    this.onEnded = typeof options.onEnded === "function" ? options.onEnded : null
    this.onError = typeof options.onError === "function" ? options.onError : null

    this._ctx = null
    this._graph = null
    this._score = null
    // Партитура, которой реально соответствует текущий играющий таймлайн
    // (нужна, если seek() пришёл, пока sync() ещё готовит буферы новой партитуры).
    this._playbackScore = null
    this._mix = normalizeMix()
    this._loop = false
    this._state = "stopped" // stopped | playing | paused

    this._events = []
    this._totalBeats = 0
    this._secPerBeat = 0.6
    this._originTime = 0
    this._originBeat = 0
    this._displayBase = 0
    this._stopAbsBeat = 0
    this._cursorPass = 0
    this._cursorIndex = 0
    this._position = 0

    this._timer = null
    this._playToken = 0
    this._syncToken = 0
    this._cleanupTimers = new Set()
    this._bufferCache = new Map()
    this._errorReported = false
  }

  // ── Публичные геттеры ──

  /** Есть ли в окружении живой AudioContext (контекст при этом не создаётся). */
  get supported() {
    return typeof window !== "undefined" && Boolean(window.AudioContext || window.webkitAudioContext)
  }

  get isPlaying() {
    return this._state === "playing"
  }

  get isPaused() {
    return this._state === "paused"
  }

  get isLooping() {
    return this._loop
  }

  // ── Транспорт ──

  /**
   * Запуск с 0 / продолжение с паузы. Создаёт/возобновляет AudioContext
   * (вызывать из пользовательского жеста). Если уже играет — просто
   * применяет новый mix, не перезапуская звук.
   */
  async play(score, mix) {
    if (score !== undefined && score !== null) this._score = normalizeScore(score)
    if (mix !== undefined) this._mix = normalizeMix(mix)
    if (!this._score) {
      throw new Error("Нечего воспроизводить: сначала передайте партитуру (score).")
    }
    if (this._state === "playing") {
      this._applyMixToGraph()
      return
    }
    if (!this.supported) {
      throw new Error("Web Audio не поддерживается этим браузером: воспроизведение невозможно.")
    }
    const token = ++this._playToken
    const ctx = this._ensureContext()
    if (ctx.state === "suspended") {
      try {
        await ctx.resume()
      } catch (err) {
        throw new Error(
          "Не удалось запустить звук: " + (err?.message || "браузер отклонил запуск аудиоконтекста. Нажмите «Слушать» ещё раз."),
        )
      }
    }
    // Пока ждали resume(), могли нажать pause/stop/dispose или запустить play повторно.
    if (token !== this._playToken) return
    if (this._state === "playing") return

    // Процедурные one-shot'ы готовятся заранее (синтез в AudioBuffer'ы, кэш).
    // Первый запуск для стиля/темпа может занять ~0.3–1 с; дальше — мгновенно.
    let useSamples = false
    try {
      useSamples = await this._prepareSamples(this._score, ctx.sampleRate)
    } catch {
      useSamples = false
    }
    if (token !== this._playToken) return
    if (this._state === "playing") return

    // Старт с сохранённой позиции: после pause(), а также после seek() в stopped.
    // В обычном stopped (после stop()/onEnded) _position === 0 — поведение v1 сохранено.
    let startBeat = Number.isFinite(this._position) ? this._position : 0
    if (!Number.isFinite(startBeat) || startBeat < 0 || startBeat >= this._score.totalBeats) startBeat = 0
    this._errorReported = false
    this._startPlayback(startBeat, PREROLL_SEC, useSamples)
  }

  /** Пауза: запоминает позицию, плавно гасит голоса, останавливает таймер. */
  pause() {
    this._playToken += 1
    this._syncToken += 1
    if (this._state !== "playing") return
    const ctx = this._ctx
    const pos = this.getPosition()
    const graph = this._graph
    this._position = clamp(pos, 0, this._totalBeats || 0)
    this._state = "paused"
    this._clearTimer()
    this._graph = null
    if (ctx && graph) {
      try {
        this._retireGraph(graph, PAUSE_FADE_SEC, ctx.currentTime)
      } catch {
        /* пауза не должна бросать */
      }
    }
  }

  /** Стоп: позиция 0, голоса гаснут, состояние stopped. Идемпотентен. */
  stop() {
    this._playToken += 1
    this._syncToken += 1
    this._clearTimer()
    const ctx = this._ctx
    const graph = this._graph
    this._graph = null
    if (ctx && graph) {
      try {
        this._retireGraph(graph, STOP_FADE_SEC, ctx.currentTime)
      } catch {
        /* стоп не должен бросать */
      }
    }
    this._state = "stopped"
    this._position = 0
    this._originTime = 0
    this._originBeat = 0
    this._displayBase = 0
    this._stopAbsBeat = 0
    this._cursorPass = 0
    this._cursorIndex = 0
  }

  /**
   * Синхронизация с новой партитурой/миксом.
   *  • играет → запоминает текущую музыкальную позицию по старому темпу,
   *    плавно гасит старые голоса (~45 мс) и запускает новую партитуру с той же
   *    позиции (BPM/структура/стиль могут измениться);
   *  • пауза → обновляет и зажимает позицию к новой длине;
   *  • стоп → просто запоминает партитуру/микс.
   */
  async sync(score, mix) {
    if (score !== undefined && score !== null) this._score = normalizeScore(score)
    if (mix !== undefined) this._mix = normalizeMix(mix)
    const newScore = this._score
    if (!newScore) return
    const total = newScore.totalBeats
    const token = ++this._syncToken

    if (this._state === "playing" && this._ctx && this._graph) {
      // Готовим one-shot буферы для новых длительностей/стиля. Старый звук в
      // это время продолжает играть; позицию считаем уже после подготовки,
      // чтобы перезапуск был музыкально непрерывным.
      let useSamples = false
      try {
        useSamples = await this._prepareSamples(newScore, this._ctx.sampleRate)
      } catch {
        useSamples = false
      }
      if (token !== this._syncToken) return
      if (this._state !== "playing" || !this._ctx || !this._graph) return
      const ctx = this._ctx
      const now = ctx.currentTime
      const oldSpb = this._secPerBeat
      const oldTotal = this._totalBeats
      const oldRaw = this._originBeat + (now - this._originTime) / oldSpb
      const oldPos = this._loop ? ((oldRaw % oldTotal) + oldTotal) % oldTotal : clamp(oldRaw, 0, oldTotal)
      const restartAt = now + SYNC_FADE_SEC + 0.012
      let nextPos = oldPos + (restartAt - now) / oldSpb
      if (this._loop) nextPos = ((nextPos % oldTotal) + oldTotal) % oldTotal
      if (!(nextPos >= 0) || !(nextPos < total)) {
        nextPos = this._loop && total > 0 ? (((nextPos % total) + total) % total) : 0
      }
      if (!(nextPos >= 0) || nextPos >= total) nextPos = 0

      // Сначала строим новый граф: если что-то упадёт, старый звук не пострадает.
      const newGraph = this._buildGraph(ctx, newScore, this._mix, { offline: false, useSamples })
      const oldGraph = this._graph
      this._events = newScore.events
      this._totalBeats = total
      this._secPerBeat = 60 / newScore.bpm
      this._originTime = restartAt
      this._originBeat = nextPos
      this._displayBase = 0
      this._stopAbsBeat = total
      this._cursorPass = 0
      this._cursorIndex = this._firstEventAtOrAfter(nextPos)
      this._graph = newGraph
      this._playbackScore = newScore
      this._errorReported = false
      this._retireGraph(oldGraph, SYNC_FADE_SEC, now)
      this._state = "playing"
      if (!this._timer) this._timer = setInterval(() => this._tick(), TIMER_MS)
      this._tick()
      return
    }

    // Пауза/стоп: подготовим буферы (чтобы resume/play был быстрым), затем
    // обновим/зажмём позицию. Если за время подготовки состояние изменилось —
    // более свежий вызов (play/pause/stop/sync) уже всё сделал.
    if (this._state === "paused" && this._ctx && this._ctx.state !== "closed") {
      try {
        await this._prepareSamples(newScore, this._ctx.sampleRate)
      } catch {
        /* не критично: play() повторит подготовку или откатится на синтез */
      }
      if (token !== this._syncToken) return
    }
    if (this._state === "paused") {
      this._position = clamp(this._position, 0, total)
    } else if (this._state === "stopped") {
      // Позиция из seek() в остановленном движке сохраняется и зажимается к
      // новой длине; если она вышла за конец (или == total) — сбрасываем в 0.
      const pos = Number.isFinite(this._position) ? this._position : 0
      this._position = pos > 0 && pos < total ? pos : 0
    }
  }

  /** Живое обновление микса (громкости дорожек, M/S, мастер) без рестарта. */
  setMix(mix) {
    this._mix = normalizeMix(mix)
    this._applyMixToGraph()
  }

  /** Включение/выключение цикла на лету. */
  setLoop(value) {
    const next = Boolean(value)
    if (next === this._loop) return
    this._loop = next
    if (this._state !== "playing" || !this._ctx || !this._graph) return
    const ctx = this._ctx
    const graph = this._graph
    const now = ctx.currentTime
    const total = this._totalBeats
    if (total <= 0) return

    if (!next) {
      const raw = this._originBeat + (now - this._originTime) / this._secPerBeat
      const pass = Math.max(0, Math.floor(raw / total))
      const base = pass * total
      this._displayBase = base
      this._stopAbsBeat = base + total
      // Всё, что уже запланировано в следующих проходах, глушим (текущий проход дозвучивает).
      const boundaryTime = this._originTime + (base + total - this._originBeat) * this._secPerBeat
      this._cancelVoicesFrom(graph, boundaryTime - 0.002, now)
      if (this._cursorPass > pass) {
        this._cursorPass = pass + 1
        this._cursorIndex = 0
      }
    } else {
      this._displayBase = 0
      this._stopAbsBeat = 0
      // курсор уже указывает на следующий проход (после выключения цикла) —
      // планировщик подхватит его, как только тот попадёт в окно lookahead
    }
  }

  /**
   * Текущая позиция в долях (0..totalBeats).
   *  • playing — из ctx.currentTime (в цикле оборачивается);
   *  • paused — сохранённая позиция;
   *  • stopped — _position: 0 после stop()/onEnded, либо target после seek().
   */
  getPosition() {
    // В stopped/paused ориентируемся на актуальную партитуру (после sync она
    // могла измениться, а _totalBeats обновится только при следующем play).
    const scoreTotal = this._score && Number.isFinite(this._score.totalBeats) ? this._score.totalBeats : 0
    const total = this._state === "playing"
      ? (this._totalBeats || scoreTotal)
      : (scoreTotal || this._totalBeats || 0)
    if (this._state === "playing" && this._ctx) {
      if (total <= 0) return 0
      const raw = this._originBeat + (this._ctx.currentTime - this._originTime) / this._secPerBeat
      if (this._loop) {
        if (raw <= 0) return 0
        const wrapped = raw % total
        return wrapped < 0 ? wrapped + total : wrapped
      }
      return clamp(raw - this._displayBase, 0, total)
    }
    if (this._state === "paused") return clamp(this._position, 0, total)
    const stoppedPos = Number.isFinite(this._position) ? this._position : 0
    return clamp(stoppedPos, 0, total)
  }

  /**
   * Переставляет считывающую головку (позиция в долях).
   *  • нет партитуры / нечисловой аргумент → no-op;
   *  • playing → плавно гасит текущий граф и перезапускает партитуру с target
   *    (остаётся playing, loop сохраняется, onEnded не вызывается);
   *  • paused → запоминает позицию (остаётся paused);
   *  • stopped → запоминает позицию (остаётся stopped; getPosition() вернёт
   *    target, следующий play() стартует с неё).
   * Значение зажимается в 0..totalBeats; target == totalBeats: в паузе/стопе
   * play() начнёт с 0, при игре без цикла трек завершится (onEnded).
   */
  seek(beat) {
    // Актуальная партитура: _score обновляется в начале sync() (ещё до async-
    // подготовки буферов). Если sync() в полёте, seek должен играть уже НОВУЮ
    // партитуру/стиль, а не старый _playbackScore. В обычном состоянии
    // _score === _playbackScore.
    const activeScore = this._state === "playing" ? (this._score || this._playbackScore) : this._score
    if (!activeScore) return
    let raw = NaN
    if (typeof beat === "number") raw = beat
    else if (typeof beat === "string" && beat.trim() !== "") raw = Number(beat)
    if (!Number.isFinite(raw)) return

    const target = clamp(raw, 0, activeScore.totalBeats)

    if (this._state === "playing" && this._ctx && this._graph) {
      // Играем: перезапуск с target на актуальной партитуре (activeScore).
      // Незавершённый sync() отменяем: его отложенное применение уже не нужно —
      // мы только что применили его партитуру/микс синхронно (через _startPlayback).
      this._syncToken += 1
      this._position = target
      this._errorReported = false
      // Буферы новой партитуры могли ещё не успеть подготовиться (pending sync).
      // Если всех нет в кэше — стартуем на потоковом Web Audio-синтезе (тот же
      // стиль/тембр/микс), не дожидаясь async-подготовки; позже sync/seek/play
      // снова пойдут по буферному пути, когда они уже готовы.
      let useSamples = false
      try {
        useSamples = this._samplesAvailable(activeScore, this._ctx.sampleRate)
      } catch {
        useSamples = false
      }
      this._startPlayback(target, PREROLL_SEC, useSamples, activeScore)
      return
    }

    // paused / stopped — только запоминаем позицию; состояние не меняется.
    this._position = target
  }

  /**
   * Общий офлайн-рендер для WAV и MP3 (внутренний). Делает один снимок
   * партитуры/микса: те же голоса, микшер, хвост, нормализация к пику 0.9 и
   * fade-out 0.35 c. Не зависит от play-состояния и жеста, не трогает живой
   * контекст. Возвращает готовые к кодированию каналы Float32 + статистику.
   * @private
   */
  async _renderOffline(score, mix, options = {}, exportLabel = "WAV") {
    const normalized = normalizeScore(score)
    const normalizedMix = normalizeMix(mix)
    const OfflineCtor = typeof window !== "undefined"
      ? (window.OfflineAudioContext || window.webkitOfflineAudioContext)
      : null
    if (!OfflineCtor) {
      throw new Error(`Офлайн-рендер ${exportLabel} не поддерживается этим браузером: нет OfflineAudioContext.`)
    }
    if (!this.supported) {
      throw new Error(`Web Audio не поддерживается этим браузером: экспорт ${exportLabel} невозможен.`)
    }

    const tailRaw = Number(options?.tailSec)
    const tailSec = clamp(Number.isFinite(tailRaw) ? tailRaw : EXPORT_TAIL_SEC, 0.2, 8)
    const fadeRaw = Number(options?.fadeSec)
    const fadeSec = clamp(Number.isFinite(fadeRaw) ? fadeRaw : EXPORT_FADE_SEC, 0, 2)
    const peakRaw = Number(options?.peak)
    const targetPeak = clamp(Number.isFinite(peakRaw) ? peakRaw : EXPORT_PEAK, 0.05, 1)

    const musicSec = normalized.totalBeats * 60 / normalized.bpm
    const wantedSec = musicSec + tailSec

    let offlineCtx = null
    let lastError = null
    for (const sampleRate of [44100, 48000]) {
      try {
        const frames = Math.max(1, Math.ceil(wantedSec * sampleRate))
        offlineCtx = new OfflineCtor(2, frames, sampleRate)
        break
      } catch (err) {
        lastError = err
        offlineCtx = null
      }
    }
    if (!offlineCtx) {
      throw new Error(
        `Не удалось создать OfflineAudioContext для экспорта ${exportLabel}: ` +
          (lastError?.message || "браузер отклонил создание офлайн-контекста."),
      )
    }

    let rendered
    let scheduled = false
    try {
      // Сначала one-shot буферы (кэш; при повторном экспорте того же трека —
      // мгновенно), затем граф и планирование всех событий заранее.
      let useSamples = false
      try {
        useSamples = await this._prepareSamples(normalized, offlineCtx.sampleRate)
      } catch {
        useSamples = false
      }
      if (options && options.forceSynth === true) useSamples = false
      const graph = this._buildGraph(offlineCtx, normalized, normalizedMix, { offline: true, useSamples })
      const spb = graph.spb
      for (const event of normalized.events) {
        const when = Math.max(0, event.beat * spb)
        this._scheduleEvent(offlineCtx, graph, event, when)
      }
      scheduled = true
      rendered = await offlineCtx.startRendering()
    } catch (err) {
      if (err instanceof Error && /OfflineAudioContext|рендер/i.test(err.message)) throw err
      throw new Error(`Не удалось выполнить офлайн-рендер ${exportLabel}: ` + (err?.message || "неизвестная ошибка."))
    } finally {
      if (!scheduled) {
        try {
          if (typeof offlineCtx.close === "function") offlineCtx.close().catch?.(() => {})
        } catch {
          /* ignore */
        }
      }
    }

    if (!rendered || typeof rendered.length !== "number" || rendered.length <= 0) {
      throw new Error(`Офлайн-рендер ${exportLabel} не вернул аудиоданные.`)
    }
    const sampleRate = rendered.sampleRate
    const readChannel = (index) => {
      const out = new Float32Array(rendered.length)
      if (typeof rendered.copyFromChannel === "function") {
        try {
          rendered.copyFromChannel(out, index)
          return out
        } catch {
          /* fallback ниже */
        }
      }
      out.set(rendered.getChannelData(index))
      return out
    }
    let left
    let right
    try {
      left = readChannel(0)
      right = readChannel(1)
    } catch (err) {
      throw new Error("Не удалось прочитать результат офлайн-рендера: " + (err?.message || "ошибка буфера."))
    }

    const finalized = finalizeChannels([left, right], sampleRate, { peak: targetPeak, fadeSec })
    return {
      durationSec: rendered.duration,
      sampleRate,
      channels: finalized.channels,
      peak: finalized.peak,
      rms: finalized.rms,
      peakBeforeNormalize: finalized.peakBeforeNormalize,
      rmsBeforeNormalize: finalized.rmsBeforeNormalize,
      frames: rendered.length,
    }
  }

  /**
   * Офлайн-рендер в WAV (PCM16 stereo). Не зависит от play-состояния и жеста,
   * не трогает живой контекст. Длительность = totalBeats*60/bpm + 1.9 c,
   * нормализация к пику 0.9, fade-out 0.35 c. mix.master игнорируется.
   *
   * @returns {Promise<{ blob: Blob, bytes: Uint8Array, durationSec: number, sampleRate: number,
   *   peak: number, rms: number, peakBeforeNormalize: number, rmsBeforeNormalize: number,
   *   frames: number }>}
   */
  async exportWav(score, mix, options = {}) {
    const render = await this._renderOffline(score, mix, options, "WAV")
    let bytes
    try {
      bytes = encodeWav(render.channels, render.sampleRate)
    } catch (err) {
      throw new Error("Не удалось закодировать WAV: " + (err?.message || "ошибка кодировщика."))
    }
    let blob
    try {
      blob = new Blob([bytes], { type: "audio/wav" })
    } catch (err) {
      throw new Error("Не удалось собрать WAV-файл для скачивания: " + (err?.message || "ошибка Blob."))
    }
    return {
      blob,
      bytes,
      durationSec: render.durationSec,
      sampleRate: render.sampleRate,
      peak: render.peak,
      rms: render.rms,
      peakBeforeNormalize: render.peakBeforeNormalize,
      rmsBeforeNormalize: render.rmsBeforeNormalize,
      frames: render.frames,
    }
  }

  /**
   * Офлайн-рендер в MP3 (MPEG-1 Layer III, CBR, stereo 44.1 кГц) через
   * вендорный lamejs. Тот же рендер/микс/нормализация/fade, что у exportWav:
   * оба формата строятся из одного снимка score/mix (вызывающий код передаёт
   * один и тот же снимок). Не зависит от play-состояния и жеста.
   *
   * @param {object} score
   * @param {object} mix
   * @param {{ bitrate?: number, tailSec?: number, fadeSec?: number, peak?: number }} [options]
   *        bitrate: 128/192/256/320 кбит/с (по умолчанию 192; зажимается/округляется).
   * @returns {Promise<{ blob: Blob, bytes: Uint8Array, durationSec: number, sampleRate: number,
   *   bitrate: number, channels: 2, peak: number, rms: number,
   *   peakBeforeNormalize: number, rmsBeforeNormalize: number, frames: number }>}
   */
  async exportMp3(score, mix, options = {}) {
    const opts = options && typeof options === "object" ? options : {}
    const bitrate = normalizeMp3Bitrate(opts.bitrate)
    const render = await this._renderOffline(score, mix, opts, "MP3")
    let encoded
    try {
      encoded = await encodeMp3(render.channels, render.sampleRate, { bitrate })
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      // Сообщения encodeMp3 уже на русском — не оборачиваем дважды.
      if (/[А-Яа-яЁё]/.test(error.message)) throw error
      throw new Error("Не удалось закодировать MP3: " + error.message)
    }
    return {
      blob: encoded.blob,
      bytes: encoded.bytes,
      durationSec: render.durationSec,
      sampleRate: render.sampleRate,
      bitrate: encoded.bitrate,
      channels: 2,
      peak: render.peak,
      rms: render.rms,
      peakBeforeNormalize: render.peakBeforeNormalize,
      rmsBeforeNormalize: render.rmsBeforeNormalize,
      frames: render.frames,
    }
  }

  /**
   * Офлайн-рендер в lossless FLAC (16 бит, stereo 44.1 кГц) через вендорный
   * @audio/encode-flac (libFLAC WASM). Тот же _renderOffline, что у WAV/MP3:
   * одинаковый PCM, микшер, хвост, нормализация к пику 0.90 и fade-out 0.35 c.
   * PCM-сэмплы квантуются как в WAV-энкодере — декодированный FLAC побитно
   * совпадает с PCM-данными WAV из тех же Float32-каналов (одного рендера).
   * Два отдельных экспорта (WAV и FLAC) — два независимых офлайн-рендера:
   * из-за float-флуктуаций Chrome их PCM может отличаться на ≤1 LSB (WAV↔WAV
   * тоже; замер на 21.1 c: WAV#1↔WAV#2 — 848 из 1 861 020 сэмплов, WAV↔FLAC —
   * 1032, одинаковые каналы → 0). На lossless-кодирование это не влияет.
   *
   * Не зависит от play-состояния и жеста. LAME/FLAC WASM грузятся динамически
   * только при первом вызове.
   *
   * @param {object} score
   * @param {object} mix
   * @param {{ compression?: number, tailSec?: number, fadeSec?: number, peak?: number }} [options]
   *        compression: 0..8 (0 — быстрее/больше, 8 — максимальное сжатие; по умолчанию 5).
   * @returns {Promise<{ blob: Blob, bytes: Uint8Array, durationSec: number, sampleRate: number,
   *   channels: 2, compression: number, peak: number, rms: number,
   *   peakBeforeNormalize: number, rmsBeforeNormalize: number, frames: number }>}
   */
  async exportFlac(score, mix, options = {}) {
    const opts = options && typeof options === "object" ? options : {}
    const compression = normalizeFlacCompression(opts.compression)
    const render = await this._renderOffline(score, mix, opts, "FLAC")
    let encoded
    try {
      encoded = await encodeFlac(render.channels, render.sampleRate, { compression })
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      // Сообщения encodeFlac уже на русском — не оборачиваем дважды.
      if (/[А-Яа-яЁё]/.test(error.message)) throw error
      throw new Error("Не удалось закодировать FLAC: " + error.message)
    }
    return {
      blob: encoded.blob,
      bytes: encoded.bytes,
      durationSec: render.durationSec,
      sampleRate: render.sampleRate,
      channels: 2,
      compression: encoded.compression,
      peak: render.peak,
      rms: render.rms,
      peakBeforeNormalize: render.peakBeforeNormalize,
      rmsBeforeNormalize: render.rmsBeforeNormalize,
      frames: render.frames,
    }
  }

  /** Останавливает звук, чистит таймеры и закрывает контекст. Движок можно переиспользовать. */
  dispose() {
    this._playToken += 1
    this._syncToken += 1
    this._clearTimer()
    const ctx = this._ctx
    const graph = this._graph
    this._graph = null
    if (ctx && graph) {
      try {
        this._retireGraph(graph, 0.02, ctx.currentTime)
      } catch {
        /* ignore */
      }
    }
    for (const timer of this._cleanupTimers) clearTimeout(timer)
    this._cleanupTimers.clear()
    this._bufferCache.clear()
    this._ctx = null
    this._state = "stopped"
    this._position = 0
    this._originTime = 0
    this._originBeat = 0
    this._displayBase = 0
    this._stopAbsBeat = 0
    this._cursorPass = 0
    this._cursorIndex = 0
    if (ctx && ctx.state !== "closed" && typeof ctx.close === "function") {
      try {
        const closing = ctx.close()
        if (closing && typeof closing.catch === "function") closing.catch(() => {})
      } catch {
        /* ignore */
      }
    }
  }

  // ───────────────────── Внутреннее: контекст и граф ─────────────────────

  _ensureContext() {
    if (!this.supported) {
      throw new Error("Web Audio не поддерживается этим браузером: воспроизведение невозможно.")
    }
    if (!this._ctx || this._ctx.state === "closed") {
      const Ctor = window.AudioContext || window.webkitAudioContext
      let ctx = null
      try {
        ctx = new Ctor({ latencyHint: "interactive" })
      } catch (first) {
        try {
          ctx = new Ctor()
        } catch (second) {
          throw new Error("Не удалось создать аудиоконтекст: " + (second?.message || first?.message || "неизвестная ошибка"))
        }
      }
      this._ctx = ctx
      this._bufferCache.clear()
    }
    return this._ctx
  }

  _getBuffers(ctx, style, offline) {
    if (offline) {
      return {
        white: makeNoiseBuffer(ctx, "white"),
        pink: makeNoiseBuffer(ctx, "pink"),
        reverb: makeReverbBuffer(ctx, STYLE_CONFIG[style].reverb),
      }
    }
    const key = `${ctx.sampleRate}|${style}`
    let entry = this._bufferCache.get(key)
    if (!entry) {
      entry = {
        white: makeNoiseBuffer(ctx, "white"),
        pink: makeNoiseBuffer(ctx, "pink"),
        reverb: makeReverbBuffer(ctx, STYLE_CONFIG[style].reverb),
      }
      this._bufferCache.set(key, entry)
    }
    return entry
  }

  _buildFx(ctx, style, spb, buffers) {
    const cfg = STYLE_CONFIG[style]
    const nodes = []

    // Ping-pong эхо: свёртка с разреженным импульсом из 6 затухающих откликов
    // (см. makeEchoImpulse). Один ConvolverNode вместо цепочки DelayNode —
    // детерминированно и дешевле по числу узлов/автоматизации.
    const delayIn = ctx.createGain()
    delayIn.gain.value = 1
    const echo = ctx.createConvolver()
    echo.normalize = false
    echo.buffer = makeEchoImpulse(ctx, cfg.delay, spb)
    const delayTone = ctx.createBiquadFilter()
    delayTone.type = "lowpass"
    delayTone.frequency.value = cfg.delay.tone
    delayTone.Q.value = 0.5
    const delayReturn = ctx.createGain()
    delayReturn.gain.value = cfg.delay.return
    delayIn.connect(echo)
    echo.connect(delayTone)
    delayTone.connect(delayReturn)
    nodes.push(delayIn, echo, delayTone, delayReturn)

    // Свёрточный реверб: сгенерированный стерео-импульс с экспоненциальным спадом.
    const reverbIn = ctx.createGain()
    reverbIn.gain.value = 1
    const convolver = ctx.createConvolver()
    convolver.normalize = true
    convolver.buffer = buffers.reverb
    const reverbReturn = ctx.createGain()
    reverbReturn.gain.value = cfg.reverb.return
    reverbIn.connect(convolver)
    convolver.connect(reverbReturn)
    nodes.push(reverbIn, convolver, reverbReturn)

    return { delayIn, delayReturn, reverbIn, reverbReturn, nodes }
  }

  /**
   * Собирает полный граф для контекста (живого или офлайн):
   * голоса → trackGain[track] → masterIn → компрессор → лимитер → outputGain → destination.
   * Посылы на delay/reverb — пост-фейдерные (учитывают громкость и M/S дорожки).
   * Экспорт игнорирует mix.master (masterIn = MASTER_GAIN), затем нормализует пик.
   */
  _buildGraph(ctx, score, mix, { offline = false, useSamples = false } = {}) {
    const style = score.style
    const cfg = STYLE_CONFIG[style]
    const spb = 60 / score.bpm
    // Кастомный тембр: patch накладывается на мастер-шину/дороги/посылы. Без
    // customTimbre или при нейтральном patch — ровно прежний тракт (0 изменений).
    const customTimbre = normalizeCustomTimbre(score.customTimbre)
    const patch = customTimbre ? customTimbre.patch : null
    const patchActive = Boolean(patch) && !isNeutralPatch(patch)
    const trackValues = applyPatchToTrackGains(computeTrackGains(mix), patchActive ? patch : null)

    const masterIn = ctx.createGain()
    masterIn.gain.value = offline ? MASTER_GAIN : MASTER_GAIN * mix.master

    // Мягкий мастер-компрессор + страховочный лимитер.
    const compressor = ctx.createDynamicsCompressor()
    compressor.threshold.value = -18
    compressor.knee.value = 16
    compressor.ratio.value = 3.5
    compressor.attack.value = 0.006
    compressor.release.value = 0.24
    if (patchActive) {
      // punch: мягкая атака/меньше компрессии ↔ быстрая атака/сильнее компрессия.
      const punch = patch.punch ?? 0.5
      if (Math.abs(punch - 0.5) > 1e-9) {
        compressor.attack.value = punch < 0.5 ? 0.006 + ((0.5 - punch) / 0.5) * 0.024 : Math.max(0.0008, 0.006 - ((punch - 0.5) / 0.5) * 0.005)
        compressor.ratio.value = 3.5 + (punch - 0.5) * 2 * 1.5
        compressor.release.value = 0.24 - (punch - 0.5) * 2 * 0.1
      }
    }
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -5
    limiter.knee.value = 4
    limiter.ratio.value = 20
    limiter.attack.value = 0.001
    limiter.release.value = 0.09
    const outputGain = ctx.createGain()
    outputGain.gain.value = 1
    // Тональная часть патча: low-shelf (bass), lowpass + high-shelf (brightness),
    // high-shelf (shimmer). Нейтральные/отсутствующие параметры узлов не добавляют.
    const patchFilters = []
    let preComp = masterIn
    if (patchActive) {
      const bassV = patch.bass ?? 0.5
      const brightV = patch.brightness ?? 0.5
      const shimV = patch.shimmer ?? 0.5
      if (Math.abs(bassV - 0.5) > 1e-9) {
        const shelf = ctx.createBiquadFilter()
        shelf.type = "lowshelf"
        shelf.frequency.value = 140
        shelf.gain.value = (bassV - 0.5) * 2 * 10 // −10…+10 дБ
        preComp.connect(shelf)
        preComp = shelf
        patchFilters.push(shelf)
      }
      if (Math.abs(brightV - 0.5) > 1e-9) {
        if (brightV < 0.5) {
          const lp = ctx.createBiquadFilter()
          lp.type = "lowpass"
          lp.frequency.value = 900 + (brightV / 0.5) * (20000 - 900) // 900 Гц…20 кГц
          lp.Q.value = 0.6
          preComp.connect(lp)
          preComp = lp
          patchFilters.push(lp)
        }
        const hs = ctx.createBiquadFilter()
        hs.type = "highshelf"
        hs.frequency.value = 2600
        hs.gain.value = (brightV - 0.5) * 2 * 9 // −9…+9 дБ
        preComp.connect(hs)
        preComp = hs
        patchFilters.push(hs)
      }
      if (Math.abs(shimV - 0.5) > 1e-9) {
        const hs = ctx.createBiquadFilter()
        hs.type = "highshelf"
        hs.frequency.value = 6000
        hs.gain.value = (shimV - 0.5) * 2 * 6 // −6…+6 дБ
        preComp.connect(hs)
        preComp = hs
        patchFilters.push(hs)
      }
    }
    preComp.connect(compressor)
    compressor.connect(limiter)
    // drive: tanh-waveshaper после лимитера, с компенсацией громкости (0..0.5 — чисто,
    // 0.5..1 — всё грязнее; пики после нормализации остаются ≤0.9, клиппинга нет).
    let postLimiter = limiter
    if (patchActive && (patch.drive ?? 0.5) > 0.5 + 1e-9) {
      const d = ((patch.drive ?? 0.5) - 0.5) / 0.5 // 0..1
      const k = 0.5 + d * 3.5 // 0.5…4
      const n = 2049
      const curve = new Float32Array(n)
      const norm = Math.tanh(k)
      for (let i = 0; i < n; i += 1) {
        const x = (i / (n - 1)) * 2 - 1
        curve[i] = Math.tanh(k * x) / norm
      }
      const shaper = ctx.createWaveShaper()
      shaper.curve = curve
      shaper.oversample = "2x"
      const comp = ctx.createGain()
      comp.gain.value = 1 / (1 + d * 1.6)
      postLimiter.connect(shaper)
      shaper.connect(comp)
      postLimiter = comp
      patchFilters.push(shaper, comp)
    }
    postLimiter.connect(outputGain)
    outputGain.connect(ctx.destination)

    const nodes = [masterIn, compressor, limiter, outputGain]
    nodes.push(...patchFilters)
    const trackGains = {}
    const sendDelay = {}
    const sendReverb = {}
    for (const track of ENGINE_TRACKS) {
      const gain = ctx.createGain()
      gain.gain.value = trackValues[track]
      gain.connect(masterIn)
      trackGains[track] = gain
      nodes.push(gain)

      const toDelay = ctx.createGain()
      toDelay.gain.value = (cfg.sends.delay[track] ?? 0) * (patchActive ? patchSendMultiplier(track, "delay", patch) : 1)
      gain.connect(toDelay)
      sendDelay[track] = toDelay

      const toReverb = ctx.createGain()
      toReverb.gain.value = (cfg.sends.reverb[track] ?? 0) * (patchActive ? patchSendMultiplier(track, "reverb", patch) : 1)
      gain.connect(toReverb)
      sendReverb[track] = toReverb
      nodes.push(toDelay, toReverb)
    }

    const buffers = this._getBuffers(ctx, style, offline)
    const fx = this._buildFx(ctx, style, spb, buffers)
    nodes.push(...fx.nodes)
    for (const track of ENGINE_TRACKS) {
      sendDelay[track].connect(fx.delayIn)
      sendReverb[track].connect(fx.reverbIn)
    }
    fx.delayReturn.connect(masterIn)
    fx.reverbReturn.connect(masterIn)

    return {
      ctx,
      style,
      bpm: score.bpm,
      spb,
      offline,
      useSamples,
      sampleRate: ctx.sampleRate,
      padHold: padBufferHold(score),
      trackGains,
      sendDelay,
      sendReverb,
      masterIn,
      compressor,
      limiter,
      outputGain,
      customTimbre: customTimbre || null,
      patch: patchActive ? patch : null,
      nodes,
      voices: new Set(),
      buffers,
      retired: false,
    }
  }

  _applyMixToGraph() {
    const graph = this._graph
    const ctx = this._ctx
    if (!graph || !ctx) return
    const now = ctx.currentTime
    // При кастомном тембре громкости дорог масштабируются patch-профилем
    // (punch/bass/shimmer); при нейтральном/без customTimbre — как раньше.
    const values = applyPatchToTrackGains(computeTrackGains(this._mix), graph.patch || null)
    for (const track of ENGINE_TRACKS) {
      const gain = graph.trackGains[track]
      if (!gain) continue
      const target = values[track]
      safeParam(gain.gain, (param) => {
        param.cancelScheduledValues(now)
        param.setTargetAtTime(target, now, 0.018)
      })
    }
    const masterTarget = MASTER_GAIN * this._mix.master
    safeParam(graph.masterIn.gain, (param) => {
      param.cancelScheduledValues(now)
      param.setTargetAtTime(masterTarget, now, 0.018)
    })
  }

  // ───────────────────── Внутреннее: планировщик ─────────────────────

  _clearTimer() {
    if (this._timer !== null && this._timer !== undefined) {
      clearInterval(this._timer)
      this._timer = null
    }
  }

  _firstEventAtOrAfter(beat) {
    const events = this._events
    let lo = 0
    let hi = events.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (events[mid].beat < beat - 1e-9) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  _startPlayback(startBeat, delay, useSamples = false, scoreOverride = null) {
    const ctx = this._ctx
    const score = scoreOverride || this._score
    const now = ctx.currentTime

    // Старый граф (например, хвост после onEnded) аккуратно убираем.
    if (this._graph) {
      const old = this._graph
      this._graph = null
      this._retireGraph(old, 0.03, now)
    }

    const graph = this._buildGraph(ctx, score, this._mix, { offline: false, useSamples })
    this._events = score.events
    this._totalBeats = score.totalBeats
    this._secPerBeat = 60 / score.bpm
    this._originTime = now + Math.max(0, delay)
    this._originBeat = startBeat
    this._displayBase = 0
    this._stopAbsBeat = this._totalBeats
    this._cursorPass = 0
    this._cursorIndex = this._firstEventAtOrAfter(startBeat)
    this._graph = graph
    this._playbackScore = score
    this._state = "playing"
    this._position = 0
    this._errorReported = false

    this._clearTimer()
    this._timer = setInterval(() => this._tick(), TIMER_MS)
    this._tick()
  }

  _tick() {
    if (this._state !== "playing") return
    const ctx = this._ctx
    const graph = this._graph
    if (!ctx || !graph) return
    try {
      const now = ctx.currentTime
      const raw = this._originBeat + (now - this._originTime) / this._secPerBeat
      if (!this._loop && raw >= this._stopAbsBeat) {
        this._finish()
        return
      }
      this._scheduleUpTo(ctx, graph, now + LOOKAHEAD_SEC)
    } catch (err) {
      this._handleAsyncError(err)
    }
  }

  _scheduleUpTo(ctx, graph, horizonTime) {
    const events = this._events
    const total = this._totalBeats
    if (!events.length || total <= 0) return
    const spb = this._secPerBeat
    const passLimit = this._loop ? Infinity : Math.floor((this._stopAbsBeat - 1e-9) / total)
    const now = ctx.currentTime
    let guard = 0
    while (guard < 4096) {
      guard += 1
      const pass = this._cursorPass
      if (pass > passLimit) break
      if (this._cursorIndex >= events.length) {
        this._cursorPass = pass + 1
        this._cursorIndex = 0
        continue
      }
      const event = events[this._cursorIndex]
      const absBeat = pass * total + event.beat
      const when = this._originTime + (absBeat - this._originBeat) * spb
      if (when > horizonTime + 1e-6) break
      this._cursorIndex += 1
      // События, безнадёжно опоздавшие (например, после троттлинга таймера в фоне), пропускаем.
      if (when < now - 0.03) continue
      const at = Math.max(when, now + 0.001, 0)
      try {
        this._scheduleEvent(ctx, graph, event, at)
      } catch (err) {
        // Одно проблемное событие не должно ронять весь трек.
        this._reportScheduleError(err)
      }
    }
  }

  _scheduleEvent(ctx, graph, event, when) {
    const t = Math.max(0, when)
    // Быстрый путь: заранее синтезированные one-shot буферы (см. _prepareSamples).
    // Если буфера нет (например, подготовка не удалась) — откат на потоковый синтез.
    if (graph.useSamples && this._scheduleSampledEvent(ctx, graph, event, t)) return
    if (event.kind === "note") {
      switch (event.track) {
        case "bass":
          this._playBass(ctx, graph, event, t)
          return
        case "chords":
          this._playChords(ctx, graph, event, t)
          return
        case "keys":
          this._playKeys(ctx, graph, event, t)
          return
        case "arp":
          this._playArp(ctx, graph, event, t)
          return
        case "melody":
          this._playLead(ctx, graph, event, t)
          return
        default:
          return
      }
    }
    if (event.kind === "drum") {
      if (event.track === "drums") this._playDrum(ctx, graph, event, t)
      else if (event.track === "perc") this._playPerc(ctx, graph, event, t)
      return
    }
    if (event.kind === "fx") {
      if (event.track === "fx" || event.track === "texture") this._playFx(ctx, graph, event, t)
    }
  }

  // ───────────── Внутреннее: one-shot буферы и их планирование ─────────────

  /**
   * Все ли one-shot буферы для партитуры уже в кэше (при данном sampleRate)?
   * Синхронная проверка: нужна seek() во время игры, чтобы решить, можно ли
   * сразу стартовать по буферному пути или (пока pending sync готовит буферы)
   * откатиться на потоковый Web Audio-синтез.
   */
  _samplesAvailable(score, sampleRate) {
    const sr = Number(sampleRate)
    if (!Number.isFinite(sr) || sr <= 0) return false
    const jobs = collectSampleJobs(score, sr)
    for (const job of jobs.values()) {
      if (!sampleCacheGet(job.key)) return false
    }
    return true
  }

  /**
   * Готовит one-shot буферы для всех событий партитуры (кэш общий для живого
   * движка и экспорта). Возвращает true, если буферы доступны.
   * При ошибке/отсутствии OfflineAudioContext возвращает false — движок
   * откатывается на потоковый Web Audio-синтез.
   */
  async _prepareSamples(score, sampleRate) {
    const OfflineCtor = typeof window !== "undefined"
      ? (window.OfflineAudioContext || window.webkitOfflineAudioContext)
      : null
    if (!OfflineCtor) return false
    const sr = Number(sampleRate)
    if (!Number.isFinite(sr) || sr <= 0) return false
    const jobs = collectSampleJobs(score, sr)
    const pending = []
    for (const job of jobs.values()) {
      if (!sampleCacheGet(job.key)) pending.push(job)
    }
    if (!pending.length) return true
    try {
      // Шумовые буферы общие для всех one-shot'ов этого sampleRate.
      let noise = null
      for (const job of pending) {
        if (sampleCacheGet(job.key)) continue
        if (!noise) {
          const noiseCtx = new OfflineCtor(1, 1, sr)
          noise = { white: makeNoiseBuffer(noiseCtx, "white"), pink: makeNoiseBuffer(noiseCtx, "pink") }
        }
        const buffer = await this._renderSample(OfflineCtor, sr, job, noise)
        if (buffer) sampleCachePut(job.key, buffer)
      }
      return true
    } catch {
      return false
    }
  }

  /** Синтезирует один one-shot в отдельном коротком OfflineAudioContext. */
  async _renderSample(OfflineCtor, sampleRate, job, noise) {
    const spec = sampleRenderSpec(job.style, job)
    if (!spec) return null
    const frames = Math.max(1, Math.ceil(spec.seconds * sampleRate))
    const ctx = new OfflineCtor(spec.channels, frames, sampleRate)
    const bus = ctx.createGain()
    bus.gain.value = 1
    bus.connect(ctx.destination)
    // Мини-граф: голос → bus → destination; без посылов/компрессора/реверба
    // (эффекты применяются уже при воспроизведении буфера в общем графе).
    const graph = {
      ctx,
      style: job.style,
      spb: job.spb,
      offline: true,
      useSamples: false,
      trackGains: { [job.track]: bus },
      buffers: noise,
      voices: new Set(),
      retired: false,
    }
    const vel = 1
    switch (job.family) {
      case "drum": {
        const isTom = job.id.startsWith("tom:")
        const beat = isTom ? tomBeatForVariant(Number(job.id.slice(4))) : 0
        const drum = isTom ? "tom" : job.id
        this._playDrum(ctx, graph, { kind: "drum", track: "drums", beat, drum, vel }, 0)
        break
      }
      case "perc":
        this._playPerc(ctx, graph, { kind: "drum", track: "perc", beat: 0, drum: job.id, vel }, 0)
        break
      case "chords":
        // Длинный «sustain»-буфер: атака/спад/фильтр встроены, release — при воспроизведении.
        this._playChords(
          ctx,
          graph,
          { kind: "note", track: "chords", beat: 0, dur: job.hold / job.spb, midi: job.midi, vel },
          0,
          { hold: job.hold, release: 0.04 },
        )
        break
      case "keys":
        this._playKeys(ctx, graph, { kind: "note", track: "keys", beat: 0, dur: job.hold / job.spb, midi: job.midi, vel }, 0)
        break
      case "bass":
        this._playBass(ctx, graph, { kind: "note", track: "bass", beat: 0, dur: job.hold / job.spb, midi: job.midi, vel }, 0)
        break
      case "arp":
        this._playArp(ctx, graph, { kind: "note", track: "arp", beat: 0, dur: job.hold / job.spb, midi: job.midi, vel }, 0)
        break
      case "lead":
        this._playLead(ctx, graph, { kind: "note", track: "melody", beat: 0, dur: job.hold / job.spb, midi: job.midi, vel }, 0)
        break
      case "chime":
        this._playChime(
          ctx,
          graph,
          { kind: "fx", track: "texture", beat: 0, dur: Math.max(0.05, (job.total - 0.6) / job.spb), fx: "chime", midi: job.midi, vel },
          0,
        )
        break
      case "air":
        this._playAir(ctx, graph, { kind: "fx", track: "texture", beat: 0, dur: job.hold / job.spb, fx: "air", vel }, 0)
        break
      case "drone":
        this._playDrone(ctx, graph, { kind: "fx", track: "texture", beat: 0, dur: job.hold / job.spb, fx: "drone", midi: job.midi, vel }, 0)
        break
      case "riser":
        this._playRiser(ctx, graph, { kind: "fx", track: job.track, beat: 0, dur: job.hold / job.spb, fx: "riser", vel }, 0)
        break
      case "impact":
        this._playImpact(ctx, graph, { kind: "fx", track: job.track, beat: 0, dur: 2, fx: "impact", vel }, 0)
        break
      case "reverse":
        this._playReverse(ctx, graph, { kind: "fx", track: "fx", beat: 0, dur: job.hold / job.spb, fx: "reverse", vel }, 0)
        break
      case "downlift":
        this._playDownlift(ctx, graph, { kind: "fx", track: "fx", beat: 0, dur: job.hold / job.spb, fx: "downlift", vel }, 0)
        break
      default:
        return null
    }
    const rendered = await ctx.startRendering()
    return rendered && rendered.length > 0 ? rendered : null
  }

  /**
   * Планирует событие из one-shot буфера: AudioBufferSourceNode (+ gain
   * скорости) → голос → дорожка. Для пэда — дополнительный release-gain.
   * Возвращает false, если нужного буфера нет (тогда вызывающий код
   * использует потоковый синтез).
   */
  _scheduleSampledEvent(ctx, graph, event, t) {
    const style = graph.style
    const sr = graph.sampleRate
    const spb = graph.spb
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)

    if (event.kind === "note" && event.track === "chords") {
      const midis = this._chordMidis(event)
      if (!midis.length) return true
      const specs = []
      for (const midi of midis) {
        const spec = sampleSpecFor(event, style, spb, sr, graph.padHold, midi)
        if (!spec || !sampleCacheGet(spec.key)) return false
        specs.push(spec)
      }
      const hold = clamp(Number(event.dur) * spb, 0.05, 24)
      const release = PAD_CONFIG[style].release
      for (const spec of specs) {
        this._playSample(ctx, graph, "chords", sampleCacheGet(spec.key), t, vel, { hold, release })
      }
      return true
    }

    if (event.kind === "note" && event.track === "keys") {
      // Клавишные: все ноты аккорда/фигурации звучат одновременно (как пэд, но
      // со своим коротким клавишным голосом и без release-автоматизации).
      const midis = this._chordMidis(event)
      if (!midis.length) return true
      const specs = []
      for (const midi of midis) {
        const spec = sampleSpecFor(event, style, spb, sr, graph.padHold, midi)
        if (!spec || !sampleCacheGet(spec.key)) return false
        specs.push(spec)
      }
      for (const spec of specs) this._playSample(ctx, graph, "keys", sampleCacheGet(spec.key), t, vel, null)
      return true
    }

    const spec = sampleSpecFor(event, style, spb, sr, graph.padHold)
    if (!spec) return false
    const buffer = sampleCacheGet(spec.key)
    if (!buffer) return false
    const track = spec.track
    this._playSample(ctx, graph, track, buffer, t, vel, null)
    return true
  }

  /**
   * Воспроизводит готовый буфер: source + gain скорости → fade → шина дорожки.
   * env (для пэда): { hold, release } — плавный release поверх sustain-буфера.
   */
  _playSample(ctx, graph, trackId, buffer, t, vel, env) {
    const voice = this._newVoice(ctx, graph, trackId, t, 0)
    voice.baseGain = vel
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(voice.head)
    let stopAt = t + buffer.duration + 0.02
    if (env) {
      const hold = Math.max(0.02, env.hold)
      const release = Math.max(0.02, env.release)
      try {
        const param = voice.fade.gain
        param.cancelScheduledValues(t)
        param.setValueAtTime(vel, t)
        param.setValueAtTime(vel, t + hold)
        param.exponentialRampToValueAtTime(0.0001, t + hold + release)
      } catch {
        voice.fade.gain.value = vel
      }
      stopAt = t + hold + release + 0.05
    } else {
      voice.fade.gain.value = vel
    }
    this._src(voice, source, t, stopAt)
  }

  _finish() {
    this._clearTimer()
    this._state = "stopped"
    this._position = 0
    this._originTime = 0
    this._originBeat = 0
    this._displayBase = 0
    this._stopAbsBeat = 0
    this._cursorPass = 0
    this._cursorIndex = 0
    // Граф НЕ отключаем: хвосты (реверб, релизы) могут дозвучивать.
    // Следующий play/stop/sync/dispose аккуратно уберёт этот граф.
    const callback = this.onEnded
    if (callback) {
      try {
        callback()
      } catch {
        /* ошибка пользовательского колбэка не должна ломать движок */
      }
    }
  }

  _reportScheduleError(err) {
    if (this._errorReported) return
    this._errorReported = true
    const error = err instanceof Error ? err : new Error(String(err))
    if (this.onError) {
      try {
        this.onError(error)
      } catch {
        /* ignore */
      }
    }
  }

  _handleAsyncError(err) {
    const error = err instanceof Error ? err : new Error(String(err))
    this._clearTimer()
    const graph = this._graph
    const ctx = this._ctx
    this._graph = null
    this._state = "stopped"
    this._position = 0
    this._originTime = 0
    this._originBeat = 0
    this._cursorPass = 0
    this._cursorIndex = 0
    if (ctx && graph) {
      try {
        this._retireGraph(graph, 0.03, ctx.currentTime)
      } catch {
        /* ignore */
      }
    }
    if (this.onError) {
      try {
        this.onError(error)
      } catch {
        /* ignore */
      }
    }
  }

  // ───────────────────── Внутреннее: голоса и очистка ─────────────────────

  _newVoice(ctx, graph, trackId, startTime, pan = 0) {
    const fade = ctx.createGain()
    fade.gain.value = 1
    fade.connect(graph.trackGains[trackId])
    const voice = {
      fade,
      head: fade,
      nodes: [fade],
      sources: [],
      pending: 0,
      startTime: Math.max(0, startTime),
      graph,
      trackId,
      cleaned: false,
      quieted: false,
    }
    if (pan && typeof ctx.createStereoPanner === "function") {
      const panner = ctx.createStereoPanner()
      panner.pan.value = clamp(pan, -1, 1)
      panner.connect(fade)
      voice.head = panner
      voice.nodes.push(panner)
    }
    graph.voices.add(voice)
    return voice
  }

  _src(voice, source, startAt, stopAt, offset = 0) {
    voice.sources.push(source)
    voice.nodes.push(source)
    voice.pending += 1
    source.addEventListener(
      "ended",
      () => {
        voice.pending -= 1
        if (voice.pending <= 0) this._cleanupVoice(voice)
      },
      { once: true },
    )
    try {
      if (offset > 0) source.start(Math.max(0, startAt), offset)
      else source.start(Math.max(0, startAt))
      if (stopAt !== undefined && stopAt !== null && Number.isFinite(stopAt)) {
        source.stop(Math.max(startAt + 0.005, stopAt))
      }
    } catch (err) {
      voice.pending -= 1
      if (voice.pending <= 0) this._cleanupVoice(voice)
      throw err
    }
  }

  _cleanupVoice(voice) {
    if (voice.cleaned) return
    voice.cleaned = true
    try {
      voice.graph.voices.delete(voice)
    } catch {
      /* ignore */
    }
    for (const node of voice.nodes) {
      try {
        node.disconnect()
      } catch {
        /* ignore */
      }
    }
    voice.nodes.length = 0
    voice.sources.length = 0
  }

  /** Плавно глушит один голос и останавливает его источники. */
  _quietVoice(voice, now, fadeSec) {
    if (voice.quieted) return
    voice.quieted = true
    try {
      const param = voice.fade.gain
      param.cancelScheduledValues(now)
      // Не сбрасываем скорость ноты/буфера в 1 — иначе при паузе громкий щелчок.
      param.setValueAtTime(voice.baseGain ?? 1, now)
      param.linearRampToValueAtTime(0.0001, now + Math.max(0.005, fadeSec))
    } catch {
      /* ignore */
    }
    const stopAt = Math.max(now + Math.max(0.005, fadeSec) + 0.02, voice.startTime + 0.03)
    for (const source of voice.sources) {
      try {
        source.stop(stopAt)
      } catch {
        /* источник уже остановлен */
      }
    }
  }

  /** Глушит голоса, запланированные не раньше fromTime (следующие проходы цикла). */
  _cancelVoicesFrom(graph, fromTime, now) {
    for (const voice of Array.from(graph.voices)) {
      if (voice.startTime >= fromTime) {
        this._quietVoice(voice, now, 0.012)
        graph.voices.delete(voice)
      }
    }
  }

  /**
   * Аккуратно выводит граф из эксплуатации: гасит голоса и выход, затем
   * отключает узлы. delay/reverb-хвосты при этом не «режутся» щелчком.
   */
  _retireGraph(graph, fadeSec = 0.04, at = null) {
    if (!graph || graph.retired) return
    graph.retired = true
    const ctx = this._ctx || graph.ctx
    let now = at
    if (now === null || now === undefined) now = ctx ? ctx.currentTime : 0

    for (const voice of Array.from(graph.voices)) {
      this._quietVoice(voice, now, fadeSec)
    }
    graph.voices.clear()

    try {
      const param = graph.outputGain.gain
      param.cancelScheduledValues(now)
      param.setValueAtTime(1, now)
      param.linearRampToValueAtTime(0.0001, now + Math.max(0.005, fadeSec))
    } catch {
      /* ignore */
    }

    const delayMs = Math.round((Math.max(0.005, fadeSec) + 0.12) * 1000)
    const timer = setTimeout(() => {
      this._cleanupTimers.delete(timer)
      for (const node of graph.nodes) {
        try {
          node.disconnect()
        } catch {
          /* ignore */
        }
      }
      graph.nodes.length = 0
    }, delayMs)
    this._cleanupTimers.add(timer)
  }

  // ───────────────────── Внутреннее: инструменты ─────────────────────
  // Все методы ниже получают ctx и graph явно, чтобы один и тот же синтез
  // работал и для живого контекста, и для OfflineAudioContext (экспорт не
  // зависит от play-состояния и не трогает живой граф).

  _playDrum(ctx, graph, event, t) {
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)
    const h = hash01(Math.round(event.beat * 480) * 31 + 101)
    switch (event.drum) {
      case "kick":
        this._playKick(ctx, graph, t, vel, h)
        break
      case "snare":
        this._playSnare(ctx, graph, t, vel, h)
        break
      case "clap":
        this._playClap(ctx, graph, t, vel, h)
        break
      case "rim":
        this._playRim(ctx, graph, t, vel, h)
        break
      case "hat":
        this._playHat(ctx, graph, t, vel, h, false)
        break
      case "openhat":
        this._playHat(ctx, graph, t, vel, h, true)
        break
      case "tom":
        this._playTom(ctx, graph, t, vel, h)
        break
      case "shaker":
        this._playShaker(ctx, graph, t, vel, h)
        break
      case "crash":
        this._playCrash(ctx, graph, t, vel, h)
        break
      default:
        break
    }
  }

  _playKick(ctx, graph, t, vel, h) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const p = (custom && custom.kick) || (style === "forest"
      ? { f0: 120, f1: 42, drop: 0.13, dur: 0.42, gain: 0.42, attack: 0.006, click: 0.14, clickF: 650, drive: 0, pan: 0 }
      : style === "battle"
        ? { f0: 190, f1: 50, drop: 0.085, dur: 0.34, gain: 0.45, attack: 0.003, click: 0.62, clickF: 1250, drive: 1.1, pan: 0 }
        : { f0: 155, f1: 46, drop: 0.105, dur: 0.44, gain: 0.52, attack: 0.004, click: 0.38, clickF: 950, drive: 0.5, pan: 0 })
    const voice = this._newVoice(ctx, graph, "drums", t, p.pan)
    const out = ctx.createGain()
    out.gain.value = 0.0001
    out.connect(voice.head)
    const osc = ctx.createOscillator()
    osc.type = "sine"
    osc.frequency.setValueAtTime(p.f0, t)
    osc.frequency.exponentialRampToValueAtTime(p.f1, t + p.drop)
    let tail = osc
    if (p.drive > 0) {
      const shaper = ctx.createWaveShaper()
      shaper.curve = driveCurve(p.drive)
      tail.connect(shaper)
      tail = shaper
      voice.nodes.push(shaper)
    }
    tail.connect(out)
    out.gain.setValueAtTime(0.0001, t)
    out.gain.linearRampToValueAtTime(p.gain * vel, t + p.attack)
    out.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)

    const click = ctx.createOscillator()
    click.type = "triangle"
    click.frequency.setValueAtTime(p.clickF, t)
    click.frequency.exponentialRampToValueAtTime(160, t + 0.022)
    const clickGain = ctx.createGain()
    clickGain.gain.setValueAtTime(0.0001, t)
    clickGain.gain.linearRampToValueAtTime(p.click * vel, t + 0.002)
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032)
    click.connect(clickGain)
    clickGain.connect(voice.head)

    voice.nodes.push(osc, out, click, clickGain)
    this._src(voice, osc, t, t + p.dur + 0.04)
    this._src(voice, click, t, t + 0.05)
  }

  _playSnare(ctx, graph, t, vel, h) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const p = (custom && custom.snare) || (style === "forest"
      ? { hp: 1000, lp: 5600, noise: 1.0, tone: 0.2, bodyF: 175, dur: 0.2, bodyDur: 0.11, pan: -0.12 }
      : style === "battle"
        ? { hp: 1300, lp: 9000, noise: 1.05, tone: 0.26, bodyF: 195, dur: 0.26, bodyDur: 0.12, pan: 0.1 }
        : { hp: 1200, lp: 7800, noise: 0.8, tone: 0.24, bodyF: 185, dur: 0.22, bodyDur: 0.11, pan: 0.06 })
    const voice = this._newVoice(ctx, graph, "drums", t, p.pan)
    const white = graph.buffers.white

    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = p.hp
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = p.lp
    lp.Q.value = 0.7
    const ng = ctx.createGain()
    ng.gain.value = 0.0001
    src.connect(hp)
    hp.connect(lp)
    lp.connect(ng)
    ng.connect(voice.head)
    ng.gain.setValueAtTime(0.0001, t)
    ng.gain.linearRampToValueAtTime(p.noise * vel, t + 0.003)
    ng.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)

    const osc = ctx.createOscillator()
    osc.type = "triangle"
    osc.frequency.setValueAtTime(p.bodyF, t)
    osc.frequency.exponentialRampToValueAtTime(p.bodyF * 0.68, t + 0.08)
    const og = ctx.createGain()
    og.gain.value = 0.0001
    osc.connect(og)
    og.connect(voice.head)
    og.gain.setValueAtTime(0.0001, t)
    og.gain.linearRampToValueAtTime(p.tone * vel, t + 0.003)
    og.gain.exponentialRampToValueAtTime(0.0001, t + p.bodyDur)

    voice.nodes.push(src, hp, lp, ng, osc, og)
    this._src(voice, src, t, t + p.dur + 0.03, Math.min(h * 1.5, Math.max(0, white.duration - 0.8)))
    this._src(voice, osc, t, t + p.bodyDur + 0.03)
  }

  _playClap(ctx, graph, t, vel, h) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const p = (custom && custom.clap) || (style === "forest"
      ? { freq: 1050, q: 1.2, peak: 0.95, tail: 0.15, hp: 500 }
      : style === "battle"
        ? { freq: 1550, q: 1.1, peak: 1.05, tail: 0.2, hp: 600 }
        : { freq: 1350, q: 1.15, peak: 0.82, tail: 0.18, hp: 550 })
    const voice = this._newVoice(ctx, graph, "drums", t, 0.16)
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = p.hp
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.value = p.freq
    bp.Q.value = p.q
    const g = ctx.createGain()
    g.gain.value = 0.0001
    src.connect(hp)
    hp.connect(bp)
    bp.connect(g)
    g.connect(voice.head)

    const peak = p.peak * vel
    g.gain.setValueAtTime(0.0001, t)
    for (let i = 0; i < 3; i += 1) {
      const burst = t + i * 0.012
      g.gain.linearRampToValueAtTime(peak * (i === 2 ? 0.9 : 0.72), burst + 0.0015)
      g.gain.exponentialRampToValueAtTime(peak * 0.14, burst + 0.0115)
    }
    g.gain.setValueAtTime(peak * 0.85, t + 0.036)
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.036 + p.tail)

    voice.nodes.push(src, hp, bp, g)
    this._src(voice, src, t, t + 0.036 + p.tail + 0.04, Math.min(h * 1.3, Math.max(0, white.duration - 0.8)))
  }

  _playRim(ctx, graph, t, vel, h) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const p = (custom && custom.rim) || (style === "forest"
      ? { freq: 860, dur: 0.07, peak: 1.35, wave: "sine", bp: 900, noise: 0.2 }
      : style === "battle"
        ? { freq: 2250, dur: 0.05, peak: 0.85, wave: "square", bp: 2400, noise: 0.32 }
        : { freq: 1900, dur: 0.055, peak: 0.65, wave: "triangle", bp: 2100, noise: 0.2 })
    const voice = this._newVoice(ctx, graph, "drums", t, 0.26)
    const osc = ctx.createOscillator()
    osc.type = p.wave
    osc.frequency.setValueAtTime(p.freq, t)
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.value = p.bp
    bp.Q.value = 2.5
    const g = ctx.createGain()
    g.gain.value = 0.0001
    osc.connect(bp)
    bp.connect(g)
    g.connect(voice.head)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(p.peak * vel, t + 0.002)
    g.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)

    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = 3200
    const ng = ctx.createGain()
    ng.gain.value = 0.0001
    src.connect(hp)
    hp.connect(ng)
    ng.connect(voice.head)
    ng.gain.setValueAtTime(0.0001, t)
    ng.gain.linearRampToValueAtTime(p.noise * vel, t + 0.0015)
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.03)

    voice.nodes.push(osc, bp, g, src, hp, ng)
    this._src(voice, osc, t, t + p.dur + 0.03)
    this._src(voice, src, t, t + 0.05, Math.min(h * 1.2, Math.max(0, white.duration - 0.6)))
  }

  _playHat(ctx, graph, t, vel, h, open) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const legacyP = open
      ? (style === "forest"
          ? { hp: 5600, dur: 0.3, peak: 2.0, pan: 0.34 }
          : style === "battle"
            ? { hp: 7000, dur: 0.25, peak: 1.25, pan: 0.32 }
            : { hp: 6500, dur: 0.34, peak: 0.95, pan: 0.32 })
      : (style === "forest"
          ? { hp: 5200, dur: 0.05, peak: 2.1, pan: 0.34 }
          : style === "battle"
            ? { hp: 7600, dur: 0.036, peak: 1.5, pan: 0.32 }
            : { hp: 7000, dur: 0.046, peak: 1.06, pan: 0.34 })
    const p = (custom && (open ? custom.hatOpen : custom.hatClosed)) || legacyP
    const voice = this._newVoice(ctx, graph, "drums", t, p.pan + (h - 0.5) * 0.2)
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = p.hp
    hp.Q.value = 0.8
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.value = p.hp * 1.35
    bp.Q.value = 0.7
    const g = ctx.createGain()
    g.gain.value = 0.0001
    src.connect(hp)
    hp.connect(bp)
    bp.connect(g)
    g.connect(voice.head)

    const end = t + p.dur + 0.02
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(p.peak * vel, t + 0.002)
    g.gain.exponentialRampToValueAtTime(0.0001, end)

    voice.nodes.push(src, hp, bp, g)
    this._src(voice, src, t, end + 0.03, Math.min(h * 1.4, Math.max(0, white.duration - 0.8)))
  }

  _playTom(ctx, graph, t, vel, h) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const bases = (custom && custom.tomBases) || (style === "forest" ? [170, 142, 116] : style === "battle" ? [225, 186, 152] : [205, 170, 140])
    const f0 = bases[Math.min(2, Math.floor(h * 3))]
    const p = (custom && custom.tom) || (style === "forest"
      ? { gain: 0.3, dur: 0.4, drop: 0.2, noise: 0.1 }
      : style === "battle"
        ? { gain: 0.34, dur: 0.32, drop: 0.16, noise: 0.2 }
        : { gain: 0.4, dur: 0.38, drop: 0.18, noise: 0.16 })
    const voice = this._newVoice(ctx, graph, "drums", t, (h - 0.5) * 0.46)
    const out = ctx.createGain()
    out.gain.value = 0.0001
    out.connect(voice.head)
    const osc = ctx.createOscillator()
    osc.type = "sine"
    osc.frequency.setValueAtTime(f0, t)
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.55, t + p.drop)
    osc.connect(out)
    out.gain.setValueAtTime(0.0001, t)
    out.gain.linearRampToValueAtTime(p.gain * vel, t + 0.004)
    out.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)

    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = 700
    const ng = ctx.createGain()
    ng.gain.value = 0.0001
    src.connect(lp)
    lp.connect(ng)
    ng.connect(voice.head)
    ng.gain.setValueAtTime(0.0001, t)
    ng.gain.linearRampToValueAtTime(p.noise * vel, t + 0.003)
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.07)

    voice.nodes.push(out, osc, src, lp, ng)
    this._src(voice, osc, t, t + p.dur + 0.04)
    this._src(voice, src, t, t + 0.09, Math.min(h * 1.6, Math.max(0, white.duration - 0.6)))
  }

  _playShaker(ctx, graph, t, vel, h) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const p = (custom && custom.shaker) || (style === "forest"
      ? { freq: 6200, q: 1.4, peak: 2.4, attack: 0.012, dur: 0.085 }
      : style === "battle"
        ? { freq: 7200, q: 1.4, peak: 0.65, attack: 0.006, dur: 0.06 }
        : { freq: 6800, q: 1.5, peak: 0.46, attack: 0.008, dur: 0.065 })
    const voice = this._newVoice(ctx, graph, "drums", t, (h - 0.5) * 0.65)
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.value = p.freq
    bp.Q.value = p.q
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = 3600
    const g = ctx.createGain()
    g.gain.value = 0.0001
    src.connect(bp)
    bp.connect(hp)
    hp.connect(g)
    g.connect(voice.head)
    const end = t + p.attack + p.dur + 0.02
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(p.peak * vel, t + p.attack)
    g.gain.exponentialRampToValueAtTime(0.0001, end)

    voice.nodes.push(src, bp, hp, g)
    this._src(voice, src, t, end + 0.03, Math.min(h * 1.2, Math.max(0, white.duration - 0.8)))
  }

  _playCrash(ctx, graph, t, vel, h) {
    const style = graph.style
    const custom = STYLE_TIMBRE[style]
    const p = (custom && custom.crash) || (style === "forest"
      ? { peak: 1.5, dur: 1.5, hp: 3800, lp: 10000, attack: 0.014 }
      : style === "battle"
        ? { peak: 0.6, dur: 1.9, hp: 4000, lp: 12500, attack: 0.005 }
        : { peak: 0.38, dur: 1.7, hp: 4300, lp: 12000, attack: 0.008 })
    const voice = this._newVoice(ctx, graph, "drums", t, (h - 0.5) * 0.6)
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = p.hp
    hp.Q.value = 0.7
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = p.lp
    lp.Q.value = 0.5
    const g = ctx.createGain()
    g.gain.value = 0.0001
    src.connect(hp)
    hp.connect(lp)
    lp.connect(g)
    g.connect(voice.head)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(p.peak * vel, t + p.attack)
    g.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)

    voice.nodes.push(src, hp, lp, g)
    this._src(voice, src, t, t + p.dur + 0.05, Math.min(h * 1.1, Math.max(0, white.duration - 1.1)))
  }

  // ── Перкуссия (v2.9): второй ритмический слой ──

  _playPerc(ctx, graph, event, t) {
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)
    switch (event.drum) {
      case "conga":
        this._playMembrane(ctx, graph, t, vel, PERC_CONFIG.conga)
        break
      case "bongo":
        this._playMembrane(ctx, graph, t, vel, PERC_CONFIG.bongo)
        break
      case "tambourine":
        this._playTambourine(ctx, graph, t, vel)
        break
      case "clave":
        this._playWoodClick(ctx, graph, t, vel, PERC_CONFIG.clave)
        break
      case "woodblock":
        this._playWoodClick(ctx, graph, t, vel, PERC_CONFIG.woodblock)
        break
      default:
        break
    }
  }

  /** Мембрана (конга/бонго): синус с питч-бендом + короткий шумовой щелчок атаки. */
  _playMembrane(ctx, graph, t, vel, p) {
    const voice = this._newVoice(ctx, graph, "perc", t, p.pan)
    const out = ctx.createGain()
    out.gain.value = 0.0001
    out.connect(voice.head)
    const osc = ctx.createOscillator()
    osc.type = "sine"
    osc.frequency.setValueAtTime(p.f0, t)
    osc.frequency.exponentialRampToValueAtTime(p.f1, t + p.drop)
    const g = ctx.createGain()
    g.gain.value = 1
    osc.connect(g)
    g.connect(out)
    out.gain.setValueAtTime(0.0001, t)
    out.gain.linearRampToValueAtTime(p.gain * vel, t + p.attack)
    out.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "bandpass"
    hp.frequency.value = p.clickF
    hp.Q.value = 1.2
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(0.0001, t)
    ng.gain.linearRampToValueAtTime(p.click * vel, t + 0.002)
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.045)
    src.connect(hp)
    hp.connect(ng)
    ng.connect(voice.head)
    voice.nodes.push(out, osc, g, src, hp, ng)
    this._src(voice, osc, t, t + p.dur + 0.05)
    this._src(voice, src, t, t + 0.08, Math.min(0.4, Math.max(0, white.duration - 0.2)))
  }

  /** Тамбурин: три шумовых «джингл»-всплеска через highpass+bandpass. */
  _playTambourine(ctx, graph, t, vel) {
    const p = PERC_CONFIG.tambourine
    const voice = this._newVoice(ctx, graph, "perc", t, p.pan)
    const white = graph.buffers.white
    for (const [offset, level] of [[0, 1], [0.012, 0.55], [0.024, 0.32]]) {
      const src = ctx.createBufferSource()
      src.buffer = white
      src.loop = true
      const hp = ctx.createBiquadFilter()
      hp.type = "highpass"
      hp.frequency.value = p.hp
      const bp = ctx.createBiquadFilter()
      bp.type = "bandpass"
      bp.frequency.value = p.bp * (1 + offset * 4)
      bp.Q.value = p.q
      const g = ctx.createGain()
      g.gain.value = 0.0001
      src.connect(hp)
      hp.connect(bp)
      bp.connect(g)
      g.connect(voice.head)
      const start = t + offset
      const dur = Math.max(0.08, p.dur - offset * 2.2)
      g.gain.setValueAtTime(0.0001, start)
      g.gain.linearRampToValueAtTime(p.gain * vel * level, start + p.attack)
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur)
      voice.nodes.push(src, hp, bp, g)
      this._src(voice, src, start, start + dur + 0.05, Math.min(0.45 + offset * 12, Math.max(0, white.duration - 0.6)))
    }
  }

  /** Клаве (2.35 кГц) / вудблок (1.02 кГц): короткий деревянный клик — синус + обертон через bandpass. */
  _playWoodClick(ctx, graph, t, vel, p) {
    const voice = this._newVoice(ctx, graph, "perc", t, p.pan)
    const out = ctx.createGain()
    out.gain.value = 0.0001
    out.connect(voice.head)
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.value = p.freq
    bp.Q.value = 1.6
    bp.connect(out)
    for (const [ratio, gain] of [[1, 1], [p.ratio, 0.22]]) {
      const osc = ctx.createOscillator()
      osc.type = "sine"
      osc.frequency.setValueAtTime(p.freq * ratio, t)
      osc.frequency.exponentialRampToValueAtTime(p.freq * ratio * 0.97, t + p.dur * 0.6)
      const og = ctx.createGain()
      og.gain.value = gain
      osc.connect(og)
      og.connect(bp)
      voice.nodes.push(osc, og)
      this._src(voice, osc, t, t + p.dur + 0.04)
    }
    out.gain.setValueAtTime(0.0001, t)
    out.gain.linearRampToValueAtTime(p.gain * vel, t + 0.002)
    out.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)
    voice.nodes.push(out, bp)
  }

  // ── Тональные инструменты ──

  _playBass(ctx, graph, event, t) {
    const midi = Number(event.midi)
    if (!Number.isFinite(midi)) return
    const cfg = BASS_CONFIG[graph.style]
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)
    const hold = clamp(Number(event.dur) * graph.spb, 0.05, 12)
    const freq = midiToFrequency(midi)
    const voice = this._newVoice(ctx, graph, "bass", t, cfg.pan)

    const out = ctx.createGain()
    out.gain.value = 0.0001
    const filter = ctx.createBiquadFilter()
    filter.type = "lowpass"
    filter.Q.value = cfg.q
    filter.frequency.setValueAtTime(Math.max(60, cfg.cutoff * cfg.envStart), t)
    filter.frequency.exponentialRampToValueAtTime(cfg.cutoff, t + Math.max(0.03, cfg.envTime))
    filter.connect(out)
    let tail = out
    if (cfg.drive > 0) {
      const shaper = ctx.createWaveShaper()
      shaper.curve = driveCurve(cfg.drive)
      shaper.oversample = "2x"
      out.connect(shaper)
      tail = shaper
      voice.nodes.push(shaper)
    }
    tail.connect(voice.head)

    const oscs = []
    for (const layer of cfg.layers) {
      const osc = ctx.createOscillator()
      osc.type = layer.type
      osc.frequency.value = freq * (layer.ratio || 1)
      if (layer.detune) osc.detune.value = layer.detune
      const gain = ctx.createGain()
      gain.gain.value = layer.gain
      osc.connect(gain)
      gain.connect(filter)
      voice.nodes.push(osc, gain)
      oscs.push(osc)
    }
    const end = toneEnvelope(out.gain, t, hold, {
      peak: cfg.gain * vel,
      attack: cfg.attack,
      decay: cfg.decay,
      sustain: cfg.sustain,
      release: cfg.release,
    })
    voice.nodes.push(out, filter)
    for (const osc of oscs) this._src(voice, osc, t, end + 0.06)
  }

  _chordMidis(event) {
    const raw = Array.isArray(event.midi) ? event.midi : event.midi != null ? [event.midi] : []
    return raw.map(Number).filter(Number.isFinite).map((n) => clamp(n, 0, 127))
  }

  _playChords(ctx, graph, event, t, override = null) {
    const midis = this._chordMidis(event)
    if (!midis.length) return
    const cfg = PAD_CONFIG[graph.style]
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)
    const hold = override && Number.isFinite(override.hold) ? override.hold : clamp(Number(event.dur) * graph.spb, 0.05, 24)
    const release = override && Number.isFinite(override.release) ? override.release : cfg.release
    for (const midi of midis) {
      // Разносим тоны аккорда по стерео (шире, чем раньше): пэд перестаёт быть «в центре».
      const voice = this._newVoice(ctx, graph, "chords", t, (((midi % 12) - 5.5) / 5.5) * 0.6)
      const freq = midiToFrequency(midi)
      const out = ctx.createGain()
      out.gain.value = 0.0001
      out.connect(voice.head)
      const filter = ctx.createBiquadFilter()
      filter.type = "lowpass"
      filter.Q.value = cfg.q
      filter.frequency.setValueAtTime(Math.max(80, cfg.cutoff * cfg.envStart), t)
      filter.frequency.exponentialRampToValueAtTime(cfg.cutoff, t + Math.min(cfg.envTime, Math.max(0.08, hold * 0.8)))
      filter.connect(out)

      const oscs = []
      for (const layer of cfg.layers) {
        const osc = ctx.createOscillator()
        osc.type = layer.type
        osc.frequency.value = freq * (layer.ratio || 1)
        if (layer.detune) osc.detune.value = layer.detune
        const gain = ctx.createGain()
        gain.gain.value = layer.gain
        osc.connect(gain)
        gain.connect(filter)
        voice.nodes.push(osc, gain)
        oscs.push(osc)
      }
      const end = toneEnvelope(out.gain, t, hold, {
        peak: cfg.gain * vel,
        attack: cfg.attack,
        decay: cfg.decay,
        sustain: cfg.sustain,
        release,
      })
      voice.nodes.push(out, filter)
      for (const osc of oscs) this._src(voice, osc, t, end + 0.08)
    }
  }

  /**
   * Клавишные (v2.9): полифонический стилевой голос — все ноты аккорда/фигурации
   * звучат одновременно; короткая/средняя атака и спад (не пэд). Стерео-разброс
   * по высоте нот, фильтр с огибающей, стилевые слои из KEYS_CONFIG.
   */
  _playKeys(ctx, graph, event, t) {
    const midis = this._chordMidis(event)
    if (!midis.length) return
    const cfg = KEYS_CONFIG[graph.style]
    if (!cfg) return
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)
    const hold = clamp(Number(event.dur) * graph.spb, 0.05, 8)
    for (const midi of midis) {
      const voice = this._newVoice(ctx, graph, "keys", t, cfg.pan * (((midi % 12) - 5.5) / 5.5))
      const freq = midiToFrequency(midi)
      const out = ctx.createGain()
      out.gain.value = 0.0001
      out.connect(voice.head)
      const filter = ctx.createBiquadFilter()
      filter.type = "lowpass"
      filter.Q.value = cfg.q
      const fStart = clamp(cfg.cutoff * cfg.envStart, 80, 20000)
      const fEnd = clamp(cfg.cutoff, 80, 20000)
      filter.frequency.setValueAtTime(fStart, t)
      filter.frequency.exponentialRampToValueAtTime(fEnd, t + Math.min(cfg.envTime, Math.max(0.06, hold * 0.7)))
      filter.connect(out)
      const oscs = []
      for (const layer of cfg.layers) {
        const osc = ctx.createOscillator()
        osc.type = layer.type
        osc.frequency.value = freq * (layer.ratio || 1)
        if (layer.detune) osc.detune.value = layer.detune
        const gain = ctx.createGain()
        gain.gain.value = layer.gain
        osc.connect(gain)
        gain.connect(filter)
        voice.nodes.push(osc, gain)
        oscs.push(osc)
      }
      const end = toneEnvelope(out.gain, t, hold, {
        peak: cfg.gain * vel,
        attack: cfg.attack,
        decay: cfg.decay,
        sustain: cfg.sustain,
        release: cfg.release,
      })
      voice.nodes.push(out, filter)
      for (const osc of oscs) this._src(voice, osc, t, end + 0.06)
    }
  }

  _playArp(ctx, graph, event, t) {
    const midi = Number(event.midi)
    if (!Number.isFinite(midi)) return
    const cfg = ARP_CONFIG[graph.style]
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)
    const hold = clamp(Number(event.dur) * graph.spb, 0.04, 6)
    const d = Math.min(hold, cfg.maxHold)
    const freq = midiToFrequency(midi)
    const h = hash01(Math.round(event.beat * 480) * 37 + Math.round(midi * 13) + 211)
    const pan = (h * 2 - 1) * cfg.pan
    const voice = this._newVoice(ctx, graph, "arp", t, pan)

    const out = ctx.createGain()
    out.gain.value = 0.0001
    out.connect(voice.head)
    const filter = ctx.createBiquadFilter()
    filter.type = "lowpass"
    filter.Q.value = cfg.q
    const decayTime = d + cfg.release
    filter.frequency.setValueAtTime(Math.max(80, cfg.cutoff * cfg.envStart), t)
    filter.frequency.exponentialRampToValueAtTime(cfg.cutoff, t + Math.min(cfg.envTime, Math.max(0.05, decayTime * 0.7)))
    filter.connect(out)

    const oscs = []
    const layerCount = cfg.layers.length
    for (let i = 0; i < layerCount; i += 1) {
      const layer = cfg.layers[i]
      const osc = ctx.createOscillator()
      osc.type = layer.type
      osc.frequency.value = freq
      osc.detune.value = i === 0 ? -cfg.detune : cfg.detune
      const gain = ctx.createGain()
      gain.gain.value = layer.gain
      osc.connect(gain)
      gain.connect(filter)
      voice.nodes.push(osc, gain)
      oscs.push(osc)
    }
    const end = pluckEnvelope(out.gain, t, decayTime, { peak: cfg.gain * vel, attack: cfg.attack })
    voice.nodes.push(out, filter)
    for (const osc of oscs) this._src(voice, osc, t, end + 0.05)
  }

  _playLead(ctx, graph, event, t) {
    const midi = Number(event.midi)
    if (!Number.isFinite(midi)) return
    const cfg = LEAD_CONFIG[graph.style]
    const vel = clamp(Number(event.vel) || 0.75, 0.05, 1)
    const hold = clamp(Number(event.dur) * graph.spb, 0.05, 12)
    const freq = midiToFrequency(midi)
    const voice = this._newVoice(ctx, graph, "melody", t, cfg.pan)

    const out = ctx.createGain()
    out.gain.value = 0.0001
    const filter = ctx.createBiquadFilter()
    filter.type = "lowpass"
    filter.Q.value = cfg.q
    filter.frequency.setValueAtTime(Math.max(80, cfg.cutoff * cfg.envStart), t)
    filter.frequency.exponentialRampToValueAtTime(cfg.cutoff, t + Math.min(cfg.envTime, Math.max(0.06, hold * 0.9)))
    filter.connect(out)
    let tail = out
    if (cfg.drive > 0) {
      const shaper = ctx.createWaveShaper()
      shaper.curve = driveCurve(cfg.drive)
      shaper.oversample = "2x"
      out.connect(shaper)
      tail = shaper
      voice.nodes.push(shaper)
    }
    tail.connect(voice.head)

    const oscs = []
    for (const layer of cfg.layers) {
      const osc = ctx.createOscillator()
      osc.type = layer.type
      osc.frequency.value = freq * (layer.ratio || 1)
      if (layer.detune) osc.detune.value = layer.detune
      const gain = ctx.createGain()
      gain.gain.value = layer.gain
      osc.connect(gain)
      gain.connect(filter)
      voice.nodes.push(osc, gain)
      oscs.push(osc)
    }

    const end = toneEnvelope(out.gain, t, hold, {
      peak: cfg.gain * vel,
      attack: cfg.attack,
      decay: cfg.decay,
      sustain: cfg.sustain,
      release: cfg.release,
    })

    // Вибрато с задержкой: мягко «запевает» к середине ноты.
    const lfo = ctx.createOscillator()
    lfo.type = "sine"
    lfo.frequency.value = cfg.vibRate
    const vibGain = ctx.createGain()
    vibGain.gain.setValueAtTime(0, t)
    const vibDelay = Math.min(0.28, hold * 0.45)
    vibGain.gain.setValueAtTime(0, t + vibDelay)
    vibGain.gain.linearRampToValueAtTime(cfg.vibCents, t + vibDelay + Math.min(0.25, Math.max(0.08, hold * 0.4)))
    lfo.connect(vibGain)
    for (const osc of oscs) vibGain.connect(osc.detune)
    this._src(voice, lfo, t, end + 0.06)

    // Дыхание для лесного лида: тихий воздушный шум.
    if (cfg.breath > 0) {
      const white = graph.buffers.white
      const src = ctx.createBufferSource()
      src.buffer = white
      src.loop = true
      const hp = ctx.createBiquadFilter()
      hp.type = "highpass"
      hp.frequency.value = 1800
      const bg = ctx.createGain()
      bg.gain.value = 0.0001
      src.connect(hp)
      hp.connect(bg)
      bg.connect(voice.head)
      toneEnvelope(bg.gain, t, hold, {
        peak: cfg.breath * vel,
        attack: Math.max(0.04, cfg.attack),
        decay: 0.25,
        sustain: 0.45,
        release: 0.3,
      })
      voice.nodes.push(src, hp, bg)
      this._src(voice, src, t, end + 0.08, 0.25)
    }

    voice.nodes.push(out, filter, lfo, vibGain)
    for (const osc of oscs) this._src(voice, osc, t, end + 0.07)
  }

  // ── Атмосфера (fx) ──

  _playFx(ctx, graph, event, t) {
    if (event.fx === "chime") {
      this._playChime(ctx, graph, event, t)
    } else if (event.fx === "air") {
      this._playAir(ctx, graph, event, t)
    } else if (event.fx === "drone") {
      this._playDrone(ctx, graph, event, t)
    } else if (event.fx === "riser") {
      this._playRiser(ctx, graph, event, t)
    } else if (event.fx === "impact") {
      this._playImpact(ctx, graph, event, t)
    } else if (event.fx === "reverse") {
      this._playReverse(ctx, graph, event, t)
    } else if (event.fx === "downlift") {
      this._playDownlift(ctx, graph, event, t)
    }
  }

  _playChime(ctx, graph, event, t) {
    const style = graph.style
    const midi = Number.isFinite(Number(event.midi)) ? Number(event.midi) : 76
    const freq = midiToFrequency(clamp(midi, 36, 108))
    const vel = clamp(Number(event.vel) || 0.4, 0.05, 1)
    const durBeats = Number(event.dur) > 0 ? Number(event.dur) : 2
    const total = clamp(Math.max(1.3, durBeats * graph.spb + 0.6), 1.3, 3.0)
    const h = hash01(Math.round(event.beat * 480) * 53 + Math.round(midi * 17) + 307)
    const partials = (STYLE_TIMBRE[style] && STYLE_TIMBRE[style].chime) || (style === "forest"
      ? [[1, 0.7, 1], [2.01, 0.24, 0.65], [3.02, 0.1, 0.45], [4.08, 0.05, 0.32]]
      : style === "night"
        ? [[1, 0.7, 1], [2.0, 0.24, 0.6], [2.99, 0.1, 0.42], [5.4, 0.05, 0.28]]
        : [[1, 0.75, 1], [2.0, 0.26, 0.58], [4.02, 0.1, 0.36], [6.3, 0.04, 0.22]])
    const voice = this._newVoice(ctx, graph, "texture", t, (h - 0.5) * 0.9)
    for (const [ratio, gain, decay] of partials) {
      const osc = ctx.createOscillator()
      osc.type = "sine"
      osc.frequency.value = freq * ratio * (1 + (h - 0.5) * 0.0012)
      const g = ctx.createGain()
      g.gain.value = 0.0001
      osc.connect(g)
      g.connect(voice.head)
      const end = t + total * decay
      g.gain.setValueAtTime(0.0001, t)
      g.gain.linearRampToValueAtTime(1.2 * vel * gain, t + 0.006)
      g.gain.exponentialRampToValueAtTime(0.0001, end)
      voice.nodes.push(osc, g)
      this._src(voice, osc, t, end + 0.05)
    }
  }

  _playAir(ctx, graph, event, t) {
    const style = graph.style
    const vel = clamp(Number(event.vel) || 0.4, 0.05, 1)
    const hold = clamp((Number(event.dur) || 4) * graph.spb, 0.8, 40)
    const p = (STYLE_TIMBRE[style] && STYLE_TIMBRE[style].air) || (style === "forest"
      ? { freq: 4200, q: 0.5, peak: 1.7, lfo: 0.08, depth: 0.35, hp: 900 }
      : style === "battle"
        ? { freq: 2000, q: 0.7, peak: 1.15, lfo: 0.12, depth: 0.4, hp: 450 }
        : { freq: 1800, q: 0.6, peak: 1.22, lfo: 0.07, depth: 0.38, hp: 380 })
    const attack = Math.min(hold * 0.35, 1.3)
    const release = Math.min(hold * 0.3, 1.5)
    const end = t + hold + release
    const h = hash01(Math.round(event.beat * 480) * 59 + 401)
    const voice = this._newVoice(ctx, graph, "texture", t, (h - 0.5) * 0.9)

    const pink = graph.buffers.pink
    const src = ctx.createBufferSource()
    src.buffer = pink
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = p.hp
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.value = p.freq
    bp.Q.value = p.q
    const g = ctx.createGain()
    g.gain.value = 0.0001
    src.connect(hp)
    hp.connect(bp)
    bp.connect(g)
    g.connect(voice.head)

    const lfo = ctx.createOscillator()
    lfo.type = "sine"
    lfo.frequency.value = p.lfo
    const lfoGain = ctx.createGain()
    lfoGain.gain.value = p.freq * p.depth
    lfo.connect(lfoGain)
    lfoGain.connect(bp.frequency)

    const peak = p.peak * vel
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(peak, t + attack)
    g.gain.setValueAtTime(peak, t + Math.min(hold, attack + 0.01))
    g.gain.exponentialRampToValueAtTime(0.0001, end)

    voice.nodes.push(src, hp, bp, g, lfo, lfoGain)
    this._src(voice, src, t, end + 0.06, Math.min(h * 1.6, Math.max(0, pink.duration - 1.6)))
    this._src(voice, lfo, t, end + 0.06)
  }

  _playDrone(ctx, graph, event, t) {
    const style = graph.style
    const vel = clamp(Number(event.vel) || 0.35, 0.05, 1)
    const hold = clamp((Number(event.dur) || 8) * graph.spb, 1.0, 60)
    const midi = Number.isFinite(Number(event.midi)) ? Number(event.midi) : 45
    const freq = midiToFrequency(clamp(midi, 24, 96))
    const p = (STYLE_TIMBRE[style] && STYLE_TIMBRE[style].drone) || (style === "forest"
      ? { peak: 0.07, cutoff: 900, q: 0.55, lfo: 0.05, depth: 0.25, layers: [{ type: "sine", gain: 0.65 }, { type: "triangle", detune: 5, gain: 0.4 }, { type: "sine", ratio: 1.5, gain: 0.18 }] }
      : style === "battle"
        ? { peak: 0.07, cutoff: 720, q: 2.0, lfo: 0.07, depth: 0.35, layers: [{ type: "sawtooth", detune: -8, gain: 0.36 }, { type: "sawtooth", detune: 8, gain: 0.36 }, { type: "square", gain: 0.22 }, { type: "sine", gain: 0.5 }] }
        : { peak: 0.11, cutoff: 620, q: 1.6, lfo: 0.06, depth: 0.3, layers: [{ type: "sawtooth", detune: -6, gain: 0.35 }, { type: "sawtooth", detune: 6, gain: 0.35 }, { type: "sine", gain: 0.6 }] })
    const attack = Math.min(hold * 0.3, 1.8)
    const release = Math.min(hold * 0.35, 2.0)
    const end = t + hold + release
    const h = hash01(Math.round(event.beat * 480) * 61 + 503)
    const voice = this._newVoice(ctx, graph, "texture", t, (h - 0.5) * 0.45)

    const out = ctx.createGain()
    out.gain.value = 0.0001
    out.connect(voice.head)
    const filter = ctx.createBiquadFilter()
    filter.type = "lowpass"
    filter.Q.value = p.q
    filter.frequency.value = p.cutoff
    filter.connect(out)
    const lfo = ctx.createOscillator()
    lfo.type = "sine"
    lfo.frequency.value = p.lfo
    const lfoGain = ctx.createGain()
    lfoGain.gain.value = p.cutoff * p.depth
    lfo.connect(lfoGain)
    lfoGain.connect(filter.frequency)

    const oscs = []
    for (const layer of p.layers) {
      const osc = ctx.createOscillator()
      osc.type = layer.type
      osc.frequency.value = freq * (layer.ratio || 1)
      if (layer.detune) osc.detune.value = layer.detune
      const gain = ctx.createGain()
      gain.gain.value = layer.gain
      osc.connect(gain)
      gain.connect(filter)
      voice.nodes.push(osc, gain)
      oscs.push(osc)
    }
    const peak = p.peak * vel
    out.gain.setValueAtTime(0.0001, t)
    out.gain.linearRampToValueAtTime(peak, t + attack)
    out.gain.setValueAtTime(peak, t + Math.max(hold, attack + 0.02))
    out.gain.exponentialRampToValueAtTime(0.0001, end)

    voice.nodes.push(out, filter, lfo, lfoGain)
    for (const osc of oscs) this._src(voice, osc, t, end + 0.06)
    this._src(voice, lfo, t, end + 0.06)
  }

  _playRiser(ctx, graph, event, t) {
    const style = graph.style
    const vel = clamp(Number(event.vel) || 0.5, 0.05, 1)
    const hold = clamp((Number(event.dur) || 4) * graph.spb, 0.6, 16)
    const p = (STYLE_TIMBRE[style] && STYLE_TIMBRE[style].riser) || (style === "forest"
      ? { peak: 0.36, f0: 400, f1: 4200, q: 1.0, hp: 240, tone0: 196, tone1: 588, toneGain: 0.22 }
      : style === "battle"
        ? { peak: 0.43, f0: 240, f1: 7000, q: 1.5, hp: 150, tone0: 140, tone1: 560, toneGain: 0.38 }
        : { peak: 0.45, f0: 280, f1: 5200, q: 1.8, hp: 180, tone0: 110, tone1: 440, toneGain: 0.35 })
    const end = t + hold + 0.18
    const track = event.track === "fx" ? "fx" : "texture"
    const voice = this._newVoice(ctx, graph, track, t, -0.12)

    // Шумовой «взлёт»: bandpass-фильтр едет вверх, громкость растёт к концу.
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.Q.value = p.q
    bp.frequency.setValueAtTime(p.f0 * 0.8, t)
    bp.frequency.exponentialRampToValueAtTime(p.f1, t + hold)
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = p.hp
    const g = ctx.createGain()
    g.gain.value = 0.0001
    src.connect(bp)
    bp.connect(hp)
    hp.connect(g)
    g.connect(voice.head)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(p.peak * vel, t + hold * 0.93)
    g.gain.exponentialRampToValueAtTime(0.0001, t + hold + 0.16)

    // Тональный подъём (мягкий тон; для battle — более колючий).
    const osc = ctx.createOscillator()
    osc.type = "sawtooth"
    osc.frequency.setValueAtTime(p.tone0, t)
    osc.frequency.exponentialRampToValueAtTime(p.tone1, t + hold)
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = 3200
    lp.Q.value = 1.2
    const tg = ctx.createGain()
    tg.gain.value = 0.0001
    osc.connect(lp)
    lp.connect(tg)
    tg.connect(voice.head)
    const tonePeak = p.peak * vel * p.toneGain * 2
    tg.gain.setValueAtTime(0.0001, t)
    tg.gain.linearRampToValueAtTime(tonePeak, t + hold * 0.93)
    tg.gain.exponentialRampToValueAtTime(0.0001, t + hold + 0.14)

    voice.nodes.push(src, bp, hp, g, osc, lp, tg)
    this._src(voice, src, t, end + 0.04, 0.3)
    this._src(voice, osc, t, end + 0.04)
  }

  _playImpact(ctx, graph, event, t) {
    const style = graph.style
    const vel = clamp(Number(event.vel) || 0.6, 0.05, 1)
    const p = (STYLE_TIMBRE[style] && STYLE_TIMBRE[style].impact) || (style === "forest"
      ? { boom: 56, end: 30, boomGain: 0.27, noise: 0.16, splash: 0.14, dur: 1.2 }
      : style === "battle"
        ? { boom: 74, end: 32, boomGain: 0.32, noise: 0.21, splash: 0.22, dur: 1.15 }
        : { boom: 64, end: 32, boomGain: 0.33, noise: 0.2, splash: 0.22, dur: 1.25 })
    const track = event.track === "fx" ? "fx" : "texture"
    const voice = this._newVoice(ctx, graph, track, t, 0)
    const white = graph.buffers.white

    // Низкий «бум».
    const boom = ctx.createOscillator()
    boom.type = "sine"
    boom.frequency.setValueAtTime(p.boom, t)
    boom.frequency.exponentialRampToValueAtTime(p.end, t + 0.4)
    const bg = ctx.createGain()
    bg.gain.value = 0.0001
    boom.connect(bg)
    bg.connect(voice.head)
    bg.gain.setValueAtTime(0.0001, t)
    bg.gain.linearRampToValueAtTime(p.boomGain * vel, t + 0.012)
    bg.gain.exponentialRampToValueAtTime(0.0001, t + p.dur)

    // Низкочастотное «тело».
    const body = ctx.createBufferSource()
    body.buffer = white
    body.loop = true
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = 420
    lp.Q.value = 0.7
    const ng = ctx.createGain()
    ng.gain.value = 0.0001
    body.connect(lp)
    lp.connect(ng)
    ng.connect(voice.head)
    ng.gain.setValueAtTime(0.0001, t)
    ng.gain.linearRampToValueAtTime(p.noise * vel, t + 0.006)
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.65)

    // Верхний «всплеск».
    const splash = ctx.createBufferSource()
    splash.buffer = white
    splash.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = 3600
    const sg = ctx.createGain()
    sg.gain.value = 0.0001
    splash.connect(hp)
    hp.connect(sg)
    sg.connect(voice.head)
    sg.gain.setValueAtTime(0.0001, t)
    sg.gain.linearRampToValueAtTime(p.splash * vel, t + 0.004)
    sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.6)

    voice.nodes.push(boom, bg, body, lp, ng, splash, hp, sg)
    this._src(voice, boom, t, t + p.dur + 0.05)
    this._src(voice, body, t, t + 0.7, 0.2)
    this._src(voice, splash, t, t + 0.65, 0.9)
  }

  // ── Переходы (v2.9): reverse / downlift на шине fx ──

  /**
   * Reverse-тарелка: шумовой свелл с нарастанием к концу (обратная тарелка) +
   * поднимающийся тон. Пик приходится на конец события (вход в следующую секцию).
   */
  _playReverse(ctx, graph, event, t) {
    const vel = clamp(Number(event.vel) || 0.55, 0.05, 1)
    const hold = clamp((Number(event.dur) || 2) * graph.spb, 0.3, 8)
    const h = hash01(Math.round(event.beat * 480) * 67 + 811)
    const end = t + hold
    const voice = this._newVoice(ctx, graph, "fx", t, 0.14)
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.setValueAtTime(1800 + h * 700, t)
    hp.frequency.exponentialRampToValueAtTime(5200, end)
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.setValueAtTime(3000, t)
    bp.frequency.exponentialRampToValueAtTime(8200, end)
    bp.Q.value = 0.8
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(0.55 * vel, Math.max(t + 0.03, end - 0.02))
    g.gain.exponentialRampToValueAtTime(0.0001, end + 0.09)
    src.connect(hp)
    hp.connect(bp)
    bp.connect(g)
    g.connect(voice.head)

    // Тональный «подъём» (обратный колокольчик/свист) — тише шума.
    const osc = ctx.createOscillator()
    osc.type = "sine"
    osc.frequency.setValueAtTime(520, t)
    osc.frequency.exponentialRampToValueAtTime(1560, end)
    const og = ctx.createGain()
    og.gain.setValueAtTime(0.0001, t)
    og.gain.exponentialRampToValueAtTime(0.1 * vel, Math.max(t + 0.03, end - 0.02))
    og.gain.exponentialRampToValueAtTime(0.0001, end + 0.07)
    osc.connect(og)
    og.connect(voice.head)

    voice.nodes.push(src, hp, bp, g, osc, og)
    this._src(voice, src, t, end + 0.12, Math.min(h * 0.8, Math.max(0, white.duration - hold - 0.4)))
    this._src(voice, osc, t, end + 0.09)
  }

  /**
   * Downlift: нисходящий шумовой свип (bandpass 4200→320 Гц) + падающий тон
   * (240→62 Гц). Быстрая атака, спад к концу события.
   */
  _playDownlift(ctx, graph, event, t) {
    const vel = clamp(Number(event.vel) || 0.55, 0.05, 1)
    const hold = clamp((Number(event.dur) || 2) * graph.spb, 0.4, 8)
    const h = hash01(Math.round(event.beat * 480) * 71 + 907)
    const end = t + hold
    const voice = this._newVoice(ctx, graph, "fx", t, -0.1)
    const white = graph.buffers.white
    const src = ctx.createBufferSource()
    src.buffer = white
    src.loop = true
    const bp = ctx.createBiquadFilter()
    bp.type = "bandpass"
    bp.frequency.setValueAtTime(3600 + h * 900, t)
    bp.frequency.exponentialRampToValueAtTime(320, end)
    bp.Q.value = 0.9
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(0.42 * vel, t + 0.022)
    g.gain.exponentialRampToValueAtTime(0.0001, end)
    src.connect(bp)
    bp.connect(g)
    g.connect(voice.head)

    // Падающий тон (низкий «у-у-ух»).
    const osc = ctx.createOscillator()
    osc.type = "sine"
    osc.frequency.setValueAtTime(240 * (1 + h * 0.12), t)
    osc.frequency.exponentialRampToValueAtTime(62, end)
    const og = ctx.createGain()
    og.gain.setValueAtTime(0.0001, t)
    og.gain.exponentialRampToValueAtTime(0.14 * vel, t + 0.03)
    og.gain.exponentialRampToValueAtTime(0.0001, end)
    osc.connect(og)
    og.connect(voice.head)

    voice.nodes.push(src, bp, g, osc, og)
    this._src(voice, src, t, end + 0.06, Math.min(0.6 + h * 0.8, Math.max(0, white.duration - hold - 0.4)))
    this._src(voice, osc, t, end + 0.05)
  }
}
