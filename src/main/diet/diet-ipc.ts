import type { DietResult } from '../../shared/diet/diet-types'
import { dietIpcContracts } from '../../shared/ipc/diet-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { DietService } from './diet-service'

async function run<T>(operation: () => T | Promise<T>): Promise<DietResult<T>> {
  try {
    return { success: true, data: await operation() }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '饮食推荐操作失败' }
  }
}

export function registerDietIpc(
  getService: () => DietService | null,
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
}
