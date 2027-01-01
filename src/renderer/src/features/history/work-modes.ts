import { type HistoryMode } from '@shared/history/history-file'
import type { ActivityPanel } from '../../types'

export interface WorkModeEntry {
  panel: ActivityPanel
  mode: Exclude<HistoryMode, 'publishing'>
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
    panel: 'video-creation',
    mode: 'ai-video',
    label: '视频创作',
    hint: '从录屏或大纲开始，剪辑并导出视频',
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

export function workModeForMode(mode: HistoryMode | null | undefined): WorkModeEntry | null {
  return WORK_MODE_ENTRIES.find((entry) => entry.mode === mode) ?? null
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
