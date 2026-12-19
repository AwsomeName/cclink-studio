import { parse } from 'tldts'

/** Site selection must not group unrelated tenants, private hosts or local development servers. */
export function browserSiteKey(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    const host = url.hostname.toLowerCase().replace(/\.$/, '')
    if (!host) return null
    const { domain, isIcann, isPrivate } = parse(host, { allowPrivateDomains: true })
    if (!domain || (!isIcann && !isPrivate) || domain === 'gitee.io') return url.origin
    return url.protocol + '//' + domain + (url.port ? ':' + url.port : '')
  } catch {
    return null
  }
}
