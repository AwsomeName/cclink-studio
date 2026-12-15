import { z } from 'zod'
import { FOOD_PURCHASE_FILE } from '../../../../shared/diet/food-purchase'
import type { FoodPurchaseService } from '../../../diet/food-purchase-service'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../../types'

const MAX_LIST = 200
const fields = {
  date: { type: 'string', description: '采购日期，YYYY-MM-DD；用户没说哪天就用今天' },
  food: { type: 'string', description: '食物名称，如「脐橙」。同一种食物沿用已有记录里的叫法' },
  price: {
    type: 'string',
    description: '价格，尽量带单位以便比最低价，如「5.9元/斤」「25元/3斤」「12元/盒」',
  },
  channel: { type: 'string', description: '采购渠道，如「盒马」「菜市场」「拼多多」' },
  note: { type: 'string', description: '备注，可空' },
}

const TOOLS: ToolDefinition[] = [
  {
    name: 'food_purchase_list',
    description: `列出我的空间「饮食」页的食物采购记录（${FOOD_PURCHASE_FILE}），含采购日期、食物、价格、渠道、备注和历史最低价。修改前先用它拿到记录 id；用户问某样东西哪里便宜、上次多少钱时也用它。`,
    inputSchema: {
      type: 'object',
      properties: {
        food: { type: 'string', description: '可选，只列名称包含这段文字的食物' },
        limit: { type: 'number', description: `最多返回几条，默认 50，最大 ${MAX_LIST}` },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'food_purchase_add',
    description:
      '给「饮食」页添加一条食物采购记录。用户说买了什么、多少钱、在哪买的时使用；一次买多样就逐条添加。价格不清楚时先问用户，不要编。最低价由 Studio 自动算，不用填。',
    inputSchema: { type: 'object', properties: fields, required: ['date', 'food', 'price'] },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'food_purchase_update',
    description:
      '修改一条食物采购记录，只传要改的字段。id 来自 food_purchase_list 或 food_purchase_add；改过之后 id 会变，用返回的新 id。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '记录 id' }, ...fields },
      required: ['id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

const listSchema = z.object({
  food: z.string().trim().max(40).optional(),
  limit: z.number().int().min(1).max(MAX_LIST).default(50),
})

/** 右侧 Agent 读写食物采购记录；只在绑定「我的空间」的普通会话里出现。 */
export class FoodPurchaseToolModule implements ToolModule {
  readonly name = 'food-purchase'
  readonly tools = TOOLS

  constructor(private readonly service: FoodPurchaseService) {}

  isVisible(context?: ToolExecutionContext): boolean {
    if (
      !context ||
      context.ownerSession ||
      context.ownerDeskFiles ||
      context.ownerExecutionId ||
      context.scheduledTaskPolicy ||
      context.workTaskPolicy ||
      context.articlePublishingPolicy ||
      context.imageResearchPolicy
    )
      return false
    const workspace = context.trustedWorkspace
    return workspace?.kind === 'local' && this.service.isPersonalRoot(workspace.rootPath)
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const workspace = context?.trustedWorkspace
    if (!this.isVisible(context) || workspace?.kind !== 'local')
      return { success: false, error: '食物采购记录只在“我的空间”的会话中可用' }
    const root = workspace.rootPath
    try {
      switch (toolName) {
        case 'food_purchase_list': {
          const { food, limit } = listSchema.parse(params)
          const { purchases, unreadable } = await this.service.list(root)
          const matching = food ? purchases.filter((item) => item.food.includes(food)) : purchases
          return {
            success: true,
            total: matching.length,
            purchases: matching.slice(0, limit),
            unreadable,
          }
        }
        case 'food_purchase_add':
          return {
            success: true,
            purchase: await this.service.add(root, {
              channel: '',
              note: '',
              ...params,
            } as Parameters<FoodPurchaseService['add']>[1]),
          }
        case 'food_purchase_update': {
          const { id, ...patch } = params
          return {
            success: true,
            purchase: await this.service.update(root, z.string().min(1).parse(id), patch),
          }
        }
        default:
          throw new Error(`未知食物采购工具: ${toolName}`)
      }
    } catch (error) {
      return { success: false, error: foodPurchaseError(error) }
    }
  }
}

function foodPurchaseError(error: unknown): string {
  if (error instanceof z.ZodError)
    return error.issues.map((issue) => `${issue.path.join('.')}：${issue.message}`).join('；')
  return error instanceof Error ? error.message : '食物采购记录操作失败'
}
