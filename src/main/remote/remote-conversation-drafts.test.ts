import { mkdtemp, readdir, stat, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import { remoteAgentComposerKey } from '../../shared/cclink-runtime'
import { remoteDraftRequestSchema } from '../../shared/ipc/remote-conversation-drafts'
import { RemoteConversationDrafts } from './remote-conversation-drafts'

const ref = remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'workspace', path: '/repo' })
const row = {
  key: remoteAgentComposerKey(ref, 'session'),
  endpointId: ref.endpointId,
  items: [],
  draft: { text: 'original' },
}
const scope = { transport: 'cclink' as const, account: 'owner-personal-id' }
const snapshot = { version: 1 as const, entries: [row] }
it('isolates current accounts and local owners, rejects stale reads, quarantines corruption and caps writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-composers-'))
  try {
    let account: string | null = scope.account
    let local = 'local:private'
    const reopen = () =>
      new RemoteConversationDrafts(
        root,
        () => local,
        () => account,
      )
    const disk = reopen()
    await disk.access(remoteDraftRequestSchema.parse({ ...scope, snapshot }))
    expect(await reopen().access(scope)).toEqual(snapshot)
    const [name] = await readdir(root)
    const file = join(root, name)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(name + (await readFile(file, 'utf8'))).not.toMatch(/owner-personal-id|local:private/)
    const pending = disk.access(scope)
    account = 'second'
    await expect(pending).rejects.toThrow('所属用户')
    await expect(disk.access({ ...scope, snapshot })).rejects.toThrow()
    expect(await disk.access({ ...scope, account })).toMatchObject({ entries: [] })
    account = null
    await expect(disk.access(scope)).rejects.toThrow()
    expect(await disk.access({ transport: 'codexhost' })).toMatchObject({ entries: [] })
    account = scope.account
    local = 'local:other'
    expect(await disk.access(scope)).toMatchObject({ entries: [] })
    local = 'local:private'
    const large = '中'.repeat(2 * 1024 * 1024)
    const entries = [1, 2, 3].map((i) => ({
      ...row,
      key: remoteAgentComposerKey(ref, String(i)),
      draft: { text: large },
    }))
    await expect(disk.access({ ...scope, snapshot: { version: 1, entries } })).rejects.toThrow(
      '16 MiB',
    )
    expect(await disk.access(scope)).toEqual(snapshot)
    await writeFile(file, '{broken')
    expect(await reopen().access(scope)).toMatchObject({ entries: [] })
    await disk.access({ ...scope, snapshot })
    const original = (await readdir(root)).find((f) => f.includes('.corrupt-'))!
    expect(await readFile(join(root, original), 'utf8')).toBe('{broken')
    expect(await reopen().access(scope)).toEqual(snapshot)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects unexpected identity, attachment and grant fields, mismatched transport and unsupported versions', () => {
  for (const bad of [
    { ...row, token: 'secret' },
    { ...row, endpointId: 'wrong' },
    { ...row, draft: { text: '', images: ['bytes'] } },
    { ...row, terminalMounts: ['grant'] },
  ]) {
    expect(
      remoteDraftRequestSchema.safeParse({ ...scope, snapshot: { version: 1, entries: [bad] } })
        .success,
    ).toBe(false)
  }
  expect(
    remoteDraftRequestSchema.safeParse({ ...scope, snapshot: { ...snapshot, version: 2 } }).success,
  ).toBe(false)
  expect(remoteDraftRequestSchema.safeParse({ transport: 'codexhost', snapshot }).success).toBe(
    false,
  )
})

it('recovers valid entries around a damaged entry and preserves the complete original', async () => {
  const root = await mkdtemp(join(tmpdir(), 'partial-composers-'))
  try {
    const disk = new RemoteConversationDrafts(
      root,
      () => 'local',
      () => scope.account,
    )
    await disk.access({ ...scope, snapshot })
    const [name] = await readdir(root)
    const another = { ...row, key: remoteAgentComposerKey(ref, 'other') }
    const bytes = JSON.stringify({ version: 1, entries: [row, { bad: true }, another] })
    await writeFile(join(root, name), bytes)
    for (let i = 0; i < 2; i++)
      expect(await disk.access(scope)).toMatchObject({ entries: [row, another] })
    const original = (await readdir(root)).find((f) => f.includes('.corrupt-'))!
    expect(await readFile(join(root, original), 'utf8')).toBe(bytes)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
