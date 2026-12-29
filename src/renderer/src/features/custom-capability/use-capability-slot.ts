import { useLayoutEffect, useRef } from 'react'
import { observeNativeSlot } from '../../components/workbench/native-slot'
import { useAnyFloatingSurfaceOpen } from '../../components/common/floating-surface-registry'
import { useCapabilities } from './custom-capability-store'

// The old observer's detach and the next observer's measure can straddle a
// remount. Keep ordering across React component lifetimes in this renderer.
let boundsSequence = 0

export function useCapabilitySlot(id: string, slot: 'main' | 'sidebar', enabled: boolean) {
  const root = useCapabilities((s) => s.root)
  const view = useCapabilities((s) => s.pages[id]?.view)
  const ref = useRef<HTMLDivElement>(null)
  const covered = useAnyFloatingSurfaceOpen()
  const instance = view?.instance
  const generation = view?.generation
  useLayoutEffect(() => {
    const el = ref.current
    if (!root || !el || !instance || covered || !enabled) return
    let stop: (() => void) | undefined
    const sync = () => {
      if (document.body.classList.contains('is-resizing-panels')) {
        stop?.()
        stop = undefined
      } else
        stop ??= observeNativeSlot(el, (rect) =>
          window.cclinkStudio.customCapability.bounds({
            sequence: ++boundsSequence,
            workspacePath: root,
            id,
            instance,
            slot,
            rect,
          }),
        )
    }
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
    sync()
    return () => {
      observer.disconnect()
      stop?.()
    }
  }, [root, id, slot, instance, generation, covered, enabled])
  return ref
}
