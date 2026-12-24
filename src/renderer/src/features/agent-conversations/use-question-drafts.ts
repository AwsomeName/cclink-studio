import { useCallback, useSyncExternalStore } from 'react'

type Answer = { choices: string[]; text: string }
export type QuestionDraft = Map<string, Answer>
export type AnswerUpdate = (previous: Answer) => Answer

type Drafts = Map<string, QuestionDraft>
const empty: Drafts = new Map()
// Only keep answers while the conversation has a mounted timeline. Never retain a
// provider callback or a request model when a history snapshot omits the question.
const timelines = new Map<string, { drafts: Drafts; listeners: Set<() => void> }>()

export function useQuestionDrafts(timelineKey: string) {
  const subscribe = useCallback(
    (notify: () => void) => {
      const entry = timelines.get(timelineKey) ?? {
        drafts: empty,
        listeners: new Set<() => void>(),
      }
      entry.listeners.add(notify)
      timelines.set(timelineKey, entry)
      return () => {
        entry.listeners.delete(notify)
        if (!entry.listeners.size) timelines.delete(timelineKey)
      }
    },
    [timelineKey],
  )
  const drafts = useSyncExternalStore(
    subscribe,
    () => timelines.get(timelineKey)?.drafts ?? empty,
    () => empty,
  )
  function editAnswer(
    request: string,
    field: string,
    edit: AnswerUpdate,
    visible: () => Set<string>,
  ) {
    const entry = timelines.get(timelineKey)
    if (!entry) return
    const current = entry.drafts
    const draft = new Map(current.get(request))
    draft.set(field, edit(draft.get(field) ?? { choices: [], text: '' }))
    const next = new Map(current)
    // Retire absent requests when starting another draft, never on a refresh.
    if (next.size && !next.has(request)) {
      const ids = visible()
      for (const key of next.keys()) if (!ids.has(key)) next.delete(key)
    }
    entry.drafts = next.set(request, draft)
    for (const notify of entry.listeners) notify()
  }
  return { drafts, editAnswer }
}
