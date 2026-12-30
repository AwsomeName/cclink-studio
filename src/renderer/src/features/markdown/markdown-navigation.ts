import { composerHandleOf, type ComposerEditorHandle } from '../agent-composer/composer-handle'
import type { AgentMountedResource } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { normalizeMarkdownSource, scanMarkdownBlocks } from './markdown-codec'

export interface MarkdownRevealRange {
  filePath?: string
  tabId?: string
  startLine: number
  endLine: number
  startColumn?: number
  endColumn?: number
  sourceSnapshot?: string
}

export const MARKDOWN_REVEAL_RANGE_EVENT = 'cclink:markdown-reveal-range'
export const AGENT_FOCUS_COMPOSER_EVENT = 'cclink:agent-focus-composer'

export function openFileRangeResource(resource: AgentMountedResource): void {
  if (resource.kind !== 'file-range') return
  const filePath = resource.ref.path
  const tabId = resource.ref.tabId
  const startLine = resource.ref.startLine
  const endLine = resource.ref.endLine
  if ((!filePath && !tabId) || typeof startLine !== 'number' || typeof endLine !== 'number') {
    return
  }

  if (filePath) {
    const existing = useTabStore.getState().tabs.find((tab) => tab.filePath === filePath)
    if (existing) {
      useTabStore.getState().activateTab(existing.id)
    } else {
      useTabStore.getState().openTab({
        type: 'editor',
        title: filePath.split('/').pop() || 'Markdown',
        icon: '📄',
        filePath,
      })
    }
  } else if (tabId && useTabStore.getState().tabs.some((tab) => tab.id === tabId)) {
    useTabStore.getState().activateTab(tabId)
  }

  requestAnimationFrame(() => {
    window.dispatchEvent(
      new CustomEvent<MarkdownRevealRange>(MARKDOWN_REVEAL_RANGE_EVENT, {
        detail: {
          filePath,
          tabId,
          startLine,
          endLine,
          startColumn: resource.ref.startColumn,
          endColumn: resource.ref.endColumn,
          sourceSnapshot: resource.ref.sourceSnapshot,
        },
      }),
    )
  })
}

let scheduledComposerFocusToken = 0
let scheduledComposerFocusFrame: number | null = null

function cancelScheduledComposerFocusFrame(): void {
  if (scheduledComposerFocusFrame !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(scheduledComposerFocusFrame)
  }
  scheduledComposerFocusFrame = null
}

export function getScheduledComposerFocusToken(): number {
  return scheduledComposerFocusToken
}

export function cancelScheduledAgentComposerFocus(): void {
  scheduledComposerFocusToken++
  cancelScheduledComposerFocusFrame()
}

export function focusAgentComposer(): void {
  scheduledComposerFocusToken++
  cancelScheduledComposerFocusFrame()
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(AGENT_FOCUS_COMPOSER_EVENT))
}

export function focusConversationComposer(conversationId: string): void {
  scheduledComposerFocusToken++
  cancelScheduledComposerFocusFrame()
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(AGENT_FOCUS_COMPOSER_EVENT, { detail: conversationId }))
}

export function composerFocusMatches(event: Event, conversationId?: string): boolean {
  return !(event instanceof CustomEvent) || event.detail === conversationId
}

/** Style-based so it also covers panels kept mounted under a `display: none` ancestor. */
export function isElementShown(element: Element): boolean {
  if (element.closest('[hidden],[inert]')) return false
  if (getComputedStyle(element).visibility === 'hidden') return false
  for (let node: Element | null = element; node; node = node.parentElement)
    if (getComputedStyle(node).display === 'none') return false
  return true
}

/**
 * The composer a focus request lands on: usable, shown, side panel before tabs.
 * The same session can be open in both, so resolve once by layout, never by mount order.
 */
export function findAgentComposerElement(
  matches: (conversationId?: string) => boolean = () => true,
): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>('.agent-panel .agent-input'),
  ).filter(
    (input) =>
      !composerHandleOf(input)?.disabled &&
      matches(
        input.closest<HTMLElement>('[data-agent-landmark="composer"]')?.dataset
          .agentCommandConversation,
      ) &&
      isElementShown(input),
  )
  return candidates.find((input) => input.closest('.agent-panel-side')) ?? candidates[0] ?? null
}
export function findAgentComposer(
  matches?: (conversationId?: string) => boolean,
): ComposerEditorHandle | null {
  return composerHandleOf(findAgentComposerElement(matches))
}

