import { defineIpcCall } from './contract'
import type {
  DietRecommendInput,
  DietResult,
  DietToday,
  DietWorkspaceInput,
} from '../diet/diet-types'

export const dietIpc = {
  getToday: defineIpcCall<[DietWorkspaceInput], DietResult<DietToday>>('diet:get-today'),
  recommend: defineIpcCall<[DietRecommendInput], DietResult<DietToday>>('diet:recommend'),
} as const

export interface DietApiContract {
  getToday(input: DietWorkspaceInput): Promise<DietResult<DietToday>>
  recommend(input: DietRecommendInput): Promise<DietResult<DietToday>>
}
