import { useMemo } from 'react'
import type { BodyRange } from '@shared/message-parts'
import type { ComposerEditType } from './composer-handle'
export interface Snapshot extends BodyRange {
  value: string
}

// Both views of a session share the same bounded history. A send clears the
// draft like any other external edit. Undo restores text only, never the run.
export class ComposerUndo {
  private past: Snapshot[] = []
  private future: Snapshot[] = []
  private last?: { kind: ComposerEditType; at: number; after: Snapshot }
  current?: Snapshot
  record(before: Snapshot, after: Snapshot, kind: ComposerEditType, at = Date.now()) {
    if (this.current?.value === after.value || before.value === after.value) return
    const last = this.last
    if (
      !last ||
      last.kind !== kind ||
      !['typing', 'delete'].includes(kind) ||
      at - last.at > 800 ||
      last.after.value !== before.value ||
      last.after.start !== before.start ||
      last.after.end !== before.end ||
      before.start !== before.end
    ) {
      this.past.push(before)
      if (this.past.length > 80) this.past.shift()
    }
    this.future = []
    this.last = { kind, at, after }
    this.current = after
  }
  travel(now: Snapshot, redo: boolean) {
    const target = (redo ? this.future : this.past).pop()
    if (!target) return
    ;(redo ? this.past : this.future).push(now)
    this.last = undefined
    this.current = target
    return target
  }
  get canUndo() {
    return !!this.past.length
  }
  get canRedo() {
    return !!this.future.length
  }
}
const histories = new Map<string, ComposerUndo>()
export function useComposerUndo(key: string) {
  return useMemo(() => {
    const stack = histories.get(key) ?? new ComposerUndo()
    histories.delete(key)
    histories.set(key, stack)
    if (histories.size > 40) histories.delete(histories.keys().next().value!)
    return stack
  }, [key])
}
