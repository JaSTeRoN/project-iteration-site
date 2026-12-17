import {
  ALLOWED_FILE_EXTENSIONS,
  SECTIONS,
  fileError,
  formatMaterialDate,
  newId,
  normalizeAttachments,
  normalizeMaterials,
  safeHref,
} from "../materials-data.js"
import { openFileHistory } from "./file-history.js"

const FILE = "data/materials.json"
const MAX_FILE = 20 * 1024 * 1024
const ACCEPT = ALLOWED_FILE_EXTENSIONS.map((extension) => `.${extension}`).join(",")
const ID_PREFIX = { presentations: "p", recordings: "r", articles: "a", books: "b" }

function lessonLabel(event) {
  const date = new Date(`${event.date}T12:00:00Z`)
  const day = Number.isNaN(date.getTime())
    ? event.date
    : new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" }).format(date)
  const topic = String(event.topic || "").trim()
  return `${day}, ${event.time}${topic ? ` — ${topic.length > 52 ? `${topic.slice(0, 52)}…` : topic}` : ""}`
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

function filePath(name, suffix = "") {
  const safe = name
    .replace(/[^\w.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
  return `materials/${Date.now()}${suffix ? `-${suffix}` : ""}-${safe || "file"}`
}

function isLocalFile(value) {
  return String(value || "").startsWith("materials/")
}

export async function mountMaterials(host, api) {
  host.innerHTML = `
    <section class="editor-card">
      <p class="editor-note">Материалы делятся на презентации, записи занятий, статьи и книги. У записи можно выбрать занятие в расписании и презентацию, по которой оно проходило, а к любому материалу — добавить дополнительные ссылки и прикрепить небольшие файлы. Файлы до 20 МБ загружаются в папку <code>materials/</code>; принимаются PDF, PPTX, DOC, DOCX, ZIP, YYZ, YYMPS, UNITYPACKAGE и изображения.</p>
      <div class="materials-header">
        <div class="materials-tabs" data-tabs role="tablist" aria-label="Типы материалов"></div>
        <div class="materials-toolbar">
          <div class="materials-toolbar-actions">
            <button type="button" class="quiet" data-expand-all>Развернуть все</button>
            <button type="button" class="quiet" data-collapse-all>Свернуть все</button>
            <button type="button" data-add>Добавить</button>
          </div>
        </div>
      </div>
      <div data-sections></div>
      <div class="week-tools">
        <button type="button" data-save>Сохранить раздел</button>
      </div>
      <p class="status" data-status role="status"></p>
    </section>
  `

  const statusNode = host.querySelector("[data-status]")
  const sectionsHost = host.querySelector("[data-sections]")
  const tabsHost = host.querySelector("[data-tabs]")
  const addButton = host.querySelector("[data-add]")
  const expandAllButton = host.querySelector("[data-expand-all]")
  const collapseAllButton = host.querySelector("[data-collapse-all]")
  const saveButton = host.querySelector("[data-save]")

  let data = { presentations: [], recordings: [], articles: [], books: [] }
  let sha = ""
  let lessons = []
  let baseline = ""
  let activeSection = SECTIONS[0]?.key || "presentations"
  const openItems = new Set()

  function setStatus(text, kind) {
    statusNode.textContent = text
    statusNode.className = `status ${kind || ""}`
  }

  function presentationOptions(selected) {
    const select = document.createElement("select")
    select.setAttribute("aria-label", "Презентация занятия")
    const none = document.createElement("option")
    none.value = ""
    none.textContent = "Без презентации"
    select.append(none)
    for (const presentation of data.presentations) {
      const option = document.createElement("option")
      option.value = presentation.id
      option.textContent = presentation.title || "Без названия"
      option.selected = presentation.id === selected
      select.append(option)
    }
    return select
  }

  function linksEditor(material) {
    const box = document.createElement("div")
    box.className = "material-links-edit"

    const render = () => {
      box.replaceChildren()
      const label = document.createElement("p")
      label.className = "material-links-label"
      label.textContent = "Дополнительные ссылки"
      box.append(label)

      material.links.forEach((link, index) => {
        const row = document.createElement("div")
        row.className = "event-edit-row material-link-row"
        const title = document.createElement("input")
        title.type = "text"
        title.placeholder = "Подпись"
        title.value = link.title || ""
        title.setAttribute("aria-label", "Подпись ссылки")
        const url = document.createElement("input")
        url.type = "url"
        url.placeholder = "https://…"
        url.value = link.url || ""
        url.setAttribute("aria-label", "Адрес ссылки")
        const remove = document.createElement("button")
        remove.type = "button"
        remove.className = "quiet"
        remove.textContent = "×"
        remove.setAttribute("aria-label", "Удалить ссылку")
        title.addEventListener("input", () => { material.links[index].title = title.value })
        url.addEventListener("input", () => { material.links[index].url = url.value })
        remove.addEventListener("click", () => {
          material.links.splice(index, 1)
          render()
        })
        row.append(title, url, remove)
        box.append(row)
      })

      const add = document.createElement("button")
      add.type = "button"
      add.className = "quiet"
      add.textContent = "Добавить ссылку"
      add.addEventListener("click", () => {
        material.links.push({ title: "", url: "" })
        render()
      })
      box.append(add)
    }

    render()
    return box
  }

  function attachmentsEditor(material, onChange) {
    const box = document.createElement("div")
    box.className = "material-attachments-edit"
    material.attachments = normalizeAttachments(material.attachments)
    material.pendingAttachments = Array.isArray(material.pendingAttachments) ? material.pendingAttachments : []

    const render = () => {
      box.replaceChildren()
      const label = document.createElement("p")
      label.className = "material-links-label"
      label.textContent = "Прикреплённые файлы"
      box.append(label)

      for (const [index, attachment] of material.attachments.entries()) {
        const row = document.createElement("div")
        row.className = "event-edit-row material-attachment-row"
        const title = document.createElement("input")
        title.type = "text"
        title.placeholder = "Подпись файла"
        title.value = attachment.title || ""
        title.setAttribute("aria-label", "Подпись файла")
        const path = document.createElement("span")
        path.className = "material-attachment-path"
        path.textContent = attachment.pendingFile
          ? `Новая версия: ${attachment.pendingFile.name}`
          : attachment.url
        const replaceInput = document.createElement("input")
        replaceInput.type = "file"
        replaceInput.accept = ACCEPT
        replaceInput.hidden = true
        const replace = document.createElement("button")
        replace.type = "button"
        replace.className = "quiet"
        replace.textContent = "Заменить"
        replace.setAttribute("aria-label", `Заменить файл ${attachment.title || attachment.url}`)
        const remove = document.createElement("button")
        remove.type = "button"
        remove.className = "quiet"
        remove.textContent = "×"
        remove.setAttribute("aria-label", "Удалить файл")
        title.addEventListener("input", () => { material.attachments[index].title = title.value })
        replace.addEventListener("click", () => replaceInput.click())
        replaceInput.addEventListener("change", () => {
          const selected = replaceInput.files?.[0]
          if (!selected) return
          if (selected.size > MAX_FILE) {
            setStatus(`«${selected.name}» больше 20 МБ — загрузите его вручную.`, "bad")
            replaceInput.value = ""
            return
          }
          const problem = fileError(selected.name)
          if (problem) {
            setStatus(problem, "bad")
            replaceInput.value = ""
            return
          }
          attachment.pendingFile = selected
          render()
          onChange?.()
          setStatus("Новая версия файла будет загружена при сохранении.", "")
        })
        remove.addEventListener("click", () => {
          material.attachments.splice(index, 1)
          render()
          onChange?.()
        })
        row.append(title, path, replace, replaceInput, remove)
        if (attachment.pendingFile) row.classList.add("is-pending")
        box.append(row)
      }

      for (const [index, file] of material.pendingAttachments.entries()) {
        const row = document.createElement("div")
        row.className = "event-edit-row material-attachment-row is-pending"
        const title = document.createElement("span")
        title.className = "material-attachment-name"
        title.textContent = file.name
        const note = document.createElement("span")
        note.className = "material-attachment-path"
        note.textContent = "К загрузке при сохранении"
        const remove = document.createElement("button")
        remove.type = "button"
        remove.className = "quiet"
        remove.textContent = "×"
        remove.setAttribute("aria-label", "Убрать файл")
        remove.addEventListener("click", () => {
          material.pendingAttachments.splice(index, 1)
          render()
          onChange?.()
        })
        row.append(title, note, remove)
        box.append(row)
      }

      if (material.attachments.length === 0 && material.pendingAttachments.length === 0) {
        const empty = document.createElement("p")
        empty.className = "material-attachment-empty"
        empty.textContent = "Пока нет прикреплённых файлов."
        box.append(empty)
      }

      const file = document.createElement("input")
      file.type = "file"
      file.accept = ACCEPT
      file.multiple = true
      file.hidden = true
      const pick = document.createElement("button")
      pick.type = "button"
      pick.className = "quiet"
      pick.textContent = "Прикрепить файлы"
      pick.addEventListener("click", () => file.click())
      file.addEventListener("change", () => {
        let added = 0
        for (const selected of file.files || []) {
          if (selected.size > MAX_FILE) {
            setStatus(`«${selected.name}» больше 20 МБ — загрузите его вручную.`, "bad")
            continue
          }
          const problem = fileError(selected.name)
          if (problem) {
            setStatus(problem, "bad")
            continue
          }
          material.pendingAttachments.push(selected)
          added += 1
        }
        if (added > 0) {
          setStatus("Файлы будут загружены при сохранении.", "")
          render()
          onChange?.()
        }
        file.value = ""
      })
      const hint = document.createElement("p")
      hint.className = "material-attachment-hint"
      hint.textContent = "До 20 МБ на файл. PDF, PPTX, DOC, DOCX, ZIP, YYZ, YYMPS, UNITYPACKAGE и изображения."
      box.append(pick, file, hint)
    }

    render()
    return box
  }

  function openMaterialHistory(material, section) {
    openFileHistory({
      api,
      path: FILE,
      title: material.title || "Материал",
      onRestore: async (oldData) => {
        const all = normalizeMaterials(oldData)
        const restored = all[section.key]?.find((item) => item.id === material.id)
        if (!restored) throw new Error("В выбранной версии этого материала нет.")
        const index = data[section.key].indexOf(material)
        if (index < 0) throw new Error("Материал не найден в текущем списке.")
        data[section.key][index] = restored
        openItems.add(restored.id)
        document.dispatchEvent(new Event("admin:dirty"))
        render()
        setStatus("Версия материала загружена в редактор. Сохраните изменения, чтобы применить её.", "good")
      },
    })
  }

  function materialEditor(material, section) {
    const item = document.createElement("details")
    item.className = "material-item"
    item.id = `material-edit-${material.id}`
    item.open = openItems.has(material.id)

    const summary = document.createElement("summary")
    summary.className = "material-item-summary"
    const summaryTitle = document.createElement("span")
    summaryTitle.className = "material-item-title"
    const summaryMeta = document.createElement("span")
    summaryMeta.className = "material-item-meta"
    summary.append(summaryTitle, summaryMeta)

    const updateSummary = () => {
      const title = String(material.title || "").trim()
      summaryTitle.textContent = title || "Без названия"
      summaryTitle.classList.toggle("is-empty", !title)
      const date = formatMaterialDate(material.date)
      const kind = material.pendingFile
        ? "Файл к загрузке"
        : material.kind === "file"
          ? "Файл"
          : "Ссылка"
      const fileCount = (material.attachments?.length || 0) + (material.pendingAttachments?.length || 0)
      summaryMeta.textContent = `${date || "Без даты"} · ${kind}${fileCount ? ` · файлов: ${fileCount}` : ""}`
    }
    updateSummary()

    const card = document.createElement("div")
    card.className = "event-edit material-item-body"

    const rowOne = document.createElement("div")
    rowOne.className = "event-edit-row"
    const title = document.createElement("input")
    title.type = "text"
    title.placeholder = "Название"
    title.value = material.title || ""
    title.setAttribute("aria-label", "Название")
    const date = document.createElement("input")
    date.type = "date"
    date.value = material.date || ""
    date.setAttribute("aria-label", "Дата")
    rowOne.append(title, date)

    const rowTwo = document.createElement("div")
    rowTwo.className = "event-edit-row"
    const kind = document.createElement("select")
    kind.setAttribute("aria-label", "Тип")
    for (const [value, text] of [["link", "Ссылка"], ["file", "Файл"]]) {
      const option = document.createElement("option")
      option.value = value
      option.textContent = text
      option.selected = (material.kind || "link") === value
      kind.append(option)
    }
    const url = document.createElement("input")
    url.type = "url"
    url.placeholder = "https://…"
    url.value = material.kind === "file" ? "" : material.url || ""
    url.setAttribute("aria-label", "Ссылка")
    const file = document.createElement("input")
    file.type = "file"
    file.accept = ACCEPT
    file.setAttribute("aria-label", "Файл")
    file.hidden = true
    const fileButton = document.createElement("button")
    fileButton.type = "button"
    fileButton.className = "quiet"
    fileButton.textContent = material.kind === "file" && isLocalFile(material.url) ? "Заменить файл" : "Выбрать файл"
    fileButton.hidden = material.kind !== "file"
    fileButton.addEventListener("click", () => file.click())
    url.hidden = material.kind === "file"
    if (section.key === "recordings") {
      kind.disabled = true
      url.disabled = true
      url.placeholder = "Ссылка хранится зашифрованно"
      fileButton.hidden = true
      file.hidden = true
    }
    rowTwo.append(kind, url, fileButton, file)

    let protectedHint = null
    if (section.key === "recordings") {
      protectedHint = document.createElement("p")
      protectedHint.className = "event-hint"
      protectedHint.textContent = "Ссылка на запись хранится зашифрованно. Редактируйте её во вкладке «Защита»."
    }

    const rowThree = document.createElement("div")
    rowThree.className = "event-edit-row"
    const note = document.createElement("input")
    note.type = "text"
    note.placeholder = "Комментарий (необязательно)"
    note.value = material.note || ""
    note.setAttribute("aria-label", "Комментарий")
    rowThree.append(note)

    let presentationRow = null
    if (section.key === "recordings") {
      presentationRow = document.createElement("div")
      presentationRow.className = "event-edit-row"
      const presentation = presentationOptions(material.presentation || "")
      const wrap = document.createElement("label")
      wrap.className = "field"
      wrap.textContent = "Презентация занятия"
      wrap.append(presentation)
      presentationRow.append(wrap)
      presentation.addEventListener("change", () => { material.presentation = presentation.value })
    }

    let lessonRow = null
    if (section.key === "recordings") {
      lessonRow = document.createElement("div")
      lessonRow.className = "event-edit-row"
      const select = document.createElement("select")
      select.setAttribute("aria-label", "Занятие в расписании")
      const none = document.createElement("option")
      none.value = ""
      none.textContent = "Не указано"
      select.append(none)
      for (const event of lessons) {
        const option = document.createElement("option")
        option.value = event.id || ""
        option.textContent = lessonLabel(event)
        option.selected = (event.id || "") === (material.lessonId || "")
        select.append(option)
      }
      const wrap = document.createElement("label")
      wrap.className = "field"
      wrap.textContent = "Занятие в расписании"
      wrap.append(select)
      lessonRow.append(wrap)
      select.addEventListener("change", () => { material.lessonId = select.value })
    }

    const current = document.createElement("p")
    current.className = "event-hint"
    current.textContent = material.kind === "file" && material.url ? `Файл: ${material.url}` : ""
    const history = document.createElement("button")
    history.type = "button"
    history.className = "quiet"
    history.textContent = "История"
    history.addEventListener("click", () => openMaterialHistory(material, section))
    const remove = document.createElement("button")
    remove.type = "button"
    remove.className = "quiet"
    remove.textContent = "Удалить"
    remove.addEventListener("click", () => {
      const index = data[section.key].indexOf(material)
      if (index >= 0) data[section.key].splice(index, 1)
      openItems.delete(material.id)
      if (section.key === "presentations") {
        for (const recording of data.recordings) {
          if (recording.presentation === material.id) recording.presentation = ""
        }
      }
      render()
    })
    const footer = document.createElement("div")
    footer.className = "event-edit-row event-edit-footer"
    footer.append(current, history, remove)

    kind.addEventListener("change", () => {
      material.kind = kind.value
      url.hidden = kind.value === "file"
      fileButton.hidden = kind.value !== "file"
      fileButton.textContent = kind.value === "file" && isLocalFile(material.url) ? "Заменить файл" : "Выбрать файл"
      updateSummary()
    })
    url.addEventListener("input", () => { material.url = url.value })
    note.addEventListener("input", () => { material.note = note.value })
    title.addEventListener("input", () => {
      material.title = title.value
      updateSummary()
    })
    date.addEventListener("input", () => {
      material.date = date.value
      updateSummary()
    })
    file.addEventListener("change", () => {
      const selected = file.files && file.files[0]
      if (!selected) return
      if (selected.size > MAX_FILE) {
        setStatus("Файл больше 20 МБ — загрузите его вручную.", "bad")
        file.value = ""
        return
      }
      const problem = fileError(selected.name)
      if (problem) {
        setStatus(problem, "bad")
        file.value = ""
        return
      }
      material.pendingFile = selected
      current.textContent = material.kind === "file" && isLocalFile(material.url)
        ? `Новая версия файла: ${selected.name}`
        : `К загрузке: ${selected.name}`
      fileButton.textContent = material.kind === "file" && isLocalFile(material.url) ? "Заменить файл" : "Выбрать файл"
      updateSummary()
      setStatus("Файл будет загружен при сохранении.", "")
    })

    card.append(rowOne, rowTwo, rowThree)
    if (protectedHint) card.append(protectedHint)
    if (presentationRow) card.append(presentationRow)
    if (lessonRow) card.append(lessonRow)
    card.append(linksEditor(material), attachmentsEditor(material, updateSummary), footer)
    item.append(summary, card)
    item.addEventListener("toggle", () => {
      if (item.open) openItems.add(material.id)
      else openItems.delete(material.id)
    })
    return item
  }

  function currentSection() {
    return SECTIONS.find((section) => section.key === activeSection) || SECTIONS[0]
  }

  function renderTabs() {
    tabsHost.replaceChildren(
      ...SECTIONS.map((section) => {
        const button = document.createElement("button")
        button.type = "button"
        button.className = "materials-tab"
        button.dataset.section = section.key
        button.setAttribute("role", "tab")
        button.setAttribute("aria-selected", String(section.key === activeSection))
        button.textContent = `${section.title} · ${data[section.key].length}`
        return button
      }),
    )
  }

  function sectionBlock(section) {
    const wrap = document.createElement("section")
    wrap.className = "materials-edit"
    const list = document.createElement("div")
    data[section.key].forEach((material) => list.append(materialEditor(material, section)))
    if (!data[section.key].length) {
      const empty = document.createElement("p")
      empty.className = "day-empty"
      empty.textContent = "Пока пусто. Нажмите «Добавить»."
      list.append(empty)
    }
    wrap.append(list)
    return wrap
  }

  function render() {
    const section = currentSection()
    activeSection = section.key
    renderTabs()
    expandAllButton.disabled = data[section.key].length === 0
    collapseAllButton.disabled = data[section.key].length === 0
    sectionsHost.replaceChildren(sectionBlock(section))
  }

  function addMaterial() {
    const section = currentSection()
    const item = {
      id: newId(ID_PREFIX[section.key] || "m"),
      title: "",
      date: "",
      note: "",
      kind: "link",
      url: "",
      links: [],
      attachments: [],
    }
    if (section.key === "recordings") {
      item.presentation = ""
      item.lessonId = ""
    }
    data[section.key].push(item)
    openItems.add(item.id)
    render()
    requestAnimationFrame(() => {
      const node = document.getElementById(`material-edit-${item.id}`)
      if (!node) return
      node.scrollIntoView({ block: "center", behavior: "smooth" })
      node.querySelector('input[type="text"]')?.focus()
    })
  }

  function setAllItems(open) {
    const section = currentSection()
    for (const material of data[section.key]) {
      if (open) openItems.add(material.id)
      else openItems.delete(material.id)
    }
    sectionsHost.querySelectorAll("details.material-item").forEach((item) => {
      item.open = open
    })
  }

  function cleanMaterial(material, section) {
    const result = {
      id: material.id,
      title: String(material.title || "").trim(),
      date: String(material.date || "").trim(),
      note: String(material.note || "").trim(),
      kind: material.kind === "file" ? "file" : "link",
      url: safeHref(material.url) || String(material.url || "").trim(),
      links: (material.links || [])
        .map((link) => ({ title: String(link.title || "").trim(), url: safeHref(link.url) || String(link.url || "").trim() }))
        .filter((link) => link.title || link.url),
      attachments: normalizeAttachments(material.attachments)
        .map((attachment) => ({
          title: String(attachment.title || "").trim(),
          url: safeHref(attachment.url) || String(attachment.url || "").trim(),
        }))
        .filter((attachment) => attachment.url),
    }
    if (section.key === "recordings") {
      result.presentation = String(material.presentation || "").trim()
      result.lessonId = String(material.lessonId || "").trim()
    }
    return result
  }

  function serialized() {
    const next = {}
    for (const section of SECTIONS) {
      next[section.key] = data[section.key].map((material) => cleanMaterial(material, section))
    }
    return next
  }

  async function uploadPendingAttachments(material) {
    const pending = Array.isArray(material.pendingAttachments) ? material.pendingAttachments : []
    const attachments = Array.isArray(material.attachments) ? material.attachments : []
    const replacements = attachments.filter((attachment) => attachment.pendingFile)
    if (pending.length === 0 && replacements.length === 0) return

    for (const attachment of replacements) {
      const file = attachment.pendingFile
      if (file.size > MAX_FILE) throw new Error(`«${file.name}» больше 20 МБ.`)
      const problem = fileError(file.name)
      if (problem) throw new Error(problem)
      if (!isLocalFile(attachment.url)) throw new Error("Заменить можно только файл, загруженный в materials/.")
      setStatus(`Обновляем файл ${file.name}…`)
      await api.replace(attachment.url, await readAsBase64(file), `Replace ${file.name}`)
      delete attachment.pendingFile
    }

    for (const [index, file] of pending.entries()) {
      if (file.size > MAX_FILE) throw new Error(`«${file.name}» больше 20 МБ.`)
      const problem = fileError(file.name)
      if (problem) throw new Error(problem)
      const path = filePath(file.name, index + 1)
      setStatus(`Загружаем файл ${file.name}…`)
      await api.upload(path, await readAsBase64(file), `Upload ${file.name}`)
      attachments.push({ title: file.name, url: path })
    }
    material.attachments = normalizeAttachments(attachments)
    delete material.pendingAttachments
  }

  saveButton.addEventListener("click", async () => {
    if (!api.canWrite) {
      setStatus("У этой учётной записи только чтение.", "bad")
      return
    }
    setStatus("Сохраняем…")
    try {
      for (const section of SECTIONS) {
        for (const material of data[section.key]) {
          if (material.pendingFile) {
            const problem = fileError(material.pendingFile.name)
            if (problem) throw new Error(problem)
            const replacing = material.kind === "file" && isLocalFile(material.url)
            const path = replacing ? material.url : filePath(material.pendingFile.name)
            setStatus(replacing ? `Обновляем файл ${material.pendingFile.name}…` : `Загружаем файл ${material.pendingFile.name}…`)
            const base64 = await readAsBase64(material.pendingFile)
            if (replacing) await api.replace(path, base64, `Replace ${material.pendingFile.name}`)
            else {
              await api.upload(path, base64, `Upload ${material.pendingFile.name}`)
              material.url = path
              material.kind = "file"
            }
            delete material.pendingFile
          }
          await uploadPendingAttachments(material)
        }
      }
      const next = {}
      for (const section of SECTIONS) {
        next[section.key] = data[section.key].map((material) => cleanMaterial(material, section))
      }
      const result = await api.save(FILE, next, "Update materials", sha)
      sha = result.sha
      data = next
      baseline = JSON.stringify(next)
      render()
      setStatus("Сохранено. Сайт обновится через минуту.", "good")
    } catch (error) {
      setStatus(error.message, "bad")
    }
  })

  tabsHost.addEventListener("click", (event) => {
    const button = event.target.closest("[data-section]")
    if (!button) return
    activeSection = button.dataset.section
    render()
  })
  addButton.addEventListener("click", addMaterial)
  expandAllButton.addEventListener("click", () => setAllItems(true))
  collapseAllButton.addEventListener("click", () => setAllItems(false))

  const loaded = await api.load(FILE)
  data = loaded.data && typeof loaded.data === "object" ? loaded.data : {}
  for (const section of SECTIONS) {
    if (!Array.isArray(data[section.key])) data[section.key] = []
  }
  if (Array.isArray(data.materials) && data.materials.length > 0) {
    data.articles = data.materials.map((item) => ({
      id: item.id || newId("a"),
      title: item.title || "",
      date: item.date || "",
      note: item.note || "",
      kind: item.kind === "file" ? "file" : "link",
      url: item.url || "",
      links: [],
      attachments: [],
    }))
    delete data.materials
  }
  sha = loaded.sha
  try {
    const schedule = await api.load("data/schedule.json")
    const events = Array.isArray(schedule?.data?.events) ? schedule.data.events : []
    lessons = events.slice().sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
  } catch {
    lessons = []
  }
  render()
  baseline = JSON.stringify(serialized())
  if (!api.canWrite) {
    saveButton.disabled = true
    setStatus("Только чтение: у токена нет прав на запись.", "bad")
  }

  return {
    async collectChanges() {
      const files = []
      const next = {}
      for (const section of SECTIONS) {
        next[section.key] = []
        for (const material of data[section.key]) {
          const copy = cleanMaterial(material, section)
          if (material.pendingFile) {
            const problem = fileError(material.pendingFile.name)
            if (problem) throw new Error(problem)
            const replacing = material.kind === "file" && isLocalFile(material.url)
            const path = replacing ? material.url : filePath(material.pendingFile.name)
            if (!replacing) {
              copy.url = path
              copy.kind = "file"
            }
            files.push({ path, base64: await readAsBase64(material.pendingFile) })
          }
          for (const attachment of material.attachments || []) {
            if (!attachment.pendingFile) continue
            if (!isLocalFile(attachment.url)) throw new Error("Заменить можно только файл, загруженный в materials/.")
            const file = attachment.pendingFile
            if (file.size > MAX_FILE) throw new Error(`«${file.name}» больше 20 МБ.`)
            const problem = fileError(file.name)
            if (problem) throw new Error(problem)
            files.push({ path: attachment.url, base64: await readAsBase64(file) })
          }
          for (const [index, file] of (material.pendingAttachments || []).entries()) {
            if (file.size > MAX_FILE) throw new Error(`«${file.name}» больше 20 МБ.`)
            const problem = fileError(file.name)
            if (problem) throw new Error(problem)
            const path = filePath(file.name, index + 1)
            files.push({ path, base64: await readAsBase64(file) })
            copy.attachments.push({ title: file.name, url: path })
          }
          next[section.key].push(copy)
        }
      }
      const text = JSON.stringify(next)
      if (text !== baseline || files.length > 0) files.push({ path: FILE, data: next })
      if (files.length === 0) return { files: [] }
      return {
        files,
        commit: (fileShas) => {
          sha = fileShas[FILE] || sha
          data = next
          baseline = text
          render()
          setStatus("Сохранено в общем коммите.", "good")
        },
      }
    },
  }
}
