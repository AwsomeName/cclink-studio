import { randomUUID } from 'node:crypto'
import {
  repositoryProgress,
  migrationProjection,
  projectionLimit,
  type GithubIdentity,
  type GithubPreview,
  type MemoryRequest,
  memoryRepositoryName,
  sameRepository,
  hasLegacySelection,
  isPersonalRepository,
  type PersonalRepositories,
  type Library,
  type RepositoryChange,
  type RepositoryProgress,
} from '../../shared/personal-memory'
import { GitBackupError } from '../git-backup/git-backup-error'
import { memoryBranch } from '../git/memory-branch'
import type { GithubAuthorization, GitBackupService } from '../git-backup/git-backup-service'
import { boundRepository, check, MemoryError, reconcileCleanup } from './store'

export type RepositoryHost = Pick<
  GitBackupService,
  'accountSnapshot' | 'getAccountStatus' | 'createPrivateRepository' | 'assertPrivateRepository'
>

export function previewChange(
  data: Library,
  input: RepositoryChange,
  personal: PersonalRepositories,
): RepositoryProgress {
  const { previous, target, folders, deleteBranch } = input
  check(
    data.revision === input.revision && (boundRepository(data) ?? null) === previous,
    '记忆或仓库已变化，请重新预览',
  )
  check(
    !deleteBranch ||
      (!hasLegacySelection(data) &&
        !!data.github.identity &&
        sameRepository(data.github.destination, previous ?? undefined)),
    '原仓库或授权身份缺失，不能删除推测的分支，请保留并自行核对',
  )
  check(
    previous || (!deleteBranch && (hasLegacySelection(data) || (target && !folders.length))),
    '请先绑定独立仓库，再选择文件夹',
  )
  check(target || !folders.length, '解绑时须取消所有 GitHub 勾选')
  const selected = new Set(folders)
  check(
    selected.size === folders.length &&
      data.folders.filter((f) => selected.has(f.id)).length === folders.length,
    '文件夹已变化，请重新预览',
  )
  const progress = repositoryProgress(data, input)
  const name = progress.target
  if (target) {
    check(
      name,
      target.kind === 'create'
        ? '请输入有效的仓库名（例如 my-memory）'
        : '请输入 GitHub 私有仓库（owner/repo 或 HTTPS 地址）',
    )
    check(!personal.personalUnavailable, '暂时无法核实日记仓库，请检查「我的空间」目录后重试')
    check(
      Buffer.byteLength(JSON.stringify(migrationProjection(data, folders))) <= projectionLimit,
      '单个目标超过 1.5 MB，请减少勾选范围',
    )
    check(
      !sameRepository(name, previous ?? undefined) ||
        (!data.github.identity && target.kind === 'existing'),
      '新目标仓库与当前仓库相同，请更换目标',
    )
    check(!isPersonalRepository(name, personal), '请选择独立于「我的空间」的私有仓库')
    check(
      !data.pendingCleanup?.some((item) => sameRepository(item.repository, name)),
      '该仓库仍待清理，请先重试或忽略清理',
    )
  }
  return progress
}

export function snapshot(
  backup: RepositoryHost | null | undefined,
  account?: string,
  accountId?: number,
) {
  check(backup, 'GitHub 账号服务未就绪')
  try {
    return backup.accountSnapshot(account, accountId)
  } catch (error) {
    throw new MemoryError(
      error instanceof GitBackupError ? error.message : '请检查 GitHub 账号与凭证状态',
    )
  }
}

type PreviewRecord = GithubPreview & {
  account: string
  revision: number
  repository?: string
  parentId?: string
}
const changed = 'GitHub 账号或仓库身份与预览不一致，请重新预览'

