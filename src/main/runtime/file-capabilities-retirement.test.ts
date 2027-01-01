import { expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { GitWorkspaceService } from '../git/git-workspace-service'
import { historyIpcContracts } from '../../shared/ipc/history-contract'

it('exposes history lookup only and retires the dedicated Git and task executors', () => {
  expect(Object.keys(historyIpcContracts).sort()).toEqual([
    'getAffair',
    'getSession',
    'list',
    'read',
  ])
  expect(GitWorkspaceService.prototype).not.toHaveProperty('commitPaths')
  expect(GitWorkspaceService.prototype).not.toHaveProperty('verifyWorkCommit')
  for (const dir of ['main', 'shared', 'renderer/src/features'])
    expect(existsSync('src/' + dir + '/work' + '-task')).toBe(false)
})
