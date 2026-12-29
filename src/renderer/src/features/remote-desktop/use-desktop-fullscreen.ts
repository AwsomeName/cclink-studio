import { useState, useEffect, useRef, type RefObject } from 'react'

export function useDesktopFullscreen({
  enabled,
  active,
  targetRef,
}: {
  enabled: boolean
  active: boolean
  targetRef: RefObject<HTMLElement | null>
}) {
  const [fullscreen, setFullscreen] = useState(false)
  const activeRef = useRef(active)
  activeRef.current = active
  const windowWasFullscreen = useRef<Promise<boolean | null> | null>(null)
  function enterFullscreen(): void {
    if (!enabled || fullscreen) return
    setFullscreen(true)
    windowWasFullscreen.current = window.cclinkStudio.window
      .setFullscreen(true)
      .then((result) => result.previous ?? null)
      .catch(() => null)
  }

  async function exitFullscreen(): Promise<void> {
    setFullscreen(false)
    await restoreWindow()
  }

  /** Undo our native fullscreen, unless the user already had the window fullscreen before. */
  async function restoreWindow(): Promise<void> {
    const pending = windowWasFullscreen.current
    windowWasFullscreen.current = null
    // Awaiting the enter request also covers an exit that races ahead of it.
    await pending?.then(async (previous) => {
      if (previous === false)
        await window.cclinkStudio.window.setFullscreen(false).catch(() => null)
    })
  }
  const restoreWindowRef = useRef(restoreWindow)
  restoreWindowRef.current = restoreWindow
  // Closing the Tab or switching workspace while fullscreen must not strand the window.
  useEffect(() => () => void restoreWindowRef.current(), [])

  const change = (on: boolean) => (on ? enterFullscreen() : exitFullscreen())
  const changeRef = useRef(change)
  changeRef.current = change
  // Leave fullscreen whenever the session is no longer usable or the Tab is hidden.
  useEffect(() => {
    if (fullscreen && (!enabled || !active)) exitFullscreen()
    // exitFullscreen only touches refs and state setters.
  }, [fullscreen, enabled, active])

  const fullscreenRef = useRef(fullscreen)
  fullscreenRef.current = fullscreen
  // Keep the local fullscreen shortcuts out of noVNC, including repeats after the mode changes.
  useEffect(() => {
    const screen = targetRef.current
    if (!screen) return
    let consumedCode: string | undefined
    const onKey = (event: KeyboardEvent): void => {
      if (!activeRef.current) return
      if (event.code === consumedCode && (event.type === 'keyup' || event.repeat)) {
        event.preventDefault()
        event.stopPropagation()
        if (event.type === 'keyup') consumedCode = undefined
        return
      }
      if (event.type !== 'keydown' || event.repeat) return
      if (event.code === consumedCode) consumedCode = undefined
      if (
        !fullscreenRef.current &&
        !(event.target instanceof Node && screen.contains(event.target))
      ) {
        return
      }
      const exit =
        fullscreenRef.current &&
        event.code === 'Escape' &&
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      const toggle = event.ctrlKey && event.altKey && event.metaKey && event.code === 'KeyF'
      if (!exit && !toggle) return
      consumedCode = event.code
      event.preventDefault()
      event.stopPropagation()
      changeRef.current(!fullscreenRef.current)
    }
    const unsubscribe = window.cclinkStudio.window.onFullscreenExit(() => {
      if (activeRef.current && fullscreenRef.current) changeRef.current(false)
    })
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      unsubscribe()
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  }, [])
  return { fullscreen, change, exitFullscreen }
}
