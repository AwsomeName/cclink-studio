import type { DietResult } from '../../shared/diet/diet-types'
import { dietIpcContracts } from '../../shared/ipc/diet-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { DietService } from './diet-service'
import type { DiaryDietExtractor } from './diary-diet-extractor'
import type { FoodPurchaseService } from './food-purchase-service'

async function run<T>(operation: () => T | Promise<T>): Promise<DietResult<T>> {
  try {
    return { success: true, data: await operation() }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '饮食推荐操作失败' }
  }
}

export function registerDietIpc(
  getService: () => DietService | null,
  getExtractor: () => DiaryDietExtractor | null,
  getPurchases: () => FoodPurchaseService | null,
  guard: TrustedRendererGuard,
): void {
  const service = (): DietService => {
    const current = getService()
    if (!current) throw new Error('饮食推荐当前不可用，饮食记录和统计仍可正常使用')
    return current
  }
  registerTrustedIpcContract(dietIpcContracts.getToday, guard, (_e, input) =>
    run(() => service().getToday(input)),
  )
  registerTrustedIpcContract(dietIpcContracts.recommend, guard, (_e, input) =>
    run(() => service().recommend(input)),
  )
  registerTrustedIpcContract(dietIpcContracts.extractDiaries, guard, (_e, input) =>
    run(() => {
      const current = getExtractor()
      if (!current) throw new Error('日记饮食提取当前不可用')
      return current.extract(input)
    }),
  )
  const purchases = (): FoodPurchaseService => {
    const current = getPurchases()
    if (!current) throw new Error('食物采购记录当前不可用')
    return current
  }
  registerTrustedIpcContract(dietIpcContracts.listPurchases, guard, (_e, input) =>
    run(() => purchases().list(input.workspacePath)),
  )
  registerTrustedIpcContract(dietIpcContracts.addPurchase, guard, (_e, input) =>
    run(() => purchases().add(input.workspacePath, input.values)),
  )
  registerTrustedIpcContract(dietIpcContracts.updatePurchase, guard, (_e, input) =>
    run(() => purchases().update(input.workspacePath, input.id, input.patch)),
  )
  registerTrustedIpcContract(dietIpcContracts.deletePurchase, guard, (_e, input) =>
    run(async () => {
      await purchases().remove(input.workspacePath, input.id)
      return null
    }),
  )
  registerTrustedIpcContract(dietIpcContracts.ensurePurchaseFile, guard, (_e, input) =>
    run(() => purchases().ensureFile(input.workspacePath)),
  )
}
