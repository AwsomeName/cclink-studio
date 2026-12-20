import { useEffect } from 'react'
import { create } from 'zustand'
import type { MemoryView, MemoryRequest } from '@shared/workspace-memory'

interface Projection {
  root: string
  data?: MemoryView
  busy: boolean
  notice: string
}
export const useMemory = create<Projection>(() => ({ root: '', busy: false, notice: '' }))
let generation = 0
export async function sendMemory(root: string, request: MemoryRequest) {
  const token = generation
  const current = () => token === generation && useMemory.getState().root === root
  if (!current()) return false
  const ai = request.action === 'refresh' || request.action === 'check'
  if (ai && useMemory.getState().busy) return false
  if (ai) useMemory.setState({ busy: true })
  try {
    const data = await window.cclinkStudio.workspaceState.memory(root, request)
    if (!current()) return false
    const old = useMemory.getState().data
    if (old && data.revision < old.revision) return false
    const notice =
      data.error ??
      (request.action === 'check' && old?.updated === data.updated
        ? useMemory.getState().notice
        : '')
    if (request.action === 'check' && !data.check && old?.check) data.check = old.check
    useMemory.setState({ data, notice })
    return !data.error
  } catch {
    if (current())
      useMemory.setState({ notice: '操作失败，请检查项目权限或重新打开编辑器后重试。' })
    return false
  } finally {
    if (ai && current()) useMemory.setState({ busy: false })
  }
}

export function useWorkspaceMemory(root: string) {
  useEffect(() => {
    if (!root) return
    generation++
    useMemory.setState({ root, data: undefined, busy: false, notice: '' })
    const check = () => {
      if (useMemory.getState().data?.enabled) void sendMemory(root, { action: 'check' })
    }
    void sendMemory(root, { action: 'read' }).then((ok) => {
      if (ok) check()
    })
    const timer = setInterval(check, 30000)
    return () => {
      generation++
      clearInterval(timer)
      useMemory.setState({ root: '', data: undefined, busy: false, notice: '' })
      void window.cclinkStudio.workspaceState
        .memory(root, { action: 'stop' })
        .catch(() => undefined)
    }
  }, [root])
}
