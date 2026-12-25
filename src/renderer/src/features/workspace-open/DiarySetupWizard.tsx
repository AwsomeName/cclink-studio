import { useState } from 'react'
import type { DiaryImportPreview } from '@shared/ipc/workspace-state'
import {
  IconArrowLeft,
  IconArrowRight,
  IconFolder,
  IconDownload,
  IconLock,
  IconPencil,
} from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openFixedSpace, useFixedSpacesStore } from './fixed-spaces-store'
import { showWorkspaceHome } from './workspace-home-navigation'
import { useDiaryNavigation } from './personal-diary-navigation'
import { DiaryImportPicker, ipcMessage } from './DiaryImport'
import { DiaryRepositoryForm, type DiaryConnection } from './DiaryRepositoryForm'
import { FIRST_USE_DIARY_DRAFT_SCOPE } from './diary-repository-draft-store'
import { syncDiarySpace } from './diary-sync-controller'
import { defaultBuiltInChoice, ensureBuiltInDiaryTasks } from './diary-builtin-tasks'
import notebook from './diary-notebook.svg'

export function DiarySetupWizard({
  onDone,
  onBusy,
}: {
  onDone?: () => void
  onBusy?: (value: boolean) => void
}): React.ReactElement {
  const [mode, setMode] = useState<'welcome' | 'import' | 'restore'>('welcome')
  const [preview, setPreview] = useState<DiaryImportPreview | null>(null)
  const suggestion = useFixedSpacesStore((s) => s.spaces?.importSuggestion)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const back = () => {
    setMode('welcome')
    setError('')
    setPreview(null)
  }
  const enter = async (connection?: DiaryConnection) => {
    if (busy) return
    setBusy(true)
    onBusy?.(true)
    setError('')
    const ws = window.cclinkStudio.workspaceState
    try {
      const fixed = useFixedSpacesStore.getState().spaces?.personal
        ? await ws.ensurePersonalSpace()
        : await ws.initializePersonalSpace()
      useFixedSpacesStore.setState({ spaces: fixed })
      const path = fixed.personal?.workspacePath
      if (!path) throw Error('我的空间目录发生变化，请重新进入。')
      let notice = ''
      if (mode === 'import' && preview) {
        const result = await ws.importDiaryHistory(preview)
        notice =
          '已复制 ' +
          result.copied +
          ' 个文件' +
          (result.skipped ? '，跳过 ' + result.skipped + ' 个同名文件' : '')
      }
      const active = await openFixedSpace('personal')
      if (active?.path !== path) throw Error('工作空间已切换，请重新打开我的空间。')
      if (connection) {
        const failure = await syncDiarySpace(path, true, { ...connection, trigger: 'setup' })
        if (failure) {
          const status = await window.cclinkStudio.git.getPersonalSpaceSyncStatus(path)
          if (!status.configured && !status.paused) throw Error(failure)
          useDiaryNavigation.getState().setPage('Git')
          showWorkspaceHome(active)
          useToastStore.getState().show(failure, 'warning')
          onDone?.()
          return
        }
        notice = '已从仓库恢复，双向同步已开启'
      }
      await useWorkspaceStore.getState().refreshSettings()
      const cfg = (await ws.getSettings(path)).settings.diary
      if (cfg) {
        try {
          await ensureBuiltInDiaryTasks(path, cfg.directory, cfg.timezone, defaultBuiltInChoice)
        } catch (e) {
          useToastStore
            .getState()
            .show('定时任务初始化失败，可稍后在定时页重试。' + ipcMessage(e), 'warning')
        }
      }
      useDiaryNavigation.getState().setPage('今天')
      if (!showWorkspaceHome(active)) throw Error('工作空间已切换，请重新打开我的空间。')
      onDone?.()
      if (notice) useToastStore.getState().show(notice, 'success')
    } catch (e) {
      if (connection) throw e
      if (mode === 'import') setPreview(null)
      setError(ipcMessage(e))
    } finally {
      setBusy(false)
      onBusy?.(false)
    }
  }
  return (
    <section className="de-entry de-first" aria-label="设置我的空间">
      {mode === 'welcome' ? (
        <div className="de-welcome">
          <img src={notebook} alt="" />
          <h2>欢迎来到我的空间</h2>
          <p>记下今天的想法，安排接下来的计划。</p>
          <button className="primary" disabled={busy} onClick={() => void enter()}>
            <IconPencil />
            {busy ? '正在进入…' : '进入我的空间'}
          </button>
          <small>
            <IconLock size={14} />
            仅保存在本机，随时可以开启同步
          </small>
          <div className="de-divider">或从已有记录开始</div>
          <button className="de-option" disabled={busy} onClick={() => setMode('import')}>
            <IconFolder size={18} />
            <span>
              <b>导入本地日记</b>复制文件夹中的日记，保留原文件
            </span>
            <IconArrowRight />
          </button>
          <button className="de-option" disabled={busy} onClick={() => setMode('restore')}>
            <IconDownload size={18} />
            <span>
              <b>从已有仓库恢复</b>换了电脑？接着用另一台设备上的日记和计划
            </span>
            <IconArrowRight />
          </button>
        </div>
      ) : mode === 'import' ? (
        <>
          <button className="de-link" disabled={busy} onClick={back}>
            <IconArrowLeft />
            返回欢迎页
          </button>
          <h2>导入本地日记</h2>
          <p>选择包含 Markdown 日记的文件夹。只复制，原文件保持不变，同名文件会跳过。</p>
          <div className="de-box">
            <DiaryImportPicker
              preview={preview}
              onChange={(next) => {
                setError('')
                setPreview(next)
              }}
              suggestion={suggestion}
              disabled={busy}
            />
            <div className="de-actions">
              <button disabled={busy} onClick={back}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || !preview || preview.fileCount === preview.skipCount}
                onClick={() => void enter()}
              >
                {busy
                  ? '正在复制…'
                  : preview
                    ? preview.fileCount === preview.skipCount
                      ? '没有新文件'
                      : '确认复制 ' + (preview.fileCount - preview.skipCount) + ' 个文件'
                    : '确认复制'}
              </button>
            </div>
          </div>
        </>
      ) : (
        <DiaryRepositoryForm
          mode="url"
          draftScope={FIRST_USE_DIARY_DRAFT_SCOPE}
          restore
          back={back}
          connect={enter}
        />
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
