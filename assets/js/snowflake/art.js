export const PALETTES = [
  { id: "ice", name: "Лёд", primary: "#e4f8ff", secondary: "#8ddcff", accent: "#ffffff", spark: "#bdefff", glow: "#3fb8ff" },
  { id: "aurora", name: "Сияние", primary: "#c8ffe9", secondary: "#77e3cf", accent: "#f2fff9", spark: "#c7a9ff", glow: "#35d6ad" },
  { id: "violet", name: "Фиалка", primary: "#eedfff", secondary: "#bb9cff", accent: "#fff6ff", spark: "#ffb4e7", glow: "#8c6dff" },
  { id: "gold", name: "Золото", primary: "#fff1c2", secondary: "#f3c96c", accent: "#fffbea", spark: "#ffdd91", glow: "#e6a63b" },
  { id: "rose", name: "Роза", primary: "#ffdbe9", secondary: "#ff9dc5", accent: "#fff3f8", spark: "#ffc7a7", glow: "#e95fa2" },
  { id: "emerald", name: "Изумруд", primary: "#c9ffe2", secondary: "#72e3aa", accent: "#f1fff7", spark: "#b0ffdc", glow: "#22b574" },
]

export const STYLES = [
  { id: "classic", name: "Классика" },
  { id: "star", name: "Звезда" },
  { id: "fern", name: "Папоротник" },
  { id: "crystal", name: "Кристалл" },
  { id: "lace", name: "Кружево" },
  { id: "flower", name: "Цветок" },
]

export const TIPS = [
  { id: "diamond", name: "Алмаз" },
  { id: "crystal", name: "Кристалл" },
  { id: "orb", name: "Шар" },
  { id: "star", name: "Звёздочка" },
  { id: "trident", name: "Трезубец" },
]

export const CENTERS = [
  { id: "hex", name: "Шестиугольник" },
  { id: "star", name: "Звезда" },
  { id: "flower", name: "Цветок" },
  { id: "ring", name: "Кольцо" },
  { id: "gem", name: "Самоцвет" },
  { id: "burst", name: "Сияние" },
]

export const DEFAULT_DESIGN = {
  style: "classic",
  arms: 6,
  branches: 2,
  tip: "diamond",
  center: "hex",
  palette: "ice",
  alternate: false,
  sparkle: true,
}

const STYLE_IDS = new Set(STYLES.map((item) => item.id))
const TIP_IDS = new Set(TIPS.map((item) => item.id))
const CENTER_IDS = new Set(CENTERS.map((item) => item.id))
const PALETTE_IDS = new Set(PALETTES.map((item) => item.id))

const BRANCHES = {
  1: [[0.62, 1]],
  2: [
    [0.44, 1],
    [0.7, 0.78],
  ],
  3: [
    [0.33, 0.95],
    [0.52, 0.86],
    [0.7, 0.72],
    [0.86, 0.55],
  ],
}

export function normalizeDesign(value) {
  const source = value && typeof value === "object" ? value : {}
  const branches = Math.max(0, Math.min(3, Math.round(Number(source.branches ?? DEFAULT_DESIGN.branches) || 0)))
  return {
    style: STYLE_IDS.has(source.style) ? source.style : DEFAULT_DESIGN.style,
    arms: Number(source.arms) === 8 ? 8 : 6,
    branches,
    tip: TIP_IDS.has(source.tip) ? source.tip : DEFAULT_DESIGN.tip,
    center: CENTER_IDS.has(source.center) ? source.center : DEFAULT_DESIGN.center,
    palette: PALETTE_IDS.has(source.palette) ? source.palette : DEFAULT_DESIGN.palette,
    alternate: Boolean(source.alternate),
    sparkle: source.sparkle === undefined ? DEFAULT_DESIGN.sparkle : Boolean(source.sparkle),
  }
}

export function isValidDesign(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      STYLE_IDS.has(value.style) &&
      (value.arms === 6 || value.arms === 8) &&
      Number.isInteger(value.branches) &&
      value.branches >= 0 &&
      value.branches <= 3 &&
      TIP_IDS.has(value.tip) &&
      CENTER_IDS.has(value.center) &&
      PALETTE_IDS.has(value.palette) &&
      typeof value.alternate === "boolean" &&
      typeof value.sparkle === "boolean",
  )
}

export function paletteById(id) {
  return PALETTES.find((palette) => palette.id === id) || PALETTES[0]
}

