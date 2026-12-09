function formatDate(value) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date)
}

export async function openFileHistory({ api, path, title, onRestore }) {
  const dialog = document.createElement("dialog")
  dialog.className = "history-dialog"
  dialog.setAttribute("aria-label", `История версий: ${title}`)
  const head = document.createElement("header")
  head.className = "history-head"
  const heading = document.createElement("div")
  const name = document.createElement("strong")
  name.textContent = `История: ${title}`
  const note = document.createElement("p")
  note.textContent = "Версии файла в Git. Восстановление загрузит старую версию в редактор — её ещё нужно будет сохранить."
  heading.append(name, note)
  const close = document.createElement("button")
  close.type = "button"
  close.className = "quiet"
  close.textContent = "Закрыть"
  close.addEventListener("click", () => closeDialog())
  head.append(heading, close)

  const body = document.createElement("div")
  body.className = "history-body"
  const status = document.createElement("p")
  status.className = "status"
  status.textContent = "Загружаем историю…"
  dialog.append(head, body, status)
  document.body.append(dialog)
  dialog.showModal()

  function closeDialog() {
    dialog.close()
    dialog.remove()
  }

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    closeDialog()
  })

  try {
    const commits = await api.commits(path, 20)
    status.textContent = ""
    if (commits.length === 0) {
      const empty = document.createElement("p")
      empty.className = "history-empty"
      empty.textContent = "Для этого файла ещё нет истории."
      body.append(empty)
      return
    }
    const list = document.createElement("div")
    list.className = "history-list"
    for (const commit of commits) {
      const row = document.createElement("article")
      row.className = "history-item"
      const info = document.createElement("div")
      const message = document.createElement("strong")
      message.textContent = commit.message || "Без описания"
      const meta = document.createElement("p")
      meta.textContent = [formatDate(commit.date), commit.author, commit.sha.slice(0, 8)].filter(Boolean).join(" · ")
      info.append(message, meta)
      const actions = document.createElement("div")
      actions.className = "history-actions"
      if (commit.url) {
        const link = document.createElement("a")
        link.href = commit.url
        link.target = "_blank"
        link.rel = "noopener noreferrer"
        link.textContent = "В GitHub"
        actions.append(link)
      }
      const restore = document.createElement("button")
      restore.type = "button"
      restore.className = "quiet"
      restore.textContent = "Восстановить"
      restore.addEventListener("click", async () => {
        if (!onRestore) return
        const ok = window.confirm("Загрузить эту версию в редактор? Текущие несохранённые изменения будут заменены.")
        if (!ok) return
        restore.disabled = true
        status.className = "status"
        status.textContent = "Загружаем версию…"
        try {
          const old = await api.readAt(path, commit.sha)
          if (!old.data) throw new Error("В этой версии файл отсутствует.")
          await onRestore(old.data, commit)
          closeDialog()
        } catch (error) {
          status.className = "status bad"
          status.textContent = error.message
          restore.disabled = false
        }
      })
      actions.append(restore)
      row.append(info, actions)
      list.append(row)
    }
    body.replaceChildren(list)
  } catch (error) {
    status.className = "status bad"
    status.textContent = error.message
  }
}
