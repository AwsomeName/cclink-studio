import { useBoundTab } from '../agent-conversations/bound-tab-context'
import { revealChatLayout, showBoundChat } from '../agent-conversations/project-conversations'
import { confirmTrashDrafts } from '../../utils/confirm-trash-drafts'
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
type Draft = { file: LibraryFile; content: string; expectedHash: string }
type LibraryState = {
  library?: PromotionLibrary
  file?: LibraryFile
  missing: LibraryFile[]
  busy: boolean
  writingPath?: string
  scanning: boolean
  refreshId: number
  scanError?: string
  error?: string
  drafts: Map<string, Draft>
  edit: (path: string, draft?: Draft) => void
  run: (command: Command, automatic?: boolean) => Promise<boolean>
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
  let tail = Promise.resolve(true)
  let scanQueued = false
  let selection = 0
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
  return createStore<LibraryState>((set, get) => ({
    drafts: retainedEdits.get(key)?.drafts ?? new Map(),
    missing: [],
    busy: false,
    scanning: false,
    refreshId: 0,
    observe() {
      if (++observers === 1) {
        const refresh = () => void get().run({ action: 'scan' }, true)
        stop = watchPromotionFiles(ref, (changes) => {
          if (changes.has('assets')) refresh()
        })
        refresh()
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
      const { missing, file, library } = get()
      if (!draft && missing.some((f) => f.path === path)) {
        const remaining = missing.filter((f) => f.path !== path)
        set({
          drafts,
          missing: remaining,
          file: file?.path === path ? (library?.files?.[0] ?? remaining[0]) : file,
        })
      } else set({ drafts })
    },
    run(command, automatic = false) {
      if (!current() || (ref.kind === 'remote' && command.action !== 'scan'))
        return Promise.resolve(false)
      // Only coalesce waiting watcher scans. Events during an in-flight scan need a fresh read.
      if (automatic && scanQueued) return tail
      if (automatic) scanQueued = true
      const previousSelection = selection
      const target = get().file
      const path =
        (command.action === 'save' || command.action === 'trash') &&
        target?.folder === command.folder &&
        target.name === (command.name ?? FEATURE_DOCUMENT)
          ? target.path
          : undefined
      const execute = async () => {
        if (automatic) scanQueued = false
        if (!current()) return false
        let imported: string | undefined
        if (command.action !== 'scan') {
          const draft = path ? get().drafts.get(path) : undefined
          set({ busy: true, writingPath: path, error: undefined })
          try {
            if (command.action === 'trash' && draft) {
              const choice = await confirmTrashDrafts([draft.file.path], false)
              if (choice !== 'discard' || !current()) return false
              if (get().drafts.get(draft.file.path) !== draft)
                throw Error('草稿已变化，请重新确认删除')
            }
            const result = await request(command)
            if (!current()) return false
            imported = result.importedPaths?.[0]
            if (path && draft && get().drafts.get(path) === draft) {
              if (result.trashed) get().edit(path)
              else if (command.action === 'save' && draft.expectedHash === command.expectedHash) {
                if (draft.content === command.content) get().edit(path)
                else if (result.savedHash) {
                  // Keystrokes while waiting for a scan belong on top of the saved snapshot.
                  get().edit(path, { ...draft, expectedHash: result.savedHash })
                  if (get().file?.path === path) set((s) => ({ refreshId: s.refreshId + 1 }))
                }
              }
            }
            set({ error: result.warnings.join('\n') })
          } catch (error) {
            if (current()) set({ error: message(error) })
            return false
          } finally {
            set({ busy: false, writingPath: undefined })
          }
        }
        set({ scanning: true })
        try {
          const result = await request({ action: 'scan', includeFiles: true })
          if (!current()) return false
          const library = result.library
          if (!library) throw Error('素材库扫描结果缺失，请刷新重试。')
          const files = library.files ?? []
          const { file, drafts, refreshId } = get()
          const present = new Set(files.map((f) => f.path))
          const missing = Array.from(drafts.values(), (d) => d.file).filter(
            (f) => !present.has(f.path),
          )
          let preferred = file?.path ?? retainedEdits.get(key)?.path
          if (selection === previousSelection) {
            if (command.action === 'create')
              preferred = files.find(
                (f) =>
                  f.folder.normalize() === command.folder.normalize() &&
                  f.name === FEATURE_DOCUMENT,
              )?.path
            if (imported) preferred = imported
          }
          // Remote marks can keep their original revision. Without an mtime, re-read
          // text on refresh even if its byte count did not change.
          const unversionedText =
            ref.kind === 'remote' &&
            file?.lastModified === undefined &&
            (file?.kind === 'text' || file?.kind === 'markdown')
          set({
            library,
            missing,
            file:
              files.find((f) => f.path === preferred) ??
              missing.find((f) => f.path === preferred) ??
              files[0] ??
              missing[0],
            scanError: result.warnings.join('\n'),
            refreshId:
              unversionedText || (!automatic && command.action === 'scan')
                ? refreshId + 1
                : refreshId,
          })
          return true
        } catch (error) {
          if (current()) set({ scanError: message(error) })
          return false
        } finally {
          set({ scanning: false })
        }
      }
      tail = tail.then(execute, execute)
      return tail
    },
    select(file) {
      if (!current()) return
      selection++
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
        if (useTabStore.getState().getActiveTab()?.promotionStage !== 'assets') activateAssets(ref)
        await get().run({ action: 'import', folder, paths: choice.filePaths })
      } catch (error) {
        if (current()) set({ error: message(error) })
      }
    },
  }))
}
export const assetProjection = createPromotionProjection(createLibrary)
export function useAssetLibraryStore(ref: ProjectRef) {
  const { store, committing } = assetProjection(ref)
  useEffect(() => {
    if (!committing) return store.getState().observe()
  }, [store, committing])
  return store
}
export function useAssetLibrary(ref: ProjectRef) {
  return useStore(useAssetLibraryStore(ref))
}
