import { create } from 'zustand'
import type { CompanySpaceCandidate, FixedSpaceRef } from '@shared/ipc/workspace-state'
import { useToastStore } from '../../components/common/Toast'
import { useEditorStore, persistEditorDrafts } from '../../stores/editor-store'
import { captureCompanyTabs, useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  beginWorkspaceRuntimeTransition,
  isWorkspaceRuntimeTransitionCurrent,
} from '../../utils/workspace-transition'
import { openCompanyWorkspace } from '../company-workspace/company-workspace-commands'
import { refresh, readBackends } from '../local-backends/local-backend-store'
import { inspectWorkspaceWork } from '../running-work/workspace-work'
import { localConversations, previewCleanup, applyCleanup } from '../running-work/work-cleanup'
import { useFixedSpacesStore } from './fixed-spaces-state'
import { openWorkspaceRef } from './workspace-open-controller'

type Source = 'pick' | 'download' | 'create'
type Undo = { path: string; projectId: string; restore: () => void; stopped: boolean; from: string }
type Decision = {
  action: Source | 'continue'
  name?: string
  path?: string
  save?: boolean
  stop?: boolean
}
type Prompt = {
  kind: 'download' | 'create' | 'error' | 'work'
  candidate?: CompanySpaceCandidate
  downloaded?: boolean
  message?: string
  work?: Awaited<ReturnType<typeof readOutgoing>>
}
export const useCompanyPrompt = create<{
  prompt: (Prompt & { answer: (result?: Decision) => void }) | null
  busy: boolean
}>(() => ({ prompt: null, busy: false }))
function ask(prompt: Prompt) {
  return new Promise<Decision | undefined>((resolve) =>
    useCompanyPrompt.setState({
      prompt: {
        ...prompt,
        answer: (result) => {
          useCompanyPrompt.setState({ prompt: null })
          resolve(result)
        },
      },
    }),
  )
}
function dirtyFiles() {
  return Object.entries(useEditorStore.getState().files)
    .filter(([key, f]) => f.dirty || key.startsWith('virtual:'))
    .map(([key]) => key)
}
async function readOutgoing(old: FixedSpaceRef, settingsDirty: boolean) {
  const path = old.workspacePath
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const active = ref.kind === 'local' && ref.path === path
  const [work] = await Promise.all([inspectWorkspaceWork(path), active ? refresh(path) : undefined])
  const backends = readBackends(path)
  const services = backends.items
    .filter((item) => item.state !== 'stopped')
    .map((item) => item.name)
  const agents = localConversations(path)
    .filter((c) => c.activeRunId || c.loading)
    .map((c) => ({ id: c.id, run: c.activeRunId, title: c.title }))
  const tasks = [
    ...work.tasks.map((t) => t.definition.title),
    ...work.affairs.map((a) => a.title),
    ...agents.map((a) => a.title),
  ]
  return {
    old,
    work,
    agents,
    tasks,
    services,
    files: active ? dirtyFiles() : [],
    settingsDirty,
    warning: backends.error ? '原目录的托管服务状态暂时无法核实。' : undefined,
  }
}

// The ordinary cleanup scope refuses fixed spaces. Only after a successful receipt
// can the old directory be treated as closed. Never stop a newly started run.
async function stopConfirmed(outgoing: Awaited<ReturnType<typeof readOutgoing>>) {
  const { old, work, agents } = outgoing
  const { rows, warnings } = await previewCleanup(
    { path: old.workspacePath, workspaceId: old.projectId, count: 0, reason: undefined },
    { disableOnly: false, resolve: () => {} },
  )
  const selected = rows.filter(({ command, agent }) => {
    if (agent) return agents.some((a) => a.id === agent.id && a.run === agent.runId)
    if (command.action === 'stop-task')
      return work.tasks.some(
        (t) =>
          t.definition.id === command.id &&
          t.definition.revision === command.revision &&
          t.definition.executionDigest === command.digest &&
          t.activation.enabled === command.enabled &&
          (t.latestRun?.id ?? null) === command.runId,
      )
    if (command.action === 'archive')
      return work.affairs.some((a) => a.id === command.id && a.updatedAt === command.updatedAt)
    return false
  })
  if (
    warnings.length ||
    selected.length !== outgoing.tasks.length ||
    selected.some((row) => row.blocked)
  )
    throw Error('后台工作已变化，请在运行任务中核对')
  for (const row of selected) await applyCleanup(row, { keepConversation: true })
}

