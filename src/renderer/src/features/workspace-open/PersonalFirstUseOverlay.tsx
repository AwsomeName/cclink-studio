import { useEffect } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { DiarySetupWizard } from './DiarySetupWizard'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import './fixed-spaces.css'

/** First use before any folder exists: shown over the workbench until the user confirms. */
export function PersonalFirstUseOverlay(): React.ReactElement | null {
  const busy = useFixedSpacesStore((state) => state.firstUseBusy)
  const setBusy = (firstUseBusy: boolean) => useFixedSpacesStore.setState({ firstUseBusy })
  const open = useFixedSpacesStore((state) => state.firstUse)
  const close = (): void => useFixedSpacesStore.setState({ firstUse: false })
  const appPage = useAppPageStore((s) => s.page)
  const visible = open && appPage !== 'settings' && appPage !== 'wechat'
  useFloatingSurfaceRegistration(visible)
  useEscapeDismiss(visible && !busy, close)
  useEffect(() => {
    if (!open) return
    return useWorkspaceStore.subscribe(
      ({ activeWorkspaceRef: next }, { activeWorkspaceRef: previous }) => {
        if (next.kind === 'global' || workspaceRefKey(next) === workspaceRefKey(previous)) return
        if (
          next.kind === 'local' &&
          next.path === useFixedSpacesStore.getState().spaces?.personal?.workspacePath
        )
          return
        useFixedSpacesStore.setState({ firstUse: false })
      },
    )
  }, [open])
  if (!open) return null
  return (
    <div className="de-overlay" role="dialog" aria-label="设置我的空间" aria-busy={busy}>
      <button className="de-close" onClick={close} disabled={busy} aria-label="关闭首次使用">
        ×
      </button>
      <DiarySetupWizard onDone={close} onBusy={setBusy} />
    </div>
  )
}
