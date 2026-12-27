import { createHash } from 'node:crypto'
import type {
  GitBackupAccountStatus,
  GitBackupCreateRepositoryResult,
  GitBackupListRepositoriesResult,
  GitBackupOperationResult,
  GitBackupProjectStatus,
  GitBackupRunInput,
  GitBackupRunResult,
  GitBackupSaveAccountInput,
  GitBackupTestAccountInput,
} from '../../shared/ipc/git-backup'
import { parseGitHubHttpsRepository } from '../../shared/git/project-sync'
import type { SettingsService } from '../settings/settings-service'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { CredentialService } from '../credentials/credential-service'
import { GitBackupError, toGitBackupError } from './git-backup-error'
import { GitBackupProjectStore, type GitBackupProjectBinding } from './git-backup-project-store'
import { GitClient } from './git-client'
import { GitHubClient } from './github-client'
import {
  findSensitiveFiles,
  normalizeGitHubUsername,
  parseRepositoryInput,
} from './git-backup-validation'
import { isSettingsFixedWorkspaceRepository } from '../git/settings-workspace-git-policy'

export type GithubAuthorization = {
  generation: string
  username: string
  token: string
  assertCurrent: () => void
  expectAccount: (account: string, id: number) => void
  verify: () => Promise<number>
}
// Capture synchronously even when the destination or the need for GitHub is known only after I/O.
// Preserve a failed capture as well: the operation may never adopt a later login.
export type CapturedAuthorization = () => GithubAuthorization | undefined
export function captureAuthorization(snapshot?: () => GithubAuthorization): CapturedAuthorization {
  try {
    const auth = snapshot?.()
    return () => {
      auth?.assertCurrent()
      return auth
    }
  } catch (error) {
    return () => {
      throw error
    }
  }
}
export type VerifiedRepository = {
  fullName: string
  repositoryId?: number
  accountId?: number
  defaultBranch?: string
  objectFormat?: string
}

interface GitBackupServiceOptions {
  projectStore?: GitBackupProjectStore
  gitClient?: GitClient
  githubClientFactory?: (token: string) => GitHubClient
  now?: () => Date
}

export class GitBackupService {
  private readonly projectStore: GitBackupProjectStore
  private readonly gitClient: GitClient
  private readonly githubClientFactory: (token: string) => GitHubClient
  private readonly now: () => Date
  private readonly activeBackups = new Set<string>()
  private connectedLogin: string | null = null
  private connectedIdentity: string | null = null
  private accountChangePending = false
  private accountRevision = 0

  constructor(
    private readonly settingsService: SettingsService,
    private readonly workspaceStateService: WorkspaceStateService,
    private readonly credentialService: CredentialService,
    options: GitBackupServiceOptions = {},
  ) {
    this.projectStore = options.projectStore ?? new GitBackupProjectStore()
    this.gitClient = options.gitClient ?? new GitClient()
    this.githubClientFactory = options.githubClientFactory ?? ((token) => new GitHubClient(token))
    this.now = options.now ?? (() => new Date())
  }

  async load(): Promise<void> {
    await this.projectStore.load()
    try {
      await this.credentialService.ensureLoaded()
      this.credentialService.resolveCredential('git:github')
    } catch {
      console.warn('[GitBackupService] Git 凭证不可用，备份功能降级')
    }
  }

  async getAccountStatus(): Promise<GitBackupAccountStatus> {
    const git = await this.gitClient.detect()
    try {
      if (
        this.credentialService.getStatus().status !== 'ready' ||
        this.credentialService.getMutationState('git:github').pending
      )
        throw new GitBackupError('ACCOUNT_NOT_CONFIGURED', 'GitHub 凭证尚未就绪，请检查凭证状态')
      const connected =
        Boolean(this.connectedLogin) &&
        this.connectedIdentity !== null &&
        this.connectedIdentity === this.accountIdentity()
      return {
        generation:
          this.accountRevision +
          '/' +
          this.credentialService.getMutationState('git:github').revision,
        gitAvailable: git.available,
        gitVersion: git.version,
        username: this.settingsService.getAll().gitBackupUsername,
        tokenConfigured: this.hasToken(),
        connected,
        connectedLogin: connected ? this.connectedLogin! : undefined,
      }
    } catch (error: unknown) {
      const failure = toGitBackupError(error)
      return {
        gitAvailable: git.available,
        gitVersion: git.version,
        username: this.settingsService.getAll().gitBackupUsername,
        tokenConfigured: false,
        connected: false,
        error: failure.message,
        errorCode: failure.code,
      }
    }
  }

