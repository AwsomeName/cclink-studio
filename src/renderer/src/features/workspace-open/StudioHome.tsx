import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { studioHomeFile, studioHomeLimit } from '@shared/studio-home'
import { REMOTE_ERROR_CODE } from '@shared/remote-error'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openFileTreeNode } from '../../components/sidebar/FileTree'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import {
  openRemoteFile,
  resolveRemoteWorkspaceFilePath,
} from '../cclink-remote/remote-file-navigation'
import { revealInFileTree } from './diary-files'
import { WorkspaceBriefHome } from './WorkspaceBriefHome'
import { parseStudioHome } from './studio-home-document'
import { HomeContents } from './HomeContents'
import { NewHome } from './NewHome'
import { useHomeRefresh } from './home-refresh'
import './studio-home.css'

type Props = ComponentProps<typeof WorkspaceBriefHome>
type Ref = Props['workspace']
async function readHome(workspace: Ref) {
  if (workspace.kind === 'local') {
    const result = await window.cclinkStudio.workspaceState.homeFile(workspace.path, {
      action: 'read',
    })
    if (result.status === 'missing') return null
    if (result.status !== 'read') throw Error()
    return result.text
  }
  const path = resolveRemoteWorkspaceFilePath(workspace, studioHomeFile)
  if (!path) return null
  const result = await window.cclinkStudio.remote.readFile({ ref: workspace, path })
  if (!result.success || !result.file) {
    const code = result.remoteError?.code
    if (
      code === REMOTE_ERROR_CODE.FILE_NOT_FOUND ||
      /ENOENT|not.found|不存在/i.test(result.remoteError?.message || result.error || '')
    )
      return null
    throw Error()
  }
  if (
    !result.file.complete ||
    new TextEncoder().encode(result.file.content).length > studioHomeLimit
  )
    throw Error()
  return result.file.content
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
  if (target === studioHomeFile) {
    const tabs = useTabStore.getState()
    const tab = tabs.tabs.find((t) => t.id === tabs.activeTabId)
    if (tab?.filePath === path && tab.type === 'editor')
      tabs.setEditorPresentation(tab.id, 'source')
  }
}

// WorkspaceHome keys this subtree by workspace and generation. Reloads within it can also race.
export function StudioHome(props: Props) {
  const { revision, drafting } = useHomeRefresh()
  const { workspace } = props
  const [source, setSource] = useState<string | null>()
  const [failed, setFailed] = useState(false)
  const [message, setMessage] = useState('')
  const [legacy, setLegacy] = useState(false)
  const sequence = useRef(0)
  const reload = useCallback(async () => {
    const seq = ++sequence.current
    try {
      const text = await readHome(workspace)
      if (sequence.current !== seq) return
      setSource(text)
      setFailed(false)
      if (text === null) setLegacy(false)
    } catch {
      if (sequence.current === seq) setFailed(true)
    }
  }, [workspace])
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
      if (!disposed && workspace.kind === 'remote') timer = setTimeout(() => void poll(), 30000)
    }
    void poll()
    return () => {
      disposed = true
      sequence.current++
      stop?.()
      clearTimeout(timer)
    }
  }, [workspace, reload, revision])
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
      无法读取 {studioHomeFile}，请检查权限和文件格式（UTF-8，最大 128 KB）。
      {doc && '当前显示上次读取的内容。'} <button onClick={() => void reload()}>重新读取</button>
    </div>
  ) : null
  if (source === undefined && !failed && workspace.kind === 'local')
    return <main className="studio-home" aria-busy="true" />
  if (doc && !legacy && !drafting)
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
          {doc && !drafting ? (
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
