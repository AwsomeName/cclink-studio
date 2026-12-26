export function parseJikePublicationUrl(raw: string) {
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.protocol !== 'https:') return null
    if (url.origin === 'https://m.okjike.com') {
      const match = /^\/originalPosts\/([0-9a-f]{24})\/?$/iu.exec(url.pathname)
      return match ? { id: match[1], url: `${url.origin}/originalPosts/${match[1]}` } : null
    }
    if (url.origin !== 'https://web.okjike.com') return null
    const match = /^\/u\/([^/]+)\/post\/([0-9a-f]{24})\/?$/iu.exec(url.pathname)
    return match
      ? {
          username: decodeURIComponent(match[1]),
          id: match[2],
          url: `${url.origin}/u/${encodeURIComponent(decodeURIComponent(match[1]))}/post/${match[2]}`,
        }
      : null
  } catch {
    return null
  }
}

export function jikeImageIdentity(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !['cdnv2.ruguoapp.com', 'cdn.ruguoapp.com', 'avatar.ruguoapp.com'].includes(url.hostname)
    )
      return null
    const key = decodeURIComponent(url.pathname.replace(/^\//u, ''))
    return key && !key.includes('/') ? key : null
  } catch {
    return null
  }
}

export function isJikeSubmissionUrl(raw: string): boolean {
  const url = new URL(raw)
  return url.origin === 'https://api.ruguoapp.com' && url.pathname === '/1.0/originalPosts/create'
}
