import test from "node:test"
import assert from "node:assert/strict"

import {
  CENTERS,
  DEFAULT_DESIGN,
  PALETTES,
  STYLES,
  TIPS,
  compositeSvg,
  defaultDesign,
  isValidDesign,
  mulberry32,
  normalizeDesign,
  randomDesign,
  snowflakeSvg,
} from "../assets/js/snowflake/art.js"
import {
  CREATE_MS,
  GUESS_MS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PREVIEW_MS,
  REVEAL_MS,
  activePlayers,
  addPlayer,
  advanceReveal,
  applyGuess,
  chooseDetective,
  createInitialState,
  finishCreate,
  isValidState,
  restartGame,
  setDesign,
  setReady,
  startCreate,
  startGuessing,
  tickHost,
  timeoutGuess,
  topDetectives,
  uniquePlayerName,
} from "../assets/js/snowflake/core.js"

function buildRoom(count = 5, now = 10_000) {
  let state = createInitialState({ room: "SNOW36", hostId: "h1", hostName: "Аня", now })
  for (let index = 1; index < count; index += 1) {
    state = addPlayer(state, { playerId: `p${index}`, name: `Игрок ${index}`, now: now + index })
  }
  return state
}

function begin(count = 5, now = 10_000, seed = 42) {
  let state = buildRoom(count, now)
  state = startCreate(state, { hostId: "h1", now: now + 1_000 })
  state = finishCreate(state, { hostId: "h1", now: state.phaseEndsAt })
  state = startGuessing(state, { hostId: "h1", now: state.phaseEndsAt, random: mulberry32(seed) })
  return state
}

test("конструктор предлагает разные формы, палитры и валидные проекты", () => {
  assert.ok(STYLES.length >= 6)
  assert.ok(PALETTES.length >= 6)
  assert.ok(TIPS.length >= 5)
  assert.ok(CENTERS.length >= 6)
  assert.deepEqual(normalizeDesign(null), DEFAULT_DESIGN)
  assert.equal(isValidDesign(DEFAULT_DESIGN), true)

  const random = mulberry32(7)
  const designs = Array.from({ length: 12 }, () => randomDesign(random))
  for (const design of designs) assert.equal(isValidDesign(design), true)
  assert.ok(new Set(designs.map((design) => `${design.style}:${design.palette}:${design.arms}`)).size > 5)

  const broken = { ...DEFAULT_DESIGN, arms: 7, palette: "neon", branches: 9 }
  const normalized = normalizeDesign(broken)
  assert.equal(normalized.arms, 6)
  assert.equal(normalized.palette, "ice")
  assert.equal(normalized.branches, 3)
})

test("случайная снежинка по умолчанию воспроизводима и различается у игроков", () => {
  const first = defaultDesign("ROOM1", "p1", 123)
  const second = defaultDesign("ROOM1", "p1", 123)
  assert.deepEqual(first, second)
  const others = ["p2", "p3", "p4"].map((id) => JSON.stringify(defaultDesign("ROOM1", id, 123)))
  assert.ok(others.some((item) => item !== JSON.stringify(first)))
})

test("SVG-снежинка и составная снежинка собираются из допустимых элементов", () => {
  const svg = snowflakeSvg(DEFAULT_DESIGN)
  assert.match(svg, /^<svg /)
  assert.match(svg, /viewBox="0 0 400 400"/)
  assert.match(svg, /<line /)
  assert.match(svg, /<polygon /)

  const star = snowflakeSvg({ ...DEFAULT_DESIGN, style: "star", arms: 8, sparkle: false })
  assert.match(star, /fill-opacity="\.2"/)
  assert.notEqual(star, svg)

  const composite = compositeSvg([DEFAULT_DESIGN, DEFAULT_DESIGN, DEFAULT_DESIGN, DEFAULT_DESIGN], {
    targetQuadrant: 2,
    uid: "test",
  })
  assert.match(composite, /<clipPath id="test-q0">/)
  assert.match(composite, /<clipPath id="test-q3">/)
  assert.match(composite, /class="sn-target-frame"/)
  assert.match(composite, /stroke-width="5"/)
  assert.match(composite, /sn-target-badge/)
  assert.equal((composite.match(/<clipPath /g) || []).length, 4)
  // В SVG не должно попадать ничего из пользовательского имени или сырых данных.
  assert.doesNotMatch(composite, /undefined|NaN/)
})

