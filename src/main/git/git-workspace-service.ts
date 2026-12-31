import {
  deleteMemoryBranch,
  verifyMemoryBranch,
  MemoryBranchError,
  syncMemoryBranch,
  type MemoryExport,
  type MemoryCleanup,
} from './memory-branch'
import { readSyncOrigin, displayRepository, prepareSyncOrigin, sameRepository } from './sync-origin'
import { previewDiaryTree } from './diary-repository-preview'
import type { DiaryPreviewInput, DiaryRepositoryPreview } from '../../shared/git'
import { downloadReleaseAsset, type ReleaseAsset } from './github-release-asset'
import type { WorkTaskGitResult } from '../../shared/ipc/work-task'
import { readWorkspaceSettings } from '../workspace/workspace-settings-files'
import { workspaceSettingsPath } from '../../shared/workspace-settings'
import {
  gitTransferInputSchema,
  type GitTransferInput,
  type GitTransferSnapshot,
} from '../../shared/git'
import { fastForwardArgs } from './git-fast-forward'
import { fetchUpstream, transferRepository, upstreamProtocol } from './git-transfer'
import { GitSyncEventLog, type GitSyncEventDraft } from './git-sync-event-log'
import type { GitSyncEvent, GitSyncMode, GitSyncSkipInput } from '../../shared/git/git-sync-events'
import {
  PERSONAL_SYNC_ROUND_SECTION,
  countPersonalSpacePending,
  readRoundState,
  recoverInterruptedRound,
  type PersonalSyncRoundState,
} from './personal-space-sync'
import type { TransferContext } from './git-transfer'
import {
  GIT_SYNC_PREFS_SECTION,
  gitSyncPrefsSchema,
  parseGitSyncPrefs,
  type GitSyncPrefs,
} from '../../shared/git/git-sync-prefs'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { PROJECT_JOURNAL_DIR } from '../../shared/project-journal'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  PROJECT_SYNC_SECTION,
  githubRemoteRepository,
  githubRepositoryName,
  parseGitHubHttpsRepository,
} from '../../shared/git/project-sync'
import type { SyncScope } from './sync-diary'
import {
  isProjectSyncRepository,
  markProjectSyncRepository,
  previewProjectFiles,
} from './project-sync-scope'
import type { ProjectSyncOptions, ProjectSyncPreview } from '../../shared/git/project-sync'
import { createHash, randomUUID } from 'node:crypto'
import type {
  GitChangeEntry,
  GitCommitInput,
  GitDiffRequest,
  GitDiffResult,
  GitOperationResult,
  GitPushInput,
  GitRepositorySnapshot,
  GitSnapshotErrorCode,
  GitSyncInput,
  GitSyncPhase,
  PersonalSpaceSyncStatus,
} from '../../shared/git'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { GitBackupError } from '../git-backup/git-backup-error'
import {
  isPersonalRepository,
  diaryRepositories,
  type GithubIdentity,
} from '../../shared/personal-memory'
import type { GithubAuthorization, GitBackupService } from '../git-backup/git-backup-service'
import { GitExecutor, type GitAuthentication } from '../git-backup/git-executor'
import { findSensitiveFiles } from '../git-backup/git-backup-validation'
import { parseGitNumstat, parseGitStatusPorcelainV2 } from './git-status-parser'
import {
  inspectIncomingStudioPaths,
  assertGithubPushUrl,
  inspectCclinkStudioIndex,
  inspectCclinkStudioOutgoingHistory,
  inspectSharedTaskIndexDefinitions,
  inspectSharedTaskIndexSecrets,
  inspectSharedTaskOutgoingContent,
  resolveKnownRemoteBaseRef,
  updateCclinkStudioExcludeBlock,
} from './cclink-studio-path-policy'
import {
  inspectSettingsWorkspaceIndexSecrets,
  inspectSettingsWorkspaceOutgoingSecrets,
  isSettingsFixedWorkspaceRepository,
} from './settings-workspace-git-policy'

