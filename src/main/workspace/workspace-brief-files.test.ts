import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { workspaceBriefPath, type SaveBrief } from '../../shared/workspace-brief'
import {
  inspectCclinkStudioIndex,
  inspectCclinkStudioOutgoingHistory,
  inspectSharedTaskIndexDefinitions,
  inspectSharedTaskIndexSecrets,
  inspectSharedTaskOutgoingContent,
} from '../git/cclink-studio-path-policy'
import { GitExecutor } from '../git-backup/git-executor'
import { readBrief, writeBrief } from './workspace-brief-files'

const rollbackRace = vi.hoisted(() => ({ afterStat: undefined as (() => void) | undefined }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      if (linkSupport.beforeRename) linkSupport.beforeRename()
      return fs.renameSync(...args)
    },
    lstatSync: (...args: Parameters<typeof fs.lstatSync>) => {
      const stat = fs.lstatSync(...args)
      if (rollbackRace.afterStat) {
        queueMicrotask(rollbackRace.afterStat)
        rollbackRace.afterStat = undefined
      }
      return stat
    },
  }
})
const linkSupport = vi.hoisted(() => ({
  enabled: true,
  beforeRename: undefined as (() => void) | undefined,
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    link: (...args: Parameters<typeof fs.link>) => {
      if (!linkSupport.enabled) throw Object.assign(Error('unsupported'), { code: 'ENOTSUP' })
      return fs.link(...args)
    },
  }
})
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
let root: string
let input: SaveBrief
const run = promisify(execFile)
const git = (args: string[]) => run('git', args, { cwd: root })
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'workspace-brief-')))
  input = {
    workspacePath: root,
    expectedGitMode: 'non-git',
    brief: { version: 1, summary: '给自己看的说明', facts: [] },
    revision: null,
    tracked: false,
  }
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('reads without creating files, resolves real paths and refuses stale or corrupt saves', async () => {
  expect((await readBrief(root)).status).toBe('missing')
  await expect(readFile(join(root, workspaceBriefPath))).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(join(root, 'notes.md'), '')
  await symlink(tmpdir(), join(root, 'outside'))
  input.brief.facts = [{ id: '1', label: '位置', value: 'notes.md · outside · ../escape' }]
  const saved = await writeBrief(root, input)
  expect(saved.resolvedPaths).toEqual({ 'notes.md': 'file' })
  await expect(writeBrief(root, input)).rejects.toThrow()
  await writeFile(join(root, workspaceBriefPath), 'broken')
  expect((await readBrief(root)).status).toBe('invalid')
  await expect(
    writeBrief(root, {
      ...input,
      expectedGitMode: saved.gitMode as SaveBrief['expectedGitMode'],
      revision: saved.revision,
    }),
  ).rejects.toThrow()
  expect(await readFile(join(root, workspaceBriefPath), 'utf8')).toBe('broken')
})
it('keeps the first save private, stages only on opt-in and preserves the file on opt-out', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  const first = await writeBrief(root, input)
  expect(first.gitMode).toBe('git-local')
  expect((await git(['status', '--porcelain'])).stdout).toBe('')
  const shared = await writeBrief(root, { ...input, revision: first.revision, tracked: true })
  expect(shared.gitMode).toBe('git-tracked')
  expect((await git(['diff', '--cached', '--name-only'])).stdout.trim()).toBe(workspaceBriefPath)
  const local = await writeBrief(root, {
    ...input,
    expectedGitMode: shared.gitMode as SaveBrief['expectedGitMode'],
    revision: shared.revision,
  })
  expect(local.brief).toEqual(input.brief)
  expect((await git(['status', '--porcelain'])).stdout).toBe('')
  await writeBrief(root, {
    ...input,
    revision: local.revision,
    brief: { version: 1, summary: '', facts: [] },
  })
  expect((await readBrief(root)).status).toBe('missing')
})
it('checks staged brief contents against both secret and schema gates', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  await mkdir(join(root, '.cclink-studio'))
  await writeFile(join(root, workspaceBriefPath), '{"summary":"ghp_abcdefghijklmnopqrstuv"}')
  await git(['add', '--', workspaceBriefPath])
  const runner = { run: (_: string, args: string[]) => git(args) }
  expect(await inspectSharedTaskIndexSecrets(runner, root)).toEqual([workspaceBriefPath])
  expect(await inspectSharedTaskIndexDefinitions(runner, root)).toEqual([workspaceBriefPath])
})

