import { ProjectJournal } from './project-affair-journal'
import { afterEach, beforeEach, it, expect, vi, describe } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, realpath, rm, writeFile, readFile } from 'node:fs/promises'
import { FileService } from '../fs/file-service'
import { ProjectAffairFiles } from './project-affair-files'
import { GitExecutor } from '../git-backup/git-executor'
import { ProjectAffairHarness } from './project-affair-harness'
import type { GenerateAffair } from './project-research'
import type {
  ProjectAffairSnapshot,
  ProjectAdvance,
} from '../../shared/project-affair/project-affair'
import { codePaths } from './project-code'
const home = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => home.path }, shell: {} }))
let root: string, task: ProjectAffairSnapshot, files: FileService, h: ProjectAffairHarness
const git = async (...args: string[]) =>
  (
    await new GitExecutor({ isolatedConfig: true }).run(root, [
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ])
  ).stdout
const access = <T>(fn: () => Promise<T>) =>
  files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, fn)
const worker = vi.fn<GenerateAffair>()
const source = 'module.exports = 1\n'
const edit = (n: number) =>
  JSON.stringify({ edits: [{ path: 'sum.js', before: '= 1', after: '= ' + n }] })
function restart() {
  const service = new ProjectAffairFiles(files)
  h = new ProjectAffairHarness(service, join(home.path, 'receipts'), worker, () => {})
  return service
}
const read = () => h.read(root, task.path)
async function request(action: ProjectAdvance['action']) {
  const a = await read()
  return { action, id: task.id, path: task.path, revision: a.execution!.revision }
}
async function advance(action: ProjectAdvance['action']) {
  await h.command(root, await request(action))
  await h.settled(root, task.id)
  return (await read()).execution!
}
it('rejects traversals and hidden paths', () => {
  for (const name of [
    '../file.js',
    '/tmp/abc.js',
    '.git/hooks/test.js',
    'a/.config/x.js',
    'package.json',
    '交办/a.js',
    'node_modules/a.js',
  ])
    expect(() => codePaths('## 代码修改\n- ' + name)).toThrow()
})
describe.skipIf(process.platform !== 'darwin')('Git worktree with actual offline commands', () => {
  beforeEach(async () => {
    home.path = await realpath(await mkdtemp(join(tmpdir(), 'affair-code-')))
    root = await mkdtemp(join(home.path, 'repo-'))
    files = new FileService({ getActiveWorkspace: () => root })
    const service = restart()
    worker.mockReset().mockImplementation(async (role, prompt) =>
      role === 'execute'
        ? edit(3)
        : JSON.stringify({
            checks: JSON.parse(prompt.split('\n').at(-1)!).checks.map(
              (_: unknown, index: number) => ({ index, pass: true, reason: '满足要求' }),
            ),
          }),
    )
    await git('init', '-q')
    await writeFile(join(root, 'sum.js'), source)
    await writeFile(join(root, 'other.txt'), 'initial')
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ scripts: { typecheck: 'node --check sum.js', test: 'node check.cjs' } }),
    )
    await writeFile(
      join(root, 'check.cjs'),
      `const fs=require('fs')
try{fs.readFileSync(${JSON.stringify(join(root, 'other.txt'))});process.exit(7)}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}
try{fs.writeFileSync(${JSON.stringify(join(root, 'probe'))},'x',{flag:'wx'});process.exit(8)}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}
if(require('./sum.js')!==3){console.error('expected three');process.exit(9)}
`,
    )
    await git('add', '--', 'sum.js', 'other.txt', 'package.json', 'check.cjs')
    await git(
      '-c',
      'user.email=example@example.invalid',
      '-c',
      'user.name=example',
      'commit',
      '-qm',
      'fixture',
    )
    await writeFile(join(root, 'other.txt'), 'unrelated')
    await git('add', '--', 'other.txt')
    await writeFile(join(root, 'other.txt'), 'another change')
    await access(async () => {
      task = await service.create(root, {
        root,
        title: '求和',
        goal: '返回三',
        acceptance: '通过测试',
        codePaths: 'sum.js',
      })
    })
  })
  afterEach(async () => {
    await h.stop()
    await rm(home.path, { recursive: true, force: true })
  })
  it(
    'feeds the actual exit code to the next attempt, reviews once and only applies approved bytes',
    () =>
      access(async () => {
        worker.mockResolvedValueOnce(edit(2))
        const run = await advance('auto')
        expect(run.status, run.message).toBe('approval')
        expect(worker.mock.calls.map((c) => c[0])).toEqual(['execute', 'execute', 'evaluate'])
        expect(worker.mock.calls[1][1]).toContain('test exit 9')
        expect(worker.mock.calls[1][1]).toContain('expected three')
        expect(run.code?.diff).toContain('+module.exports = 3')
        expect(run.code?.gates?.map((g) => g.exitCode)).toEqual([0, 0])
        expect(await readFile(join(root, 'sum.js'), 'utf8')).toBe(source)
        await expect(advance('merge')).rejects.toThrow(/审阅/)
        await advance('reviewed')
        restart()
        expect(await advance('merge')).toMatchObject({ status: 'done' })
        expect(await readFile(join(root, 'sum.js'), 'utf8')).toBe('module.exports = 3\n')
        expect(await readFile(join(root, 'other.txt'), 'utf8')).toBe('another change')
        expect(await git('show', ':other.txt')).toBe('unrelated')
        expect(await git('show', ':sum.js')).toBe(source)
        expect((await git('worktree', 'list', '--porcelain')).match(/^worktree /gm)).toHaveLength(1)
      }),
    50000,
  )
  it(
    'returns a revision for changes, invalidates old approval and protects dirty target',
    () =>
      access(async () => {
        expect((await advance('auto')).status).toBe('approval')
        await advance('reviewed')
        const stale = await request('merge')
        await advance('reject')
        await expect(h.command(root, stale)).rejects.toThrow(/变化/)
        expect((await advance('auto')).code?.reviewed).toBe(false)
        await advance('reviewed')
        await writeFile(join(root, 'sum.js'), 'local')
        await expect(advance('merge')).rejects.toThrow(/改动/)
        expect(await readFile(join(root, 'sum.js'), 'utf8')).toBe('local')
      }),
    50000,
  )
  it(
    'stops before evaluation on two consecutive gate failures',
    () =>
      access(async () => {
        worker.mockResolvedValue(edit(2))
        const r = await advance('auto')
        expect(r, r.message).toMatchObject({ status: 'decision', stalls: 2 })
        expect(worker).toHaveBeenCalledTimes(2)
        await expect(advance('reviewed')).rejects.toThrow()
      }),
    50000,
  )
  it(
    'reconciles a crash after applying a patch without replaying it',
    () =>
      access(async () => {
        const run = await advance('auto')
        expect(run.status, run.message).toBe('approval')
        expect(run.report).toContain('+module.exports = 3')
        await advance('reviewed')
        const original = ProjectJournal.prototype.commit
        const spy = vi.spyOn(ProjectJournal.prototype, 'commit').mockImplementation(function (
          this: ProjectJournal,
          ...args
        ) {
          if (args[2].phase === 'done') throw Error('interrupt')
          return original.apply(this, args)
        })
        try {
          await expect(advance('merge')).rejects.toThrow('interrupt')
        } finally {
          spy.mockRestore()
        }
        restart()
        expect((await read()).execution?.code?.merging).toBe(true)
        await expect(advance('merge')).rejects.toThrow(/差异/)
        expect((await advance('reconcile')).status).toBe('done')
        expect(await readFile(join(root, 'sum.js'), 'utf8')).toBe('module.exports = 3\n')
      }),
    45000,
  )
  it(
    'blocks edits outside scope and never accepts an old HEAD or a modified gate script',
    () =>
      access(async () => {
        worker.mockResolvedValueOnce(edit(3).replace('sum.js', 'check.cjs'))
        expect((await advance('auto')).status).toBe('decision')
        expect(worker).toHaveBeenCalledTimes(1)
        expect((await advance('auto')).status).toBe('approval')
        await advance('reviewed')
        const merge = await request('merge')
        const check = join(root, 'check.cjs')
        const before = await readFile(check)
        await writeFile(check, '')
        await expect(h.command(root, merge)).rejects.toThrow(/门禁/)
        await writeFile(check, before)
        await git(
          '-c',
          'user.email=example@example.invalid',
          '-c',
          'user.name=example',
          'commit',
          '-qm',
          'advance',
        )
        await expect(h.command(root, merge)).rejects.toThrow(/变化/)
        expect(await readFile(join(root, 'sum.js'), 'utf8')).toBe(source)
      }),
    45000,
  )
})
