import { useEffect } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { DiarySetupWizard } from './DiarySetupWizard'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import './fixed-spaces.css'

/** First use before any folder exists: shown over the workbench until the user confirms. */
export function PersonalFirstUseOverlay({
  visible,
}: {
  visible: boolean
}): React.ReactElement | null {
  const busy = useFixedSpacesStore((state) => state.firstUseBusy)
  const setBusy = (firstUseBusy: boolean) => useFixedSpacesStore.setState({ firstUseBusy })
  const open = useFixedSpacesStore((state) => state.firstUse)
  const close = (): void => useFixedSpacesStore.setState({ firstUse: false })
  useFloatingSurfaceRegistration(visible)
  useEscapeDismiss(visible && !busy, close)
  useEffect(() => {
    if (!open) return
    return useWorkspaceStore.subscribe(
      ({ activeWorkspaceRef: next }, { activeWorkspaceRef: previous }) => {
        if (next.kind === 'global' || workspaceRefKey(next) === workspaceRefKey(previous)) return
        // Restoring the project behind WeChat or Settings is not a dismissal.
        const app = useAppPageStore.getState()
        if (app.navigating && app.settingsIntent === 'workbench') return
        const spaces = useFixedSpacesStore.getState().spaces
        if (
          next.kind === 'local' &&
          (next.path === spaces?.personal?.workspacePath ||
            next.path === spaces?.settings?.workspacePath ||
            next.path === spaces?.memory?.workspacePath)
        )
          return
        useFixedSpacesStore.setState({ firstUse: false })
      },
    )
  }, [open])
  if (!open) return null
  return (
    <div
      className="de-overlay"
      style={visible ? undefined : { display: 'none' }}
      role={visible ? 'dialog' : undefined}
      aria-label="设置我的空间"
      aria-busy={busy}
    >
      <button className="de-close" onClick={close} disabled={busy} aria-label="关闭首次使用">
        ×
      </button>
      <DiarySetupWizard onDone={close} onBusy={setBusy} />
    </div>
  )
}
