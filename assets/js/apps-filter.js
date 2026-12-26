/**
 * Локальный поиск по каталогу приложений.
 * Фильтрация идёт целиком в браузере: сетевых запросов и внешних сервисов нет.
 * Экспортированные функции не зависят от DOM и покрыты тестами.
 */

export function normalizeSearchText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim()
}

export function searchTokens(value) {
  const normalized = normalizeSearchText(value)
  return normalized ? normalized.split(" ") : []
}

/**
 * Лёгкое «стеммирование» для русских словоформ: у слова длиннее пяти букв
 * отбрасываем окончание из двух букв (оставляя минимум 5 букв), у пятибуквенного —
 * одну. Это позволяет
 * находить «музыка» → «музыку», «Вороной» → «Вороного», «способы» → «способов»
 * и не путать, например, «колода» с «колонией». Латинские слова и короткие
 * токены ищутся как есть — так «Lloyd» не совпадает с «follow-through».
 */
export function tokenStem(token) {
  if (!/[а-я]/.test(token) || token.length <= 4) return token
  if (token.length === 5) return token.slice(0, 4)
  return token.slice(0, Math.max(5, token.length - 2))
}

export function matchesToken(text, token) {
  if (!token) return true
  return text.includes(token) || text.includes(tokenStem(token))
}

export function matchesSearchText(text, query) {
  const normalizedText = normalizeSearchText(text)
  const tokens = searchTokens(query)
  return tokens.every((token) => matchesToken(normalizedText, token))
}

