import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import { z } from 'zod'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { CustomStatus } from '../../shared/ipc/personal-app'
import type { RegisteredApplication } from '../../shared/registered-application'
import type { LocalSiteTarget } from '../browser/local-site'
import { digest, ProjectProblem, safeRead } from './personal-project'
import { registeredWorkspaceIdentity, projectOrigin } from './project-app'
import { gitVersion } from './custom-project'
import { repository } from './service-package'

const run = promisify(execFile)
const entrySchema = z
  .object({
    repository: z.string().regex(/^[a-z0-9_-]+\/[a-z0-9_.-]+$/),
    label: z.string().regex(/^[A-Za-z0-9]+(?:\.[A-Za-z0-9_-]+)+$/),
    name: z.string().trim().min(1).max(60),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    directory: z.string().startsWith('/').max(4096),
    port: z.number().int().min(1024).max(65535),
    server: z.string().regex(/^[a-f0-9]{64}$/),
    frontend: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
type Registration = z.infer<typeof entrySchema>
const mismatch = () =>
  new ProjectProblem('后台身份或版本与本机登记不一致，已阻止连接。请核对原后台。')
async function command(file: string, args: string[]) {
  return (
    await run(file, args, { timeout: 3500, maxBuffer: 1024 * 1024, encoding: 'utf8' })
  ).stdout.trim()
}
async function ownerOnly(file: string) {
  const st = await lstat(file)
  if (
    !st.isFile() ||
    st.uid !== process.getuid?.() ||
    st.mode & 0o022 ||
    st.nlink !== 1 ||
    (await realpath(file)) !== file
  )
    throw mismatch()
}

// This is an OS-managed, already running service. Never parse the job's environment.
export async function inspectRunning(entry: Registration, home: string) {
  const { label, directory, port } = entry
  const plist = join(home, 'Library', 'LaunchAgents', label + '.plist')
  await ownerOnly(plist)
  const field = (key: string) =>
    command('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])
  const [job, cwd, program, mode, server, frontend] = await Promise.all([
    field('Label'),
    field('WorkingDirectory'),
    field('ProgramArguments.1'),
    field('ProgramArguments.2'),
    safeRead(join(directory, 'server.js'), 1024 * 1024),
    safeRead(join(directory, 'frontend', 'dist', 'index.html'), 65536),
  ])
  if (
    job !== label ||
    cwd !== directory ||
    program !== join(directory, 'server.js') ||
    mode !== '--production' ||
    !server ||
    !frontend ||
    digest(server) !== entry.server ||
    digest(frontend) !== entry.frontend ||
    repository(await projectOrigin(directory)) !== entry.repository
  )
    throw mismatch()
  const jobs = await command('/bin/launchctl', ['list'])
  const row = jobs
    .split('\n')
    .map((line) => line.split(/\s+/))
    .find((parts) => parts[2] === label)
  if (!row) throw new ProjectProblem('系统没有加载已登记的后台。请在原管理端检查服务状态。')
  const pid = Number(row[0])
  if (!Number.isSafeInteger(pid) || pid < 2)
    throw new ProjectProblem('后台已停止。请从原管理端启动，再重新检查。')
  const [working, sockets] = await Promise.all([
    command('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']),
    command('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fpcn']),
  ])
  if (
    !working.split('\n').includes('n' + directory) ||
    !sockets.split('\n').includes('cnode') ||
    !sockets.split('\n').includes('n127.0.0.1:' + port)
  )
    throw mismatch()
  return pid
}

type Input = {
  action: 'applicationInfo' | 'applicationCheck' | 'applicationConnect'
  workspacePath: string
  instance: string
  revision?: string
}
export class RegisteredApplicationAccess {
  private checked?: { revision: string; instance: string; pid: number; expires: number }
  constructor(
    private spaces: WorkspaceStateService,
    private userData: string,
    private home: string,
    private grant: (target: LocalSiteTarget) => string,
  ) {}
  clear() {
    this.checked = undefined
  }
  private async snapshot(root: string) {
    if (
      process.platform !== 'darwin' ||
      this.spaces.getActiveLocalWorkspace().workspacePath !== root
    )
      return
    const file = join(this.userData, 'registered-application.json')
    const text = await safeRead(file, 8192)
    if (!text) return
    await ownerOnly(file)
    const entry = entrySchema.parse(JSON.parse(text))
    if (repository(await projectOrigin(root)) !== entry.repository) return
    const generation = this.spaces.getActiveLocalWorkspace().generation
    const id = await registeredWorkspaceIdentity(this.spaces, root)
    const git = await gitVersion(root)
    if (!git.head) throw mismatch()
    const valid = () => {
      const now = this.spaces.getActiveLocalWorkspace()
      return now.generation === generation && now.workspacePath === root
    }
    if (!valid()) throw mismatch()
    const revision = digest(JSON.stringify({ id, root, generation, git, entry }))
    const app: RegisteredApplication = {
      name: entry.name,
      source: entry.repository,
      version: entry.version,
      revision,
      stage: 'review',
    }
    return { app, entry, valid }
  }
  async handle(input: Input): Promise<CustomStatus> {
    const { workspacePath: root, action, instance } = input
    const previous = this.checked
    if (action !== 'applicationInfo') this.clear()
    try {
      const snapshot = await this.snapshot(root)
      if (action === 'applicationInfo') return { application: snapshot?.app }
      if (!snapshot || snapshot.app.revision !== input.revision) throw mismatch()
      const { entry, app, valid } = snapshot
      if (
        action === 'applicationConnect' &&
        (!previous ||
          previous.instance !== instance ||
          previous.revision !== app.revision ||
          previous.expires < Date.now())
      )
        throw mismatch()
      const pid = await inspectRunning(entry, this.home)
      if (!valid() || (await this.snapshot(root))?.app.revision !== app.revision) throw mismatch()
      if (action === 'applicationCheck') {
        this.checked = { pid, instance, revision: app.revision, expires: Date.now() + 120000 }
        return { application: { ...app, stage: 'verified' } }
      }
      if (pid !== previous?.pid) throw mismatch()
      const location = this.grant({
        root,
        port: entry.port,
        pid,
        valid,
        verify: async () => {
          if (
            !valid() ||
            (await this.snapshot(root))?.app.revision !== app.revision ||
            (await inspectRunning(entry, this.home)) !== pid ||
            !valid()
          )
            throw mismatch()
        },
      })
      return { application: { ...app, stage: 'connected', location } }
    } catch (error) {
      if (action === 'applicationInfo') return {}
      return {
        error:
          error instanceof ProjectProblem
            ? error.message
            : '无法核验本机服务，请检查原后台及系统登记后重试。',
      }
    }
  }
}
