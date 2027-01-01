import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  chmod,
  readdir,
  stat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalExecutionEvent, TerminalRuntimeRef } from '../../shared/terminal'
import { integrationShell, prepareShellIntegration } from './terminal-shell-integration'
import { PtyExecutionAdapter } from './terminal-pty-execution-adapter'

let home: string
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "studio shell 'test-")))
  for (const name of [
    'ZDOTDIR',
    'HISTFILE',
    'HISTCONTROL',
    'HISTIGNORE',
    'PROMPT_COMMAND',
    'CCLINK_STUDIO_SHELL_INTEGRATION',
  ])
    vi.stubEnv(name, undefined)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

function runtime(shell: string): TerminalRuntimeRef {
  return {
    location: 'local',
    transport: 'local',
    backend: 'local-shell',
    workspaceRef: { kind: 'local', path: home },
    cwd: home,
    shell,
  }
}

describe.skipIf(process.platform === 'win32')('real interactive shell', () => {
  for (const shell of [
    '/bin/zsh',
    '/bin/bash',
    ...['/opt/homebrew/bin/bash', '/usr/local/bin/bash'].filter((path) => existsSync(path)),
  ]) {
    it.skipIf(!existsSync(shell))(
      shell,
      async () => {
        const zsh = basename(shell) === 'zsh'
        await writeFile(
          join(home, '.profile'),
          'export ZDOTDIR="$HOME"\nunset CCLINK_STUDIO_SHELL_NONCE\n',
        )
        const history = join(home, zsh ? '.zsh_history' : '.bash_history')
        await writeFile(history, 'echo OLD_HISTORY\n')
        await writeFile(join(home, '.zshenv'), 'export INIT=env\n')
        await writeFile(join(home, '.zprofile'), 'INIT=$INIT-profile\n')
        await writeFile(
          join(home, '.zshrc'),
          'INIT=$INIT-rc\nHISTFILE=$HOME/.zsh_history\nSAVEHIST=500\nHISTSIZE=500\n',
        )
        await writeFile(
          join(home, '.bashrc'),
          `
INIT=rc
if (( BASH_VERSINFO[0] >= 5 )); then
  PROMPT_COMMAND=('printf "HOOK1"' 'printf "HOOK2"')
else
  PROMPT_COMMAND='printf "HOOK1"'
fi
`,
        )
        const dir = join(home, '中文 ; space')
        await mkdir(dir)
        const sessionId = 'real'
        const adapter = new PtyExecutionAdapter({
          userData: home,
          browserEnvironment: { BROWSER: '/tmp/studio browser' },
        })
        const commands: string[] = []
        const dirs: string[] = []
        let output = ''
        let exited = false
        adapter.onEvent((event: TerminalExecutionEvent) => {
          if (event.kind === 'output') output += event.data
          if (event.kind === 'exit') exited = true
          if (event.kind === 'shell') {
            if (event.cwd) dirs.push(event.cwd)
            if (event.command) commands.push(event.command)
          }
        })
        const send = (line: string) =>
          adapter.write({ sessionId, actor: 'user', data: line + '\r' })
        const prompt = async (line: string) => {
          const count = dirs.length
          await send(line)
          await vi.waitFor(() => expect(dirs.length, output).toBeGreaterThan(count))
        }
        try {
          await adapter.start({
            sessionId,
            runtime: runtime(shell),
            env: { HOME: home, LANG: 'en_US.UTF-8' },
            shellIntegration: true,
          })
          await vi.waitFor(() => expect(dirs, output).toContain(home), { timeout: 3000 })
          expect(commands).toEqual([])
          await prompt('echo SESSION=$CCLINK_STUDIO_TERMINAL_SESSION_ID BROWSER=$BROWSER')
          expect(output).toContain('SESSION=real BROWSER=/tmp/studio browser')
          await prompt("cd '中文 ; space'")
          expect(dirs.at(-1)).toBe(dir)
          await prompt('false')
          await prompt('echo CODE=$? INIT=$INIT')
          expect(output).toContain('CODE=1 INIT=' + (zsh ? 'env-profile-rc' : 'rc'))
          if (!zsh) expect(output).toContain('HOOK1')
          await prompt(
            'sh -c \'test -z "$CCLINK_STUDIO_SHELL_NONCE$CCLINK_STUDIO_PTY_NONCE" && echo CHILD-ok\' | tr a-z A-Z',
          )
          expect(output).toContain('CHILD-OK')
          await prompt(' echo PRIVATE_SPACE')
          await send('printf READ-ready | tr a-z A-Z; read -s secret; echo READ-done')
          await vi.waitFor(() => expect(output).toContain('READ-READY'))
          await prompt('PRIVATE_PASSWORD')
          await prompt('echo NEW_HISTORY')
          expect(commands).toContain("cd '中文 ; space'")
          expect(commands).toContain('echo NEW_HISTORY')
          expect(output).not.toContain('PRIVATE_PASSWORD')
          expect(commands.join(' ')).not.toMatch(/PRIVATE_|OLD_HISTORY/)
          expect(output).not.toContain(']6973;')
          await send('exit')
          await vi.waitFor(() => expect(exited).toBe(true))
          const saved = await readFile(history, 'utf8')
          expect(saved).toContain('echo OLD_HISTORY')
          expect(saved).toContain('echo NEW_HISTORY')
        } finally {
          await adapter.terminate(sessionId)
        }
      },
      12000,
    )
  }
})

