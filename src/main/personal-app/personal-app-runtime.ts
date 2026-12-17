import { app, dialog, type BrowserWindow, type Rectangle } from 'electron'
import {
  componentPages,
  changedStylesheets,
  isolatedPages,
  matchesSpaceBuild,
  projectRoutes,
} from './space-source'
import { spacePresentation } from './space-presentation'
import { SpaceApi, type SpaceServices } from './space-api'
import { validateFolders } from './space-documents'
import { join } from 'node:path'
import { watch, type FSWatcher } from 'node:fs'
import { personalAppIpcContracts } from '../../shared/ipc/personal-app-contract'
import type { PersonalAppRequest, PersonalAppStatus } from '../../shared/ipc/personal-app'
import type { FileService } from '../fs/file-service'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import {
  AppChoice,
  addViews,
  digest,
  checkGit,
  hasApp,
  initGit,
  ProjectProblem,
  readData,
  saveData,
  seed,
  sourceDirectory,
  sources,
} from './personal-project'
import { compile, PersonalViews, type PersonalView, resources } from './personal-view'

function initial(): PersonalAppStatus {
  return { git: false, canInit: false, exists: false, enabled: false, mode: 'default' }
}
type Mount = {
  root: string
  id: string
  generation: number
  instance: string
  rect: Rectangle | null
  view?: PersonalView
  state: PersonalAppStatus
  watcher?: FSWatcher
  changed: boolean
  gitCheck?: number
}

export class PersonalAppRuntime {
  private readonly choice = new AppChoice(join(app.getPath('userData'), 'personal-app'))
  private views?: PersonalViews
  private mount?: Mount
  private pending = Promise.resolve()
  private disposed = false
  private unsubscribe: () => void

