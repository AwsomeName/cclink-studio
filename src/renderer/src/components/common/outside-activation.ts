import type { RefObject } from 'react'

type ElementRef = RefObject<HTMLElement | null>

/** A portaled panel and its anchor count as one target. */
export function listenForOutsideActivation(
  anchor: ElementRef,
  panel: ElementRef | null,
  onOutside: (target: Node) => void,
): () => void {
  const check = ({ target }: Event) => {
    if (
      !(target instanceof Node) ||
      anchor.current?.contains(target) ||
      panel?.current?.contains(target)
    )
      return
    onOutside(target)
  }
  // Keyboard activation and More's forwarded click have no preceding pointerdown.
  // Scope this extra dismissal to peers in the same bar, never unrelated dialogs.
  const bar = anchor.current?.closest<HTMLElement>('.status-bar')
  const activate = (event: MouseEvent) => {
    if (event.detail === 0) check(event)
  }
  document.addEventListener('pointerdown', check, true)
  bar?.addEventListener('click', activate, true)
  return () => {
    document.removeEventListener('pointerdown', check, true)
    bar?.removeEventListener('click', activate, true)
  }
}
