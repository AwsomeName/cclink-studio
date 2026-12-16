import { cablePath } from '@shared/cad/hinge-cable'
import { hingeAxis } from '@shared/cad/hinge'
import { gitStep } from './git-step'
import { useSpeakerFit, emptyFixture, type Fixture } from './SpeakerFitPanel'
import { makeSpeaker, cutPlane, wireSection } from './speaker-scene'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  cadScriptRevision,
  cadScriptVersionLabel,
  type CadScriptRevision,
} from '@shared/cad/cad-script'
import type { WorkTaskGitResult } from '@shared/ipc/work-task'
import type { WorkTaskStatus } from '@shared/work-task/work-task-file'
import { useAgentStore } from '../../stores'
import { useToastStore } from '../../components/common/Toast'
import {
  base64ToArrayBuffer,
  createThreeStage,
  disposeObject,
  parseStl,
} from '../../components/workbench/three-stage'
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
    stl: stl && stl.encoding !== 'utf-8' ? base64ToArrayBuffer(stl.content) : null,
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
                stl: baseline.data.stlBase64 ? base64ToArrayBuffer(baseline.data.stlBase64) : null,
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
  hash,
  records,
  status,
  partDir,
}: {
  state: PartEditState
  taskPath: string
  title: string
  hash: string
  records: { text: string }[]
  status: WorkTaskStatus
  partDir: string
}): React.ReactElement {
  const [view, setView] = useState<View>('overlay')
  const [picked, setPicked] = useState<Vec | null>(null)
  const toast = useToastStore((s) => s.show)
  const [fitOpen, setFitOpen] = useState(false)
  const speaker = useSpeakerFit({
    taskPath,
    title,
    hash,
    records,
    picked,
    partPath: partDir,
    disabled: status === 'running' || status === 'dropped',
  })
  const fixture = fitOpen ? speaker.fixture : emptyFixture
  const before = state.before
  const after = state.after
  const generated = partGenerated(state)
  const effectiveView: View = fitOpen || !generated ? 'after' : view
  const beforeSize = size(before?.revision)
  const afterSize = size(after?.revision)

  const tellAgent = async (): Promise<void> => {
    if (!picked) return
    try {
      const conversationId = await showWorkTaskConversation(taskPath, title, { create: true })
      if (!conversationId) throw new Error('没有找到这件工作的会话')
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
        {after?.revision && <strong>{cadScriptVersionLabel(after.revision)}</strong>}
        <button
          type="button"
          aria-pressed={fitOpen}
          className={fitOpen ? 'primary' : ''}
          onClick={() => setFitOpen(!fitOpen)}
        >
          {fitOpen ? '收起试配' : '测量 · 喇叭安装'}
        </button>
        {generated && !fitOpen && (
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
      <div className="part-edit-stage">
        <div className="part-edit-canvas">
          {state.error ? (
            <p className="work-task-empty">读取零件失败：{state.error}</p>
          ) : !after?.stl && !before?.stl ? (
            <p className="work-task-empty">
              这个零件目录还没有 model.stl 预览；Agent 第一次生成后这里显示 3D 外形。
            </p>
          ) : (
            <PartViewer
              fixture={fixture}
              current={
                fixture.candidate ?? (effectiveView === 'before' ? null : (after?.stl ?? null))
              }
              ghost={
                fixture.candidate && fixture.overlay
                  ? after?.stl
                  : effectiveView === 'after'
                    ? null
                    : effectiveView === 'before'
                      ? null
                      : before?.stl
              }
              solidBefore={effectiveView === 'before' ? (before?.stl ?? null) : null}
              picked={picked}
              onPick={setPicked}
            />
          )}
          {generated && !fitOpen && beforeSize && afterSize && (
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
          {fitOpen && (
            <div className="part-edit-legend">
              <span>
                {fixture.sweep
                  ? (fixture.sweep.trialMesh ? fixture.sweep.scope?.file + ' · ' : '镜腿开合 · ') +
                    Number(fixture.pose.angle.toFixed(2)) +
                    '°'
                  : fixture.draftCable
                    ? '软线路径预览 · 尚未复核'
                    : fixture.candidate
                      ? '开槽候选 · 仅供试配'
                      : '工作件'}
              </span>
            </div>
          )}
        </div>
        {fitOpen && speaker.panel}
      </div>
    </div>
  )
}

function meshFrom(buffer: ArrayBuffer, material: THREE.Material): THREE.Mesh {
  return new THREE.Mesh(parseStl(buffer), material)
}

/**
 * Part coordinates stay the file's own (mm, Z up): the group only turns Z-up into three.js Y-up
 * and is never scaled, so a picked point is exactly where the script's EdgeFinder will look.
 */
function PartViewer({
  fixture,
  current,
  ghost,
  solidBefore,
  picked,
  onPick,
}: {
  fixture: Fixture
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
    renderer: THREE.WebGLRenderer
    fitted: boolean
  } | null>(null)
  const pickingRef = useRef(fixture.picking)
  pickingRef.current = fixture.picking
  const frameMesh = useRef<THREE.Mesh | null>(null)
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const stage = createThreeStage(container, { fov: 40, near: 0.1, far: 100_000 })
    const { scene, camera, renderer, controls } = stage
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
    sceneRef.current = { scene, part, camera, controls, marker, renderer, fitted: false }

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
      const picking = pickingRef.current
      const fixed = picking?.end === 'fixed'
      const targets = fixed
        ? frameMesh.current
          ? [frameMesh.current]
          : []
        : part.children.filter((child) => child !== marker && child.userData.pickable === true)
      const hit = raycaster
        .intersectObjects(targets, false)
        .find((h) => renderer.clippingPlanes.every((p) => p.distanceToPoint(h.point) >= 0))
      if (!hit) return
      const local = (fixed ? hit.object : part).worldToLocal(hit.point.clone())
      if (picking) {
        picking.apply(local.toArray())
        return
      }
      onPickRef.current({ x: local.x, y: local.y, z: local.z })
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)

    return () => {
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointerup', onUp)
      stage.dispose()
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
        disposeObject(child)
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
        const aspect = Math.min(1, Math.max(0.4, camera.aspect))
        const distance =
          (sphere.radius / Math.sin(Math.atan(Math.tan((camera.fov * Math.PI) / 360) * aspect))) *
          1.12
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
    const view = sceneRef.current
    if (!view || !fixture.lid) return
    const lid = meshFrom(
      fixture.lid,
      new THREE.MeshStandardMaterial({
        color: 0xb69dfc,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    )
    lid.renderOrder = 4
    view.part.add(lid)
    return () => {
      view.part.remove(lid)
      disposeObject(lid)
    }
  }, [fixture.lid, current, ghost, solidBefore])
  const sweep = fixture.sweep
  const rig = sweep ?? fixture.reference
  const pose = fixture.pose
  useEffect(() => {
    const view = sceneRef.current
    if (!view || !rig) return
    const { scene, part, controls, camera } = view
    const fixed = new THREE.Group()
    fixed.rotation.x = -Math.PI / 2
    const mesh = meshFrom(
      rig.mesh,
      new THREE.MeshStandardMaterial({
        color: 0x9eabb6,
        transparent: true,
        opacity: 0.58,
        side: THREE.DoubleSide,
      }),
    )
    const a = new THREE.Vector3(...rig.hinge.from)
    const axis = new THREE.Vector3(...hingeAxis(rig.hinge))
    const bounds = new THREE.Box3().setFromObject(mesh)
    const length = Math.max(6, bounds.getSize(new THREE.Vector3()).length() * 0.12)
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        a.clone().addScaledVector(axis, -length),
        a.clone().addScaledVector(axis, length),
      ]),
      new THREE.LineBasicMaterial({ color: 0xffbd40, depthTest: false }),
    )
    line.renderOrder = 11
    frameMesh.current = mesh
    fixed.add(mesh, line)
    scene.add(fixed)
    const oldTarget = controls.target.clone(),
      oldPosition = camera.position.clone()
    const box = new THREE.Box3().setFromObject(fixed).union(new THREE.Box3().setFromObject(part))
    const movingBox = new THREE.Box3().setFromObject(part)
    const pivot = a.clone().applyQuaternion(fixed.quaternion)
    const worldAxis = axis.clone().applyQuaternion(fixed.quaternion)
    for (let i = 1; i <= 12; i++) {
      const turn = new THREE.Matrix4()
        .makeTranslation(...pivot.toArray())
        .multiply(
          new THREE.Matrix4().makeRotationAxis(worldAxis, (rig.hinge.angle * Math.PI * i) / 2160),
        )
        .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z))
      box.union(movingBox.clone().applyMatrix4(turn))
    }
    // Fit to the working length of the cable, not an entire frame hundreds of mm wide.
    const lead = sweep?.hinge.cable
    if (lead && sweep) {
      box.makeEmpty()
      for (let i = 0; i <= 16; i++) {
        const cable = cablePath(sweep.hinge, lead, (sweep.hinge.angle * i) / 16)
        for (let j = 0; j <= 8; j++)
          box.expandByPoint(new THREE.Vector3(...cable.at(j / 8)).applyQuaternion(fixed.quaternion))
      }
      box.expandByScalar(Math.max(lead.diameter, lead.length * 0.08))
    }
    const center = box.getCenter(new THREE.Vector3())
    const dist =
      box.getBoundingSphere(new THREE.Sphere()).radius /
      Math.sin(Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.min(camera.aspect, 1)))
    camera.position
      .copy(oldPosition)
      .sub(oldTarget)
      .normalize()
      .multiplyScalar(dist * 1.12)
      .add(center)
    controls.target.copy(center)
    controls.update()
    return () => {
      frameMesh.current = null
      scene.remove(fixed)
      disposeObject(fixed)
      controls.target.copy(oldTarget)
      camera.position.copy(oldPosition)
      controls.update()
    }
  }, [rig])
  useEffect(() => {
    const view = sceneRef.current
    if (!view) return
    const part = view.part
    part.position.set(0, 0, 0)
    part.rotation.set(-Math.PI / 2, 0, 0)
    if (!sweep) return
    const pivot = new THREE.Vector3(...sweep.hinge.from)
    const world = pivot.clone().applyQuaternion(part.quaternion)
    part.rotateOnAxis(new THREE.Vector3(...hingeAxis(sweep.hinge)), (pose.angle * Math.PI) / 180)
    part.position.copy(world.sub(pivot.applyQuaternion(part.quaternion)))
    part.updateMatrixWorld(true)
    if (!pose.point) return
    const point = new THREE.Mesh(
      new THREE.SphereGeometry(0.65, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xff3d45, depthTest: false, transparent: true }),
    )
    point.position.set(...pose.point).applyAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
    point.renderOrder = 12
    view.scene.add(point)
    return () => {
      view.scene.remove(point)
      disposeObject(point)
    }
  }, [sweep, pose.angle, pose.point])
  useEffect(() => {
    const view = sceneRef.current
    const hinge = sweep?.hinge ?? fixture.draftCable
    const c = hinge?.cable
    if (!view || !hinge || !c) return
    const cable = new THREE.Group()
    cable.rotation.x = -Math.PI / 2
    const path = cablePath(hinge, c, sweep ? pose.angle : 0)
    const active =
      sweep?.report.cable?.bands.filter((b) => (pose.angle - b.from) * (pose.angle - b.to) <= 0) ??
      []
    const color =
      !path.valid || !sweep
        ? 0x999999
        : path.d > c.length || active.some((b) => b.issue === 'pinch' || b.issue === 'rub')
          ? 0xf74c57
          : active.length
            ? 0xffad3e
            : 0x26d8ba
    if (path.d > 1e-6) {
      class Lead extends THREE.Curve<THREE.Vector3> {
        constructor() {
          super()
        }
        getPoint(t: number, target = new THREE.Vector3()) {
          return target.set(...path.at(t))
        }
      }
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(new Lead(), 48, c.diameter / 2, 12, false),
        new THREE.MeshBasicMaterial({
          color,
          depthTest: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.95,
        }),
      )
      tube.renderOrder = 9
      cable.add(tube)
    }
    for (const [i, p] of [path.a, path.b].entries()) {
      const anchor = new THREE.Mesh(
        new THREE.SphereGeometry(Math.max(0.22, c.diameter * 0.68), 16, 12),
        new THREE.MeshBasicMaterial({
          color: i ? 0x3887ff : 0xbcc6cf,
          depthTest: false,
          transparent: true,
        }),
      )
      anchor.position.set(...p)
      anchor.renderOrder = 10
      cable.add(anchor)
    }
    view.scene.add(cable)
    return () => {
      view.scene.remove(cable)
      disposeObject(cable)
    }
  }, [sweep, pose.angle, fixture.draftCable])
  const axis = fixture.clip
  const origin = fixture.point
  useEffect(() => {
    const view = sceneRef.current
    if (!view) return
    if (sweep) {
      view.renderer.clippingPlanes = []
      return
    }
    if (axis === 'wire') {
      view.renderer.clippingPlanes = fixture.fit?.wire
        ? [wireSection(fixture.fit, view.camera)]
        : []
    } else view.renderer.clippingPlanes = axis && origin ? [cutPlane(axis, origin)] : []
  }, [axis, origin?.x, origin?.y, origin?.z, fixture.fit, sweep])
  useEffect(() => {
    const view = sceneRef.current
    if (!view || !fixture.fit || !fixture.show) return
    const speaker = makeSpeaker(fixture.fit)
    view.part.add(speaker)
    return () => {
      view.part.remove(speaker)
      disposeObject(speaker)
    }
  }, [fixture.fit, fixture.show, current, ghost, solidBefore])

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
export function partEditSteps(
  status: WorkTaskStatus | null,
  state: PartEditState,
  git?: WorkTaskGitResult,
): PartStep[] {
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
    gitStep(status, git),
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
