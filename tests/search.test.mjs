import assert from "node:assert/strict"
import test from "node:test"

import { makeExcerpt, normalizeText, rankEntries, tokenize } from "../assets/js/search-core.js"

const entries = [
  {
    title: "Процедурные подземелья",
    body: "Генерация комнат и коридоров",
    meta: "Презентация",
    href: "one",
    titleNorm: normalizeText("Процедурные подземелья"),
    bodyNorm: normalizeText("Генерация комнат и коридоров"),
    metaNorm: normalizeText("Презентация"),
  },
  {
    title: "Шум Перлина",
    body: "Процедурный шум для ландшафта",
    meta: "Статья",
    href: "two",
    titleNorm: normalizeText("Шум Перлина"),
    bodyNorm: normalizeText("Процедурный шум для ландшафта"),
    metaNorm: normalizeText("Статья"),
  },
]

test("search normalization handles ё and punctuation", () => {
  assert.equal(normalizeText("Ёлка, шум!"), "елка шум")
  assert.equal(normalizeText("C++ и C#"), "c++ и c#")
  assert.deepEqual(tokenize("  Шум   Перлина "), ["шум", "перлина"])
  assert.deepEqual(tokenize("я"), [])
})

test("search ranks title matches above body matches", () => {
  const ranked = rankEntries(entries, "подземелья")
  assert.equal(ranked[0].href, "one")
})

test("search requires all query tokens", () => {
  assert.equal(rankEntries(entries, "шум ландшафта").length, 1)
  assert.equal(rankEntries(entries, "шум подземелья").length, 0)
})

test("excerpt includes the search term", () => {
  const excerpt = makeExcerpt("Длинный текст про процедурные подземелья и комнаты.", "подземелья", 60)
  assert.match(excerpt, /подземелья/i)
})