it.each([
  ['Authorization: Basic dXNlcjpwYXNz', true],
  ['Basic dXNlcjpwYXNz', true],
  ['Basic usage', false],
  ['curl -H "Authorization: Bearer fixture-header"', true],
  ['curl -u deploy:fixture-only https://example.invalid/health', true],
  ['curl -udeploy:fixture-only', true],
  ['wget --user=deploy:fixture-only', true],
  ["http --user 'deploy:fixture only'", true],
  ['curl -u "deploy:fixture only"', true],
  ['curl -u deploy', false],
  ['curl -u "$USER:$PASS"', false],
  ['curl -u ${USER}:${PASS}', false],
  ['docker run -u 1000:1000', false],
  ['docker exec --user www-data:www-data', false],
  ['sort -u', false],
  ['git push -u origin main', false],
  ['部署前请核对项目说明。', false],
  ['same-task-retry-running-plan.jpeg', false],
  ['归档 task-20261213-01234567', false],
  ['AWS_SECRET_ACCESS_KEY=opaque-sample', true],
  ['API Key=opaque-sample', true],
] as const)(
  'filters %s consistently in AI, staged and outgoing content',
  async (summary, blocked) => {
    const { generateBrief } = await import('./workspace-brief-ai')
    await writeFile(join(root, 'README.md'), summary)
    const generate = vi.fn(async (_prompt: string) => JSON.stringify(input.brief))
    await generateBrief(root, generate)
    const evidence = JSON.parse(generate.mock.calls[0][0].split('\n').at(-1)!)
    expect(evidence.documents['README.md']).toBe(blocked ? undefined : summary)
    await git(['init', '-q'])
    await writeBrief(root, {
      ...input,
      expectedGitMode: 'git-local',
      tracked: true,
      brief: summary.startsWith('API Key=')
        ? { ...input.brief, facts: [{ id: '1', label: 'API Key', value: 'opaque-sample' }] }
        : { ...input.brief, summary },
    })
    const runner = new GitExecutor()
    const expected = blocked ? [workspaceBriefPath] : []
    expect(await inspectSharedTaskIndexSecrets(runner, root)).toEqual(expected)
    await commit('brief')
    expect((await inspectSharedTaskOutgoingContent(runner, root, null, 'HEAD')).sensitive).toEqual(
      expected,
    )
  },
)

it('rejects excessive length, partial rows and excess paragraphs before writing', async () => {
  for (const brief of [
    { ...input.brief, summary: '字'.repeat(301) },
    { ...input.brief, summary: '一\n二\n三' },
    { ...input.brief, facts: [{ id: '1', label: '', value: '内容' }] },
    {
      ...input.brief,
      facts: Array.from({ length: 11 }, (_, i) => ({
        id: String(i),
        label: '位置',
        value: '目录',
      })),
    },
  ])
    await expect(writeBrief(root, { ...input, brief })).rejects.toThrow()
  expect((await readBrief(root)).status).toBe('missing')
})
it('generates only from bounded project evidence without saving the proposed brief', async () => {
  const { generateBrief } = await import('./workspace-brief-ai')
  await writeFile(join(root, 'README.md'), '软件原型\n' + 'a'.repeat(2100) + '超出摘要范围')
  const generate = vi.fn(async () => JSON.stringify(input.brief))
  expect(await generateBrief(root, generate)).toEqual(input.brief)
  expect(generate).toHaveBeenCalledWith(expect.stringContaining('软件原型'))
  expect(generate).not.toHaveBeenCalledWith(expect.stringContaining('超出摘要范围'))
  expect((await readBrief(root)).status).toBe('missing')
  await expect(generateBrief(root, async () => 'bad json')).rejects.toThrow('格式')
})

