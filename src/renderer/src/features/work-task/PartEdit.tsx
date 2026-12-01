import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import {
  cadScriptRevision,
  cadScriptVersionLabel,
  type CadScriptRevision,
} from '@shared/cad/cad-script'
import type { WorkTaskStatus } from '@shared/work-task/work-task-file'
import { useAgentStore } from '../../stores'
import { useToastStore } from '../../components/common/Toast'
import { showWorkTaskConversation } from './work-task-actions'

/**
 * 零件修改短工作（W4, ADR 0035）. The part directory on disk is the only fact: 改后 is its
 * current model.stl / revision.json, 改前 is the copy Studio kept before the task's first run.
 * Nothing here holds part or version state.
 */

type Vec = { x: number; y: number; z: number }

export interface PartShape {
  stl: ArrayBuffer | null
  revision: CadScriptRevision | null
}

export interface PartEditState {
  partPath: string | null
  before: PartShape | null
  after: PartShape | null
  error: string | null
}

function toArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}

function parseRevision(text: string | null | undefined): CadScriptRevision | null {
  if (!text) return null
  try {
    const parsed = cadScriptRevision.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

async function readShape(dir: string): Promise<PartShape> {
  const [stl, revision] = await Promise.all([
    window.cclinkStudio.fs.readFile(`${dir}/model.stl`).catch(() => null),
    window.cclinkStudio.fs.readFile(`${dir}/revision.json`).catch(() => null),
  ])
  return {
    stl: stl && stl.encoding !== 'utf-8' ? toArrayBuffer(stl.content) : null,
    revision: revision ? parseRevision(revision.content) : null,
  }
}

/** Loads 改前 / 改后 for the task's part directory; refreshes when the task file changes. */
export function usePartEdit(
  taskPath: string,
  root: string | null,
  partPath: string | null,
  refreshKey: string,
  active: boolean,
): PartEditState {
  const [state, setState] = useState<PartEditState>({
    partPath,
    before: null,
    after: null,
    error: null,
  })
  useEffect(() => {
    if (!active || !root || !partPath) return
    let cancelled = false
    void (async () => {
      try {
        const dir = `${root.replace(/\/+$/, '')}/${partPath}`
        const [after, baseline] = await Promise.all([
          readShape(dir),
          window.cclinkStudio.workTask.partBaseline({ path: taskPath }),
        ])
        const before =
          baseline.success && baseline.data
            ? {
                stl: baseline.data.stlBase64 ? toArrayBuffer(baseline.data.stlBase64) : null,
                revision: parseRevision(baseline.data.revisionJson),
              }
            : null
        if (!cancelled) setState({ partPath, before, after, error: null })
      } catch (error) {
        if (!cancelled)
          setState((current) => ({
            ...current,
            error: error instanceof Error ? error.message : String(error),
          }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active, root, partPath, taskPath, refreshKey])
  return state
}

/** A new shape was generated in this task: 改后 is a different revision from 改前. */
export function partGenerated(state: PartEditState): boolean {
  const after = state.after?.revision
  if (!after) return false
  return after.id !== state.before?.revision?.id
}

function size(revision: CadScriptRevision | null | undefined): Vec | null {
  return revision?.measurements.bounds.size ?? null
}

function mm(value: number): string {
  return Number(value.toFixed(2)).toString()
}

function signed(value: number, digits = 2): string {
  const rounded = Number(value.toFixed(digits))
  return `${rounded > 0 ? '+' : ''}${rounded}`
}

export function formatPartSize(revision: CadScriptRevision | null | undefined): string {
  const s = size(revision)
  return s ? `${mm(s.x)} × ${mm(s.y)} × ${mm(s.z)} mm` : '—'
}

type View = 'after' | 'before' | 'overlay'

export function PartEditTop({
  state,
  taskPath,
  title,
}: {
  state: PartEditState
  taskPath: string
  title: string
}): React.ReactElement {
  const [view, setView] = useState<View>('overlay')
  const [picked, setPicked] = useState<Vec | null>(null)
  const toast = useToastStore((s) => s.show)
  const before = state.before
  const after = state.after
  const generated = partGenerated(state)
  const effectiveView: View = !generated ? 'after' : view
  const beforeSize = size(before?.revision)
  const afterSize = size(after?.revision)

  const tellAgent = async (): Promise<void> => {
    if (!picked) return
    try {
      const conversationId = await showWorkTaskConversation(taskPath, title, { create: true })
      if (!conversationId) throw new Error('没有找到这件短工作的会话')
      const agent = useAgentStore.getState()
      const current = agent.conversations[conversationId]?.input ?? ''
      const text = `点选位置 (${mm(picked.x)}, ${mm(picked.y)}, ${mm(picked.z)}) mm`
      agent.setInput(
        current.trim() ? `${current.trimEnd()}\n${text}：` : `${text}：`,
        conversationId,
      )
      toast('已把点选位置放进右侧输入框，补一句要怎么改再发送', 'info')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  return (
    <div className="part-edit-top">
      <div className="part-edit-bar" role="toolbar" aria-label="零件视图">
        <strong>{after?.revision ? cadScriptVersionLabel(after.revision) : state.partPath}</strong>
        {generated && (
          <span className="part-edit-views" role="radiogroup" aria-label="显示">
            {(
              [
                ['overlay', '叠加对比'],
                ['before', '改前'],
                ['after', '改后'],
              ] as Array<[View, string]>
            ).map(([value, label]) => (
              <button
                type="button"
                key={value}
                role="radio"
                aria-checked={view === value}
                className={view === value ? 'active' : ''}
                onClick={() => setView(value)}
              >
                {label}
              </button>
            ))}
          </span>
        )}
        <span className="part-edit-pick" aria-live="polite">
          {picked ? (
            <>
              点选 ({mm(picked.x)}, {mm(picked.y)}, {mm(picked.z)}) mm
              <button type="button" className="primary" onClick={() => void tellAgent()}>
                告诉 Agent 这里
              </button>
              <button type="button" onClick={() => setPicked(null)}>
                清除
              </button>
            </>
          ) : (
            <small>单击模型表面可点选位置</small>
          )}
        </span>
      </div>
      <div className="part-edit-canvas">
        {state.error ? (
          <p className="work-task-empty">读取零件失败：{state.error}</p>
        ) : !after?.stl && !before?.stl ? (
          <p className="work-task-empty">
            这个零件目录还没有 model.stl 预览；Agent 第一次生成后这里显示 3D 外形。
          </p>
        ) : (
          <PartViewer
            current={effectiveView === 'before' ? null : (after?.stl ?? null)}
            ghost={
              effectiveView === 'after' ? null : effectiveView === 'before' ? null : before?.stl
            }
            solidBefore={effectiveView === 'before' ? (before?.stl ?? null) : null}
            picked={picked}
            onPick={setPicked}
          />
        )}
        {generated && beforeSize && afterSize && (
          <div className="part-edit-badges" aria-label="尺寸变化">
            {(['x', 'y', 'z'] as const).map((axis) => {
              const delta = afterSize[axis] - beforeSize[axis]
              return (
                <span key={axis} className={Math.abs(delta) >= 0.01 ? 'changed' : ''}>
                  {axis.toUpperCase()} {mm(afterSize[axis])}
                  {Math.abs(delta) >= 0.01 && <b> {signed(delta)}</b>}
                </span>
              )
            })}
            <span>
              体积{' '}
              {signed(
                (after!.revision!.measurements.volumeMm3 -
                  before!.revision!.measurements.volumeMm3) /
                  1000,
              )}{' '}
              cm³
            </span>
          </div>
        )}
        {generated && effectiveView === 'overlay' && (
          <div className="part-edit-legend">
            <span className="after">改后</span>
            <span className="before">改前</span>
          </div>
        )}
      </div>
    </div>
  )
}

function meshFrom(buffer: ArrayBuffer, material: THREE.Material): THREE.Mesh {
  const geometry = new STLLoader().parse(buffer)
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
  return new THREE.Mesh(geometry, material)
}

/**
 * Part coordinates stay the file's own (mm, Z up): the group only turns Z-up into three.js Y-up
 * and is never scaled, so a picked point is exactly where the script's EdgeFinder will look.
 */
function PartViewer({
  current,
  ghost,
  solidBefore,
  picked,
  onPick,
}: {
  current: ArrayBuffer | null
  ghost: ArrayBuffer | null | undefined
  solidBefore: ArrayBuffer | null
  picked: Vec | null
  onPick: (point: Vec) => void
}): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<{
    scene: THREE.Scene
    part: THREE.Group
    camera: THREE.PerspectiveCamera
    controls: OrbitControls
    marker: THREE.Mesh
    fitted: boolean
  } | null>(null)
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x1e1e1e)
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100_000)
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    container.appendChild(renderer.domElement)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    scene.add(new THREE.AmbientLight(0xffffff, 1.6))
    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(4, 6, 5)
    camera.add(key)
    scene.add(camera)
    const part = new THREE.Group()
    part.rotation.x = -Math.PI / 2
    scene.add(part)
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(1, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffcc00, depthTest: false }),
    )
    marker.renderOrder = 10
    marker.visible = false
    part.add(marker)
    sceneRef.current = { scene, part, camera, controls, marker, fitted: false }

    const resize = (): void => {
      const { clientWidth: width, clientHeight: height } = container
      if (width <= 0 || height <= 0) return
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height, false)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    resize()

    // A click (not a drag) picks the surface point of 改后 (or 改前 when only it is shown).
    let down: { x: number; y: number } | null = null
    const raycaster = new THREE.Raycaster()
    const onDown = (event: PointerEvent): void => {
      down = { x: event.clientX, y: event.clientY }
    }
    const onUp = (event: PointerEvent): void => {
      if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return
      down = null
      const box = renderer.domElement.getBoundingClientRect()
      raycaster.setFromCamera(
        new THREE.Vector2(
          ((event.clientX - box.left) / box.width) * 2 - 1,
          -((event.clientY - box.top) / box.height) * 2 + 1,
        ),
        camera,
      )
      const targets = part.children.filter(
        (child) => child !== marker && child.userData.pickable === true,
      )
      const hit = raycaster.intersectObjects(targets, false)[0]
      if (!hit) return
      const local = part.worldToLocal(hit.point.clone())
      onPickRef.current({ x: local.x, y: local.y, z: local.z })
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)

    let frame = 0
    const tick = (): void => {
      frame = requestAnimationFrame(tick)
      controls.update()
      renderer.render(scene, camera)
    }
    tick()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointerup', onUp)
      controls.dispose()
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh
        if (!mesh.isMesh && !(object as THREE.LineSegments).isLineSegments) return
        mesh.geometry.dispose()
        for (const material of [mesh.material].flat()) material.dispose()
      })
      renderer.dispose()
      renderer.domElement.remove()
      sceneRef.current = null
    }
  }, [])

  useEffect(() => {
    const view = sceneRef.current
    if (!view) return
    const { part, marker, camera, controls } = view
    for (const child of [...part.children])
      if (child !== marker) {
        part.remove(child)
        const mesh = child as THREE.Mesh | THREE.LineSegments
        mesh.geometry?.dispose()
        for (const material of [mesh.material].flat()) material?.dispose()
      }
    const solid = current ?? solidBefore
    if (solid) {
      const mesh = meshFrom(
        solid,
        new THREE.MeshStandardMaterial({
          color: current ? 0x8dd5ff : 0xffa95c,
          roughness: 0.55,
          metalness: 0.08,
          side: THREE.DoubleSide,
        }),
      )
      mesh.userData.pickable = true
      part.add(mesh)
      // Feature edges keep holes and fillets readable under flat lighting.
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(mesh.geometry, 30),
        new THREE.LineBasicMaterial({ color: 0x1b3a4f }),
      )
      part.add(edges)
    }
    if (ghost) {
      const source = meshFrom(ghost, new THREE.MeshBasicMaterial())
      const mesh = new THREE.LineSegments(
        new THREE.EdgesGeometry(source.geometry, 30),
        new THREE.LineBasicMaterial({
          color: 0xffa95c,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
          // Drawn through the new solid, so a part that grew still shows where it used to end.
          depthTest: false,
        }),
      )
      source.geometry.dispose()
      ;(source.material as THREE.Material).dispose()
      mesh.renderOrder = 5
      part.add(mesh)
    }
    // Fit the camera once, so switching 改前/改后 keeps the viewpoint.
    const box = new THREE.Box3().setFromObject(part)
    if (!box.isEmpty()) {
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      marker.scale.setScalar(Math.max(sphere.radius * 0.025, 0.2))
      if (!view.fitted) {
        const distance = sphere.radius / Math.sin((camera.fov * Math.PI) / 360)
        camera.position.copy(
          sphere.center
            .clone()
            .add(new THREE.Vector3(0.9, 0.7, 1).normalize().multiplyScalar(distance)),
        )
        camera.near = Math.max(distance / 1000, 0.01)
        camera.far = distance * 100
        camera.updateProjectionMatrix()
        controls.target.copy(sphere.center)
        controls.update()
        view.fitted = true
      }
    }
  }, [current, ghost, solidBefore])

  useEffect(() => {
    const marker = sceneRef.current?.marker
    if (!marker) return
    marker.visible = Boolean(picked)
    if (picked) marker.position.set(picked.x, picked.y, picked.z)
  }, [picked])

  return <div ref={containerRef} className="part-edit-viewer" aria-label="零件 3D 视图" />
}