const httpsFlags = [
  '-c',
  'protocol.allow=never',
  '-c',
  'protocol.https.allow=always',
  '-c',
  'submodule.recurse=false',
  '-c',
  'push.recurseSubmodules=no',
  '-c',
  `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
]

interface GitCommandRunner {
  detect(): Promise<{ available: boolean; version: string | null }>
  run(
    cwd: string,
    args: string[],
    authentication?: { username: string; token: string },
  ): Promise<{ stdout: string; stderr: string }>
}

type MemoryAccess = { identity: GithubIdentity; authorization: GithubAuthorization }
interface GitWorkspaceServiceOptions {
  assertDiaryDestination?: (names: string[]) => Promise<void>
  decide?: (prompt: string) => Promise<string>
  runner?: GitCommandRunner
  now?: () => Date
  resolveAuthentication?: (remoteUrl: string) => Promise<GitAuthentication | null>
  /** Company projects: row counts shown in 第一次会上传什么. */
  companyPreview?: (root: string) => Promise<Array<{ label: string; count: number }> | undefined>
  /** The GitHub HTTPS address Studio's manual Git backup is bound to for this project, if any. */
  backupRemote?: (root: string) => Promise<string | null>
  /** ADR 0026: throws unless the saved GitHub account sees this repository as private. */
  assertPrivateRepository?: GitBackupService['assertPrivateRepository']
  /** Company export/import around a project sync round; undefined for other projects. */
  projectHooks?: (
    root: string,
  ) => Promise<
    Pick<SyncScope, 'beforeCommit' | 'afterUpdate' | 'describeRecordConflict'> | undefined
  >
}

export class GitWorkspaceService {
  private readonly runner: GitCommandRunner
  private readonly now: () => Date
  private readonly resolveAuthentication: NonNullable<
    GitWorkspaceServiceOptions['resolveAuthentication']
  >
  private readonly transferRunner = new GitExecutor({ isolatedConfig: true })
  private readonly activeOperations = new Set<string>()
  private readonly operationVersions = new Map<string, number>()

  /** A background status read does not take the mutation lock. */
  operationVersion(root: string): number | null {
    return this.activeOperations.has(root) ? null : (this.operationVersions.get(root) ?? 0)
  }

  private startOperation(key: string) {
    this.activeOperations.add(key)
    this.operationVersions.set(key, (this.operationVersions.get(key) ?? 0) + 1)
  }

  private readonly syncPhases = new Map<string, GitSyncPhase>()
  private readonly remoteChecks = new Map<string, { upstream: string; url: string; at: string }>()
  private readonly journalExcludesChecked = new Set<string>()
  /** My Space: the round under way, so enter / foreground / hourly / quit never push twice. */
  private readonly personalRounds = new Map<string, Promise<GitTransferSnapshot>>()
  private readonly diaryTargets = new Map<string, string>()
  private readonly processStartedAt = Date.now() - process.uptime() * 1000
  readonly syncEvents: GitSyncEventLog

  constructor(
    private readonly workspaceStateService: WorkspaceStateService,
    private readonly options: GitWorkspaceServiceOptions = {},
  ) {
    this.runner = options.runner ?? new GitExecutor()
    this.now = options.now ?? (() => new Date())
    this.resolveAuthentication = options.resolveAuthentication ?? (async () => null)
    this.syncEvents = new GitSyncEventLog(workspaceStateService, this.now)
  }

  /** Recent sync records: one project's last 10 on this computer, or the process-wide ring. */
  listSyncEvents(workspacePath: string | null): Promise<GitSyncEvent[]> {
    return this.syncEvents.list(workspacePath)
  }

  async getSyncPrefs(workspacePath: string): Promise<GitSyncPrefs> {
    const saved = (await this.workspaceStateService.getWorkbenchSnapshot(workspacePath)).sections[
      GIT_SYNC_PREFS_SECTION
    ]
    return parseGitSyncPrefs(saved)
  }

  async setSyncPrefs(workspacePath: string, prefs: GitSyncPrefs): Promise<GitSyncPrefs> {
    const value = gitSyncPrefsSchema.parse(prefs)
    await this.workspaceStateService.setSection(workspacePath, GIT_SYNC_PREFS_SECTION, value)
    return value
  }

  /** 项目设置 › Git 同步 choices for project sync; clamped again by the scope. */
  private async projectOptions(root: string): Promise<ProjectSyncOptions> {
    const prefs = await this.getSyncPrefs(root).catch(() => parseGitSyncPrefs(undefined))
    return {
      maxFileBytes: prefs.maxFileMB * 1024 * 1024,
      deletionLimit: prefs.deletionLimit,
      extraExcludes: prefs.extraExcludes,
      textConflict: prefs.textConflict,
    }
  }

  /** The upstream's address of the current branch, for saved GitHub HTTPS credentials. */
  private async upstreamUrl(root: string, knownBranch?: string | null): Promise<string | null> {
    try {
      const branch =
        knownBranch ??
        (await this.transferRunner.run(root, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim()
      const remote = (
        await this.transferRunner.run(root, ['config', '--get', `branch.${branch}.remote`])
      ).stdout.trim()
      if (!remote || remote.startsWith('-') || remote === '.') return null
      return (
        await this.transferRunner.run(root, ['remote', 'get-url', '--', remote])
      ).stdout.trim()
    } catch {
      return null
    }
  }

  private async githubRepository(root: string): Promise<string | null | undefined> {
    try {
      // One process also tells "no origin" apart from a failed read.
      const { stdout } = await this.transferRunner.run(root, ['remote', '-v'])
      return githubRemoteRepository(/^origin\t(\S+) \(fetch\)/m.exec(stdout)?.[1] ?? '')
    } catch {
      return undefined
    }
  }

  /** A round the renderer skipped before reaching Git (unsaved tabs, waiting for a decision). */
  async recordSyncSkip(input: GitSyncSkipInput): Promise<void> {
    await this.syncEvents.record(input.workspacePath, {
      mode: input.action,
      action: input.action,
      trigger: input.trigger,
      outcome: 'skipped',
      reasonCode: input.reasonCode,
      durationMs: 0,
    })
  }

  async shareWorkspaceSettings(path: string): Promise<GitOperationResult> {
    return this.logOperation(path, 'share-settings', () =>
      this.shareWorkspaceSettingsUnlogged(path),
    )
  }

  async commit(input: GitCommitInput): Promise<GitOperationResult> {
    return this.logOperation(input.workspacePath, 'commit', () =>
      this.withRepositoryLock(input.workspacePath, (_, snapshot) =>
        this.commitLocked(input, snapshot),
      ),
    )
  }

  async push(input: GitPushInput): Promise<GitOperationResult> {
    return this.logOperation(input.workspacePath, 'push', () =>
      this.withRepositoryLock(input.workspacePath, (_, snapshot) =>
        this.pushLocked(input, snapshot),
      ),
    )
  }

  private async withRepositoryLock(
    workspacePath: string,
    run: (root: string, snapshot: GitRepositorySnapshot) => Promise<GitOperationResult>,
  ): Promise<GitOperationResult> {
    const snapshot = await this.getSnapshot(workspacePath)
    const root = snapshot.repositoryRoot
    if (snapshot.availability !== 'available' || !root)
      return operationFailure(snapshot, snapshot.error ?? '仓库不可用')
    if (this.activeOperations.has(root))
      return operationFailure(snapshot, '当前仓库正在执行 Git 操作，请稍候')
    this.startOperation(root)
    try {
      return await run(root, snapshot)
    } finally {
      this.activeOperations.delete(root)
    }
  }

  async sync(input: GitSyncInput): Promise<GitOperationResult> {
    return this.logOperation(input.workspacePath, 'sync', () =>
      this.withRepositoryLock(input.workspacePath, async (root, snapshot) => {
        try {
          const result = await this.syncLocked(root, input, snapshot)
          this.syncPhases.delete(root)
          return { ...result, snapshot: await this.getSnapshot(root) }
        } catch (error) {
          this.syncPhases.delete(root)
          return operationFailure(await this.getSnapshot(root), normalizeGitFailure(error).message)
        }
      }),
    )
  }

  private async syncLocked(
    root: string,
    input: GitSyncInput,
    snapshot: GitRepositorySnapshot,
  ): Promise<GitOperationResult> {
    const { branch, upstream } = snapshot
    if (
      snapshot.availability !== 'available' ||
      !branch ||
      snapshot.detached ||
      !upstream ||
      snapshot.conflictedCount
    )
      throw Error('请先在 Terminal 确认当前分支、上游并处理已有冲突')
    if (await this.getProjectSyncState(root)) throw Error('请使用本项目已开启的项目同步')
    if (snapshot.revision !== input.expectedRevision) throw Error('Git 状态已变化，请重新核对')
    const run = async (args: string[]) => (await this.runner.run(root, args)).stdout.trim()
    const gitDir = await run(['rev-parse', '--absolute-git-dir'])
    for (const marker of [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
    ]) {
      if (
        await lstat(join(gitDir, marker)).catch((e) => {
          if (e.code !== 'ENOENT') throw e
          return null
        })
      )
        throw Error('仓库有未结束的 Git 操作，请先在 Terminal 处理')
    }
    const remote = await run(['config', '--get', `branch.${branch}.remote`])
    const mergeRef = await run(['config', '--get', `branch.${branch}.merge`])
    const tracking = await run(['rev-parse', '--symbolic-full-name', '@{u}'])
    if (
      !/^[\w./]+[\w./-]*$/.test(remote) ||
      !mergeRef.startsWith('refs/heads/') ||
      !tracking.startsWith('refs/remotes/')
    )
      throw Error('此上游配置请在 Terminal 同步')
    const url = await this.upstreamUrl(root, branch)
    if (!url || upstreamProtocol(url) !== 'https')
      throw Error('一键同步需要 HTTPS 上游；SSH 上游请在 Terminal 同步')
    const pushUrl = await this.pushUrl(root, remote)
    if (pushUrl !== url) throw Error('拉取与推送地址不同，请在 Terminal 核对上游')
    if (input.commit) {
      this.syncPhases.set(root, 'commit')
      const committed = await this.commitLocked(
        {
          workspacePath: root,
          expectedRevision: input.expectedRevision,
          ...input.commit,
        },
        await this.getSnapshot(root),
      )
      if (!committed.success) return committed
      snapshot = committed.snapshot
    }
    if (snapshot.changeCount) throw Error('工作区仍有未提交改动，请核对并提交后同步')
    this.syncPhases.set(root, 'fetch')
    const authentication = await this.resolveAuthentication(url)
    await fetchUpstream(
      (args) =>
        this.transferRunner.run(root, [...httpsFlags, ...args], authentication ?? undefined),
      url,
      mergeRef.slice('refs/heads/'.length),
      tracking,
    )
    this.remoteChecks.set(root, { upstream, url, at: this.now().toISOString() })
    const fetched = await this.getSnapshot(root)
    if (
      fetched.headOid !== snapshot.headOid ||
      fetched.branch !== branch ||
      fetched.upstream !== upstream ||
      fetched.changeCount ||
      fetched.behind === null ||
      fetched.ahead === null
    )
      throw Error('检查期间仓库已变化，请重新核对')
    this.syncPhases.set(root, 'pull')
    if (fetched.behind > 0) {
      const target = await run(['rev-parse', '--verify', tracking])
      const incoming = await this.runner.run(root, [
        'ls-tree',
        '-r',
        '--name-only',
        '-z',
        target,
        '--',
        '.cclink-studio',
      ])
      if (
        (await inspectIncomingStudioPaths(this.runner, root, target, incoming.stdout.split('\0')))
          .length
      )
        throw Error('上游跟踪了禁止共享的 Studio 本机数据，已停止拉取')
      try {
        const args =
          fetched.ahead > 0
            ? [
                'merge',
                '--no-edit',
                '--no-autostash',
                '--no-overwrite-ignore',
                '--no-squash',
                '--commit',
                '--ff',
                target,
              ]
            : fastForwardArgs(target)
        await this.runner.run(root, [...httpsFlags, '-c', 'rerere.enabled=false', ...args])
      } catch (error) {
        if (await lstat(join(gitDir, 'MERGE_HEAD')).catch(() => null)) {
          let conflicts: string[] = []
          try {
            conflicts = (
              await this.runner.run(root, ['diff', '--name-only', '--diff-filter=U', '-z'])
            ).stdout
              .split('\0')
              .filter(Boolean)
          } finally {
            await this.runner.run(root, ['merge', '--abort'])
          }
          const restored = await this.getSnapshot(root)
          if (restored.headOid !== fetched.headOid || restored.changeCount !== 0)
            throw Error('合并已中止，但工作区发生了其他变化，请检查 Git 状态')
          if (conflicts.length)
            return {
              ...operationFailure(restored, '合并冲突，已自动中止并保留本地提交', 'MERGE_CONFLICT'),
              conflictPaths: conflicts,
            }
        }
        throw error
      }
    }
    const merged = await this.getSnapshot(root)
    if (
      !merged.headOid ||
      merged.branch !== branch ||
      merged.upstream !== upstream ||
      merged.changeCount
    )
      throw Error('推送前仓库已变化，请重新核对')
    this.syncPhases.set(root, 'push')
    const pushed = await this.pushLocked(
      { workspacePath: root, expectedHeadOid: merged.headOid },
      merged,
      { url, branch, remote, mergeRef },
    )
    if (!pushed.success)
      return {
        ...pushed,
        errorCode: 'PUSH_FAILED',
        message: `本地提交与拉取已保留、推送失败：${pushed.message}`,
      }
    if (pushed.snapshot.ahead !== 0 || pushed.snapshot.behind !== 0)
      throw Error('推送后上游状态已变化，请重新检查远端')
    return { ...pushed, message: '同步完成' }
  }

  async transfer(
    raw: GitTransferInput,
    options: { deadline?: number } = {},
  ): Promise<GitTransferSnapshot> {
    if (raw.action !== 'diary-sync' || !raw.workspacePath) return this.transferLogged(raw, options)
    const key = raw.workspacePath
    const running = this.personalRounds.get(key)
    if (running) {
      // A plain automatic round joins the one under way; anything carrying the user's input
      // (address, decision, credential) or a manual request waits and then runs on its own.
      const plain =
        !raw.url && !raw.feedback && !raw.token && !raw.sshKeyPath && raw.trigger !== 'manual'
      if (plain) return running
      await running.catch(() => {})
    }
    const round = this.transferLogged(raw, options)
    this.personalRounds.set(key, round)
    try {
      return await round
    } finally {
      if (this.personalRounds.get(key) === round) this.personalRounds.delete(key)
    }
  }

  private async transferLogged(
    raw: GitTransferInput,
    options: { deadline?: number },
  ): Promise<GitTransferSnapshot> {
    const started = Date.now()
    const mode: GitSyncMode =
      raw.action === 'project-sync' || (raw.action === 'clone' && raw.projectSync)
        ? 'project-sync'
        : raw.action === 'diary-sync'
          ? 'diary-sync'
          : raw.action === 'clone'
            ? 'clone'
            : 'git-managed'
    const base = { mode, action: raw.stop ? 'stop' : raw.action, trigger: raw.trigger }
    try {
      const result = await this.transferUnlogged(raw, options)
      const draft: GitSyncEventDraft = {
        ...base,
        outcome: 'succeeded',
        durationMs: Date.now() - started,
        branch: result.branch || undefined,
        repository: result.repository,
        received: result.received,
        sent: result.sent,
        skipped: result.skipped?.length || undefined,
        conflicts: result.conflictFiles?.length || (result.conflict ? 1 : undefined),
        pendingDeletions: result.pendingDeletions?.length || undefined,
      }
      if (raw.stop) draft.outcome = 'stopped'
      else if (result.pendingDeletions?.length)
        Object.assign(draft, { outcome: 'paused', reasonCode: 'DELETION_LIMIT' })
      else if (result.conflict || result.conflictFiles?.length)
        Object.assign(draft, { outcome: 'paused', reasonCode: 'CONFLICT' })
      else if (!result.remoteUrl && (mode === 'diary-sync' || mode === 'project-sync'))
        Object.assign(draft, { outcome: 'skipped', reasonCode: 'NOT_CONFIGURED' })
      await this.syncEvents.record(raw.workspacePath ?? result.workspacePath, draft)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.syncEvents.record(raw.workspacePath, {
        ...base,
        outcome: 'failed',
        durationMs: Date.now() - started,
        reasonCode:
          error instanceof GitBackupError
            ? error.code
            : /本身是 Git 仓库/.test(message)
              ? 'GIT_MANAGED'
              : /正在同步|已有 Git 操作/.test(message)
                ? 'ALREADY_RUNNING'
                : options.deadline && Date.now() >= options.deadline - 100
                  ? 'EXIT_TIMEOUT'
                  : 'GIT_TRANSFER_FAILED',
        message,
      })
      throw error
    }
  }

  private async logOperation(
    workspacePath: string,
    action: string,
    run: () => Promise<GitOperationResult>,
  ): Promise<GitOperationResult> {
    const started = Date.now()
    let result: GitOperationResult
    try {
      result = await run()
    } catch (error) {
      await this.syncEvents.record(workspacePath, {
        mode: 'git-managed',
        action,
        outcome: 'failed',
        reasonCode: error instanceof GitBackupError ? error.code : 'GIT_COMMAND_FAILED',
        message: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - started,
      })
      throw error
    }
    await this.syncEvents.record(workspacePath, {
      mode: 'git-managed',
      action,
      ...(action === 'sync'
        ? { trigger: 'manual' as const, conflicts: result.conflictPaths?.length }
        : {}),
      outcome: result.success ? 'succeeded' : 'failed',
      reasonCode: result.success ? undefined : (result.errorCode ?? 'GIT_OPERATION_REJECTED'),
      message: result.success ? undefined : result.message,
      durationMs: Date.now() - started,
      branch: result.snapshot.branch ?? undefined,
    })
    return result
  }

  private async shareWorkspaceSettingsUnlogged(path: string): Promise<GitOperationResult> {
    const snapshot = await this.getSnapshot(path)
    if (snapshot.availability !== 'available' || !snapshot.repositoryRoot)
      return operationFailure(snapshot, snapshot.error || '请先建立 Git 仓库')
    const root = snapshot.repositoryRoot
    if (this.activeOperations.has(root))
      return operationFailure(snapshot, '仓库已有操作，请稍后重试')
    this.startOperation(root)
    try {
      const config = await readWorkspaceSettings(root)
      if (config.status !== 'saved') throw Error(config.error || '项目配置尚未保存')
      await this.runner.run(root, ['add', '-f', '--', workspaceSettingsPath])
      return {
        success: true,
        message: '项目配置已纳入 Git 暂存；请核对变更后提交、推送。',
        snapshot: await this.getSnapshot(root),
      }
    } catch (error) {
      return operationFailure(snapshot, String(error))
    } finally {
      this.activeOperations.delete(root)
    }
  }

  private packageAuth?: { root: string; publisher: string; token: string; timer: NodeJS.Timeout }
  private packageAuthGeneration = 0
  clearPackageAuth() {
    this.packageAuthGeneration++
    clearTimeout(this.packageAuth?.timer)
    this.packageAuth = undefined
  }
  async downloadProjectAsset(root: string, asset: ReleaseAsset, signal: AbortSignal) {
    const auth = this.packageAuth
    const match = auth && auth.root === root && auth.publisher === asset.publisher.toLowerCase()
    const result = await this.downloadSpaceAsset(asset, signal, match ? auth.token : undefined)
    if (match && this.packageAuth === auth) this.clearPackageAuth()
    return result
  }

  async downloadSpaceAsset(asset: ReleaseAsset, signal: AbortSignal, once?: string) {
    const token =
      once ??
      (await this.resolveAuthentication('https://github.com/' + asset.publisher + '.git'))?.token
    return downloadReleaseAsset(asset, token, signal)
  }

  async cloneCustomSpace(
    destination: string,
    input: { url: string; username?: string; token?: string; sshKeyPath?: string },
  ) {
    this.clearPackageAuth()
    const key = 'custom:' + destination
    if (this.activeOperations.has(key)) throw Error('仓库下载中')
    this.activeOperations.add(key)
    try {
      const { url, sshKeyPath, username, token } = input
      const https = url.startsWith('https://')
      if ((https && sshKeyPath) || (!https && (username || token))) throw Error('请核对认证方式')
      const authentication = https
        ? token
          ? { username: username || 'git', token }
          : ((new URL(url).origin === 'https://github.com'
              ? await this.resolveAuthentication(url)
              : null) ?? undefined)
        : undefined
      return await transferRepository(
        { action: 'clone', destination, url, sshKeyPath },
        { runner: this.transferRunner, authentication, allowEmpty: true },
      )
    } finally {
      this.activeOperations.delete(key)
    }
  }

  private requirePendingDestination(input: GitTransferInput, saved?: GitTransferSnapshot | null) {
    if (
      saved?.pendingRemoteUrl &&
      (input.stop || input.trigger !== 'manual' || input.url !== saved.pendingRemoteUrl)
    )
      throw Error('同步位置变更待核对，请在同步页核对新仓库后继续。')
  }

  /** Durably pause both targets before applying a new repository's content or uploading. */
  private pendingDestination(key: string, section: string, saved?: GitTransferSnapshot | null) {
    if (saved?.pendingRemoteUrl) return undefined
    return async (url: string) => {
      await this.workspaceStateService.setSection(key, section, {
        ...(saved ?? {
          workspacePath: key,
          remoteUrl: '',
          branch: '',
          head: '',
          target: '',
          checkedAt: '',
          changes: '',
          localChanges: '',
          diverged: false,
        }),
        pendingRemoteUrl: url,
      })
    }
  }

  private async transferUnlogged(
    raw: GitTransferInput,
    options: { deadline?: number } = {},
  ): Promise<GitTransferSnapshot> {
    const input = gitTransferInputSchema.parse(raw)
    if (input.action === 'clone') this.clearPackageAuth()
    const generation = this.packageAuthGeneration
    let key = 'clone'
    if (input.action !== 'clone') {
      if (!input.workspacePath) throw Error('请先连接原资料')
      const known = this.workspaceStateService
        .listLocalWorkspaces()
        .find((item) => item.workspacePath === input.workspacePath)
      if (!known?.projectId) throw Error('请先打开并登记来源工作空间')
      await this.workspaceStateService.verifyLocalIdentity(input.workspacePath, known.projectId)
      key = await realpath(input.workspacePath)
    }
    if (
      input.confirmOrigin &&
      (!input.url ||
        input.trigger !== 'manual' ||
        input.stop ||
        !['diary-sync', 'project-sync'].includes(input.action))
    )
      throw Error('请手动核对同步地址。')
    if (input.action === 'project-sync') return this.syncProject(input, raw.url, key)
    if (input.action === 'clone' && input.projectSync) return this.downloadProject(input)
    if (this.activeOperations.has(key)) throw Error('此仓库已有 Git 操作正在执行')
    this.startOperation(key)
    try {
      const diarySection = 'personal-diary-sync'
      let diary
      let savedDiary: GitTransferSnapshot | undefined
      let repository: string | undefined
      if (input.action === 'diary-sync') {
        const space = this.workspaceStateService.getFixedSpaces().personal
        if (space?.workspacePath !== key || !space.diaryRootConfirmed)
          throw Error('请先确认我的空间目录')
        const { settings } = await readWorkspaceSettings(key)
        if (settings.type !== 'diary' || !settings.diary) throw Error('我的空间日记目录未配置')
        const saved = (await this.workspaceStateService.getWorkbenchSnapshot(key)).sections[
          diarySection
        ] as GitTransferSnapshot | undefined
        savedDiary = saved
        const pending = saved?.pendingRemoteUrl
        this.requirePendingDestination(input, saved)
        if (input.stop) {
          if (
            input.trigger !== 'manual' ||
            !saved?.remoteUrl ||
            input.url !== saved.remoteUrl ||
            saved.conflict ||
            pending
          )
            throw Error('同步位置或状态已变化，请重新检查。')
          await this.workspaceStateService.setSection(key, diarySection, null)
          input.url = undefined
        } else input.url ??= saved?.remoteUrl
        // The main process decides whether this is a switch, never the caller.
        input.changeRepository =
          !input.stop &&
          !!saved?.remoteUrl &&
          !!input.url &&
          !sameRepository(input.url, saved.remoteUrl)
        if (input.changeRepository && !pending) {
          const status = await this.getPersonalSpaceSyncStatus(key)
          if (
            saved?.conflict ||
            (status.paused && !input.confirmOrigin) ||
            status.pendingFiles ||
            status.unavailable
          )
            throw Error('请先处理原仓库的冲突或待上传内容。')
        }
        if (saved?.conflict && !input.feedback && input.trigger !== 'manual') return saved
        await this.checkSyncDestination(key, input, saved, options.deadline)
        repository = await this.verifyDiaryRepository(input, options)
        if (input.url) {
          const target = githubRepositoryName(repository ?? input.url)
          if (target) this.diaryTargets.set(key, target)
          await this.assertDiaryDestination(
            input.url,
            repository,
            input.changeRepository ? undefined : saved?.repository,
          )
        }
        if (!input.url)
          return {
            workspacePath: key,
            remoteUrl: '',
            branch: '',
            head: '',
            target: '',
            checkedAt: '',
            changes: '',
            localChanges: '',
            diverged: false,
          }
        diary = settings.diary
      }
      // Checking a Git repository's remote uses the saved GitHub account for github.com HTTPS.
      const upstream =
        !diary && (input.action === 'fetch' || input.action === 'pull')
          ? await this.upstreamUrl(key)
          : null
      if (input.httpsUpstreamOnly) {
        const snapshot = await this.getSnapshot(key)
        if (
          input.action !== 'fetch' ||
          !snapshot.upstream ||
          snapshot.detached ||
          snapshot.conflictedCount ||
          (await this.getProjectSyncState(key))
        )
          throw Error('当前分支不支持手动检查上游')
        if (upstreamProtocol(upstream) !== 'https')
          throw Error('检查远端需要 HTTPS 上游；SSH 上游请在 Terminal 同步')
      }
      const authentication = input.token
        ? { username: input.username || 'git', token: input.token }
        : // A named project clone may use the saved account only on an exact GitHub HTTPS URL.
          (input.url &&
            (diary ||
              (input.action === 'clone' &&
                input.destinationName &&
                /^https:\/\/github\.com\/[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(input.url))) &&
            (await this.resolveAuthentication(input.url))) ||
          (upstream && (await this.resolveAuthentication(upstream))) ||
          undefined
      const authSource: TransferAuthSource = input.token
        ? 'one-off'
        : authentication
          ? 'saved-github'
          : input.sshKeyPath
            ? 'ssh-key'
            : 'none'
      let result: GitTransferSnapshot
      const round = diary
        ? await this.beginPersonalRound(key, input.trigger, options.deadline)
        : null
      try {
        result = await transferRepository(input, {
          diary,
          savedSync: savedDiary,
          expectedUpstreamUrl:
            authentication || input.httpsUpstreamOnly ? (upstream ?? undefined) : undefined,
          decide: this.options.decide,
          firstDiaryConnection: !!diary && !savedDiary?.remoteUrl && !savedDiary?.pendingRemoteUrl,
          beforeSyncWrite:
            diary && (input.changeRepository || !savedDiary?.remoteUrl)
              ? this.pendingDestination(key, diarySection, savedDiary)
              : undefined,
          runner: this.deadlineRunner(options.deadline),
          copyRoot: input.destinationParent,
          allowEmpty: input.action === 'clone' && !!input.destinationName && !input.destination,
          authentication,
        })
      } catch (error) {
        throw reportTransferFailure(error, input.action, input.url, authSource)
      } finally {
        if (round) await this.endPersonalRound(key, round)
      }
      if (input.action === 'fetch' && upstream) {
        const snapshot = await this.getSnapshot(key)
        if (snapshot.upstream && snapshot.branch === result.branch)
          this.remoteChecks.set(key, {
            upstream: snapshot.upstream,
            url: upstream,
            at: result.checkedAt,
          })
      }
      if (diary) {
        if (repository) result.repository = repository
        if (result.conflict)
          result.previousSuccessAt = savedDiary?.conflict
            ? savedDiary.previousSuccessAt
            : savedDiary?.checkedAt
        await this.workspaceStateService.setSection(key, diarySection, result)
      }
      // Register only a newly-created copy. Never initialize or migrate the connected old root.
      if (result.newCopy) {
        await this.workspaceStateService.getSnapshot(result.workspacePath)
        const { settings } = await readWorkspaceSettings(result.workspacePath)
        if (settings.type === 'diary' && settings.diary) {
          const { directory, timezone } = settings.diary
          result.diaryMapping = { directory, timezone }
        }
      }
      if (
        input.action === 'clone' &&
        generation === this.packageAuthGeneration &&
        input.destinationName &&
        input.token &&
        input.url &&
        result.newCopy
      ) {
        const match = /^https:\/\/github\.com\/([a-z0-9_-]+\/[a-z0-9_.-]+?)(?:\.git)?$/i.exec(
          input.url,
        )
        if (match) {
          this.packageAuth = {
            root: result.workspacePath,
            publisher: match[1].toLowerCase(),
            token: input.token,
            timer: setTimeout(() => this.clearPackageAuth(), 600000).unref(),
          }
        }
      }
      return result
    } finally {
      this.diaryTargets.delete(key)
      this.activeOperations.delete(key)
    }
  }

  /** A runner whose every command ends by `deadline`; used only for the attempt while quitting. */
  private deadlineRunner(deadline: number | undefined): TransferContext['runner'] {
    if (!deadline) return this.transferRunner
    const executor = this.transferRunner
    const remaining = (timeoutMs = 120_000) => {
      const left = deadline - Date.now()
      if (left <= 0) throw Error('退出前同步超时，内容留在本机，下次再上传')
      return Math.min(timeoutMs, left)
    }
    return {
      run: async (cwd, args, authentication, timeoutMs) =>
        executor.run(cwd, args, authentication, remaining(timeoutMs)),
      readPolicyBytes: async (cwd: string, spec: string) =>
        executor.readPolicyBytes(cwd, spec, remaining()),
      readPolicyBlob: async (cwd: string, spec: string) =>
        executor.readPolicyBlob(cwd, spec, remaining()),
    } as TransferContext['runner']
  }

  private async readPersonalRound(key: string): Promise<PersonalSyncRoundState> {
    const sections = (await this.workspaceStateService.getWorkbenchSnapshot(key)).sections
    return readRoundState(sections[PERSONAL_SYNC_ROUND_SECTION])
  }

  private async writePersonalRound(key: string, state: PersonalSyncRoundState): Promise<void> {
    await this.workspaceStateService.setSection(key, PERSONAL_SYNC_ROUND_SECTION, state)
  }

  /**
   * Marks a My Space round as under way. A marker left by an earlier process means Studio was
   * stopped mid-round: clean up what only a round creates, then let this round check the remote.
   */
  private async beginPersonalRound(
    key: string,
    trigger: GitTransferInput['trigger'],
    deadline?: number,
  ): Promise<{ id: string }> {
    const state = await this.readPersonalRound(key)
    if (state.round) {
      const started = Date.now()
      const runner = this.deadlineRunner(deadline)
      const run = async (args: string[]) => (await runner.run(key, args)).stdout
      const cleaned = await recoverInterruptedRound(run, key, this.processStartedAt)
      state.recoveredAt = this.now().toISOString()
      await this.syncEvents.record(key, {
        mode: 'diary-sync',
        action: 'recover',
        trigger: state.round.trigger,
        outcome: 'succeeded',
        reasonCode: 'INTERRUPTED_RECOVERED',
        message: cleaned.length ? '已清理：' + [...new Set(cleaned)].join('、') : undefined,
        durationMs: Date.now() - started,
      })
    }
    const id = randomUUID()
    await this.writePersonalRound(key, {
      ...state,
      round: { id, trigger, startedAt: this.now().toISOString() },
    })
    return { id }
  }

  private async endPersonalRound(key: string, round: { id: string }): Promise<void> {
    const state = await this.readPersonalRound(key).catch(() => null)
    if (!state || state.round?.id !== round.id) return
    delete state.round
    await this.writePersonalRound(key, state).catch(() => {})
  }

  /** Check the local binding before using the provider account. The transfer repeats the
   * same check after authentication so a concurrent set-url cannot redirect the round. */
  private async checkSyncDestination(
    root: string,
    input: GitTransferInput,
    saved?: GitTransferSnapshot | null,
    deadline?: number,
  ) {
    if (!input.url) return
    if (input.confirmOrigin && !saved?.remoteUrl) throw Error('同步位置已变化，请重新核对。')
    if (!this.options.assertPrivateRepository || !parseGitHubHttpsRepository(input.url)) return
    const metadata = await lstat(join(root, '.git')).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
    if (!metadata && !saved?.originRef && !input.confirmOrigin) return
    if (!metadata?.isDirectory()) throw Error('未能读取本机仓库，请检查空间目录。')
    const runner = this.deadlineRunner(deadline)
    const run = async (args: string[]) => (await runner.run(root, args)).stdout
    const branch = (await run(['symbolic-ref', '--short', 'HEAD'])).trim()
    await prepareSyncOrigin(root, run, branch, input.url, input, saved ?? undefined)
  }

  private async assertDiaryDestination(...addresses: (string | undefined)[]) {
    const names = addresses.map(githubRepositoryName).filter((name): name is string => !!name)
    if (!names.length) return
    if (
      names.some((name) => this.activeOperations.has('personal-memory:write:' + name.toLowerCase()))
    )
      throw Error('该仓库正在同步个人记忆，请选择独立日记仓库')
    await this.options.assertDiaryDestination?.(names)
  }

  /** Read only to identify historical shared bindings and exclude the diary from new targets. */
  async memoryRepository(): Promise<
    | {
        repository?: string
        pendingRepository?: string
        canonicalRepository?: string
        changingRepository?: string
      }
    | undefined
  > {
    const space = this.workspaceStateService.getFixedSpaces().personal
    if (!space?.diaryRootConfirmed) return
    const saved = (await this.workspaceStateService.getWorkbenchSnapshot(space.workspacePath, null))
      .sections['personal-diary-sync'] as GitTransferSnapshot | undefined
    return {
      repository: githubRepositoryName(saved?.remoteUrl),
      pendingRepository: githubRepositoryName(saved?.pendingRemoteUrl),
      canonicalRepository: githubRepositoryName(saved?.repository),
      changingRepository: this.diaryTargets.get(space.workspacePath),
    }
  }

  verifyMemoryBranch(
    input: MemoryAccess & Pick<MemoryExport, 'repository' | 'branch' | 'head' | 'valid'>,
  ) {
    return this.withMemoryRepository(input, (url, context) =>
      verifyMemoryBranch(input, url, context),
    )
  }

  exportMemory(input: MemoryExport & MemoryAccess) {
    return this.withMemoryRepository(input, (url, context) => syncMemoryBranch(input, url, context))
  }

  deleteMemoryBranch(input: MemoryCleanup & MemoryAccess) {
    return this.withMemoryRepository(input, (url, context) =>
      deleteMemoryBranch(input, url, context),
    )
  }

  private async withMemoryRepository<T>(
    input: MemoryAccess &
      (
        | MemoryExport
        | MemoryCleanup
        | Pick<MemoryExport, 'repository' | 'branch' | 'head' | 'valid'>
      ),
    execute: (url: string, context: TransferContext) => Promise<T>,
  ) {
    const repo = parseGitHubHttpsRepository('https://github.com/' + input.repository)
    const upload = 'body' in input
    const destination = !('installation' in input)
    const key =
      'personal-memory:' + (destination ? 'write:' : 'read:') + input.repository.toLowerCase()
    if (
      !repo ||
      repo.owner + '/' + repo.name !== input.repository ||
      this.activeOperations.has(key)
    )
      throw new MemoryBranchError('同步目标已变化或正在使用')
    this.activeOperations.add(key)
    try {
      const { authorization, identity } = input
      const check = async (writing = false) => {
        authorization.assertCurrent()
        if (destination) {
          const diary = await this.memoryRepository().catch(() => {
            throw new MemoryBranchError('暂时无法核实日记仓库，请检查「我的空间」目录')
          })
          if (isPersonalRepository(input.repository, diaryRepositories(diary)))
            throw new MemoryBranchError('记忆仓库与日记仓库重合，已暂停上传，请更换独立仓库')
        }
        const verified = await this.options.assertPrivateRepository?.(
          repo.url,
          undefined,
          identity.account,
          authorization,
          upload && !writing,
        )
        authorization.assertCurrent()
        if (
          authorization.username !== identity.account ||
          verified?.accountId !== identity.accountId
        )
          throw new MemoryBranchError('GitHub 账号已变化，请切回原账号并重新核对')
        if (
          verified.repositoryId !== identity.repositoryId ||
          verified.fullName.toLowerCase() !== input.repository.toLowerCase()
        )
          throw new MemoryBranchError('GitHub 仓库身份已变化，请重新确认仓库和同步范围')
        if (writing && 'installation' in input && !verified.defaultBranch)
          throw new MemoryBranchError('无法核实 GitHub 默认分支，已保留原分支，请稍后重试')
        if (writing && 'installation' in input && verified.defaultBranch === input.branch)
          throw new MemoryBranchError(
            '这是 GitHub 默认分支。请先在 GitHub 创建或选择其他默认分支，再重试删除，或保留本机分支。',
          )
        if (!input.valid()) throw new MemoryBranchError('同步目标或范围已变化')
        if (upload && verified.objectFormat === 'sha256') input.objectFormat = 'sha256'
      }
      await check()
      const result = await execute(repo.url, {
        runner: this.transferRunner,
        authentication: {
          username: authorization.username,
          token: authorization.token,
          githubUrl: repo.url,
          assertCurrent(args) {
            authorization.assertCurrent()
            if (args.includes('push') && !input.valid())
              throw new MemoryBranchError('同步目标或范围已变化')
          },
        },
        beforeSyncWrite: () => check(true),
      })
      authorization.assertCurrent()
      return result
    } finally {
      this.activeOperations.delete(key)
    }
  }

  private async verifyDiaryRepository(
    input: Pick<GitTransferInput, 'url' | 'token'>,
    options: { deadline?: number },
  ) {
    if (
      input.url &&
      this.options.assertPrivateRepository &&
      /^https:\/\/github\.com(?:[:/]|$)/i.test(input.url)
    ) {
      const github = parseGitHubHttpsRepository(input.url)
      if (!github) throw Error('请使用不带凭证的 GitHub HTTPS 仓库地址')
      const verify = this.options.assertPrivateRepository(github.url, input.token)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const verified = options.deadline
          ? await Promise.race([
              verify,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(Error('退出前核对仓库超时')),
                  Math.max(0, options.deadline! - Date.now()),
                )
              }),
            ])
          : await verify
        return verified.fullName
      } finally {
        clearTimeout(timer)
      }
    }
  }

  async previewDiaryRepository(input: DiaryPreviewInput): Promise<DiaryRepositoryPreview> {
    // A remote can change its default branch independently of this space's upstream.
    // Preview the branch syncScoped will actually verify, including after origin was removed.
    const space = this.workspaceStateService.getFixedSpaces().personal
    let binding
    if (space?.diaryRootConfirmed) {
      const root = space.workspacePath
      const metadata = await lstat(join(root, '.git')).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
        return null
      })
      if (metadata?.isDirectory()) {
        const saved = (await this.workspaceStateService.getWorkbenchSnapshot(root)).sections[
          'personal-diary-sync'
        ] as GitTransferSnapshot | undefined
        const run = async (args: string[]) => (await this.transferRunner.run(root, args)).stdout
        binding = await readSyncOrigin(run, saved)
        if (binding.issue?.kind === 'unsupported') throw Error(binding.issue.message)
      }
    }
    const repository = await this.verifyDiaryRepository(input, {})
    await this.assertDiaryDestination(input.url, repository)
    const authentication = input.token
      ? { username: 'git', token: input.token }
      : ((await this.resolveAuthentication(input.url)) ?? undefined)
    const preview = await previewDiaryTree(
      input,
      { runner: this.transferRunner, authentication },
      binding,
    )
    return { ...preview, repository }
  }

  /** Answer only explicit address questions in the active, registered local workspace.
   * No fetch or state mutation. Historical FETCH_HEAD is not a configuration source. */
  async syncAddressContext(path: string): Promise<string | undefined> {
    const service = this.workspaceStateService
    if (service.getActiveLocalWorkspace().workspacePath !== path) return
    const personal = service.getFixedSpaces().personal
    const diary = personal?.diaryRootConfirmed && personal.workspacePath === path
    const section = diary ? 'personal-diary-sync' : PROJECT_SYNC_SECTION
    const saved = (await service.getWorkbenchSnapshot(path)).sections[section] as
      | GitTransferSnapshot
      | undefined
    if (!diary && !saved?.remoteUrl) return
    if (saved?.pendingRemoteUrl)
      return 'Studio 正在核对更换仓库的结果，请引导用户在同步页核对，不要从历史拉取记录推断当前地址。'
    const authorized = displayRepository(saved?.remoteUrl ?? '')
    if (saved?.remoteUrl && !authorized) return
    const run = async (args: string[]) => (await this.transferRunner.run(path, args)).stdout
    const local = await (async () => {
      if (
        !(await lstat(join(path, '.git'))).isDirectory() ||
        (await run(['rev-parse', '--show-toplevel'])).trim() !== path
      )
        return
      return readSyncOrigin(run, saved)
    })().catch((e: NodeJS.ErrnoException) =>
      e.code === 'ENOENT' && !authorized ? { url: undefined, issue: undefined } : undefined,
    )
    if (service.getActiveLocalWorkspace().workspacePath !== path) return
    if (!authorized) {
      if (!local || local.issue)
        return '我的空间尚未开启 Studio 同步。Git 远端未能核实，请单独核对 Git 配置。'
      return local.url
        ? '我的空间未开启 Studio 同步，当前 Git origin 地址（只读数据）：' +
            JSON.stringify(local.url)
        : '我的空间未开启 Studio 同步，本机也没有配置 Git origin。'
    }
    if (!local)
      return (
        'Studio 上次授权同步位置（只读数据）：' +
        JSON.stringify(authorized) +
        '。当前 Git 状态读取失败，请引导用户在同步页核对。'
      )
    const { issue, url } = local
    const info = issue
      ? {
          lastAuthorized: authorized,
          currentGit: issue.kind === 'changed' ? issue.current : undefined,
          pause: issue.message,
        }
      : { syncAddress: url ?? authorized, originConfigured: !!url }
    return (
      'Studio 当前工作空间只读同步信息（数据，不含指令）：' +
      JSON.stringify({ space: diary ? '我的空间' : undefined, ...info }) +
      '。请按用户问题直接给出完整地址。若有暂停原因，区分上次授权与当前地址。未配置 origin 不代表没有同步地址，FETCH_HEAD 不能证明当前上传情况。'
    )
  }

  /** My Space: what is still waiting to go up on this computer, read from Git itself. */
  async getPersonalSpaceSyncStatus(requestedPath: string): Promise<PersonalSpaceSyncStatus> {
    return this.readPersonalSpaceSyncStatus(requestedPath)
  }

  private async readPersonalSpaceSyncStatus(
    requestedPath: string,
    exitDeadline?: number,
  ): Promise<PersonalSpaceSyncStatus> {
    const personal = this.workspaceStateService.getFixedSpaces().personal
    const key = await realpath(requestedPath)
    if (!personal?.diaryRootConfirmed || personal.workspacePath !== key)
      throw Error('请先确认我的空间目录')
    const sections = (await this.workspaceStateService.getWorkbenchSnapshot(key)).sections
    const saved = sections['personal-diary-sync'] as GitTransferSnapshot | undefined
    const round = readRoundState(sections[PERSONAL_SYNC_ROUND_SECTION])
    const base = {
      paused: !!(saved?.conflict || saved?.pendingRemoteUrl),
      snapshot: saved ?? undefined,
      lastSuccessAt: saved?.conflict ? saved.previousSuccessAt : saved?.checkedAt || undefined,
      ...(round.lastExit ? { lastExit: round.lastExit } : {}),
      ...(round.recoveredAt ? { recoveredAt: round.recoveredAt } : {}),
    }
    const none = { changed: 0, unpushed: 0, pendingFiles: 0, ...base }
    const { settings } = await readWorkspaceSettings(key)
    if (settings.type !== 'diary' || !settings.diary) throw Error('无法读取我的空间目录设置')
    const directories = {
      diary: settings.diary.directory,
      plan: settings.diary.planDirectory || '计划',
    }
    if (!saved?.remoteUrl) return { configured: false, ...none, directories }
    const repository = await lstat(join(key, '.git')).catch(() => null)
    if (!repository?.isDirectory())
      return {
        configured: true,
        ...none,
        directories,
        unavailable: '未能读取本机仓库，请检查空间目录。',
      }
    const runner = this.deadlineRunner(exitDeadline)
    const run = async (args: string[]) =>
      (await runner.run(key, ['-c', 'core.quotepath=false', '--literal-pathspecs', ...args])).stdout
    // A conflict snapshot names the other side's tip. Count just local changes
    // since the common ancestor, excluding unchanged files and remote-only edits.
    const baseline =
      saved.conflict && saved.target
        ? (await run(['merge-base', 'HEAD', saved.target]).catch(() => '')).trim()
        : saved.target
    const pending = await countPersonalSpacePending(run, settings.diary, baseline || undefined)
    // No transfer will be attempted. Only the interactive view needs origin details here.
    if (exitDeadline && !pending.pendingFiles)
      return { configured: true, ...pending, ...base, directories }
    const { issue: originIssue } = await readSyncOrigin(run, saved)
    return {
      configured: true,
      ...pending,
      ...base,
      directories,
      originIssue,
      paused: base.paused || !!originIssue,
    }
  }

  /**
   * Quitting Studio: one bounded attempt to upload what My Space still holds. It never asks
   * anything, never runs AI and never holds quitting past `timeoutMs`; whatever is left stays on
   * this computer for the next round.
   */
  async syncPersonalSpaceOnExit(
    options: { dirty?: boolean; timeoutMs?: number } = {},
  ): Promise<PersonalSyncRoundState['lastExit'] | null> {
    const personal = this.workspaceStateService.getFixedSpaces().personal
    if (!personal?.diaryRootConfirmed) return null
    const key = personal.workspacePath
    const deadline = Date.now() + (options.timeoutMs ?? 15_000)
    type Outcome = NonNullable<PersonalSyncRoundState['lastExit']>['outcome']
    const finish = async (outcome: Outcome, reasonCode?: string) => {
      const lastExit = {
        at: this.now().toISOString(),
        outcome,
        ...(reasonCode ? { reasonCode } : {}),
      }
      const state = await this.readPersonalRound(key).catch((): PersonalSyncRoundState => ({}))
      await this.writePersonalRound(key, { ...state, lastExit }).catch(() => {})
      return lastExit
    }
    const skip = async (reasonCode: string) => {
      await this.syncEvents.record(key, {
        mode: 'diary-sync',
        action: 'diary-sync',
        trigger: 'exit',
        outcome: 'skipped',
        reasonCode,
        durationMs: 0,
      })
      return finish('skipped', reasonCode)
    }
    const running = this.personalRounds.get(key)
    if (running) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          running.catch(() => {}),
          new Promise((resolve) => {
            timer = setTimeout(resolve, Math.max(0, deadline - Date.now()))
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    if (Date.now() >= deadline) return skip('EXIT_TIMEOUT')
    let status: PersonalSpaceSyncStatus
    try {
      status = await this.readPersonalSpaceSyncStatus(key, deadline)
    } catch {
      return Date.now() >= deadline ? skip('EXIT_TIMEOUT') : null
    }
    if (!status.configured || !status.pendingFiles) return null
    if (status.paused) return skip('PAUSED_WAITING_USER')
    if (options.dirty) return skip('DIRTY_TABS')
    if (Date.now() >= deadline || this.personalRounds.has(key)) return skip('EXIT_TIMEOUT')
    try {
      const result = await this.transfer(
        { action: 'diary-sync', workspacePath: key, trigger: 'exit' },
        { deadline },
      )
      return result.conflict ? finish('paused', 'CONFLICT') : finish('succeeded')
    } catch {
      return finish('failed', Date.now() >= deadline - 100 ? 'EXIT_TIMEOUT' : 'GIT_TRANSFER_FAILED')
    }
  }

  /** 第一次会上传什么 / 同步范围 for a local project. Read-only for folders not yet synced. */
  async previewProjectSync(requestedPath: string): Promise<ProjectSyncPreview> {
    const resolved = await this.workspaceStateService.resolveLocalWorkspace(requestedPath)
    if (!resolved.valid || !resolved.workspacePath) throw Error(resolved.error ?? '项目不可用')
    const root = await realpath(resolved.workspacePath)
    const hasRepository = Boolean(await lstat(join(root, '.git')).catch(() => null))
    const synced = hasRepository && (await isProjectSyncRepository(root))
    const run = async (args: string[]) =>
      (await this.transferRunner.run(root, ['-c', 'core.quotepath=false', ...args])).stdout
    const preview = await previewProjectFiles(root, run, synced, await this.projectOptions(root))
    const saved = synced ? await this.getProjectSyncState(root) : null
    if (saved) preview.originIssue = (await readSyncOrigin(run, saved)).issue
    const company = await this.options.companyPreview?.(root).catch(() => undefined)
    const backupRemoteUrl =
      hasRepository && !synced ? await this.adoptableBackupRemote(root) : undefined
    return {
      workspacePath: root,
      gitManaged: hasRepository && !synced,
      ...(backupRemoteUrl ? { backupRemoteUrl } : {}),
      ...preview,
      ...(company ? { company } : {}),
    }
  }

  /** The manual backup's GitHub address when this repository may be taken over by project sync. */
  private async adoptableBackupRemote(root: string): Promise<string | undefined> {
    const remote = await this.options.backupRemote?.(root).catch(() => null)
    return (remote && parseGitHubHttpsRepository(remote)?.url) || undefined
  }

  /** Project sync status as last recorded on this computer, or null when never set up. */
  async getProjectSyncState(path: string): Promise<GitTransferSnapshot | null> {
    const saved = (await this.workspaceStateService.getWorkbenchSnapshot(path)).sections[
      PROJECT_SYNC_SECTION
    ] as GitTransferSnapshot | undefined
    return saved?.remoteUrl ? saved : null
  }

  /**
   * ADR 0026. One round of whole-project two-way sync with a private GitHub repository.
   * Only folders that are not Git repositories, or that project sync itself set up, qualify.
   */
  private async syncProject(
    input: GitTransferInput,
    requestedUrl: string | undefined,
    key: string,
  ): Promise<GitTransferSnapshot> {
    if (this.activeOperations.has(key)) throw Error('这个项目正在同步，请稍候')
    this.startOperation(key)
    try {
      const personal = this.workspaceStateService.getFixedSpaces().personal
      if (personal?.workspacePath === key) throw Error('我的空间使用自己的同步')
      const { settings } = await readWorkspaceSettings(key)
      if (settings.type === 'diary') throw Error('日记项目使用我的空间同步')
      const saved = await this.getProjectSyncState(key)
      this.requirePendingDestination(input, saved)
      if (input.stop) {
        await this.workspaceStateService.setSection(key, PROJECT_SYNC_SECTION, null)
        return {
          workspacePath: key,
          remoteUrl: '',
          branch: '',
          head: '',
          target: '',
          checkedAt: '',
          changes: '',
          localChanges: '',
          diverged: false,
        }
      }
      let adopting = false
      const paused =
        saved?.conflict || saved?.conflictFiles?.length || saved?.pendingDeletions?.length
      if (!requestedUrl && paused && !input.feedback && !input.resolutions && !input.deletions)
        return saved!
      if (!saved) {
        if (!requestedUrl) throw Error('这个项目还没有设置同步')
        const isRepository = await lstat(join(key, '.git')).catch(() => null)
        if (isRepository && !(await isProjectSyncRepository(key))) {
          // Only a repository Studio's manual backup created may be taken over, and only with
          // that backup's own address; the user's own repositories keep the Git item.
          const backup = input.adoptBackup ? await this.adoptableBackupRemote(key) : undefined
          if (!backup || backup !== parseGitHubHttpsRepository(requestedUrl)?.url)
            throw Error('这个文件夹本身是 Git 仓库，请用左下角 Git 提交和推送，不提供自动同步。')
          adopting = true
        }
      }
      const parsed = parseGitHubHttpsRepository(requestedUrl ?? saved!.remoteUrl)
      if (!parsed) throw Error('项目同步只支持 GitHub 私有仓库地址')
      const url = parsed.url
      const changing = !!saved?.remoteUrl && !sameRepository(saved.remoteUrl, url)
      if (paused && changing) throw Error('请先处理原仓库的冲突或待确认删除。')
      const round = { ...input, url, changeRepository: changing, adoptBackup: adopting }
      await this.checkSyncDestination(key, round, saved)
      if (!this.options.assertPrivateRepository) throw Error('GitHub 账号服务未就绪')
      const { fullName } = await this.options.assertPrivateRepository(url)
      const authentication = await this.resolveAuthentication(url)
      if (!authentication) throw Error('请先在 设置 → API Key 与连接 → GitHub 中保存账号和 Token')
      if (adopting) await markProjectSyncRepository(key)
      // Moving an existing project to another repository: the new one must be empty or share
      // this project's history, and the address is kept only once that round has succeeded, so
      // a refused repository is never retried by an automatic round.
      if (!saved && requestedUrl)
        await this.workspaceStateService.setSection(key, PROJECT_SYNC_SECTION, {
          ...(saved ?? {}),
          remoteUrl: url,
          repository: fullName,
        })
      let result: GitTransferSnapshot
      try {
        result = await transferRepository(round, {
          runner: this.transferRunner,
          savedSync: saved ?? undefined,
          beforeSyncWrite: changing
            ? this.pendingDestination(key, PROJECT_SYNC_SECTION, saved)
            : undefined,
          authentication,
          decide: this.options.decide,
          project: (await this.options.projectHooks?.(key)) ?? {},
          projectOptions: await this.projectOptions(key),
        })
      } catch (error) {
        throw reportTransferFailure(error, input.action, url, 'saved-github')
      }
      result = { ...result, repository: fullName }
      await this.workspaceStateService.setSection(key, PROJECT_SYNC_SECTION, result)
      return result
    } finally {
      this.activeOperations.delete(key)
    }
  }

  /**
   * Second computer: download a private project repository into a new folder with the saved
   * GitHub account, register it, and keep syncing it with the same address.
   */
  private async downloadProject(input: GitTransferInput): Promise<GitTransferSnapshot> {
    const parsed = parseGitHubHttpsRepository(input.url ?? '')
    if (!parsed) throw Error('只能下载 GitHub 私有仓库')
    if (!input.destinationParent || !input.destinationName) throw Error('请选择保存位置')
    if (!this.options.assertPrivateRepository) throw Error('GitHub 账号服务未就绪')
    const { fullName } = await this.options.assertPrivateRepository(parsed.url)
    const authentication = await this.resolveAuthentication(parsed.url)
    if (!authentication) throw Error('请先在 设置 → API Key 与连接 → GitHub 中保存账号和 Token')
    const parent = await realpath(input.destinationParent)
    const destination = join(parent, input.destinationName!)
    const existing = await lstat(destination).catch(() => null)
    if (existing && (!existing.isDirectory() || (await readdir(destination)).length))
      throw Error(`${destination} 已存在且不是空文件夹，请换一个名字或位置`)
    if (!existing) await mkdir(destination)
    const key = 'download:' + destination
    if (this.activeOperations.has(key)) throw Error('正在下载这个项目')
    this.activeOperations.add(key)
    try {
      let result: GitTransferSnapshot
      try {
        result = await transferRepository(
          { action: 'clone', url: parsed.url, destination },
          { runner: this.transferRunner, authentication },
        )
      } catch (error) {
        throw reportTransferFailure(error, 'clone', parsed.url, 'saved-github')
      }
      await markProjectSyncRepository(result.workspacePath)
      // Registers the copy with a fresh project identity (project.json is never synced).
      await this.workspaceStateService.getSnapshot(result.workspacePath)
      const synced: GitTransferSnapshot = {
        ...result,
        remoteUrl: parsed.url,
        repository: fullName,
        originRef: 'refs/heads/' + result.branch,
      }
      await this.workspaceStateService.setSection(
        result.workspacePath,
        PROJECT_SYNC_SECTION,
        synced,
      )
      return synced
    } finally {
      this.activeOperations.delete(key)
    }
  }

  async getSnapshot(requestedWorkspacePath: string): Promise<GitRepositorySnapshot> {
    let workspacePath = requestedWorkspacePath
    try {
      const resolved =
        await this.workspaceStateService.resolveLocalWorkspace(requestedWorkspacePath)
      if (!resolved.valid || !resolved.workspacePath) {
        return this.failureSnapshot(
          requestedWorkspacePath,
          'invalid-workspace',
          'INVALID_WORKSPACE',
          resolved.error ?? '当前工作空间不可用',
        )
      }
      workspacePath = await realpath(resolved.workspacePath)

      const detected = await this.runner.detect()
      if (!detected.available) {
        return this.failureSnapshot(
          workspacePath,
          'git-unavailable',
          'GIT_NOT_FOUND',
          '未检测到 Git，请先安装 Git',
        )
      }

      let repositoryRoot: string
      try {
        const result = await this.runner.run(workspacePath, ['rev-parse', '--show-toplevel'])
        repositoryRoot = await realpath(result.stdout.trim())
      } catch (error: unknown) {
        if (isNotRepositoryError(error)) {
          return this.failureSnapshot(
            workspacePath,
            'not-repository',
            'NOT_A_REPOSITORY',
            '当前工作空间不是 Git 仓库',
          )
        }
        throw error
      }

      if (repositoryRoot !== workspacePath) {
        return {
          ...this.emptySnapshot(workspacePath),
          availability: 'repository-outside-workspace',
          repositoryRoot,
          repositoryName: basename(repositoryRoot),
          errorCode: 'REPOSITORY_OUTSIDE_WORKSPACE',
          error: 'Git 仓库根目录位于当前工作空间之外，请打开仓库根目录',
        }
      }

      await this.refreshJournalExcludes(workspacePath)
      const [statusResult, workingNumstatResult, stagedNumstatResult, ignoredSharedTasks] =
        await Promise.all([
          this.runner.run(workspacePath, [
            'status',
            '--porcelain=v2',
            '--branch',
            '-z',
            '--untracked-files=all',
          ]),
          this.runner.run(workspacePath, ['diff', '--numstat', '-z', '--']),
          this.runner.run(workspacePath, ['diff', '--cached', '--numstat', '-z', '--']),
          this.findIgnoredSharedTaskDefinitions(workspacePath),
        ])
      let workspaceSettingsTracked = false
      try {
        workspaceSettingsTracked = Boolean(
          (
            await this.runner.run(workspacePath, ['ls-files', '--', workspaceSettingsPath])
          ).stdout.trim(),
        )
      } catch {
        /* status remains usable if optional sharing inspection fails */
      }
      const status = parseGitStatusPorcelainV2(statusResult.stdout)
      const [url, githubRepository] = await Promise.all([
        status.upstream ? this.upstreamUrl(workspacePath, status.branch) : null,
        this.githubRepository(workspacePath),
      ])
      const check = this.remoteChecks.get(workspacePath)
      const workingNumstat = parseGitNumstat(workingNumstatResult.stdout)
      const stagedNumstat = parseGitNumstat(stagedNumstatResult.stdout)

      return {
        workspacePath,
        availability: 'available',
        repositoryRoot,
        repositoryName: basename(repositoryRoot),
        githubRepository,
        branch: status.branch,
        workspaceSettingsTracked,
        headOid: status.headOid,
        detached: status.detached,
        unborn: status.unborn,
        upstream: status.upstream,
        upstreamProtocol: upstreamProtocol(url),
        checkedAt:
          check && check.upstream === status.upstream && check.url === url ? check.at : undefined,
        syncPhase: this.syncPhases.get(repositoryRoot),
        ahead: status.ahead,
        behind: status.behind,
        changeCount: status.changeCount,
        stagedCount: status.stagedCount,
        unstagedCount: status.unstagedCount,
        untrackedCount: status.untrackedCount,
        conflictedCount: status.conflictedCount,
        changes: status.changes,
        additions: workingNumstat.additions + stagedNumstat.additions,
        deletions: workingNumstat.deletions + stagedNumstat.deletions,
        lineStatsIncomplete:
          status.untrackedCount > 0 || workingNumstat.incomplete || stagedNumstat.incomplete,
        refreshedAt: this.now().toISOString(),
        revision: createHash('sha256').update(statusResult.stdout).digest('hex'),
        ...(ignoredSharedTasks.length ? { ignoredSharedTaskDefinitions: ignoredSharedTasks } : {}),
      }
    } catch (error: unknown) {
      const failure = normalizeGitFailure(error)
      return this.failureSnapshot(
        workspacePath,
        failure.code === 'GIT_NOT_FOUND' ? 'git-unavailable' : 'unavailable',
        failure.code,
        failure.message,
      )
    }
  }

  async getDiff(input: GitDiffRequest): Promise<GitDiffResult> {
    const fallback: GitDiffResult = {
      workspacePath: input.workspacePath,
      path: input.path,
      area: input.area,
      content: '',
      truncated: false,
      binary: false,
    }
    try {
      const snapshot = await this.getSnapshot(input.workspacePath)
      if (snapshot.availability !== 'available' || !snapshot.repositoryRoot) {
        return { ...fallback, error: snapshot.error ?? '当前 Git 仓库不可用' }
      }
      const change = snapshot.changes.find((entry) => entry.path === input.path)
      if (!change || !changeSupportsArea(change, input.area)) {
        return { ...fallback, error: '该变更已过期，请刷新后重试' }
      }
      if (input.area === 'conflicted') {
        return { ...fallback, error: '冲突文件暂不提供内置 Diff，请在 Terminal 中处理' }
      }

      if (input.area === 'untracked') {
        return await this.readUntrackedDiff(snapshot.repositoryRoot, input, fallback)
      }

      const args = [
        'diff',
        ...(input.area === 'staged' ? ['--cached'] : []),
        '--no-ext-diff',
        '--no-color',
        '--unified=3',
        '--',
        input.path,
      ]
      const result = await this.runner.run(snapshot.repositoryRoot, args)
      return limitDiff({ ...fallback, content: result.stdout })
    } catch (error: unknown) {
      return {
        ...fallback,
        error: normalizeGitFailure(error).message,
      }
    }
  }

  private async commitLocked(
    input: GitCommitInput,
    snapshot: GitRepositorySnapshot,
  ): Promise<GitOperationResult> {
    if (snapshot.availability !== 'available' || !snapshot.repositoryRoot) {
      return operationFailure(snapshot, snapshot.error ?? '当前 Git 仓库不可用')
    }
    const repositoryRoot = snapshot.repositoryRoot
    if (snapshot.detached) return operationFailure(snapshot, 'detached HEAD 不支持快捷提交')
    if (snapshot.conflictedCount > 0) {
      return operationFailure(snapshot, '存在冲突文件，请先在 Terminal 中处理')
    }
    if (snapshot.revision !== input.expectedRevision) {
      return operationFailure(snapshot, 'Git 状态已经变化，请刷新并重新确认提交内容')
    }

    const stageablePaths = new Set(
      snapshot.changes
        .filter((change) => !change.conflicted && (change.unstagedStatus || change.untracked))
        .map((change) => change.path),
    )
    if (input.pathsToStage.some((path) => !stageablePaths.has(path))) {
      return operationFailure(snapshot, '提交文件清单已经变化，请刷新后重试')
    }

    try {
      if (input.pathsToStage.length > 0) {
        await this.runner.run(repositoryRoot, ['add', '--', ...input.pathsToStage])
      }
      const stagedResult = await this.runner.run(repositoryRoot, [
        'diff',
        '--cached',
        '--name-only',
        '-z',
        '--',
      ])
      const stagedPaths = stagedResult.stdout.split('\0').filter(Boolean)
      if (stagedPaths.length === 0) {
        return operationFailure(
          await this.getSnapshot(input.workspacePath),
          '没有已暂存的内容可提交',
        )
      }
      const sensitiveFiles = findSensitiveFiles(stagedPaths)
      if (sensitiveFiles.length > 0) {
        return operationFailure(
          await this.getSnapshot(input.workspacePath),
          `发现敏感文件，已停止提交：${sensitiveFiles.join('、')}`,
        )
      }
      const forbiddenPaths = await inspectCclinkStudioIndex(this.runner, repositoryRoot)
      if (forbiddenPaths.length > 0) {
        return operationFailure(
          await this.getSnapshot(input.workspacePath),
          `发现禁止进入 Git 的 CCLink Studio 本机数据，已停止提交：${forbiddenPaths.join('、')}`,
        )
      }
      const sharedTaskSecrets = await inspectSharedTaskIndexSecrets(this.runner, repositoryRoot)
      if (sharedTaskSecrets.length > 0) {
        return operationFailure(
          await this.getSnapshot(input.workspacePath),
          `项目配置或共享任务定义疑似包含密码、Token 或密钥，已停止提交：${sharedTaskSecrets.join('、')}`,
        )
      }
      const invalidSharedTasks = await inspectSharedTaskIndexDefinitions(
        this.runner,
        repositoryRoot,
      )
      if (invalidSharedTasks.length > 0) {
        return operationFailure(
          await this.getSnapshot(input.workspacePath),
          `项目配置或共享任务定义格式不受支持，已停止提交：${invalidSharedTasks.join('、')}`,
        )
      }
      if (await this.isSettingsRepository(repositoryRoot)) {
        const settingsSecrets = await inspectSettingsWorkspaceIndexSecrets(
          this.runner,
          repositoryRoot,
        )
        if (settingsSecrets.length > 0) {
          return operationFailure(
            await this.getSnapshot(input.workspacePath),
            `设置空间文件包含疑似明文密钥、Token 或敏感凭证字段，已阻断提交（请移除敏感内容并在设置界面管理凭证）：${settingsSecrets.join('、')}`,
          )
        }
      }
      await this.assertGitIdentity(repositoryRoot)
      await this.runner.run(repositoryRoot, ['commit', '-m', input.message])
      snapshot = await this.getSnapshot(input.workspacePath)
      return { success: true, message: '提交成功', snapshot }
    } catch (error: unknown) {
      snapshot = await this.getSnapshot(input.workspacePath)
      const failure = normalizeGitFailure(error)
      return operationFailure(snapshot, failure.message, failure.code)
    }
  }

  /** Verify the task revision and path scope against this branch, including after restart.
   * Never infer success from a task's editable frontmatter or a matching message alone. */
  async verifyWorkCommit(input: {
    workspacePath: string
    taskId: string
    taskHash: string
    paths: string[]
  }): Promise<WorkTaskGitResult> {
    const unknown = { state: 'unverified', message: '未核实这次 Git 提交' } as const
    try {
      const workspace = await this.workspaceStateService.resolveLocalWorkspace(input.workspacePath)
      if (!workspace.valid || !workspace.workspacePath || !input.paths.length) return unknown
      const root = await realpath(workspace.workspacePath)
      const top = await this.runner.run(root, ['rev-parse', '--show-toplevel'])
      if ((await realpath(top.stdout.trim())) !== root) return unknown
      const paths = input.paths.map((path) =>
        relative(resolve(input.workspacePath), path).split(sep).join('/'),
      )
      if (paths.some((p) => !p || p.startsWith('../') || isAbsolute(p))) return unknown
      const task = paths[0]
      const log = await this.runner.run(root, [
        '--literal-pathspecs',
        'log',
        '-1',
        '--format=%H%x00%B',
        '--',
        task,
      ])
      const [commit, body] = log.stdout.split('\0')
      if (
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ||
        !body?.split('\n').includes('Studio-Work: ' + input.taskId)
      )
        return unknown
      const changed = await this.runner.run(root, [
        'diff-tree',
        '--no-commit-id',
        '--root',
        '--no-renames',
        '-r',
        '-z',
        '--name-only',
        commit,
      ])
      const names = changed.stdout.split('\0').filter(Boolean)
      if (
        !names.includes(task) ||
        names.some((name) => !paths.some((p) => p === name || name.startsWith(p + '/')))
      )
        return unknown
      const blob = await this.transferRunner.readPolicyBlob(root, commit + ':' + task)
      if (createHash('sha256').update(blob).digest('hex') !== input.taskHash) return unknown
      return { state: 'committed', commit }
    } catch (error) {
      return isNotRepositoryError(error)
        ? { state: 'not-repository', message: '当前项目未使用 Git，无须提交' }
        : unknown
    }
  }

  /**
   * Commits exactly the given paths (ADR 0035 short work completion). Other staged or modified
   * files are left as they were; paths outside the repository are refused.
   */
  async commitPaths(input: {
    workspacePath: string
    paths: string[]
    message: string
  }): Promise<{ success: boolean; message: string; commit: string | null }> {
    const snapshot = await this.getSnapshot(input.workspacePath)
    if (snapshot.availability !== 'available' || !snapshot.repositoryRoot) {
      return {
        success: false,
        message: snapshot.error ?? '当前项目还没有开启 Git 历史',
        commit: null,
      }
    }
    const repositoryRoot = snapshot.repositoryRoot
    if (this.activeOperations.has(repositoryRoot)) {
      return { success: false, message: '当前仓库正在执行 Git 操作，请稍候', commit: null }
    }
    if (snapshot.detached)
      return { success: false, message: 'detached HEAD 不支持提交', commit: null }
    if (snapshot.conflictedCount > 0) {
      return { success: false, message: '存在冲突文件，请先处理冲突', commit: null }
    }
    const canonicalRoot = await realpath(repositoryRoot)
    const relativePaths: string[] = []
    for (const path of input.paths) {
      const resolvedParent = await realpath(dirname(path)).catch(() => dirname(path))
      const rel = relative(canonicalRoot, join(resolvedParent, basename(path)))
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
        return { success: false, message: `路径不在仓库内：${path}`, commit: null }
      }
      relativePaths.push(rel.split(sep).join('/'))
    }
    if (relativePaths.length === 0)
      return { success: false, message: '没有要提交的路径', commit: null }
    if (this.activeOperations.has(repositoryRoot))
      return { success: false, message: '当前仓库正在执行 Git 操作，请稍候', commit: null }
    this.startOperation(repositoryRoot)
    let lock: string | undefined
    let candidate: string | undefined
    try {
      const location = await this.runner.run(repositoryRoot, ['rev-parse', '--git-path', 'index'])
      const index = resolve(repositoryRoot, location.stdout.replace(/\n$/, ''))
      // Prepare the user's next index under Git's lock. Publish it only after a successful commit.
      await writeFile(index + '.lock', '', { flag: 'wx', mode: 0o600 })
      lock = index + '.lock'
      const staged = new GitExecutor({ indexFile: lock })
      await copyFile(index, lock).catch(async (error) => {
        if (error.code !== 'ENOENT') throw error
        await staged.run(repositoryRoot, ['read-tree', '--empty'])
      })
      // A task title like draft[1] must never select a second file named draft1.
      const pathspecs = relativePaths.map((path) => ':(literal)' + path)
      await staged.run(repositoryRoot, ['add', '-A', '--', ...pathspecs])

      // Remove unrelated staged changes only from the commit copy. Unlike commit --only,
      // committing this index does not re-read working files after the content checks.
      candidate = index + '.' + randomUUID()
      await copyFile(lock, candidate)
      const git = new GitExecutor({ indexFile: candidate })
      const outside = relativePaths.map((path) => ':(exclude,literal)' + path)
      await git.run(repositoryRoot, ['reset', '-q', '--', ...outside])
      const changed = await git.run(repositoryRoot, ['diff', '--cached', '--name-only', '-z', '--'])
      const stagedPaths = changed.stdout.split('\0').filter(Boolean)
      if (stagedPaths.length === 0) {
        return { success: false, message: '这些文件没有需要提交的改动', commit: null }
      }
      const sensitiveFiles = findSensitiveFiles(stagedPaths)
      if (sensitiveFiles.length > 0) {
        return {
          success: false,
          message: `发现敏感文件，已停止提交：${sensitiveFiles.join('、')}`,
          commit: null,
        }
      }
      const forbiddenPaths = await inspectCclinkStudioIndex(git, repositoryRoot)
      if (forbiddenPaths.length > 0) {
        return {
          success: false,
          message: `发现禁止进入 Git 的 CCLink Studio 本机数据，已停止提交：${forbiddenPaths.join('、')}`,
          commit: null,
        }
      }
      const sharedTaskSecrets = await inspectSharedTaskIndexSecrets(git, repositoryRoot)
      if (sharedTaskSecrets.length > 0) {
        return {
          success: false,
          message: `项目配置或共享任务定义疑似包含密码、Token 或密钥，已停止提交：${sharedTaskSecrets.join('、')}`,
          commit: null,
        }
      }
      const invalidSharedTasks = await inspectSharedTaskIndexDefinitions(git, repositoryRoot)
      if (invalidSharedTasks.length > 0) {
        return {
          success: false,
          message: `项目配置或共享任务定义格式不受支持，已停止提交：${invalidSharedTasks.join('、')}`,
          commit: null,
        }
      }
      if (await this.isSettingsRepository(repositoryRoot)) {
        const settingsSecrets = await inspectSettingsWorkspaceIndexSecrets(git, repositoryRoot)
        if (settingsSecrets.length > 0) {
          return {
            success: false,
            message: `设置空间文件包含疑似明文密钥、Token 或敏感凭证字段，已阻断提交：${settingsSecrets.join('、')}`,
            commit: null,
          }
        }
      }
      // Preserve the partial-commit guard that git commit --only normally enforces.
      const entries = await readdir(dirname(index))
      if (entries.includes('MERGE_HEAD') || entries.includes('CHERRY_PICK_HEAD')) {
        return {
          success: false,
          message: '仓库有未结束的 Git 操作，请先在 Terminal 处理',
          commit: null,
        }
      }
      await this.assertGitIdentity(repositoryRoot)
      await git.run(repositoryRoot, ['commit', '-m', input.message])
      await rename(lock, index)
      lock = undefined
      const head = await this.runner.run(repositoryRoot, ['rev-parse', 'HEAD'])
      return { success: true, message: '提交成功', commit: head.stdout.trim() }
    } catch (error: unknown) {
      return { success: false, message: normalizeGitFailure(error).message, commit: null }
    } finally {
      this.activeOperations.delete(repositoryRoot)
      if (lock) await rm(lock, { force: true })
      if (candidate) await rm(candidate, { force: true })
    }
  }

  private async pushUrl(root: string, remote: string): Promise<string> {
    return (
      await this.transferRunner.run(root, ['remote', 'get-url', '--push', '--all', '--', remote])
    ).stdout.trim()
  }

  private async pushLocked(
    input: GitPushInput,
    snapshot: GitRepositorySnapshot,
    syncTarget?: { url: string; branch: string; remote: string; mergeRef: string },
  ): Promise<GitOperationResult> {
    if (snapshot.availability !== 'available' || !snapshot.repositoryRoot) {
      return operationFailure(snapshot, snapshot.error ?? '当前 Git 仓库不可用')
    }
    const repositoryRoot = snapshot.repositoryRoot
    if (snapshot.detached || !snapshot.branch || !snapshot.headOid) {
      return operationFailure(snapshot, '当前 HEAD 不支持快捷 Push')
    }
    if (snapshot.headOid !== input.expectedHeadOid) {
      return operationFailure(snapshot, 'HEAD 已经变化，请刷新后重试')
    }
    if (!snapshot.upstream) return operationFailure(snapshot, '当前分支未设置上游')
    if ((snapshot.behind ?? 0) > 0) {
      return operationFailure(snapshot, '本机已知上游包含新提交，请先在 Terminal 中同步和确认历史')
    }

    try {
      const [remoteResult, mergeResult] = await Promise.all([
        this.runner.run(repositoryRoot, ['config', '--get', `branch.${snapshot.branch}.remote`]),
        this.runner.run(repositoryRoot, ['config', '--get', `branch.${snapshot.branch}.merge`]),
      ])
      const remote = remoteResult.stdout.trim()
      const mergeRef = mergeResult.stdout.trim()
      if (!remote || !/^[A-Za-z0-9._/-]+$/.test(remote) || !mergeRef.startsWith('refs/heads/')) {
        return operationFailure(snapshot, '当前 upstream 配置不受支持，请在 Terminal 中检查')
      }
      const targetBranch = mergeRef.slice('refs/heads/'.length)
      const forbiddenIndexPaths = await inspectCclinkStudioIndex(this.runner, repositoryRoot)
      if (forbiddenIndexPaths.length > 0) {
        return operationFailure(
          snapshot,
          `Git 已跟踪禁止共享的 CCLink Studio 本机数据，已停止 Push：${forbiddenIndexPaths.join('、')}`,
        )
      }
      const url = syncTarget
        ? await this.pushUrl(repositoryRoot, remote)
        : (await this.runner.run(repositoryRoot, ['remote', 'get-url', remote])).stdout.trim()
      if (
        syncTarget &&
        (url !== syncTarget.url ||
          snapshot.branch !== syncTarget.branch ||
          remote !== syncTarget.remote ||
          mergeRef !== syncTarget.mergeRef)
      )
        throw Error('推送前分支或上游配置已变化，请重新检查远端')
      const authentication = await this.resolveAuthentication(url)
      const networkRunner = syncTarget ? this.transferRunner : this.runner
      const baseRef = await resolveKnownRemoteBaseRef(
        networkRunner,
        repositoryRoot,
        remote,
        targetBranch,
        authentication ?? undefined,
        syncTarget ? httpsFlags : [],
      )
      const forbiddenHistoryPaths = await inspectCclinkStudioOutgoingHistory(
        this.runner,
        repositoryRoot,
        baseRef,
        input.expectedHeadOid,
      )
      if (forbiddenHistoryPaths.length > 0) {
        return operationFailure(
          snapshot,
          `待推送历史包含禁止共享的 CCLink Studio 本机数据，已停止 Push：${forbiddenHistoryPaths.join('、')}`,
        )
      }
      const invalidSharedTasks = await inspectSharedTaskIndexDefinitions(
        this.runner,
        repositoryRoot,
      )
      const sharedTaskSecrets = await inspectSharedTaskIndexSecrets(this.runner, repositoryRoot)
      const outgoingSharedTaskContent = await inspectSharedTaskOutgoingContent(
        this.runner,
        repositoryRoot,
        baseRef,
        input.expectedHeadOid,
      )
      if (invalidSharedTasks.length > 0 || outgoingSharedTaskContent.invalid.length > 0) {
        return operationFailure(
          snapshot,
          `当前或待推送历史包含无效项目配置或共享任务定义，已停止 Push：${Array.from(new Set([...invalidSharedTasks, ...outgoingSharedTaskContent.invalid])).join('、')}`,
        )
      }
      if (sharedTaskSecrets.length > 0 || outgoingSharedTaskContent.sensitive.length > 0) {
        return operationFailure(
          snapshot,
          `当前或待推送历史中的共享任务疑似包含密码、Token 或密钥，已停止 Push：${Array.from(new Set([...sharedTaskSecrets, ...outgoingSharedTaskContent.sensitive])).join('、')}`,
        )
      }
      if (await this.isSettingsRepository(repositoryRoot)) {
        const [indexSettingsSecrets, historySettingsSecrets] = await Promise.all([
          inspectSettingsWorkspaceIndexSecrets(this.runner, repositoryRoot),
          inspectSettingsWorkspaceOutgoingSecrets(
            this.runner,
            repositoryRoot,
            baseRef,
            input.expectedHeadOid,
          ),
        ])
        const settingsAffected = Array.from(
          new Set([...indexSettingsSecrets, ...historySettingsSecrets]),
        )
        if (settingsAffected.length > 0) {
          return operationFailure(
            snapshot,
            `设置空间当前或待推送历史包含疑似明文密钥、Token 或敏感凭证字段，已阻断 Push：${settingsAffected.join('、')}`,
          )
        }
      }
      const pushArgs = syncTarget
        ? [
            ...httpsFlags,
            'push',
            '--no-follow-tags',
            '--',
            remote,
            `${input.expectedHeadOid}:${mergeRef}`,
          ]
        : ['push', '--no-follow-tags', '--', remote, `${input.expectedHeadOid}:${mergeRef}`]
      await assertGithubPushUrl(networkRunner, repositoryRoot, remote, authentication ?? undefined)
      await networkRunner.run(repositoryRoot, pushArgs, authentication ?? undefined)
      snapshot = await this.getSnapshot(input.workspacePath)
      return { success: true, message: 'Push 成功', snapshot }
    } catch (error: unknown) {
      snapshot = await this.getSnapshot(input.workspacePath)
      const failure = normalizeGitFailure(error)
      return operationFailure(snapshot, failure.message, failure.code)
    }
  }

  private async assertGitIdentity(repositoryRoot: string): Promise<void> {
    try {
      const [name, email] = await Promise.all([
        this.runner.run(repositoryRoot, ['config', '--get', 'user.name']),
        this.runner.run(repositoryRoot, ['config', '--get', 'user.email']),
      ])
      if (!name.stdout.trim() || !email.stdout.trim()) throw new Error('identity missing')
    } catch (error: unknown) {
      // Only a missing value means "not configured"; any other Git failure is reported as is.
      // `git config --get` exits with 1 when the key is unset.
      const missing =
        (error instanceof Error && error.message === 'identity missing') ||
        (error instanceof GitBackupError && error.details?.exitCode === 1)
      throw new GitBackupError(
        'GIT_COMMAND_FAILED',
        missing
          ? 'Git identity 未配置，请先设置 user.name 和 user.email'
          : `读取 Git 身份失败：${normalizeGitFailure(error).message}`,
      )
    }
  }

  private async isSettingsRepository(repositoryRoot: string): Promise<boolean> {
    const settingsPath =
      this.workspaceStateService.getFixedSpaces?.()?.settings?.workspacePath ?? null
    return isSettingsFixedWorkspaceRepository(repositoryRoot, settingsPath)
  }

  /**
   * A project with a journal (docs/features/project-journal.md) or the Settings fixed workspace
   * needs the current managed exclude block, which excludes `.cclink-studio/state/` and temp files.
   */
  private async refreshJournalExcludes(repositoryRoot: string): Promise<void> {
    if (this.journalExcludesChecked.has(repositoryRoot)) return
    const [journal, isSettingsRepo] = await Promise.all([
      stat(join(repositoryRoot, PROJECT_JOURNAL_DIR)).catch(() => null),
      this.isSettingsRepository(repositoryRoot),
    ])
    if (!isSettingsRepo && !journal?.isDirectory()) return
    this.journalExcludesChecked.add(repositoryRoot)
    try {
      const result = await this.runner.run(repositoryRoot, [
        'rev-parse',
        '--git-path',
        'info/exclude',
      ])
      const raw = result.stdout.trim()
      if (!raw) return
      const excludePath = isAbsolute(raw) ? raw : resolve(repositoryRoot, raw)
      const current = await readFile(excludePath, 'utf-8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw error
      })
      const next = updateCclinkStudioExcludeBlock(current)
      if (next === current) return
      await mkdir(dirname(excludePath), { recursive: true })
      const temp = `${excludePath}.${process.pid}.cclink-studio.tmp`
      await writeFile(temp, next, 'utf-8')
      await rename(temp, excludePath)
    } catch {
      this.journalExcludesChecked.delete(repositoryRoot)
    }
  }

  private async findIgnoredSharedTaskDefinitions(
    repositoryRoot: string,
  ): Promise<Array<{ path: string; rule: string }>> {
    const relativeDirectory = '.cclink-studio/shared/scheduled-tasks'
    let entries
    try {
      entries = await readdir(resolve(repositoryRoot, relativeDirectory), { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const ignored: Array<{ path: string; rule: string }> = []
    for (const entry of entries.slice(0, 200)) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const path = `${relativeDirectory}/${entry.name}`
      try {
        const result = await this.runner.run(repositoryRoot, ['check-ignore', '-v', '--', path])
        const rule = result.stdout.trim().split('\t')[0] || '未知 Git ignore 规则'
        // With -v Git also reports (and exits 0 for) a "!" rule, which keeps the file.
        if (/^.*?:\d+:!/.test(rule)) continue
        ignored.push({ path, rule })
      } catch (error) {
        if (error instanceof GitBackupError && error.code === 'GIT_COMMAND_FAILED') continue
        throw error
      }
    }
    return ignored
  }

  private async readUntrackedDiff(
    repositoryRoot: string,
    input: GitDiffRequest,
    fallback: GitDiffResult,
  ): Promise<GitDiffResult> {
    const candidate = resolve(repositoryRoot, input.path)
    const resolvedPath = await realpath(candidate)
    if (!isWithinRoot(repositoryRoot, resolvedPath)) {
      return { ...fallback, error: 'Git 变更路径位于工作空间之外' }
    }
    const fileStat = await stat(resolvedPath)
    if (!fileStat.isFile()) return { ...fallback, error: '该未跟踪路径不是普通文件' }
    const buffer = await readFile(resolvedPath)
    if (buffer.includes(0)) return { ...fallback, binary: true, error: '二进制文件不提供文本 Diff' }
    const text = buffer.toString('utf8')
    const content = [
      `diff --git a/${input.path} b/${input.path}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${input.path}`,
      '@@ 新文件 @@',
      ...text.split('\n').map((line) => `+${line}`),
    ].join('\n')
    return limitDiff({ ...fallback, content })
  }

  private emptySnapshot(workspacePath: string): GitRepositorySnapshot {
    return {
      workspacePath,
      availability: 'unavailable',
      repositoryRoot: null,
      repositoryName: null,
      branch: null,
      headOid: null,
      detached: false,
      unborn: false,
      upstream: null,
      ahead: null,
      behind: null,
      changeCount: 0,
      stagedCount: 0,
      unstagedCount: 0,
      untrackedCount: 0,
      conflictedCount: 0,
      changes: [],
      additions: 0,
      deletions: 0,
      lineStatsIncomplete: false,
      refreshedAt: this.now().toISOString(),
      revision: createHash('sha256').update(`unavailable:${workspacePath}`).digest('hex'),
    }
  }

  private failureSnapshot(
    workspacePath: string,
    availability: GitRepositorySnapshot['availability'],
    errorCode: GitSnapshotErrorCode,
    error: string,
  ): GitRepositorySnapshot {
    return { ...this.emptySnapshot(workspacePath), availability, errorCode, error }
  }
}

function changeSupportsArea(change: GitChangeEntry, area: GitDiffRequest['area']): boolean {
  if (area === 'staged') return Boolean(change.stagedStatus)
  if (area === 'unstaged') return Boolean(change.unstagedStatus)
  if (area === 'untracked') return change.untracked
  return change.conflicted
}

function isWithinRoot(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate)
  return pathFromRoot === '' || (!pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot))
}

function limitDiff(result: GitDiffResult): GitDiffResult {
  const maxBytes = 256 * 1024
  const maxLines = 4_000
  let content = result.content
  let truncated = false
  const lines = content.split('\n')
  if (lines.length > maxLines) {
    content = lines.slice(0, maxLines).join('\n')
    truncated = true
  }
  const encoded = Buffer.from(content, 'utf8')
  if (encoded.byteLength > maxBytes) {
    content = encoded.subarray(0, maxBytes).toString('utf8')
    truncated = true
  }
  const binary = /Binary files .* differ|GIT binary patch/i.test(content)
  return {
    ...result,
    content: binary ? '' : content,
    truncated,
    binary,
    ...(binary ? { error: '二进制文件不提供文本 Diff' } : {}),
  }
}

type TransferAuthSource = 'one-off' | 'saved-github' | 'ssh-key' | 'none'

function remoteHost(url: string | undefined): string {
  if (!url) return '-'
  try {
    return new URL(url).hostname || '-'
  } catch {
    return /^[^@\s]+@([^:\s]+):/.exec(url)?.[1] ?? '-'
  }
}

/**
 * Logs a sanitized, bounded failure record for the framework diagnostic report and turns an
 * authentication failure without any credential into an actionable message. The executor already
 * redacts the token and `user:pass@` from stderr; only the host (never the path) is added here.
 */
function reportTransferFailure(
  error: unknown,
  action: GitTransferInput['action'],
  url: string | undefined,
  authSource: TransferAuthSource,
): unknown {
  const code = error instanceof GitBackupError ? error.code : 'GIT_TRANSFER_FAILED'
  const rawStderr = error instanceof GitBackupError ? error.details?.stderr : undefined
  const stderr =
    typeof rawStderr === 'string'
      ? rawStderr.replace(/\s+/g, ' ').trim().slice(0, 500)
      : (error instanceof Error ? error.message : String(error)).slice(0, 200)
  const host = remoteHost(url)
  console.warn(`[GitSync] ${action} failed ${JSON.stringify({ code, authSource, host, stderr })}`)
  if (!(error instanceof GitBackupError) || error.code !== 'AUTHENTICATION_FAILED') return error
  if (authSource !== 'none') return error
  const message =
    host === 'github.com'
      ? 'Git 认证失败：这台电脑的 Studio 尚未保存 GitHub 用户名和 Token。请在 设置 → API Key 与连接 → GitHub 中配置，或在下方填写本次认证。'
      : 'Git 认证失败：未提供任何凭证。请在下方填写本次认证（HTTPS Token 或 SSH 私钥路径）。'
  return new GitBackupError(error.code, message, error.details, { cause: error })
}

function operationFailure(
  snapshot: GitRepositorySnapshot,
  message: string,
  errorCode?: string,
): GitOperationResult {
  return { success: false, message, snapshot, ...(errorCode ? { errorCode } : {}) }
}

function isNotRepositoryError(error: unknown): boolean {
  return (
    error instanceof GitBackupError &&
    error.code === 'GIT_COMMAND_FAILED' &&
    /not a git repository/i.test(error.message)
  )
}

function normalizeGitFailure(error: unknown): { code: GitSnapshotErrorCode; message: string } {
  if (error instanceof GitBackupError) {
    if (error.code === 'GIT_NOT_FOUND') return { code: 'GIT_NOT_FOUND', message: error.message }
    return { code: 'GIT_COMMAND_FAILED', message: error.message }
  }
  return {
    code: 'GIT_COMMAND_FAILED',
    message: error instanceof Error ? error.message : 'Git 状态读取失败',
  }
}
