import { capabilitySkeleton } from '../../shared/custom-capability/capability-skeleton'
import { writeBrief } from '../workspace/workspace-brief-files'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
const state = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.home } }))
import { GitExecutor } from '../git-backup/git-executor'
import { transferRepository } from './git-transfer'
import {
  clampProjectSyncOptions,
  literalIgnoreRule,
  previewProjectFiles,
  updateProjectSyncExcludeBlock,
} from './project-sync-scope'
import { parseGitHubHttpsRepository } from '../../shared/git/project-sync'
import type { GitTransferInput } from '../../shared/git'

const exec = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const git = async (cwd: string, args: string[]) =>
  (
    await exec('git', ['-c', 'credential.helper=', '-c', 'core.quotepath=false', ...args], {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
  ).stdout.trim()

/** Two “Macs” (folders) and one shared remote standing in for the private GitHub repository. */
async function twoComputers() {
  state.home = await realpath(await mkdtemp(join(tmpdir(), 'project-sync-')))
  roots.push(state.home)
  const remote = join(state.home, 'remote.git')
  await git(state.home, ['init', '--bare', '--initial-branch=main', remote])
  const first = join(state.home, '这台电脑', '蜗牛眼镜')
  const second = join(state.home, 'MacBook Air', '蜗牛眼镜')
  await mkdir(first, { recursive: true })
  await mkdir(join(state.home, 'MacBook Air'), { recursive: true })
  const context: Parameters<typeof transferRepository>[1] = {
    runner: new GitExecutor({ isolatedConfig: true }),
    project: {},
  }
  const sync = (path: string, extra: Partial<GitTransferInput> = {}) =>
    transferRepository(
      { action: 'project-sync', workspacePath: path, url: remote, ...extra },
      context,
    )
  return { remote, first, second, context, sync }
}

async function write(root: string, path: string, content: string | Buffer) {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), content)
}

