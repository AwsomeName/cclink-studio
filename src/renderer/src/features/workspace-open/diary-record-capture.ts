import { create } from 'zustand'
import type {
  FsDirEntry,
  FsFileStat,
  FsSaveTextDocumentInput,
  FsSaveTextDocumentResult,
  FsTextDocumentSnapshot,
} from '@shared/ipc/fs'
import { localWorkspaceRef, workspaceRefLabel, type WorkspaceRef } from '@shared/workspace-ref'
import { useEditorStore } from '../../stores/editor-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { rewriteMarkdownRelativePaths } from '../markdown/markdown-relative-paths'
import { useDiaryCalendar, type DiaryDayEntry } from './diary-calendar-store'
import { useFixedSpacesStore } from './fixed-spaces-store'
import {
  appendRecordToPlanMarkdown,
  buildInitialLongTermPlanContent,
  isValidCalendarDate,
  planDisplayName,
  sortLongTermPlanEntries,
  validateLongTermPlanName,
} from '../space-views/diary-long-term-plan'
import { useDiaryNavigation } from './personal-diary-navigation'
import { showWorkspaceHome } from './workspace-home-navigation'

export async function listLongTermPlanFiles(dirPath: string): Promise<FsDirEntry[]> {
  try {
    const entries = await window.cclinkStudio.fs.readDir(dirPath)
    return sortLongTermPlanEntries(
      entries.filter(
        (entry) =>
          entry.type === 'file' && !entry.symbolicLink && entry.name.toLowerCase().endsWith('.md'),
      ),
    )
  } catch (error) {
    if (/ENOENT/.test(String(error))) return []
    throw error
  }
}

export interface PlanRecordFsDeps {
  readTextDocument: (filePath: string) => Promise<FsTextDocumentSnapshot>
  saveTextDocument: (input: FsSaveTextDocumentInput) => Promise<FsSaveTextDocumentResult>
  mkdir: (dirPath: string) => Promise<void>
  createFile: (filePath: string) => Promise<void>
  stat: (filePath: string) => Promise<FsFileStat>
}

export interface PlanRecordEditorSession {
  dirty: boolean
  externalContent?: string
  versionHash?: string
}

export interface PlanRecordEditorDeps {
  getFile: (filePath: string) => PlanRecordEditorSession | undefined
  saveFile: (filePath: string) => Promise<'saved' | 'conflict' | 'missing' | 'unchanged' | 'moved'>
  checkExternalChange: (filePath: string) => Promise<'same' | 'reloaded' | 'conflict'>
  reloadFile: (filePath: string) => Promise<void>
}

export interface PlanRecordOperationDeps {
  fs: PlanRecordFsDeps
  editor: PlanRecordEditorDeps
  getActiveWorkspaceRef: () => WorkspaceRef
}

function defaultOperationDeps(): PlanRecordOperationDeps {
  return {
    fs: {
      readTextDocument: (filePath) => window.cclinkStudio.fs.readTextDocument(filePath),
      saveTextDocument: (input) => window.cclinkStudio.fs.saveTextDocument(input),
      mkdir: (dirPath) => window.cclinkStudio.fs.mkdir(dirPath),
      createFile: (filePath) => window.cclinkStudio.fs.createFile(filePath),
      stat: (filePath) => window.cclinkStudio.fs.stat(filePath),
    },
    editor: {
      getFile: (filePath) => useEditorStore.getState().files[filePath],
      saveFile: (filePath) => useEditorStore.getState().saveFile(filePath),
      checkExternalChange: (filePath) => useEditorStore.getState().checkExternalChange(filePath),
      reloadFile: (filePath) => useEditorStore.getState().reloadFile(filePath),
    },
    getActiveWorkspaceRef: () => useWorkspaceStore.getState().activeWorkspaceRef,
  }
}

function assertCapturedWorkspaceActive(
  workspacePath: string,
  targetPath: string,
  getActiveWorkspaceRef: () => WorkspaceRef,
): void {
  if (!workspacePath || !targetPath.startsWith(`${workspacePath}/`)) {
    throw new Error('目标长期计划路径不在所属工作空间内')
  }
  const active = getActiveWorkspaceRef()
  if (active.kind !== 'local' || active.path !== workspacePath) {
    throw new Error('工作空间已切换，已取消写入以免记错项目')
  }
}

/**
 * Resolves the diary file's own `YYYY-MM-DD` date from `useDiaryCalendar`'s `days` map
 * (`byDay`), never from wall-clock today.
 */
export function resolveDiaryDateByPath(
  days: Record<string, readonly DiaryDayEntry[]>,
  filePath: string,
): string | null {
  if (!filePath) return null
  for (const [date, entries] of Object.entries(days)) {
    if (!isValidCalendarDate(date)) continue
    if (entries.some((entry) => entry.path === filePath)) {
      return date
    }
  }
  return null
}

