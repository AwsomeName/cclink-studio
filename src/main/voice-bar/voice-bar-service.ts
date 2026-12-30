import { screen, type BrowserWindow, type Point, type WebContents } from 'electron'
import type {
  VoiceBarCommand,
  VoiceBarLayoutReport,
  VoiceBarSnapshot,
  VoiceBarPosition,
} from '../../shared/voice-bar'
import type { SettingsService } from '../settings/settings-service'
import type { VoiceBarStateStore } from './voice-bar-state-store'
import type { VoiceBarView } from './voice-bar-view'
import { voiceBarBounds } from './voice-bar-bounds'

interface Dependencies {
  win: BrowserWindow
  settings: Pick<SettingsService, 'getAll' | 'set' | 'onDidChange'>
  positions: Pick<VoiceBarStateStore, 'read' | 'save'>
  scope: () => string
  create: (crash: () => void, blur: () => void) => VoiceBarView
  notify: (bar?: WebContents) => void
}

export class VoiceBarService {
  private bar?: VoiceBarView
  private report: VoiceBarLayoutReport | null = null
  private drag?: { start: Point; origin: Point; point?: Point }
  private single?: NodeJS.Timeout
  private hint?: NodeJS.Timeout
  private error: VoiceBarSnapshot['error'] = null
  private failures = 0
  private revision = 0
  private suppressed = false
  private scope: string
  private off?: () => void
  private queue = Promise.resolve()
  constructor(private readonly deps: Dependencies) {
    this.scope = deps.scope()
  }
  start() {
    if (this.off) return
    this.off = this.deps.settings.onDidChange(this.refresh)
    const { win } = this.deps
    win.on('resize', this.refresh)
    win.on('blur', this.blur)
    win.once('closed', this.stop)
    win.webContents.on('did-navigate', this.withdraw)
  }
  stop = () => {
    this.off?.()
    this.off = undefined
    const { win } = this.deps
    win.off('resize', this.refresh)
    win.off('blur', this.blur)
    win.off('closed', this.stop)
    if (!win.isDestroyed()) win.webContents.off('did-navigate', this.withdraw)
    this.withdraw()
  }
  private withdraw = () => this.layout(null)
  owns(sender: WebContents) {
    return this.bar?.view.webContents === sender && !sender.isDestroyed()
  }
  snapshot(): VoiceBarSnapshot {
    const { voiceBarMode: mode, voiceBarSize: size } = this.deps.settings.getAll()
    return {
      revision: this.revision,
      mode,
      size,
      suppressed: this.suppressed,
      theme: this.report?.theme ?? 'dark',
      line: this.hint ? '语音识别尚未开放' : null,
      error: this.error,
    }
  }
  private publish() {
    this.revision++
    this.deps.notify(this.bar?.view.webContents)
  }
  layout(report: VoiceBarLayoutReport | null) {
    this.report = report
    this.refresh()
  }
  private blur = () => {
    if (!this.drag) return
    this.cancel()
    this.refresh()
  }
  private cancel = () => {
    this.drag = undefined
    clearTimeout(this.single)
    this.single = undefined
  }
  private clearTransient() {
    this.cancel()
    clearTimeout(this.hint)
    this.hint = undefined
  }
  private close() {
    this.clearTransient()
    const bar = this.bar
    this.bar = undefined
    bar?.close()
    this.suppressed = false
  }
  private crash = () => {
    this.close()
    if (++this.failures === 1) this.refresh()
    else {
      this.error = 'view'
      this.publish()
    }
  }
  private refresh = () => {
    const { win, scope, settings, positions, create } = this.deps
    const next = scope()
    if (this.scope !== next) {
      this.clearTransient()
      this.scope = next
    }
    const { voiceBarMode, voiceBarSize } = settings.getAll()
    if (!this.off || win.isDestroyed() || !this.report || voiceBarMode === 'off') {
      this.close()
      if (voiceBarMode === 'off') {
        this.failures = 0
        this.error = null
      }
      return
    }
    if (this.failures > 1) return
    try {
      const zoom = win.webContents.getZoomFactor()
      const { bounds, suppressed } = voiceBarBounds(
        this.report,
        win.getContentBounds(),
        zoom,
        voiceBarSize,
        positions.read(this.scope),
        this.drag?.point,
      )
      this.bar ??= create(this.crash, this.blur)
      const visibilityChanged = this.suppressed !== suppressed
      this.suppressed = suppressed
      this.bar.apply(bounds, zoom, voiceBarSize, !suppressed)
      if (!this.drag || visibilityChanged) this.publish()
    } catch (error) {
      console.warn('[VoiceBar] 控制栏视图不可用', error)
      this.crash()
    }
  }
  private showHint() {
    clearTimeout(this.hint)
    this.hint = setTimeout(() => {
      this.hint = undefined
      this.publish()
    }, 2600)
    this.publish()
  }
  private save(position: VoiceBarPosition) {
    try {
      this.deps.positions.save(this.scope, position)
      this.error = null
    } catch {
      this.error = 'save'
    } finally {
      this.refresh()
    }
  }
  private pointer(stage: 'start' | 'move' | 'end' | 'cancel') {
    const { win } = this.deps
    if (stage === 'cancel' || !this.bar || !win.isFocused()) {
      this.cancel()
      this.refresh()
      return
    }
    const cursor = screen.getCursorScreenPoint()
    if (stage === 'start') {
      this.drag = { start: cursor, origin: this.bar.view.getBounds() }
      return
    }
    const drag = this.drag
    if (!drag) return
    const dx = cursor.x - drag.start.x,
      dy = cursor.y - drag.start.y
    if (drag.point || Math.hypot(dx, dy) >= 10) {
      clearTimeout(this.single)
      this.single = undefined
      drag.point = { x: drag.origin.x + dx, y: drag.origin.y + dy }
      this.refresh()
    }
    if (stage !== 'end' || !this.drag) return
    this.drag = undefined
    this.bar?.returnFocus()
    if (!this.bar) return
    if (drag.point) {
      const { width, height } = win.getContentBounds()
      const { x, y } = this.bar.view.getBounds()
      this.save({ mode: 'free', xRatio: x / width, yRatio: y / height })
    } else if (this.single) {
      this.cancel()
      this.save({ mode: 'anchored' })
    } else {
      this.single = setTimeout(() => {
        this.single = undefined
        this.showHint()
      }, 250)
    }
  }
  command(cmd: VoiceBarCommand, fromBar: boolean): Promise<void> {
    if (this.scope !== this.deps.scope()) {
      this.refresh()
      if (fromBar) return Promise.resolve()
    }
    if (cmd.type === 'drag' || cmd.type === 'return-focus') {
      if (!fromBar) throw Error('仅控制栏允许操作握把与焦点')
      if (cmd.type === 'drag') this.pointer(cmd.stage)
      else {
        this.cancel()
        this.bar?.returnFocus()
        this.refresh()
      }
      return Promise.resolve()
    }
    if (fromBar) this.bar?.returnFocus()
    if (cmd.type === 'reset-position') {
      this.cancel()
      this.save({ mode: 'anchored' })
      return Promise.resolve()
    }
    const run = async () => {
      if (!this.off) return
      const { settings } = this.deps
      const { voiceBarMode: mode, voiceBarLastOnMode: last } = settings.getAll()
      const next =
        cmd.type === 'set-mode'
          ? cmd.mode
          : mode === 'off'
            ? last
            : cmd.type === 'toggle'
              ? 'off'
              : mode
      this.error = null
      if (next !== mode) await settings.set({ voiceBarMode: next })
      if (this.deps.win.isDestroyed()) return
      if (cmd.type === 'talk' && settings.getAll().voiceBarMode !== 'off') this.showHint()
    }
    this.queue = this.queue.then(run).catch(() => {
      this.error = 'save'
      this.publish()
    })
    return this.queue
  }
}
