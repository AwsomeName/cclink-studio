import {
  repositoryProgress,
  sameRepository,
  hasLegacySelection,
  previewRepository,
  isPersonalRepository,
  type PersonalRepositories,
  type Library,
  type RepositoryChange,
  type RepositoryProgress,
} from '../../shared/personal-memory'
import { GitBackupError } from '../git-backup/git-backup-error'
import type { GitBackupService } from '../git-backup/git-backup-service'
import { check, MemoryError, reconcileCleanup } from './store'

export type RepositoryHost = Pick<
  GitBackupService,
  'getAccountStatus' | 'createPrivateRepository' | 'assertPrivateRepository'
>

export function previewChange(
  data: Library,
  input: RepositoryChange,
  personal: PersonalRepositories,
): RepositoryProgress {
  const { previous, target, folders, deleteBranch } = input
  check(
    data.revision === input.revision && (previewRepository(data, personal) ?? null) === previous,
    '记忆或仓库已变化，请重新预览',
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
    check(!sameRepository(name, previous ?? undefined), '新目标仓库与当前仓库相同，请更换目标')
    check(!isPersonalRepository(name, personal), '请选择独立于「我的空间」的私有仓库')
    check(
      !data.pendingCleanup?.some((item) => sameRepository(item.repository, name)),
      '该仓库仍待清理，请先重试或忽略清理',
    )
  }
  return progress
}

export async function prepareRepository(
  backup: RepositoryHost | null | undefined,
  target: NonNullable<RepositoryChange['target']>,
  name: string,
  valid: () => boolean,
) {
  check(backup, 'GitHub 账号服务未就绪')
  const status = await backup.getAccountStatus()
  check(
    status.tokenConfigured && status.username === target.account,
    '请先核对 GitHub 账号与 Token',
  )
  check(valid(), '记忆已变化，请重新预览')
  const url = 'https://github.com/' + name + '.git'
  if (target.kind === 'create') {
    const created = await backup.createPrivateRepository(
      target.repository.trim(),
      true,
      target.account,
    )
    check(created.success, created.error || '建仓失败，请核对 GitHub 权限和仓库名')
    check(
      sameRepository(created.fullName, name) &&
        created.cloneUrl?.toLowerCase() === url.toLowerCase(),
      '新建仓库地址与预览不一致，请核对 GitHub 账号',
    )
  }
  try {
    const verified = await backup.assertPrivateRepository(url, undefined, target.account)
    check(sameRepository(verified.fullName, name), '仓库身份与预览不一致，请重新核对')
    return verified.fullName
  } catch (error) {
    const reason =
      error instanceof GitBackupError || error instanceof MemoryError
        ? error.message
        : '请核对私有仓库、写入权限与网络'
    throw new MemoryError(
      (target.kind === 'create'
        ? '已新建 ' + name + '，尚未绑定。可选择绑定已有私有仓库重试。'
        : '') + reason,
    )
  }
}

// Persist the deletion intent with the binding. A restart cannot lose the old target
// or reuse its receipts, even if the first upload or the deletion is interrupted.
export function applyChange(data: Library, input: RepositoryChange, repository?: string) {
  const { previous, deleteBranch, folders } = input
  const selected = new Set(folders)
  for (const folder of data.folders) folder.github = selected.has(folder.id)
  if (previous && deleteBranch) {
    data.pendingCleanup ??= []
    data.pendingCleanup.push({
      repository: previous,
      head: sameRepository(previous, data.github.destination) ? data.github.head : undefined,
      waitingFor: repository,
    })
  }
  data.githubRepository = repository
  data.github = { destination: repository, copies: [], pending: [], attempts: [] }
  reconcileCleanup(data)
  data.revision++
}
