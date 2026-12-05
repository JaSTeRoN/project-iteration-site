import assert from "node:assert/strict"
import test from "node:test"

import {
  blockTypeLabel,
  createArticle,
  normalizeArticles,
  slugify,
  uniqueSlug,
} from "../assets/js/articles/model.js"
import { safeInlineHref } from "../assets/js/articles/render.js"

test("article slugs transliterate Cyrillic and stay unique", () => {
  assert.equal(slugify("Процедурные подземелья"), "protsedurnye-podzemelya")
  const articles = [
    { id: "a1", slug: "protsedurnye-podzemelya" },
    { id: "a2", slug: "protsedurnye-podzemelya-2" },
  ]
  assert.equal(uniqueSlug(articles, "Процедурные подземелья", "a3"), "protsedurnye-podzemelya-3")
})

test("article normalization keeps only known block types", () => {
  const articles = normalizeArticles({
    articles: [
      {
        id: "a1",
        title: "Тест",
        status: "published",
        blocks: [
          { type: "paragraph", text: "Текст" },
          { type: "unknown", text: "Неизвестный" },
          { type: "callout", tone: "bad", title: "Важно" },
        ],
      },
    ],
  })
  assert.equal(articles[0].status, "published")
  assert.equal(articles[0].blocks.length, 3)
  assert.equal(articles[0].blocks[1].type, "paragraph")
  assert.equal(articles[0].blocks[2].tone, "note")
  assert.equal(blockTypeLabel("internal"), "Внутренняя ссылка")
})

test("new article starts as a valid draft with one block", () => {
  const article = createArticle([])
  assert.equal(article.status, "draft")
  assert.equal(article.blocks.length, 1)
  assert.ok(article.slug)
})

test("inline article links reject unsafe schemes and accept ref aliases", () => {
  assert.equal(safeInlineHref("example.com"), "https://example.com")
  assert.equal(safeInlineHref("/materials/articles.html"), "/materials/articles.html")
  assert.equal(safeInlineHref("article.html?slug=test"), "article.html?slug=test")
  assert.equal(safeInlineHref("javascript:alert(1)"), "")
  assert.equal(safeInlineHref("data:text/html,bad"), "")
})
