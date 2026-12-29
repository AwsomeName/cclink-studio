import { spaceSchema, type SpaceLayout } from '@shared/personal-space'
import { space } from '../../../../../resources/personal-app/template/App'
import type { PlanTaskKind } from './diary-builtin-tasks'
import { create } from 'zustand'

export const defaultSpace = spaceSchema.parse(space)
export const standaloneSpace: SpaceLayout = {
  version: 1,
  home: '应用',
  calendar: false,
  pages: [{ id: '应用' }, { id: '文件' }, { id: 'Git', label: '同步' }],
}
export const diaryPages = [
  '今天',
  '主页',
  '日记',
  '科技日报',
  '计划',
  '事务',
  '定时整理',
  '财务',
  '健康',
  '饮食',
  '心理',
  '导入历史',
  'Git',
  '个性化',
] as const

export type DiaryPage = (typeof diaryPages)[number] | '应用' | `custom:${string}`

/**
 * UI navigation only (in-memory); source, files and task facts remain owned by their existing
 * services. `openPlanByWorkspace` tracks which long-term plan file is currently open inside
 * `'主页'` per workspace root so switching projects never carries an open plan across workspaces.
 */
export const useDiaryNavigation = create<{
  personal?: { path: string; layout: SpaceLayout; calendar?: Record<string, boolean> }
  syncReturn?: { path: string; id: string }
  page: DiaryPage
  defaultPage: boolean
  showHome: (path: string) => void
  setPage: (page: DiaryPage) => void
  planByRoot: Record<string, { mode: PlanTaskKind; offset: number; selected: string }>
  openPlanByWorkspace: Record<string, string | null>
  setOpenPlan: (workspacePath: string, planPath: string | null) => void
}>((set, get) => ({
  page: '今天',
  defaultPage: true,
  showHome: (path) => {
    const { personal } = get()
    const home = personal?.path === path ? personal.layout.home : undefined
    set({
      page: home && home !== '文件' && home !== '记忆' ? home : '今天',
      defaultPage: true,
      syncReturn: undefined,
    })
  },
  setPage: (page) =>
    set({ page, defaultPage: false, ...(page === 'Git' ? {} : { syncReturn: undefined }) }),
  planByRoot: {},
  openPlanByWorkspace: {},
  setOpenPlan: (workspacePath, planPath) =>
    set((state) => ({
      openPlanByWorkspace: {
        ...state.openPlanByWorkspace,
        [workspacePath]: planPath,
      },
    })),
}))
