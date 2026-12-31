import { cableSpec, type Cable, type Hinge } from '@shared/cad/hinge'
import {
  cablePath,
  cableLabels,
  type CableReport,
  type CableReading,
} from '@shared/cad/hinge-cable'
import type { Triple } from '@shared/cad/speaker-fit'
import type { Pose } from './HingeCheck'

export type End = 'fixed' | 'moving'
const dims = {
  length: '自由线长',
  diameter: '线外径',
  radius: '最小弯曲半径',
  margin: '总净余量',
  space: '可用弓高',
}
export type CableFields = Record<keyof typeof dims, string> &
  Record<End, string[]> &
  Pick<Cable, 'bow' | 'exitA' | 'exitB'>
export function cableFields(c?: Cable): CableFields {
  return {
    fixed: c?.fixed.map(String) ?? ['', '', ''],
    moving: c?.moving.map(String) ?? ['', '', ''],
    length: String(c?.length ?? ''),
    diameter: String(c?.diameter ?? ''),
    radius: String(c?.radius ?? ''),
    margin: String(c?.margin ?? ''),
    space: String(c?.space ?? ''),
    bow: c?.bow ?? 'left',
    exitA: c?.exitA ?? 'free',
    exitB: c?.exitB ?? 'free',
  }
}
const numeric = (s: string) => (s.trim() ? Number(s) : null)
export function parseCable(f: CableFields) {
  return {
    ...f,
    fixed: f.fixed.map(numeric),
    moving: f.moving.map(numeric),
    length: numeric(f.length),
    diameter: numeric(f.diameter),
    radius: numeric(f.radius),
    margin: numeric(f.margin),
    space: numeric(f.space),
  }
}
export type CablePicker = {
  active: End | null
  pick: (end: End | null) => void
  loaded: boolean
  load: (h: Hinge) => void
}
export function CableInputs({
  value,
  update,
  picker,
  base,
  terminal,
}: {
  value?: CableFields
  update: (v?: CableFields) => void
  picker: CablePicker
  base?: Hinge
  terminal?: Triple
}) {
  const endFields = (end: End, name: string, exit: 'exitA' | 'exitB') =>
    value && (
      <>
        <div className="fit-actions">
          <button
            disabled={!picker.loaded}
            onClick={() => picker.pick(picker.active === end ? null : end)}
          >
            {picker.active === end ? '取消点选' : '取' + name}
          </button>
          <select
            aria-label={name + '出线方向'}
            value={value[exit]}
            onChange={(e) => update({ ...value, [exit]: e.target.value })}
          >
            <option value="free">自由转向</option>
            {['+X', '-X', '+Y', '-Y', '+Z', '-Z'].map((k) => (
              <option key={k} value={k}>
                向 {k} 出线
              </option>
            ))}
          </select>
        </div>
        <div className="fit-row">
          {value[end].map((v, i) => (
            <label key={i}>
              {name.slice(-1)}
              {'XYZ'[i]}
              <input
                aria-label={name + 'XYZ'[i]}
                type="number"
                step="any"
                value={v}
                onChange={(e) => {
                  const a = [...value[end]]
                  a[i] = e.target.value
                  update({ ...value, [end]: a })
                }}
              />
            </label>
          ))}
        </div>
      </>
    )
  const field = (k: keyof typeof dims) =>
    value && (
      <label>
        {dims[k]}
        <input
          type="number"
          value={value[k]}
          step="any"
          onChange={(e) => update({ ...value, [k]: e.target.value })}
        />
      </label>
    )
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={!!value}
          onChange={(e) => update(e.target.checked ? cableFields() : undefined)}
        />{' '}
        跨铰链软线
      </label>
      {value && (
        <>
          <small>
            单根圆线 · mm。A 固定在镜框，B 随镜腿转动。点选后请把表面坐标调到自由段线芯中心。
          </small>
          {!picker.loaded && (
            <button disabled={!base} onClick={() => base && picker.load(base)}>
              载入镜框供点选
            </button>
          )}
          {picker.active && (
            <p role="status">请在{picker.active === 'fixed' ? '灰色镜框' : '镜腿'}上单击取点</p>
          )}
          {endFields('fixed', '镜框端 A', 'exitA')}
          {endFields('moving', '镜腿端 B', 'exitB')}
          {terminal && (
            <button
              onClick={() =>
                update({ ...value, moving: terminal.map((v) => String(+v.toFixed(6))) })
              }
            >
              用线槽末端作 B 的定位参考
            </button>
          )}
          <div className="fit-row">
            {field('length')}
            {field('diameter')}
          </div>
          <div className="fit-row">
            {field('radius')}
            {field('margin')}
          </div>
          <div className="fit-row">
            <label>
              余线偏向
              <select
                aria-label="余线偏向"
                value={value.bow}
                onChange={(e) => update({ ...value, bow: e.target.value as Cable['bow'] })}
              >
                <option value="left">轴向 × AB</option>
                <option value="right">反侧</option>
                <option value="up">沿轴正向</option>
                <option value="down">沿轴反向</option>
              </select>
            </label>
            {field('space')}
          </div>
          <small>
            线长扣除焊点和粘固段。按单圆弧估算，弓高从两端连线量到弧顶。总净余量两侧均分。指定方向时，线须从该端向对应半空间伸出。
          </small>
          {!cableSpec.safeParse(parseCable(value)).success && (
            <small role="alert">
              请填齐两端 XYZ 和线材参数。线径 0.05–20，余量 0–20，其余尺寸 0.01–500。
            </small>
          )}
        </>
      )}
    </>
  )
}
const mm = (v: number) => Number(v.toFixed(3)) + ' mm'
const degrees = (a: number) => Number(a.toFixed(2)) + '°'
function Section({ hit, c }: { hit: CableReading; c: Cable }) {
  const gap = hit.opening
  if (!gap || !hit.sides) return null
  const scale = 50 / Math.max(c.diameter, gap + c.diameter / 2)
  const d = scale * Math.hypot(...hit.point.map((v, i) => v - hit.sides![0][i]))
  const y = 44 - (gap * scale) / 2,
    floor = y + gap * scale
  return (
    <div className="cable-section">
      <svg viewBox="0 0 202 88" role="img" aria-label="最窄处局部剖面示意，圆形为未受压线径">
        <rect x="8" y={y - 11} width="94" height="11" fill="#9299a1" />
        <rect x="8" y={floor} width="94" height="11" fill="#508ab8" />
        <circle
          cx="55"
          cy={y + d}
          r={(c.diameter * scale) / 2}
          fill={hit.clearance <= 0 ? '#e65050' : '#29a88e'}
          fillOpacity=".48"
          stroke="currentColor"
        />
        <path
          d={'M105 ' + y + 'h12m-6 0V' + floor + 'm-6 0h12'}
          stroke="currentColor"
          fill="none"
        />
        <text x="124" y={48} fill="currentColor" fontSize="12">
          {mm(gap)}
        </text>
      </svg>
      <small>
        最窄处示意 · {hit.part} · 线径 {mm(c.diameter)}
      </small>
    </div>
  )
}
export function CableResults({
  hinge,
  report,
  pose,
  jump,
  ask,
}: {
  hinge: Hinge
  report: CableReport
  pose: Pose
  jump: (s: CableReading) => void
  ask: () => void
}) {
  const c = hinge.cable!
  const path = cablePath(hinge, c, pose.angle)
  const { farthest, narrowest, closest, bands } = report
  const max = cablePath(hinge, c, farthest.angle).d
  const pos = (a: number) => (100 * (a - Math.min(0, hinge.angle))) / Math.abs(hinge.angle) + '%'
  const tracks = ['拉伸', '夹线 / 擦碰', '走向 / 待复核']
  const active = bands.filter((b) => (pose.angle - b.from) * (pose.angle - b.to) <= 0)
  return (
    <>
      <p className="cable-now">
        跨铰链软线 · {degrees(pose.angle)}
        <br />
        两端相距 {mm(path.d)} ·{' '}
        {path.d > c.length
          ? '至少缺线 ' + mm(path.d - c.length)
          : '直线余长 ' + mm(c.length - path.d)}
        <br />
        {path.valid && (
          <>
            路径需线 {mm(Math.max(path.d, c.length))}
            <br />
          </>
        )}
        {path.valid
          ? Number.isFinite(path.radius)
            ? '弯曲半径 ' + mm(path.radius) + ' · 弓高 ' + mm(path.sag)
            : '拉直'
          : '路径待复核'}
        <br />
        {active.length
          ? '所在区间 · ' + [...new Set(active.map((v) => cableLabels[v.issue]))].join('、')
          : '当前区间未检出软线风险'}
      </p>
      {tracks.map((title, k) => (
        <div key={title}>
          <small>{title}</small>
          <div className="motion-track" aria-hidden="true">
            {bands.map((b, i) => {
              const track =
                b.issue === 'short' ? 0 : ['pinch', 'rub', 'clearance'].includes(b.issue) ? 1 : 2
              return (
                k === track && (
                  <i
                    key={i}
                    data-status={
                      b.issue === 'unknown' || b.issue === 'invalid'
                        ? 'unknown'
                        : b.issue === 'clearance'
                          ? 'gap'
                          : 'contact'
                    }
                    style={{
                      left: pos(Math.min(b.from, b.to)),
                      width: 100 * Math.abs((b.to - b.from) / hinge.angle) + '%',
                    }}
                  />
                )
              )
            })}
            <b style={{ left: pos(pose.angle) }} />
          </div>
        </div>
      ))}
      <button onClick={() => jump(farthest)}>
        两端最远处 · {degrees(farthest.angle)}
        <br />
        {max > c.length
          ? '至少缺 ' +
            mm(max - c.length) +
            ' · 需伸长 ≥ ' +
            ((max / c.length - 1) * 100).toFixed(2) +
            '%'
          : '直线余长 ' + mm(c.length - max)}
      </button>
      {narrowest && (
        <>
          <button onClick={() => jump(narrowest)}>
            最窄处 · {degrees(narrowest.angle)} · 余量 {mm(narrowest.clearance)}
          </button>
          <Section hit={narrowest} c={c} />
        </>
      )}
      <button onClick={() => jump(closest)}>
        最近单侧 · {closest.part} · {mm(closest.clearance)}
      </button>
      {bands.map((b, i) => (
        <button key={i} className="cable-band" onClick={() => jump(b.sample)}>
          {cableLabels[b.issue]} · {degrees(b.from)} 至 {degrees(b.to)}
          {['pinch', 'rub', 'clearance'].includes(b.issue) ? ' · ' + b.sample.part : ''}
        </button>
      ))}
      <small>
        抽测 {report.samples}{' '}
        个姿态。夹口取相向两面，最近单侧按线外缘计算。未模拟材料受力、扭转与疲劳。
      </small>
      <button onClick={ask}>把软线检查发到右侧草稿</button>
    </>
  )
}
