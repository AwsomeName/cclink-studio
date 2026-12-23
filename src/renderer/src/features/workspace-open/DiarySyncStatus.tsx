import { useDiarySyncIndicator } from './diary-sync-controller'
export {
  useDiarySyncIndicator,
  useDiarySyncLabel,
  useDiarySyncRevision,
  useDiarySyncSchedule,
  syncDiarySpace,
  refreshDiarySyncStatus,
  resumeDiarySyncAfterAccountChange,
} from './diary-sync-controller'
export { DiarySyncPage } from './DiarySyncPage'

export function DiarySyncStatus({
  workspacePath,
  onOpenGit,
}: {
  workspacePath: string
  onOpenGit: () => void
}) {
  const { label, paused } = useDiarySyncIndicator(workspacePath)
  return (
    <button
      type="button"
      className={'diary-sync status-bar-item' + (paused ? ' paused' : '')}
      onClick={onOpenGit}
      data-overflow={'同步：' + label}
      aria-label={'同步：' + label}
    >
      <span className="diary-sync-icon" aria-hidden="true">
        {paused ? '⚠' : '↻'}
      </span>
      {label}
    </button>
  )
}
