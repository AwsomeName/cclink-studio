import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const STATUS_TIMEOUT_MS = 60_000
/** Pairing and the pre-start check each make a few cloud calls. */
const COMMAND_TIMEOUT_MS = 120_000

export interface AgentCommandResult {
  code: number | null
  output: string
}

export interface AgentLaunchTarget {
  packageRoot: string
  shimPath: string
}

/** Studio's Electron binary doubles as Node, so the user does not need to install Node. */
function agentEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  delete env.NODE_OPTIONS
  return env
}

export function runAgentCommand(
  target: AgentLaunchTarget,
  args: string[],
  input?: string,
): Promise<AgentCommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--require', target.shimPath, join(target.packageRoot, 'src', 'cli.js'), ...args],
      { cwd: homedir(), env: agentEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] },
    )
    let output = ''
    const collect = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-256 * 1024)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.stdin.on('error', () => undefined)
    const timer = setTimeout(
      () => child.kill('SIGKILL'),
      args[0] === 'status' ? STATUS_TIMEOUT_MS : COMMAND_TIMEOUT_MS,
    )
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve({ code, output })
    })
    child.stdin.end(input ?? '')
  })
}

/** Not detached, with an IPC channel: the shim stops the Agent as soon as that channel closes. */
export function spawnAgentDaemon(target: AgentLaunchTarget): ChildProcess {
  return spawn(
    process.execPath,
    ['--require', target.shimPath, join(target.packageRoot, 'src', 'index.js'), '--daemon'],
    { cwd: homedir(), env: agentEnvironment(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
  )
}

export interface ProcessRow {
  pid: number
  ppid: number
  command: string
}

export async function listProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'pid=,ppid=,command='], {
    maxBuffer: 16 * 1024 * 1024,
  })
  return stdout.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] }] : []
  })
}

/** Everything the Agent runs for a user (Claude, Codex, terminals) is a child process of it. */
export function hasWorkProcesses(rows: ProcessRow[], agentPid: number): boolean {
  return rows.some((row) => row.ppid === agentPid && !row.command.includes('utility-worker.js'))
}

/** PID of an Agent that is already running for this user, whoever started it. */
export async function findRunningAgent(
  rows: () => Promise<ProcessRow[]> = listProcesses,
  pidFile = join(homedir(), '.chatcc', 'agent.pid'),
): Promise<ProcessRow | null> {
  const pid = Number((await readFile(pidFile, 'utf8').catch(() => '')).trim())
  if (!Number.isSafeInteger(pid) || pid <= 1) return null
  const row = (await rows()).find((item) => item.pid === pid)
  // The number may have been reused by an unrelated program since the Agent stopped.
  return row && /index\.js --daemon|chatcc/.test(row.command) ? row : null
}
