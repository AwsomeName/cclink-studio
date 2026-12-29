import type RFB from '@novnc/novnc'
import type { DesktopImagePasteResult } from '@shared/ipc/remote-desktop'
import type { DesktopDiagnostics } from './desktop-diagnostics'
import { releaseDesktopKeys } from './mac-keys'

/** Keep ordinary noVNC input intact outside Apple's negotiated shared console. */
export function installMacImagePaste(
  viewer: RFB,
  screen: HTMLElement,
  isActive: () => boolean,
  sendClipboard: (supported: boolean) => Promise<DesktopImagePasteResult>,
  report: (message: string) => void,
  trace?: DesktopDiagnostics['paste'],
): () => void {
  let revision = 0
  let pending = false
  const heldCommand = new Set<string>()
  const invalidate = (): void => {
    revision++
  }
  const blur = (): void => {
    releaseDesktopKeys(viewer)
    heldCommand.clear()
    invalidate()
  }
  const paste = async (): Promise<void> => {
    trace?.('received', 'paste')
    if (pending) {
      trace?.('cancelled', 'paste', 'busy')
      return
    }
    pending = true
    const started = revision
    try {
      const outcome = await sendClipboard(viewer.capabilities.appleImageClipboard === true)
      if (!pending) return
      const kind =
        outcome === 'sent-text'
          ? 'paste-text'
          : outcome === 'sent' || outcome === 'sent-scaled'
            ? 'paste-image'
            : 'paste'
      if (kind !== 'paste') trace?.('clipboard-written', kind)
      if (started !== revision || !isActive() || !screen.contains(document.activeElement)) {
        trace?.(
          'cancelled',
          kind,
          started !== revision ? 'stale' : !isActive() ? 'inactive' : 'unfocused',
        )
        return
      }
      switch (outcome) {
        case 'cancelled':
          trace?.('cancelled', 'paste', 'stale')
          report('粘贴已取消，请点一下远端输入框，再按 ⌘V。')
          return
        case 'unsupported':
          trace?.('rejected', 'paste', 'unsupported')
          report('这台 Mac 未提供共享剪贴板，未粘贴。')
          return
        case 'too-large':
          trace?.('rejected', 'paste-text', 'limit')
          report('文字超出剪贴板传输上限，请分段粘贴。')
          return
        case 'invalid-text':
          trace?.('rejected', 'paste-text', 'invalid')
          report('剪贴板文字编码无效，未粘贴。')
          return
        case 'sent-text':
        case 'sent':
        case 'sent-scaled':
        case 'no-image':
          break
        default:
          trace?.('rejected', 'paste', 'write-failed')
          report('剪贴板发送失败，请重新粘贴。')
          return
      }
      // The physical Command key may have been released during the transfer.
      const synthesizeCommand = heldCommand.size === 0
      if (synthesizeCommand) viewer.sendKey(0xffeb, 'MetaLeft', true)
      viewer.sendKey(0x76, 'KeyV')
      if (synthesizeCommand) viewer.sendKey(0xffeb, 'MetaLeft', false)
      report(outcome === 'sent-scaled' ? '截图已缩小并发送。' : '')
    } catch {
      if (!pending) return
      trace?.('rejected', 'paste', 'write-failed')
      if (started === revision && isActive()) report('剪贴板发送失败，请重新粘贴。')
    } finally {
      pending = false
    }
  }
  const key = (event: KeyboardEvent): void => {
    if (!event.isTrusted || !isActive() || viewer.capabilities.appleImageClipboard === undefined)
      return
    if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
      if (event.type === 'keydown') heldCommand.add(event.code)
      else heldCommand.delete(event.code)
      return
    }
    if (event.type !== 'keydown') return
    if (
      event.code !== 'KeyV' ||
      !event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      invalidate()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) void paste()
  }
  screen.addEventListener('keydown', key, true)
  screen.addEventListener('keyup', key, true)
  screen.addEventListener('pointerdown', invalidate, true)
  screen.addEventListener('focusout', blur)
  window.addEventListener('blur', blur)
  return () => {
    if (pending) {
      pending = false
      trace?.('cancelled', 'paste', 'disconnected')
    }
    blur()
    screen.removeEventListener('keydown', key, true)
    screen.removeEventListener('keyup', key, true)
    screen.removeEventListener('pointerdown', invalidate, true)
    screen.removeEventListener('focusout', blur)
    window.removeEventListener('blur', blur)
  }
}
