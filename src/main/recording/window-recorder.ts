import { app, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { recordingFps, type RecordingCommand, type RecordingSnapshot } from '../../shared/recording'
import { captureWindow, frameSize } from './window-frame'
import { openRecordingFile } from './recording-file'
import { createEncoder, findEncoder } from './mp4-encoder'

type Session = Extract<RecordingSnapshot, { id: string }>

export class WindowRecorder {
  private state: RecordingSnapshot = { phase: 'idle' }
  private task: Promise<void> | null = null
  private controller?: AbortController
  private revealPath?: () => Promise<string>
  private disposed = false
  private startedAt = 0
  private readonly contents

  constructor(
    private readonly win: BrowserWindow,
    private readonly activeRoot: () => string | null,
  ) {
    this.contents = win.webContents
    win.on('hide', this.stop)
    win.on('minimize', this.stop)
    win.on('closed', this.stop)
    this.contents.on('render-process-gone', this.stop)
    this.contents.on('did-start-navigation', this.navigation)
  }

  async command(input: RecordingCommand): Promise<RecordingSnapshot> {
    if (this.disposed) return { phase: 'failed', message: '录屏服务已关闭' }
    if (input.action === 'start' && !this.task) {
      const root = this.activeRoot()
      if (!root || root !== input.workspacePath || !this.win.isVisible() || !this.win.isFocused())
        return { phase: 'failed', message: '请在当前本地项目中开始录制' }
      const session: Session = {
        id: randomUUID(),
        phase: 'starting',
        workspacePath: root,
        speed: input.speed,
        elapsedMs: 0,
        frames: 0,
      }
      this.state = session
      this.revealPath = undefined
      this.controller = new AbortController()
      this.task = this.run(session, this.controller.signal).finally(() => {
        this.task = null
        this.controller = undefined
      })
    } else if (input.action === 'reveal') {
      // Only attest the saved file. Navigation belongs to the Studio file tree.
      const saved = this.state
      if (saved.phase !== 'saved' || saved.id !== input.id || !this.revealPath)
        return { phase: 'failed', message: '录屏结果已更新，请从录屏目录查看' }
      try {
        await this.revealPath()
      } catch {
        return { phase: 'failed', message: '录屏文件已移动、被替换或无法访问' }
      }
      if (this.state !== saved || this.disposed)
        return { phase: 'failed', message: '录屏结果已更新，请从录屏目录查看' }
    } else if (input.action === 'stop' && 'id' in this.state && this.state.id === input.id) {
      this.stop()
    }
    if (this.state.phase === 'recording')
      return { ...this.state, elapsedMs: performance.now() - this.startedAt }
    return { ...this.state }
  }

  private readonly navigation = (
    event: Electron.WebContentsDidStartNavigationEventParams,
  ): void => {
    if (event.isMainFrame && !event.isSameDocument) this.stop()
  }

  private readonly stop = (): void => {
    if (this.controller && !this.controller.signal.aborted) {
      if ('id' in this.state) this.state.phase = 'saving'
      this.controller.abort()
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.stop()
    this.win.off('hide', this.stop)
    this.win.off('minimize', this.stop)
    this.win.off('closed', this.stop)
    this.contents.off('render-process-gone', this.stop)
    this.contents.off('did-start-navigation', this.navigation)
    await this.task
  }

  private async run(s: Session, signal: AbortSignal): Promise<void> {
    const time = new Date()
    let file: Awaited<ReturnType<typeof openRecordingFile>> | undefined
    let encoder: ReturnType<typeof createEncoder> | undefined
    let message = '无法创建录屏文件，请检查启动项目的写权限、目录和磁盘空间'
    const markers: { at: number; kind: 'click' | 'confirm' | 'switch' | 'start' }[] = [
      { at: 0, kind: 'start' },
    ]
    const mark = (kind: 'click' | 'confirm' | 'switch') => {
      if (s.phase !== 'recording' || markers.length >= 5000) return
      const at = Math.round((s.frames * 1000) / recordingFps) / 1000
      if (markers.at(-1)?.at !== at) markers.push({ at, kind })
    }
    const click = (_: unknown, e: Electron.MouseInputEvent) => {
      if (e.type === 'mouseDown') mark('click')
    }
    const key = (_: unknown, e: Electron.Input) => {
      if (e.type !== 'keyDown' || e.isAutoRepeat) return
      if (e.key === 'Enter' && !e.shift) mark('confirm')
      if (e.key === 'Tab' && (e.control || e.meta)) mark('switch')
    }
    this.contents.on('before-mouse-event', click)
    this.contents.on('before-input-event', key)
    let samples = 0
    try {
      file = await openRecordingFile(s.workspacePath, s.id, time)
      message = '未找到支持 H.264 的 FFmpeg，请在设置的组件管理中安装 FFmpeg'
      const executable = await findEncoder(app.getPath('userData'), signal)
      if (signal.aborted) {
        this.state = { phase: 'idle' }
        return
      }
      if (!executable) throw new Error(message)
      const size = frameSize(this.win.getContentBounds())
      encoder = createEncoder(executable, size, file.handle.fd, s.speed)
      const interval = (1000 * s.speed) / recordingFps
      const start = performance.now()
      this.startedAt = start
      let stoppedAt = 0
      signal.addEventListener(
        'abort',
        () => {
          stoppedAt = performance.now()
        },
        { once: true },
      )
      let previous: Buffer | undefined
      // One capture and one pipe write in flight. Account for missed sample slots without
      // buffering an unbounded frame queue or changing the time-lapse ratio.
      while (!signal.aborted) {
        const delay = start + s.frames * interval - performance.now()
        if (delay > 0) await wait(delay, undefined, { signal }).catch(() => undefined)
        if (signal.aborted) break
        message = '无法采集 Studio 窗口画面'
        let pixels: Buffer
        let timeout: NodeJS.Timeout | undefined
        try {
          pixels = await Promise.race([
            captureWindow(this.win, size),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new Error(message)), 4000)
            }),
          ])
        } catch {
          if (signal.aborted && previous) break
          if (!previous) throw new Error(message)
          s.message = '画面采集中断，已保留此前内容'
          break
        } finally {
          clearTimeout(timeout)
        }
        samples++
        const now = stoppedAt || performance.now()
        s.elapsedMs = now - start
        message = '录屏编码中断，请检查磁盘空间和 FFmpeg'
        if (s.elapsedMs - s.frames * interval > 5000) {
          s.message = '采集速度过慢或电脑进入睡眠，已提前结束录制'
          break
        }
        const target = Math.max(s.frames + 1, Math.round(s.elapsedMs / interval))
        while (previous && s.frames + 1 < target) {
          await encoder.write(previous)
          s.frames++
        }
        await encoder.write(pixels)
        previous = pixels
        s.frames++
        if (!signal.aborted) s.phase = 'recording'
      }
      s.phase = 'saving'
      if (!previous) {
        await encoder.abort()
        this.state = s.message ? { phase: 'failed', message: s.message } : { phase: 'idle' }
        return
      }
      if (stoppedAt) {
        s.elapsedMs = stoppedAt - start
        const due = Math.round(s.elapsedMs / interval)
        if (due - s.frames <= recordingFps) {
          while (s.frames < due) {
            await encoder.write(previous)
            s.frames++
          }
        } else {
          s.message = '录制中断，已保留此前内容'
        }
      }
      await encoder.finish()
      message = '项目或录屏目录已改变，未能保存'
      await file.validate()
      message = '录屏未通过回放检查'
      await encoder.verify(file.temp)
      message = '保存失败，请检查启动项目是否移动或录屏目录是否可写'
      const result = await file.publish()
      await result.writeMarkers(markers).catch(() => {
        s.message = '视频已保存，操作标记未保存，可按画面分析'
      })
      this.revealPath = result.revealPath
      s.fileName = result.name
      s.phase = 'saved'
    } catch {
      await encoder?.abort().catch(() => undefined)
      const partial = await file
        ?.validate()
        .then((info) => info.size > 0)
        .catch(() => false)
      this.state = {
        phase: 'failed',
        message: partial ? message + '。可尝试恢复 ' + file!.temp : message,
      }
    } finally {
      this.contents.off('before-mouse-event', click)
      this.contents.off('before-input-event', key)
      await file?.close().catch(() => undefined)
      console.info('[WindowRecorder]', {
        id: s.id,
        phase: this.state.phase,
        speed: s.speed,
        elapsedMs: Math.round(s.elapsedMs),
        frames: s.frames,
        samples,
        reason: this.state.phase === 'failed' ? message : s.message,
      })
    }
  }
}