export async function changeCompanyFolder(
  source: Source,
  undo?: Undo,
  savePending?: () => Promise<boolean>,
) {
  if (useCompanyPrompt.getState().busy) return
  const { spaces, setup } = useFixedSpacesStore.getState()
  if (!spaces) return
  const old = spaces.company
  const previous = old?.workspacePath ?? null
  const toast = useToastStore.getState().show
  if (undo && undo.from !== previous) return
  const api = window.cclinkStudio.workspaceState
  const generation = beginWorkspaceRuntimeTransition()
  const check = () => {
    if (
      !isWorkspaceRuntimeTransitionCurrent(generation) ||
      useFixedSpacesStore.getState().setup !== setup
    )
      throw Error('工作空间已变化，请重新选择')
  }
  useCompanyPrompt.setState({ busy: true })
  let committed = false
  try {
    let expectedProjectId: string | null | undefined
    let path = undo?.path
    let name: string | undefined
    let title = ''
    for (;;) {
      check()
      const downloaded = source === 'download'
      if (!path && source === 'pick') {
        const picked = await window.cclinkStudio.dialog.showOpenDialog({
          title: '选择公司文件夹',
          selectDirectory: true,
        })
        if (picked.canceled || !picked.filePaths[0]) return
        path = picked.filePaths[0]
      } else if (!path && downloaded) {
        path = (await ask({ kind: 'download' }))?.path
        if (!path) return
      }
      check()
      const candidate = path ? await api.inspectCompanySpace(path) : undefined
      check()
      if (
        candidate?.state === 'unavailable' ||
        (undo && (candidate?.state !== 'company' || candidate.projectId !== undo.projectId))
      ) {
        await ask({
          kind: 'error',
          message: candidate?.error || '原公司资料已变化，不能撤销。',
          candidate,
        })
        return
      }
      expectedProjectId = candidate?.projectId
      path = candidate?.workspacePath
      if (path === previous && !setup?.error) {
        toast('当前已在使用这个文件夹', 'info')
        return
      }
      if (candidate?.state === 'company') {
        // Project sync imports the records into a fresh, initially disabled view.
        if (downloaded && !candidate.enabled) name = candidate.name
        title = candidate.name || path!
        break
      }
      const decision = await ask({ kind: 'create', candidate, downloaded })
      if (!decision) return
      if (decision.action !== 'continue') {
        source = decision.action
        path = undefined
        continue
      }
      name = decision.name
      title = name || '我的公司'
      break
    }
    check()
    const outgoing = old ? await readOutgoing(old, !!savePending) : null
    check()
    let stop = false
    if (outgoing) {
      const { work, files, tasks, services, warning } = outgoing
      if (
        outgoing.settingsDirty ||
        files.length ||
        tasks.length ||
        services.length ||
        work.terminals.length ||
        work.errors.length ||
        warning
      ) {
        const choice = await ask({ kind: 'work', message: title, work: outgoing })
        if (!choice) return
        check()
        stop = !!choice.stop
        if (choice.save && savePending && !(await savePending()))
          throw Error('项目设置保存失败，已保留草稿')
        if (choice.save && files.length) {
          for (const file of files) {
            check()
            if (
              !file.startsWith('virtual:') &&
              (await useEditorStore.getState().saveFile(file)) !== 'saved'
            )
              throw Error('保存失败，请先检查文件冲突')
          }
          await persistEditorDrafts({ switching: true })
          if (dirtyFiles().some((file) => !file.startsWith('virtual:')))
            throw Error('仍有未保存的修改，已取消切换')
        }
      }
    }
    check()
    const { gitIsolationWritten, ...target } = await api.prepareCompanySpace({
      expectedCompany: previous,
      expectedProjectId,
      workspacePath: path,
      initializeName: name,
    })
    check()
    const next = target.workspacePath
    const restore = captureCompanyTabs(previous ? [previous, next] : [next])
    await openWorkspaceRef(
      { kind: 'local', path: next },
      {
        generation,
        company: {
          change: { previous, projectId: target.projectId },
          committed: () => {
            committed = true
            if (previous) useOpenProjectsStore.getState().removeProject(previous)
            useFixedSpacesStore.setState({
              spaces: { ...spaces, company: target },
              setup: null,
              firstUse: false,
            })
            if (undo) undo.restore()
          },
        },
      },
    )
    if (!committed) throw Error('公司文件夹未切换')
    await useWorkspaceStore.getState().refreshSettings()
    if (isWorkspaceRuntimeTransitionCurrent(generation)) openCompanyWorkspace(setup?.section)
    let warning = ''
    if (stop && outgoing) {
      try {
        await stopConfirmed(outgoing)
      } catch (error) {
        warning = '部分任务可能仍在运行。' + String(error)
      }
    }
    const stopped = stop || !!outgoing?.services.length
    const note = stopped || undo?.stopped ? ' 已停止的任务和服务不会自动恢复。' : ''
    toast(
      (undo ? '已切回 ' : old ? '已切换到 ' : '已打开 ') +
        title +
        (old ? '，原文件夹保留不动。' : '') +
        (gitIsolationWritten ? ' 已设置公司经营数据不进 Git。' : '') +
        note +
        warning,
      warning ? 'warning' : 'success',
      {
        durationMs: 15000,
        action:
          old && previous !== next && !undo
            ? {
                label: '撤销',
                run: () =>
                  void changeCompanyFolder('pick', {
                    path: old.workspacePath,
                    projectId: old.projectId,
                    restore,
                    stopped,
                    from: next,
                  }),
              }
            : undefined,
      },
    )
  } catch (error) {
    toast((committed ? '已切换，后续操作失败。' : '未切换公司。') + String(error), 'error')
  } finally {
    useCompanyPrompt.setState({ busy: false })
  }
}
