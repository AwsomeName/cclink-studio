import type { Frame, Page } from 'playwright-core'

/**
 * Host-owned ephemeral document generation counter for anti-drift verification.
 * Previously lived on CsdnPublishingAdapter; extracted so all platforms share
 * one neutral host tracker and removing CSDN never breaks page invalidation.
 */
export class PublishingDocumentGenerationTracker {
  private readonly documents = new WeakMap<Page, { generation: number; frames: Set<Frame> }>()

  /** Ephemeral invalidation only; publishing progress remains in WebAffair. */
  getGeneration(page: Page): number {
    let state = this.documents.get(page)
    if (!state) {
      state = { generation: 0, frames: new Set() }
      this.documents.set(page, state)
      const tracked = state
      const changed = (frame: Frame): void => {
        if (tracked.frames.has(frame) || frame.url() === page.url()) {
          tracked.frames.add(frame)
          tracked.generation += 1
        }
      }
      for (const frame of page.frames?.() ?? []) {
        if (frame.url() === page.url()) tracked.frames.add(frame)
      }
      page.on?.('framenavigated', changed)
      page.on?.('framedetached', changed)
    }
    return state.generation
  }
}
