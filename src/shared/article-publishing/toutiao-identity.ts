/** Pure Toutiao public micro-post URL parser shared between host identity rules and platform adapters. */
export function parseToutiaoPublicationUrl(raw: string) {
  try {
    const u = new URL(raw)
    const id = /^\/w\/(\d{1,24})\/?$/u.exec(u.pathname)?.[1]
    return ['https://www.toutiao.com', 'https://toutiao.com'].includes(u.origin) &&
      !u.username &&
      !u.password &&
      !u.port &&
      !u.search &&
      !u.hash &&
      id
      ? { id, url: u.origin + u.pathname }
      : null
  } catch {
    return null
  }
}
