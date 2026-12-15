import { z } from 'zod'

/** 我的空间根目录里的采购记录，一张普通 Markdown 表格；页面和 Agent 都经主进程服务读写它。 */
export const FOOD_PURCHASE_FILE = '食物采购.md'

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((value) => !/[\u0000-\u001f]/.test(value), '不能包含换行或控制字符')

const purchaseDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '采购日期要写成 YYYY-MM-DD')
  .refine((value) => {
    const time = Date.parse(`${value}T00:00:00Z`)
    return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
  }, '采购日期不存在')

export const foodPurchaseValuesSchema = z
  .object({
    date: purchaseDate,
    food: text(40).refine((value) => value.length > 0, '食物不能为空'),
    price: text(40).refine((value) => value.length > 0, '价格不能为空'),
    channel: text(40),
    note: text(200),
  })
  .strict()
export type FoodPurchaseValues = z.infer<typeof foodPurchaseValuesSchema>

export const foodPurchasePatchSchema = foodPurchaseValuesSchema
  .partial()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), '没有要修改的内容')
export type FoodPurchasePatch = z.infer<typeof foodPurchasePatchSchema>

const workspacePath = z.string().min(1).max(4096)
const id = z.string().min(1).max(64)
export const foodPurchaseListInputSchema = z.object({ workspacePath }).strict()
export const foodPurchaseAddInputSchema = z
  .object({ workspacePath, values: foodPurchaseValuesSchema })
  .strict()
export const foodPurchaseUpdateInputSchema = z
  .object({ workspacePath, id, patch: foodPurchasePatchSchema })
  .strict()
export const foodPurchaseDeleteInputSchema = z.object({ workspacePath, id }).strict()
export type FoodPurchaseListInput = z.infer<typeof foodPurchaseListInputSchema>
export type FoodPurchaseAddInput = z.infer<typeof foodPurchaseAddInputSchema>
export type FoodPurchaseUpdateInput = z.infer<typeof foodPurchaseUpdateInputSchema>
export type FoodPurchaseDeleteInput = z.infer<typeof foodPurchaseDeleteInputSchema>

export interface FoodPurchaseLowest {
  /** 如 `4.5 元/斤`；重量单位统一折成每斤。 */
  price: string
  date: string
  channel: string
  /** 这一条自己就是最低价。 */
  self: boolean
}

export interface FoodPurchase extends FoodPurchaseValues {
  /** 由这一行的内容得出；行被改过后旧 id 失效，不会改错行。 */
  id: string
  /** 同一种食物、同类单位里的最低价；价格读不出数字时为 null。 */
  lowest: FoodPurchaseLowest | null
}

export interface FoodPurchaseList {
  /** 采购日期从新到旧。 */
  purchases: FoodPurchase[]
  /** 文件里像记录但读不出来的行数。 */
  unreadable: number
}

const jinPerUnit: Record<string, number> = {
  斤: 1,
  市斤: 1,
  公斤: 2,
  千克: 2,
  kg: 2,
  克: 1 / 500,
  g: 1 / 500,
  两: 0.1,
}

/**
 * 「5.9元/斤」「25元3斤」「9.9/500g」「¥12.8」→ 单价。没写单位的 unit 为空，只和同样没写单位的比。
 * 「5斤」这类没有价格的写法返回 null。
 */
export function parseFoodPrice(value: string): { amount: number; unit: string } | null {
  const match =
    /^([¥￥])?\s*(\d+(?:\.\d+)?)\s*(元|块钱|块|rmb)?\s*(?:([/／每一])\s*)?(?:(\d+(?:\.\d+)?)\s*)?([^\d\s/／]{1,4})?$/i.exec(
      value.trim(),
    )
  if (!match) return null
  const [, sign, amountText, currency, separator, quantityText, unitText] = match
  if ((unitText || quantityText) && !sign && !currency && !separator) return null
  if (quantityText && !unitText) return null
  const quantity = quantityText ? Number(quantityText) : 1
  if (!quantity) return null
  const unit = (unitText ?? '').toLowerCase()
  const jin = jinPerUnit[unit]
  return jin
    ? { amount: Number(amountText) / (quantity * jin), unit: '斤' }
    : { amount: Number(amountText) / quantity, unit }
}

/** 给每条记录配上同食物、同类单位里的最低价；并列时取最近一次。 */
export function withLowest(rows: Array<FoodPurchaseValues & { id: string }>): FoodPurchase[] {
  const lowest = new Map<string, { amount: number; unit: string; row: (typeof rows)[number] }>()
  const parsed = rows.map((row) => {
    const price = parseFoodPrice(row.price)
    if (!price) return { row, key: null, amount: 0 }
    const key = `${row.food}\n${price.unit}`
    const best = lowest.get(key)
    if (
      !best ||
      price.amount < best.amount ||
      (price.amount === best.amount && row.date > best.row.date)
    )
      lowest.set(key, { ...price, row })
    return { row, key, amount: price.amount }
  })
  return parsed.map(({ row, key, amount }) => {
    const best = key === null ? undefined : lowest.get(key)
    return {
      ...row,
      lowest: best
        ? {
            price: `${Math.round(best.amount * 100) / 100} 元${best.unit ? `/${best.unit}` : ''}`,
            date: best.row.date,
            channel: best.row.channel,
            self: amount === best.amount,
          }
        : null,
    }
  })
}
