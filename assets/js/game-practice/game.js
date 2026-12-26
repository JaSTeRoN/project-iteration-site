import {
  HUD,
  PLATFORMER,
  PLATFORMER_LEVEL,
  PUZZLE,
  RUNNER,
  clamp,
  formatTime,
  platformAt,
} from "./core.js"

const SPRITE_FILES = {
  idle_down: "idle_down.webp",
  idle_up: "idle_up.webp",
  idle_right: "idle_right.webp",
  idle_left_1: "idle_left_1.webp",
  walk_right_1: "walk_right_1.webp",
  walk_right_2: "walk_right_2.webp",
  walk_right_3: "walk_right_3.webp",
  walk_right_4: "walk_right_4.webp",
  walk_left_1: "walk_left_1.webp",
  walk_left_2: "walk_left_2.webp",
  walk_left_3: "walk_left_3.webp",
  walk_left_4: "walk_left_4.webp",
  walk_up_1: "walk_up_1.webp",
  walk_up_2: "walk_up_2.webp",
  walk_up_3: "walk_up_3.webp",
  walk_up_4: "walk_up_4.webp",
  walk_down_1: "walk_down_1.webp",
  walk_down_2: "walk_down_2.webp",
  charge_1: "charge_1.webp",
  charge_3: "charge_3.webp",
  charge_5: "charge_5.webp",
  charge_7: "charge_7.webp",
}

const spriteUrl = (file) => new URL(`../../brand/voxel/practice/${file}`, import.meta.url).href

async function loadSprites() {
  const entries = Object.entries(SPRITE_FILES)
  const images = await Promise.all(
    entries.map(
      ([key, file]) =>
        new Promise((resolve) => {
          const image = new Image()
          image.onload = () => resolve([key, image])
          image.onerror = () => resolve([key, null])
          image.src = spriteUrl(file)
        }),
    ),
  )
  return Object.fromEntries(images)
}

function fitCanvas(canvas, ctx, width, height) {
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
  const pixelWidth = Math.round(width * dpr)
  const pixelHeight = Math.round(height * dpr)
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.imageSmoothingEnabled = true
}

function roundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

function drawCharacter(ctx, sprites, key, centerX, footY, size, alpha = 1) {
  const image = sprites[key]
  ctx.save()
  ctx.globalAlpha = alpha
  if (image) {
    // В спрайте персонаж занимает нижние ~96% кадра — ставим его ноги на footY.
    ctx.drawImage(image, centerX - size / 2, footY - size * 0.9625, size, size)
  } else {
    ctx.fillStyle = "#1c5db8"
    roundRect(ctx, centerX - size * 0.32, footY - size * 0.86, size * 0.64, size * 0.86, size * 0.2)
    ctx.fill()
    ctx.fillStyle = "#eaf5ff"
    ctx.beginPath()
    ctx.arc(centerX, footY - size * 0.55, size * 0.1, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

function drawCharge(ctx, sprites, key, centerX, centerY, size, alpha = 1, rotation = 0) {
  const image = sprites[key]
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(centerX, centerY)
  ctx.rotate(rotation)
  if (image) {
    ctx.drawImage(image, -size / 2, -size / 2, size, size)
  } else {
    ctx.fillStyle = "#8de2ff"
    ctx.beginPath()
    ctx.arc(0, 0, size * 0.28, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

function makeStars(count, seed = 7) {
  return Array.from({ length: count }, (_, index) => {
    const a = Math.sin((index + 1) * seed * 12.9898) * 43758.5453
    const b = Math.sin((index + 1) * seed * 78.233) * 12345.6789
    return {
      x: (a - Math.floor(a)) * 960,
      y: (b - Math.floor(b)) * 290,
      r: 0.6 + ((index * 17) % 13) / 10,
      a: 0.3 + ((index * 7) % 10) / 18,
    }
  })
}

const STARS = makeStars(54, 3)
const STARS_2 = makeStars(38, 9)

class SoundKit {
  constructor() {
    this.ctx = null
    this.enabled = true
  }

  unlock() {
    if (!this.enabled) return
    try {
      const AudioCtor = window.AudioContext || window.webkitAudioContext
      if (!AudioCtor) return
      if (!this.ctx) this.ctx = new AudioCtor()
      if (this.ctx.state === "suspended") this.ctx.resume()
    } catch {
      // Звук не критичен для демок.
    }
  }

  setEnabled(value) {
    this.enabled = value
    if (value) {
      this.unlock()
      this.tone({ freq: 660, duration: 0.06, gain: 0.03, type: "sine" })
    }
  }

  tone({ freq = 440, to = null, duration = 0.08, gain = 0.035, type = "sine" } = {}) {
    if (!this.enabled) return
    this.unlock()
    if (!this.ctx) return
    try {
      const now = this.ctx.currentTime
      const osc = this.ctx.createOscillator()
      const amp = this.ctx.createGain()
      osc.type = type
      osc.frequency.setValueAtTime(freq, now)
      if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), now + duration)
      amp.gain.setValueAtTime(0.0001, now)
      amp.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), now + 0.012)
      amp.gain.exponentialRampToValueAtTime(0.0001, now + duration)
      osc.connect(amp)
      amp.connect(this.ctx.destination)
      osc.start(now)
      osc.stop(now + duration + 0.02)
    } catch {
      // Игнорируем ошибки Web Audio.
    }
  }

  chord(notes, duration = 0.16, gain = 0.03) {
    for (const [index, freq] of notes.entries()) {
      window.setTimeout(() => this.tone({ freq, duration, gain, type: "sine" }), index * 55)
    }
  }
}

class BaseGame {
  constructor(panel, { sound, sprites }) {
    this.panel = panel
    this.sound = sound
    this.sprites = sprites
    this.gameId = panel.dataset.game
    this.canvas = panel.querySelector("[data-game-canvas]")
    this.ctx = this.canvas.getContext("2d")
    this.overlay = panel.querySelector("[data-overlay]")
    this.overlayKicker = panel.querySelector("[data-overlay-kicker]")
    this.overlayTitle = panel.querySelector("[data-overlay-title]")
    this.overlayText = panel.querySelector("[data-overlay-text]")
    this.overlayAction = panel.querySelector("[data-overlay-action]")
    this.modeButtons = [...panel.querySelectorAll(".gp-mode-switch [data-mode]")]
    this.mode = "bad"
    this.active = false
    this.running = false
    this.raf = 0
    this.last = 0
    this.clock = 0
    this.attempts = 0
    this.keys = new Set()
    this.pointerDirs = new Set()

    this.canvas.addEventListener("pointerdown", () => {
      this.sound.unlock()
      this.canvas.focus({ preventScroll: true })
    })

    this.modeButtons.forEach((button) => {
      button.addEventListener("click", () => {
        this.sound.unlock()
        this.setMode(button.dataset.mode)
      })
    })

    this.overlayAction?.addEventListener("click", () => {
      this.sound.unlock()
      this.handleOverlayAction(this.overlayAction.dataset.overlayAction)
    })

    panel.querySelectorAll("[data-action='restart']").forEach((button) => {
      button.addEventListener("click", () => {
        this.sound.unlock()
        this.restart()
      })
    })

    panel.querySelectorAll("[data-action='jump']").forEach((button) => {
      button.addEventListener("click", () => {
        this.sound.unlock()
        this.pressJump()
      })
    })

    const dpad = panel.querySelector(`[data-dpad="${this.gameId}"]`)
    if (dpad) {
      dpad.querySelectorAll("[data-dir]").forEach((button) => {
        const dir = button.dataset.dir
        button.addEventListener("pointerdown", (event) => {
          event.preventDefault()
          this.sound.unlock()
          this.onDirDown(dir)
        })
        button.addEventListener("pointerup", () => this.onDirUp(dir))
        button.addEventListener("pointercancel", () => this.onDirUp(dir))
        button.addEventListener("click", (event) => {
          if (event.detail !== 0) return
          this.sound.unlock()
          this.onDirDown(dir)
          this.onDirUp(dir)
        })
      })
      window.addEventListener("pointerup", () => this.clearPointerDirs())
      window.addEventListener("pointercancel", () => this.clearPointerDirs())
    }
  }

  onDirDown() {}
  onDirUp() {}
  onModeChanged() {}
  pressJump() {}
  restart() {}
  resetForActivation() {}
  handleKeyDown() {}
  handleKeyUp() {}

  clearPointerDirs() {
    if (!this.pointerDirs.size) return
    for (const dir of [...this.pointerDirs]) this.onDirUp?.(dir)
    this.pointerDirs.clear()
  }

  clearHeld() {
    this.keys.clear()
    this.clearPointerDirs()
  }

  setMode(mode) {
    if (mode !== "bad" && mode !== "good") return
    this.mode = mode
    this.panel.dataset.mode = mode
    for (const button of this.modeButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode))
    }
    this.onModeChanged()
    this.focusCanvas()
  }

  focusCanvas() {
    if (!this.active) return
    this.canvas.focus({ preventScroll: true })
  }

  setStat(key, value) {
    for (const node of this.panel.querySelectorAll(`[data-stat="${key}"]`)) {
      const next = String(value)
      if (node.textContent !== next) node.textContent = next
    }
  }

  showOverlay({ kicker, title, text, label = "Запустить", action = "start" }) {
    this.overlayKicker.textContent = kicker
    this.overlayTitle.textContent = title
    this.overlayText.textContent = text
    this.overlayAction.textContent = label
    this.overlayAction.dataset.overlayAction = action
    this.overlay.hidden = false
  }

  hideOverlay() {
    this.overlay.hidden = true
  }

  handleOverlayAction() {
    this.startRun?.()
  }

  activate() {
    this.active = true
    this.running = false
    this.attempts = 0
    this.clock = 0
    this.clearHeld()
    this.resetForActivation()
    this.startLoop()
  }

  deactivate() {
    this.active = false
    this.running = false
    this.clearHeld()
    this.stopLoop()
  }

  startLoop() {
    if (this.raf) return
    this.last = performance.now()
    const tick = (now) => {
      if (!this.active) {
        this.raf = 0
        return
      }
      const dt = Math.min(0.045, Math.max(0, (now - this.last) / 1000))
      this.last = now
      this.clock += dt
      if (this.running) this.update(dt)
      this.draw()
      this.raf = window.requestAnimationFrame(tick)
    }
    this.raf = window.requestAnimationFrame(tick)
  }

  stopLoop() {
    if (this.raf) window.cancelAnimationFrame(this.raf)
    this.raf = 0
  }
}

