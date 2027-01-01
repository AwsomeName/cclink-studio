import { openPromotionPage, revealPromotionChat } from './promotion-navigation'
import { panelForStage } from './promotion-stages'
import type { DisplayDraft } from './remote-data'
import { remoteWriting } from './remote-commands'
import { useEffect } from 'react'
import { createStore, useStore } from 'zustand'
import { sameWorkspaceIdentity, type ProjectRef } from '@shared/workspace-ref'
import type { PromotionAsset } from '@shared/promotion-assets'
import {
  manuscriptPath,
  mediaLink,
  newNode,
  outlineMarkdown,
  parseOutline,
  platforms,
  scheduledWritingId,
  writingFiles,
  type Manuscript,
  type WritingCommand,
  type WritingIndex,
  type WritingMode,
  type WritingPacket,
  type WritingTabRef,
  type WritingTarget,
} from '@shared/promotion-writing'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore, isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { createPromotionProjection, watchPromotionFiles } from './promotion-store'
import type { Tab } from '../../types'

export const statusFilters = ['全部', '待写稿', '写作中', '已定稿'] as const
export function isVerifiedFinal(draft: DisplayDraft) {
  return !!draft.final && !draft.finalPending
}
export function draftStatus(draft: DisplayDraft) {
  return draft.finalPending ? '待核对' : draft.final ? '已定稿' : '写作中'
}
export function topicProgress(drafts: DisplayDraft[], planned: string[] = []) {
  const targets = new Set(planned)
  const relevant = targets.size
    ? drafts.filter((d) => targets.has(platforms[d.platformId].name))
    : drafts
  const total = targets.size || relevant.length
  const done = relevant.filter(isVerifiedFinal).length
  if (relevant.some((d) => d.finalPending)) return { total, done, status: '待核对' }
  return { total, done, status: !relevant.length ? '待写稿' : done === total ? '已定稿' : '写作中' }
}
export function writingTarget({ platformId, folder }: WritingTarget) {
  return { platformId, folder }
}
export function editWriting(
  tabId: string,
  mode: WritingMode,
  content: string,
  original: WritingPacket[WritingMode],
) {
  useTabStore.getState().updateWriting(tabId, (w) => ({
    ...w,
    [mode]:
      content === original.content ? undefined : { content, hash: w[mode]?.hash ?? original.hash },
  }))
}
export function writingOverview(ref: ProjectRef) {
  openPromotionPage(ref, 'drafts')
}
export function openManuscript(ref: ProjectRef, draft: Manuscript, title: string) {
  const ui = useUIStore.getState()
  ui.showPanel(panelForStage('drafts'))
  useTabStore.getState().openTab({
    type: 'promotion',
    promotionStage: 'drafts',
    title: platforms[draft.platformId].name + ' · ' + title,
    icon: '✎',
    workspaceRef: ref,
    writing: { ...writingTarget(draft), topicId: draft.topicId, mode: 'outline' },
  })
  revealPromotionChat(useTabStore.getState().activeTabId)
}
export interface Handoff {
  workspacePath: string
  platformId: WritingTarget['platformId']
  folderPath: string
}
export const handoffEvent = 'promotion:manuscript-ready'
interface WritingState {
  sourceAsset?: Pick<PromotionAsset, 'name' | 'revision' | 'outdated'> & { folder: string }
  clearSource: (expected?: WritingState['sourceAsset']) => void
  assetRevision: number
  index?: WritingIndex
  topicId?: string
  packet?: WritingPacket
  path?: string
  busy: boolean
  error?: string
  warning?: string
  handoff?: Handoff
  send: (draft: WritingTarget) => void
  node: number
  caret?: number
  point: (node: number, caret?: number) => void
  refresh: (writing?: WritingTabRef) => Promise<void>
  choose: (topicId: string) => void
  create: (
    command: Extract<WritingCommand, { action: 'create' | 'createTopic' }>,
  ) => Promise<boolean>
  insert: (tab: Tab, folder: string, asset: PromotionAsset) => Promise<boolean>
  save: (tab: Tab, finalize?: boolean) => Promise<boolean>
}
function createWriting(ref: ProjectRef, generation: number, ownerRevision: number) {
  const current = () => isWorkspaceTargetCurrent({ ref, generation, ownerRevision })
  const active = (tab: Tab) => current() && useTabStore.getState().activeTabId === tab.id
  const request = async (command: WritingCommand) => {
    if (!current()) throw Error('项目已切换')
    const result =
      ref.kind === 'remote'
        ? await remoteWriting(ref, command)
        : await window.cclinkStudio.fs.promotionWriting({
            workspacePath: ref.path,
            command,
          })
    if (!current()) throw Error('项目已切换')
    if (!result.success) throw Error(result.error.message)
    return result
  }
  let sequence = 0
  return createStore<WritingState>((set, get) => {
    // Ignore stale focus reads. A completed edit always belongs to its original Tab.
    const run = async (task: () => Promise<void>) => {
      if (!current() || get().busy) return false
      set({ busy: true, error: undefined })
      try {
        await task()
        return current()
      } catch (error) {
        if (current()) set({ error: error instanceof Error ? error.message : String(error) })
        return false
      } finally {
        set({ busy: false })
      }
    }
    const open = (draft: Manuscript) => {
      const topic = get().index?.topics.find((t) => t.id === draft.topicId)
      if (topic) openManuscript(ref, draft, topic.title)
    }
    return {
      busy: false,
      assetRevision: 0,
      clearSource: (expected) => {
        if (!expected || get().sourceAsset === expected) set({ sourceAsset: undefined })
      },
      node: 0,
      point: (node, caret) => set({ node, caret }),
      async refresh(writing) {
        if (!current()) return
        const ticket = ++sequence
        const path = writing && manuscriptPath(writing)
        if (writing && path !== get().path)
          set({ packet: undefined, path, node: 0, caret: undefined })
        if (writing) set({ topicId: writing.topicId, error: undefined })
        try {
          const { index, warning, packet, topicId } = await request(
            writing ? { action: 'open', target: writingTarget(writing) } : { action: 'scan' },
          )
          if (ticket !== sequence) return
          const selected = index.topics.find((t) => t.id === get().topicId)?.id ?? topicId
          const previous = get().path
          const invalidated =
            !writing &&
            previous &&
            index.drafts.some((d: DisplayDraft) => d.finalPending && manuscriptPath(d) === previous)
          const unavailable = writing && !packet
          set({
            index,
            warning: unavailable ? undefined : warning,
            topicId: selected,
            error: unavailable ? warning : undefined,
            ...(writing || invalidated ? { packet, path } : {}),
          })
        } catch (error) {
          if (ticket === sequence && current())
            set({
              index: undefined,
              packet: undefined,
              error: error instanceof Error ? error.message : String(error),
            })
        }
      },
      choose(topicId) {
        if (!current()) return
        set({ topicId })
        const draft = get().index?.drafts.find((d) => d.topicId === topicId)
        if (draft) open(draft)
        else {
          useUIStore.getState().showPanel(panelForStage('drafts'))
          writingOverview(ref)
        }
      },
      create: (command) =>
        run(async () => {
          const id = useTabStore.getState().activeTabId
          const result = await request(command)
          set({ index: result.index, warning: result.warning })
          if (id !== useTabStore.getState().activeTabId) return
          if (result.topicId && !result.target) get().choose(result.topicId)
          if (result.target) {
            const draft = result.index.drafts.find(
              (d) => manuscriptPath(d) === manuscriptPath(result.target!),
            )
            if (draft) open(draft)
          }
        }),
      insert: (tab, featureFolder, asset) =>
        run(async () => {
          const w = tab.writing
          const { node, caret, packet, path } = get()
          if (!w || !active(tab) || !packet || path !== manuscriptPath(w))
            throw Error('请先打开平台稿件')
          const original = packet[w.mode]
          const content = w[w.mode]?.content ?? original.content
          const outline = w.mode === 'outline' ? parseOutline(content) : undefined
          if (!outline && w.mode === 'outline') throw Error('请先检查大纲格式')
          const command = {
            action: 'insert',
            target: writingTarget(w),
            featureFolder,
            name: asset.name,
            revision: asset.revision,
            outdated: asset.outdated,
          } as const

          const insertedContent = (name: string) => {
            let next: string
            if (outline) {
              if (!outline.nodes.length) outline.nodes.push(newNode())
              const selected = outline.nodes[Math.min(node, outline.nodes.length - 1)]
              selected.assets.push(name)
              next = outlineMarkdown(outline)
            } else {
              const pos = caret ?? content.length
              next = content.slice(0, pos) + '\n' + mediaLink(name) + '\n' + content.slice(pos)
            }

            return next
          }
          if (ref.kind === 'remote') {
            if (tab.dirty) throw Error('请先保存大纲再插入素材')
            const result = await remoteWriting(ref, command, {
              mode: w.mode,
              content: insertedContent(asset.name),
              expectedHash: original.hash,
            })
            if (!current() || !result.success) return
            if (get().path === path) set({ packet: result.packet, index: result.index })
            return
          }
          const result = await request(command)
          if (!result.inserted || !result.packet) throw Error('未能复制素材')
          if (get().path === path) set({ packet: result.packet })
          set({ index: result.index })
          const next = insertedContent(result.inserted)
          editWriting(tab.id, w.mode, next, original)
          if (w.mode === 'body' && active(tab))
            set({ caret: (caret ?? content.length) + next.length - content.length })
        }),
      save: (tab, finalize) =>
        run(async () => {
          const w = tab.writing
          let packet = get().packet
          if (!w || !packet || !active(tab) || get().path !== manuscriptPath(w))
            throw Error('稿件已切换')
          const target = writingTarget(w)
          const expected = { body: packet.body.hash, outline: packet.outline.hash }
          for (const mode of ['outline', 'body'] as const) {
            const edit = w[mode]
            if (edit && edit.hash !== packet[mode].hash && edit.content !== packet[mode].content)
              throw Error(writingFiles[mode] + ' 已在外部修改，请核对后再保存')
          }
          for (const mode of ['outline', 'body'] as const) {
            const edit = w[mode]
            if (!edit) continue
            if (edit.content !== packet[mode].content) {
              const result = await request({
                action: 'save',
                mode,
                target,
                content: edit.content,
                expectedHash: edit.hash,
              })
              if (!result.packet) throw Error('保存结果不完整')
              packet = result.packet
              expected[mode] = packet[mode].hash
              set({ index: result.index, ...(get().path === manuscriptPath(w) ? { packet } : {}) })
            }
            useTabStore
              .getState()
              .updateWriting(tab.id, (latest) =>
                latest[mode] === edit ? { ...latest, [mode]: undefined } : latest,
              )
          }
          if (!finalize || !active(tab)) return
          const result = await request({
            action: 'finalize',
            target,
            expected,
          })
          set({ index: result.index })
          if (!active(tab)) return
          get().send(w)
        }),
      send: (draft) => {
        if (!current()) return
        const handoff = {
          workspacePath: ref.path,
          platformId: draft.platformId,
          folderPath: manuscriptPath(draft),
        }
        set({ handoff })
        const ui = useUIStore.getState()
        ui.showPanel(panelForStage('publish'))
        window.dispatchEvent(new CustomEvent(handoffEvent, { detail: handoff }))
      },
    }
  })
}

