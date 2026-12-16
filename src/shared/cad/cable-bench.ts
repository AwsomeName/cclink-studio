import { z } from 'zod'
import { hingeSpec } from './hinge'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const trialFile = z
  .string()
  .max(100)
  .regex(/^试装-[\p{L}\p{N} _().（）-]+\.step$/u)
export const benchScope = z.strictObject({
  file: z.union([z.literal('model.step'), trialFile]),
  shell: hash,
  frame: hash,
  lid: hash.optional(),
  hinge: hingeSpec.refine((h) => !!h.cable, '需要跨铰链软线设置'),
})
export type BenchScope = z.infer<typeof benchScope>
const label = z
  .string()
  .trim()
  .max(120)
  .regex(/^[^\p{Cc}]*$/u)
export const benchTextLimit = 24000
// Preserve empty columns at the edges of TSV rows, especially a missing angle.
const table = z
  .string()
  .max(benchTextLimit)
  .refine((text) => !text.includes('\0'))
const positive = z.number().positive().max(1e6)
export const benchData = z.strictObject({
  batch: label.min(1),
  condition: label.min(1),
  sample: label,
  end: z.enum(['A', 'B']),
  unit: z.enum(['N', 'mN']),
  instrument: label,
  checked: z.boolean(),
  range: positive.nullable(),
  limit: positive.nullable(),
  limitSource: label,
  target: z.number().int().positive().max(1e9).nullable(),
  readings: table,
  trials: table,
})
export type BenchData = z.infer<typeof benchData>
export type ForcePoint = {
  angle: number
  close: number | null
  open: number | null
  round: string
  time: string
}
export type LifeRow = {
  id: string
  cycles: number
  status: '失效' | '未失效' | '待复核'
  note: string
}
const count = (s: string) => /^[1-9]\d{0,9}$/.test(s) && Number(s) <= 1e9
const decimal = (s: string) =>
  /^-?(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/.test(s) && Math.abs(Number(s)) <= 1e6
function rows(text: string) {
  if (!text.trim()) return []
  if (text.length > benchTextLimit) throw Error('记录过长，请分批录入')
  const lines = text.replace(/^[\r\n]+|[\r\n]+$/g, '').split(/\r?\n/)
  if (lines.length > 500) throw Error('每组最多 500 行')
  return lines.map((line) => line.split(/[,，\t]/).map((v) => v.trim()))
}
export function parseForces(text: string, end: number, unit: BenchData['unit']) {
  const seen = new Set<string>()
  return rows(text)
    .map(([a, b, c, round = '1', time = '', ...rest], i): ForcePoint => {
      const fail = '拉力第 ' + (i + 1) + ' 行'
      if (!decimal(a) || +a / end < 0 || +a / end > 1)
        throw Error(fail + '角度需在 0° 与 ' + end + '° 之间')
      if (
        b === undefined ||
        c === undefined ||
        (!b && !c) ||
        rest.length ||
        !round ||
        round.length > 24 ||
        time.length > 48
      )
        throw Error(fail + '请填角度、收拢、展开，可加轮次和时间')
      const key = JSON.stringify([+a, round])
      if (seen.has(key)) throw Error(fail + '同轮角度重复，请按轮次区分')
      seen.add(key)
      const read = (s: string) => {
        if (!s) return null
        if (!decimal(s) || +s < 0) throw Error(fail + '读数需为非负数')
        return unit === 'mN' ? Number(s) / 1000 : Number(s)
      }
      return { angle: +a, close: read(b), open: read(c), round, time }
    })
    .sort((a, b) => Math.abs(a.angle) - Math.abs(b.angle))
}
export function parseCycles(text: string) {
  const seen = new Set<string>()
  return rows(text)
    .map(([id, n, status, note = '', ...rest], i): LifeRow => {
      const fail = '循环第 ' + (i + 1) + ' 行'
      if (
        !id ||
        id.length > 48 ||
        !count(n) ||
        rest.length ||
        note.length > 160 ||
        !['失效', '未失效', '待复核'].includes(status)
      )
        throw Error(fail + '请核对样件、次数、状态和可选备注')
      if (seen.has(id)) throw Error(fail + '样件重复，每件只保留首次失效或最后一次观察')
      seen.add(id)
      return { id, cycles: +n, status: status as LifeRow['status'], note }
    })
    .sort((a, b) => a.cycles - b.cycles)
}
export function assessForces(data: BenchData, end: number) {
  const points = parseForces(data.readings, end, data.unit)
  if (!points.length) return null
  const samples = points.flatMap((point, index) =>
    (['close', 'open'] as const).flatMap((direction) => {
      const force = point[direction]
      return force === null ? [] : [{ ...point, index, direction, force }]
    }),
  )
  const peak = samples.reduce((x, y) => (x.force >= y.force ? x : y))
  const directional = (['close', 'open'] as const).flatMap((direction) => {
    const group = samples.filter((s) => s.direction === direction)
    return group.length ? [group.reduce((x, y) => (x.force >= y.force ? x : y))] : []
  })
  const issues: string[] = []
  if (!data.instrument || !data.checked) issues.push('校准、去皮、同步或装夹未核实')
  if (!data.range) issues.push('量程未填')
  else if (peak.force >= data.range) issues.push('达到或超过量程，峰值待复核')
  if (points.some((p) => p.close === null || p.open === null)) issues.push('缺方向读数')
  const rounds = Array.from(new Set(points.map((p) => p.round)))
  if (
    rounds.some((r) => ![0, end].every((a) => points.some((p) => p.round === r && p.angle === a)))
  )
    issues.push('部分轮次未覆盖两端')
  if (data.limit === null) issues.push('未设拉力上限')
  else if (!data.limitSource) issues.push('缺上限依据')
  return {
    points,
    peak,
    directional,
    rounds,
    issues,
    over: samples.filter((s) => data.limit !== null && s.force > data.limit),
  }
}

// Kaplan–Meier product limit. Exact failures at a time precede tied withdrawals.
// Every independent specimen contributes once, including unfailed withdrawals.
export function assessLife(data: BenchData) {
  const rows = parseCycles(data.trials)
  if (!rows.length) return null
  const cohort = rows.filter((r) => r.status !== '待复核')
  const goal = data.target
  const last = cohort.at(-1)?.cycles ?? 0
  let median: number | null = null,
    survival = 1,
    atGoal = 1,
    failures = 0
  for (let i = 0; i < cohort.length; ) {
    const t = cohort[i].cycles,
      risk = cohort.length - i
    let events = 0
    while (i < cohort.length && cohort[i].cycles === t) {
      if (cohort[i].status === '失效') events++
      i++
    }
    failures += events
    survival *= (risk - events) / risk
    if (median === null && survival <= 0.5 + 1e-12) median = t
    if (goal && t <= goal) atGoal = survival
  }
  const failed = cohort.filter((r) => goal && r.status === '失效' && r.cycles <= goal).length
  const stopped = cohort.filter((r) => goal && r.status === '未失效' && r.cycles < goal).length
  return {
    rows,
    median,
    last,
    failures,
    review: rows.length - cohort.length,
    target: goal
      ? {
          failed,
          stopped,
          reached: cohort.length - failed - stopped,
          observed: cohort.filter((r) => r.cycles >= goal).length,
          survival: goal <= last && failures ? atGoal : null,
        }
      : null,
  }
}
export function validateBench(data: BenchData, angle: number) {
  const force = assessForces(data, angle)
  const life = assessLife(data)
  if (!force && !life) throw Error('至少填写一组试验记录')
  if (force && !data.sample) throw Error('请填写测力样件编号')
  return { force, life }
}
export const benchEntry = z.strictObject({
  scope: benchScope,
  data: benchData,
  created: z.string().datetime(),
})
export type BenchEntry = z.infer<typeof benchEntry>
export const benchTag = ' · 软线试验凭据 '
export function benchHistory(records: { text: string }[]): BenchEntry[] {
  const entries: BenchEntry[] = []
  for (const { text } of records) {
    const i = text.indexOf(benchTag)
    if (i < 0 || text.length > 350000) continue
    try {
      const entry = benchEntry.parse(JSON.parse(text.slice(i + benchTag.length)))
      validateBench(entry.data, entry.scope.hinge.angle)
      entries.push(entry)
    } catch {
      continue
    }
  }
  return entries.reverse()
}
export function sameScope(a: BenchScope, b: BenchScope) {
  return (
    a.file === b.file &&
    a.shell === b.shell &&
    a.frame === b.frame &&
    a.lid === b.lid &&
    JSON.stringify(a.hinge) === JSON.stringify(b.hinge)
  )
}
