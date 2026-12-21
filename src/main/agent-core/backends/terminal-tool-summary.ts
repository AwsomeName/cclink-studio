// Runtime transcripts belong to the native clients. Do not mirror PTY text into Studio events.
export function terminalToolSummary(raw: unknown): string {
  let value = raw
  for (let depth = 0; depth < 5; depth++) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value)
      } catch {
        break
      }
    } else if (Array.isArray(value)) value = value[0]
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      if (Number.isSafeInteger(record.lines) && typeof record.readAt === 'number') {
        return [
          '读取 ' +
            (typeof record.label === 'string' ? record.label.slice(0, 128) : '终端') +
            ' · ' +
            record.lines +
            ' 行',
          new Date(record.readAt).toLocaleTimeString(),
          record.truncated ? '已截断' : '',
          record.masked ? '已遮盖敏感内容' : '',
          record.status === 'exited' ? '已结束' : '',
        ]
          .filter(Boolean)
          .join(' · ')
      }
      value = record.content ?? record.text ?? record.result
    } else break
  }
  return '终端输出未展示。请核对挂载与读取权限。'
}
export function isTerminalRead(name: unknown): boolean {
  return typeof name === 'string' && /(?:^|__|studio_|\b)terminal_read_output(?:$|\W)/.test(name)
}
