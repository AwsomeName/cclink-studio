import { defaultDiarySyncChoice } from './DiarySyncChoice'

export type DiaryRepositoryDraftMode = 'create' | 'url'

export interface DiaryRepositoryFormDraft {
  mode?: DiaryRepositoryDraftMode
  name: string
  address: string
}

export const FIRST_USE_DIARY_DRAFT_SCOPE = '__first-use-restore__'

const drafts = new Map<string, DiaryRepositoryFormDraft>()

export function getDiaryRepositoryDraft(scope?: string): DiaryRepositoryFormDraft | undefined {
  if (!scope) return undefined
  const existing = drafts.get(scope)
  return existing ? { ...existing } : undefined
}

export function patchDiaryRepositoryDraft(
  scope: string | undefined,
  patch: Partial<DiaryRepositoryFormDraft>,
): void {
  if (!scope) return
  const current = drafts.get(scope) ?? {
    name: defaultDiarySyncChoice.name,
    address: '',
  }
  drafts.set(scope, { ...current, ...patch })
}

export function clearDiaryRepositoryDraft(scope?: string): void {
  if (!scope) return
  drafts.delete(scope)
}

export function resetDiaryRepositoryDraftsForTests(): void {
  drafts.clear()
}