  async saveAccount(input: GitBackupSaveAccountInput): Promise<GitBackupOperationResult> {
    if (this.accountChangePending)
      return operationFailure(new Error('GitHub 账号配置正在保存，请稍后重试'))
    this.accountChangePending = true
    try {
      if (
        !input ||
        typeof input.username !== 'string' ||
        (input.token !== undefined && typeof input.token !== 'string')
      ) {
        throw new GitBackupError('INVALID_INPUT', 'Git 备份账号输入无效')
      }
      const username = normalizeGitHubUsername(input.username)
      const initial = this.credentialService.getMutationState('git:github')
      if (initial.pending)
        throw new GitBackupError('ACCOUNT_NOT_CONFIGURED', 'GitHub 凭证正在更新，请稍后重试')
      const checkWrite = () => {
        const state = this.credentialService.getMutationState('git:github')
        if (state.pending || state.revision !== initial.revision + (input.token?.trim() ? 1 : 0))
          throw new GitBackupError(
            'ACCOUNT_NOT_CONFIGURED',
            'GitHub 凭证已另行修改，请重新核对账号和 Token',
          )
      }
      const currentUsername = this.settingsService.getAll().gitBackupUsername
      const previousToken = this.getToken()
      if (!input.token?.trim() && username !== currentUsername && this.hasToken()) {
        throw new GitBackupError('INVALID_INPUT', '修改 GitHub 账号时请同时填写对应 Token')
      }
      this.accountRevision++
      if (input.token?.trim()) {
        await this.credentialService.setCredential({
          id: 'git:github',
          kind: 'token',
          fields: { token: input.token },
        })
      }
      checkWrite()
      if (!this.hasToken()) {
        throw new GitBackupError('INVALID_INPUT', '请输入 GitHub Token')
      }
      try {
        await this.settingsService.set({ gitBackupUsername: username })
      } catch {
        // Never restore an earlier token over a subsequent explicit edit or removal.
        checkWrite()
        if (input.token?.trim()) {
          try {
            if (previousToken) {
              await this.credentialService.setCredential({
                id: 'git:github',
                kind: 'token',
                fields: { token: previousToken },
              })
            } else {
              await this.credentialService.removeCredential('git:github')
            }
          } catch {
            throw new Error('GitHub 账号保存失败，Token 恢复也失败。请重新加载凭证并核对账号。')
          }
        }
        throw new Error('GitHub 账号保存失败，原账号和 Token 已保留。请检查设置文件的写入权限。')
      }
      checkWrite()
      this.connectedLogin = null
      return {
        success: true,
        message: 'Git 备份账号已保存',
        account: await this.getAccountStatus(),
      }
    } catch (error: unknown) {
      return operationFailure(error)
    } finally {
      this.accountChangePending = false
    }
  }

  async clearAccount(): Promise<GitBackupOperationResult> {
    if (this.accountChangePending)
      return operationFailure(new Error('GitHub 账号配置正在保存，请稍后重试'))
    this.accountChangePending = true
    this.accountRevision++
    try {
      await this.credentialService.removeCredential('git:github')
      await this.settingsService.set({ gitBackupUsername: '' })
      this.connectedLogin = null
      return {
        success: true,
        message: 'Git 备份账号已清除',
        account: await this.getAccountStatus(),
      }
    } catch (error: unknown) {
      return operationFailure(error)
    } finally {
      this.accountChangePending = false
    }
  }

  async testAccount(input: GitBackupTestAccountInput = {}): Promise<GitBackupOperationResult> {
    try {
      if (
        !input ||
        (input.username !== undefined && typeof input.username !== 'string') ||
        (input.token !== undefined && typeof input.token !== 'string')
      ) {
        throw new GitBackupError('INVALID_INPUT', 'Git 备份账号输入无效')
      }
      const username = normalizeGitHubUsername(
        input.username?.trim() || this.settingsService.getAll().gitBackupUsername,
      )
      const provided = input.token?.trim()
      const authorization = provided ? undefined : this.accountSnapshot(username)
      const token = provided || authorization!.token
      const identity = this.accountIdentity(username, token)
      const login = await this.githubClientFactory(token).verifyAccount(username)
      authorization?.assertCurrent()
      this.connectedLogin = login
      this.connectedIdentity = identity
      return {
        success: true,
        message: `已连接 GitHub 账号 ${login}`,
        account: await this.getAccountStatus(),
      }
    } catch (error: unknown) {
      this.connectedLogin = null
      return { ...operationFailure(error), account: await this.getAccountStatus() }
    }
  }

