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
  private last?: { kind: ComposerEditType; at: number; after: Snapshot; forward: boolean }
  current?: Snapshot
  private trim(added: Snapshot[]) {
    let chars = 0
    for (const stack of [this.past, this.future])
      for (const item of stack) chars += item.value.length
    while (this.past.length + this.future.length > 100 || chars > 2_000_000) {
      chars -= added.shift()!.value.length
    }
  }
  record(before: Snapshot, after: Snapshot, kind: ComposerEditType, at = Date.now()) {
    if (this.current?.value === after.value || before.value === after.value) return
    const last = this.last
    if (
      !last ||
      last.kind !== kind ||
      !['typing', 'delete'].includes(kind) ||
      at - last.at > 800 ||
      (kind === 'delete' &&
        last.after.start === before.start &&
        last.forward !== (before.start === after.start)) ||
      last.after.value !== before.value ||
      last.after.start !== before.start ||
      last.after.end !== before.end ||
      before.start !== before.end
    ) {
      this.past.push(before)
    }
    this.future = []
    this.trim(this.past)
    this.last = { kind, at, after, forward: before.start === after.start }
    this.current = after
  }
  travel(now: Snapshot, redo: boolean) {
    const target = (redo ? this.future : this.past).pop()
    if (!target) return
    const added = redo ? this.past : this.future
    added.push(now)
    this.trim(added)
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
