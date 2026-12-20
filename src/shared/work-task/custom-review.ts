import { z } from 'zod'

const short = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\r\n]+$/)
const price = z.number().positive().max(1e9)
const days = z.number().int().positive().max(36500)
export const modeRules = z
  .strictObject({
    name: short,
    kind: z.enum(['quote', 'review']),
    output: short,
    instructions: z.string().max(600),
    group: z.boolean(),
    priority: z.enum(['price', 'days']),
    price,
    days,
    fields: z
      .array(z.strictObject({ name: short, required: z.boolean() }))
      .min(1)
      .max(8),
  })
  .refine((v) => new Set(v.fields.map((f) => f.name)).size === v.fields.length, '字段名重复')
export type ModeRules = z.infer<typeof modeRules>
export const modeVersion = z.strictObject({
  id: z.uuid(),
  version: z.number().int().positive(),
  rules: modeRules,
})
export type ModeVersion = z.infer<typeof modeVersion>
const row = z.strictObject({
  name: z.string().trim().min(1).max(400),
  category: z.string().max(100),
  price,
  days,
})
export const reviewSource = z.strictObject({
  mode: modeVersion,
  rows: z.array(row).min(1).max(100),
  source: z.string().trim().min(1).max(180),
  request: z.string().max(600),
})
export type ReviewSource = z.infer<typeof reviewSource>
export const reviewProgress = z.strictObject({
  price,
  days,
  empty: z.string().max(500),
  items: z
    .array(
      z.strictObject({
        picked: z.boolean(),
        notes: z.array(z.string().max(500)).max(8),
        recheck: z.boolean(),
        auto: z.boolean(),
      }),
    )
    .min(1)
    .max(100),
})
export const customReview = z
  .strictObject({ input: reviewSource, progress: reviewProgress })
  .refine(
    ({ input, progress }) =>
      input.rows.length === progress.items.length &&
      progress.items.every((item) => item.notes.length === input.mode.rules.fields.length),
    '资料或字段数量不匹配',
  )
  .refine(
    (r) => r.progress.items.every((item, i) => !item.picked || eligible(r, i)),
    '存在不符合条件的选择',
  )
export type Review = { input: ReviewSource; progress: z.infer<typeof reviewProgress> }
export function freshReview(input: ReviewSource): Review {
  const { price, days, fields } = input.mode.rules
  return {
    input,
    progress: {
      price,
      days,
      empty: '',
      items: input.rows.map(() => ({
        picked: false,
        notes: fields.map(() => ''),
        recheck: false,
        auto: false,
      })),
    },
  }
}
export function eligible(r: Review, i: number) {
  const x = r.input.rows[i]
  if (!x) return false
  return (
    r.input.mode.rules.kind === 'review' ||
    (x.price <= r.progress.price && x.days <= r.progress.days)
  )
}
export function ranked(r: Review) {
  const priority = r.input.mode.rules.priority
  return r.input.rows
    .map((_, i) => i)
    .filter((i) => eligible(r, i))
    .sort((a, b) => r.input.rows[a][priority] - r.input.rows[b][priority])
}
export function reason(r: Review, i: number) {
  const x = r.input.rows[i]
  const label = r.input.mode.rules.priority === 'price' ? '单价优先' : '交期优先'
  return (
    x.name.slice(0, 160) +
    '，单价 ' +
    x.price +
    ' 元，交期 ' +
    x.days +
    ' 天。符合单价 ≤ ' +
    r.progress.price +
    ' 元、交期 ≤ ' +
    r.progress.days +
    ' 天的要求。' +
    (ranked(r)[0] === i ? '按' + label + '排序第一。' : '')
  )
}
export function changeLimits(r: Review, price: number, days: number): Review {
  if (r.progress.price === price && r.progress.days === days) return r
  const next = structuredClone(r)
  Object.assign(next.progress, { price, days, empty: '' })
  next.progress.items.forEach((item, i) => {
    if (!eligible(next, i)) item.picked = false
    if (item.auto) item.notes[0] = eligible(next, i) ? reason(next, i) : ''
    if (item.notes.some((note, n) => !!note.trim() && (n > 0 || !item.auto))) item.recheck = true
  })
  return customReview.parse(next)
}
export function missing(r: Review): string {
  const { items, empty } = r.progress
  if (!ranked(r).length) return empty.trim() ? '' : '请填写无合格项的原因'
  if (!items.some((item) => item.picked)) return '请先选择至少一项'
  for (const [i, item] of items.entries()) {
    if (!item.picked) continue
    if (item.recheck) return '请重新核对第 ' + (i + 1) + ' 项'
    const field = r.input.mode.rules.fields.find((f, n) => f.required && !item.notes[n].trim())
    if (field) return '第 ' + (i + 1) + ' 项请填写「' + field.name + '」'
  }
  return ''
}
export function reviewReport(title: string, r: Review) {
  const {
    input: { mode, source, request, rows },
    progress: p,
  } = r
  const rules = mode.rules,
    quote = rules.kind === 'quote'
  return [
    '# ' + rules.output,
    '',
    title + ' · ' + rules.name + ' V' + mode.version,
    '来源：' + source,
    rules.instructions && '模式要求：' + rules.instructions,
    request && '本次备注（未自动核验）：' + request,
    quote &&
      '单价上限 ' +
        p.price +
        ' 元 · 交期上限 ' +
        p.days +
        ' 天 · ' +
        (rules.priority === 'price' ? '单价' : '交期') +
        '优先',
    !ranked(r).length && '无合格项：' + p.empty,
    '',
    ...rows.flatMap((row, i) => {
      const item = p.items[i]
      const state = item.picked
        ? quote
          ? '入围'
          : '保留'
        : eligible(r, i)
          ? '未选'
          : [row.price > p.price ? '超预算' : '', row.days > p.days ? '超交期' : '']
              .filter(Boolean)
              .join('、')
      return [
        '- [' +
          state +
          '] ' +
          row.name +
          (quote
            ? ' · ' + row.price + ' 元 / ' + row.days + ' 天'
            : row.category
              ? ' · ' + row.category
              : ''),
        ...(item.picked
          ? rules.fields.flatMap((f, n) =>
              item.notes[n].trim() ? ['  - ' + f.name + '：' + item.notes[n]] : [],
            )
          : []),
      ]
    }),
  ]
    .filter((line) => line !== false)
    .join('\n')
}
const turn = z.strictObject({ q: z.string().max(1000), a: z.string().max(2000) })
export const reviewPrompt = z.strictObject({
  root: z.string().min(1).max(4096),
  request: z.string().trim().min(1).max(1000),
  history: z.array(turn).max(5),
  context: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('customize'), rules: modeRules.nullable() }),
    z.strictObject({ kind: z.literal('work'), review: customReview }),
  ]),
})
export type ReviewPrompt = z.infer<typeof reviewPrompt>
export const reviewAnswer = z.strictObject({
  reply: z.string().trim().min(1).max(2000),
  rules: modeRules.optional(),
  suggestion: z
    .strictObject({ row: z.number().int().nonnegative(), note: z.string().max(500) })
    .optional(),
})
export type ReviewAnswer = z.infer<typeof reviewAnswer>
