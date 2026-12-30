import { useEffect, useState } from 'react'
import type { HubOverview } from '@shared/project-hub'
import type { JournalView } from '@shared/hub-journal'
import type { RollupView, RollupSettings, RollupInput } from '@shared/project-rollup'
import { useEditorStore } from '../../stores/editor-store'
import { saveJournalDocument } from './journal-document'

export type Rollup = ReturnType<typeof useProjectRollup>
function errorMessage(e: unknown) {
  return (
    (e instanceof Error ? e.message : String(e)).replace(
      /^(?:Error invoking remote method ['"][^'"]+['"]:\s*)?(?:Error:\s*)?/,
      '',
    ) || '汇总失败'
  )
}
export function useProjectRollup(source: string, journal?: JournalView, board?: HubOverview) {
  const [reload, setReload] = useState(0)
  const [readError, setReadError] = useState('')
  const [snapshot, setView] = useState<{ source: string; view: RollupView }>()
  const [error, setError] = useState('')
  const [sending, send] = useState(false)
  const path = journal?.markdownPath
  const today = journal?.today
  const view =
    snapshot?.source === source && snapshot.view.date === today ? snapshot.view : undefined
  const run = view?.state.run?.date === today ? view?.state.run : undefined
  const candidate = view?.candidate
  const api = window.cclinkStudio.projectRollup
  useEffect(() => {
    if (!today) return
    let request = 0
    function read(checkReports = false) {
      const id = ++request
      void api
        .getView({ source, checkReports })
        .then((data) => {
          if (id !== request) return
          setReadError('')
          setView({ source, view: data })
          if (path && data.state.written?.date === today && useEditorStore.getState().files[path])
            void useEditorStore
              .getState()
              .checkExternalChange(path)
              .catch(() => {})
        })
        .catch((e: Error) => {
          if (id === request) {
            setReadError(errorMessage(e))
          }
        })
    }
    setError('')
    const off = api.onRollupChanged((change) => {
      if (change.source === source) read()
    })
    read(true)
    return () => {
      request++
      off()
    }
  }, [today, source, path, api, board, reload])
  async function command(fn: () => Promise<unknown>, save = false) {
    send(true)
    setError('')
    try {
      if (
        save &&
        (!(await saveJournalDocument(path)) || !(await saveJournalDocument(journal?.rulesPath)))
      )
        throw Error('请先处理正文或生成规则的保存冲突')
      await fn()
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    } finally {
      send(false)
    }
  }
  return {
    view,
    error: readError || error,
    readError,
    reload: () => setReload((n) => n + 1),
    path,
    busy: sending || (!!run && !run.endedAt),
    start: (kind: RollupInput<'run'>['kind'], projectIds?: string[]) =>
      command(() => api.run({ source, kind, projectIds }), true),
    cancel: () => run && command(() => api.cancel({ source, runId: run.id })),
    archive: () => command(() => api.retryArchive({ source })),
    save: (values: Partial<RollupSettings>) =>
      view &&
      command(() =>
        api.saveSettings({
          source,
          autoEnabled: values.autoEnabled ?? view.settings.autoEnabled,
          preferredEngine: values.preferredEngine ?? view.settings.preferredEngine,
        }),
      ),
    apply: () =>
      candidate &&
      command(
        () => api.apply({ source, candidateId: candidate.id, diffHash: candidate.diffHash }),
        true,
      ),
    discard: () => candidate && command(() => api.discard({ source, candidateId: candidate.id })),
  }
}
