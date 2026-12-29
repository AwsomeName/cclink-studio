import type RFB from '@novnc/novnc'
import type { DesktopChannel } from './desktop-channel'

const MAX_INPUT_LINES = 80
const MAX_PASTE_LINES = 40
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'])

type PasteEvent = 'received' | 'clipboard-written' | 'cancelled' | 'rejected'
type PasteKind = 'paste' | 'paste-text' | 'paste-image'
type PasteReason =
  | 'disconnected'
  | 'inactive'
  | 'unfocused'
  | 'busy'
  | 'stale'
  | 'unsupported'
  | 'invalid'
  | 'limit'
  | 'write-failed'

export interface DesktopDiagnostics {
  stage(message: string): void
  paste(event: PasteEvent, kind: PasteKind, reason?: PasteReason): void
  wheelSteps(steps: number): void
  /** Wheel steps since the last call; feeds the periodic perf line. */
  takeWheelSteps(): number
  log(...values: unknown[]): void
  watchInput(
    screen: HTMLElement,
    isActive: () => boolean,
    viewer: RFB,
    channel: DesktopChannel,
  ): () => void
  summary(): void
}

function describeKey(e: KeyboardEvent): string {
  if (MODIFIERS.has(e.key)) return 'modifier'
  if (e.metaKey || e.ctrlKey || e.altKey) return 'shortcut'
  return e.key.length === 1 ? 'printable' : 'other'
}

export function createDesktopDiagnostics(endpoint: string): DesktopDiagnostics {
  const started = performance.now()
  const counts = {
    keydownScreen: 0,
    keydownOutside: 0,
    sentDown: 0,
    sentUp: 0,
    blocked: 0,
    wheelSteps: 0,
    paste: {} as Record<string, number>,
  }
  let inputLines = 0
  let pasteLines = 0
  let wheelWindow = 0
  const log = (...values: unknown[]): void => {
    const t = ((performance.now() - started) / 1000).toFixed(1)
    console.log('[RemoteDesktop]', `+${t}s`, ...values)
  }
  const inputLog = (...values: string[]): void => {
    if (inputLines === MAX_INPUT_LINES) log('input trail truncated; see summary')
    if (inputLines++ < MAX_INPUT_LINES) log(...values)
  }

  return {
    stage(message) {
      log(endpoint, message)
    },
    paste(event, kind, reason) {
      const label = reason ? `${event} ${kind} ${reason}` : `${event} ${kind}`
      counts.paste[label] = (counts.paste[label] ?? 0) + 1
      if (pasteLines === MAX_PASTE_LINES) log('paste trail truncated; see summary')
      if (pasteLines++ < MAX_PASTE_LINES) log(label)
    },
    wheelSteps(steps) {
      counts.wheelSteps += steps
      wheelWindow += steps
    },
    takeWheelSteps() {
      const steps = wheelWindow
      wheelWindow = 0
      return steps
    },
    log,
    watchInput(screen, isActive, viewer, channel) {
      const focus = () =>
        !document.hasFocus()
          ? 'window-blur'
          : screen.contains(document.activeElement)
            ? 'canvas'
            : 'outside'
      // sendKey without a direction recursively invokes itself twice. Count only
      // the concrete sends, including synthetic chords and lock corrections.
      const sendKey = viewer.sendKey
      viewer.sendKey = (keysym, code, down) => {
        const before = channel.sendCount
        sendKey.call(viewer, keysym, code, down)
        if (channel.sendCount === before) {
          counts.blocked++
          const reason = viewer.viewOnly
            ? 'view-only'
            : channel.readyState !== 'open'
              ? 'disconnected'
              : 'no-frame'
          inputLog('blocked', focus(), reason)
        } else if (down !== undefined) {
          if (down) counts.sentDown++
          else counts.sentUp++
          inputLog('sent', down ? 'down' : 'up', focus())
        }
      }
      const onKey = (e: KeyboardEvent): void => {
        if (!isActive()) return
        if (!(e.target instanceof Node) || !screen.contains(e.target)) {
          if (e.type === 'keydown') counts.keydownOutside++
          inputLog('blocked', 'outside', 'unfocused')
          return
        }
        if (e.type === 'keydown') counts.keydownScreen++
        inputLog('received', e.type === 'keydown' ? 'down' : 'up', describeKey(e), focus())
      }
      const onFocus = (e: FocusEvent): void => {
        inputLog(e.type === 'focusin' ? 'canvas' : 'outside')
      }
      // Capture phase on window: sees keys even if focus never reached the canvas.
      window.addEventListener('keydown', onKey, true)
      window.addEventListener('keyup', onKey, true)
      screen.addEventListener('focusin', onFocus)
      screen.addEventListener('focusout', onFocus)
      return () => {
        viewer.sendKey = sendKey
        window.removeEventListener('keydown', onKey, true)
        window.removeEventListener('keyup', onKey, true)
        screen.removeEventListener('focusin', onFocus)
        screen.removeEventListener('focusout', onFocus)
      }
    },
    summary() {
      log('summary', JSON.stringify(counts))
    },
  }
}
