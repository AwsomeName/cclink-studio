import { hingeFields, parseHinge, type HingeFields } from './HingeCheck'
import { bendMetrics, bendIssue } from '@shared/cad/wire-route'
import type { Closure, Contact, SpeakerFit, Triple } from '@shared/cad/speaker-fit'
import { StepPicker } from './StepEntry'
import { useWorkspaceStore } from '../../../stores'

type Wire = Omit<NonNullable<SpeakerFit['wire']>, 'bend'>
const labels: Record<keyof Wire, string> = {
  width: '线束宽',
  thickness: '线束厚',
  length: '出线长度',
  depth: '线槽深',
  gap: '线侧余量',
}
export type FitOptions = {
  wire?: Record<keyof Wire, string> & {
    bend?: { offset: string; span: string; radius: string; available: string }
  }
  hinge?: HingeFields
  curve?: { normal: Triple; relief: string }
  lid?: { path: string; gap: string }
}
export function restoreOptions({
  wire,
  hinge,
  curve,
  lid,
}: Pick<SpeakerFit, 'curve' | 'wire' | 'lid' | 'hinge'>): FitOptions {
  return {
    hinge: hinge && hingeFields(hinge),
    wire: wire && {
      bend: wire.bend && {
        offset: String(wire.bend.offset),
        span: String(wire.bend.span),
        radius: String(wire.bend.radius),
        available: String(wire.bend.available ?? ''),
      },
      width: String(wire.width),
      thickness: String(wire.thickness),
      length: String(wire.length),
      depth: String(wire.depth),
      gap: String(wire.gap),
    },
    curve: curve && { normal: curve.normal, relief: String(curve.relief) },
    lid: lid && { path: lid.path, gap: String(lid.gap) },
  }
}
const number = (s: string) => (s.trim() ? Number(s) : null)
export function parseOptions({ wire, curve, lid, hinge }: FitOptions) {
  const { bend, ...dims } = wire ?? {}
  return {
    ...(hinge && { hinge: parseHinge(hinge) }),
    ...(wire && {
      wire: {
        ...Object.fromEntries(Object.entries(dims).map(([k, v]) => [k, number(v)])),
        ...(bend && {
          bend: {
            offset: number(bend.offset),
            radius: number(bend.radius),
            span: number(bend.span),
            ...(bend.available.trim() && { available: number(bend.available) }),
          },
        }),
      },
    }),
    ...(curve && { curve: { normal: curve.normal, relief: number(curve.relief) } }),
    ...(lid && { lid: { path: lid.path, gap: number(lid.gap) } }),
  }
}

