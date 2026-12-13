import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DietService } from './diet-service'
import type { DietItem } from '../../shared/diet/diet-types'

let root: string
let data: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'diet-space-'))
  data = await mkdtemp(join(tmpdir(), 'diet-data-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(data, { recursive: true, force: true })
})

const SAMPLE_A: DietItem[] = [
  {
    kind: '水果',
    name: '赣南脐橙',
    reason: '十二月正值盛产期，汁水足酸甜适口',
    pick: '选果皮细腻橙红、拿在手里沉甸甸的',
  },
  {
    kind: '水果',
    name: '红富士苹果',
    reason: '秋冬晚熟果糖分积累充分，脆甜耐放',
    pick: '看果蒂新鲜微绿、表面有自然条纹的',
  },
  {
    kind: '水果',
    name: '猕猴桃',
    reason: '当季果肉饱满，常温放软后香甜多汁',
    pick: '选体型匀称无磕碰、轻捏果肩微软的',
  },
  {
    kind: '蔬菜',
    name: '娃娃菜',
    reason: '冬季叶球紧实清甜，适合快炒或煮汤',
    pick: '挑叶片嫩黄包心紧、根部切口新鲜的',
  },
  {
    kind: '蔬菜',
    name: '冬笋',
    reason: '初冬刚出土肉质细嫩，鲜味足不涩口',
    pick: '选笋壳紧包略带泥、底部洁白能掐动的',
  },
]

const SAMPLE_B: DietItem[] = [
  {
    kind: '水果',
    name: '草莓',
    reason: '头茬冬草莓上市，香气浓果肉细腻',
    pick: '选果蒂鲜绿上翘、籽粒金黄不凹陷的',
  },
  {
    kind: '水果',
    name: '柚子',
    reason: '冬令柑橘大果，清润耐存不易上火',
    pick: '挑上尖下宽不歪斜、同体积更沉手的',
  },
  {
    kind: '水果',
    name: '冬枣',
    reason: '晚熟脆枣甜度高，果皮薄脆少渣',
    pick: '选果肩微红带青、表皮光滑硬实的',
  },
  {
    kind: '蔬菜',
    name: '菠菜',
    reason: '霜后冬菠菜叶厚味甜，涩感明显减轻',
    pick: '选根部紫红短小、叶片厚实挺括的',
  },
  {
    kind: '蔬菜',
    name: '白萝卜',
    reason: '冬吃萝卜水分足，炖汤清甜无糠心',
    pick: '挑表皮光滑洁白、掂起来压手的',
  },
]

