import { useBoundTab } from '../agent-conversations/bound-tab-context'
import { revealChatLayout, showBoundChat } from '../agent-conversations/project-conversations'
import { remoteAssets } from './remote-commands'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { promotionKey, watchPromotionFiles } from './promotion-store'
import { useEffect } from 'react'
import { createStore, useStore } from 'zustand'
import type { ProjectRef } from '@shared/workspace-ref'
import {
  FEATURE_DOCUMENT,
  ASSET_LIBRARY,
  type LibraryFile,
  type PromotionAssetsInput,
  type PromotionLibrary,
} from '@shared/promotion-assets'
import { MAX_PASTE_FILES } from '@shared/local-open'
import { useWorkspaceStore, isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import { useTabStore } from '../../stores/tab-store'
import { getWorkspaceOwnerRevision } from '../../utils/workspace-state'
import { createPromotionProjection } from './promotion-store'
import { panelForStage, promotionPage, type PromotionStage } from './promotion-stages'

type Command = PromotionAssetsInput['command']
type Draft = { content: string; expectedHash: string }
type LibraryState = {
  library?: PromotionLibrary
  file?: LibraryFile
  busy: boolean
  error?: string
  drafts: Map<string, Draft>
  edit: (path: string, draft?: Draft) => void
  run: (command: Command) => Promise<boolean>
  select: (file: LibraryFile) => void
  pick: (folder?: string, defaultPath?: string) => Promise<void>
  observe: () => () => void
}
export const filters = {
  image: '效果图',
  gif: '动图',
  video: '视频',
  audio: '音频',
  markdown: 'Markdown',
  text: '文本',
  pdf: 'PDF',
  other: '其他',
} as const

export function openPromotionPage(workspaceRef: ProjectRef, stage: PromotionStage) {
  const page = promotionPage(stage)
  if (page)
    useTabStore.getState().openTab({
      type: 'promotion',
      promotionStage: page.id,
      workspaceRef,
      title: stage === 'assets' ? page.name : page.label,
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
  ui.showPanel(panelForStage('topics'))
  openPromotionPage(ref, 'topics')
  window.dispatchEvent(new CustomEvent(topicSourceEvent, { detail: source }))
}

// Keep only unsaved edits in renderer memory. A new activation must rescan the disk
// and compare it with the draft's original hash, never reuse an old IPC result.
const retainedEdits = new Map<string, { path: string; drafts: Map<string, Draft> }>()

// Explicit navigation only. Restoring a tab or selecting another file must not steal chat.
export function revealAssetsChat(tabId: string | null) {
  const tab = useTabStore.getState().getActiveTab()
  if (tab?.id !== tabId || tab.type !== 'promotion' || tab.promotionStage !== 'assets') return
  revealChatLayout()
  showBoundChat()
  const binding = useBoundTab.getState()
  if (binding?.tabId === tabId && binding.phase === 'left' && binding.current()) binding.retry()
}

export function activateAssets(ref: ProjectRef) {
  useUIStore.getState().showPanel('promotion-assets', 'user')
  openPromotionPage(ref, 'assets')
  revealAssetsChat(useTabStore.getState().activeTabId)
}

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
  let observers = 0
  let stop: (() => void) | undefined
  let pending = false
  return createStore<LibraryState>((set, get) => ({
    drafts: retainedEdits.get(key)?.drafts ?? new Map(),
    busy: false,
    observe() {
      if (++observers === 1) {
        stop = watchPromotionFiles(ref, (changes) => {
          if (!changes.has('assets')) return
          if (get().busy) pending = true
          else void get().run({ action: 'scan' })
        })
        void get().run({ action: 'scan' })
      }
      return () => {
        observers--
        if (!observers) stop?.()
      }
    },
    edit(path, draft) {
      if (!current() || ref.kind !== 'local') return
      const drafts = new Map(get().drafts)
      if (draft) drafts.set(path, draft)
      else drafts.delete(path)
      if (drafts.size)
        retainedEdits.set(key, { path: draft ? path : drafts.keys().next().value!, drafts })
      else retainedEdits.delete(key)
      set({ drafts })
    },
    async run(command) {
      if (!current() || get().busy || (ref.kind === 'remote' && command.action !== 'scan'))
        return false
      set({ busy: true, error: undefined })
      try {
        const warnings: string[] = []
        const before = get().file
        if (command.action !== 'scan') {
          const result = await request(command)
          if (!current()) return false
          warnings.push(...result.warnings)
          if (command.action === 'save' && before) get().edit(before.path)
        }
        const result = await request({ action: 'scan', includeFiles: true })
        if (!current()) return false
        const library = result.library
        if (!library) throw Error('素材库扫描结果缺失，请刷新重试。')
        const files = library.files ?? []
        const { file, library: previous } = get()
        let preferred = file?.path ?? retainedEdits.get(key)?.path
        if (file === before) {
          if (command.action === 'create')
            preferred = files.find(
              (f) =>
                f.folder.normalize() === command.folder.normalize() && f.name === FEATURE_DOCUMENT,
            )?.path
          if (command.action === 'import') {
            const known = new Set(previous?.files?.map((f) => f.path))
            preferred =
              files.find((f) => f.folder === command.folder && !known.has(f.path))?.path ??
              preferred
          }
        }
        // Never discard a draft on an unreadable scan or a transient atomic rename.
        if (
          command.action === 'trash' &&
          before &&
          !files.some((f) => f.path === before.path) &&
          !library.unreadableFolders?.includes(before.folder)
        )
          get().edit(before.path)
        set({
          library,
          file: files.find((f) => f.path === preferred) ?? files[0],
          error: [...warnings, ...result.warnings].join('\n'),
        })
        return true
      } catch (error) {
        if (current()) set({ error: error instanceof Error ? error.message : String(error) })
        return false
      } finally {
        set({ busy: false })
        if (pending && observers) {
          pending = false
          void get().run({ action: 'scan' })
        }
      }
    },
    select(file) {
      if (!current()) return
      set({ file })
      if (useTabStore.getState().getActiveTab()?.promotionStage !== 'assets') activateAssets(ref)
    },
    async pick(folder = '', defaultPath) {
      if (ref.kind !== 'local' || !current() || get().busy) return
      try {
        const choice = await window.cclinkStudio.dialog.showOpenDialog({
          title: '选择导入到 ' + (folder || ASSET_LIBRARY) + ' 的文件',
          multiSelections: true,
          defaultPath,
        })
        if (!current() || choice.canceled || !choice.filePaths.length) return
        if (choice.filePaths.length > MAX_PASTE_FILES)
          throw Error(`一次最多添加 ${MAX_PASTE_FILES} 个文件`)
        activateAssets(ref)
        await get().run({ action: 'import', folder, paths: choice.filePaths })
      } catch (error) {
        if (current()) set({ error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))
}
export const assetProjection = createPromotionProjection(createLibrary)
export function useAssetLibrary(ref: ProjectRef) {
  const { store, committing } = assetProjection(ref)
  const state = useStore(store)
  useEffect(() => {
    if (!committing) return store.getState().observe()
  }, [store, committing])
  return state
}