test("имена очищаются, дубли получают суффикс, лимит участников соблюдается", () => {
  assert.equal(uniquePlayerName("  Аня   Иванова ", [{ id: "a", name: "Петя" }]), "Аня Иванова")
  assert.equal(uniquePlayerName("Аня", [{ id: "a", name: "Аня" }]), "Аня 2")
  assert.equal(uniquePlayerName("Аня", [{ id: "a", name: "Аня" }, { id: "b", name: "Аня 2" }]), "Аня 3")

  let state = createInitialState({ room: "R1", hostId: "h", hostName: "Аня", now: 100 })
  assert.equal(state.phase, "lobby")
  assert.equal(state.players.length, 1)
  assert.equal(isValidState(state), true)
  assert.equal(addPlayer(state, { playerId: "p1", name: "Аня", now: 101 }).players[1].name, "Аня 2")
  assert.equal(addPlayer(state, { playerId: "h", name: "Другой", now: 101 }).players.length, 1)
  for (let index = 1; index < MAX_PLAYERS; index += 1) {
    state = addPlayer(state, { playerId: `p${index}`, name: `Игрок ${index}`, now: 100 + index })
  }
  assert.equal(state.players.length, MAX_PLAYERS)
  assert.equal(addPlayer(state, { playerId: "extra", name: "Лишний", now: 200 }).players.length, MAX_PLAYERS)
})

test("мастерская длится 90 секунд, дизайн и готовность сохраняются в состоянии", () => {
  let state = buildRoom(4, 10_000)
  assert.equal(state.players.length, 4)
  const early = startCreate(state, { hostId: "h1", now: 20_000 })
  assert.equal(early.phase, "create")
  assert.equal(early.phaseEndsAt, 20_000 + CREATE_MS)
  assert.equal(isValidState(early), true)

  const design = { ...DEFAULT_DESIGN, style: "fern", arms: 8, branches: 3, palette: "violet", alternate: true }
  state = setDesign(early, { playerId: "p1", design, now: 21_000 })
  assert.deepEqual(state.players.find((player) => player.id === "p1").design, design)
  assert.equal(state.updatedAt, 21_000)
  state = setReady(state, { playerId: "p1", ready: true, now: 21_100 })
  assert.equal(state.players.find((player) => player.id === "p1").ready, true)
  assert.equal(state.players.find((player) => player.id === "h1").ready, false)

  // В лобби дизайн менять нельзя, как и управлять мастерской не её ведущему.
  const lobby = buildRoom(4, 10_000)
  assert.equal(setDesign(lobby, { playerId: "p1", design, now: 11_000 }), lobby)
  assert.equal(startCreate(lobby, { hostId: "p2", now: 11_000 }), lobby)
  assert.equal(startCreate(buildRoom(3, 10_000), { hostId: "h1", now: 11_000 }).phase, "lobby")
})

test("таймер сам переводит мастерскую в показ, а показ — в раунд", () => {
  let state = startCreate(buildRoom(5, 10_000), { hostId: "h1", now: 20_000 })
  const endCreate = state.phaseEndsAt
  assert.equal(tickHost(state, { now: endCreate - 1, random: mulberry32(1) }), state)
  state = tickHost(state, { now: endCreate, random: mulberry32(1) })
  assert.equal(state.phase, "preview")
  assert.equal(state.phaseEndsAt, endCreate + PREVIEW_MS)
  assert.equal(isValidState(state), true)

  state = tickHost(state, { now: state.phaseEndsAt - 1, random: mulberry32(2) })
  assert.equal(state.phase, "preview")
  state = tickHost(state, { now: state.phaseEndsAt, random: mulberry32(2) })
  assert.equal(state.phase, "guess")
  assert.equal(state.round.n, 1)
  assert.equal(state.phaseEndsAt - state.round.startedAt, GUESS_MS)
  assert.equal(isValidState(state), true)
})

test("в раунде четыре четверти, цель не равна сыщику и при наличии четырёх игроков все четверти разные", () => {
  for (const count of [4, 5, 8, 12]) {
    const state = begin(count, 10_000, 100 + count)
    const round = state.round
    const active = activePlayers(state).map((player) => player.id)
    assert.equal(round.parts.length, 4)
    assert.equal(round.parts[round.targetQuadrant], round.targetId)
    assert.ok(active.includes(round.targetId))
    assert.ok(active.includes(round.detectiveId))
    assert.notEqual(round.targetId, round.detectiveId)
    assert.equal(new Set(round.parts).size, 4)
    for (const id of round.parts) assert.ok(active.includes(id))
  }
  // При трёх и двух активных игроках части повторяются, но игра продолжается.
  for (const count of [3, 2]) {
    const base = begin(5, 10_000, 700 + count)
    const withFound = base.players.map((player, index) => ({ ...player, found: index < 5 - count }))
    const reveal = timeoutGuess({ ...base, players: withFound }, { now: 20_000 })
    const state = advanceReveal(reveal, { now: 20_100, random: mulberry32(710 + count) })
    assert.equal(state.phase, "guess")
    const round = state.round
    assert.equal(round.parts.length, 4)
    assert.equal(round.parts[round.targetQuadrant], round.targetId)
    assert.ok(activePlayers(state).some((player) => player.id === round.targetId))
    assert.notEqual(round.targetId, round.detectiveId)
    assert.equal(activePlayers(state).length, count)
  }
})