/** Скрытые ключевые слова: массив или строка через запятую/точку с запятой. */
export function keywordList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean)
  }
  return String(value ?? "")
    .split(/[,;]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export function matchesApp(record, filters = {}) {
  const searchable = [
    record?.title,
    record?.description,
    ...keywordList(record?.keywords),
  ]
    .filter(Boolean)
    .join(" ")
  if (!matchesSearchText(searchable, filters.query)) return false
  const selectedTags = (filters.tags || []).map((tag) => String(tag).trim()).filter(Boolean)
  if (selectedTags.length) {
    const recordTags = new Set((record?.tags || []).map((tag) => String(tag).trim()))
    if (!selectedTags.every((tag) => recordTags.has(tag))) return false
  }
  return true
}

export function collectTagOptions(records) {
  const tags = []
  const seen = new Set()
  for (const record of records) {
    for (const tag of record?.tags || []) {
      if (seen.has(tag)) continue
      seen.add(tag)
      tags.push(tag)
    }
  }
  return tags
}

export function filtersAreActive(filters = {}) {
  return searchTokens(filters.query).length > 0 || (filters.tags || []).length > 0
}

export function initAppsFilter(doc = document) {
  if (!doc) return null
  const root = doc.querySelector("[data-apps-filter]")
  const host = doc.querySelector("[data-apps-sections]")
  if (!root || !host) return null

  const queryInput = root.querySelector("[data-apps-filter-query]")
  const chipsHost = root.querySelector("[data-apps-filter-tags]")
  const status = root.querySelector("[data-apps-filter-status]")
  const headReset = root.querySelector('[data-apps-filter-reset="head"]')
  const toggle = root.querySelector("[data-apps-filter-toggle]")
  const body = root.querySelector("[data-apps-filter-body]")
  const empty = doc.querySelector("[data-apps-filter-empty]")
  const emptyReset = empty?.querySelector("[data-apps-filter-reset]")

  const sections = [...host.querySelectorAll(".apps-section")]
  const themes = [...host.querySelectorAll(".apps-theme")]
  const cards = [...host.querySelectorAll(".apps-section .card")]
  const records = cards.map((card) => {
    const title = card.querySelector("h2")?.textContent?.trim() || ""
    const description = card.querySelector("p:not(.gate-note)")?.textContent?.trim() || ""
    const keywords = keywordList(card.dataset.keywords || "")
    const tags = [...card.querySelectorAll(".tag")].map((tag) => tag.dataset.tag || tag.textContent.trim())
    return {
      card,
      title,
      description,
      keywords,
      tags,
      section: card.closest(".apps-section"),
      theme: card.closest(".apps-theme"),
    }
  })
  const total = records.length
  const tagOptions = collectTagOptions(records)

  const sectionCountNodes = [
    ...host.querySelectorAll(".apps-section > .apps-section-summary .apps-section-count"),
  ]
  const themeCountNodes = [...host.querySelectorAll(".apps-theme > .apps-theme-summary .apps-section-count")]
  const originalCounts = new Map(
    [...sectionCountNodes, ...themeCountNodes].map((node) => [node, node.textContent]),
  )

  const selectedTags = new Set()
  let filtering = false
  let expanded = false
  let savedOpen = new Map()

  const chipByTag = new Map()
  for (const tag of tagOptions) {
    const chip = doc.createElement("button")
    chip.type = "button"
    chip.className = "apps-filter-chip"
    chip.dataset.appsTag = tag
    chip.setAttribute("aria-pressed", "false")
    const label = doc.createElement("span")
    label.textContent = tag
    const count = doc.createElement("span")
    count.className = "apps-filter-chip-count"
    count.textContent = String(records.filter((record) => record.tags.includes(tag)).length)
    count.setAttribute("aria-hidden", "true")
    chip.append(label, count)
    chip.addEventListener("click", () => {
      if (selectedTags.has(tag)) selectedTags.delete(tag)
      else selectedTags.add(tag)
      chip.setAttribute("aria-pressed", String(selectedTags.has(tag)))
      update()
    })
    chipByTag.set(tag, chip)
    chipsHost.append(chip)
  }

  function visibleIn(container) {
    return records.filter((record) => !record.card.hidden && (
      container.classList.contains("apps-theme") ? record.theme === container : record.section === container
    )).length
  }

  function update() {
    const filters = {
      query: queryInput.value,
      tags: [...selectedTags],
    }
    const active = filtersAreActive(filters)

    if (active && !filtering) {
      savedOpen = new Map([...sections, ...themes].map((node) => [node, node.open]))
      filtering = true
    }

    let visible = 0
    for (const record of records) {
      const show = matchesApp(record, filters)
      record.card.hidden = !show
      if (show) visible += 1
    }

    for (const theme of themes) {
      const count = visibleIn(theme)
      theme.hidden = active && count === 0
      if (active && count > 0) theme.open = true
    }
    for (const section of sections) {
      const count = visibleIn(section)
      section.hidden = active && count === 0
      if (active && count > 0) section.open = true
    }

    if (!active && filtering) {
      for (const [node, wasOpen] of savedOpen) node.open = wasOpen
      savedOpen = new Map()
      filtering = false
    }

    for (const node of sectionCountNodes) {
      if (!active) {
        node.textContent = originalCounts.get(node)
        continue
      }
      const section = node.closest(".apps-section")
      const sectionRecords = records.filter((record) => record.section === section)
      node.textContent = `${sectionRecords.filter((record) => !record.card.hidden).length} из ${sectionRecords.length}`
    }
    for (const node of themeCountNodes) {
      if (!active) {
        node.textContent = originalCounts.get(node)
        continue
      }
      const theme = node.closest(".apps-theme")
      const themeRecords = records.filter((record) => record.theme === theme)
      node.textContent = `${themeRecords.filter((record) => !record.card.hidden).length} из ${themeRecords.length}`
    }

    if (status) {
      if (!active) status.textContent = `Показаны все приложения: ${total}.`
      else if (visible === 0) status.textContent = "Ничего не найдено."
      else status.textContent = `Найдено: ${visible} из ${total}.`
    }
    if (headReset) headReset.hidden = !active || !expanded
    if (empty) empty.hidden = !(active && visible === 0)
    root.dataset.filtering = String(active)
  }

  function setExpanded(next) {
    expanded = Boolean(next)
    toggle?.setAttribute("aria-expanded", String(expanded))
    if (body) body.hidden = !expanded
    root.dataset.expanded = String(expanded)
    update()
  }

  function reset() {
    queryInput.value = ""
    selectedTags.clear()
    for (const chip of chipByTag.values()) chip.setAttribute("aria-pressed", "false")
    update()
    if (expanded) queryInput.focus()
    else toggle?.focus()
  }

  toggle?.addEventListener("click", () => setExpanded(!expanded))
  queryInput.addEventListener("input", update)
  queryInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && queryInput.value) {
      event.preventDefault()
      queryInput.value = ""
      update()
    }
  })
  headReset?.addEventListener("click", reset)
  emptyReset?.addEventListener("click", reset)

  setExpanded(false)
  return { update, reset, setExpanded, records, tagOptions }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => initAppsFilter(), { once: true })
  } else {
    initAppsFilter()
  }
}
