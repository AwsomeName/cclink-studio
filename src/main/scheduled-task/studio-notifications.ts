import { Notification, screen, shell, type BrowserWindow } from 'electron'
import type { AppSettings } from '../../shared/settings-constants'
import type { AgentRuntimeRunRecord } from '../../shared/agent-protocol'
import type { ReminderEvent } from '../../shared/scheduled-task/reminder'

import { remoteHostKeyFromWorkspaceKey } from '../../shared/workspace-ref'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
const requested = '已向系统请求通知'

// macOS can focus a window on a different monitor while the user is looking
// at Notification Center. Only move a plan window on an explicit click.
function showOnClickDisplay(win: BrowserWindow) {
  try {
    if (win.isFullScreen()) return
    const bounds = win.getBounds()
    const target = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    if (screen.getDisplayMatching(bounds).id === target.id) return
    const area = target.workArea
    const width = Math.min(bounds.width, area.width)
    const height = Math.min(bounds.height, area.height)
    win.setBounds({
      x: area.x + Math.floor((area.width - width) / 2),
      y: area.y + Math.floor((area.height - height) / 2),
      width,
      height,
    })
  } catch {
    // Display changes should never swallow the actual navigation event.
    console.warn('[Reminders] 无法切换显示器，保留原窗口位置')
  }
}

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
  viewingWorkspace?: string | null
  private deliver?: (event: ReminderEvent) => void
  constructor(
    private settings: () => AppSettings,
    private lookupRun?: (id: string, runId: string) => AgentRuntimeRunRecord | null | undefined,
  ) {}
  private conversation(id: string, runId?: string, run?: AgentRuntimeRunRecord) {
    // Notification lookup is optional while the runtime is starting or shutting down.
    // It must not break an approval or turn a missing source into the global workspace.
    let record = run
    if (!record && runId && this.lookupRun) {
      try {
        record = this.lookupRun(id, runId) ?? undefined
      } catch {
        return { kind: 'unavailable' as const }
      }
    }
    return {
      kind: 'conversation' as const,
      id,
      ...(runId && { runId }),
      ...(record && { workspaceKey: record.workspaceKey }),
    }
  }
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
    this.viewingWorkspace = undefined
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
  run(run: AgentRuntimeRunRecord, delegated = false) {
    const { conversationId: id, runId, status } = run
    if (status !== 'failed' && status !== 'succeeded') return
    if (
      /^(?:owner-|scheduled-task:|history:|web-affair:|article-publishing:|internal[:-])/.test(
        id,
      ) ||
      !this.remember(this.settled, JSON.stringify([run.workspaceKey, id, runId]))
    )
      return
    const success = status === 'succeeded'
    if (success && delegated) return
    this.send(
      success ? 'notifySuccess' : 'notifyFailure',
      success ? 'Agent 已回复' : '本轮运行失败',
      success ? '点击查看本轮结果' : '点击查看失败原因',
      this.conversation(id, runId, run),
    )
  }
  approval(id?: string, command = false, runId?: string) {
    this.send(
      'notifyApproval',
      'CCLink Studio 工具审批',
      command ? '有一项操作等待你放行或拒绝' : '等待确认，60 秒无回应将自动拒绝',
      id ? this.conversation(id, runId) : { kind: 'settings' },
    )
  }
  message(id: string, runId: string, body: string, bot?: string) {
    const target = this.conversation(id, runId)
    if (target.kind === 'unavailable') return '运行状态不可用，未发送通知'
    if (!this.remember(this.notified, JSON.stringify([target.workspaceKey, id, runId])))
      throw Error('本轮已请求过通知')
    return this.send('notifyMessage', bot ? 'Bot · ' + bot : 'Agent · 进展消息', body, target)
  }
  test(): Promise<string> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve('已请求通知，系统未确认显示'), 3000)
      const finish = (status: string) => {
        clearTimeout(timer)
        resolve(status)
      }
      const result = this.send(
        'test',
        '测试通知',
        '点击返回通知与提醒',
        { kind: 'settings' },
        finish,
      )
      if (result !== requested) finish(result)
    })
  }
  send(
    category: Category,
    title: string,
    body: string,
    target: ReminderEvent,
    report?: (status: string) => void,
  ): string {
    try {
      const win = this.window
      if (!win || win.isDestroyed()) return '工作台窗口不可用'
      const settings = this.settings()
      if (category !== 'test' && settings[category] === false) return '已关闭此类通知'
      if (
        (target.kind === 'conversation' || target.kind === 'codexhost') &&
        category !== 'notifyMessage' &&
        win.isFocused() &&
        (this.viewingWorkspace === target.workspaceKey ||
          (target.kind === 'codexhost' && !target.workspaceKey)) &&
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
      const scope =
        target.kind === 'conversation'
          ? target.workspaceKey
          : target.kind === 'plan'
            ? target.scope
            : null
      const root = scope && !remoteHostKeyFromWorkspaceKey(scope) ? scope : null
      const origin = root ? workspaceDirectoryIdentity(root) : undefined
      this.live.add(n)
      const release = () => this.live.delete(n)
      n.once('close', release)
      n.once('show', () => report?.('系统已接收通知'))
      n.once('failed', (_event, error) => {
        release()
        const denied = /UNErrorDomain error 1\b/.test(error ?? '')
        report?.(
          denied
            ? '系统拒绝通知，请检查 Mac 通知权限和应用签名'
            : '系统通知发送失败，请检查通知设置',
        )
        console.warn('[Reminders] 系统发送失败', category, denied ? 'not-allowed' : 'failed')
      })
      n.once('click', () => {
        release()
        if (this.window !== win || win.isDestroyed()) return
        if (win.isMinimized()) win.restore()
        if (target.kind === 'plan') showOnClickDisplay(win)
        win.show()
        win.focus()
        if (root && (!origin || workspaceDirectoryIdentity(root) !== origin)) {
          this.emit({ kind: 'unavailable' })
          return
        }
        this.emit(target)
      })
      n.show()
      if (this.live.size > 64) {
        const first = this.live.values().next().value!
        first.close()
        this.live.delete(first)
      }
      return requested
    } catch {
      return '系统通知请求失败'
    }
  }
}
