import { useCallback, useEffect, useState } from 'react'
import type { RuntimeResourceStatus } from '@shared/ipc/runtime-components'

export const CCLINK_TIM_COMPONENT_ID = 'cclink-tim-sdk' as const

export const CCLINK_TIM_INSTALL_CONFIRM =
  '将从 npm 官方源（超时自动切 npmmirror 镜像）下载第三方实时通信组件 @tencentcloud/chat@3.6.6（非 GPL-3.0 开源组件，约 1 MB），校验 SHA-256 完整性后在独立子进程中隔离运行。你可以随时在「组件管理」卸载。是否继续？'

export const CCLINK_TIM_UNINSTALL_CONFIRM =
  '卸载将先断开当前 CCLink 远程连接并结束隔离子进程，然后删除本地缓存的腾讯 IM SDK v3.6.6。已配对主机记录保留在云端，本地工作台功能不受影响。确认卸载？'

export function isRuntimeDownloadCancelled(result: {
  status?: RuntimeResourceStatus | null
  error?: string
}): boolean {
  return (
    result.status?.failure?.code === 'DOWNLOAD_CANCELLED' ||
    Boolean(result.error?.startsWith('DOWNLOAD_CANCELLED:'))
  )
}

export interface UseCclinkTimComponentResult {
  status: RuntimeResourceStatus | null
  needsInstall: boolean
  busy: boolean
  downloading: boolean
  error: string | null
  refresh(): Promise<RuntimeResourceStatus | null>
  install(repair?: boolean): Promise<boolean>
  cancel(): Promise<void>
  uninstall(): Promise<boolean>
}

function isBusyPhase(phase: RuntimeResourceStatus['phase'] | undefined): boolean {
  return (
    phase === 'checking' ||
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'installing' ||
    phase === 'uninstalling'
  )
}

export function useCclinkTimComponent(): UseCclinkTimComponentResult {
  const [status, setStatus] = useState<RuntimeResourceStatus | null>(null)
  const [localBusy, setLocalBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<RuntimeResourceStatus | null> => {
    const api = window.cclinkStudio?.runtimeComponents
    if (!api?.listRuntimeResources) return null
    try {
      const resources = await api.listRuntimeResources()
      const found = resources.find((item) => item.componentId === CCLINK_TIM_COMPONENT_ID) ?? null
      setStatus(found)
      return found
    } catch {
      return null
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const downloading =
    status?.phase === 'downloading' ||
    status?.phase === 'verifying' ||
    status?.phase === 'installing'
  const busy = localBusy || isBusyPhase(status?.phase)

  useEffect(() => {
    if (!busy) return
    const timer = window.setInterval(() => void refresh(), 350)
    return () => window.clearInterval(timer)
  }, [busy, refresh])

  const install = useCallback(
    async (repair = false): Promise<boolean> => {
      const api = window.cclinkStudio?.runtimeComponents
      if (!api?.installRuntimeResource) return true
      setLocalBusy(true)
      setError(null)
      try {
        const result = repair
          ? await api.repairRuntimeResource(CCLINK_TIM_COMPONENT_ID)
          : await api.installRuntimeResource(CCLINK_TIM_COMPONENT_ID)
        setStatus(result.status)
        if (!result.success) {
          if (!isRuntimeDownloadCancelled(result)) {
            setError(result.error || '实时通信组件下载失败，请检查网络或代理后重试')
          }
          return false
        }
        return true
      } catch (err) {
        setError(err instanceof Error ? err.message : '实时通信组件下载失败')
        return false
      } finally {
        setLocalBusy(false)
        await refresh()
      }
    },
    [refresh],
  )

  const cancel = useCallback(async (): Promise<void> => {
    const api = window.cclinkStudio?.runtimeComponents
    if (!api?.cancelRuntimeResourceInstall) return
    try {
      const result = await api.cancelRuntimeResourceInstall(CCLINK_TIM_COMPONENT_ID)
      setStatus(result.status)
      setError(null)
    } catch {
      // Ignore cancel errors if installation already settled.
    }
  }, [])

  const uninstall = useCallback(async (): Promise<boolean> => {
    const api = window.cclinkStudio?.runtimeComponents
    if (!api?.uninstallRuntimeResource) return false
    setLocalBusy(true)
    setError(null)
    try {
      const result = await api.uninstallRuntimeResource(CCLINK_TIM_COMPONENT_ID)
      setStatus(result.status)
      if (!result.success) {
        setError(result.error || '卸载实时通信组件失败')
        return false
      }
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : '卸载实时通信组件失败')
      return false
    } finally {
      setLocalBusy(false)
      await refresh()
    }
  }, [refresh])

  return {
    status,
    needsInstall: status !== null && status.health !== 'healthy',
    busy,
    downloading,
    error,
    refresh,
    install,
    cancel,
    uninstall,
  }
}
