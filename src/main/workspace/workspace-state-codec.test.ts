import { it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  getWorkspaceId,
  getOwnerStateStem,
  getCandidateCentralWorkspaceIds,
  getEmptyOwnerWorkspaceId,
  decodeCentralState,
} from './workspace-state-codec'

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16)
it.each([undefined, null, '', 'owner'])(
  'preserves owner identity bytes and lookup order for %s',
  (owner) => {
    const key = (path: string) => hash(String(owner) + '\0' + path)
    const empty = (path: string) => hash('\0' + path)
    expect(getWorkspaceId('/path', owner)).toBe(key('/path'))
    expect(getWorkspaceId(null, owner)).toBe(owner ? key('global') : 'global')
    expect(getEmptyOwnerWorkspaceId('/path')).toBe(empty('/path'))
    expect(getCandidateCentralWorkspaceIds('/path', owner, '/old')).toEqual([
      ...new Set([key('/path'), key('/old'), ...(!owner ? [empty('/path'), empty('/old')] : [])]),
    ])
    expect(getOwnerStateStem(owner)).toBe(owner ? hash(owner) : 'unowned')
  },
)
it('keeps readable future bindings and indexes, rejects duplicate identities only for supported writes', () => {
  const personal = { workspacePath: '/mine', projectId: 'mine' }
  const fixedSpaces = { version: 1, personal, company: null, legacyDefaultPath: '' }
  const state = {
    version: 99,
    workspaces: {},
    localWorkspaces: { x: { workspacePath: '/path' } },
    fixedSpaces,
  }
  const decode = (value: unknown) => decodeCentralState(Buffer.from(JSON.stringify(value)))
  expect(decode(state)).toEqual(state)
  const invalid = { ...state, fixedSpaces: { ...fixedSpaces, company: personal } }
  expect(decode(invalid)).toEqual({ version: 99, workspaces: {}, localWorkspaces: {} })
  expect(() => decode({ ...invalid, version: 2 })).toThrow('重复')
})
