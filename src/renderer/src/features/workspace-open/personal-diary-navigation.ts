import { create } from 'zustand'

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
] as const

export type DiaryPage = (typeof diaryPages)[number]

/**
 * UI navigation only (in-memory); source, files and task facts remain owned by their existing
 * services. `openPlanByWorkspace` tracks which long-term plan file is currently open inside
 * `'主页'` per workspace root so switching projects never carries an open plan across workspaces.
 */
export const useDiaryNavigation = create<{
  page: DiaryPage
  setPage: (page: DiaryPage) => void
  openPlanByWorkspace: Record<string, string | null>
  setOpenPlan: (workspacePath: string, planPath: string | null) => void
}>((set) => ({
  page: '今天',
  setPage: (page) => set({ page }),
  openPlanByWorkspace: {},
  setOpenPlan: (workspacePath, planPath) =>
    set((state) => ({
      openPlanByWorkspace: {
        ...state.openPlanByWorkspace,
        [workspacePath]: planPath,
      },
    })),
}))
