import { companyProductId } from '@shared/backend-hosting'
import { useEffect } from 'react'
import { useTabStore } from '../../stores/tab-store'
export function useBackendTitle(root: string, name?: string) {
  const tab = useTabStore((s) =>
    s.tabs.find(
      (t) =>
        t.type === 'backend-hosting' &&
        !companyProductId(t.hostingTarget) &&
        t.workspaceRef?.kind === 'local' &&
        t.workspaceRef.path === root,
    ),
  )
  useEffect(() => {
    const title = name ? '后端 · ' + name : '后端'
    if (tab && tab.title !== title) useTabStore.getState().updateTabTitle(tab.id, title)
  }, [tab, name])
}
