import { execFile } from 'node:child_process'
import type { TerminalActivity } from '../../shared/ipc/terminal'
import { isTerminalFinalStatus } from '../../shared/terminal'
import type { TerminalSessionState } from './terminal-session-state'

export interface ProcessRow {
  pid: number
  ppid: number
  pgid: number
  tpgid: number
  command: string
}

export type ListProcesses = () => Promise<ProcessRow[]>

const MAX_COMMAND_LENGTH = 200
// Prompt helpers that live as long as the shell itself; they are not user work.
const SHELL_HELPERS = new Set(['gitstatusd', 'sh', 'bash', 'zsh', 'fish'])

export const listProcesses: ListProcesses = () =>
  new Promise((resolve, reject) => {
    execFile(
      '/bin/ps',
      ['-axwwo', 'pid=,ppid=,pgid=,tpgid=,command='],
      { encoding: 'utf8', timeout: 3_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(parseProcessRows(stdout))),
    )
  })

export function parseProcessRows(output: string): ProcessRow[] {
  return output.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.+)$/u.exec(line)
    if (!match) return []
    return [
      {
        pid: Number(match[1]),
        ppid: Number(match[2]),
        pgid: Number(match[3]),
        tpgid: Number(match[4]),
        command: match[5].trim(),
      },
    ]
  })
}

/**
 * Tells a shell sitting at its prompt apart from one that is running something.
 * Anything that cannot be determined is 'unknown', never 'idle'.
 */
export async function inspectTerminalActivities(
  sessions: TerminalSessionState[],
  list: ListProcesses = listProcesses,
): Promise<Map<string, TerminalActivity>> {
  const live = sessions.filter((session) => !isTerminalFinalStatus(session.status))
  const needsProcesses = live.some((session) => localShellPid(session) !== null)
  const rows = needsProcesses ? await list().catch(() => null) : null
  return new Map(live.map((session) => [session.sessionId, activityOf(session, rows)]))
}

function activityOf(session: TerminalSessionState, rows: ProcessRow[] | null): TerminalActivity {
  // A registered session without a process has nothing to lose.
  if (session.status === 'idle') return { state: 'idle' }
  if (session.status === 'blocked')
    return { state: 'awaiting-confirmation', command: shorten(session.lastCommand) }
  const pid = localShellPid(session)
  if (pid === null || !rows) return { state: 'unknown' }
  return shellActivity(rows, pid)
}

function localShellPid(session: TerminalSessionState): number | null {
  if (session.runtime.location !== 'local') return null
  const pid = Number(session.processId)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

export function shellActivity(rows: ProcessRow[], shellPid: number): TerminalActivity {
  const shell = rows.find((row) => row.pid === shellPid)
  if (!shell) return { state: 'idle' }
  if (shell.tpgid > 0 && shell.tpgid !== shell.pgid) {
    const foreground =
      rows.find((row) => row.pid === shell.tpgid) ?? rows.find((row) => row.pgid === shell.tpgid)
    return { state: 'busy', command: shorten(foreground?.command) }
  }
  const background = rows.find(
    (row) => row.ppid === shellPid && row.pgid !== shell.pgid && !isShellHelper(row.command),
  )
  return background ? { state: 'busy', command: shorten(background.command) } : { state: 'idle' }
}

function isShellHelper(command: string): boolean {
  // Only bare shells count: `zsh build.sh &` is user work, a forked `-zsh` worker is not.
  const [executable, ...args] = command.split(/\s+/u)
  const name = executable.split('/').at(-1)!.replace(/^-/u, '')
  if (name.startsWith('gitstatusd')) return true
  return SHELL_HELPERS.has(name) && args.every((arg) => /^-[il]+$/u.test(arg))
}

function shorten(command: string | undefined): string | undefined {
  const text = command?.replace(/\s+/gu, ' ').trim()
  if (!text) return undefined
  return text.length > MAX_COMMAND_LENGTH ? `${text.slice(0, MAX_COMMAND_LENGTH - 1)}…` : text
}
