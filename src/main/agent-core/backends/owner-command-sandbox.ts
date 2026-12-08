import { claudeProcessCommand } from '../runtime/claude-process-launch'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { containsPath, type OwnerToolAuthority } from '../tools/owner-tool-policy'
import { ownerWriteHost } from '../tools/owner-affair-write-guard'
import type { ToolExecutionContext } from '../tools/types'
import type { CodexAppServer } from './codex-app-server'

export async function ownerCommandBoundary(context: ToolExecutionContext) {
  if (!context.ownerExecutionId && !context.ownerDeskFiles) return
  return ownerWriteHost()?.authority?.(context)
}

// A named profile uses most-specific-path wins. An optional project subdirectory
// must never introduce a writable exception below a protected ancestor.
export function commandWritableRoots(authority: OwnerToolAuthority) {
  const fold = (path: string) => path.normalize('NFC').toLowerCase()
  return authority.writable.filter(
    (root) => !authority.protected.some((p) => containsPath(fold(p), fold(root))),
  )
}

export function codexCommandProfile(authority?: OwnerToolAuthority) {
  if (!authority) return
  const desk = authority.deskFiles
  const filesystem: Record<string, 'read' | 'write' | 'deny'> = { ':minimal': 'read' }
  for (const root of commandWritableRoots(authority)) {
    filesystem[root] = 'write'
    for (const dir of ['.git', '.agents', '.codex', '.aws']) filesystem[join(root, dir)] = 'read'
  }
  for (const root of desk?.readRoots ?? []) filesystem[root] = 'read'
  for (const root of authority.protected)
    if (!desk?.readRoots.includes(root)) filesystem[root] = 'deny'
  for (const root of desk?.deniedRoots ?? []) filesystem[root] = 'deny'
  return { id: 'studio-command-' + randomUUID(), filesystem }
}

/** Test the actual command endpoint, without reading any protected contents. A missing path
 * would give a false positive, so check host readability and an in-sandbox positive control. */
export async function verifyCodexCommandSandbox(
  server: Pick<CodexAppServer, 'request'>,
  id: string,
  cwd: string,
  protectedPath: string,
) {
  if (process.platform === 'win32') return false
  try {
    await access(protectedPath, constants.R_OK)
    const result = await server.request('command/exec', {
      command: [
        '/bin/sh',
        '-c',
        'test -d . && ! ( : < "$1" ) && printf studio-isolated',
        'studio-sandbox-check',
        protectedPath,
      ],
      cwd,
      permissionProfile: id,
      timeoutMs: 5000,
      outputBytesCap: 128,
    })
    return result.exitCode === 0 && result.stdout === 'studio-isolated'
  } catch {
    return false
  }
}

// Probe dependencies before requesting the SDK's mandatory sandbox. A failed preflight
// leaves the worker usable with one-shot human approval for scripts.
export async function claudeSandboxAvailable() {
  const run = promisify(execFile)
  try {
    if (process.platform === 'darwin') {
      const launch = claudeProcessCommand(
        '/usr/bin/sandbox-exec',
        ['-p', '(version 1)(allow default)', '/usr/bin/true'],
        process.env,
      )
      await run(launch.command, launch.args, { timeout: 3000 })
    } else if (process.platform === 'linux') {
      await access('/usr/bin/socat', constants.X_OK)
      await run('/usr/bin/bwrap', ['--unshare-net', '--ro-bind', '/', '/', '--', '/bin/true'], {
        timeout: 3000,
      })
    } else return false
    return true
  } catch {
    return false
  }
}