  constructor(
    private win: BrowserWindow,
    private spaces: WorkspaceStateService,
    private files: FileService,
    guard: TrustedRendererGuard,
    private runtime: SpaceServices,
  ) {
    this.unsubscribe = spaces.onFixedSpacesChanged(() => {
      if (this.mount && !this.valid(this.mount)) this.end()
    })
    win.webContents.on('render-process-gone', this.end)
    win.webContents.on('did-start-loading', this.end)
    win.on('closed', this.end)
    registerTrustedIpcContract(personalAppIpcContracts.control, guard, (event, input) => {
      if (this.disposed || this.win.isDestroyed() || event.sender !== this.win.webContents)
        throw new Error('无权访问个人应用')
      if (input.action === 'route' || input.action === 'bounds' || input.action === 'close') {
        const m = this.mount
        if (m?.instance === input.instance) {
          if (input.action === 'close' || !this.valid(m)) this.end()
          else if (input.action === 'route') {
            const targets = m.state.mode === 'preview' ? m.state.pages : m.state.isolatedPages
            if (m.view && m.state.layout) {
              const actionOnly =
                m.state.mode === 'live' && !!m.state.actionPages?.includes(input.page)
              const page = actionOnly || targets?.includes(input.page) ? input.page : ''
              m.view.route = { page, date: input.date, actionOnly }
              if (!page) delete m.state.intent
              m.view.show(page ? m.rect : null)
            }
          } else if (input.action === 'bounds') {
            m.rect = input.rect
            m.view?.show(!m.state.layout || m.view.route.page ? m.rect : null)
          }
        }
        return initial()
      }
      // Serialize activation and confirmation, but revoke immediately on unmount.
      if (input.action === 'open') {
        this.end()
        const fixed = this.spaces.getFixedSpaces().personal
        if (!fixed?.diaryRootConfirmed || fixed.workspacePath !== input.workspacePath)
          throw new Error('仅限已设置的我的空间')
        this.mount = {
          root: fixed.workspacePath,
          id: fixed.projectId,
          generation: this.spaces.getActiveLocalWorkspace().generation,
          instance: input.instance,
          rect: null,
          state: initial(),
          changed: false,
        }
      }
      const m = this.mount
      if (!m || m.instance !== input.instance || m.root !== input.workspacePath)
        throw new Error('个人应用已关闭')
      const operation = this.pending
        .then(() => this.control(m, input))
        .catch((err) => {
          const error =
            err instanceof ProjectProblem
              ? err.message
              : '个人应用暂不可用，请检查 Git、源码和目录权限'
          return { ...this.status(m), error }
        })
      this.pending = operation.then(() => {})
      return operation
    })
  }
  private valid(m: Mount) {
    const active = this.spaces.getActiveLocalWorkspace()
    const fixed = this.spaces.getFixedSpaces().personal
    return (
      this.mount === m &&
      !this.disposed &&
      active.workspacePath === m.root &&
      active.generation === m.generation &&
      fixed?.projectId === m.id &&
      fixed.workspacePath === m.root
    )
  }
  private async verify(m: Mount) {
    if (
      !this.valid(m) ||
      (await this.spaces.resolveFixedSpace('personal')) !== m.root ||
      !this.valid(m)
    )
      throw new ProjectProblem('个人空间已切换，请重新打开')
  }
  private status(m: Mount): PersonalAppStatus {
    const v = m.view
    return {
      ...m.state,
      dirty: v?.dirty,
      changed: m.changed,
      ...(v?.failed ? { error: '应用运行出错，请修复源码或切回默认' } : {}),
    }
  }
  private end = () => {
    const m = this.mount
    this.mount = undefined
    m?.watcher?.close()
    m?.view?.close()
  }
  dispose() {
    this.disposed = true
    this.end()
    this.unsubscribe()
    this.win.removeListener('closed', this.end)
    if (!this.win.isDestroyed()) {
      this.win.webContents.removeListener('render-process-gone', this.end)
      this.win.webContents.removeListener('did-start-loading', this.end)
    }
    this.views?.dispose()
  }
  private async canReplace(m: Mount, automatic = false) {
    if (m.view?.saving) throw new ProjectProblem('正在保存资料，请稍后再切换')
    if (!m.view?.dirty || m.view.failed) return true
    if (automatic) return false
    const { response } = await dialog.showMessageBox(this.win, {
      type: 'warning',
      message: '个人应用还有未保存的修改',
      detail: '继续切换会丢失刚才填写的内容。',
      buttons: ['返回编辑', '放弃修改并切换'],
      defaultId: 0,
      cancelId: 0,
    })
    await this.verify(m)
    return response === 1 && !m.view.saving
  }
  private async control(m: Mount, input: PersonalAppRequest) {
    const action = input.action
    if (!this.valid(m)) throw new ProjectProblem('请重新打开我的空间')
    if (action === 'check' && m.state.git && Date.now() - (m.gitCheck ?? 0) > 5000) {
      m.gitCheck = Date.now()
      const git = await checkGit(m.root)
      if (!git.git) {
        m.view?.close()
        m.view = undefined
        m.watcher?.close()
        m.state = { ...initial(), ...git, enabled: m.state.enabled, exists: true }
        return this.status(m)
      }
    }
    if (action === 'check' && (!m.changed || m.state.mode !== 'preview' || m.view?.dirty)) {
      const status = this.status(m)
      delete m.state.intent
      return status
    }
    await this.verify(m)
    const approved = await this.choice.read(m.id)
    m.state.enabled = !!approved
    if (action === 'default') {
      if (!(await this.canReplace(m))) return this.status(m)
      await this.choice.set(m.id, '')
      m.view?.close()
      m.view = undefined
      m.watcher?.close()
      m.changed = false
      m.state = initial()
      return this.status(m)
    }
    if (action === 'open' && !approved) return this.status(m)
    if (action === 'initGit') await initGit(m.root)
    const git = await checkGit(m.root)
    Object.assign(m.state, git, { error: git.error })
    if (!git.git) {
      m.view?.close()
      m.view = undefined
      m.watcher?.close()
      m.state.mode = 'default'
      return this.status(m)
    }
    m.state.exists = await hasApp(m.root)
    if (action === 'initGit' || action === 'status') return this.status(m)
    if (action === 'addViews') {
      if (!m.state.exists || !m.state.layout || m.state.hasViews)
        throw new ProjectProblem('请先预览旧版空间')
      await this.verify(m)
      await addViews(m.root, join(resources, 'template'))
    }
    if (action === 'start') {
      await this.verify(m)
      await seed(m.root, join(resources, 'template'))
      m.state.exists = true
    }
    const live = action === 'apply' || action === 'open'
    m.changed = false
    const source = await sources(m.root)
    if (action === 'check' && source.digest === m.state.digest && !m.view?.failed)
      return this.status(m)
    const hasViews = !!source.files['space-views/PersonalDiaryHome.tsx']
    if (action === 'open' && !approved.startsWith(source.digest))
      throw new ProjectProblem('应用源码已变化，请先预览并确认')
    if (
      input.action === 'apply' &&
      (m.state.mode !== 'preview' ||
        m.view?.failed ||
        input.digest !== m.state.digest ||
        source.digest !== input.digest)
    )
      throw new ProjectProblem('源码已改变，请重新预览后再应用')
    if (m.view?.saving) throw new ProjectProblem('正在保存，请稍后再试')
    const { output, layout, overrides, actions = [], components = {} } = await compile(source.files)
    await this.verify(m)
    const { pages, records, needsViews } = projectRoutes(source.files, layout)
    if (live && needsViews) throw new ProjectProblem('请预览并补齐业务页源码，再确认应用')
    const diary = records
      ? (await this.spaces.getWorkspaceSettings(m.root)).settings.diary
      : undefined
    if (records && !diary) throw new ProjectProblem('请先设置日记目录')
    const cfg = diary
      ? validateFolders({
          directory: diary.directory,
          planDirectory: diary.planDirectory ?? '计划',
          timezone: diary.timezone,
        })
      : undefined
    const originals = await changedStylesheets(source.files, join(resources, 'template'))
    const { styles: pageStyles, local } = spacePresentation(source.files, pages, originals)
    // Scoped rules are mounted only on the selected route, even in preview.
    for (const name of local) {
      const original = originals.get(name)
      if (original) output[name] = original.source
      else delete output[name]
    }
    const patches = componentPages(source.files, pages, components, local)
    const isolated = records ? isolatedPages(source.files, pages, overrides, local) : pages
    if (!needsViews && actions.some((id) => !pages.some((page) => page === id)))
      throw new ProjectProblem('actions 包含未启用的业务页面')
    for (const id of isolated) delete patches[id]
    const parts: Record<string, string> = {}
    for (const [id, patch] of Object.entries(patches)) {
      if (!patch.part) continue
      if (actions.includes(id))
        throw new ProjectProblem(id + ' 已有独立控件，请把新增交互合并到同一组件')
      parts[id] = patch.part
    }
    const actionPages = pages.filter(
      (id) => (actions.includes(id) || !!parts[id]) && !isolated.includes(id),
    )
    const build =
      records && matchesSpaceBuild(source.files)
        ? 'bundled'
        : isolated.length === pages.length
          ? 'isolated'
          : 'mixed'
    // Never silently turn a previous approval for one execution environment
    // into the other when Studio updates the bundled application.
    const scope =
      build === 'bundled'
        ? ':bundled-v1:'
        : build === 'mixed'
          ? ':pages-v1:' + digest(JSON.stringify({ isolated, actionPages })) + ':'
          : ':records-v2:'
    const presentation = local.size
      ? digest(JSON.stringify(Object.keys(patches).length ? { pageStyles, patches } : pageStyles)) +
        ':'
      : ''
    const approval = source.digest + (cfg ? scope + presentation + digest(JSON.stringify(cfg)) : '')
    if (action === 'open' && approval !== approved)
      throw new ProjectProblem('定制页面或资料范围变化，请重新预览授权')
    if (
      input.action === 'apply' &&
      cfg &&
      (m.state.build !== build ||
        JSON.stringify(m.state.isolatedPages) !== JSON.stringify(isolated) ||
        JSON.stringify(m.state.componentPages) !== JSON.stringify(patches) ||
        JSON.stringify(m.state.pageStyles) !== JSON.stringify(pageStyles) ||
        JSON.stringify(m.state.actionPages) !== JSON.stringify(actionPages) ||
        !input.records ||
        JSON.stringify(m.state.folders) !== JSON.stringify([cfg.directory, cfg.planDirectory]))
    )
      throw new ProjectProblem('请单独确认本版业务页的资料访问范围')
    let api: SpaceApi | undefined
    let candidate: PersonalView | undefined
    if (!needsViews && (!live || !layout || isolated.length || actionPages.length)) {
      if (cfg && live && isolated.length)
        api = new SpaceApi(
          this.win,
          m.root,
          cfg,
          this.files,
          this.spaces,
          this.runtime,
          () =>
            !!candidate &&
            this.valid(m) &&
            m.view === candidate &&
            !candidate.failed &&
            !candidate.route.actionOnly &&
            candidate.visible,
          (intent) => {
            if (
              candidate &&
              m.view === candidate &&
              this.valid(m) &&
              (intent.op !== 'calendar' || !m.state.intent)
            )
              m.state.intent = intent
          },
        )

      const data = live ? await readData(m.root) : { value: null, hash: null }
      this.views ??= new PersonalViews()
      candidate = await this.views.create(this.win, output, {
        preview: !live,
        pages,
        pageStyles,
        parts,
        records: records && (!live || isolated.length > 0),
        folders: api ? cfg : undefined,
        api,
        dark: input.dark === true,
        digest: source.digest,
        data: data.value,
        navigate: (requested) => {
          const page = layout?.pages.find((p) => p.id === requested)?.id
          if (page && page !== '文件' && m.view === candidate && this.valid(m))
            m.state.intent = { op: 'navigate', page }
        },
        valid: () => this.valid(m),
        save: async (value) => {
          await this.verify(m)
          const active = () =>
            !!candidate && this.valid(m) && m.view === candidate && !candidate.failed
          if (!active()) throw new ProjectProblem('应用版本已变化')
          data.hash = await saveData(m.root, data.hash, value, this.files, active)
        },
      })
    }
    try {
      await this.verify(m)
      if (!(await this.canReplace(m, action === 'check'))) {
        candidate?.close()
        m.changed = true
        return this.status(m)
      }
      if (
        candidate?.failed ||
        (await sources(m.root)).digest !== source.digest ||
        !(await checkGit(m.root)).git
      )
        throw new ProjectProblem('代码或 Git 状态发生变化，请重新预览')
      if (!this.valid(m) || m.view?.saving) throw new ProjectProblem('空间状态已改变，请重试')
      if (action === 'apply') await this.choice.set(m.id, approval)
      if (!this.valid(m)) throw new ProjectProblem('个人空间已切换')
      m.view?.close()
      m.view = candidate
      m.state.mode = live ? 'live' : 'preview'
      m.state.digest = source.digest
      m.state.build = build
      m.state.isolatedPages = isolated
      m.state.actionPages = actionPages
      m.state.pageStyles = pageStyles
      m.state.componentPages = patches
      m.state.layout = layout
      m.state.pages = pages
      m.state.folders = cfg ? [cfg.directory, cfg.planDirectory] : undefined
      m.state.hasViews = hasViews
      m.state.needsViews = needsViews
      delete m.state.intent
      m.state.enabled = live || !!approved
      m.watcher?.close()
      try {
        m.watcher = watch(join(m.root, sourceDirectory), { recursive: true }, () => {
          m.changed = true
        })
        m.watcher.on('error', () => {
          m.changed = true
          m.watcher?.close()
        })
      } catch {
        m.changed = true
      }
      // Never expose the previous preview's rectangle on top of a stock page.
      // A routed guest needs both a current sandbox route and a visible slot.
      if (!layout) candidate?.show(m.rect)
      return this.status(m)
    } catch (error) {
      candidate?.close()
      throw error
    }
  }
}