test("первый сыщик — ведущий, затем ход переходит по кругу среди оставшихся", () => {
  let state = begin(5, 10_000, 11)
  assert.equal(state.round.detectiveId, "h1")
  const activeOrder = ["h1", "p1", "p2", "p3", "p4"]
  const target = state.round.targetId
  assert.equal(chooseDetective(state), "h1")
  state = applyGuess(state, { playerId: "h1", targetId: target, now: 20_000 })
  state = advanceReveal(state, { now: 20_100, random: mulberry32(3) })
  const expectedNext = activeOrder.find((id) => id !== target && id !== "h1")
  assert.equal(state.round.detectiveId, expectedNext)
})

test("верный ответ засчитывается только сыщику, снежинка выбывает, счёт растёт", () => {
  const start = begin(5, 10_000, 21)
  const round = start.round
  const target = round.targetId
  const before = start.players.find((player) => player.id === round.detectiveId).score

  // Не сыщик не может отвечать.
  const other = round.parts.find((id) => id !== round.detectiveId)
  assert.equal(applyGuess(start, { playerId: other, targetId: target, now: 20_000 }), start)

  const guessed = applyGuess(start, { playerId: round.detectiveId, targetId: target, now: 20_000 })
  assert.equal(guessed.phase, "reveal")
  assert.equal(guessed.phaseEndsAt, 20_000 + REVEAL_MS)
  assert.equal(guessed.players.find((player) => player.id === target).found, true)
  assert.equal(guessed.players.find((player) => player.id === round.detectiveId).score, before + 1)
  assert.equal(guessed.lastResult.correct, true)
  assert.equal(guessed.lastResult.targetId, target)
  assert.equal(guessed.history.length, 1)
  assert.equal(isValidState(guessed), true)
  assert.ok(!activePlayers(guessed).some((player) => player.id === target))
})

test("неверный ответ и таймаут не выбывают снежинку, но передают ход", () => {
  let state = begin(5, 10_000, 31)
  const round = state.round
  // Берём имя, которое точно не является целью (может быть приманкой или сыщиком).
  const wrongTarget = state.players.find((player) => player.id !== round.targetId && player.id !== round.detectiveId).id
  const wrong = applyGuess(state, { playerId: round.detectiveId, targetId: wrongTarget, now: 20_000 })
  assert.equal(wrong.phase, "reveal")
  assert.equal(wrong.lastResult.correct, false)
  assert.equal(wrong.lastResult.timedOut, false)
  assert.equal(wrong.lastResult.guessedId, wrongTarget)
  assert.equal(wrong.players.filter((player) => player.found).length, 0)
  assert.equal(wrong.players.find((player) => player.id === round.detectiveId).score, 0)

  const afterWrong = advanceReveal(wrong, { now: 20_100, random: mulberry32(32) })
  assert.equal(afterWrong.phase, "guess")
  assert.equal(afterWrong.round.n, 2)
  assert.notEqual(afterWrong.round.detectiveId, round.detectiveId)
  assert.ok(activePlayers(afterWrong).some((player) => player.id === round.targetId))

  const timedOut = timeoutGuess(afterWrong, { now: 20_200 })
  assert.equal(timedOut.phase, "reveal")
  assert.equal(timedOut.lastResult.timedOut, true)
  assert.equal(timedOut.lastResult.guessedId, null)
  assert.equal(timedOut.players.filter((player) => player.found).length, 0)

  // После показа хост сам переходит к следующему раунду.
  const afterTimeout = tickHost(timedOut, { now: timedOut.phaseEndsAt, random: mulberry32(33) })
  assert.equal(afterTimeout.phase, "guess")
  assert.equal(afterTimeout.round.n, 3)
})

