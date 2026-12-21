import { RegisteredApplicationAccess } from './registered-application'
import { app, dialog, type BrowserWindow, type Rectangle } from 'electron'
import { watch, type FSWatcher } from 'node:fs'
import { join, basename, dirname, sep } from 'node:path'
import { z } from 'zod'
import {
  checkProjectGitDirectory,
  manageProject,
  projectRemote,
  projectIdentity,
  projectOrigin,
  protectProject,
  reviewChoice,
} from './project-app'
import { protectsCustomSpaces, protectsProject } from '../agent-core/tools/space-source-protection'
import type { CustomRequest, CustomStatus } from '../../shared/ipc/personal-app'
import type { FileService } from '../fs/file-service'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import {
  appGuide,
  gitVersion,
  buildCustom,
  createCustom,
  customParent,
  seedCustom,
  sourceHash,
  type CustomHost,
  type LocalChoice,
} from './custom-project'
import {
  sources,
  ProjectProblem,
  hasApp,
  checkGit,
  digest,
  safeRead,
  maxData,
} from './personal-project'
import type { PersonalView, PersonalViews } from './personal-view'
import { customizeSpace, type CustomTurn } from './space-customizer'

import { ChecklistService } from './checklist-service'
import { ServicePackage, repository } from './service-package'

type Binding = Exclude<CustomRequest, { action: 'create' }>
type Source = Awaited<ReturnType<typeof sources>>
type Build = Awaited<ReturnType<typeof buildCustom>>
type Active = {
  root: string
  instance: string
  generation: number
  choice: LocalChoice
  state: CustomStatus
  rect: Rectangle | null
  view?: PersonalView
  live?: PersonalView
  previous?: CustomStatus
  compiled?: Build
  liveSource?: Source
  managed?: ChecklistService
  access?: NodeJS.Timeout
  watcher?: FSWatcher
  changed: boolean
  gitChanged?: boolean
  expected: Map<string, string>
  checkAt: number
  allowed: boolean
  editing?: AbortController
  history: CustomTurn[]
}
const issue = (error: unknown) =>
  error instanceof ProjectProblem ? error.message : '空间操作失败，请核对 Git、源码和目录权限'
const write = z
  .object({
    op: z.literal('write'),
    path: z.string(),
    content: z.string().max(maxData),
    hash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  })
  .strict()
