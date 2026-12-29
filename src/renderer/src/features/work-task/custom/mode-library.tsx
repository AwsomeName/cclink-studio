import { promotionStages } from '../../promotion/promotion-stages'
import { useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { create } from 'zustand'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import { modeRules, type ModeRules } from '@shared/work-task/custom-review'
import { useTabStore, useUIStore, useWorkspaceStore } from '../../../stores'
import { IconList } from '../../../components/common/Icons'
import { openWorkTaskTab } from '../work-task-actions'
import { useToastStore } from '../../../components/common/Toast'

const library = z.array(
  z
    .strictObject({
      id: z.uuid(),
      versions: z.array(modeRules).min(1),
      active: z.number().int().nonnegative(),
      parents: z.array(z.number().int().nonnegative()).optional(),
    })
    .refine(
      (m) =>
        m.active <= m.versions.length &&
        (!m.parents ||
          (m.parents.length === m.versions.length && m.parents.every((parent, i) => parent <= i))),
    ),
)
export type Recipe = z.infer<typeof library>[number]
const prefix = 'studio.review.v1:'
const key = (root: string) => prefix + JSON.stringify([root, 'modes'])
const changed = 'studio-review-changed'
function subscribe(fn: () => void) {
  window.addEventListener(changed, fn)
  window.addEventListener('storage', fn)
  return () => {
    window.removeEventListener(changed, fn)
    window.removeEventListener('storage', fn)
  }
}
function storedLibrary(root: string) {
  try {
    return localStorage.getItem(key(root))
  } catch {
    return null
  }
}
export function useLibrary(root: string | null) {
  const text = useSyncExternalStore(subscribe, () => (root ? storedLibrary(root) : null))
  return useMemo(() => {
    try {
      return library.parse(JSON.parse(text ?? '[]'))
    } catch {
      return []
    }
  }, [text])
}
export function updateRecipe(
  root: string,
  previous: Recipe | undefined,
  id: string,
  change: ModeRules | number,
  pinOnCreate = true,
) {
  const entries = library.parse(JSON.parse(localStorage.getItem(key(root)) ?? '[]'))
  const now = entries.find((r) => r.id === id)
  if (JSON.stringify(now) !== JSON.stringify(previous)) throw Error('能力已更新，请重新核对')
  const versions = now?.versions ?? []
  const parents = now?.parents ?? versions.map((_, index) => index)
  if (typeof change !== 'number') {
    if (JSON.stringify(versions[(now?.active ?? 0) - 1]) === JSON.stringify(change))
      throw Error('规则没有变化')
    if (
      (!versions.some((v) => v.name === change.name) &&
        [
          '写作',
          '视频创作',
          '文章发布',
          ...promotionStages.map((s) => s.name),
          '结构设计',
          '首页',
          '前端',
          '后端',
          '应用',
          '后台',
          '进度',
          '交办',
          'Bot',
          '文件',
          '浏览器',
          '能力',
          '更多',
          '全部',
          '新建能力',
          '刷新',
          '同步',
          '设置',
          '会话',
          '终端',
          '终端记录',
          '网站与账号',
          '定时任务',
          '数据源',
          '硬件生产',
        ].includes(change.name)) ||
      entries.some((e) => e.id !== id && e.versions.some((v) => v.name === change.name))
    )
      throw Error('能力名称已使用，请换一个名称')
    parents.push(now?.active ?? 0)
    versions.push(change)
  }
  const recipe = {
    id,
    versions,
    parents,
    active: typeof change === 'number' ? change : versions.length,
  }
  const next = now ? entries.map((e) => (e.id === id ? recipe : e)) : [...entries, recipe]
  localStorage.setItem(key(root), JSON.stringify(library.parse(next)))
  // Both creation paths record the initial pin once. Later rule edits preserve the layout.
  if (!now && inRoot(root)) useUIStore.getState().pinCapability('custom:' + id, pinOnCreate)
  window.dispatchEvent(new Event(changed))
  return recipe
}
export const memoryKey = (root: string, kind: string, id: string) =>
  prefix + JSON.stringify([root, kind, id])
export const useReviewPanels = create<{
  left: HTMLDivElement | null
  right: HTMLDivElement | null
  recipeId?: string
  owner?: string
  returnToWork?: () => void
  name?: string
}>(() => ({ left: null, right: null }))
export const attachLeft = (left: HTMLDivElement | null) => useReviewPanels.setState({ left })
export const attachRight = (right: HTMLDivElement | null) => useReviewPanels.setState({ right })
export function revealReview() {
  const ui = useUIStore.getState()
  ui.showPanel('custom-work')
  ui.setAgentContentMode('chat')
  ui.setAgentPanelMode('right', 'user')
}
export function inRoot(root: string) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  return ref.kind === 'local' && ref.path === root
}
// A slow list() must not reopen a mode after a newer navigation.
let resumeGeneration = 0
export function openSetup(id?: string, form = false) {
  resumeGeneration++
  const tabs = useTabStore.getState()
  const existing = tabs.tabs.find(
    (t) =>
      t.workTaskDraft?.kind === 'custom' &&
      t.workTaskDraft.recipeId === id &&
      !!t.workTaskDraft.newReview === form,
  )
  revealReview()
  if (existing) {
    if (form && existing.id === useReviewPanels.getState().owner)
      useReviewPanels.getState().returnToWork?.()
    tabs.activateTab(existing.id)
    return
  }
  tabs.openTab({
    type: 'work-task',
    title: form ? '新建任务' : id ? '定制能力' : '新建能力',
    icon: '◇',
    forceNew: true,
    workTaskDraft: { kind: 'custom', recipeId: id, newReview: form, resources: [] },
  })
}
export async function resume(root: string, m: Recipe) {
  if (!inRoot(root)) return
  const request = ++resumeGeneration
  let navigated = false
  const stopPanel = useUIStore.subscribe((next, prev) => {
    if (next.activePanel !== prev.activePanel || next.sidebarVisible !== prev.sidebarVisible)
      navigated = true
  })
  const stopTab = useTabStore.subscribe((next, prev) => {
    if (next.activeTabId !== prev.activeTabId) navigated = true
  })
  const stopWorkspace = useWorkspaceStore.subscribe(() => {
    if (!inRoot(root)) navigated = true
  })
  const current = () => !navigated && request === resumeGeneration && inRoot(root)
  let job: WorkTaskListItemDto | undefined
  try {
    const result = await window.cclinkStudio.workTask.list()
    if (!current()) return
    if (!result.success) return useToastStore.getState().show(result.error, 'error')
    const last = localStorage.getItem(memoryKey(root, 'last', m.id))
    const jobs = result.data.filter((t) => t.customMode?.id === m.id)
    job = jobs.find((t) => t.id === last) ?? jobs.at(-1)
  } catch (error) {
    if (current())
      useToastStore
        .getState()
        .show(error instanceof Error ? error.message : '读取任务失败，请重试', 'error')
    return
  } finally {
    stopPanel()
    stopTab()
    stopWorkspace()
  }
  if (!job) return openSetup(m.id, !!m.active)
  revealReview()
  const panel = useReviewPanels.getState()
  if (
    panel.owner &&
    useTabStore.getState().tabs.some((t) => t.id === panel.owner && t.filePath === job.path)
  )
    panel.returnToWork?.()
  openWorkTaskTab(job.path, job.title)
}
export function ReviewEntries({ root }: { root: string }) {
  const modes = useLibrary(root)
  return (
    <>
      {modes.map((m) => {
        const name = (m.versions[m.active - 1] ?? m.versions.at(-1)!).name
        return (
          <button
            key={m.id}
            className="activity-bar-icon"
            aria-label={name}
            title={name}
            onClick={() => void resume(root, m)}
          >
            <IconList size={17} />
            <span className="activity-bar-label">
              {name}
              {!m.active ? ' · 已停用' : ''}
            </span>
          </button>
        )
      })}
      <button className="activity-bar-icon" aria-label="新建能力" onClick={() => openSetup()}>
        <span aria-hidden="true">＋</span>
        <span className="activity-bar-label">新建能力</span>
      </button>
    </>
  )
}
