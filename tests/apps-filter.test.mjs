import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

import {
  collectTagOptions,
  filtersAreActive,
  initAppsFilter,
  keywordList,
  matchesApp,
  matchesSearchText,
  matchesToken,
  normalizeSearchText,
  searchTokens,
  tokenStem,
} from "../assets/js/apps-filter.js"

const appsHtml = readFileSync(new URL("../apps.html", import.meta.url), "utf8")
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")

test("нормализация и словарь токенов не зависят от регистра и ё/е", () => {
  assert.equal(normalizeSearchText("  Ёлка   и   Дед  "), "елка и дед")
  assert.deepEqual(searchTokens("  Процедурная   Анимация "), ["процедурная", "анимация"])
  assert.deepEqual(searchTokens(""), [])
  assert.equal(tokenStem("музыка"), "музык")
  assert.equal(tokenStem("вороной"), "ворон")
  assert.equal(tokenStem("игры"), "игры")
  assert.equal(tokenStem("колода"), "колод")
  assert.equal(tokenStem("lloyd"), "lloyd")
  assert.equal(tokenStem("ван"), "ван")
  assert.equal(matchesToken("создадим музыку", "музыка"), true)
  assert.equal(matchesToken("follow-through", "lloyd"), false)
})

test("ключевые слова хранятся строкой через запятую или массивом", () => {
  assert.deepEqual(keywordList("Voronoi, Lloyd, Делоне"), ["Voronoi", "Lloyd", "Делоне"])
  assert.deepEqual(keywordList("Конвей; Конвея; Conway"), ["Конвей", "Конвея", "Conway"])
  assert.deepEqual(keywordList(["сюжет", " граф "]), ["сюжет", "граф"])
  assert.deepEqual(keywordList(""), [])
  assert.deepEqual(keywordList(null), [])
})

test("единое поле ищет по названию, описанию и скрытым ключевым словам", () => {
  const voronoi = {
    title: "Диаграмма Вороного",
    description: "Построй диаграмму Вороного по шагам, сгладь её релаксацией Ллойда и попробуй песочницу.",
    keywords: ["Voronoi", "Voronoi diagram", "Lloyd", "Делоне", "ячейки"],
    tags: ["Алгоритм"],
  }
  // Название и словоформы.
  assert.equal(matchesApp(voronoi, { query: "вороной" }), true)
  assert.equal(matchesApp(voronoi, { query: "ВОРОНОГО" }), true)
  // Скрытые ключевые слова, которых нет ни в названии, ни в описании.
  assert.equal(matchesApp(voronoi, { query: "Voronoi" }), true)
  assert.equal(matchesApp(voronoi, { query: "voronoi lloyd" }), true)
  assert.equal(matchesApp(voronoi, { query: "Делоне" }), true)
  // Несколько слов ищутся вместе.
  assert.equal(matchesApp(voronoi, { query: "вороной карта" }), false)
  assert.equal(matchesApp(voronoi, { query: "Voronoi музыка" }), false)

  const life = {
    title: "Игра «Жизнь»",
    description: "Самый популярный клеточный автомат, имитирующий простейшую жизнь.",
    keywords: ["Конвей", "Конвея", "Conway", "Game of Life", "клеточный автомат", "мигалки"],
    tags: ["Алгоритм"],
  }
  assert.equal(matchesApp(life, { query: "Конвей" }), true)
  assert.equal(matchesApp(life, { query: "Конвея" }), true)
  assert.equal(matchesApp(life, { query: "конвея" }), true)
  assert.equal(matchesApp(life, { query: "Conway" }), true)
  assert.equal(matchesApp(life, { query: "Game of Life" }), true)
  assert.equal(matchesApp(life, { query: "мигалки" }), true)
  assert.equal(matchesApp(life, { query: "жизнь" }), true)
  assert.equal(matchesApp(life, { query: "Voronoi" }), false)
  assert.equal(matchesApp(life, { query: "Конвей сюжет" }), false)

  const narrative = {
    title: "Генерация нарратива",
    description: "Как с помощью простых узлов продумывать структуру сюжета.",
    keywords: ["сюжет", "история", "граф истории", "узлы", "ветвление", "квест"],
    tags: ["Нарративный дизайн", "Геймдизайн"],
  }
  assert.equal(matchesApp(narrative, { query: "сюжет" }), true)
  assert.equal(matchesApp(narrative, { query: "сюжета" }), true)
  assert.equal(matchesApp(narrative, { query: "история ветвление" }), true)
  assert.equal(matchesApp(narrative, { query: "сюжет музыка" }), false)
})

