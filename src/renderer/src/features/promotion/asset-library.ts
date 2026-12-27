import { useEffect } from 'react'
import { createStore, useStore } from 'zustand'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import {
  ASSET_EXTENSIONS,
  ASSET_LIBRARY,
  type AssetKind,
  type PromotionAssetsInput,
  type PromotionLibrary,
} from '@shared/promotion-assets'
import { MAX_PASTE_FILES } from '@shared/local-open'
import { useWorkspaceStore, isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import { useTabStore } from '../../stores/tab-store'
import { promotionPage, type PromotionStage } from './promotion-stages'

type Filter = AssetKind | 'all' | 'doc'
type Command = PromotionAssetsInput['command']
type Draft = { content: string; expectedHash: string | null }
type LibraryState = {
  library?: PromotionLibrary
  busy: boolean
  error?: string
  filter: Filter
  drafts: Map<string, Draft>
  edit: (folder: string, draft?: Draft) => void
  run: (command: Command) => Promise<boolean>
  select: (folder: string, filter?: Filter) => void
  pick: (folder: string) => Promise<void>
}

export const filters = {
  all: '全部',
  image: '效果图',
  gif: '动图',
  video: '视频',
  doc: '说明文档',
} as const

export function openPromotionPage(workspaceRef: LocalWorkspaceRef, stage: PromotionStage) {
  const page = promotionPage(stage)
  if (page)
    useTabStore.getState().openTab({
      type: 'promotion',
      promotionStage: page.id,
      workspaceRef,
      title: page.label,
      icon: '◉',
    })
}

// The receiver can mount after stage navigation. Keep only the source identity for this activation.
export const topicSourceEvent = 'promotion:topic-source'
export type TopicSource = { workspacePath: string; featureId: string; relativePath: string }
const pendingSources = new WeakMap<LocalWorkspaceRef, { generation: number; source: TopicSource }>()
export function takeTopicSource(ref: LocalWorkspaceRef) {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind !== 'local' || active.path !== ref.path) return
  const pending = pendingSources.get(active)
  pendingSources.delete(active)
  return pending && isWorkspaceTargetCurrent({ ref, generation: pending.generation })
    ? pending.source
    : undefined
}
export function goToTopics(ref: LocalWorkspaceRef, featureId: string) {
  const { generation } = useWorkspaceStore.getState()
  if (!isWorkspaceTargetCurrent({ ref, generation })) return
  const source = {
    workspacePath: ref.path,
    featureId,
    relativePath: ASSET_LIBRARY + '/' + featureId,
  }
  pendingSources.set(ref, { generation, source })
  const ui = useUIStore.getState()
  ui.showPanel('promotion')
  ui.setPromotionStage('topics')
  openPromotionPage(ref, 'topics')
  window.dispatchEvent(new CustomEvent(topicSourceEvent, { detail: source }))
}

function createLibrary(ref: LocalWorkspaceRef, generation: number) {
  const current = () => isWorkspaceTargetCurrent({ ref, generation })
  const request = async (command: Command) => {
    const result = await window.cclinkStudio.fs.promotionAssets({
      workspacePath: ref.path,
      command,
    })
    if (!result.success) throw Error(result.error.message)
    return result
  }
  return createStore<LibraryState>((set, get) => ({
    drafts: new Map(),
    filter: 'all',
    busy: false,
    edit(folder, draft) {
      const drafts = new Map(get().drafts)
      if (draft) drafts.set(folder, draft)
      else drafts.delete(folder)
      set({ drafts })
    },
    async run(command) {
      if (get().busy || !current()) return false
      set({ busy: true, error: undefined })
      try {
        const warnings: string[] = []
        if (command.action !== 'scan') {
          const result = await request(command)
          if (!current()) return false
          warnings.push(...result.warnings)
          if (command.action === 'save') get().edit(command.folder)
          if (command.action === 'create' || command.action === 'import') set({ filter: 'all' })
        }
        const result = await request({ action: 'scan', folder: command.folder })
        if (!current()) return false
        set({ library: result.library, error: [...warnings, ...result.warnings].join('\n') })
        if (command.action === 'create') openPromotionPage(ref, 'assets')
        return true
      } catch (error) {
        if (current()) set({ error: error instanceof Error ? error.message : String(error) })
        return false
      } finally {
        set({ busy: false })
      }
    },
    select(folder, filter = 'all') {
      if (get().busy || !current()) return
      set({ filter })
      if (get().library?.selected?.folder !== folder) void get().run({ action: 'scan', folder })
      openPromotionPage(ref, 'assets')
    },
    async pick(folder) {
      try {
        const choice = await window.cclinkStudio.dialog.showOpenDialog({
          title: '添加素材到 ' + folder,
          multiSelections: true,
          filters: [
            { name: '效果图、动图和视频', extensions: Object.values(ASSET_EXTENSIONS).flat() },
          ],
        })
        if (!current() || choice.canceled || !choice.filePaths.length) return
        if (choice.filePaths.length > MAX_PASTE_FILES)
          throw Error(`一次最多添加 ${MAX_PASTE_FILES} 个文件`)
        await get().run({ action: 'import', folder, paths: choice.filePaths })
      } catch (error) {
        if (current()) set({ error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))
}

// Sidebar and tab mount independently. Share one projection and drafts per workspace activation.
const libraries = new WeakMap<
  LocalWorkspaceRef,
  { generation: number; store: ReturnType<typeof createLibrary> }
>()
export function useAssetLibrary(ref: LocalWorkspaceRef) {
  const generation = useWorkspaceStore((s) => s.generation)
  const committing = useWorkspaceStore((s) => s.committing)
  let entry = libraries.get(ref)
  if (!entry || entry.generation !== generation) {
    entry = { generation, store: createLibrary(ref, generation) }
    libraries.set(ref, entry)
  }
  const { store } = entry
  const state = useStore(store)
  useEffect(() => {
    if (!committing) {
      const { run, library } = store.getState()
      void run({ action: 'scan', folder: library?.selected?.folder })
    }
  }, [store, committing])
  return state
}
