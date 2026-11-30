/**
 * 粗粒度“同一网站”键：用于让新开的普通 Browser Tab 复用同站已打开的登录环境。
 *
 * 不引入完整 Public Suffix List：未知的多段后缀最多导致“没认出同站、照旧新建环境”，
 * 或把同一后缀下的两个子域视为同站并共享当前用户自己的未命名登录环境；两者都不会把
 * 已保存账号借给别的网站。常见中国/英联邦二级后缀和公共托管后缀单独列出。
 */
const MULTI_LABEL_SUFFIXES = new Set([
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'ac.cn',
  'com.hk',
  'com.tw',
  'co.uk',
  'org.uk',
  'ac.uk',
  'co.jp',
  'co.kr',
  'com.au',
  'com.sg',
  'github.io',
  'gitee.io',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'workers.dev',
])

export function browserSiteKey(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!hostname) return null
  // IP、localhost 等没有可合并的父域；IPv6 hostname 带方括号。
  if (hostname.startsWith('[') || /^\d+(\.\d+){3}$/.test(hostname) || !hostname.includes('.')) {
    return hostname
  }
  const labels = hostname.split('.')
  const lastTwo = labels.slice(-2).join('.')
  const take = MULTI_LABEL_SUFFIXES.has(lastTwo) ? 3 : 2
  return labels.slice(-take).join('.')
}
