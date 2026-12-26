import {
  CARD_DECKS,
  CARD_TYPES,
  MQTT_BROKERS,
  ROOM_HEARTBEAT_FAST_MS,
  ROOM_HEARTBEAT_FAST_WINDOW_MS,
  ROOM_HEARTBEAT_MS,
  ROOM_JOIN_WAIT_MS,
  ROOM_STATE_TTL_MS,
  ROOM_TOPIC_PREFIX,
  TYPE_LABELS,
  cardById,
  cardNumber,
  chooseReplacement,
  dailyRoomCode,
  decksForRoom,
  generateRoomCode,
  isValidCards,
  normalizeRoomCode,
  pickInitialCards,
  roomFromSearch,
} from "./core.js"

const CLIENT_KEY = "i8-gd-cards:client"
const SHEET_STORAGE_PREFIX = "iteration8:gd-cards:sheet:"

const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue
    if (key === "class") node.className = value
    else if (key === "text") node.textContent = value
    else if (key === "dataset") Object.assign(node.dataset, value)
    else if (key === "disabled" || key === "hidden" || key === "required") node[key] = Boolean(value)
    else if (key === "value") node.value = value
    else if (value === true) node.setAttribute(key, "")
    else node.setAttribute(key, String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function randomId(length = 10) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
  let value = ""
  for (let index = 0; index < length; index += 1) {
    value += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return value
}

function readSession(key, fallback = "") {
  try {
    return sessionStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

function writeSession(key, value) {
  try {
    if (value === null || value === undefined) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, String(value))
  } catch {
    // Без sessionStorage карточки живут до перезагрузки.
  }
}

function getClientId() {
  const existing = readSession(CLIENT_KEY)
  if (existing) return existing
  const generated = `u${randomId(10)}`
  writeSession(CLIENT_KEY, generated)
  return generated
}

function emptyPickedAt() {
  return { practice: 0, genre: 0, limitation: 0, theme: 0 }
}

function normalizePickedAt(value) {
  const result = emptyPickedAt()
  if (value && typeof value === "object") {
    for (const type of CARD_TYPES) {
      result[type] = Number(value[type]) || 0
    }
  } else if (Number.isFinite(Number(value))) {
    for (const type of CARD_TYPES) result[type] = Number(value)
  }
  return result
}

function normalizeSoftOverride(value) {
  const result = {}
  if (value && typeof value === "object") {
    for (const type of CARD_TYPES) result[type] = value[type] === true
  }
  return result
}

function loadRoomSession(roomCode) {
  const prefix = `i8-gd-cards:${roomCode}:`
  let joinedAt = Number(readSession(`${prefix}joinedAt`, "0"))
  if (!Number.isFinite(joinedAt) || joinedAt <= 0) {
    joinedAt = Date.now()
    writeSession(`${prefix}joinedAt`, joinedAt)
  }
  let cards = null
  let pickedAt = emptyPickedAt()
  let softOverride = {}
  try {
    const parsed = JSON.parse(readSession(`${prefix}cards`, "null"))
    if (isValidCards(parsed)) {
      cards = Object.fromEntries(CARD_TYPES.map((type) => [type, parsed[type]]))
      try {
        pickedAt = normalizePickedAt(JSON.parse(readSession(`${prefix}pickedAt`, "null")))
      } catch {
        pickedAt = emptyPickedAt()
      }
      try {
        softOverride = normalizeSoftOverride(JSON.parse(readSession(`${prefix}softOverride`, "null")))
      } catch {
        softOverride = {}
      }
    }
  } catch {
    cards = null
  }
  return { joinedAt, cards, pickedAt, softOverride }
}

const dom = {
  roombar: $(".gc-roombar"),
  roomDot: $("[data-room-dot]"),
  roomCode: $("[data-room-code]"),
  roomStatus: $("[data-room-status]"),
  copyLink: $("[data-copy-link]"),
  newRoom: $("[data-new-room]"),
  tabs: $$('[role="tab"]'),
  tablist: $(".gc-tabs"),
  tabPanels: $$('[role="tabpanel"]'),
  slotPractice: $('[data-slot="practice"]'),
  miniSlots: {
    genre: $('[data-slot="genre"]'),
    limitation: $('[data-slot="limitation"]'),
    theme: $('[data-slot="theme"]'),
  },
  gotoSheet: $("[data-goto-sheet]"),
  sheetCards: $("[data-sheet-cards]"),
  sheetFields: $$("[data-sheet-field]"),
  sheetStatus: $("[data-sheet-status]"),
  printSheet: $("[data-print-sheet]"),
  clearSheet: $("[data-clear-sheet]"),
  picker: $("[data-picker]"),
  pickerKicker: $("[data-picker-kicker]"),
  pickerTitle: $("[data-picker-title]"),
  pickerHint: $("[data-picker-hint]"),
  pickerGrid: $("[data-picker-grid]"),
  pickerRandom: $("[data-picker-random]"),
  toast: $("[data-toast]"),
}

const app = {
  clientId: getClientId(),
  room: "",
  isDaily: true,
  deckKey: "",
  joinedAt: 0,
  myCards: null,
  myPickedAt: emptyPickedAt(),
  softOverride: {},
  states: new Map(),
  client: null,
  connected: false,
  connectedAt: 0,
  ready: false,
  offline: false,
  lost: false,
  connectSeq: 0,
  topicBase: "",
  myStateTopic: "",
  joinTimer: 0,
  guardTimer: 0,
  heartbeatTimer: 0,
  reconnectTimer: 0,
  reconcileTimer: 0,
  toastTimer: 0,
  pickerType: null,
  sheet: {},
  reconciling: false,
}

function toast(message, duration = 3200) {
  if (!dom.toast) return
  window.clearTimeout(app.toastTimer)
  dom.toast.textContent = message
  dom.toast.hidden = false
  app.toastTimer = window.setTimeout(() => {
    dom.toast.hidden = true
  }, duration)
}

function makeOwnState() {
  return {
    v: 1,
    room: app.room,
    clientId: app.clientId,
    joinedAt: app.joinedAt,
    lastSeen: Date.now(),
    pickedAt: { ...app.myPickedAt },
    softOverride: { ...app.softOverride },
    cards: app.myCards && isValidCards(app.myCards) ? { ...app.myCards } : null,
  }
}

function isStateActive(state) {
  if (!state || !Number.isFinite(state.lastSeen) || !Number.isFinite(state.joinedAt)) return false
  return Date.now() - state.lastSeen <= ROOM_STATE_TTL_MS
}

function activeOtherStates() {
  return [...app.states.values()].filter((state) => state.clientId !== app.clientId && isStateActive(state))
}

function activeOthersWithCards() {
  return activeOtherStates().filter((state) => isValidCards(state.cards))
}

function participantStates() {
  const own = app.states.get(app.clientId)
  return [...(own ? [own] : []), ...activeOtherStates()]
}

function sortedParticipants() {
  return participantStates().sort((a, b) => {
    if (a.joinedAt !== b.joinedAt) return a.joinedAt - b.joinedAt
    return a.clientId.localeCompare(b.clientId)
  })
}

function usedByOthers(type) {
  return new Set(activeOthersWithCards().map((state) => state.cards[type]))
}

function usedByTypeFrom(states) {
  const used = Object.fromEntries(CARD_TYPES.map((type) => [type, new Set()]))
  for (const state of states) {
    if (!isValidCards(state.cards)) continue
    for (const type of CARD_TYPES) used[type].add(state.cards[type])
  }
  return used
}

function persistOwn() {
  const prefix = `i8-gd-cards:${app.room}:`
  if (app.myCards && isValidCards(app.myCards)) {
    writeSession(`${prefix}cards`, JSON.stringify(app.myCards))
    writeSession(`${prefix}pickedAt`, JSON.stringify(app.myPickedAt))
    writeSession(`${prefix}softOverride`, JSON.stringify(app.softOverride))
  }
  writeSession(`${prefix}joinedAt`, app.joinedAt)
}

function publishOwnState() {
  const state = makeOwnState()
  app.states.set(app.clientId, state)
  if (app.client && app.connected) {
    try {
      app.client.publish(app.myStateTopic, JSON.stringify(state), { qos: 1, retain: true })
    } catch {
      // Связь может пропасть между проверкой и публикацией.
    }
  }
}

function afterStatesChanged() {
  renderRoom()
  if (app.pickerType && dom.picker.open) renderPicker()
  if (app.ready && app.connected) scheduleReconcile()
}

function pruneStates() {
  const now = Date.now()
  let changed = false
  for (const [id, state] of app.states) {
    if (id === app.clientId) continue
    if (!state.lastSeen || now - state.lastSeen > ROOM_STATE_TTL_MS) {
      app.states.delete(id)
      changed = true
    }
  }
  if (changed) afterStatesChanged()
}

function setRoomUrl(roomCode, isDaily) {
  const url = new URL(window.location.href)
  if (isDaily) url.searchParams.delete("room")
  else url.searchParams.set("room", roomCode)
  url.hash = ""
  window.history.replaceState(null, "", `${url.pathname}${url.search}`)
}

/* ───────────────────────────── Отрисовка комнаты ───────────────────────────── */

function renderRoom() {
  if (!dom.roombar) return
  const count = app.offline || (!app.connected && app.ready && app.lost) ? 1 : participantStates().length
  dom.roomCode.textContent = app.room || "…"
  dom.roomCode.title = app.isDaily ? "Общая комната на сегодня" : "Комната класса"
  let state = "connecting"
  let status = "Подключаемся…"
  if (app.offline) {
    state = "offline"
    status = "Локальный режим · карточки только у вас"
  } else if (app.connected && app.ready) {
    state = "online"
    status = `Участников: ${Math.max(1, count)} · карточки распределены`
  } else if (app.lost) {
    state = "lost"
    status = "Связь потеряна · карточки остались у вас"
  } else if (app.connected) {
    state = "connecting"
    status = `Подключаемся… участников: ${Math.max(1, count)}`
  }
  dom.roombar.dataset.state = state
  dom.roomStatus.textContent = status
  document.body.dataset.room = app.room
  document.body.dataset.ready = String(app.ready)
  document.body.dataset.online = String(app.connected && app.offline === false)
  document.body.dataset.participants = String(Math.max(1, count))
}

/* ───────────────────────────── Карточки ───────────────────────────── */

function buildTools(type, title) {
  return h(
    "div",
    { class: "gc-card-tools" },
    h(
      "button",
      {
        type: "button",
        class: "gc-btn gc-btn-tool",
        "data-change": type,
        "aria-label": `Заменить карточку «${title}»`,
      },
      "↻ Заменить",
    ),
  )
}

function buildPracticeCard(card) {
  const restrictions = card.restrictions.map((restriction) =>
    h("li", {}, h("span", { class: "gc-letter", "aria-hidden": "true" }, restriction.key), h("span", {}, restriction.text)),
  )
  return h(
    "article",
    {
      class: "gc-card gc-card--practice",
      "data-card-type": "practice",
      "data-card-id": card.id,
      "aria-label": `Карточка практики: ${card.title}`,
    },
    h(
      "header",
      { class: "gc-card-head" },
      h("p", { class: "gc-card-kicker" }, "Практика «Переделай игру»"),
      h("span", { class: "gc-card-num" }, cardNumber(card.number)),
    ),
    h("h2", { class: "gc-card-title" }, card.title),
    card.subtitle ? h("p", { class: "gc-card-sub" }, card.subtitle) : null,
    h(
      "section",
      { class: "gc-card-section" },
      h("h3", {}, "Основной цикл игры"),
      h("p", {}, card.loop),
    ),
    h(
      "section",
      { class: "gc-card-section" },
      h("h3", {}, "Базовое чувство"),
      h("p", {}, h("strong", {}, card.feeling)),
    ),
    h(
      "section",
      { class: "gc-card-section" },
      h("h3", {}, "Три ограничения · выберите одно"),
      h("ul", { class: "gc-restrictions" }, restrictions),
    ),
    h(
      "section",
      { class: "gc-observe" },
      h("h3", {}, "Что наблюдать"),
      h("p", {}, card.observe),
    ),
  )
}

function buildCompactCard(type, card) {
  const label = TYPE_LABELS[type]
  const sub = type === "genre" ? card.en : card.text
  return h(
    "article",
    {
      class: `gc-card gc-card--compact gc-card--${type}`,
      "data-card-type": type,
      "data-card-id": card.id,
      "aria-label": `Карточка: ${label} — ${card.title}`,
    },
    h(
      "header",
      { class: "gc-card-head" },
      h("p", { class: "gc-card-kicker" }, label),
      h("span", { class: "gc-card-num" }, cardNumber(card.number)),
    ),
    h("h2", { class: "gc-card-title" }, card.title),
    type === "genre" ? h("p", { class: "gc-en" }, card.en) : null,
    h("span", { class: "gc-rule", "aria-hidden": "true" }),
    h("p", { class: "gc-desc" }, type === "genre" ? card.text : sub),
  )
}

function loadingBlock() {
  return h(
    "div",
    { class: "gc-wait" },
    h("span", { class: "gc-spinner", "aria-hidden": "true" }),
    h("span", {}, "Получаем карточки…"),
  )
}

function renderPractice() {
  if (!dom.slotPractice) return
  if (!app.ready || !app.myCards || !isValidCards(app.myCards)) {
    dom.slotPractice.replaceChildren(loadingBlock())
    return
  }
  const card = cardById("practice", app.myCards.practice)
  if (!card) {
    dom.slotPractice.replaceChildren(loadingBlock())
    return
  }
  dom.slotPractice.replaceChildren(buildPracticeCard(card), buildTools("practice", card.title))
}

function renderConcept() {
  for (const type of ["genre", "limitation", "theme"]) {
    const slot = dom.miniSlots[type]
    if (!slot) continue
    if (!app.ready || !app.myCards || !isValidCards(app.myCards)) {
      slot.replaceChildren(loadingBlock())
      continue
    }
    const card = cardById(type, app.myCards[type])
    if (!card) {
      slot.replaceChildren(loadingBlock())
      continue
    }
    slot.replaceChildren(buildCompactCard(type, card), buildTools(type, card.title))
  }
}

function renderSheetCards() {
  if (!dom.sheetCards) return
  if (!app.ready || !app.myCards || !isValidCards(app.myCards)) {
    dom.sheetCards.replaceChildren(h("span", { class: "gc-sheet-tag gc-sheet-tag--empty" }, "Получаем карточки…"))
    return
  }
  const tags = ["genre", "limitation", "theme"].map((type) => {
    const card = cardById(type, app.myCards[type])
    if (!card) return null
    return h(
      "span",
      { class: `gc-sheet-tag gc-sheet-tag--${type}` },
      h("b", {}, TYPE_LABELS[type]),
      h("span", {}, card.title),
    )
  })
  dom.sheetCards.replaceChildren(...tags.filter(Boolean))
}

function renderAllCards() {
  renderPractice()
  renderConcept()
  renderSheetCards()
}

/* ───────────────────────────── Выбор карточки ───────────────────────────── */

function pickerHintFor(type) {
  if (type === "practice") {
    return "Занятые другими карточки недоступны: в комнате сохраняется уникальность карточек практики (до шестнадцати участников)."
  }
  return "Карточки, уже взятые другими, отмечены. Их можно выбрать — для колод «Жанр», «Ограничение» и «Тема» действует щадящий режим."
}

function renderPicker() {
  const type = app.pickerType
  if (!type || !app.myCards) return
  const used = usedByOthers(type)
  const deck = decksForRoom(app.deckKey)[type]
  const current = app.myCards[type]
  dom.pickerKicker.textContent = TYPE_LABELS[type]
  dom.pickerTitle.textContent = "Заменить карточку"
  dom.pickerHint.textContent = pickerHintFor(type)
  dom.picker.dataset.type = type

  const options = deck.map((id) => {
    const card = cardById(type, id)
    if (!card) return null
    const isCurrent = id === current
    const isUsed = used.has(id)
    const disabled = type === "practice" && isUsed
    const titleChildren = [h("span", {}, card.title)]
    if (isCurrent) titleChildren.push(h("span", { class: "gc-option-badge" }, "сейчас"))
    if (isUsed && !isCurrent) titleChildren.push(h("span", { class: "gc-option-badge gc-option-badge--used" }, "у другого"))
    const subtitle =
      type === "practice" ? card.loop : type === "genre" ? card.text : card.text
    return h(
      "button",
      {
        type: "button",
        class: `gc-option${isCurrent ? " is-current" : ""}${isUsed && !isCurrent ? " is-used" : ""}`,
        "data-option": id,
        disabled,
        "aria-label": `${isCurrent ? "Сейчас: " : ""}${TYPE_LABELS[type]} — ${card.title}${isUsed && !isCurrent ? " (у другого участника)" : ""}`,
      },
      h("span", { class: "gc-option-num", "aria-hidden": "true" }, String(card.number).padStart(2, "0")),
      h(
        "span",
        { class: "gc-option-copy" },
        h("span", { class: "gc-option-title" }, titleChildren),
        h("span", { class: "gc-option-sub" }, subtitle),
      ),
    )
  })
  dom.pickerGrid.replaceChildren(...options.filter(Boolean))
}

function openPicker(type) {
  if (!app.ready || !app.myCards || !CARD_DECKS[type]) return
  if (app.pickerType === type && dom.picker.open) return
  app.pickerType = type
  renderPicker()
  if (typeof dom.picker.showModal === "function") dom.picker.showModal()
  else dom.picker.setAttribute("open", "")
}

function closePicker() {
  app.pickerType = null
  if (dom.picker.open) dom.picker.close()
  else dom.picker.removeAttribute("open")
}

function pickRandomCard(type) {
  if (!app.myCards) return
  const currentId = app.myCards[type]
  const used = usedByOthers(type)
  const next = chooseReplacement({
    roomCode: app.deckKey,
    type,
    currentId,
    used,
    allowUsed: type !== "practice",
  })
  if (!next) {
    toast(type === "practice" ? "Все свободные карточки практики уже заняты. Оставьте эту или создайте новую комнату." : "Не удалось подобрать другую карточку.")
    return
  }
  changeCard(type, next)
}

function changeCard(type, id) {
  if (!app.ready || !app.myCards || !CARD_DECKS[type]) return
  if (!cardById(type, id)) return
  if (app.myCards[type] === id) {
    closePicker()
    return
  }
  const used = usedByOthers(type)
  if (type === "practice" && used.has(id)) {
    toast("Эта карточка практики уже у другого участника.")
    return
  }
  const wasUsed = used.has(id)
  app.myCards = { ...app.myCards, [type]: id }
  app.myPickedAt = { ...app.myPickedAt, [type]: Date.now() }
  // Для жанра, ограничения и темы занятую карточку выбрать можно,
  // но тогда автоматическая «щадящая» уникализация её уже не трогает.
  app.softOverride = { ...app.softOverride, [type]: type !== "practice" && wasUsed }
  persistOwn()
  publishOwnState()
  closePicker()
  renderAllCards()
  renderRoom()
  if (app.pickerType && dom.picker.open) renderPicker()
  scheduleReconcile()
  toast(wasUsed && type !== "practice" ? "Карточка заменена. Такая же карточка уже есть у другого участника." : "Карточка заменена")
}

/* ───────────────────────────── Онлайн-комната ───────────────────────────── */

function clearTimers() {
  window.clearTimeout(app.joinTimer)
  window.clearTimeout(app.guardTimer)
  window.clearTimeout(app.reconnectTimer)
  window.clearTimeout(app.reconcileTimer)
  window.clearInterval(app.heartbeatTimer)
  app.joinTimer = 0
  app.guardTimer = 0
  app.reconnectTimer = 0
  app.reconcileTimer = 0
  app.heartbeatTimer = 0
  app.connectedAt = 0
  app.reconciling = false
}

function teardownConnection() {
  clearTimers()
  if (app.client) {
    const old = app.client
    app.client = null
    try {
      old.end(true)
    } catch {
      // Клиент уже закрыт.
    }
  }
  app.connected = false
  app.lost = false
}

function connectBroker() {
  if (!window.mqtt) return Promise.resolve(null)
  return new Promise((resolve) => {
    let pending = MQTT_BROKERS.length
    let settled = false
    const clients = []
    const finish = (winner) => {
      if (settled) {
        try {
          winner?.end(true)
        } catch {
          // ignore
        }
        return
      }
      settled = true
      for (const item of clients) {
        window.clearTimeout(item.timer)
        if (item.client !== winner) {
          try {
            item.client.end(true)
          } catch {
            // ignore
          }
        }
      }
      resolve(winner || null)
    }
    for (const url of MQTT_BROKERS) {
      let client
      try {
        client = window.mqtt.connect(url, {
          clientId: `i8gdc_${app.clientId}_${randomId(4)}`,
          clean: true,
          reconnectPeriod: 0,
          connectTimeout: 4000,
          keepalive: 30,
        })
      } catch {
        pending -= 1
        if (pending === 0) finish(null)
        continue
      }
      const entry = { client, timer: 0 }
      clients.push(entry)
      const fail = () => {
        if (settled) return
        window.clearTimeout(entry.timer)
        const position = clients.indexOf(entry)
        if (position >= 0) clients.splice(position, 1)
        try {
          client.end(true)
        } catch {
          // ignore
        }
        pending -= 1
        if (pending <= 0) finish(null)
      }
      entry.timer = window.setTimeout(fail, 4500)
      client.once("connect", () => {
        if (settled) {
          try {
            client.end(true)
          } catch {
            // ignore
          }
          return
        }
        finish(client)
      })
      client.once("error", fail)
      client.once("close", fail)
    }
  })
}

function bindClient(client, seq) {
  client.on("message", (topic, payload) => {
    if (seq !== app.connectSeq) return
    handleStateMessage(topic, payload)
  })
  client.on("error", () => {
    // Ошибка после подключения обрабатывается через close/потерю связи.
  })
  client.on("close", () => {
    if (seq !== app.connectSeq) return
    if (app.offline) return
    app.connected = false
    app.lost = true
    renderRoom()
    if (app.ready) toast("Связь с комнатой потеряна. Карточки остались у вас — переподключаемся…", 4000)
    window.clearTimeout(app.reconnectTimer)
    app.reconnectTimer = window.setTimeout(() => {
      if (seq === app.connectSeq && !app.connected) {
        connectRoom({ code: app.room, isDaily: app.isDaily })
      }
    }, 2200)
  })
}

function handleStateMessage(topic, payload) {
  const prefix = `${app.topicBase}state/`
  if (!topic.startsWith(prefix)) return
  const id = topic.slice(prefix.length)
  if (!id) return
  const text = payload.toString()
  if (!text) {
    if (app.states.delete(id)) afterStatesChanged()
    return
  }
  let state
  try {
    state = JSON.parse(text)
  } catch {
    return
  }
  if (!state || state.v !== 1 || state.room !== app.room || state.clientId !== id) return
  if (!Number.isFinite(state.joinedAt) || !Number.isFinite(state.lastSeen)) return
  if (state.cards && !isValidCards(state.cards)) state.cards = null
  state.pickedAt = normalizePickedAt(state.pickedAt)
  state.softOverride = normalizeSoftOverride(state.softOverride)
  if (id === app.clientId) return
  app.states.set(id, state)
  afterStatesChanged()
}

function goOffline(seq) {
  if (seq !== app.connectSeq) return
  app.offline = true
  teardownConnection()
  app.ready = false
  app.connected = false
  app.lost = false
  app.deckKey = `${app.room}~${app.clientId}`
  if (!app.myCards || !isValidCards(app.myCards)) {
    app.myCards = pickInitialCards(app.deckKey, 0, {})
    const now = Date.now()
    app.myPickedAt = emptyPickedAt()
    for (const type of CARD_TYPES) app.myPickedAt[type] = now
    app.softOverride = {}
  }
  app.ready = true
  app.states.set(app.clientId, makeOwnState())
  persistOwn()
  renderAllCards()
  renderRoom()
  loadSheetForRoom()
  toast("Не удалось подключиться к комнате — карточки выданы локально и не синхронизируются.", 5500)
}

function loadSheetForRoom() {
  app.sheet = { name: "", mechanic: "", feeling: "", hook: "", test: "", authors: "" }
  try {
    const raw = localStorage.getItem(`${SHEET_STORAGE_PREFIX}${app.room}:${app.clientId}`)
    if (raw) {
      const parsed = JSON.parse(raw)
      for (const key of Object.keys(app.sheet)) {
        if (typeof parsed?.[key] === "string") app.sheet[key] = parsed[key]
      }
    }
  } catch {
    // Просто начнём с пустого листа.
  }
  for (const input of dom.sheetFields) {
    const key = input.dataset.sheetField
    input.value = app.sheet[key] || ""
  }
  if (dom.sheetStatus) dom.sheetStatus.textContent = "Поля сохраняются в этом браузере"
  renderSheetCards()
}

function saveSheet() {
  try {
    localStorage.setItem(`${SHEET_STORAGE_PREFIX}${app.room}:${app.clientId}`, JSON.stringify(app.sheet))
    if (dom.sheetStatus) dom.sheetStatus.textContent = "Сохранено в этом браузере"
  } catch {
    if (dom.sheetStatus) dom.sheetStatus.textContent = "Не удалось сохранить — браузер запретил хранилище"
  }
}

function startHeartbeat(seq) {
  window.clearInterval(app.heartbeatTimer)
  app.connectedAt = Date.now()
  const tick = () => {
    if (seq !== app.connectSeq || !app.connected) return
    publishOwnState()
    pruneStates()
    // В первые 15 секунд шлём состояние часто, чтобы одновременный вход
    // быстро сошёлся к уникальному набору; затем переходим на редкий heartbeat.
    if (Date.now() - app.connectedAt > ROOM_HEARTBEAT_FAST_WINDOW_MS) {
      window.clearInterval(app.heartbeatTimer)
      app.heartbeatTimer = window.setInterval(tick, ROOM_HEARTBEAT_MS)
    }
  }
  app.heartbeatTimer = window.setInterval(tick, ROOM_HEARTBEAT_FAST_MS)
}

function finalizeJoin(seq) {
  if (seq !== app.connectSeq || app.ready) return
  window.clearTimeout(app.joinTimer)
  window.clearTimeout(app.guardTimer)
  const others = activeOtherStates()
  const all = sortedParticipants()
  let seat = all.findIndex((state) => state.clientId === app.clientId)
  if (seat < 0) seat = all.length
  if (!app.myCards || !isValidCards(app.myCards)) {
    app.myCards = pickInitialCards(app.room, seat, usedByTypeFrom(others))
    const now = Date.now()
    app.myPickedAt = emptyPickedAt()
    for (const type of CARD_TYPES) app.myPickedAt[type] = now
    app.softOverride = {}
  }
  app.myPickedAt = normalizePickedAt(app.myPickedAt)
  for (const type of CARD_TYPES) {
    if (!app.myPickedAt[type]) app.myPickedAt[type] = Date.now()
  }
  app.ready = true
  app.offline = false
  app.deckKey = app.room
  app.states.set(app.clientId, makeOwnState())
  persistOwn()
  publishOwnState()
  renderAllCards()
  renderRoom()
  loadSheetForRoom()
  scheduleReconcile(450)
}

async function connectRoom(spec) {
  const roomCode = normalizeRoomCode(spec.code) || dailyRoomCode()
  const seq = ++app.connectSeq
  teardownConnection()
  app.offline = false
  app.lost = false
  app.ready = false
  app.room = roomCode
  app.isDaily = Boolean(spec.isDaily) && roomCode === dailyRoomCode()
  app.deckKey = roomCode
  app.states = new Map()
  app.pickerType = null
  if (dom.picker.open) dom.picker.close()
  const session = loadRoomSession(roomCode)
  app.joinedAt = session.joinedAt
  app.myCards = session.cards
  app.myPickedAt = session.pickedAt
  app.softOverride = session.softOverride
  app.topicBase = `${ROOM_TOPIC_PREFIX}${roomCode}/`
  app.myStateTopic = `${app.topicBase}state/${app.clientId}`
  setRoomUrl(roomCode, app.isDaily)
  app.states.set(app.clientId, makeOwnState())
  renderPractice()
  renderConcept()
  renderSheetCards()
  renderRoom()
  loadSheetForRoom()

  const client = await connectBroker()
  if (seq !== app.connectSeq) {
    try {
      client?.end(true)
    } catch {
      // ignore
    }
    return
  }
  if (!client) {
    goOffline(seq)
    return
  }
  app.client = client
  app.connected = true
  app.lost = false
  bindClient(client, seq)

  client.subscribe(`${app.topicBase}state/+`, { qos: 1 }, (error) => {
    if (seq !== app.connectSeq) return
    if (error) {
      goOffline(seq)
      return
    }
    publishOwnState()
    app.joinTimer = window.setTimeout(() => finalizeJoin(seq), ROOM_JOIN_WAIT_MS)
  })

  app.guardTimer = window.setTimeout(() => {
    if (seq !== app.connectSeq || app.ready) return
    if (app.connected) finalizeJoin(seq)
    else goOffline(seq)
  }, ROOM_JOIN_WAIT_MS + 3000)

  startHeartbeat(seq)

  renderRoom()
}

function scheduleReconcile(delay = 140) {
  window.clearTimeout(app.reconcileTimer)
  app.reconcileTimer = window.setTimeout(() => {
    app.reconcileTimer = 0
    reconcileConflicts()
  }, delay)
}

function pickWins(timeA, idA, timeB, idB) {
  if (timeA !== timeB) return timeA < timeB
  return idA < idB
}

/**
 * Уникализация после одновременного входа.
 * Карточки практики защищены строго: проигравший спор всегда получает свободную.
 * Жанр, ограничение и тема тоже подбираются без повторов, пока есть свободные;
 * ручной выбор занятой карточки (softOverride) эта функция не трогает.
 */
function reconcileConflicts() {
  if (!app.ready || !app.myCards || !app.connected || app.reconciling) return
  const others = activeOthersWithCards()
  if (!others.length) return
  const changes = {}
  for (const type of CARD_TYPES) {
    const current = app.myCards[type]
    const conflicts = others.filter((state) => state.cards[type] === current)
    if (!conflicts.length) continue
    if (type !== "practice" && (app.softOverride[type] || conflicts.some((state) => state.softOverride?.[type]))) {
      continue
    }
    const myTime = Number(app.myPickedAt[type]) || 0
    const loses = conflicts.some((state) =>
      pickWins(Number(state.pickedAt?.[type]) || 0, state.clientId, myTime, app.clientId),
    )
    if (!loses) continue
    const used = new Set(others.map((state) => state.cards[type]))
    const replacement = chooseReplacement({
      roomCode: app.deckKey,
      type,
      currentId: current,
      used,
      allowUsed: false,
    })
    if (replacement) changes[type] = replacement
  }
  if (!Object.keys(changes).length) return
  app.reconciling = true
  try {
    const now = Date.now()
    app.myCards = { ...app.myCards, ...changes }
    for (const type of Object.keys(changes)) {
      app.myPickedAt = { ...app.myPickedAt, [type]: now }
      app.softOverride = { ...app.softOverride, [type]: false }
    }
    persistOwn()
    publishOwnState()
    renderAllCards()
    renderRoom()
    if (app.pickerType && dom.picker.open) renderPicker()
    toast("Некоторые карточки уже заняты другими участниками — выбраны свободные.")
    scheduleReconcile(400)
  } finally {
    app.reconciling = false
  }
}

/* ───────────────────────────── Вкладки и лист ───────────────────────────── */

function selectTab(id, { focusTab = false } = {}) {
  const tab = dom.tabs.find((item) => item.dataset.tab === id)
  if (!tab) return
  for (const item of dom.tabs) {
    const selected = item === tab
    item.setAttribute("aria-selected", String(selected))
    item.tabIndex = selected ? 0 : -1
  }
  for (const panel of dom.tabPanels) panel.hidden = panel.dataset.panel !== id
  if (focusTab) tab.focus()
}

function bindUi() {
  dom.tabs.forEach((tab) => {
    tab.addEventListener("click", () => selectTab(tab.dataset.tab))
  })
  dom.tablist?.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
    const current = dom.tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true")
    let next = current
    if (event.key === "ArrowRight") next = (current + 1) % dom.tabs.length
    if (event.key === "ArrowLeft") next = (current - 1 + dom.tabs.length) % dom.tabs.length
    if (event.key === "Home") next = 0
    if (event.key === "End") next = dom.tabs.length - 1
    event.preventDefault()
    selectTab(dom.tabs[next].dataset.tab, { focusTab: true })
  })
  dom.gotoSheet?.addEventListener("click", () => {
    selectTab("sheet")
    dom.tabPanels.find((panel) => panel.dataset.panel === "sheet")?.scrollIntoView({ block: "nearest" })
  })

  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-change]") : null
    if (button) {
      openPicker(button.dataset.change)
    }
  })

  dom.picker.addEventListener("click", (event) => {
    if (event.target === dom.picker) closePicker()
    const option = event.target instanceof Element ? event.target.closest("[data-option]") : null
    if (option && app.pickerType) changeCard(app.pickerType, option.dataset.option)
    if (event.target.closest("[data-picker-close]")) closePicker()
  })
  dom.pickerRandom?.addEventListener("click", () => {
    if (app.pickerType) pickRandomCard(app.pickerType)
  })
  dom.picker.addEventListener("close", () => {
    app.pickerType = null
  })

  dom.copyLink?.addEventListener("click", async () => {
    const url = new URL(window.location.href)
    url.hash = ""
    let copied = false
    try {
      await navigator.clipboard.writeText(url.href)
      copied = true
    } catch {
      try {
        const area = document.createElement("textarea")
        area.value = url.href
        area.setAttribute("readonly", "")
        area.style.position = "fixed"
        area.style.opacity = "0"
        document.body.append(area)
        area.select()
        copied = document.execCommand("copy")
        area.remove()
      } catch {
        copied = false
      }
    }
    dom.copyLink.textContent = copied ? "Ссылка скопирована" : "Пригласить"
    if (copied) {
      toast("Ссылка на комнату скопирована. Отправьте её ученикам.")
      window.setTimeout(() => {
        if (dom.copyLink) dom.copyLink.textContent = "Пригласить"
      }, 2200)
    } else {
      toast(`Скопируйте ссылку из адресной строки: ${url.href}`, 6000)
    }
  })

  dom.newRoom?.addEventListener("click", () => {
    const code = generateRoomCode()
    connectRoom({ code, isDaily: false })
    toast("Создана новая комната. Скопируйте ссылку и отправьте ученикам.")
  })

  for (const input of dom.sheetFields) {
    input.addEventListener("input", () => {
      app.sheet[input.dataset.sheetField] = input.value
      saveSheet()
    })
  }
  dom.printSheet?.addEventListener("click", () => window.print())
  dom.clearSheet?.addEventListener("click", () => {
    if (!window.confirm("Очистить все поля листа концепта?")) return
    app.sheet = { name: "", mechanic: "", feeling: "", hook: "", test: "", authors: "" }
    for (const input of dom.sheetFields) input.value = ""
    saveSheet()
    if (dom.sheetStatus) dom.sheetStatus.textContent = "Лист очищен"
  })
}

