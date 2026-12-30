import type { VoiceBarLayoutReport } from '@shared/voice-bar'
import type { SurfaceRect } from '@shared/surface-rect'
import { createBoundsStabilizer } from '../../components/workbench/use-workbench-bounds'

const centers = [
  '#studio-wechat-page .wx-room',
  '#studio-wechat-page .wx-placeholder',
  '#studio-wechat-page',
  '#studio-settings-page .settings-content',
  '#studio-memory-page .pm-page',
  '.agent-panel-center-shell',
  '.main-area .workbench',
  '.main-area',
]
const surfaces =
  '.floating-surface, .unified-context-menu, [role="dialog"], dialog[open], [role="menu"]'
function rect(element: Element): SurfaceRect | null {
  const box = element.getBoundingClientRect()
  const x = Math.max(0, box.left),
    y = Math.max(0, box.top)
  const width = Math.min(window.innerWidth, box.right) - x,
    height = Math.min(window.innerHeight, box.bottom) - y
  return width > 0 && height > 0 && getComputedStyle(element).visibility !== 'hidden'
    ? { x, y, width, height }
    : null
}
export function measureVoiceBar(observed = new Set<Element>()): VoiceBarLayoutReport | null {
  const header = document.querySelector('.app-topbar')
  if (!header) return null
  observed.add(header)
  const topbarBottom = header.getBoundingClientRect().bottom
  for (const selector of centers) {
    const el = document.querySelector(selector)
    if (!el) continue
    observed.add(el)
    const center = rect(el)
    if (!center) continue
    const composer = el.matches('.agent-panel-center-shell')
      ? el.querySelector('.agent-composer-wrap')
      : null
    if (composer) observed.add(composer)
    const occluders: SurfaceRect[] = []
    for (const surface of document.querySelectorAll(surfaces)) {
      observed.add(surface)
      const box = rect(surface)
      if (box) occluders.push(box)
    }
    return {
      center,
      topbarBottom,
      composerTop: composer ? (rect(composer)?.y ?? null) : null,
      occluders: occluders.slice(0, 256),
      theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
    }
  }
  return null
}
export function observeVoiceBarLayout(send: (report: VoiceBarLayoutReport | null) => void) {
  let previous = ''
  let watched = new Set<Element>()
  const report = () => {
    const next = new Set<Element>()
    const layout = measureVoiceBar(next)
    for (const el of watched) if (!next.has(el)) resize.unobserve(el)
    for (const el of next) if (!watched.has(el)) resize.observe(el)
    watched = next
    const key = JSON.stringify([
      layout,
      window.devicePixelRatio,
      window.innerWidth,
      window.innerHeight,
    ])
    if (key === previous) return
    previous = key
    send(layout)
  }
  const stable = createBoundsStabilizer(report)
  const resize = new ResizeObserver(stable.schedule)
  let frame = 0
  const schedule = () => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        report()
      })
  }
  const mutations = new MutationObserver(schedule)
  mutations.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'role', 'hidden', 'open', 'data-theme'],
  })
  window.addEventListener('resize', stable.schedule)
  document.addEventListener('transitionend', schedule, true)
  document.addEventListener('animationend', schedule, true)
  document.addEventListener('scroll', schedule, true)
  stable.schedule()
  return () => {
    mutations.disconnect()
    resize.disconnect()
    stable.dispose()
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', stable.schedule)
    document.removeEventListener('transitionend', schedule, true)
    document.removeEventListener('animationend', schedule, true)
    document.removeEventListener('scroll', schedule, true)
  }
}