describe('DietService', () => {
  it('rejects requests outside My Space', async () => {
    const service = new DietService({
      dataDirectory: data,
      personalRoot: () => root,
      timezone: async () => 'Asia/Shanghai',
      ai: async () => JSON.stringify({ items: SAMPLE_A }),
    })
    await expect(service.getToday({ workspacePath: '/elsewhere' })).rejects.toThrow(/我的空间/)
    await expect(
      service.recommend({ workspacePath: '/elsewhere', refresh: false }),
    ).rejects.toThrow(/我的空间/)
  })

  it('caches today without calling AI again and includes today names on refresh', async () => {
    const ai = vi.fn(async (_purpose: string, prompt: string) =>
      JSON.stringify({ items: prompt.includes('赣南脐橙') ? SAMPLE_B : SAMPLE_A }),
    )
    const service = new DietService({
      dataDirectory: data,
      personalRoot: () => root,
      timezone: async () => 'Asia/Shanghai',
      now: () => new Date('2026-12-13T04:00:00Z'),
      ai,
    })

    const initial = await service.getToday({ workspacePath: root })
    expect(initial).toEqual({
      day: '2026-12-13',
      timezone: 'Asia/Shanghai',
      recommendation: null,
    })

    const first = await service.recommend({ workspacePath: root, refresh: false })
    expect(ai).toHaveBeenCalledTimes(1)
    expect(first.recommendation?.items.map((item) => item.name)).toEqual([
      '赣南脐橙',
      '红富士苹果',
      '猕猴桃',
      '娃娃菜',
      '冬笋',
    ])

    const cached = await service.recommend({ workspacePath: root, refresh: false })
    expect(ai).toHaveBeenCalledTimes(1)
    expect(cached.recommendation).toEqual(first.recommendation)
    expect((await service.getToday({ workspacePath: root })).recommendation).toEqual(
      first.recommendation,
    )

    const refreshed = await service.recommend({ workspacePath: root, refresh: true })
    expect(ai).toHaveBeenCalledTimes(2)
    const refreshPrompt = ai.mock.calls[1][1]
    for (const item of SAMPLE_A) {
      expect(refreshPrompt).toContain(item.name)
    }
    expect(refreshed.recommendation?.items.map((item) => item.name)).toEqual([
      '草莓',
      '柚子',
      '冬枣',
      '菠菜',
      '白萝卜',
    ])

    const fileInfo = await stat(join(data, 'recommendations.json'))
    expect(fileInfo.mode & 0o777).toBe(0o600)
  })

  it('shares a single in-flight Promise across concurrent recommend calls', async () => {
    let release!: (text: string) => void
    const ai = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve
        }),
    )
    const service = new DietService({
      dataDirectory: data,
      personalRoot: () => root,
      timezone: async () => 'Asia/Shanghai',
      now: () => new Date('2026-12-13T04:00:00Z'),
      ai,
    })

    const p1 = service.recommend({ workspacePath: root, refresh: false })
    const p2 = service.recommend({ workspacePath: root, refresh: false })
    await vi.waitFor(() => expect(ai).toHaveBeenCalledTimes(1))
    release(JSON.stringify({ items: SAMPLE_A }))

    const [r1, r2] = await Promise.all([p1, p2])
    expect(ai).toHaveBeenCalledTimes(1)
    expect(r1).toEqual(r2)
    expect(r1.recommendation?.items).toHaveLength(5)
  })

  it('keeps failure in memory without writing and keeps old items on refresh error', async () => {
    let shouldFail = true
    const ai = vi.fn(async () => {
      if (shouldFail) throw new Error('本地模型连接超时')
      return JSON.stringify({ items: SAMPLE_A })
    })
    const service = new DietService({
      dataDirectory: data,
      personalRoot: () => root,
      timezone: async () => 'Asia/Shanghai',
      now: () => new Date('2026-12-13T04:00:00Z'),
      ai,
    })

    const failed = await service.recommend({ workspacePath: root, refresh: false })
    expect(failed).toEqual({
      day: '2026-12-13',
      timezone: 'Asia/Shanghai',
      recommendation: null,
      error: '本地模型连接超时',
    })
    await expect(stat(join(data, 'recommendations.json'))).rejects.toThrow()
    expect(await service.getToday({ workspacePath: root })).toEqual(failed)

    shouldFail = false
    const recovered = await service.recommend({ workspacePath: root, refresh: false })
    expect(recovered.error).toBeUndefined()
    expect(recovered.recommendation?.items).toEqual(SAMPLE_A)
    expect((await service.getToday({ workspacePath: root })).error).toBeUndefined()

    shouldFail = true
    const refreshFailed = await service.recommend({ workspacePath: root, refresh: true })
    expect(refreshFailed.error).toBe('本地模型连接超时')
    expect(refreshFailed.recommendation?.items).toEqual(SAMPLE_A)
    const persisted = JSON.parse(await readFile(join(data, 'recommendations.json'), 'utf8')) as {
      days: Record<string, { items: DietItem[] }>
    }
    expect(persisted.days['2026-12-13'].items).toEqual(SAMPLE_A)
  })

  it('regenerates next day, avoids 7d, prunes >14d, and tolerates corrupt file', async () => {
    await writeFile(join(data, 'recommendations.json'), '{not-valid-json')
    let current = new Date('2026-12-01T04:00:00Z')
    const ai = vi.fn(async (_purpose: string, _prompt: string) =>
      JSON.stringify({ items: SAMPLE_A }),
    )
    const service = new DietService({
      dataDirectory: data,
      personalRoot: () => root,
      timezone: async () => 'Asia/Shanghai',
      now: () => current,
      ai,
    })

    expect((await service.getToday({ workspacePath: root })).recommendation).toBeNull()
    await service.recommend({ workspacePath: root, refresh: false })
    expect(ai).toHaveBeenCalledTimes(1)

    // Next day: generates afresh and passes yesterday's names in the avoid list.
    current = new Date('2026-12-02T04:00:00Z')
    ai.mockImplementationOnce(async () => JSON.stringify({ items: SAMPLE_B }))
    expect((await service.getToday({ workspacePath: root })).recommendation).toBeNull()
    const nextDay = await service.recommend({ workspacePath: root, refresh: false })
    expect(ai).toHaveBeenCalledTimes(2)
    expect(ai.mock.calls[1][1]).toContain('赣南脐橙')
    expect(nextDay.day).toBe('2026-12-02')
    expect(nextDay.recommendation?.items).toEqual(SAMPLE_B)

    // Jump 15 days ahead (2026-12-16): 2026-12-01 and 2026-12-02 are >14 days old and pruned.
    current = new Date('2026-12-16T04:00:00Z')
    await service.recommend({ workspacePath: root, refresh: false })
    expect(ai).toHaveBeenCalledTimes(3)
    expect(ai.mock.calls[2][1]).not.toContain('赣南脐橙')
    const saved = JSON.parse(await readFile(join(data, 'recommendations.json'), 'utf8')) as {
      days: Record<string, unknown>
    }
    expect(Object.keys(saved.days)).toEqual(['2026-12-16'])
  })

  it.each([
    [
      'contains price in reason',
      SAMPLE_A.map((item, index) =>
        index === 0 ? { ...item, reason: '大量上市只要 3.5 元一斤' } : item,
      ),
    ],
    [
      'contains price symbol in pick',
      SAMPLE_A.map((item, index) => (index === 1 ? { ...item, pick: '挑 ¥10 左右的' } : item)),
    ],
    [
      'wrong fruit/vegetable ratio',
      SAMPLE_A.map((item, index) => (index === 2 ? { ...item, kind: '蔬菜' as const } : item)),
    ],
    ['wrong total count', SAMPLE_A.slice(0, 4)],
    [
      'duplicate item names',
      SAMPLE_A.map((item, index) => (index === 1 ? { ...item, name: '赣南脐橙' } : item)),
    ],
  ])('rejects invalid AI output (%s) without writing a file', async (_caseName, badItems) => {
    const ai = vi.fn(async () => JSON.stringify({ items: badItems }))
    const service = new DietService({
      dataDirectory: data,
      personalRoot: () => root,
      timezone: async () => 'Asia/Shanghai',
      now: () => new Date('2026-12-13T04:00:00Z'),
      ai,
    })

    const result = await service.recommend({ workspacePath: root, refresh: false })
    // callAiJson tries once plus one corrective retry.
    expect(ai).toHaveBeenCalledTimes(2)
    expect(result.recommendation).toBeNull()
    expect(result.error).toMatch(/AI 输出无法解析/)
    await expect(stat(join(data, 'recommendations.json'))).rejects.toThrow()
  })
})
