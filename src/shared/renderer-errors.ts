import { sanitizeDiagnosticText } from './diagnostics'

/**
 * 界面崩溃记录。
 *
 * 白屏后用户会重新加载或重启，界面内存日志随之清空。这里只收真正让界面消失的错误，
 * 由主进程单独落盘，不与切换轨迹共用容量，避免被日常记录挤掉。
 */

/** render：界面渲染出错；startup：首屏出现前出错；process-gone：界面进程退出。 */
export type RendererErrorKind = 'render' | 'startup' | 'process-gone'

export interface RendererErrorInput {
  kind: RendererErrorKind
  /** 受影响的范围，例如整个窗口或单个面板。 */
  area: string
  message: string
  stack?: string
  componentStack?: string
}

export interface RendererErrorEntry extends RendererErrorInput {
  firstAt: string
  lastAt: string
  count: number
  appVersion: string
}

export const RENDERER_ERROR_MAX_ENTRIES = 20
const MAX_AREA_LENGTH = 80
const MAX_MESSAGE_LENGTH = 1_000
const MAX_STACK_LENGTH = 6_000
const KINDS: Record<RendererErrorKind, string> = {
  render: '渲染出错',
  startup: '启动出错',
  'process-gone': '界面进程退出',
}

/** 只接受有界字符串，并在落盘前去掉凭证、主目录和 URL 参数。 */
export function parseRendererErrorInput(value: unknown): RendererErrorInput {
  if (!value || typeof value !== 'object') throw new Error('界面错误记录无效')
  const { kind, area, message, stack, componentStack } = value as Record<string, unknown>
  if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) throw new Error('界面错误 kind 无效')
  if (typeof area !== 'string' || typeof message !== 'string') throw new Error('界面错误内容无效')
  const optional = (name: string, text: unknown): string | undefined => {
    if (text === undefined) return undefined
    if (typeof text !== 'string') throw new Error(`界面错误 ${name} 无效`)
    return sanitizeDiagnosticText(text, MAX_STACK_LENGTH)
  }
  const safeStack = optional('stack', stack)
  const safeComponentStack = optional('componentStack', componentStack)
  return {
    kind: kind as RendererErrorKind,
    area: sanitizeDiagnosticText(area, MAX_AREA_LENGTH),
    message: sanitizeDiagnosticText(message, MAX_MESSAGE_LENGTH),
    ...(safeStack ? { stack: safeStack } : {}),
    ...(safeComponentStack ? { componentStack: safeComponentStack } : {}),
  }
}

export function formatRendererErrorReport(entries: readonly RendererErrorEntry[]): string {
  if (entries.length === 0) return '- 没有界面崩溃记录'
  return [...entries]
    .reverse()
    .map((entry) =>
      [
        `### ${entry.lastAt} · ${KINDS[entry.kind]} · ${entry.area}`,
        `- 版本：${entry.appVersion} · 次数：${entry.count}` +
          (entry.count > 1 ? ` · 首次：${entry.firstAt}` : ''),
        `- 错误：${entry.message}`,
        ...(entry.stack ? ['- 调用栈：', '```', entry.stack.trim(), '```'] : []),
        ...(entry.componentStack
          ? ['- 组件位置：', '```', entry.componentStack.trim(), '```']
          : []),
      ].join('\n'),
    )
    .join('\n\n')
}
