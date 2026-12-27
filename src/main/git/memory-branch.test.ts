import { expect, it, vi } from 'vitest'
import { deleteMemoryBranch, memoryBranch } from './memory-branch'

const installation = '01234567-89ab-4def-b123-0123456789ab'
const branch = memoryBranch(installation)
const ref = 'refs/heads/' + branch
const head = 'a'.repeat(40)
const input = { installation, branch, repository: 'alice/notes', head, valid: () => true }
const url = 'https://github.com/alice/notes.git'
function remote(...responses: (string | Error)[]) {
  const run = vi.fn(async (_root: string, args: string[]) => {
    const result = args.includes('ls-remote') || args.includes('push') ? responses.shift() : ''
    if (result instanceof Error) throw result
    if (result === undefined) throw Error('unexpected Git operation')
    return { stdout: result, stderr: '' }
  })
  const beforeSyncWrite = vi.fn(async () => {})
  return { runner: { run }, beforeSyncWrite }
}
it.each([
  'main',
  'refs/heads/main',
  'studio-memory-1234',
  branch + ':main',
  branch + '\n',
  branch.toUpperCase(),
  'studio-memory-aaaaaaaaaaaaaaaa',
])('rejects an invalid or foreign branch %s before invoking Git', async (name) => {
  const ctx = remote()
  await expect(deleteMemoryBranch({ ...input, branch: name }, url, ctx)).rejects.toThrow(/分支/)
  expect(ctx.runner.run).not.toHaveBeenCalled()
})
it('deletes only the installation ref with the reviewed tip as a lease, then verifies absence', async () => {
  const ctx = remote(head + '\t' + ref + '\n', '', '')
  await deleteMemoryBranch(input, url, ctx)
  const commands = ctx.runner.run.mock.calls.map(([, args]) =>
    args.slice(args.indexOf('submodule.recurse=false') + 1),
  )
  const inspect = ['ls-remote', '--refs', '--', url, ref]
  expect(commands).toEqual([
    ['init', '--bare'],
    inspect,
    ['push', '--no-follow-tags', '--force-with-lease=' + ref + ':' + head, '--', url, ':' + ref],
    inspect,
  ])
  expect(ctx.beforeSyncWrite).toHaveBeenCalledWith(url)
})
it('treats a missing ref or a lost deletion receipt as success only after reading the repository', async () => {
  const ctx = remote('')
  await deleteMemoryBranch(input, url, ctx)
  expect(ctx.beforeSyncWrite).not.toHaveBeenCalled()
  await deleteMemoryBranch(input, url, remote(head + '\t' + ref, Error('lost'), ''))
  await expect(deleteMemoryBranch(input, url, remote(Error('no repository')))).rejects.toThrow()
})
it('stops on a changed head, a stale intent, or an unverified deletion', async () => {
  const line = head + '\t' + ref
  for (const response of ['b'.repeat(40) + '\t' + ref, head + '\trefs/heads/main']) {
    const ctx = remote(response)
    await expect(deleteMemoryBranch(input, url, ctx)).rejects.toThrow()
    expect(ctx.beforeSyncWrite).not.toHaveBeenCalled()
  }
  await expect(
    deleteMemoryBranch({ ...input, valid: () => false }, url, remote(line)),
  ).rejects.toThrow(/目标/)
  await expect(deleteMemoryBranch(input, url, remote(line, '', line))).rejects.toThrow(/仍存在/)
  await expect(deleteMemoryBranch(input, url, remote(line, Error('denied'), line))).rejects.toThrow(
    'denied',
  )
})

it('requires a local receipt whenever the installation ref still exists', async () => {
  const ctx = remote(head + '\t' + ref)
  const missing = { ...input, head: undefined }
  await expect(deleteMemoryBranch(missing, url, ctx)).rejects.toThrow('缺少本机同步回执')
  expect(ctx.beforeSyncWrite).not.toHaveBeenCalled()
  expect(ctx.runner.run.mock.calls.some(([, args]) => args.includes('push'))).toBe(false)
  await expect(deleteMemoryBranch(missing, url, remote(''))).resolves.toBeUndefined()
})
