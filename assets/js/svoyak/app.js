import {
  CATEGORIES,
  MAX_PLAYERS,
  MELODIES,
  MIN_PLAYERS,
  QUESTION_TIME_MS,
  VALUES,
  addPlayer,
  answerQuestion,
  createInitialState,
  formatScore,
  generateRoomCode,
  getCategory,
  getOutcome,
  getQuestion,
  isValidState,
  nextTurn,
  normalizeName,
  noteFrequency,
  removePlayer,
  remainingQuestions,
  restartGame,
  roomFromSearch,
  selectQuestion,
  setHostMode,
  skipTurn,
  startGame,
  timeoutQuestion,
  turnPlayer,
} from "./core.js"

const MQTT_URL = "wss://broker.emqx.io:8084/mqtt"
const TOPIC_PREFIX = "i8/svoyak/v1/"
const HEARTBEAT_MS = 4_000
const HOST_STALE_MS = 16_000
const JOIN_TIMEOUT_MS = 3_000
const PENDING_TIMEOUT_MS = 4_000

const dom = {
  root: document.querySelector("#sv-app"),
  toast: document.querySelector("[data-sv-toast]"),
}

const app = {
  role: null,
  room: "",
  playerId: "",
  name: "",
  state: null,
  client: null,
  connected: false,
  hostInitialized: false,
  hostFormVisible: false,
  pendingHostName: "",
  pendingHostPlays: true,
  joining: false,
  joinError: "",
  joinDraftName: "",
  leaving: false,
  pendingChoice: null,
  audioCtx: null,
  audioNodes: [],
  audioKey: null,
  audioPlaying: false,
  audioTimer: 0,
  audioStopTimers: [],
  deadlineTimer: 0,
  heartbeatTimer: 0,
  countdownTimer: 0,
  joinTimer: 0,
  pendingTimer: 0,
  toastTimer: 0,
  watchTimer: 0,
  renderSig: "",
}

/* ───────────────────────────── Утилиты ───────────────────────────── */

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function randomId(length = 8) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
  let result = ""
  for (let index = 0; index < length; index += 1) result += alphabet[Math.floor(Math.random() * alphabet.length)]
  return result
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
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
  return `svoyak:${room}:player`
}

function readPlayerId(room) {
  return readSession(playerIdKey(room), "")
}

function writePlayerId(room, id) {
  writeSession(playerIdKey(room), id)
}

function readJoinName() {
  return readSession("svoyak:join-name", "")
}

function snapshotKey(room) {
  return `svoyak:${room}:host-state`
}

function writeSnapshot(state) {
  if (!state || !state.room) return
  try {
    window.localStorage.setItem(snapshotKey(state.room), JSON.stringify(state))
  } catch {
    // localStorage может быть недоступен — остаётся retained-состояние брокера.
  }
}

function readSnapshot(room) {
  try {
    const raw = window.localStorage.getItem(snapshotKey(room))
    if (!raw) return null
    const state = JSON.parse(raw)
    return isValidState(state) && state.room === room ? state : null
  } catch {
    return null
  }
}

function setUrl(room, isHost) {
  const url = `${location.pathname}?room=${encodeURIComponent(room)}${isHost ? "&host=1" : ""}`
  try {
    history.replaceState(null, "", url)
  } catch {
    // ignore
  }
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
    dom.toast.hidden = true
  }, ms)
}

function hueFor(player, index) {
  if (player.id === app.state?.hostId) return 42
  return (index * 59 + 196) % 360
}

function avatar(player, index) {
  const initial = (player.name || "?").trim().slice(0, 1).toLocaleUpperCase("ru") || "?"
  return `<span class="sv-avatar" style="--avatar-hue:${hueFor(player, index)}" aria-hidden="true">${esc(initial)}</span>`
}

function stateSignature(state) {
  if (!state) return ""
  const { updatedAt, ...rest } = state
  return JSON.stringify(rest)
}

function hostNameOf(state) {
  return state?.hostName || state?.players?.find((player) => player.id === state.hostId)?.name || "Ведущий"
}

function hostPlaysOf(state) {
  if (!state) return true
  if (typeof state.hostPlays === "boolean") return state.hostPlays
  return state.players.some((player) => player.id === state.hostId)
}

function hostModeField(selected = "play") {
  const play = selected !== "host-only"
  return `<fieldset class="sv-role-field">
    <legend>Ваша роль в игре</legend>
    <label class="sv-role-option">
      <input type="radio" name="hostMode" value="play" ${play ? "checked" : ""}>
      <span><strong>Играю с вами</strong><small>Вы в табло, отвечаете на вопросы и ходите первым</small></span>
    </label>
    <label class="sv-role-option">
      <input type="radio" name="hostMode" value="host-only" ${play ? "" : "checked"}>
      <span><strong>Только веду игру</strong><small>Не участвуете в раунде: старт, пропуск ходов, следующий вопрос</small></span>
    </label>
  </fieldset>`
}

function readHostMode(form) {
  return form?.querySelector('input[name="hostMode"]:checked')?.value !== "host-only"
}

function stopAudioIfNeeded(previous, next) {
  const wasQuestion = previous?.phase === "question" && previous.current
  const isQuestion = next?.phase === "question" && next.current
  if (!wasQuestion || !isQuestion || previous.current.qid !== next.current.qid) {
    stopMelody(false)
  }
}

/* ───────────────────────────── Аудио ───────────────────────────── */

function stopMelody(rerenderAfter = false) {
  window.clearTimeout(app.audioTimer)
  for (const node of app.audioNodes) {
    try {
      node.stop()
    } catch {
      // уже остановлен
    }
  }
  app.audioNodes = []
  app.audioPlaying = false
  app.audioKey = null
  if (rerenderAfter) renderApp()
}

function playMelody(key) {
  const sequence = MELODIES[key]
  if (!sequence) return
  const AudioCtor = window.AudioContext || window.webkitAudioContext
  if (!AudioCtor) {
    toast("Звук в этом браузере недоступен — просто выберите ответ.")
    return
  }
  stopMelody(false)
  try {
    if (!app.audioCtx) app.audioCtx = new AudioCtor()
    if (app.audioCtx.state === "suspended") app.audioCtx.resume()
    const ctx = app.audioCtx
    const beat = 0.335
    let time = ctx.currentTime + 0.08
    for (const [note, beats] of sequence) {
      const frequency = noteFrequency(note)
      const duration = beats * beat
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = "triangle"
      osc.frequency.setValueAtTime(frequency, time)
      gain.gain.setValueAtTime(0.0001, time)
      gain.gain.linearRampToValueAtTime(0.15, time + 0.025)
      gain.gain.exponentialRampToValueAtTime(0.0001, time + duration * 0.92)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(time)
      osc.stop(time + duration + 0.02)
      app.audioNodes.push(osc)
      time += duration
    }
    app.audioKey = key
    app.audioPlaying = true
    const totalMs = Math.max(300, (time - ctx.currentTime) * 1000 + 120)
    app.audioTimer = window.setTimeout(() => {
      app.audioPlaying = false
      app.audioKey = null
      app.audioNodes = []
      renderApp()
    }, totalMs)
    renderApp()
  } catch {
    stopMelody(false)
    toast("Не получилось воспроизвести мелодию. Попробуйте ещё раз или выберите ответ.")
    renderApp()
  }
}

/* ───────────────────────────── MQTT ───────────────────────────── */

function publishState() {
  if (!app.client || !app.connected || !app.state || app.role !== "host") return
  app.state = { ...app.state, updatedAt: Date.now() }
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

function republishJoin() {
  if (app.role !== "player" || !app.joining || !app.name) return
  publishAction({ type: "join", playerId: app.playerId, name: app.name })
}

function connectClient() {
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
    const client = window.mqtt.connect(MQTT_URL, {
      clientId: `i8sv_${randomId(10)}`,
      clean: true,
      reconnectPeriod: 2_500,
      connectTimeout: 5_000,
      keepalive: 30,
    })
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
      if (app.client === client) app.client = null
      app.connected = false
      resolve(null)
    }, 7_000)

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
      if (app.client !== client) return
      app.connected = true
      subscribe()
      if (initialSettled) {
        // Переподключение после обрыва: возвращаем актуальное состояние.
        if (app.role === "host" && app.hostInitialized) publishState()
        if (app.role === "player" && app.joining) republishJoin()
      }
      updateConnectionUi()
      updateStaleBanner()
    })
    client.on("reconnect", () => {
      if (app.client !== client) return
      app.connected = false
      updateConnectionUi()
      updateStaleBanner()
    })
    client.on("close", () => {
      if (app.client !== client) return
      app.connected = false
      updateConnectionUi()
      updateStaleBanner()
    })
    client.on("error", () => {
      // MQTT.js сам повторит подключение; ошибка показывается через статус связи.
    })
    client.on("message", (topic, payload) => {
      if (app.client !== client) return
      if (topic === stateTopic()) handleStateMessage(payload)
      else if (topic === actionsTopic()) handleActionMessage(payload)
    })
  })
}