export function hashString(value) {
  let hash = 2166136261
  const text = String(value)
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick(list, random) {
  return list[Math.floor(random() * list.length)] || list[0]
}

export function randomDesign(random = Math.random) {
  return normalizeDesign({
    style: pick(STYLES, random).id,
    arms: random() < 0.35 ? 8 : 6,
    branches: Math.floor(random() * 4),
    tip: pick(TIPS, random).id,
    center: pick(CENTERS, random).id,
    palette: pick(PALETTES, random).id,
    alternate: random() < 0.28,
    sparkle: random() < 0.8,
  })
}

export function defaultDesign(roomCode, playerId, salt = 0) {
  const random = mulberry32(hashString(`${roomCode}:${playerId}:${salt}`))
  return randomDesign(random)
}

/* ───────────────────────────── SVG-художник ───────────────────────────── */

const CX = 200
const CY = 200
const OUTER = 152

function n(value) {
  return Number(Number(value).toFixed(2))
}

function point(radius, angle) {
  return [n(CX + Math.cos(angle) * radius), n(CY + Math.sin(angle) * radius)]
}

function pointsString(list) {
  return list.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")
}

function starPolygon(centerX, centerY, outer, inner, points = 4, rotation = 0) {
  const result = []
  const count = points * 2
  for (let index = 0; index < count; index += 1) {
    const radius = index % 2 === 0 ? outer : inner
    const angle = rotation + (index * Math.PI) / points
    result.push([n(centerX + Math.cos(angle) * radius), n(centerY + Math.sin(angle) * radius)])
  }
  return pointsString(result)
}

function tipMarkup(design, palette, angle, length) {
  const [x, y] = point(length, angle)
  const parts = []
  if (design.tip === "diamond") {
    const [ax, ay] = point(length - 15, angle)
    const [tx, ty] = point(length + 11, angle)
    const [lx, ly] = point(length - 1, angle + 0.14)
    const [rx, ry] = point(length - 1, angle - 0.14)
    parts.push(
      `<polygon points="${ax},${ay} ${lx},${ly} ${tx},${ty} ${rx},${ry}" fill="${palette.accent}" stroke="${palette.secondary}" stroke-width="1.6"/>`,
    )
  } else if (design.tip === "crystal") {
    const [ax, ay] = point(length - 18, angle)
    const [bx, by] = point(length - 7, angle + 0.11)
    const [cx2, cy2] = point(length + 12, angle)
    const [dx, dy] = point(length - 7, angle - 0.11)
    parts.push(
      `<polygon points="${ax},${ay} ${bx},${by} ${cx2},${cy2} ${dx},${dy}" fill="${palette.primary}" fill-opacity=".42" stroke="${palette.accent}" stroke-width="1.8"/>`,
      `<line x1="${ax}" y1="${ay}" x2="${cx2}" y2="${cy2}" stroke="${palette.accent}" stroke-width="1.1" opacity=".7"/>`,
    )
  } else if (design.tip === "orb") {
    parts.push(
      `<circle cx="${x}" cy="${y}" r="9.5" fill="${palette.accent}" fill-opacity=".92"/>`,
      `<circle cx="${x}" cy="${y}" r="4" fill="${palette.glow}"/>`,
    )
  } else if (design.tip === "star") {
    parts.push(
      `<polygon points="${starPolygon(x, y, 13, 5.2, 4, angle)}" fill="${palette.accent}" stroke="${palette.secondary}" stroke-width="1.2"/>`,
      `<circle cx="${x}" cy="${y}" r="2.7" fill="${palette.primary}"/>`,
    )
  } else if (design.tip === "trident") {
    const [sx, sy] = point(length - 8, angle)
    const [tx, ty] = point(length + 10, angle)
    const [lx, ly] = point(length + 8, angle + 0.36)
    const [rx, ry] = point(length + 8, angle - 0.36)
    const [l0x, l0y] = point(length - 1, angle + 0.24)
    const [r0x, r0y] = point(length - 1, angle - 0.24)
    parts.push(
      `<line x1="${sx}" y1="${sy}" x2="${tx}" y2="${ty}" stroke="${palette.accent}" stroke-width="3.4"/>`,
      `<line x1="${l0x}" y1="${l0y}" x2="${lx}" y2="${ly}" stroke="${palette.accent}" stroke-width="3"/>`,
      `<line x1="${r0x}" y1="${r0y}" x2="${rx}" y2="${ry}" stroke="${palette.accent}" stroke-width="3"/>`,
      `<circle cx="${tx}" cy="${ty}" r="3.2" fill="${palette.accent}"/>`,
    )
  }
  return parts.join("")
}

function branchMarkup(design, palette, angle, length) {
  if (!design.branches) return ""
  const out = []
  const width = {
    classic: 3.8,
    star: 2.4,
    fern: 2.8,
    crystal: 3.6,
    lace: 2.5,
    flower: 2.3,
  }[design.style]
  for (const [position, sizeFactor] of BRANCHES[design.branches]) {
    const baseRadius = length * position
    const branchLength = length * 0.25 * sizeFactor
    const spread = 0.93
    const [bx, by] = point(baseRadius, angle)
    if (design.style === "crystal") {
      const [ax, ay] = point(baseRadius - 8, angle)
      const [tx, ty] = point(baseRadius + 8, angle)
      const [lx, ly] = point(baseRadius, angle + 0.14)
      const [rx, ry] = point(baseRadius, angle - 0.14)
      out.push(
        `<polygon points="${ax},${ay} ${lx},${ly} ${tx},${ty} ${rx},${ry}" fill="${palette.accent}" fill-opacity=".72" stroke="${palette.primary}" stroke-width="1"/>`,
      )
    }
    if (design.style === "lace") {
      out.push(
        `<circle cx="${bx}" cy="${by}" r="${n(length * 0.036)}" fill="none" stroke="${palette.secondary}" stroke-width="2.1"/>`,
      )
    }
    for (const side of [-1, 1]) {
      const branchAngle = angle + side * spread
      const [ex, ey] = [
        n(bx + Math.cos(branchAngle) * branchLength),
        n(by + Math.sin(branchAngle) * branchLength),
      ]
      out.push(
        `<line x1="${bx}" y1="${by}" x2="${ex}" y2="${ey}" stroke="${palette.secondary}" stroke-width="${width}" opacity=".92"/>`,
      )
      if (design.branches >= 2 && position < 0.75) {
        const [mx, my] = [
          n(bx + Math.cos(branchAngle) * branchLength * 0.55),
          n(by + Math.sin(branchAngle) * branchLength * 0.55),
        ]
        const subAngle = branchAngle + side * 0.62
        const [sx, sy] = [
          n(mx + Math.cos(subAngle) * branchLength * 0.44),
          n(my + Math.sin(subAngle) * branchLength * 0.44),
        ]
        out.push(
          `<line x1="${mx}" y1="${my}" x2="${sx}" y2="${sy}" stroke="${palette.secondary}" stroke-width="${n(width * 0.72)}" opacity=".8"/>`,
        )
      }
      if (design.style === "lace") {
        out.push(
          `<circle cx="${ex}" cy="${ey}" r="${n(length * 0.018 + 1.4)}" fill="${palette.spark}" opacity=".85"/>`,
        )
      }
      if (design.style === "fern" && position < 0.7) {
        const [fx, fy] = [
          n(bx + Math.cos(branchAngle) * branchLength * 0.38),
          n(by + Math.sin(branchAngle) * branchLength * 0.38),
        ]
        const [gx, gy] = [
          n(fx + Math.cos(branchAngle + side * 0.72) * branchLength * 0.34),
          n(fy + Math.sin(branchAngle + side * 0.72) * branchLength * 0.34),
        ]
        out.push(
          `<line x1="${fx}" y1="${fy}" x2="${gx}" y2="${gy}" stroke="${palette.secondary}" stroke-width="1.9" opacity=".72"/>`,
        )
      }
    }
  }
  return out.join("")
}

function armMarkup(design, palette, index, angle) {
  const length = OUTER * (design.alternate && index % 2 === 1 ? 0.84 : 1)
  const inner = 18
  const parts = []
  const [sx, sy] = point(inner, angle)
  const [ex, ey] = point(length, angle)

  if (design.style === "classic") {
    parts.push(
      `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${palette.primary}" stroke-width="6.6" opacity=".96"/>`,
      `<line x1="${point(28, angle)[0]}" y1="${point(28, angle)[1]}" x2="${point(length * 0.93, angle)[0]}" y2="${point(length * 0.93, angle)[1]}" stroke="${palette.secondary}" stroke-width="2.2" opacity=".78"/>`,
    )
  } else if (design.style === "star") {
    const half = 0.13
    const [b1x, b1y] = point(30, angle - half)
    const [b2x, b2y] = point(30, angle + half)
    const half2 = 0.075
    const [c1x, c1y] = point(42, angle - half2)
    const [c2x, c2y] = point(42, angle + half2)
    parts.push(
      `<polygon points="${b1x},${b1y} ${ex},${ey} ${b2x},${b2y}" fill="${palette.primary}" fill-opacity=".2" stroke="${palette.primary}" stroke-width="2.1"/>`,
      `<polygon points="${c1x},${c1y} ${point(length * 0.82, angle)[0]},${point(length * 0.82, angle)[1]} ${c2x},${c2y}" fill="${palette.secondary}" fill-opacity=".16"/>`,
      `<line x1="${point(30, angle)[0]}" y1="${point(30, angle)[1]}" x2="${point(length * 0.92, angle)[0]}" y2="${point(length * 0.92, angle)[1]}" stroke="${palette.secondary}" stroke-width="1.7" opacity=".8"/>`,
    )
  } else if (design.style === "fern") {
    const [c1x, c1y] = point(length * 0.56, angle + 0.15)
    parts.push(
      `<path d="M ${sx} ${sy} Q ${c1x} ${c1y} ${ex} ${ey}" fill="none" stroke="${palette.primary}" stroke-width="4.8" opacity=".96"/>`,
      `<path d="M ${point(34, angle)[0]} ${point(34, angle)[1]} Q ${point(length * 0.55, angle + 0.13)[0]} ${point(length * 0.55, angle + 0.13)[1]} ${point(length * 0.91, angle)[0]} ${point(length * 0.91, angle)[1]}" fill="none" stroke="${palette.secondary}" stroke-width="1.5" opacity=".7"/>`,
    )
  } else if (design.style === "crystal") {
    parts.push(
      `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${palette.primary}" stroke-width="8.4" opacity=".96"/>`,
      `<line x1="${point(34, angle)[0]}" y1="${point(34, angle)[1]}" x2="${point(length * 0.9, angle)[0]}" y2="${point(length * 0.9, angle)[1]}" stroke="${palette.secondary}" stroke-width="2" opacity=".78"/>`,
    )
  } else if (design.style === "lace") {
    const offset = 0.037
    const [l1x, l1y] = point(23, angle - offset)
    const [l2x, l2y] = point(length * 0.87, angle - offset)
    const [r1x, r1y] = point(23, angle + offset)
    const [r2x, r2y] = point(length * 0.87, angle + offset)
    parts.push(
      `<line x1="${l1x}" y1="${l1y}" x2="${l2x}" y2="${l2y}" stroke="${palette.primary}" stroke-width="2.5" opacity=".94"/>`,
      `<line x1="${r1x}" y1="${r1y}" x2="${r2x}" y2="${r2y}" stroke="${palette.primary}" stroke-width="2.5" opacity=".94"/>`,
      `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${palette.secondary}" stroke-width="1.3" opacity=".8"/>`,
    )
    for (const radius of [0.34, 0.58, 0.8]) {
      const [cx1, cy1] = point(length * radius, angle)
      parts.push(
        `<circle cx="${cx1}" cy="${cy1}" r="${n(length * 0.06)}" fill="none" stroke="${palette.secondary}" stroke-width="2.2" opacity=".92"/>`,
      )
    }
  } else if (design.style === "flower") {
    const [px, py] = point(length * 0.69, angle)
    const degrees = (angle * 180) / Math.PI
    parts.push(
      `<ellipse cx="${px}" cy="${py}" rx="${n(length * 0.3)}" ry="${n(length * 0.115)}" transform="rotate(${n(degrees)} ${px} ${py})" fill="${palette.primary}" fill-opacity=".17" stroke="${palette.primary}" stroke-width="2.4"/>`,
      `<line x1="${sx}" y1="${sy}" x2="${point(length * 0.95, angle)[0]}" y2="${point(length * 0.95, angle)[1]}" stroke="${palette.secondary}" stroke-width="1.7" opacity=".82"/>`,
    )
  }

  parts.push(branchMarkup(design, palette, angle, length))
  if (design.style === "flower" && design.tip !== "orb") {
    parts.push(
      `<circle cx="${ex}" cy="${ey}" r="4.4" fill="${palette.accent}" opacity=".9"/>`,
    )
  } else {
    parts.push(tipMarkup(design, palette, angle, length))
  }
  return parts.join("")
}

function centerMarkup(design, palette) {
  const parts = []
  if (design.center === "hex") {
    for (const [radius, stroke, width, opacity] of [
      [25, palette.accent, 2.3, 0.95],
      [14, palette.secondary, 1.8, 0.9],
    ]) {
      const points = Array.from({ length: 6 }, (_, index) => {
        const angle = -Math.PI / 2 + (index * Math.PI) / 3
        return point(radius, angle)
      })
      parts.push(
        `<polygon points="${pointsString(points)}" fill="${palette.primary}" fill-opacity="${radius === 25 ? 0.18 : 0.1}" stroke="${stroke}" stroke-width="${width}" opacity="${opacity}"/>`,
      )
    }
  } else if (design.center === "star") {
    parts.push(
      `<polygon points="${starPolygon(CX, CY, 28, 11, 6, -Math.PI / 2)}" fill="${palette.primary}" fill-opacity=".3" stroke="${palette.accent}" stroke-width="2"/>`,
    )
  } else if (design.center === "flower") {
    for (let index = 0; index < 6; index += 1) {
      const angle = -Math.PI / 2 + (index * Math.PI) / 3
      const [x, y] = point(14, angle)
      parts.push(
        `<circle cx="${x}" cy="${y}" r="7.6" fill="${palette.secondary}" fill-opacity=".62" stroke="${palette.accent}" stroke-width="1.2"/>`,
      )
    }
  } else if (design.center === "ring") {
    parts.push(
      `<circle cx="${CX}" cy="${CY}" r="26" fill="none" stroke="${palette.accent}" stroke-width="2.6"/>`,
      `<circle cx="${CX}" cy="${CY}" r="17" fill="none" stroke="${palette.secondary}" stroke-width="1.5" stroke-dasharray="2 5"/>`,
    )
  } else if (design.center === "gem") {
    parts.push(
      `<polygon points="${point(28, -Math.PI / 2)[0]},${point(28, -Math.PI / 2)[1]} ${point(20, 0)[0]},${point(20, 0)[1]} ${point(28, Math.PI / 2)[0]},${point(28, Math.PI / 2)[1]} ${point(20, Math.PI)[0]},${point(20, Math.PI)[1]} ${point(28, -Math.PI / 2)[0]},${point(28, -Math.PI / 2)[1]}" fill="${palette.primary}" fill-opacity=".28" stroke="${palette.accent}" stroke-width="2.1"/>`,
      `<line x1="${CX - 14}" y1="${CY}" x2="${CX + 14}" y2="${CY}" stroke="${palette.secondary}" stroke-width="1.1" opacity=".7"/>`,
      `<line x1="${CX}" y1="${CY - 17}" x2="${CX}" y2="${CY + 17}" stroke="${palette.secondary}" stroke-width="1.1" opacity=".7"/>`,
    )
  } else if (design.center === "burst") {
    for (let index = 0; index < 12; index += 1) {
      const angle = (index * Math.PI) / 6
      const [x, y] = point(10, angle)
      const [tx, ty] = point(28, angle)
      parts.push(
        `<line x1="${x}" y1="${y}" x2="${tx}" y2="${ty}" stroke="${palette.accent}" stroke-width="2.1" opacity=".9"/>`,
      )
    }
  }
  parts.push(
    `<circle cx="${CX}" cy="${CY}" r="5" fill="${palette.accent}"/>`,
    `<circle cx="${CX}" cy="${CY}" r="2.2" fill="${palette.glow}"/>`,
  )
  return parts.join("")
}

function sparkleMarkup(design, palette) {
  if (!design.sparkle) return ""
  const parts = []
  const step = (Math.PI * 2) / design.arms
  const start = -Math.PI / 2
  for (let index = 0; index < design.arms; index += 1) {
    const angle = start + (index + 0.5) * step
    for (const [fraction, size] of [
      [0.56, 5.4],
      [0.82, 3.4],
    ]) {
      const [x, y] = point(OUTER * fraction, angle)
      parts.push(
        `<polygon points="${starPolygon(x, y, size, size * 0.26, 4, angle * 0.5)}" fill="${palette.spark}" opacity=".86"/>`,
      )
    }
    const [dx, dy] = point(OUTER * 0.7, angle + step * 0.22)
    parts.push(`<circle cx="${dx}" cy="${dy}" r="1.8" fill="${palette.spark}" opacity=".62"/>`)
  }
  return parts.join("")
}

export function snowflakeMarkup(value) {
  const design = normalizeDesign(value)
  const palette = paletteById(design.palette)
  const parts = [
    `<circle cx="${CX}" cy="${CY}" r="148" fill="${palette.glow}" fill-opacity=".08"/>`,
    `<circle cx="${CX}" cy="${CY}" r="88" fill="${palette.glow}" fill-opacity=".055"/>`,
  ]
  const start = -Math.PI / 2
  const step = (Math.PI * 2) / design.arms
  for (let index = 0; index < design.arms; index += 1) {
    parts.push(armMarkup(design, palette, index, start + index * step))
  }
  parts.push(centerMarkup(design, palette))
  parts.push(sparkleMarkup(design, palette))
  return parts.join("")
}

export function snowflakeSvg(value) {
  const design = normalizeDesign(value)
  const palette = paletteById(design.palette)
  return `<svg class="sn-flake-svg" viewBox="0 0 400 400" role="img" aria-label="Снежинка «${design.style}»" focusable="false" xmlns="http://www.w3.org/2000/svg"><g stroke-linecap="round" stroke-linejoin="round">${snowflakeMarkup(design)}${design.sparkle ? `<circle cx="${CX}" cy="${CY}" r="150" fill="none" stroke="${palette.spark}" stroke-width=".7" opacity=".15"/>` : ""}</g></svg>`
}

/**
 * Составная снежинка: четыре четверти от четырёх исходных снежинок.
 * targetQuadrant — 0 (СЗ), 1 (СВ), 2 (ЮЗ), 3 (ЮВ).
 */
export function compositeSvg(parts, { targetQuadrant = 0, uid = "sn-comp" } = {}) {
  const designs = Array.from({ length: 4 }, (_, index) => normalizeDesign(parts?.[index]))
  const safeUid = String(uid).replace(/[^a-zA-Z0-9_-]/g, "") || "sn-comp"
  const target = [0, 1, 2, 3].includes(targetQuadrant) ? targetQuadrant : 0
  const clipDefs = designs
    .map((_, index) => {
      const x = (index % 2) * 200
      const y = Math.floor(index / 2) * 200
      return `<clipPath id="${safeUid}-q${index}"><rect x="${x}" y="${y}" width="200" height="200"/></clipPath>`
    })
    .join("")
  const quadrants = designs
    .map((design, index) => `<g clip-path="url(#${safeUid}-q${index})">${snowflakeMarkup(design)}</g>`)
    .join("")
  const seam = `<path d="M 200 0 V 400 M 0 200 H 400" fill="none" stroke="#eaf8ff" stroke-width="1.4" stroke-opacity=".13"/>`
  const dims = []
  for (let index = 0; index < 4; index += 1) {
    if (index === target) continue
    const x = (index % 2) * 200
    const y = Math.floor(index / 2) * 200
    dims.push(`<rect x="${x}" y="${y}" width="200" height="200" fill="#030b16" fill-opacity=".32"/>`)
  }
  const tx = (target % 2) * 200
  const ty = Math.floor(target / 2) * 200
  const frame = [
    `<rect x="${tx}" y="${ty}" width="200" height="200" fill="#ffd98c" fill-opacity=".06"/>`,
    `<rect class="sn-target-frame" x="${tx}" y="${ty}" width="200" height="200" fill="none" stroke="#ffd88a" stroke-width="5"/>`,
    `<g class="sn-target-badge"><circle cx="${tx + 25}" cy="${ty + 25}" r="14" fill="#ffe3a6"/><text x="${tx + 25}" y="${ty + 31}" text-anchor="middle" font-family="Manrope, sans-serif" font-size="19" font-weight="800" fill="#3b2a10">?</text></g>`,
  ].join("")
  const labels = ["северо-западная", "северо-восточная", "юго-западная", "юго-восточная"]
  const label = `Составная снежинка из четырёх частей. Выделена ${labels[target]} четверть.`
  return `<svg class="sn-composite-svg" viewBox="0 0 400 400" role="img" aria-label="${label}" focusable="false" xmlns="http://www.w3.org/2000/svg"><defs>${clipDefs}</defs><g stroke-linecap="round" stroke-linejoin="round">${quadrants}${seam}${dims.join("")}${frame}</g></svg>`
}
