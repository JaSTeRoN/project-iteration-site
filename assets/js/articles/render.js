const ALLOWED_INLINE = new Set(["B", "STRONG", "I", "EM", "U", "S", "CODE", "BR", "A"])
const SAFE_SCHEMES = /^(https?:|mailto:)/i

export function safeInlineHref(value) {
  const raw = String(value || "").trim()
  if (!raw || /[\u0000-\u001f]/.test(raw)) return ""
  if (/^(javascript|data|vbscript):/i.test(raw)) return ""
  if (raw.startsWith("#") || raw.startsWith("/") || raw.startsWith("./") || raw.startsWith("../")) return raw
  if (/^(materials|assets)\//i.test(raw)) return raw
  if (/^(article\.html|apps\.html|materials\.html|index\.html)([?#].*)?$/i.test(raw)) return raw
  if (SAFE_SCHEMES.test(raw)) return raw
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return ""
  if (!/\s/.test(raw) && raw.includes(".")) return `https://${raw}`
  return ""
}

function isExternal(href) {
  return /^https?:/i.test(href)
}

function appendSanitizedChildren(source, target) {
  for (const node of source.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      target.append(document.createTextNode(node.textContent || ""))
      continue
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue
    const element = node
    const tag = element.tagName.toUpperCase()
    if (tag === "BR") {
      target.append(document.createElement("br"))
      continue
    }
    if (tag === "A") {
      const href = safeInlineHref(element.getAttribute("href") || element.getAttribute("ref"))
      if (!href) {
        appendSanitizedChildren(element, target)
        continue
      }
      const link = document.createElement("a")
      link.href = href
      if (isExternal(href)) {
        link.target = "_blank"
        link.rel = "noopener noreferrer"
      }
      appendSanitizedChildren(element, link)
      target.append(link)
      continue
    }
    if (ALLOWED_INLINE.has(tag)) {
      const clean = document.createElement(tag.toLowerCase())
      appendSanitizedChildren(element, clean)
      target.append(clean)
      continue
    }
    appendSanitizedChildren(element, target)
  }
}

export function renderRichText(target, html) {
  const template = document.createElement("template")
  template.innerHTML = String(html || "")
  const fragment = document.createDocumentFragment()
  appendSanitizedChildren(template.content, fragment)
  target.replaceChildren(fragment)
  return target
}

export function renderInline(html) {
  const span = document.createElement("span")
  renderRichText(span, html)
  return span
}

function mediaHref(value) {
  const href = safeInlineHref(value)
  return href && !href.startsWith("#") ? href : ""
}

function youtubeId(url) {
  return /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/i.exec(url)?.[1] || ""
}

function rutubeId(url) {
  return /rutube\.ru\/(?:video|play\/embed)\/([\w-]{6,})/i.exec(url)?.[1] || ""
}

function vkVideo(url) {
  const match = /(?:vk\.com|vkvideo\.ru)\/video(-?\d+)_(\d+)/i.exec(url)
  if (!match) return ""
  return `https://vk.com/video_ext.php?oid=${match[1]}&id=${match[2]}&hd=2`
}

function embedUrl(value) {
  const url = String(value || "").trim()
  const youtube = youtubeId(url)
  if (youtube) return `https://www.youtube.com/embed/${youtube}`
  const rutube = rutubeId(url)
  if (rutube) return `https://rutube.ru/play/embed/${rutube}`
  const vk = vkVideo(url)
  if (vk) return vk
  if (/^https:\/\/(vk\.com|vkvideo\.ru)\/video_ext\.php/i.test(url)) return url
  return ""
}

function videoBlock(block) {
  const url = String(block.url || "").trim()
  const wrapper = document.createElement("figure")
  wrapper.className = "article-block article-video"
  const embed = block.source === "embed" ? embedUrl(url) : ""
  if (embed) {
    const frame = document.createElement("iframe")
    frame.src = embed
    frame.title = block.caption || "Видео"
    frame.loading = "lazy"
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen"
    frame.allowFullscreen = true
    wrapper.append(frame)
  } else if (block.source === "file" || /^https?:\/\/.+\.(mp4|webm|ogv|ogg)([?#].*)?$/i.test(url) || url.startsWith("materials/") || url.startsWith("assets/")) {
    const video = document.createElement("video")
    video.controls = true
    video.preload = "metadata"
    video.src = mediaHref(url)
    wrapper.append(video)
  } else if (url) {
    wrapper.classList.add("article-video-link")
    const link = document.createElement("a")
    link.href = safeInlineHref(url)
    link.target = "_blank"
    link.rel = "noopener noreferrer"
    link.textContent = block.caption || "Открыть видео"
    wrapper.append(link)
  }
  if (block.caption) {
    const caption = document.createElement("figcaption")
    caption.textContent = block.caption
    wrapper.append(caption)
  }
  return wrapper
}

function renderBlock(block) {
  if (block.type === "divider") {
    const divider = document.createElement("hr")
    divider.className = "article-block article-divider"
    return divider
  }

  if (block.type === "image") {
    const figure = document.createElement("figure")
    figure.className = "article-block article-image"
    const src = mediaHref(block.url)
    if (src) {
      const image = document.createElement("img")
      image.src = src
      image.alt = block.alt || ""
      image.loading = "lazy"
      figure.append(image)
    }
    if (block.caption) {
      const caption = document.createElement("figcaption")
      caption.textContent = block.caption
      figure.append(caption)
    }
    return figure
  }

  if (block.type === "video") return videoBlock(block)

  if (block.type === "heading") {
    const heading = document.createElement(block.level === 3 ? "h3" : "h2")
    heading.className = "article-block"
    renderRichText(heading, block.text)
    return heading
  }

  if (block.type === "paragraph") {
    const paragraph = document.createElement("p")
    paragraph.className = "article-block"
    renderRichText(paragraph, block.text)
    return paragraph
  }

  if (block.type === "callout") {
    const aside = document.createElement("aside")
    aside.className = `article-block article-callout tone-${block.tone || "note"}`
    const title = document.createElement("strong")
    title.textContent = block.title || "Обратите внимание"
    const text = document.createElement("div")
    renderRichText(text, block.text)
    aside.append(title, text)
    return aside
  }

  if (block.type === "link") {
    const link = document.createElement("a")
    link.className = "article-block article-link"
    link.href = safeInlineHref(block.url)
    if (isExternal(link.href)) {
      link.target = "_blank"
      link.rel = "noopener noreferrer"
    }
    const label = document.createElement("strong")
    label.textContent = block.label || block.url
    link.append(label)
    if (block.description) {
      const description = document.createElement("span")
      description.textContent = block.description
      link.append(description)
    }
    if (!link.getAttribute("href")) {
      const fallback = document.createElement("p")
      fallback.className = "article-block"
      fallback.textContent = block.label || block.url
      return fallback
    }
    return link
  }

  if (block.type === "file") {
    const link = document.createElement("a")
    link.className = "article-block article-file"
    link.href = mediaHref(block.url)
    link.download = ""
    link.textContent = block.label || "Скачать файл"
    if (!link.getAttribute("href")) {
      const fallback = document.createElement("p")
      fallback.className = "article-block"
      fallback.textContent = block.label || "Файл"
      return fallback
    }
    return link
  }

  if (block.type === "internal") {
    const link = document.createElement("a")
    link.className = "article-block article-internal"
    link.href = safeInlineHref(block.url)
    link.textContent = block.label || block.url || "Внутренняя ссылка"
    if (!link.getAttribute("href")) {
      const fallback = document.createElement("p")
      fallback.className = "article-block"
      fallback.textContent = block.label || "Внутренняя ссылка"
      return fallback
    }
    return link
  }

  const paragraph = document.createElement("p")
  paragraph.className = "article-block"
  paragraph.textContent = block.text || ""
  return paragraph
}

export function renderArticleBlocks(blocks, target) {
  const fragment = document.createDocumentFragment()
  for (const block of Array.isArray(blocks) ? blocks : []) fragment.append(renderBlock(block))
  target.replaceChildren(fragment)
  return target
}