/* ───────────────────────────── Запуск ───────────────────────────── */

function boot() {
  bindUi()
  const spec = roomFromSearch(window.location.search)
  connectRoom(spec)

  window.addEventListener("pagehide", () => {
    if (app.client && app.connected) {
      try {
        app.client.publish(app.myStateTopic, "", { qos: 0, retain: true })
      } catch {
        // ignore
      }
    }
  })
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && app.client && app.connected && app.ready) publishOwnState()
  })

  window.__gameCards = {
    get room() { return app.room },
    get ready() { return app.ready },
    get online() { return app.connected && !app.offline },
    get offline() { return app.offline },
    get active() { return $$('[role="tab"]').find((tab) => tab.getAttribute("aria-selected") === "true")?.dataset.tab || "" },
    get myCards() { return app.myCards ? { ...app.myCards } : null },
    get myPickedAt() { return { ...app.myPickedAt } },
    get states() { return [...app.states.values()].map((state) => ({ ...state })) },
    get participants() { return participantStates().map((state) => ({ clientId: state.clientId, joinedAt: state.joinedAt, cards: state.cards })) },
    selectTab,
    newRoom: () => connectRoom({ code: generateRoomCode(), isDaily: false }),
    reconnect: () => connectRoom({ code: app.room, isDaily: app.isDaily }),
    changeCard,
  }
}

boot()