/**
 * Navigates to the diary entry for `date`:
 * - If `date === today`, switches to `'今天'`.
 * - Otherwise selects `date` in `useDiaryCalendar` (syncing the bottom-left month calendar)
 *   and switches to `'日记'`.
 */
export function jumpToDiaryDate(date: string): void {
  if (!isValidCalendarDate(date)) return
  const calendar = useDiaryCalendar.getState()
  if (calendar.today && date === calendar.today) {
    useDiaryNavigation.getState().setPage('今天')
  } else {
    calendar.select(date)
    useDiaryNavigation.getState().setPage('日记')
  }
  showWorkspaceHome(useWorkspaceStore.getState().activeWorkspaceRef)
}

export interface AppendRecordToPlanInput {
  workspacePath: string
  planPath: string
  diaryDate: string
  diaryFilePath?: string
  selectedText: string
}

/**
 * Safely appends `- YYYY-MM-DD <selectedText>` to `planPath`:
 * 1. Flushes unsaved editor changes first (`saveFile`), aborting on conflict or error.
 * 2. Reads latest disk snapshot and writes with `expectedHash` (`saveTextDocument`).
 * 3. On concurrent external modification (`status === 'conflict'`), re-reads and retries once;
 *    throws without overwriting if the second write also conflicts.
 * 4. Refreshes any open `editor-store` session cleanly without raising a false external-change
 *    conflict.
 */
export async function appendRecordToPlanFile(
  input: AppendRecordToPlanInput,
  deps: PlanRecordOperationDeps = defaultOperationDeps(),
): Promise<{ planName: string; snapshot: FsTextDocumentSnapshot }> {
  const { workspacePath, planPath, diaryDate, selectedText } = input
  if (!isValidCalendarDate(diaryDate)) {
    throw new Error(`无效的日记日期：${diaryDate}`)
  }
  if (!selectedText.trim()) {
    throw new Error('选中的日记内容为空')
  }
  assertCapturedWorkspaceActive(workspacePath, planPath, deps.getActiveWorkspaceRef)

  const openSession = deps.editor.getFile(planPath)
  if (openSession?.externalContent !== undefined) {
    throw new Error('目标长期计划存在外部修改冲突，请先打开处理后再记入')
  }
  if (openSession?.dirty) {
    let saveOutcome: Awaited<ReturnType<PlanRecordEditorDeps['saveFile']>>
    try {
      saveOutcome = await deps.editor.saveFile(planPath)
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `无法先保存未保存的长期计划：${error.message}`
          : '无法先保存未保存的长期计划，已中止记入',
      )
    }
    if (saveOutcome !== 'saved') {
      throw new Error(
        saveOutcome === 'conflict'
          ? '目标长期计划存在外部修改冲突，已中止记入'
          : '目标长期计划未完成保存，已中止记入',
      )
    }
    const afterSave = deps.editor.getFile(planPath)
    if (afterSave?.dirty || afterSave?.externalContent !== undefined) {
      throw new Error('目标长期计划仍有未保存改动或冲突，已中止记入')
    }
  }

  const recordMarkdown = input.diaryFilePath
    ? rewriteMarkdownRelativePaths(selectedText, input.diaryFilePath, planPath)
    : selectedText

  let baseSnapshot = await deps.fs.readTextDocument(planPath)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assertCapturedWorkspaceActive(workspacePath, planPath, deps.getActiveWorkspaceRef)
    const nextContent = appendRecordToPlanMarkdown(baseSnapshot.content, diaryDate, recordMarkdown)
    const writeResult = await deps.fs.saveTextDocument({
      filePath: planPath,
      content: nextContent,
      expectedHash: baseSnapshot.hash,
    })
    if (writeResult.status === 'saved') {
      const activeAfterSave = deps.getActiveWorkspaceRef()
      if (activeAfterSave.kind === 'local' && activeAfterSave.path === workspacePath) {
        const latestSession = deps.editor.getFile(planPath)
        if (latestSession && !latestSession.dirty) {
          if (latestSession.versionHash) {
            await deps.editor.checkExternalChange(planPath)
          } else {
            await deps.editor.reloadFile(planPath)
          }
        }
      }
      const fileName = planPath.split('/').pop() ?? planPath
      return {
        planName: planDisplayName(fileName),
        snapshot: writeResult.snapshot,
      }
    }
    if (attempt === 0) {
      baseSnapshot = writeResult.current ?? (await deps.fs.readTextDocument(planPath))
      continue
    }
  }

  throw new Error('目标长期计划在写入期间连续被外部修改，未覆盖原文件，请重试')
}

export interface CreateLongTermPlanInput {
  workspacePath: string
  planDirectory: string
  rawName: string
  existingFileNames?: readonly string[]
  initialRecord?: {
    diaryDate: string
    diaryFilePath?: string
    selectedText: string
  }
}