it('keeps subproject ignore rules and index operations scoped to that subdirectory', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  const directory = 'nested/project [1]'
  const sub = join(root, directory)
  await mkdir(sub, { recursive: true })
  input.workspacePath = sub
  const status = async () => (await git(['status', '--porcelain', '--untracked-files=all'])).stdout
  const local = await writeBrief(sub, input)
  expect(local.gitMode).toBe('git-local')
  expect(await status()).toBe('')
  expect(await readFile(join(root, '.git/info/exclude'), 'utf8')).toContain(
    '/nested/project \\[1\\]/' + workspaceBriefPath,
  )
  const copy = directory + '/' + workspaceBriefPath + '.interrupted.tmp.original'
  await writeFile(join(root, copy), 'private')
  expect(await status()).toBe('')
  await git(['add', '-f', '--', copy])
  const runner = { run: (_: string, args: string[]) => git(args) }
  expect(await inspectCclinkStudioIndex(runner, root)).toEqual([copy])
  await commit('interrupted')
  expect(await inspectCclinkStudioOutgoingHistory(runner, root, null)).toEqual([copy])
  await git(['rm', '--', copy])
  await commit('clean up')
  const tracked = await writeBrief(sub, { ...input, revision: local.revision, tracked: true })
  expect(tracked.gitMode).toBe('git-tracked')
  expect((await readBrief(root)).gitMode).toBe('git-local')
  expect((await git(['ls-files'])).stdout.trim()).toBe(directory + '/' + workspaceBriefPath)
  const again = await writeBrief(sub, {
    ...input,
    expectedGitMode: tracked.gitMode as SaveBrief['expectedGitMode'],
    revision: tracked.revision,
  })
  expect(again.gitMode).toBe('git-local')
  expect(again.brief).toEqual(input.brief)
  expect((await git(['ls-files'])).stdout).toBe('')
  expect(await status()).toBe('')
})

it('checks nested opted-in briefs in the index and in outgoing history', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  const sub = join(root, 'sub')
  await mkdir(sub)
  const key = 'sub/' + workspaceBriefPath
  await writeBrief(sub, {
    ...input,
    tracked: true,
    brief: { ...input.brief, summary: 'ghp_abcdefghijklmnopqrstuv' },
  })
  const runner = { run: (_: string, args: string[]) => git(args) }
  expect(await inspectSharedTaskIndexSecrets(runner, root)).toEqual([key])
  await writeFile(join(root, key), '{"broken":"ghp_abcdefghijklmnopqrstuv"}')
  await git(['add', '-u'])
  expect(await inspectSharedTaskIndexDefinitions(runner, root)).toEqual([key])
  await git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'fixture',
  ])
  expect(await inspectSharedTaskOutgoingContent(runner, root, null)).toEqual({
    invalid: [key],
    sensitive: [key],
  })
})

it.each(['add', 'rm'])(
  'preserves disk, index and retry revision on %s failure',
  async (command) => {
    await git(['init', '-q'])
    input.expectedGitMode = 'git-local'
    const saved = await writeBrief(root, { ...input, tracked: command === 'rm' })
    const index = () => git(['ls-files', '--stage']).then((r) => r.stdout)
    const prior = await index()
    const run = GitExecutor.prototype.run
    const spy = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(function (
      this: GitExecutor,
      ...args
    ) {
      if (args[1][0] === command) throw Error('injected failure')
      return run.apply(this, args)
    })
    try {
      await expect(
        writeBrief(root, {
          ...input,
          expectedGitMode: saved.gitMode as SaveBrief['expectedGitMode'],
          revision: saved.revision,
          tracked: command === 'add',
          brief: { ...input.brief, summary: 'changed' },
        }),
      ).rejects.toThrow('injected')
    } finally {
      spy.mockRestore()
    }
    expect(await readBrief(root)).toEqual(saved)
    expect(await index()).toBe(prior)
  },
)

it('rejects stale tracking choices in both directions with identical disk content', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  const local = await writeBrief(root, input)
  await git(['add', '-f', '--', workspaceBriefPath])
  await expect(writeBrief(root, { ...input, revision: local.revision })).rejects.toThrow('重新加载')
  const tracked = await readBrief(root)
  await git(['rm', '--cached', '--', workspaceBriefPath])
  await expect(
    writeBrief(root, {
      ...input,
      tracked: true,
      expectedGitMode: tracked.gitMode as SaveBrief['expectedGitMode'],
      revision: tracked.revision,
    }),
  ).rejects.toThrow('重新加载')
})

