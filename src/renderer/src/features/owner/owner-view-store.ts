import { create } from 'zustand'

// View-only state for the Owner workbench: which document tabs are open per affair and which
// bottom panel is showing. Affair facts stay in the main-process affair directory; closing a tab
// never touches them.
export type OwnerDocTab =
  | { kind: 'affair'; name: string; line?: number }
  | { kind: 'source'; grantId: string; rel: string; label: string }
  | { kind: 'step'; key: string; title: string }
/** Tabs that show a file: an affair document or a read-only source file. */
export type OwnerFileTab = Exclude<OwnerDocTab, { kind: 'step' }>
/** The fixed first tab: the affair's agreement. */
export const BOARD = 'board'
export const stepTabKey = (key: string) => 'step:' + key
export const tabKey = (t: OwnerDocTab) =>
  t.kind === 'affair'
    ? 'affair:' + t.name
    : t.kind === 'step'
      ? stepTabKey(t.key)
      : 'source:' + t.grantId + ':' + t.rel
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)
export const tabTitle = (t: OwnerDocTab) =>
  t.kind === 'affair'
    ? t.name.split('/').pop() || t.name
    : t.kind === 'step'
      ? clip(t.title, 18)
      : t.rel.split('/').pop() || t.label
export type OwnerPanel = 'flow' | 'log'

type View = { tabs: OwnerDocTab[]; active: string }
export type AffairSection =
  | 'folders'
  | 'repairHome'
  | 'assign'
  | 'reassign'
  | 'excerpt'
  | 'log'
  | 'report'
  | 'agreement'
type State = {
  section: { id: string; target: AffairSection } | null
  showSection: (id: string, target: AffairSection) => void
  /** The current workspace visit displaying all affairs. Transient across project switches. */
  allAffairsGeneration: number | null
  setAllAffairsGeneration: (generation: number | null) => void
  views: Record<string, View>
  /** Bottom panel shown under the center tabs; null when collapsed. */
  panel: OwnerPanel | null
  setPanel: (panel: OwnerPanel | null) => void
  open: (affairId: string, tab: OwnerDocTab) => void
  close: (affairId: string, key: string) => void
  activate: (affairId: string, key: string) => void
  closeSource: (affairId: string, grantId: string) => void
}
const empty: View = { tabs: [], active: BOARD }
export const ownerView = (s: State, affairId: string) => s.views[affairId] ?? empty

export const useOwnerView = create<State>((set) => {
  const update = (affairId: string, fn: (v: View) => View) =>
    set((s) => ({ views: { ...s.views, [affairId]: fn(s.views[affairId] ?? empty) } }))
  return {
    allAffairsGeneration: null,
    setAllAffairsGeneration: (generation) => set({ allAffairsGeneration: generation }),
    views: {},
    section: null,
    showSection: (id, target) => set({ section: { id, target } }),
    panel: null,
    setPanel: (panel) => set({ panel }),
    open: (affairId, tab) =>
      update(affairId, (v) => {
        const key = tabKey(tab)
        const tabs = v.tabs.some((t) => tabKey(t) === key)
          ? v.tabs.map((t) => (tabKey(t) === key ? tab : t))
          : [...v.tabs, tab].slice(-12)
        return { tabs, active: key }
      }),
    close: (affairId, key) =>
      update(affairId, (v) => {
        const index = v.tabs.findIndex((t) => tabKey(t) === key)
        const tabs = v.tabs.filter((t) => tabKey(t) !== key)
        const neighbour = tabs[Math.min(index, tabs.length - 1)]
        return {
          tabs,
          active: v.active !== key ? v.active : neighbour ? tabKey(neighbour) : BOARD,
        }
      }),
    activate: (affairId, key) => update(affairId, (v) => ({ ...v, active: key })),
    closeSource: (affairId, grantId) =>
      update(affairId, (v) => {
        const tabs = v.tabs.filter((t) => t.kind !== 'source' || t.grantId !== grantId)
        return { tabs, active: tabs.some((t) => tabKey(t) === v.active) ? v.active : BOARD }
      }),
  }
})

/** Draft text and notices for the affair Tab. */
type Shared = {
  /** Unsent text for the Owner conversation, and the affair revision it was written against. */
  drafts: Record<string, { text: string; version?: number }>
  notices: Record<string, string>
  setDraft: (affairId: string, text: string, version?: number) => void
  setNotice: (affairId: string, notice: string) => void
}
export const useOwnerShared = create<Shared>((set) => ({
  drafts: {},
  notices: {},
  setDraft: (affairId, text, version) =>
    set((s) => ({ drafts: { ...s.drafts, [affairId]: { text, version } } })),
  setNotice: (affairId, notice) => set((s) => ({ notices: { ...s.notices, [affairId]: notice } })),
}))