  /** Captured once per operation. Never serialize this object or pass it to IPC. */
  accountSnapshot(expectedAccount?: string, expectedId?: number): GithubAuthorization {
    const revision = this.accountRevision
    const credentials = () => this.credentialService.getMutationState('git:github')
    const generation = credentials().revision
    const username = this.settingsService.getAll().gitBackupUsername
    const token = this.getToken()
    if (!token || !username)
      throw new GitBackupError('ACCOUNT_NOT_CONFIGURED', '请先在设置中保存 GitHub 账号和 Token')
    const assertCurrent = () => {
      const state = credentials()
      if (
        this.accountChangePending ||
        revision !== this.accountRevision ||
        state.pending ||
        state.revision !== generation ||
        this.credentialService.getStatus().status !== 'ready' ||
        (expectedAccount && username !== expectedAccount) ||
        username !== this.settingsService.getAll().gitBackupUsername ||
        token !== this.getToken()
      )
        throw new GitBackupError(
          'ACCOUNT_NOT_CONFIGURED',
          'GitHub 账号或 Token 已变化或不可用，请切回原账号并重新确认仓库和范围',
        )
    }
    assertCurrent()
    let accountId = expectedId
    // A binding read from disk can narrow the original snapshot, never replace it.
    const expectAccount = (account: string, id: number) => {
      assertCurrent()
      if (
        username !== account ||
        !Number.isSafeInteger(id) ||
        id < 1 ||
        (accountId !== undefined && accountId !== id)
      )
        throw new GitBackupError(
          'AUTHENTICATION_FAILED',
          'GitHub 账号身份已变化或无法核实，请切回原账号并重新确认',
        )
      accountId = id
    }
    const verify = async () => {
      assertCurrent()
      const { id = 0 } = await this.githubClientFactory(token).verifyIdentity(username)
      expectAccount(username, id)
      return id
    }
    return Object.freeze({
      username,
      token,
      generation: revision + '/' + generation,
      assertCurrent,
      expectAccount,
      verify,
    })
  }

  /** Create a private repository under the saved GitHub account. */
  async createPrivateRepository(
    name: string,
    exclusive = false,
    expectedAccount?: string,
    operation?: { authorization: GithubAuthorization; valid: () => boolean },
  ): Promise<GitBackupCreateRepositoryResult & { repositoryId?: number }> {
    try {
      const repository = await this.resolvePrivateRepository(
        name,
        exclusive,
        expectedAccount,
        operation,
      )
      return {
        success: true,
        cloneUrl: repository.cloneUrl,
        fullName: repository.fullName,
        ...(operation ? { repositoryId: repository.id } : {}),
      }
    } catch (error: unknown) {
      const failure = toGitBackupError(error)
      return { success: false, error: failure.message, errorCode: failure.code }
    }
  }

  private async resolvePrivateRepository(
    name: string,
    exclusive: boolean,
    expectedAccount?: string,
    operation?: { authorization: GithubAuthorization; valid?: () => boolean },
  ) {
    const auth = operation?.authorization ?? this.accountSnapshot(expectedAccount)
    const { username, token, assertCurrent } = auth
    const check = () => {
      assertCurrent()
      if (operation?.valid && !operation.valid())
        throw new GitBackupError('INVALID_INPUT', '记忆已变化，请重新预览')
    }
    check()
    const github = this.githubClientFactory(token)
    if (operation) await auth.verify()
    else await github.verifyAccount(username)
    check()
    const repository = await github.getOrCreatePrivateRepository(username, name, exclusive, check)
    try {
      check()
      if (
        !repository.private ||
        repository.fullName.toLowerCase() !== (username + '/' + name).toLowerCase() ||
        repository.cloneUrl.toLowerCase() !==
          ('https://github.com/' + username + '/' + name + '.git').toLowerCase()
      )
        throw new GitBackupError('INVALID_REPOSITORY', '仓库地址或私有性与预览不一致')
    } catch (error) {
      if (!repository.created) throw error
      throw new GitBackupError(
        'INVALID_REPOSITORY',
        '已新建 ' +
          username +
          '/' +
          name +
          '，尚未绑定。请重新核对账号和范围，再选择绑定已有私有仓库。',
      )
    }
    return repository
  }

