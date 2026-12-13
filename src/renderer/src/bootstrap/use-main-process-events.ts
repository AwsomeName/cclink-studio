import { useEffect } from 'react'
import { openFileTreeNode } from '../components/sidebar/FileTree'
import { useAndroidStore } from '../stores/android-store'
import { useFsStore } from '../stores/fs-store'
import { useUpdateStore } from '../stores/update-store'

/** 订阅主进程推送事件，并写入 renderer stores。 */
export function useMainProcessEvents(): void {
  useEffect(() => {
    const setStoreInstall = useAndroidStore.getState().setStoreInstall
    const offProgress = window.cclinkStudio.android.onStoreInstallProgress((msg) => {
      setStoreInstall({ phase: 'installing', message: msg })
    })
    return () => {
      offProgress()
    }
  }, [])

  useEffect(() => {
    // The Agent's workbench_open_file / schematic_edit: show the file in Studio's own tab, the
    // same way a click in the file tree does (ADR 0054: nothing opens in an outside program).
    return window.cclinkStudio.eda.onOpenFileRequest((path) => {
      const name = path.slice(path.lastIndexOf('/') + 1)
      const dot = name.lastIndexOf('.')
      openFileTreeNode(
        {
          name,
          path,
          type: 'file',
          extension: dot > 0 ? name.slice(dot).toLowerCase() : undefined,
        },
        useFsStore.getState().workspacePath,
      )
    })
  }, [])

  useEffect(() => {
    const store = useUpdateStore.getState()
    void store.hydrate()
    const offUpdate = window.cclinkStudio.update.onSnapshotChanged((event) => {
      useUpdateStore.getState().setSnapshot(event.snapshot)
    })
    return () => {
      offUpdate()
    }
  }, [])
}
