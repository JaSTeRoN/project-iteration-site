import { newId } from "../materials-data.js"

export const BLOCK_TYPES = [
  { type: "paragraph", label: "Абзац" },
  { type: "heading", label: "Заголовок" },
  { type: "image", label: "Изображение" },
  { type: "video", label: "Видео" },
  { type: "link", label: "Ссылка" },
  { type: "callout", label: "Плашка" },
  { type: "file", label: "Файл" },
  { type: "internal", label: "Внутренняя ссылка" },
  { type: "divider", label: "Разделитель" },
]

export const CALLOUT_TONES = [
  { value: "note", label: "Заметка" },
  { value: "info", label: "Информация" },
  { value: "warning", label: "Внимание" },
]

const BLOCK_SET = new Set(BLOCK_TYPES.map((item) => item.type))
const TONE_SET = new Set(CALLOUT_TONES.map((item) => item.value))

const TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i",
  й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "",
  э: "e", ю: "yu", я: "ya",
}

export function slugify(value) {
  const transliterated = String(value || "")
    .toLowerCase()
    .split("")
    .map((char) => TRANSLIT[char] ?? char)
    .join("")
  return transliterated
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "statya"
}

export function uniqueSlug(articles, base, currentId = "") {
  const root = slugify(base)
  const used = new Set(articles.filter((article) => article.id !== currentId).map((article) => article.slug))
  if (!used.has(root)) return root
  let index = 2
  while (used.has(`${root}-${index}`)) index += 1
  return `${root}-${index}`
}

export function newBlock(type = "paragraph") {
  const base = { id: newId("b"), type: BLOCK_SET.has(type) ? type : "paragraph" }
  if (base.type === "paragraph") return { ...base, text: "" }
  if (base.type === "heading") return { ...base, level: 2, text: "" }
  if (base.type === "image") return { ...base, url: "", alt: "", caption: "" }
  if (base.type === "video") return { ...base, source: "embed", url: "", caption: "" }
  if (base.type === "link") return { ...base, url: "", label: "", description: "" }
  if (base.type === "callout") return { ...base, tone: "note", title: "Обратите внимание", text: "" }
  if (base.type === "file") return { ...base, url: "", label: "Скачать файл" }
  if (base.type === "internal") return { ...base, url: "", label: "" }
  return base
}

export function normalizeBlock(block) {
  if (!block || typeof block !== "object") return newBlock("paragraph")
  const type = BLOCK_SET.has(block.type) ? block.type : "paragraph"
  const normalized = {
    ...newBlock(type),
    ...block,
    id: String(block.id || "") || newId("b"),
    type,
  }
  if (type === "paragraph") normalized.text = String(block.text || "")
  if (type === "heading") {
    normalized.level = Number(block.level) === 3 ? 3 : 2
    normalized.text = String(block.text || "")
  }
  if (type === "image") {
    normalized.url = String(block.url || "")
    normalized.alt = String(block.alt || "")
    normalized.caption = String(block.caption || "")
  }
  if (type === "video") {
    normalized.source = block.source === "file" ? "file" : "embed"
    normalized.url = String(block.url || "")
    normalized.caption = String(block.caption || "")
  }
  if (type === "link") {
    normalized.url = String(block.url || "")
    normalized.label = String(block.label || "")
    normalized.description = String(block.description || "")
  }
  if (type === "callout") {
    normalized.tone = TONE_SET.has(block.tone) ? block.tone : "note"
    normalized.title = String(block.title || "")
    normalized.text = String(block.text || "")
  }
  if (type === "file") {
    normalized.url = String(block.url || "")
    normalized.label = String(block.label || "Скачать файл")
  }
  if (type === "internal") {
    normalized.url = String(block.url || "")
    normalized.label = String(block.label || "")
  }
  return normalized
}

export function today() {
  const date = new Date()
  const offset = date.getTimezoneOffset()
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10)
}

export function normalizeArticle(article) {
  const blocks = Array.isArray(article?.blocks) ? article.blocks.map(normalizeBlock) : []
  return {
    id: String(article?.id || "") || newId("a"),
    slug: String(article?.slug || ""),
    title: String(article?.title || "Без названия"),
    summary: String(article?.summary || ""),
    date: String(article?.date || today()),
    updatedAt: String(article?.updatedAt || new Date().toISOString()),
    status: article?.status === "published" ? "published" : "draft",
    blocks,
  }
}

export function normalizeArticles(payload) {
  const source = Array.isArray(payload) ? payload : Array.isArray(payload?.articles) ? payload.articles : []
  return source.map(normalizeArticle)
}

export function createArticle(articles, status = "draft") {
  const id = newId("a")
  const base = {
    id,
    slug: uniqueSlug(articles, "novaya-statya"),
    title: "Новая статья",
    summary: "",
    date: today(),
    updatedAt: new Date().toISOString(),
    status,
    blocks: [newBlock("paragraph")],
  }
  return base
}

export function articleHref(slug) {
  return `article.html?slug=${encodeURIComponent(slug)}`
}

export function formatArticleDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return ""
  const date = new Date(`${value}T12:00:00Z`)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(date)
}

export function blockTypeLabel(type) {
  return BLOCK_TYPES.find((item) => item.type === type)?.label || "Блок"
}
