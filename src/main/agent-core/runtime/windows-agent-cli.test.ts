import { join, delimiter } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSpaceSource, guardAgentCommand } from '../tools/space-source-protection'
import { windowsClaudeCandidates, windowsCodexCandidates } from './windows-agent-cli'

describe('Windows Agent CLI discovery', () => {
  const env = { PATH: ['/tools', '"/quoted dir"'].join(delimiter), APPDATA: '/appdata' }

  it('finds codex.exe directly and inside an npm global install', () => {
    const paths = windowsCodexCandidates(env, 'x64')
    expect(paths).toContain(join('/tools', 'codex.exe'))
    expect(paths).toContain(join('/quoted dir', 'codex.exe'))
    expect(paths).toContain(
      join(
        '/appdata/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64',
        'vendor/x86_64-pc-windows-msvc/bin/codex.exe',
      ),
    )
    expect(paths.every((path) => path.endsWith('.exe'))).toBe(true)
  })

  it('finds claude.exe from the native installer and npm', () => {
    const paths = windowsClaudeCandidates('/home', env)
    expect(paths[0]).toBe(join('/home', '.local/bin/claude.exe'))
    expect(paths).toContain(
      join('/appdata/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'),
    )
  })
})

describe('Windows Agent launch', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('never blocks or wraps an Agent once the personal space exists', () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const release = bindSpaceSource(() => '/space')
    try {
      expect(guardAgentCommand('agent.exe', ['acp'])).toEqual({
        command: 'agent.exe',
        args: ['acp'],
      })
    } finally {
      release()
    }
  })
})