/* ───────────────────────────── Вход и состояние ───────────────────────────── */

function setReady(flag) {
  if (dom.root) dom.root.dataset.ready = String(flag)
}

function clearConnectionTimers() {
  window.clearTimeout(app.deadlineTimer)
  window.clearTimeout(app.joinTimer)
  window.clearTimeout(app.pendingTimer)
  window.clearInterval(app.heartbeatTimer)
  window.clearInterval(app.countdownTimer)
  app.deadlineTimer = 0
  app.joinTimer = 0
  app.pendingTimer = 0
  app.heartbeatTimer = 0
  app.countdownTimer = 0
  app.hostInitialized = false
  app.hostFormVisible = false
  app.joining = false
  app.pendingChoice = null
}

function handleInput(event) {
  const input = event.target instanceof HTMLInputElement ? event.target : null
  if (!input || !input.matches('[data-sv-name]')) return
  if (input.closest('form[data-sv-form="join"]')) app.joinDraftName = input.value
}

function boot() {
  if (!dom.root) return
  dom.root.addEventListener("click", onClick)
  dom.root.addEventListener("submit", onSubmit)
  dom.root.addEventListener("input", handleInput)
  app.watchTimer = window.setInterval(() => {
    updateConnectionUi()
    updateStaleBanner()
  }, 1_500)
  app.joinDraftName = readJoinName()
  const spec = roomFromSearch(location.search)
  app.room = spec.room
  if (!spec.room) {
    renderLanding()
    return
  }
  clearConnectionTimers()
  setUrl(app.room, spec.isHost)
  if (spec.isHost) {
    app.role = "host"
    startHost(app.room, "")
  } else {
    app.role = "player"
    startPlayer(app.room)
  }
}

async function startHost(room, pendingName) {
  app.role = "host"
  app.room = room
  app.state = null
  app.playerId = readPlayerId(room)
  app.name = ""
  clearConnectionTimers()
  setReady(false)
  dom.root.innerHTML = entryConnecting("Подключаемся к комнате…")
  const client = await connectClient()
  if (app.room !== room || app.role !== "host") return
  if (!client) {
    renderConnectionError()
    return
  }
  await sleep(900)
  if (app.room !== room || app.role !== "host") return
  const retained = app.state && isValidState(app.state) && app.state.room === room ? app.state : null
  const cached = readSnapshot(room)
  let chosen = retained
  if (cached && (!chosen || (cached.updatedAt || 0) > (chosen.updatedAt || 0))) chosen = cached
  if (chosen) {
    adoptHostState(chosen)
    return
  }
  if (pendingName) {
    createHostState(pendingName, app.pendingHostPlays !== false)
    return
  }
  app.hostFormVisible = true
  renderHostForm()
}

async function startPlayer(room) {
  app.role = "player"
  app.room = room
  app.state = null
  app.playerId = readPlayerId(room)
  app.name = ""
  app.joinError = ""
  app.joining = false
  clearConnectionTimers()
  setReady(false)
  dom.root.innerHTML = entryConnecting("Подключаемся к комнате…")
  const client = await connectClient()
  if (app.room !== room || app.role !== "player") return
  if (!client) {
    renderConnectionError()
    return
  }
  window.setTimeout(() => {
    if (app.role === "player" && app.room === room && !app.state) renderWaiting()
  }, 1_500)
}

function adoptHostState(state) {
  const hostPlays = hostPlaysOf(state)
  const hostName = hostNameOf(state)
  app.state = { ...state, hostPlays, hostName, updatedAt: Date.now() }
  app.hostInitialized = true
  app.hostFormVisible = false
  app.pendingHostName = ""
  app.playerId = state.hostId
  app.name = hostName
  writePlayerId(app.room, app.playerId)
  writeSnapshot(app.state)
  setUrl(app.room, true)
  publishState()
  renderApp()
  startHostLoops()
  syncHostTimer()
}

function createHostState(name, hostPlays = app.pendingHostPlays !== false) {
  const clean = normalizeName(name)
  if (!clean) {
    app.hostFormVisible = true
    renderHostForm("Введите имя — оно появится в игре.")
    return
  }
  let hostId = readPlayerId(app.room)
  if (!hostId || !hostId.startsWith("h")) hostId = `h${randomId(9)}`
  const plays = hostPlays !== false
  const state = createInitialState({ room: app.room, hostId, hostName: clean, hostPlays: plays, now: Date.now() })
  app.playerId = hostId
  app.name = clean
  app.pendingHostPlays = plays
  writePlayerId(app.room, hostId)
  app.state = { ...state, updatedAt: Date.now() }
  writeSnapshot(app.state)
  app.hostInitialized = true
  app.hostFormVisible = false
  app.pendingHostName = ""
  app.pendingChoice = null
  setUrl(app.room, true)
  publishState()
  renderApp()
  startHostLoops()
  syncHostTimer()
}

function createHostFromLanding(name, hostPlays = true) {
  const clean = normalizeName(name)
  if (!clean) return
  clearConnectionTimers()
  app.role = "host"
  app.room = generateRoomCode()
  app.playerId = ""
  app.name = clean
  app.state = null
  app.pendingHostName = clean
  app.pendingHostPlays = hostPlays !== false
  app.hostFormVisible = false
  setUrl(app.room, true)
  startHost(app.room, clean)
}

function setHostState(next) {
  if (app.role !== "host" || !next || next === app.state) return
  const previous = app.state
  stopAudioIfNeeded(previous, next)
  app.state = { ...next, updatedAt: Date.now() }
  writeSnapshot(app.state)
  app.pendingChoice = null
  window.clearTimeout(app.pendingTimer)
  publishState()
  syncHostTimer()
  renderApp()
}

function startHostLoops() {
  window.clearInterval(app.heartbeatTimer)
  app.heartbeatTimer = window.setInterval(() => {
    if (app.role !== "host" || !app.hostInitialized || !app.state || !app.connected) return
    app.state = { ...app.state, updatedAt: Date.now() }
    publishState()
  }, HEARTBEAT_MS)
}

function syncHostTimer() {
  window.clearTimeout(app.deadlineTimer)
  app.deadlineTimer = 0
  if (app.role !== "host" || !app.state || app.state.phase !== "question" || !app.state.current) return
  const delay = Math.max(0, app.state.current.deadlineAt - Date.now()) + 100
  app.deadlineTimer = window.setTimeout(() => {
    if (app.role !== "host" || !app.state || app.state.phase !== "question" || !app.state.current) return
    setHostState(timeoutQuestion(app.state, { now: Date.now() }))
  }, delay)
}

function handleStateMessage(payload) {
  if (!app.room) return
  const text = payload?.toString?.() ?? ""
  if (!text) {
    if (app.role === "player" && !app.leaving) {
      stopMelody(false)
      window.clearInterval(app.countdownTimer)
      window.clearTimeout(app.joinTimer)
      window.clearTimeout(app.pendingTimer)
      app.joining = false
      app.pendingChoice = null
      app.state = null
      renderRoomClosed()
    }
    return
  }
  let state
  try {
    state = JSON.parse(text)
  } catch {
    return
  }
  if (!isValidState(state) || state.room !== app.room) return

  if (app.role === "host") {
    if (app.hostInitialized) return
    app.state = state
    if (app.hostFormVisible) adoptHostState(state)
    return
  }
  if (app.role !== "player") return
  if (app.leaving) return

  const previous = app.state
  const same = previous && stateSignature(previous) === stateSignature(state)
  app.state = state
  if (app.joining && state.players.some((player) => player.id === app.playerId)) {
    app.joining = false
    app.joinError = ""
    window.clearTimeout(app.joinTimer)
  }
  if (same) return

  // Сохраняем имя, которое игрок печатает, пока лобби обновляется.
  const draft = dom.root.querySelector('[data-sv-form="join"] [data-sv-name]')
  if (draft) app.joinDraftName = draft.value

  stopAudioIfNeeded(previous, state)
  const pendingStillValid =
    app.pendingChoice !== null &&
    state.phase === "question" &&
    previous?.phase === "question" &&
    previous.current?.qid === state.current?.qid &&
    state.current?.playerId === app.playerId
  if (!pendingStillValid) {
    app.pendingChoice = null
    window.clearTimeout(app.pendingTimer)
  }
  renderApp()
}

