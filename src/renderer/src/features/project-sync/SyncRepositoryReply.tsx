import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  useProjectSync,
  verifyProjectLocation,
  openProjectSyncSettings,
} from './project-sync-view-state'
import { CopyRepository } from './SyncRepository'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useDiaryState, verifyDiaryLocation } from '../workspace-open/diary-sync-controller'
import { syncLocation } from '../workspace-open/diary-sync-state'
import { openDiarySync } from '../workspace-open/open-diary-sync'

export function SyncRepositoryReply({
  text,
  workspace,
  conversation,
}: {
  text: string
  workspace: string
  conversation: string
}) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const local = useAgentStore((s) => {
    const runtime = s.conversations[conversation]?.runtime
    return (
      runtime?.location === 'local' &&
      runtime.workspaceRef?.kind === 'local' &&
      workspaceRefKey(runtime.workspaceRef) === workspace
    )
  })
  const personal = useFixedSpacesStore((s) => s.spaces?.personal)
  const path = local && ref.kind === 'local' && workspaceRefKey(ref) === workspace ? ref.path : null
  const diary = !!path && personal?.workspacePath === path
  const { status, readError, busy } = useDiaryState(diary ? path : null)
  const project = useProjectSync(diary ? null : path)
  const url = diary ? status?.snapshot?.remoteUrl : project.snapshot?.remoteUrl
  const issue = diary ? status?.originIssue : project.preview?.originIssue
  if (
    !path ||
    !url ||
    project.snapshot?.pendingRemoteUrl ||
    (diary &&
      (!personal?.diaryRootConfirmed ||
        readError ||
        status?.unavailable ||
        status?.snapshot?.pendingRemoteUrl))
  )
    return null
  const address = syncLocation(url).address
  const at = text.indexOf(address)
  if (
    !address ||
    at < 0 ||
    /[a-z0-9./_%+-]/i.test(text[at + address.length] ?? '') ||
    /[a-z0-9./_%+-]/i.test(text[at - 1] ?? '')
  )
    return null
  return (
    <div className="ds-repo-actions">
      {!busy && !project.busy && !issue && (
        <CopyRepository
          key={address}
          address={address}
          verify={() => (diary ? verifyDiaryLocation : verifyProjectLocation)(path, address)}
        />
      )}
      <button
        type="button"
        className="project-sync-link"
        onClick={() => (diary ? openDiarySync(ref) : openProjectSyncSettings(ref))}
      >
        {issue ? '核对同步位置' : '打开同步页'}
      </button>
    </div>
  )
}
