import { defineIpcCall } from './contract'
import type { RollupInput, RollupChange, RollupView } from '../project-rollup'
export const projectRollupIpcEvents = { changed: 'projectRollup:changed' } as const
export const projectRollupIpc = {
  getView: defineIpcCall<[RollupInput<'getView'>], RollupView>('projectRollup:getView'),
  run: defineIpcCall<[RollupInput<'run'>], string>('projectRollup:run'),
  cancel: defineIpcCall<[RollupInput<'cancel'>], void>('projectRollup:cancel'),
  apply: defineIpcCall<[RollupInput<'apply'>], void>('projectRollup:apply'),
  discard: defineIpcCall<[RollupInput<'discard'>], void>('projectRollup:discard'),
  undo: defineIpcCall<[RollupInput<'undo'>], void>('projectRollup:undo'),
  adoptPlan: defineIpcCall<[RollupInput<'adoptPlan'>], void>('projectRollup:adoptPlan'),
  place: defineIpcCall<[RollupInput<'place'>], void>('projectRollup:place'),
  retryArchive: defineIpcCall<[RollupInput<'retryArchive'>], string>('projectRollup:retryArchive'),
  saveSettings: defineIpcCall<[RollupInput<'saveSettings'>], void>('projectRollup:saveSettings'),
} as const
export interface ProjectRollupApiContract {
  onRollupChanged: (callback: (value: RollupChange) => void) => () => void
  getView(input: RollupInput<'getView'>): Promise<RollupView>
  run(input: RollupInput<'run'>): Promise<string>
  cancel(input: RollupInput<'cancel'>): Promise<void>
  apply(input: RollupInput<'apply'>): Promise<void>
  discard(input: RollupInput<'discard'>): Promise<void>
  undo(input: RollupInput<'undo'>): Promise<void>
  adoptPlan(input: RollupInput<'adoptPlan'>): Promise<void>
  place(input: RollupInput<'place'>): Promise<void>
  retryArchive(input: RollupInput<'retryArchive'>): Promise<string>
  saveSettings(input: RollupInput<'saveSettings'>): Promise<void>
}