test("полная партия из пяти человек заканчивается последней снежинкой и подсчётом очков", () => {
  let state = begin(5, 10_000, 51)
  let now = 20_000
  let correctAnswers = 0
  let guard = 0
  while (state.phase === "guess" && guard < 20) {
    guard += 1
    const round = state.round
    state = applyGuess(state, { playerId: round.detectiveId, targetId: round.targetId, now })
    assert.equal(state.phase, "reveal")
    assert.equal(state.players.find((player) => player.id === round.targetId).found, true)
    correctAnswers += 1
    now += 100
    state = advanceReveal(state, { now, random: mulberry32(60 + guard) })
    now += 100
  }
  assert.equal(state.phase, "finished")
  assert.equal(correctAnswers, 4)
  assert.equal(state.history.length, 4)
  assert.equal(activePlayers(state).length, 1)
  assert.equal(state.winnerId, activePlayers(state)[0].id)
  assert.equal(state.round, null)
  assert.equal(state.phaseEndsAt, null)
  assert.equal(state.players.reduce((sum, player) => sum + player.score, 0), 4)
  assert.equal(topDetectives(state).length >= 1, true)
  assert.equal(isValidState(state), true)
})

test("в партии учитываются и ошибки: ими можно продлить игру, но не сломать её", () => {
  let state = begin(4, 10_000, 77)
  let now = 20_000
  let guard = 0
  while (state.phase === "guess" && guard < 40) {
    guard += 1
    const round = state.round
    if (guard === 1) {
      const wrong = state.players.find((player) => player.id !== round.targetId && player.id !== round.detectiveId)
      state = applyGuess(state, { playerId: round.detectiveId, targetId: wrong.id, now })
    } else if (guard === 2) {
      state = timeoutGuess(state, { now })
    } else {
      state = applyGuess(state, { playerId: round.detectiveId, targetId: round.targetId, now })
    }
    if (state.phase === "reveal") state = advanceReveal(state, { now: now + 100, random: mulberry32(80 + guard) })
    now += 200
  }
  assert.equal(state.phase, "finished")
  assert.equal(activePlayers(state).length, 1)
  assert.equal(state.history[0].correct, false)
  assert.equal(state.history[0].timedOut, false)
  assert.equal(state.history[1].timedOut, true)
  assert.equal(state.players.reduce((sum, player) => sum + player.score, 0), 3)
})

test("защита состояния и повторная игра", () => {
  const state = begin(5, 10_000, 91)
  assert.equal(isValidState(state), true)
  assert.equal(isValidState({ ...state, phase: "hack" }), false)
  assert.equal(isValidState({ ...state, round: { ...state.round, targetId: "p999" } }), false)
  assert.equal(isValidState({ ...state, players: [] }), false)

  let done = state
  let now = 20_000
  while (done.phase === "guess") {
    done = applyGuess(done, { playerId: done.round.detectiveId, targetId: done.round.targetId, now })
    done = advanceReveal(done, { now: now + 50, random: mulberry32(92 + done.roundNumber) })
    now += 100
  }
  assert.equal(done.phase, "finished")
  const oldDesigns = done.players.map((player) => JSON.stringify(player.design))
  assert.equal(restartGame(done, { hostId: "p1", now: 30_000 }), done)
  const again = restartGame(done, { hostId: done.hostId, now: 30_000 })
  assert.equal(again.phase, "lobby")
  assert.equal(again.round, null)
  assert.equal(again.winnerId, null)
  assert.equal(again.players.every((player) => player.found === false && player.score === 0 && player.ready === false), true)
  assert.equal(again.players.length, 5)
  assert.ok(again.players.some((player, index) => JSON.stringify(player.design) !== oldDesigns[index]))
  assert.equal(isValidState(again), true)
  assert.equal(startCreate(again, { hostId: done.hostId, now: 31_000 }).phase, "create")
})

test("во время показа и раундов новые игроки не добавляются", () => {
  const state = begin(5, 10_000, 101)
  assert.equal(addPlayer(state, { playerId: "late", name: "Поздний", now: 11_000 }).players.length, 5)
  assert.equal(state.players.length, 5)
  assert.equal(addPlayer(state, { playerId: "late", name: "Поздний", now: 11_000 }).phase, "guess")
  // Во время мастерской подключиться ещё можно.
  const create = buildRoom(4, 10_000)
  const started = startCreate(create, { hostId: "h1", now: 11_000 })
  const late = addPlayer(started, { playerId: "late", name: "Поздний", now: 12_000 })
  assert.equal(late.players.length, 5)
  assert.equal(late.phase, "create")
  assert.equal(isValidState(late), true)
})

test("вспомогательные проверки дают понятные значения для интерфейса", () => {
  assert.equal(MIN_PLAYERS, 4)
  assert.equal(PREVIEW_MS, 15_000)
  assert.equal(GUESS_MS, 20_000)
  assert.equal(REVEAL_MS, 3_500)
  const state = begin(5, 10_000, 111)
  assert.equal(activePlayers(state).length, 5)
  assert.equal(activePlayers({ ...state, players: state.players.map((player) => ({ ...player, found: true })) }).length, 0)
  assert.equal(topDetectives(state).length, 0)
})
