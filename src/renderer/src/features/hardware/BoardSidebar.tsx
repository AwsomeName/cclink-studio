import { useEffect, useState } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useHardwareStore } from '../../stores/hardware-store'
import { HardwareProductionSection } from '../../components/sidebar/HardwareProductionSection'
import { HistoryList } from '../writing/WritingSidebar'
import { openDirectory } from '../agent-conversations/directory-capability'
import './boards.css'

export function checkBoard(root: string, dir: string) {
  if (openDirectory(root, dir, 'production-board'))
    void useHardwareStore.getState().writeProductionReportMarkdown(dir)
}
export function BoardSidebar({ root, workspaceRef }: { root: string; workspaceRef: WorkspaceRef }) {
  const [dirs, setDirs] = useState<string[]>([])
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const active = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId && t.type === 'production-board')?.filePath,
  )
  const saving = useHardwareStore((s) => s.savingReport)
  useEffect(() => {
    let live = true
    void window.cclinkStudio.hardware
      .scanWorkspace(root)
      .then(({ artifacts }) => {
        if (!live) return
        const found = new Set(
          artifacts
            .filter((a) =>
              ['pcb-source', 'bom', 'centroid', 'gerber-package', 'schematic'].includes(a.type),
            )
            .map((a) => a.path.slice(0, a.path.lastIndexOf('/'))),
        )
        setDirs([...found].sort())
        setError('')
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
    return () => {
      live = false
    }
  }, [root, refresh])
  const dir = active ?? dirs[0] ?? root
  return (
    <section className="writing-sidebar board-sidebar">
      <div className="sidebar-header">
        板子目录<button onClick={() => setRefresh((n) => n + 1)}>刷新</button>
      </div>
      {error && <small role="alert">{error}</small>}
      {[...new Set([...dirs, dir])].map((path) => (
        <button
          className={path === dir ? 'current' : ''}
          key={path}
          onClick={() => openDirectory(root, path, 'production-board')}
        >
          {path.slice(root.length + 1) || root.split('/').pop()}
        </button>
      ))}
      <div className="writing-actions">
        <button className="primary" disabled={saving} onClick={() => checkBoard(root, dir)}>
          {saving ? '检查中…' : '检查生产资料'}
        </button>
      </div>
      <HardwareProductionSection
        workspaceRef={workspaceRef}
        workspacePath={dir}
        alwaysVisible
        defaultExpanded
      />
      <HistoryList root={root} mode="board-check" />
    </section>
  )
}
