import { SEASONAL_STORAGE_KEY, isNewYearSeason, seasonToggleLabel } from "./season-core.js"

const EXCLUDED_PAGES = new Set(["admin.html", "schedule-edit.html", "daw-studio.html", "daw-base.html"])
const page = location.pathname.split("/").pop() || "index.html"
const NEW_YEAR_GREETING = "С Новым годом! Пусть новый год принесёт много удачных генераций, смелых идей и интересных проектов."
const HELLO_GREETING = "Привет! Воксель рад тебя видеть."
const ORIGINAL_MASCOT = new URL("../../assets/brand/voxel/waving_hand.webp", import.meta.url).href
const GIFT_MASCOT = new URL("../../assets/brand/voxel/gift_heart.webp", import.meta.url).href
const HAT_URL = new URL("../../assets/brand/christmas/santa-hat.svg", import.meta.url).href

function readPreference() {
  try {
    return localStorage.getItem(SEASONAL_STORAGE_KEY) === "off" ? "off" : "on"
  } catch {
    return "on"
  }
}

function writePreference(enabled) {
  try {
    if (enabled) localStorage.removeItem(SEASONAL_STORAGE_KEY)
    else localStorage.setItem(SEASONAL_STORAGE_KEY, "off")
  } catch {
    // Настройка останется только до перезагрузки.
  }
}

function loadSeasonStyles() {
  if (document.querySelector('link[data-seasonal-css]')) return Promise.resolve()
  return new Promise((resolve) => {
    const link = document.createElement("link")
    link.rel = "stylesheet"
    link.href = new URL("../css/seasonal.css", import.meta.url).href
    link.dataset.seasonalCss = ""
    link.addEventListener("load", resolve, { once: true })
    link.addEventListener("error", resolve, { once: true })
    document.head.append(link)
  })
}

function setupMascot() {
  const button = document.querySelector("[data-mascot-button]")
  if (!button) return
  const image = button.querySelector("[data-mascot-image]")
  const greeting = document.querySelector("[data-mascot-greeting]")
  const greetingText = document.querySelector("[data-mascot-greeting-text]")
  const closeButton = document.querySelector("[data-mascot-greeting-close]")
  if (!image || !greeting || !greetingText) return

  let cheerTimer = 0
  const isWinter = () => document.documentElement.classList.contains("season-winter")

  function updateLabel() {
    button.setAttribute(
      "aria-label",
      isWinter() ? "Воксель — показать новогоднее поздравление" : "Воксель — нажми, чтобы поздороваться",
    )
  }

  function closeGreeting() {
    greeting.hidden = true
    button.setAttribute("aria-expanded", "false")
    image.src = ORIGINAL_MASCOT
    button.classList.remove("is-celebrating")
    updateLabel()
  }

  function openGreeting() {
    const winter = isWinter()
    greetingText.textContent = winter ? NEW_YEAR_GREETING : HELLO_GREETING
    image.src = winter ? GIFT_MASCOT : ORIGINAL_MASCOT
    greeting.hidden = false
    button.setAttribute("aria-expanded", "true")
    button.classList.remove("is-celebrating")
    void button.offsetWidth
    button.classList.add("is-celebrating")
    window.clearTimeout(cheerTimer)
    cheerTimer = window.setTimeout(() => button.classList.remove("is-celebrating"), 900)
    updateLabel()
  }

  button.addEventListener("click", () => {
    if (greeting.hidden) openGreeting()
    else closeGreeting()
  })
  closeButton?.addEventListener("click", closeGreeting)
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !greeting.hidden) closeGreeting()
  })
  document.addEventListener("click", (event) => {
    if (greeting.hidden) return
    if (event.target.closest("[data-mascot-button], [data-mascot-greeting]")) return
    closeGreeting()
  })
  updateLabel()
  return { closeGreeting, updateLabel }
}

