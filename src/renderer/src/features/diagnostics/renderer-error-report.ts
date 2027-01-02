import { formatRendererErrorReport, type RendererErrorInput } from '@shared/renderer-errors'

export const RENDERER_ERROR_SECTION_TITLE = '界面崩溃记录（重启后保留）'

/** 界面已经出错时调用：只上报，不抛错，也不依赖任何 store。 */
export function reportRendererError(
  kind: RendererErrorInput['kind'],
  area: string,
  error: unknown,
  componentStack?: string | null,
): void {
  try {
    const record = window.cclinkStudio?.diagnostics?.recordRendererError
    if (!record) return
    const isError = error instanceof Error
    void record({
      kind,
      area,
      message: isError ? `${error.name}: ${error.message}` : String(error),
      ...(isError && error.stack ? { stack: error.stack } : {}),
      ...(componentStack ? { componentStack } : {}),
    }).catch(() => undefined)
  } catch {
    // 记录失败不能影响错误页显示。
  }
}

/** 首屏出现前的错误没有错误页，只会留下一片空白；界面已显示后的脚本错误不算崩溃。 */
export function installStartupErrorReport(root: HTMLElement): void {
  const report = (error: unknown): void => {
    if (root.childElementCount === 0) reportRendererError('startup', '整个窗口', error)
  }
  window.addEventListener('error', (event) => report(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => report(event.reason))
}

export async function collectRendererErrors(): Promise<string> {
  return formatRendererErrorReport(await window.cclinkStudio.diagnostics.getRendererErrors())
}