/* ───────────────────────────── Пара 1: Прыгун ───────────────────────────── */

class PlatformerGame extends BaseGame {
  constructor(panel, deps) {
    super(panel, deps)
    this.canStart = true
    this.resetRun()
  }

  resetRun() {
    const L = PLATFORMER_LEVEL
    this.player = { x: L.startX, y: L.groundY - L.playerHeight, vy: 0, grounded: true }
    this.time = 0
    this.cameraX = 0
    this.landLockUntil = 0
    this.leftGroundAt = -Infinity
    this.jumpBufferAt = -Infinity
    this.pendingJumpAt = 0
    this.coyoteValid = false
    this.jumpStartedAt = -Infinity
    this.puffs = []
    this.finished = false
  }

  resetForActivation() {
    this.attempts = 0
    this.resetRun()
    this.running = false
    this.showReady()
  }

  showReady() {
    const bad = this.mode === "bad"
    this.showOverlay({
      kicker: `Пара 01 · ${bad ? "A" : "B"}`,
      title: bad ? "Плохая версия" : "Хорошая версия",
      text: bad
        ? "Прыжок срабатывает только через 0,35 с. Попробуйте пройти уровень: Воксель бежит сам, ваша задача — вовремя прыгать."
        : "Прыжок мгновенный. Coyote time 0,1 с и буфер прыжка 0,1 с прощают промахи. Тот же уровень — почувствуйте разницу.",
      label: "Запустить",
      action: "start",
    })
    this.setStat("mode-chip", bad ? "A · задержка 0,35 с" : "B · без задержки + coyote 0,1 с")
    this.setStat("attempts", "1")
    this.setStat("time", "0,0 с")
  }

  startRun() {
    this.attempts += 1
    this.resetRun()
    this.running = true
    this.hideOverlay()
    this.setStat("attempts", String(this.attempts))
    this.focusCanvas()
    this.sound.unlock()
  }

  restart() {
    this.startRun()
  }

  onModeChanged() {
    this.attempts = 0
    this.resetRun()
    this.running = false
    this.showReady()
  }

  performJump() {
    const L = PLATFORMER_LEVEL
    this.player.vy = L.jumpVelocity
    this.player.grounded = false
    this.pendingJumpAt = 0
    this.jumpBufferAt = -Infinity
    this.coyoteValid = false
    this.leftGroundAt = -Infinity
    this.jumpStartedAt = this.time
    if (PLATFORMER[this.mode].jumpSound) {
      this.sound.tone({ freq: 430, to: 640, duration: 0.09, gain: 0.04, type: "triangle" })
    }
  }

  pressJump() {
    if (!this.active) return
    this.sound.unlock()
    if (!this.running) {
      this.startRun()
      if (!this.running) return
    }
    const now = this.time
    const cfg = PLATFORMER[this.mode]
    if (now < this.landLockUntil) return
    if (cfg.jumpDelay > 0) {
      // A: нажатие на земле сработает только через 0,35 с; в воздухе нажатие теряется.
      if (this.player.grounded && !this.pendingJumpAt) this.pendingJumpAt = now + cfg.jumpDelay
      return
    }
    if (this.player.grounded || (this.coyoteValid && now - this.leftGroundAt <= cfg.coyote && this.player.vy >= 0)) {
      this.performJump()
    } else {
      this.jumpBufferAt = now
    }
  }

  onLand(now) {
    const p = this.player
    const L = PLATFORMER_LEVEL
    const cfg = PLATFORMER[this.mode]
    p.grounded = true
    p.y = L.groundY - L.playerHeight
    p.vy = 0
    this.coyoteValid = false
    this.leftGroundAt = -Infinity
    if (cfg.landingLock > 0) this.landLockUntil = now + cfg.landingLock
    if (cfg.landingFeedback) {
      this.sound.tone({ freq: 170, to: 105, duration: 0.07, gain: 0.032, type: "triangle" })
      this.puffs.push({ x: p.x, age: 0, life: 0.36 })
    }
    if (cfg.jumpBuffer > 0 && now - this.jumpBufferAt <= cfg.jumpBuffer) {
      this.performJump()
    }
  }

  update(dt) {
    const L = PLATFORMER_LEVEL
    const p = this.player
    this.time += dt
    const now = this.time

    if (this.pendingJumpAt && now >= this.pendingJumpAt) {
      this.pendingJumpAt = 0
      if (p.grounded && now >= this.landLockUntil) this.performJump()
    }

    p.x += L.speed * dt
    const previousBottom = p.y + L.playerHeight
    p.vy += L.gravity * dt
    p.y += p.vy * dt
    const bottom = p.y + L.playerHeight
    const segment = platformAt(p.x)

    if (segment && p.vy >= 0 && bottom >= L.groundY && previousBottom <= L.groundY + 26) {
      const wasGrounded = p.grounded
      p.y = L.groundY - L.playerHeight
      p.vy = 0
      if (!wasGrounded) this.onLand(now)
      else p.grounded = true
      this.coyoteValid = false
      this.leftGroundAt = -Infinity
    } else if (p.grounded && segment && p.vy === 0) {
      p.y = L.groundY - L.playerHeight
    } else {
      if (p.grounded) {
        this.leftGroundAt = now
        this.coyoteValid = true
      }
      p.grounded = false
    }

    for (const puff of this.puffs) puff.age += dt
    this.puffs = this.puffs.filter((puff) => puff.age < puff.life)

    const targetCamera = clamp(p.x - L.cameraLead, 0, L.finishX + 140 - L.width)
    this.cameraX += (targetCamera - this.cameraX) * Math.min(1, dt * 9)

    this.setStat("time", `${formatTime(this.time)} с`)
    this.setStat("attempts", String(Math.max(1, this.attempts)))

    if (p.x >= L.finishX && p.grounded) {
      this.finish()
      return
    }
    if (p.y > L.height + 80) this.fail()
  }

