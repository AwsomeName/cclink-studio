import { create } from 'zustand'
import type { HostJob, TransferRequest, FolderView } from '@shared/ipc/host-transfer'
export type Side = 'left' | 'right'
interface Pane {
  host: string
  endpoint?: string
  path?: string
  arrived?: string
  folder?: FolderView
  selected: string[]
  error?: { message: string; code: string }
}
interface View {
  left: Pane
  right: Pane
  jobs: HostJob[]
  message?: string
  recent: Record<string, string[]>
}
export const useTransfersView = create<View>(() => ({
  left: { host: 'local', selected: [] },
  right: { host: '', selected: [] },
  jobs: [],
  recent: {},
}))
const { setState, getState } = useTransfersView
export const busy = (job: HostJob) =>
  ['queued', 'checking', 'running', 'verifying', 'cancelling'].includes(job.state)
export const pending = (job: HostJob) =>
  !['done', 'partial', 'cancelled', 'skipped'].includes(job.state)
export const percent = (job: HostJob) =>
  job.total
    ? Math.floor((job.offset / job.total) * 100)
    : ['done', 'partial'].includes(job.state)
      ? 100
      : 0
export const parent = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'
export const join = (path: string, name: string) => (path === '/' ? '' : path) + '/' + name
export function browse(side: Side, host: string, path?: string, arrived?: string) {
  setState({ [side]: { host, path, arrived, selected: [] } })
}
export function selectFiles(side: Side, selected: string[]) {
  setState({ [side]: { ...getState()[side], selected } })
}
export async function readFolder(side: Side, name?: string, endpoint = getState()[side].endpoint) {
  const pane = { ...getState()[side], endpoint }
  setState({ [side]: pane })
  const { host, path } = pane
  const request: TransferRequest =
    name && path ? { action: 'mkdir', host, path, name } : { action: 'list', host, path }
  const result = await window.cclinkStudio.hosts
    .transfer(request)
    .catch(() => ({ ok: false as const, message: '读取失败，请检查路径或文件名', code: 'invalid' }))
  if (getState()[side] !== pane) return
  if (!result.ok) {
    if (name) {
      setState({ message: result.message })
      return
    }
    setState({ [side]: { ...pane, error: result, folder: undefined } })
  } else if (result.folder) {
    const { folder } = result
    const recent = getState().recent
    const paths = [folder.path, ...(recent[host] ?? []).filter((s) => s !== folder.path)].slice(
      0,
      5,
    )
    setState({
      [side]: { ...pane, path: folder.path, folder, error: undefined, selected: [] },
      recent: { ...recent, [host]: paths },
      message: undefined,
    })
  }
}
const submitting = new Set<string>()
let revision = 0
let applied = 0
export async function transfer(q: TransferRequest) {
  const key = q.action === 'copy' ? JSON.stringify(q) : undefined
  if (key && submitting.has(key)) return
  if (key) submitting.add(key)
  const token = ++revision
  const result = await window.cclinkStudio.hosts
    .transfer(q)
    .catch(() => ({ ok: false as const, message: '互传服务不可用，请检查主机和路径' }))
  if (key) submitting.delete(key)
  if (token < applied) return
  if (!result.ok) {
    setState({ message: result.message })
    return
  }
  applied = token
  const before = getState().jobs
  if (JSON.stringify(before) !== JSON.stringify(result.jobs)) setState({ jobs: result.jobs })
  if (q.action !== 'status' || result.warning) setState({ message: result.warning })
  for (const job of result.jobs) {
    if (
      !['done', 'partial'].includes(job.state) ||
      !before.some((j) => j.id === job.id && pending(j))
    )
      continue
    const pane = getState()[job.side]
    if (pane.host === job.to && pane.path === parent(job.destination))
      browse(job.side, job.to, pane.path, job.destination)
  }
}