export async function createLongTermPlanFile(
  input: CreateLongTermPlanInput,
  deps: PlanRecordOperationDeps = defaultOperationDeps(),
): Promise<{ filePath: string; fileName: string; title: string; content: string }> {
  const fileName = validateLongTermPlanName(input.rawName, input.existingFileNames ?? [])
  const title = planDisplayName(fileName)
  const dirPath = `${input.workspacePath}/${input.planDirectory}/长期`
  const filePath = `${dirPath}/${fileName}`

  assertCapturedWorkspaceActive(input.workspacePath, filePath, deps.getActiveWorkspaceRef)

  const existingStat = await deps.fs.stat(filePath).catch(() => null)
  if (existingStat) {
    throw new Error(`已存在同名长期计划「${title}」`)
  }

  await deps.fs.mkdir(dirPath)
  await deps.fs.createFile(filePath)
  const blank = await deps.fs.readTextDocument(filePath)
  if (blank.content !== '') {
    throw new Error(`已存在同名长期计划「${title}」`)
  }

  let content = buildInitialLongTermPlanContent(title)
  if (input.initialRecord) {
    const initialRecordText = input.initialRecord.diaryFilePath
      ? rewriteMarkdownRelativePaths(
          input.initialRecord.selectedText,
          input.initialRecord.diaryFilePath,
          filePath,
        )
      : input.initialRecord.selectedText
    content = appendRecordToPlanMarkdown(content, input.initialRecord.diaryDate, initialRecordText)
  }

  const saved = await deps.fs.saveTextDocument({
    filePath,
    content,
    expectedHash: blank.hash,
  })
  if (saved.status !== 'saved') {
    throw new Error('新建长期计划时文件发生并发变更，请重试')
  }

  return { filePath, fileName, title, content }
}

export function resolveLocalWorkspaceDisplayName(workspacePath: string): string {
  const fixed = useFixedSpacesStore.getState().spaces
  if (fixed?.personal?.workspacePath === workspacePath) return '我的空间'
  if (fixed?.company?.workspacePath === workspacePath) return '我的公司'
  const snapshot = useWorkspaceStore.getState().settingsSnapshot
  if (snapshot?.workspacePath === workspacePath) {
    const configuredName = snapshot.settings.name?.trim()
    if (configuredName) return configuredName
  }
  return workspaceRefLabel(localWorkspaceRef(workspacePath))
}

export function formatDiaryRecordCapturedToast(input: {
  planName: string
  capturedWorkspacePath: string
  capturedWorkspaceName?: string
  currentWorkspaceRef?: WorkspaceRef
}): string {
  const current = input.currentWorkspaceRef ?? useWorkspaceStore.getState().activeWorkspaceRef
  const sameWorkspace = current.kind === 'local' && current.path === input.capturedWorkspacePath
  if (sameWorkspace) {
    return `已记到「${input.planName}」`
  }
  const spaceLabel =
    input.capturedWorkspaceName?.trim() ||
    resolveLocalWorkspaceDisplayName(input.capturedWorkspacePath)
  return `已记到「${spaceLabel}」里的「${input.planName}」`
}

export interface DiaryRecordCaptureAnchor {
  x: number
  y: number
}

export interface DiaryRecordCaptureSnapshot {
  workspacePath: string
  workspaceName?: string
  planDirectory: string
  diaryDate: string
  diaryFilePath: string
  selectedText: string
  anchor: DiaryRecordCaptureAnchor
  returnFocus: (() => void) | null
}

export const useDiaryRecordCaptureStore = create<{
  capture: DiaryRecordCaptureSnapshot | null
  openCapture: (snapshot: DiaryRecordCaptureSnapshot) => void
  closeCapture: (options?: { restoreFocus?: boolean; capture?: DiaryRecordCaptureSnapshot }) => void
}>((set, get) => ({
  capture: null,
  openCapture: (snapshot) =>
    set({
      capture: snapshot.workspaceName
        ? snapshot
        : {
            ...snapshot,
            workspaceName: resolveLocalWorkspaceDisplayName(snapshot.workspacePath),
          },
    }),
  closeCapture: (options) => {
    const previous = get().capture
    if (!previous) return
    if (options?.capture && previous !== options.capture) return

    const active = useWorkspaceStore.getState().activeWorkspaceRef
    const stillInCapturedWorkspace =
      active.kind === 'local' && active.path === previous.workspacePath
    set({ capture: null })

    if (options?.restoreFocus && stillInCapturedWorkspace && previous.returnFocus) {
      const restore = previous.returnFocus
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          const latest = useWorkspaceStore.getState().activeWorkspaceRef
          if (latest.kind === 'local' && latest.path === previous.workspacePath) {
            restore()
          }
        })
      } else {
        restore()
      }
    }
  },
}))