  async listPrivateRepositories(): Promise<GitBackupListRepositoriesResult> {
    try {
      const auth = this.accountSnapshot()
      const accountId = await auth.verify()
      auth.assertCurrent()
      const repositories = await this.githubClientFactory(auth.token).listPrivateRepositories()
      auth.assertCurrent()
      return {
        success: true,
        username: auth.username,
        accountId,
        generation: auth.generation,
        repositories,
      }
    } catch (error: unknown) {
      const failure = toGitBackupError(error)
      return { success: false, error: failure.message, errorCode: failure.code }
    }
  }

  /**
   * Project sync admission (ADR 0026): the address must be a GitHub repository the saved account
   * sees as private. Anything else — public, missing, unreachable — is refused.
   */
  async assertPrivateRepository(
    remoteUrl: string,
    oneOffToken?: string,
    expectedAccount?: string,
    authorization?: GithubAuthorization,
    readHashAlgorithm = false,
  ): Promise<VerifiedRepository> {
    const parsed = parseGitHubHttpsRepository(remoteUrl)
    if (!parsed)
      throw new GitBackupError(
        'INVALID_REPOSITORY',
        '项目同步只支持 GitHub 私有仓库地址，例如 https://github.com/你的账号/仓库.git',
      )
    const auth =
      authorization ??
      (oneOffToken && !expectedAccount ? undefined : this.accountSnapshot(expectedAccount))
    auth?.assertCurrent()
    if (oneOffToken && auth && auth.token !== oneOffToken)
      throw new GitBackupError('ACCOUNT_NOT_CONFIGURED', 'GitHub 账号已变化，请重新核对')
    const github = this.githubClientFactory(auth?.token ?? oneOffToken!)
    const accountId = authorization ? await authorization.verify() : undefined
    if (!authorization && auth) await github.verifyAccount(auth.username)
    auth?.assertCurrent()
    const visibility = await github.getRepositoryVisibility(parsed.owner, parsed.name)
    auth?.assertCurrent()
    if (!visibility)
      throw new GitBackupError(
        'REPOSITORY_NOT_PRIVATE',
        `无法确认 ${parsed.owner}/${parsed.name} 是私有仓库：仓库不存在，或已保存的 GitHub 账号无权访问。`,
      )
    if (!visibility.private)
      throw new GitBackupError(
        'REPOSITORY_NOT_PRIVATE',
        `仓库 ${visibility.fullName} 不是私有仓库，已暂停同步。请改为私有后再继续。`,
      )
    if (!visibility.push)
      throw new GitBackupError(
        'AUTHENTICATION_FAILED',
        `已保存的 GitHub 账号对 ${visibility.fullName} 没有写入权限`,
      )
    if (!authorization) return { fullName: visibility.fullName }
    const objectFormat = readHashAlgorithm
      ? await github.getHashAlgorithm(parsed.owner, parsed.name)
      : undefined
    authorization.assertCurrent()
    return {
      fullName: visibility.fullName,
      repositoryId: visibility.id,
      accountId,
      defaultBranch: visibility.defaultBranch,
      objectFormat,
    }
  }

  async assertEmptyPrivateOrigin(remoteUrl: string): Promise<void> {
    const auth = this.accountSnapshot()
    const { fullName } = await this.assertPrivateRepository(
      remoteUrl,
      undefined,
      auth.username,
      auth,
    )
    const parsed = parseGitHubHttpsRepository(remoteUrl)!
    auth.assertCurrent()
    if (
      fullName.toLowerCase() !== (parsed.owner + '/' + parsed.name).toLowerCase() ||
      (await this.githubClientFactory(auth.token).hasBranchesOrTags(
        parsed.owner,
        parsed.name,
        auth.assertCurrent,
      ))
    )
      throw new GitBackupError('INVALID_REPOSITORY', '请使用没有分支和标签的空私有仓库')
    auth.assertCurrent()
  }