export function findWorkbenchTabComposer(tabId: string): ComposerEditorHandle | null {
  if (typeof document === 'undefined') return null
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(tabId) : tabId
  const input = document.querySelector<HTMLElement>(
    `[data-workbench-content-tab="${escaped}"] .agent-panel .agent-input`,
  )
  return input && !composerHandleOf(input)?.disabled && isElementShown(input)
    ? composerHandleOf(input)
    : null
}

/**
 * Schedules focusing the active project composer on the next animation frame.
 * A newer request supersedes older pending ones, `shouldFocus` prevents stale
 * async completions from stealing focus, and one retry frame covers a panel or
 * tab whose React commit lands across a vsync boundary.
 */
export function scheduleAgentComposerFocus(
  options: {
    shouldFocus?: () => boolean
    conversationId?: string
    tabId?: string
  } = {},
): () => void {
  const token = ++scheduledComposerFocusToken
  cancelScheduledComposerFocusFrame()
  if (typeof requestAnimationFrame !== 'function') return () => {}
  const attempt = (remainingRetries: number): void => {
    scheduledComposerFocusFrame = requestAnimationFrame(() => {
      scheduledComposerFocusFrame = null
      if (token !== scheduledComposerFocusToken) return
      if (options.shouldFocus && !options.shouldFocus()) return
      if (typeof document === 'undefined') {
        if (options.conversationId) focusConversationComposer(options.conversationId)
        else if (!options.tabId) focusAgentComposer()
        return
      }
      if (options.tabId) {
        const target = findWorkbenchTabComposer(options.tabId)
        if (target) target.focus()
        else if (remainingRetries > 0) attempt(remainingRetries - 1)
        return
      }
      if (options.conversationId) {
        const target = findAgentComposer((id) => id === options.conversationId)
        if (target) focusConversationComposer(options.conversationId)
        else if (remainingRetries > 0) attempt(remainingRetries - 1)
        return
      }
      const target = findAgentComposer()
      if (target) focusAgentComposer()
      else if (remainingRetries > 0) attempt(remainingRetries - 1)
    })
  }
  attempt(1)
  return () => {
    if (token === scheduledComposerFocusToken) {
      scheduledComposerFocusToken++
      cancelScheduledComposerFocusFrame()
    }
  }
}

/** Only navigate to a range that still names the original source. Never clamp stale lines. */
export function resolveMarkdownRevealRange(
  markdown: string,
  detail: MarkdownRevealRange,
  offset = 0,
) {
  const start = detail.startLine - offset
  const end = detail.endLine - offset
  const source = normalizeMarkdownSource(markdown)
  const lines = source.split('\n')
  if (start < 1 || end < start || end > lines.length) return null
  let partial = false
  if (detail.sourceSnapshot !== undefined) {
    const snapshot = normalizeMarkdownSource(detail.sourceSnapshot)
    const excerpt = lines.slice(start - 1, end)
    // Rich selections record complete blocks. Source mode stores only selected columns.
    if (excerpt.join('\n') !== snapshot) {
      if (
        !detail.startColumn ||
        !detail.endColumn ||
        detail.startColumn > excerpt[0].length + 1 ||
        detail.endColumn > excerpt[excerpt.length - 1].length + 1
      )
        return null
      partial = true
      excerpt[excerpt.length - 1] = excerpt[excerpt.length - 1].slice(0, detail.endColumn - 1)
      excerpt[0] = excerpt[0].slice(detail.startColumn - 1)
      if (!snapshot || excerpt.join('\n') !== snapshot) return null
    }
  }
  const blocks = scanMarkdownBlocks(source)
  const first = blocks.findIndex((block) => block.startLine <= start && block.endLine >= start)
  const last = blocks.findIndex((block) => block.startLine <= end && block.endLine >= end)
  if (first < 0 || last < first) return null
  return {
    first,
    last,
    partial: partial || start !== blocks[first].startLine || end !== blocks[last].endLine,
  }
}
