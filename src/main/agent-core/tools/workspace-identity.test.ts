import { expect, it } from 'vitest'
import { executionRoot, projectIdentity } from './workspace-identity'
it('routes only signed session checkouts by project and keeps Bot file scope', () => {
  const ws = { kind: 'local' as const, workspaceKey: '/project', rootPath: '/tree' }
  expect(projectIdentity(ws)).toBe('/tree')
  const signed = { ...ws, execution: 'session-worktree' as const }
  expect(projectIdentity(signed)).toBe('/project')
  expect(executionRoot(signed)).toBe('/tree')
})
