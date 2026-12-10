const VERSION = 1
const ITERATIONS = 310000

export function bytesToBase64(bytes) {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function base64ToBytes(value) {
  const binary = atob(String(value || ""))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

async function deriveKey(password, salt, iterations) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  )
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  )
}

function envelopeBase(iterations, salt, iv) {
  return {
    version: VERSION,
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
  }
}

export async function encryptLinks(links, password, iterations = ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt, iterations)
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify({ links })),
  )
  return {
    ...envelopeBase(iterations, salt, iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  }
}

export async function decryptLinks(envelope, password) {
  const salt = base64ToBytes(envelope.salt)
  const iv = base64ToBytes(envelope.iv)
  const key = await deriveKey(password, salt, Number(envelope.iterations) || ITERATIONS)
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    base64ToBytes(envelope.ciphertext),
  )
  const payload = JSON.parse(new TextDecoder().decode(plain))
  return payload.links || {}
}

export async function decryptLinksWithKey(envelope, rawKey) {
  const key = await crypto.subtle.importKey(
    "raw",
    base64ToBytes(rawKey),
    "AES-GCM",
    false,
    ["decrypt"],
  )
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(envelope.iv) },
    key,
    base64ToBytes(envelope.ciphertext),
  )
  const payload = JSON.parse(new TextDecoder().decode(plain))
  return payload.links || {}
}

export async function exportSessionKey(envelope, password) {
  const salt = base64ToBytes(envelope.salt)
  const key = await deriveKey(password, salt, Number(envelope.iterations) || ITERATIONS)
  return bytesToBase64(new Uint8Array(await crypto.subtle.exportKey("raw", key)))
}

export { ITERATIONS }
