import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { AssemblyInstance } from '@shared/work-task/work-task-file'
import { base64ToArrayBuffer } from '../../components/workbench/three-stage'

export type Point = { x: number; y: number; z: number }
export interface AssemblyMesh extends AssemblyInstance {
  buffer: ArrayBuffer
  size: number[]
}
export interface AssemblyLayer {
  meshes: AssemblyMesh[]
  selected: number
  hidden: number[]
  isolate: boolean
  exploded: boolean
  onSelect: (index: number, point: Point) => void
  camera?: { position: number[]; target: number[]; near: number; far: number }
  remember?: (value: NonNullable<AssemblyLayer['camera']>) => void
}
type Options = Pick<AssemblyLayer, 'selected' | 'hidden' | 'isolate' | 'exploded' | 'camera'>
const defaults: Options = { selected: -1, hidden: [], isolate: false, exploded: false }
// Only transient view preferences, keyed by the real work tab. No geometry or task facts.
const useViews = create<{ views: Record<string, Options> }>()(() => ({ views: {} }))
export function useAssemblyView(path: string, target: number) {
  const prefs = useViews((s) => s.views[path] ?? defaults)
  const update = (patch: Partial<Options>) =>
    useViews.setState((s) => ({
      views: {
        ...Object.fromEntries(
          Object.entries(s.views)
            .filter(([k]) => k !== path)
            .slice(-31),
        ),
        [path]: { ...(s.views[path] ?? defaults), ...patch },
      },
    }))
  return { ...prefs, selected: prefs.selected < 0 ? target : prefs.selected, update }
}

// A version can be opened for review and used for the next work at the same time.
// Only share outstanding reads. A later inspection must check the source bytes again.
const reads = new Map<string, ReturnType<typeof window.cclinkStudio.workTask.designStep>>()
function inspect(path: string) {
  const running = reads.get(path)
  if (running) return running
  const request = window.cclinkStudio.workTask
    .designStep({ kind: 'inspectAssembly', path })
    .finally(() => reads.delete(path))
  reads.set(path, request)
  return request
}

export async function inspectFiles(
  root: string,
  paths: string[],
  cancelled: () => boolean,
  wanted?: AssemblyInstance[],
) {
  const all: AssemblyMesh[] = []
  let bytes = 0
  for (const path of new Set(paths)) {
    if (cancelled()) throw Error('已取消')
    const res = await inspect(root.replace(/\/+$/, '') + '/' + path)
    if (!res.success) throw Error(path + ' · ' + res.error)
    const data = res.data
    if (data.kind !== 'inspectAssembly') throw Error('未取得装配')
    data.parts.forEach(({ stl, size }, solid) => {
      if (wanted && !wanted.some((i) => i.path === path && i.solid === solid)) return
      bytes += stl.length
      if (all.length >= 32 || bytes > 90 * 1024 * 1024)
        throw Error('装配过大，请分组选择（最多 32 个实体、约 64 MB 网格）')
      all.push({
        path,
        solid,
        hash: data.hash,
        offset: [0, 0, 0],
        rotation: [0, 0, 0],
        role: all.length ? 'display' : 'target',
        buffer: base64ToArrayBuffer(stl),
        size,
      })
    })
  }
  return all
}

export async function restoreAssembly(
  root: string,
  items: AssemblyInstance[],
  cancelled: () => boolean,
) {
  const all = await inspectFiles(
    root,
    items.map((i) => i.path),
    cancelled,
    items,
  )
  return items.map((item) => {
    const mesh = all.find((m) => m.path === item.path && m.solid === item.solid)
    if (!mesh || mesh.hash !== item.hash) throw Error('装配来源已变化，请重新核对 ' + item.path)
    return { ...mesh, ...item }
  })
}
export function useAssemblyMeshes(root: string, items?: AssemblyInstance[]) {
  const key = JSON.stringify([root, items])
  const [state, setState] = useState<{ key: string; meshes?: AssemblyMesh[]; error?: string }>()
  useEffect(() => {
    if (!items) return
    let cancelled = false
    void restoreAssembly(root, items, () => cancelled).then(
      (meshes) => {
        if (!cancelled) setState({ key, meshes })
      },
      (e) => {
        if (!cancelled) setState({ key, error: String(e) })
      },
    )
    return () => {
      cancelled = true
    }
  }, [key])
  return state?.key === key ? state : undefined
}
