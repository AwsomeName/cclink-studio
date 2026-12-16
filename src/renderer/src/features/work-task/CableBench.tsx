import { useEffect, useMemo, useRef, useState } from 'react'
import {
  benchData,
  benchTextLimit,
  sameScope,
  validateBench,
  type BenchScope,
  type BenchData,
  type BenchEntry,
} from '@shared/cad/cable-bench'
import type { Hinge } from '@shared/cad/hinge'
import type { FitRecord } from '@shared/cad/speaker-fit'
import './cable-bench.css'

export type BenchControls = {
  trials: FitRecord[]
  history: BenchEntry[]
  load: (hinge: Hinge, trial?: string) => void
  save: (scope: BenchScope, data: BenchData) => Promise<string>
  ask: (summary: string) => void
}
type View = { angle: number; seek: (a: number) => void }
const blank: BenchData = {
  batch: '',
  condition: '',
  sample: '',
  end: 'A',
  unit: 'N',
  instrument: '',
  checked: false,
  range: null,
  limit: null,
  limitSource: '',
  target: null,
  readings: '',
  trials: '',
}
const number = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 9 })
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const name = (s: BenchScope) =>
  (s.file === 'model.step' ? '镜腿单件' : s.file) +
  ' · ' +
  s.shell.slice(0, 8) +
  ' · ' +
  s.hinge.cable!.length +
  ' mm'
