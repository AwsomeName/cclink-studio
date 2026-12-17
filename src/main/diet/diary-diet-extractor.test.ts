import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DiaryDietExtractor } from './diary-diet-extractor'

const diaryText =
  '# 2026-12-14 周一\n\n## 昨日总结\n昨天中午点了外卖牛肉面。\n\n## 今日打卡\n| 08:00 | 早餐 | 鸡蛋牛奶 |\n计划晚上吃火锅\n'
const answer = (meals: unknown[]): string =>
  JSON.stringify({ diaries: [{ diary: '2026-12-14', meals }] })
let root = ''
let contents: Record<string, string>
const ai = vi.fn<(purpose: string, prompt: string, timeoutMs: number) => Promise<string>>()
const make = () =>
  new DiaryDietExtractor({
    dataDirectory: root,
    readDiary: async (_root, path) => contents[path],
    assertPersonalRoot: (path) => {
      if (path !== '/space') throw new Error('只在我的空间可用')
    },
    ai,
  })
const input = (retry = false) => ({
  workspacePath: '/space',
  diaries: [{ date: '2026-12-14', path: 'a.md' }],
  retry,
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'diet-extract-'))
  contents = { 'a.md': diaryText }
  ai.mockReset()
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('DiaryDietExtractor', () => {
  it('keeps only verbatim quotes, dates them, and asks once per diary content', async () => {
    ai.mockResolvedValue(
      answer([
        { day: '昨日', quotes: ['中午点了外卖牛肉面', '晚上吃了苹果'] },
        { day: '今日', quotes: ['早餐 | 鸡蛋牛奶'] },
      ]),
    )
    const expected = {
      rows: [
        { diaryDate: '2026-12-14', date: '2026-12-13', text: '中午点了外卖牛肉面' },
        { diaryDate: '2026-12-14', date: '2026-12-14', text: '早餐 | 鸡蛋牛奶' },
      ],
    }
    expect(await make().extract(input())).toEqual(expected)
    expect(await make().extract(input())).toEqual(expected)
    expect(ai).toHaveBeenCalledTimes(1)
    expect(await readFile(join(root, 'diary-extracts.json'), 'utf8')).not.toContain('火锅')
    contents['a.md'] += '晚饭吃了白菜\n'
    await make().extract(input())
    expect(ai).toHaveBeenCalledTimes(2)
  })

  it('reports a failure, does not repeat it by itself, and retries on request', async () => {
    ai.mockRejectedValue(new Error('本机 AI 未就绪'))
    const extractor = make()
    expect(await extractor.extract(input())).toEqual({ rows: [], error: '本机 AI 未就绪' })
    expect(await extractor.extract(input())).toEqual({ rows: [], error: '本机 AI 未就绪' })
    expect(ai).toHaveBeenCalledTimes(1)
    ai.mockResolvedValue(answer([]))
    expect(await extractor.extract(input(true))).toEqual({ rows: [] })
  })

  it('does not record a diary the AI left out as having no meals', async () => {
    ai.mockResolvedValue('{"diaries":[]}')
    expect((await make().extract(input())).error).toContain('无法解析')
  })

  it('skips blank templates and other projects', async () => {
    contents['a.md'] = '# 2026-12-14 周一\n\n今日体重：\n昨日饮食：\n\n## 今日打卡\n| | |\n'
    expect(await make().extract(input())).toEqual({ rows: [] })
    expect(ai).not.toHaveBeenCalled()
    await expect(make().extract({ ...input(), workspacePath: '/other' })).rejects.toThrow()
  })
})

it('sandbox only projects quotes already cached for the matching diary version', async () => {
  const extractor = make()
  expect(await extractor.readCached(input(true))).toEqual({ rows: [] })
  expect(ai).not.toHaveBeenCalled()
  ai.mockResolvedValue(answer([{ day: '昨日', quotes: ['中午点了外卖牛肉面'] }]))
  const actual = await extractor.extract(input())
  expect(actual.rows).toHaveLength(1)
  expect(await extractor.readCached(input())).toEqual(actual)
  contents['a.md'] += 'changed'
  expect(await extractor.readCached(input())).toEqual({ rows: [] })
  expect(ai).toHaveBeenCalledTimes(1)
})
