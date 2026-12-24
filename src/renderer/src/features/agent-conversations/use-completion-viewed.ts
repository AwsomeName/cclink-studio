import { useLayoutEffect, type RefObject } from 'react'
import { isConversationNearBottom } from './use-conversation-scroll'

/** Both the workbench and the side panel can keep an inactive timeline mounted. */
export function useCompletionViewed(
  listRef: RefObject<HTMLDivElement | null>,
  timelineKey: string,
  onViewed?: () => void,
): void {
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !onViewed || typeof IntersectionObserver === 'undefined') return
    let visible = false
    let done = false
    const check = () => {
      if (
        done ||
        !visible ||
        document.visibilityState !== 'visible' ||
        !document.hasFocus() ||
        !list.clientHeight ||
        !isConversationNearBottom(list)
      )
        return
      done = true
      onViewed()
    }
    const observer = new IntersectionObserver((entries) => {
      visible = !!entries.at(-1)?.isIntersecting
      check()
    })
    observer.observe(list)
    list.addEventListener('scroll', check)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      done = true
      observer.disconnect()
      list.removeEventListener('scroll', check)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [listRef, timelineKey, onViewed])
}
