import { workTaskModes, type WorkTaskMode } from '@shared/work-task/work-task-file'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import type { ActivityPanel } from '../../types'

/**
 * 工作模式 entries in the Activity Bar (docs/design/work-entry-2026-12-03/agy-plan.md). Each one
 * is a 做法 of single work (`*.work.md`, mode = `mode`); its sidebar shows that mode's work on
 * top and, below, the library its existing service owns. 单次 / 周期 / 独立自治 are the
 * definitions behind them and only appear as labels, never as entry names.
 */
export interface WorkModeEntry {
  panel: ActivityPanel
  mode: WorkTaskMode
  label: string
  /** What this 做法 does, for the tooltip. */
  hint: string
  /** Title of the library section under the work list; null when the mode has none. */
  library: string | null
}

export const WORK_MODE_ENTRIES: readonly WorkModeEntry[] = [
  {
    panel: 'writing',
    mode: 'writing',
    label: '写作',
    hint: '写作：围绕项目里的文件写或改一篇文档',
    library: null,
  },
  {
    panel: 'article-publishing',
    mode: 'publishing',
    label: '文章发布',
    hint: '文章发布：把文章发到平台，提交前停下等你确认',
    library: '发布记录',
  },
  {
    panel: 'video-creation',
    mode: 'ai-video',
    label: '视频创作',
    hint: '视频创作：改分镜、渲染，逐段对比改前改后',
    library: '全部视频项目',
  },
  {
    panel: 'product-shape',
    mode: 'part-edit',
    label: '结构设计',
    hint: '结构设计：打开 STEP、测量、试装喇叭和修改零件',
    library: '设计工具',
  },
  {
    panel: 'production',
    mode: 'board-check',
    label: '硬件生产',
    hint: '硬件生产：板层与生产检查联动，按位号定位问题',
    library: '生产资料',
  },
]

// Keep board-check registered for existing tasks and the command palette, outside the mode menu.
export const DEFAULT_WORK_MODES = WORK_MODE_ENTRIES.filter((entry) => entry.mode !== 'board-check')

export function workModeForPanel(panel: ActivityPanel): WorkModeEntry | null {
  return WORK_MODE_ENTRIES.find((entry) => entry.panel === panel) ?? null
}

export function workModeForMode(mode: WorkTaskMode | null | undefined): WorkModeEntry | null {
  return WORK_MODE_ENTRIES.find((entry) => entry.mode === mode) ?? null
}

export interface WorkModeCount {
  open: number
  waiting: number
}

export type WorkModeCounts = Record<WorkTaskMode, WorkModeCount> &
  Partial<Record<`custom:${string}`, WorkModeCount>>

/** Unfinished and waiting work per mode; files whose mode cannot be read count under 写作. */
export function countWorkByMode(items: readonly WorkTaskListItemDto[]): WorkModeCounts {
  const counts = Object.fromEntries(
    workTaskModes.map((mode) => [mode, { open: 0, waiting: 0 }]),
  ) as WorkModeCounts
  for (const item of items) {
    if (item.status === 'done' || item.status === 'dropped') continue
    const count = counts[item.mode ?? 'writing']
    if (!count) continue
    count.open += 1
    if (item.status === 'waiting') count.waiting += 1
    if (item.mode === 'custom' && item.customMode) {
      const recipe = (counts[`custom:${item.customMode.id}`] ??= { open: 0, waiting: 0 })
      recipe.open++
      if (item.status === 'waiting') recipe.waiting++
    }
  }
  return counts
}

/** Whether a work file belongs in a mode's list (unreadable files are listed under 写作). */
export function belongsToMode(item: WorkTaskListItemDto, mode: WorkTaskMode): boolean {
  return (item.mode ?? 'writing') === mode
}

/** Board production files: Gerber layers, drill, Altium/KiCad PCB, BOM and placement files. */
const BOARD_FILE =
  /\.(gbr|ger|gtl|gbl|gto|gbo|gts|gbs|gtp|gbp|gko|gm1|drl|xln|pcbdoc|schdoc|kicad_pcb|kicad_sch)$|(^|[-_ ])(bom|pick[-_ ]?place|坐标|物料)/i
/** Folder names that hold a board's design or production files. */
const BOARD_FOLDER = /gerber|pcb|hardware|layout|smt|生产|硬件|贴片/i
const WRITING_FILE = /\.(md|markdown|txt)$/i

export type SuggestedWork =
  | { mode: 'part-edit' | 'ai-video'; resources: Array<{ path: string; access: 'write' }> }
  | {
      mode: 'board-check'
      resources: Array<{ path: string; access: 'read' | 'write' }>
    }
  | { mode: 'writing'; resources: Array<{ path: string; access: 'read' | 'write' }> }

/**
 * Which 做法 a file-tree 「对它发起工作」 suggests (the form still lets you change it):
 * a part folder (model.step) → 结构设计; a video project folder → 视频创作; a folder holding board
 * files (or sub-folders named like Gerber/PCB/Hardware/生产), or a board file itself → 硬件生产 (read it, write only a report next to it); a
 * Markdown/text file → 写作 on that file; anything else → 写作 reading it.
 */
export function suggestWorkFor(input: {
  relative: string
  directory: boolean
  isPart: boolean
  isVideo: boolean
  /** Names directly inside the folder (directories only). */
  children: readonly string[]
}): SuggestedWork {
  const { relative, directory } = input
  if (input.isPart) return { mode: 'part-edit', resources: [{ path: relative, access: 'write' }] }
  if (input.isVideo) return { mode: 'ai-video', resources: [{ path: relative, access: 'write' }] }
  const name = relative.split('/').pop() ?? relative
  const boardFolder =
    directory && input.children.some((child) => BOARD_FILE.test(child) || BOARD_FOLDER.test(child))
  const boardFile = !directory && BOARD_FILE.test(name)
  if (boardFolder || boardFile) {
    const folder = boardFile ? relative.split('/').slice(0, -1).join('/') : relative
    const report = folder ? `${folder}/检查报告.md` : '检查报告.md'
    return {
      mode: 'board-check',
      resources: [
        { path: folder || relative, access: 'read' },
        { path: report, access: 'write' },
      ],
    }
  }
  if (!directory && WRITING_FILE.test(name))
    return { mode: 'writing', resources: [{ path: relative, access: 'write' }] }
  return { mode: 'writing', resources: [{ path: relative, access: 'read' }] }
}
