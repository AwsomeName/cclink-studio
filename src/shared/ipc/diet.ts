import { defineIpcCall } from './contract'
import type {
  DietRecommendInput,
  DietResult,
  DietToday,
  DietWorkspaceInput,
} from '../diet/diet-types'
import type { DietExtractInput, DietExtractResult } from '../diet/diary-diet-extract'
import type {
  FoodPurchase,
  FoodPurchaseAddInput,
  FoodPurchaseDeleteInput,
  FoodPurchaseList,
  FoodPurchaseListInput,
  FoodPurchaseUpdateInput,
} from '../diet/food-purchase'

export const dietIpc = {
  getToday: defineIpcCall<[DietWorkspaceInput], DietResult<DietToday>>('diet:get-today'),
  recommend: defineIpcCall<[DietRecommendInput], DietResult<DietToday>>('diet:recommend'),
  extractDiaries: defineIpcCall<[DietExtractInput], DietResult<DietExtractResult>>(
    'diet:extract-diaries',
  ),
  listPurchases: defineIpcCall<[FoodPurchaseListInput], DietResult<FoodPurchaseList>>(
    'diet:list-purchases',
  ),
  addPurchase: defineIpcCall<[FoodPurchaseAddInput], DietResult<FoodPurchase>>('diet:add-purchase'),
  updatePurchase: defineIpcCall<[FoodPurchaseUpdateInput], DietResult<FoodPurchase>>(
    'diet:update-purchase',
  ),
  deletePurchase: defineIpcCall<[FoodPurchaseDeleteInput], DietResult<null>>(
    'diet:delete-purchase',
  ),
  ensurePurchaseFile: defineIpcCall<[FoodPurchaseListInput], DietResult<string>>(
    'diet:ensure-purchase-file',
  ),
} as const

export interface DietApiContract {
  getToday(input: DietWorkspaceInput): Promise<DietResult<DietToday>>
  recommend(input: DietRecommendInput): Promise<DietResult<DietToday>>
  /** 用本机 AI 从日记正文里摘出饮食原句；已处理过的日记直接用缓存。 */
  extractDiaries(input: DietExtractInput): Promise<DietResult<DietExtractResult>>
  listPurchases(input: FoodPurchaseListInput): Promise<DietResult<FoodPurchaseList>>
  addPurchase(input: FoodPurchaseAddInput): Promise<DietResult<FoodPurchase>>
  updatePurchase(input: FoodPurchaseUpdateInput): Promise<DietResult<FoodPurchase>>
  deletePurchase(input: FoodPurchaseDeleteInput): Promise<DietResult<null>>
  /** 没有记录文件时先建空表，返回它的路径。 */
  ensurePurchaseFile(input: FoodPurchaseListInput): Promise<DietResult<string>>
}
