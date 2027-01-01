import { expect, it } from 'vitest'
import { formatRecentDiagnosticEntries, type DiagnosticLogLevel } from './diagnostics'

const at = (minutesAgo: number) => new Date(1_800_000_000_000 - minutesAgo * 60_000).toISOString()
const log = (minutesAgo: number, level: DiagnosticLogLevel, message: string) => ({
  timestamp: at(minutesAgo),
  level,
  source: 'main' as const,
  message,
})

it('报告只取最近 30 分钟，并保留更早的警告和错误', () => {
  const text = formatRecentDiagnosticEntries(
    [
      log(90, 'info', '旧普通日志'),
      log(80, 'error', '旧错误'),
      log(5, 'info', 'x'.repeat(1000)),
      log(1, 'error', 'y'.repeat(1000)),
    ],
    at(0),
  ).join('\n')
  expect(text).not.toContain('旧普通日志')
  expect(text).toContain('旧错误')
  expect(text).toContain('仅列 3 条')
  expect(text).not.toContain('x'.repeat(401))
  expect(text).toContain('y'.repeat(1000))
})
