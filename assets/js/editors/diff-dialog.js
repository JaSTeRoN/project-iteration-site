import { diffSummary, lineDiff } from "../diff.js"

function fileText(file) {
  if (file.text !== undefined) return file.text
  if (file.data !== undefined) return `${JSON.stringify(file.data, null, 2)}\n`
  return null
}

function resultLabel(path) {
  const known = {
    "data/schedule.json": "Расписание",
    "data/projects.json": "Проекты",
    "data/materials.json": "Материалы",
    "data/articles.json": "Статьи",
    "data/access.json": "Доступ",
  }
  if (known[path]) return known[path]
  if (path.startsWith("materials/articles/")) return `Файл статьи · ${path.split("/").pop()}`
  if (path.startsWith("materials/")) return `Файл материала · ${path.split("/").pop()}`
  return path
}

function renderLines(container, changes, limit = 500) {
  const fragment = document.createDocumentFragment()
  for (const change of changes.slice(0, limit)) {
    const row = document.createElement("div")
    row.className = `diff-row ${change.type}`
    const oldNumber = document.createElement("span")
    oldNumber.className = "diff-number"
    oldNumber.textContent = change.oldLine ?? ""
    const newNumber = document.createElement("span")
    newNumber.className = "diff-number"
    newNumber.textContent = change.newLine ?? ""
    const sign = document.createElement("span")
    sign.className = "diff-sign"
    sign.textContent = change.type === "add" ? "+" : change.type === "remove" ? "−" : " "
    const text = document.createElement("code")
    text.textContent = change.text || " "
    row.append(oldNumber, newNumber, sign, text)
    fragment.append(row)
  }
  if (changes.length > limit) {
    const more = document.createElement("p")
    more.className = "diff-more"
    more.textContent = `Показаны первые ${limit} строк из ${changes.length}.`
    fragment.append(more)
  }
  container.replaceChildren(fragment)
}

export async function confirmDiff(files, api) {
  const entries = []
  for (const file of files) {
    const text = fileText(file)
    if (text === null) {
      entries.push({ file, binary: true })
      continue
    }
    let oldText = ""
    let unavailable = false
    try {
      const old = await api.readText(file.path)
      oldText = old.text || ""
    } catch {
      unavailable = true
    }
    const changes = lineDiff(oldText, text)
    entries.push({ file, changes, summary: diffSummary(changes), unavailable })
  }

  return new Promise((resolve) => {
    let settled = false
    const dialog = document.createElement("dialog")
    dialog.className = "diff-dialog"
    dialog.setAttribute("aria-label", "Проверка изменений перед коммитом")

    const head = document.createElement("header")
    head.className = "diff-head"
    const title = document.createElement("div")
    const heading = document.createElement("strong")
    heading.textContent = "Проверка изменений"
    const note = document.createElement("p")
    note.textContent = "Ничего не будет отправлено, пока вы не подтвердите коммит."
    title.append(heading, note)
    const close = document.createElement("button")
    close.type = "button"
    close.className = "quiet"
    close.textContent = "Закрыть"
    close.addEventListener("click", () => finish(false))
    head.append(title, close)

    const body = document.createElement("div")
    body.className = "diff-body"
    for (const entry of entries) {
      const section = document.createElement("section")
      section.className = "diff-file"
      const fileHead = document.createElement("div")
      fileHead.className = "diff-file-head"
      const name = document.createElement("strong")
      name.textContent = resultLabel(entry.file.path)
      const path = document.createElement("span")
      path.textContent = entry.file.path
      fileHead.append(name, path)
      if (!entry.binary) {
        const stats = document.createElement("span")
        stats.className = "diff-stats"
        stats.textContent = `+${entry.summary.added} −${entry.summary.removed}`
        fileHead.append(stats)
      }
      section.append(fileHead)
      if (entry.binary) {
        const binary = document.createElement("p")
        binary.className = "diff-binary"
        binary.textContent = "Бинарный файл: будет добавлен или заменён."
        section.append(binary)
      } else {
        if (entry.unavailable) {
          const warning = document.createElement("p")
          warning.className = "diff-warning"
          warning.textContent = "Не удалось прочитать предыдущую версию — показана только новая."
          section.append(warning)
        }
        const code = document.createElement("div")
        code.className = "diff-code"
        renderLines(code, entry.changes)
        section.append(code)
      }
      body.append(section)
    }

    const footer = document.createElement("footer")
    footer.className = "diff-footer"
    const cancel = document.createElement("button")
    cancel.type = "button"
    cancel.className = "quiet"
    cancel.textContent = "Отмена"
    cancel.addEventListener("click", () => finish(false))
    const commit = document.createElement("button")
    commit.type = "button"
    commit.className = "primary"
    commit.textContent = "Закоммитить изменения"
    commit.addEventListener("click", () => finish(true))
    footer.append(cancel, commit)

    function finish(value) {
      if (settled) return
      settled = true
      dialog.close()
      dialog.remove()
      resolve(value)
    }

    dialog.addEventListener("cancel", (event) => {
      event.preventDefault()
      finish(false)
    })
    dialog.addEventListener("close", () => {
      if (!settled) {
        settled = true
        resolve(false)
      }
    })
    dialog.append(head, body, footer)
    document.body.append(dialog)
    dialog.showModal()
  })
}
