import { hingeSpec, motionBlocked, type Hinge } from '@shared/cad/hinge'
import { type End } from './CableCheck'
import { wireTerminal } from './speaker-scene'
import { benchHistory } from '@shared/cad/cable-bench'
import { HingeCheck, hingeFields, parseHinge, type Pose, type Sweep } from './HingeCheck'
import { bendIssue, bendMetrics } from '@shared/cad/wire-route'
import { useEffect, useState, useMemo } from 'react'
import {
  fitAxis,
  exportLabel,
  readSpeakerSuggestion,
  trialFits,
  speakerFit,
  type DesignAction,
  type DesignResult,
  type FitAxis,
  type SpeakerFit,
} from '@shared/cad/speaker-fit'
import { useAgentStore, useTabStore, useWorkspaceStore } from '../../stores'
import { showWorkTaskConversation } from './work-task-actions'
import { parsePastedText, withPastedText } from '../agent-conversations/pasted-text'
import { base64ToArrayBuffer } from '../../components/workbench/three-stage'
import {
  type FitOptions,
  parseOptions,
  restoreOptions,
  SurfaceFields,
  WireFields,
  LidFields,
  contactText,
  closureText,
} from './speaker-options'
import './speaker-fit.css'

type Point = { x: number; y: number; z: number }
export type Fixture = {
  draftCable?: Hinge
  reference?: Pick<Sweep, 'hinge' | 'mesh'>
  picking?: { end: End; apply: (p: number[]) => void }

  sweep: Sweep | null
  pose: Pose
  fit: SpeakerFit | null
  clip: FitAxis | 'wire' | null
  point: Point | null
  show: boolean
  lid: ArrayBuffer | null
  candidate: ArrayBuffer | null
  overlay: boolean
}
export const emptyFixture: Fixture = {
  sweep: null,
  pose: { angle: 0 },
  fit: null,
  clip: null,
  point: null,
  show: true,
  lid: null,
  candidate: null,
  overlay: false,
}
type Fields = Record<
  Exclude<keyof SpeakerFit, 'shape' | 'axis' | 'guard' | keyof FitOptions>,
  string
> &
  FitOptions & {
    guard?: { x: string; y: string; z: string; radius: string }
    shape: SpeakerFit['shape']
    axis: FitAxis
  }
const blank: Fields = {
  shape: 'round',
  width: '',
  length: '',
  height: '',
  x: '',
  y: '',
  z: '',
  depth: '',
  clearance: '',
  minWall: '',
  cover: '',
  turn: '0',
  source: '',
  axis: '+Z',
}
const labels = {
  x: 'X',
  y: 'Y',
  z: 'Z',
  width: '宽',
  length: '长',
  height: '总厚',
  turn: '转角 °',
  depth: '切深',
  clearance: '每侧余量',
  minWall: '最小壁厚',
  cover: '盖下净高',
}
const parse = ({ guard, curve, wire, lid, hinge, ...f }: Fields) => {
  const data = Object.fromEntries(
    Object.entries(f).map(([k, v]) => [
      k,
      ['shape', 'axis', 'source'].includes(k) ? v : v.trim() ? Number(v) : null,
    ]),
  )
  Object.assign(data, parseOptions({ wire, curve, lid, hinge }))
  if (f.shape === 'round') data.length = data.width
  return speakerFit.safeParse(
    guard
      ? {
          ...data,
          guard: Object.fromEntries(
            Object.entries(guard).map(([k, v]) => [k, v.trim() ? Number(v) : null]),
          ),
        }
      : data,
  )
}
const pointOf = (f: Fields) =>
  [f.x, f.y, f.z].every((n) => n.trim() && Number.isFinite(Number(n)))
    ? { x: +f.x, y: +f.y, z: +f.z }
    : null
const mm = (v: number) => Number(v.toFixed(4))
const lines = (segments: [number, number][]) =>
  segments.map(([a, b]) => mm(a) + ' → ' + mm(b) + '（厚 ' + mm(b - a) + '）').join('，') ||
  '未穿过实体'
const fitPrompt =
  '请根据附图和卡尺读数整理喇叭尺寸，标明出音面、焊点和出线方向。缺少的尺寸请问我，先不要改壳。'