  async getProjectStatus(workspacePath: string): Promise<GitBackupProjectStatus> {
    try {
      const resolvedPath = await this.resolveWorkspace(workspacePath)
      const projectId = await this.workspaceStateService.getLocalProjectId(resolvedPath)
      const binding = projectId ? await this.projectStore.get(projectId) : null
      return {
        workspacePath: resolvedPath,
        projectId,
        bound: Boolean(binding),
        remoteUrl: binding?.remoteUrl ?? null,
        repositoryLabel: binding?.repositoryLabel ?? null,
        lastBackupAt: binding?.lastBackupAt ?? null,
        busy: this.activeBackups.has(resolvedPath),
      }
    } catch (error: unknown) {
      return {
        workspacePath,
        projectId: null,
        bound: false,
        remoteUrl: null,
        repositoryLabel: null,
        lastBackupAt: null,
        busy: false,
        error: toGitBackupError(error).message,
      }
    }
  }

  async backup(input: GitBackupRunInput): Promise<GitBackupRunResult> {
    let activePath: string | undefined
    try {
      if (
        !input ||
        typeof input.workspacePath !== 'string' ||
        (input.repositoryInput !== undefined && typeof input.repositoryInput !== 'string')
      ) {
        throw new GitBackupError('INVALID_INPUT', 'Git 备份请求无效')
      }
      const captured = captureAuthorization(
        this.settingsService.getAll().gitBackupUsername ? () => this.accountSnapshot() : undefined,
      )
      const workspacePath = await this.resolveWorkspace(input.workspacePath)
      if (this.activeBackups.has(workspacePath)) {
        throw new GitBackupError('BACKUP_IN_PROGRESS', '当前项目正在备份，请稍候')
      }
      this.activeBackups.add(workspacePath)
      activePath = workspacePath
      return await this.runBackup(workspacePath, captured, input.repositoryInput)
    } catch (error: unknown) {
      return backupFailure(error)
    } finally {
      if (activePath) this.activeBackups.delete(activePath)
    }
  }

