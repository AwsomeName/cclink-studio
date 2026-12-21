import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { DesktopAction, LocalDesktopStatus } from '../../shared/codexhost-desktop'
import { detectLocalClaudeForOwnLogin } from '../agent/claude-code-detector'
import { inspectInstallation, safeFile, type Launcher } from './codexhost-desktop-install'

type Check = Awaited<ReturnType<typeof inspectInstallation>>
type Outcome = 'exited' | 'error'

export function launchEnvironment(node: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: homedir(),
    PATH: [dirname(node), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    CODEXHOST_WEB_SERVICE: '0',
  }
  for (const key of ['USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', '__CF_USER_TEXT_ENCODING']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

/** Host already searches normal CLI installs. Supply only the verified Desktop fallback.
 * Never source a login shell, forward Studio's provider environment or persist a version path. */
export async function hostLaunchEnvironment(node: string): Promise<NodeJS.ProcessEnv> {
  const env = launchEnvironment(node)
  try {
    const { path } = await detectLocalClaudeForOwnLogin({ shellLookup: async () => null })
    if (
      path?.startsWith(join(homedir(), 'Library/Application Support/Claude/claude-code') + '/') &&
      !path.includes(delimiter)
    ) {
      env.CODEXHOST_CLAUDE_COMMAND = await safeFile(path, true)
      // The Web launcher can drop the command override before starting the shared Host.
      env.PATH += delimiter + dirname(path)
    }
  } catch {
    // An unavailable optional runtime must not block CodexHost.
  }
  return env
}

// Only wait for the npm launcher. Never kill the supervisor, Desktop, or Host on timeout.
async function openDesktop(launcher: Launcher, trusted: () => boolean): Promise<Outcome> {
  const env = await hostLaunchEnvironment(launcher.node)
  if (!trusted()) return 'error'
  return new Promise((resolve) => {
    const child = spawn(launcher.node, [launcher.cli, 'launch'], {
      cwd: homedir(),
      env,
      stdio: 'ignore',
      detached: true,
      shell: false,
    })
    child.once('error', () => resolve('error'))
    child.once('exit', (code) => resolve(code === 0 ? 'exited' : 'error'))
    child.unref()
  })
}
function status(check: Check): LocalDesktopStatus {
  const { desktop, launcher, conflict, running, managed, host } = check
  const state = !desktop
    ? 'no-desktop'
    : conflict
      ? 'conflict'
      : !launcher
        ? 'no-launcher'
        : managed
          ? 'managed'
          : running
            ? 'running'
            : 'closed'
  return { state, version: launcher?.version, host: host ? 'running' : 'stopped' }
}

export class CodexHostDesktop {
  private disposed = false
  private launching = false
  private uncertain = false
  private pending?: Promise<Outcome>
  constructor(
    private readonly inspect = inspectInstallation,
    private readonly launch = openDesktop,
    private readonly platform = process.platform,
  ) {}
  dispose(): void {
    this.disposed = true
  }
  async run(action: DesktopAction, trusted: () => boolean): Promise<LocalDesktopStatus> {
    if (this.platform !== 'darwin') return { state: 'unsupported' }
    if (this.disposed || !trusted()) return { state: 'unknown' }
    if (this.launching) return { state: 'starting' }
    if (action === 'open') this.launching = true
    try {
      const check = await this.inspect()
      const current = status(check)
      if (current.state !== 'closed') return current
      if (this.pending) return { state: 'starting' }
      // A timeout is not a failure receipt. A subsequent explicit inspection is
      // required before a user can try again, never dispatch on a polling tick.
      if (action === 'inspect') {
        this.uncertain = false
        return current
      }
      if (this.uncertain || !check.launcher || this.disposed || !trusted())
        return { state: 'unconfirmed' }
      this.uncertain = true
      // A timeout ends only the UI wait. Hold the lock as long as the actual
      // CLI is alive, including across re-inspections from another window.
      this.pending = this.launch(check.launcher, () => !this.disposed && trusted()).finally(() => {
        this.pending = undefined
      })
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<'pending'>((resolve) => {
        timer = setTimeout(() => resolve('pending'), 30000)
      })
      const outcome = await Promise.race([this.pending, timeout]).finally(() => clearTimeout(timer))
      if (this.disposed) return { state: 'unconfirmed' }
      const after = status(await this.inspect())
      if (after.state === 'managed') return after
      if (outcome === 'error' && after.state === 'closed') return { ...after, state: 'failed' }
      return { ...after, state: 'unconfirmed' }
    } catch {
      // Child process errors can contain full paths and Web login links.
      return { state: action === 'open' && this.uncertain ? 'unconfirmed' : 'unknown' }
    } finally {
      if (action === 'open') this.launching = false
    }
  }
}
