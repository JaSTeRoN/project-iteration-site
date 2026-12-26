import { PALETTES, defaultDesign, isValidDesign, normalizeDesign } from "./art.js"

export const CREATE_MS = 90_000
export const PREVIEW_MS = 15_000
export const GUESS_MS = 20_000
export const REVEAL_MS = 3_500
export const MIN_PLAYERS = 4
export const MAX_PLAYERS = 12
export const PHASES = ["lobby", "create", "preview", "guess", "reveal", "finished"]

function cloneState(state) {
  return {
    ...state,
    players: state.players.map((player) => ({ ...player, design: { ...player.design } })),
    round: state.round
      ? { ...state.round, parts: [...state.round.parts] }
      : null,
    lastResult: state.lastResult ? { ...state.lastResult } : null,
    history: state.history.map((item) => ({ ...item })),
  }
}

export function normalizeName(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24)
}

export function uniquePlayerName(name, players, ownId = "") {
  const base = normalizeName(name) || "Игрок"
  const taken = new Set(players.filter((player) => player.id !== ownId).map((player) => player.name))
  if (!taken.has(base)) return base
  let suffix = 2
  while (taken.has(`${base} ${suffix}`)) suffix += 1
  return `${base} ${suffix}`
}

function normalizeScore(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function defaultDesignForSeat(room, playerId, salt, seat) {
  const design = defaultDesign(room, playerId, salt)
  return { ...design, palette: PALETTES[seat % PALETTES.length].id }
}

export function getPlayer(state, playerId) {
  return state?.players?.find((player) => player.id === playerId) || null
}

export function activePlayers(state) {
  return (state?.players || []).filter((player) => !player.found)
}

export function createInitialState({ room, hostId, hostName, now = Date.now() }) {
  const name = normalizeName(hostName) || "Ведущий"
  return {
    v: 1,
    room,
    hostId,
    createdAt: now,
    updatedAt: now,
    phase: "lobby",
    phaseEndsAt: null,
    players: [
      {
        id: hostId,
        name,
        design: defaultDesignForSeat(room, hostId, now, 0),
        ready: false,
        score: 0,
        found: false,
        foundAt: null,
        joinedAt: now,
      },
    ],
    round: null,
    lastResult: null,
    history: [],
    roundNumber: 0,
    lastDetectiveId: null,
    winnerId: null,
    finishedAt: null,
  }
}

/** Подключиться к комнате можно в лобби и во время мастерской. */
export function addPlayer(state, { playerId, name, now = Date.now() }) {
  if (!state || !["lobby", "create"].includes(state.phase)) return state
  if (typeof playerId !== "string" || !playerId) return state
  if (state.players.some((player) => player.id === playerId)) return state
  if (state.players.length >= MAX_PLAYERS) return state
  const next = cloneState(state)
  next.players.push({
    id: playerId,
    name: uniquePlayerName(name, next.players),
    design: defaultDesignForSeat(next.room, playerId, now, next.players.length),
    ready: false,
    score: 0,
    found: false,
    foundAt: null,
    joinedAt: now,
  })
  next.updatedAt = now
  return next
}

/** Игрок присылает только что собранную снежинку; хост сохраняет её. */
export function setDesign(state, { playerId, design, now = Date.now() }) {
  if (!state || state.phase !== "create") return state
  const player = getPlayer(state, playerId)
  if (!player) return state
  const next = cloneState(state)
  const target = next.players.find((item) => item.id === playerId)
  target.design = normalizeDesign(design)
  next.updatedAt = now
  return next
}

export function setReady(state, { playerId, ready = true, now = Date.now() }) {
  if (!state || state.phase !== "create") return state
  if (!getPlayer(state, playerId)) return state
  const next = cloneState(state)
  next.players.find((item) => item.id === playerId).ready = Boolean(ready)
  next.updatedAt = now
  return next
}

export function startCreate(state, { hostId = "", now = Date.now() } = {}) {
  if (!state || state.phase !== "lobby") return state
  if (hostId && state.hostId !== hostId) return state
  if (state.players.length < MIN_PLAYERS) return state
  const next = cloneState(state)
  next.phase = "create"
  next.phaseEndsAt = now + CREATE_MS
  next.round = null
  next.lastResult = null
  next.history = []
  next.roundNumber = 0
  next.lastDetectiveId = null
  next.winnerId = null
  next.finishedAt = null
  next.updatedAt = now
  next.players = next.players.map((player) => ({
    ...player,
    design: normalizeDesign(player.design),
    ready: false,
    score: 0,
    found: false,
    foundAt: null,
  }))
  return next
}

export function finishCreate(state, { hostId = "", now = Date.now() } = {}) {
  if (!state || state.phase !== "create") return state
  if (hostId && state.hostId !== hostId) return state
  const next = cloneState(state)
  next.players = next.players.map((player) => ({ ...player, design: normalizeDesign(player.design) }))
  next.phase = "preview"
  next.phaseEndsAt = now + PREVIEW_MS
  next.round = null
  next.lastResult = null
  next.updatedAt = now
  return next
}

function pick(list, random) {
  return list[Math.floor(random() * list.length)] || list[0]
}

function shuffle(list, random) {
  const result = [...list]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[result[index], result[other]] = [result[other], result[index]]
  }
  return result
}

