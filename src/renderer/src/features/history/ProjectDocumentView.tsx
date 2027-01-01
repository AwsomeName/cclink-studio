import { useEffect, useState } from 'react'
import { isProjectAffairPath } from '@shared/project-affair/project-affair'
import { NewProjectAffairForm, ProjectAffairView } from '../project-affair/ProjectAffairView'
import type { HistorySnapshotDto } from '@shared/ipc/history'
import type { Tab } from '../../types'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { HistoricalWork } from '../writing/HistoricalWork'
import { usePublishingAffair } from './use-publishing-affair'
import './history.css'

export function ProjectDocumentView({ tab }: { tab: Tab }) {
  if (tab.filePath && isProjectAffairPath(tab.filePath))
    return <ProjectAffairView key={tab.id} tab={tab} path={tab.filePath} />
  if (!tab.filePath)
    return tab.affairDraft?.kind === 'affair' ? (
      <NewProjectAffairForm tab={tab} abilityOptions={() => null} />
    ) : (
      <p>请在左侧选择能力，直接打开项目文件。</p>
    )
  return <HistoryFile key={tab.filePath} path={tab.filePath} />
}
function HistoryFile({ path }: { path: string }) {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const [snapshot, setSnapshot] = useState<HistorySnapshotDto>()
  const [raw, setRaw] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const load = async () => {
      const result = await window.cclinkStudio.historyFiles.read({ path })
      const file = await window.cclinkStudio.fs.readTextDocument(path)
      if (!live) return
      if (result.success && result.data.hash === file.hash) setSnapshot(result.data)
      else if (result.success) setError('文件已变化，请重新打开核对')
      setRaw(file.content)
    }
    void load().catch((e) => {
      if (live) setError(String(e))
    })
    return () => {
      live = false
    }
  }, [path])
  const publishing = usePublishingAffair(
    path,
    ref,
    snapshot?.document?.properties.mode === 'publishing',
  )
  if (error) return <p role="alert">{error}</p>
  return (
    <HistoricalWork
      path={path}
      hash={snapshot?.hash ?? ''}
      raw={raw}
      document={snapshot?.document ?? null}
      affair={publishing.affair}
      issue={publishing.error}
    />
  )
}
