export const BILIBILI_TITLE_MAX_CODE_POINTS = 20

/** B站动态标题输入框只保留前 20 个 Unicode 字符。 */
export function bilibiliPublishingTitle(title: string): string {
  return Array.from(title.trim()).slice(0, BILIBILI_TITLE_MAX_CODE_POINTS).join('')
}

/** Observed native Bilibili dynamic URLs; keep the long platform ID as text. */
export function parseBilibiliPublicationUrl(raw: string) {
  try {
    const u = new URL(raw)
    const id = /^\/(\d{10,22})\/?$/u.exec(u.pathname)?.[1]
    if (u.origin !== 'https://t.bilibili.com' || u.username || u.password || !id) return null
    if ([...u.searchParams.keys()].some((k) => k !== 'spm_id_from')) return null
    return { id, url: `https://t.bilibili.com/${id}` }
  } catch {
    return null
  }
}

/** Normalize B站's interchangeable native CDN shards and rendition suffix. */
export function bilibiliImageUrl(raw: string): string | null {
  try {
    const u = new URL(raw)
    if (
      !['https:', 'http:'].includes(u.protocol) ||
      u.port ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !/^i[012]\.hdslb\.com$/u.test(u.hostname)
    )
      return null
    const path = /^(\/bfs\/new_dyn\/[^/@]+\.(?:png|jpe?g|webp))(?:@[\w_!.]+)?$/iu.exec(
      u.pathname,
    )?.[1]
    return path ? `https://i0.hdslb.com${path}` : null
  } catch {
    return null
  }
}
