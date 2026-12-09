import assert from "node:assert/strict"
import test from "node:test"

import { diffSummary, lineDiff } from "../assets/js/diff.js"

test("line diff marks added and removed lines", () => {
  const changes = lineDiff("one\ntwo\n", "one\nthree\n")
  assert.deepEqual(diffSummary(changes), { added: 1, removed: 1 })
  assert.deepEqual(changes.filter((change) => change.type === "same").map((change) => change.text), ["one", ""])
})

test("line diff keeps unchanged content", () => {
  const changes = lineDiff("a\nb\nc", "a\nb\nc")
  assert.equal(changes.every((change) => change.type === "same"), true)
  assert.deepEqual(diffSummary(changes), { added: 0, removed: 0 })
})

test("line diff handles a new empty file", () => {
  const changes = lineDiff("", "hello\n")
  assert.deepEqual(diffSummary(changes), { added: 2, removed: 0 })
})
