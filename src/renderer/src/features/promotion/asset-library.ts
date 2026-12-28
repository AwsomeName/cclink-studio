import { remoteAssets } from './remote-commands'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { promotionKey, watchPromotionFiles } from './promotion-store'
import { useEffect } from 'react'
import { createStore, useStore } from 'zustand'
import type { ProjectRef } from '@shared/workspace-ref'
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
import { getWorkspaceOwnerRevision } from '../../utils/workspace-state'
import { createPromotionProjection } from './promotion-store'
import { promotionPage, type PromotionStage } from './promotion-stages'

type Filter = AssetKind | 'all' | 'doc'
type Command = PromotionAssetsInput['command']
type Draft = { content: string; expectedHash: string | null }
type LibraryState = {
  library?: PromotionLibrary
  busy: boolean
  error?: string
  filter: Filter
  preview?: string
  showPreview: (name?: string) => void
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

export function openPromotionPage(workspaceRef: ProjectRef, stage: PromotionStage) {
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
const pendingSources = new WeakMap<
  ProjectRef,
  { generation: number; ownerRevision: number; source: TopicSource }
>()
export function takeTopicSource(ref: ProjectRef) {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind === 'global' || !sameWorkspaceIdentity(active, ref)) return
  const pending = pendingSources.get(active)
  pendingSources.delete(active)
  return pending &&
    isWorkspaceTargetCurrent({
      ref,
      generation: pending.generation,
      ownerRevision: pending.ownerRevision,
    })
    ? pending.source
    : undefined
}
export function goToTopics(ref: ProjectRef, featureId: string) {
  const { generation, activeWorkspaceRef } = useWorkspaceStore.getState()
  const ownerRevision = getWorkspaceOwnerRevision()
  if (
    activeWorkspaceRef.kind === 'global' ||
    !isWorkspaceTargetCurrent({ ref, generation, ownerRevision })
  )
    return
  const source = {
    workspacePath: ref.path,
    featureId,
    relativePath: ASSET_LIBRARY + '/' + featureId,
  }
  pendingSources.set(activeWorkspaceRef, { generation, ownerRevision, source })
  const ui = useUIStore.getState()
  ui.showPanel('promotion')
  ui.setPromotionStage('topics')
  openPromotionPage(ref, 'topics')
  window.dispatchEvent(new CustomEvent(topicSourceEvent, { detail: source }))
}

// Keep only unsaved edits in renderer memory. A new activation must rescan the disk
// and compare it with the draft's original hash, never reuse an old IPC result.
const retainedEdits = new Map<string, { folder?: string; drafts: Map<string, Draft> }>()

function createLibrary(
  ref: ProjectRef,
  generation: number,
  ownerRevision: number,
  ownerKey: string | null,
) {
  const key = JSON.stringify([ownerKey, promotionKey(ref)])
  const current = () => isWorkspaceTargetCurrent({ ref, generation, ownerRevision })
  const request = async (command: Command) => {
    const result =
      ref.kind === 'remote'
        ? await remoteAssets(ref, command)
        : await window.cclinkStudio.fs.promotionAssets({
            workspacePath: ref.path,
            command,
          })
    if (!result.success) throw Error(result.error.message)
    return result
  }
  return createStore<LibraryState>((set, get) => ({
    drafts: retainedEdits.get(key)?.drafts ?? new Map(),
    filter: 'all',
    showPreview(name) {
      if (!current()) return
      set({ preview: name })
    },
    busy: false,
    edit(folder, draft) {
      if (!current()) return
      const drafts = new Map(get().drafts)
      if (draft) drafts.set(folder, draft)
      else drafts.delete(folder)
      if (drafts.size) retainedEdits.set(key, { folder, drafts })
      else retainedEdits.delete(key)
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
          if (command.action === 'create' || command.action === 'import')
            set({ filter: 'all', preview: undefined })
        }
        const folder = command.folder ?? retainedEdits.get(key)?.folder
        const result = await request({ action: 'scan', folder })
        if (!current()) return false
        const library = result.library
        if (!library) throw Error('素材库扫描结果缺失，请刷新重试。')
        // A listed but unreadable directory may still have a draft. Only prune confirmed absences.
        let drafts = get().drafts
        if (drafts.size) {
          const present = new Set(library.folders.map((item) => item.name))
          for (const name of library.unreadableFolders ?? []) present.add(name)
          drafts = new Map([...drafts].filter(([name]) => present.has(name)))
          if (drafts.size)
            retainedEdits.set(key, {
              folder: library.selected?.folder ?? drafts.keys().next().value,
              drafts,
            })
          else retainedEdits.delete(key)
        }
        set({ library, drafts, error: [...warnings, ...result.warnings].join('\n') })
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
      set({ filter, preview: undefined })
      if (get().library?.selected?.folder !== folder) void get().run({ action: 'scan', folder })
      openPromotionPage(ref, 'assets')
    },
    async pick(folder) {
      if (ref.kind === 'remote') return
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

const useProjection = createPromotionProjection(createLibrary)
export function useAssetLibrary(ref: ProjectRef) {
  const { store, committing } = useProjection(ref)
  const state = useStore(store)
  useEffect(() => {
    if (!committing) {
      const refresh = () => {
        const { run, library } = store.getState()
        void run({ action: 'scan', folder: library?.selected?.folder })
      }
      refresh()
      if (ref.kind === 'remote') return watchPromotionFiles(ref, refresh)
    }
  }, [store, committing, ref])
  return state
}
