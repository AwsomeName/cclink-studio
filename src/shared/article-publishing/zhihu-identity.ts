/** Match a previously verified Zhihu image across official CDN variants; ambiguity stays blocked. */
export function findVerifiedZhihuImage(live: string[], verified: string): string | undefined {
  const identity = (raw: string): string => {
    try {
      const u = new URL(raw)
      if (
        u.protocol !== 'https:' ||
        u.username ||
        u.password ||
        u.port ||
        !(
          u.hostname === 'pic-private.zhihu.com' || /^pic(?:\d+|a|x)\.zhimg\.com$/u.test(u.hostname)
        )
      )
        return raw
      return (
        /^\/(?:80\/)?(v2-[a-f0-9]{32})(?:~resize:\d+:q\d+|_\d+w)\.(?:png|jpg|webp)$/u.exec(
          u.pathname,
        )?.[1] ?? raw
      )
    } catch {
      return raw
    }
  }
  const matches = live.filter((src) => identity(src) === identity(verified))
  return matches.length === 1 ? matches[0] : undefined
}
