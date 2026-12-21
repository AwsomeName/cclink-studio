import { isFixedSpacePath } from '../../shared/fixed-spaces'
import { lstat, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { CustomStatus, CustomRequest } from '../../shared/ipc/personal-app'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import {
  overlapsProtectedSource,
  protectsProject,
  registerProjectSource,
} from '../agent-core/tools/space-source-protection'
import { GitExecutor } from '../git-backup/git-executor'
import {
  bindPrivateOrigin,
  gitVersion,
  seedCustom,
  type LocalChoice,
  type CustomHost,
} from './custom-project'
import { checkGit, hasApp, initGit, missing, ProjectProblem, sources } from './personal-project'

async function directoryOrAbsent(path: string, error: string) {
  const stat = await lstat(path).catch((e) => {
    if (!missing(e)) throw e
  })
  if (stat && !stat.isDirectory()) throw new ProjectProblem(error)
}

export async function checkProjectGitDirectory(root: string) {
  await directoryOrAbsent(
    join(root, '.git'),
    '项目应用需要独立的 .git 目录，不能使用链接或共享仓库',
  )
}

export async function projectIdentity(spaces: WorkspaceStateService, root: string) {
  if (overlapsProtectedSource(root))
    throw new ProjectProblem('项目与受保护的源码或配置目录重叠，不能启用项目应用')
  return registeredWorkspaceIdentity(spaces, root)
}

// Reading an existing application's binding does not enable workspace source.
// This identity check also works for previously imported, protected custom spaces.
export async function registeredWorkspaceIdentity(spaces: WorkspaceStateService, root: string) {
  const active = spaces.getActiveLocalWorkspace()
  const fixed = spaces.getFixedSpaces()
  if (
    active.workspacePath !== root ||
    isFixedSpacePath(fixed, root) ||
    (await realpath(root)) !== root
  )
    throw new ProjectProblem('仅支持当前普通本地项目')
  const id = spaces.listLocalWorkspaces().find((item) => item.workspacePath === root)?.projectId
  if (!id) throw new ProjectProblem('请重新打开已登记的本地项目')
  await spaces.verifyLocalIdentity(root, id)
  const current = spaces.getActiveLocalWorkspace()
  if (current.generation !== active.generation || current.workspacePath !== root)
    throw new ProjectProblem('项目已切换，请重新检查')
  return id
}

// Do not expose raw Git config (including embedded credentials) to a renderer.
export async function projectOrigin(root: string) {
  await checkProjectGitDirectory(root)
  const git = new GitExecutor({ isolatedConfig: true, timeoutMs: 4000 })
  const raw = await git
    .run(root, ['config', '--local', '--get-all', 'remote.origin.url'])
    .then((r) => r.stdout.trim())
    .catch((err: unknown) => {
      if ((err as { code?: number }).code === 1) return ''
      return null
    })
  if (raw === null) {
    const remotes = (await git.run(root, ['remote'])).stdout.trim().split('\n')
    if (remotes.includes('origin')) throw new ProjectProblem('无法核对 Git 来源')
    return ''
  }
  if (!raw) return ''
  if (
    raw.length > 2048 ||
    !/^(?:https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/|git@[a-zA-Z0-9.-]+:|ssh:\/\/(?:git@)?[a-zA-Z0-9.-]+(?::\d+)?\/)[a-zA-Z0-9._/-]+$/.test(
      raw,
    )
  )
    throw new ProjectProblem('请为 origin 使用不含凭据的 HTTPS 或 SSH 地址')
  return raw
}

export function protectProject(root: string) {
  if (protectsProject(root)) return
  let ready = false
  try {
    ready = registerProjectSource(root)
  } catch {
    throw new ProjectProblem(
      '当前环境无法保护项目源码，未启用应用。请检查本机目录和 macOS 隔离能力。',
    )
  }
  if (!ready)
    throw new ProjectProblem(
      '已登记源码保护。已有 Agent 进程使用旧规则，请结束旧任务并完全退出 Studio，重新打开后再试。未启用应用。',
    )
}

export async function reviewChoice(
  spaces: WorkspaceStateService,
  root: string,
): Promise<LocalChoice> {
  const id = await projectIdentity(spaces, root)
  const existing = await spaces.customChoices.read(root)
  if (existing) {
    const choice: LocalChoice = JSON.parse(existing)
    if (!choice.project || choice.enabled || choice.id !== id)
      throw new ProjectProblem('项目身份或启用状态已变化，请重新打开项目')
  }
  await checkProjectGitDirectory(root)
  if (!(await checkGit(root)).git || !(await hasApp(root)))
    throw new ProjectProblem('请先检查本地 Git 和应用入口')
  return {
    project: true,
    id,
    enabled: false,
    approved: '',
    origin: await projectOrigin(root),
    ...(await gitVersion(root)),
  }
}

export type ProjectAction =
  | 'projectInfo'
  | 'projectDetect'
  | 'projectInit'
  | 'projectSeed'
  | 'projectDismiss'
export async function manageProject(
  spaces: WorkspaceStateService,
  root: string,
  action: ProjectAction,
): Promise<CustomStatus> {
  if (
    action === 'projectDetect' &&
    (spaces.getActiveLocalWorkspace().workspacePath !== root ||
      overlapsProtectedSource(root) ||
      !(await hasApp(root)))
  )
    return {}
  const id = await projectIdentity(spaces, root)
  const generation = spaces.getActiveLocalWorkspace().generation
  const verify = async () => {
    if (
      (await projectIdentity(spaces, root)) !== id ||
      spaces.getActiveLocalWorkspace().generation !== generation
    )
      throw new ProjectProblem('工作空间已切换')
  }
  const saved = await spaces.customChoices.read(root)
  const choice: LocalChoice | undefined = saved ? JSON.parse(saved) : undefined
  if (choice && (!choice.project || choice.id !== id || choice.enabled))
    throw new ProjectProblem('请重新打开项目并核对应用状态')
  const key = 'dismiss:' + root + ':' + id
  let exists = await hasApp(root)
  if (action === 'projectDismiss') {
    if (exists) await spaces.customChoices.set(key, (await sources(root)).digest)
    return { dismissed: true }
  }
  await checkProjectGitDirectory(root)
  if (action === 'projectInit') {
    await verify()
    await initGit(root)
  }
  const git = await checkGit(root)
  if (action === 'projectSeed') {
    if (!git.git || exists)
      throw new ProjectProblem('需要独立 Git 仓库和空的应用目录，未覆盖原文件')
    await directoryOrAbsent(join(root, '资料'), '资料目录是文件或链接，未添加模板')
    await verify()
    protectProject(root)
    await seedCustom(root, basename(root))
    await verify()
    exists = true
  }
  const hash = exists ? (await sources(root)).digest : undefined
  const dismissed = !!choice || (!!hash && (await spaces.customChoices.read(key)) === hash)
  return {
    project: true,
    exists,
    dismissed,
    git: git.git,
    canInit: git.canInit,
    ...(git.git ? await gitVersion(root) : {}),
    error: git.error?.replaceAll('个人空间', '项目'),
  }
}

// Creating a private origin never opts the project into sync. Persist the intent
// before contacting GitHub so an uncertain response cannot trigger another POST.
export async function projectRemote(
  spaces: WorkspaceStateService,
  host: CustomHost,
  input: Extract<CustomRequest, { action: 'projectRemote' }>,
): Promise<CustomStatus> {
  const {
    workspacePath: root,
    source: { account, repo },
  } = input
  const id = await projectIdentity(spaces, root)
  const generation = spaces.getActiveLocalWorkspace().generation
  const backup = host.gitBackupService
  await checkProjectGitDirectory(root)
  const status = await backup?.getAccountStatus()
  if (!backup || !status?.tokenConfigured || status.username !== account)
    throw new ProjectProblem('请先核对 GitHub 账号')
  const verify = async () => {
    await checkProjectGitDirectory(root)
    if (
      (await projectIdentity(spaces, root)) !== id ||
      spaces.getActiveLocalWorkspace().generation !== generation ||
      !(await checkGit(root)).git
    )
      throw new ProjectProblem('本地项目或 Git 状态已改变')
    const version = await gitVersion(root)
    if (version.head || version.branch !== 'main')
      throw new ProjectProblem('只能为尚无提交的新项目创建空仓库')
  }
  const git = new GitExecutor({ isolatedConfig: true, timeoutMs: 5000 })
  const address = 'https://github.com/' + account + '/' + repo + '.git'
  const key = 'project-remote:' + id
  await verify()
  const pending = await spaces.customChoices.read(key)
  if (input.existing) {
    if (pending || (await git.run(root, ['remote'])).stdout.trim())
      throw new ProjectProblem('已有远端或建仓记录，请先核对，未覆盖现有设置')
    if (!/^[a-zA-Z0-9-]+$/.test(account)) throw new ProjectProblem('请核对 GitHub 用户名')
    try {
      await backup.assertEmptyPrivateOrigin(address)
      await bindPrivateOrigin(root, git, backup, address, verify)
    } catch {
      throw new ProjectProblem(
        '关联失败。请核对仓库名、私有可写权限和网络，确保远端没有分支或标签，本地尚无提交。',
      )
    }
    return { origin: address }
  }
  if (pending && pending !== 'confirmed:' + address)
    throw new ProjectProblem('上次建仓结果待核对，请先检查 GitHub，未重复创建。')
  if (!pending) {
    if ((await git.run(root, ['remote'])).stdout.trim())
      throw new ProjectProblem('已有 Git 远端，未创建新仓库')
    await verify()
    await spaces.customChoices.set(key, 'pending:' + address)
    const result = await backup.createPrivateRepository(repo, true, account).catch(() => null)
    if (!result?.success || result.cloneUrl?.toLowerCase() !== address.toLowerCase())
      throw new ProjectProblem('建仓结果未确认，请核对 ' + address + '。本地文件已保留。')
    await spaces.customChoices.set(key, 'confirmed:' + address)
  }
  try {
    await bindPrivateOrigin(root, git, backup, address, verify)
    await spaces.customChoices.set(key, '')
    return { origin: address }
  } catch {
    throw new ProjectProblem(
      '已创建 ' + address + '，绑定未完成，请核对本地项目与 origin，未推送文件。',
    )
  }
}
