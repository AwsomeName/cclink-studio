import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { studioHomeFile, studioHomeRules } from '@shared/studio-home'
import { useRemoteRecovery } from '../cclink-remote/remote-recovery'
import {
  HomeTransportError,
  creationEnded,
  draftKey,
  putDraft,
  readRemoteHome,
  readRemoteRules,
  useRemoteHomes,
} from './remote-home'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openFileTreeNode } from '../../components/sidebar/FileTree'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { openRemoteFile, refreshRemoteTree } from '../cclink-remote/remote-file-navigation'
import { revealInFileTree } from './diary-files'
import { WorkspaceBriefHome } from './WorkspaceBriefHome'
import { MarkdownHome } from '../project-home/MarkdownHome'
import { homeLayout } from '../project-home/home-layout'
import { parseStudioHome, isLegacyHome } from './studio-home-document'
import { hasV2Header, readProjectHome, type ProjectHome as HomeData } from '@shared/project-home-v2'
import { useEditorStore } from '../../stores/editor-store'
import { ProjectHome } from '../project-home/ProjectHome'
import { HomeContents, HomeActions } from './HomeContents'
import { NewHome } from './NewHome'
import { useHomeRefresh } from './home-refresh'
import './studio-home.css'

type Props = ComponentProps<typeof WorkspaceBriefHome>
type Ref = Props['workspace']
const verifiedMessage = '已重新读取 STUDIO_HOME.md，内容与确认稿一致。'
async function readHome(workspace: Ref, verify = false) {
  if (workspace.kind === 'local') {
    const result = await window.cclinkStudio.workspaceState.homeFile(workspace.path, {
      action: 'read',
    })
    if (result.status === 'missing') return null
    if (result.status !== 'read') throw Error()
    return result
  }
  const text = await readRemoteHome(workspace, verify)
  if (text === null) return null
  const rules = /^# [^\n]+$/.test(text.trim()) ? undefined : await readRemoteRules(workspace)
  return { text, evidence: undefined, rules }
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
export function StudioHome({ progress, ...props }: Props & { progress?: boolean }) {
  const { revision, drafting } = useHomeRefresh()
  const { workspace } = props
  const key = workspace.kind === 'remote' ? draftKey(workspace) : ''
  const remoteDraft = useRemoteHomes((s) => s.drafts[key])
  const pending = remoteDraft?.pending
  const [source, setSource] = useState<string | null>()
  const [ruleText, setRuleText] = useState<string | null>()
  const [evidence, setEvidence] = useState<string[]>()
  const [failure, setFailure] = useState<HomeTransportError | 'unreadable' | null>(null)
  const failed = failure !== null
  // Invalidate both the home document and its brief fallback, without remounting drafts.
  useRemoteRecovery(workspace.kind === 'remote' ? workspace : null, () => {
    useWorkspaceStore.setState((s) =>
      workspaceRefKey(s.activeWorkspaceRef) === workspaceRefKey(workspace)
        ? { homeRevision: s.homeRevision + 1 }
        : s,
    )
  })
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
      const result = await readHome(workspace, !!verifying)
      if (sequence.current !== seq) return
      const text = result?.text ?? null
      setSource(text)
      setEvidence(result?.evidence)
      setRuleText(result?.rules)
      setFailure(null)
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
    } catch (error) {
      if (sequence.current === seq)
        setFailure(error instanceof HomeTransportError ? error : 'unreadable')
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
  const v2 = useMemo(
    () =>
      source && hasV2Header(source)
        ? readProjectHome(source, evidence ? new Set(evidence) : undefined)
        : undefined,
    [source, evidence],
  )
  const { doc, dynamic } = useMemo(() => {
    if (typeof source !== 'string' || v2) return {}
    if (progress || (ruleText == null && isLegacyHome(source)))
      return { doc: parseStudioHome(source) }
    return { dynamic: homeLayout(ruleText, source) }
  }, [source, ruleText, v2, progress])
  function open(target: string) {
    setMessage('')
    void openTarget(workspace, target).catch(() =>
      setMessage('无法打开该链接，请核对路径和项目访问权限。'),
    )
  }
  const retry = failed ? (
    <div className="studio-home-alert" role="alert">
      {failure instanceof HomeTransportError ? (
        failure.message
      ) : (
        <>
          无法读取 {studioHomeFile}，请检查{workspace.kind === 'remote' ? '远程连接、' : ''}
          权限和文件格式（UTF-8，最大 128 KB）。
        </>
      )}
      {source != null && '当前显示上次读取的内容。'}{' '}
      <button onClick={() => void reload()}>重新读取</button>
    </div>
  ) : null
  if (source === undefined && !remoteDraft && failure !== 'unreadable')
    return (
      <main className="studio-home" aria-busy={!failed}>
        {retry ??
          (workspace.kind === 'remote' && (
            <p>{progress ? '正在读取项目进度…' : '正在读取项目首页…'}</p>
          ))}
      </main>
    )
  async function saveDate(stage: HomeData['plans'][number], date: string) {
    if (workspace.kind !== 'local' || !source || failed) throw Error('请先重新读取首页')
    const path = workspace.path + '/' + studioHomeFile
    const generation = useWorkspaceStore.getState().generation
    const snapshot = await window.cclinkStudio.fs.readTextDocument(path)
    const file = useEditorStore.getState().files[path]
    const current = useWorkspaceStore.getState()
    if (
      current.generation !== generation ||
      workspaceRefKey(current.activeWorkspaceRef) !== workspaceRefKey(workspace)
    )
      throw Error('项目已切换')
    if (file?.dirty || file?.saving || file?.loading || file?.externalContent !== undefined)
      throw Error('请先在编辑器保存或解决冲突')
    if (snapshot.content !== source) throw Error('首页已变化，请刷新后重试')
    const lines = source.split('\n')
    const line = stage.line - 1
    if (lines[line]?.replace(/\r$/, '').replace(/^\uFEFF/, '') !== stage.heading)
      throw Error('计划已变化，请重新选择')
    lines[line] = lines[line].replace(stage.date, date)
    const content = lines.join('\n')
    if (!readProjectHome(content).home) throw Error('日期或首页格式无效')
    const saved = await window.cclinkStudio.fs.saveTextDocument({
      filePath: path,
      expectedHash: snapshot.hash,
      content,
    })
    if (saved.status === 'conflict') throw Error('首页已变化，未覆盖。请刷新后重试')
    const receipt = await readHome(workspace)
    if (receipt?.text !== content) throw Error('保存后内容发生变化，请重新核对')
    if (file) await useEditorStore.getState().checkExternalChange(path)
    await reload()
  }
  if (progress && (source == null || (!v2 && !doc?.stages.length)))
    return (
      <main className="studio-home">
        {retry}
        {!failed && (
          <p>{source === undefined ? '正在读取项目进度…' : '项目首页尚未登记开发计划。'}</p>
        )}
        {source != null && <button onClick={() => open(studioHomeFile)}>查看原文</button>}
        <button onClick={() => void reload()}>刷新进度</button>
      </main>
    )
  if (v2 && !legacy && !drafting && !remoteDraft) {
    return (
      <main className="studio-home ph-host">
        {retry}
        {props.settingsError && <p role="alert">{props.settingsError}</p>}
        {v2.home ? (
          <ProjectHome
            key={v2.home.meta.project}
            doc={v2.home}
            ruleText={ruleText}
            initial={progress ? '研发进度' : undefined}
            raw={source ?? ''}
            open={open}
            origin={workspace.path}
            source={() => open(studioHomeFile)}
            actions={
              ruleText != null && (
                <button className="ph-link" onClick={() => open(studioHomeRules)}>
                  {workspace.kind === 'local' ? '编辑展示规则' : '查看展示规则'}
                </button>
              )
            }
            saveDate={workspace.kind === 'local' ? saveDate : undefined}
          />
        ) : (
          <div role="alert">
            首页读取失败 · {v2.error} <button onClick={() => open(studioHomeFile)}>查看原文</button>
            <button onClick={() => void reload()}>重新读取</button>
          </div>
        )}
        {message && <p role="status">{message}</p>}
        <HomeActions
          workspace={workspace}
          electronics={props.electronics}
          onLegacy={() => setLegacy(true)}
        />
      </main>
    )
  }
  if (dynamic && !legacy && !drafting && !remoteDraft)
    return (
      <main className="studio-home ph-host">
        {retry}
        {props.settingsError && <p role="alert">{props.settingsError}</p>}
        <div className="sh-bar">
          <button onClick={() => open(studioHomeFile)}>
            {workspace.kind === 'local' ? '编辑原文' : '查看原文'}
          </button>
          {ruleText != null && (
            <button onClick={() => open(studioHomeRules)}>
              {workspace.kind === 'local' ? '编辑展示规则' : '查看展示规则'}
            </button>
          )}
        </div>
        <MarkdownHome layout={dynamic} open={open} />
        {message && <p role="status">{message}</p>}
        <HomeActions
          workspace={workspace}
          electronics={props.electronics}
          onLegacy={() => setLegacy(true)}
        />
      </main>
    )
  if (doc && !legacy && !drafting && !remoteDraft)
    return (
      <main className="studio-home">
        {retry}
        {props.settingsError && <p role="alert">{props.settingsError}</p>}
        {ruleText === null && <p role="alert">无法读取 STUDIO_HOME.rules.md，已用默认展示。</p>}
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
              existing={source != null}
              failed={failed}
              onView={() => open(studioHomeFile)}
            />
          ) : (doc || dynamic || v2) && !drafting ? (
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
