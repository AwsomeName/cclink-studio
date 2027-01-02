import { isFixedSpacePath } from '../../shared/fixed-spaces'
import { shell } from 'electron'
import {
  address,
  knowledgeSummary,
  isMemorySearchProject,
  sameRepository,
  diaryRepositories,
  type PersonalRepositories,
  type MemoryReply,
  type MemoryRequest,
  type MemoryView,
} from '../../shared/personal-memory'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { AgentBridge } from '../agent/agent-bridge'
import { MemoryAgent } from './agent'
import { MemoryStore, editLibrary, MemoryError, check, boundRepository } from './store'
import { MemorySync, branch, type Hosts } from './sync'

export class PersonalMemory {
  readonly agent: MemoryAgent
  readonly sync: MemorySync
  private store: MemoryStore
  private sequence = 0
  constructor(
    file: string,
    private spaces: WorkspaceStateService,
    private host: Hosts & {
      agentBridge: AgentBridge | null
      localIdentityService?: { readonly currentOwnerKey: string | null } | null
    },
    private notify: () => void = () => {},
  ) {
    this.store = new MemoryStore(file)
    this.sync = new MemorySync(this.store, host)
    this.agent = new MemoryAgent(
      this.store,
      (root) => this.identity(root),
      (b) => host.agentBridge?.getRunStatus(b.conversation, b.run)?.status === 'running',
      {
        matches: (root, workspace) => {
          const memory = spaces.getFixedSpaces().memory
          return memory?.workspacePath === root && memory.projectId === workspace
        },
        workspaces: () => this.workspaces(),
        changed: () => this.changed(),
      },
      (account, instance) => host.cloudService?.memoryAccount(account).knowledge(instance),
    )
    this.sync.start()
  }
  private changed() {
    this.sync.sync()
    this.notify()
  }
  private get ownerKey() {
    return this.host.localIdentityService?.currentOwnerKey ?? null
  }
  private workspaces() {
    return this.spaces
      .listLocalWorkspaces(this.ownerKey)
      .flatMap((w) => (w.projectId ? [{ id: w.projectId, path: w.workspacePath }] : []))
  }
  private async identity(root: string) {
    const owner = this.ownerKey
    const ref = await this.spaces.registeredWorkIdentity(root, owner)
    check(owner === this.ownerKey, '本机项目身份已变化')
    return ref.projectId
  }
  private async personalRepositories(): Promise<PersonalRepositories> {
    const diary = await this.host.gitWorkspaceService?.memoryRepository().catch(() => null)
    return diary === null ? { personalUnavailable: true } : diaryRepositories(diary)
  }
  async assertDiaryDestination(names: string[]) {
    const data = await this.store.read()
    const independent =
      data.github.origin === 'independent' && data.github.identity
        ? boundRepository(data)
        : undefined
    check(
      !names.some(
        (name) =>
          sameRepository(name, independent) ||
          sameRepository(name, this.sync.githubProgress?.target),
      ),
      '该仓库已用于个人记忆，请选择独立日记仓库',
    )
  }
  async handle(input: MemoryRequest, root: string, current: () => boolean): Promise<MemoryReply> {
    try {
      if (input.op === 'review' || input.op === 'decide') {
        const proposal = this.agent.review(input.conversation, input.run, root)
        const state = await this.store.read()
        const uses = state.uses.filter(
          (u) => u.conversation === input.conversation && u.run === input.run,
        )
        if (!proposal && !uses.length && input.op === 'review') return { empty: true }
        const workspace = await this.identity(root)
        check(current() && (!proposal || proposal.workspace === workspace), '来源项目已变化')
        const verifyProposal = () =>
          check(
            current() && this.agent.review(input.conversation, input.run, root) === proposal,
            '提议已失效',
          )
        if (proposal) verifyProposal()
        if (input.op === 'review') {
          return {
            review: {
              revision: state.revision,
              folders: proposal ? state.folders : [],
              workspace,
              uses: uses
                .filter((u) => u.workspace === workspace)
                .map((u) => ({
                  ...u,
                  title: state.entries.find((e) => e.id === u.id)?.title ?? '已删除',
                })),
              proposal: proposal && {
                ticket: proposal.ticket,
                text: proposal.text,
                source: proposal.source,
              },
            },
          }
        }
        check(proposal && proposal.ticket === input.ticket, '提议已失效')
        if (input.draft) {
          check(
            !input.draft.workspace || input.draft.workspace === workspace,
            '请在记忆管理中调整项目范围',
          )
          await this.store.update((data) => {
            verifyProposal()
            editLibrary(data, input, proposal.source + ' · ' + input.conversation.slice(0, 200))
          }, verifyProposal)
          this.changed()
        }
        if (this.agent.review(input.conversation, input.run, root) === proposal)
          this.agent.dismiss(input.conversation)
        return { empty: true }
      }
      check(current(), '记忆视图已关闭')
      if (input.op === 'searchTest') {
        const owner = this.ownerKey
        const memory = this.spaces.getFixedSpaces().memory
        const projects = () => this.workspaces().filter((w) => w.id === input.workspace)
        const path = projects()[0]?.path
        const guard = () => {
          const fixed = this.spaces.getFixedSpaces()
          const candidates = projects()
          check(
            current() &&
              owner === this.ownerKey &&
              memory?.workspacePath === root &&
              fixed.memory?.workspacePath === root &&
              fixed.memory?.projectId === memory.projectId,
            '请在当前个人记忆页测试',
          )
          check(
            path &&
              candidates.length === 1 &&
              candidates[0].path === path &&
              this.spaces.isLocalProjectOpen(path) &&
              !isFixedSpacePath(fixed, path),
            '请选择已打开的普通本地项目',
          )
        }
        const validateProject = async () => {
          guard()
          const settings = await this.spaces.getWorkspaceSettings(path).catch(() => {
            throw new MemoryError('请重新打开测试项目并核对项目类型')
          })
          check(
            isMemorySearchProject(settings) &&
              (await this.identity(path).catch(() => null)) === input.workspace,
            '项目身份或范围已变化',
          )
          // Fixed spaces need not have an ordinary owner-scoped project registration.
          // Verify the directory and manifest without initializing or adopting a root.
          check(
            (await this.spaces.hostingIdentity(root).catch(() => null)) === memory?.projectId,
            '记忆空间身份已变化，请重新打开',
          )
          guard()
        }
        return {
          searchTest: await this.agent.searchTest(
            input,
            input.query,
            input.revision,
            guard,
            validateProject,
          ),
        }
      }
      if (input.op === 'githubPreview')
        return await this.sync.preview(input, () => this.personalRepositories())
      if (input.op === 'githubInspect') return await this.sync.inspect(input.revision)
      if (input.op === 'knowledge') await this.sync.knowledge(input, current)
      else if (input.op === 'deploy' || input.op === 'retry') await this.sync.deploy(input, current)
      else if (input.op === 'githubRepo' || input.op === 'githubCleanup')
        await this.sync.changeRepository(input, current, () => this.personalRepositories())
      else if (input.op === 'sync') this.sync.sync(input.target)
      else if (input.op === 'open') {
        const d = (await this.store.read()).deploy
        check(
          current() && d && address(d) && (d.step === 5 || (d.step === 4 && d.challenge)),
          '请先完成访问策略配置',
        )
        await shell.openExternal(address(d) + (d.challenge ? '/verify?id=' + d.challenge : '/'))
      } else if (input.op !== 'list') {
        await this.store.update((data) => {
          check(current(), '记忆视图已关闭')
          editLibrary(data, input)
        })
        this.changed()
      }
      const personal = await this.personalRepositories().catch(() => ({}))
      // A repository switch can commit before its cleanup receipt fails to persist.
      // Show the durable pending intent even if the file just became unavailable.
      const data = await this.store.read({ lastCommitted: input.op === 'githubRepo' })
      check(current(), '记忆视图已关闭')
      const repository = boundRepository(data)
      const view: MemoryView = {
        sequence: ++this.sequence,
        revision: data.revision,
        format: data.format,
        ...knowledgeSummary(data),
        folders: data.folders,
        entries: data.entries,
        uses: data.uses,
        githubRepository: data.githubRepository,
        pendingCleanup: data.pendingCleanup,
        githubProgress: this.sync.githubProgress,
        github: data.github,
        cloudflare: data.cloudflare,
        deploy: data.deploy,
        repository,
        ...personal,
        branch: branch(data),
        running: this.sync.running.filter((x) => x !== 'check'),
        workspaces: this.workspaces(),
      }
      return { view }
    } catch (e) {
      return {
        error:
          e instanceof MemoryError
            ? e.message
            : '记忆操作失败，请检查本机存储、输入长度和连接后重试。',
      }
    }
  }
}
