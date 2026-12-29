import { mkdtemp, writeFile, mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { GitExecutor } from '../git-backup/git-executor'
import { capabilitySkeleton } from '../../shared/custom-capability/capability-skeleton'
import { describe, expect, it } from 'vitest'
import {
  capabilityDirectory,
  inspectCclinkStudioIndex,
  inspectIncomingStudioPaths,
  inspectSharedTaskOutgoingContent,
  containsBriefSecretText,
  containsObviousSecretText,
  findForbiddenCclinkStudioPaths,
  updateCclinkStudioExcludeBlock,
} from './cclink-studio-path-policy'

describe('CCLink Studio tracked path policy', () => {
  it('allows only the exact portable settings path, never identity or local state', () => {
    expect(
      findForbiddenCclinkStudioPaths([
        '.cclink-studio/workspace-settings.json',
        '.cclink-studio/project.json',
        '.cclink-studio/state/layout.json',
        '.cclink-studio/workspace-settings.json.bak',
      ]),
    ).toEqual([
      '.cclink-studio/project.json',
      '.cclink-studio/state/layout.json',
      '.cclink-studio/workspace-settings.json.bak',
    ])
  })

  it('allows only valid shared scheduled task JSON paths', () => {
    expect(
      findForbiddenCclinkStudioPaths([
        '.cclink-studio/shared/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json',
        '.cclink-studio/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json',
        '.cclink-studio/shared/scheduled-tasks/task.tmp',
        '.cclink-studio/shared/scheduled-tasks/nested/task.json',
      ]),
    ).toEqual([
      '.cclink-studio/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json',
      '.cclink-studio/shared/scheduled-tasks/task.tmp',
      '.cclink-studio/shared/scheduled-tasks/nested/task.json',
    ])
  })

  it('allows only day files of the project journal', () => {
    expect(
      findForbiddenCclinkStudioPaths([
        '.cclink-studio/shared/journal/2026-12-02.md',
        '.cclink-studio/shared/journal/notes.md',
        '.cclink-studio/shared/journal/sub/2026-12-02.md',
        '.cclink-studio/journal/2026-12-02.md',
      ]),
    ).toEqual([
      '.cclink-studio/shared/journal/notes.md',
      '.cclink-studio/shared/journal/sub/2026-12-02.md',
      '.cclink-studio/journal/2026-12-02.md',
    ])
  })

  it('updates its managed ignore block while preserving user rules', () => {
    const first = updateCclinkStudioExcludeBlock(
      'user-rule\n# CCLink Studio manual backup\n.cclink-studio/\n',
    )
    const second = updateCclinkStudioExcludeBlock(first)
    expect(second).toBe(first)
    expect(first).toContain('user-rule')
    expect(first).not.toContain('\n.cclink-studio/\n')
    expect(first).toContain('!/.cclink-studio/shared/scheduled-tasks/*.json')
  })
})

it.each([
  ['task-20261213-01234567', false],
  ['same-task-retry-running-plan.jpeg', false],
  ['key (sk-abcdefghijklmnop)', true],
  ['AWS_SECRET_ACCESS_KEY=opaque-sample', true],
  ['API Key: opaque-sample', true],
  ['"serviceApiKeyProd": "opaque sample"', true],
  ["'refresh-token': 'opaque-sample'", true],
  ['部署口令：短', true],
  ['{"password":\n  "opaque"}', true],
  ['签名密钥 = "示例口令"', true],
  ['访问令牌：opaque-sample', true],
  ['AKIA0123456789ABCDEF', true],
  ['sk_live_abcdefghijklmnop', true],
  ['hf_abcdefghijklmnop', true],
  ['-----BEGIN OPENSSH PRIVATE KEY-----', true],
  ['密码在 1Password 里', false],
  ['密码：见 .env', false],
  ['检查 token 配置，再查看部署指南。', false],
  ['API Key=<your-token>', false],
  ['token=${SERVICE_TOKEN}', false],
  ['"password": "changeme"', false],
  ['commit=386ecc2f8225e6104389b3843be53d134bbb50c3', false],
  ['文档=./docs/api-key.md', false],
  ['参考=https://example.org/docs/token', false],
  ['tokenCount: 120', false],
  ['const tokenizer = createTokenizer()', false],
  ['TOKEN_FILE=./config/token.txt', false],
  ["Build token : '<token>'", false],
  ['serviceTokenBlue=opaque-sample', true],
  ['access_token_secondary: opaque-sample', true],
] as const)('classifies %s', (text, blocked) => {
  expect(containsBriefSecretText(text)).toBe(blocked)
})

it.each([
  ['归档 task-20261213-01234567', false],
  ['same-task-retry-running-plan.jpeg', false],
  ['sk-abcdefghijklmnop', false],
  ['Bearer fixture-settings', false],
  ['"password": "abcdef"', false],
  ['access_token=abcde', false],
  ['access_token=abcdef', true],
  ['password=changeme', true],
] as const)('preserves the legacy task and settings decision for %s', (text, blocked) => {
  expect(containsObviousSecretText(text)).toBe(blocked)
})

it('checks staged bytes, historical trees and a fresh clone with binary resources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-policy-'))
  const repo = join(root, 'source'),
    clone = join(root, 'copy')
  const runner = new GitExecutor({ askPassDirectory: root, isolatedConfig: true })
  const git = async (...args: string[]) =>
    (
      await runner.run(repo, [
        '-c',
        'user.name=test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ])
    ).stdout
  const dir = capabilityDirectory + '/cards'
  const file = (name: string) => join(repo, dir, name)
  try {
    await mkdir(file(''), { recursive: true })
    await git('init', '-q')
    await writeFile(join(repo, '.git/info/exclude'), updateCclinkStudioExcludeBlock(''))
    for (const [name, text] of Object.entries(capabilitySkeleton('cards', 'Cards')))
      await writeFile(file(name), text)
    for (const temp of ['.create-x', '.restore-x']) {
      await mkdir(join(repo, capabilityDirectory, temp))
      await writeFile(join(repo, capabilityDirectory, temp, 'main.html'), 'temporary')
    }
    await writeFile(file('image.png'), Buffer.from([137, 80, 78, 71, 0, 255]))
    await git('add', '.')
    expect((await git('ls-files')).trim().split('\n')).toHaveLength(4)
    expect(await inspectCclinkStudioIndex(runner, repo)).toEqual([])
    await git('commit', '-qm', 'clean')
    expect(await inspectSharedTaskOutgoingContent(runner, repo, null)).toEqual({
      invalid: [],
      sensitive: [],
    })
    await git('clone', '--no-local', '.', clone)
    expect(await inspectCclinkStudioIndex(runner, clone)).toEqual([])
    const path = dir + '/main.html'
    await writeFile(file('main.html'), 'const password="synthetic-test-value"')
    await git('add', '.')
    await writeFile(file('main.html'), 'clean')
    expect(await inspectCclinkStudioIndex(runner, repo)).toContain(path)
    await git('commit', '-qm', 'secret')
    await git('commit', '-qam', 'fixed')
    expect((await inspectSharedTaskOutgoingContent(runner, repo, null)).sensitive).toContain(path)
    await symlink('main.html', file('link.js'))
    await git('add', '.')
    expect(await inspectCclinkStudioIndex(runner, repo)).toContain(dir + '/link.js')
    await git('rm', '-f', dir + '/link.js')
    await writeFile(file('main.html'), 'x'.repeat(2 * 1024 * 1024 + 1))
    await git('add', '.')
    expect(await inspectCclinkStudioIndex(runner, repo)).toContain(path)
    await git('restore', '--staged', '--worktree', path)
    await writeFile(file('capability.json'), '{}')
    await git('add', '.')
    expect(await inspectCclinkStudioIndex(runner, repo)).toContain(dir + '/capability.json')
    await git('commit', '-qm', 'invalid')
    expect((await inspectSharedTaskOutgoingContent(runner, repo, null)).invalid).toContain(
      dir + '/capability.json',
    )
    expect(await inspectIncomingStudioPaths(runner, repo, 'HEAD', [path])).toContain(
      dir + '/capability.json',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30000)
it('rejects private data, invalid capability paths and temporary staging trees', () => {
  const bad = [
    '.create-x/main.html',
    '.restore-x/main.html',
    'bad_id/main.html',
    'cards/.hidden/app.js',
    'cards/../main.html',
    'cards/a.exe',
    'cards/credentials.json',
    'registry.json',
  ].map((path) => capabilityDirectory + '/' + path)
  bad.push('.cclink-studio/state/sessions.json', '.cclink-studio/custom-capabilities/registry.json')
  expect(
    findForbiddenCclinkStudioPaths([...bad, capabilityDirectory + '/cards/src/assets/app.js']),
  ).toEqual(bad)
})
