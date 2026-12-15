import { WORKBENCH_NAME_MAX_LENGTH } from '../../shared/ipc/personalization'

/** 图标文件名由内容哈希决定，读取设置时据此拒绝任何路径。 */
export const WORKBENCH_ICON_FILE_PATTERN = /^icon-[0-9a-f]{16}\.png$/

/** 去掉控制字符并合并空白；空串表示使用默认名称。 */
export function normalizeWorkbenchName(value: unknown): string {
  if (typeof value !== 'string') return ''
  const cleaned = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}‪-‮⁦-⁩]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return Array.from(cleaned).slice(0, WORKBENCH_NAME_MAX_LENGTH).join('').trim()
}

/** 工作台名称 → Finder 文件名：不能含路径分隔符，也不能变成隐藏文件或冒充 .app。 */
export function aliasFileName(name: string, fallback: string): string {
  const clean = (value: string): string =>
    value
      .replace(/[/:]/g, '-')
      .replace(/^\.+/, '')
      .replace(/(\.app)+$/i, '')
      .trim()
  return clean(name) || clean(fallback)
}

/** 第 n 个候选文件名：「名称」「名称 2」「名称 3」…… */
export function aliasFileNameCandidate(base: string, attempt: number): string {
  return attempt <= 1 ? base : `${base} ${attempt}`
}
