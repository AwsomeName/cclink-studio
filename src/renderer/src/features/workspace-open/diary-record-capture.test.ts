import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FsTextDocumentSnapshot } from '@shared/ipc/fs'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useDiaryCalendar } from './diary-calendar-store'
import {
  appendRecordToPlanFile,
  createLongTermPlanFile,
  formatDiaryRecordCapturedToast,
  jumpToDiaryDate,
  resolveDiaryDateByPath,
  resolveLocalWorkspaceDisplayName,
  useDiaryRecordCaptureStore,
  type PlanRecordEditorDeps,
  type PlanRecordEditorSession,
  type PlanRecordOperationDeps,
} from './diary-record-capture'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { useDiaryNavigation } from './personal-diary-navigation'

function makeSnapshot(filePath: string, content: string, hash: string): FsTextDocumentSnapshot {
  return {
    path: filePath,
    content,
    size: content.length,
    modifiedAt: 1_700_000_000_000,
    hash,
  }
}

describe('resolveDiaryDateByPath & jumpToDiaryDate', () => {
  beforeEach(() => {
    useTabStore.setState(useTabStore.getInitialState(), true)
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    useDiaryNavigation.setState({ page: '主页', openPlanByWorkspace: {} })
    useDiaryCalendar.setState({
      days: {
        '2026-09-16': [{ path: '/space/个人计划/2026/09/0916_周三.md', name: '0916_周三.md' }],
        '2026-12-13': [{ path: '/space/个人计划/2026/12/1213_周日.md', name: '1213_周日.md' }],
      },
      today: '2026-12-13',
      month: '2026-12',
      selected: '2026-12-13',
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/space') })
  })

  it('resolves the diary file own date from byDay instead of wall-clock today', () => {
    const days = useDiaryCalendar.getState().days
    expect(resolveDiaryDateByPath(days, '/space/个人计划/2026/09/0916_周三.md')).toBe('2026-09-16')
    expect(resolveDiaryDateByPath(days, '/space/个人计划/2026/12/1213_周日.md')).toBe('2026-12-13')
    expect(resolveDiaryDateByPath(days, '/space/计划/长期/商业计划.md')).toBeNull()
  })

  it('jumps to 今天 for today date and to 日记 + calendar month/day for historical dates', () => {
    jumpToDiaryDate('2026-09-16')
    expect(useDiaryNavigation.getState().page).toBe('日记')
    expect(useDiaryCalendar.getState().selected).toBe('2026-09-16')
    expect(useDiaryCalendar.getState().month).toBe('2026-09')

    jumpToDiaryDate('2026-12-13')
    expect(useDiaryNavigation.getState().page).toBe('今天')
  })
})

describe('appendRecordToPlanFile data safety, concurrency & conflict handling', () => {
  const WORKSPACE = '/space'
  const PLAN_PATH = '/space/计划/长期/商业计划.md'

  function createHarness(
    options: {
      initialDiskContent?: string
      initialHash?: string
      editorSession?: PlanRecordEditorSession
      activeWorkspacePath?: string
    } = {},
  ) {
    let diskContent =
      options.initialDiskContent ?? '# 商业计划\n\n## 计划\n\n## 正在做的事\n\n## 记录\n'
    let diskHash = options.initialHash ?? 'hash-v1'
    const session = options.editorSession ? { ...options.editorSession } : undefined
    let activePath = options.activeWorkspacePath ?? WORKSPACE

    const saveFile = vi.fn<PlanRecordEditorDeps['saveFile']>(async () => {
      if (session) {
        session.dirty = false
        session.versionHash = 'hash-after-editor-save'
        diskHash = 'hash-after-editor-save'
        diskContent = '# 商业计划\n\n## 计划\n- 编辑器刚保存的未保存修改\n\n## 记录\n'
      }
      return 'saved'
    })
    const checkExternalChange = vi.fn(async () => {
      if (session) session.versionHash = diskHash
      return 'reloaded' as const
    })
    const reloadFile = vi.fn(async () => {
      if (session) session.versionHash = diskHash
    })
    const readTextDocument = vi.fn(async (path: string) =>
      makeSnapshot(path, diskContent, diskHash),
    )
    const saveTextDocument = vi.fn(async ({ filePath, content, expectedHash }) => {
      if (!expectedHash) {
        throw new Error('不允许无 expectedHash 校验覆盖')
      }
      if (expectedHash !== diskHash) {
        return {
          status: 'conflict' as const,
          current: makeSnapshot(filePath, diskContent, diskHash),
        }
      }
      diskContent = content
      diskHash = `hash-saved-${diskContent.length}`
      return {
        status: 'saved' as const,
        snapshot: makeSnapshot(filePath, diskContent, diskHash),
      }
    })

    const deps: PlanRecordOperationDeps = {
      fs: {
        readTextDocument,
        saveTextDocument,
        mkdir: vi.fn(async () => undefined),
        createFile: vi.fn(async () => undefined),
        stat: vi.fn(),
      },
      editor: {
        getFile: () => session,
        saveFile,
        checkExternalChange,
        reloadFile,
      },
      getActiveWorkspaceRef: () => localWorkspaceRef(activePath),
    }

    return {
      deps,
      saveFile,
      checkExternalChange,
      reloadFile,
      readTextDocument,
      saveTextDocument,
      getDisk: () => ({ diskContent, diskHash }),
      setDisk: (content: string, hash: string) => {
        diskContent = content
        diskHash = hash
      },
      setActiveWorkspace: (nextPath: string) => {
        activePath = nextPath
      },
    }
  }

  it('saves a dirty open editor first, appends with expectedHash, and refreshes editor cleanly', async () => {
    const harness = createHarness({
      editorSession: { dirty: true, versionHash: 'hash-v0' },
    })

    const result = await appendRecordToPlanFile(
      {
        workspacePath: WORKSPACE,
        planPath: PLAN_PATH,
        diaryDate: '2026-12-13',
        selectedText: '正式版定在年付 98 元。',
      },
      harness.deps,
    )

    expect(result.planName).toBe('商业计划')
    expect(harness.saveFile).toHaveBeenCalledTimes(1)
    expect(harness.saveFile).toHaveBeenCalledWith(PLAN_PATH)
    expect(harness.saveTextDocument).toHaveBeenCalledWith(
      expect.objectContaining({ expectedHash: 'hash-after-editor-save' }),
    )
    expect(harness.checkExternalChange).toHaveBeenCalledWith(PLAN_PATH)
    expect(harness.getDisk().diskContent).toContain('- 编辑器刚保存的未保存修改')
    expect(harness.getDisk().diskContent).toContain('- 2026-12-13 正式版定在年付 98 元。')
  })

  it('aborts without writing if saving the dirty editor conflicts or throws', async () => {
    const conflictHarness = createHarness({
      editorSession: { dirty: true, versionHash: 'hash-v0' },
    })
    conflictHarness.saveFile.mockResolvedValueOnce('conflict')

    await expect(
      appendRecordToPlanFile(
        {
          workspacePath: WORKSPACE,
          planPath: PLAN_PATH,
          diaryDate: '2026-12-13',
          selectedText: '绝不能覆盖冲突文件',
        },
        conflictHarness.deps,
      ),
    ).rejects.toThrow('冲突')
    expect(conflictHarness.saveTextDocument).not.toHaveBeenCalled()

    const preConflictHarness = createHarness({
      editorSession: { dirty: false, externalContent: '外部版本', versionHash: 'hash-v1' },
    })
    await expect(
      appendRecordToPlanFile(
        {
          workspacePath: WORKSPACE,
          planPath: PLAN_PATH,
          diaryDate: '2026-12-13',
          selectedText: '绝不能覆盖已有外部冲突',
        },
        preConflictHarness.deps,
      ),
    ).rejects.toThrow('外部修改冲突')
    expect(preConflictHarness.saveTextDocument).not.toHaveBeenCalled()
  })

  it('retries once on concurrent disk modification and preserves both concurrent edit and appended record', async () => {
    const harness = createHarness({
      initialDiskContent: '# 商业计划\n\n## 记录\n\n- 2026-12-03 第一条\n',
      initialHash: 'hash-v1',
    })

    // Simulate an external edit landing right after readTextDocument and before saveTextDocument.
    harness.readTextDocument.mockImplementationOnce(async (path) => {
      const stale = makeSnapshot(path, '# 商业计划\n\n## 记录\n\n- 2026-12-03 第一条\n', 'hash-v1')
      harness.setDisk(
        '# 商业计划\n\n## 记录\n\n- 2026-12-03 第一条\n- 2026-12-10 外部并发写入\n',
        'hash-v2',
      )
      return stale
    })

    await appendRecordToPlanFile(
      {
        workspacePath: WORKSPACE,
        planPath: PLAN_PATH,
        diaryDate: '2026-12-13',
        selectedText: '重试后追加成功',
      },
      harness.deps,
    )

    expect(harness.saveTextDocument).toHaveBeenCalledTimes(2)
    expect(harness.getDisk().diskContent).toContain('- 2026-12-10 外部并发写入')
    expect(harness.getDisk().diskContent).toContain('- 2026-12-13 重试后追加成功')
  })

  it('throws without overwriting if concurrent modification conflicts twice in a row', async () => {
    const harness = createHarness({
      initialDiskContent: '# 商业计划\n\n## 记录\n',
      initialHash: 'hash-v1',
    })
    harness.saveTextDocument.mockResolvedValue({
      status: 'conflict',
      current: makeSnapshot(PLAN_PATH, '# 商业计划\n\n## 记录\n- 2026-12-11 持续变化\n', 'hash-v9'),
    })

    await expect(
      appendRecordToPlanFile(
        {
          workspacePath: WORKSPACE,
          planPath: PLAN_PATH,
          diaryDate: '2026-12-13',
          selectedText: '第二次仍冲突',
        },
        harness.deps,
      ),
    ).rejects.toThrow('连续被外部修改')
    expect(harness.saveTextDocument).toHaveBeenCalledTimes(2)
  })

  it('refuses to write if active workspace switched away from captured workspace', async () => {
    const harness = createHarness({ activeWorkspacePath: '/other-project' })
    await expect(
      appendRecordToPlanFile(
        {
          workspacePath: WORKSPACE,
          planPath: PLAN_PATH,
          diaryDate: '2026-12-13',
          selectedText: '不能写错项目',
        },
        harness.deps,
      ),
    ).rejects.toThrow('工作空间已切换')
    expect(harness.saveTextDocument).not.toHaveBeenCalled()
  })

  it('rewrites relative link and image paths when recording into an existing or newly created plan', async () => {
    const harness = createHarness()
    const diaryFilePath = '/space/个人计划/2026/12/1213_周日.md'
    const selectedText =
      '参考 [访谈纪要](<子目录/内测 访谈.md#结论>) 与 ![草图](1213_周日.assets/收款页.png)'

    await appendRecordToPlanFile(
      {
        workspacePath: WORKSPACE,
        planPath: PLAN_PATH,
        diaryDate: '2026-12-13',
        diaryFilePath,
        selectedText,
      },
      harness.deps,
    )
    expect(harness.getDisk().diskContent).toContain(
      '- 2026-12-13 参考 [访谈纪要](<../../个人计划/2026/12/子目录/内测 访谈.md#结论>) 与 ![草图](../../个人计划/2026/12/1213_周日.assets/收款页.png)',
    )

    const createHarnessInstance = createHarness({ initialDiskContent: '', initialHash: 'empty' })
    createHarnessInstance.deps.fs.stat = vi.fn().mockRejectedValue(new Error('ENOENT'))
    const created = await createLongTermPlanFile(
      {
        workspacePath: WORKSPACE,
        planDirectory: '计划',
        rawName: '增长路线',
        initialRecord: {
          diaryDate: '2026-12-13',
          diaryFilePath,
          selectedText,
        },
      },
      createHarnessInstance.deps,
    )
    expect(created.content).toContain(
      '- 2026-12-13 参考 [访谈纪要](<../../个人计划/2026/12/子目录/内测 访谈.md#结论>) 与 ![草图](../../个人计划/2026/12/1213_周日.assets/收款页.png)',
    )
  })
})

describe('cross-workspace capture toast, focus protection & popover identity', () => {
  beforeEach(() => {
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    useFixedSpacesStore.setState({ spaces: null })
    useDiaryRecordCaptureStore.setState({ capture: null })
  })

  it('includes the originating workspace UI display name in the toast only when workspace switched', () => {
    useFixedSpacesStore.setState({
      spaces: {
        version: 1,
        legacyDefaultPath: '/Users/me/legacy',
        personal: {
          workspacePath: '/Users/me/personal-space',
          projectId: 'personal',
        },
        company: {
          workspacePath: '/Users/me/company-space',
          projectId: 'company',
        },
      },
    })
    expect(resolveLocalWorkspaceDisplayName('/Users/me/personal-space')).toBe('我的空间')

    useWorkspaceStore.setState({
      activeWorkspaceRef: localWorkspaceRef('/Users/me/personal-space'),
    })
    expect(
      formatDiaryRecordCapturedToast({
        planName: '商业计划',
        capturedWorkspacePath: '/Users/me/personal-space',
      }),
    ).toBe('已记到「商业计划」')

    useWorkspaceStore.setState({
      activeWorkspaceRef: localWorkspaceRef('/Users/me/other-project'),
    })
    expect(
      formatDiaryRecordCapturedToast({
        planName: '商业计划',
        capturedWorkspacePath: '/Users/me/personal-space',
      }),
    ).toBe('已记到「我的空间」里的「商业计划」')

    expect(
      formatDiaryRecordCapturedToast({
        planName: '商业计划',
        capturedWorkspacePath: '/Users/me/custom-diary',
        capturedWorkspaceName: '创业随笔',
      }),
    ).toBe('已记到「创业随笔」里的「商业计划」')
  })

  it('neither steals focus back to an inactive workspace nor closes a newer popover opened in the new workspace', () => {
    const oldReturnFocus = vi.fn()
    const newReturnFocus = vi.fn()

    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/space-a') })
    useDiaryRecordCaptureStore.getState().openCapture({
      workspacePath: '/space-a',
      workspaceName: '我的空间',
      planDirectory: '计划',
      diaryDate: '2026-12-13',
      diaryFilePath: '/space-a/个人计划/2026/12/1213_周日.md',
      selectedText: '旧空间记录',
      anchor: { x: 100, y: 100 },
      returnFocus: oldReturnFocus,
    })
    const captureA = useDiaryRecordCaptureStore.getState().capture!

    // User switches to /space-b while captureA's async write is in flight, before opening a new popover.
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/space-b') })
    useDiaryRecordCaptureStore.getState().closeCapture({ capture: captureA, restoreFocus: true })
    expect(useDiaryRecordCaptureStore.getState().capture).toBeNull()
    expect(oldReturnFocus).not.toHaveBeenCalled()

    // Now simulate user having already opened captureB in /space-b before captureA's completion fires.
    useDiaryRecordCaptureStore.getState().openCapture({
      workspacePath: '/space-b',
      workspaceName: '第二空间',
      planDirectory: '计划',
      diaryDate: '2026-12-13',
      diaryFilePath: '/space-b/个人计划/2026/12/1213_周日.md',
      selectedText: '新空间记录',
      anchor: { x: 120, y: 120 },
      returnFocus: newReturnFocus,
    })
    const captureB = useDiaryRecordCaptureStore.getState().capture!

    // Old completion attempting to close captureA must NOT close captureB or touch focus.
    useDiaryRecordCaptureStore.getState().closeCapture({ capture: captureA, restoreFocus: true })
    expect(useDiaryRecordCaptureStore.getState().capture).toBe(captureB)
    expect(oldReturnFocus).not.toHaveBeenCalled()
    expect(newReturnFocus).not.toHaveBeenCalled()

    // Closing captureB while still in /space-b restores focus to /space-b's editor.
    useDiaryRecordCaptureStore.getState().closeCapture({ capture: captureB, restoreFocus: true })
    expect(useDiaryRecordCaptureStore.getState().capture).toBeNull()
    expect(newReturnFocus).toHaveBeenCalledTimes(1)
  })
})
