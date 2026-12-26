export function parseWeiboPublicationUrl(raw: string) {
  try {
    const url = new URL(raw)
    const match = /^\/(\d{5,20})\/([a-zA-Z0-9]{6,20})\/?$/u.exec(url.pathname)
    if (url.origin !== 'https://weibo.com' || url.username || url.password || !match) return null
    return { uid: match[1], id: match[2], url: `${url.origin}/${match[1]}/${match[2]}` }
  } catch {
    return null
  }
}

/** Platform media filename, not a content hash. Preview sizes/hosts can change. */
export function weiboImageIdentity(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !/^wx\d+\.sinaimg\.cn$/u.test(url.hostname)
    )
      return null
    return (
      /^([a-zA-Z0-9]+)\.(?:jpe?g|png|gif)$/iu.exec(url.pathname.split('/').at(-1) ?? '')?.[1] ??
      null
    )
  } catch {
    return null
  }
}
