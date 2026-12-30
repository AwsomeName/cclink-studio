import { useEffect, useState } from 'react'
import { isOpenCode, type AgentRuntimeBinding } from '@shared/agent-runtime'
import { isWindowsPlatform } from '@shared/windows-platform'
import { useAppPageStore } from '../../stores/app-page-store'

/** Windows 默认使用 OpenCode。没有模型密钥时，在输入框上方直接给出唯一要做的一步。 */
export function useWindowsSetupNotice(id: string, binding?: AgentRuntimeBinding) {
  const needed = isWindowsPlatform() && isOpenCode(binding)
  const page = useAppPageStore((state) => state.page)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (!needed) return
    let live = true
    window.cclinkStudio.runtimeComponents.openCode({ action: 'status' }).then(
      (status) => live && setMissing(!status.configured || !status.model),
      () => live && setMissing(false),
    )
    return () => {
      live = false
    }
  }, [needed, page, id])
  if (!needed || !missing) return []
  return [
    {
      id: 'windows-model-key',
      tone: 'info' as const,
      title: '填入 DeepSeek 密钥就能开始对话',
      detail: '国内网络可直接使用，费用由 DeepSeek 按量收取。密钥只保存在本机。',
      actions: [
        {
          id: 'open-provider-keys',
          label: '去填写',
          onInvoke: () => useAppPageStore.getState().openSettings('provider-keys'),
        },
      ],
    },
  ]
}
