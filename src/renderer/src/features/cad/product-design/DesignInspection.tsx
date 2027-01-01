import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { AssemblyInstance } from '@shared/cad/product-design/assembly'
import type { DesignGeometry, FitAxis } from '@shared/cad/speaker-fit'
import { remoteViewOnly } from '@shared/project-view'
import type { Tab } from '../../../types'
import { useTabStore } from '../../../stores/tab-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { base64ToArrayBuffer } from '../../../components/workbench/three-stage'
import { updateDirectoryTab } from '../../agent-conversations/directory-capability'
import { projectCurrent } from '../../remote-session/project-session-port'
import { useAssemblyView, type Point } from './assembly-view'
import { AssemblyControls } from './ProductAssembly'
import { VersionControls } from './VersionControls'
import { PartViewer } from './PartEdit'
import { emptyFixture } from './SpeakerFitPanel'
import { absoluteDesignPath, useDesignKey, useDesignRead } from './design-reader'

// The sidebar follows the exact assembly on screen, including an explicitly
// stale one. Never request a second, potentially different manifest for it.
type Display = { key: string; scope: string; items: AssemblyInstance[]; title: string }
const useDisplayed = create<{ current?: Display }>(() => ({}))
export function InspectionAssembly({ project }: { project: RemoteWorkspaceRef }) {
  const key = useDesignKey(project)
  const active = useTabStore((s) => s.activeTabId)
  const display = useDisplayed((s) => s.current)
  if (!display || display.key !== key + active) return null
  return (
    <div className="assembly-sidebar">
      <AssemblyControls path={display.scope} items={display.items} title={display.title} />
    </div>
  )
}
export function RefreshDesign({
  read,
}: {
  read: Pick<ReturnType<typeof useDesignRead>, 'pending' | 'stale' | 'notice' | 'refresh'>
}) {
  return (
    <div>
      <button onClick={read.refresh}>{read.pending ? '正在核对…' : '刷新'}</button>
      {read.notice && (
        <span role="status">
          {read.stale ? '上次完整结果已过期 · ' : ''}
          {read.notice}
        </span>
      )}
    </div>
  )
}
type Props = { project: RemoteWorkspaceRef; dir: string; tab: Tab }
export function DesignInspection({ project, dir, tab }: Props) {
  const version = tab.designView?.version
  const raw = /\.ste?p$/i.test(dir)
  const path = dir + '/design.json'
  const key = useDesignKey(project) + tab.id
  const read = useDesignRead(
    project,
    raw ? { kind: 'inspectAssembly', path: dir } : { kind: 'readDesign', path, view: { version } },
  )
  const doc = read.value?.kind === 'readDesign' ? read.value : undefined
  const display = useMemo(() => {
    const data = read.value
    if (data?.kind === 'readDesign')
      return {
        geometry: data.geometry,
        items: data.document.assembly,
        scope: JSON.stringify([key, dir, data.hash]),
      }
    if (data?.kind !== 'inspectAssembly') return
    const name = dir.slice(absoluteDesignPath(project, '').length)
    const items =
      data.parts.length > 1
        ? data.parts.map(
            (_, solid): AssemblyInstance => ({
              path: name,
              solid,
              hash: data.hash,
              rotation: [0, 0, 0],
              offset: [0, 0, 0],
              role: solid ? 'display' : 'target',
            }),
          )
        : undefined
    return {
      scope: JSON.stringify([key, dir, data.hash]),
      items,
      geometry: { path: name, hash: data.hash, target: data.parts[0], instances: data.parts },
    }
  }, [read.value, key, dir])
  useLayoutEffect(() => {
    if (!display?.items) return
    const current = { key, scope: display.scope, items: display.items, title: tab.title }
    useDisplayed.setState({ current })
    return () => {
      if (useDisplayed.getState().current === current) useDisplayed.setState({ current: undefined })
    }
  }, [display, key, tab.title])
  function patch(change: Tab['designView']) {
    const current = useTabStore.getState().getActiveTab()
    if (current?.id === tab.id)
      updateDirectoryTab(tab.id, { designView: { ...current.designView, ...change } })
  }
  return (
    <div className="design-view">
      <div className="part-edit-top">
        <div className="part-edit-bar">
          <strong>{doc?.document.title ?? tab.title}</strong> {remoteViewOnly}
          <RefreshDesign read={read} />
        </div>
        {doc && (
          <VersionControls
            readOnly
            root={project.path}
            path={path}
            hash={doc.hash}
            doc={doc.document}
            picked={null}
            disabled
            current={version}
            review={(file) => patch({ version: file || undefined })}
            section={tab.designView?.section}
            show={(section) => patch({ section })}
            reload={read.refresh}
          />
        )}
        {version && !doc && (
          <button onClick={() => patch({ version: undefined })}>返回工作副本</button>
        )}
        {display?.geometry ? (
          <Model
            key={display.scope + display.geometry.hash}
            raw={raw}
            project={project}
            geometry={display.geometry}
            items={display.items}
            scope={display.scope}
            stale={!!read.stale}
          />
        ) : (
          <p className="history-empty">
            {doc?.modelError ?? (read.pending ? '正在读取设计…' : '')}
          </p>
        )}
      </div>
    </div>
  )
}

