import { realpath } from 'fs/promises'
import { defaultDiaryTimezone } from '../../shared/personal-diary-source'
import {
  standaloneJournal,
  type JournalCommand,
  type JournalResult,
} from '../../shared/hub-journal'
import type { FixedSpaces, WorkspaceActivation } from '../../shared/ipc/workspace-state'
import {
  offlineHubSnapshot,
  type HubAction,
  type HubImageInput,
  type HubOverview,
} from '../../shared/project-hub'
import { HubJournal, journalMessage } from './hub-journal'
import { readHubBinding, readHubOverview } from './project-hub'
import { readHubCache, writeHubCache } from './project-hub-cache'
import { hubCliTransport, readGithubCliBoard } from './project-hub-cli'
import { githubTransport, HubReadError, readGithubBoard } from './project-hub-github'
import { imageInventory, readHubImage } from './project-hub-image'
import { readWorkspaceSettings } from './workspace-settings-files'

export interface ProjectHubFixedSpaceTransaction {
  readonly getFixedSpaces: () => FixedSpaces
  readonly commitFixedSpaces: (
    next: FixedSpaces,
    notifyWorkspaceChange?: boolean,
  ) => Promise<FixedSpaces>
  readonly assertSeparateRoots: (first: string, second: string) => void
}

export interface ProjectHubSessionHost {
  readonly getStateRoot: () => string
  readonly githubToken: () => string | null
  readonly getFixedSpaces: () => FixedSpaces
  readonly runFixedOperation: <T>(
    task: (tx: ProjectHubFixedSpaceTransaction) => Promise<T>,
  ) => Promise<T>
  readonly trackOperation: <T>(operation: Promise<T>) => Promise<T>
  readonly getActivation: () => WorkspaceActivation
  readonly assertActivation: (expected: WorkspaceActivation) => void
  readonly onActiveWorkspaceChanged: (listener: () => void) => () => void
}

export class ProjectHubSession {
  private activeHub?: ReturnType<typeof imageInventory> & Pick<HubOverview, 'issues'>
  private activeImage?: AbortController
  private hubQueue: Promise<unknown> = Promise.resolve()
  private readonly hubStop = new AbortController()
  private journal?: HubJournal
  private journalBoard?: HubOverview

  constructor(private readonly host: ProjectHubSessionHost) {}

  // Network reads must never hold the fixed-spaces queue or delay opening personal/company data.
  requestHub(action: HubAction, chosen?: string): Promise<HubOverview | null> {
    const operation = this.hubQueue.then(async () => {
      if (this.hubStop.signal.aborted) throw Error('项目管理已关闭')
      if (action === 'choose') return chosen ? this.hubOverview(chosen) : null
      const root = this.host.getStateRoot()
      const { hubRepository, hubDirectory } = this.host.getFixedSpaces()
      if (typeof action === 'string' && !hubRepository && hubDirectory) {
        if (action === 'sync') throw Error('当前为本机目录，请使用刷新。')
        return this.hubOverview()
      }
      const repo =
        typeof action === 'object'
          ? action.connect
          : (hubRepository ?? (await readHubBinding(root)))
      if (!repo) {
        if (action === 'read') return null
        throw Error('请先在「数据来源」连接汇总仓库。')
      }
      const previous = await readHubCache(root, repo)
      const active = this.activeHub
      const sameSnapshot =
        active?.repository === repo &&
        previous?.readAt === active.readAt &&
        previous.revision === active.revision
      if (action === 'refresh') {
        // Cache reads never fall through to a transport, even on a cache miss.
        if (!previous) throw Error('本机快照缺失或损坏，请点击「同步」。')
        if (active?.repository !== repo) return { ...previous, offline: true }
        if (!sameSnapshot) throw Error('本机快照与当前版本不一致，请点击「同步」。')
        // The cache does not own the live CLI identity or the last sync failure.
        return {
          ...previous,
          cliLogin: active.cliLogin,
          offline: active.offline,
          issues: active.offline ? active.issues : previous.issues,
        }
      }
      if (action === 'read' && previous) return { ...previous, offline: true }
      const signal = AbortSignal.any([this.hubStop.signal, AbortSignal.timeout(60000)])
      let overview: HubOverview
      try {
        const token = this.host.githubToken()
        overview = token
          ? await readGithubBoard(githubTransport(token, signal), repo, previous)
          : await readGithubCliBoard(signal, repo, previous)
        if (signal.aborted || this.host.githubToken() !== token)
          throw new HubReadError('连接已改变，请重新同步。')
      } catch (e) {
        const message =
          e instanceof HubReadError ? e.message : 'GitHub 返回数据异常或读取中断，请重试。'
        if (
          previous &&
          typeof action === 'string' &&
          (action === 'read' || !active || sameSnapshot)
        )
          return offlineHubSnapshot(previous, message)
        // No usable disk copy. Keep the displayed version, but stop its online image reads.
        if (typeof action === 'string' && active?.repository === repo) {
          this.activeImage?.abort()
          this.activeHub = offlineHubSnapshot(active, message)
        }
        throw Error(message)
      }
      if (typeof action === 'object' && repo !== hubRepository) {
        await this.host.runFixedOperation((tx) =>
          tx.commitFixedSpaces({ ...tx.getFixedSpaces(), hubRepository: repo }, false),
        )
      }
      await writeHubCache(root, overview).catch(() => overview.issues.push('无法保存离线缓存'))
      return overview
    })
    const result = operation.then((board) => {
      if (board) this.journalBoard = board
      // The current GitHub preview stays mounted and any explicit image read can finish.
      if (
        board &&
        (action !== 'refresh' ||
          !board.repository ||
          this.activeHub?.repository !== board.repository)
      ) {
        this.activeImage?.abort()
        this.activeHub = { ...imageInventory(board), issues: board.issues }
      }
      return board
    })
    this.hubQueue = result.catch(() => {})
    return this.host.trackOperation(result)
  }

