import type {
  PublicationMetricKey,
  PublicationMetricValue,
  PublicationMetricsPlatform,
  PublicationPageComment,
  PublicationPageReading,
} from '../../shared/ipc/publication-metrics'
import { PUBLICATION_METRIC_KEYS } from '../../shared/ipc/publication-metrics'

/**
 * 作品页采集脚本交回的结构化片段。全部来自第三方页面，按不可信数据处理：
 * 先经 sanitizePageSnapshot 限长、限量、去掉非字符串，再交给纯函数解析。
 */
export interface PageSnapshot {
  url: string
  title: string
  /** 正文开头一段可见文字，只用于识别登录页、验证页和 404。 */
  text: string
  hasArticle: boolean
  /** 每项指标按选择器优先级排列的候选文字（含 badge、aria-label 等属性值）。 */
  fields: Partial<Record<PublicationMetricKey, string[]>>
  /** 页面内嵌 JSON 中的精确数值（目前只有知乎）。 */
  data: Record<string, number>
  comments: Array<{ id: string; author: string; text: string }>
}

export type PageVerdict =
  | { kind: 'read'; reading: Omit<PublicationPageReading, 'readAt'> }
  | {
      kind: 'failed'
      code: 'LOGIN_REQUIRED' | 'VERIFICATION_REQUIRED' | 'NOT_FOUND' | 'UNRECOGNIZED'
      message: string
      /** 页面可能还在加载，可在时限内再看一次；登录页和 404 不必再等。 */
      retryable: boolean
    }

export interface PlatformReadRule {
  /** 该平台公开页面本来就不展示的指标，不算“没读到”。 */
  notShown: PublicationMetricKey[]
  /** 内嵌 JSON 字段到指标的映射，按优先级。 */
  data: Partial<Record<PublicationMetricKey, string[]>>
  /** 评论数在加载完成前会先显示 0，读到 0 时应再等一会儿。 */
  zeroCommentsWhileLoading?: true
}

export const PLATFORM_READ_RULES: Record<PublicationMetricsPlatform, PlatformReadRule> = {
  csdn: { notShown: [], data: {} },
  // 知乎文章页不向读者展示阅读数。
  zhihu: {
    notShown: ['views'],
    data: {
      likes: ['voteupCount'],
      comments: ['commentCount'],
      favorites: ['favlistsCount', 'collectedCount'],
    },
  },
  juejin: { notShown: [], data: {}, zeroCommentsWhileLoading: true },
}

const MAX_TEXT = 3000
const MAX_CANDIDATES = 8
const MAX_CANDIDATE_LENGTH = 120
const MAX_COMMENTS = 50
const MAX_COMMENT_TEXT = 1000
const MAX_AUTHOR = 80
const MAX_COUNT = 1e12

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : ''
}

export function sanitizePageSnapshot(raw: unknown): PageSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const url = str(value.url, 2048)
  if (!url) return null
  const fields: PageSnapshot['fields'] = {}
  const rawFields = (value.fields ?? {}) as Record<string, unknown>
  for (const key of PUBLICATION_METRIC_KEYS) {
    const list = rawFields[key]
    if (!Array.isArray(list)) continue
    fields[key] = list
      .slice(0, MAX_CANDIDATES)
      .map((item) => str(item, MAX_CANDIDATE_LENGTH))
      .filter(Boolean)
  }
  const data: Record<string, number> = {}
  const rawData = value.data
  if (rawData && typeof rawData === 'object') {
    for (const [key, n] of Object.entries(rawData as Record<string, unknown>).slice(0, 16)) {
      if (
        /^[A-Za-z]{1,32}$/u.test(key) &&
        typeof n === 'number' &&
        Number.isInteger(n) &&
        n >= 0 &&
        n <= MAX_COUNT
      )
        data[key] = n
    }
  }
  const comments = Array.isArray(value.comments)
    ? value.comments.slice(0, MAX_COMMENTS).flatMap((item) => {
        if (!item || typeof item !== 'object') return []
        const c = item as Record<string, unknown>
        const text = str(c.text, MAX_COMMENT_TEXT)
        return text ? [{ id: str(c.id, 80), author: str(c.author, MAX_AUTHOR), text }] : []
      })
    : []
  return {
    url,
    title: str(value.title, 200),
    text: str(value.text, MAX_TEXT),
    hasArticle: value.hasArticle === true,
    fields,
    data,
    comments,
  }
}

const UNIT: Record<string, number> = {
  万: 10_000,
  w: 10_000,
  W: 10_000,
  千: 1_000,
  k: 1_000,
  K: 1_000,
  亿: 100_000_000,
}

/**
 * 解析页面上的计数写法：“1,234”精确；“1.2万”“3.4k”“10w+”“999+”都是约数，
 * 只保留下限或四舍五入值并标记 approximate。没有数字时返回 null，绝不当成 0。
 */
export function parseCountText(raw: string): PublicationMetricValue | null {
  const match = /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(万|亿|千|[wWkK](?![A-Za-z]))?\s*(\+)?/u.exec(
    raw,
  )
  if (!match) return null
  const [, digits, unit, plus] = match
  const number = Number(digits.replace(/,/gu, ''))
  if (!Number.isFinite(number)) return null
  if (!unit && !Number.isInteger(number)) return null
  const value = Math.round(number * (unit ? UNIT[unit] : 1))
  if (value < 0 || value > MAX_COUNT) return null
  return { value, approximate: Boolean(unit || plus) }
}

