import { isDiaryEntryPath } from '../workspace/diary-entry-path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DiaryPreviewInput, DiaryRepositoryPreview } from '../../shared/git'
import { workspaceSettingsPath, workspaceSettingsSchema } from '../../shared/workspace-settings'
import { defaultDiaryDirectory } from '../../shared/personal-diary-source'
import { prepareTransfer, type TransferContext } from './git-transfer'
import { diaryRemoteTip, diaryScope } from './sync-diary'
import { findSensitiveFiles } from '../git-backup/git-backup-validation'
import { inspectIncomingStudioPaths } from './cclink-studio-path-policy'

/** Read only the remote tree in a disposable bare repository. No checkout or workspace binding. */
export async function previewDiaryTree(
  input: DiaryPreviewInput,
  context: TransferContext,
  binding?: { branch: string; upstream?: string },
): Promise<DiaryRepositoryPreview> {
  const { flags, validateUrl } = await prepareTransfer({ ...input, action: 'diary-sync' }, context)
  const url = await validateUrl(input.url)
  if (/^(ssh:|git@)/.test(url) && !input.sshKeyPath) throw Error('SSH 同步需要本次私钥路径')
  const root = await mkdtemp(join(tmpdir(), 'studio-diary-preview-'))
  try {
    const git = async (args: string[]) =>
      (await context.runner.run(root, [...flags, ...args], context.authentication)).stdout
    await git(['init', '--bare', '--initial-branch=main'])
    const tip = await diaryRemoteTip(git, url, binding?.branch ?? 'main', binding?.upstream)
    if (!tip.target) return { ...tip, fileCount: 0, diaryCount: 0, examples: [] }
    await git(['fetch', '--depth=1', '--no-tags', '--no-recurse-submodules', '--', url, tip.ref])
    if ((await git(['rev-parse', 'FETCH_HEAD'])).trim() !== tip.target)
      throw Error('仓库已更新，请重新检查。')
    const entries = (await git(['ls-tree', '-r', '-z', tip.target])).split('\0').filter(Boolean)
    if (entries.some((e) => !/^100(644|755) blob /.test(e)))
      throw Error('仓库包含链接或子模块，请选择普通日记仓库。')
    const paths = entries.map((e) => e.slice(e.indexOf('\t') + 1))
    let diary: { directory: string; planDirectory?: string } = { directory: defaultDiaryDirectory }
    if (paths.includes(workspaceSettingsPath)) {
      const file = tip.target + ':' + workspaceSettingsPath
      if (Number(await git(['cat-file', '-s', file])) > 16384) throw Error('仓库中的空间设置过大')
      const result = workspaceSettingsSchema.safeParse(JSON.parse(await git(['show', file])))
      if (!result.success || result.data.type !== 'diary' || !result.data.diary)
        throw Error('这个仓库没有可用的「我的空间」设置。')
      diary = result.data.diary
    }
    const scope = diaryScope(diary)
    if (
      paths.some((p) => !scope.shareable(p)) ||
      findSensitiveFiles(paths).length ||
      (await inspectIncomingStudioPaths(context.runner, root, tip.target, paths)).length
    )
      throw Error('仓库中含有同步范围外的内容，请选择「我的空间」仓库。')
    const prefix = diary.directory + '/'
    const diaries = paths.filter(
      (p) => p.startsWith(prefix) && isDiaryEntryPath(p.slice(prefix.length)),
    )
    return {
      ...tip,
      fileCount: paths.length,
      diaryCount: diaries.length,
      examples: (diaries.length ? diaries : paths)
        .slice(-3)
        .reverse()
        .map((p) => p.slice(-180)),
    }
  } finally {
    await rm(root, { force: true, recursive: true })
  }
}