// Only non-secret identifiers survive the preview request. A renderer cannot substitute
// an ID at confirmation. Forget all previews when the memory service is stopped.
export class RepositoryPreviews {
  private readonly records = new Map<string, PreviewRecord>()
  clear() {
    this.records.clear()
  }
  private get(id: string | undefined, account: string, revision: number) {
    const prior = id && this.records.get(id)
    check(
      prior &&
        prior.account === account &&
        prior.revision === revision &&
        (!prior.parentId || this.records.has(prior.parentId)),
      changed,
    )
    return prior
  }
  async issue(
    backup: RepositoryHost,
    input: Extract<MemoryRequest, { op: 'githubPreview' }>,
    personalRepositories: () => Promise<PersonalRepositories>,
    load: () => Promise<Library>,
    valid: () => boolean,
  ) {
    const { account, revision, parentId } = input
    const prior = parentId ? this.get(parentId, account, revision) : undefined
    const auth = snapshot(backup, account, prior?.accountId)
    check(!prior || (!prior.repository && prior.generation === auth.generation), changed)
    const data = await load()
    auth.assertCurrent()
    check(data.revision === revision && valid(), '记忆已变化，请重新预览')
    const identity = data.github.identity
    if (identity) auth.expectAccount(identity.account, identity.accountId)
    let repository: string | undefined
    let repositoryId: number | undefined
    let accountId: number
    if (input.repository) {
      repository = memoryRepositoryName({ kind: 'existing', account, repository: input.repository })
      check(repository, '请输入 GitHub 私有仓库（owner/repo 或 HTTPS 地址）')
      const personal = await personalRepositories()
      check(!personal.personalUnavailable, '暂时无法核实日记仓库，请检查「我的空间」目录后重试')
      check(!isPersonalRepository(repository, personal), '请选择独立于「我的空间」的私有仓库')
      auth.assertCurrent()
      const repo = await backup.assertPrivateRepository(
        'https://github.com/' + repository + '.git',
        undefined,
        account,
        auth,
      )
      check(
        sameRepository(repo.fullName, repository) &&
          repo.repositoryId &&
          Number.isSafeInteger(repo.repositoryId) &&
          repo.repositoryId > 0 &&
          (!input.repositoryId || input.repositoryId === repo.repositoryId) &&
          repo.accountId,
        changed,
      )
      // A slow candidate list or switching picker modes must not silently replace a
      // manual preview for the same name. Only an explicit fresh preview may do so.
      if (prior) {
        check(this.records.get(prior.id) === prior, changed)
        const first = [...this.records.values()].find(
          (r) => r.parentId === prior.id && sameRepository(r.repository, repository),
        )
        check(!first || first.repositoryId === repo.repositoryId, changed)
      }
      repositoryId = repo.repositoryId
      accountId = repo.accountId
    } else accountId = await auth.verify()
    auth.assertCurrent()
    check(
      valid() &&
        Number.isSafeInteger(accountId) &&
        accountId > 0 &&
        (!prior || prior.accountId === accountId),
      changed,
    )
    const githubPreview = { id: randomUUID(), accountId, generation: auth.generation, repositoryId }
    // Keep each picker and its ID pins together. Never admit a late child of an evicted picker.
    for (const [id, record] of this.records) {
      if (record.revision !== revision || record.generation !== auth.generation)
        this.records.delete(id)
    }
    if (this.records.size >= 64) {
      const oldest = this.records.keys().next().value!
      this.records.delete(oldest)
      for (const [id, record] of this.records)
        if (record.parentId === oldest) this.records.delete(id)
    }
    check(!prior || this.records.has(prior.id), changed)
    this.records.set(githubPreview.id, {
      ...githubPreview,
      account,
      revision,
      repository,
      parentId,
    })
    return { githubPreview }
  }
  confirm(input: RepositoryChange, auth: GithubAuthorization, identity?: GithubIdentity) {
    const target = input.target!
    const record = this.get(input.previewId, target.account, input.revision)
    check(
      record.generation === auth.generation &&
        (target.kind === 'create'
          ? !record.repository
          : sameRepository(record.repository, memoryRepositoryName(target))),
      changed,
    )
    check(
      !identity || (identity.account === record.account && identity.accountId === record.accountId),
      'GitHub 账号已变化，请切回原授权账号并重新确认，或仅解绑保留原分支',
    )
    return record
  }
}