export interface PartStep {
  key: 'start' | 'generate' | 'verify' | 'confirm' | 'commit'
  label: string
  state: 'done' | 'active' | 'failed' | 'pending'
  evidence?: string
}

/** 开始 → 生成 → 核验 → 等你确认 → 提交, each from task status and the part files on disk. */
export function partEditSteps(status: WorkTaskStatus | null, state: PartEditState): PartStep[] {
  const generated = partGenerated(state)
  const measurements = state.after?.revision?.measurements
  const verified = Boolean(generated && measurements?.valid && measurements.solidCount >= 1)
  const started = status !== null && status !== 'draft'
  const finished = status === 'done'
  return [
    {
      key: 'start',
      label: '开始',
      state: started ? 'done' : 'active',
      evidence: started ? undefined : '写好要做什么后点「开始」',
    },
    {
      key: 'generate',
      label: '生成新外形',
      state: generated ? 'done' : status === 'running' ? 'active' : 'pending',
      evidence: generated
        ? `已生成 ${cadScriptVersionLabel(state.after!.revision!)}：${state.after!.revision!.brief.slice(0, 60)}`
        : status === 'running'
          ? 'Agent 正在写建模脚本'
          : status === 'waiting'
            ? 'Agent 这一轮没有生成新外形'
            : undefined,
    },
    {
      key: 'verify',
      label: '核验',
      state: verified ? 'done' : generated ? 'failed' : 'pending',
      evidence: verified
        ? `OpenCascade 实测 ${formatPartSize(state.after?.revision)}，实体有效`
        : generated
          ? '实体无效或为空，不能提交'
          : undefined,
    },
    {
      key: 'confirm',
      label: '等你确认',
      state: finished ? 'done' : status === 'waiting' ? 'active' : 'pending',
      evidence:
        status === 'waiting' && verified ? '在上面叠加对比改前改后，没问题就确认并提交' : undefined,
    },
    { key: 'commit', label: '提交到 Git', state: finished ? 'done' : 'pending' },
  ]
}

