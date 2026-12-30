import { hasActualDocumentSecret } from '../workspace/hub-journal-evidence'

export function diagnostic(error: unknown, limit = 240) {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (
    hasActualDocumentSecret(raw) ||
    /(?:token|password|authorization)\s*[:=]|\S+:\/\/\S+@/i.test(raw)
  )
    return '敏感信息已隐藏'
  return raw.replace(/\s+/g, ' ').trim().slice(0, limit) || '无详细信息'
}

export class ReportFailure extends Error {
  constructor(
    readonly kind: 'offline' | 'transient' | 'unknown' | 'running',
    detail?: string,
  ) {
    const label = {
      offline: '等待主机上线',
      transient: '远端汇报暂不可用',
      unknown: '结果待核对',
      running: '远端仍在运行',
    }[kind]
    super(label + (detail ? '：' + diagnostic(detail) : ''))
  }
}
export async function withSignal<T>(signal: AbortSignal, task: Promise<T>): Promise<T> {
  const abort = () => rejectAbort(signal.reason)
  let rejectAbort: (reason: unknown) => void
  const stopped = new Promise<never>((_, reject) => {
    rejectAbort = reject
  })
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    return await Promise.race([task, stopped])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
