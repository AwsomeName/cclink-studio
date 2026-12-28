import { createContext, useLayoutEffect, useState } from 'react'
import { createStore } from 'zustand/vanilla'
import type { InboxComponent, InboxRequest, InboxResult } from '@shared/wechat-inbox'

export type WechatStatus = '未连接' | '读取中' | '已连接' | '读取异常' | '数据不全'

// 下载前必须向用户明示的风险。rich 弹窗（个人微信设置）和组件管理表的 confirm 共用同一份文字。
export const WECHAT_RISK_POINTS = [
  '这是第三方开源工具（wx-cli-again），不是微信官方、也不是 Studio 自带；adhoc 签名，Studio 只校验哈希、不为其安全性背书。',
  '微信官方对第三方自动化持封号风险立场。只读场景风险较低但非零、未被证实无风险，建议先用非主力账号或在可承受风险的前提下使用。',
  '启用时你需要在终端里输一次电脑管理员密码运行一次初始化（不需要关 SIP，也不改动微信）。',
  '仅支持微信 4.x，微信升级后可能失效。',
] as const

export const WECHAT_RISK_CONFIRM =
  '下载「个人微信只读」工具？\n\n' +
  WECHAT_RISK_POINTS.map((p, i) => `${i + 1}. ${p}`).join('\n\n') +
  '\n\n只在你信任该工具、且用于读取自己的数据时继续。'
export async function invoke(request: InboxRequest): Promise<InboxResult> {
  try {
    return await window.cclinkStudio.wechat.inbox(request)
  } catch {
    // Only the reader can report an expired handle. A failed call can be retried.
    return { kind: 'error', message: '工作台请求失败，请重试。' }
  }
}

type Connection = {
  handle: string
  status: WechatStatus
  message: string
  revision: number
  busy: 'idle' | 'preparing' | 'confirming'
  connect: (component: InboxComponent) => Promise<void>
  end: (message?: string) => void
  refresh: () => void
  report: (status: WechatStatus, message: string) => void
}

const release = (handle: string) => void invoke({ action: 'disconnect', handle })

// One ephemeral connection per workbench window. No message content enters the store.
export function useWechatConnection() {
  const [connection] = useState(createWechatConnection)
  useLayoutEffect(() => () => connection.getState().end(), [connection])
  return connection
}

export function createWechatConnection() {
  let generation = 0
  return createStore<Connection>((set, get) => ({
    handle: '',
    status: '未连接',
    message: '',
    revision: 0,
    busy: 'idle',
    async connect(component) {
      if (get().handle || get().busy !== 'idle' || component === 'unavailable') return
      const current = ++generation
      if (component === 'install' || component === 'repair') {
        set({ busy: 'preparing', message: '' })
        try {
          const api = window.cclinkStudio.runtimeComponents
          const result =
            component === 'install'
              ? await api.installRuntimeResource('wechat-readonly')
              : await api.repairRuntimeResource('wechat-readonly')
          if (generation !== current) return
          if (!result.success || result.status.health !== 'healthy') {
            set({
              busy: 'idle',
              message:
                result.status.failure?.code === 'DOWNLOAD_FAILED'
                  ? '组件下载失败，请检查网络后重试。'
                  : '组件安装或校验失败，请重新检查。',
            })
            return
          }
          // Installation does not establish consent. Settings re-inspects the component.
          set({ busy: 'idle' })
          return
        } catch {
          if (generation === current)
            set({ busy: 'idle', message: '组件管理暂不可用，请稍后重试。' })
          return
        }
      }
      set({ busy: 'confirming', message: '' })
      const result = await invoke({ action: 'connect' })
      if (generation !== current) {
        if (result.kind === 'connected') release(result.handle)
        return
      }
      if (result.kind === 'connected') {
        set({ busy: 'idle', handle: result.handle, status: '读取中' })
      } else {
        set({ busy: 'idle', message: result.kind === 'error' ? result.message : '' })
      }
    },
    end(message = '') {
      generation++
      const handle = get().handle
      set({ handle: '', busy: 'idle', status: '未连接', message })
      if (handle) release(handle)
    },
    refresh: () => set((s) => ({ revision: s.revision + 1 })),
    report(status, message) {
      if (get().handle) set({ status, message })
    },
  }))
}

export const WechatConnectionContext = createContext<ReturnType<
  typeof createWechatConnection
> | null>(null)
