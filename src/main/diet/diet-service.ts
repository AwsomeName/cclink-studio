import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import {
  dietItemsSchema,
  dietRecommendationSchema,
  type DietItem,
  type DietRecommendInput,
  type DietRecommendation,
  type DietToday,
  type DietWorkspaceInput,
} from '../../shared/diet/diet-types'
import { callAiJson, type AiText } from '../techdaily/ai-json'
import { dayIn } from '../techdaily/techdaily-service'

const KEEP_DAYS = 14
const AVOID_DAYS = 7
const AI_TIMEOUT_MS = 120_000

const recommendationsFileSchema = z
  .object({
    version: z.literal(1),
    days: z.record(z.string(), z.unknown()),
  })
  .strict()

function shiftDay(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10)
}

export function buildDietPrompt(input: {
  day: string
  timezone: string
  avoidNames: string[]
}): string {
  const avoidLine = input.avoidNames.length
    ? `- 避免重复：最近推荐过【${input.avoidNames.join('、')}】，尽量不再推荐（含常见别名）。`
    : '- 品种尽量常见、好买。'
  return [
    `今天日期：${input.day}`,
    `所在时区：${input.timezone}`,
    '',
    '请按当前日期和所在时区，推荐今天适合买的 3 种应季水果和 2 种应季蔬菜。要求：',
    '- 先由时区判断大致地区、南北半球和当地季节（Asia/Shanghai 按中国内地当季菜场供应判断）。',
    '- 推荐当地此时大量上市、通常便宜又好吃的果蔬；优先普通菜场、超市或网购容易买到的日常品种。',
    '- 不写任何价格数字或货币单位（如「X元」「X块」「¥X」），不声称查过行情或联网比价。',
    avoidLine,
    '- 5 条之间尽量不同类（例如不要同时推荐三种柑橘类，或两种几乎一样的绿叶菜）。',
    '- 每条包含 4 个字段：',
    '  - kind：只能是 "水果" 或 "蔬菜"（恰好 3 条 "水果"、2 条 "蔬菜"）。',
    '  - name：中文名称，不超过 12 字，5 条名称不重复。',
    '  - reason：说明为什么这时候买，不超过 60 字，不含价格。',
    '  - pick：说明怎么挑，不超过 60 字，不含价格。',
    '- 字符串内部如需引用词语请用中文引号「」，不要出现未转义的英文双引号。',
    '',
    '只输出 JSON {"items":[…]}，不要代码块围栏，不要任何解释文字：',
    '{"items":[{"kind":"水果","name":"…","reason":"…","pick":"…"}]}',
  ].join('\n')
}

export function validateDietAiOutput(raw: Record<string, unknown>): DietItem[] | null {
  const parsed = z.object({ items: dietItemsSchema }).safeParse(raw)
  if (!parsed.success) return null
  const fruits = parsed.data.items.filter((item) => item.kind === '水果')
  const vegetables = parsed.data.items.filter((item) => item.kind === '蔬菜')
  return [...fruits, ...vegetables]
}

export interface DietServiceDependencies {
  /** `userData/diet`. */
  dataDirectory: string
  personalRoot: () => string | null
  timezone: (root: string) => Promise<string>
  now?: () => Date
  ai?: AiText
}

export class DietService {
  private readonly now: () => Date
  private inFlight: Promise<DietToday> | null = null
  private readonly lastErrors = new Map<string, string>()

  constructor(private readonly deps: DietServiceDependencies) {
    this.now = deps.now ?? (() => new Date())
  }

  private get filePath(): string {
    return join(this.deps.dataDirectory, 'recommendations.json')
  }

  private root(workspacePath: string): string {
    const personal = this.deps.personalRoot()
    if (!personal || resolve(personal) !== resolve(workspacePath))
      throw new Error('饮食推荐只在“我的空间”中可用')
    return personal
  }

  private async readDays(): Promise<Record<string, DietRecommendation>> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as unknown
      const parsed = recommendationsFileSchema.safeParse(raw)
      if (!parsed.success) return {}
      const days: Record<string, DietRecommendation> = {}
      for (const [day, entry] of Object.entries(parsed.data.days)) {
        const valid = dietRecommendationSchema.safeParse(entry)
        if (valid.success && valid.data.day === day) days[day] = valid.data
      }
      return days
    } catch {
      return {}
    }
  }

  private async writeDays(days: Record<string, DietRecommendation>): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
    const temporary = `${this.filePath}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify({ version: 1, days }, null, 2) + '\n', {
      mode: 0o600,
    })
    await rename(temporary, this.filePath)
  }

  async getToday(input: DietWorkspaceInput): Promise<DietToday> {
    const root = this.root(input.workspacePath)
    const timezone = await this.deps.timezone(root)
    const day = dayIn(timezone, this.now())
    const days = await this.readDays()
    const error = this.lastErrors.get(day)
    return {
      day,
      timezone,
      recommendation: days[day] ?? null,
      ...(error ? { error } : {}),
    }
  }

  recommend(input: DietRecommendInput): Promise<DietToday> {
    let root: string
    try {
      root = this.root(input.workspacePath)
    } catch (error) {
      return Promise.reject(error)
    }
    if (this.inFlight) return this.inFlight
    const task = this.runRecommend(root, input.refresh).finally(() => {
      if (this.inFlight === task) this.inFlight = null
    })
    this.inFlight = task
    return task
  }

  private async runRecommend(root: string, refresh: boolean): Promise<DietToday> {
    const timezone = await this.deps.timezone(root)
    const day = dayIn(timezone, this.now())
    const days = await this.readDays()
    const existing = days[day] ?? null
    if (existing && !refresh) {
      return { day, timezone, recommendation: existing }
    }
    try {
      if (!this.deps.ai) throw new Error('本机 AI 未就绪')
      const avoidSince = shiftDay(day, -AVOID_DAYS)
      const avoidSet = new Set<string>()
      for (const d of Object.keys(days).sort()) {
        if (d < avoidSince || (refresh ? d > day : d >= day)) continue
        for (const item of days[d].items) avoidSet.add(item.name)
      }
      const prompt = buildDietPrompt({ day, timezone, avoidNames: [...avoidSet] })
      const { value: items } = await callAiJson(
        this.deps.ai,
        'diet-recommend',
        prompt,
        validateDietAiOutput,
        AI_TIMEOUT_MS,
      )
      const recommendation: DietRecommendation = {
        day,
        timezone,
        generatedAt: this.now().toISOString(),
        items,
      }
      const keepSince = shiftDay(day, -(KEEP_DAYS - 1))
      const nextDays: Record<string, DietRecommendation> = {}
      for (const [d, rec] of Object.entries(days)) {
        if (d >= keepSince) nextDays[d] = rec
      }
      nextDays[day] = recommendation
      await this.writeDays(nextDays)
      this.lastErrors.delete(day)
      return { day, timezone, recommendation }
    } catch (error) {
      const message = error instanceof Error ? error.message : '生成推荐失败'
      this.lastErrors.set(day, message)
      return { day, timezone, recommendation: existing, error: message }
    }
  }
}