export function PartEditSteps<
  S extends {
    key: string
    label: string
    state: PartStep['state']
    evidence?: string
    progress?: number
  },
>({
  steps,
  actions,
  label = '零件修改步骤',
}: {
  steps: S[]
  actions: (key: S['key']) => React.ReactNode
  label?: string
}): React.ReactElement {
  const mark = useCallback(
    (state: PartStep['state']) =>
      state === 'done' ? '✓' : state === 'active' ? '●' : state === 'failed' ? '✕' : '○',
    [],
  )
  return (
    <ol className="work-task-steps" aria-label={label}>
      {steps.map((step) => (
        <li
          key={step.key}
          className={step.state === 'pending' ? '' : step.state}
          aria-current={step.state === 'active' ? 'step' : undefined}
        >
          <span className="work-task-step-mark">{mark(step.state)}</span>
          <span className="work-task-step-label">
            {step.label}
            {step.evidence && <small>{step.evidence}</small>}
            {step.progress !== undefined && (
              <span
                className="work-task-step-progress"
                role="progressbar"
                aria-valuenow={step.progress}
              >
                <i style={{ width: `${Math.min(100, Math.max(0, step.progress))}%` }} />
              </span>
            )}
          </span>
          <span className="work-task-step-actions">{actions(step.key)}</span>
        </li>
      ))}
    </ol>
  )
}
