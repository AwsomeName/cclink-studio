import { CustomSpaceDialog } from '../personal-app/CustomSpaceDialog'
import { useEffect, useState, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import {
  IconArrowLeft,
  IconClose,
  IconCloud,
  IconMonitor,
  IconBuilding,
  IconProjects,
  IconBranch,
  IconChevronRight,
} from '../../components/common/Icons'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useCommandStore } from '../../stores/command-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { beginWorkspaceRuntimeTransition } from '../../utils/workspace-transition'
import { CclinkWorkspacePicker } from '../cclink-remote/CclinkPanel'
import { CodexHostWorkspacePicker } from '../codexhost-workspace/CodexHostWorkspacePicker'
import type { GitHubPrivateRepositorySummary } from '@shared/ipc/git-backup'
import { ProjectDownload } from '../project-sync/ProjectDownload'
import { WorkspaceCreationForm, WorkspaceGitAcquire } from './WorkspaceSettingsForm'
import { WorkspaceSources } from './WorkspaceSources'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { useWorkspaceOpenStore } from './workspace-open-store'
import './workspace-picker.css'

export function WorkspaceOpenSurface({
  anchorRef,
}: {
  anchorRef: RefObject<HTMLElement | null>
}): React.ReactElement | null {
  const open = useWorkspaceOpenStore((s) => s.open)
  useFloatingSurfaceRegistration(open)
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement
    const anchor = anchorRef.current
    const openedWorkspaceKey = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
    return () => {
      if (workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) !== openedWorkspaceKey)
        return
      ;(previous instanceof HTMLElement && previous.isConnected ? previous : anchor)?.focus({
        preventScroll: true,
      })
    }
  }, [open, anchorRef])
  if (!open) return null
  return createPortal(<WorkspaceDialog />, document.body)
}

function WorkspaceDialog(): React.ReactElement {
  const { step, initialCodexHostMachineId, initialCclinkServerId, show, close } =
    useWorkspaceOpenStore()
  const [sync, setSync] = useState(false)
  const [repo, setRepo] = useState<GitHubPrivateRepositorySummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const back = () => {
    if (busy) return
    if (step === 'git' && repo) return setRepo(null)
    if (step === 'create' && sync) return setSync(false)
    if (step === 'sources') return close()
    show(
      step === 'codexhost' || step === 'remote'
        ? 'devices'
        : step === 'git-url'
          ? 'git'
          : 'sources',
    )
  }
  useEscapeDismiss(true, back)
  useEffect(() => {
    setError('')
    const node = panel.current
    if (node && !node.contains(document.activeElement))
      (
        node.querySelector<HTMLElement>(
          'input:not([readonly]), .workspace-open-source-card, .wo-menu button',
        ) ?? node.querySelector('button')
      )?.focus({ preventScroll: true })
    node?.scrollTo(0, 0)
  }, [step, sync, repo])
  const titles = {
    sources: '打开或新建项目',
    create: sync ? '设置同步' : '新建项目',
    git: repo ? '下载到本机' : '从 Git 下载',
    'git-url': '下载到本机',
    remote: 'CCLink 远程',
    devices: '远程项目',
    more: '更多方式',
    codexhost: 'CodexHost',
  }
  const unfiled = async () => {
    setBusy(true)
    try {
      const result = await useCommandStore
        .getState()
        .executeCommand('workspace.unfiled', { source: 'toolbar' })
      if (!result.ok) throw Error(result.message || '进入未归档失败')
      close()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="wo-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      <div
        ref={panel}
        className="workspace-open-surface wo-panel"
        role="dialog"
        aria-modal="true"
        aria-label={titles[step]}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return
          const nodes = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              'button:enabled,input:enabled,select:enabled,textarea:enabled,a[href],summary',
            ),
          ).filter((n) => n.getClientRects().length)
          if (!nodes.length) return
          if (e.shiftKey && e.target === nodes[0]) {
            e.preventDefault()
            nodes.at(-1)?.focus()
          } else if (!e.shiftKey && e.target === nodes.at(-1)) {
            e.preventDefault()
            nodes[0]?.focus()
          }
        }}
      >
        {step !== 'codexhost' && (
          <div className="wo-heading">
            {step !== 'sources' && (
              <button disabled={busy} aria-label="返回上一步" onClick={back}>
                <IconArrowLeft size={16} />
              </button>
            )}
            <h2>{titles[step]}</h2>
            <button disabled={busy} onClick={close} aria-label="关闭打开工作空间" title="关闭">
              <IconClose size={16} />
            </button>
          </div>
        )}
        {step === 'sources' && <WorkspaceSources onBusy={setBusy} />}
        {step === 'create' && (
          <WorkspaceCreationForm
            onOpened={close}
            syncPage={sync}
            onSyncPage={setSync}
            onBusy={setBusy}
          />
        )}
        {step === 'git' && (
          <>
            <ProjectDownload onOpened={close} onBusy={setBusy} chosen={repo} setChosen={setRepo} />
            {!repo && (
              <div className="wo-menu">
                <button disabled={busy} onClick={() => show('git-url')}>
                  <IconBranch />
                  <span>
                    其他 Git 地址<small>用仓库地址下载独立副本</small>
                  </span>
                  <IconChevronRight />
                </button>
              </div>
            )}
          </>
        )}
        {step === 'git-url' && <WorkspaceGitAcquire onOpened={close} onBusy={setBusy} />}
        {step === 'devices' && (
          <div className="wo-menu">
            <button aria-label="CodexHost 远程" onClick={() => show('codexhost')}>
              <IconMonitor />
              <span>
                CodexHost<small>使用已配对的电脑，无需登录 CCLink</small>
              </span>
              <IconChevronRight />
            </button>
            <button onClick={() => show('remote')}>
              <IconCloud />
              <span>
                CCLink 远程<small>使用 CCLink 账号和已配对设备</small>
              </span>
              <IconChevronRight />
            </button>
          </div>
        )}
        {step === 'more' && (
          <div className="wo-menu">
            <CustomSpaceDialog disabled={busy} />
            <button
              disabled={busy}
              onClick={() => {
                close()
                useFixedSpacesStore.setState({
                  setup: { section: 'overview', generation: beginWorkspaceRuntimeTransition() },
                })
              }}
            >
              <IconBuilding />
              <span>
                接回公司资料<small>从已有公司目录恢复「我的公司」入口</small>
              </span>
              <IconChevronRight />
            </button>
            <button disabled={busy} aria-label="进入未归档" onClick={() => void unfiled()}>
              <IconProjects />
              <span>
                进入未归档<small>暂时离开当前项目</small>
              </span>
              <IconChevronRight />
            </button>
          </div>
        )}
        {step === 'codexhost' && (
          <CodexHostWorkspacePicker
            initialMachineId={initialCodexHostMachineId}
            onBack={back}
            onOpened={close}
          />
        )}
        {step === 'remote' && (
          <div className="workspace-open-remote-step">
            <CclinkWorkspacePicker
              initialServerId={initialCclinkServerId}
              onWorkspaceOpened={close}
            />
          </div>
        )}
        {error && (
          <div role="alert" className="workspace-open-error">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