/** cyrb53：稳定、无依赖的 53 位字符串散列，只用于给没有平台 ID 的评论生成去重 ID。 */
function hash53(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

export function stableCommentId(
  platform: PublicationMetricsPlatform,
  rawId: string,
  author: string,
  text: string,
): string {
  const id = rawId.trim()
  if (/^[A-Za-z0-9_-]{1,64}$/u.test(id)) return `page:${platform}:${id}`
  return `page:${platform}:h${hash53(author + '\u0000' + text)}`
}

const LOGIN_URL = /(?:^https:\/\/passport\.|\/(?:signin|login|passport)(?:[/?#]|$))/iu
const LOGIN_TEXT =
  /(扫码登录|密码登录|验证码登录|手机号登录|登录后查看|登录后阅读|请先登录|登录\/注册|登录即可)/u
const VERIFY_TEXT =
  /(安全验证|人机验证|滑动验证|拖动滑块|请完成验证|请输入验证码|访问异常|异常流量|Please wait\.\.\.)/iu
const NOT_FOUND_TITLE = /(404|不存在|找不到|已删除|not found)/iu
const NOT_FOUND_TEXT =
  /(页面不存在|文章不存在|内容不存在|该内容已被删除|文章已被删除|已被作者删除|你似乎来到了没有知识存在的荒原|页面找不到了)/u

/** 页面结构判断与指标解析，纯函数，可用页面片段直接测试。 */
export function interpretSnapshot(
  platform: PublicationMetricsPlatform,
  snapshot: PageSnapshot,
): PageVerdict {
  if (!snapshot.hasArticle) {
    if (NOT_FOUND_TITLE.test(snapshot.title) || NOT_FOUND_TEXT.test(snapshot.text))
      return {
        kind: 'failed',
        code: 'NOT_FOUND',
        message: '作品页显示不存在或已删除',
        retryable: false,
      }
    if (LOGIN_URL.test(snapshot.url) || LOGIN_TEXT.test(snapshot.text))
      return {
        kind: 'failed',
        code: 'LOGIN_REQUIRED',
        message: '作品页要求登录，请先用该账号打开作品页登录后再读取',
        retryable: false,
      }
    if (VERIFY_TEXT.test(snapshot.title) || VERIFY_TEXT.test(snapshot.text))
      return {
        kind: 'failed',
        code: 'VERIFICATION_REQUIRED',
        message: '平台要求安全验证，请用该账号打开作品页自己完成验证后再读取',
        retryable: true,
      }
    return {
      kind: 'failed',
      code: 'UNRECOGNIZED',
      message: '没认出作品正文，页面结构可能变了，请手工录入',
      retryable: true,
    }
  }

  const rule = PLATFORM_READ_RULES[platform]
  const metrics = {} as Record<PublicationMetricKey, PublicationMetricValue | null>
  for (const key of PUBLICATION_METRIC_KEYS) {
    metrics[key] = null
    for (const field of rule.data[key] ?? []) {
      const n = snapshot.data[field]
      if (n !== undefined) {
        metrics[key] = { value: n, approximate: false }
        break
      }
    }
    if (metrics[key]) continue
    for (const candidate of snapshot.fields[key] ?? []) {
      const parsed = parseCountText(candidate)
      if (parsed) {
        metrics[key] = parsed
        break
      }
    }
  }

  const seen = new Set<string>()
  const comments: PublicationPageComment[] = []
  for (const item of snapshot.comments) {
    const commentId = stableCommentId(platform, item.id, item.author, item.text)
    if (seen.has(commentId)) continue
    seen.add(commentId)
    comments.push({ commentId, author: item.author, text: item.text })
  }

  const notShown = rule.notShown.filter((key) => metrics[key] === null)
  const missing = PUBLICATION_METRIC_KEYS.filter(
    (key) => metrics[key] === null && !notShown.includes(key),
  )
  if (missing.length + notShown.length === PUBLICATION_METRIC_KEYS.length && !comments.length)
    return {
      kind: 'failed',
      code: 'UNRECOGNIZED',
      message: '认出了作品正文，但一项数据都没找到，页面结构可能变了，请手工录入',
      retryable: true,
    }
  return {
    kind: 'read',
    reading: {
      platform,
      status: missing.length ? 'partial' : 'complete',
      metrics,
      missing,
      notShown,
      comments,
    },
  }
}

/** 作品文章 ID；平台不认识或链接形状不对时返回 null。 */
export function publicationArticleId(
  rawUrl: string,
  platform: PublicationMetricsPlatform,
): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  const match =
    platform === 'csdn'
      ? url.hostname === 'blog.csdn.net' &&
        /^\/[^/]+\/article\/details\/(\d+)\/?$/u.exec(url.pathname)
      : platform === 'zhihu'
        ? url.hostname === 'zhuanlan.zhihu.com' && /^\/p\/(\d+)\/?$/u.exec(url.pathname)
        : url.origin === 'https://juejin.cn' && /^\/post\/(\d+)\/?$/u.exec(url.pathname)
  return match ? match[1] : null
}

/** 当前页面是否仍是该作品（同平台、同文章 ID）。 */
export function isSameWork(
  currentUrl: string,
  workUrl: string,
  platform: PublicationMetricsPlatform,
): boolean {
  const expected = publicationArticleId(workUrl, platform)
  return expected !== null && publicationArticleId(currentUrl, platform) === expected
}

export function looksLikeLoginUrl(url: string): boolean {
  return LOGIN_URL.test(url)
}
