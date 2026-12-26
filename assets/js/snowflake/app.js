import {
  CENTERS,
  PALETTES,
  STYLES,
  TIPS,
  compositeSvg,
  normalizeDesign,
  randomDesign,
  snowflakeSvg,
} from "./art.js"
import {
  CREATE_MS,
  GUESS_MS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PREVIEW_MS,
  REVEAL_MS,
  activePlayers,
  addPlayer,
  advanceReveal,
  applyGuess,
  createInitialState,
  finishCreate,
  getPlayer,
  isValidState,
  normalizeName,
  restartGame,
  setDesign,
  setReady,
  startCreate,
  startGuessing,
  tickHost,
  timeoutGuess,
  topDetectives,
} from "./core.js"

const MQTT_URL = "wss://broker.emqx.io:8084/mqtt"
const TOPIC_PREFIX = "i8/snezhinka/v1/"
const HEARTBEAT_MS = 4_000
const HOST_STALE_MS = 16_000
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const PLAYER_ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789"
const SESSION_PREFIX = "snezhinka:"

const app = {
  seq: 0,
  role: null,
  room: "",
  presetRoom: "",
  playerId: "",
  name: "",
  client: null,
  connected: false,
  connecting: false,
  state: null,
  viewKey: "",
  design: null,
  hostTimer: 0,
  joinTimer: 0,
  countdownTimer: 0,
  watchTimer: 0,
  heartbeatAt: 0,
  hostStale: false,
  hostFormVisible: false,
  pendingHostName: "",
  joining: false,
  formError: "",
  joinDraftName: "",
  hostDraftName: "",
  pendingGuess: 0,
  toastTimer: 0,
}

const dom = { root: null, toast: null }

/* ───────────────────────────── Утилиты ───────────────────────────── */

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function randomChars(length, alphabet) {
  let result = ""
  try {
    const bytes = new Uint8Array(length)
    crypto.getRandomValues(bytes)
    for (let index = 0; index < length; index += 1) result += alphabet[bytes[index] % alphabet.length]
    return result
  } catch {
    for (let index = 0; index < length; index += 1) {
      result += alphabet[Math.floor(Math.random() * alphabet.length)]
    }
    return result
  }
}

function randomId(length = 10) {
  return randomChars(length, PLAYER_ID_CHARS)
}

function makeRoomCode() {
  return randomChars(6, ROOM_ALPHABET)
}

function normalizeRoomCode(value) {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 12)
}

