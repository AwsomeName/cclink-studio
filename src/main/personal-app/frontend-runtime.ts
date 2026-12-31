import { isFixedSpacePath } from '../../shared/fixed-spaces'
import type { BrowserWindow } from 'electron'
import { app } from 'electron'
import { ManagedSite, inspectSite, randomSecret } from './managed-site'
import { RegisteredApplicationAccess } from './registered-application'
import { dashboardTemplate } from './dashboard-template'
import { ProjectTasks } from './project-tasks'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type {
  FrontendRequest,
  FrontendStatus,
  WorkspaceFrontend,
} from '../../shared/ipc/personal-app'
import type { FileService } from '../fs/file-service'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { protectsCustomSpaces } from '../agent-core/tools/space-source-protection'
import { buildCustom, template, type CustomHost } from './custom-project'
import {
  digest,
  checkGit,
  directory,
  ProjectProblem,
  readSourceTree,
  safeRead,
} from './personal-project'
import {
  protectProject,
  registeredWorkspaceIdentity,
  checkProjectGitDirectory,
} from './project-app'
import { customizeSpace, type CustomTurn } from './space-customizer'
import type { PersonalView, PersonalViews } from './personal-view'

const meta = z
  .object({
    version: z.literal(1),
    operation: z.literal('tests.summary').optional(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[^\x00-\x1f/\\]+$/),
  })
  .strict()
const changed = () => new ProjectProblem('项目或前端已变化，请重新打开')
type Mount = {
  root: string
  generation: number
  id: string
  instance: string
  view?: PersonalView
  isolation?: PersonalViews
  hash?: string
  name?: string
  dashboard?: boolean
  binding?: string
  grant?: FrontendStatus['grant']
  checking?: boolean
  rectEpoch?: number
  lastRead?: number
  monitor?: NodeJS.Timeout
  editing?: AbortController
  allowed: boolean
  history: CustomTurn[]
}

async function folder(root: string, create = false) {
  const dir = await directory(root, '应用', create)
  return dir && directory(dir, '前端', create)
}
async function lookup(root: string, id: string) {
  const base = await folder(root)
  const path = base && (await directory(base, z.string().uuid().parse(id)))
  if (!path) throw changed()
  const raw = await safeRead(join(path, 'frontend.json'), 1024)
  if (!raw) throw changed()
  return { path, ...meta.parse(JSON.parse(raw)) }
}
export async function listFrontends(root: string) {
  const dir = await folder(root)
  const result: WorkspaceFrontend[] = []
  let invalid = 0
  if (dir) {
    const ids = (await readdir(dir)).filter((id) => z.string().uuid().safeParse(id).success).sort()
    if (ids.length > 64) throw new ProjectProblem('单个项目最多 64 个自定义前端')
    for (const id of ids) {
      try {
        const item = await lookup(root, id)
        result.push({ id, name: item.name })
      } catch {
        // Never load an incomplete or linked entry, even when another frontend is valid.
        invalid++
      }
    }
  }
  return { frontends: result, invalid }
}
async function compileFrontend(files: Record<string, string>) {
  const build = await buildCustom(files)
  if (build.permissions.length)
    throw new ProjectProblem('独立前端目前只支持隔离预览，不支持读取项目资料')
  return build
}

