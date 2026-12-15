import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseFoodPrice } from '../../../../shared/diet/food-purchase'
import { FoodPurchaseService } from '../../../diet/food-purchase-service'
import type { ToolExecutionContext } from '../../types'
import { FoodPurchaseToolModule } from './index'

let root = ''
let service: FoodPurchaseService
let tools: FoodPurchaseToolModule
let context: ToolExecutionContext
const file = (): string => join(root, '食物采购.md')
const call = (name: string, params: Record<string, unknown>, ctx = context) =>
  tools.execute(name, params, ctx) as Promise<{
    success: boolean
    error?: string
    purchase: { id: string; price: string; lowest: unknown }
    purchases: Array<{ id: string; food: string; lowest: unknown }>
  }>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'food-purchase-'))
  service = new FoodPurchaseService(() => root)
  tools = new FoodPurchaseToolModule(service)
  context = { trustedWorkspace: { kind: 'local', rootPath: root, workspaceKey: root } }
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('parseFoodPrice', () => {
  it.each([
    ['5.9元/斤', 5.9, '斤'],
    ['9元/公斤', 4.5, '斤'],
    ['25元3斤', 25 / 3, '斤'],
    ['9.9/500g', 9.9, '斤'],
    ['5块一斤', 5, '斤'],
    ['12元/盒', 12, '盒'],
    ['¥12.8', 12.8, ''],
  ])('reads %s', (text, amount, unit) => {
    const price = parseFoodPrice(text)
    expect(price?.unit).toBe(unit)
    expect(price?.amount).toBeCloseTo(amount)
  })
  it.each(['5斤', '便宜', '', '10元/0斤'])('does not guess %s', (text) => {
    expect(parseFoodPrice(text)).toBeNull()
  })
})

describe('food purchase tools', () => {
  it('adds, compares and updates records in the shared file', async () => {
    await call('food_purchase_add', {
      date: '2026-12-10',
      food: '脐橙',
      price: '9元/公斤',
      channel: '菜市场',
    })
    const added = await call('food_purchase_add', {
      date: '2026-12-15',
      food: '脐橙',
      price: '5.9元/斤',
      note: 'a|b',
    })
    expect(added.purchase.lowest).toEqual({
      price: '4.5 元/斤',
      date: '2026-12-10',
      channel: '菜市场',
      self: false,
    })
    const updated = await call('food_purchase_update', { id: added.purchase.id, price: '3元/斤' })
    expect(updated.purchase).toMatchObject({ price: '3元/斤', note: 'a|b', lowest: { self: true } })
    // The old id no longer names a row.
    expect(
      await call('food_purchase_update', { id: added.purchase.id, price: '1元/斤' }),
    ).toMatchObject({ success: false, error: expect.stringContaining('重新读取') })
    expect(await readFile(file(), 'utf8')).toBe(
      '# 食物采购\n\n| 采购日期 | 食物 | 价格 | 渠道 | 备注 |\n| --- | --- | --- | --- | --- |\n' +
        '| 2026-12-10 | 脐橙 | 9元/公斤 | 菜市场 |  |\n| 2026-12-15 | 脐橙 | 3元/斤 |  | a\\|b |\n',
    )
    expect(await readdir(root)).toEqual(['食物采购.md'])
  })

  it('keeps every record when several are added at once', async () => {
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        call('food_purchase_add', { date: '2026-12-15', food: `菜${index}`, price: '1元' }),
      ),
    )
    expect((await call('food_purchase_list', {})).purchases).toHaveLength(8)
  })

  it('keeps own columns, other tables and text; tells identical rows apart', async () => {
    const row = '| 2026-12-01 | 苹果 | 4元/斤 | 超市 | 甜 |'
    await writeFile(
      file(),
      `前言\n\n| 采购日期 | 食物 | 价格 | 渠道 | 口感 |\n|---|---|---|---|---|\n${row}\n${row}\n| 昨天 | 梨 | 3 | | |\n\n| 别的表 |\n|---|\n| 1 |\n`,
    )
    const { purchases, unreadable } = await service.list(root)
    expect(unreadable).toBe(1)
    expect(new Set(purchases.map((item) => item.id)).size).toBe(2)
    // Newest first: the second identical row is listed first.
    await service.update(root, purchases[0].id, { price: '5元/斤' })
    const content = await readFile(file(), 'utf8')
    expect(content).toContain(`${row}\n| 2026-12-01 | 苹果 | 5元/斤 | 超市 | 甜 |\n| 昨天`)
    expect(content.startsWith('前言\n')).toBe(true)
    expect(content.endsWith('| 别的表 |\n|---|\n| 1 |\n')).toBe(true)
  })

  it('rejects bad input without touching the file', async () => {
    for (const params of [
      { date: '2026-02-30', food: '梨', price: '3元' },
      { date: '2026-12-15', food: '', price: '3元' },
      { date: '2026-12-15', food: '梨' },
      { date: '2026-12-15', food: '梨', price: '3元', extra: 1 },
    ])
      expect((await call('food_purchase_add', params)).success).toBe(false)
    expect(await readdir(root)).toEqual([])
  })

  it('is only offered to ordinary My Space conversations', async () => {
    expect(tools.isVisible(context)).toBe(true)
    const other: ToolExecutionContext = {
      trustedWorkspace: { kind: 'local', rootPath: tmpdir(), workspaceKey: tmpdir() },
    }
    expect(tools.isVisible(other)).toBe(false)
    expect((await call('food_purchase_list', {}, other)).success).toBe(false)
    expect(tools.isVisible({ ...context, scheduledTaskPolicy: {} as never })).toBe(false)
    expect(tools.isVisible(undefined)).toBe(false)
  })
})