const endpoint = (d: BenchData) => (d.end === 'A' ? '镜框端 A' : '镜腿端 B')
const dir = (d: 'close' | 'open') => (d === 'close' ? '收拢' : '展开')
type Report = ReturnType<typeof validateBench>
type Force = NonNullable<Report['force']>
type Life = NonNullable<Report['life']>
function forceText(p: Force['peak']) {
  return dir(p.direction) + ' ' + p.angle + '° · ' + number(p.force) + ' N · 第 ' + p.round + ' 轮'
}
function ForceView({
  force: f,
  limit,
  angle,
  seek,
  end,
  linked,
}: View & { force: Force; limit: number | null; end: number; linked: boolean }) {
  const [round, setRound] = useState(f.peak.round)
  const active = f.rounds.includes(round) ? round : f.peak.round
  const points = f.points.filter((p) => p.round === active)
  const selected = linked ? points.find((p) => p.angle === angle) : undefined
  const jump = (p: Force['peak']) => {
    setRound(p.round)
    seek(p.angle)
  }
  const high = Math.max(limit ?? 0, f.peak.force) || 1
  const x = (a: number) => 10 + (a / end) * 194
  const y = (n: number) => 110 - (n / high) * 81
  return (
    <>
      <strong>采样峰值 · {forceText(f.peak)}</strong>
      <button className="primary" disabled={!linked} onClick={() => jump(f.peak)}>
        定位峰值
      </button>
      {f.directional
        .filter((p) => p !== f.peak)
        .map((p) => (
          <button key={p.direction} disabled={!linked} onClick={() => jump(p)}>
            {dir(p.direction)}峰值 · {p.angle}° · {number(p.force)} N
          </button>
        ))}
      {f.rounds.length > 1 && (
        <label>
          试验轮次
          <select value={active} onChange={(e) => setRound(e.target.value)}>
            {f.rounds.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
      )}
      <svg viewBox="0 0 218 132" role="img" aria-label="收拢和展开的实测拉力">
        <text x="8" y="15">
          {number(high)} N
        </text>
        <text x="105" y="15" fill="#429ddd">
          ● 收拢
        </text>
        <text x="162" y="15" fill="#d68d38">
          ● 展开
        </text>
        <path d="M10 25 V110 H204" stroke="currentColor" opacity=".35" fill="none" />
        <text x="8" y="126">
          0°
        </text>
        <text x="206" y="126" textAnchor="end">
          {end}°
        </text>
        {limit !== null && (
          <path d={'M10 ' + y(limit) + 'H204'} stroke="#e15a52" strokeDasharray="4 3" />
        )}
        {linked && <path d={'M' + x(angle) + ' 24V110'} stroke="currentColor" opacity=".55" />}
        {(['close', 'open'] as const).map((k, i) => (
          <g key={k} fill={i ? '#d68d38' : '#429ddd'}>
            {points.map((p, j) => {
              const v = p[k],
                prev = points[j - 1]
              return v === null ? null : (
                <g key={p.angle}>
                  {prev && prev[k] !== null && (
                    <line
                      x1={x(prev.angle)}
                      x2={x(p.angle)}
                      y1={y(prev[k])}
                      y2={y(v)}
                      stroke={i ? '#d68d38' : '#429ddd'}
                      strokeWidth="1.6"
                    />
                  )}
                  <circle
                    cx={x(p.angle)}
                    cy={y(v)}
                    r={selected === p ? 4 : 2.6}
                    onClick={() => linked && seek(p.angle)}
                  >
                    <title>
                      {dir(k)} {p.angle}° · {number(v)} N
                    </title>
                  </circle>
                </g>
              )
            })}
          </g>
        ))}
      </svg>
      <label>
        原始测点 · {active} 轮 · 收拢 / 展开
        <select
          disabled={!linked}
          value={selected?.angle ?? ''}
          onChange={(e) => seek(Number(e.target.value))}
        >
          <option disabled value="">
            {linked ? +angle.toFixed(2) + '° 未采样' : '历史记录'}
          </option>
          {points.map((p) => (
            <option key={p.angle} value={p.angle}>
              {p.angle}° · {p.close ?? '—'} / {p.open ?? '—'} N {p.time}
            </option>
          ))}
        </select>
      </label>
      {f.issues.length > 0 && <small role="alert">待复核 · {f.issues.join('、')}</small>}
      {limit !== null && (
        <b>
          上限 {limit} N · {f.over.length} 个测点超限
        </b>
      )}
      {f.over.length > 0 && (
        <div className="bench-list">
          {f.over.map((p) => (
            <button key={p.index + p.direction} disabled={!linked} onClick={() => jump(p)}>
              {forceText(p)}
            </button>
          ))}
        </div>
      )}
      <small>只比较采到的点。连线表示走势，未采角度不补值。</small>
    </>
  )
}
function LifeView({ life: l, goal }: { life: Life; goal: number | null }) {
  const target = l.target
  const first = l.rows.find((r) => r.status === '失效')
  const max = l.rows.at(-1)!.cycles
  return (
    <>
      <strong>
        共 {l.rows.length} 件 · 待复核 {l.review} 件
      </strong>
      {target && goal ? (
        <p>
          目标 {number(goal)} 次<br />
          截至目标失效 {target.failed} · 达到 {target.reached} · 提前停测 {target.stopped}
          <br />
          目标时仍在观察 {target.observed} 件<br />
          {l.last === 0
            ? '暂无可统计样件'
            : goal > l.last
              ? '超出观察范围，证据不足'
              : target.survival !== null
                ? '估计存活率 ' + +(target.survival * 100).toFixed(2) + '%'
                : '未观察到失效，仅列试验次数'}
        </p>
      ) : (
        <small>填写目标次数后可分组查看。</small>
      )}
      <div>
        首次失效 {first ? number(first.cycles) + ' 次' : '尚未观察到'}
        <br />
        中位寿命{l.median !== null ? '估计 ' + number(l.median) + ' 次' : '尚未达到'}
      </div>
      <div className="bench-list">
        {l.rows.map((r) => (
          <details key={r.id}>
            <summary>
              {r.id} · {number(r.cycles)} · {r.status}
              <div className="bench-bar">
                <i
                  style={{
                    width: (r.cycles / max) * 100 + '%',
                    background:
                      r.status === '失效'
                        ? '#dc7068'
                        : r.status === '待复核'
                          ? '#ca9c55'
                          : '#429ddd',
                  }}
                />
                {goal && goal <= max && <b style={{ left: (goal / max) * 100 + '%' }} />}
              </div>
            </summary>
            <p>
              {goal &&
                r.status !== '待复核' &&
                (r.status === '失效' && r.cycles <= goal
                  ? '截至目标失效'
                  : r.cycles < goal
                    ? '提前停测'
                    : '达到目标') + ' · '}
              {r.note || '未填现象'} ·{' '}
              {r.status === '待复核'
                ? '未计入统计'
                : r.status === '失效'
                  ? '按首次失效计'
                  : '仅观察至停测次数'}
            </p>
          </details>
        ))}
      </div>
      <small>按独立样件用 Kaplan–Meier 法估计。未失效停测只计至停测时，结果限本组工况。</small>
    </>
  )
}
type Tab = '开合拉力' | '疲劳寿命' | '录入记录'
function BenchPanel({
  controls,
  scope,
  saved,
  linked,
  angle,
  seek,
  onSaved,
}: View & {
  controls: BenchControls
  scope: BenchScope
  saved?: BenchEntry
  linked: boolean
  onSaved: (created: string) => void
}) {
  const [draft, setDraft] = useState(saved?.data ?? blank)
  const [tab, setTab] = useState<Tab>(saved && !saved.data.readings ? '疲劳寿命' : '开合拉力')
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const pending = useRef(0)
  useEffect(
    () => () => {
      pending.current++
    },
    [],
  )
  const update = (changes: Partial<BenchData>) => {
    setDraft((d) => ({ ...d, ...changes }))
    setError('')
  }
  const outcome = useMemo<Partial<Report> & { data?: BenchData; error?: string }>(() => {
    if (!draft.batch.trim() || !draft.condition.trim())
      return { error: '请填写线材料号与批次、同组试验条件' }
    const result = benchData.safeParse(draft)
    if (!result.success) return { error: '请检查字段长度、正数量程和上限、整数目标次数' }
    try {
      return { data: result.data, ...validateBench(result.data, scope.hinge.angle) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [draft, scope])
  const { data, force, life } = outcome
  const changed = !saved || JSON.stringify(saved.data) !== JSON.stringify(draft)
  const field = (
    key: 'batch' | 'condition' | 'sample' | 'instrument' | 'limitSource',
    label: string,
    placeholder?: string,
  ) => (
    <label>
      {label}
      <input
        maxLength={120}
        value={draft[key]}
        placeholder={placeholder}
        onChange={(e) => update({ [key]: e.target.value })}
      />
    </label>
  )
  const numeric = (key: 'target' | 'limit' | 'range', label: string) => (
    <label>
      {label}
      <input
        type="number"
        min="0"
        step={key === 'target' ? 1 : 'any'}
        value={draft[key] ?? ''}
        onChange={(e) => update({ [key]: e.target.value === '' ? null : e.target.valueAsNumber })}
      />
    </label>
  )
  const table = (key: 'readings' | 'trials', title: string) => (
    <>
      <label>
        {title}
        <textarea
          rows={4}
          aria-label={title}
          onPaste={(e) => {
            const box = e.currentTarget
            if (
              box.value.length -
                (box.selectionEnd - box.selectionStart) +
                e.clipboardData.getData('text/plain').length >
              benchTextLimit
            ) {
              e.preventDefault()
              setError('粘贴超过 24000 字符，原记录已保留')
            }
          }}
          maxLength={benchTextLimit}
          spellCheck={false}
          value={draft[key]}
          onChange={(e) => update({ [key]: e.target.value })}
        />
      </label>
      <label>
        或导入{title}
        <input
          type="file"
          accept=".txt,.tsv,.csv"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (!file) return
            e.target.value = ''
            const id = ++pending.current
            setImporting(true)
            try {
              if (file.size > benchTextLimit * 4) throw Error('文件过大，请分批录入')
              const text = await file.text()
              if (text.length > benchTextLimit || text.includes('\uFFFD') || !text.trim())
                throw Error('请核对 UTF-8 编码和记录长度')
              if (id === pending.current) update({ [key]: text })
            } catch (e) {
              if (id === pending.current) setError(message(e))
            } finally {
              if (id === pending.current) setImporting(false)
            }
          }}
        />
      </label>
    </>
  )
  const ask = () => {
    if (!data || !linked) return
    controls.ask(
      '请结合以下软线试验记录和几何风险给出复测建议。只分析数据，保留待复核项，不推断未测值。' +
        JSON.stringify({
          version: name(scope),
          saved: saved && !changed ? saved.created : '未保存试算',
          batch: data.batch,
          condition: data.condition,
          force: force && {
            sample: data.sample,
            end: endpoint(data),
            unit: 'N',
            angle,
            atAngle: force.points.filter((p) => p.angle === angle).slice(0, 10),
            peak: force.peak,
            directional: force.directional,
            limit: data.limit,
            basis: data.limitSource,
            range: data.range,
            instrument: data.instrument,
            issues: force.issues,
            over: force.over.slice(0, 10),
            overCount: force.over.length,
          },
          life: life && {
            count: life.rows.length,
            review: life.review,
            goal: data.target,
            target: life.target,
            last: life.last,
            median: life.median,
            failures: life.failures,
            first: life.rows.find((r) => r.status === '失效'),
          },
        }),
    )
  }
  return (
    <>
      <b>
        {linked ? '当前试件' : '历史试件'} · {name(scope)}
      </b>
      {saved && (
        <small>
          {saved.data.batch} · {saved.data.condition} · {new Date(saved.created).toLocaleString()}
        </small>
      )}
      {!linked && <small role="alert">历史版本，仅供查阅。复查此版本后才能联动结构。</small>}
      <div className="fit-actions">
        {(['开合拉力', '疲劳寿命', '录入记录'] as const).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === '录入记录' ? (
        <>
          <small>
            每组单独保存。换线材或工况请新建记录。无表头，逗号或制表符分隔，每表最多 500
            行。未测留空。
          </small>
          <fieldset disabled={!linked || importing} className="bench-form">
            <fieldset disabled={!!saved} className="bench-form">
              {field('batch', '线材料号与批次')}
              {field('condition', '同组试验条件', '端接、速度、温度、通电、失效准则')}
              <strong>测力计记录</strong>
              {field('sample', '测力样件')}
              <div className="fit-row">
                <label>
                  测力位置
                  <select
                    value={draft.end}
                    onChange={(e) => update({ end: e.target.value as BenchData['end'] })}
                  >
                    <option value="A">镜框端 A</option>
                    <option value="B">镜腿端 B</option>
                  </select>
                </label>
                <label>
                  原始单位
                  <select
                    value={draft.unit}
                    onChange={(e) => update({ unit: e.target.value as BenchData['unit'] })}
                  >
                    <option>N</option>
                    <option>mN</option>
                  </select>
                </label>
              </div>
              {field('instrument', '仪器与校准依据')}
              {numeric('range', '量程上限 N')}
              <label>
                <input
                  type="checkbox"
                  checked={draft.checked}
                  onChange={(e) => update({ checked: e.target.checked })}
                />{' '}
                已核实校准、去皮、角度同步、沿线测力且装夹未改变路径
              </label>
              <small>
                角度、收拢、展开，可追加轮次、时间。角度从 0° 至 {scope.hinge.angle}
                °，缺方向请保留空列。
              </small>
              {table('readings', '拉力读数')}
              <strong>循环试验</strong>
              <small>
                样件、累计次数、失效 / 未失效 /
                待复核、现象（可选）。开合往返算一次。每件一行，失效区间不明或异常停机选待复核。
              </small>
            </fieldset>
            {table('trials', '样件记录')}
            {saved && <small>续测请更新原样件所在行，另存后保留原记录。</small>}
          </fieldset>
        </>
      ) : tab === '开合拉力' ? (
        force && data ? (
          <>
            <small>
              {data.batch} · {data.sample} · {endpoint(data)} · 原始 {data.unit}
            </small>
            <ForceView
              force={force}
              angle={angle}
              seek={seek}
              linked={linked}
              end={scope.hinge.angle}
              limit={data.limit}
            />
          </>
        ) : (
          <p>实测拉力未提供或待核对。请到「录入记录」填写测力计数据。</p>
        )
      ) : life && data ? (
        <LifeView life={life} goal={data.target} />
      ) : (
        <p>寿命未试验或待核对。请到「录入记录」填写样件记录。</p>
      )}
      <fieldset disabled={!linked || importing} className="bench-form">
        {tab !== '疲劳寿命' && (
          <>
            {numeric('limit', '拉力上限 N')}
            {field('limitSource', '上限依据')}
          </>
        )}
        {tab !== '开合拉力' && numeric('target', '目标开合次数')}
      </fieldset>
      {draft.readings || draft.trials ? (
        outcome.error ? (
          <small role="alert">{outcome.error}</small>
        ) : (
          <small>
            {changed ? '未保存 · 试算' : '已保存 · 本次试验'}
            {force ? ' · 峰值 ' + number(force.peak.force) + ' N' : ' · 拉力未测'}
            {life ? ' · ' + life.rows.length + ' 件' : ' · 寿命未测'}
          </small>
        )
      ) : (
        <small>只有几何检查，尚无试验数据。</small>
      )}
      {changed && (draft.readings || draft.trials) && (
        <small>切换试件或更改走线前请先保存试验。</small>
      )}
      {error && <p role="alert">{error}</p>}
      {linked && (
        <div className="fit-actions">
          <button
            disabled={!data || importing || !changed}
            onClick={async () => {
              if (!data) return
              try {
                onSaved(await controls.save(scope, data))
              } catch (e) {
                setError(message(e))
              }
            }}
          >
            {saved ? '另存试验' : '保存试验'}
          </button>
          <button disabled={!data || importing} onClick={ask}>
            放入 AI 草稿
          </button>
        </div>
      )}
    </>
  )
}
export function CableBench({
  controls,
  scope,
  angle,
  seek,
}: View & { controls: BenchControls; scope?: BenchScope }) {
  const [entry, setEntry] = useState('')
  const [trial, setTrial] = useState('')
  const { history, trials } = controls
  const available = trials.filter((t) => t.fit.hinge?.cable)
  const chosen = available.find((t) => t.file === trial) ?? available[0]
  const saved = history.find((r) => r.created === entry)
  const current = saved?.scope ?? scope
  const linked = !!scope && !!current && sameScope(scope, current)
  return (
    <details className="cable-bench">
      <summary>拉力与寿命 · {history.length} 份记录</summary>
      <div>
        {chosen && (
          <>
            <label>
              选择要载入的试装件
              <select value={chosen.file} onChange={(e) => setTrial(e.target.value)}>
                {available.map((t) => (
                  <option key={t.file}>{t.file}</option>
                ))}
              </select>
            </label>
            <button
              onClick={() => {
                setEntry('')
                controls.load(chosen.fit.hinge!, chosen.file)
              }}
            >
              载入并检查试装件
            </button>
          </>
        )}
        {history.length > 0 && (
          <label>
            试验记录
            <select
              aria-label="试验记录"
              value={saved?.created ?? ''}
              onChange={(e) => setEntry(e.target.value)}
            >
              <option value="">新建记录</option>
              {history.map((r) => (
                <option key={r.created} value={r.created}>
                  {r.data.batch} · {r.data.sample || '循环'} · {r.scope.file} ·{' '}
                  {new Date(r.created).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
        )}
        {saved && !linked && (
          <button
            onClick={() =>
              controls.load(
                saved.scope.hinge,
                saved.scope.file === 'model.step' ? undefined : saved.scope.file,
              )
            }
          >
            复查此版本
          </button>
        )}
        {current ? (
          <BenchPanel
            key={JSON.stringify(current) + entry}
            controls={controls}
            saved={saved}
            scope={current}
            linked={linked}
            angle={angle}
            seek={seek}
            onSaved={setEntry}
          />
        ) : (
          <p>请先检查开合与软线，或载入已另存的试装件。实测拉力未提供，寿命未试验。</p>
        )}
      </div>
    </details>
  )
}
