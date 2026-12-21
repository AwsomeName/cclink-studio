// This entire module runs inside the unprivileged view. Only /records in main
// can authorize operations. All paths here use a virtual workspace root.
import { SpaceEditor } from './space-editor.jsx'
import React, { useEffect, useState } from 'react'
import { create } from 'zustand'
import { useDiaryCalendar } from '../../src/renderer/src/features/workspace-open/diary-calendar-store'
import {
  diaryDateParts,
  diaryDayLocation,
  defaultDiaryTimezone,
  defaultDiaryDirectory,
} from '../../src/shared/personal-diary-source'
export { useDiaryCalendar }
const root = '/space'
const ref = { kind: 'local', path: root }
const project = { workspacePath: root, projectId: 'personal' }
const relative = (path) => {
  if (!path.startsWith(root + '/')) throw Error('请使用空间内的资料路径')
  return path.slice(root.length + 1)
}
let request
let markDirty
const changes = new Set()
const hashes = new Map()
const pendingCreates = new Set()
const value = async (promise) => {
  try {
    return { success: true, data: await promise }
  } catch (error) {
    return { success: false, error: error.message }
  }
}
const notify = (text) => {
  const notice = document.createElement('div')
  notice.className = 'space-notice'
  notice.textContent = text
  document.body.append(notice)
  setTimeout(() => notice.remove(), 4000)
}
export const ipcMessage = (e) => e.message || String(e)
const act = (body) => void request(body).catch((e) => notify(ipcMessage(e)))
const openSync = () => act({ op: 'sync' })
const nativeAction = async () => {
  throw Error('请在 Studio 工作台操作')
}
export const useWorkspaceStore = create(() => ({ activeWorkspaceRef: ref }))
export const useFixedSpacesStore = create(() => ({ spaces: { personal: project } }))
// An isolated page keeps its own navigation inside the guest. No DOM crosses the boundary.
export function DiaryPlanSidebar({ children }) {
  return <div className="guest-plan-sidebar">{children}</div>
}

