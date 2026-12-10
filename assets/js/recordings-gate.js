const STORAGE_KEY = "iteration-recordings-access-v1"
const ACCESS_MS = 14 * 24 * 60 * 60 * 1000
const LOCK_URL = new URL("../../data/recordings-lock.json", import.meta.url)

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

function bytesFromBase64(value) {
  const binary = atob(value)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

function sameBytes(left, right) {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index]
  return difference === 0
}

function readAccess() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return false
    const data = JSON.parse(raw)
    if (Number(data.expiresAt) > Date.now()) return true
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // приватный режим или отключённое хранилище
  }
  return false
}

function rememberAccess() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      expiresAt: Date.now() + ACCESS_MS,
      createdAt: new Date().toISOString(),
    }))
  } catch {
    // без localStorage доступ останется только до перезагрузки
  }
}

async function verifyPassword(value) {
  const response = await fetch(LOCK_URL, { cache: "no-store" })
  if (!response.ok) throw new Error("Не удалось проверить пароль.")
  const lock = await response.json()
  const salt = bytesFromBase64(lock.salt)
  const expected = bytesFromBase64(lock.hash)
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(value),
    "PBKDF2",
    false,
    ["deriveBits"],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: Number(lock.iterations) || 310000, hash: "SHA-256" },
    key,
    256,
  )
  return sameBytes(new Uint8Array(bits), expected)
}

function unlock() {
  body.classList.remove("recordings-locked")
  if (dialog.open) dialog.close()
  if (location.hash) {
    const id = decodeURIComponent(location.hash.slice(1))
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "center", behavior: "smooth" }), 250)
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
    const valid = await verifyPassword(value)
    if (!valid) {
      errorNode.textContent = "Неверный пароль. Попробуйте ещё раз."
      password.select()
      return
    }
    rememberAccess()
    unlock()
  } catch (error) {
    errorNode.textContent = error.message || "Не удалось проверить пароль."
  } finally {
    submit.disabled = false
    submit.textContent = "Открыть записи"
    if (body.classList.contains("recordings-locked")) password.focus()
  }
})

if (readAccess()) unlock()
else openGate()
