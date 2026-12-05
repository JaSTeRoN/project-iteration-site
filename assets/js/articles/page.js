import { formatArticleDate, normalizeArticles } from "./model.js"
import { renderArticleBlocks } from "./render.js"

const root = document.querySelector("#article-root")
const params = new URLSearchParams(location.search)
const slug = params.get("slug") || ""

function notFound(message) {
  root.replaceChildren()
  const title = document.createElement("h1")
  title.className = "article-title"
  title.textContent = "Статья не найдена"
  const text = document.createElement("p")
  text.className = "article-summary"
  text.textContent = message
  const link = document.createElement("a")
  link.href = "materials/articles.html"
  link.textContent = "Вернуться к статьям"
  root.append(title, text, link)
}

function render(article) {
  root.replaceChildren()
  document.title = `${article.title} — Итерация-8`
  const description = document.querySelector('meta[name="description"]')
  if (description && article.summary) description.content = article.summary

  const kicker = document.createElement("p")
  kicker.className = "article-kicker"
  kicker.textContent = "Статья и гайд"

  const title = document.createElement("h1")
  title.className = "article-title"
  title.textContent = article.title

  const summary = document.createElement("p")
  summary.className = "article-summary"
  summary.textContent = article.summary

  const meta = document.createElement("div")
  meta.className = "article-meta"
  const date = formatArticleDate(article.date)
  if (date) {
    const time = document.createElement("span")
    time.textContent = date
    meta.append(time)
  }
  const updated = document.createElement("span")
  updated.textContent = article.status === "published" ? "Опубликовано" : "Черновик"
  meta.append(updated)

  const content = document.createElement("div")
  content.className = "article-content"
  renderArticleBlocks(article.blocks, content)

  root.append(kicker, title, summary, meta, content)
}

async function load() {
  if (!slug) {
    notFound("В адресе статьи нет параметра slug.")
    return
  }
  try {
    const response = await fetch("data/articles.json", { cache: "no-cache" })
    if (!response.ok) throw new Error(String(response.status))
    const articles = normalizeArticles(await response.json())
    const article = articles.find((item) => item.slug === slug && item.status === "published")
    if (!article) {
      notFound("Статья с таким адресом не найдена или ещё не опубликована.")
      return
    }
    render(article)
  } catch {
    notFound("Не удалось загрузить статью.")
  }
}

load()