describe('project sync with real Git (ADR 0026)', { timeout: 60_000 }, () => {
  it('uploads the project minus large, secret, generated and private Studio files', async () => {
    const { first, remote, sync } = await twoComputers()
    await write(first, '产品资料/保修政策.md', '保修一年')
    await write(first, '设计/报价单.xlsx', Buffer.from([0, 1, 2, 3]))
    await write(
      first,
      '.cclink-studio/workspace-settings.json',
      '{"version":1,"name":"蜗牛眼镜","type":"company"}',
    )
    await write(first, '.cclink-studio/company-workspace/company.sqlite', 'db')
    await write(first, '.cclink-studio/project.json', '{"id":"x"}')
    await write(first, '.env', 'TOKEN=1')
    await write(first, 'node_modules/pkg/index.js', 'x')
    await write(first, '.DS_Store', 'x')
    await write(first, '录屏/2026-12-17_10-11-12.mp4', 'local')
    await write(first, '录屏/2026-12-17_10-11-12-1.mp4', 'local')
    await write(first, '录屏/2026-12-17_10-11-12.studio-rec.jsonl', 'local')
    await write(first, '录屏/.studio-recording-working.part', 'local')
    await write(first, '视频/演示 [最终].mov', '')
    await truncate(join(first, '视频/演示 [最终].mov'), 50 * 1024 * 1024 + 1)

    const result = await sync(first)
    expect(await git(first, ['remote', 'get-url', 'origin'])).toBe(remote)
    expect(await git(first, ['rev-parse', '@{u}'])).toBe(result.head)
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { path: '.env', reason: 'sensitive' },
        expect.objectContaining({ path: '视频/演示 [最终].mov', reason: 'large' }),
      ]),
    )
    const uploaded = (await git(remote, ['ls-tree', '-r', '--name-only', 'main'])).split('\n')
    expect(uploaded.sort()).toEqual(
      ['.cclink-studio/workspace-settings.json', '产品资料/保修政策.md', '设计/报价单.xlsx'].sort(),
    )
    expect(result.sent).toBe(3)
    // Nothing is left looking “pending” after the round.
    expect(await git(first, ['status', '--porcelain'])).toBe('')
  })

  it('blocks the captured outgoing SHA when HEAD moves to clean settings before the content scan', async () => {
    const { first, remote, context, sync } = await twoComputers()
    const path = '.cclink-studio/workspace-settings.json'
    const settings = { version: 1, type: 'general', name: 'clean' }
    await write(first, path, JSON.stringify(settings))
    await sync(first)
    const base = await git(remote, ['rev-parse', 'main'])
    for (const name of ['token=fixture-history', 'clean']) {
      await write(first, path, JSON.stringify({ ...settings, name }))
      await git(first, ['add', '-f', path])
      await git(first, [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '-qm',
        'fixture',
      ])
    }
    const run = context.runner.run.bind(context.runner)
    let switched = false
    const spy = vi.spyOn(context.runner, 'run').mockImplementation(async (cwd, args, ...rest) => {
      if (args.includes('log') && args.includes('--reverse')) {
        await git(first, ['checkout', '--detach', base])
        switched = true
      }
      return run(cwd, args, ...rest)
    })
    try {
      await expect(sync(first)).rejects.toThrow('待上传历史')
      expect(switched).toBe(true)
      expect(await git(remote, ['rev-parse', 'main'])).toBe(base)
    } finally {
      spy.mockRestore()
    }
  })

  it('counts only commits with checked shared content toward the outgoing history limit', async () => {
    const { first, remote, sync } = await twoComputers()
    await write(first, 'code.txt', 'initial')
    await sync(first)
    function appendHistory(path: string, shared: boolean) {
      const stream = Array.from({ length: 501 }, (_, i) => {
        const content = shared
          ? JSON.stringify({ version: 1, summary: String(i), facts: [] })
          : String(i)
        const parent = i === 0 ? 'from refs/heads/main^0\n' : ''
        return `commit refs/heads/main\ncommitter Fixture <fixture@example.invalid> 1000000000 +0000\ndata 1\nx\n${parent}M 100644 inline ${path}\ndata ${content.length}\n${content}\n`
      }).join('')
      execFileSync('git', ['fast-import', '--quiet'], { cwd: first, input: stream })
      execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: first })
    }
    appendHistory('code.txt', false)
    await sync(first)
    const safe = await git(remote, ['rev-parse', 'main'])
    expect(await git(remote, ['show', 'main:code.txt'])).toBe('500')
    appendHistory('.cclink-studio/workspace-brief.json', true)
    await expect(sync(first)).rejects.toThrow('需检查共享文件内容的提交超过 500 个')
    expect(await git(remote, ['rev-parse', 'main'])).toBe(safe)
  }, 120_000)

  it('uploads the brief despite project ignore rules and leaves other JSON private', async () => {
    const { first, second, remote, context, sync } = await twoComputers()
    await write(first, '.gitignore', '*.json\n')
    await write(first, 'private.json', '{}')
    const brief = { version: 1 as const, summary: '跨设备说明', facts: [] }
    await writeBrief(first, {
      workspacePath: first,
      expectedGitMode: 'non-git',
      tracked: false,
      revision: null,
      brief,
    })
    const preview = await previewProjectFiles(
      first,
      async (args) => (await context.runner.run(first, args)).stdout,
      false,
    )
    expect(preview.groups).toContainEqual(
      expect.objectContaining({ name: '.cclink-studio', files: 1 }),
    )
    await sync(first)
    await mkdir(second)
    await transferRepository({ action: 'clone', url: remote, destination: second }, context)
    expect(
      JSON.parse(await readFile(join(second, '.cclink-studio/workspace-brief.json'), 'utf8')),
    ).toEqual(brief)
    expect(await readdir(second)).not.toContain('private.json')
    expect(await readFile(join(second, '.gitignore'), 'utf8')).toBe('*.json\n')
  })

  it('downloads on the second computer and keeps both in step in both directions', async () => {
    const { first, second, remote, context, sync } = await twoComputers()
    await write(first, '推广稿件/双十一.md', '## 返场价\n699 元\n')
    await sync(first)

    const cloned = await transferRepository(
      { action: 'clone', url: remote, destination: (await mkdir(second), second) },
      context,
    )
    expect(cloned.newCopy).toBe(true)
    expect(await readFile(join(second, '推广稿件/双十一.md'), 'utf8')).toContain('699')

    await write(second, '客户/回访.md', '张先生满意')
    const fromSecond = await sync(second)
    expect(fromSecond.sent).toBe(1)

    const back = await sync(first)
    expect(back.received).toBe(1)
    expect(await readFile(join(first, '客户/回访.md'), 'utf8')).toBe('张先生满意')

    // Edits to different files on both sides merge without asking.
    await write(first, '推广稿件/双十一.md', '## 返场价\n659 元\n')
    await write(second, '客户/回访.md', '张先生满意，推荐朋友')
    await sync(second)
    const merged = await sync(first)
    expect(merged.conflict).toBeUndefined()
    await sync(second)
    expect(await readFile(join(second, '推广稿件/双十一.md'), 'utf8')).toContain('659')
    expect(await readFile(join(first, '客户/回访.md'), 'utf8')).toContain('推荐朋友')
  })

  it('pauses on a binary conflict and keeps both copies when asked', async () => {
    const { first, second, remote, context, sync } = await twoComputers()
    await write(first, '设计/报价单.xlsx', Buffer.from([1, 0, 1]))
    await sync(first)
    await mkdir(second)
    await transferRepository({ action: 'clone', url: remote, destination: second }, context)
    await write(second, '设计/报价单.xlsx', Buffer.from([2, 0, 2]))
    await sync(second)
    await write(first, '设计/报价单.xlsx', Buffer.from([3, 0, 3]))

    const paused = await sync(first)
    expect(paused.conflictFiles).toEqual([
      { path: '设计/报价单.xlsx', kind: 'file', hasLocal: true, hasRemote: true },
    ])
    // The live folder is untouched while paused.
    expect([...(await readFile(join(first, '设计/报价单.xlsx')))]).toEqual([3, 0, 3])

    await sync(first, {
      resolutions: { '设计/报价单.xlsx': 'both' },
      expectedHead: paused.head,
      expectedTarget: paused.target,
    })
    const files = await readdir(join(first, '设计'))
    expect(files).toHaveLength(2)
    const copy = files.find((f) => f.includes('（另一台 '))!
    expect([...(await readFile(join(first, '设计', copy)))]).toEqual([2, 0, 2])
    expect([...(await readFile(join(first, '设计/报价单.xlsx')))]).toEqual([3, 0, 3])
    await sync(second)
    expect((await readdir(join(second, '设计'))).sort()).toEqual(files.sort())
  })

  it('pauses before applying many deletions and can upload them again', async () => {
    const { first, second, remote, context, sync } = await twoComputers()
    for (let i = 0; i < 25; i++) await write(first, `资料/${i}.md`, String(i))
    await write(first, 'README.md', 'x')
    await sync(first)
    await mkdir(second)
    await transferRepository({ action: 'clone', url: remote, destination: second }, context)
    await rm(join(second, '资料'), { recursive: true })
    await sync(second)
    await write(first, 'README.md', 'y')

    const paused = await sync(first)
    expect(paused.pendingDeletions).toHaveLength(25)
    expect(await readdir(join(first, '资料'))).toHaveLength(25)

    await sync(first, {
      deletions: 'restore',
      expectedHead: paused.head,
      expectedTarget: paused.target,
    })
    expect(await readdir(join(first, '资料'))).toHaveLength(25)
    await sync(second)
    expect(await readdir(join(second, '资料'))).toHaveLength(25)
  })

  it('refuses a file that was synced before and has grown past 50 MB', async () => {
    const { first, sync } = await twoComputers()
    await write(first, '视频.mov', 'small')
    await sync(first)
    await truncate(join(first, '视频.mov'), 50 * 1024 * 1024 + 1)
    await expect(sync(first)).rejects.toThrow('超过 50 MB')
  })

  it('follows this computer’s options: extra excludes, smaller file limit, deletion limit', async () => {
    const { first, second, remote, context, sync } = await twoComputers()
    context.projectOptions = {
      extraExcludes: ['exports/', '*.mov'],
      maxFileBytes: 10 * 1024 * 1024,
      deletionLimit: 5,
    }
    await write(first, 'exports/成片.mp4', 'x')
    await write(first, '片段.mov', 'x')
    await write(first, '大图.psd', '')
    await truncate(join(first, '大图.psd'), 15 * 1024 * 1024)
    for (let i = 0; i < 6; i++) await write(first, `资料/${i}.md`, String(i))
    const result = await sync(first)
    expect(result.skipped).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: '大图.psd', reason: 'large' })]),
    )
    const uploaded = (await git(remote, ['ls-tree', '-r', '--name-only', 'main'])).split('\n')
    expect(uploaded.sort()).toEqual([0, 1, 2, 3, 4, 5].map((i) => `资料/${i}.md`))

    await mkdir(second)
    await transferRepository({ action: 'clone', url: remote, destination: second }, context)
    await rm(join(second, '资料'), { recursive: true })
    await write(second, 'README.md', 'x')
    await sync(second)
    const paused = await sync(first)
    expect(paused.pendingDeletions).toHaveLength(6)
  })

  it('never lets extra excludes stop the project’s shared Studio files', async () => {
    const { first, remote, context, sync } = await twoComputers()
    context.projectOptions = { extraExcludes: ['*.json', 'shared/', '*.md', '.cclink-studio/'] }
    await write(
      first,
      '.cclink-studio/workspace-settings.json',
      '{"version":1,"name":"x","type":"company"}',
    )
    await writeBrief(first, {
      workspacePath: first,
      expectedGitMode: 'non-git',
      tracked: false,
      revision: null,
      brief: { version: 1, summary: '项目说明', facts: [] },
    })
    const definition = '.cclink-studio/capabilities/cards/'
    for (const [name, body] of Object.entries(capabilitySkeleton('cards', 'Cards')))
      await write(first, definition + name, body)
    await write(first, definition + 'build/script.js', 'document.title = "Cards"')
    await write(first, '.cclink-studio/capabilities/.restore-test/main.html', 'temporary')
    await write(first, '.cclink-studio/shared/company/manifest.json', '{}')
    await write(first, '.cclink-studio/shared/journal/2026-12-06.md', '日志')
    await write(first, '.cclink-studio/project.json', '{"id":"x"}')
    await write(first, '报价/价格.json', '{}')
    await write(first, '说明.md', 'x')
    await write(first, '图片.png', 'x')
    await sync(first)
    const uploaded = (await git(remote, ['ls-tree', '-r', '--name-only', 'main'])).split('\n')
    expect(uploaded).toEqual(
      expect.arrayContaining([
        '.cclink-studio/workspace-brief.json',
        '.cclink-studio/workspace-settings.json',
        definition + 'capability.json',
        definition + 'instructions.md',
        definition + 'main.html',
        definition + 'build/script.js',
        '.cclink-studio/shared/company/manifest.json',
        '.cclink-studio/shared/journal/2026-12-06.md',
        '图片.png',
      ]),
    )
    expect(uploaded).not.toContain('.cclink-studio/capabilities/.restore-test/main.html')
    for (const left of ['.cclink-studio/project.json', '报价/价格.json', '说明.md'])
      expect(uploaded).not.toContain(left)
  })

  it('refuses to move to a repository that holds another project', async () => {
    const { first, remote, sync } = await twoComputers()
    await write(first, '稿件.md', '一')
    await sync(first)
    const other = join(state.home, 'other.git')
    await git(state.home, ['init', '--bare', '--initial-branch=main', other])
    const elsewhere = join(state.home, 'elsewhere')
    await git(state.home, ['clone', '-q', other, elsewhere])
    await write(elsewhere, '别的项目.md', 'x')
    await git(elsewhere, ['add', '.'])
    await git(elsewhere, ['-c', 'user.name=o', '-c', 'user.email=o@x', 'commit', '-q', '-m', 'x'])
    await git(elsewhere, ['push', '-q', 'origin', 'main'])
    await expect(sync(first, { url: other, changeRepository: true })).rejects.toThrow('无关的内容')
    await expect(readFile(join(first, '别的项目.md'))).rejects.toThrow()

    const empty = join(state.home, 'empty.git')
    await git(state.home, ['init', '--bare', '--initial-branch=main', empty])
    await sync(first, { url: empty, changeRepository: true })
    expect(await git(first, ['remote', 'get-url', 'origin'])).toBe(empty)
    expect(await git(first, ['rev-parse', '@{u}'])).toBe(await git(empty, ['rev-parse', 'main']))
    expect(await git(empty, ['ls-tree', '-r', '--name-only', 'main'])).toContain('稿件.md')
    expect(remote).toBeTruthy()
  })

  it('turns a text conflict into a file choice when AI merging is off', async () => {
    const { first, second, remote, context, sync } = await twoComputers()
    context.projectOptions = { textConflict: 'keep-both' }
    await write(first, '稿件.md', '一\n')
    await sync(first)
    await mkdir(second)
    await transferRepository({ action: 'clone', url: remote, destination: second }, context)
    await write(second, '稿件.md', '二\n')
    await sync(second)
    await write(first, '稿件.md', '三\n')
    const paused = await sync(first)
    expect(paused.conflict).toBeUndefined()
    expect(paused.conflictFiles).toEqual([
      expect.objectContaining({ path: '稿件.md', hasLocal: true, hasRemote: true }),
    ])
    expect(await readFile(join(first, '稿件.md'), 'utf8')).toBe('三\n')
  })
})

