import { useEffect, useState } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type { WebResourceSnapshot } from '@shared/web-resources/web-resource-types'
import { observeWebResourcesChanged } from '../web-resources/web-resource-events'

export function usePublishingResources(workspaceRef?: WorkspaceRef) {
  const [resources, setResources] = useState<WebResourceSnapshot | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!workspaceRef || workspaceRef.kind !== 'local') return
    let ticket = 0
    const load = async () => {
      const current = ++ticket
      try {
        const result = await window.cclinkStudio.webResources.getSnapshot({ workspaceRef })
        if (current !== ticket) return
        if (!result.success) throw Error(result.error.message)
        setResources(result.data)
        setError('')
      } catch (reason) {
        if (current === ticket) {
          setResources(null)
          setError(String(reason))
        }
      }
    }
    void load()
    const stop = observeWebResourcesChanged(load)
    return () => {
      ticket++
      stop()
    }
  }, [workspaceRef])
  return { resources, error }
}
