import assert from "node:assert/strict"
import test from "node:test"

import {
  HUD,
  HUD_BAD_COUNTERS,
  PAIRS,
  PLATFORMER,
  PLATFORMER_LEVEL,
  PUZZLE,
  PUZZLE_INSTRUCTIONS,
  RUNNER,
  clamp,
  formatTime,
  platformAt,
  runnerObstacleVisible,
  runnerTelegraph,
} from "../assets/js/game-practice/core.js"

test("практика содержит четыре пары с вопросами и выводами", () => {
  assert.deepEqual(
    PAIRS.map((pair) => pair.id),
    ["platformer", "runner", "puzzle", "hud"],
  )
  for (const pair of PAIRS) {
    assert.ok(pair.question.length > 10)
    assert.ok(pair.conclusion.length > 10)
  }
})

test("пара 1: A запаздывает, B отзывчивая и прощает промахи", () => {
  assert.equal(PLATFORMER.bad.jumpDelay, 0.35)
  assert.equal(PLATFORMER.bad.coyote, 0)
  assert.equal(PLATFORMER.bad.jumpBuffer, 0)
  assert.equal(PLATFORMER.bad.landingLock, 0.2)
  assert.equal(PLATFORMER.bad.jumpSound, false)
  assert.equal(PLATFORMER.good.jumpDelay, 0)
  assert.equal(PLATFORMER.good.coyote, 0.1)
  assert.equal(PLATFORMER.good.jumpBuffer, 0.1)
  assert.equal(PLATFORMER.good.landingLock, 0)
  assert.equal(PLATFORMER.good.jumpSound, true)
  assert.equal(PLATFORMER.good.landingFeedback, true)
})

test("пара 1: платформы одинаковые и образуют ровные разрывы по 90 px", () => {
  const segments = PLATFORMER_LEVEL.segments
  assert.equal(segments.length, 6)
  for (let index = 1; index < segments.length; index += 1) {
    const previous = segments[index - 1]
    const gap = segments[index].x - (previous.x + previous.w)
    assert.equal(gap, 90)
  }
  assert.ok(platformAt(PLATFORMER_LEVEL.startX))
  assert.ok(platformAt(480))
  assert.equal(platformAt(481), null)
  assert.ok(platformAt(570))
  assert.ok(platformAt(PLATFORMER_LEVEL.finishX))
  assert.equal(platformAt(PLATFORMER_LEVEL.finishX + 200), null)
})

test("пара 2: телеграф 0,15 с против 0,8 с и одинаковый ритм препятствий", () => {
  assert.equal(runnerTelegraph("bad"), 0.15)
  assert.equal(runnerTelegraph("good"), 0.8)
  assert.equal(RUNNER.bad.shadow, false)
  assert.equal(RUNNER.bad.sound, false)
  assert.equal(RUNNER.good.shadow, true)
  assert.equal(RUNNER.good.sound, true)
  for (let index = 1; index < RUNNER.obstacles.length; index += 1) {
    assert.equal(RUNNER.obstacles[index].x - RUNNER.obstacles[index - 1].x, 320)
  }
  // За 0,5 с до столкновения A ещё ничего не показывает, B уже предупреждает.
  const playerWorldX = RUNNER.obstacles[0].x - 0.5 * RUNNER.speed
  assert.equal(runnerObstacleVisible(RUNNER.obstacles[0].x, playerWorldX, "bad"), false)
  assert.equal(runnerObstacleVisible(RUNNER.obstacles[0].x, playerWorldX, "good"), true)
  const lastMoment = RUNNER.obstacles[0].x - 0.1 * RUNNER.speed
  assert.equal(runnerObstacleVisible(RUNNER.obstacles[0].x, lastMoment, "bad"), true)
})

test("пара 3: в A ровно 8 строк инструкции, комната безопасна и проходима", () => {
  assert.equal(PUZZLE_INSTRUCTIONS.length, 8)
  assert.match(PUZZLE_INSTRUCTIONS[0], /вправо/)
  assert.match(PUZZLE_INSTRUCTIONS[6], /портал/)
  assert.equal(PUZZLE.corridorRow, 2)
  assert.deepEqual(PUZZLE.start, { x: 1, y: 2 })
  assert.deepEqual(PUZZLE.plate, { x: 3, y: 2 })
  assert.deepEqual(PUZZLE.gate, { x: 5, y: 2 })
  assert.deepEqual(PUZZLE.portal, { x: 6, y: 2 })
  // Плита встречается раньше ворот, а ворота — раньше портала.
  assert.ok(PUZZLE.start.x < PUZZLE.plate.x && PUZZLE.plate.x < PUZZLE.gate.x && PUZZLE.gate.x < PUZZLE.portal.x)
})

test("пара 4: 5 искр за 20 секунд и 12 индикаторов в плохом HUD", () => {
  assert.equal(HUD.goal, 5)
  assert.equal(HUD.sparks.length, 5)
  assert.equal(HUD.duration, 20)
  assert.equal(HUD_BAD_COUNTERS.length, 12)
  assert.equal(new Set(HUD_BAD_COUNTERS.map((counter) => counter.key)).size, 12)
  assert.ok(HUD_BAD_COUNTERS.some((counter) => counter.key === "sparks"))
  assert.ok(HUD_BAD_COUNTERS.some((counter) => counter.key === "time"))
  for (const spark of HUD.sparks) {
    assert.ok(spark.x >= HUD.bounds.minX && spark.x <= HUD.bounds.maxX)
    assert.ok(spark.y >= HUD.bounds.minY && spark.y <= HUD.bounds.maxY)
  }
})

test("вспомогательные функции форматирования и ограничений", () => {
  assert.equal(clamp(-5, 0, 10), 0)
  assert.equal(clamp(15, 0, 10), 10)
  assert.equal(clamp(5, 0, 10), 5)
  assert.equal(formatTime(12.5), "12,5")
  assert.equal(formatTime(-2), "0,0")
})