async function version(root: string, id: string) {
  const item = await lookup(root, id)
  const src = await readSourceTree(item.path)
  return {
    ...item,
    ...src,
    hash: digest(JSON.stringify([id, item.name, item.operation, src.digest])),
  }
}
// Each frontend has an ephemeral isolated session. Only the bound summary can be shared.
export class FrontendRuntime {
  private tasks: ProjectTasks
  private mounts = new Map<string, Mount>()
  private queue = Promise.resolve()
  private epoch = 0
  // The signed managed-local profile is the only resident service in v2.
  private sites = new Map<string, { server: ManagedSite; keepAlive: boolean }>()
  private closing = new Map<string, Promise<void>>()
  // Diagnostics only. Readiness and access always come from the verified live instance.
  private managedServiceEvents: {
    root: string
    id: string
    revision: string
    at: number
    message: string
  }[] = []
  private recordService(root: string, id: string, revision: string, message: string) {
    this.managedServiceEvents.unshift({ root, id, revision, at: Date.now(), message })
    if (this.managedServiceEvents.length > 60) this.managedServiceEvents.pop()
  }
  private get server() {
    const root = this.spaces.getActiveLocalWorkspace().workspacePath
    return root ? this.sites.get(root)?.server : undefined
  }
  private preference(root: string, identity: string, revision: string) {
    return JSON.stringify(['managed-local', 'keepAlive', identity, root, revision])
  }
  private async verifyResident(root: string, identity: string) {
    const fixed = this.spaces.getFixedSpaces()
    if (isFixedSpacePath(fixed, root) || (await realpath(root)) !== root) throw changed()
    await this.spaces.verifyLocalIdentity(root, identity)
    return identity
  }
  private async site(root: string, id: string) {
    const pkg = await inspectSite(root, id)
    if (!pkg) return
    const registered = new RegisteredApplicationAccess(
      this.spaces,
      app.getPath('userData'),
      app.getPath('home'),
      () => {
        throw changed()
      },
    )
    const existing = await registered.handle({
      action: 'applicationInfo',
      workspacePath: root,
      instance: randomUUID(),
    })
    if (existing.application) throw new ProjectProblem('已有系统管理的站点，请使用仅连接模式')
    return pkg
  }
  private revoke(m: Mount) {
    const binding = m.binding
    m.binding = undefined
    clearTimeout(m.monitor)
    if (binding) {
      const service = this.sites.get(m.root)?.server
      void service?.revoke(binding).catch(() => service.stop())
    }
    if (m.grant === 'live') {
      m.view?.close()
      m.view = undefined
    }
    m.grant = 'revoked'
  }
  private monitor(m: Mount, binding: string, server: ManagedSite, expires: number) {
    if (m.binding !== binding) return
    m.monitor = setTimeout(async () => {
      if (m.binding !== binding) return
      try {
        if (!this.valid(m) || !server.ready || m.view?.failed || Date.now() >= expires)
          throw changed()
        if ((await version(m.root, m.id)).hash !== m.hash) throw changed()
        if (m.binding !== binding) return
        // A custom dashboard may fetch once and keep the result indefinitely.
        // Check approval independently without querying any business data.
        if (m.grant === 'live') await server.probe(binding)
        this.monitor(m, binding, server, expires)
      } catch {
        if (m.binding === binding) this.revoke(m)
      }
    }, 1200)
  }
  private async checkView(m: Mount, binding: string, server: ManagedSite) {
    const current = () =>
      this.valid(m) && m.binding === binding && server === this.server && server.ready && !!m.view
    if (!current()) throw changed()
    await server.check()
    if ((await version(m.root, m.id)).hash !== m.hash || !current()) throw changed()
  }
  private async summary(m: Mount) {
    if (m.grant !== 'live') return { source: 'preview' }
    const binding = m.binding,
      server = this.server
    if (!server || !binding || m.checking || Date.now() - (m.lastRead ?? 0) < 750) throw changed()
    m.checking = true
    m.lastRead = Date.now()
    try {
      const summary = await server.read(binding, () => this.checkView(m, binding, server))
      if (m.binding !== binding || !this.valid(m)) throw changed()
      return { source: 'live', summary }
    } catch (error) {
      if (m.binding === binding) this.revoke(m)
      throw error
    } finally {
      m.checking = false
    }
  }
  constructor(
    private win: BrowserWindow,
    private spaces: WorkspaceStateService,
    private files: FileService,
    private host: CustomHost,
    private views: () => PersonalViews,
  ) {
    this.tasks = new ProjectTasks(spaces.customChoices)
  }
  private valid(m: Mount) {
    const now = this.spaces.getActiveLocalWorkspace()
    return (
      !this.win.isDestroyed() &&
      this.mounts.get(m.instance) === m &&
      now.generation === m.generation &&
      now.workspacePath === m.root
    )
  }
  private release(m: Mount) {
    this.revoke(m)
    m.isolation?.dispose?.()
    this.mounts.delete(m.instance)
    m.editing?.abort()
    m.view?.close()
  }
  projectClosed(root: string) {
    this.tasks.leave(root, 'close')
    this.managedServiceEvents = this.managedServiceEvents.filter((e) => e.root !== root)
    void this.sites.get(root)?.server.stop()
  }
  leave(previous: string | null) {
    this.epoch++
    if (previous) this.tasks.leave(previous, 'switch')
    for (const m of this.mounts.values()) this.release(m)
    if (!previous) return
    const entry = this.sites.get(previous)
    if (!entry) return
    const { server, keepAlive } = entry
    server.detach()
    if (
      !server.ready ||
      (!keepAlive && this.spaces.getActiveLocalWorkspace().workspacePath !== previous)
    )
      void server.stop()
  }
  end() {
    this.epoch++
    this.tasks.leave(null, 'exit')
    for (const m of this.mounts.values()) this.release(m)
    for (const { server } of this.sites.values()) void server.stop()
  }
  async checkLeave() {
    if ([...this.mounts.values()].some((m) => this.valid(m) && (m.view?.dirty || m.editing)))
      throw new ProjectProblem('请先保存看板编辑并等待定制完成。')
    await this.server?.checkLeave()
  }
  async drain() {
    await Promise.all([this.tasks.drain(), ...this.closing.values()])
  }
  async handle(input: FrontendRequest): Promise<FrontendStatus> {
    try {
      for (const m of this.mounts.values()) if (!this.valid(m)) this.release(m)
      const existing = this.mounts.get(input.instance)
      if (
        existing &&
        (!('frontendId' in input) ||
          input.frontendId !== existing.id ||
          existing.root !== input.workspacePath)
      )
        throw changed()
      if (
        input.action === 'close' ||
        input.action === 'bounds' ||
        input.action === 'stopEdit' ||
        input.action === 'inspect'
      ) {
        if (!existing && input.action === 'inspect') throw changed()
        if (existing) {
          if (input.action === 'close') this.release(existing)
          else if (input.action === 'stopEdit') existing.editing?.abort()
          else if (input.action === 'bounds') {
            const turn = (existing.rectEpoch = (existing.rectEpoch ?? 0) + 1)
            if (
              input.rect &&
              existing.grant === 'live' &&
              !existing.view?.visible &&
              existing.binding &&
              this.server
            ) {
              const binding = existing.binding,
                server = this.server
              try {
                // Never reveal an old frame after the administrator has revoked access.
                await server.read(binding, () => this.checkView(existing, binding, server))
                if (
                  existing.rectEpoch !== turn ||
                  existing.binding !== binding ||
                  !this.valid(existing)
                )
                  return {}
              } catch {
                if (existing.binding === binding) this.revoke(existing)
                throw changed()
              }
            }
            existing.view?.show(input.rect)
          } else
            return {
              dirty: existing.view?.dirty,
              grant: existing.grant,
              dashboard: existing.dashboard,
              error: existing.view?.failed ? '前端运行失败，请检查源码' : undefined,
            }
        }
        return {}
      }
      const root = input.workspacePath
      const { generation, workspacePath } = this.spaces.getActiveLocalWorkspace()
      const epoch = this.epoch
      const verify = async () => {
        const identity = await registeredWorkspaceIdentity(this.spaces, root)
        if (
          workspacePath !== root ||
          this.spaces.getActiveLocalWorkspace().generation !== generation ||
          epoch !== this.epoch ||
          this.win.isDestroyed()
        )
          throw changed()
        return identity
      }
      if ('generation' in input && input.generation !== generation) throw changed()
      if (input.action === 'checkSiteLeave') {
        if (workspacePath !== root) throw changed()
        await this.checkLeave()
        return {}
      }
      if (input.action === 'listTasks' || 'taskId' in input) {
        const identity = await verify()
        const ensure = async () => {
          if ((await verify()) !== identity) throw changed()
        }
        const owner = this.server
        const tasks = await this.tasks.handle(
          input,
          generation,
          identity,
          ensure,
          owner?.ready && owner.supportsReport && owner.site.id === identity
            ? owner.generateReport
            : undefined,
        )
        await ensure()
        return { tasks }
      }
      if (
        input.action === 'startSite' ||
        input.action === 'startServiceOnly' ||
        input.action === 'stopSite'
      ) {
        const id = await verify()
        if (input.action === 'stopSite') {
          const server = this.server
          if (
            server?.site.root !== root ||
            server.site.id !== id ||
            server.site.revision !== input.revision
          )
            throw changed()
          await this.checkLeave()
          if ((await verify()) !== id || this.server !== server) throw changed()
          await server.stop()
          this.recordService(root, id, input.revision, '已停止服务并撤销关联访问')
          return {}
        }
        const site = await this.site(root, id)
        if (!site || site.revision !== input.revision) throw changed()
        await this.closing.get(root)
        const keepAlive =
          (await this.spaces.customChoices.read(this.preference(root, id, site.revision))) === '1'
        if ((await verify()) !== id) throw changed()
        let server = this.server
        if (
          server &&
          (server.site.id !== id || server.site.revision !== input.revision || !server.ready)
        )
          throw new ProjectProblem('请先停止旧实例或等待本次启动完成')
        // A stale running snapshot must never turn navigation into an installation or restart.
        if (!server && input.onlyRunning) throw new ProjectProblem('管理端已停止，请手动启动')
        const starting = !server
        if (!server) {
          const created: ManagedSite = new ManagedSite(
            site,
            this.host,
            () => {
              const entry = this.sites.get(root)
              return (
                !this.win.isDestroyed() &&
                entry?.server === created &&
                (this.spaces.getActiveLocalWorkspace().workspacePath === root ||
                  (entry.keepAlive && this.spaces.isLocalProjectOpen(root)))
              )
            },
            (closing) => {
              if (this.sites.get(root)?.server !== created) return
              for (const view of this.mounts.values())
                if (view.root === root && view.binding) this.revoke(view)
              this.sites.delete(root)
              if (closing) {
                this.closing.set(root, closing)
                void closing.finally(() => this.closing.delete(root))
              }
            },
            () => this.verifyResident(root, id),
          )
          server = created
          this.sites.set(root, { server, keepAlive })
          try {
            await server.start()
          } catch (error) {
            this.recordService(root, id, site.revision, '服务启动失败')
            throw error
          }
        }
        await server.check()
        if ((await verify()) !== id || this.server !== server) throw changed()
        if (starting) this.recordService(root, id, site.revision, '启动完成，已核验服务就绪')
        return input.action === 'startServiceOnly' ? {} : { location: server.connect() }
      }
      if (!('frontendId' in input)) {
        const job = this.queue.then(async () => {
          const identity = await verify()
          const key = 'frontend-default:' + identity + ':' + root
          const { frontends, invalid } = await listFrontends(root)
          await verify()
          if (frontends.length && !protectsCustomSpaces(dirname(root))) protectProject(root)
          const git = (await checkGit(root)).git
          let managed: FrontendStatus['managed'], siteError: string | undefined
          try {
            const site = await this.site(root, identity)
            if (site) {
              const { signed, revision, home, cached } = site
              const preference = this.preference(root, identity, revision)
              const entry = this.sites.get(root)
              let keepAlive =
                entry?.keepAlive ?? (await this.spaces.customChoices.read(preference)) === '1'
              if (input.action === 'setSiteKeepAlive') {
                if (input.revision !== revision || (await verify()) !== identity) throw changed()
                await this.spaces.customChoices.set(preference, input.keepAlive ? '1' : '')
                keepAlive = input.keepAlive
                const current = this.sites.get(root)
                if (
                  current?.server.site.id === identity &&
                  current.server.site.revision === revision
                ) {
                  current.keepAlive = keepAlive
                  if (!keepAlive && this.spaces.getActiveLocalWorkspace().workspacePath !== root)
                    await current.server.stop()
                }
              }
              const server = this.server
              if (server?.ready) await server.check()
              managed = {
                version: signed.declaration.release.slice('managed-local-v'.length),
                events: this.managedServiceEvents
                  .filter((e) => e.root === root && e.id === identity && e.revision === revision)
                  .slice(0, 10)
                  .map(({ at, message }) => ({ at, message })),
                dependents: [
                  ...new Set(
                    [...this.mounts.values()]
                      .filter((m) => m.root === root && m.binding)
                      .map((m) => m.name ?? '已关联看板'),
                  ),
                  ...(this.tasks.hasReport(root) ? ['生成测试质量报告'] : []),
                ],
                revision,
                generation,
                keepAlive,
                cached,
                bytes: signed.bytes,
                name: signed.declaration.name,
                publisher: signed.declaration.publisher,
                dataPath: join(home, 'data'),
                running:
                  server?.site.id === identity && server.site.revision === revision && server.ready,
              }
            }
          } catch (e) {
            siteError =
              e instanceof ProjectProblem ? e.message : '运行包声明或签名不正确，已阻止启动'
          }
          if (input.action === 'setSiteKeepAlive' && !managed)
            throw new ProjectProblem(siteError ?? '服务声明已变化，请重新检查')
          let created: WorkspaceFrontend | undefined
          let pinned = await this.spaces.customChoices.read(key)
          if (input.action === 'add') {
            if (!git) throw new ProjectProblem('请先初始化本地 Git')
            if (frontends.length + invalid >= 64 || frontends.some((f) => f.name === input.name))
              throw new ProjectProblem('前端名称重复或数量已达上限')
            await checkProjectGitDirectory(root)
            if (input.dashboard && !managed)
              throw new ProjectProblem('此项目未提供可核验的统计接口')
            const files = input.dashboard ? dashboardTemplate(input.name) : template(input.name)
            await compileFrontend(files)
            await verify()
            if (!protectsCustomSpaces(dirname(root))) protectProject(root)
            const base = await folder(root, true)
            if (!base) throw changed()
            const id = randomUUID()
            const path = join(base, id)
            await mkdir(path, { mode: 0o700 })
            // Publish metadata last so a partially written app never appears as usable.
            for (const [name, body] of Object.entries({
              ...files,
              'frontend.json':
                JSON.stringify({
                  version: 1,
                  name: input.name,
                  operation: input.dashboard ? 'tests.summary' : undefined,
                }) + '\n',
            })) {
              await verify()
              if ((await realpath(path)) !== path) throw changed()
              await writeFile(join(path, name), body, { flag: 'wx', mode: 0o600 })
            }
            frontends.push((created = { id, name: input.name }))
            if (input.pin) pinned = id
          }
          if (input.action === 'pin') {
            const t = input.target
            if (
              t &&
              t !== 'registered' &&
              t !== 'legacy' &&
              !(t === 'managed' && managed) &&
              !frontends.some((f) => f.id === t)
            )
              throw changed()
            pinned = t || ''
          }
          if (input.action === 'pin' || (input.action === 'add' && input.pin)) {
            await verify()
            await this.spaces.customChoices.set(key, pinned)
          }
          const app = await directory(root, '应用')
          const legacy = !!app && (await readdir(app)).includes('App.tsx')
          let legacyEnabled = false
          if (legacy) {
            const saved = await this.spaces.customChoices.read(root)
            if (saved) {
              try {
                const choice = JSON.parse(saved)
                legacyEnabled = choice?.id === identity && choice.enabled === true
              } catch {
                // Invalid local choices cannot enable a page or hide unrelated services.
              }
            }
          }
          const checklistDeclared = legacy && (await readdir(root)).includes('studio.space.json')
          await verify()
          return {
            frontends,
            created,
            git,
            legacy,
            legacyEnabled,
            checklistDeclared,
            pinned,
            invalid,
            managed,
            siteError,
          }
        })
        this.queue = job.then(
          () => {},
          () => {},
        )
        return await job
      }
      const id = input.frontendId
      if (input.action === 'preview') {
        if (existing?.view?.dirty || existing?.editing)
          return {
            error: '请先处理未保存的修改或正在进行的定制',
            digest: existing.hash,
            dashboard: existing.dashboard,
            grant: existing.grant,
          }
        if (existing) this.release(existing)
        if (this.mounts.size >= 16) throw new ProjectProblem('请先关闭不再使用的前端标签')
        const m: Mount = {
          root,
          id,
          generation,
          instance: input.instance,
          allowed: false,
          history: existing?.history ?? [],
        }
        this.mounts.set(m.instance, m)
        try {
          await verify()
          const src = await version(root, id)
          if (input.expectedDigest && input.expectedDigest !== src.hash)
            throw new ProjectProblem('源码已变化，请核对后点击「重新预览」')
          await verify()
          if (!protectsCustomSpaces(dirname(root))) protectProject(root)
          m.name = src.name
          m.hash = src.hash
          m.dashboard = !!src.operation
          m.grant = 'preview'
          const build = await compileFrontend(src.files)
          if (!this.valid(m)) throw changed()
          const deny = async () => {
            throw new ProjectProblem('隔离预览没有访问权限')
          }
          const custom = {
            home: build.layout.home,
            page: build.layout.home,
            align: build.align,
            documents: deny,
            summary: m.dashboard ? () => this.summary(m) : undefined,
          }
          m.isolation = this.views()
          const view = await m.isolation.create(this.win, build.output, {
            custom,
            preview: true,
            dark: input.dark ?? true,
            digest: src.digest,
            data: {},
            pages: build.layout.pages.map((p) => p.id),
            pageStyles: {},
            parts: {},
            records: false,
            valid: () => this.valid(m),
            navigate: (p) => {
              const match = build.layout.pages.find((page) => page.id === p)
              if (match) custom.page = match.id
            },
            save: deny,
          })
          try {
            await verify()
            if ((await version(root, id)).hash !== src.hash || !this.valid(m)) throw changed()
            m.view = view
            return { digest: src.hash, dashboard: m.dashboard, grant: m.grant }
          } catch (e) {
            view.close()
            throw e
          }
        } catch (e) {
          if (this.mounts.get(m.instance) === m) this.release(m)
          throw e
        }
      }
      if (!existing?.view || !this.valid(existing)) throw changed()
      const m = existing
      if ('digest' in input) {
        if (m.editing || !m.dashboard || input.digest !== m.hash) throw changed()
        if (input.action === 'revokeSummary') {
          this.revoke(m)
          return { grant: m.grant }
        }
        const server = this.server
        if (!server?.ready || server.site.root !== root)
          throw new ProjectProblem('请先在「应用」启动原版管理端')
        const src = await version(root, id)
        if (src.hash !== m.hash || !this.valid(m) || m.editing || !m.view || this.server !== server)
          throw changed()
        if (input.action === 'requestSummary') {
          if (m.binding) throw changed()
          const binding = (m.binding = randomSecret())
          const expires = Date.now() + 8 * 3600000
          try {
            await this.checkView(m, binding, server)
            await server.request(binding, src.name, src.hash)
            await this.checkView(m, binding, server)
            m.grant = 'waiting'
            this.monitor(m, binding, server, expires)
          } catch (e) {
            if (m.binding === binding) this.revoke(m)
            throw e
          }
        } else {
          const binding = m.binding
          if (m.grant !== 'waiting' || !binding) throw changed()
          await server.read(binding, () => this.checkView(m, binding, server))
          if (!this.valid(m) || m.binding !== binding) throw changed()
          m.grant = 'live'
        }
        return { grant: m.grant }
      }
      const ensure = async () => {
        await verify()
        await checkProjectGitDirectory(root)
        if (!(await checkGit(root)).git) throw new ProjectProblem('请先启用本地 Git')
        await lookup(root, id)
        if (!this.valid(m)) throw changed()
        if (!protectsCustomSpaces(dirname(root))) protectProject(root)
      }
      await ensure()
      if (input.action === 'editor') {
        m.allowed = true
        return {}
      }
      if (m.binding) throw new ProjectProblem('请撤销当前数据授权后再修改看板源码')
      const { agentBridge, editorModule } = this.host
      if (
        input.action !== 'customize' ||
        !m.allowed ||
        m.editing ||
        !agentBridge ||
        !editorModule ||
        m.view?.dirty
      )
        throw new ProjectProblem('请先保存修改并从当前前端打开专用 Agent')
      const controller = (m.editing = new AbortController())
      try {
        const edit = await customizeSpace({
          root,
          frontendId: id,
          request: input.request,
          history: m.history,
          signal: controller.signal,
          bridge: agentBridge,
          instructions: '',
          guide:
            '仅修改当前独立前端，路径相对该前端目录。使用 React。保留已有 /summary 只读数据逻辑。不要联网、读写资料、增加调用或安装依赖。保留 App.tsx 导出的 space 和默认组件。style.css 自动加载。首页 h1 对齐由 展示.ts 的 align 控制（left、center、right），优先于组件样式，调整对齐时只改该字段。',
          compile: compileFrontend,
          verify: ensure,
          clean: async (path) => {
            const session = await editorModule.querySessionState(path)
            return !session.dirty && !session.conflict
          },
          files: {
            saveTextDocument: (arg) =>
              this.files.withAccess(
                {
                  spaceEdit: {
                    path: arg.filePath,
                    active: () => this.valid(m) && !controller.signal.aborted,
                  },
                },
                () => this.files.saveTextDocument(arg),
              ),
          },
        })
        await ensure()
        m.history = [...m.history.slice(-5), edit]
        return { edit }
      } finally {
        m.editing = undefined
      }
    } catch (e) {
      return {
        error: e instanceof ProjectProblem ? e.message : '前端操作失败，请检查 Git、目录和源码格式',
      }
    }
  }
}
