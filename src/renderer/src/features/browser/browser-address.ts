export const BROWSER_SEARCH_URL_PREFIX = 'https://www.bing.com/search?q='

export function buildBrowserSearchUrl(query: string): string {
  return `${BROWSER_SEARCH_URL_PREFIX}${encodeURIComponent(query)}`
}

/**
 * Address-bar convenience only; navigation authorization stays in the main process.
 * Input that looks like an address is opened directly; anything else becomes a web search.
 * A leading `?` forces a search, like Chromium's omnibox.
 */
export function normalizeBrowserAddress(input: string): string {
  const value = input.trim()
  if (!value) return value
  if (value.startsWith('?')) {
    const query = value.slice(1).trim()
    return query ? buildBrowserSearchUrl(query) : ''
  }
  if (/^https?:\/\//i.test(value)) return value
  if (/\s/.test(value)) return buildBrowserSearchUrl(value)

  let parsed: URL
  try {
    parsed = new URL(`https://${value}`)
  } catch {
    return buildBrowserSearchUrl(value)
  }
  // Never infer plaintext transport for an address containing credentials.
  if (!parsed.username && !parsed.password && isLocalHostname(parsed.hostname)) {
    return `http://${value}`
  }
  if (looksLikeHostname(parsed.hostname, Boolean(parsed.port), value)) return `https://${value}`
  return buildBrowserSearchUrl(value)
}

function looksLikeHostname(hostname: string, hasPort: boolean, rawInput: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host.startsWith('[')) return true
  // WHATWG expands shorthand like `1.5` to `1.0.0.5`; only a literal dotted quad counts.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return rawInput.toLowerCase().includes(host)
  const labels = host.split('.')
  if (labels.length < 2) return hasPort && labels[0] === 'localhost'
  const tld = labels[labels.length - 1]
  return /^[a-z]{2,63}$/.test(tld) || /^xn--[a-z0-9-]+$/.test(tld)
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (host === '[::1]' || /^\[(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(host)) return true

  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false
  const [first, second] = host.split('.').map(Number)
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  )
}