it('keeps an external update during staging and discards the tentative index', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  const local = await writeBrief(root, input)
  const external = JSON.stringify({ ...input.brief, summary: 'external' })
  const run = GitExecutor.prototype.run
  const spy = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(async function (
    this: GitExecutor,
    ...args
  ) {
    const result = await run.apply(this, args)
    if (args[1][0] === 'add') await writeFile(join(root, workspaceBriefPath), external)
    return result
  })
  try {
    await expect(
      writeBrief(root, { ...input, tracked: true, revision: local.revision }),
    ).rejects.toThrow('重新加载')
  } finally {
    spy.mockRestore()
  }
  expect(await readFile(join(root, workspaceBriefPath), 'utf8')).toBe(external)
  expect((await git(['ls-files'])).stdout).toBe('')
})
it('omits credential-bearing filenames and quoted JSON credentials from agent input', async () => {
  const { generateBrief } = await import('./workspace-brief-ai')
  await writeFile(join(root, 'ghp_abcdefghijklmnopqrstuv'), '')
  await writeFile(join(root, 'README.md'), '{"password": "example-private-password"}')
  await writeFile(join(root, 'AGENTS.md'), 'Authorization: Bearer fixture.opaque-test')
  await writeFile(join(root, 'https:username-only@host'), '')
  const generate = vi.fn(async (_prompt: string) => JSON.stringify(input.brief))
  await generateBrief(root, generate)
  expect(generate.mock.calls[0][0]).not.toMatch(
    /ghp_|example-private-password|fixture.opaque-test|username-only/,
  )
})

it.each(['update', 'delete'])(
  'keeps an intervening external edit before %s on opt-out',
  async (operation) => {
    await git(['init', '-q'])
    input.expectedGitMode = 'git-local'
    const tracked = await writeBrief(root, { ...input, tracked: true })
    const index = (await git(['ls-files', '--stage'])).stdout
    const external = JSON.stringify({ ...input.brief, summary: 'outside edit' })
    const originalRun = GitExecutor.prototype.run
    const spy = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(async function (
      this: GitExecutor,
      ...args
    ) {
      const result = await originalRun.apply(this, args)
      if (args[1][0] === 'rm') await writeFile(join(root, workspaceBriefPath), external)
      return result
    })
    try {
      await expect(
        writeBrief(root, {
          ...input,
          expectedGitMode: tracked.gitMode as SaveBrief['expectedGitMode'],
          revision: tracked.revision,
          brief: { ...input.brief, summary: operation === 'delete' ? '' : 'update' },
        }),
      ).rejects.toThrow('重新加载')
    } finally {
      spy.mockRestore()
    }
    expect(await readFile(join(root, workspaceBriefPath), 'utf8')).toBe(external)
    expect((await git(['ls-files', '--stage'])).stdout).toBe(index)
  },
)

function commit(message: string) {
  return git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    message,
  ])
}

it.each([
  workspaceBriefPath,
  'sub/' + workspaceBriefPath,
  '.cclink-studio/workspace-settings.json',
])('blocks unreadable history but permits a verified deletion of %s', async (key) => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  const file = join(root, key)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(
    file,
    JSON.stringify(
      key.endsWith('settings.json') ? { version: 1, name: 'demo', type: 'general' } : input.brief,
    ),
  )
  await git(['add', '-f', key])
  await commit('valid')
  const valid = (await git(['rev-parse', 'HEAD'])).stdout.trim()
  await writeFile(file, 'a'.repeat(4 * 1024 * 1024 + 1))
  await git(['add', '-u'])
  await commit('oversize')
  const large = (await git(['rev-parse', 'HEAD'])).stdout.trim()
  await git(['rm', key])
  await commit('delete')
  const runner = new GitExecutor()
  expect(await inspectSharedTaskOutgoingContent(runner, root, large)).toEqual({
    invalid: [],
    sensitive: [],
  })
  expect(await inspectSharedTaskOutgoingContent(runner, root, valid)).toEqual({
    invalid: [key],
    sensitive: [],
  })
})

it('scans the selected tip after HEAD changes, including settings and structured Bearer credentials', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  await writeBrief(root, { ...input, tracked: true })
  await commit('clean')
  const settings = '.cclink-studio/workspace-settings.json'
  await writeFile(
    join(root, settings),
    JSON.stringify({ version: 1, type: 'general', name: 'Bearer fixture-settings' }),
  )
  await writeFile(
    join(root, workspaceBriefPath),
    JSON.stringify({
      ...input.brief,
      facts: [{ id: '1', label: 'Authorization', value: 'Bearer fixture-opaque' }],
    }),
  )
  await git(['add', '-f', settings, workspaceBriefPath])
  const runner = new GitExecutor()
  expect((await inspectSharedTaskIndexSecrets(runner, root)).sort()).toEqual([workspaceBriefPath])
  await commit('selected')
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim()
  await git(['checkout', '--detach', 'HEAD~1'])
  expect(
    (await inspectSharedTaskOutgoingContent(runner, root, null, head)).sensitive.sort(),
  ).toEqual([workspaceBriefPath])
})