/** Следующий сыщик — по кругу среди тех, чья снежинка ещё не разгадана. */
export function chooseDetective(state, activeIds = activePlayers(state).map((player) => player.id)) {
  const order = state.players.map((player) => player.id).filter((id) => activeIds.includes(id))
  if (!order.length) return null
  const lastId = state.lastDetectiveId
  if (!lastId) return order[0]
  if (order.includes(lastId)) return order[(order.indexOf(lastId) + 1) % order.length]
  const all = state.players.map((player) => player.id)
  const lastPosition = all.indexOf(lastId)
  return order.find((id) => all.indexOf(id) > lastPosition) || order[0]
}

function finishedState(state, active, now) {
  return {
    ...state,
    phase: "finished",
    phaseEndsAt: null,
    round: null,
    winnerId: active[0]?.id || null,
    finishedAt: now,
    updatedAt: now,
  }
}

function buildRound(state, { now = Date.now(), random = Math.random } = {}) {
  const active = activePlayers(state).map((player) => player.id)
  if (active.length <= 1) return finishedState(state, active, now)
  const detectiveId = chooseDetective(state)
  const targetPool = active.filter((id) => id !== detectiveId)
  if (!targetPool.length) return finishedState(state, active, now)
  const targetId = pick(targetPool, random)
  const decoyPool = active.filter((id) => id !== targetId)
  const decoys = shuffle(decoyPool, random).slice(0, 3)
  while (decoys.length < 3) decoys.push(pick(decoyPool, random))
  const targetQuadrant = Math.floor(random() * 4)
  const slots = [0, 1, 2, 3].filter((slot) => slot !== targetQuadrant)
  const shuffledDecoys = shuffle(decoys, random)
  const parts = new Array(4).fill(null)
  parts[targetQuadrant] = targetId
  slots.forEach((slot, index) => {
    parts[slot] = shuffledDecoys[index]
  })
  const roundNumber = (Number(state.roundNumber) || 0) + 1
  return {
    ...state,
    phase: "guess",
    phaseEndsAt: now + GUESS_MS,
    roundNumber,
    round: {
      n: roundNumber,
      detectiveId,
      targetId,
      targetQuadrant,
      parts,
      startedAt: now,
    },
    lastResult: null,
    updatedAt: now,
  }
}

/** Хост запускает раунды досрочно или после показа; автоматически — по таймеру. */
export function startGuessing(state, { hostId = "", now = Date.now(), random = Math.random } = {}) {
  if (!state || state.phase !== "preview") return state
  if (hostId && state.hostId !== hostId) return state
  return buildRound(state, { now, random })
}

export function applyGuess(state, { playerId, targetId, now = Date.now() }) {
  if (!state || state.phase !== "guess" || !state.round) return state
  const round = state.round
  if (playerId !== round.detectiveId) return state
  const target = getPlayer(state, targetId)
  if (!target || target.found) return state

  const correct = targetId === round.targetId
  const next = cloneState(state)
  if (correct) {
    const foundPlayer = next.players.find((player) => player.id === targetId)
    foundPlayer.found = true
    foundPlayer.foundAt = now
    const detective = next.players.find((player) => player.id === round.detectiveId)
    detective.score = normalizeScore(detective.score) + 1
  }
  const result = {
    correct,
    timedOut: false,
    n: round.n,
    detectiveId: round.detectiveId,
    guessedId: targetId,
    targetId: round.targetId,
    targetQuadrant: round.targetQuadrant,
    at: now,
  }
  next.phase = "reveal"
  next.phaseEndsAt = now + REVEAL_MS
  next.lastResult = result
  next.history.push(result)
  next.updatedAt = now
  return next
}

