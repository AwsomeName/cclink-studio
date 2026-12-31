import { CableBench, type BenchControls } from './CableBench'
import type { BenchScope } from '@shared/cad/cable-bench'
import type { SpeakerFit } from '@shared/cad/speaker-fit'
import { useEffect, useState, useRef } from 'react'
import {
  type Hinge,
  hingeSpec,
  motionBlocked,
  type MotionReport,
  type MotionSample,
} from '@shared/cad/hinge'
import { useWorkspaceStore } from '../../../stores'
import {
  CableInputs,
  CableResults,
  cableFields,
  parseCable,
  type CablePicker,
  type CableFields,
} from './CableCheck'
import type { Triple } from '@shared/cad/speaker-fit'
import { StepPicker } from './StepEntry'

type Coord = [string, string, string]
export type HingeFields = {
  cable?: CableFields
  path: string
  from: Coord
  to: Coord
  angle: string
  gap: string
}
export type Sweep = {
  hinge: Hinge
  report: MotionReport
  mesh: ArrayBuffer
  scope?: BenchScope
  trialMesh?: ArrayBuffer
  trialLid?: ArrayBuffer
  trialFit?: SpeakerFit
  source: '试装件' | '镜腿单件' | '工作件' | '开槽候选'
}
export type Pose = { angle: number; point?: MotionSample['point'] }
export function hingeFields(h?: Hinge): HingeFields {
  return {
    cable: h?.cable && cableFields(h.cable),
    path: h?.path ?? '',
    from: h ? (h.from.map(String) as Coord) : ['', '', ''],
    to: h ? (h.to.map(String) as Coord) : ['', '', ''],
    angle: String(h?.angle ?? ''),
    gap: String(h?.gap ?? ''),
  }
}
const num = (s: string) => (s.trim() ? Number(s) : null)
export function parseHinge(f: HingeFields) {
  return {
    ...(f.cable && { cable: parseCable(f.cable) }),
    path: f.path,
    from: f.from.map(num),
    to: f.to.map(num),
    angle: num(f.angle),
    gap: num(f.gap),
  }
}
export function HingeCheck({
  bench,
  value,
  update,
  picked,
  scan,
  picker,
  terminal,
  ask,
  sweep,
  pose,
  setPose,
  busy,
  suspended,
}: {
  bench: BenchControls
  suspended: boolean
  value?: HingeFields
  update: (v?: HingeFields) => void
  picked: { x: number; y: number; z: number } | null
  ask: () => void
  picker: CablePicker
  terminal?: Triple
  scan: (h: Hinge) => void
  sweep: Sweep | null
  pose: Pose
  setPose: (p: Pose) => void
  busy: boolean
}) {
  const root = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const [play, setPlay] = useState(false)
  const direction = useRef(1)
  const h = value && hingeSpec.safeParse(parseHinge(value))
  const base = value && hingeSpec.safeParse(parseHinge({ ...value, cable: undefined }))
  const report = sweep?.report
  const end = sweep?.hinge.angle ?? 0
  useEffect(() => {
    setPlay(false)
    direction.current = 1
  }, [sweep, busy, suspended])
  useEffect(() => {
    if (!play || !end || busy || suspended) return
    const start = performance.now()
    const base = direction.current === 1 ? pose.angle / end : 2 - pose.angle / end
    let id = 0
    function frame(now: number) {
      const phase = base + Math.max(0, now - start) / 3200
      if (phase >= 2) {
        setPlay(false)
        direction.current = 1
        setPose({ angle: 0 })
        return
      }
      direction.current = phase < 1 ? 1 : -1
      setPose({ angle: end * (phase < 1 ? phase : 2 - phase) })
      id = requestAnimationFrame(frame)
    }
    id = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(id)
  }, [play, end, busy, sweep, suspended])
  const jump = (s: Pick<MotionSample, 'angle' | 'point'>) => {
    setPlay(false)
    direction.current = 1
    setPose({ angle: s.angle, point: s.point })
  }
  const chooseEnd = (k: typeof picker.active) => {
    setPlay(false)
    direction.current = 1
    picker.pick(k)
  }
  const xyz = (k: 'from' | 'to', name: string) =>
    value && (
      <div>
        <button
          disabled={!picked}
          onClick={() =>
            picked &&
            update({
              ...value,
              [k]: [picked.x, picked.y, picked.z].map((v) => String(+v.toFixed(5))),
            })
          }
        >
          用点选位置设{name}
        </button>
        <div className="fit-row">
          {value[k].map((n, i) => (
            <label key={i}>
              {name}
              {'XYZ'[i]}
              <input
                type="number"
                step="any"
                value={n}
                onChange={(e) => {
                  const a: Coord = [...value[k]]
                  a[i] = e.target.value
                  update({ ...value, [k]: a })
                }}
              />
            </label>
          ))}
        </div>
      </div>
    )
  const position = (a: number) => (100 * (a - Math.min(0, end))) / Math.abs(end) + '%'
  const first = report?.bands.find((b) => b.status === 'contact')
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={!!value}
          onChange={(e) => update(e.target.checked ? hingeFields() : undefined)}
        />{' '}
        检查镜腿开合
      </label>
      {value && (
        <>
          {root.kind === 'local' && (
            <StepPicker
              root={root.path}
              purpose="frame"
              onSelect={(path) =>
                update({
                  ...value,
                  path,
                  cable: value.cable && { ...value.cable, fixed: ['', '', ''] },
                })
              }
            />
          )}
          <small>{value.path || '选择展开姿态下同坐标的固定镜框单件'} · 只读</small>
          {xyz('from', '轴点A')}
          {xyz('to', '轴点B')}
          <div className="fit-row">
            <label>
              收拢角 °
              <input
                type="number"
                step="any"
                value={value.angle}
                onChange={(e) => update({ ...value, angle: e.target.value })}
              />
            </label>
            <label>
              要求净距
              <input
                type="number"
                step="any"
                value={value.gap}
                onChange={(e) => update({ ...value, gap: e.target.value })}
              />
            </label>
          </div>
          <small>
            展开为 0°，绕 A 到 B 的方向旋转。负角反转，最多 180°。请选择同一铰链轴上的两个点。
          </small>
          <CableInputs
            value={value.cable}
            update={(cable) => update({ ...value, cable })}
            base={base?.success ? base.data : undefined}
            picker={{ ...picker, pick: chooseEnd }}
            terminal={terminal}
          />
          {busy && <small role="status">计算中，请稍候…</small>}
          <button disabled={!h?.success} onClick={() => h?.success && scan(h.data)}>
            {value.cable ? '检查开合与软线' : '只检查镜腿与镜框'}
          </button>
          {!base?.success && <small>请补齐固定件、两个不同轴点、非零角度与净距。</small>}
          <small>
            单件检查无需填喇叭参数。下方配合检查和预览会重算已选活动件。
            {!value.cable && '跨铰链软线未检查。'}
          </small>
          {sweep?.scope && motionBlocked(report) && (
            <small role="alert">几何检查仍有风险，请复核下方开合报告。</small>
          )}
          {(value.cable ||
            bench.history.length > 0 ||
            bench.trials.some((t) => t.fit.hinge?.cable)) && (
            <CableBench
              controls={bench}
              scope={sweep?.scope}
              angle={pose.angle}
              seek={(angle) => {
                setPlay(false)
                setPose({ angle })
              }}
            />
          )}
          {sweep && report && (
            <>
              <p className="motion-summary">
                {sweep.source} · {report.parts.join('、')}
                <br />
                {motionBlocked(report)
                  ? '有风险或待复核，不能按此方案另存'
                  : '所选部件在检查范围内满足净距'}
                <br />
                抽测最近 · {report.worst.part} {report.worst.gap} mm
              </p>
              {suspended && <button onClick={() => jump(report.worst)}>返回开合视图</button>}
              <label>
                折叠角 {+pose.angle.toFixed(2)}°
                <input
                  aria-label="折叠角"
                  type="range"
                  min={Math.min(end, 0)}
                  max={Math.max(end, 0)}
                  step="any"
                  value={pose.angle}
                  onChange={(e) => {
                    setPlay(false)
                    direction.current = 1
                    setPose({ angle: +e.target.value })
                  }}
                />
              </label>
              <div className="motion-track" aria-hidden="true">
                {report.bands.map((b, i) => (
                  <i
                    key={i}
                    data-status={b.status}
                    style={{
                      left: position(Math.min(b.from, b.to)),
                      width: 100 * Math.abs((b.to - b.from) / end) + '%',
                    }}
                  />
                ))}
                <b style={{ left: position(pose.angle) }} />
              </div>
              <small>红色接触 · 橙色净距不足 · 灰色待复核</small>
              <div className="fit-actions">
                <button disabled={suspended} onClick={() => setPlay(!play)}>
                  {play ? '暂停开合' : '播放开合'}
                </button>
                <button onClick={() => jump(report.worst)}>最近位置</button>
              </div>
              {report.cable && sweep.hinge.cable && (
                <CableResults
                  report={report.cable}
                  hinge={sweep.hinge}
                  pose={pose}
                  jump={jump}
                  ask={ask}
                />
              )}
              {first && <button onClick={() => jump(first.sample)}>定位首次检出接触</button>}
              {report.bands.map((b, i) => (
                <button key={i} onClick={() => jump(b.sample)}>
                  {b.part} · {+b.from.toFixed(2)}° 至 {+b.to.toFixed(2)}° ·{' '}
                  {b.status === 'contact'
                    ? '接触或干涉'
                    : b.status === 'gap'
                      ? '净距不足'
                      : '待复核'}
                </button>
              ))}
              <small>区间表示风险范围。点击时红点标记抽测最近点。灰色为固定件，黄色为轴线。</small>
            </>
          )}
        </>
      )}
    </>
  )
}
