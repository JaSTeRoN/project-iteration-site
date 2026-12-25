import assert from "node:assert/strict"
import test from "node:test"

import { isNewYearSeason, seasonToggleLabel } from "../assets/js/season-core.js"

test("new year season is active from December 20 through January 10", () => {
  assert.equal(isNewYearSeason(new Date(2026, 11, 19, 12)), false)
  assert.equal(isNewYearSeason(new Date(2026, 11, 20, 0)), true)
  assert.equal(isNewYearSeason(new Date(2026, 11, 31, 23)), true)
  assert.equal(isNewYearSeason(new Date(2027, 0, 1, 0)), true)
  assert.equal(isNewYearSeason(new Date(2027, 0, 10, 23)), true)
  assert.equal(isNewYearSeason(new Date(2027, 0, 11, 0)), false)
  assert.equal(isNewYearSeason(new Date(2027, 10, 30, 12)), false)
  assert.equal(isNewYearSeason(null), false)
})

test("season toggle label reflects the current state", () => {
  assert.match(seasonToggleLabel(true), /Выключить/)
  assert.match(seasonToggleLabel(false), /Включить/)
})