function handleActionMessage(payload) {
  if (app.role !== "host" || !app.hostInitialized || !app.state) return
  const text = payload?.toString?.() ?? ""
  if (!text) return
  let action
  try {
    action = JSON.parse(text)
  } catch {
    return
  }
  if (!action || typeof action !== "object" || !action.type) return
  const now = Date.now()
  if (action.type === "join") {
    if (typeof action.playerId !== "string" || !action.playerId) return
    setHostState(addPlayer(app.state, { playerId: action.playerId, name: action.name, now }))
  } else if (action.type === "leave") {
    if (typeof action.playerId !== "string" || !action.playerId) return
    setHostState(removePlayer(app.state, { playerId: action.playerId, now }))
  } else if (action.type === "select") {
    setHostState(selectQuestion(app.state, { playerId: action.playerId, qid: action.qid, now }))
  } else if (action.type === "answer") {
    setHostState(answerQuestion(app.state, { playerId: action.playerId, qid: action.qid, choice: action.choice, now }))
  }
}

/* ───────────────────────────── Действия ───────────────────────────── */

function onClick(event) {
  const button = event.target instanceof Element ? event.target.closest("[data-sv-action]") : null
  if (!button || !dom.root.contains(button)) return
  const action = button.dataset.svAction
  if (action === "copy") {
    copyInvite()
  } else if (action === "retry") {
    location.reload()
  } else if (action === "start") {
    if (app.role === "host" && app.state) {
      setHostState(startGame(app.state, { hostId: app.playerId, now: Date.now() }))
    }
  } else if (action === "select") {
    selectBoardQuestion(button.dataset.qid)
  } else if (action === "answer") {
    answerFromButton(Number(button.dataset.choice))
  } else if (action === "next") {
    if (app.role === "host" && app.state) setHostState(nextTurn(app.state, { now: Date.now() }))
  } else if (action === "restart") {
    if (app.role === "host" && app.state) setHostState(restartGame(app.state, { now: Date.now() }))
  } else if (action === "host-mode") {
    if (app.role === "host" && app.state) {
      setHostState(setHostMode(app.state, { hostPlays: button.dataset.mode === "play", hostId: app.playerId, now: Date.now() }))
    }
  } else if (action === "skip") {
    if (app.role === "host" && app.state) {
      setHostState(skipTurn(app.state, { hostId: app.playerId, now: Date.now() }))
    }
  } else if (action === "remove-player") {
    removePlayerByHost(button.dataset.playerId, button.dataset.playerName || "")
  } else if (action === "leave") {
    leaveRoom()
  } else if (action === "close-room") {
    closeRoom()
  } else if (action === "audio") {
    const key = button.dataset.melody
    if (app.audioPlaying && app.audioKey === key) stopMelody(true)
    else playMelody(key)
  }
}

function onSubmit(event) {
  const form = event.target instanceof Element ? event.target.closest("form[data-sv-form]") : null
  if (!form || !dom.root.contains(form)) return
  event.preventDefault()
  const kind = form.dataset.svForm
  const nameInput = form.querySelector("[data-sv-name]")
  const name = normalizeName(nameInput?.value || "")
  if (kind === "create") {
    if (!name) {
      showFormError(form, "Введите имя — оно появится в игре.")
      nameInput?.focus()
      return
    }
    showFormError(form, "")
    createHostFromLanding(name, readHostMode(form))
  } else if (kind === "enter") {
    const codeInput = form.querySelector("[data-sv-code]")
    const code = roomFromSearch(`?room=${encodeURIComponent(codeInput?.value || "")}`).room
    if (!name) {
      showFormError(form, "Введите имя — оно появится в игре.")
      nameInput?.focus()
      return
    }
    if (!code) {
      showFormError(form, "Проверьте код комнаты: это 6 букв и цифр из ссылки ведущего.")
      codeInput?.focus()
      return
    }
    writeSession("svoyak:join-name", name)
    location.href = `${location.pathname}?room=${encodeURIComponent(code)}`
  } else if (kind === "host-create") {
    if (!name) {
      showFormError(form, "Введите имя — оно появится в игре.")
      nameInput?.focus()
      return
    }
    showFormError(form, "")
    app.pendingHostPlays = readHostMode(form)
    createHostState(name, app.pendingHostPlays)
  } else if (kind === "join") {
    if (!name) {
      showFormError(form, "Введите имя — оно появится в игре.")
      nameInput?.focus()
      return
    }
    submitJoin(name)
  }
}

function showFormError(form, message) {
  const target = form.querySelector("[data-sv-error]")
  if (!target) return
  target.textContent = message
  target.hidden = !message
}

