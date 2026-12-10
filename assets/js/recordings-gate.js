import { decryptLinks, decryptLinksWithKey, exportSessionKey } from "./recordings-crypto.js"

const STORAGE_KEY = "iteration-recordings-access-v2"
const ACCESS_MS = 14 * 24 * 60 * 60 * 1000
const ENC_URL = new URL("../../data/recordings.enc.json", import.meta.url)

const body = document.body
const dialog = document.createElement("dialog")
dialog.className = "recordings-gate-dialog"
dialog.setAttribute("aria-label", "Доступ к записям занятий")
dialog.innerHTML = `
  <div class="recordings-gate-card">
    <span class="recordings-gate-icon" aria-hidden="true">◈</span>
    <h2>Записи занятий</h2>
    <p>Введите общий пароль курса, чтобы открыть видеозаписи. Доступ сохранится на этом устройстве на 14 дней.</p>
    <form data-gate-form>
      <label>
        Пароль
        <input type="password" inputmode="numeric" autocomplete="current-password" maxlength="32" required data-gate-password>
      </label>
      <div class="recordings-gate-actions">
        <button type="submit" data-gate-submit>Открыть записи</button>
        <a class="quiet recordings-gate-home" href="../materials.html">Назад к материалам</a>
      </div>
      <p class="recordings-gate-error" data-gate-error role="alert"></p>
      <p class="recordings-gate-hint">Пароль проверяется только в браузере и не отправляется на сервер.</p>
    </form>
  </div>
`
document.body.append(dialog)

const form = dialog.querySelector("[data-gate-form]")
const password = dialog.querySelector("[data-gate-password]")
const submit = dialog.querySelector("[data-gate-submit]")
const errorNode = dialog.querySelector("[data-gate-error]")

let linksObserver = null
let currentLinks = null

function readAccess() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (Number(data.expiresAt) > Date.now() && typeof data.key === "string") return data
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // приватный режим или отключённое хранилище
  }
  return null
}

function rememberAccess(key) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      expiresAt: Date.now() + ACCESS_MS,
      key,
      createdAt: new Date().toISOString(),
    }))
  } catch {
    // без localStorage доступ останется только до перезагрузки
  }
}

function clearAccess() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // ignore
  }
}

async function loadEnvelope() {
  const response = await fetch(ENC_URL, { cache: "no-store" })
  if (!response.ok) throw new Error("Не удалось загрузить защищённые ссылки.")
  return response.json()
}

function safeRecordingUrl(value) {
  try {
    const url = new URL(String(value || ""))
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : ""
  } catch {
    return ""
  }
}

function injectLinks(links) {
  if (!links) return
  for (const card of document.querySelectorAll(".material-card[id^='material-']")) {
    const id = card.id.slice("material-".length)
    const href = safeRecordingUrl(links[id])
    if (!href || card.querySelector(".recording-unlocked-link")) continue
    const link = document.createElement("a")
    link.className = "card-link recording-unlocked-link"
    link.href = href
    link.target = "_blank"
    link.rel = "noopener noreferrer"
    link.textContent = "Смотреть запись"
    card.append(link)
  }
}

function watchLinks(links) {
  currentLinks = links
  injectLinks(links)
  if (linksObserver) return
  const host = document.querySelector("[data-materials-section]")
  if (!host) return
  linksObserver = new MutationObserver(() => injectLinks(currentLinks))
  linksObserver.observe(host, { childList: true, subtree: true })
}

function unlock(links) {
  body.classList.remove("recordings-locked")
  if (dialog.open) dialog.close()
  watchLinks(links)
  if (location.hash) {
    const id = decodeURIComponent(location.hash.slice(1))
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "center", behavior: "smooth" }), 350)
  }
}

function openGate(message = "") {
  body.classList.add("recordings-locked")
  errorNode.textContent = message
  if (!dialog.open) dialog.showModal()
  password.focus()
}

dialog.addEventListener("cancel", (event) => {
  event.preventDefault()
  password.focus()
})

form.addEventListener("submit", async (event) => {
  event.preventDefault()
  const value = password.value.trim()
  if (!value) return
  errorNode.textContent = ""
  submit.disabled = true
  submit.textContent = "Проверяем…"
  try {
    const envelope = await loadEnvelope()
    const links = await decryptLinks(envelope, value)
    const key = await exportSessionKey(envelope, value)
    rememberAccess(key)
    unlock(links)
  } catch (error) {
    errorNode.textContent = "Неверный пароль. Попробуйте ещё раз."
    password.select()
  } finally {
    submit.disabled = false
    submit.textContent = "Открыть записи"
    if (body.classList.contains("recordings-locked")) password.focus()
  }
})

async function boot() {
  const access = readAccess()
  if (access) {
    try {
      const envelope = await loadEnvelope()
      const links = await decryptLinksWithKey(envelope, access.key)
      unlock(links)
      return
    } catch {
      clearAccess()
    }
  }
  openGate()
}

boot()
