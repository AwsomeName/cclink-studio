import { z } from 'zod'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../types'
import { localCaller } from '../../session-delegation/local'
import type { ProductRuns } from '../../fs/product-runs'
import {
  iterateReportSchema,
  productCaseSituationSchema,
  productCaseVerifySchema,
} from '../../../shared/app-development'
import { reportProductIterate } from '../../fs/product-iterate-service'
import { reportProductCases } from '../../fs/product-cases-service'
import { reportProductDevelop } from '../../fs/product-develop-service'
import { reportProductRedraw } from '../../fs/product-define-service'

const id = z.string().regex(/^[a-f0-9]{32}$/)
const text = z.string().trim().min(1).max(4000)
const screenId = z.string().trim().min(1).max(200)
const schemas = {
  appdev_report_iterate: iterateReportSchema,
  appdev_report_cases: z.strictObject({
    jobId: id,
    cases: z
      .array(
        z.strictObject({
          caseId: z.string().min(1).max(120).optional(),
          screenId,
          name: text.max(200),
          type: productCaseSituationSchema.optional(),
          verify: productCaseVerifySchema.optional(),
          given: text.optional(),
          when: text.optional(),
          then: text.optional(),
          round: z.number().int().min(1).max(2).optional(),
        }),
      )
      .max(200)
      .optional(),
    syncedScreens: z.array(screenId).max(200).optional(),
    questions: z
      .array(
        z.strictObject({
          screenId,
          type: productCaseSituationSchema.optional(),
          text,
          options: z.array(text.max(500)).min(2).max(10),
        }),
      )
      .max(50)
      .optional(),
  }),
  appdev_report_develop: z.strictObject({
    jobId: id,
    inventories: text,
    evidence: text,
    outcomes: z.record(
      z.string().min(1).max(200),
      z.enum(['已完成', '已完成（原有实现）', '执行失败', '需你定']),
    ),
  }),
  appdev_report_redraw: z.strictObject({
    turnId: id,
    status: z.enum(['已完成', '执行失败']),
    detail: text,
  }),
}
const descriptions = {
  appdev_report_iterate:
    '一次回传本次实机任务。实测与装包填写 apkSha256、appVersion、device 和全部自动项 results，截图为功能目录内相对路径。对照填 comparisons，修复填 issues。执行失败只报 failure。本人走查与签收仅由用户操作。',
  appdev_report_cases:
    '一次回传本次验收清单。新增项省略 caseId，更新项使用原编号。syncedScreens 指已经逐项核对的页面，设计摘要由宿主校验写入。questions 仅提交待本人选择的规则歧义。',
  appdev_report_develop:
    '回传本轮开发任务的源码盘点、测试验证证据及逐页结果。outcomes 以本批页面或场景 ID 为键。',
  appdev_report_redraw: '回传本轮重画任务的结果与产物说明，完成时由 Studio 读取目标样稿核验。',
}

export class AppDevelopmentTools implements ToolModule {
  readonly name = 'app-development'
  readonly tools: ToolDefinition[] = (Object.keys(schemas) as (keyof typeof schemas)[]).map(
    (name) => {
      const { properties, required } = z.toJSONSchema(schemas[name])
      return {
        name,
        description: descriptions[name],
        inputSchema: { type: 'object', properties: properties ?? {}, required },
        annotations: { readOnlyHint: false, destructiveHint: false },
      }
    },
  )
  constructor(private readonly runs: ProductRuns) {}
  private binding(context?: ToolExecutionContext) {
    const caller = localCaller(context, this.runs.sessions.worktrees)
    return caller && this.runs.current(caller.id, caller.runId, caller.path)
  }
  isVisible(context?: ToolExecutionContext, name?: string) {
    const binding = this.binding(context)
    return !!binding && (!name || name === 'appdev_report_' + binding.kind)
  }
  getExecutionPolicy(name: string) {
    return {
      requireConfirmation: false,
      riskLevel: 'write' as const,
      summary: [{ label: '回传任务', value: descriptions[name as keyof typeof schemas] }],
    }
  }
  async execute(name: string, params: Record<string, unknown>, context?: ToolExecutionContext) {
    const binding = this.binding(context)
    if (!binding) throw Error('当前运行没有匹配的后台派发任务')
    if (name === 'appdev_report_iterate')
      return reportProductIterate(
        this.runs,
        binding,
        iterateReportSchema.parse(params),
        context?.abortSignal,
      )
    if (name === 'appdev_report_cases')
      return reportProductCases(
        this.runs,
        binding,
        schemas[name].parse(params),
        context?.abortSignal,
      )
    if (name === 'appdev_report_develop')
      return reportProductDevelop(
        this.runs,
        binding,
        schemas[name].parse(params),
        context?.abortSignal,
      )
    if (name === 'appdev_report_redraw')
      return reportProductRedraw(
        this.runs,
        binding,
        schemas[name].parse(params),
        context?.abortSignal,
      )
    throw Error('未知的回传工具')
  }
}
