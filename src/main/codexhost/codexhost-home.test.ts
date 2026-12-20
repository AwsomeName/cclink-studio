import { expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { homeCommand, matchesHomeCommand } from './codexhost-home'

it.skipIf(process.platform === 'win32')(
  'passes shell punctuation as data and creates exclusively even when raced',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'studio-home-command-'))
    try {
      const body = '# 示例\n\n\' $HOME $(echo 1) `echo 2` \\ " 🚢\n'
      const run = (draft: string) =>
        execFileSync('/bin/sh', ['-c', homeCommand(draft)], { cwd: root, stdio: 'pipe' })
      run(body)
      expect(() => run('other')).toThrow()
      expect(readFileSync(join(root, 'STUDIO_HOME.md'), 'utf8')).toBe(body)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)
it('accepts only the complete command and exact root, including the CodexHost shell form', () => {
  const expected = homeCommand('# Tide Cloud\n\n潮位监测与预报。\n')
  function match(command: string, cwd = '/w') {
    const snapshot = {
      thread: { id: 'th', cwd: '/w' },
      turnsPage: {
        data: [
          {
            id: 'turn',
            status: 'inProgress',
            items: [{ id: 'c', type: 'commandExecution', command }],
          },
        ],
      },
      interactions: [
        {
          kind: 'approval',
          requestId: 'r',
          request: {
            method: 'item/commandExecution/requestApproval',
            params: { threadId: 'th', turnId: 'turn', itemId: 'c', cwd, command },
          },
        },
      ],
    }
    return matchesHomeCommand(snapshot, 'r', 'th', 'turn', '/w', expected)
  }
  expect(match(expected)).toBe(true)
  expect(match('/bin/zsh -lc ' + JSON.stringify(expected))).toBe(true)
  expect(match(expected, '/w/other')).toBe(false)
  expect(match(expected.replace('"wx"', '"w"'))).toBe(false)
  expect(match(expected + ' && echo next')).toBe(false)
  expect(() => homeCommand('password=example-secret')).toThrow('敏感')
})
