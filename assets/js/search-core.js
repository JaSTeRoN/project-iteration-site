export function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function tokenize(query) {
  const normalized = normalizeText(query)
  if (normalized.length < 2) return []
  return [...new Set(normalized.split(" ").filter(Boolean))]
}

export function rankEntries(entries, query, limit = 12) {
  const tokens = tokenize(query)
  if (tokens.length === 0) return []
  const phrase = normalizeText(query)
  const scored = []

  for (const entry of entries) {
    const title = entry.titleNorm || normalizeText(entry.title)
    const body = entry.bodyNorm || normalizeText(entry.body)
    const meta = entry.metaNorm || normalizeText(entry.meta)
    let score = 0
    let matches = true

    for (const token of tokens) {
      const inTitle = title.includes(token)
      const inBody = body.includes(token)
      const inMeta = meta.includes(token)
      if (!inTitle && !inBody && !inMeta) {
        matches = false
        break
      }
      if (inTitle) score += title.startsWith(token) ? 70 : 45
      if (inBody) score += 12
      if (inMeta) score += 8
    }

    if (!matches) continue
    if (title === phrase) score += 200
    else if (title.startsWith(phrase)) score += 100
    else if (title.includes(phrase)) score += 50
    scored.push({ ...entry, score })
  }

  return scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "ru")).slice(0, limit)
}

export function makeExcerpt(text, query, limit = 160) {
  const raw = String(text || "").replace(/\s+/g, " ").trim()
  if (!raw) return ""
  const token = tokenize(query)[0]
  if (!token) return raw.slice(0, limit)
  const lower = raw.toLowerCase().replace(/ё/g, "е")
  const index = lower.indexOf(token)
  if (index < 0) return raw.slice(0, limit)
  const start = Math.max(0, index - 55)
  const end = Math.min(raw.length, start + limit)
  return `${start > 0 ? "…" : ""}${raw.slice(start, end).trim()}${end < raw.length ? "…" : ""}`
}