  finish() {
    this.running = false
    this.finished = true
    const bad = this.mode === "bad"
    const time = `${formatTime(this.time)} с`
    this.showOverlay({
      kicker: `Пара 01 · ${bad ? "A" : "B"}`,
      title: "Уровень пройден!",
      text: bad
        ? `Воксель финишировал за ${time}, попыток: ${this.attempts}. В A приходилось заранее угадывать момент прыжка: отклик запаздывал на 0,35 с.`
        : `Воксель финишировал за ${time}, попыток: ${this.attempts}. В B управление отвечало сразу, а coyote time и буфер прощали неточности.`,
      label: "Ещё раз",
      action: "retry",
    })
  }

  fail() {
    this.running = false
    const bad = this.mode === "bad"
    this.showOverlay({
      kicker: `Пара 01 · ${bad ? "A" : "B"}`,
      title: "Воксель упал",
      text: bad
        ? "Прыжок сработал через 0,35 с — у края это уже поздно. В A управление не успевает за нажатием."
        : "Даже отзывчивому управлению нужен точный момент. В B нажатие в воздухе не теряется — попробуйте ещё раз.",
      label: "Ещё раз",
      action: "retry",
    })
  }

  handleKeyDown(event) {
    if (!["Space", "ArrowUp", "KeyW"].includes(event.code)) return
    event.preventDefault()
    if (!event.repeat) this.pressJump()
  }

  draw() {
    const ctx = this.ctx
    const L = PLATFORMER_LEVEL
    fitCanvas(this.canvas, ctx, L.width, L.height)
    ctx.clearRect(0, 0, L.width, L.height)

    const sky = ctx.createLinearGradient(0, 0, 0, L.height)
    sky.addColorStop(0, "#07182d")
    sky.addColorStop(0.55, "#123b5b")
    sky.addColorStop(1, "#1d5870")
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, L.width, L.height)