export async function prepareRepository(
  backup: RepositoryHost,
  target: NonNullable<RepositoryChange['target']>,
  name: string,
  preview: GithubPreview,
  authorization: GithubAuthorization,
  valid: () => boolean,
  onCreated: () => void,
) {
  authorization.expectAccount(target.account, preview.accountId)
  const status = await backup.getAccountStatus()
  check(status.gitAvailable, 'Git 不可用，请安装或恢复 Git 后再绑定')
  check(
    status.tokenConfigured && status.username === target.account,
    '请先核对 GitHub 账号与 Token',
  )
  check(valid(), '记忆已变化，请重新预览')
  const url = 'https://github.com/' + name + '.git'
  let createdId: number | undefined
  if (target.kind === 'create') {
    const created = await backup.createPrivateRepository(
      target.repository.trim(),
      true,
      target.account,
      { authorization, valid },
    )
    check(created.success, created.error || '建仓失败，请核对 GitHub 权限和仓库名')
    check(
      created.repositoryId &&
        sameRepository(created.fullName, name) &&
        created.cloneUrl?.toLowerCase() === url.toLowerCase(),
      '已发送建仓请求，但返回身份不完整或不一致，尚未绑定。请在 GitHub 核对后选择绑定已有私有仓库。',
    )
    createdId = created.repositoryId
    onCreated()
  }
  const verified = await backup.assertPrivateRepository(
    url,
    undefined,
    target.account,
    authorization,
  )
  authorization.assertCurrent()
  check(
    sameRepository(verified.fullName, name) &&
      verified.repositoryId &&
      Number.isSafeInteger(verified.repositoryId) &&
      verified.repositoryId > 0 &&
      verified.repositoryId === (createdId ?? preview.repositoryId) &&
      verified.accountId === preview.accountId &&
      Number.isSafeInteger(verified.accountId) &&
      verified.accountId > 0,
    '仓库或账号身份与预览不一致，请重新核对',
  )
  return {
    repository: verified.fullName,
    identity: {
      account: target.account,
      accountId: verified.accountId,
      repositoryId: verified.repositoryId,
    },
  }
}

export function retain(
  data: Library,
  repository: string,
  prior: Pick<Library['github'], 'identity' | 'head' | 'intent'>,
) {
  if (!prior.identity || (!prior.head && !prior.intent)) return
  const ref = 'refs/heads/' + memoryBranch(data.installation)
  data.retained = (data.retained ?? []).filter(
    (r) => r.identity?.repositoryId !== prior.identity?.repositoryId || r.ref !== ref,
  )
  data.retained.push({
    repository,
    ref,
    identity: prior.identity,
    head: prior.head,
    intent: prior.intent,
  })
}

// Persist the deletion intent with the binding. A restart cannot lose the old target
// or reuse its receipts, even if the first upload or the deletion is interrupted.
export function applyChange(
  data: Library,
  input: RepositoryChange,
  binding?: { repository: string; identity: GithubIdentity },
) {
  const { previous, deleteBranch, folders } = input
  const { repository, identity } = binding ?? {}
  const selected = new Set(folders)
  for (const folder of data.folders) folder.github = selected.has(folder.id)
  const old = data.github
  // Only an uninterrupted, explicitly reviewed switch may advance a dependency.
  if (binding)
    for (const item of data.pendingCleanup ?? []) {
      const prior = item.migration
      if (
        !item.manual &&
        prior &&
        prior.identity.repositoryId === old.identity?.repositoryId &&
        prior.identity.accountId === binding.identity.accountId &&
        sameRepository(prior.repository, old.destination)
      ) {
        item.migration = { ...binding, folders: prior.folders, entries: prior.entries }
        item.waitingFor = binding.repository
      }
    }
  if (previous && old.identity) {
    const proof = { identity: old.identity, head: old.retainedHead ?? old.head, intent: old.intent }
    if (deleteBranch) {
      data.pendingCleanup ??= []
      data.pendingCleanup.push({
        repository: previous,
        ...proof,
        waitingFor: repository,
        migration: binding && {
          ...binding,
          folders,
          entries: migrationProjection(data, folders).map(({ id, version }) => ({ id, version })),
        },
      })
    } else retain(data, previous, proof)
  }
  data.githubRepository = repository
  data.github = { destination: repository, copies: [], pending: [], attempts: [] }
  if (identity) {
    const ref = 'refs/heads/' + memoryBranch(data.installation)
    const previousProof = data.retained?.find(
      (r) =>
        r.identity?.repositoryId === identity.repositoryId &&
        r.identity.accountId === identity.accountId &&
        r.ref === ref &&
        sameRepository(r.repository, repository),
    )
    data.github.identity = identity
    data.github.origin = 'independent'
    if (previousProof) {
      data.github.retainedHead = previousProof.head
      data.github.intent = previousProof.intent
      data.retained = data.retained?.filter((r) => r !== previousProof)
    }
  }
  reconcileCleanup(data)
  data.revision++
}
