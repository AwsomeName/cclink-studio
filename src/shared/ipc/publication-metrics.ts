import type { LocalWorkspaceRef } from '../workspace-ref'
import { defineIpcCall } from './contract'

/** 能从公开作品页自动读取数据的平台；其余平台只能手工录入。 */
export const PUBLICATION_METRICS_PLATFORMS = ['csdn', 'zhihu', 'juejin'] as const
export type PublicationMetricsPlatform = (typeof PUBLICATION_METRICS_PLATFORMS)[number]

export const PUBLICATION_METRIC_KEYS = ['views', 'likes', 'favorites', 'comments'] as const
export type PublicationMetricKey = (typeof PUBLICATION_METRIC_KEYS)[number]

export function isPublicationMetricsPlatform(
  value: string | undefined,
): value is PublicationMetricsPlatform {
  return (PUBLICATION_METRICS_PLATFORMS as readonly string[]).includes(value ?? '')
}

function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./u, '')
}

/**
 * 作品链接只有是 HTTPS、且与账号网站同域（或其子域）时，才允许用该账号的登录环境打开。
 * 渲染进程打开作品页和主进程自动读取共用这一条规则。
 */
export function workUrlMatchesSite(workUrl: string, siteOrigin: string): boolean {
  try {
    const work = new URL(workUrl)
    const site = new URL(siteOrigin)
    if (work.protocol !== 'https:' || work.username || work.password) return false
    const w = bareHost(work.hostname)
    const s = bareHost(site.hostname)
    return w === s || w.endsWith('.' + s)
  } catch {
    return false
  }
}

/** approximate: 页面上是“1.2万”“10w+”“999+”这类约数，value 只是下限或四舍五入值。 */
export interface PublicationMetricValue {
  value: number
  approximate: boolean
}

export interface PublicationPageComment {
  /** 由平台评论 ID 或作者+正文推导的稳定 ID，重复读取不变。 */
  commentId: string
  author: string
  /** 来自第三方页面的不可信纯文本。 */
  text: string
}

export interface PublicationPageReading {
  platform: PublicationMetricsPlatform
  readAt: string
  /** complete: 该平台页面公开展示的指标都读到了；partial: 有指标没读到。 */
  status: 'complete' | 'partial'
  metrics: Record<PublicationMetricKey, PublicationMetricValue | null>
  /** 页面上本应有但没读到的指标。 */
  missing: PublicationMetricKey[]
  /** 该平台公开页面本来就不展示的指标。 */
  notShown: PublicationMetricKey[]
  comments: PublicationPageComment[]
}

export type PublicationMetricsErrorCode =
  | 'INVALID_INPUT'
  | 'SERVICE_UNAVAILABLE'
  | 'WORKSPACE_REQUIRED'
  | 'WORKSPACE_INACTIVE'
  | 'NOT_PUBLISHED'
  | 'UNSUPPORTED_PLATFORM'
  | 'SITE_MISMATCH'
  | 'ACCOUNT_UNAVAILABLE'
  | 'BUSY'
  | 'LOGIN_REQUIRED'
  | 'VERIFICATION_REQUIRED'
  | 'NOT_FOUND'
  | 'UNRECOGNIZED'
  | 'PAGE_CHANGED'
  | 'FAILED'

export type ReadPublicationMetricsResult =
  | { success: true; data: PublicationPageReading }
  | { success: false; error: { code: PublicationMetricsErrorCode; message: string } }

/** 只传工作空间和事务 ID；作品链接、账号和登录环境全部由主进程查出。 */
export interface ReadPublicationMetricsInput {
  workspaceRef: LocalWorkspaceRef
  affairId: string
}

export interface PublicationMetricsApiContract {
  readFromPage(input: ReadPublicationMetricsInput): Promise<ReadPublicationMetricsResult>
}

export const publicationMetricsIpc = {
  readFromPage: defineIpcCall<[ReadPublicationMetricsInput], ReadPublicationMetricsResult>(
    'publication-metrics:read-from-page',
  ),
} as const