it('treats an unmerged index with valid worktree JSON as invalid and preserves all stages', async () => {
  await git(['init', '-q'])
  input.expectedGitMode = 'git-local'
  const saved = await writeBrief(root, { ...input, tracked: true })
  const oid = (await git(['rev-parse', ':' + workspaceBriefPath])).stdout.trim()
  await git(['rm', '--cached', workspaceBriefPath])
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: root,
    input: [1, 2].map((stage) => `100644 ${oid} ${stage}\t${workspaceBriefPath}\n`).join(''),
  })
  const stages = await git(['ls-files', '--stage'])
  for (const synced of [false, true]) {
    expect((await readBrief(root, synced)).status).toBe('invalid')
    await expect(
      writeBrief(
        root,
        {
          ...input,
          tracked: true,
          expectedGitMode: saved.gitMode as SaveBrief['expectedGitMode'],
          revision: saved.revision,
        },
        synced,
      ),
    ).rejects.toThrow()
  }
  expect(await git(['ls-files', '--stage'])).toEqual(stages)
})

it.each([false, true])(
  'preserves an external save queued after rollback identity verification (existing=%s)',
  async (existing) => {
    await git(['init', '-q'])
    input.expectedGitMode = 'git-local'
    const revision = existing ? (await writeBrief(root, input)).revision : null
    const file = join(root, workspaceBriefPath)
    const run = GitExecutor.prototype.run
    const spy = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(async function (
      this: GitExecutor,
      ...args
    ) {
      if (args[1][0] === 'add') {
        await writeFile(file + '.external', JSON.stringify({ ...input.brief, summary: 'external' }))
        rollbackRace.afterStat = () => renameSync(file + '.external', file)
        throw Error('stage failed')
      }
      return run.apply(this, args)
    })
    try {
      await expect(
        writeBrief(root, {
          ...input,
          revision,
          tracked: true,
          brief: { ...input.brief, summary: 'replacement' },
        }),
      ).rejects.toThrow('stage failed')
    } finally {
      spy.mockRestore()
    }
    expect((await readBrief(root)).brief?.summary).toBe('external')
  },
)