export function timeoutGuess(state, { now = Date.now() } = {}) {
  if (!state || state.phase !== "guess" || !state.round) return state
  const round = state.round
  const next = cloneState(state)
  const result = {
    correct: false,
    timedOut: true,
    n: round.n,
    detectiveId: round.detectiveId,
    guessedId: null,
    targetId: round.targetId,
    targetQuadrant: round.targetQuadrant,
    at: now,
  }
  next.phase = "reveal"
  next.phaseEndsAt = now + REVEAL_MS
  next.lastResult = result
  next.history.push(result)
  next.updatedAt = now
  return next
}

/** Закрыть показ ответа: либо следующий раунд, либо финал. */
export function advanceReveal(state, { now = Date.now(), random = Math.random } = {}) {
  if (!state || state.phase !== "reveal") return state
  const active = activePlayers(state)
  if (active.length <= 1) return finishedState(state, active, now)
  const previousDetective = state.round?.detectiveId || state.lastDetectiveId
  return buildRound(
    { ...cloneState(state), lastDetectiveId: previousDetective, updatedAt: now },
    { now, random },
  )
}

/** Хост вызывает это каждые ~250 мс: фазы сменяются сами по таймеру. */
export function tickHost(state, { now = Date.now(), random = Math.random } = {}) {
  if (!state || !Number.isFinite(state.phaseEndsAt) || now < state.phaseEndsAt) return state
  if (state.phase === "create") return finishCreate(state, { hostId: state.hostId, now })
  if (state.phase === "preview") return startGuessing(state, { hostId: state.hostId, now, random })
  if (state.phase === "guess") return timeoutGuess(state, { now })
  if (state.phase === "reveal") return advanceReveal(state, { now, random })
  return state
}

/** Новая игра с теми же участниками: свежие случайные снежинки и обнулённый счёт. */
export function restartGame(state, { hostId = "", now = Date.now() } = {}) {
  if (!state || !["finished", "lobby"].includes(state.phase)) return state
  if (hostId && state.hostId !== hostId) return state
  const next = cloneState(state)
  next.phase = "lobby"
  next.phaseEndsAt = null
  next.round = null
  next.lastResult = null
  next.history = []
  next.roundNumber = 0
  next.lastDetectiveId = null
  next.winnerId = null
  next.finishedAt = null
  next.updatedAt = now
  next.players = next.players.map((player, index) => ({
    ...player,
    design: defaultDesignForSeat(next.room, player.id, `${now}:${index}`, index),
    ready: false,
    score: 0,
    found: false,
    foundAt: null,
  }))
  return next
}

export function isValidState(state) {
  if (!state || typeof state !== "object" || state.v !== 1) return false
  if (typeof state.room !== "string" || !state.room) return false
  if (!PHASES.includes(state.phase)) return false
  if (!Array.isArray(state.players) || state.players.length < 1 || state.players.length > MAX_PLAYERS) return false
  if (typeof state.hostId !== "string" || !state.players.some((player) => player.id === state.hostId)) return false
  for (const player of state.players) {
    if (!player || typeof player.id !== "string" || typeof player.name !== "string") return false
    if (!isValidDesign(player.design)) return false
    if (!Number.isFinite(player.score) || player.score < 0) return false
    if (typeof player.found !== "boolean" || typeof player.ready !== "boolean") return false
  }
  if (!Array.isArray(state.history)) return false
  if (state.phaseEndsAt !== null && !Number.isFinite(state.phaseEndsAt)) return false
  if (state.round) {
    if (typeof state.round.detectiveId !== "string" || typeof state.round.targetId !== "string") return false
    if (!Number.isInteger(state.round.targetQuadrant) || state.round.targetQuadrant < 0 || state.round.targetQuadrant > 3) return false
    if (!Array.isArray(state.round.parts) || state.round.parts.length !== 4) return false
    if (state.round.parts.some((id) => typeof id !== "string")) return false
    if (state.round.parts[state.round.targetQuadrant] !== state.round.targetId) return false
  }
  if (["guess", "reveal"].includes(state.phase) && !state.round) return false
  return true
}

export function topDetectives(state) {
  if (!state) return []
  const max = Math.max(0, ...state.players.map((player) => player.score || 0))
  if (max <= 0) return []
  return state.players.filter((player) => player.score === max)
}