test("единое поле: название, описание и ключевые слова складываются через И с тегами", () => {
  const assets = {
    title: "Генерация ассетов",
    description: "Изучи несколько различных способов автоматического создания материалов для игр с помощью алгоритмов и логики.",
    keywords: ["спрайты", "бестиарий", "мобы", "грамматика", "L-system"],
    tags: ["Арт-дизайн", "Разработка"],
  }
  assert.equal(matchesApp(assets, { query: "способы создания" }), true)
  assert.equal(matchesApp(assets, { query: "генерация материалов" }), true)
  assert.equal(matchesApp(assets, { query: "спрайты" }), true)
  assert.equal(matchesApp(assets, { query: "бестиарий" }), true)
  assert.equal(matchesApp(assets, { query: "музыка" }), false)
  assert.equal(matchesApp(assets, { query: "спрайты", tags: ["Арт-дизайн"] }), true)
  assert.equal(matchesApp(assets, { query: "спрайты", tags: ["Арт-дизайн", "Разработка"] }), true)
  assert.equal(matchesApp(assets, { query: "спрайты", tags: ["Геймдизайн"] }), false)

  const narrative = {
    title: "Генерация нарратива",
    keywords: ["сюжет", "история"],
    tags: ["Нарративный дизайн", "Геймдизайн"],
  }
  assert.equal(matchesApp(narrative, { query: "сюжет", tags: ["Геймдизайн"] }), true)
  assert.equal(matchesApp(narrative, { query: "сюжет", tags: ["Алгоритм"] }), false)
  assert.equal(matchesApp(narrative, { tags: ["Нарративный дизайн", "Геймдизайн"] }), true)
  assert.equal(matchesApp(narrative, { tags: ["Нарративный дизайн", "Алгоритм"] }), false)
})

test("активность фильтров и сбор существующих тегов", () => {
  assert.equal(filtersAreActive({}), false)
  assert.equal(filtersAreActive({ query: "   " }), false)
  assert.equal(filtersAreActive({ query: "ворон" }), true)
  assert.equal(filtersAreActive({ query: "Voronoi" }), true)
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

test("страница приложений: единое поле, все карточки с тегами и скрытыми ключевыми словами", () => {
  assert.match(appsHtml, /data-apps-filter\b/)
  assert.match(appsHtml, /data-apps-filter-query/)
  assert.match(appsHtml, /id="apps-filter-query-input"[^>]*data-apps-filter-query/)
  assert.match(appsHtml, /class="apps-filter-label">Название или описание<\/span>/)
  assert.ok(!appsHtml.includes("data-apps-filter-title"))
  assert.ok(!appsHtml.includes("data-apps-filter-desc"))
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

  // Скрытые ключевые слова есть у каждой карточки; в разметке они не выводятся текстом.
  const cardOpenings = [...appsHtml.matchAll(/<a class="card"[^>]*?data-keywords="([^"]+)"/g)].map((match) => match[1])
  assert.equal(cardOpenings.length, 15, "у каждой карточки должен быть data-keywords")
  const keywordSets = cardOpenings.map(keywordList)
  for (const keywords of keywordSets) {
    assert.ok(keywords.length >= 5, "у карточки слишком мало ключевых слов")
  }
  const allKeywords = keywordSets.flat()
  for (const expected of ["Voronoi", "Lloyd", "Конвей", "Конвея", "Conway", "Game of Life", "сюжет", "DAW", "память", "квиз", "антипаттерн", "колода", "скелет", "Web Audio"]) {
    assert.ok(allKeywords.includes(expected), `нет ключевого слова: ${expected}`)
  }
  assert.ok(!/class="[^"]*keywords/.test(appsHtml), "ключевые слова не должны выводиться отдельным блоком")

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

test("правило для будущих приложений описано в README", () => {
  assert.match(readme, /data-keywords/)
  assert.match(readme, /[Кк]лючевые слова/)
  assert.match(readme, /новых приложений|добавлении приложения|добавить приложение/i)
})

test("initAppsFilter безопасно выходит без DOM-разметки", () => {
  assert.equal(initAppsFilter({ querySelector: () => null }), null)
  assert.equal(initAppsFilter(null), null)
})
