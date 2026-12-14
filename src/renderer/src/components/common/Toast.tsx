/**
 * 轻量 Toast 提示组件
 *
 * 全局单例，通过 useToastStore.show(message, type, options) 调用。
 * 普通提示 3 秒后自动消失；错误提示保留 8 秒，确保状态栏中的完整原因可被读到。
 * 最多可带两个操作按钮（例如“撤销”），并可指定显示时长。
 */

import { create } from 'zustand'

// ─── Toast Store ──────────────────────────────────────

export interface ToastAction {
  label: string
  run: () => void
  /** 状态栏空间有限时的完整说明，悬停可见。 */
  detail?: string
}

export interface ToastOptions {
  actions?: ToastAction[]
  action?: ToastAction
  durationMs?: number
}

type ToastType = 'success' | 'error' | 'info' | 'warning'

interface ToastState {
  message: string
  type: ToastType
  visible: boolean
  actions: ToastAction[]
  action: ToastAction | null
  show: (message: string, type?: ToastType, options?: ToastOptions) => void
  dismiss: () => void
}

let toastTimer: ReturnType<typeof setTimeout> | null = null

export const useToastStore = create<ToastState>((set) => ({
  message: '',
  type: 'info',
  visible: false,
  action: null,
  actions: [],

  show: (message, type = 'info', options) => {
    if (toastTimer) clearTimeout(toastTimer)
    const actions = options?.actions?.slice(0, 2) ?? (options?.action ? [options.action] : [])
    set({ message, type, visible: true, actions, action: actions[0] ?? null })
    toastTimer = setTimeout(
      () => {
        set({ visible: false, action: null, actions: [] })
        toastTimer = null
      },
      options?.durationMs ?? (type === 'error' ? 8000 : 3000),
    )
  },

  dismiss: () => {
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = null
    set({ visible: false, action: null, actions: [] })
  },
}))

// ─── Toast 组件 ───────────────────────────────────────

export function Toast(): React.ReactElement | null {
  const visible = useToastStore((s) => s.visible)
  const message = useToastStore((s) => s.message)
  const type = useToastStore((s) => s.type)
  const actions = useToastStore((s) => s.actions)
  const dismiss = useToastStore((s) => s.dismiss)

  if (!visible) return null

  return (
    <div
      className={`toast toast-${type}${actions.length ? ' toast-with-action' : ''}`}
      role={type === 'error' ? 'alert' : 'status'}
      title={actions[0]?.detail ?? message}
    >
      <span className="toast-icon">
        {type === 'success' && '✅'}
        {type === 'error' && '❌'}
        {type === 'info' && 'ℹ️'}
        {type === 'warning' && '⚠️'}
      </span>
      <span className="toast-message" title={message}>
        {message}
      </span>
      {actions.length > 0 && (
        <>
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              className="toast-action"
              onClick={() => {
                dismiss()
                action.run()
              }}
            >
              {action.label}
            </button>
          ))}
          <button type="button" className="toast-dismiss" aria-label="关闭提示" onClick={dismiss}>
            ✕
          </button>
        </>
      )}
    </div>
  )
}