function setupSeason() {
  const mascot = setupMascot()
  if (!isNewYearSeason()) return
  let enabled = readPreference() === "on"
  let toggle = null
  let snow = null
  const cardHats = []

  async function startSnow() {
    if (snow || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const canvas = document.createElement("canvas")
    canvas.className = "season-snow-canvas"
    canvas.setAttribute("aria-hidden", "true")
    document.body.append(canvas)
    const state = {
      canvas,
      ctx: canvas.getContext("2d"),
      flakes: [],
      raf: 0,
      width: 0,
      height: 0,
      dpr: 1,
      last: 0,
      onResize: null,
    }
    if (!state.ctx) {
      canvas.remove()
      return
    }
    const random = (min, max) => min + Math.random() * (max - min)
    const recreate = () => {
      state.dpr = Math.min(2, window.devicePixelRatio || 1)
      state.width = window.innerWidth
      state.height = window.innerHeight
      canvas.width = Math.round(state.width * state.dpr)
      canvas.height = Math.round(state.height * state.dpr)
      state.ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0)
      const count = Math.max(18, Math.min(46, Math.round(state.width / 32)))
      state.flakes = Array.from({ length: count }, () => ({
        x: Math.random() * state.width,
        y: Math.random() * state.height,
        r: random(2.1, 5),
        speed: random(0.35, 1.15),
        sway: random(0.15, 0.75),
        phase: Math.random() * Math.PI * 2,
        alpha: random(0.42, 0.94),
        rotation: Math.random() * Math.PI,
        spin: random(-0.0009, 0.0009),
        dot: Math.random() < 0.08,
      }))
    }
    const drawShape = (flake, now) => {
      const ctx = state.ctx
      ctx.globalAlpha = flake.alpha
      if (flake.dot) {
        ctx.fillStyle = "#ffffff"
        ctx.beginPath()
        ctx.arc(flake.x, flake.y, Math.max(0.55, flake.r * 0.7), 0, Math.PI * 2)
        ctx.fill()
        return
      }
      const r = flake.r
      const reach = [
        [0.64, r * 0.26],
        [0.84, r * 0.18],
      ]
      ctx.save()
      ctx.translate(flake.x, flake.y)
      ctx.rotate(flake.rotation + now * flake.spin)
      ctx.strokeStyle = "#ffffff"
      ctx.fillStyle = "#ffffff"
      ctx.lineCap = "round"
      ctx.lineWidth = Math.max(0.85, r * 0.2)
      ctx.beginPath()
      for (let arm = 0; arm < 6; arm += 1) {
        const angle = (arm * Math.PI) / 3
        const dx = Math.cos(angle)
        const dy = Math.sin(angle)
        ctx.moveTo(0, 0)
        ctx.lineTo(dx * r, dy * r)
        for (const [at, branch] of reach) {
          const bx = dx * r * at
          const by = dy * r * at
          for (const side of [-1, 1]) {
            const spread = angle + side * (Math.PI / 3)
            ctx.moveTo(bx, by)
            ctx.lineTo(bx + Math.cos(spread) * branch, by + Math.sin(spread) * branch)
          }
        }
      }
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(0, 0, Math.max(0.65, r * 0.2), 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }
    const draw = (now) => {
      const elapsed = Math.min(34, now - (state.last || now)) / 16.67
      state.last = now
      state.ctx.clearRect(0, 0, state.width, state.height)
      for (const flake of state.flakes) {
        flake.y += flake.speed * elapsed
        flake.x += Math.sin((now / 900) + flake.phase) * flake.sway * elapsed
        if (flake.y > state.height + 8) {
          flake.y = -8
          flake.x = Math.random() * state.width
        }
        if (flake.x < -8) flake.x = state.width + 8
        if (flake.x > state.width + 8) flake.x = -8
        drawShape(flake, now)
      }
      state.ctx.globalAlpha = 1
      state.raf = window.requestAnimationFrame(draw)
    }
    state.onResize = () => {
      recreate()
      state.last = 0
    }
    state.onResize()
    window.addEventListener("resize", state.onResize, { passive: true })
    state.raf = window.requestAnimationFrame(draw)
    snow = state
  }

  function stopSnow() {
    if (!snow) return
    window.cancelAnimationFrame(snow.raf)
    window.removeEventListener("resize", snow.onResize)
    snow.canvas.remove()
    snow = null
  }

  function addCardHats() {
    if (cardHats.length) return
    for (const card of document.querySelectorAll(".section-grid > .card")) {
      const hat = document.createElement("img")
      hat.className = "season-card-hat"
      hat.src = HAT_URL
      hat.alt = ""
      hat.setAttribute("aria-hidden", "true")
      card.classList.add("season-card-hat-host")
      card.append(hat)
      cardHats.push({ card, hat })
    }
  }

  function removeCardHats() {
    for (const { card, hat } of cardHats.splice(0)) {
      hat.remove()
      card.classList.remove("season-card-hat-host")
    }
  }

  function applyTheme(next) {
    enabled = next
    document.documentElement.classList.toggle("season-winter", enabled)
    const hat = document.querySelector("[data-mascot-hat]")
    if (hat) hat.hidden = !enabled
    if (enabled) {
      addCardHats()
      startSnow()
    } else {
      removeCardHats()
      stopSnow()
    }
    mascot?.closeGreeting()
    if (toggle) {
      toggle.textContent = seasonToggleLabel(enabled)
      toggle.title = enabled ? "Отключить снег, шапки и новогоднее оформление" : "Включить новогоднее оформление"
      toggle.setAttribute("aria-pressed", String(enabled))
    }
  }

  function ensureToggle() {
    if (toggle) return
    const footer = document.querySelector(".site-footer")
    if (!footer) return
    toggle = document.createElement("button")
    toggle.type = "button"
    toggle.className = "season-toggle"
    toggle.addEventListener("click", () => {
      const next = !enabled
      writePreference(next)
      applyTheme(next)
    })
    footer.append(toggle)
  }

  ensureToggle()
  loadSeasonStyles().then(() => applyTheme(enabled))
}

if (!EXCLUDED_PAGES.has(page)) setupSeason()
