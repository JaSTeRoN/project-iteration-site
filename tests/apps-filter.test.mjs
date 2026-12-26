import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

import {
  collectTagOptions,
  filtersAreActive,
  initAppsFilter,
  matchesApp,
  matchesSearchText,
  matchesToken,
  normalizeSearchText,
  searchTokens,
  tokenStem,
} from "../assets/js/apps-filter.js"

const appsHtml = readFileSync(new URL("../apps.html", import.meta.url), "utf8")

test("нормализация и словарь токенов не зависят от регистра и ё/е", () => {
  assert.equal(normalizeSearchText("  Ёлка   и   Дед  "), "елка и дед")
  assert.deepEqual(searchTokens("  Процедурная   Анимация "), ["процедурная", "анимация"])
  assert.deepEqual(searchTokens(""), [])
  assert.equal(tokenStem("музыка"), "музы")
  assert.equal(tokenStem("вороной"), "ворон")
  assert.equal(tokenStem("игры"), "игр")
  assert.equal(tokenStem("ван"), "ван")
  assert.equal(matchesToken("создадим музыку", "музыка"), true)
})

test("поиск по названию и описанию: несколько слов ищутся вместе, словоформы учитываются", () => {
  const voronoi = { title: "Диаграмма Вороного", tags: ["Алгоритм"] }
  assert.equal(matchesApp(voronoi, { title: "вороной" }), true)
  assert.equal(matchesApp(voronoi, { title: "ВОРОНОГО" }), true)
  assert.equal(matchesApp(voronoi, { title: "вороной карта" }), false)
  const soundtrack = { title: "Процедурный и адаптивный саундтрек", tags: ["Саунд-дизайн"] }
  assert.equal(matchesApp(soundtrack, { title: "адаптивный саундтрек" }), true)
  assert.equal(matchesApp(soundtrack, { title: "саунд" }), true)
  assert.equal(matchesApp(soundtrack, { title: "анимация" }), false)
  const assets = {
    title: "Генерация ассетов",
    description: "Изучи несколько различных способов автоматического создания материалов для игр с помощью алгоритмов и логики.",
    tags: ["Арт-дизайн", "Разработка"],
  }
  assert.equal(matchesApp(assets, { description: "способы создания" }), true)
  assert.equal(matchesApp(assets, { description: "музыка" }), false)
  // Поиск по описанию не должен находить по названию, и наоборот.
  assert.equal(matchesApp(assets, { title: "способы создания" }), false)
  assert.equal(matchesApp(assets, { description: "генерация ассетов" }), false)
  assert.equal(matchesApp(assets, { title: "генерация", description: "материалов" }), true)
  assert.equal(matchesApp(assets, { title: "генерация", description: "музыка" }), false)
})

test("плашки: любая выбранная по отдельности и все вместе (AND)", () => {
  const narrative = {
    title: "Генерация нарратива",
    tags: ["Нарративный дизайн", "Геймдизайн"],
  }
  const cards = { title: "Карточки геймдизайна", tags: ["Геймдизайн"] }
  const algorithm = { title: "Diamond-Square", tags: ["Алгоритм"] }
  assert.equal(matchesApp(narrative, { tags: ["Нарративный дизайн"] }), true)
  assert.equal(matchesApp(narrative, { tags: ["Нарративный дизайн", "Геймдизайн"] }), true)
  assert.equal(matchesApp(cards, { tags: ["Нарративный дизайн", "Геймдизайн"] }), false)
  assert.equal(matchesApp(cards, { tags: ["Геймдизайн"] }), true)
  assert.equal(matchesApp(algorithm, { tags: ["Геймдизайн"] }), false)
  assert.equal(matchesApp(algorithm, { tags: ["Алгоритм"] }), true)
  assert.equal(matchesApp(algorithm, { tags: [] }), true)
  // Текст и плашки складываются через И.
  assert.equal(matchesApp(narrative, { title: "нарратив", tags: ["Геймдизайн"] }), true)
  assert.equal(matchesApp(narrative, { title: "карточки", tags: ["Геймдизайн"] }), false)
})

test("активность фильтров и сбор существующих плашек", () => {
  assert.equal(filtersAreActive({}), false)
  assert.equal(filtersAreActive({ title: "   " }), false)
  assert.equal(filtersAreActive({ description: "  " }), false)
  assert.equal(filtersAreActive({ title: "ворон" }), true)
  assert.equal(filtersAreActive({ description: "шум" }), true)
  assert.equal(filtersAreActive({ tags: ["Алгоритм"] }), true)
  const records = [
    { tags: ["Алгоритм"] },
    { tags: ["Арт-дизайн", "Разработка"] },
    { tags: ["Разработка", "Арт-дизайн"] },
    { tags: ["Геймдизайн"] },
  ]
  assert.deepEqual(collectTagOptions(records), ["Алгоритм", "Арт-дизайн", "Разработка", "Геймдизайн"])
  assert.deepEqual(collectTagOptions([]), [])
})

test("страница приложений содержит локальный поиск и все карточки с исходными data-tag", () => {
  assert.match(appsHtml, /data-apps-filter\b/)
  assert.match(appsHtml, /data-apps-filter-title/)
  assert.match(appsHtml, /data-apps-filter-desc/)
  assert.match(appsHtml, /data-apps-filter-tags/)
  assert.match(appsHtml, /data-apps-sections/)
  assert.match(appsHtml, /<script type="module" src="assets\/js\/apps-filter\.js"><\/script>/)
  assert.match(appsHtml, /apps-filter-icon[\s\S]*?<svg[\s\S]*?<circle/)
  assert.match(appsHtml, /data-apps-filter-toggle[^>]*aria-expanded="false"[^>]*aria-controls="apps-filter-body"/)
  assert.match(appsHtml, /id="apps-filter-body"[^>]*data-apps-filter-body[^>]*hidden/)
  assert.match(appsHtml, /id="apps-filter-tags-label">Теги <em>/)
  assert.ok(!appsHtml.includes("Локальный поиск по названию"))
  assert.ok(!appsHtml.includes("Несколько слов в поле ищутся вместе"))
  assert.equal((appsHtml.match(/<a class="card"/g) || []).length, 15)
  const tags = [...appsHtml.matchAll(/<span class="tag[^"]*" data-tag="([^"]+)"/g)].map((match) => match[1])
  assert.equal(tags.length, 18)
  assert.deepEqual([...new Set(tags)], [
    "Алгоритм",
    "Арт-дизайн",
    "Разработка",
    "Нарративный дизайн",
    "Геймдизайн",
    "Саунд-дизайн",
    "Викторина",
    "Играем вместе",
  ])
  for (const text of [
    "Как из ограничений, темы и жанра игры определить базовые чувства игрока.",
    "Самый популярный клеточный автомат, имитирующий простейшую жизнь.",
    "Изучи несколько различных способов автоматического создания материалов для игр с помощью алгоритмов и логики.",
    "Давай оживим Вокселя, добавив ему скелетную анимацию и вторичные движения.",
    "Как с помощью простых узлов продумывать структуру сюжета.",
    "Создадим музыку, которая генерируется автоматически и подстраивается под происходящее на уровне!",
  ]) {
    assert.ok(appsHtml.includes(text), `нет описания: ${text}`)
  }
})

test("initAppsFilter безопасно выходит без DOM-разметки", () => {
  assert.equal(initAppsFilter({ querySelector: () => null }), null)
  assert.equal(initAppsFilter(null), null)
})
