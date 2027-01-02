import { diagnosticsIpc } from '../../shared/ipc/diagnostics'
import { getMainDiagnosticLogSnapshot } from '../diagnostics/main-diagnostic-log'
import { registerTrustedIpcContract, type TrustedRendererGuard } from './trusted-renderer-guard'
import { probeCodexRuntime } from '../agent/codex-runtime-diagnostics'
import { getWorkspaceSwitchTrace } from '../diagnostics/workspace-switch-trace-store'
import { getRendererErrorStore } from '../diagnostics/renderer-error-store'
import { getRuntimeLagSampler } from '../diagnostics/runtime-lag-sampler'

export function registerDiagnosticsIpc(
  trustedRendererGuard: TrustedRendererGuard,
  codexHostLines: () => string[] = () => [],
  browserLoginTrace: () => Promise<string[]> = async () => ['- 浏览器未启动'],
): () => Promise<void> {
  const lifetime = new AbortController()
  let pendingProbe: ReturnType<typeof probeCodexRuntime> | null = null
  registerTrustedIpcContract(diagnosticsIpc.probeCodex, trustedRendererGuard, () => {
    lifetime.signal.throwIfAborted()
    pendingProbe ??= probeCodexRuntime(lifetime.signal).finally(() => {
      pendingProbe = null
    })
    return pendingProbe
  })
  registerTrustedIpcContract(
    diagnosticsIpc.getBrowserLoginTrace,
    trustedRendererGuard,
    async () => {
      try {
        return await browserLoginTrace()
      } catch {
        return ['- 登录环境采集失败']
      }
    },
  )
  registerTrustedIpcContract(diagnosticsIpc.getMainLogSnapshot, trustedRendererGuard, () => {
    const snapshot = getMainDiagnosticLogSnapshot()
    try {
      return { ...snapshot, codexHost: codexHostLines() }
    } catch {
      return { ...snapshot, codexHost: ['CodexHost 状态暂不可用'] }
    }
  })
  registerTrustedIpcContract(
    diagnosticsIpc.recordSwitchTrace,
    trustedRendererGuard,
    (_e, input) => {
      getWorkspaceSwitchTrace()?.record('renderer', input)
    },
  )
  registerTrustedIpcContract(diagnosticsIpc.getSwitchTrace, trustedRendererGuard, () => {
    return getWorkspaceSwitchTrace()?.report() ?? null
  })
  registerTrustedIpcContract(
    diagnosticsIpc.reportRendererLag,
    trustedRendererGuard,
    (_e, input) => {
      getRuntimeLagSampler()?.recordRendererWindow(input)
    },
  )
  registerTrustedIpcContract(diagnosticsIpc.getRuntimeLag, trustedRendererGuard, () => {
    return getRuntimeLagSampler()?.report() ?? null
  })
  registerTrustedIpcContract(
    diagnosticsIpc.recordRendererError,
    trustedRendererGuard,
    (_e, input) => {
      getRendererErrorStore()?.record(input)
    },
  )
  registerTrustedIpcContract(diagnosticsIpc.getRendererErrors, trustedRendererGuard, () => {
    return getRendererErrorStore()?.list() ?? []
  })
  return async () => {
    lifetime.abort()
    await pendingProbe
  }
}
