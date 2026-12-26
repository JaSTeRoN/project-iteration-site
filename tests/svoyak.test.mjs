import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import test from "node:test"

import {
  CATEGORIES,
  MAX_PLAYERS,
  MELODIES,
  MIN_PLAYERS,
  QUESTIONS,
  QUESTION_TIME_MS,
  VALUES,
  addPlayer,
  answerQuestion,
  createInitialState,
  formatScore,
  generateRoomCode,
  getOutcome,
  getQuestion,
  getStandings,
  isValidState,
  nextTurn,
  noteFrequency,
  normalizeName,
  remainingQuestions,
  restartGame,
  roomFromSearch,
  selectQuestion,
  startGame,
  timeoutQuestion,
  turnPlayer,
  uniquePlayerName,
} from "../assets/js/svoyak/core.js"

test("колода новогодней викторины: 4 темы по 5 вопросов с четырьмя вариантами и пояснениями", () => {
  assert.equal(CATEGORIES.length, 4)
  assert.deepEqual(CATEGORIES.map((category) => category.id), ["newyear", "games", "algorithms", "lectures"])
  assert.equal(QUESTIONS.length, 20)
  assert.equal(new Set(QUESTIONS.map((question) => question.id)).size, 20)
  for (const category of CATEGORIES) {
    const questions = QUESTIONS.filter((question) => question.category === category.id)
    assert.deepEqual(questions.map((question) => question.value), VALUES)
    for (const question of questions) {
      assert.equal(question.options.length, 4)
      assert.equal(new Set(question.options).size, 4)
      assert.ok(Number.isInteger(question.correct) && question.correct >= 0 && question.correct < 4)
      assert.ok(question.explanation.length > 10)
      assert.ok(question.question.length > 5)
    }
  }
  const media = QUESTIONS.filter((question) => question.media)
  const mediaImages = media.filter((question) => question.media.type === "image")
  assert.equal(mediaImages.length, 6)
  assert.deepEqual(mediaImages.map((question) => question.id), [
    "newyear-200",
    "games-200",
    "games-400",
    "algorithms-200",
    "algorithms-400",
    "lectures-300",
  ])
  assert.equal(media.filter((question) => question.media.type === "audio").length, 1)
  assert.equal(getQuestion("newyear-300").media.melody, "jingle-bells")
  for (const question of mediaImages) {
    assert.match(question.media.src, /^assets\/quiz\//, `${question.id}: картинка должна лежать в assets/quiz`)
    assert.ok(existsSync(new URL(`../${question.media.src}`, import.meta.url)), `нет файла ${question.media.src}`)
    assert.ok((question.media.alt || "").length > 10, `${question.id}: нужен описательный alt`)
    assert.ok((question.media.caption || "").length > 3, `${question.id}: нужна подпись`)
  }
  assert.equal(QUESTIONS.every((question) => !question.optionMedia), true)
  assert.ok(existsSync(new URL("../assets/quiz/CREDITS.md", import.meta.url)), "нет файла с атрибуцией изображений")
  assert.ok(MELODIES["jingle-bells"].length > 15)
  assert.ok(Math.abs(noteFrequency("A4") - 440) < 0.01)
  assert.ok(Math.abs(noteFrequency("E4") - 329.63) < 0.1)
})

test("лобби: ведущий — игрок, имена очищаются, дубли получают суффикс, старт с двух игроков", () => {
  const now = 1_000
  let state = createInitialState({ room: "room-1", hostId: "host", hostName: "  Дед   Мороз  ", now })
  assert.equal(state.phase, "lobby")
  assert.equal(state.hostId, "host")
  assert.deepEqual(state.players, [{ id: "host", name: "Дед Мороз", score: 0, joinedAt: now }])
  assert.equal(normalizeName("  Аня   и  Ваня "), "Аня и Ваня")
  assert.equal(normalizeName("x".repeat(100)).length, 24)
  assert.equal(uniquePlayerName("Аня", [{ id: "a", name: "Аня" }, { id: "b", name: "Аня 2" }]), "Аня 3")
  assert.equal(addPlayer(state, { playerId: "p1", name: "Снегурочка", now: now + 1 }).players.length, 2)
  state = addPlayer(state, { playerId: "p1", name: "Снегурочка", now: now + 1 })
  state = addPlayer(state, { playerId: "p2", name: "Снегурочка", now: now + 2 })
  assert.equal(state.players[1].name, "Снегурочка")
  assert.equal(state.players[2].name, "Снегурочка 2")
  // Повторный join с тем же id идемпотентен.
  assert.equal(addPlayer(state, { playerId: "p1", name: "Другое имя", now: now + 3 }).players[1].name, "Снегурочка")
  assert.equal(addPlayer(state, { playerId: "p1", name: "Другое имя" }), state)
  assert.equal(startGame(state, { now, hostId: "not-host" }), state)
  const started = startGame(state, { now: now + 4, hostId: "host" })
  assert.equal(started.phase, "board")
  assert.equal(turnPlayer(started).id, "host")
  assert.equal(remainingQuestions(started), 20)
  assert.equal(started.closed.length, 0)
  // Один игрок — старт недоступен.
  const solo = createInitialState({ room: "room-2", hostId: "host", hostName: "Один", now })
  assert.equal(startGame(solo, { now, hostId: "host" }).phase, "lobby")
})

test("ходы: выбрать вопрос может только текущий игрок, затем отвечает только он", () => {
  let state = createInitialState({ room: "room-1", hostId: "host", hostName: "Ведущий", now: 1000 })
  state = addPlayer(state, { playerId: "p1", name: "Игрок 1", now: 1001 })
  state = addPlayer(state, { playerId: "p2", name: "Игрок 2", now: 1002 })
  state = startGame(state, { now: 2000, hostId: "host" })
  assert.equal(turnPlayer(state).id, "host")

  // Не свой ход — выбор игнорируется.
  assert.equal(selectQuestion(state, { playerId: "p1", qid: "newyear-100", now: 2100 }), state)

  state = selectQuestion(state, { playerId: "host", qid: "newyear-100", now: 2100 })
  assert.equal(state.phase, "question")
  assert.equal(state.current.qid, "newyear-100")
  assert.equal(state.current.playerId, "host")
  assert.equal(state.current.deadlineAt, 2100 + QUESTION_TIME_MS)

  // Чужой ответ не принимается; повторный выбор тоже.
  assert.equal(answerQuestion(state, { playerId: "p1", qid: "newyear-100", choice: 0, now: 2200 }), state)
  assert.equal(selectQuestion(state, { playerId: "p1", qid: "games-100", now: 2200 }), state)

  const question = getQuestion("newyear-100")
  state = answerQuestion(state, { playerId: "host", qid: "newyear-100", choice: question.correct, now: 2300 })
  assert.equal(state.phase, "reveal")
  assert.equal(state.players.find((player) => player.id === "host").score, 100)
  assert.equal(state.closed.includes("newyear-100"), true)
  assert.equal(state.current.correct, true)
  assert.equal(state.current.gained, 100)
  assert.equal(state.current.chosen, question.correct)

  // После ответа ход переходит следующему по очереди; вопрос уже закрыт.
  state = nextTurn(state, { now: 3000 })
  assert.equal(state.phase, "board")
  assert.equal(turnPlayer(state).id, "p1")
  assert.equal(state.current, null)
  assert.equal(selectQuestion(state, { playerId: "p1", qid: "newyear-100", now: 3001 }).phase, "board")

  // Неверный ответ не приносит очков, но закрывает вопрос и передаёт ход.
  state = selectQuestion(state, { playerId: "p1", qid: "games-100", now: 3100 })
  state = answerQuestion(state, { playerId: "p1", qid: "games-100", choice: 0, now: 3200 })
  assert.equal(state.phase, "reveal")
  assert.equal(state.players.find((player) => player.id === "p1").score, 0)
  assert.equal(state.current.correct, false)
  state = nextTurn(state, { now: 3300 })
  assert.equal(turnPlayer(state).id, "p2")
})

test("таймаут закрывает вопрос без очков и не ломает очередь", () => {
  let state = createInitialState({ room: "room-1", hostId: "host", hostName: "Ведущий", now: 1000 })
  state = addPlayer(state, { playerId: "p1", name: "Игрок 1", now: 1001 })
  state = startGame(state, { now: 2000, hostId: "host" })
  state = selectQuestion(state, { playerId: "host", qid: "algorithms-100", now: 2100 })
  state = timeoutQuestion(state, { now: 2100 + QUESTION_TIME_MS })
  assert.equal(state.phase, "reveal")
  assert.equal(state.current.timedOut, true)
  assert.equal(state.current.correct, false)
  assert.equal(state.current.chosen, null)
  assert.equal(state.players.every((player) => player.score === 0), true)
  assert.equal(state.closed.includes("algorithms-100"), true)
  state = nextTurn(state, { now: 9000 })
  assert.equal(turnPlayer(state).id, "p1")
})

test("игра заканчивается после всех 20 вопросов; счёт складывается из стоимости", () => {
  let state = createInitialState({ room: "room-1", hostId: "host", hostName: "Ведущий", now: 1000 })
  state = addPlayer(state, { playerId: "p1", name: "Игрок 1", now: 1001 })
  state = addPlayer(state, { playerId: "p2", name: "Игрок 2", now: 1002 })
  state = startGame(state, { now: 2000, hostId: "host" })
  let now = 3000
  let guard = 0
  while (state.phase !== "finished" && guard < 100) {
    guard += 1
    if (state.phase === "board") {
      const player = turnPlayer(state)
      const question = QUESTIONS.find((item) => !state.closed.includes(item.id))
      state = selectQuestion(state, { playerId: player.id, qid: question.id, now })
      now += 10
    } else if (state.phase === "question") {
      const question = getQuestion(state.current.qid)
      state = answerQuestion(state, {
        playerId: state.current.playerId,
        qid: question.id,
        choice: question.correct,
        now,
      })
      now += 10
    } else if (state.phase === "reveal") {
      state = nextTurn(state, { now })
      now += 10
    }
  }
  assert.equal(state.phase, "finished")
  assert.equal(state.closed.length, 20)
  assert.equal(remainingQuestions(state), 0)
  assert.equal(state.current, null)
  assert.equal(state.last.correct, true)
  assert.equal(state.last.qid, QUESTIONS[QUESTIONS.length - 1].id)
  const total = state.players.reduce((sum, player) => sum + player.score, 0)
  assert.equal(total, 100 * 4 + 200 * 4 + 300 * 4 + 400 * 4 + 500 * 4)
  const outcome = getOutcome(state.players)
  assert.equal(outcome.standings.length, 3)
  assert.equal(outcome.standings[0].place, 1)
  assert.ok(outcome.winners.length >= 1)
  assert.ok(outcome.prizeWinners.length >= 1)
  // Лидер не может быть ниже второго места.
  assert.equal(outcome.standings[0].score, Math.max(...state.players.map((player) => player.score)))
})

test("ничьи: одинаковый счёт делит место; победители и призёры считаются корректно", () => {
  const players = [
    { id: "a", name: "Аня", score: 500, joinedAt: 1 },
    { id: "b", name: "Боря", score: 500, joinedAt: 2 },
    { id: "c", name: "Вера", score: 300, joinedAt: 3 },
    { id: "d", name: "Гоша", score: 200, joinedAt: 4 },
  ]
  const standings = getStandings(players)
  assert.deepEqual(standings.map((player) => player.place), [1, 1, 3, 4])
  const outcome = getOutcome(players)
  assert.deepEqual(outcome.winners.map((player) => player.name), ["Аня", "Боря"])
  assert.deepEqual(outcome.prizeWinners.map((player) => player.name), ["Аня", "Боря", "Вера"])
  assert.equal(outcome.topScore, 500)
  // Один победитель и два вторых места: призёров трое.
  const second = getOutcome([
    { id: "a", name: "Аня", score: 500, joinedAt: 1 },
    { id: "b", name: "Боря", score: 300, joinedAt: 2 },
    { id: "c", name: "Вера", score: 300, joinedAt: 3 },
  ])
  assert.deepEqual(second.winners.map((player) => player.name), ["Аня"])
  assert.deepEqual(second.prizeWinners.map((player) => player.place), [1, 2, 2])
  assert.deepEqual([...second.standings].sort((a, b) => a.name.localeCompare(b.name, "ru")).map((player) => player.name), ["Аня", "Боря", "Вера"])
})

test("рестарт обнуляет счёт и закрытые вопросы, сохраняя игроков; состояние валидируется", () => {
  let state = createInitialState({ room: "room-1", hostId: "host", hostName: "Ведущий", now: 1000 })
  state = addPlayer(state, { playerId: "p1", name: "Игрок 1", now: 1001 })
  state = startGame(state, { now: 2000, hostId: "host" })
  state = selectQuestion(state, { playerId: "host", qid: "newyear-400", now: 2100 })
  state = answerQuestion(state, { playerId: "host", qid: "newyear-400", choice: 3, now: 2200 })
  assert.equal(state.players[0].score, 400)
  assert.equal(isValidState(state), true)
  // Рестарт доступен только из финала.
  assert.equal(restartGame(state, { now: 2500 }), state)

  // Принудительно доводим до финала и перезапускаем.
  let finished = { ...state, phase: "finished", closed: QUESTIONS.map((question) => question.id), current: null }
  finished = restartGame(finished, { now: 3000 })
  assert.equal(finished.phase, "board")
  assert.equal(finished.round, 2)
  assert.equal(finished.closed.length, 0)
  assert.equal(finished.players.every((player) => player.score === 0), true)
  assert.deepEqual(finished.players.map((player) => player.id), ["host", "p1"])
  assert.equal(turnPlayer(finished).id, "host")

  assert.equal(isValidState(null), false)
  assert.equal(isValidState({}), false)
  assert.equal(isValidState({ ...createInitialState({ room: "x", hostId: "h", hostName: "H" }), phase: "nope" }), false)
  assert.equal(isValidState({ ...createInitialState({ room: "x", hostId: "h", hostName: "H" }), closed: ["nope"] }), false)
  assert.equal(isValidState({ ...createInitialState({ room: "x", hostId: "h", hostName: "H" }), current: { qid: "nope", playerId: "h", deadlineAt: 1 } }), false)
})

test("вспомогательные функции: комната, имя, лимит игроков, формат счёта", () => {
  assert.deepEqual(roomFromSearch("?room=NY-2027&host=1"), { room: "ny-2027", isHost: true })
  assert.deepEqual(roomFromSearch("?room=bad%20room"), { room: "", isHost: false })
  assert.deepEqual(roomFromSearch(""), { room: "", isHost: false })
  assert.equal(generateRoomCode(() => 0).length, 6)
  assert.equal(formatScore(300), "300")
  assert.equal(formatScore("x"), "0")
  let state = createInitialState({ room: "room-1", hostId: "host", hostName: "Ведущий", now: 1000 })
  for (let index = 0; index < MAX_PLAYERS + 5; index += 1) {
    state = addPlayer(state, { playerId: `p${index}`, name: `Игрок ${index}`, now: 1000 + index })
  }
  assert.equal(state.players.length, MAX_PLAYERS)
  assert.equal(MIN_PLAYERS, 2)
})
