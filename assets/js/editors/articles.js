import { loadAccessCatalog } from "../access-catalog.js"
import { ALLOWED_FILE_EXTENSIONS, fileError } from "../materials-data.js"
import {
  BLOCK_TYPES,
  CALLOUT_TONES,
  articleHref,
  blockTypeLabel,
  createArticle,
  formatArticleDate,
  newBlock,
  normalizeArticles,
  today,
  uniqueSlug,
} from "../articles/model.js"
import { renderArticleBlocks } from "../articles/render.js"
import { openFileHistory } from "./file-history.js"

const FILE = "data/articles.json"
const LOCAL_DRAFT_KEY = "iteration-articles-local-draft"
const MAX_FILE = 25 * 1024 * 1024
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"])
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "ogv"])
const ACCEPT_FILE = ALLOWED_FILE_EXTENSIONS.map((extension) => `.${extension}`).join(",")
const ACCEPT_IMAGE = [...IMAGE_EXTENSIONS].map((extension) => `.${extension}`).join(",")
const ACCEPT_VIDEO = [...VIDEO_EXTENSIONS].map((extension) => `.${extension}`).join(",")

function extension(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || ""))
  return match ? match[1].toLowerCase() : ""
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || "")
      resolve(result.slice(result.indexOf(",") + 1))
    }
    reader.onerror = () => reject(new Error("Не удалось прочитать файл."))
    reader.readAsDataURL(file)
  })
}

function safeFileName(name) {
  return String(name || "file")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase() || "file"
}

function uploadPath(article, block, file) {
  return `materials/articles/${article.id}/${Date.now()}-${safeFileName(file.name)}`
}

function articleFileError(file, kind) {
  if (!file) return ""
  if (file.size > MAX_FILE) return "Файл больше 25 МБ — загрузите его вручную или используйте ссылку."
  const ext = extension(file.name)
  if (!ext) return "У файла нет расширения."
  if (kind === "image" && !IMAGE_EXTENSIONS.has(ext)) return "Для изображений разрешены PNG, JPG, WEBP и GIF."
  if (kind === "video" && !VIDEO_EXTENSIONS.has(ext)) return "Для видео разрешены MP4, WEBM и OGV."
  if (kind === "file") return fileError(file.name)
  return ""
}