    for (const star of STARS) {
      const sx = (star.x - this.cameraX * 0.12 + L.width * 4) % L.width
      ctx.globalAlpha = star.a
      ctx.fillStyle = "#eaf6ff"
      ctx.beginPath()
      ctx.arc(sx, star.y, star.r, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    // Дальние горы и кристаллы — параллакс.
    const drawMountains = (offset, color, height) => {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(0, L.groundY)
      for (let i = 0; i < 9; i += 1) {
        const peakX = i * 150 - ((offset * 0.18) % 150) - 40
        const h = height + Math.sin(i * 2.1) * 30
        ctx.lineTo(peakX, L.groundY - h)
        ctx.lineTo(peakX + 86, L.groundY)
      }
      ctx.lineTo(L.width, L.groundY)
      ctx.closePath()
      ctx.fill()
    }
    drawMountains(this.cameraX, "#0b2b47", 118)
    drawMountains(this.cameraX * 0.65 + 70, "#0f3855", 76)

    // Дорожка-платформы.
    for (const segment of L.segments) {
      const x = segment.x - this.cameraX
      const w = segment.w
      if (x + w < -10 || x > L.width + 10) continue
      const top = L.groundY
      ctx.fillStyle = "#0b2138"
      ctx.fillRect(x, top, w, L.height - top)
      const rock = ctx.createLinearGradient(0, top, 0, L.height)
      rock.addColorStop(0, "#245b73")
      rock.addColorStop(0.18, "#17435d")
      rock.addColorStop(1, "#0a1d31")
      ctx.fillStyle = rock
      roundRect(ctx, x, top, w, L.height - top, 10)
      ctx.fill()
      ctx.fillStyle = "#8ce1df"
      ctx.fillRect(x + 2, top, w - 4, 4)
      ctx.fillStyle = "rgba(255,255,255,0.08)"
      for (let i = 22; i < w; i += 46) ctx.fillRect(x + i, top + 22 + (i % 3) * 8, 12, 5)
      // Кристаллы на кромке.
      for (let i = 30; i < w - 20; i += 86) {
        ctx.fillStyle = "rgba(125,225,255,0.35)"
        ctx.beginPath()
        ctx.moveTo(x + i, top)
        ctx.lineTo(x + i + 5, top - 11)
        ctx.lineTo(x + i + 10, top)
        ctx.closePath()
        ctx.fill()
      }
    }

    // Финишный портал.
    const finishScreenX = L.finishX - this.cameraX
    if (finishScreenX > -140 && finishScreenX < L.width + 120) {
      const pulse = 0.75 + Math.sin(this.clock * 3) * 0.15
      ctx.save()
      ctx.globalAlpha = 0.8
      const glow = ctx.createRadialGradient(finishScreenX, L.groundY - 70, 4, finishScreenX, L.groundY - 70, 84)
      glow.addColorStop(0, "rgba(125,232,255,0.7)")
      glow.addColorStop(1, "rgba(125,232,255,0)")
      ctx.fillStyle = glow
      ctx.fillRect(finishScreenX - 94, L.groundY - 170, 188, 188)
      ctx.strokeStyle = "#a6f2ff"
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.ellipse(finishScreenX, L.groundY - 72, 25 * pulse, 54 * pulse, 0, 0, Math.PI * 2)
      ctx.stroke()
      ctx.globalAlpha = 0.34
      ctx.fillStyle = "#7de1ff"
      ctx.beginPath()
      ctx.ellipse(finishScreenX, L.groundY - 72, 17 * pulse, 43 * pulse, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
      ctx.fillStyle = "#dff8ff"
      ctx.font = "800 13px Manrope, sans-serif"
      ctx.textAlign = "center"
      ctx.fillText("ФИНИШ", finishScreenX, L.groundY - 146)
    }

    // Пыль при приземлении в B.
    for (const puff of this.puffs) {
      const t = puff.age / puff.life
      const px = puff.x - this.cameraX
      ctx.save()
      ctx.globalAlpha = (1 - t) * 0.75
      ctx.fillStyle = "#d8f7ff"
      for (let i = -1; i <= 1; i += 1) {
        ctx.beginPath()
        ctx.arc(px + i * (10 + t * 18), L.groundY - 4 - t * 13 * Math.abs(i + 1), 3.2 + t * 4, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }

    // Воксель.
    const p = this.player
    const screenX = p.x - this.cameraX
    let spriteKey = "idle_right"
    if (p.grounded) {
      spriteKey = `walk_right_${(Math.floor(this.time * 13) % 4) + 1}`
    } else if (this.pendingJumpAt) {
      spriteKey = "idle_right"
    }
    drawCharacter(ctx, this.sprites, spriteKey, screenX, p.y + L.playerHeight, 86)

    // Лёгкая виньетка.
    const vignette = ctx.createRadialGradient(L.width / 2, L.height / 2, 160, L.width / 2, L.height / 2, 680)
    vignette.addColorStop(0, "rgba(0,0,0,0)")
    vignette.addColorStop(1, "rgba(1,8,15,0.34)")
    ctx.fillStyle = vignette
    ctx.fillRect(0, 0, L.width, L.height)
  }
}

/* ───────────────────────────── Пара 2: Бегун ───────────────────────────── */

class RunnerGame extends BaseGame {
  constructor(panel, deps) {
    super(panel, deps)
    this.canStart = true
    this.resetRun()
  }

  resetRun() {
    const R = RUNNER
    this.player = { y: R.groundY - R.playerHeight, vy: 0, grounded: true }
    this.time = 0
    this.cameraX = R.startX - R.screenX
    this.obstacles = R.obstacles.map((obstacle) => ({ ...obstacle, beeped: false, hit: false }))
    this.dust = []
  }

  resetForActivation() {
    this.attempts = 0
    this.resetRun()
    this.running = false
    this.showReady()
  }

  showReady() {
    const bad = this.mode === "bad"
    this.showOverlay({
      kicker: `Пара 02 · ${bad ? "A" : "B"}`,
      title: bad ? "Плохая версия" : "Хорошая версия",
      text: bad
        ? "Препятствие появляется всего за 0,15 с до столкновения. Ни тени, ни звука. Попробуйте увернуться."
        : "Препятствие видно за 0,8 с: тень, звук и повторяющийся ритм. Тот же маршрут — попробуйте предвидеть.",
      label: "Запустить",
      action: "start",
    })
    this.setStat("mode-chip", bad ? "A · телеграф 0,15 с" : "B · телеграф 0,8 с")
    this.setStat("attempts", "1")
    this.setStat("time", "0,0 с")
  }

  startRun() {
    this.attempts += 1
    this.resetRun()
    this.running = true
    this.hideOverlay()
    this.setStat("attempts", String(this.attempts))
    this.focusCanvas()
    this.sound.unlock()
  }

  restart() {
    this.startRun()
  }

  onModeChanged() {
    this.attempts = 0
    this.resetRun()
    this.running = false
    this.showReady()
  }

  pressJump() {
    if (!this.active) return
    this.sound.unlock()
    if (!this.running) {
      this.startRun()
      if (!this.running) return
    }
    if (!this.player.grounded) return
    this.player.vy = RUNNER.jumpVelocity
    this.player.grounded = false
    this.sound.tone({ freq: 390, to: 560, duration: 0.08, gain: 0.035, type: "triangle" })
  }

  update(dt) {
    const R = RUNNER
    const p = this.player
    const cfg = RUNNER[this.mode]
    this.time += dt
    const playerWorldX = R.startX + R.speed * this.time

    p.vy += R.gravity * dt
    p.y += p.vy * dt
    if (p.y + R.playerHeight >= R.groundY) {
      p.y = R.groundY - R.playerHeight
      p.vy = 0
      p.grounded = true
    } else {
      p.grounded = false
    }

    for (const obstacle of this.obstacles) {
      const timeToImpact = (obstacle.x - playerWorldX) / R.speed
      if (cfg.sound && !obstacle.beeped && timeToImpact <= cfg.telegraph && timeToImpact > 0) {
        obstacle.beeped = true
        this.sound.tone({ freq: 760, duration: 0.07, gain: 0.028, type: "triangle" })
        window.setTimeout(() => {
          if (this.running && this.mode === "good") {
            this.sound.tone({ freq: 760, duration: 0.07, gain: 0.02, type: "triangle" })
          }
        }, 140)
      }
      if (!obstacle.hit && Math.abs(playerWorldX - obstacle.x) < 43) {
        const highEnough = p.y + R.playerHeight <= R.groundY - R.obstacleHeight + 5
        if (!highEnough) {
          obstacle.hit = true
          this.fail(obstacle)
          return
        }
      }
    }

    for (const puff of this.dust) puff.age += dt
    this.dust = this.dust.filter((puff) => puff.age < puff.life)

    this.cameraX = playerWorldX - R.screenX
    this.setStat("time", `${formatTime(this.time)} с`)
    this.setStat("attempts", String(Math.max(1, this.attempts)))

    if (playerWorldX >= R.finishX) this.finish()
  }

  fail(obstacle) {
    this.running = false
    const bad = this.mode === "bad"
    this.dust.push({ x: obstacle.x - this.cameraX, age: 0, life: 0.55 })
    this.showOverlay({
      kicker: `Пара 02 · ${bad ? "A" : "B"}`,
      title: bad ? "Не успел" : "Можно было предвидеть",
      text: bad
        ? "Препятствие появилось за 0,15 с — реакции не хватит. В A ты не мог успеть: игра не дала шанса."
        : "Тень, звук и ритм дали 0,8 с на подготовку. Ты мог предвидеть препятствие — попробуй ещё раз.",
      label: "Ещё раз",
      action: "retry",
    })
  }

  finish() {
    this.running = false
    const bad = this.mode === "bad"
    this.showOverlay({
      kicker: `Пара 02 · ${bad ? "A" : "B"}`,
      title: "Дистанция пройдена!",
      text: bad
        ? `Маршрут пройден за ${formatTime(this.time)} с, попыток: ${this.attempts}. В A с телеграфом 0,15 с это скорее везение, чем навык.`
        : `Маршрут пройден за ${formatTime(this.time)} с, попыток: ${this.attempts}. В B каждое препятствие было видно заранее — ошибки читаются как твои.`,
      label: "Ещё раз",
      action: "retry",
    })
  }

  handleKeyDown(event) {
    if (!["Space", "ArrowUp", "KeyW"].includes(event.code)) return
    event.preventDefault()
    if (!event.repeat) this.pressJump()
  }

  draw() {
    const ctx = this.ctx
    const R = RUNNER
    fitCanvas(this.canvas, ctx, R.width, R.height)
    ctx.clearRect(0, 0, R.width, R.height)

    const sky = ctx.createLinearGradient(0, 0, 0, R.height)
    sky.addColorStop(0, "#071626")
    sky.addColorStop(0.55, "#173d55")
    sky.addColorStop(1, "#3a5963")
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, R.width, R.height)

    for (const star of STARS_2) {
      const sx = (star.x - this.cameraX * 0.08 + R.width * 4) % R.width
      ctx.globalAlpha = star.a * 0.9
      ctx.fillStyle = "#fff2d0"
      ctx.beginPath()
      ctx.arc(sx, star.y, star.r, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    // Дальние холмы и огни.
    ctx.fillStyle = "#0c2b3e"
    ctx.beginPath()
    ctx.moveTo(0, R.groundY)
    for (let i = 0; i <= 10; i += 1) {
      const x = i * 110 - ((this.cameraX * 0.16) % 110)
      ctx.lineTo(x, R.groundY - 70 - Math.sin(i * 1.7) * 30)
      ctx.lineTo(x + 70, R.groundY)
    }
    ctx.lineTo(R.width, R.groundY)
    ctx.closePath()
    ctx.fill()

    // Дорожка.
    const track = ctx.createLinearGradient(0, R.groundY, 0, R.height)
    track.addColorStop(0, "#2c5b64")
    track.addColorStop(0.2, "#1b3d4a")
    track.addColorStop(1, "#0b1c2a")
    ctx.fillStyle = track
    ctx.fillRect(0, R.groundY, R.width, R.height - R.groundY)
    ctx.fillStyle = "#ffd98f"
    ctx.fillRect(0, R.groundY, R.width, 4)

    // Разметка дорожки движется вместе с миром.
    ctx.fillStyle = "rgba(255, 231, 178, 0.16)"
    const stripeOffset = -(this.cameraX % 120)
    for (let x = stripeOffset - 120; x < R.width + 120; x += 120) {
      ctx.fillRect(x + 40, R.groundY + 34, 48, 5)
      ctx.fillRect(x + 8, R.groundY + 78, 12, 3)
    }

    // Финишная арка.
    const finishX = R.finishX - this.cameraX
    if (finishX > -120 && finishX < R.width + 160) {
      ctx.save()
      const glow = ctx.createRadialGradient(finishX, R.groundY - 80, 4, finishX, R.groundY - 80, 95)
      glow.addColorStop(0, "rgba(255, 221, 137, 0.55)")
      glow.addColorStop(1, "rgba(255, 221, 137, 0)")
      ctx.fillStyle = glow
      ctx.fillRect(finishX - 100, R.groundY - 190, 200, 200)
      ctx.strokeStyle = "#ffe3a3"
      ctx.lineWidth = 6
      ctx.beginPath()
      ctx.moveTo(finishX - 38, R.groundY)
      ctx.lineTo(finishX - 38, R.groundY - 108)
      ctx.quadraticCurveTo(finishX, R.groundY - 154, finishX + 38, R.groundY - 108)
      ctx.lineTo(finishX + 38, R.groundY)
      ctx.stroke()
      ctx.fillStyle = "#ffe9bb"
      ctx.font = "800 13px Manrope, sans-serif"
      ctx.textAlign = "center"
      ctx.fillText("ФИНИШ", finishX, R.groundY - 164)
      ctx.restore()
    }

    const cfg = RUNNER[this.mode]
    const playerWorldX = R.startX + R.speed * this.time
    for (const obstacle of this.obstacles) {
      const timeToImpact = (obstacle.x - playerWorldX) / R.speed
      const visible = timeToImpact <= cfg.telegraph && timeToImpact > -0.32
      if (!visible) continue
      const screenX = obstacle.x - this.cameraX
      const bottom = R.groundY
      ctx.save()
      if (cfg.shadow) {
        // Тень-предупреждение и пульсирующий маркер.
        const shadowAlpha = clamp((cfg.telegraph - timeToImpact) / 0.22, 0.35, 1)
        ctx.globalAlpha = shadowAlpha
        ctx.fillStyle = "rgba(3, 12, 22, 0.6)"
        ctx.beginPath()
        ctx.ellipse(screenX, bottom - 3, 36, 8, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.strokeStyle = `rgba(255, 214, 128, ${0.45 + Math.sin(this.clock * 12) * 0.2})`
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.ellipse(screenX, bottom - 3, 44 + Math.sin(this.clock * 9) * 3, 11, 0, 0, Math.PI * 2)
        ctx.stroke()
        ctx.fillStyle = "#ffd98f"
        ctx.beginPath()
        ctx.moveTo(screenX, bottom - 112)
        ctx.lineTo(screenX - 8, bottom - 96)
        ctx.lineTo(screenX + 8, bottom - 96)
        ctx.closePath()
        ctx.fill()
        // Сам объект проявляется заранее и становится плотным к моменту удара.
        ctx.globalAlpha = clamp((cfg.telegraph - timeToImpact) / 0.5, 0.36, 1)
      }
      this.drawObstacle(ctx, screenX, bottom, obstacle.kind)
      ctx.restore()
    }

    // Пыль/искры при столкновении.
    for (const puff of this.dust) {
      const t = puff.age / puff.life
      ctx.save()
      ctx.globalAlpha = (1 - t) * 0.9
      ctx.fillStyle = "#ffd4a3"
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2
        ctx.beginPath()
        ctx.arc(puff.x + Math.cos(a) * (10 + t * 52), R.groundY - 30 - Math.sin(a) * (10 + t * 34), 2.5 + t * 2, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }

    // Воксель.
    const p = this.player
    const runningFrame = (Math.floor(this.time * 13) % 4) + 1
    const spriteKey = p.grounded ? `walk_right_${runningFrame}` : "idle_right"
    drawCharacter(ctx, this.sprites, spriteKey, R.screenX, p.y + R.playerHeight, 86)

    // Лёгкая виньетка.
    const vignette = ctx.createRadialGradient(R.width / 2, R.height / 2, 160, R.width / 2, R.height / 2, 680)
    vignette.addColorStop(0, "rgba(0,0,0,0)")
    vignette.addColorStop(1, "rgba(1,8,15,0.36)")
    ctx.fillStyle = vignette
    ctx.fillRect(0, 0, R.width, R.height)
  }

  drawObstacle(ctx, centerX, groundY, kind) {
    const w = RUNNER.obstacleWidth
    const h = RUNNER.obstacleHeight
    const x = centerX - w / 2
    const y = groundY - h
    if (kind === "crystal") {
      ctx.fillStyle = "#ff9a8a"
      ctx.strokeStyle = "#8f2a37"
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.moveTo(centerX, y - 11)
      ctx.lineTo(centerX + w * 0.42, y + 8)
      ctx.lineTo(centerX + w * 0.26, groundY - 2)
      ctx.lineTo(centerX - w * 0.26, groundY - 2)
      ctx.lineTo(centerX - w * 0.42, y + 8)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = "rgba(255,255,255,0.38)"
      ctx.beginPath()
      ctx.moveTo(centerX, y - 11)
      ctx.lineTo(centerX + w * 0.14, y + 22)
      ctx.lineTo(centerX, groundY - 8)
      ctx.closePath()
      ctx.fill()
    } else {
      const gradient = ctx.createLinearGradient(0, y, 0, groundY)
      gradient.addColorStop(0, "#f5cb75")
      gradient.addColorStop(1, "#bd7638")
      ctx.fillStyle = gradient
      ctx.strokeStyle = "#6f3e22"
      ctx.lineWidth = 2.5
      roundRect(ctx, x, y, w, h, 7)
      ctx.fill()
      ctx.stroke()
      ctx.strokeStyle = "rgba(111, 62, 34, 0.65)"
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(x + 5, y + 6)
      ctx.lineTo(x + w - 5, groundY - 5)
      ctx.moveTo(x + w - 5, y + 6)
      ctx.lineTo(x + 5, groundY - 5)
      ctx.stroke()
    }
  }
}

/* ─────────────────────────── Пара 3: Головоломка ─────────────────────────── */

class PuzzleGame extends BaseGame {
  constructor(panel, deps) {
    super(panel, deps)
    this.canStart = false
    this.resetPuzzle()
  }

  resetPuzzle() {
    this.gx = PUZZLE.start.x
    this.gy = PUZZLE.start.y
    this.from = { x: this.gx, y: this.gy }
    this.to = { x: this.gx, y: this.gy }
    this.moving = false
    this.moveT = 0
    this.moveDuration = 0.15
    this.facing = "right"
    this.moves = 0
    this.gateOpen = false
    this.platePressed = false
    this.solved = false
    this.attempts = 0
  }

  resetForActivation() {
    this.solved = false
    this.resetPuzzle()
    this.running = true
    this.hideOverlay()
    this.clearHeld()
    this.updateStats()
    this.focusCanvas()
  }

  onModeChanged() {
    this.solved = false
    this.resetPuzzle()
    this.running = true
    this.hideOverlay()
    this.clearHeld()
    this.updateStats()
  }

  restart() {
    this.resetPuzzle()
    this.running = true
    this.hideOverlay()
    this.updateStats()
    this.focusCanvas()
  }

  handleOverlayAction(action) {
    if (action === "retry") this.restart()
  }

  updateStats() {
    this.setStat("moves", String(this.moves))
    this.setStat("plate", this.platePressed ? "активна" : "не активна")
    this.setStat("mode-chip", this.mode === "bad" ? "A · 8 строк текста" : "B · обучение уровнем")
  }

  cellCenter(x, y) {
    const cell = 76
    return {
      x: (960 - PUZZLE.cols * cell) / 2 + x * cell + cell / 2,
      y: (480 - PUZZLE.rows * cell) / 2 + y * cell + cell / 2,
    }
  }

  cellKey(x, y) {
    return `${x}:${y}`
  }

  isWall(x, y) {
    if (x < 1 || x >= PUZZLE.cols || y !== PUZZLE.corridorRow) return true
    return false
  }

  pressDir(dir) {
    if (!this.active || !this.running || this.solved || this.moving) return
    const delta = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir]
    if (!delta) return
    const tx = this.gx + delta[0]
    const ty = this.gy + delta[1]
    this.facing = dir
    if (this.isWall(tx, ty)) {
      this.sound.tone({ freq: 140, duration: 0.04, gain: 0.015, type: "triangle" })
      return
    }
    if (tx === PUZZLE.gate.x && ty === PUZZLE.gate.y && !this.gateOpen) {
      this.sound.tone({ freq: 140, duration: 0.05, gain: 0.015, type: "triangle" })
      return
    }
    this.from = { x: this.gx, y: this.gy }
    this.to = { x: tx, y: ty }
    this.gx = tx
    this.gy = ty
    this.moving = true
    this.moveT = 0
    this.moves += 1
    this.sound.tone({ freq: 260, duration: 0.035, gain: 0.014, type: "triangle" })
    this.updateStats()
  }

  onArrive() {
    if (this.gx === PUZZLE.plate.x && this.gy === PUZZLE.plate.y && !this.platePressed) {
      this.platePressed = true
      this.gateOpen = true
      this.sound.chord([520, 660, 820], 0.16, 0.028)
      this.updateStats()
    }
    if (this.gx === PUZZLE.portal.x && this.gy === PUZZLE.portal.y) {
      this.win()
    }
  }

  win() {
    this.solved = true
    this.running = false
    const bad = this.mode === "bad"
    this.showOverlay({
      kicker: `Пара 03 · ${bad ? "A" : "B"}`,
      title: "Правило понято",
      text: bad
        ? `Воксель дошёл до портала за ${this.moves} ходов. В A правило было описано восемью строками до начала — и работало только для тех, кто их прочитал.`
        : `Воксель дошёл до портала за ${this.moves} ходов. В B не было инструкции: шаг вправо, плита и ворота сами объяснили правило. Ошибка была безопасной.`,
      label: "Пройти ещё раз",
      action: "retry",
    })
    this.sound.chord([660, 830, 990], 0.18, 0.03)
  }

  handleKeyDown(event) {
    const map = {
      ArrowUp: "up",
      ArrowDown: "down",
      ArrowLeft: "left",
      ArrowRight: "right",
      KeyW: "up",
      KeyS: "down",
      KeyA: "left",
      KeyD: "right",
    }
    const dir = map[event.code]
    if (!dir) return
    if (!this.running) return
    event.preventDefault()
    this.pressDir(dir)
  }

  onDirDown(dir) {
    this.pressDir(dir)
  }

  onDirUp() {}

  update(dt) {
    if (!this.moving) return
    this.moveT += dt
    if (this.moveT >= this.moveDuration) {
      this.moving = false
      this.onArrive()
    }
  }

  draw() {
    const ctx = this.ctx
    fitCanvas(this.canvas, ctx, 960, 480)
    ctx.clearRect(0, 0, 960, 480)

    const bg = ctx.createLinearGradient(0, 0, 0, 480)
    bg.addColorStop(0, "#071726")
    bg.addColorStop(1, "#0e2a3b")
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, 960, 480)

    for (const star of STARS) {
      ctx.globalAlpha = star.a * 0.5
      ctx.fillStyle = "#c7eaff"
      ctx.beginPath()
      ctx.arc(star.x, star.y * 0.8, star.r * 0.7, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    const cell = 76
    const originX = (960 - PUZZLE.cols * cell) / 2
    const originY = (480 - PUZZLE.rows * cell) / 2
    const time = this.clock

    // Пол и стены комнаты.
    for (let y = 0; y < PUZZLE.rows; y += 1) {
      for (let x = 0; x < PUZZLE.cols; x += 1) {
        const px = originX + x * cell
        const py = originY + y * cell
        const floor = y === PUZZLE.corridorRow && x >= 1
        if (floor) {
          const g = ctx.createLinearGradient(0, py, 0, py + cell)
          g.addColorStop(0, "#18425a")
          g.addColorStop(1, "#102d40")
          ctx.fillStyle = g
          ctx.fillRect(px, py, cell, cell)
          ctx.strokeStyle = "rgba(154, 221, 237, 0.11)"
          ctx.lineWidth = 1
          ctx.strokeRect(px + 4, py + 4, cell - 8, cell - 8)
          ctx.fillStyle = "rgba(125, 225, 255, 0.12)"
          ctx.fillRect(px + 8, py + 6, cell - 16, 2)
        } else {
          ctx.fillStyle = (x + y) % 2 === 0 ? "#122f41" : "#0f2838"
          ctx.fillRect(px, py, cell, cell)
          ctx.strokeStyle = "rgba(146, 205, 225, 0.13)"
          ctx.lineWidth = 1.5
          ctx.strokeRect(px + 3, py + 3, cell - 6, cell - 6)
          ctx.fillStyle = "rgba(255,255,255,0.035)"
          ctx.fillRect(px + 5, py + 5, 8, 2)
        }
      }
    }

    // Внешняя рамка комнаты.
    ctx.strokeStyle = "rgba(132, 228, 255, 0.26)"
    ctx.lineWidth = 2
    ctx.strokeRect(originX - 2, originY - 2, PUZZLE.cols * cell + 4, PUZZLE.rows * cell + 4)

    // Стрелки на полу — только в B.
    if (this.mode === "good") {
      const arrowCells = [
        [1, 2],
        [2, 2],
        [4, 2],
      ]
      arrowCells.forEach(([x, y], index) => {
        const c = this.cellCenter(x, y)
        const pulse = 0.5 + Math.sin(time * 3.4 - index * 0.8) * 0.24
        ctx.save()
        ctx.globalAlpha = this.solved ? 0.2 : pulse
        ctx.strokeStyle = "#ffe2a0"
        ctx.lineWidth = 5
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        ctx.beginPath()
        ctx.moveTo(c.x - 12, c.y - 12)
        ctx.lineTo(c.x + 8, c.y)
        ctx.lineTo(c.x - 12, c.y + 12)
        ctx.stroke()
        ctx.restore()
      })
    }

    // Плита.
    const plate = this.cellCenter(PUZZLE.plate.x, PUZZLE.plate.y)
    const platePulse = 0.75 + Math.sin(time * 4.4) * 0.2
    ctx.save()
    const plateGlow = ctx.createRadialGradient(plate.x, plate.y, 4, plate.x, plate.y, 56)
    plateGlow.addColorStop(0, this.platePressed ? "rgba(145,255,195,0.7)" : "rgba(125,225,255,0.5)")
    plateGlow.addColorStop(1, "rgba(125,225,255,0)")
    ctx.fillStyle = plateGlow
    ctx.fillRect(plate.x - 64, plate.y - 64, 128, 128)
    ctx.fillStyle = this.platePressed ? "#5be3a1" : "#63d4f0"
    ctx.strokeStyle = this.platePressed ? "#dcfff0" : "#d4f8ff"
    ctx.lineWidth = 3
    roundRect(ctx, plate.x - 24, plate.y - 17, 48, 34, 9)
    ctx.fill()
    ctx.globalAlpha = this.platePressed ? 0.9 : platePulse
    ctx.stroke()
    ctx.fillStyle = this.platePressed ? "#0a3b2e" : "#0b3347"
    ctx.beginPath()
    ctx.arc(plate.x, plate.y, 6, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()

    // Ворота.
    const gate = this.cellCenter(PUZZLE.gate.x, PUZZLE.gate.y)
    const gatePulse = 0.55 + Math.sin(time * 4) * 0.15
    ctx.save()
    if (this.gateOpen) {
      ctx.globalAlpha = 0.7
      ctx.fillStyle = "#7de1ff"
      ctx.fillRect(gate.x - 24, gate.y - 34, 5, 68)
      ctx.fillRect(gate.x + 19, gate.y - 34, 5, 68)
      ctx.globalAlpha = 0.22
      ctx.fillStyle = "#7de1ff"
      ctx.fillRect(gate.x - 20, gate.y - 30, 40, 60)
    } else {
      ctx.globalAlpha = 0.85
      ctx.fillStyle = "#dfb573"
      for (let i = -2; i <= 2; i += 1) {
        roundRect(ctx, gate.x + i * 11 - 3, gate.y - 31, 6, 62, 3)
        ctx.fill()
      }
      ctx.fillStyle = "#8df0ff"
      ctx.globalAlpha = gatePulse
      ctx.beginPath()
      ctx.arc(gate.x, gate.y, 7, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()

    // Портал.
    const portal = this.cellCenter(PUZZLE.portal.x, PUZZLE.portal.y)
    ctx.save()
    const portalGlow = ctx.createRadialGradient(portal.x, portal.y, 3, portal.x, portal.y, 58)
    portalGlow.addColorStop(0, "rgba(153, 245, 255, 0.75)")
    portalGlow.addColorStop(1, "rgba(153, 245, 255, 0)")
    ctx.fillStyle = portalGlow
    ctx.fillRect(portal.x - 66, portal.y - 66, 132, 132)
    for (let i = 0; i < 3; i += 1) {
      const t = time * 1.8 + i * 0.9
      ctx.strokeStyle = i === 0 ? "#effdff" : i === 1 ? "#8de2ff" : "#4fb4d8"
      ctx.globalAlpha = 0.55 + Math.sin(t) * 0.24
      ctx.lineWidth = i === 0 ? 3 : 2
      ctx.beginPath()
      ctx.ellipse(portal.x, portal.y, 17 + i * 7 + Math.sin(t) * 2, 25 + i * 6, t * 0.25, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 0.9
    ctx.fillStyle = "#dffcff"
    ctx.beginPath()
    ctx.arc(portal.x, portal.y, 5 + Math.sin(time * 5) * 1.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()

    // Воксель — плавное перемещение между клетками.
    const ease = this.moving ? 1 - Math.pow(1 - Math.min(1, this.moveT / this.moveDuration), 3) : 1
    const fx = this.from.x + (this.to.x - this.from.x) * ease
    const fy = this.from.y + (this.to.y - this.from.y) * ease
    const px = originX + fx * cell + cell / 2
    const py = originY + fy * cell + cell / 2
    let spriteKey = `idle_${this.facing === "left" ? "left_1" : this.facing}`
    if (this.moving) {
      const frames = this.facing === "down" ? 2 : 4
      const frame = (Math.floor(time * 15) % frames) + 1
      spriteKey = `walk_${this.facing}_${frame}`
    }
    drawCharacter(ctx, this.sprites, spriteKey, px, py + 26, 70)

    // Виньетка.
    const vignette = ctx.createRadialGradient(480, 240, 140, 480, 240, 600)
    vignette.addColorStop(0, "rgba(0,0,0,0)")
    vignette.addColorStop(1, "rgba(0,6,12,0.4)")
    ctx.fillStyle = vignette
    ctx.fillRect(0, 0, 960, 480)
  }
}

/* ───────────────────────────── Пара 4: HUD ───────────────────────────── */

class HudGame extends BaseGame {
  constructor(panel, deps) {
    super(panel, deps)
    this.canStart = true
    this.touchDir = null
    this.bursts = []
    this.resetRun()
    this.bindDpad()
  }

  bindDpad() {
    const dpad = this.panel.querySelector('[data-dpad="hud"]')
    if (!dpad) return
    dpad.querySelectorAll("[data-dir]").forEach((button) => {
      const dir = button.dataset.dir
      // Для HUD pointerdown уже обработан базовым классом; здесь — короткий тап с клавиатуры.
      button.addEventListener("click", (event) => {
        if (event.detail !== 0) return
        this.sound.unlock()
        if (!this.running) return
        this.touchDir = dir
        window.setTimeout(() => {
          if (this.touchDir === dir) this.touchDir = null
        }, 150)
      })
    })
  }

  resetRun() {
    this.player = { x: HUD.start.x, y: HUD.start.y }
    this.timeLeft = HUD.duration
    this.collected = 0
    this.sparks = HUD.sparks.map((spark, index) => ({ ...spark, id: index, taken: false }))
    this.facing = "down"
    this.walking = false
    this.bursts = []
    this.touchDir = null
    this.keys.clear()
  }

  resetForActivation() {
    this.attempts = 0
    this.resetRun()
    this.running = false
    this.syncHudMode()
    this.showReady()
  }

  onModeChanged() {
    this.attempts = 0
    this.resetRun()
    this.running = false
    this.syncHudMode()
    this.showReady()
  }

  syncHudMode() {
    for (const node of this.panel.querySelectorAll("[data-hud]")) {
      node.hidden = node.dataset.hud !== this.mode
    }
    this.updateHud()
  }

  showReady() {
    const bad = this.mode === "bad"
    this.showOverlay({
      kicker: `Пара 04 · ${bad ? "A" : "B"}`,
      title: bad ? "Плохая версия" : "Хорошая версия",
      text: bad
        ? "На экране 12 индикаторов. Собери 5 искр за 20 секунд — и попробуй не потерять, что здесь вообще главное."
        : "Одна цель и один ресурс. Собери 5 искр, пока идёт время. Всё остальное — только по контексту.",
      label: "Запустить",
      action: "start",
    })
    this.setStat("mode-chip", bad ? "A · 12 индикаторов" : "B · 2 показателя")
    this.updateHud()
  }

  startRun() {
    this.attempts += 1
    this.resetRun()
    this.running = true
    this.hideOverlay()
    this.syncHudMode()
    this.focusCanvas()
    this.sound.unlock()
  }

  restart() {
    this.startRun()
  }

  handleOverlayAction() {
    this.startRun()
  }

  onDirDown(dir) {
    if (!this.active || !this.running) return
    this.pointerDirs.add(dir)
  }

  onDirUp(dir) {
    this.pointerDirs.delete(dir)
  }

  clearPointerDirs() {
    this.pointerDirs.clear()
  }

  handleKeyDown(event) {
    if (!this.running) return
    const dir = this.dirFromCode(event.code)
    if (!dir) return
    event.preventDefault()
    this.keys.add(dir)
  }

  handleKeyUp(event) {
    const dir = this.dirFromCode(event.code)
    if (dir) this.keys.delete(dir)
  }

  dirFromCode(code) {
    if (code === "ArrowUp" || code === "KeyW") return "up"
    if (code === "ArrowDown" || code === "KeyS") return "down"
    if (code === "ArrowLeft" || code === "KeyA") return "left"
    if (code === "ArrowRight" || code === "KeyD") return "right"
    return null
  }

  updateHud() {
    const set = (key, value) => {
      for (const node of this.panel.querySelectorAll(`[data-hud-value="${key}"]`)) {
        if (node.textContent !== String(value)) node.textContent = String(value)
      }
    }
    set("sparks", `${this.collected} / ${HUD.goal}`)
    set("goal", `${this.collected} / ${HUD.goal}`)
    set("time", `${formatTime(this.timeLeft)} с`)
    set("combo", `x${this.collected}`)
    set("streak", String(this.collected))
    set("bonus", String(this.collected * 10))
    set("rank", this.collected >= 4 ? "A" : this.collected >= 2 ? "B" : "C")
    for (const [index, pip] of [...this.panel.querySelectorAll("[data-hud-pips] i")].entries()) {
      pip.classList.toggle("is-on", index < this.collected)
    }
    const bar = this.panel.querySelector("[data-hud-timebar]")
    if (bar) bar.style.width = `${clamp(this.timeLeft / HUD.duration, 0, 1) * 100}%`
    // A: показываем, что остальные счётчики тоже меняются, но не объясняют цель.
    if (this.mode === "bad") {
      set("combo", `x${this.collected}`)
    }
  }

  update(dt) {
    this.timeLeft = Math.max(0, this.timeLeft - dt)
    const dirs = new Set(this.keys)
    if (this.touchDir) dirs.add(this.touchDir)
    const p = this.player
    let dx = 0
    let dy = 0
    if (dirs.has("left")) dx -= 1
    if (dirs.has("right")) dx += 1
    if (dirs.has("up")) dy -= 1
    if (dirs.has("down")) dy += 1
    this.walking = dx !== 0 || dy !== 0
    if (this.walking) {
      const length = Math.hypot(dx, dy) || 1
      p.x = clamp(p.x + (dx / length) * HUD.speed * dt, HUD.bounds.minX, HUD.bounds.maxX)
      p.y = clamp(p.y + (dy / length) * HUD.speed * dt, HUD.bounds.minY, HUD.bounds.maxY)
      if (Math.abs(dx) >= Math.abs(dy)) this.facing = dx < 0 ? "left" : "right"
      else this.facing = dy < 0 ? "up" : "down"
    }

    for (const spark of this.sparks) {
      if (spark.taken) continue
      if (Math.hypot(p.x - spark.x, p.y - spark.y) < 41) {
        spark.taken = true
        this.collected += 1
        this.bursts.push({ x: spark.x, y: spark.y, age: 0, life: 0.48 })
        this.sound.tone({ freq: 660 + this.collected * 70, to: 980 + this.collected * 60, duration: 0.11, gain: 0.035, type: "sine" })
        if (this.collected >= HUD.goal) {
          this.win()
          return
        }
      }
    }

    for (const burst of this.bursts) burst.age += dt
    this.bursts = this.bursts.filter((burst) => burst.age < burst.life)
    this.updateHud()

    if (this.timeLeft <= 0) this.fail()
  }

  win() {
    this.running = false
    this.updateHud()
    const bad = this.mode === "bad"
    const left = formatTime(this.timeLeft)
    this.showOverlay({
      kicker: `Пара 04 · ${bad ? "A" : "B"}`,
      title: "Цель достигнута!",
      text: bad
        ? `5 искр собраны, осталось ${left} с. В A пришлось помнить, что «Искры» среди двенадцати цифр — это и есть цель.`
        : `5 искр собраны, осталось ${left} с. В B цель и время всегда на виду — глаз сразу понимает, что важно.`,
      label: "Ещё раз",
      action: "retry",
    })
    this.sound.chord([660, 830, 990], 0.16, 0.028)
  }

  fail() {
    this.running = false
    const bad = this.mode === "bad"
    this.showOverlay({
      kicker: `Пара 04 · ${bad ? "A" : "B"}`,
      title: "Время вышло",
      text: bad
        ? "В A легко отвлечься на двенадцать индикаторов и потерять счёт времени. Попробуй ещё раз."
        : "В B время всегда на виду: попробуй ещё раз, собери 5 искр.",
      label: "Ещё раз",
      action: "retry",
    })
  }

  draw() {
    const ctx = this.ctx
    fitCanvas(this.canvas, ctx, 960, 480)
    ctx.clearRect(0, 0, 960, 480)

    const bg = ctx.createRadialGradient(480, 250, 60, 480, 250, 600)
    bg.addColorStop(0, "#164c62")
    bg.addColorStop(0.6, "#0c3048")
    bg.addColorStop(1, "#061626")
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, 960, 480)

    // Сетка поля и плавающие частицы.
    ctx.strokeStyle = "rgba(127, 216, 255, 0.08)"
    ctx.lineWidth = 1
    for (let x = 0; x <= 960; x += 60) {
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, 480)
      ctx.stroke()
    }
    for (let y = 0; y <= 480; y += 60) {
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(960, y)
      ctx.stroke()
    }
    for (const star of STARS) {
      const sx = (star.x + Math.sin(this.clock * 0.4 + star.y) * 8 + 960) % 960
      const sy = (star.y + 90) % 480
      ctx.globalAlpha = star.a * 0.6
      ctx.fillStyle = "#b6e9ff"
      ctx.beginPath()
      ctx.arc(sx, sy, star.r * 0.8, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1

    // Искры.
    for (const spark of this.sparks) {
      if (spark.taken) continue
      const pulse = 0.85 + Math.sin(this.clock * 4 + spark.id * 1.7) * 0.15
      const glow = ctx.createRadialGradient(spark.x, spark.y, 2, spark.x, spark.y, 52)
      glow.addColorStop(0, "rgba(125, 232, 255, 0.62)")
      glow.addColorStop(1, "rgba(125, 232, 255, 0)")
      ctx.fillStyle = glow
      ctx.fillRect(spark.x - 54, spark.y - 54, 108, 108)
      drawCharge(ctx, this.sprites, spark.id % 2 === 0 ? "charge_5" : "charge_1", spark.x, spark.y, 56 * pulse, 1, Math.sin(this.clock * 2 + spark.id) * 0.25)
    }

    // Всплески от сбора.
    for (const burst of this.bursts) {
      const t = burst.age / burst.life
      ctx.save()
      ctx.globalAlpha = 1 - t
      ctx.strokeStyle = "#b9f4ff"
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.arc(burst.x, burst.y, 14 + t * 46, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = "#e6fcff"
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2 + t
        ctx.beginPath()
        ctx.arc(burst.x + Math.cos(a) * (16 + t * 50), burst.y + Math.sin(a) * (16 + t * 50), 2.5, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }

    // Воксель.
    const p = this.player
    let spriteKey = `idle_${this.facing === "left" ? "left_1" : this.facing}`
    if (this.walking) {
      const frames = this.facing === "down" ? 2 : 4
      const frame = (Math.floor(this.clock * 14) % frames) + 1
      spriteKey = `walk_${this.facing}_${frame}`
    }
    const glow = ctx.createRadialGradient(p.x, p.y + 8, 3, p.x, p.y + 8, 60)
    glow.addColorStop(0, "rgba(67, 153, 255, 0.35)")
    glow.addColorStop(1, "rgba(67, 153, 255, 0)")
    ctx.fillStyle = glow
    ctx.fillRect(p.x - 64, p.y - 56, 128, 128)
    drawCharacter(ctx, this.sprites, spriteKey, p.x, p.y + 35, 76)

    const vignette = ctx.createRadialGradient(480, 240, 160, 480, 240, 640)
    vignette.addColorStop(0, "rgba(0,0,0,0)")
    vignette.addColorStop(1, "rgba(0,5,11,0.42)")
    ctx.fillStyle = vignette
    ctx.fillRect(0, 0, 960, 480)
  }
}

/* ───────────────────────────── Лаборатория ───────────────────────────── */

async function boot() {
  const sprites = await loadSprites()
  const sound = new SoundKit()
  const panels = [...document.querySelectorAll(".gp-panel")]
  const games = {}
  for (const panel of panels) {
    const id = panel.dataset.game
    if (id === "platformer") games[id] = new PlatformerGame(panel, { sound, sprites })
    if (id === "runner") games[id] = new RunnerGame(panel, { sound, sprites })
    if (id === "puzzle") games[id] = new PuzzleGame(panel, { sound, sprites })
    if (id === "hud") games[id] = new HudGame(panel, { sound, sprites })
  }

  const tabs = [...document.querySelectorAll('[role="tab"]')]
  const tablist = document.querySelector(".gp-tabs")
  const mapItems = [...document.querySelectorAll("[data-tab-map]")]
  const soundButton = document.querySelector("[data-sound-toggle]")
  let activeId = ""

  function selectTab(id, { focusCanvas = false, focusTab = false } = {}) {
    const nextGame = games[id]
    if (!nextGame) return
    if (activeId && activeId !== id) games[activeId]?.deactivate()
    activeId = id
    for (const tab of tabs) {
      const selected = tab.dataset.tab === id
      tab.setAttribute("aria-selected", String(selected))
      tab.tabIndex = selected ? 0 : -1
    }
    for (const panel of panels) panel.hidden = panel.dataset.game !== id
    for (const item of mapItems) item.classList.toggle("is-active", item.dataset.tabMap === id)
    nextGame.activate()
    if (focusCanvas) nextGame.focusCanvas()
    if (focusTab) tabs.find((tab) => tab.dataset.tab === id)?.focus()
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      selectTab(tab.dataset.tab, { focusCanvas: true })
    })
  }

  tablist.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
    const current = tabs.findIndex((tab) => tab.dataset.tab === activeId)
    let next = current
    if (event.key === "ArrowRight") next = (current + 1) % tabs.length
    if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length
    if (event.key === "Home") next = 0
    if (event.key === "End") next = tabs.length - 1
    event.preventDefault()
    selectTab(tabs[next].dataset.tab, { focusTab: true })
  })

  soundButton.addEventListener("click", () => {
    const next = !sound.enabled
    sound.setEnabled(next)
    soundButton.setAttribute("aria-pressed", String(next))
    soundButton.textContent = next ? "Звук: вкл" : "Звук: выкл"
  })

  window.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return
    if (document.querySelector("dialog[open]")) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return
    if (target?.closest('[role="tab"]')) return
    const interactive = Boolean(target?.closest("button, a"))
    if (event.code === "Space" || event.code === "Enter") {
      if (interactive) return
      const game = games[activeId]
      if (event.code === "Space" && game && !game.running && game.canStart && document.querySelector(".gp-panel:not([hidden])")?.contains(document.activeElement)) {
        event.preventDefault()
        game.startRun()
        return
      }
      game?.handleKeyDown?.(event)
      return
    }
    games[activeId]?.handleKeyDown?.(event)
  })

  window.addEventListener("keyup", (event) => {
    games[activeId]?.handleKeyUp?.(event)
  })

  window.addEventListener("blur", () => {
    for (const game of Object.values(games)) game.clearHeld()
  })

  selectTab("platformer")
  window.__gamePractice = {
    games,
    get active() {
      return activeId
    },
    selectTab,
    sound,
  }
}

boot().catch((error) => {
  console.error("Не удалось запустить игровой полигон:", error)
})
