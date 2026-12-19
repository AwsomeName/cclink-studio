import type { WebContents } from 'electron'

// A task and an existing fit retry can overlap. Only the last borrower may
// restore the original throttling state; neither owns the other's lifetime.
const rendering = new WeakMap<WebContents, { count: number; restore: boolean }>()

export function keepViewRendering(wc: WebContents): () => void {
  let state = rendering.get(wc)
  if (!state) {
    state = { count: 0, restore: wc.getBackgroundThrottling() }
    if (state.restore) wc.setBackgroundThrottling(false)
    rendering.set(wc, state)
  }
  state.count++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--state.count !== 0) return
    rendering.delete(wc)
    if (state.restore && !wc.isDestroyed()) wc.setBackgroundThrottling(true)
  }
}
