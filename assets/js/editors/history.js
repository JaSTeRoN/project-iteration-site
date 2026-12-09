function formatDate(value) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

export async function mountHistory(host, api) {
  host.innerHTML = `
    <section class="editor-card">
      <p class="editor-note">Последние коммиты в репозитории. Здесь видно, когда и какие изменения были отправлены на GitHub. Восстановить конкретную статью или материал можно из истории внутри соответствующего редактора.</p>
      <div class="history-admin-toolbar">
        <h2>Журнал изменений</h2>
        <button type="button" data-refresh>Обновить</button>
      </div>
      <div data-history-list></div>
      <p class="status" data-history-status role="status"></p>
    </section>
  `

  const list = host.querySelector("[data-history-list]")
  const status = host.querySelector("[data-history-status]")
  const refresh = host.querySelector("[data-refresh]")

  async function load() {
    status.className = "status"
    status.textContent = "Загружаем историю…"
    list.replaceChildren()
    refresh.disabled = true
    try {
      const commits = await api.commits("", 30)
      refresh.disabled = false
      status.textContent = ""
      if (commits.length === 0) {
        status.textContent = "Коммитов пока нет."
        return
      }
      const items = document.createElement("div")
      items.className = "history-admin-list"
      for (const commit of commits) {
        const row = document.createElement("article")
        row.className = "history-admin-item"
        const info = document.createElement("div")
        const message = document.createElement("strong")
        message.textContent = commit.message || "Без описания"
        const meta = document.createElement("p")
        meta.textContent = [formatDate(commit.date), commit.author, commit.sha.slice(0, 8)].filter(Boolean).join(" · ")
        info.append(message, meta)
        const link = document.createElement("a")
        link.href = commit.url
        link.target = "_blank"
        link.rel = "noopener noreferrer"
        link.textContent = "Открыть в GitHub"
        row.append(info, link)
        items.append(row)
      }
      list.append(items)
    } catch (error) {
      refresh.disabled = false
      status.className = "status bad"
      status.textContent = error.message
    }
  }

  refresh.addEventListener("click", load)
  await load()
}