it.each(['ghp_abcdefghijklmnopqrstuv', 'ordinary-password'])(
  'scans original staged and committed URL credentials while ordinary command output stays redacted',
  async (password) => {
    input.brief.facts = [
      { id: '1', label: '线上仓库', value: 'https://me:' + password + '@internal/repo' },
    ]
    await git(['init', '-q'])
    input.expectedGitMode = 'git-local'
    await writeBrief(root, { ...input, tracked: true })
    const runner = new GitExecutor()
    expect(await runner.readPolicyBlob(root, ':' + workspaceBriefPath)).toContain(password)
    expect((await runner.run(root, ['show', ':' + workspaceBriefPath])).stdout).not.toContain(
      password,
    )
    expect(await inspectSharedTaskIndexSecrets(runner, root)).toEqual([workspaceBriefPath])
    await commit('selected')
    expect((await inspectSharedTaskOutgoingContent(runner, root, null)).sensitive).toEqual([
      workspaceBriefPath,
    ])
  },
)
it('strips ordinary URL credentials and incomplete URL authorities from Agent evidence', async () => {
  const { generateBrief } = await import('./workspace-brief-ai')
  await writeFile(
    join(root, 'README.md'),
    'https://alice:ordinary@host/service https://onlyuser@host/repo ' +
      'https://boundary' +
      'x'.repeat(2000) +
      '@host/',
  )
  await generateBrief(root, async (prompt) => {
    expect(prompt).not.toMatch(/alice|ordinary|onlyuser|boundary/)
    expect(prompt).toContain('https://host/service')
    return JSON.stringify(input.brief)
  })
})
it.each(['.', 'nested'])(
  'keeps private contents out of an immediate init and add (%s)',
  async (relative) => {
    const project = join(root, relative)
    await mkdir(project, { recursive: true })
    await writeBrief(project, { ...input, workspacePath: project })
    await git(['init', '-q'])
    input.expectedGitMode = 'git-local'
    await git(['add', '.'])
    expect((await git(['ls-files'])).stdout).toBe('')
  },
)
it('rejects a keep-both resolution for a brief before modifying the worktree', async () => {
  const { applyDiaryFeedback } = await import('../git/diary-conflict')
  const exec = vi.fn()
  await expect(
    applyDiaryFeedback(
      root,
      [{ path: workspaceBriefPath, local: 'a', remote: 'b', hasLocal: true, hasRemote: true }],
      '',
      exec,
      undefined,
      { [workspaceBriefPath]: 'both' },
    ),
  ).rejects.toThrow('请选择')
  expect(exec).not.toHaveBeenCalled()
})
it('creates and updates the brief atomically with a copied backup when links are unsupported', async () => {
  linkSupport.enabled = false
  const beforeRename = vi.fn(() => expect(existsSync(join(root, workspaceBriefPath))).toBe(false))
  linkSupport.beforeRename = beforeRename
  try {
    const saved = await writeBrief(root, input)
    expect(beforeRename).toHaveBeenCalledOnce()
    linkSupport.beforeRename = undefined
    const updated = await writeBrief(root, {
      ...input,
      expectedGitMode: saved.gitMode as SaveBrief['expectedGitMode'],
      revision: saved.revision,
      brief: { ...input.brief, summary: 'updated' },
    })
    expect(updated.brief?.summary).toBe('updated')
    await expect(
      writeBrief(root, {
        ...input,
        expectedGitMode: saved.gitMode as SaveBrief['expectedGitMode'],
        revision: saved.revision,
      }),
    ).rejects.toThrow('重新加载')
  } finally {
    linkSupport.beforeRename = undefined
    linkSupport.enabled = true
  }
})

