import type { SaveBrief, WorkspaceBrief, WorkspaceBriefSnapshot } from '@shared/workspace-brief'

export interface BriefDraft {
  generatedValue?: WorkspaceBrief
  original?: BriefDraft
  value: WorkspaceBrief
  expectedGitMode: SaveBrief['expectedGitMode']
  revision: string | null
  tracked: boolean
  dirty: boolean
}
export const briefDrafts = new Map<string, BriefDraft>()

const listeners = new Set<() => void>()
export function subscribeBriefDraft(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function setBriefDraft(key: string, draft: BriefDraft | null) {
  if (draft) briefDrafts.set(key, draft)
  else briefDrafts.delete(key)
  for (const listener of listeners) listener()
}

export function finishBriefSave(key: string, saved: BriefDraft, snapshot: WorkspaceBriefSnapshot) {
  const current = briefDrafts.get(key)
  if (current === saved) setBriefDraft(key, null)
  else if (
    current &&
    current.revision === saved.revision &&
    current.expectedGitMode === saved.expectedGitMode &&
    snapshot.gitMode !== 'remote-readonly'
  ) {
    const base = { revision: snapshot.revision, expectedGitMode: snapshot.gitMode }
    setBriefDraft(key, {
      ...current,
      ...base,
      original: current.original && { ...current.original, ...base },
    })
  }
}

export function confirmEmptyBrief(draft: BriefDraft, facts: WorkspaceBrief['facts']) {
  return Boolean(
    draft.value.summary.trim() ||
    facts.length ||
    !draft.tracked ||
    window.confirm('保留 Git 中的空说明？取消后可移出 Git。'),
  )
}

export async function protectBriefDraft(
  root: string | null,
  defer?: (discard: () => void, current: () => boolean) => void,
) {
  if (!root) return
  const draft = briefDrafts.get(root)
  if (!draft?.dirty) return
  if (window.confirm('切换项目前保存项目说明？')) {
    const facts = draft.value.facts.filter((row) => row.label.trim() || row.value.trim())
    if (facts.some((row) => !row.label.trim() || !row.value.trim()))
      throw Error('请补全说明行或删除后再保存')
    if (!confirmEmptyBrief(draft, facts)) throw Error('已取消切换')
    const snapshot = await window.cclinkStudio.workspaceState.saveBrief({
      workspacePath: root,
      brief: { ...draft.value, facts },
      expectedGitMode: draft.expectedGitMode,
      revision: draft.revision,
      tracked: draft.tracked,
    })
    finishBriefSave(root, draft, snapshot)
    if (briefDrafts.get(root)?.dirty) throw Error('项目说明有新的修改，已取消切换')
  } else if (window.confirm('放弃未保存的项目说明并切换？')) {
    const discard = () => setBriefDraft(root, null)
    if (defer) defer(discard, () => briefDrafts.get(root) === draft)
    else discard()
  } else throw Error('已取消切换')
}

// Git stderr and filesystem errors can contain credentials or arbitrary file contents.
const publicSaveReasons = new Set([
  '项目说明存储方式已变更，请重新加载并确认同步方式后保存',
  '原说明不可写或已变更，请重新加载',
  '仓库忽略规则未排除项目说明，尚未保存',
  '项目说明目录不可用',
  '项目路径含换行符，无法写入 Git 忽略规则',
  '未检测到 Git，请先安装 Git',
  'Git 操作超时，请检查网络后重试',
  'Git 认证失败，请检查账号、Token 或 SSH 权限',
  '无法连接远程仓库，请检查网络后重试',
  '工作区路径必须是绝对路径',
  '工作区路径不在用户主目录下',
  '工作区路径不是目录',
])
export function briefSaveErrorMessage(error: unknown): string {
  const reason = (error instanceof Error ? error.message : '').replace(
    /^Error invoking remote method '[^']+': (?:(?:Error|GitBackupError): )?/,
    '',
  )
  return publicSaveReasons.has(reason)
    ? reason
    : '保存失败，请检查 Git 状态、写入权限或外部修改后重试。'
}
