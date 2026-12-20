import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { studioHomeFile } from '@shared/studio-home'
import { creationEnded, draftKey, putDraft, readRemoteHome, useRemoteHomes } from './remote-home'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openFileTreeNode } from '../../components/sidebar/FileTree'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { openRemoteFile, refreshRemoteTree } from '../cclink-remote/remote-file-navigation'
import { revealInFileTree } from './diary-files'
import { WorkspaceBriefHome } from './WorkspaceBriefHome'
import { parseStudioHome } from './studio-home-document'
import { HomeContents } from './HomeContents'
import { NewHome } from './NewHome'
import { useHomeRefresh } from './home-refresh'
import './studio-home.css'

type Props = ComponentProps<typeof WorkspaceBriefHome>
type Ref = Props['workspace']
const verifiedMessage = '已重新读取 STUDIO_HOME.md，内容与确认稿一致。'
async function readHome(workspace: Ref) {
  if (workspace.kind === 'local') {
    const result = await window.cclinkStudio.workspaceState.homeFile(workspace.path, {
      action: 'read',
    })
    if (result.status === 'missing') return null
    if (result.status !== 'read') throw Error()
    return result.text
  }
  return readRemoteHome(workspace)
}

async function openTarget(workspace: Ref, target: string) {
  if (/^https?:\/\//i.test(target)) {
    await openDefaultBrowserTab(workspace, { initialUrl: target })
    return
  }
  if (workspace.kind === 'remote') {
    if (!openRemoteFile(workspace, target)) throw Error()
    return
  }
  const generation = useWorkspaceStore.getState().generation
  const { status } = await window.cclinkStudio.workspaceState.homeFile(workspace.path, {
    action: 'locate',
    relative: target,
  })
  const current = useWorkspaceStore.getState()
  if (
    current.generation !== generation ||
    workspaceRefKey(current.activeWorkspaceRef) !== workspaceRefKey(workspace)
  )
    return
  const path = workspace.path + '/' + target
  if (status === 'directory') {
    useUIStore.getState().showPanel('files')
    await revealInFileTree(path)
    return
  }
  if (status !== 'file') throw Error()
  const name = target.split('/').at(-1)!
  openFileTreeNode(
    { type: 'file', name, path, extension: /\.[^.]+$/.exec(name)?.[0].toLowerCase() },
    workspace.path,
  )
}

// WorkspaceHome keys this subtree by workspace and generation. Reloads within it can also race.
export function StudioHome(props: Props) {
  const { revision, drafting } = useHomeRefresh()
  const { workspace } = props
  const key = workspace.kind === 'remote' ? draftKey(workspace) : ''
  const remoteDraft = useRemoteHomes((s) => s.drafts[key])
  const pending = remoteDraft?.pending
  const [source, setSource] = useState<string | null>()
  const [failed, setFailed] = useState(false)
  const [message, setMessage] = useState('')
  const [legacy, setLegacy] = useState(false)
  const sequence = useRef(0)
  const justVerified = useRef(false)
  const reload = useCallback(async () => {
    const seq = ++sequence.current
    setMessage((previous) => (previous === verifiedMessage ? '' : previous))
    try {
      const receipt = useRemoteHomes.getState().drafts[key]
      const verifying = !!receipt?.pending && receipt.pending !== 'sending'
      const ended =
        verifying &&
        receipt.sessionId &&
        workspace.kind === 'remote' &&
        (await creationEnded(workspace, receipt.sessionId))
      if (sequence.current !== seq) return
      const text =
        verifying && workspace.kind === 'remote'
          ? await readRemoteHome(workspace, true)
          : await readHome(workspace)
      if (sequence.current !== seq) return
      setSource(text)
      setFailed(false)
      if (text === null) {
        setLegacy(false)
        setMessage('')
      }
      if (
        workspace.kind !== 'remote' ||
        !verifying ||
        useRemoteHomes.getState().drafts[key] !== receipt
      )
        return
      if (text === receipt.text) {
        justVerified.current = true
        putDraft(key)
        setMessage(verifiedMessage)
        refreshRemoteTree(workspace)
      } else if (text !== null || ended) {
        putDraft(key, {
          text: receipt.text,
          sessionId: receipt.sessionId,
          error:
            text === null
              ? '远程会话已结束，尚未创建首页。请查看会话，草稿已保留。'
              : '远端文件与确认稿不同，已保留草稿。',
        })
      } else if (!receipt.sessionId && receipt.pending === 'verify')
        putDraft(key, { ...receipt, pending: 'uncertain' })
    } catch {
      if (sequence.current === seq) setFailed(true)
    }
  }, [workspace, key])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop =
      workspace.kind === 'local'
        ? window.cclinkStudio.workspaceState.onBriefChanged((path) => {
            if (path === workspace.path) void reload()
          })
        : undefined
    // Remote providers have no file watcher. Avoid overlapping requests or reads after leaving home.
    let disposed = false
    async function poll() {
      await reload()
      if (!disposed && workspace.kind === 'remote')
        timer = setTimeout(
          () => void poll(),
          pending === 'verify' && remoteDraft?.sessionId ? 3000 : 30000,
        )
    }
    // Dropping the receipt restarts this effect. We already have the verified bytes.
    if (!pending && justVerified.current) {
      justVerified.current = false
      timer = setTimeout(() => void poll(), 30000)
    } else if (pending !== 'sending') void poll()
    return () => {
      disposed = true
      sequence.current++
      stop?.()
      clearTimeout(timer)
    }
  }, [workspace, reload, revision, pending, remoteDraft?.sessionId])
  const doc = useMemo(
    () => (typeof source === 'string' ? parseStudioHome(source) : undefined),
    [source],
  )
  function open(target: string) {
    setMessage('')
    void openTarget(workspace, target).catch(() =>
      setMessage('无法打开该链接，请核对路径和项目访问权限。'),
    )
  }
  const retry = failed ? (
    <div className="studio-home-alert" role="alert">
      无法读取 {studioHomeFile}，请检查{workspace.kind === 'remote' ? '远程连接、' : ''}
      权限和文件格式（UTF-8，最大 128 KB）。
      {doc && '当前显示上次读取的内容。'} <button onClick={() => void reload()}>重新读取</button>
    </div>
  ) : null
  if (source === undefined && !failed && workspace.kind === 'local')
    return <main className="studio-home" aria-busy="true" />
  if (doc && !legacy && !drafting && !remoteDraft)
    return (
      <main className="studio-home">
        {retry}
        {props.settingsError && <p role="alert">{props.settingsError}</p>}
        <HomeContents
          doc={doc}
          name={props.name}
          workspace={workspace}
          electronics={props.electronics}
          open={open}
          onLegacy={() => setLegacy(true)}
        />
        {message && (
          <div className="studio-home-alert" role="status">
            {message}
          </div>
        )}
      </main>
    )
  return (
    <WorkspaceBriefHome
      {...props}
      fileBanner={
        <>
          {retry}
          {workspace.kind === 'remote' && (remoteDraft || (!failed && source === null)) ? (
            <NewHome
              root={workspace.path}
              remote={workspace}
              name={props.name}
              reload={reload}
              existing={!!doc}
              failed={failed}
              onView={() => open(studioHomeFile)}
            />
          ) : doc && !drafting ? (
            <button className="studio-home-back" onClick={() => setLegacy(false)}>
              返回 {studioHomeFile} 首页
            </button>
          ) : (drafting || (!failed && source === null)) && workspace.kind === 'local' ? (
            <NewHome root={workspace.path} name={props.name} reload={reload} />
          ) : null}
        </>
      }
    />
  )
}
