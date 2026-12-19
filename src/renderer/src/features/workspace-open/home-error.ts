// Turn an IPC rejection into a short, user-facing reason. Electron prefixes main-process errors
// with the channel name; strip it and cap the length so stack-like text never floods the card.
export function homeErrorReason(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error ?? ''))
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:\w*Error:\s*)+/, '')
    .split('\n')[0]
    .trim()
    .replace(/[。.！!]+$/, '')
  if (!text) return '未知错误'
  return text.length > 160 ? text.slice(0, 160) + '…' : text
}