  async requestJournal(
    input: JournalCommand,
    confirm: (detail: string) => Promise<boolean>,
    generate?: (prompt: string, signal: AbortSignal) => Promise<string>,
  ): Promise<JournalResult> {
    const selectedBoard = this.journalBoard
    // A failed first read must not silently redirect a bound workspace to unrelated local notes.
    if (!selectedBoard && input.source === standaloneJournal) {
      const { hubDirectory, hubRepository } = this.host.getFixedSpaces()
      if (hubDirectory || hubRepository || (await readHubBinding(this.host.getStateRoot())))
        return {
          ok: false,
          message: '已绑定的汇总来源暂时无法读取。请检查数据来源后重试，未切换到其他项目文档。',
        }
    }
    const board =
      selectedBoard ??
      (input.source === standaloneJournal && input.action.kind === 'open'
        ? {
            directory: standaloneJournal,
            projects: [],
            readAt: 1,
            repository: undefined,
            cliLogin: undefined,
          }
        : undefined)
    const workspace = this.host.getFixedSpaces().hub?.workspacePath
    const activation = this.host.getActivation()
    if (
      !workspace ||
      activation.ref.kind !== 'local' ||
      activation.ref.path !== workspace ||
      !board
    )
      return { ok: false, message: '请在当前项目管理工作空间打开项目文档' }
    const controller = new AbortController()
    const unsubscribe = this.host.onActiveWorkspaceChanged(() => controller.abort())
    const signal = AbortSignal.any([
      controller.signal,
      this.hubStop.signal,
      AbortSignal.timeout(180000),
    ])
    const check = () => {
      signal.throwIfAborted()
      this.host.assertActivation(activation)
      if (
        this.journalBoard !== selectedBoard ||
        workspace !== this.host.getFixedSpaces().hub?.workspacePath
      )
        throw Error('来源已变化')
    }
    try {
      this.journal ??= new HubJournal(this.host.getStateRoot())
      // Share the workday boundary with My Space, without opening a diary document.
      const personal = this.host.getFixedSpaces().personal
      const timezone = personal
        ? ((await readWorkspaceSettings(personal.workspacePath, 'diary')).settings.diary
            ?.timezone ?? defaultDiaryTimezone)
        : defaultDiaryTimezone
      check()
      const view = await this.journal.run(input, {
        timezone,
        workspace,
        board,
        check,
        signal,
        confirm,
        connect: async () => {
          check()
          const token = this.host.githubToken()
          const cli = token ? undefined : await hubCliTransport(signal)
          if (board.repository && board.cliLogin !== cli?.login) throw Error('请重新同步')
          const api = cli?.api ?? githubTransport(token!, signal)
          return async (path, query) => {
            check()
            if (this.host.githubToken() !== token) throw Error('连接已变化')
            const result = await api(path, query)
            check()
            if (this.host.githubToken() !== token) throw Error('连接已变化')
            return result
          }
        },
        generate: async (prompt) => {
          check()
          if (!generate) throw Error('AI 暂不可用')
          return generate(prompt, signal)
        },
      })
      return { ok: true, view }
    } catch (error) {
      return { ok: false, message: journalMessage(error) }
    } finally {
      unsubscribe()
    }
  }

  async hubImage({ readAt, path }: HubImageInput) {
    const source = this.activeHub
    if (
      !source ||
      source.offline ||
      source.readAt !== readAt ||
      !source.paths.has(path) ||
      this.hubStop.signal.aborted
    )
      return null
    this.activeImage?.abort()
    const request = new AbortController()
    this.activeImage = request
    const signal = AbortSignal.any([
      this.hubStop.signal,
      request.signal,
      AbortSignal.timeout(20000),
    ])
    const token = source.repository ? this.host.githubToken() : null
    try {
      const image = await readHubImage(source, path, token, signal)
      return !signal.aborted &&
        this.activeHub === source &&
        (!source.repository || token === this.host.githubToken())
        ? image
        : null
    } catch {
      return null
    } finally {
      if (this.activeImage === request) this.activeImage = undefined
    }
  }

  stopHubReads(): void {
    this.hubStop.abort()
  }

  async hubOverview(selected?: string): Promise<HubOverview | null> {
    return this.host.runFixedOperation(async (tx) => {
      const fixed = tx.getFixedSpaces()
      const directory = selected ? await realpath(selected) : fixed.hubDirectory
      if (!directory) return null
      if (fixed.hub) tx.assertSeparateRoots(fixed.hub.workspacePath, directory)
      if (fixed.hosts) tx.assertSeparateRoots(fixed.hosts.workspacePath, directory)
      const overview = await readHubOverview(directory).catch(() => {
        throw Error('无法读取项目登记，请选择含有效 projects/registry.json 的汇总仓库根目录。')
      })
      if (selected && (directory !== fixed.hubDirectory || fixed.hubRepository))
        await tx.commitFixedSpaces(
          { ...fixed, hubDirectory: directory, hubRepository: undefined },
          false,
        )
      return overview
    })
  }
}
