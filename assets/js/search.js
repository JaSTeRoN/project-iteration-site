import { KINDS } from "./schedule-data.js"
import { normalizeMaterials } from "./materials-data.js"
import { formatArticleDate, normalizeArticles } from "./articles/model.js"
import { makeExcerpt, normalizeText, rankEntries, tokenize } from "./search-core.js"

const root = new URL("../../", import.meta.url)
const styleHref = new URL("../css/search.css", import.meta.url).href
const header = document.querySelector(".site-header")

if (!header || document.querySelector(".site-search-open")) {
  // Страница без общей шапки или поиск уже подключён.
} else {
  const style = document.createElement("link")
  style.rel = "stylesheet"
  style.href = styleHref
  document.head.append(style)

  const button = document.createElement("button")
  button.type = "button"
  button.className = "site-search-open"
  button.setAttribute("aria-label", "Поиск по сайту")
  button.setAttribute("aria-haspopup", "dialog")
  button.innerHTML = `<span class="site-search-icon" aria-hidden="true">⌕</span><span class="site-search-label">Поиск</span><kbd>/</kbd>`
  const navToggle = header.querySelector(".nav-toggle")
  header.insertBefore(button, navToggle || header.querySelector(".site-nav"))

  const dialog = document.createElement("dialog")
  dialog.className = "site-search-dialog"
  dialog.setAttribute("aria-label", "Поиск по сайту")
  dialog.innerHTML = `
    <div class="search-panel">
      <div class="search-bar">
        <span class="search-bar-icon" aria-hidden="true">⌕</span>
        <input class="search-input" type="search" autocomplete="off" spellcheck="false" placeholder="Искать материалы, статьи, приложения…" aria-label="Поисковый запрос" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="search-results">
        <kbd class="search-esc">Esc</kbd>
        <button type="button" class="search-close" aria-label="Закрыть поиск">×</button>
      </div>
      <div class="search-status" role="status" aria-live="polite"></div>
      <div class="search-results" id="search-results" role="listbox" aria-label="Результаты поиска"></div>
      <p class="search-footer-hint"><kbd>↑</kbd><kbd>↓</kbd> — выбор · <kbd>Enter</kbd> — открыть · <kbd>Esc</kbd> — закрыть</p>
    </div>
  `
  document.body.append(dialog)

  const input = dialog.querySelector(".search-input")
  const resultsHost = dialog.querySelector(".search-results")
  const statusNode = dialog.querySelector(".search-status")
  const closeButton = dialog.querySelector(".search-close")

  const staticPages = [
    { title: "Главная", href: "index.html", body: "Главная страница курса «Процедурная генерация игрового контента»." },
    { title: "Расписание", href: "schedule.html", body: "Расписание занятий, ближайшие встречи, время Томска и Калининграда." },
    { title: "Проекты и команды", href: "projects.html", body: "Проекты, команды и результаты работы над процедурной генерацией." },
    { title: "Учебные материалы", href: "materials.html", body: "Презентации, записи занятий, статьи, книги и прикреплённые файлы." },
    { title: "Приложения", href: "apps.html", body: "Интерактивные приложения и демонстрации по темам курса." },
    { title: "О курсе", href: "about.html", body: "Формат курса, занятия, наставники и материалы." },
    { title: "Статьи и гайды", href: "materials/articles.html", body: "Разборы алгоритмов, конспекты и практические руководства." },
  ]

  let indexPromise = null
  let entries = []
  let searchSequence = 0
  let activeIndex = -1
  let previousBodyOverflow = ""

  function absolute(path) {
    return new URL(path, root).href
  }

  function makeEntry(entry) {
    return {
      ...entry,
      href: absolute(entry.href),
      titleNorm: normalizeText(entry.title),
      bodyNorm: normalizeText(entry.body),
      metaNorm: normalizeText(entry.meta),
    }
  }

  function formatDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return ""
    const date = new Date(`${value}T12:00:00Z`)
    if (Number.isNaN(date.getTime())) return ""
    return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(date)
  }

  async function loadJson(path) {
    try {
      const response = await fetch(absolute(path), { cache: "no-cache" })
      if (!response.ok) return null
      return await response.json()
    } catch {
      return null
    }
  }

  async function loadApps() {
    try {
      const response = await fetch(absolute("apps.html"), { cache: "no-cache" })
      if (!response.ok) return []
      const document = new DOMParser().parseFromString(await response.text(), "text/html")
      const apps = []
      for (const card of document.querySelectorAll("a.card[href]")) {
        const href = new URL(card.getAttribute("href"), root)
        if (href.origin !== root.origin) continue
        const title = card.querySelector("h2")?.textContent?.trim()
        if (!title) continue
        const theme = card.closest(".apps-theme")?.querySelector(".apps-theme-title")?.textContent?.trim() || "Приложения"
        const description = card.querySelector("p")?.textContent?.replace(/\s+/g, " ").trim() || ""
        apps.push(makeEntry({
          title,
          category: theme.startsWith("Приложения") ? theme : `Приложения · ${theme}`,
          body: description,
          href: href.href,
        }))
      }
      return apps
    } catch {
      return []
    }
  }

  async function loadIndex() {
    const [materialsData, articlesData, scheduleData, projectsData, apps] = await Promise.all([
      loadJson("data/materials.json"),
      loadJson("data/articles.json"),
      loadJson("data/schedule.json"),
      loadJson("data/projects.json"),
      loadApps(),
    ])
    const result = staticPages.map((page) => makeEntry({ ...page, category: "Страницы" }))

    if (projectsData?.projects) {
      for (const project of projectsData.projects) {
        result.push(makeEntry({
          title: project.title || "Проект без названия",
          category: "Проекты",
          body: project.description || "",
          meta: project.team || "",
          href: "projects.html",
        }))
      }
    }

    if (materialsData) {
      const all = normalizeMaterials(materialsData)
      for (const section of [
        ["presentations", "Презентации"],
        ["recordings", "Записи занятий"],
        ["articles", "Статьи и гайды"],
        ["books", "Книги"],
      ]) {
        const [key, label] = section
        for (const material of all[key]) {
          result.push(makeEntry({
            title: material.title || "Материал без названия",
            category: `Материалы · ${label}`,
            body: [
              material.note,
              ...(material.links || []).map((link) => link.title),
              ...(material.attachments || []).map((attachment) => attachment.title),
            ].filter(Boolean).join(" "),
            meta: formatDate(material.date),
            href: `materials/${key}.html#material-${material.id}`,
            locked: key === "recordings",
          }))
        }
      }
    }

    if (articlesData) {
      for (const article of normalizeArticles(articlesData).filter((item) => item.status === "published")) {
        const body = article.blocks.map((block) => [
          block.text,
          block.title,
          block.label,
          block.caption,
          block.alt,
          block.description,
        ].filter(Boolean).join(" ")).join(" ").replace(/<[^>]+>/g, " ")
        result.push(makeEntry({
          title: article.title,
          category: "Статьи",
          body: `${article.summary} ${body}`,
          meta: formatArticleDate(article.date),
          href: `article.html?slug=${encodeURIComponent(article.slug)}`,
        }))
      }
    }

    if (scheduleData?.events) {
      for (const event of scheduleData.events) {
        const title = event.topic || "Занятие"
        result.push(makeEntry({
          title,
          category: "Расписание",
          body: [event.place, KINDS[event.kind]].filter(Boolean).join(" "),
          meta: `${formatDate(event.date)} ${event.time || ""}`.trim(),
          href: `schedule.html?date=${event.date}`,
        }))
      }
    }

    return [...result, ...apps]
  }

  function ensureIndex() {
    if (!indexPromise) {
      indexPromise = loadIndex().then((items) => {
        entries = items
        return items
      })
    }
    return indexPromise
  }

  function highlight(element, text, tokens) {
    if (!tokens.length) {
      element.textContent = text
      return
    }
    const escaped = tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    const parts = String(text || "").split(new RegExp(`(${escaped.join("|")})`, "gi"))
    for (const part of parts) {
      if (!part) continue
      const normalized = normalizeText(part)
      if (tokens.includes(normalized)) {
        const mark = document.createElement("mark")
        mark.textContent = part
        element.append(mark)
      } else {
        element.append(document.createTextNode(part))
      }
    }
  }

  function clearResults() {
    resultsHost.replaceChildren()
    activeIndex = -1
    input.removeAttribute("aria-activedescendant")
  }

  function quickLinks() {
    clearResults()
    statusNode.textContent = "Быстрый переход"
    const heading = document.createElement("p")
    heading.className = "search-section-title"
    heading.textContent = "Разделы сайта"
    const list = document.createElement("div")
    list.className = "search-quick-grid"
    for (const page of staticPages.slice(0, 4)) {
      const link = document.createElement("a")
      link.className = "search-quick-link"
      link.href = absolute(page.href)
      link.textContent = page.title
      list.append(link)
    }
    resultsHost.append(heading, list)
  }

  function resultLinks() {
    return [...resultsHost.querySelectorAll(".search-result")]
  }

  function setActive(index) {
    const links = resultLinks()
    if (links.length === 0) return
    activeIndex = Math.max(0, Math.min(index, links.length - 1))
    links.forEach((link, itemIndex) => {
      const active = itemIndex === activeIndex
      link.classList.toggle("is-active", active)
      link.setAttribute("aria-selected", String(active))
      if (active) {
        input.setAttribute("aria-activedescendant", link.id)
        link.scrollIntoView({ block: "nearest" })
      }
    })
  }

  function renderResults(query) {
    clearResults()
    const tokens = tokenize(query)
    const ranked = rankEntries(entries, query)
    if (ranked.length === 0) {
      statusNode.textContent = "Ничего не найдено"
      const empty = document.createElement("p")
      empty.className = "search-empty"
      empty.textContent = "Попробуйте другое слово или проверьте раскладку."
      resultsHost.append(empty)
      return
    }

    statusNode.textContent = `Найдено: ${ranked.length}`
    for (const entry of ranked) {
      const link = document.createElement("a")
      link.className = "search-result"
      link.href = entry.href
      link.id = `search-result-${ranked.indexOf(entry)}`
      link.setAttribute("role", "option")
      link.tabIndex = -1
      link.addEventListener("click", () => dialog.close())

      const head = document.createElement("span")
      head.className = "search-result-head"
      const category = document.createElement("span")
      category.className = "search-result-category"
      category.textContent = entry.locked ? `${entry.category || "Материал"} · защищено` : entry.category || "Материал"
      const title = document.createElement("strong")
      title.className = "search-result-title"
      highlight(title, entry.title, tokens)
      head.append(category, title)

      const meta = document.createElement("span")
      meta.className = "search-result-meta"
      meta.textContent = entry.meta || ""

      const excerpt = document.createElement("span")
      excerpt.className = "search-result-excerpt"
      const text = entry.body ? makeExcerpt(entry.body, query) : ""
      if (text) highlight(excerpt, text, tokens)

      link.append(head)
      if (meta.textContent) link.append(meta)
      if (text) link.append(excerpt)
      resultsHost.append(link)
    }
  }

  async function runSearch() {
    const query = input.value.trim()
    if (query.length < 2) {
      quickLinks()
      return
    }
    const sequence = ++searchSequence
    statusNode.textContent = "Ищем…"
    clearResults()
    await ensureIndex()
    if (sequence !== searchSequence || !dialog.open) return
    renderResults(query)
  }

  function openSearch() {
    if (!dialog.open) {
      previousBodyOverflow = document.body.style.overflow
      document.body.style.overflow = "hidden"
      dialog.showModal()
    }
    input.setAttribute("aria-expanded", "true")
    input.focus()
    if (input.value.trim().length >= 2) runSearch()
    else quickLinks()
  }

  function closeSearch() {
    input.setAttribute("aria-expanded", "false")
    dialog.close()
    button.focus()
  }

  button.addEventListener("click", openSearch)
  closeButton.addEventListener("click", closeSearch)
  input.addEventListener("input", () => {
    searchSequence += 1
    runSearch()
  })
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeSearch()
  })
  dialog.addEventListener("close", () => {
    input.setAttribute("aria-expanded", "false")
    document.body.style.overflow = previousBodyOverflow
    activeIndex = -1
  })

  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault()
      setActive(activeIndex + 1)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setActive(activeIndex - 1)
    } else if (event.key === "Enter") {
      const links = resultLinks()
      if (links.length > 0) {
        event.preventDefault()
        links[activeIndex >= 0 ? activeIndex : 0].click()
      }
    }
  })

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return
    const target = event.target
    const editable = target instanceof HTMLElement &&
      (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
    const slash = event.key === "/" || event.code === "Slash"
    const plainShortcut = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    if (slash && plainShortcut && !editable && !dialog.open) {
      event.preventDefault()
      openSearch()
    } else if ((event.metaKey || event.ctrlKey) && (event.key.toLowerCase() === "k" || event.code === "KeyK") && !dialog.open) {
      event.preventDefault()
      openSearch()
    }
  })

  // Загружаем индекс заранее, но не блокируем открытие поиска.
  if ("requestIdleCallback" in window) {
    requestIdleCallback(() => { ensureIndex().catch(() => {}) }, { timeout: 2500 })
  } else {
    window.setTimeout(() => { ensureIndex().catch(() => {}) }, 1200)
  }
}