  private async runBackup(
    workspacePath: string,
    captured: CapturedAuthorization,
    repositoryInput?: string,
  ): Promise<GitBackupRunResult> {
    const git = await this.gitClient.detect()
    if (!git.available) throw new GitBackupError('GIT_NOT_FOUND', '未检测到 Git，请先安装 Git')

    const projectId = await this.workspaceStateService.getLocalProjectId(workspacePath)
    if (!projectId) {
      throw new GitBackupError(
        'INVALID_WORKSPACE',
        '当前工作空间无法创建稳定项目标识，不能保存备份绑定',
      )
    }

    let binding = await this.projectStore.get(projectId)
    if (!binding) {
      if (!repositoryInput?.trim()) {
        throw new GitBackupError('INVALID_INPUT', '首次备份请输入远程仓库地址或项目名')
      }
      binding = await this.createBinding(projectId, repositoryInput, captured)
    }

    const authentication = await this.getAuthenticationForRemote(binding.remoteUrl, captured)
    if (!(await this.gitClient.isRepository(workspacePath))) {
      await this.gitClient.initialize(workspacePath)
    }
    const repositoryRoot = await this.gitClient.repositoryRoot(workspacePath)
    await this.gitClient.ensureLocalExcludes(workspacePath)
    const isSettingsRepo = await isSettingsFixedWorkspaceRepository(
      repositoryRoot,
      this.workspaceStateService.getFixedSpaces?.()?.settings?.workspacePath ?? null,
    )

    const sensitiveFiles = findSensitiveFiles(
      await this.gitClient.listCandidateFiles(repositoryRoot),
    )
    if (sensitiveFiles.length > 0) {
      throw new GitBackupError(
        'SENSITIVE_FILES',
        `发现敏感文件，已停止备份：${sensitiveFiles.join('、')}`,
        { sensitiveFiles },
      )
    }

    const hadChanges = await this.gitClient.hasChanges(workspacePath)
    const hadHead = await this.gitClient.hasHead(workspacePath)
    if (hadChanges) {
      await this.gitClient.stageAll(workspacePath)
      const forbiddenPaths = await this.gitClient.inspectCclinkStudioIndex(repositoryRoot)
      if (forbiddenPaths.length > 0) {
        throw new GitBackupError(
          'SENSITIVE_FILES',
          `发现禁止进入 Git 的 CCLink Studio 本机数据，已停止备份：${forbiddenPaths.join('、')}`,
          { sensitiveFiles: forbiddenPaths },
        )
      }
      const sharedTaskSecrets = await this.gitClient.inspectSharedTaskIndexSecrets(repositoryRoot)
      if (sharedTaskSecrets.length > 0) {
        throw new GitBackupError(
          'SENSITIVE_FILES',
          `共享任务定义疑似包含密码、Token 或密钥，已停止备份：${sharedTaskSecrets.join('、')}`,
          { sensitiveFiles: sharedTaskSecrets },
        )
      }
      const invalidSharedTasks =
        await this.gitClient.inspectSharedTaskIndexDefinitions(repositoryRoot)
      if (invalidSharedTasks.length > 0) {
        throw new GitBackupError(
          'SENSITIVE_FILES',
          `共享任务定义不是合法的 v2 普通 JSON 文件，已停止备份：${invalidSharedTasks.join('、')}`,
          { sensitiveFiles: invalidSharedTasks },
        )
      }
      if (isSettingsRepo) {
        const settingsSecrets =
          await this.gitClient.inspectSettingsWorkspaceIndexSecrets(repositoryRoot)
        if (settingsSecrets.length > 0) {
          throw new GitBackupError(
            'SENSITIVE_FILES',
            `设置空间文件包含疑似明文密钥、Token 或敏感凭证字段，已阻断备份：${settingsSecrets.join('、')}`,
            { sensitiveFiles: settingsSecrets },
          )
        }
      }
      await this.gitClient.commit(workspacePath, formatCommitMessage(this.now()))
    } else if (!hadHead) {
      await this.gitClient.commit(workspacePath, formatCommitMessage(this.now()), true)
    }

    await this.gitClient.setRemote(workspacePath, binding.remoteName, binding.remoteUrl)
    const branch = await this.gitClient.currentBranch(workspacePath)
    const head = await this.gitClient.branchHead(workspacePath, branch)
    authentication?.assertCurrent()
    const base = await this.gitClient.knownRemoteBase(
      repositoryRoot,
      binding.remoteName,
      branch,
      authentication ?? undefined,
    )
    const forbiddenIndexPaths = await this.gitClient.inspectCclinkStudioIndex(repositoryRoot)
    const forbiddenHistoryPaths = await this.gitClient.inspectCclinkStudioOutgoingHistory(
      repositoryRoot,
      base,
      head,
    )
    const forbiddenPaths = Array.from(new Set([...forbiddenIndexPaths, ...forbiddenHistoryPaths]))
    if (forbiddenPaths.length > 0) {
      throw new GitBackupError(
        'SENSITIVE_FILES',
        `Git 已跟踪或待推送历史包含禁止共享的 CCLink Studio 本机数据：${forbiddenPaths.join('、')}`,
        { sensitiveFiles: forbiddenPaths },
      )
    }
    const invalidSharedTasks =
      await this.gitClient.inspectSharedTaskIndexDefinitions(repositoryRoot)
    const sharedTaskSecrets = await this.gitClient.inspectSharedTaskIndexSecrets(repositoryRoot)
    const outgoingSharedTaskContent = await this.gitClient.inspectSharedTaskOutgoingContent(
      repositoryRoot,
      base,
      head,
    )
    const invalidContent = Array.from(
      new Set([...invalidSharedTasks, ...outgoingSharedTaskContent.invalid]),
    )
    const sensitiveContent = Array.from(
      new Set([...sharedTaskSecrets, ...outgoingSharedTaskContent.sensitive]),
    )
    if (invalidContent.length > 0 || sensitiveContent.length > 0) {
      const affected = [...invalidContent, ...sensitiveContent]
      throw new GitBackupError(
        'SENSITIVE_FILES',
        `当前或待推送历史包含无效或疑似含秘密的共享任务定义：${affected.join('、')}`,
        { sensitiveFiles: affected },
      )
    }
    if (isSettingsRepo) {
      const [indexSecrets, outgoingSecrets] = await Promise.all([
        this.gitClient.inspectSettingsWorkspaceIndexSecrets(repositoryRoot),
        this.gitClient.inspectSettingsWorkspaceOutgoingSecrets(repositoryRoot, base, head),
      ])
      const settingsAffected = Array.from(new Set([...indexSecrets, ...outgoingSecrets]))
      if (settingsAffected.length > 0) {
        throw new GitBackupError(
          'SENSITIVE_FILES',
          `设置空间当前或待推送历史包含疑似明文密钥、Token 或敏感凭证字段，已阻断备份：${settingsAffected.join('、')}`,
          { sensitiveFiles: settingsAffected },
        )
      }
    }
    await authentication?.verify()
    authentication?.assertCurrent()
    const pushResult = await this.gitClient.push(
      workspacePath,
      binding.remoteName,
      branch,
      head,
      authentication ?? undefined,
    )

    authentication?.assertCurrent()
    const lastBackupAt = this.now().toISOString()
    binding = { ...binding, lastBackupAt }
    await this.projectStore.set(binding)
    const pushOutput = `${pushResult.stdout}\n${pushResult.stderr}`
    const noChanges = !hadChanges && hadHead && /Everything up-to-date/i.test(pushOutput)
    return {
      success: true,
      status: noChanges ? 'no-changes' : 'backed-up',
      message: noChanges ? '没有需要备份的变更' : '备份成功',
      remoteUrl: binding.remoteUrl,
      lastBackupAt,
    }
  }

