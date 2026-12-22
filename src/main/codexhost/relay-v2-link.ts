// Internal, non-fetchable route. The key is kept separately in the private connection store.
// Unlike the shared web app's URL, this identifies one host on one relay, including its TLS pin.
const HOST = /^[a-z2-7]{26}$/
const PIN = /^[A-Za-z0-9_-]{43}$/
const OFFICIAL = 'https://ws.chost.dev'

function base32(bytes: Uint8Array): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  let result = '',
    bits = 0,
    pending = 0
  for (const byte of bytes) {
    pending = (pending << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      result += alphabet[(pending >>> bits) & 31]
    }
  }
  if (bits) result += alphabet[(pending << (5 - bits)) & 31]
  return result
}

function relayBase(input: string) {
  const url = new URL(input.replace(/^wss:/i, 'https:'))
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /^(?:127\.|0\.|\[::(?:1|ffff:.*)?\]$)|(?:^|\.)localhost\.?$/i.test(url.hostname) ||
    !/^\/[a-zA-Z0-9._~/-]*$/.test(url.pathname)
  )
    throw new Error('Invalid relay')
  return url.origin + url.pathname.replace(/\/+$/, '')
}

function route(base: string, host: string, pin: string | null) {
  if (!HOST.test(host) || (pin !== null && !PIN.test(pin)))
    throw new Error('Invalid relay identity')
  return 'relay-v2://' + host + '@' + relayBase(base).slice(8) + (pin ? '?pin=' + pin : '')
}

export function readRelayRoute(origin: string) {
  const url = new URL(origin)
  const base = 'https://' + url.host + url.pathname
  const pin = url.searchParams.get('pin')
  if (route(base, url.username, pin) !== origin) throw new Error('Invalid relay route')
  return { relay: relayBase(base), hostId: url.username, pin }
}

export function parseRelayLink(url: URL) {
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.searchParams.has('token') ||
    url.searchParams.has('key')
  )
    throw new Error('Invalid relay entry')
  const fragment = url.hash.slice(1)
  const compact = fragment.startsWith('2.')
  const [payload, ...fields] = fragment.split('&')
  const params = new URLSearchParams(compact ? fields.join('&') : fragment)
  const allowed = compact
    ? ['n', 'name', 'r', 'relay', 'p', 'pin']
    : ['v', 'relay', 'host', 'key', 'token', 'pin', 'name']
  for (const k of params.keys())
    if (!allowed.includes(k) || params.getAll(k).length !== 1)
      throw new Error('Unexpected relay field')
  function field(a: string, b: string) {
    if (params.has(a) && params.has(b)) throw new Error('Duplicate relay field')
    return params.get(a) ?? params.get(b)
  }
  let host: string, token: string
  if (compact) {
    if (!/^2\.[A-Za-z0-9_-]{64}$/.test(payload)) throw new Error('Invalid compact link')
    const bytes = Buffer.from(payload.slice(2), 'base64url')
    host = base32(bytes.subarray(0, 16))
    token = bytes.subarray(16).toString('base64url')
    field('n', 'name')
  } else {
    if (params.get('v') !== '2') throw new Error('Unsupported relay version')
    host = params.get('host') ?? ''
    token = field('key', 'token') ?? ''
  }
  if (!/^[A-Za-z0-9._~-]{16,512}$/.test(token) || /^chc_/i.test(token))
    throw new Error('Invalid relay key')
  const explicit = field('r', 'relay')
  const fallback =
    url.hostname === 'app.chost.dev'
      ? OFFICIAL
      : url.origin + url.pathname.replace(/\/index\.html$/i, '')
  if (explicit !== null && !explicit.trim()) throw new Error('Missing relay address')
  const base =
    explicit && !explicit.includes('://') ? 'https://' + explicit : (explicit ?? fallback)
  return { origin: route(base, host, field('p', 'pin')), token }
}
