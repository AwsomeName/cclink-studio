import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
export function createLocalBackendsRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  return {
    name: 'local-backends',
    start() {
      try {
        runtime.localBackends?.start(runtime.mainWindow)
      } catch {
        console.warn('[LocalBackends] 托管初始化失败')
      }
    },
    stop: () => runtime.localBackends?.stop(),
  }
}