it('reads a private non-Git brief with read-only metadata and leaves older files untouched', async () => {
  const ignore = join(root, '.cclink-studio/.gitignore')
  await writeBrief(root, input)
  await chmod(ignore, 0o444)
  expect((await readBrief(root)).brief).toEqual(input.brief)
  await rm(ignore)
  expect((await readBrief(root)).brief).toEqual(input.brief)
  await expect(readFile(ignore)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps reads side-effect free and does not duplicate ineffective excludes on save retries', async () => {
  await git(['init', '-q'])
  await mkdir(join(root, '.cclink-studio'))
  await writeFile(join(root, workspaceBriefPath), JSON.stringify(input.brief))
  await writeFile(join(root, '.gitignore'), '!/' + workspaceBriefPath + '\n')
  const exclude = join(root, '.git/info/exclude')
  const original = await readFile(exclude)
  const snapshot = await readBrief(root)
  expect(snapshot.brief).toEqual(input.brief)
  expect(await readFile(exclude)).toEqual(original)
  const save = () =>
    writeBrief(root, { ...input, expectedGitMode: 'git-local', revision: snapshot.revision })
  await expect(save()).rejects.toThrow('尚未保存')
  const once = await readFile(exclude)
  await expect(save()).rejects.toThrow('尚未保存')
  expect(await readFile(exclude)).toEqual(once)
})

it('rejects a first local-only draft after enabling project sync', async () => {
  await git(['init', '-q'])
  expect(await readBrief(root)).toMatchObject({ revision: null, gitMode: 'git-local' })
  await expect(writeBrief(root, { ...input, expectedGitMode: 'git-local' }, true)).rejects.toThrow(
    '确认同步方式',
  )
  expect((await readBrief(root, true)).status).toBe('missing')
})

it('preserves malformed UTF-8 inside JSON strings and distinguishes its raw revisions', async () => {
  await mkdir(join(root, '.cclink-studio'))
  const file = join(root, workspaceBriefPath)
  const revisions = new Set<string | null>()
  for (const byte of [0xff, 0xfe]) {
    const bytes = Buffer.concat([
      Buffer.from('{"version":1,"facts":[],"summary":"'),
      Buffer.from([byte]),
      Buffer.from('"}'),
    ])
    await writeFile(file, bytes)
    const snapshot = await readBrief(root)
    expect(snapshot.status).toBe('invalid')
    expect(snapshot.revision).toBe(createHash('sha256').update(bytes).digest('hex'))
    revisions.add(snapshot.revision)
    await expect(writeBrief(root, { ...input, revision: snapshot.revision })).rejects.toThrow()
    expect(await readFile(file)).toEqual(bytes)
  }
  expect(revisions.size).toBe(2)
  await git(['init', '-q'])
  await git(['add', '-f', workspaceBriefPath])
  await commit('malformed UTF-8')
  expect((await inspectSharedTaskOutgoingContent(new GitExecutor(), root, null)).invalid).toEqual([
    workspaceBriefPath,
  ])
})

it.each(['github_pat_', 'glpat-', 'npm_', 'xoxb-'])(
  'filters standalone %s credentials from Git and Agent evidence',
  async (prefix) => {
    const token = prefix + 'abc123'.repeat(8)
    const { generateBrief } = await import('./workspace-brief-ai')
    await writeFile(join(root, 'README.md'), token)
    await generateBrief(root, async (prompt) => {
      expect(prompt).not.toContain(token)
      return JSON.stringify(input.brief)
    })
    await git(['init', '-q'])
    input.brief.facts = [{ id: '1', label: '部署凭据', value: token }]
    await writeBrief(root, { ...input, expectedGitMode: 'git-local', tracked: true })
    expect(await inspectSharedTaskIndexSecrets(new GitExecutor(), root)).toEqual([
      workspaceBriefPath,
    ])
  },
)

it('includes side-branch history even when the merge keeps the clean parent tree', async () => {
  await git(['init', '-q', '-b', 'main'])
  await writeFile(join(root, 'README.md'), 'base')
  await git(['add', 'README.md'])
  await commit('base')
  const base = (await git(['rev-parse', 'HEAD'])).stdout.trim()
  await git(['checkout', '-qb', 'side'])
  await mkdir(join(root, '.cclink-studio'))
  const copy = workspaceBriefPath + '.private.tmp'
  await writeFile(join(root, copy), 'local backup')
  await git(['add', '-f', '--', copy])
  await commit('private copy')
  await git(['checkout', '-q', 'main'])
  await git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'merge',
    '--no-ff',
    '-s',
    'ours',
    '-m',
    'merge side',
    'side',
  ])
  expect(await inspectCclinkStudioOutgoingHistory(new GitExecutor(), root, base)).toContain(copy)
})

it('retains safe evidence around Markdown, YAML and private key credentials in the final prompt', async () => {
  const { generateBrief } = await import('./workspace-brief-ai')
  await writeFile(
    join(root, 'README.md'),
    [
      '保留开头',
      '**AWS_SECRET_ACCESS_KEY**: fixture-bold',
      '`api_key`: `fixture-inline`',
      '> - __password__: fixture-list',
      '| Name | Token |',
      '| --- | --- |',
      '| deploy | fixture-table |',
      '',
      '```yaml',
      'token: # 注释',
      '- fixture-one',
      'token:',
      '- fixture-list-first',
      '- fixture-list-second',
      '  fixture-deeper',
      '"token":',
      '- fixture-quoted',
      '正常列表:',
      '- 保留列表项',
      'token: |',
      '  fixture-yaml',
      '  fixture-continuation',
      'password:',
      'fixture-next',
      'password: # 实际值在下一行',
      '  fixture-commented',
      '  fixture-second-line',
      'token: | # literal',
      '  fixture-literal',
      'token: > # folded',
      '  fixture-folded',
      '  fixture-folded-continuation',
      '> **AWS_SECRET_ACCESS_KEY**',
      '> fixture-bare',
      '| 密钥 | fixture-row |',
      '| 文档 | 保留表格 |',
      '正常配置',
      '```',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'fixture-pem',
      '-----END OPENSSH PRIVATE KEY-----',
      'password:',
      '```text',
      'fixture-fenced-first',
      'fixture-fenced-second',
      '```',
      '保留结尾',
    ].join('\n'),
  )
  await generateBrief(root, async (prompt) => {
    expect(prompt).not.toContain('fixture-')
    for (const safe of [
      '保留开头',
      '正常配置',
      '正常列表:',
      '- 保留列表项',
      '保留表格',
      '保留结尾',
    ])
      expect(prompt).toContain(safe)
    return JSON.stringify(input.brief)
  })
})