function readSession(key, fallback = "") {
  try {
    return window.sessionStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

function writeSession(key, value) {
  try {
    window.sessionStorage.setItem(key, value)
  } catch {
    // ignore
  }
}

function playerIdKey(room) {
  return `${SESSION_PREFIX}${room}:player`
}

function readPlayerId(room) {
  return readSession(playerIdKey(room), "")
}

function writePlayerId(room, id) {
  writeSession(playerIdKey(room), id)
}

function readJoinName() {
  return readSession(`${SESSION_PREFIX}name`, "")
}

function readHostName() {
  return readSession(`${SESSION_PREFIX}host-name`, "")
}

function setUrl(room, isHost) {
  if (!room) return
  const url = `${location.pathname}?room=${encodeURIComponent(room)}${isHost ? "&host=1" : ""}`
  try {
    history.replaceState(null, "", url)
  } catch {
    // ignore
  }
}

function inviteUrl(room = app.room) {
  return `${location.origin}${location.pathname}?room=${encodeURIComponent(room)}`
}

function stateTopic() {
  return `${TOPIC_PREFIX}${app.room}/state`
}

function actionsTopic() {
  return `${TOPIC_PREFIX}${app.room}/actions`
}

function toast(message, ms = 3400) {
  if (!dom.toast) return
  dom.toast.textContent = message
  dom.toast.hidden = false
  window.clearTimeout(app.toastTimer)
  app.toastTimer = window.setTimeout(() => {
    if (dom.toast) dom.toast.hidden = true
  }, ms)
}

function setReadyFlag(flag = true) {
  if (dom.root) dom.root.dataset.ready = String(flag)
}

function plural(count, one, few, many) {
  const n10 = Math.abs(count) % 10
  const n100 = Math.abs(count) % 100
  if (n10 === 1 && n100 !== 11) return one
  if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few
  return many
}

function initials(name) {
  return String(name || "?").trim().slice(0, 1).toUpperCase()
}

function formatTime(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`
}

function phaseDuration(phase) {
  if (phase === "create") return CREATE_MS
  if (phase === "preview") return PREVIEW_MS
  if (phase === "guess") return GUESS_MS
  if (phase === "reveal") return REVEAL_MS
  return 0
}

function getSelf(state = app.state) {
  return getPlayer(state, app.playerId)
}

/* ───────────────────────────── Соединение ───────────────────────────── */

function connectClient(seq) {
  return new Promise((resolve) => {
    if (!window.mqtt) {
      resolve(null)
      return
    }
    if (app.client) {
      try {
        app.client.end(true)
      } catch {
        // ignore
      }
    }
    let client
    try {
      client = window.mqtt.connect(MQTT_URL, {
        clientId: `i8sn_${randomId(12)}`,
        clean: true,
        reconnectPeriod: 2_500,
        connectTimeout: 5_000,
        keepalive: 30,
      })
    } catch {
      resolve(null)
      return
    }
    app.client = client
    let initialSettled = false
    const initialTimer = window.setTimeout(() => {
      if (initialSettled) return
      initialSettled = true
      try {
        client.end(true)
      } catch {
        // ignore
      }
      if (app.client === client) {
        app.client = null
        app.connected = false
      }
      resolve(null)
    }, 7_500)

    const subscribe = () => {
      client.subscribe(stateTopic(), { qos: 1 }, () => {
        if (app.role === "host") client.subscribe(actionsTopic(), { qos: 1 })
        if (!initialSettled) {
          initialSettled = true
          window.clearTimeout(initialTimer)
          resolve(client)
        }
      })
    }

    client.on("connect", () => {
      if (app.client !== client || seq !== app.seq) return
      app.connected = true
      subscribe()
      updateConnectionUi()
      if (initialSettled) {
        if (app.role === "host" && app.state) {
          app.heartbeatAt = Date.now()
          app.state = { ...app.state, updatedAt: Date.now() }
          publishState()
        }
        if (app.role === "player" && app.joining) publishJoin()
        if (app.role === "player") render()
      }
    })
    client.on("reconnect", () => {
      if (app.client !== client || seq !== app.seq) return
      app.connected = false
      updateConnectionUi()
    })
    client.on("close", () => {
      if (app.client !== client || seq !== app.seq) return
      app.connected = false
      updateConnectionUi()
    })
    client.on("error", () => {
      // MQTT.js сам повторит подключение; состояние показывается через индикатор связи.
    })
    client.on("message", (topic, payload) => {
      if (app.client !== client || seq !== app.seq) return
      if (topic === stateTopic()) handleStateMessage(payload)
      else if (topic === actionsTopic() && app.role === "host") handleActionMessage(payload)
    })
  })
}

function teardownClient() {
  window.clearInterval(app.hostTimer)
  window.clearInterval(app.joinTimer)
  app.hostTimer = 0
  app.joinTimer = 0
  const client = app.client
  app.client = null
  if (client) {
    try {
      client.end(true)
    } catch {
      // ignore
    }
  }
  app.connected = false
  app.connecting = false
}

function publishState() {
  if (!app.client || !app.connected || !app.state || app.role !== "host") return
  try {
    app.client.publish(stateTopic(), JSON.stringify(app.state), { qos: 1, retain: true })
  } catch {
    // Переподключение восстановит состояние.
  }
}

function publishAction(payload) {
  if (!app.client || !app.connected || app.role !== "player") return false
  try {
    app.client.publish(
      actionsTopic(),
      JSON.stringify({ ...payload, playerId: app.playerId, sentAt: Date.now() }),
      { qos: 1 },
    )
    return true
  } catch {
    return false
  }
}

function publishJoin() {
  if (app.role !== "player" || !app.joining) return
  publishAction({ type: "join", name: app.name })
}

function startJoinTimer() {
  window.clearInterval(app.joinTimer)
  app.joinTimer = window.setInterval(() => {
    if (app.role !== "player" || !app.joining) return
    publishJoin()
  }, 1_500)
}

function stopJoinTimer() {
  window.clearInterval(app.joinTimer)
  app.joinTimer = 0
}

/* ───────────────────────────── Хост: состояние ───────────────────────────── */

function startHostTimer() {
  window.clearInterval(app.hostTimer)
  app.heartbeatAt = Date.now()
  app.hostTimer = window.setInterval(() => {
    if (app.role !== "host" || !app.state || !app.connected) return
    const now = Date.now()
    const next = tickHost(app.state, { now, random: Math.random })
    if (next !== app.state) {
      setHostState(next)
      app.heartbeatAt = now
      return
    }
    if (now - app.heartbeatAt >= HEARTBEAT_MS) {
      app.heartbeatAt = now
      app.state = { ...app.state, updatedAt: now }
      publishState()
    }
  }, 250)
}

function setHostState(next) {
  if (app.role !== "host" || !next || next === app.state) return
  app.state = next
  publishState()
  renderState()
}

function adoptHostState(state) {
  app.role = "host"
  app.room = state.room
  app.playerId = state.hostId
  app.name = getPlayer(state, state.hostId)?.name || app.name || "Ведущий"
  writePlayerId(app.room, app.playerId)
  app.state = { ...state, updatedAt: Date.now() }
  app.hostFormVisible = false
  app.pendingHostName = ""
  app.connecting = false
  app.hostStale = false
  setUrl(app.room, true)
  publishState()
  startHostTimer()
  renderState()
}

function createHostState(name) {
  const clean = normalizeName(name)
  if (!clean) {
    app.formError = "Введите имя ведущего."
    render()
    return
  }
  const hostId = app.playerId || `h${randomId(9)}`
  app.playerId = hostId
  writePlayerId(app.room, hostId)
  writeSession(`${SESSION_PREFIX}host-name`, clean)
  const state = createInitialState({ room: app.room, hostId, hostName: clean, now: Date.now() })
  app.state = state
  app.name = getPlayer(state, hostId)?.name || clean
  app.hostFormVisible = false
  app.pendingHostName = ""
  app.connecting = false
  app.formError = ""
  publishState()
  startHostTimer()
  renderState()
}

function handleActionMessage(payload) {
  if (app.role !== "host" || !app.state) return
  let action
  try {
    action = JSON.parse(payload.toString())
  } catch {
    return
  }
  if (!action || typeof action.type !== "string" || typeof action.playerId !== "string") return
  const now = Date.now()
  const state = app.state
  let next = state
  if (action.type === "join") {
    next = addPlayer(state, { playerId: action.playerId, name: action.name, now })
  } else if (action.type === "design" && action.playerId !== state.hostId) {
    next = setDesign(state, { playerId: action.playerId, design: action.design, now })
  } else if (action.type === "ready" && action.playerId !== state.hostId) {
    next = setReady(state, { playerId: action.playerId, ready: action.ready, now })
  } else if (action.type === "guess" && action.playerId !== state.hostId) {
    next = applyGuess(state, { playerId: action.playerId, targetId: action.targetId, now })
  }
  if (next !== state) {
    app.heartbeatAt = now
    setHostState(next)
  }
}

async function startHostConnection(room, name = "") {
  const seq = ++app.seq
  teardownClient()
  app.role = "host"
  app.room = room
  app.presetRoom = room
  app.pendingHostName = normalizeName(name)
  app.state = null
  app.viewKey = ""
  app.design = null
  app.hostFormVisible = false
  app.joining = false
  app.hostStale = false
  app.formError = ""
  app.playerId = readPlayerId(room) || ""
  app.connecting = true
  app.connected = false
  setUrl(room, true)
  render()
  const client = await connectClient(seq)
  if (seq !== app.seq) return
  app.connecting = false
  if (!client) {
    app.role = null
    app.room = ""
    app.presetRoom = ""
    try {
      history.replaceState(null, "", location.pathname)
    } catch {
      // ignore
    }
    app.formError = "Не удалось подключиться к комнате. Проверьте интернет и попробуйте ещё раз."
    renderHome()
    return
  }
  app.connected = true
  window.setTimeout(() => {
    if (seq !== app.seq || app.role !== "host") return
    if (app.state) return
    if (app.pendingHostName) {
      createHostState(app.pendingHostName)
    } else {
      app.hostFormVisible = true
      render()
    }
  }, 500)
}

async function startPlayerConnection(room, name = "", autoJoin = false) {
  const seq = ++app.seq
  teardownClient()
  app.role = "player"
  app.room = room
  app.presetRoom = room
  app.state = null
  app.viewKey = ""
  app.hostStale = false
  app.hostFormVisible = false
  app.joining = false
  app.connecting = true
  app.connected = false
  app.pendingGuess = 0
  app.name = normalizeName(name) || app.joinDraftName || ""
  if (app.name) {
    app.joinDraftName = app.name
    writeSession(`${SESSION_PREFIX}name`, app.name)
  }
  app.playerId = readPlayerId(room) || `p${randomId(10)}`
  writePlayerId(room, app.playerId)
  setUrl(room, false)
  render()
  const client = await connectClient(seq)
  if (seq !== app.seq) return
  app.connecting = false
  if (!client) {
    app.connected = false
    app.formError = "Не удалось подключиться к комнате. Проверьте интернет и попробуйте ещё раз."
    render()
    return
  }
  app.connected = true
  if (autoJoin && app.name) {
    if (getSelf()) render()
    else beginJoin(app.name)
  } else {
    render()
  }
}

function beginJoin(name) {
  const clean = normalizeName(name)
  if (!clean) {
    app.formError = "Введите имя."
    app.joining = false
    render()
    return
  }
  app.name = clean
  app.joinDraftName = clean
  writeSession(`${SESSION_PREFIX}name`, clean)
  app.formError = ""
  app.joining = true
  app.viewKey = ""
  render()
  publishJoin()
  startJoinTimer()
}

function handleStateMessage(payload) {
  if (!app.room || app.role === null) return
  let state
  try {
    state = JSON.parse(payload.toString())
  } catch {
    return
  }
  if (!isValidState(state) || state.room !== app.room) return
  if (app.role === "host") {
    if (!app.state) adoptHostState(state)
    return
  }
  if (app.role !== "player") return
  const self = getPlayer(state, app.playerId)
  app.state = state
  if (self) {
    app.name = self.name
    app.joinDraftName = self.name
    app.joining = false
    stopJoinTimer()
  }
  updateHostStale()
  if (self || app.joining) renderState()
  else if (!updateJoinScreen(state)) renderJoinForm()
}

function updateHostStale() {
  const stale = Boolean(app.role === "player" && app.state && Date.now() - (app.state.updatedAt || 0) > HOST_STALE_MS)
  if (stale === app.hostStale) return
  app.hostStale = stale
  const banner = dom.root?.querySelector("[data-sn-stale]")
  if (banner) banner.hidden = !stale
  updateConnectionUi()
}

/* ───────────────────────────── Состояние UI ───────────────────────────── */

function updateConnectionUi() {
  const net = dom.root?.querySelector("[data-sn-net]")
  if (!net) return
  net.textContent = app.connected ? "на связи" : "переподключение…"
  net.classList.toggle("is-offline", !app.connected)
}

function updateCountdowns() {
  const state = app.state
  if (!state) return
  const endsAt = Number(state.phaseEndsAt)
  const duration = phaseDuration(state.phase)
  const remaining = Number.isFinite(endsAt) ? Math.max(0, endsAt - Date.now()) : 0
  dom.root?.querySelectorAll("[data-sn-timer]").forEach((node) => {
    node.textContent = formatTime(remaining)
  })
  if (duration > 0) {
    const percent = Math.max(0, Math.min(100, (remaining / duration) * 100))
    dom.root?.querySelectorAll("[data-sn-progress]").forEach((node) => {
      node.style.width = `${percent}%`
    })
  }
}

function updateCreateMeta() {
  const state = app.state
  if (!state || state.phase !== "create") return
  const self = getSelf(state)
  if (!self) return
  const chips = dom.root?.querySelector("[data-sn-ready-chips]")
  if (chips) {
    chips.innerHTML = state.players
      .map(
        (player) =>
          `<li class="sn-ready-chip${player.ready ? " is-ready" : ""}">${esc(player.name)}${player.id === app.playerId ? " — ты" : ""}</li>`,
      )
      .join("")
  }
  const readyCount = state.players.filter((player) => player.ready).length
  dom.root?.querySelectorAll("[data-sn-ready-count]").forEach((node) => {
    node.textContent = `Готовы: ${readyCount} из ${state.players.length}`
  })
  const pill = dom.root?.querySelector("[data-sn-ready-pill]")
  if (pill) {
    pill.textContent = self.ready ? "Готово ✓" : "Можно менять"
    pill.classList.toggle("is-ready", Boolean(self.ready))
  }
  const readyButton = dom.root?.querySelector('[data-sn-action="ready"]')
  if (readyButton) {
    readyButton.classList.toggle("is-ready", Boolean(self.ready))
    readyButton.textContent = self.ready ? "Готово ✓" : "Я готов(а)"
    readyButton.setAttribute("aria-pressed", String(Boolean(self.ready)))
  }
}

function afterStateChange() {
  updateConnectionUi()
  updateCountdowns()
  updateHostStale()
  if (app.state?.phase === "create" && app.viewKey.startsWith("create|")) updateCreateMeta()
}

function viewKeyFor(state, self) {
  if (!state || !self) return ""
  if (state.phase === "create") return ["create", app.role, app.playerId, state.hostId].join("|")
  const players = state.players.map((player) => `${player.id}:${player.name}:${player.found ? 1 : 0}:${player.score}:${player.ready ? 1 : 0}`).join(",")
  const round = state.round
    ? `${state.round.n}:${state.round.detectiveId}:${state.round.targetId}:${state.round.targetQuadrant}:${state.round.parts.join(",")}`
    : ""
  const result = state.lastResult
    ? `${state.lastResult.n}:${state.lastResult.correct ? 1 : 0}:${state.lastResult.timedOut ? 1 : 0}:${state.lastResult.guessedId || ""}:${state.lastResult.targetId}:${state.lastResult.detectiveId}`
    : ""
  return [app.role, state.phase, state.hostId, state.winnerId || "", players, round, result].join("~")
}

/* ───────────────────────────── Рендер: вход ───────────────────────────── */

function renderHome() {
  app.viewKey = "home"
  const preset = app.presetRoom
  const joinOnly = Boolean(preset)
  const hostName = app.hostDraftName || ""
  const joinName = app.joinDraftName || ""
  dom.root.innerHTML = `
    <section class="sn-landing">
      <div class="sn-landing-head">
        <p class="sn-eyebrow">Онлайн-игра для класса</p>
        <h2>Снежная мастерская открыта</h2>
        <p>Один участник создаёт комнату и становится ведущим. Остальные входят по ссылке или коду, придумывают имя — и попадают в общую мастерскую.</p>
      </div>
      <div class="sn-landing-grid${joinOnly ? " is-single" : ""}">
        ${
          joinOnly
            ? ""
            : `<form class="sn-card sn-landing-card" data-form="create-host" novalidate>
                <div class="sn-landing-card-head"><span class="sn-landing-icon">✦</span><span>Ведущий</span></div>
                <h2>Создать комнату</h2>
                <p class="sn-intro">Вы тоже участник: соберёте свою снежинку и будете угадывать вместе со всеми. Вам понадобится код комнаты, чтобы позвать класс.</p>
                <label class="sn-field"><span class="sn-label">Ваше имя</span><input class="sn-input" name="name" maxlength="24" autocomplete="nickname" placeholder="Например, Мария" value="${esc(hostName)}" required></label>
                <button class="sn-btn sn-btn-primary sn-btn-wide" type="submit">Создать комнату →</button>
              </form>`
        }
        <form class="sn-card sn-landing-card" data-form="join" novalidate>
          <div class="sn-landing-card-head"><span class="sn-landing-icon">❄</span><span>Участник</span></div>
          <h2>Войти в комнату</h2>
          <p class="sn-intro">${joinOnly ? "Вы открыли приглашение. Введите имя — ведущий уже создаёт комнату." : "Есть код от ведущего? Введите его и имя — окажетесь в лобби."}</p>
          <label class="sn-field"><span class="sn-label">Код комнаты</span><input class="sn-input" name="code" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Например, SNEZH6" value="${esc(preset)}" ${joinOnly ? "readonly" : ""} required></label>
          <label class="sn-field"><span class="sn-label">Ваше имя</span><input class="sn-input" name="name" maxlength="24" autocomplete="nickname" placeholder="Например, Иван" value="${esc(joinName)}" required></label>
          <button class="sn-btn sn-btn-primary sn-btn-wide" type="submit">Войти в игру →</button>
        </form>
      </div>
      ${app.formError ? `<p class="sn-form-error" role="alert">${esc(app.formError)}</p>` : ""}
      ${joinOnly ? `<div class="sn-home-switch"><button class="sn-text-btn" type="button" data-sn-action="show-home">У меня нет приглашения — создать свою комнату</button></div>` : ""}
      <p class="sn-note">Для игры нужно 4–12 участников. Подготовка длится 1 минуту 30 секунд, показ снежинок — 15 секунд. Будьте внимательны: после показа чужие снежинки придётся узнавать по фрагментам.</p>
    </section>`
  setReadyFlag(true)
}

function renderConnecting(text) {
  app.viewKey = "connecting"
  dom.root.innerHTML = `<div class="sn-connecting"><span class="sn-spinner" aria-hidden="true"></span><span>${esc(text)}</span></div>`
  setReadyFlag(true)
}

function renderHostNameForm() {
  app.viewKey = "host-form"
  dom.root.innerHTML = `
    <section class="sn-card sn-landing-card sn-host-form">
      <div class="sn-landing-card-head"><span class="sn-landing-icon">✦</span><span>Ведущий комнаты ${esc(app.room)}</span></div>
      <h2>Как вас зовут?</h2>
      <p class="sn-intro">Комната уже готова. Введите имя — оно появится в списке участников и на вашей снежинке.</p>
      <form data-form="host-resume" novalidate>
        <label class="sn-field"><span class="sn-label">Ваше имя</span><input class="sn-input" name="name" maxlength="24" autocomplete="nickname" placeholder="Например, Мария" value="${esc(app.hostDraftName || "")}" required></label>
        <button class="sn-btn sn-btn-primary sn-btn-wide" type="submit">Продолжить как ведущий →</button>
      </form>
      ${app.formError ? `<p class="sn-form-error" role="alert">${esc(app.formError)}</p>` : ""}
      <div class="sn-home-switch"><button class="sn-text-btn" type="button" data-sn-action="show-home">Выбрать другую роль</button></div>
    </section>`
  setReadyFlag(true)
}

function joinNoteText(state) {
  if (!state) {
    return app.connected ? "Ведущий ещё не появился в комнате — как только он откроет её, вы сможете войти." : ""
  }
  const host = getPlayer(state, state.hostId)
  if (state.phase === "lobby") {
    return host ? `Ведущий — ${esc(host.name)}. Введите имя — и попадёте в лобби.` : ""
  }
  if (state.phase === "create") {
    return "Мастерская уже идёт — успейте войти и собрать свою снежинку до конца таймера."
  }
  return "Игра уже идёт. Вы присоединитесь, когда ведущий начнёт новый сбор."
}

/** Обновляет только подпись под формой входа, не пересоздавая поле имени. */
function updateJoinScreen(state = app.state) {
  const note = dom.root?.querySelector("[data-sn-join-note]")
  if (!note) return false
  const text = joinNoteText(state)
  note.innerHTML = text
  note.hidden = !text
  return true
}

function renderJoinForm() {
  app.viewKey = "join"
  const code = app.presetRoom || app.room
  const name = app.joinDraftName || app.name || ""
  const note = joinNoteText(app.state)
  dom.root.innerHTML = `
    <section class="sn-card sn-landing-card sn-join-form">
      <div class="sn-landing-card-head"><span class="sn-landing-icon">❄</span><span>Вход в комнату</span></div>
      <h2>Как вас зовут?</h2>
      <p class="sn-intro">Вы входите в комнату <b>${esc(code)}</b>. Имя увидят все участники, оно будет подписано под вашей снежинкой.</p>
      <form data-form="join" novalidate>
        <input type="hidden" name="code" value="${esc(code)}">
        <label class="sn-field"><span class="sn-label">Ваше имя</span><input class="sn-input" name="name" maxlength="24" autocomplete="nickname" placeholder="Например, Иван" value="${esc(name)}" required autofocus></label>
        <button class="sn-btn sn-btn-primary sn-btn-wide" type="submit">Войти в игру →</button>
      </form>
      ${app.formError ? `<p class="sn-form-error" role="alert">${esc(app.formError)}</p>` : ""}
      <p class="sn-guest-note" data-sn-join-note${note ? "" : " hidden"}>${note}</p>
      <div class="sn-home-switch"><button class="sn-text-btn" type="button" data-sn-action="show-home">Выбрать другую роль</button></div>
    </section>`
  setReadyFlag(true)
}

function renderWaitingJoin() {
  app.viewKey = "joining"
  dom.root.innerHTML = `
    <section class="sn-card sn-wait">
      <span class="sn-spinner" aria-hidden="true"></span>
      <h2>Входим в комнату…</h2>
      <p>Комната <b>${esc(app.room)}</b>. Если ведущий ещё не открыл её, мы подождём и попробуем снова.</p>
      <div class="sn-actions">
        <button class="sn-btn sn-btn-small" type="button" data-sn-action="cancel-join">Отмена</button>
      </div>
    </section>`
  setReadyFlag(true)
}

function render() {
  if (!dom.root) return
  if (app.role === "host") {
    if (!app.state) {
      if (app.connecting) renderConnecting("Создаём комнату…")
      else if (app.hostFormVisible) renderHostNameForm()
      else renderHome()
      return
    }
    renderState()
    return
  }
  if (app.role === "player") {
    if (!app.state) {
      if (app.connecting) renderConnecting("Подключаемся к комнате…")
      else if (app.joining) renderWaitingJoin()
      else renderJoinForm()
      return
    }
    const self = getSelf(app.state)
    if (!self) {
      if (app.joining) renderWaitingJoin()
      else if (!updateJoinScreen(app.state)) renderJoinForm()
      return
    }
    renderState()
    return
  }
  renderHome()
}

function renderState() {
  if (!dom.root) return
  const state = app.state
  if (!state) {
    render()
    return
  }
  const self = getSelf(state)
  if (!self) {
    render()
    return
  }
  const key = viewKeyFor(state, self)
  if (key === app.viewKey) {
    afterStateChange()
    return
  }
  const enteringCreate = state.phase === "create"
  app.viewKey = key
  if (enteringCreate) {
    app.design = normalizeDesign(self.design)
  }
  if (state.phase !== "guess") app.pendingGuess = 0
  dom.root.innerHTML = gameTemplate(state, self)
  afterStateChange()
}

/* ───────────────────────────── Рендер: игра ───────────────────────────── */

function roomBarTemplate() {
  return `<div class="sn-roombar">
    <div class="sn-room-meta">
      <span class="sn-room-dot" aria-hidden="true"></span>
      <span>Комната</span>
      <code class="sn-room-code">${esc(app.room)}</code>
      <span>${app.role === "host" ? "вы ведущий" : "вы участник"}</span>
      <span class="sn-net" data-sn-net>${app.connected ? "на связи" : "переподключение…"}</span>
    </div>
    <div class="sn-room-actions">
      <button class="sn-btn sn-btn-small" type="button" data-sn-copy>Скопировать ссылку</button>
    </div>
  </div>`
}

function staleBannerTemplate() {
  return `<div class="sn-banner" data-sn-stale${app.hostStale ? "" : " hidden"}>Ведущий потерял связь с комнатой. Ждём, пока он вернётся, — ответы пока не принимаются.</div>`
}

function gameTemplate(state, self) {
  let content = ""
  if (state.phase === "lobby") content = lobbyTemplate(state, self)
  else if (state.phase === "create") content = createTemplate(state, self)
  else if (state.phase === "preview") content = previewTemplate(state, self)
  else if (state.phase === "guess") content = guessTemplate(state, self)
  else if (state.phase === "reveal") content = revealTemplate(state, self)
  else if (state.phase === "finished") content = finishedTemplate(state, self)
  else content = ""
  return `${roomBarTemplate()}${staleBannerTemplate()}${content}`
}

function playerRowTemplate(player, self, { host = false } = {}) {
  const tag = player.id === self.id ? "ты" : host && player.id === app.state.hostId ? "ведущий" : ""
  return `<li class="sn-player-row${player.id === self.id ? " is-self" : ""}">
    <span class="sn-avatar" aria-hidden="true">${esc(initials(player.name))}</span>
    <span class="sn-player-name">${esc(player.name)}</span>
    ${tag ? `<span class="sn-player-tag">${tag}</span>` : ""}
  </li>`
}

function lobbyTemplate(state, self) {
  const count = state.players.length
  const canStart = count >= MIN_PLAYERS
  const host = app.role === "host"
  return `<section class="sn-card sn-lobby">
    <div class="sn-lobby-head">
      <div>
        <p class="sn-eyebrow">Лобби · комната ${esc(app.room)}</p>
        <h2>Собираем команду снежных мастеров</h2>
        <p>Позовите участников по ссылке или коду. Когда в комнате будет хотя бы ${MIN_PLAYERS} человек, ведущий запустит мастерскую.</p>
      </div>
      <div class="sn-count" aria-label="Участников: ${count} из ${MAX_PLAYERS}"><strong>${count}</strong><span>из ${MAX_PLAYERS}</span></div>
    </div>
    <ul class="sn-player-list">${state.players.map((player) => playerRowTemplate(player, self, { host: true })).join("")}</ul>
    <div class="sn-invite">
      <span class="sn-invite-label">Ссылка для учеников</span>
      <code class="sn-invite-code">${esc(inviteUrl(app.room))}</code>
      <button class="sn-btn sn-btn-small" type="button" data-sn-copy>Скопировать</button>
    </div>
    <div class="sn-actions">
      ${
        host
          ? `<button class="sn-btn sn-btn-primary" type="button" data-sn-action="start-create"${canStart ? "" : " disabled"}>Начать мастерскую →</button>
             <p class="sn-hint">${canStart ? "У каждого будет 1:30 на снежинку. Потом — общий показ и раунды-угадайки." : `Нужно ещё ${MIN_PLAYERS - count} ${plural(MIN_PLAYERS - count, "участник", "участника", "участников")}.`}</p>`
          : `<p class="sn-hint">Ждём, когда ведущий начнёт мастерскую. Можно рассматривать участников и придумывать будущую снежинку.</p>`
      }
    </div>
    <ul class="sn-rules">
      <li class="sn-rule"><b>01 · Мастерская</b><span>1:30 на свою снежинку. Форма, ветви, центр, палитра — всё в ваших руках.</span></li>
      <li class="sn-rule"><b>02 · Парад</b><span>15 секунд все снежинки видны с именами. Это ваша шпаргалка для памяти.</span></li>
      <li class="sn-rule"><b>03 · Сыщики</b><span>Составная снежинка: одна четверть выделена. Угадайте её хозяина — и снежинка выбывает.</span></li>
    </ul>
  </section>`
}

function styleButtons(design) {
  return STYLES.map(
    (style) =>
      `<button class="sn-chip${design.style === style.id ? " is-active" : ""}" type="button" data-sn-set="style" data-value="${style.id}" aria-pressed="${design.style === style.id}">${esc(style.name)}</button>`,
  ).join("")
}

function armsButtons(design) {
  return [6, 8]
    .map(
      (arms) =>
        `<button class="sn-chip${design.arms === arms ? " is-active" : ""}" type="button" data-sn-set="arms" data-value="${arms}" aria-pressed="${design.arms === arms}">${arms} лучей</button>`,
    )
    .join("")
}

function branchButtons(design) {
  const labels = ["Нет", "Мало", "Средне", "Пышно"]
  return labels
    .map(
      (label, branches) =>
        `<button class="sn-chip${design.branches === branches ? " is-active" : ""}" type="button" data-sn-set="branches" data-value="${branches}" aria-pressed="${design.branches === branches}">${label}</button>`,
    )
    .join("")
}

function paletteButtons(design) {
  return PALETTES.map((palette) => {
    const active = design.palette === palette.id
    return `<button class="sn-swatch${active ? " is-active" : ""}" type="button" data-sn-set="palette" data-value="${palette.id}" aria-pressed="${active}" title="Палитра «${esc(palette.name)}»"><span class="sn-swatch-dot" style="background: linear-gradient(135deg, ${palette.primary}, ${palette.secondary})"></span>${esc(palette.name)}</button>`
  }).join("")
}

function selectOptions(items, value) {
  return items
    .map((item) => `<option value="${item.id}"${item.id === value ? " selected" : ""}>${esc(item.name)}</option>`)
    .join("")
}

function controlsTemplate(design) {
  return `<div class="sn-controls">
    <fieldset class="sn-control-group">
      <legend>Форма · стиль</legend>
      <div class="sn-chip-grid">${styleButtons(design)}</div>
    </fieldset>
    <div class="sn-selects">
      <fieldset class="sn-control-group">
        <legend>Лучей</legend>
        <div class="sn-chip-grid is-four">${armsButtons(design)}</div>
      </fieldset>
      <fieldset class="sn-control-group">
        <legend>Ветвление</legend>
        <div class="sn-chip-grid is-four">${branchButtons(design)}</div>
      </fieldset>
    </div>
    <div class="sn-selects">
      <label class="sn-field"><span class="sn-group-title">Наконечник</span><select class="sn-select" data-sn-select="tip">${selectOptions(TIPS, design.tip)}</select></label>
      <label class="sn-field"><span class="sn-group-title">Центр</span><select class="sn-select" data-sn-select="center">${selectOptions(CENTERS, design.center)}</select></label>
    </div>
    <fieldset class="sn-control-group">
      <legend>Палитра</legend>
      <div class="sn-swatches">${paletteButtons(design)}</div>
    </fieldset>
    <fieldset class="sn-control-group">
      <legend>Узор</legend>
      <div class="sn-toggles">
        <button class="sn-toggle" type="button" data-sn-toggle="alternate" aria-pressed="${design.alternate}"><span class="sn-toggle-dot" aria-hidden="true"></span>Чередовать длину лучей</button>
        <button class="sn-toggle" type="button" data-sn-toggle="sparkle" aria-pressed="${design.sparkle}"><span class="sn-toggle-dot" aria-hidden="true"></span>Добавить искры</button>
        <button class="sn-btn sn-btn-small" type="button" data-sn-action="random">Случайная ✦</button>
      </div>
    </fieldset>
  </div>`
}

function readyChipsTemplate(state) {
  const items = state.players
    .map((player) => `<li class="sn-ready-chip${player.ready ? " is-ready" : ""}">${esc(player.name)}${player.id === app.playerId ? " — ты" : ""}</li>`)
    .join("")
  return `<ul class="sn-ready-chips" data-sn-ready-chips>${items}</ul>`
}

function createTemplate(state, self) {
  const design = app.design || normalizeDesign(self.design)
  const host = app.role === "host"
  return `<section class="sn-card sn-create">
    <div class="sn-create-top">
      <div>
        <p class="sn-eyebrow">Мастерская · снежинка игрока ${esc(self.name)}</p>
        <h2>Собери свою снежинку</h2>
        <p>Выбирайте форму, лучи, ветвление, наконечники и палитру. Смотрите, как меняется узор, — и постарайтесь сделать снежинку, которую легко узнать по одной четверти.</p>
      </div>
      <div class="sn-timer"><span data-sn-timer>1:30</span><small>осталось</small></div>
    </div>
    <div class="sn-progress"><i data-sn-progress></i></div>
    <div class="sn-workshop">
      <div class="sn-stage">
        <div class="sn-stage-art" data-sn-preview>${snowflakeSvg(design)}</div>
        <div class="sn-stage-caption">Твоя снежинка <span class="sn-ready-pill${self.ready ? " is-ready" : ""}" data-sn-ready-pill>${self.ready ? "Готово ✓" : "Можно менять"}</span></div>
      </div>
      ${controlsTemplate(design)}
    </div>
    <div class="sn-create-footer">
      <div>
        <p class="sn-group-title" data-sn-ready-count>Готовы: ${state.players.filter((player) => player.ready).length} из ${state.players.length}</p>
        ${readyChipsTemplate(state)}
      </div>
      <div class="sn-actions">
        <button class="sn-btn${self.ready ? " is-ready" : ""}" type="button" data-sn-action="ready" aria-pressed="${self.ready}">${self.ready ? "Готово ✓" : "Я готов(а)"}</button>
        ${host ? `<button class="sn-btn sn-btn-primary" type="button" data-sn-action="finish-create">Показать снежинки →</button>` : ""}
        <p class="sn-hint">${host ? "Можно закончить раньше, когда все будут готовы. Таймер идёт у всех одновременно." : "Таймер общий. Когда он закончится, ведущий покажет все снежинки."}</p>
      </div>
    </div>
  </section>`
}

function galleryCardTemplate(player, self) {
  return `<figure class="sn-gallery-card${player.id === self.id ? " is-self" : ""}">
    <div class="sn-gallery-art">${snowflakeSvg(player.design)}</div>
    <figcaption class="sn-gallery-name">${esc(player.name)}</figcaption>
    ${player.id === self.id ? `<span class="sn-gallery-you">твоя снежинка</span>` : ""}
  </figure>`
}

function previewTemplate(state, self) {
  const host = app.role === "host"
  return `<section class="sn-card sn-preview">
    <div class="sn-preview-head">
      <div>
        <p class="sn-eyebrow">Парад снежинок · смотрите внимательно</p>
        <h2>Запомните, чья это снежинка</h2>
        <p>У вас 15 секунд, чтобы рассмотреть работы друг друга. Потом подписи исчезнут, а снежинки превратятся в составные загадки.</p>
      </div>
      <div class="sn-timer"><span data-sn-timer>0:15</span><small>на запоминание</small></div>
    </div>
    <div class="sn-progress"><i data-sn-progress></i></div>
    <div class="sn-gallery">${state.players.map((player) => galleryCardTemplate(player, self)).join("")}</div>
    <div class="sn-preview-footer">
      <p>Совет: запоминайте не только цвет, но и форму лучей, центр и наконечники. В раунде выделенная четверть будет из одной снежинки, а три остальные — приманки.</p>
      ${host ? `<button class="sn-btn sn-btn-primary" type="button" data-sn-action="start-guess">Начать угадывание →</button>` : `<span class="sn-hint">Ведущий начнёт раунды автоматически или чуть раньше.</span>`}
    </div>
  </section>`
}

function scoreChipsTemplate(state) {
  return `<div class="sn-score-chips">${state.players
    .slice()
    .sort((a, b) => b.score - a.score || a.joinedAt - b.joinedAt)
    .map(
      (player) =>
        `<span class="sn-score-chip${player.found ? " is-out" : ""}">${esc(player.name)} <b>${player.score || 0}</b></span>`,
    )
    .join("")}</div>`
}

function roundCompositeSvg(state, round, uid) {
  // В состоянии раунда хранятся id авторов четвертей, а художнику нужны дизайны.
  const designs = round.parts.map((id) => getPlayer(state, id)?.design)
  return compositeSvg(designs, { targetQuadrant: round.targetQuadrant, uid })
}

function guessTemplate(state, self) {
  const round = state.round
  if (!round) return ""
  const detective = getPlayer(state, round.detectiveId)
  const active = activePlayers(state)
  const host = app.role === "host"
  const selfTurn = round.detectiveId === self.id
  const pending = app.pendingGuess === round.n
  const canGuess = selfTurn && !pending && app.connected && !app.hostStale
  const options = active
    .map((player) => {
      const disabled = !canGuess || player.id === self.id
      return `<button class="sn-guess-btn" type="button" data-sn-guess="${player.id}"${disabled ? " disabled" : ""}>
        <span class="sn-guess-avatar" aria-hidden="true">${esc(initials(player.name))}</span>
        <span class="sn-guess-name">${esc(player.name)}</span>
        ${player.id === self.id ? `<span class="sn-guess-you">это ты</span>` : ""}
      </button>`
    })
    .join("")

  let waitText
  if (self.found) waitText = "Твоя снежинка уже разгадана — теперь ты в жюри. Смотри, кто быстрее вспомнит."
  else if (selfTurn) waitText = pending ? "Ответ отправлен…" : "Выбери имя в списке."
  else waitText = `${detective?.name || "Сыщик"} отвечает. Остальные смотрят и считают.`

  const hint = selfTurn
    ? "Себя выбрать нельзя: твоя снежинка не может быть загадана. Один ответ за раунд."
    : "Кнопки откроются тому, чей ход. Сейчас можно рассматривать выделенную четверть."

  return `<section class="sn-card sn-play">
    <div class="sn-play-head">
      <div>
        <p class="sn-eyebrow">Раунд ${round.n} · в игре ${active.length} ${plural(active.length, "снежинка", "снежинки", "снежинок")}</p>
        <h2>${selfTurn ? `Твой ход, ${esc(self.name)}` : `Отвечает ${esc(detective?.name || "…")}`}</h2>
        <p>В золотой рамке — четверть одной из снежинок. Остальные три четверти взяты у других участников и служат приманками. Вспомните, чья часть выделена!</p>
      </div>
      <div class="sn-turn"><span>Сыщик</span><strong>${esc(detective?.name || "…")}</strong></div>
      <div class="sn-timer"><span data-sn-timer>0:20</span><small>на ответ</small></div>
    </div>
    <div class="sn-progress"><i data-sn-progress></i></div>
    <div class="sn-play-grid">
      <div class="sn-composite-wrap">
        ${roundCompositeSvg(state, round, `sn-round-${round.n}`)}
        <div class="sn-composite-caption">Выделенная четверть — чей это фрагмент?</div>
      </div>
      <div class="sn-guess-panel">
        <h3>Кто это?</h3>
        <div class="sn-guess-options">${options}</div>
        <p class="sn-guess-hint">${hint}</p>
        <p class="sn-guess-wait" data-sn-guess-wait>${esc(waitText)}</p>
        <p class="sn-mini-title">Счёт</p>
        ${scoreChipsTemplate(state)}
        <div class="sn-guess-footer">
          <span class="sn-hint">Верный ответ: +1 очко сыщику, а снежинка автора выбывает.</span>
          ${host ? `<button class="sn-btn sn-btn-small" type="button" data-sn-action="skip-guess">Пропустить ход</button>` : ""}
        </div>
      </div>
    </div>
  </section>`
}

function historyRowTemplate(item, players) {
  const detective = getPlayer({ players }, item.detectiveId)
  const target = getPlayer({ players }, item.targetId)
  const guessed = item.guessedId ? getPlayer({ players }, item.guessedId) : null
  let outcome
  if (item.correct) outcome = `<b>${esc(detective?.name || "…")}</b> угадал(а) снежинку <b>${esc(target?.name || "…")}</b>`
  else if (item.timedOut) outcome = `<b>${esc(detective?.name || "…")}</b> — время вышло; это была <b>${esc(target?.name || "…")}</b>`
  else outcome = `<b>${esc(detective?.name || "…")}</b> не угадал(а) (назвал(а) ${esc(guessed?.name || "…")}); это была <b>${esc(target?.name || "…")}</b>`
  return `<li class="sn-history-row${item.correct ? "" : " is-wrong"}"><span>Раунд ${item.n}.</span><span>${outcome}</span></li>`
}

function revealTemplate(state, self) {
  const result = state.lastResult
  const round = state.round
  if (!result || !round) return ""
  const target = getPlayer(state, result.targetId)
  const detective = getPlayer(state, result.detectiveId)
  const host = app.role === "host"
  const title = result.correct ? "Верно! Снежинка разгадана" : result.timedOut ? "Время вышло" : "Не угадал(а)"
  const cls = result.correct ? "is-correct" : "is-wrong"
  const icon = result.correct ? "✓" : result.timedOut ? "◌" : "×"
  const copy = result.correct
    ? `Это была часть снежинки <b>${esc(target?.name || "…")}</b>. Она выбывает из игры, а <b>${esc(detective?.name || "…")}</b> получает +1 очко.`
    : result.timedOut
      ? `Это была часть снежинки <b>${esc(target?.name || "…")}</b>. Снежинка остаётся в игре и попадётся в одном из следующих раундов.`
      : `Это была часть снежинки <b>${esc(target?.name || "…")}</b>. Снежинка остаётся в игре.`
  const active = activePlayers(state)
  return `<section class="sn-card sn-reveal">
    <div class="sn-result-banner ${cls}" role="status">
      <span class="sn-result-icon" aria-hidden="true">${icon}</span>
      <div class="sn-result-copy">
        <h2>${title}</h2>
        <p>${copy}</p>
      </div>
      <span class="sn-result-timer">Дальше через <span data-sn-timer>0:04</span></span>
    </div>
    <div class="sn-play-grid">
      <div class="sn-composite-wrap">
        ${roundCompositeSvg(state, round, `sn-reveal-${round.n}`)}
        <div class="sn-composite-caption">Выделенная четверть принадлежала: <b>${esc(target?.name || "…")}</b></div>
      </div>
      <div class="sn-reveal-side">
        <div class="sn-reveal-card">
          <h3>Раунд ${round.n} · в игре ${active.length} ${plural(active.length, "снежинка", "снежинки", "снежинок")}</h3>
          <p class="sn-guess-hint">${result.correct ? `Снежинка <b>${esc(target?.name || "…")}</b> выбыла. Следующим сыщиком станет следующий участник по кругу.` : `Никто не выбывает. Следующим сыщиком станет следующий участник по кругу.`}</p>
          <p class="sn-mini-title">Счёт</p>
          ${scoreChipsTemplate(state)}
        </div>
        <div class="sn-reveal-card">
          <h3>Что дальше?</h3>
          <p class="sn-guess-hint">Новая составная снежинка будет собрана из четвертей тех, чьи снежинки ещё не разгаданы. ${active.length <= 1 ? "Осталась последняя — скоро финал!" : "Не расслабляйтесь: приманки каждый раз новые."}</p>
        </div>
        <div class="sn-reveal-actions">
          <span class="sn-hint">${host ? "Можно нажать «Дальше» или подождать пару секунд." : "Ждём продолжения. Следующий раунд начнётся автоматически."}</span>
          ${host ? `<button class="sn-btn sn-btn-primary" type="button" data-sn-action="advance-reveal">Дальше →</button>` : ""}
        </div>
      </div>
    </div>
  </section>`
}

function finishedTemplate(state, self) {
  const host = app.role === "host"
  const winner = getPlayer(state, state.winnerId)
  const tops = topDetectives(state)
  const ranked = state.players.slice().sort((a, b) => b.score - a.score || a.joinedAt - b.joinedAt)
  const historyRows = state.history.map((item) => historyRowTemplate(item, state.players)).join("")
  const gallery = state.players
    .map(
      (player) => `<figure class="sn-gallery-card${player.found ? " is-found" : ""}${player.id === self.id ? " is-self" : ""}">
        <div class="sn-gallery-art">${snowflakeSvg(player.design)}</div>
        <figcaption class="sn-gallery-name">${esc(player.name)}</figcaption>
        <span class="sn-gallery-status">${player.found ? "разгадана" : player.id === state.winnerId ? "последняя снежинка" : "осталась"}</span>
      </figure>`,
    )
    .join("")
  return `<section class="sn-card sn-finished">
    <div class="sn-finished-head">
      <p class="sn-eyebrow">Финал · все снежинки раскрыты</p>
      <h2>Игра окончена!</h2>
      <p>Снежинки разгаданы, имена раскрыты. Осталось выяснить, кто оказался самым внимательным сыщиком, и полюбоваться последней неразгаданной снежинкой.</p>
    </div>
    <div class="sn-results-grid">
      <div class="sn-winner-card">
        ${
          winner
            ? `<p class="sn-eyebrow">Последняя снежинка</p>
              <div class="sn-winner-art">${snowflakeSvg(winner.design)}</div>
              <h2 class="sn-winner-name">${esc(winner.name)}</h2>
              <p class="sn-winner-caption">Её снежинка осталась последней и не была разгадана. Поздравляем!</p>`
            : `<p class="sn-eyebrow">Финал</p><h2 class="sn-winner-name">Все снежинки раскрыты</h2>`
        }
        <div class="sn-best">${
          tops.length
            ? `<b>Лучший сыщик:</b> ${tops.map((player) => esc(player.name)).join(", ")} — ${tops[0].score} ${plural(tops[0].score, "очко", "очка", "очков")}.`
            : `<b>Лучший сыщик:</b> пока ни одного правильного ответа. Но сколько открытой красоты!`
        }</div>
      </div>
      <div class="sn-result-column">
        <div class="sn-table-card">
          <h3>Счёт сыщиков</h3>
          <ol class="sn-rank-list">${ranked
            .map(
              (player, index) => `<li class="sn-rank-row${player.id === state.winnerId ? " is-winner" : ""}">
                <span class="sn-rank-place">${index + 1}</span>
                <span class="sn-avatar" aria-hidden="true">${esc(initials(player.name))}</span>
                <span class="sn-rank-name">${esc(player.name)}${player.id === self.id ? " — ты" : ""}</span>
                <span class="sn-rank-tag">${player.id === state.winnerId ? "последняя снежинка" : player.found ? "снежинка разгадана" : "в игре"}</span>
                <span class="sn-rank-score">${player.score || 0}</span>
              </li>`,
            )
            .join("")}</ol>
        </div>
        <div class="sn-table-card">
          <h3>Ход игры</h3>
          <ol class="sn-history">${historyRows}</ol>
        </div>
      </div>
    </div>
    <div class="sn-all-gallery">${gallery}</div>
    <div class="sn-finished-actions">
      <p>${host ? "Можно сыграть ещё раз: снежинки будут новыми, счёт обнулится, участники останутся в комнате." : "Ведущий может сыграть ещё раз — вы останетесь в комнате."}</p>
      ${host ? `<button class="sn-btn sn-btn-primary" type="button" data-sn-action="restart">Сыграть ещё раз</button>` : ""}
    </div>
  </section>`
}

/* ───────────────────────────── Действия ───────────────────────────── */

function startHostNew(name) {
  const clean = normalizeName(name)
  if (!clean) {
    app.formError = "Введите имя."
    renderHome()
    return
  }
  app.formError = ""
  app.hostDraftName = clean
  app.joinDraftName = ""
  const room = makeRoomCode()
  app.playerId = ""
  writeSession(`${SESSION_PREFIX}host-name`, clean)
  startHostConnection(room, clean)
}

function showHome() {
  app.seq += 1
  teardownClient()
  app.role = null
  app.room = ""
  app.presetRoom = ""
  app.state = null
  app.viewKey = ""
  app.joining = false
  app.connecting = false
  app.formError = ""
  app.hostFormVisible = false
  app.pendingHostName = ""
  app.design = null
  try {
    history.replaceState(null, "", location.pathname)
  } catch {
    // ignore
  }
  renderHome()
}

function cancelJoin() {
  app.joining = false
  stopJoinTimer()
  app.formError = ""
  render()
}

function refreshConstructor() {
  if (!app.design || !dom.root) return
  const preview = dom.root.querySelector("[data-sn-preview]")
  if (preview) preview.innerHTML = snowflakeSvg(app.design)
  dom.root.querySelectorAll("[data-sn-set]").forEach((button) => {
    const field = button.dataset.snSet
    const value = button.dataset.value
    const active = String(app.design[field]) === value
    button.classList.toggle("is-active", active)
    button.setAttribute("aria-pressed", String(active))
  })
  dom.root.querySelectorAll("[data-sn-toggle]").forEach((button) => {
    button.setAttribute("aria-pressed", String(Boolean(app.design[button.dataset.snToggle])))
  })
  dom.root.querySelectorAll("[data-sn-select]").forEach((select) => {
    select.value = app.design[select.dataset.snSelect]
  })
}

function saveOwnDesign() {
  if (!app.design || app.state?.phase !== "create") return
  if (app.role === "host") {
    const next = setDesign(app.state, { playerId: app.playerId, design: app.design, now: Date.now() })
    if (next !== app.state) {
      app.state = next
      app.heartbeatAt = Date.now()
      publishState()
      afterStateChange()
    }
  } else if (app.role === "player") {
    if (!publishAction({ type: "design", design: app.design })) toast("Нет связи — изменение отправится после переподключения.")
  }
}

function setOwnReady(ready) {
  if (app.state?.phase !== "create") return
  if (app.role === "host") {
    let next = setDesign(app.state, { playerId: app.playerId, design: app.design, now: Date.now() })
    next = setReady(next, { playerId: app.playerId, ready, now: Date.now() })
    setHostState(next)
  } else {
    publishAction({ type: "design", design: app.design })
    publishAction({ type: "ready", ready })
  }
}

function markGuessPending(roundN) {
  app.pendingGuess = roundN
  dom.root?.querySelectorAll("[data-sn-guess]").forEach((button) => {
    button.disabled = true
  })
  const wait = dom.root?.querySelector("[data-sn-guess-wait]")
  if (wait) wait.textContent = "Ответ отправлен…"
}

function submitGuess(targetId) {
  const state = app.state
  if (!state || state.phase !== "guess" || !state.round) return
  const round = state.round
  const self = getSelf(state)
  if (!self || self.id !== round.detectiveId) return
  if (targetId === self.id) return
  if (app.pendingGuess === round.n) return
  if (!app.connected) {
    toast("Нет связи с комнатой — переподключаемся…")
    return
  }
  if (app.role === "host") {
    setHostState(applyGuess(state, { playerId: app.playerId, targetId, now: Date.now() }))
    return
  }
  if (publishAction({ type: "guess", targetId })) markGuessPending(round.n)
  else toast("Не удалось отправить ответ — попробуйте ещё раз.")
}

async function copyInvite() {
  const link = inviteUrl(app.room)
  try {
    await navigator.clipboard.writeText(link)
    toast("Ссылка для учеников скопирована.")
    return
  } catch {
    // ниже — запасной вариант для браузеров без Clipboard API
  }
  try {
    const area = document.createElement("textarea")
    area.value = link
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.left = "-9999px"
    document.body.appendChild(area)
    area.select()
    const copied = document.execCommand("copy")
    area.remove()
    if (copied) {
      toast("Ссылка для учеников скопирована.")
      return
    }
  } catch {
    // ignore
  }
  toast(`Скопируйте ссылку: ${link}`, 6000)
}

function handleClick(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return

  const copyButton = target.closest("[data-sn-copy]")
  if (copyButton) {
    event.preventDefault()
    copyInvite()
    return
  }

  const guessButton = target.closest("[data-sn-guess]")
  if (guessButton) {
    event.preventDefault()
    submitGuess(guessButton.dataset.snGuess)
    return
  }

  const actionButton = target.closest("[data-sn-action]")
  if (actionButton) {
    event.preventDefault()
    const action = actionButton.dataset.snAction
    if (action === "show-home") showHome()
    else if (action === "cancel-join") cancelJoin()
    else if (action === "start-create") {
      if (app.role === "host" && app.state) setHostState(startCreate(app.state, { hostId: app.playerId, now: Date.now() }))
    } else if (action === "finish-create") {
      if (app.role === "host" && app.state) setHostState(finishCreate(app.state, { hostId: app.playerId, now: Date.now() }))
    } else if (action === "random") {
      if (app.design && app.state?.phase === "create") {
        app.design = randomDesign()
        refreshConstructor()
        saveOwnDesign()
      }
    } else if (action === "ready") {
      const self = getSelf()
      setOwnReady(!self?.ready)
    } else if (action === "start-guess") {
      if (app.role === "host" && app.state) setHostState(startGuessing(app.state, { hostId: app.playerId, now: Date.now(), random: Math.random }))
    } else if (action === "skip-guess") {
      if (app.role === "host" && app.state?.phase === "guess") setHostState(timeoutGuess(app.state, { now: Date.now() }))
    } else if (action === "advance-reveal") {
      if (app.role === "host" && app.state?.phase === "reveal") setHostState(advanceReveal(app.state, { now: Date.now(), random: Math.random }))
    } else if (action === "restart") {
      if (app.role === "host" && app.state) setHostState(restartGame(app.state, { hostId: app.playerId, now: Date.now() }))
    }
    return
  }

  const setButton = target.closest("[data-sn-set]")
  if (setButton && app.design && app.state?.phase === "create") {
    event.preventDefault()
    const field = setButton.dataset.snSet
    let value = setButton.dataset.value
    if (field === "arms" || field === "branches") value = Number(value)
    app.design = normalizeDesign({ ...app.design, [field]: value })
    refreshConstructor()
    saveOwnDesign()
    return
  }

  const toggleButton = target.closest("[data-sn-toggle]")
  if (toggleButton && app.design && app.state?.phase === "create") {
    event.preventDefault()
    const field = toggleButton.dataset.snToggle
    app.design = normalizeDesign({ ...app.design, [field]: !app.design[field] })
    refreshConstructor()
    saveOwnDesign()
  }
}

function handleSubmit(event) {
  const form = event.target instanceof HTMLFormElement ? event.target : null
  if (!form) return
  const kind = form.dataset.form
  if (!kind) return
  event.preventDefault()
  const data = new FormData(form)
  if (kind === "create-host") {
    const name = normalizeName(data.get("name"))
    app.hostDraftName = name
    if (!name) {
      app.formError = "Введите имя, чтобы создать комнату."
      renderHome()
      return
    }
    startHostNew(name)
    return
  }
  if (kind === "host-resume") {
    const name = normalizeName(data.get("name"))
    app.hostDraftName = name
    if (!name) {
      app.formError = "Введите имя ведущего."
      renderHostNameForm()
      return
    }
    writeSession(`${SESSION_PREFIX}host-name`, name)
    app.formError = ""
    if (app.role === "host" && app.client && app.connected) createHostState(name)
    else startHostConnection(app.room || app.presetRoom, name)
    return
  }
  if (kind === "join") {
    const code = normalizeRoomCode(data.get("code") || app.room || app.presetRoom)
    const name = normalizeName(data.get("name"))
    app.joinDraftName = name
    if (!code) {
      app.formError = "Введите код комнаты."
      if (app.role === "player") renderJoinForm()
      else renderHome()
      return
    }
    if (code.length < 4) {
      app.formError = "Код комнаты слишком короткий — проверьте его."
      if (app.role === "player") renderJoinForm()
      else renderHome()
      return
    }
    if (!name) {
      app.formError = "Введите имя."
      if (app.role === "player") renderJoinForm()
      else renderHome()
      return
    }
    app.formError = ""
    app.presetRoom = code
    writeSession(`${SESSION_PREFIX}name`, name)
    if (app.role === "player" && app.room === code && app.client && app.connected) {
      beginJoin(name)
    } else {
      startPlayerConnection(code, name, true)
    }
  }
}

function handleChange(event) {
  const select = event.target instanceof HTMLSelectElement ? event.target : null
  if (!select) return
  const field = select.dataset.snSelect
  if (!field || !app.design || app.state?.phase !== "create") return
  app.design = normalizeDesign({ ...app.design, [field]: select.value })
  refreshConstructor()
  saveOwnDesign()
}

function handleInput(event) {
  const input = event.target instanceof HTMLInputElement ? event.target : null
  if (!input || input.name !== "name") return
  const form = input.closest("form[data-form]")
  if (!form) return
  const draft = input.value
  if (form.dataset.form === "join") app.joinDraftName = draft
  else if (form.dataset.form === "create-host" || form.dataset.form === "host-resume") app.hostDraftName = draft
}

/* ───────────────────────────── Старт ───────────────────────────── */

function boot() {
  dom.root = document.getElementById("sn-app")
  dom.toast = document.querySelector("[data-sn-toast]")
  if (!dom.root) return
  dom.root.addEventListener("click", handleClick)
  dom.root.addEventListener("submit", handleSubmit)
  dom.root.addEventListener("change", handleChange)
  dom.root.addEventListener("input", handleInput)

  app.countdownTimer = window.setInterval(updateCountdowns, 250)
  app.watchTimer = window.setInterval(() => {
    updateHostStale()
    updateConnectionUi()
    if (app.state) updateCountdowns()
  }, 1_000)

  const params = new URLSearchParams(location.search)
  const room = normalizeRoomCode(params.get("room") || "")
  const hostFlag = params.get("host") === "1"
  app.joinDraftName = readJoinName()
  app.hostDraftName = readHostName()
  if (room && hostFlag) {
    startHostConnection(room, "")
  } else if (room) {
    startPlayerConnection(room)
  } else {
    renderHome()
  }
}

// Небольшая отладочная ручка для автотестов и разбора игровых ситуаций.
// Не заменяет интерфейс: все действия игроков идут через обычные кнопки и MQTT.
window.__snowflake = {
  get state() { return app.state },
  get role() { return app.role },
  get connected() { return app.connected },
  get room() { return app.room },
  get playerId() { return app.playerId },
  get name() { return app.name },
  get view() { return app.viewKey },
  get design() { return app.design ? { ...app.design } : null },
  get stale() { return app.hostStale },
}

boot()
