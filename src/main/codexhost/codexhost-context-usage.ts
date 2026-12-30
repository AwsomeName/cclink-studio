import type { AgentContextUsageSnapshot } from '../../shared/agent-protocol'
import { record } from './codexhost-client'

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

/**
 * `codexhost/thread/usage/inspect` → context window snapshot. Hosts report used and window tokens,
 * or only a percentage. The other counters are cumulative and say nothing about the window.
 */
export function codexHostContextUsage(
  result: unknown,
  now = Date.now(),
): AgentContextUsageSnapshot | undefined {
  const usage = record(record(result)['usage'])
  const used = count(usage['contextUsedTokens'])
  const size = count(usage['contextWindowTokens'])
  const known = used !== undefined && !!size
  const percentage = known ? (used / size) * 100 : count(usage['contextUsagePercent'])
  if (percentage === undefined) return undefined
  return {
    totalTokens: known ? used : 0,
    maxTokens: known ? size : 0,
    rawMaxTokens: known ? size : 0,
    percentage: Math.min(100, Math.round(percentage * 10) / 10),
    model: '',
    categories: [],
    autoCompactThreshold: null,
    isAutoCompactEnabled: null,
    capturedAt: now,
  }
}
