import { Notification, shell, type BrowserWindow } from 'electron'
import type { AppSettings } from '../../shared/settings-constants'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { ReminderEvent } from '../../shared/scheduled-task/reminder'

type Category =
  | 'notifyApproval'
  | 'notifySchedule'
  | 'notifyCondition'
  | 'notifySuccess'
  | 'notifyFailure'
  | 'notifyMessage'
  | 'test'

export class StudioNotifications {
  private window?: BrowserWindow
  private live = new Set<Notification>()
  private settled = new Set<string>()
  private notified = new Set<string>()
  viewing: string[] = []
  private deliver?: (event: ReminderEvent) => void
  constructor(private settings: () => AppSettings) {}
  bind(win: BrowserWindow, deliver: (event: ReminderEvent) => void) {
    this.window = win
    this.deliver = deliver
  }
  emit(event: ReminderEvent) {
    if (this.window && !this.window.isDestroyed()) this.deliver?.(event)
  }
  dispose() {
    this.deliver = undefined
    this.window = undefined
    this.viewing = []
    for (const n of this.live) {
      n.removeAllListeners()
      n.close()
    }
    this.live.clear()
  }
  private remember(ids: Set<string>, key: string) {
    if (ids.has(key)) return false
    ids.add(key)
    if (ids.size > 512) ids.delete(ids.values().next().value!)
    return true
  }
  run({ conversationId: id, runId, status }: AgentRuntimeRunRecord) {
    if (status !== 'failed' && status !== 'succeeded') return
    if (
      /^(?:owner-|scheduled-task:|work-task:|web-affair:|article-publishing:|internal[:-])/.test(
        id,
      ) ||
      !this.remember(this.settled, id + '/' + runId)
    )
      return
    const success = status === 'succeeded'
    this.send(
      success ? 'notifySuccess' : 'notifyFailure',
      success ? 'Agent 已回复' : '本轮运行失败',
      success ? '点击查看本轮结果' : '点击查看失败原因',
      { kind: 'conversation', id },
    )
  }
  approval(id?: string) {
    this.send(
      'notifyApproval',
      'CCLink Studio 工具审批',
      '等待确认，60 秒无回应将自动拒绝',
      id ? { kind: 'conversation', id } : { kind: 'settings' },
    )
  }
  message(id: string, runId: string, body: string, bot?: string) {
    if (!this.remember(this.notified, id + '/' + runId)) throw Error('本轮已请求过通知')
    return this.send('notifyMessage', bot ? 'Bot · ' + bot : 'Agent · 进展消息', body, {
      kind: 'conversation',
      id,
    })
  }
  send(category: Category, title: string, body: string, target: ReminderEvent): string {
    try {
      const win = this.window
      if (!win || win.isDestroyed()) return '工作台窗口不可用'
      const settings = this.settings()
      if (category !== 'test' && settings[category] === false) return '已关闭此类通知'
      if (
        target.kind === 'conversation' &&
        category !== 'notifyMessage' &&
        win.isFocused() &&
        this.viewing.includes(target.id)
      )
        return '正在查看此会话'
      if (!Notification.isSupported()) {
        if (category === 'notifyApproval') shell.beep()
        return '系统通知不可用'
      }
      const show = settings.notifyPreview !== false
      const n = new Notification({
        title: show ? title.slice(0, 120) : 'CCLink Studio',
        body: show ? body.slice(0, 240) : '你有一条新通知，点击查看。',
      })
      this.live.add(n)
      const release = () => this.live.delete(n)
      n.once('close', release)
      n.once('failed', () => {
        release()
        console.warn('[Reminders] 系统发送失败', category)
      })
      n.once('click', () => {
        release()
        if (this.window !== win || win.isDestroyed()) return
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
        this.emit(target)
      })
      n.show()
      if (this.live.size > 64) {
        const first = this.live.values().next().value!
        first.close()
        this.live.delete(first)
      }
      return '已向系统请求通知'
    } catch {
      return '系统通知请求失败'
    }
  }
}
