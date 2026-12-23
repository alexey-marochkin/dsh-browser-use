// Локальный обмен доказывает знание кода обеими сторонами; сам код не передаётся по WebSocket.
export const port = 36471
export const lifetime = 15 * 60_000
export const pairing = 120_000

// Для каждого предложения доступа и каждой попытки создаём новый случайный идентификатор.
export function nonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('')
}

// Разные метки не позволяют вернуть отправителю его же доказательство.
export async function proof(code, side, challenge) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(code), {name:'HMAC', hash:'SHA-256'}, false, ['sign'])
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`tab-v1:${side}:${challenge}`))
  return Array.from(new Uint8Array(mac), x => x.toString(16).padStart(2, '0')).join('')
}

// Сайт должен быть защищён, исключение — локальный тестовый сервер.
export function site(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) return url.origin
  } catch { /* Нет URL или доступа к вкладке. */ }
  return null
}