export const useDiaryNavigation = create((set) => ({
  page: '',
  planByRoot: {},
  openPlanByWorkspace: {},
  setPage: (page) =>
    act({ op: 'navigate', page, date: useDiaryCalendar.getState().selected || undefined }),
  setOpenPlan: (_, path) => set({ openPlanByWorkspace: { [root]: path } }),
}))
export const useTechDailyCalendar = create((set, get) => ({
  selected: '',
  today: '',
  days: {},
  revision: 0,
  select: (date) => {
    set({ selected: date })
    void get().load()
  },
  load: async () => {
    const month = (get().selected || new Date().toISOString()).slice(0, 7)
    const data = await request({ op: 'reportMonth', month })
    set({
      today: data.today,
      selected: get().selected || data.today,
      days: { ...get().days, ...data.days },
    })
  },
  refresh: async () => {
    await get().load()
    set({ revision: get().revision + 1 })
  },
}))
export function setRoute({ page, date }) {
  if (date && page === '日记')
    useDiaryCalendar.setState({ selected: date, month: date.slice(0, 7) })
  if (date && page === '科技日报' && useTechDailyCalendar.getState().selected !== date) {
    useTechDailyCalendar.setState({ selected: date })
    void useTechDailyCalendar
      .getState()
      .load()
      .catch(() => {})
  }
  useDiaryNavigation.setState({ page })
}
function previewRequests(cfg) {
  const parts = diaryDateParts(cfg.timezone),
    loc = diaryDayLocation(parts)
  const today = [parts.year, parts.month, parts.day].join('-')
  const files = new Map([
    [
      cfg.directory + '/' + loc.folder + '/' + loc.filename,
      '# 示例日记\n\n昨日花销：28 元\n\n## 今日待做\n- [ ] 阅读',
    ],
    [cfg.planDirectory + '/长期/示例计划.md', '# 示例计划\n\n## 计划\n- 阅读论文'],
  ])
  return async (r) => {
    if (r.op === 'tasks') return { success: true, tasks: [] }
    if (r.op === 'meals') return { rows: [] }
    if (r.op === 'drafts') return { drafts: [] }
    if (r.op === 'reportMonth') return { days: {}, today }
    if (r.op === 'reportStatus' || r.op === 'reportRun') return null
    if (r.op === 'diet') return { day: today, timezone: cfg.timezone, recommendation: null }
    if (r.op === 'purchases') return { purchases: [], unreadable: 0 }
    if (r.op === 'list') {
      const prefix = r.path ? r.path + '/' : ''
      const entries = new Map()
      for (const key of files.keys())
        if (key.startsWith(prefix)) {
          const [name, child] = key.slice(prefix.length).split('/')
          entries.set(name, {
            path: root + '/' + prefix + name,
            name,
            type: child ? 'directory' : 'file',
          })
        }
      return [...entries.values()]
    }
    if (r.op === 'read' && files.has(r.path))
      return { content: files.get(r.path), encoding: 'utf-8', hash: 'preview' }
    if (r.op === 'save') {
      files.set(r.path, r.content)
      return { status: 'saved', snapshot: { hash: 'preview', content: r.content } }
    }
    throw Error('预览只使用示例资料，不能执行 Studio 操作')
  }
}
export function initSpace(info, call, dirty) {
  const diary = info.folders || {
    directory: defaultDiaryDirectory,
    planDirectory: '计划',
    timezone: defaultDiaryTimezone,
  }
  request = info.preview ? previewRequests(diary) : (body) => call('records', body)
  markDirty = dirty
  if (!info.preview) {
    let last = ''
    useDiaryCalendar.subscribe((next, prev) => {
      if (next.days !== prev.days || next.today !== prev.today) {
        const dates = Object.keys(next.days).filter(
          (d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d,
        )
        const key = next.today + dates.join(',')
        if (key !== last && next.today) {
          last = key
          act({ op: 'calendar', dates, today: next.today })
        }
      }
    })
    for (const [page, store] of [
      ['日记', useDiaryCalendar],
      ['科技日报', useTechDailyCalendar],
    ]) {
      const select = store.getState().select
      store.setState({
        select: (date) => {
          select(date)
          if (useDiaryNavigation.getState().page === page) act({ op: 'navigate', page, date })
        },
      })
    }
  }
  useWorkspaceStore.setState({
    settingsSnapshot: { workspacePath: root, revision: 1, settings: { diary } },
  })
}
async function read(path) {
  if (pendingCreates.delete(path)) return { content: '', encoding: 'utf-8', hash: null }
  const data = await request({ op: 'read', path: relative(path) })
  hashes.set(path, data.hash)
  return data
}
async function save({ filePath, content, expectedHash }) {
  const saved = await request({ op: 'save', path: relative(filePath), content, hash: expectedHash })
  hashes.set(filePath, saved.snapshot.hash)
  changes.forEach((fn) => fn({ filePath }))
  markDirty(Object.values(useEditorStore.getState().files).some((item) => item.dirty))
  return saved
}
const fs = {
  readFile: read,
  readTextDocument: read,
  stat: read,
  readDir: (path) => request({ op: 'list', path: path === root ? '' : relative(path) }),
  watchDir: async (_, fn) => {
    changes.add(fn)
    return () => changes.delete(fn)
  },
  // FileService creates parent directories atomically with a versioned save.
  mkdir: async (path) => {
    relative(path)
  },
  writeFile: (filePath, content) =>
    save({ filePath, content, expectedHash: hashes.get(filePath) ?? null }),
  createFile: async (filePath) => {
    // A new plan is published with its initial contents in one create-only save.
    if (
      (await fs.readDir(filePath.slice(0, filePath.lastIndexOf('/')))).some(
        (item) => item.path === filePath,
      )
    )
      throw Error('文件已存在')
    pendingCreates.add(filePath)
  },
  saveTextDocument: save,
  delete: nativeAction,
  trashMarkdownDocument: ({ documentPath }) =>
    request({ op: 'trash', path: relative(documentPath) }),
}
export const spaceServices = {
  isolated: true,
  // A guest can display the projected state and open the trusted task tab only.
  taskActivation: ({ activation }) => ({ enabled: activation.enabled, review: true }),
  openSync,
  importTasks: () => request({ op: 'setupTasks', kind: 'import' }),
  fs,
  workspaceState: {
    listLocalWorkspaces: async () => [project],
    verifyLocalIdentity: async () => true,
    diaryDocument: async (input) =>
      input.action === 'prepare'
        ? request({ op: 'prepare' })
        : { ...(await read(root + '/' + input.path)), path: root + '/' + input.path },
  },
  agent: {
    getCapabilities: async () => [
      { name: 'agent-backend', state: 'unavailable', reason: 'AI 起草需在 Studio 中确认' },
    ],
  },
  scheduledTasks: {
    list: () => request({ op: 'tasks' }),
    readDrafts: (_, paths) => request({ op: 'drafts', paths }),
    onChanged: (fn) => {
      const timer = setInterval(() => {
        if (document.visibilityState === 'visible') fn(root)
      }, 30000)
      return () => clearInterval(timer)
    },
    runNow: ({ taskId }) => request({ op: 'taskRun', id: taskId }),
    cancelRun: ({ runId }) => request({ op: 'taskCancel', id: runId }),
    delete: ({ taskId, expectedRevision }) =>
      request({ op: 'taskDelete', id: taskId, revision: expectedRevision }),
    setEnabled: async ({ taskId }) => {
      await request({ op: 'task', id: taskId })
      return { success: true }
    },
  },
  techDaily: {
    getStatus: () => value(request({ op: 'reportStatus' })),
    getRun: ({ day }) => value(request({ op: 'reportRun', day })),
    generate: ({ overwrite }) => value(request({ op: 'reportGenerate', overwrite })),
    stop: () => value(request({ op: 'reportStop' })),
  },
  diet: {
    getToday: () => value(request({ op: 'diet' })),
    recommend: ({ refresh }) =>
      refresh ? value(request({ op: 'recommend' })) : value(request({ op: 'diet' })),
    listPurchases: () => value(request({ op: 'purchases' })),
    ensurePurchaseFile: () => value(request({ op: 'purchaseFile' })),
    addPurchase: ({ values }) => value(request({ op: 'purchaseAdd', values })),
    updatePurchase: ({ id, patch }) => value(request({ op: 'purchaseUpdate', id, patch })),
    deletePurchase: ({ id }) => value(request({ op: 'purchaseRemove', id })),
  },
}
export const useEditorStore = create((set, get) => {
  const update = (path, entry) => set((s) => ({ files: { ...s.files, [path]: entry } }))
  return {
    files: {},
    update,
    async checkExternalChange(path) {
      const data = await read(path)
      if (!get().files[path]?.dirty)
        update(path, { currentContent: data.content, versionHash: data.hash, dirty: false })
    },
    async saveFile(path) {
      const entry = get().files[path]
      const saved = await save({
        filePath: path,
        content: entry.currentContent,
        expectedHash: entry.versionHash,
      })
      const current = get().files[path]
      const dirty = current.currentContent !== entry.currentContent
      update(path, { ...current, dirty, versionHash: saved.snapshot.hash, modifiedAt: Date.now() })
      markDirty(Object.values(get().files).some((item) => item.dirty))
      return 'saved'
    },
  }
})
export function MarkdownEditor({ filePath, toolbarLead, toolbarExtra }) {
  const entry = useEditorStore((s) => s.files[filePath])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const editor = useEditorStore.getState()
  useEffect(() => {
    void editor.checkExternalChange(filePath).catch((e) => setError(e.message))
  }, [filePath])
  async function persist() {
    if (!entry?.dirty || saving) return
    setSaving(true)
    try {
      await editor.saveFile(filePath)
      setError('')
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      {error && <div role="alert">{error}</div>}
      {entry && (
        <SpaceEditor
          {...{ entry, filePath, toolbarLead, toolbarExtra, saving }}
          onSave={persist}
          onOpen={() => act({ op: 'open', path: relative(filePath) })}
          onEdit={(content) => {
            editor.update(filePath, { ...entry, dirty: true, currentContent: content })
            markDirty(true)
          }}
        />
      )}
    </>
  )
}
export const useToastStore = { getState: () => ({ show: notify }) }
export const useFsStore = {
  getState: () => ({
    confirmRename: (path, name) => request({ op: 'rename', path: relative(path), name }),
  }),
}
export const removeTrashedTargets = (paths) => paths.forEach((path) => hashes.delete(path))
export const useTabStore = {
  getState: () => ({
    openTab: (tab) =>
      act(
        tab.scheduledTask
          ? { op: 'task', id: tab.scheduledTask.taskId }
          : { op: 'open', path: relative(tab.filePath) },
      ),
  }),
}
export const useCommandStore = {
  getState: () => ({ executeCommand: () => act({ op: 'settings' }) }),
}
export const showWorkspaceHome = () => act({ op: 'settings' })
export const jumpToDiaryDate = (date) => act({ op: 'navigate', page: '日记', date })
export const useDiarySyncRevision = () => undefined
export const ensurePlanTask = (_workspace, _directory, _timezone, kind) =>
  request({ op: 'setupTasks', kind })
export const ensureBuiltInDiaryTasks = () => request({ op: 'setupTasks', kind: 'all' })
export const getWorkspaceStateOwnerKey = () => {
  throw Error('仅限 Studio')
}
export const useOpenProjectsStore = {
  getState: () => {
    throw Error('请在 Studio 中导入任务')
  },
}
export const askAi = (text) => act({ op: 'ask', text })
export const editRule = '请先确认修改范围。'
export const useAgentStore = create(() => ({ conversations: {}, pendingConfirmations: [] }))
export const useUIStore = { getState: () => ({ agentPanelMode: 'right' }) }
export const createConversationRuntimeForWorkspace = nativeAction
export const createConversationRunController = nativeAction
export const listLongTermPlanFiles = async (dir) =>
  (await fs.readDir(dir))
    .filter((f) => f.type === 'file')
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
export async function createLongTermPlanFile({ planDirectory, rawName, existingFileNames }) {
  const { validateLongTermPlanName, planDisplayName, buildInitialLongTermPlanContent } =
    await import('/space-views/diary-long-term-plan.ts')
  const fileName = validateLongTermPlanName(rawName, existingFileNames),
    title = planDisplayName(fileName)
  const filePath = root + '/' + planDirectory + '/长期/' + fileName
  const content = buildInitialLongTermPlanContent(title)
  await save({ filePath, content, expectedHash: null })
  return { fileName, title, filePath, content }
}
export function useDiaryDietExtract({ enabled, diaries, today, revision }) {
  const [rows, setRows] = useState([])
  const [error, setError] = useState('')
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const start = new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10)
    const days = diaries
      .map((d) => ({ date: [d.year, d.month, d.day].join('-'), path: relative(d.path) }))
      .filter((d) => d.date >= start && d.date <= today)
    const load = async () => {
      const found = []
      for (let i = 0; i < days.length && !cancelled; i += 8) {
        const data = await request({ op: 'meals', diaries: days.slice(i, i + 8) })
        found.push(...data.rows)
      }
      if (!cancelled)
        setRows(
          found.map((item) => ({
            date: item.date,
            cells: { 饮食: item.text },
            source: { kind: 'diary', diaryDate: item.diaryDate, extracted: true },
          })),
        )
    }
    void load().catch((e) => {
      if (!cancelled) setError(e.message)
    })
    return () => {
      cancelled = true
    }
  }, [enabled, diaries, today, revision])
  return { rows, pending: 0, error, retry: () => notify('当前仅显示已提取的记录') }
}
export const withExtracted = (rows, extra) => [
  ...rows,
  ...extra.filter((item) => !rows.some((row) => row.date === item.date)),
]
export const ConversationMarkdown = ({ source }) => <pre>{source}</pre>
export const DiaryPlanCapturePopover = () => null
export const FoldedTabCreateActions = () => null
export const DiarySetupWizard = () => (
  <button onClick={() => act({ op: 'settings' })}>在 Studio 中设置</button>
)
export const DiarySyncPage = () => (
  <section className="diary-source-form diary-sync-panel">
    <button onClick={openSync}>在 Studio 中查看和设置同步</button>
  </section>
)
export const DiaryImportPage = DiarySetupWizard
