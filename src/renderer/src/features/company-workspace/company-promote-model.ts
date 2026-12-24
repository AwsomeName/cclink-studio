import type { CompanyWorkspaceSnapshot } from '@shared/company-workspace/company-workspace-types'

export type CompanyPromoteModule =
  | 'accounts'
  | 'web'
  | 'phone'
  | 'creation'
  | 'publish'
  | 'operations'

export const COMPANY_PROMOTE_MODULES: ReadonlyArray<{ id: CompanyPromoteModule; label: string }> = [
  { id: 'accounts', label: '网站与账号' },
  { id: 'web', label: '内置 Web' },
  { id: 'phone', label: 'Android 手机' },
  { id: 'creation', label: '创作与适配' },
  { id: 'publish', label: '宣发投递' },
  { id: 'operations', label: '运营效果' },
]

export const FINAL_DRAFT_DIR = '运营/定稿'

export {
  articlePlatformForOrigin,
  readFinalDraftFields,
} from '@shared/article-publishing/final-draft'
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/iu.test(path)
}

export function joinWorkspacePath(root: string, relative: string): string {
  return root.replace(/[\\/]+$/u, '') + '/' + relative
}

type Publication = CompanyWorkspaceSnapshot['publications'][number]

export function isPhoneDelivery(item: Publication): boolean {
  return Boolean(item.phoneDelivery)
}

/** Only results read back from the platform (public URL) count as works for operations. */
export function isVerifiedPublication(item: {
  status: string
  url?: string
  phoneDelivery?: Publication['phoneDelivery']
}): boolean {
  return !item.phoneDelivery && item.status === 'published' && Boolean(item.url?.trim())
}

/** 小红书的网页自动化已在主进程停用，只能走手机人工。 */
export function webPublishBlockedReason(platform: string | null): string | null {
  if (!platform) return '该账号的网站暂不支持网页发布，请改用手机。'
  if (platform === 'xiaohongshu') return '小红书网页自动发布已停用，请改用 Android 手机人工投递。'
  return null
}

export function sortPublications(items: Publication[]): Publication[] {
  return [...items].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
}

export function draftLabel(path: string, root: string): string {
  const norm = path.replaceAll('\\', '/')
  const base = root.replaceAll('\\', '/').replace(/\/+$/u, '') + '/'
  return norm.startsWith(base) ? norm.slice(base.length) : (norm.split('/').at(-1) ?? norm)
}