type Update = (v: FitOptions) => void
export function SurfaceFields({
  curve,
  update,
  snap,
}: {
  curve: FitOptions['curve']
  update: Update
  snap: (() => void) | null
}) {
  return (
    <>
      <button disabled={!snap} onClick={() => snap?.()}>
        按 STEP 曲面定位
      </button>
      {curve ? (
        <>
          <small>
            沿曲面法向 {curve.normal.map((n) => Number(n.toFixed(4))).join(', ')}{' '}
            开平底槽。坐标轴仅用于测量和剖切。
          </small>
          <label>
            曲面起伏上限
            <input
              type="number"
              step="any"
              value={curve.relief}
              onChange={(e) => update({ curve: { ...curve, relief: e.target.value } })}
            />
          </label>
          <small>相对切平面允许的上下起伏，须小于两槽深度。超出范围会停止。</small>
          <button onClick={() => update({ curve: undefined })}>改用坐标轴开槽</button>
        </>
      ) : (
        <small>先点选安装面设为开口中心。曲面模式会校准坐标，使用该点朝外法向。</small>
      )}
    </>
  )
}
export function WireFields({ wire, update }: { wire: FitOptions['wire']; update: Update }) {
  const b = wire?.bend
  const edit = (k: 'offset' | 'radius' | 'span' | 'available', value: string) =>
    wire && b && update({ wire: { ...wire, bend: { ...b, [k]: value } } })
  const field = (k: 'offset' | 'radius' | 'span' | 'available', label: string) =>
    b && (
      <label>
        {label}
        <input type="number" step="any" value={b[k]} onChange={(e) => edit(k, e.target.value)} />
      </label>
    )
  const proposed =
    wire &&
    b &&
    Number(b.span) > 0 &&
    Number(b.offset) &&
    Number(b.radius) > 0 &&
    Number(wire.length) > 0
      ? {
          length: +wire.length,
          width: +wire.width,
          thickness: +wire.thickness,
          gap: +wire.gap,
          depth: +wire.depth,
          bend: {
            offset: +b.offset,
            radius: +b.radius,
            span: +b.span,
            available: b.available ? +b.available : undefined,
          },
        }
      : undefined
  const metrics = proposed && bendMetrics(proposed)
  const input = (k: keyof Wire) =>
    wire && (
      <label key={k}>
        {labels[k]}
        <input
          type="number"
          step="any"
          value={wire[k]}
          onChange={(e) => update({ wire: { ...wire, [k]: e.target.value } })}
        />
      </label>
    )
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={!!wire}
          onChange={(e) =>
            update({
              wire: e.target.checked
                ? { width: '', thickness: '', length: '', depth: '', gap: '' }
                : undefined,
            })
          }
        />{' '}
        同时开出线槽
      </label>
      {wire && (
        <>
          <div className="fit-row">
            {input('width')}
            {input('thickness')}
            {input('length')}
          </div>
          <div className="fit-row">
            {input('depth')}
            {input('gap')}
          </div>
          <label>
            <input
              type="checkbox"
              checked={!!b}
              onChange={(e) =>
                update({
                  wire: {
                    ...wire,
                    bend: e.target.checked
                      ? { offset: '', span: wire.length, radius: '', available: '' }
                      : undefined,
                  },
                })
              }
            />{' '}
            弯曲走线
          </label>
          {b && (
            <>
              <div className="fit-row">
                {field('offset', '绕行偏移')}
                {field('span', '弯段跨度')}
              </div>
              <input
                type="range"
                aria-label="拖动绕行偏移"
                min={-Math.max(0.1, +b.span / 2)}
                max={Math.max(0.1, +b.span / 2)}
                step="0.1"
                value={+b.offset}
                onChange={(e) => edit('offset', e.target.value)}
              />
              <button
                disabled={!+b.offset}
                onClick={() => edit('offset', String(-Number(b.offset)))}
              >
                换到另一侧绕行
              </button>
              <div className="fit-row">
                {field('radius', '要求最小半径')}
                {field('available', '可用线长')}
              </div>
              <small>
                出线长度填两端直线距离。偏移正负切换绕行方向，弯段居中。可用长度请扣除两端焊接预留。
              </small>
              {metrics && proposed && (
                <p>
                  {bendIssue(proposed, 0) ||
                    '最小半径 ' + Number(metrics.radius.toFixed(3)) + ' mm'}{' '}
                  · 需线长 {Number(metrics.length.toFixed(3))} mm
                  {!b.available ? ' · 实物线长未核验' : ''}
                </p>
              )}
            </>
          )}
          <small>黄色线束从喇叭边缘出发，用转角调方向。余量加在线槽两侧和末端。</small>
        </>
      )}
    </>
  )
}
export function LidFields({
  lid,
  update,
  show,
  toggle,
  ready,
}: {
  lid: FitOptions['lid']
  update: Update
  show: boolean
  toggle: () => void
  ready: boolean
}) {
  const root = useWorkspaceStore((s) => s.activeWorkspaceRef)
  return (
    <>
      {root.kind === 'local' && (
        <StepPicker
          key={root.path}
          root={root.path}
          onSelect={(path) => update({ lid: { path, gap: lid?.gap ?? '' } })}
        />
      )}
      {lid ? (
        <>
          <small>只读 · {lid.path}。按原装配坐标检查合盖终态，检查后紫色显示盖板。</small>
          <label>
            盖板最小间距
            <input
              type="number"
              step="any"
              placeholder="喇叭和线束共用"
              value={lid.gap}
              onChange={(e) => update({ lid: { ...lid, gap: e.target.value } })}
            />
          </label>
          <div className="fit-actions">
            {ready && <button onClick={toggle}>{show ? '隐藏盖板' : '显示盖板'}</button>}
            <button onClick={() => update({ lid: undefined })}>移除盖板</button>
          </div>
        </>
      ) : (
        <small>未选盖板，仅按手填高度估算。不能排除内筋压线。</small>
      )}
    </>
  )
}
export function contactText(c: Contact) {
  return c.overlap > 0
    ? '干涉 ' + c.overlap + ' mm³'
    : c.distance === 0
      ? '接触，间距为零'
      : '间距 ' + c.distance + ' mm'
}
export function closureText(c: Closure) {
  return [
    '盖板与壳体' + contactText(c.shell),
    '与喇叭' + contactText(c.speaker),
    c.wire ? '与线束' + contactText(c.wire) : '未建线束',
    ...c.issues,
  ].join('。')
}