function copyInvite() {
  if (!app.room) return
  const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(app.room)}`
  const fallback = () => {
    try {
      const area = document.createElement("textarea")
      area.value = url
      area.setAttribute("readonly", "")
      area.style.position = "fixed"
      area.style.opacity = "0"
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand("copy")
      area.remove()
      if (ok) {
        toast("Ссылка-приглашение скопирована")
        return
      }
    } catch {
      // покажем ссылку текстом
    }
    toast(`Скопируйте ссылку: ${url}`, 6_500)
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).then(
      () => toast("Ссылка-приглашение скопирована"),
      fallback,
    )
  } else {
    fallback()
  }
}

function leaveRoom() {
  if (app.role !== "player" || !app.room) return
  const phase = app.state?.phase
  const activeGame = phase && phase !== "lobby" && phase !== "finished"
  if (activeGame && !window.confirm("Выйти из комнаты? Ваши очки в этой партии не сохранятся.")) return
  stopMelody(false)
  window.clearInterval(app.countdownTimer)
  window.clearTimeout(app.pendingTimer)
  window.clearTimeout(app.joinTimer)
  app.pendingChoice = null
  app.joining = false
  if (app.name) writeSession("svoyak:join-name", app.name)
  if (app.client && app.connected && app.playerId) {
    try {
      app.client.publish(
        actionsTopic(),
        JSON.stringify({ type: "leave", playerId: app.playerId, sentAt: Date.now() }),
        { qos: 1 },
      )
    } catch {
      // Если сообщение не уйдёт, ведущий сможет убрать игрока вручную.
    }
  }
  app.leaving = true
  window.setTimeout(finishLeave, 320)
}

function finishLeave() {
  if (!app.leaving) return
  app.leaving = false
  const client = app.client
  app.client = null
  app.connected = false
  app.role = null
  app.room = ""
  app.state = null
  app.playerId = ""
  app.name = ""
  app.joining = false
  app.pendingChoice = null
  stopMelody(false)
  clearConnectionTimers()
  try {
    client?.end(true)
  } catch {
    // ignore
  }
  try {
    history.replaceState(null, "", location.pathname)
  } catch {
    // ignore
  }
  renderLanding()
  toast("Вы вышли из комнаты — место свободно.")
}

function closeRoom() {
  if (app.role !== "host" || !app.room) return
  if (!window.confirm("Закрыть комнату? Все игроки потеряют доступ к этой партии.")) return
  const client = app.client
  const topic = stateTopic()
  const room = app.room
  stopMelody(false)
  clearConnectionTimers()
  if (client && app.connected) {
    try {
      client.publish(topic, "", { qos: 1, retain: true })
    } catch {
      // ignore
    }
  }
  try {
    window.localStorage.removeItem(snapshotKey(room))
  } catch {
    // ignore
  }
  app.client = null
  app.connected = false
  app.role = null
  app.hostInitialized = false
  app.state = null
  app.room = ""
  app.playerId = ""
  app.name = ""
  app.pendingHostName = ""
  window.setTimeout(() => {
    try {
      client?.end(true)
    } catch {
      // ignore
    }
  }, 280)
  try {
    history.replaceState(null, "", location.pathname)
  } catch {
    // ignore
  }
  renderLanding()
  toast("Комната закрыта. Игроки отключены.")
}

function removePlayerByHost(playerId, name) {
  if (app.role !== "host" || !app.state || !playerId) return
  if (playerId === app.state.hostId) return
  const label = name || app.state.players.find((player) => player.id === playerId)?.name || "игрока"
  if (!window.confirm(`Убрать игрока ${label} из комнаты? Очки и ход игрока будут потеряны.`)) return
  stopMelody(false)
  setHostState(removePlayer(app.state, { playerId, now: Date.now() }))
}

function selectBoardQuestion(qid) {
  const state = app.state
  if (!state || state.phase !== "board" || !qid) return
  const current = turnPlayer(state)
  if (!current || current.id !== app.playerId) return
  if (app.role === "host") {
    setHostState(selectQuestion(state, { playerId: app.playerId, qid, now: Date.now() }))
    return
  }
  if (!app.connected) {
    toast("Нет связи с комнатой — переподключаемся…")
    return
  }
  publishAction({ type: "select", qid })
}

function answerFromButton(choice) {
  const state = app.state
  if (!state || state.phase !== "question" || !state.current) return
  if (state.current.playerId !== app.playerId) return
  if (!Number.isInteger(choice) || choice < 0 || choice > 3) return
  if (app.role === "host") {
    setHostState(
      answerQuestion(state, {
        playerId: app.playerId,
        qid: state.current.qid,
        choice,
        now: Date.now(),
      }),
    )
    return
  }
  if (app.pendingChoice !== null) return
  if (!app.connected) {
    toast("Нет связи с комнатой — переподключаемся…")
    return
  }
  app.pendingChoice = choice
  if (!publishAction({ type: "answer", qid: state.current.qid, choice })) {
    app.pendingChoice = null
    toast("Не удалось отправить ответ. Попробуйте ещё раз.")
    renderApp()
    return
  }
  window.clearTimeout(app.pendingTimer)
  app.pendingTimer = window.setTimeout(() => {
    if (app.pendingChoice === null) return
    app.pendingChoice = null
    toast("Ответ пока не дошёл. Попробуйте отправить его ещё раз.")
    renderApp()
  }, PENDING_TIMEOUT_MS)
  renderApp()
}

function submitJoin(name) {
  const clean = normalizeName(name)
  if (!clean) return
  if (!app.state || !isValidState(app.state)) {
    toast("Комната ещё не готова — попробуйте через секунду.")
    return
  }
  if (app.state.phase === "finished") {
    app.joinError = "Игра уже завершена. Попросите ведущего начать новую игру."
    renderJoinForm(app.joinError)
    return
  }
  if (!app.playerId) {
    app.playerId = `p${randomId(9)}`
    writePlayerId(app.room, app.playerId)
  }
  if (app.state.players.some((player) => player.id === app.playerId)) {
    renderApp()
    return
  }
  if (!app.connected) {
    const form = dom.root.querySelector('[data-sv-form="join"]')
    showFormError(form, "Нет связи с комнатой — переподключаемся. Попробуйте ещё раз через секунду.")
    return
  }
  app.name = clean
  app.joinDraftName = clean
  app.joining = true
  app.joinError = ""
  writeSession("svoyak:join-name", "")
  renderApp()
  if (!publishAction({ type: "join", playerId: app.playerId, name: clean })) {
    app.joining = false
    renderJoinForm("Не удалось отправить заявку. Попробуйте ещё раз.")
    return
  }
  window.clearTimeout(app.joinTimer)
  app.joinTimer = window.setTimeout(() => {
    if (!app.joining) return
    app.joining = false
    app.joinError = "Не получилось войти: возможно, игра уже началась или ведущий не в сети. Попробуйте ещё раз."
    renderJoinForm(app.joinError)
  }, JOIN_TIMEOUT_MS)
}

/* ───────────────────────────── Общие элементы интерфейса ───────────────────────────── */

function entryConnecting(text = "Подключаемся…") {
  return `<div class="sv-connecting"><span class="sv-spinner" aria-hidden="true"></span><span>${esc(text)}</span></div>`
}

function entryErrorCard(message, { retry = true } = {}) {
  return `<section class="sv-entry sv-entry-single">
    <div class="sv-entry-card sv-entry-card-narrow">
      <p class="sv-eyebrow">Новогодняя викторина</p>
      <h2>Не получилось подключиться</h2>
      <p class="sv-entry-desc">${esc(message)}</p>
      ${retry ? `<button class="sv-btn sv-btn-gold sv-btn-wide" type="button" data-sv-action="retry">Попробовать снова</button>` : ""}
    </div>
  </section>`
}

function renderConnectionError() {
  setReady(true)
  dom.root.innerHTML = entryErrorCard(
    "Не удалось открыть комнату. Проверьте интернет-соединение и попробуйте снова. Если сеть ограничивает внешние подключения, игра не сможет синхронизироваться.",
  )
}

function renderWaiting() {
  setReady(true)
  dom.root.innerHTML = `<section class="sv-entry sv-entry-single">
    <div class="sv-entry-card sv-entry-card-narrow">
      <span class="sv-sticker">Комната ${esc(app.room)}</span>
      <h2>Ждём ведущего…</h2>
      <p class="sv-entry-desc">Как только ведущий создаст игру, здесь появится форма входа с именем. Можно не обновлять страницу — комната откроется сама.</p>
      <div class="sv-connecting" style="min-height:64px;padding:8px 0;border:0;box-shadow:none;background:transparent;justify-content:flex-start">
        <span class="sv-spinner" aria-hidden="true"></span><span>Слушаем комнату</span>
      </div>
      <button class="sv-btn sv-btn-ghost sv-btn-wide" type="button" data-sv-action="retry">Проверить ещё раз</button>
    </div>
  </section>`
}

function renderRoomClosed() {
  setReady(true)
  dom.root.innerHTML = `<section class="sv-entry sv-entry-single">
    <div class="sv-entry-card sv-entry-card-narrow">
      <span class="sv-sticker">Новогодняя викторина</span>
      <p class="sv-eyebrow">Комната закрыта</p>
      <h2>Игра завершена</h2>
      <p class="sv-entry-desc">Ведущий закрыл комнату. Спасибо за игру — возвращайтесь на главную, чтобы создать новую или присоединиться по новой ссылке.</p>
      <a class="sv-btn sv-btn-gold sv-btn-wide" href="newyear-quiz.html">На главную</a>
    </div>
  </section>`
}

function renderHostForm(error = "") {
  setReady(true)
  app.hostFormVisible = true
  dom.root.innerHTML = `<section class="sv-entry sv-entry-single">
    <div class="sv-entry-card sv-entry-card-host sv-entry-card-narrow">
      <span class="sv-sticker">Комната ${esc(app.room)}</span>
      <p class="sv-eyebrow">Ведущий</p>
      <h2>Создайте игру</h2>
      <p class="sv-entry-desc">Введите имя — комната откроется, и вы сможете позвать игроков. Выберите, играть вместе со всеми или только вести игру; режим можно поменять в лобби до старта.</p>
      <form data-sv-form="host-create" novalidate>
        <label class="sv-field">Ваше имя
          <input class="sv-input" name="name" data-sv-name maxlength="24" autocomplete="nickname" placeholder="Например, Дед Мороз" required>
        </label>
        ${hostModeField(app.pendingHostPlays === false ? "host-only" : "play")}
        <p class="sv-form-error" data-sv-error ${error ? "" : "hidden"}>${esc(error)}</p>
        <button class="sv-btn sv-btn-gold sv-btn-wide" type="submit">Создать игру →</button>
      </form>
      <p class="sv-entry-hint">Комната уже существует? Тогда просто введите имя — вы продолжите как ведущий.</p>
    </div>
  </section>`
}

function renderJoinForm(error = "") {
  setReady(true)
  const state = app.state
  const draft = app.joinDraftName || readJoinName()
  dom.root.innerHTML = `<section class="sv-entry sv-entry-single">
    <div class="sv-entry-card sv-entry-card-narrow">
      <span class="sv-sticker">Комната ${esc(app.room)}</span>
      <p class="sv-eyebrow">Игрок</p>
      <h2>Введите имя</h2>
      <p class="sv-entry-desc" data-sv-join-desc>${joinDescriptionHtml(state)}</p>
      <form data-sv-form="join" novalidate>
        <label class="sv-field">Ваше имя
          <input class="sv-input" name="name" data-sv-name maxlength="24" autocomplete="nickname" placeholder="Например, Снегурочка" value="${esc(draft)}" required ${app.joining ? "disabled" : ""}>
        </label>
        <p class="sv-form-error" data-sv-error ${error || app.joinError ? "" : "hidden"}>${esc(error || app.joinError)}</p>
        <button class="sv-btn sv-btn-gold sv-btn-wide" type="submit" ${app.joining ? "disabled" : ""}>${app.joining ? "Входим в игру…" : "Войти в игру →"}</button>
      </form>
      <p class="sv-entry-hint">Если имя уже занято, мы аккуратно добавим к нему цифру.</p>
    </div>
  </section>`
}

function renderLanding() {
  clearConnectionTimers()
  app.role = null
  app.state = null
  setReady(true)
  dom.root.innerHTML = `<section class="sv-entry">
    <div class="sv-entry-head">
      <span class="sv-sticker">🎄 Новый год · Викторина</span>
      <h2>Сыграем в «Новогоднюю викторину»?</h2>
      <p>Ведущий создаёт комнату, игроки входят по ссылке и вводят имена. Ведущий может играть вместе со всеми или только вести игру. Вопросы выбирают по очереди, а когда закрыты все 20, считаем очки и называем победителей.</p>
    </div>
    <div class="sv-entry-grid">
      <form class="sv-entry-card sv-entry-card-host" data-sv-form="create" novalidate>
        <span class="sv-entry-icon" aria-hidden="true">🎅</span>
        <p class="sv-eyebrow">Ведущий</p>
        <h3>Создать игру</h3>
        <p class="sv-entry-desc">Получите комнату и ссылку-приглашение. Выберите, играть вместе со всеми или только вести игру.</p>
        <label class="sv-field">Ваше имя
          <input class="sv-input" name="name" data-sv-name maxlength="24" autocomplete="nickname" placeholder="Например, Дед Мороз" required>
        </label>
        ${hostModeField("play")}
        <p class="sv-form-error" data-sv-error hidden></p>
        <button class="sv-btn sv-btn-gold sv-btn-wide" type="submit">Создать комнату →</button>
      </form>
      <form class="sv-entry-card" data-sv-form="enter" novalidate>
        <span class="sv-entry-icon" aria-hidden="true">🎟️</span>
        <p class="sv-eyebrow">Игрок</p>
        <h3>Присоединиться</h3>
        <p class="sv-entry-desc">Введите код комнаты и имя — или просто откройте ссылку-приглашение от ведущего.</p>
        <label class="sv-field">Код комнаты
          <input class="sv-input" name="code" data-sv-code maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="например, x7k2pq" required>
        </label>
        <label class="sv-field">Ваше имя
          <input class="sv-input" name="name" data-sv-name maxlength="24" autocomplete="nickname" placeholder="Например, Снегурочка" required>
        </label>
        <p class="sv-form-error" data-sv-error hidden></p>
        <button class="sv-btn sv-btn-wide" type="submit">Войти в игру →</button>
        <p class="sv-entry-hint">Или сразу откройте ссылку-приглашение от ведущего.</p>
      </form>
    </div>
    <div class="sv-entry-topics" aria-label="Темы викторины">
      ${CATEGORIES.map((category) => `<span>${category.icon} ${esc(category.title)}</span>`).join("")}
    </div>
  </section>`
}

/* ───────────────────────────── Игровые экраны ───────────────────────────── */

function buildShell(state, inner) {
  const joined = app.role === "host" || state.players.some((player) => player.id === app.playerId)
  const roleText = app.role === "host" ? "Вы ведущий" : joined ? "Вы игрок" : "Вы зритель"
  const exitButton =
    app.role === "host"
      ? '<button class="sv-mini-btn sv-exit-btn" type="button" data-sv-action="close-room">Закрыть комнату</button>'
      : joined
        ? '<button class="sv-mini-btn sv-exit-btn" type="button" data-sv-action="leave">Выйти из комнаты</button>'
        : ""
  return `<div class="sv-shell">
    <div class="sv-topbar">
      <div class="sv-room">
        <span>🎟️ Комната</span>
        <code>${esc(state.room)}</code>
        <button class="sv-mini-btn" type="button" data-sv-action="copy">Пригласить</button>
      </div>
      <div class="sv-topmeta">
        ${exitButton}
        <span class="sv-conn" data-sv-connection>онлайн</span>
        <span class="sv-role">${roleText}</span>
      </div>
    </div>
    <p class="sv-stale" data-sv-stale hidden></p>
    ${inner}
  </div>`
}

function renderApp() {
  if (!dom.root) return
  if (app.role === "host" && !app.hostInitialized) return
  const draft = dom.root.querySelector('[data-sv-form="join"] [data-sv-name]')
  if (draft) app.joinDraftName = draft.value
  const state = app.state
  if (!state) return
  let html = ""
  if (app.role === "player" && !state.players.some((player) => player.id === app.playerId)) {
    if (state.phase === "finished") {
      html = buildShell(state, buildFinal(state, { spectator: true }))
    } else if (updateJoinScreen(state)) {
      // Игрок ещё печатает имя: обновляем только подпись и состояние кнопки,
      // чтобы не потерять фокус, курсор и недописанный текст.
      setReady(true)
      startCountdown()
      updateConnectionUi()
      updateStaleBanner()
      return
    } else {
      html = buildJoinScreen(state)
    }
  } else {
    html = buildShell(state, buildScreen(state))
  }
  dom.root.innerHTML = html
  setReady(true)
  startCountdown()
  updateConnectionUi()
  updateStaleBanner()
}

function buildJoinScreen(state) {
  const draft = app.joinDraftName || readJoinName()
  return `<section class="sv-entry sv-entry-single">
    <div class="sv-entry-card sv-entry-card-narrow">
      <span class="sv-sticker">Комната ${esc(state.room)}</span>
      <p class="sv-eyebrow">Игрок</p>
      <h2>Введите имя</h2>
      <p class="sv-entry-desc" data-sv-join-desc>${joinDescriptionHtml(state)}</p>
      <form data-sv-form="join" novalidate>
        <label class="sv-field">Ваше имя
          <input class="sv-input" name="name" data-sv-name maxlength="24" autocomplete="nickname" placeholder="Например, Снегурочка" value="${esc(draft)}" required ${app.joining ? "disabled" : ""}>
        </label>
        <p class="sv-form-error" data-sv-error ${app.joinError ? "" : "hidden"}>${esc(app.joinError)}</p>
        <button class="sv-btn sv-btn-gold sv-btn-wide" type="submit" ${app.joining ? "disabled" : ""}>${app.joining ? "Входим в игру…" : "Войти в игру →"}</button>
      </form>
      <p class="sv-entry-hint">Если имя уже занято, мы аккуратно добавим к нему цифру.</p>
    </div>
  </section>`
}

function joinDescriptionHtml(state) {
  const hostName = hostNameOf(state)
  const hostRole = hostPlaysOf(state) ? "играет вместе с вами" : "только ведёт игру"
  const running = state.phase !== "lobby"
  return `Ведущий — <strong>${esc(hostName)}</strong> (${hostRole}). ${running ? "Игра уже идёт: вы присоединитесь с нулём очков." : "Скоро начнём — имя появится в лобби и на табло."}`
}

/** Обновляет форму входа на месте, не пересоздавая поле имени. */
function updateJoinScreen(state) {
  const form = dom.root.querySelector('[data-sv-form="join"]')
  if (!form) return false
  const description = form.closest(".sv-entry")?.querySelector("[data-sv-join-desc]")
  if (description) description.innerHTML = joinDescriptionHtml(state)
  const nameInput = form.querySelector("[data-sv-name]")
  if (nameInput) nameInput.disabled = Boolean(app.joining)
  const button = form.querySelector('button[type="submit"]')
  if (button) {
    button.disabled = Boolean(app.joining)
    button.textContent = app.joining ? "Входим в игру…" : "Войти в игру →"
  }
  const error = form.querySelector("[data-sv-error]")
  if (error) {
    error.textContent = app.joinError || ""
    error.hidden = !app.joinError
  }
  return true
}

function buildScreen(state) {
  if (state.phase === "lobby") return buildLobby(state)
  if (state.phase === "board") return buildBoard(state)
  if (state.phase === "question") return buildQuestion(state)
  if (state.phase === "reveal") return buildReveal(state)
  if (state.phase === "finished") return buildFinal(state)
  return ""
}

function buildLobby(state) {
  const isHost = app.role === "host"
  const hostPlays = hostPlaysOf(state)
  const hostName = hostNameOf(state)
  const canStart = state.players.length >= MIN_PLAYERS
  const invite = `${location.origin}${location.pathname}?room=${encodeURIComponent(state.room)}`
  const hostRow = hostPlays
    ? ""
    : `<li class="sv-player-card sv-player-card-hostonly">
        ${avatar({ id: state.hostId, name: hostName }, -1)}
        <div class="sv-player-name"><strong>${esc(hostName)}</strong> <span class="sv-tag">ведущий</span></div>
        <span class="sv-ready">не играет</span>
      </li>`
  const players = state.players.map((player, index) => `<li class="sv-player-card">
      ${avatar(player, index)}
      <div class="sv-player-name"><strong>${esc(player.name)}</strong>${player.id === state.hostId ? ' <span class="sv-tag">ведущий</span>' : ""}</div>
      <span class="sv-ready">готов${player.id === state.hostId ? "" : "!"}</span>
      ${isHost && player.id !== state.hostId ? `<button class="sv-player-remove" type="button" data-sv-action="remove-player" data-player-id="${esc(player.id)}" data-player-name="${esc(player.name)}" title="Убрать игрока из комнаты" aria-label="Убрать игрока ${esc(player.name)}">×</button>` : ""}
    </li>`).join("")
  const modeSwitch = isHost
    ? `<div class="sv-mode-switch" role="group" aria-label="Режим ведущего">
        <button type="button" class="sv-mode-btn ${hostPlays ? "is-active" : ""}" data-sv-action="host-mode" data-mode="play" aria-pressed="${hostPlays}">Играю с вами</button>
        <button type="button" class="sv-mode-btn ${hostPlays ? "" : "is-active"}" data-sv-action="host-mode" data-mode="host-only" aria-pressed="${!hostPlays}">Только веду</button>
      </div>
      <p class="sv-mode-note">${hostPlays ? "Вы в списке игроков и ходите первым." : "Вы не участвуете в раунде: запускаете игру, пропускаете ходы и открываете следующий вопрос."}</p>`
    : ""
  const controls = isHost
    ? `${modeSwitch}
      <div class="sv-actions">
        <button class="sv-btn sv-btn-gold sv-btn-wide" type="button" data-sv-action="start" ${canStart ? "" : "disabled"}>Начать игру →</button>
      </div>
      ${canStart ? "" : `<p class="sv-wait-note">Нужно хотя бы ${MIN_PLAYERS} игрока: позовите ещё одного-двух по ссылке выше.</p>`}`
    : `<p class="sv-wait-note">Ждём, когда ведущий начнёт игру. Можно пока послушать новогоднее настроение 🎄</p>`
  return `<section class="sv-lobby">
    <div class="sv-lobby-head">
      <span class="sv-sticker sv-sticker-gold">Комната открыта</span>
      <h2>Лобби</h2>
      <p>Позовите друзей по ссылке. Когда все в сборе, ведущий нажмёт «Начать игру»: если он играет, первый ход — за ним; если только ведёт — первым выбирает игрок.</p>
      <p class="sv-lobby-hostline">${hostPlays ? `🎮 <strong>${esc(hostName)}</strong> играет вместе с вами` : `🎩 <strong>${esc(hostName)}</strong> только ведёт игру`}</p>
      <div class="sv-invite-row">
        <code class="sv-link" title="${esc(invite)}">${esc(invite)}</code>
        <button class="sv-btn sv-btn-gold" type="button" data-sv-action="copy">Скопировать ссылку</button>
      </div>
    </div>
    <div class="sv-lobby-grid">
      <div class="sv-lobby-players">
        <div class="sv-section-head"><h3>Игроки</h3><span>${state.players.length} / ${MAX_PLAYERS}</span></div>
        <ul class="sv-player-list">${hostRow}${players}</ul>
        ${controls}
      </div>
      <aside class="sv-lobby-rules">
        <h3>Как играть</h3>
        <ol>
          <li>Игроки ходят по очереди. В свой ход выберите тему и стоимость вопроса.</li>
          <li>На ответ — 60 секунд. Верный ответ приносит очки, неверный или пропущенный — не приносит.</li>
          <li>После ответа ход переходит следующему игроку. Вопрос закрывается.</li>
          <li>Когда все 20 вопросов закрыты, игра заканчивается: считаем очки, называем победителей и призёров.</li>
          <li>Если игрок отошёл или пропала связь, ведущий может пропустить его ход или убрать из комнаты. Кнопка «Выйти из комнаты» сразу освобождает место.</li>
        </ol>
        <p class="sv-rule-note">🎄 В колоде четыре темы: Новый год, видеоигры, процедурные алгоритмы и материал лекций. Попадаются вопросы с картинками и музыкой — включите звук!</p>
      </aside>
    </div>
  </section>`
}

function buildScoreboard(state) {
  const canManage = app.role === "host"
  const activeId =
    state.phase === "board"
      ? turnPlayer(state)?.id
      : state.phase === "question" || state.phase === "reveal"
        ? state.current?.playerId
        : ""
  const activeWord =
    state.phase === "board" ? "ходит" : state.phase === "reveal" && state.current?.skipped ? "пропущен" : "отвечает"
  const rows = state.players
    .map((player, index) => `<li class="sv-score-row ${player.id === activeId ? "is-active" : ""}">
      ${avatar(player, index)}
      <div class="sv-score-name"><strong>${esc(player.name)}${player.id === state.hostId ? ' <span class="sv-score-host" title="Ведущий" aria-label="Ведущий">★</span>' : ""}</strong>${player.id === activeId ? `<small>${activeWord}</small>` : ""}</div>
      <span class="sv-score-points">${formatScore(player.score)}</span>
      ${canManage && player.id !== state.hostId ? `<button class="sv-score-remove" type="button" data-sv-action="remove-player" data-player-id="${esc(player.id)}" data-player-name="${esc(player.name)}" title="Убрать игрока из комнаты" aria-label="Убрать игрока ${esc(player.name)}">×</button>` : ""}
    </li>`)
    .join("")
  return `<aside class="sv-side" aria-label="Счёт игроков">
    <div class="sv-section-head"><h3>Счёт</h3><span>${state.players.length} игр.</span></div>
    <ol class="sv-scores">${rows}</ol>
  </aside>`
}

function skipNoticeHtml(state) {
  const info = state.lastSkip
  if (!info) return ""
  if (info.kind === "turn") return `<p class="sv-skip-note">Ведущий пропустил ход: ${esc(info.name)}.</p>`
  if (info.kind === "leave") return `<p class="sv-skip-note">Игрок ${esc(info.name)} больше не в комнате — ход перешёл следующему.</p>`
  return ""
}

function buildBoard(state) {
  const isHost = app.role === "host"
  const current = turnPlayer(state)
  const myTurn = current?.id === app.playerId
  const canSelect = myTurn && (app.role === "host" || app.connected)
  const canSkip = isHost && state.players.length > 1 && current && current.id !== state.hostId
  const closed = new Set(state.closed)
  const headers = CATEGORIES.map((category) =>
    `<div class="sv-cat-head sv-tone-${category.tone}" title="${esc(category.title)}"><span class="sv-cat-icon" aria-hidden="true">${category.icon}</span><span>${esc(category.short)}</span></div>`,
  ).join("")
  const cells = VALUES.flatMap((value) =>
    CATEGORIES.map((category) => {
      const qid = `${category.id}-${value}`
      const isClosed = closed.has(qid)
      const enabled = canSelect && !isClosed
      const label = isClosed
        ? `${category.title}, ${value} очков — вопрос уже закрыт`
        : `${category.title}, ${value} очков`
      return `<button type="button" class="sv-cell sv-tone-${category.tone} ${isClosed ? "is-closed" : ""}" data-sv-action="select" data-qid="${qid}" ${enabled ? "" : "disabled"} aria-label="${esc(label)}">
        <span class="sv-cell-value">${isClosed ? "✓" : value}</span>
        <span class="sv-cell-meta">${isClosed ? "закрыт" : "очков"}</span>
      </button>`
    }),
  ).join("")
  const headline = myTurn ? "Ваш ход!" : `Ходит ${esc(current?.name || "игрок")}`
  const hint = myTurn
    ? "Выберите тему и стоимость вопроса. Вопрос откроется всем, а ответить сможете только вы — на это 60 секунд."
    : app.role === "host"
      ? `Ждём, пока ${esc(current?.name || "игрок")} выберет вопрос. Если игрок отошёл или пропала связь — нажмите «Пропустить ход».`
      : `Ждём, пока ${esc(current?.name || "игрок")} выберет вопрос. Потом ход перейдёт к следующему игроку.`
  const boardNote = myTurn
    ? "Закрытые вопросы не возвращаются — каждый вопрос играется один раз."
    : app.role === "host"
      ? "Вы ведёте игру: игроки выбирают вопросы сами. Если кто-то отошёл — «Пропустить ход» или × в счёте."
      : "Поле откроется для выбора, когда очередь дойдёт до вас."
  const skipBtn = canSkip
    ? `<button class="sv-btn sv-btn-dark sv-skip-btn" type="button" data-sv-action="skip" title="Передать ход следующему игроку без выбора вопроса">Пропустить ход →</button>`
    : ""
  return `<section class="sv-play">
    <div class="sv-play-head">
      <div>
        <p class="sv-eyebrow">Ход ${Math.min(state.closed.length + 1, 20)} из 20 · осталось ${remainingQuestions(state)}</p>
        <h2>${headline}</h2>
        <p class="sv-play-hint">${hint}</p>
      </div>
      <div class="sv-head-actions">
        ${skipBtn}
        <div class="sv-clock" aria-label="Очков за вопрос: от 100 до 500">🎁 100–500</div>
      </div>
    </div>
    ${skipNoticeHtml(state)}
    <div class="sv-play-grid">
      <div>
        <div class="sv-board ${myTurn ? "is-my-turn" : ""}" role="group" aria-label="Поле вопросов">
          ${headers}${cells}
        </div>
        <p class="sv-board-note">${boardNote}</p>
      </div>
      ${buildScoreboard(state)}
    </div>
  </section>`
}

function buildMedia(question) {
  const media = question.media
  if (!media) return ""
  if (media.type === "image") {
    const caption = media.caption || "Иллюстрация к вопросу"
    return `<figure class="sv-media sv-media-image">
      <a class="sv-media-zoom" href="${esc(media.src)}" target="_blank" rel="noopener" aria-label="Открыть изображение крупнее">
        <img src="${esc(media.src)}" alt="${esc(media.alt || "")}" decoding="async">
      </a>
      <figcaption>${esc(caption)} · <a href="${esc(media.src)}" target="_blank" rel="noopener">открыть крупнее ↗</a></figcaption>
    </figure>`
  }
  if (media.type === "audio") {
    const playing = app.audioPlaying && app.audioKey === media.melody
    const bars = Array.from({ length: 13 }, () => "<span></span>").join("")
    return `<div class="sv-media sv-media-audio">
      <button type="button" class="sv-audio-btn" data-sv-action="audio" data-melody="${esc(media.melody)}">${playing ? "■ Остановить" : "▶ Послушать мелодию"}</button>
      <span class="sv-wave ${playing ? "is-playing" : ""}" aria-hidden="true">${bars}</span>
      <p class="sv-media-caption">${esc(media.caption || "Послушайте мелодию и выберите ответ.")}</p>
    </div>`
  }
  return ""
}

function optionLetter(index) {
  return "АБВГ"[index] || String(index + 1)
}

function buildQuestion(state) {
  const question = getQuestion(state.current.qid)
  if (!question) return ""
  const category = getCategory(question.category)
  const isHost = app.role === "host"
  const currentPlayer = state.players.find((player) => player.id === state.current.playerId)
  const currentName = currentPlayer?.name || state.current.playerName || "игрок"
  const myTurn = state.current.playerId === app.playerId
  const canAnswer = myTurn && (app.role === "host" || app.connected) && app.pendingChoice === null
  const canSkip = isHost && state.players.length > 1 && state.current.playerId !== state.hostId
  const remaining = Math.max(0, Math.ceil((state.current.deadlineAt - Date.now()) / 1_000))
  const options = question.options
    .map((option, index) => {
      const picked = app.pendingChoice === index
      return `<button type="button" class="sv-option ${picked ? "is-picked" : ""}" data-sv-action="answer" data-choice="${index}" ${canAnswer ? "" : "disabled"}>
        <span class="sv-option-key" aria-hidden="true">${optionLetter(index)}</span>
        <span>${esc(option)}</span>
      </button>`
    })
    .join("")
  const headline = myTurn ? "Ваш вопрос!" : `Отвечает ${esc(currentName)}`
  const status = myTurn
    ? app.pendingChoice !== null
      ? "Отправляем ответ…"
      : "Выберите один вариант. Ответ принимается один раз — не торопитесь."
    : app.role === "host"
      ? "Ждём ответ игрока. Если он отошёл или пропала связь — нажмите «Пропустить ход»."
      : "Ждём ответ. Правильный вариант и разбор появятся сразу после ответа."
  const skipBtn = canSkip
    ? `<button class="sv-btn sv-btn-dark sv-skip-btn" type="button" data-sv-action="skip" title="Закрыть вопрос без очков и передать ход дальше">Пропустить ход →</button>`
    : ""
  return `<section class="sv-play">
    <div class="sv-play-head">
      <div>
        <p class="sv-eyebrow">${esc(category.title)} · ${question.value} очков</p>
        <h2>${headline}</h2>
        <p class="sv-play-hint">${myTurn ? "Это ваш ход. За верный ответ — " + question.value + " очков." : app.role === "host" ? "Игрок отвечает. Если он отошёл или пропала связь — нажмите «Пропустить ход»." : "Ход принадлежит другому игроку — можно тоже подумать над ответом."}</p>
      </div>
      <div class="sv-head-actions">
        ${skipBtn}
        <div class="sv-clock" data-sv-clock><span data-countdown>${remaining}</span> с</div>
      </div>
    </div>
    <div class="sv-play-grid">
      <article class="sv-question">
        <div class="sv-question-top">
          <span class="sv-chip sv-tone-${category.tone}">${category.icon} ${esc(category.title)}</span>
          <span class="sv-value-badge">${question.value} очков</span>
        </div>
        <h3 class="sv-question-text">${esc(question.question)}</h3>
        ${buildMedia(question)}
        <div class="sv-options" role="group" aria-label="Варианты ответа">${options}</div>
        <p class="sv-answer-status" role="status">${status}</p>
      </article>
      ${buildScoreboard(state)}
    </div>
  </section>`
}

function buildReveal(state) {
  const question = getQuestion(state.current.qid)
  if (!question) return ""
  const category = getCategory(question.category)
  const player = state.players.find((item) => item.id === state.current.playerId)
  const playerName = state.current.playerName || player?.name || "Игрок"
  const correct = state.current.correct === true
  const timedOut = state.current.timedOut === true
  const skipped = state.current.skipped === true
  const chosen = state.current.chosen
  const options = question.options
    .map((option, index) => {
      const isCorrect = index === question.correct
      const isWrong = chosen === index && !isCorrect
      const isDim = chosen !== null && chosen !== index && !isCorrect
      const cls = isCorrect ? "is-correct" : isWrong ? "is-wrong" : isDim ? "is-dim" : ""
      return `<button type="button" class="sv-option ${cls}" disabled>
        <span class="sv-option-key" aria-hidden="true">${optionLetter(index)}</span>
        <span>${esc(option)}${isCorrect ? " ✓" : ""}</span>
      </button>`
    })
    .join("")
  const noteTitle = skipped ? "Ход пропущен" : correct ? `+${state.current.gained} очков` : timedOut ? "Время вышло" : "Неверный ответ"
  const noteTail = `${esc(playerName)} — ${skipped ? "без ответа" : correct ? "верно" : timedOut ? "без ответа" : "неверно"}`
  const headline = skipped ? "Ход пропущен" : correct ? "Верно!" : "Не в этот раз"
  const sub = skipped
    ? "Ведущий пропустил ход игрока — вопрос закрыт без очков, а ход переходит дальше."
    : correct
      ? "Отличный ход — очки уходят на счёт игрока."
      : timedOut
        ? "Ответ не успел прийти — вопрос всё равно закрыт."
        : "Ничего страшного: вопрос закрыт, а ход уже переходит дальше."
  const nextControls =
    app.role === "host"
      ? `<div class="sv-actions"><button class="sv-btn sv-btn-gold" type="button" data-sv-action="next">Следующий ход →</button></div>`
      : `<p class="sv-wait-note">Ждём, пока ведущий откроет следующий ход…</p>`
  return `<section class="sv-play">
    <div class="sv-play-head">
      <div>
        <p class="sv-eyebrow">${esc(category.title)} · ${question.value} очков</p>
        <h2>${headline}</h2>
        <p class="sv-play-hint">${sub}</p>
      </div>
      <div class="sv-clock" aria-label="Ответ принят">${skipped ? "→" : correct ? "✓" : "×"}</div>
    </div>
    <div class="sv-play-grid">
      <article class="sv-question">
        <div class="sv-question-top">
          <span class="sv-chip sv-tone-${category.tone}">${category.icon} ${esc(category.title)}</span>
          <span class="sv-value-badge">${question.value} очков</span>
        </div>
        <h3 class="sv-question-text">${esc(question.question)}</h3>
        ${buildMedia(question)}
        <div class="sv-options" role="group" aria-label="Варианты ответа">${options}</div>
        <div class="sv-answer-note ${skipped ? "is-skip" : correct ? "is-ok" : "is-bad"}">
          <strong>${noteTitle}</strong>
          <span>${noteTail}</span>
        </div>
        <div class="sv-explanation">
          <p><strong>Правильный ответ:</strong> ${esc(question.options[question.correct])}.</p>
          <p>${esc(question.explanation)}</p>
        </div>
        ${nextControls}
      </article>
      ${buildScoreboard(state)}
    </div>
  </section>`
}

function medalFor(place) {
  if (place === 1) return "🥇"
  if (place === 2) return "🥈"
  if (place === 3) return "🥉"
  return String(place)
}

function placeLabel(place) {
  return `${place} место`
}

function playersWord(count) {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return "участник"
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "участника"
  return "участников"
}

function buildFinal(state, { spectator = false } = {}) {
  const isHost = app.role === "host"
  const outcome = getOutcome(state.players)
  const { standings, winners, prizeWinners } = outcome
  const lastQuestion = state.last ? getQuestion(state.last.qid) : null
  const winnerTitle = winners.length > 1 ? "Победители" : "Победитель"
  const winnerNames = winners
    .map((player) => `<li>${esc(player.name)} <span>${formatScore(player.score)} очков</span></li>`)
    .join("")
  const prizeRows = prizeWinners
    .map((player) => `<li><span class="sv-prize-place">${placeLabel(player.place)}</span><strong>${esc(player.name)}</strong><span class="sv-prize-score">${formatScore(player.score)}</span></li>`)
    .join("")
  const resultRows = standings
    .map((player, index) => `<li class="sv-result ${player.place <= 3 ? "is-podium" : ""} ${player.place === 1 ? "is-winner" : ""}">
      <span class="sv-result-place" aria-label="${placeLabel(player.place)}">${medalFor(player.place)}</span>
      ${avatar(player, index)}
      <div class="sv-result-name"><strong>${esc(player.name)}${player.id === state.hostId ? ' <span class="sv-tag">ведущий</span>' : ""}</strong></div>
      <span class="sv-result-score">${formatScore(player.score)}<small> очков</small></span>
      ${isHost && player.id !== state.hostId ? `<button class="sv-result-remove" type="button" data-sv-action="remove-player" data-player-id="${esc(player.id)}" data-player-name="${esc(player.name)}" title="Убрать игрока из комнаты" aria-label="Убрать игрока ${esc(player.name)}">×</button>` : ""}
    </li>`)
    .join("")
  const lastBlock =
    lastQuestion && state.last
      ? `<p class="sv-last-result"><strong>Последний вопрос:</strong> ${esc(lastQuestion.question)} — ${state.last.skipped ? "ход пропущен" : state.last.correct ? "верно" : "неверно"}; правильный ответ: ${esc(lastQuestion.options[lastQuestion.correct])}.</p>`
      : ""
  let controls = ""
  if (isHost) {
    controls = `<div class="sv-actions">
      <button class="sv-btn sv-btn-gold" type="button" data-sv-action="restart">Сыграть ещё</button>
      <a class="sv-btn sv-btn-dark" href="newyear-quiz.html">Новая комната</a>
    </div>`
  } else {
    controls = `<p class="sv-wait-note">${spectator ? "Игра уже завершена. Попросите ведущего начать новую игру." : "Ждём решения ведущего: он может запустить ещё один раунд с теми же игроками."}</p>`
  }
  return `<section class="sv-final">
    <div class="sv-final-head">
      <img class="sv-final-mascot" src="assets/brand/voxel/trophy_winner.webp" alt="" aria-hidden="true">
      <span class="sv-sticker sv-sticker-gold">🎉 Игра окончена</span>
      <h2>Все 20 вопросов закрыты!</h2>
      <p>${spectator ? "Вот чем закончилась партия." : "Считаем очки и чествуем победителей. Спасибо за праздничное настроение!"}</p>
    </div>
    ${lastBlock}
    <div class="sv-outcome-grid">
      <div class="sv-outcome-card sv-outcome-winners">
        <p class="sv-outcome-label">${winnerTitle}</p>
        <ul class="sv-outcome-names">${winnerNames}</ul>
      </div>
      <div class="sv-outcome-card">
        <p class="sv-outcome-label">Призёры</p>
        <ul class="sv-prize-list">${prizeRows}</ul>
      </div>
    </div>
    <div class="sv-results-card">
      <div class="sv-section-head"><h3>Топ игроков</h3><span>${standings.length} ${playersWord(standings.length)}</span></div>
      <ol class="sv-results">${resultRows}</ol>
    </div>
    ${controls}
  </section>`
}

/* ───────────────────────────── Таймер и статусы ───────────────────────────── */

function startCountdown() {
  window.clearInterval(app.countdownTimer)
  app.countdownTimer = 0
  const state = app.state
  if (!state || state.phase !== "question" || !state.current) return
  const deadlineAt = state.current.deadlineAt
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1_000))
    const node = dom.root.querySelector("[data-countdown]")
    if (node) node.textContent = String(remaining)
    const clock = node?.closest(".sv-clock")
    if (clock) clock.classList.toggle("is-urgent", remaining <= 10)
    if (remaining <= 0) {
      window.clearInterval(app.countdownTimer)
      app.countdownTimer = 0
    }
  }
  tick()
  app.countdownTimer = window.setInterval(tick, 250)
}

function updateConnectionUi() {
  if (!dom.root) return
  for (const node of dom.root.querySelectorAll("[data-sv-connection]")) {
    if (app.connected) {
      node.textContent = "онлайн"
      node.classList.remove("is-offline")
    } else {
      node.textContent = app.client ? "переподключение…" : "подключение…"
      node.classList.add("is-offline")
    }
  }
}

function updateStaleBanner() {
  if (!dom.root) return
  const node = dom.root.querySelector("[data-sv-stale]")
  if (!node) return
  let message = ""
  if (app.role === "player" && app.state) {
    if (!app.connected) message = "Связь с комнатой потеряна — переподключаемся…"
    else if (app.state.phase !== "finished" && Date.now() - (app.state.updatedAt || 0) > HOST_STALE_MS) {
      message = "Ведущий не в сети — ждём подключения. Игра продолжится с того же места."
    }
  } else if (app.role === "host" && !app.connected) {
    message = "Связь с комнатой потеряна — переподключаемся. Ваши ходы сохранятся и отправятся игрокам после восстановления связи."
  }
  node.textContent = message
  node.hidden = !message
}

boot()

// Небольшой отладочный доступ: помогает проверить таймаут и состояние комнаты.
window.__svoyak = {
  get room() { return app.room },
  get role() { return app.role },
  get connected() { return app.connected },
  get playerId() { return app.playerId },
  get state() { return app.state ? JSON.parse(JSON.stringify(app.state)) : null },
  timeoutNow() {
    if (app.role === "host" && app.state?.phase === "question" && app.state.current) {
      setHostState(timeoutQuestion(app.state, { now: Date.now() }))
    }
  },
}
