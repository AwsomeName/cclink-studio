import { remoteTopics } from './remote-commands'
import { useEffect } from 'react'
import { createStore, useStore } from 'zustand'
import type { ProjectRef } from '@shared/workspace-ref'
import type { TopicCommand, TopicFeature, TopicSnapshot } from '@shared/promotion-topics'
import { scheduledWritingId } from '@shared/promotion-writing'
import { selectScheduledWriting } from './writing-store'
import { isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { openPromotionPage } from './promotion-navigation'
import { takeTopicSource, topicSourceEvent, type TopicSource } from './asset-library'
import { createPromotionProjection, watchPromotionFiles } from './promotion-store'

export const topicViews = { daily: '今日自动出题', scheduled: '已排期主题', calendar: '排期日历' }
export function topicAssetLabel(feature?: TopicFeature) {
  if (!feature) return '目录不可用'
  return feature.metadataError ? '素材状态待核对' : feature.count + ' 份可用素材'
}
type TopicView = keyof typeof topicViews
type UI = {
  view: TopicView
  filter: string
  creating: boolean
  selected?: string
  message?: string
}
type State = UI & {
  source?: TopicSource
  data?: TopicSnapshot
  busy?: TopicCommand['type']
  error?: string
  change(patch: Partial<UI>): void
  open(patch: Partial<UI>): void
  run(command: TopicCommand): Promise<boolean>
  connect(): () => void
}

function createTopicStore(ref: ProjectRef, generation: number, ownerRevision: number) {
  let listeners = 0
  let cleanup: (() => void) | undefined
  let sequence = 0
  let pendingRead = false
  let backgroundRead = false
  const active = () => isWorkspaceTargetCurrent({ ref, generation, ownerRevision })
  return createStore<State>((set, get) => ({
    view: 'daily',
    filter: '',
    creating: false,
    change: (patch) =>
      set({
        message: undefined,
        ...(patch.filter !== undefined && patch.filter !== get().filter && { source: undefined }),
        ...patch,
      }),
    open: (patch) => {
      if (!active()) return
      get().change(patch)
      openPromotionPage(ref, 'topics')
    },
    run: async (command) => {
      if (!active()) return false
      // File events can arrive between pointerdown and click. Keep the editor live
      // during refresh. A write supersedes the read and returns its own full snapshot.
      if (get().busy || (backgroundRead && command.type === 'read')) {
        if (command.type === 'read') pendingRead = true
        return false
      }
      const request = ++sequence
      const source = get().source
      backgroundRead = command.type === 'read' && !!get().data
      set({
        busy: backgroundRead ? undefined : command.type,
        error: undefined,
        ...(command.type !== 'read' && { message: undefined }),
      })
      try {
        const response =
          ref.kind === 'remote'
            ? await remoteTopics(ref, command)
            : await window.cclinkStudio.promotionTopics.command(ref.path, command)
        if (!active() || request !== sequence || (get().source && source !== get().source))
          return false
        if (!response.ok) throw Error(response.message)
        const data = response.data
        const patch: Partial<State> = { data }
        if (!data.scheduled.some((t) => t.id === get().selected)) patch.selected = undefined
        if (command.type === 'adopt') {
          const item = data.scheduled.find((item) => item.id === command.id)
          patch.selected = item?.id
          patch.message = `已采纳并排入 ${item?.date}，可在已排期主题中改期。`
        }
        if (command.type === 'edit') patch.selected = command.id
        if (command.type === 'create') {
          patch.view = 'scheduled'
          if (command.topic.feature !== get().filter) {
            patch.filter = ''
            patch.source = undefined
          }
          patch.creating = false
          patch.selected = data.scheduled.at(-1)?.id
        }
        if (command.type === 'handoff') {
          if (data.draftTopicId !== command.id) throw Error('排期主题已变化，请刷新后重试。')
          selectScheduledWriting(ref, command.id)
        }
        set(patch)
        return true
      } catch (e) {
        if (active() && request === sequence)
          set({
            ...(command.type === 'read' && { data: undefined }),
            error: e instanceof Error ? e.message : String(e),
          })
        return false
      } finally {
        if (request === sequence) {
          backgroundRead = false
          set({ busy: undefined })
          if (pendingRead) {
            pendingRead = false
            void get().run({ type: 'read' })
          }
        }
      }
    },
    connect: () => {
      if (++listeners === 1) {
        const refresh = () => void get().run({ type: 'read' })
        // The sidebar and tab can mount before or after navigation. Consume the pending
        // activation once, never trust event.detail as a workspace or a folder.
        const receive = () => {
          if (!active()) return
          const source = takeTopicSource(ref)
          if (!source) return
          set({
            source,
            filter: source.featureId,
            view: 'daily',
            selected: undefined,
            creating: false,
            data: undefined,
            message: undefined,
          })
          return true
        }
        const onSource = () => {
          if (receive()) refresh()
        }
        window.addEventListener(topicSourceEvent, onSource)
        receive()
        const unwatch = watchPromotionFiles(ref, (changes) => {
          if (changes.has('assets') || changes.has('schedule')) refresh()
        })
        const off =
          ref.kind === 'remote'
            ? undefined
            : window.cclinkStudio.promotionTopics?.onChanged((path) => {
                if (path === ref.path) refresh()
              })
        // The view rolls over locally. Only ScheduledTaskService can trigger generation.
        let midnight: number
        const roll = () => {
          window.clearTimeout(midnight)
          refresh()
          midnight = window.setTimeout(roll, new Date().setHours(24, 0, 0, 0) - Date.now() + 100)
        }
        roll()
        window.addEventListener('focus', roll)
        cleanup = () => {
          off?.()
          unwatch()
          window.removeEventListener(topicSourceEvent, onSource)
          window.removeEventListener('focus', roll)
          window.clearTimeout(midnight)
          sequence++
          backgroundRead = false
          pendingRead = false
          set({ busy: undefined, creating: false })
        }
      }
      return () => {
        if (--listeners === 0) cleanup?.()
      }
    },
  }))
}

const useProjection = createPromotionProjection(createTopicStore)
export function useTopicPlan(ref: ProjectRef) {
  const { store, committing } = useProjection(ref)
  const state = useStore(store)
  useEffect(() => {
    if (!committing) return state.connect()
  }, [state.connect, committing])
  const { data, filter } = state
  const matches = (item: { feature: string | null }) => !filter || item.feature === filter
  return {
    ...state,
    feature: data?.features.find((item) => item.name === filter),
    candidates: data?.candidates.filter(matches) ?? [],
    scheduled: data?.scheduled.filter(matches) ?? [],
  }
}
// Writing must use the whole plan, even when S02 is filtered to one feature.
export function useWritingPlan(ref: ProjectRef) {
  const { data, open } = useTopicPlan(ref)
  const scheduled = new Map(data?.scheduled.map((t) => [scheduledWritingId(t.id), t]))
  return { scheduled, open }
}
export type TopicState = ReturnType<typeof useTopicPlan> & { data: TopicSnapshot }
