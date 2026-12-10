import { decryptLinks, encryptLinks } from "../recordings-crypto.js"
import { normalizeMaterials } from "../materials-data.js"

const MATERIALS_FILE = "data/materials.json"
const ENC_FILE = "data/recordings.enc.json"

function safeUrl(value) {
  try {
    const url = new URL(String(value || "").trim())
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : ""
  } catch {
    return ""
  }
}

export async function mountProtectedRecordings(host, api) {
  host.innerHTML = `
    <section class="editor-card">
      <p class="editor-note">Здесь редактируются ссылки на записи занятий. Они хранятся в зашифрованном виде и не попадают в публичный «data/materials.json». Пароль не сохраняется на GitHub.</p>
      <form class="protected-unlock" data-unlock>
        <label class="article-field">
          <span>Пароль</span>
          <input type="password" autocomplete="current-password" required data-password>
        </label>
        <label class="article-field">
          <span>Новый пароль (необязательно)</span>
          <input type="password" autocomplete="new-password" data-new-password>
        </label>
        <button type="submit">Разблокировать ссылки</button>
      </form>
      <p class="status" data-unlock-status role="status"></p>
      <div data-editor hidden>
        <div class="protected-links"></div>
        <div class="protected-actions">
          <button type="button" data-save>Сохранить ссылки</button>
          <button type="button" class="quiet" data-lock>Закрыть без сохранения</button>
        </div>
        <p class="status" data-save-status role="status"></p>
      </div>
    </section>
  `

  const unlockForm = host.querySelector("[data-unlock]")
  const passwordInput = host.querySelector("[data-password]")
  const newPasswordInput = host.querySelector("[data-new-password]")
  const unlockStatus = host.querySelector("[data-unlock-status]")
  const editor = host.querySelector("[data-editor]")
  const list = host.querySelector(".protected-links")
  const saveButton = host.querySelector("[data-save]")
  const saveStatus = host.querySelector("[data-save-status]")
  const lockButton = host.querySelector("[data-lock]")

  let password = ""
  let recordings = []
  let encSha = ""

  function setStatus(node, text, kind) {
    node.textContent = text
    node.className = `status ${kind || ""}`
  }

  function renderLinks(links) {
    list.replaceChildren()
    for (const recording of recordings) {
      const row = document.createElement("label")
      row.className = "protected-link-row"
      const title = document.createElement("span")
      title.textContent = recording.title || "Без названия"
      const input = document.createElement("input")
      input.type = "url"
      input.placeholder = "https://…"
      input.value = links[recording.id] || ""
      input.dataset.recordingId = recording.id
      row.append(title, input)
      list.append(row)
    }
  }

  async function loadData() {
    const [materials, encrypted] = await Promise.all([
      api.load(MATERIALS_FILE),
      api.load(ENC_FILE),
    ])
    recordings = normalizeMaterials(materials.data).recordings
    return { encrypted }
  }

  unlockForm.addEventListener("submit", async (event) => {
    event.preventDefault()
    const value = passwordInput.value
    if (!value) return
    setStatus(unlockStatus, "Проверяем пароль…")
    try {
      const { encrypted } = await loadData()
      encSha = encrypted.sha || ""
      let links = {}
      if (encrypted.data) links = await decryptLinks(encrypted.data, value)
      password = value
      renderLinks(links)
      editor.hidden = false
      unlockForm.hidden = true
      setStatus(unlockStatus, `Ссылок: ${Object.keys(links).length}.`, "good")
    } catch {
      setStatus(unlockStatus, "Не удалось расшифровать ссылки. Проверьте пароль.", "bad")
    }
  })

  saveButton.addEventListener("click", async () => {
    setStatus(saveStatus, "Шифруем и сохраняем…")
    try {
      const links = {}
      for (const input of list.querySelectorAll("input[data-recording-id]")) {
        const value = input.value.trim()
        if (!value) continue
        const url = safeUrl(value)
        if (!url) throw new Error(`Некорректная ссылка для записи «${input.dataset.recordingId}».`)
        links[input.dataset.recordingId] = url
      }
      const nextPassword = newPasswordInput.value.trim() || password
      const envelope = await encryptLinks(links, nextPassword)
      const result = await api.save(ENC_FILE, envelope, "Update protected recordings", encSha)
      encSha = result.sha
      password = nextPassword
      newPasswordInput.value = ""
      setStatus(saveStatus, `Сохранено. Ссылок: ${Object.keys(links).length}.`, "good")
    } catch (error) {
      setStatus(saveStatus, error.message, "bad")
    }
  })

  lockButton.addEventListener("click", () => {
    password = ""
    passwordInput.value = ""
    newPasswordInput.value = ""
    editor.hidden = true
    unlockForm.hidden = false
    setStatus(unlockStatus, "", "")
  })
}