export async function mountArticles(host, api) {
  host.innerHTML = `
    <section class="editor-card">
      <p class="editor-note">Статьи собираются из блоков. В текстовых блоках можно использовать <b>полужирный</b>, <i>курсив</i> и ссылки: <code>&lt;a href="…"&gt;</code> или <code>&lt;a ref="…"&gt;</code>. Черновики видны в этой вкладке, а на сайте появляются только после публикации. Внешние ссылки и файлы по-прежнему добавляются в «Материалах» → «Статьи и гайды».</p>
      <div class="article-local-draft" data-local-draft hidden></div>
      <div data-view></div>
      <p class="status" data-status role="status"></p>
    </section>
  `

  const viewHost = host.querySelector("[data-view]")
  const statusNode = host.querySelector("[data-status]")
  const localDraftNode = host.querySelector("[data-local-draft]")

  let articles = []
  let baseline = ""
  let currentId = ""
  let view = "list"
  let internalOptions = []
  let autosaveTimer = 0
  let localDraft = null
  let localDirty = false

  function setStatus(text, kind) {
    statusNode.textContent = text
    statusNode.className = `status ${kind || ""}`
  }

  function clearLocalDraft() {
    window.clearTimeout(autosaveTimer)
    localDraft = null
    localDirty = false
    localDraftNode.hidden = true
    try {
      localStorage.removeItem(LOCAL_DRAFT_KEY)
    } catch {
      // локальное хранилище может быть недоступно
    }
  }

  function saveLocalDraft() {
    if (!localDirty || articles.length === 0) return
    try {
      localStorage.setItem(LOCAL_DRAFT_KEY, JSON.stringify({
        articles,
        currentId,
        view,
        savedAt: new Date().toISOString(),
      }, (key, value) => (key === "pendingFile" || key === "pendingAttachments" ? undefined : value)))
    } catch {
      // локальное хранилище может быть переполнено или недоступно
    }
  }

  function scheduleLocalDraft() {
    window.clearTimeout(autosaveTimer)
    autosaveTimer = window.setTimeout(saveLocalDraft, 700)
  }

  function readLocalDraft() {
    try {
      const raw = localStorage.getItem(LOCAL_DRAFT_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed?.articles) || parsed.articles.length === 0) return null
      return parsed
    } catch {
      return null
    }
  }

  function showLocalDraft(draft) {
    localDraft = draft
    localDraftNode.replaceChildren()
    localDraftNode.hidden = false
    const text = document.createElement("p")
    const saved = draft.savedAt ? new Date(draft.savedAt) : null
    const moment = saved && !Number.isNaN(saved.getTime())
      ? new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(saved)
      : "недавно"
    text.textContent = `Найден локальный черновик от ${moment}. Он сохранён только в этом браузере.`
    const actions = document.createElement("div")
    actions.className = "article-local-draft-actions"
    const restore = document.createElement("button")
    restore.type = "button"
    restore.className = "primary"
    restore.textContent = "Восстановить"
    restore.addEventListener("click", () => {
      articles = normalizeArticles(draft.articles)
      currentId = articles.some((article) => article.id === draft.currentId) ? draft.currentId : articles[0]?.id || ""
      view = "edit"
      localDraftNode.hidden = true
      localDirty = true
      document.dispatchEvent(new Event("admin:dirty"))
      renderEditor()
      setStatus("Локальный черновик восстановлен. Проверьте изменения и сохраните их.", "good")
      scheduleLocalDraft()
    })
    const discard = document.createElement("button")
    discard.type = "button"
    discard.className = "quiet"
    discard.textContent = "Удалить черновик"
    discard.addEventListener("click", () => {
      clearLocalDraft()
      setStatus("Локальный черновик удалён.", "")
    })
    actions.append(restore, discard)
    localDraftNode.append(text, actions)
  }

  function currentArticle() {
    return articles.find((article) => article.id === currentId) || null
  }

  function touch(article) {
    article.updatedAt = new Date().toISOString()
    localDirty = true
    scheduleLocalDraft()
  }

  function ensureSlug(article) {
    article.slug = uniqueSlug(articles, article.slug || article.title, article.id)
    return article.slug
  }

  function wordCount(article) {
    return article.blocks.reduce((sum, block) => {
      const text = String(block.text || block.label || block.caption || "").replace(/<[^>]*>/g, " ")
      return sum + text.trim().split(/\s+/).filter(Boolean).length
    }, 0)
  }

  async function prepareChanges() {
    const uploads = []
    const payload = []
    for (const article of articles) {
      const copy = { ...article, blocks: [] }
      for (const block of article.blocks) {
        const item = { ...block }
        if (block.pendingFile) {
          const problem = articleFileError(block.pendingFile, block.type)
          if (problem) throw new Error(problem)
          const path = uploadPath(article, block, block.pendingFile)
          uploads.push({ path, base64: await readAsBase64(block.pendingFile) })
          item.url = path
          delete item.pendingFile
        }
        copy.blocks.push(item)
      }
      payload.push(copy)
    }
    const next = { articles: payload }
    const text = `${JSON.stringify(next, null, 2)}\n`
    const files = [...uploads]
    if (text !== baseline || uploads.length > 0) files.push({ path: FILE, text })
    return { articles: payload, text, files }
  }

  function applyPrepared(prepared) {
    articles = prepared.articles
    baseline = prepared.text
  }

  async function persist(message, after) {
    const prepared = await prepareChanges()
    if (prepared.files.length === 0) {
      setStatus("Изменений нет.", "")
      after?.()
      return
    }
    setStatus("Сохраняем…")
    const result = await api.saveMany(prepared.files, message)
    applyPrepared(prepared)
    clearLocalDraft()
    setStatus("Сохранено. Сайт обновится через минуту.", "good")
    after?.(result)
  }

  function articleHrefFor(slug) {
    return articleHref(slug)
  }

  async function buildInternalOptions() {
    try {
      const catalog = await loadAccessCatalog()
      internalOptions = catalog.groups.flatMap((group) =>
        group.items
          .filter((item) => item.href)
          .map((item) => ({ label: `${group.label}: ${item.label}`, href: item.href })),
      )
    } catch {
      internalOptions = []
    }
    for (const article of articles.filter((item) => item.status === "published")) {
      internalOptions.push({ label: `Статья: ${article.title}`, href: articleHrefFor(article.slug) })
    }
  }

  function actionButton(text, onClick, className = "quiet") {
    const button = document.createElement("button")
    button.type = "button"
    button.className = className
    button.textContent = text
    button.addEventListener("click", onClick)
    return button
  }

  function statusLabel(status) {
    return status === "published" ? "Опубликована" : "Черновик"
  }

  function renderList() {
    view = "list"
    viewHost.replaceChildren()
    const toolbar = document.createElement("div")
    toolbar.className = "articles-toolbar"
    const heading = document.createElement("h2")
    heading.textContent = `Статьи · ${articles.length}`
    const newButton = actionButton("Новая статья", () => {
      const article = createArticle(articles)
      articles.push(article)
      currentId = article.id
      touch(article)
      renderEditor()
    }, "")
    newButton.classList.add("primary")
    toolbar.append(heading, newButton)

    const list = document.createElement("div")
    list.className = "articles-admin-list"
    const sorted = [...articles].sort((a, b) => {
      if (a.status !== b.status) return a.status === "draft" ? -1 : 1
      return String(b.updatedAt).localeCompare(String(a.updatedAt))
    })
    for (const article of sorted) {
      const card = document.createElement("article")
      card.className = "article-admin-card"
      const top = document.createElement("div")
      top.className = "article-admin-head"
      const badge = document.createElement("span")
      badge.className = `article-status ${article.status}`
      badge.textContent = statusLabel(article.status)
      const title = document.createElement("h3")
      title.textContent = article.title || "Без названия"
      top.append(badge, title)
      const meta = document.createElement("p")
      meta.className = "article-admin-meta"
      const words = wordCount(article)
      meta.textContent = `${formatArticleDate(article.date) || "Без даты"} · ${article.blocks.length} блоков · ${words} слов${article.status === "published" ? ` · /article.html?slug=${article.slug}` : ""}`
      const actions = document.createElement("div")
      actions.className = "article-admin-actions"
      actions.append(
        actionButton("Редактировать", () => {
          currentId = article.id
          renderEditor()
        }),
        actionButton("Предпросмотр", () => openPreview(article)),
        actionButton(article.status === "published" ? "Снять с публикации" : "Опубликовать", async () => {
          if (article.status !== "published" && !article.title.trim()) {
            setStatus("Перед публикацией задайте заголовок.", "bad")
            return
          }
          article.status = article.status === "published" ? "draft" : "published"
          if (article.status === "published") article.date = article.date || today()
          touch(article)
          ensureSlug(article)
          try {
            await persist(article.status === "published" ? "Publish article" : "Unpublish article", renderList)
          } catch (error) {
            setStatus(error.message, "bad")
          }
        }),
        actionButton("Удалить", async () => {
          if (!window.confirm(`Удалить статью «${article.title || "Без названия"}»?`)) return
          articles = articles.filter((item) => item.id !== article.id)
          if (currentId === article.id) currentId = ""
          try {
            await persist("Delete article", renderList)
          } catch (error) {
            setStatus(error.message, "bad")
          }
        }),
      )
      card.append(top, meta, actions)
      list.append(card)
    }
    if (articles.length === 0) {
      const empty = document.createElement("p")
      empty.className = "day-empty"
      empty.textContent = "Пока нет статей. Нажмите «Новая статья»."
      list.append(empty)
    }
    viewHost.append(toolbar, list)
  }

  function blockCard(article, block, index) {
    const card = document.createElement("section")
    card.className = "article-editor-block"
    card.dataset.blockId = block.id

    const head = document.createElement("div")
    head.className = "article-editor-block-head"
    const type = document.createElement("strong")
    type.textContent = blockTypeLabel(block.type)
    const controls = document.createElement("div")
    controls.className = "article-editor-block-controls"
    controls.append(
      actionButton("↑", () => {
        if (index === 0) return
        article.blocks.splice(index, 1)
        article.blocks.splice(index - 1, 0, block)
        touch(article)
        renderEditor()
      }),
      actionButton("↓", () => {
        if (index >= article.blocks.length - 1) return
        article.blocks.splice(index, 1)
        article.blocks.splice(index + 1, 0, block)
        touch(article)
        renderEditor()
      }),
      actionButton("Удалить блок", () => {
        article.blocks.splice(index, 1)
        touch(article)
        renderEditor()
      }),
    )
    head.append(type, controls)

    const body = document.createElement("div")
    body.className = "article-editor-block-body"

    function field(labelText, input) {
      const label = document.createElement("label")
      label.className = "article-field"
      const caption = document.createElement("span")
      caption.textContent = labelText
      label.append(caption, input)
      return label
    }

    function textInput(value, placeholder, onInput) {
      const input = document.createElement("input")
      input.type = "text"
      input.value = value || ""
      input.placeholder = placeholder || ""
      input.addEventListener("input", () => {
        onInput(input.value)
        touch(article)
      })
      return input
    }

    function textArea(value, placeholder, onInput) {
      const area = document.createElement("textarea")
      area.rows = 4
      area.value = value || ""
      area.placeholder = placeholder || ""
      area.addEventListener("input", () => {
        onInput(area.value)
        touch(article)
      })
      return area
    }

    if (block.type === "paragraph" || block.type === "heading" || block.type === "callout") {
      if (block.type === "heading") {
        const level = document.createElement("select")
        for (const value of [2, 3]) {
          const option = document.createElement("option")
          option.value = String(value)
          option.textContent = `H${value}`
          option.selected = Number(block.level) === value
          level.append(option)
        }
        level.addEventListener("change", () => {
          block.level = Number(level.value)
          touch(article)
        })
        body.append(field("Уровень", level))
      }
      if (block.type === "callout") {
        const tone = document.createElement("select")
        for (const item of CALLOUT_TONES) {
          const option = document.createElement("option")
          option.value = item.value
          option.textContent = item.label
          option.selected = block.tone === item.value
          tone.append(option)
        }
        tone.addEventListener("change", () => {
          block.tone = tone.value
          touch(article)
        })
        body.append(
          field("Тип плашки", tone),
          field("Заголовок плашки", textInput(block.title, "Обратите внимание", (value) => { block.title = value })),
        )
      }
      body.append(
        field(block.type === "callout" ? "Текст" : "Текст с inline-тегами", textArea(block.text, "Текст…", (value) => { block.text = value })),
      )
      const hint = document.createElement("p")
      hint.className = "article-editor-hint"
      hint.textContent = 'Разрешены <b>, <strong>, <i>, <em>, <u>, <s>, <code>, <br> и ссылки <a href="…"> или <a ref="…">.'
      body.append(hint)
    } else if (block.type === "image") {
      const file = document.createElement("input")
      file.type = "file"
      file.accept = ACCEPT_IMAGE
      file.addEventListener("change", () => {
        const selected = file.files?.[0]
        if (!selected) return
        const problem = articleFileError(selected, "image")
        if (problem) {
          setStatus(problem, "bad")
          file.value = ""
          return
        }
        block.pendingFile = selected
        renderEditor()
      })
      body.append(
        field("Ссылка на изображение", textInput(block.url, "https://… или materials/…", (value) => { block.url = value })),
        field("Файл с компьютера", file),
        field("Alt-текст", textInput(block.alt, "Описание изображения", (value) => { block.alt = value })),
        field("Подпись", textInput(block.caption, "Подпись под изображением", (value) => { block.caption = value })),
      )
      if (block.pendingFile) {
        const pending = document.createElement("p")
        pending.className = "article-editor-hint"
        pending.textContent = `К загрузке: ${block.pendingFile.name}`
        body.append(pending)
      }
    } else if (block.type === "video") {
      const source = document.createElement("select")
      for (const [value, label] of [["embed", "Ссылка"], ["file", "Файл"]]) {
        const option = document.createElement("option")
        option.value = value
        option.textContent = label
        option.selected = block.source === value
        source.append(option)
      }
      source.addEventListener("change", () => {
        block.source = source.value
        if (block.source === "embed") {
          delete block.pendingFile
          block.url = ""
        }
        touch(article)
        renderEditor()
      })
      const file = document.createElement("input")
      file.type = "file"
      file.accept = ACCEPT_VIDEO
      file.addEventListener("change", () => {
        const selected = file.files?.[0]
        if (!selected) return
        const problem = articleFileError(selected, "video")
        if (problem) {
          setStatus(problem, "bad")
          file.value = ""
          return
        }
        block.pendingFile = selected
        renderEditor()
      })
      body.append(
        field("Источник", source),
        field(block.source === "file" ? "Файл с компьютера" : "Ссылка на видео", block.source === "file" ? file : textInput(block.url, "YouTube, Rutube, VK или MP4", (value) => { block.url = value })),
        field("Подпись", textInput(block.caption, "Подпись под видео", (value) => { block.caption = value })),
      )
      if (block.pendingFile) {
        const pending = document.createElement("p")
        pending.className = "article-editor-hint"
        pending.textContent = `К загрузке: ${block.pendingFile.name}`
        body.append(pending)
      }
    } else if (block.type === "link") {
      body.append(
        field("Ссылка", textInput(block.url, "https://…", (value) => { block.url = value })),
        field("Подпись", textInput(block.label, "Название ссылки", (value) => { block.label = value })),
        field("Описание", textInput(block.description, "Необязательное описание", (value) => { block.description = value })),
      )
    } else if (block.type === "file") {
      const file = document.createElement("input")
      file.type = "file"
      file.accept = ACCEPT_FILE
      file.addEventListener("change", () => {
        const selected = file.files?.[0]
        if (!selected) return
        const problem = articleFileError(selected, "file")
        if (problem) {
          setStatus(problem, "bad")
          file.value = ""
          return
        }
        block.pendingFile = selected
        renderEditor()
      })
      body.append(
        field("Ссылка на файл", textInput(block.url, "https://… или materials/…", (value) => { block.url = value })),
        field("Файл с компьютера", file),
        field("Подпись", textInput(block.label, "Скачать файл", (value) => { block.label = value })),
      )
      if (block.pendingFile) {
        const pending = document.createElement("p")
        pending.className = "article-editor-hint"
        pending.textContent = `К загрузке: ${block.pendingFile.name}`
        body.append(pending)
      }
    } else if (block.type === "internal") {
      const select = document.createElement("select")
      const empty = document.createElement("option")
      empty.value = ""
      empty.textContent = "Выберите материал сайта"
      select.append(empty)
      internalOptions.forEach((item, optionIndex) => {
        const option = document.createElement("option")
        option.value = item.href
        option.textContent = item.label
        option.selected = block.url === item.href
        select.append(option)
      })
      if (block.url && !internalOptions.some((item) => item.href === block.url)) {
        const current = document.createElement("option")
        current.value = block.url
        current.textContent = block.url
        current.selected = true
        select.append(current)
      }
      select.addEventListener("change", () => {
        block.url = select.value
        const option = internalOptions.find((item) => item.href === select.value)
        if (option) block.label = option.label.replace(/^[^:]+:\s*/, "")
        touch(article)
        renderEditor()
      })
      body.append(
        field("Материал сайта", select),
        field("Подпись", textInput(block.label, "Название ссылки", (value) => { block.label = value })),
      )
    } else {
      const hint = document.createElement("p")
      hint.className = "article-editor-hint"
      hint.textContent = "Визуальный разделитель между смысловыми частями статьи."
      body.append(hint)
    }

    card.append(head, body)
    return card
  }

  function openArticleHistory(article) {
    openFileHistory({
      api,
      path: FILE,
      title: article.title || "Статья",
      onRestore: async (data) => {
        const restored = normalizeArticles(data).find((item) => item.id === article.id)
        if (!restored) throw new Error("В выбранной версии этой статьи нет.")
        const index = articles.findIndex((item) => item.id === article.id)
        if (index < 0) throw new Error("Статья не найдена в текущем списке.")
        articles[index] = restored
        currentId = restored.id
        localDirty = true
        document.dispatchEvent(new Event("admin:dirty"))
        scheduleLocalDraft()
        renderEditor()
        setStatus("Версия загружена в редактор. Сохраните её, чтобы опубликовать изменения.", "good")
      },
    })
  }

  function renderEditor() {
    const article = currentArticle()
    if (!article) {
      renderList()
      return
    }
    view = "edit"
    viewHost.replaceChildren()

    const toolbar = document.createElement("div")
    toolbar.className = "articles-toolbar"
    const title = document.createElement("h2")
    title.textContent = article.title || "Новая статья"
    const actions = document.createElement("div")
    actions.className = "article-editor-actions"
    actions.append(
      actionButton("← К списку", () => {
        if (JSON.stringify({ articles }) !== baseline && !window.confirm("В статье есть несохранённые изменения. Вернуться к списку?")) return
        renderList()
      }),
      actionButton("История", () => openArticleHistory(article)),
      actionButton("Предпросмотр", () => openPreview(article)),
      actionButton("Сохранить черновик", () => saveCurrent(article)),
      actionButton(article.status === "published" ? "Снять с публикации" : "Опубликовать", () => publishArticle(article), article.status === "published" ? "quiet" : "primary"),
    )
    toolbar.append(title, actions)

    const meta = document.createElement("div")
    meta.className = "article-meta-fields"
    const titleInput = document.createElement("input")
    titleInput.type = "text"
    titleInput.value = article.title
    titleInput.placeholder = "Заголовок статьи"
    titleInput.addEventListener("input", () => {
      article.title = titleInput.value
      if (!article.slug || article.slug === "novaya-statya") {
        article.slug = uniqueSlug(articles, article.title, article.id)
        slugInput.value = article.slug
      }
      title.textContent = article.title || "Новая статья"
      touch(article)
    })
    const slugInput = document.createElement("input")
    slugInput.type = "text"
    slugInput.value = article.slug
    slugInput.placeholder = "slug"
    slugInput.addEventListener("input", () => {
      article.slug = slugInput.value
      touch(article)
    })
    const dateInput = document.createElement("input")
    dateInput.type = "date"
    dateInput.value = article.date
    dateInput.addEventListener("input", () => {
      article.date = dateInput.value
      touch(article)
    })
    const summary = document.createElement("textarea")
    summary.rows = 2
    summary.value = article.summary
    summary.placeholder = "Краткое описание для карточки"
    summary.addEventListener("input", () => {
      article.summary = summary.value
      touch(article)
    })
    meta.append(
      field("Заголовок", titleInput),
      field("Slug", slugInput),
      field("Дата", dateInput),
      field("Краткое описание", summary),
    )

    const blocks = document.createElement("div")
    blocks.className = "article-editor-blocks"
    article.blocks.forEach((block, index) => blocks.append(blockCard(article, block, index)))

    const add = document.createElement("div")
    add.className = "article-add-block"
    const select = document.createElement("select")
    for (const item of BLOCK_TYPES) {
      const option = document.createElement("option")
      option.value = item.type
      option.textContent = item.label
      select.append(option)
    }
    const addButton = actionButton("Добавить блок", () => {
      article.blocks.push(newBlock(select.value))
      touch(article)
      renderEditor()
      requestAnimationFrame(() => {
        const newBlocks = viewHost.querySelector(".article-editor-blocks")
        const last = newBlocks?.lastElementChild
        last?.scrollIntoView({ block: "center", behavior: "smooth" })
        last?.querySelector("textarea, input, select")?.focus()
      })
    })
    add.append(select, addButton)

    const status = document.createElement("p")
    status.className = "article-editor-status"
    status.textContent = `${statusLabel(article.status)} · обновлено ${formatArticleDate(article.updatedAt.slice(0, 10)) || "сегодня"}`

    viewHost.append(toolbar, meta, blocks, add, status)
  }

  function field(labelText, input) {
    const label = document.createElement("label")
    label.className = "article-field"
    const caption = document.createElement("span")
    caption.textContent = labelText
    label.append(caption, input)
    return label
  }

  async function saveCurrent(article = currentArticle()) {
    if (!article) return
    ensureSlug(article)
    touch(article)
    try {
      await persist("Save article draft", () => {
        setStatus("Черновик сохранён.", "good")
        renderEditor()
      })
    } catch (error) {
      setStatus(error.message, "bad")
    }
  }

  async function publishArticle(article) {
    if (!article) return
    if (!article.title.trim()) {
      setStatus("Перед публикацией задайте заголовок.", "bad")
      return
    }
    ensureSlug(article)
    article.status = article.status === "published" ? "draft" : "published"
    if (article.status === "published") article.date = article.date || today()
    touch(article)
    try {
      await persist(article.status === "published" ? "Publish article" : "Unpublish article", () => {
        setStatus(article.status === "published" ? "Статья опубликована." : "Статья снята с публикации.", "good")
        renderEditor()
      })
    } catch (error) {
      setStatus(error.message, "bad")
    }
  }

  function openPreview(article) {
    const dialog = document.createElement("dialog")
    dialog.className = "article-preview-dialog"
    const bar = document.createElement("div")
    bar.className = "article-preview-bar"
    const label = document.createElement("strong")
    label.textContent = "Предпросмотр"
    const close = actionButton("Закрыть", () => dialog.close())
    bar.append(label, close)
    const body = document.createElement("div")
    body.className = "article-preview-body"
    const kicker = document.createElement("p")
    kicker.className = "article-kicker"
    kicker.textContent = "Статья и гайд"
    const title = document.createElement("h1")
    title.className = "article-title"
    title.textContent = article.title || "Без названия"
    const summary = document.createElement("p")
    summary.className = "article-summary"
    summary.textContent = article.summary
    const content = document.createElement("div")
    content.className = "article-content"
    renderArticleBlocks(article.blocks, content)
    body.append(kicker, title, summary, content)
    dialog.append(bar, body)
    dialog.addEventListener("close", () => dialog.remove())
    document.body.append(dialog)
    dialog.showModal()
  }

  async function collectChanges() {
    const prepared = await prepareChanges()
    if (prepared.files.length === 0) return { files: [] }
    return {
      files: prepared.files,
      commit: () => {
        applyPrepared(prepared)
        clearLocalDraft()
        if (view === "edit") renderEditor()
        else renderList()
      },
    }
  }

  const loaded = await api.load(FILE)
  articles = normalizeArticles(loaded.data)
  baseline = `${JSON.stringify({ articles }, null, 2)}\n`
  await buildInternalOptions()
  const storedDraft = readLocalDraft()
  if (storedDraft) showLocalDraft(storedDraft)
  renderList()
  window.addEventListener("pagehide", () => {
    if (localDirty) saveLocalDraft()
  })

  return {
    collectChanges,
  }
}