export function useSpeakerFit(input: {
  partPath: string
  taskPath: string
  title: string
  hash: string
  records: { text: string }[]
  picked: Point | null
  disabled: boolean
}) {
  const { taskPath: path, title, hash: expectedHash, records, picked, disabled } = input
  const trials = useMemo(() => trialFits(records), [records])
  const history = useMemo(() => benchHistory(records), [records])
  const latest = trials[0]
  const restored = (saved: SpeakerFit): Fields => {
    const { guard, curve, wire, lid, hinge, ...rest } = saved
    return {
      ...blank,
      ...restoreOptions({ curve, wire, lid, hinge }),
      guard: guard && {
        x: String(guard.x),
        y: String(guard.y),
        z: String(guard.z),
        radius: String(guard.radius),
      },
      ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v ?? '')])),
    }
  }
  const [fields, setFields] = useState<Fields>(() =>
    latest
      ? restored(latest.fit)
      : history.length
        ? { ...blank, hinge: hingeFields(history[0].scope.hinge) }
        : blank,
  )
  const [probe, setProbe] = useState('')
  const [label, setLabel] = useState('')
  const labelOk = !label.trim() || exportLabel.safeParse(label).success
  const [reading, setReading] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [clip, setClip] = useState<Fixture['clip']>(null)
  const [showLid, setShowLid] = useState(true)
  const [lidMesh, setLidMesh] = useState<{ hash: string; mesh: ArrayBuffer } | null>(null)
  const [show, setShow] = useState(true)
  const [overlay, setOverlay] = useState(true)
  const [showB, setShowB] = useState(true)
  const [preview, setPreview] = useState<{
    hash: string
    result: Extract<DesignResult, { kind: 'preview' }>
    mesh: ArrayBuffer
  } | null>(null)
  const [batch, setBatch] = useState('')
  const [outcome, setOutcome] = useState<'通过' | '退回' | '待补件'>('待补件')
  const [note, setNote] = useState('')
  const [motion, setMotion] = useState<(Sweep & { hash: string }) | null>(null)
  const [reference, setReference] = useState<
    (Pick<Sweep, 'hinge' | 'mesh'> & { hash: string }) | undefined
  >()
  const [picking, setPicking] = useState<End | null>(null)
  const loaded =
    fields.hinge?.cable &&
    reference?.hash === expectedHash &&
    reference.hinge.path === fields.hinge.path
      ? reference
      : undefined
  const [pose, setPose] = useState<Pose>({ angle: 0 })
  const sweep = motion?.hash === expectedHash ? motion : null
  const [confirmed, setConfirmed] = useState(false)
  useEffect(() => {
    setReading('')
    setPicking(null)
    setReference(undefined)
    setMotion((m) => (m?.hash === expectedHash ? m : null))
    setConfirmed(false)
  }, [expectedHash])
  const parsed = useMemo(() => parse(fields), [fields])
  const fit = parsed.success ? parsed.data : null
  const point = pointOf(fields)
  const probeLine = (axis: FitAxis) => {
    if (!point) return
    const pos: [number, number, number] = [point.x, point.y, point.z]
    if (axis !== fields.axis)
      pos['XYZ'.indexOf(fields.axis[1])] -= (fields.axis[0] === '+' ? 1 : -1) * Number(probe)
    void request({ kind: 'measure', path, expectedHash, point: pos, axis })
  }
  const valid = preview?.hash === expectedHash ? preview : null
  // Position the envelope before choosing machining allowances. No export uses display defaults.
  const placed = useMemo(
    () =>
      parse({
        ...fields,
        lid: undefined,
        hinge: undefined,
        depth: fields.depth || '0.01',
        source: fields.source || '临时',
        clearance: fields.clearance || '0',
        minWall: fields.minWall || '0.01',
      }),
    [fields],
  )
  const issue = fit?.wire ? bendIssue(fit.wire, fit.minWall) : ''
  const draft = useMemo(
    () => (fields.hinge?.cable ? hingeSpec.safeParse(parseHinge(fields.hinge)) : null),
    [fields.hinge],
  )
  const fixture: Fixture = {
    draftCable: !clip && !sweep && !valid && draft?.success ? draft.data : undefined,
    reference: !clip && !sweep && !valid ? loaded : undefined,
    picking:
      picking && !busy && !disabled && fields.hinge?.cable && loaded
        ? {
            end: picking,
            apply: (p) => {
              const hinge = fields.hinge!
              update({
                hinge: {
                  ...hinge,
                  cable: { ...hinge.cable!, [picking]: p.map((n) => String(+n.toFixed(5))) },
                },
              })
            },
          }
        : undefined,
    sweep: clip || (valid && !showB) ? null : sweep,
    pose,
    fit:
      sweep?.trialFit ??
      fit ??
      (placed.success ? { ...placed.data, depth: fields.depth ? placed.data.depth : 0 } : null),
    clip,
    point,
    show: !!sweep?.trialFit || (show && sweep?.source !== '镜腿单件' && !issue),
    lid:
      sweep?.trialLid ??
      (sweep?.source !== '镜腿单件' && showLid && lidMesh?.hash === expectedHash
        ? lidMesh.mesh
        : null),
    candidate: sweep?.trialMesh ?? (showB ? (valid?.mesh ?? null) : null),
    overlay: !sweep?.trialMesh && overlay,
  }
  const update = (change: Partial<Fields>) => {
    const positionChanged = ['x', 'y', 'z'].some((key) => key in change)
    setMotion(null)
    setPicking(null)
    setPose({ angle: 0 })
    if (
      'hinge' in change &&
      (change.hinge?.path !== fields.hinge?.path ||
        change.hinge?.from !== fields.hinge?.from ||
        change.hinge?.to !== fields.hinge?.to ||
        change.hinge?.angle !== fields.hinge?.angle)
    )
      setReference(undefined)
    setFields({ ...fields, ...(positionChanged ? { curve: undefined } : {}), ...change })
    if ('lid' in change) {
      setLidMesh(null)
      setShowLid(true)
    }
    if ('wire' in change && !change.wire && clip === 'wire') setClip(null)
    setReading(positionChanged && fields.curve && !change.curve ? '坐标已改，请重新按曲面定位' : '')
    setShow(true)
    setPreview(null)
    setConfirmed(false)
    setError('')
    setMessage('')
  }
  const request = async (action: DesignAction, referenceOnly = false) => {
    setPicking(null)
    if (action.kind === 'preview' || action.kind === 'check' || action.kind === 'motion') {
      if (action.kind === 'motion' && !referenceOnly) setLidMesh(null)
      setPreview(null)
      setMotion(null)
      setPose({ angle: 0 })
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const res = await window.cclinkStudio.workTask.designStep(action)
      if (!res.success) throw Error(res.error)
      const v = res.data
      if ((v.kind === 'check' || v.kind === 'preview' || v.kind === 'motion') && v.frameStl) {
        const report = v.kind === 'preview' ? v.report.motion : v.motion
        const hinge =
          action.kind === 'motion' ? action.hinge : 'fit' in action ? action.fit.hinge : undefined
        if (hinge && report) {
          const mesh = base64ToArrayBuffer(v.frameStl)
          setReference({ hash: expectedHash, hinge, mesh })
          if (referenceOnly) {
            setClip(null)
            return
          }
          setMotion({
            hash: expectedHash,
            report,
            hinge,
            mesh,
            scope: v.kind === 'motion' ? v.scope : undefined,
            trialMesh:
              v.kind === 'motion' && v.trialStl ? base64ToArrayBuffer(v.trialStl) : undefined,
            trialFit:
              v.kind === 'motion' ? trials.find((t) => t.file === v.scope?.file)?.fit : undefined,
            trialLid: v.kind === 'motion' && v.lidStl ? base64ToArrayBuffer(v.lidStl) : undefined,
            source:
              v.kind === 'motion' && v.trialStl
                ? '试装件'
                : v.kind === 'preview'
                  ? '开槽候选'
                  : v.kind === 'check'
                    ? '工作件'
                    : '镜腿单件',
          })
          setClip(null)
          setShow(true)
          setPose({ angle: 0 })
        }
      }
      if (v.kind === 'surface') {
        update({
          x: String(Number(v.point[0].toFixed(7))),
          y: String(Number(v.point[1].toFixed(7))),
          z: String(Number(v.point[2].toFixed(7))),
          curve: { normal: v.normal, relief: fields.curve?.relief ?? '' },
        })
        setReading('已贴合 STEP 曲面。请核对开口位置和允许起伏。')
      }
      if ((v.kind === 'check' || v.kind === 'preview') && v.lidStl) {
        setLidMesh({ hash: expectedHash, mesh: base64ToArrayBuffer(v.lidStl) })
        setShowLid(true)
      }
      if (v.kind === 'measure' && action.kind === 'measure') {
        const coord = action.point['XYZ'.indexOf(action.axis[1])]
        const right = v.sections.findIndex(([a]) => a > coord)
        const leftEnd = right > 0 ? v.sections[right - 1][1] : null
        const gap = leftEnd !== null && leftEnd < coord ? mm(v.sections[right][0] - leftEnd) : null
        setReading(
          '工作件 · 穿过 (' +
            action.point.map(mm).join(', ') +
            ') · ' +
            action.axis.slice(1) +
            ' 轴实体区间 mm：' +
            lines(v.sections) +
            (gap !== null
              ? '。该点两侧净距 ' + gap + ' mm'
              : action.axis !== fields.axis
                ? '。测点未落在两段实体之间，请调整位置或测深。'
                : ''),
        )
      }
      if (v.kind === 'check')
        setMessage(
          (v.overlap > 0
            ? '可能干涉 · 交叠 ' + v.overlap + ' mm³'
            : v.distance === 0
              ? '包络接触，未检出体积交叠'
              : '最近间距 ' + v.distance + ' mm') +
            '。' +
            (v.wire ? '线束与壳体' + contactText(v.wire) + '。' : '') +
            (v.coverGap === null
              ? v.closure
                ? ''
                : '合盖未核验'
              : '名义合盖余量 ' + v.coverGap + ' mm。') +
            (v.wireGap !== null ? '线束名义余量 ' + v.wireGap + ' mm。' : '') +
            (v.closure ? closureText(v.closure) : ''),
        )
      if (v.kind === 'preview') {
        setPreview({ result: v, hash: expectedHash, mesh: base64ToArrayBuffer(v.stl) })
        setShow(true)
        setShowB(true)
        setOverlay(true)
      }
      if (v.kind === 'export') {
        setMessage((v.warning ?? '已另存，仅供试配。工作件未改变。') + ' ' + v.path)
        setPreview(null)
        setLabel('')
        setConfirmed(false)
      }
      if (v.kind === 'trial') {
        setMessage('已写入本次工作记录')
        setNote('')
      }
    } catch (e) {
      if (action.kind === 'export') {
        setPreview(null)
        setMotion(null)
      }
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const agent = async (read: boolean, analysis = false, cableOnly = false, benchSummary = '') => {
    setError('')
    try {
      const id = await showWorkTaskConversation(path, title, { create: true })
      if (!id) throw Error('无法打开会话')
      const store = useAgentStore.getState()
      const convo = store.conversations[id]
      if (!read) {
        const draft = parsePastedText(convo.input)
        const text = withPastedText(
          [
            draft.body,
            benchSummary,
            cableOnly && sweep?.report.cable
              ? '请分析这段跨铰链圆线的开合风险，分别列出缺线、单侧擦碰和夹线，建议改法，先不要改文件。单位为 mm 和度。' +
                JSON.stringify({
                  hinge: sweep.hinge,
                  source: sweep.source,
                  angle: pose.angle,
                  farthest: sweep.report.cable.farthest,
                  closest: sweep.report.cable.closest,
                  narrowest: sweep.report.cable.narrowest,
                  bands: sweep.report.cable.bands.slice(0, 10),
                  total: sweep.report.cable.bands.length,
                })
              : analysis && fit
                ? '请只分析这次喇叭配合，不要改文件。喇叭' +
                  (fit.shape === 'round' ? '直径 ' + fit.width : fit.width + ' × ' + fit.length) +
                  '，总厚 ' +
                  fit.height +
                  '，每侧余量 ' +
                  fit.clearance +
                  '，切深 ' +
                  fit.depth +
                  '，最小壁厚 ' +
                  fit.minWall +
                  '，盖下净高 ' +
                  (fit.cover ?? '未测') +
                  '（单位 mm），转角 ' +
                  fit.turn +
                  '°。' +
                  (fit.curve
                    ? '安装法向 ' +
                      fit.curve.normal.map(mm).join(',') +
                      '，起伏上限 ' +
                      fit.curve.relief +
                      ' mm。'
                    : '') +
                  (fit.wire ? '线束宽、厚、长、槽深、余量（mm） ' + JSON.stringify(fit.wire) : '') +
                  (sweep
                    ? '开合检查 ' +
                      JSON.stringify({
                        source: sweep.source,
                        angle: sweep.hinge.angle,
                        gap: sweep.hinge.gap,
                        worst: sweep.report.worst,
                        bands: sweep.report.bands.slice(0, 6),
                      })
                    : '') +
                  (fit.lid ? '已选盖板，最低间距 ' + fit.lid.gap + ' mm。' : '') +
                  (valid?.result.report.closure ? closureText(valid.result.report.closure) : '') +
                  (fit.guard ? '保护柱（沿开口轴，含保护半径）' + JSON.stringify(fit.guard) : '') +
                  reading +
                  ' ' +
                  message +
                  ' ' +
                  error +
                  (valid ? '，候选中心余厚 ' + valid.result.report.wall + ' mm' : '')
                : fitPrompt,
            point && !benchSummary
              ? '开口位置 ' +
                JSON.stringify(point) +
                (fields.curve
                  ? '，法向 ' + fields.curve.normal.map(mm).join(',')
                  : '，朝向 ' + fields.axis)
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
          draft.files,
        )
        store.setInput(text, id)
        setMessage(
          analysis
            ? '配合数据已放入右侧输入框。'
            : '已放到右侧输入框，请附照片、填写量测值后发送。',
        )
        return
      }
      const msg = [...convo.messages].reverse().find((m) => m.role === 'assistant')
      const text = msg?.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
      const parsed = readSpeakerSuggestion(text ?? '')
      update({
        shape: parsed.shape,
        width: String(parsed.width),
        length: String(parsed.length ?? ''),
        height: String(parsed.height),
        source: '',
      })
      setMessage('已填入建议值，请对照卡尺核实并填写来源。')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const field = (k: keyof typeof labels) => (
    <label key={k}>
      {k === 'width' && fields.shape === 'round' ? '直径' : labels[k]}
      <input
        aria-label={k === 'width' && fields.shape === 'round' ? '直径' : labels[k]}
        type="number"
        step="any"
        value={fields[k]}
        placeholder={k === 'cover' ? '未知' : '—'}
        onChange={(e) => update({ [k]: e.target.value })}
      />
    </label>
  )
  const report = valid?.result.report
  const panel = (
    <aside className="speaker-fit" aria-label="喇叭安装">
      <fieldset disabled={busy || disabled}>
        <h4>
          01　定位与测量 <small>mm</small>
        </h4>
        {sweep?.trialMesh && (
          <>
            <small>正在复查试装件。测深、定位和开槽使用工作件，修改参数后将退出试装回放。</small>
            <button onClick={() => update({})}>返回工作件</button>
          </>
        )}
        <button
          disabled={!picked || !!sweep?.trialMesh}
          onClick={() =>
            picked &&
            update({ x: String(mm(picked.x)), y: String(mm(picked.y)), z: String(mm(picked.z)) })
          }
        >
          将点选处设为开口中心
        </button>
        <div className="fit-row">
          {field('x')}
          {field('y')}
          {field('z')}
        </div>
        <div className="fit-row">
          <label>
            {fields.curve ? '测量轴' : '朝外'}
            <select
              value={fields.axis}
              onChange={(e) => update({ axis: e.target.value as FitAxis })}
            >
              {fitAxis.options.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          <label>
            显示剖面
            <select
              value={clip ?? ''}
              onChange={(e) => setClip((e.target.value || null) as Fixture['clip'])}
            >
              <option value="">不剖切</option>
              {fields.wire && <option value="wire">沿出线</option>}
              {fitAxis.options.map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          {field('turn')}
        </div>
        <SurfaceFields
          curve={fields.curve}
          update={update}
          snap={
            point && !sweep?.trialMesh
              ? () =>
                  void request({
                    kind: 'surface',
                    path,
                    expectedHash,
                    point: [point.x, point.y, point.z],
                  })
              : null
          }
        />
        <button
          disabled={!point || !!sweep?.trialMesh}
          onClick={() =>
            point &&
            request({
              kind: 'measure',
              path,
              expectedHash,
              axis: fields.axis,
              point: [point.x, point.y, point.z],
            })
          }
        >
          {fields.curve ? '沿测量轴测工作件实体区间' : '沿朝向测工作件实体区间'}
        </button>
        <div className="fit-row">
          <label>
            向内测深
            <input
              type="number"
              step="any"
              value={probe}
              placeholder="量槽宽"
              onChange={(e) => {
                setProbe(e.target.value)
                setReading('')
              }}
            />
          </label>
          {(['+X', '+Y', '+Z'] as const)
            .filter((a) => a[1] !== fields.axis[1])
            .map((a) => (
              <button
                key={a}
                disabled={!!sweep?.trialMesh || !point || !(+probe > 0 && +probe <= 500)}
                onClick={() => probeLine(a)}
              >
                量{a[1]}向净距
              </button>
            ))}
        </div>
        <small>扩槽时取槽口平面中心，测深选在槽底上方。净距沿坐标轴量取。</small>
        {reading && <p role="status">{reading}</p>}
        <HingeCheck
          bench={{
            trials,
            history,
            load: (hinge, trial) => {
              const saved = trials.find((t) => t.file === trial)
              update(saved ? restored(saved.fit) : { hinge: hingeFields(hinge) })
              void request({ kind: 'motion', path, expectedHash, hinge, trial })
            },
            save: async (scope, data) => {
              setBusy(true)
              setError('')
              try {
                const result = await window.cclinkStudio.workTask.designStep({
                  kind: 'bench',
                  path,
                  expectedHash,
                  scope,
                  data,
                })
                if (!result.success) throw Error(result.error)
                if (result.data.kind !== 'bench' || !sweep) throw Error('请重新检查试验版本')
                setMotion({ ...sweep, hash: result.data.hash })
                return result.data.created
              } finally {
                setBusy(false)
              }
            },
            ask: (summary) => void agent(false, true, true, summary),
          }}
          value={fields.hinge}
          update={(hinge) => update({ hinge })}
          picked={picked}
          picker={{
            active: picking,
            loaded: !!loaded,
            load: (hinge) => void request({ kind: 'motion', path, expectedHash, hinge }, true),
            pick: (end) => {
              setClip(null)
              setPose({ angle: 0 })
              setPreview(null)
              setMotion(null)
              setConfirmed(false)
              setPicking(end)
            },
          }}
          terminal={placed.success ? wireTerminal(placed.data) : undefined}
          ask={() => void agent(false, true, true)}
          sweep={sweep}
          pose={pose}
          setPose={(p) => {
            setClip(null)
            setShowB(true)
            setPose(p)
          }}
          busy={busy || disabled}
          suspended={!!clip || (!!valid && !showB)}
          scan={(hinge) => void request({ kind: 'motion', path, expectedHash, hinge })}
        />
        {fields.hinge && error && <small className="motion-error">{error}</small>}
        <h4>02　喇叭包络</h4>
        <div className="fit-actions">
          <button onClick={() => void agent(false)}>准备发图给 AI</button>
          <button onClick={() => void agent(true)}>填入 AI 建议</button>
        </div>
        <select
          aria-label="外形"
          value={fields.shape}
          onChange={(e) => update({ shape: e.target.value as Fields['shape'] })}
        >
          <option value="round">圆形</option>
          <option value="box">矩形</option>
        </select>
        <div className="fit-row">
          {field('width')}
          {fields.shape === 'box' && field('length')}
          {field('height')}
        </div>
        <label>
          尺寸依据
          <input
            placeholder="料号、卡尺读数或图纸版本"
            value={fields.source}
            maxLength={200}
            onChange={(e) => update({ source: e.target.value })}
          />
        </label>
        {point && fixture.fit && <small>预览为简化占位。绿为喇叭，黄线指出线侧。</small>}
        <h4>03　{fields.curve ? '曲面开槽' : '平面盲槽'}与出线</h4>
        <div className="fit-row">
          {field('depth')}
          {field('clearance')}
          {field('minWall')}
        </div>
        <WireFields wire={fields.wire} update={update} />
        <h4>04　合盖与保护</h4>
        <div className="fit-row">
          {field('cover')}
          <label>
            <input type="checkbox" checked={show} onChange={() => setShow(!show)} />
            显示喇叭
          </label>
        </div>
        <LidFields
          lid={fields.lid}
          update={update}
          show={showLid}
          toggle={() => setShowLid(!showLid)}
          ready={lidMesh?.hash === expectedHash}
        />
        <small>从开口平面向内切，扩槽时填总深度。盖高从开口向外量，总厚含焊点与胶垫。</small>
        <label>
          <input
            type="checkbox"
            checked={!!fields.guard}
            onChange={(e) =>
              update({ guard: e.target.checked ? { x: '', y: '', z: '', radius: '' } : undefined })
            }
          />{' '}
          保护一处螺丝柱
        </label>
        {fields.guard && (
          <>
            <button
              disabled={!picked}
              onClick={() =>
                picked &&
                fields.guard &&
                update({
                  guard: {
                    ...fields.guard,
                    x: String(mm(picked.x)),
                    y: String(mm(picked.y)),
                    z: String(mm(picked.z)),
                  },
                })
              }
            >
              用点选位置作柱心
            </button>
            <div className="fit-row">
              {(['x', 'y', 'z', 'radius'] as const).map((k) => (
                <label key={k}>
                  {k === 'radius' ? '保护半径' : '柱心' + k.toUpperCase()}
                  <input
                    type="number"
                    step="any"
                    value={fields.guard![k]}
                    onChange={(e) =>
                      fields.guard && update({ guard: { ...fields.guard, [k]: e.target.value } })
                    }
                  />
                </label>
              ))}
            </div>
            <small>红线沿开口轴贯穿切深。请将柱半径和需保留的间距相加，核对柱心。</small>
          </>
        )}
        {fit && (
          <p>
            槽 {fit.shape === 'round' ? 'Ø' : ''}
            {mm(fit.width + 2 * fit.clearance)}
            {fit.shape === 'box' ? ' × ' + mm(fit.length + 2 * fit.clearance) : ''}，深 {fit.depth}{' '}
            mm。
            {fit.cover === null
              ? fit.lid
                ? '盖板以计算结果为准'
                : '合盖未核验'
              : '名义净空 ' + mm(fit.cover + fit.depth - fit.height) + ' mm'}
            {fit.wire && (
              <>
                <br />
                线槽宽 {mm(fit.wire.width + 2 * fit.wire.gap)} mm，深 {fit.wire.depth} mm
                {fit.cover !== null
                  ? '，线束名义净空 ' + mm(fit.cover + fit.wire.depth - fit.wire.thickness) + ' mm'
                  : ''}
              </>
            )}
          </p>
        )}
        {issue && <small role="alert">{issue}</small>}
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />{' '}
          已核对实测值、朝向及切削范围
        </label>
        <button
          disabled={!fit || !confirmed || !!issue}
          onClick={() => fit && request({ kind: 'check', path, expectedHash, fit })}
        >
          只检查当前位置 · 不开槽
        </button>
        <button
          className="primary"
          disabled={!fit || !confirmed || !!issue}
          onClick={() => fit && request({ kind: 'preview', path, expectedHash, fit })}
        >
          {busy ? '处理中…' : '计算并预览开槽'}
        </button>
        {!fit && <small>填齐坐标、尺寸、来源、槽参数和已选项目。盖高可留空。</small>}
        {fit?.wire && (
          <div className="fit-actions">
            <button
              aria-pressed={clip === 'wire'}
              onClick={() => setClip(clip === 'wire' ? null : 'wire')}
            >
              {clip === 'wire' ? '退出沿线剖视' : fit.wire.bend ? '沿两端连线剖视' : '沿线剖视'}
            </button>
            {lidMesh?.hash === expectedHash && (
              <button onClick={() => setShowLid(!showLid)}>
                {showLid ? '暂隐上盖' : '叠加上盖'}
              </button>
            )}
          </div>
        )}
        {valid && report && (
          <>
            <div className="fit-actions">
              <button onClick={() => setShowB(!showB)}>{showB ? '看工作件' : '看候选'}</button>
              <button
                onClick={() => {
                  setShowB(true)
                  setOverlay(!overlay)
                }}
              >
                {overlay ? '关闭叠加' : '叠加对比'}
              </button>
            </div>
            <p>
              包络交叠 {report.overlapBefore} → {report.overlapAfter} mm³ · 去料 {report.removed}{' '}
              mm³
              <br />
              中心余厚 {report.wall} mm · 范围外差异 {report.protectedDelta} mm³
            </p>
            {report.wireAfter !== null && (
              <p>
                线束交叠 {report.wireBefore} → {report.wireAfter} mm³
              </p>
            )}
            {report.closure && <p>{closureText(report.closure)}</p>}
            {fit?.wire?.bend && (
              <p>
                弯曲半径 {mm(bendMetrics(fit.wire).radius)} mm · 需线长{' '}
                {mm(bendMetrics(fit.wire).length)} mm
                {!fit.wire.bend.available ? ' · 实物线长未核验' : ''}
              </p>
            )}
            {report.motion && (
              <button
                onClick={(e) => {
                  setShowB(true)
                  setClip(null)
                  e.currentTarget
                    .closest('.speaker-fit')
                    ?.querySelector('.motion-summary')
                    ?.scrollIntoView({ block: 'center' })
                }}
              >
                查看开合区间与回放
              </button>
            )}
            {report.motion ? (
              <p>
                {motionBlocked(report.motion)
                  ? '开合有风险，回到上方开合检查定位，已禁止另存'
                  : '已复核所选活动件与固定件的开合间距'}
              </p>
            ) : (
              <small>未检查镜腿开合。</small>
            )}
            <small>
              {report.motion?.cable ? '已复核跨铰链软线路径。' : '跨铰链软线未检查。'}
              未检查声孔、未标记柱位及整壳最薄处。仅导出壳件。
            </small>
            <p>
              {fields.curve ? '法向截线 · 开口为零 · mm' : '实体截线 · mm'}
              <br />
              改前 {lines(report.sections)}
              <br />
              改后 {lines(report.afterSections)}
            </p>
            <label>
              试装文件名
              <input
                placeholder="如 右镜腿-B，留空自动编号"
                value={label}
                maxLength={48}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            {!labelOk && (
              <small role="alert">名称只允许文字、数字、空格、括号、点、横线和下划线。</small>
            )}
            <small>试装-{label.trim() || '自动编号'}.step · 保留原件与工作件</small>
            <button
              disabled={!fit || !confirmed || !showB || !labelOk || motionBlocked(report.motion)}
              onClick={() =>
                fit &&
                request({
                  kind: 'export',
                  label: label.trim() || undefined,
                  path,
                  expectedHash,
                  fit,
                  input: valid.result.input,
                  proof: valid.result.proof,
                })
              }
            >
              确认另存试装 STEP
            </button>
          </>
        )}
        {fit && <button onClick={() => void agent(false, true)}>把配合数据发给 AI 分析</button>}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        {latest && (
          <>
            <h4>05　最近试装件</h4>
            <small>
              {latest.file} · {latest.fit.source}
            </small>
            <button
              title={latest.file}
              onClick={() =>
                useTabStore.getState().openTab({
                  type: 'model',
                  filePath: input.partPath + '/' + latest.file,
                  title: latest.file,
                  icon: '◇',
                })
              }
            >
              打开试装件 · {latest.output.slice(0, 8)}
            </button>
            <button
              onClick={async () => {
                const root = useWorkspaceStore.getState().activeWorkspaceRef
                if (root.kind !== 'local') return
                try {
                  await window.cclinkStudio.fs.revealPath({
                    workspacePath: root.path,
                    targetPath: input.partPath + '/' + latest.file,
                  })
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e))
                }
              }}
            >
              在 Finder 中显示试装件
            </button>
            <input
              placeholder="样件批次 / 喇叭编号"
              value={batch}
              maxLength={100}
              onChange={(e) => setBatch(e.target.value)}
            />
            <input
              placeholder="装入、合盖、出线或卡点实测"
              value={note}
              maxLength={800}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="fit-actions">
              <select
                value={outcome}
                onChange={(e) => setOutcome(e.target.value as typeof outcome)}
              >
                <option>待补件</option>
                <option>退回</option>
                <option>通过</option>
              </select>
              <button
                disabled={!batch.trim() || !note.trim()}
                onClick={() =>
                  request({
                    kind: 'trial',
                    path,
                    expectedHash,
                    file: latest.file,
                    output: latest.output,
                    batch,
                    note,
                    outcome,
                  })
                }
              >
                记录试装
              </button>
            </div>
          </>
        )}
      </fieldset>
    </aside>
  )
  return {
    panel,
    fixture,
    confirmedFit: confirmed && !issue && !busy && !disabled && !sweep?.trialMesh ? fit : null,
  }
}