it('excludes Windows, non-local targets, hosts, and unsupported shells before preparing scripts', () => {
  const local = runtime('/bin/zsh')
  expect(integrationShell(local, 'win32', {})).toBeUndefined()
  for (const platform of ['linux', 'darwin'] as const) {
    expect(integrationShell(local, platform, {})).toBe('zsh')
    expect(integrationShell(runtime('bash'), platform, {})).toBe('bash')
    expect(integrationShell(runtime('fish'), platform, {})).toBeUndefined()
    expect(integrationShell(runtime('my-zsh'), platform, {})).toBeUndefined()
    for (const hostId of ['ssh', 'android:serial', 'colab:ep-test'])
      expect(integrationShell({ ...local, hostId }, platform, {})).toBeUndefined()
    for (const transport of ['cclink', 'codexhost'] as const)
      expect(
        integrationShell(
          { ...local, transport, location: 'remote', backend: 'remote-shell' },
          platform,
          {},
        ),
      ).toBeUndefined()
    expect(
      integrationShell(local, platform, { CCLINK_STUDIO_SHELL_INTEGRATION: '0' }),
    ).toBeUndefined()
  }
})

it.skipIf(!existsSync('/bin/zsh'))(
  'repairs missing scripts on each start and refuses an unwritable directory without mutating the launch environment',
  async () => {
    const original = join(home, 'user zsh')
    await mkdir(original)
    await writeFile(join(original, '.zshenv'), 'INIT=custom\n')
    const prepare = () => {
      const env: NodeJS.ProcessEnv = { HOME: home, ZDOTDIR: original }
      return { result: prepareShellIntegration(home, runtime('/bin/zsh'), env), env }
    }
    const { env, result } = prepare()
    const dir = env.ZDOTDIR!
    const script = join(dir, '.zshenv')
    expect(await readdir(dir)).toEqual(['.zshenv'])
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    expect((await stat(script)).mode & 0o777).toBe(0o600)
    expect(env.CCLINK_STUDIO_ORIG_ZDOTDIR).toBe(original)
    expect(
      execFileSync('/bin/zsh', ['-c', 'echo "$INIT:$ZDOTDIR"'], { env, encoding: 'utf8' }).trim(),
    ).toBe('custom:' + original)
    await rm(script)
    expect(prepare().result?.nonce).not.toBe(result?.nonce)
    expect(existsSync(script)).toBe(true)
    await rm(dir, { recursive: true })
    expect(prepare().env.ZDOTDIR).toBe(dir)
    expect(existsSync(script)).toBe(true)
    await chmod(dir, 0o500)
    try {
      expect(prepare()).toEqual({ env: { HOME: home, ZDOTDIR: original }, result: undefined })
    } finally {
      await chmod(dir, 0o700)
    }
  },
)

it.skipIf(!existsSync('/bin/bash'))(
  'preserves array PROMPT_COMMAND entries and order when simulating Bash 5.1 prompt dispatch',
  async () => {
    await writeFile(
      join(home, '.bashrc'),
      `PROMPT_COMMAND=('printf "<first command>"' 'printf "<second>"')`,
    )
    const env: NodeJS.ProcessEnv = { HOME: home }
    const rc = prepareShellIntegration(home, runtime('/bin/bash'), env)!.bashRc!
    const output = execFileSync(
      '/bin/bash',
      [
        '--norc',
        '-c',
        'source "$1"; for entry in "${PROMPT_COMMAND[@]}"; do eval "$entry"; done',
        'test',
        rc,
      ],
      { env, encoding: 'utf8', cwd: home },
    )
    expect(output).toContain(';P;' + home + '\x07<first command><second>')
  },
)
