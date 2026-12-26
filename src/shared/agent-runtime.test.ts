import { expect, it } from 'vitest'
import {
  normalizeAgentRuntimeBinding,
  supportsContextUsageReporting,
  supportsManualCompaction,
} from './agent-runtime'

it('preserves the own-login Claude binding and supports manual compaction', () => {
  const binding = normalizeAgentRuntimeBinding({ kind: 'claude-local' })
  expect(binding).toEqual({ kind: 'claude-local' })
  expect(supportsManualCompaction(binding)).toBe(true)
})

it('reports context usage support only for runtimes with reliable reporting', () => {
  expect(supportsContextUsageReporting({ kind: 'codex' })).toBe(true)
  expect(supportsContextUsageReporting({ kind: 'claude-code' })).toBe(true)
  expect(supportsContextUsageReporting({ kind: 'claude-local' })).toBe(true)
  expect(supportsContextUsageReporting({ kind: 'acp', implementationId: 'agy' })).toBe(false)
  expect(supportsContextUsageReporting({ kind: 'acp', implementationId: 'opencode' })).toBe(false)
  expect(supportsContextUsageReporting({ kind: 'acp', implementationId: 'codex-acp' })).toBe(false)
  expect(supportsContextUsageReporting(null)).toBe(false)
})