function Model({
  raw,
  project,
  geometry,
  scope,
  items,
  stale,
}: {
  raw: boolean
  project: RemoteWorkspaceRef
  geometry: DesignGeometry
  scope: string
  items?: AssemblyInstance[]
  stale: boolean
}) {
  const target = items?.findIndex((i) => i.role === 'target') ?? -1
  const view = useAssemblyView(scope, target)
  const placement = raw || view.selected !== target ? items?.[view.selected] : undefined
  const selected = placement ? geometry.instances[view.selected] : geometry.target
  const model = placement ?? geometry
  const pickedIndex = useRef(view.selected)
  const [point, pick] = useState<Point | null>(null)
  const [axis, choose] = useState<FitAxis>('+Z')
  const [result, show] = useState('')
  const cancel = useRef<() => void>(() => {})
  const { current, meshes } = useMemo(
    () => ({
      current: base64ToArrayBuffer(geometry.target.stl),
      meshes: items?.map((item, i) => ({
        ...item,
        size: geometry.instances[i].size,
        buffer: base64ToArrayBuffer(geometry.instances[i].stl),
      })),
    }),
    [geometry, items],
  )
  useLayoutEffect(() => {
    if (
      view.selected !== pickedIndex.current ||
      view.exploded ||
      stale ||
      view.hidden.includes(view.selected)
    )
      pick(null)
    show('')
    return () => cancel.current()
  }, [view.exploded, view.selected, view.hidden, stale])
  const measure = async () => {
    if (!point || stale) return
    cancel.current()
    const generation = useWorkspaceStore.getState().generation
    const id = crypto.randomUUID()
    const current = projectCurrent(project)
    const scope = { ref: project, generation, id }
    let live = true
    cancel.current = () => {
      live = false
      void window.cclinkStudio.cad
        .designStep({ ...scope, action: { kind: 'cancel' } })
        .catch(() => {})
    }
    show('正在测量…')
    try {
      const r = await window.cclinkStudio.cad.designStep({
        ...scope,
        action: {
          kind: 'measure',
          path: absoluteDesignPath(project, model.path),
          expectedHash: model.hash,
          placement,
          point: [point.x, point.y, point.z],
          axis,
        },
      })
      if (!live || !current()) return
      if (!r.success) throw Error(r.error)
      if (r.data.kind !== 'measure' || r.data.input !== model.hash)
        throw Error('模型已变化，请刷新')
      show(
        r.data.sections
          .map(
            ([a, b]) =>
              a.toFixed(2) +
              ' 至 ' +
              b.toFixed(2) +
              ' mm（厚 ' +
              Math.abs(b - a).toFixed(2) +
              ' mm）',
          )
          .join('、') || '此方向没有实体区间',
      )
    } catch (e) {
      if (live && current()) show(String(e))
    } finally {
      if (live) cancel.current = () => {}
    }
  }
  function select(p: Point | null) {
    cancel.current()
    show('')
    pick(p)
  }
  return (
    <>
      <div className="part-edit-bar">
        <span>
          {model.path.split('/').pop()} · {selected.size.map((x) => +x.toFixed(2)).join(' × ')} mm
        </span>
        {point ? (
          <span>点选 ({[point.x, point.y, point.z].map((x) => x.toFixed(2)).join(', ')}) mm</span>
        ) : (
          <small>{view.exploded ? '返回装配视图后选点测量' : '单击零件表面选点测量'}</small>
        )}
        <select
          aria-label="测量方向"
          value={axis}
          onChange={(e) => {
            select(point)
            choose(e.target.value as FitAxis)
          }}
        >
          {['+X', '-X', '+Y', '-Y', '+Z', '-Z'].map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <button disabled={!point || stale} onClick={() => void measure()}>
          测量实体区间
        </button>
        {point && <button onClick={() => select(null)}>清除</button>}
        <span role="status">{result}</span>
      </div>
      <div className="part-edit-stage">
        <div className="part-edit-canvas">
          <PartViewer
            key={view.exploded ? 'exploded' : view.isolate ? 'isolate' + view.selected : 'assembly'}
            fixture={emptyFixture}
            current={current}
            ghost={null}
            solidBefore={null}
            picked={point}
            onPick={select}
            layer={
              meshes
                ? {
                    ...view,
                    meshes,
                    onSelect: (index, p) => {
                      pickedIndex.current = index
                      if (!view.exploded && !stale) select(p)
                      if (index !== view.selected) view.update({ selected: index })
                    },
                  }
                : undefined
            }
          />
        </div>
      </div>
    </>
  )
}
