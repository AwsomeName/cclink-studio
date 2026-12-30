import type { GoUsage } from '../../../shared/model-connections'

const windows = { rolling: '滚动', weekly: '每周', monthly: '每月' } as const

export function goLimitMessage(usage: GoUsage) {
  const limited = (Object.keys(windows) as (keyof GoUsage)[]).filter(
    (key) => usage[key].status !== 'ok' || usage[key].percent >= 100,
  )
  if (!limited.length) return
  const reset = Math.max(...limited.map((key) => Date.parse(usage[key].resetsAt)))
  const time = new Date(reset).toLocaleString('zh-CN', { hour12: false })
  const names = limited.map((key) => windows[key]).join('、')
  return `Go 已达订阅限额（${names}），预计本地时间 ${time} 恢复，未改用其他连接`
}

const connectCodes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])
const knownCodes = new Set([
  ...connectCodes,
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_RES_CONTENT_LENGTH_MISMATCH',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])

// fetch wraps Undici errors in a TypeError. A socket reset or generic timeout
// does not prove that the POST never reached the provider.
export function transportError(error: unknown): { code?: string; unsent: boolean } {
  const outer = error as NodeJS.ErrnoException | undefined
  const cause = (outer?.code ? outer : (outer?.cause ?? outer)) as NodeJS.ErrnoException | undefined
  const code = cause?.code && knownCodes.has(cause.code) ? cause.code : undefined
  if (cause instanceof AggregateError) {
    return {
      code,
      unsent: cause.errors.length > 0 && cause.errors.every((e) => transportError(e).unsent),
    }
  }
  return {
    code,
    unsent:
      !!code &&
      (!cause?.syscall || ['getaddrinfo', 'connect'].includes(cause.syscall)) &&
      (connectCodes.has(code) ||
        (cause?.syscall === 'connect' &&
          ['ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code))),
  }
}