describe('project sync addresses', () => {
  it('accepts only GitHub HTTPS repository addresses', () => {
    expect(parseGitHubHttpsRepository('https://github.com/zhangsan/woniu-company')).toEqual({
      owner: 'zhangsan',
      name: 'woniu-company',
      url: 'https://github.com/zhangsan/woniu-company.git',
    })
    expect(parseGitHubHttpsRepository('https://github.com/zhangsan/woniu.git')?.name).toBe('woniu')
    for (const bad of [
      'git@github.com:zhangsan/woniu.git',
      'https://gitlab.com/zhangsan/woniu.git',
      'https://token@github.com/zhangsan/woniu.git',
      'https://github.com/zhangsan/woniu.git?x=1',
      'https://github.com/zhangsan',
      '/Users/me/remote.git',
    ])
      expect(parseGitHubHttpsRepository(bad)).toBeNull()
  })

  it('never lets stored options exceed ADR 0026', () => {
    expect(
      clampProjectSyncOptions({
        maxFileBytes: 10 ** 12,
        deletionLimit: 0,
        extraExcludes: ['exports/', '!/.env', '..'],
        textConflict: 'x' as 'ai',
      }),
    ).toEqual({
      maxFileBytes: 50 * 1024 * 1024,
      deletionLimit: 20,
      extraExcludes: ['exports/'],
      textConflict: 'ai',
    })
    expect(clampProjectSyncOptions({ deletionLimit: 500 }).deletionLimit).toBe(50)
    const block = updateProjectSyncExcludeBlock('', [], ['exports/', '!/.env'])
    expect(block).toContain('\nexports/\n')
    expect(block).not.toContain('!/.env')
  })

  it('writes skipped files as literal anchored ignore rules', () => {
    expect(literalIgnoreRule('视频/演示 [最终].mov')).toBe('/视频/演示 \\[最终\\].mov')
    const once = updateProjectSyncExcludeBlock('# mine\n', ['a.mov'])
    const twice = updateProjectSyncExcludeBlock(once, [])
    expect(once).toContain('/a.mov')
    expect(twice).not.toContain('/a.mov')
    expect(twice.match(/BEGIN CCLink Studio project sync/g)).toHaveLength(1)
    expect(twice).toContain('# mine')
  })
})
