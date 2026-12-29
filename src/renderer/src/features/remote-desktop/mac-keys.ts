import type RFB from '@novnc/novnc'

// noVNC remaps a Mac client's Command to Alt_L and Option to Mode_switch so that
// Linux servers behave like RealVNC/TigerVNC. macOS Screen Sharing instead reads
// Super as Command and Alt as Option, so restore physical modifiers by key code.
const MAC_SERVER_MODIFIERS: Record<string, number> = {
  MetaLeft: 0xffeb, // XK_Super_L → Command
  MetaRight: 0xffec, // XK_Super_R
  AltLeft: 0xffe9, // XK_Alt_L → Option
  AltRight: 0xffea, // XK_Alt_R
}

type KeyHandler = (
  keysym: number,
  code: string,
  down: boolean,
  numlock?: boolean | null,
  capslock?: boolean,
) => void

// Pinned to noVNC 1.7.0. Its Keyboard remains the only owner of pressed keys.
interface ViewerKeyboard {
  _keyboard?: {
    onkeyevent: KeyHandler
    _eventHandlers?: Record<'keydown' | 'keyup', (event: KeyboardEvent) => void>
    _keyDownList: Readonly<Record<string, number>>
    _sendKeyEvent: KeyHandler
    _allKeysUp?: () => void
    ungrab(): void
    grab(): void
  }
  _rfbConnectionState: string
}

export function releaseDesktopKeys(rfb: RFB): void {
  const { _keyboard: keyboard, _rfbConnectionState: state } = rfb as unknown as ViewerKeyboard
  if (!keyboard || state !== 'connected' || rfb.viewOnly) return
  if (keyboard._allKeysUp) keyboard._allKeysUp()
  else {
    keyboard.ungrab()
    if (!rfb.viewOnly) keyboard.grab()
  }
}

export function applyMacServerModifiers(rfb: RFB): boolean {
  const keyboard = (rfb as unknown as ViewerKeyboard)._keyboard
  const forward = keyboard?.onkeyevent
  if (!keyboard || typeof forward !== 'function') return false
  keyboard.onkeyevent = (keysym, code, down, numlock, capslock) => {
    forward(MAC_SERVER_MODIFIERS[code] ?? keysym, code, down, numlock, capslock)
  }
  // Install before grab(). noVNC quick-releases ordinary Meta chords on macOS,
  // but Shift must stay down through the final key. Keep native event receivers.
  const handlers = keyboard._eventHandlers
  if (!handlers?.keydown || !handlers.keyup) return false
  const { keydown, keyup } = handlers
  // A Shift keyup can be lost during a Meta chord. Let noVNC remove any stale
  // entries itself, after normal keyup handling and before the next keydown.
  const reconcileShift = (event: KeyboardEvent) => {
    if (event.shiftKey !== false) return
    for (const code of ['ShiftLeft', 'ShiftRight']) {
      const keysym = keyboard._keyDownList[code]
      if (keysym !== undefined) keyboard._sendKeyEvent(keysym, code, false)
    }
  }
  handlers.keyup = (event) => {
    keyup(event)
    reconcileShift(event)
  }
  handlers.keydown = (event) => {
    reconcileShift(event)
    if (!event.metaKey || (event.code !== 'ShiftLeft' && event.code !== 'ShiftRight'))
      return keydown(event)
    keydown(
      new Proxy(event, {
        get(target, prop) {
          if (prop === 'metaKey') return false
          const value = Reflect.get(target, prop)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
    )
  }
  return true
}