  private async createBinding(
    projectId: string,
    repositoryInput: string,
    captured: CapturedAuthorization,
  ): Promise<GitBackupProjectBinding> {
    const parsed = parseRepositoryInput(repositoryInput)
    if (parsed.kind === 'remote-url') {
      return {
        projectId,
        remoteUrl: parsed.url,
        repositoryLabel: parsed.label,
        remoteName: 'cclink-backup',
        lastBackupAt: null,
      }
    }

    const authorization = captured()
    if (!authorization)
      throw new GitBackupError('ACCOUNT_NOT_CONFIGURED', '请先在设置中保存 GitHub 账号和 Token')
    const repository = await this.resolvePrivateRepository(
      parsed.name,
      false,
      authorization.username,
      { authorization },
    )
    return {
      projectId,
      remoteUrl: repository.cloneUrl,
      repositoryLabel: repository.fullName,
      remoteName: 'cclink-backup',
      lastBackupAt: null,
    }
  }

  async getAuthenticationForRemote(remoteUrl: string, captured?: CapturedAuthorization) {
    if (!parseGitHubHttpsRepository(remoteUrl)) return null
    const auth = captured
      ? captured()
      : this.settingsService.getAll().gitBackupUsername.trim() && this.getToken()
        ? this.accountSnapshot()
        : null
    if (!auth) return null
    await auth.verify()
    auth.assertCurrent()
    return { ...auth, githubUrl: remoteUrl }
  }

  private getToken(): string | null {
    return this.credentialService.resolveCredential('git:github')?.token ?? null
  }

  private hasToken(): boolean {
    return Boolean(this.getToken())
  }

  private accountIdentity(
    username = this.settingsService.getAll().gitBackupUsername,
    token = this.getToken(),
  ): string | null {
    if (!token || this.credentialService.getStatus().status !== 'ready') return null
    // An ephemeral result fingerprint, never persisted or sent to the renderer.
    const generation = this.credentialService.getMutationState('git:github').revision
    return createHash('sha256').update(`${generation}\0${username}\0${token}`).digest('hex')
  }

  private async resolveWorkspace(workspacePath: string): Promise<string> {
    if (typeof workspacePath !== 'string' || !workspacePath.trim()) {
      throw new GitBackupError('INVALID_WORKSPACE', '请先打开本地工作空间')
    }
    const resolved = await this.workspaceStateService.resolveLocalWorkspace(workspacePath)
    if (!resolved.valid || !resolved.workspacePath) {
      throw new GitBackupError('INVALID_WORKSPACE', resolved.error ?? '当前工作空间不可用')
    }
    return resolved.workspacePath
  }
}

function operationFailure(error: unknown): GitBackupOperationResult {
  const failure = toGitBackupError(error)
  return { success: false, error: failure.message, errorCode: failure.code }
}

function backupFailure(error: unknown): GitBackupRunResult {
  const failure = toGitBackupError(error)
  const sensitiveFiles = Array.isArray(failure.details?.sensitiveFiles)
    ? failure.details.sensitiveFiles.filter((value): value is string => typeof value === 'string')
    : undefined
  return {
    success: false,
    status: 'failed',
    message: failure.message,
    errorCode: failure.code,
    sensitiveFiles,
  }
}

function formatCommitMessage(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `CCLink backup ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
