import { expect, it } from 'vitest'
import { normalizeAgentRuntimeBinding, supportsManualCompaction } from './agent-runtime'

it('preserves the own-login Claude binding and supports manual compaction', () => {
  const binding = normalizeAgentRuntimeBinding({ kind: 'claude-local' })
  expect(binding).toEqual({ kind: 'claude-local' })
  expect(supportsManualCompaction(binding)).toBe(true)
})
