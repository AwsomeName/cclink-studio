import { describe, expect, it } from 'vitest'
import {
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
