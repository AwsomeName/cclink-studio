import { createContext } from 'react'
import { createStore } from 'zustand/vanilla'
import type { InboxComponent, InboxRequest, InboxResult } from '@shared/wechat-inbox'

export type WechatStatus = '未连接' | '读取中' | '已连接' | '读取异常' | '数据不全'
export async function invoke(request: InboxRequest): Promise<InboxResult> {
  try {
    return await window.cclinkStudio.wechat.inbox(request)
  } catch {
    return { kind: 'error', message: '工作台连接中断，请重新检查。', disconnected: true }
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

// One ephemeral connection per local workspace. No message content enters the store.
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