const useProjection = createPromotionProjection(createWriting)

export function selectWritingAsset(
  ref: ProjectRef,
  folder: string,
  { name, revision, outdated }: PromotionAsset,
) {
  useProjection.getStore(ref).setState({ sourceAsset: { folder, name, revision, outdated } })
  useUIStore.getState().showPanel(panelForStage('drafts'))
  writingOverview(ref)
}

export function selectScheduledWriting(ref: ProjectRef, id: string) {
  const state = useProjection.getStore(ref).getState()
  state.clearSource()
  state.choose(scheduledWritingId(id))
}

export function getWritingSave(tab: Tab) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    !tab.writing ||
    ref.kind === 'global' ||
    !tab.workspaceRef ||
    !sameWorkspaceIdentity(tab.workspaceRef, ref)
  )
    return
  const state = useProjection.getStore(ref).getState()
  if (state?.busy || !state?.packet || state.path !== manuscriptPath(tab.writing)) return
  return async () => {
    // Saving disables the fieldset. Restore the caret only if focus hasn't moved elsewhere.
    const field = document.activeElement
    if (
      !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) ||
      field.closest<HTMLElement>('[data-writing-tab-id]')?.dataset.writingTabId !== tab.id
    )
      return state.save(tab)
    const { selectionStart, selectionEnd, selectionDirection } = field
    const saved = await state.save(tab)
    if (field.isConnected && document.activeElement === document.body) {
      field.focus({ preventScroll: true })
      field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined)
    }
    return saved
  }
}
export function useWriting(ref: ProjectRef) {
  return useStore(useProjection(ref).store)
}
export function useWritingIndex(ref: ProjectRef) {
  const state = useWriting(ref)
  const committing = useWorkspaceStore((s) => s.committing)
  const { refresh } = state
  useEffect(() => {
    if (committing) return
    const active = () => useTabStore.getState().getActiveTab()?.writing
    void refresh(active())
    const store = useProjection.getStore(ref)
    return watchPromotionFiles(ref, (changes) => {
      if (changes.has('assets')) store.setState((s) => ({ assetRevision: s.assetRevision + 1 }))
      if (changes.has('schedule') || changes.has('writing')) void refresh(active())
    })
  }, [committing, refresh, ref])
  return state
}
