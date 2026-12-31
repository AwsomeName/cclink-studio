import { describe, it, expect, vi } from 'vitest'
import { readHostGit } from './codexhost-git'
import { gitIpcContracts } from '../../shared/git'
import { CodexHostClient } from './codexhost-client'

const ref = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'mac',
  workspaceId: '/repo',
  path: '/repo',
} as const
const scope = { threadId: 'scope-only', realRoot: ref.path }
const data = {
  isGitRepo: true,
  branch: 'main',
  headSha: 'f'.repeat(40),
  repoRoot: ref.path,
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  staged: [{ path: 'a.txt', status: 'added' }],
  unstaged: [
    { path: 'a.txt', status: 'modified' },
    { path: 'b', status: 'untracked' },
  ],
  conflicted: [],
  stagedTotals: { additions: 1, deletions: 0 },
  unstagedTotals: { additions: 1, deletions: 1 },
  canWrite: true,
}
const query = { ref, action: 'status' } as const
const check = () => {}
const workspaceFiles = vi.fn(async () => ({ ok: false as const, code: 'missing', message: '' }))
const signal = new AbortController().signal
describe('CodexHost Web Git', () => {
  it('keeps the renderer outside session, repository and command selection', () => {
    const parse = (p: unknown) => gitIpcContracts.readRemote.parseArgs([p])
    expect(parse(query)).toEqual([query])
    for (const action of ['fetch', 'commit', 'push', 'pull', 'stage', 'discard'])
      expect(() => parse({ ref, action })).toThrow()
    for (const key of ['repoPath', 'sessionId', 'command', 'force'])
      expect(() => parse({ ...query, [key]: 'x' })).toThrow()
    for (const path of [
      '/etc/x',
      '../x',
      'a/../x',
      '.git/config',
      'bad\\path',
      'a//b',
      'bad\u0000',
    ])
      expect(() =>
        parse({ ref, action: 'diff', revision: 'a'.repeat(64), path, area: 'staged' }),
      ).toThrow()
  })
  it('deduplicates staged paths and rechecks membership and revision before issuing a diff', async () => {
    const readGit = vi.fn().mockResolvedValue(data)
    const result = await readHostGit({ readGit, workspaceFiles }, scope, query, signal, check)
    if (result.kind !== 'status') throw Error()
    expect(result.snapshot).toMatchObject({
      changeCount: 2,
      stagedCount: 1,
      unstagedCount: 1,
      untrackedCount: 1,
    })
    expect(result.snapshot.checkedAt).toBeUndefined()
    const input = {
      ref,
      revision: result.snapshot.revision,
      action: 'diff',
      area: 'staged',
      path: 'a.txt',
    } as const
    for (const bad of [
      { ...input, path: 'b' },
      { ...input, revision: 'e'.repeat(64) },
    ])
      expect(await readHostGit({ readGit, workspaceFiles }, scope, bad, signal, check)).toEqual({
        kind: 'error',
        code: 'changed',
      })
    expect(readGit).toHaveBeenCalledTimes(3)
    readGit.mockResolvedValueOnce(data).mockResolvedValueOnce({
      scope: 'staged',
      path: 'a.txt',
      patch: 'visible',
      binary: false,
      tooLarge: false,
      newContent: 'hidden',
    })
    const diff = await readHostGit({ readGit, workspaceFiles }, scope, input, signal, check)
    expect(diff).toMatchObject({ kind: 'diff', diff: { content: 'visible' } })
    expect(JSON.stringify(diff)).not.toContain('hidden')
    expect(readGit).toHaveBeenLastCalledWith(
      'scope-only',
      { action: 'diff', repoPath: '/repo', scope: 'staged', path: 'a.txt' },
      signal,
    )
  })
  it.each([
    ['https://github.com/org/demo.git', 'org/demo'],
    ['git@github.com:org/demo.git', 'org/demo'],
    ['https://user:secret-token@github.com/org/demo', 'org/demo'],
    ['https://gitlab.com/org/demo.git', null],
  ])('exposes only the GitHub name of origin %s', async (url, expected) => {
    const text = `[remote "backup"]\n\turl = https://github.com/x/backup\n[remote "origin"]\n\turl = ${url}\n`
    const files = vi.fn(async () => ({
      ok: true as const,
      value: { absolutePath: '/repo/.git/config', bytes: text.length, text, eof: true },
    }))
    const readGit = vi.fn().mockResolvedValue(data)
    const result = await readHostGit(
      { readGit, workspaceFiles: files },
      scope,
      query,
      signal,
      check,
    )
    if (result.kind !== 'status') throw Error()
    expect(result.snapshot.githubRepository).toBe(expected)
    expect(JSON.stringify(result)).not.toContain('secret-token')
  })
  it('keeps Git status usable when the config is missing or resolves outside the project', async () => {
    const readGit = vi.fn().mockResolvedValue(data)
    const outside = vi.fn(async () => ({
      ok: true as const,
      value: { absolutePath: '/other/config', bytes: 1 },
    }))
    for (const files of [workspaceFiles, outside]) {
      files.mockClear()
      const result = await readHostGit(
        { readGit, workspaceFiles: files },
        scope,
        query,
        signal,
        check,
      )
      expect(result).toMatchObject({ kind: 'status' })
      if (result.kind === 'status') expect(result.snapshot.githubRepository).toBeUndefined()
      expect(files).toHaveBeenCalledTimes(1)
    }
  })
  it('rejects a discovered parent or child repository and an unrelated history', async () => {
    for (const repoRoot of ['/', '/repo/nested']) {
      const readGit = vi.fn().mockResolvedValue({ ...data, repoRoot })
      expect(await readHostGit({ readGit, workspaceFiles }, scope, query, signal, check)).toEqual({
        kind: 'error',
        code: 'outside',
      })
    }
    const readGit = vi.fn().mockResolvedValue(data)
    const result = await readHostGit({ readGit, workspaceFiles }, scope, query, signal, check)
    if (result.kind !== 'status') throw Error()
    readGit.mockResolvedValueOnce(data).mockResolvedValueOnce({
      commits: [
        { sha: '1'.repeat(40), authorName: 'sample', authoredAt: '2026-12-23', subject: 'wrong' },
      ],
    })
    expect(
      await readHostGit(
        { readGit, workspaceFiles },
        scope,
        { ref, action: 'log', revision: result.snapshot.revision },
        signal,
        check,
      ),
    ).toEqual({ kind: 'error', code: 'changed' })
  })
  it('uses fixed Web Git routes and bounded arguments without exposing extra request fields', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ result: { ok: true, value: data } }))
    const client = new CodexHostClient({
      origin: 'http://127.0.0.1:4410',
      token: 'fake-token',
      fetchImpl,
    })
    await client.readGit('sample', { action: 'log', repoPath: '/repo' }, signal)
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:4410/api/codexhost/git/log',
      expect.objectContaining({
        body: expect.stringContaining(
          '"args":{"sessionId":"sample","repoPath":"/repo","limit":30}',
        ),
      }),
    )
    await expect(client.readGit('sample', { action: 'push' } as never, signal)).rejects.toThrow()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