export class CustomRuntime {
  private registered?: RegisteredApplicationAccess
  private active?: Active
  private opening?: string
  private queue = Promise.resolve()
  private creating = false
  private pendingDownload?: {
    root: string
    publisher: string
    token: string
    timer: NodeJS.Timeout
  }
  private forgetDownload() {
    clearTimeout(this.pendingDownload?.timer)
    this.pendingDownload = undefined
  }
  constructor(
    private win: BrowserWindow,
    private spaces: WorkspaceStateService,
    private files: FileService,
    private host: CustomHost,
    private views: () => PersonalViews,
  ) {
    files.onStudioSave = (path, before, after) => {
      const m = this.active
      if (!m?.liveSource || !this.valid(m) || !m.choice.enabled || m.previous) return
      const prefix = join(m.root, '应用') + sep
      if (!path.startsWith(prefix)) return
      const name = path.slice(prefix.length)
      const old = m.liveSource.files[name]
      const expected = m.expected.get(name) ?? (old === undefined ? null : digest(old))
      if (expected === before) m.expected.set(name, after)
      m.changed = true
    }
  }
  end() {
    this.opening = undefined
    const m = this.active
    this.active = undefined
    m?.editing?.abort()
    m?.watcher?.close()
    clearTimeout(m?.access)
    m?.managed?.dispose()
    m?.view?.close()
    m?.live?.close()
  }
  dispose() {
    this.end()
    this.registered?.clear()
    this.forgetDownload()
    this.files.onStudioSave = undefined
  }
  private valid(m: Active) {
    const now = this.spaces.getActiveLocalWorkspace()
    return (
      this.active === m &&
      !this.win.isDestroyed() &&
      now.generation === m.generation &&
      now.workspacePath === m.root
    )
  }
  private async verify(m: Active) {
    if (!this.valid(m)) throw new ProjectProblem('工作空间已切换')
    if (m.choice.project && m.choice.enabled && !protectsProject(m.root))
      throw new ProjectProblem('源码保护已失效')
    await this.spaces.verifyLocalIdentity(m.root, m.choice.id)
    if (!this.valid(m)) throw new ProjectProblem('工作空间已切换')
  }
  private async persist(m: Active, choice: LocalChoice) {
    await this.verify(m)
    await this.spaces.customChoices.set(m.root, JSON.stringify(choice))
    m.choice = choice
  }
  private status(m: Active): CustomStatus {
    return {
      ...m.state,
      service: m.managed?.status(!!m.access),
      project: m.choice.project,
      enabled: m.choice.enabled,
      dirty: m.view?.dirty,
      ...(m.view?.failed ? { error: '页面运行失败，请修复源码或停用应用' } : {}),
    }
  }
  async handle(input: CustomRequest): Promise<CustomStatus> {
    if (
      input.action === 'applicationInfo' ||
      input.action === 'applicationCheck' ||
      input.action === 'applicationConnect'
    ) {
      this.registered ??= new RegisteredApplicationAccess(
        this.spaces,
        app.getPath('userData'),
        app.getPath('home'),
        (target) => {
          if (!this.host.browserManager || this.win.isDestroyed())
            throw Error('Browser unavailable')
          return this.host.browserManager.localSites.grant(target)
        },
      )
      return this.registered.handle(input)
    }
    if (input.action === 'projectRemote') {
      const job = this.queue
        .then(() => projectRemote(this.spaces, this.host, input))
        .catch((e) => ({ error: issue(e) }))
      this.queue = job.then(() => {})
      return job
    }
    if (
      input.action === 'projectDetect' ||
      input.action === 'projectInfo' ||
      input.action === 'projectDismiss' ||
      input.action === 'projectSeed' ||
      input.action === 'projectInit'
    ) {
      const { workspacePath, action } = input
      const job = this.queue
        .then(() => manageProject(this.spaces, workspacePath, action))
        .catch((e) => ({ error: issue(e) }))
      this.queue = job.then(() => {})
      return job
    }
    if (input.action === 'create') {
      if (this.creating) return { error: '正在创建工作空间' }
      this.creating = true
      try {
        if (!protectsCustomSpaces(await customParent(this.spaces)))
          throw new ProjectProblem(
            '当前系统尚不能隔离普通 Agent 对空间源码的写入，请在 macOS 上创建',
          )
        const result = await createCustom(this.spaces, this.host, input)
        this.forgetDownload()
        const { source } = input
        if (
          result.root &&
          source.kind === 'import' &&
          source.token &&
          source.url.startsWith('https://')
        ) {
          const publisher = repository(source.url)
          if (publisher)
            this.pendingDownload = {
              root: result.root,
              publisher,
              token: source.token,
              timer: setTimeout(() => this.forgetDownload(), 600000),
            }
        }
        if (result.root) this.files.registerKnownWorkspaces(this.win.webContents.id, [result.root])
        return result
      } catch (e) {
        return { error: issue(e) }
      } finally {
        this.creating = false
      }
    }
    const m = this.active
    if (input.action === 'open' || input.action === 'reviewProject') this.opening = input.instance
    if (input.action === 'close') {
      if (this.opening === input.instance) this.opening = undefined
      if (m?.instance === input.instance) {
        const pending = this.opening
        this.end()
        this.opening = pending
      }
      return {}
    }
    if (
      input.action !== 'open' &&
      input.action !== 'reviewProject' &&
      (!m || m.instance !== input.instance || m.root !== input.workspacePath || !this.valid(m))
    )
      return { error: '空间已关闭' }
    if (m) {
      if (input.action === 'serviceProgress') return this.status(m)
      if (input.action === 'cancelService') {
        m.managed?.cancel()
        return {}
      }
      if (input.action === 'bounds') {
        m.rect = input.rect
        m.view?.show(input.rect)
        return {}
      }
      if (input.action === 'stopEdit') {
        m.editing?.abort()
        return {}
      }
      if (input.action === 'customize') {
        if (!m.allowed || m.editing) return { error: '请从个性化设置打开定制会话' }
        const abort = new AbortController()
        m.editing = abort
        try {
          return await this.edit(m, input.request, abort.signal)
        } catch (e) {
          return { ...this.status(m), error: abort.signal.aborted ? '已停止定制' : issue(e) }
        } finally {
          m.editing = undefined
        }
      }
    }
    const job = this.queue
      .then(() => this.control(input))
      .catch((e) => {
        const current = this.active
        if (current && current.instance === input.instance) {
          current.state.error = issue(e)
          return this.status(current)
        }
        return { error: issue(e) }
      })
    this.queue = job.then(() => {})
    return job
  }
  private async edit(m: Active, request: string, signal: AbortSignal) {
    const { agentBridge, editorModule } = this.host
    if (!agentBridge || !editorModule) throw new ProjectProblem('本机 Agent 尚未就绪')
    let expected = ''
    const edit = await customizeSpace({
      root: m.root,
      request,
      history: m.history,
      signal,
      bridge: agentBridge,
      instructions: '',
      guide: appGuide,
      compile: buildCustom,
      verify: () => this.verify(m),
      planned: (from, files) => {
        if (from.digest === m.liveSource?.digest && !m.previous) expected = sourceHash(files)
      },
      clean: async (path) => {
        const state = await editorModule.querySessionState(path)
        return !state.dirty && !state.conflict
      },
      files: {
        saveTextDocument: (input) =>
          this.files.withAccess(
            { spaceEdit: { path: input.filePath, active: () => this.valid(m) && !signal.aborted } },
            () => this.files.saveTextDocument(input),
          ),
      },
    })
    await this.verify(m)
    m.history = [...m.history.slice(-5), edit]
    if (edit.paths.length) {
      m.changed = true
      m.state.changed = true
      if (
        expected &&
        m.choice.enabled &&
        !m.previous &&
        !m.view?.dirty &&
        !m.view?.saving &&
        !signal.aborted
      ) {
        const job = this.queue.then(async () => {
          await this.verify(m)
          const src = await sources(m.root)
          if (src.digest === expected && m.choice.enabled && !m.previous)
            await this.render(m, src, 'auto')
        })
        this.queue = job.catch(() => {})
        try {
          await job
        } catch (e) {
          m.state.error = issue(e)
        }
      }
    }
    return { ...this.status(m), edit }
  }
  private async canLeave(m: Active) {
    const current = m.view
    if (!current || current.failed) return true
    if (current.saving) throw new ProjectProblem('正在保存资料，请稍后再切换')
    if (!current.dirty) return true
    const { response } = await dialog.showMessageBox(this.win, {
      type: 'warning',
      message: '空间表单还有未保存的修改',
      detail: '继续切换会丢失刚才填写的内容。',
      buttons: ['返回编辑', '放弃修改并切换'],
      defaultId: 0,
      cancelId: 0,
    })
    await this.verify(m)
    if (response !== 1 || current.saving || current !== m.view) return false
    current.dirty = false
    return true
  }
  private async control(input: Binding): Promise<CustomStatus> {
    const { action, workspacePath: root, instance } = input
    if (action === 'open' || action === 'reviewProject') {
      const active = this.spaces.getActiveLocalWorkspace()
      if (active.workspacePath !== root) throw new ProjectProblem('请先打开当前本地项目')
      const choice: LocalChoice =
        action === 'reviewProject'
          ? await reviewChoice(this.spaces, root)
          : JSON.parse(await this.spaces.customChoices.read(root))
      if (choice.project) {
        if (
          (await projectIdentity(this.spaces, root)) !== choice.id ||
          (action === 'open' && (!choice.enabled || !protectsProject(root)))
        )
          throw new ProjectProblem('项目身份或源码保护失效，未加载应用')
      } else if (
        dirname(root) !== (await customParent(this.spaces)) ||
        !protectsCustomSpaces(dirname(root))
      )
        throw new ProjectProblem('当前系统未启用源码保护，已停用自定义页面')
      await this.spaces.verifyLocalIdentity(root, choice.id)
      if (
        this.opening !== instance ||
        active.generation !== this.spaces.getActiveLocalWorkspace().generation
      )
        return {}
      this.end()
      const m: Active = {
        root,
        instance,
        generation: active.generation,
        choice,
        state: { mode: 'default', branch: choice.branch, origin: choice.origin, head: choice.head },
        rect: null,
        changed: false,
        expected: new Map(),
        checkAt: 0,
        allowed: false,
        history: [],
      }
      this.active = m
      await this.verify(m)
      this.watch(m)
      await this.inspect(m)
      if (choice.project) {
        const origin = await projectOrigin(root)
        await this.verify(m)
        if (origin !== choice.origin) {
          // Bind the next preview to the new origin. Only apply may save a new approval.
          choice.origin = origin
          choice.approved = ''
          m.state.origin = origin
          m.state.error = 'Git 来源已变化，请重新预览并确认此版本。'
        }
      }
      try {
        const pkg = await ServicePackage.inspect(
          root,
          app.getPath('userData'),
          choice.origin,
          async (asset, signal) => {
            await this.verify(m)
            const git = this.host.gitWorkspaceService
            if (!git) throw new ProjectProblem('Git 服务尚未就绪')
            const pending = this.pendingDownload
            const once =
              pending?.root === root && pending.publisher === asset.publisher.toLowerCase()
                ? pending.token
                : undefined
            try {
              const bytes = await git.downloadSpaceAsset(
                { ...asset, name: 'checklist-darwin-arm64.gz' },
                signal,
                once,
              )
              if (once && this.pendingDownload === pending) this.forgetDownload()
              return bytes
            } catch {
              throw new ProjectProblem(
                '未能下载服务包，请检查网络、GitHub 账号和版本附件读取权限后重试',
              )
            }
          },
        )
        if (!this.valid(m)) return {}
        if (pkg) {
          m.managed = new ChecklistService(pkg)
          m.managed.onDisconnect = () => this.clearAccess(m)
        } else if (this.pendingDownload?.root === root) this.forgetDownload()
      } catch (e) {
        m.state.serviceError =
          e instanceof ProjectProblem ? e.message : '未通过托管服务校验，仅可使用页面'
      }
      await this.verify(m)
      if (m.state.git && !m.state.exists) Object.assign(m.state, await gitVersion(root))
      if (m.state.git && m.state.exists) {
        const src = await sources(root)
        const version = await gitVersion(root)
        if (
          choice.enabled &&
          src.digest === choice.approved &&
          version.branch === choice.branch &&
          version.head === choice.head
        )
          await this.render(m, src, 'restore')
        else if (action === 'reviewProject' || choice.initialReview)
          await this.render(m, src, 'preview')
        else {
          Object.assign(m.state, version)
          m.state.changed = true
        }
      }
      return this.status(m)
    }
    const m = this.active
    if (!m || m.instance !== instance || !this.valid(m)) throw new ProjectProblem('工作空间已切换')
    if (action === 'checkAppLeave') return { dirty: !(await this.canLeave(m)) }
    if ('serviceHash' in input) return this.service(m, input)
    if (action === 'route') {
      const c = m.view?.options.custom
      if (!(await this.canLeave(m))) return this.status(m)
      delete m.state.error
      if (c && m.state.layout?.pages.some((p) => p.id === input.page) && !m.view?.dirty) {
        m.state.page = input.page
        c.page = input.page
      }
      return this.status(m)
    }
    if (action === 'enableEditor') {
      await this.verify(m)
      if (!m.state.git || !m.state.exists) throw new ProjectProblem('请先准备 Git 和页面源码')
      if (!m.choice.enabled || (m.choice.project && !m.live))
        throw new ProjectProblem('请先预览并启用此版本')
      m.allowed = true
      delete m.state.error
      return this.status(m)
    }
    if (action === 'check' || action === 'refresh') {
      if (action === 'refresh') {
        m.checkAt = 0
        m.gitChanged = true
        m.changed = true
      }
      if (m.managed && !(await m.managed.matches(root, m.gitChanged || Date.now() > m.checkAt))) {
        this.clearAccess(m)
        m.managed.dispose()
        m.managed = undefined
        m.state.serviceError = '服务声明或有效期变化，请重新打开空间'
      }
      if (Date.now() > m.checkAt) {
        await this.inspect(m)
        if (!m.watcher) m.changed = true
      }
      if (m.gitChanged && m.state.git && m.state.mode !== 'preview') {
        m.gitChanged = false
        const version = await gitVersion(root)
        if (version.branch !== m.state.branch || version.head !== m.state.head) {
          m.state.changed = true
          Object.assign(m.state, version)
        }
      }
      if (m.state.git && m.changed && !m.editing) {
        m.changed = false
        m.state.exists = await hasApp(root)
        if (m.state.exists) {
          const src = await sources(root)
          const known = m.liveSource?.files
          m.state.changed =
            src.digest !== (m.state.digest ?? m.choice.approved) ||
            (m.state.mode === 'live' &&
              (m.state.branch !== m.choice.branch || m.state.head !== m.choice.head))
          if (!m.state.changed) delete m.state.error
          if (action === 'check' && known && m.expected.size && !m.previous && m.choice.enabled) {
            const paths = new Set([...Object.keys(known), ...Object.keys(src.files)])
            const trusted = [...paths].every(
              (p) =>
                known[p] === src.files[p] ||
                (src.files[p] !== undefined && m.expected.get(p) === digest(src.files[p])),
            )
            m.expected.clear()
            if (trusted && m.state.changed && !m.view?.dirty && !m.view?.saving)
              await this.render(m, src, 'auto')
          }
        } else m.state.changed = true
      }
      if (m.access && (m.state.changed || m.view?.failed)) this.clearAccess(m)
      return this.status(m)
    }
    await this.verify(m)
    if (!(await this.canLeave(m))) return this.status(m)
    if (action === 'cancel') {
      if (m.previous) {
        if (m.choice.initialReview) await this.persist(m, { ...m.choice, initialReview: false })
        m.view?.close()
        m.view = m.live
        m.view?.show(m.rect)
        m.state = { ...m.previous, changed: true }
        m.previous = undefined
      }
      return this.status(m)
    }
    if (action === 'default' || action === 'revoke') {
      if (m.live?.saving) throw new ProjectProblem('请先保存表单')
      if (m.choice.project && !m.choice.enabled) throw new ProjectProblem('尚未启用项目应用')
      await m.managed?.stop()
      this.drop(m)
      await this.persist(m, { ...m.choice, approved: '', enabled: false, initialReview: false })
      return this.status(m)
    }
    await this.inspect(m)
    if (!m.state.git) throw new ProjectProblem('请先恢复独立本地 Git 仓库')
    if (action === 'seed') {
      if (m.choice.project) throw new ProjectProblem('请从项目设置添加模板')
      const hash = await seedCustom(root, basename(root))
      const src = await sources(root)
      if (src.digest !== hash) throw new ProjectProblem('模板已变化')
      await this.render(m, src, 'apply')
    } else if (action === 'preview' || action === 'apply') {
      const src = await sources(root)
      if (
        action === 'apply' &&
        (m.state.mode !== 'preview' || input.digest !== src.digest || m.state.digest !== src.digest)
      ) {
        m.state.changed = true
        throw new ProjectProblem('源码已变动，请重新预览')
      }
      await this.render(m, src, action)
    }
    return this.status(m)
  }
  // Destroy the entire data-bearing context before attempting any fallback, even
  // if a buggy page marked itself dirty. Never send an event asking it to forget.
  private clearAccess(m: Active) {
    if (!m.access) return
    clearTimeout(m.access)
    m.access = undefined
    m.view?.close()
    m.live?.close()
    m.live = undefined
    m.view = undefined
    m.state.mode = 'default'
    m.state.changed = true
  }
  private async service(m: Active, input: Extract<Binding, { serviceHash: string }>) {
    const managed = m.managed
    if (!managed || input.serviceHash !== managed.hash)
      throw new ProjectProblem('请重新检查服务版本')
    if (input.action === 'stopService' || input.action === 'denyService') {
      const reset = !!m.access
      this.clearAccess(m)
      if (input.action === 'stopService') await managed.stop()
      if (reset && this.valid(m) && m.liveSource) await this.render(m, m.liveSource, 'restore')
      return this.status(m)
    }
    const validate = async () => {
      await this.verify(m)
      if (m.choice.project && (await projectOrigin(m.root)) !== m.choice.origin)
        throw new ProjectProblem('Git 来源已变化，请重新打开项目并预览')
      const version = await gitVersion(m.root)
      if (
        m.state.digest !== input.digest ||
        m.state.changed ||
        m.state.branch !== version.branch ||
        m.state.head !== version.head ||
        m.state.requested?.length ||
        !m.state.git ||
        !(await managed.matches(m.root)) ||
        !(await checkGit(m.root)).git ||
        (await sources(m.root)).digest !== input.digest
      )
        throw new ProjectProblem('请重新检查页面、资料权限和服务声明')
      await this.verify(m)
    }
    await validate()
    if (input.action === 'startService') {
      if (managed.status(false).running) return this.status(m)
      if (m.state.mode === 'preview') {
        const src = await sources(m.root)
        if (src.digest !== input.digest) throw new ProjectProblem('源码已改变，请重新预览')
        await this.render(m, src, 'apply')
      }
      if (m.state.mode !== 'live' || m.access) throw new ProjectProblem('请先启用此版本')
      try {
        await validate()
        await managed.start(m.choice.id)
        await validate()
        delete m.state.error
      } catch (e) {
        await managed.stop()
        throw e instanceof ProjectProblem ? e : new ProjectProblem('本地服务启动失败')
      }
    } else {
      if (!m.liveSource || !m.live || m.view !== m.live || m.state.mode !== 'live' || m.access)
        throw new ProjectProblem('请先启用此版本')

      if (!managed.status(false).running) throw new ProjectProblem('服务已关闭')
      await this.render(m, m.liveSource, 'restore', true)
    }
    return this.status(m)
  }
  private drop(m: Active) {
    this.clearAccess(m)
    void m.managed?.stop()
    m.editing?.abort()
    m.allowed = false
    m.live?.close()
    m.view?.close()
    m.live = undefined
    m.view = undefined
    m.previous = undefined
    m.liveSource = undefined
    m.compiled = undefined
    m.expected.clear()
    m.state = {
      mode: 'default',
      exists: m.state.exists,
      git: m.state.git,
      origin: m.choice.origin,
      head: m.choice.head,
      branch: m.choice.branch,
    }
  }
  private watch(m: Active) {
    try {
      m.watcher = watch(m.root, { recursive: true }, (_, path) => {
        if (!path || path === '应用' || path.startsWith('应用/')) m.changed = true
        if (path === '.git/HEAD' || path?.startsWith('.git/refs/heads/')) m.gitChanged = true
      })
      m.watcher.on('error', () => {
        m.watcher?.close()
        m.watcher = undefined
      })
    } catch {
      m.watcher = undefined
    }
  }
  private async inspect(m: Active) {
    m.checkAt = Date.now() + 3500
    try {
      await this.verify(m)
      if (m.choice.project) await checkProjectGitDirectory(m.root)
      if (!(await checkGit(m.root)).git) throw new ProjectProblem('请恢复本地 Git 后重新启用')
    } catch (e) {
      this.drop(m)
      m.state.git = false
      throw e
    }
    const exists = await hasApp(m.root)
    if (!m.state.git || (!exists && m.state.exists === undefined)) delete m.state.error
    m.state.git = true
    m.state.exists = exists
  }
  private async render(
    m: Active,
    src: Source,
    mode: 'preview' | 'auto' | 'restore' | 'apply',
    checklist = false,
  ) {
    if ((m.live?.dirty && !m.live.failed) || m.live?.saving)
      throw new ProjectProblem('页面有草稿，请先保存后再更新')
    const version = await gitVersion(m.root)
    const matches = (v: typeof version | CustomStatus) =>
      v.branch === version.branch && v.head === version.head
    if (
      (mode === 'apply' && m.previous && !matches(m.state)) ||
      ((mode === 'auto' || mode === 'restore') && !matches(m.choice))
    ) {
      m.state.changed = true
      throw new ProjectProblem('分支或提交已变化，请重新预览')
    }
    const result = await buildCustom(src.files)
    await this.verify(m)
    if (m.choice.project) {
      if ((await projectOrigin(m.root)) !== m.choice.origin)
        throw new ProjectProblem('Git 来源已变化，请重新打开项目并预览')
      await this.verify(m)
      if (mode === 'apply') protectProject(m.root)
      if (mode !== 'preview' && !protectsProject(m.root))
        throw new ProjectProblem('源码保护不可用，已阻止加载')
    }
    const same = m.compiled?.executable === result.executable && m.live && !m.live.failed
    const preview = mode === 'preview' || (mode === 'auto' && !!result.permissions.length && !same)
    const { layout, permissions } = result
    const page = layout.pages.some((p) => p.id === m.state.page) ? m.state.page! : layout.home
    const check = async () => {
      await this.verify(m)
      if (
        !(await checkGit(m.root)).git ||
        !matches(await gitVersion(m.root)) ||
        (m.choice.project && (await projectOrigin(m.root)) !== m.choice.origin) ||
        (await sources(m.root)).digest !== src.digest
      )
        throw new ProjectProblem('Git 或源码已改变，请重新检查')
      if ((m.live?.dirty && !m.live.failed) || m.live?.saving)
        throw new ProjectProblem('当前页有未保存的修改')
      await this.verify(m)
    }
    if (same && mode === 'auto' && m.live?.options.custom) {
      await check()
      await this.persist(m, { ...m.choice, approved: src.digest })
      m.live.options.custom.align = result.align
      m.liveSource = src
      m.state.digest = src.digest
      m.state.changed = false
      delete m.state.error
      return
    }
    if (m.access) this.clearAccess(m)
    if (checklist && (preview || permissions.length)) throw new ProjectProblem('请先撤销资料授权')
    let nextRead = 0
    const readChecks = async () => {
      const managed = m.managed
      const access = m.access
      const valid = () =>
        !!access &&
        m.access === access &&
        this.valid(m) &&
        m.managed === managed &&
        m.live === candidate &&
        m.view === candidate &&
        candidate.visible &&
        !m.state.changed &&
        m.choice.enabled &&
        m.compiled?.executable === result.executable
      const verify = async () => {
        if (
          !valid() ||
          !managed ||
          !(await managed.matches(m.root)) ||
          !(await checkGit(m.root)).git ||
          !matches(await gitVersion(m.root)) ||
          (m.choice.project && (await projectOrigin(m.root)) !== m.choice.origin) ||
          (await sources(m.root)).digest !== m.liveSource?.digest ||
          !valid()
        )
          throw new ProjectProblem('清单权限已失效')
        await this.verify(m)
        if (!valid()) throw new ProjectProblem('清单权限已失效')
      }
      if (!managed || Date.now() < nextRead) throw new ProjectProblem('请稍后再试')
      nextRead = Date.now() + 2000
      await verify()
      const items = await managed.read()
      await verify()
      return items
    }
    const custom = {
      checklist: checklist ? readChecks : undefined,
      home: layout.home,
      page,
      align: result.align,
      documents: async (body: unknown) => {
        if (m.live !== candidate || preview || !candidate.visible || m.view !== candidate)
          throw new ProjectProblem('资料权限已失效')
        return this.documents(m, candidate, permissions, body)
      },
    }
    const sample = Object.fromEntries(
      permissions.map((p) => [p.path, { content: preview ? '示例资料' : '', hash: null }]),
    )
    let installing = true
    const candidate: PersonalView = await this.views().create(this.win, result.output, {
      custom,
      preview,
      dark: true,
      digest: src.digest,
      pages: layout.pages.map((p) => p.id),
      pageStyles: {},
      parts: {},
      records: false,
      data: sample,
      valid: () => this.valid(m) && (installing || m.view === candidate || m.live === candidate),
      navigate: (p) => {
        if (!installing && m.view === candidate && !candidate.dirty) {
          custom.page = p
          m.state.page = p
        }
      },
      save: async () => {
        throw new ProjectProblem('请使用明确授权的文件')
      },
    })
    try {
      await check()
      if (checklist && (!m.managed?.status(false).running || !(await m.managed.matches(m.root))))
        throw new ProjectProblem('服务已失效')
      if (candidate.failed) throw new ProjectProblem('页面加载失败')
      if (!preview && mode !== 'restore')
        await this.persist(m, {
          ...m.choice,
          ...version,
          initialReview: false,
          enabled: true,
          approved: src.digest,
        })
      if (!this.valid(m)) throw new ProjectProblem('工作空间已切换')
      if (m.view !== m.live) m.view?.close()
      if (preview) {
        m.previous ??= { ...m.state }
        m.live?.show(null)
      } else {
        m.live?.close()
        m.live = candidate
        m.compiled = result
        m.liveSource = src
        m.previous = undefined
      }
      m.view = candidate
      installing = false
      m.expected.clear()
      m.state = {
        ...m.state,
        ...version,
        mode: preview ? 'preview' : 'live',
        layout,
        page,
        requested: permissions,
        exists: true,
        changed: false,
        digest: src.digest,
        error: undefined,
      }
      if (checklist) m.access = setTimeout(() => this.clearAccess(m), 8 * 3600 * 1000)
      candidate.show(m.rect)
    } catch (e) {
      candidate.close()
      throw e
    }
  }
  private async documents(
    m: Active,
    view: PersonalView,
    grants: Build['permissions'],
    body: unknown,
  ) {
    const verify = async () => {
      await this.verify(m)
      if (
        m.live !== view ||
        m.view !== view ||
        !view.visible ||
        (m.choice.project && (await projectOrigin(m.root)) !== m.choice.origin) ||
        !(await checkGit(m.root)).git ||
        m.live !== view
      )
        throw new ProjectProblem('授权已失效')
    }
    await verify()
    if (
      !z
        .object({ op: z.literal('read') })
        .strict()
        .safeParse(body).success
    ) {
      const input = write.parse(body)
      if (!grants.some((g) => g.path === input.path && g.write))
        throw new ProjectProblem('没有此文件的写入权限')
      const path = join(m.root, input.path)
      const session = await this.host.editorModule?.querySessionState(path)
      if (!session || session.dirty || session.conflict)
        throw new ProjectProblem('请先处理编辑器草稿')
      const text = await safeRead(path, maxData)
      if ((text === null ? null : digest(text)) !== input.hash)
        throw new ProjectProblem('文件已改变')
      await verify()
      const saved = await this.files.withAccess(
        { spaceEdit: { path, active: () => this.valid(m) && m.view === view && view.visible } },
        () =>
          this.files.saveTextDocument({
            filePath: path,
            expectedHash: input.hash,
            content: input.content,
          }),
      )
      if (saved.status !== 'saved') throw new ProjectProblem('文件版本冲突')
      return true
    }
    const docs: Record<string, unknown> = {}
    for (const { path } of grants) {
      const raw = await safeRead(join(m.root, path), maxData)
      docs[path] = { content: raw ?? '', hash: raw === null ? null : digest(raw) }
    }
    if (m.view !== view || !this.valid(m)) throw new ProjectProblem('页面已关闭')
    return docs
  }
}
