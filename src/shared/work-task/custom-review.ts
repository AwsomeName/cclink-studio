import { z } from 'zod'

const short = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\r\n]+$/)
const price = z.number().positive().max(1e9)
const days = z.number().int().positive().max(36500)
const modeRules = z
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
const modeVersion = z.strictObject({
  id: z.uuid(),
  version: z.number().int().positive(),
  rules: modeRules,
})
const row = z.strictObject({
  name: z.string().trim().min(1).max(400),
  category: z.string().max(100),
  price,
  days,
})
const reviewSource = z.strictObject({
  mode: modeVersion,
  rows: z.array(row).min(1).max(100),
  source: z.string().trim().min(1).max(180),
  request: z.string().max(600),
})
type ReviewSource = z.infer<typeof reviewSource>
const reviewProgress = z.strictObject({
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
type Review = { input: ReviewSource; progress: z.infer<typeof reviewProgress> }
function eligible(r: Review, i: number) {
  const x = r.input.rows[i]
  if (!x) return false
  return (
    r.input.mode.rules.kind === 'review' ||
    (x.price <= r.progress.price && x.days <= r.progress.days)
  )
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
    rules.instructions && '能力要求：' + rules.instructions,
    request && '本次备注（未自动核验）：' + request,
    quote &&
      '单价上限 ' +
        p.price +
        ' 元 · 交期上限 ' +
        p.days +
        ' 天 · ' +
        (rules.priority === 'price' ? '单价' : '交期') +
        '优先',
    !rows.some((_, i) => eligible(r, i)) && '无合格项：' + p.empty,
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
