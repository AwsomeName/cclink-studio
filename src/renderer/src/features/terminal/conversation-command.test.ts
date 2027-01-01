import { describe, expect, it } from 'vitest'
import { findCommandCodeBlock, terminalInteractionPrompt } from './conversation-command'

describe('conversation command eligibility', () => {
  it('accepts completed shell fences and conservative unlabelled commands', () => {
    expect(findCommandCodeBlock('```sh\npwd\n```', 0)).toBe('pwd')
    expect(findCommandCodeBlock('文字\n\n```\nsudo xcodebuild -license\n```', 2)).toBe(
      'sudo xcodebuild -license',
    )
    expect(findCommandCodeBlock('```bash\necho one\necho two\n```', 0)).toBe('echo one\necho two')
  })
  it('rejects incomplete fences, non-shell code, controls, oversize and stale locations', () => {
    for (const source of [
      '```sh\necho unfinished',
      '```ts\necho()\n```',
      '```json\n{}\n```',
      '```\nThis is prose\n```',
      '```sh\necho \u001b[2J\n```',
      '```sh\n' + 'a'.repeat(4001) + '\n```',
    ]) {
      expect(findCommandCodeBlock(source, 0)).toBeNull()
    }
    expect(findCommandCodeBlock('```sh\npwd\n```', 1)).toBeNull()
  })
  it('resolves individual inline spans, not links, incomplete or compound commands', () => {
    const source = ['pwd', 'git status', 'npm publish'].map((v) => '\x60' + v + '\x60').join(' 和 ')
    expect(findCommandCodeBlock(source, 0, 0)).toBe('pwd')
    expect(findCommandCodeBlock(source, 0, 1)).toBe('git status')
    expect(findCommandCodeBlock(source, 0, 2)).toBe('npm publish')
    expect(findCommandCodeBlock(source, 0)).toBeNull()
    for (const value of [
      'npm',
      'ls.md',
      'git status && pwd',
      'npm\npublish',
      'echo $HOME',
      'pnpm test; pwd',
    ]) {
      expect(findCommandCodeBlock('\x60' + value + '\x60', 0, 0)).toBeNull()
    }
    expect(findCommandCodeBlock('[\x60pwd\x60](https://example.org)', 0, 0)).toBeNull()
  })
  it('checks the exact span when a multiline command has an identical single-line neighbour', () => {
    for (const index of [0, 1]) {
      const spans = ['\x60git status\x60', '\x60git\nstatus\x60']
      const source = (index ? spans.reverse() : spans).join(' 和 ')
      expect(findCommandCodeBlock(source, 0, index)).toBe('git status')
      expect(findCommandCodeBlock(source, 0, 1 - index)).toBeNull()
    }
    expect(findCommandCodeBlock('\x60\x60\x60sh\necho a\0b\n\x60\x60\x60', 0)).toBeNull()
  })
  it('recognizes password, choice and ANSI prompts without treating ordinary output as completion', () => {
    for (const prompt of [
      'Password: ',
      '请输入密码：',
      'Proceed? [y/N] ',
      'Enter a value: ',
      '\u001b[32m? Select a package\u001b[0m',
      'Press ENTER to continue',
    ])
      expect(terminalInteractionPrompt(prompt)).not.toBeNull()
    expect(terminalInteractionPrompt('Password checked successfully\n')).toBeNull()
    expect(terminalInteractionPrompt('build finished\n$ ')).toBeNull()
  })
})

it('uses the same inline command coordinates after skipping TeX spans', () => {
  const source = '\\(\\text{`pwd`}\\) `git status`\n\n$$\n`ls`\n$$'
  expect(findCommandCodeBlock(source, 0, 0)).toBe('git status')
  expect(findCommandCodeBlock(source, 0, 1)).toBeNull()
  expect(findCommandCodeBlock(source, 3, 0)).toBeNull()
})
