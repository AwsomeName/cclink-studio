import { useTerminalReason } from './project-tools'
import { workspaceSettingsTitle } from '../../stores/workspace-store'
import { WorkspaceMemory } from './WorkspaceMemory'
import { useMemory } from './use-workspace-memory'
import logo from '../../../../../resources/icon.png'
import { REMOTE_ERROR_CODE } from '@shared/remote-error'
import {
  locateRemoteEntry,
  remoteDirectoryReader,
  requestRemoteDirectory,
} from '../cclink-remote/remote-tree-location'
import {
  openRemoteFile,
  resolveRemoteWorkspaceFilePath,
} from '../cclink-remote/remote-file-navigation'
import { Fragment, useEffect, useState, useSyncExternalStore, useRef } from 'react'
import {
  workspaceBriefMaxBytes,
  workspaceBriefPath,
  workspaceBriefSchema,
  type WorkspaceBriefSnapshot,
} from '@shared/workspace-brief'
import {
  remoteWorkspaceSubtitle,
  workspaceRefKey,
  type LocalWorkspaceRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { openFileTreeNode } from '../../components/sidebar/FileTree'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { revealInFileTree } from './diary-files'
import {
  confirmEmptyBrief,
  briefDrafts,
  subscribeBriefDraft,
  setBriefDraft,
  finishBriefSave,
  briefSaveErrorMessage,
  type BriefDraft,
} from './workspace-brief-draft'
import { showWorkspaceHome } from './workspace-home-navigation'
import { useHomeRefresh } from './home-refresh'
import './workspace-brief.css'
import './workspace-memory.css'

type Ref = LocalWorkspaceRef | RemoteWorkspaceRef
const row = () => ({ id: crypto.randomUUID(), label: '', value: '' })
async function load(workspace: Ref): Promise<WorkspaceBriefSnapshot> {
  if (workspace.kind === 'local') return window.cclinkStudio.workspaceState.getBrief(workspace.path)
  const result = await window.cclinkStudio.remote.readFile({
    ref: workspace,
    path: resolveRemoteWorkspaceFilePath(workspace, workspaceBriefPath) ?? workspaceBriefPath,
  })
  const base: WorkspaceBriefSnapshot = {
    workspaceKey: workspaceRefKey(workspace)!,
    brief: null,
    revision: null,
    resolvedPaths: {},
    gitMode: 'remote-readonly',
    status: 'missing',
  }
  // CCLink agents report a missing file as a generic file failure, so only there the text decides.
  const code = result.remoteError?.code
  const reason = result.remoteError?.message || result.error || ''
  const missing =
    code === REMOTE_ERROR_CODE.FILE_NOT_FOUND ||
    ((!code || code === REMOTE_ERROR_CODE.FILE_FAILED) && /ENOENT|not.found|不存在/i.test(reason))
  if (!result.success || !result.file)
    return missing
      ? base
      : {
          ...base,
          status: 'unavailable',
          error: reason || '远程项目说明暂时无法读取',
        }
  try {
    if (
      !result.file.complete ||
      new TextEncoder().encode(result.file.content).byteLength > workspaceBriefMaxBytes
    )
      throw Error()
    const brief = workspaceBriefSchema.parse(JSON.parse(result.file.content))
    const read = remoteDirectoryReader(workspace)
    const parts = new Set(brief.facts.flatMap((f) => f.value.split(/\s+·\s+/)))
    await Promise.all(
      [...parts].map(async (part) => {
        const node = await locateRemoteEntry(workspace, part, read)
        if (node) base.resolvedPaths[part] = node.type === 'directory' ? 'dir' : 'file'
      }),
    )
    return { ...base, status: 'saved', brief }
  } catch {
    return { ...base, status: 'invalid' }
  }
}
export function WorkspaceBriefHome({
  workspace,
  name,
  electronics,
  settingsError,
  fileBanner,
}: {
  fileBanner?: React.ReactNode
  workspace: Ref
  name: string
  electronics: boolean
  settingsError?: string
}) {
  const terminalReason = useTerminalReason()
  const memoryPaths = useMemory((s) => (s.root === workspace.path ? s.data?.paths : undefined))
  const key = workspaceRefKey(workspace)!
  const [snapshot, setSnapshot] = useState<WorkspaceBriefSnapshot | null>(null)
  const draft = useSyncExternalStore(subscribeBriefDraft, () => briefDrafts.get(key) ?? null)
  const [message, say] = useState('')
  const { revision } = useHomeRefresh()
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const aiRequest = useRef<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const original = draft?.original
  useEffect(
    () => () => {
      if (aiRequest.current) void window.cclinkStudio.workspaceState.cancelBrief(aiRequest.current)
      aiRequest.current = null
    },
    [],
  )
  function stopGeneration() {
    if (aiRequest.current) void window.cclinkStudio.workspaceState.cancelBrief(aiRequest.current)
    aiRequest.current = null
    setGenerating(false)
  }
  async function generate() {
    if (workspace.kind !== 'local' || !snapshot || aiRequest.current) return
    if (!draft) edit()
    const requestId = crypto.randomUUID()
    aiRequest.current = requestId
    setGenerating(true)
    say('')
    try {
      const value = await window.cclinkStudio.workspaceState.generateBrief(
        workspace.path,
        requestId,
      )
      if (aiRequest.current !== requestId) return
      const previous = briefDrafts.get(key)
      if (!previous) return
      const original =
        previous.generatedValue === previous.value && previous.original
          ? previous.original
          : { ...previous, original: undefined, generatedValue: undefined }
      update({ ...previous, original, generatedValue: value, value, dirty: true })
    } catch (error) {
      if (aiRequest.current === requestId)
        say(
          error instanceof Error && error.message.includes('格式')
            ? '提炼结果格式有误，请重试。'
            : error instanceof Error && error.message.includes('超时')
              ? '提炼超时，可重试或手动填写。'
              : '本机 Agent 暂不可用，可以继续手动填写。',
        )
    } finally {
      if (aiRequest.current === requestId) {
        aiRequest.current = null
        setGenerating(false)
      }
    }
  }
  useEffect(() => {
    let active = true,
      sequence = 0
    let stop: (() => void) | undefined
    const refresh = async () => {
      const request = ++sequence
      try {
        const next = await load(workspace)
        if (active && request === sequence) setSnapshot(next)
      } catch {
        if (active && request === sequence)
          setSnapshot({
            workspaceKey: key,
            brief: null,
            revision: null,
            resolvedPaths: {},
            gitMode: workspace.kind === 'local' ? 'non-git' : 'remote-readonly',
            status: 'unavailable',
            error: '无法加载项目说明，请重试。',
          })
      }
    }
    if (workspace.kind === 'local')
      stop = window.cclinkStudio.workspaceState.onBriefChanged((path) => {
        if (path === workspace.path) void refresh()
      })
    void refresh()
    return () => {
      active = false
      stop?.()
    }
  }, [workspace, key, reload, revision])
  function update(next: BriefDraft | null) {
    setBriefDraft(key, next)
    if (!next) stopGeneration()
  }
  function edit() {
    if (!snapshot || snapshot.gitMode === 'remote-readonly') return
    say('')
    update({
      value:
        snapshot.brief?.summary || snapshot.brief?.facts.length
          ? snapshot.brief
          : { version: 1, summary: '', facts: [] },
      expectedGitMode: snapshot.gitMode,
      revision: snapshot.revision,
      tracked: snapshot.gitMode === 'git-tracked',
      dirty: false,
    })
  }
  function cancel() {
    if (!draft?.dirty || window.confirm('放弃未保存的项目说明？')) {
      update(null)
      say('')
    }
  }
  async function save() {
    if (!draft || workspace.kind !== 'local' || busy) return
    const facts = draft.value.facts.filter((f) => f.label.trim() || f.value.trim())
    if (facts.some((f) => !f.label.trim() || !f.value.trim())) {
      say('请补全每条信息的名称和内容，或删除该行。')
      return
    }
    if (!confirmEmptyBrief(draft, facts)) return
    const parsed = workspaceBriefSchema.safeParse({ ...draft.value, facts })
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      say(issue.path[0] === 'summary' ? issue.message : '关键信息格式有误，请检查名称和内容。')
      return
    }
    setBusy(true)
    try {
      const next = await window.cclinkStudio.workspaceState.saveBrief({
        workspacePath: workspace.path,
        brief: { ...draft.value, facts },
        expectedGitMode: draft.expectedGitMode,
        revision: draft.revision,
        tracked: draft.tracked,
      })
      setSnapshot(next)
      finishBriefSave(key, draft, next)
      stopGeneration()
      say('')
      setReload((n) => n + 1)
    } catch (error) {
      say(briefSaveErrorMessage(error))
      setReload((n) => n + 1)
    } finally {
      setBusy(false)
    }
  }
  function execute(id: string) {
    void useCommandStore
      .getState()
      .executeCommand(id, { source: 'toolbar' })
      .then((result) => {
        if (!result.ok) say(result.message || '操作失败')
      })
  }
  function valuePart(text: string) {
    const cmd = /^\x60([^\x60\n]+)\x60$/.exec(text)?.[1] ?? /^\$ (.+)$/.exec(text)?.[1]
    if (cmd)
      return (
        <button
          className="brief-command"
          title="复制命令"
          onClick={() =>
            void navigator.clipboard.writeText(cmd).then(
              () => say('命令已复制'),
              () => say('复制失败'),
            )
          }
        >
          {cmd}
        </button>
      )
    if (/^https?:\/\//i.test(text) && URL.canParse(text))
      return (
        <button
          onClick={() =>
            void openDefaultBrowserTab(workspace, { initialUrl: text, reuseSiteLogin: true })
          }
        >
          {text}
        </button>
      )
    const kind =
      snapshot?.resolvedPaths[text] ??
      (workspace.kind === 'local' ? memoryPaths?.[text] : undefined)
    if (workspace.kind === 'remote' && (kind === 'file' || kind === 'dir'))
      return (
        <button
          className="brief-path"
          onClick={() => {
            if (kind === 'file') openRemoteFile(workspace, text)
            else {
              requestRemoteDirectory(workspace, text)
              useUIStore.getState().showPanel('files')
            }
          }}
        >
          {text}
        </button>
      )
    if (workspace.kind === 'local' && (kind === 'dir' || kind === 'file')) {
      const path =
        workspace.path +
        '/' +
        text
          .split('/')
          .filter((part) => part && part !== '.')
          .join('/')
      const filename = path.split('/').at(-1)!
      return (
        <button
          className="brief-path"
          onClick={() => {
            if (kind === 'dir') {
              useUIStore.getState().showPanel('files')
              void revealInFileTree(path)
            } else
              openFileTreeNode(
                {
                  type: 'file',
                  name: filename,
                  path,
                  extension: /\.[^.]+$/.exec(filename)?.[0].toLowerCase(),
                },
                workspace.path,
              )
          }}
        >
          {text}
        </button>
      )
    }
    return text
  }
  const local = workspace.kind === 'local'
  const brief = snapshot?.brief
  const filled = !!(brief?.summary || brief?.facts.length)
  const ai = (
    <button type="button" onClick={() => (generating ? stopGeneration() : void generate())}>
      {generating ? '取消提炼' : 'AI 提炼草稿'}
    </button>
  )
  const memory =
    local && !draft && snapshot && (snapshot.status === 'saved' || snapshot.status === 'missing')
  return (
    <main className={'workspace-brief' + (memory ? ' memory-home' : '')}>
      <header>
        {(memory || !local) && <img src={logo} alt="" width="54" height="54" />}
        <div>
          <h1>
            {name} {electronics && <small>电子开发</small>}
          </h1>
          {local ? (
            <button
              className="brief-coordinate"
              title={workspace.path}
              onClick={() =>
                void window.cclinkStudio.fs.revealPath({
                  workspacePath: workspace.path,
                  targetPath: workspace.path,
                })
              }
            >
              {snapshot?.displayPath ?? workspace.path}
            </button>
          ) : (
            <small>
              {remoteWorkspaceSubtitle(workspace)} · {workspace.path}
            </small>
          )}
        </div>
        {!memory && !draft && filled && (
          <button
            disabled={!local}
            title={
              !local
                ? workspace.transport === 'codexhost'
                  ? 'CodexHost 远程项目暂为只读'
                  : '远程项目暂为只读'
                : undefined
            }
            onClick={edit}
          >
            编辑
          </button>
        )}
      </header>
      {settingsError && (
        <small role="alert">
          {settingsError}{' '}
          <button onClick={() => showWorkspaceHome(workspace, 'user', 'workspace')}>
            {workspaceSettingsTitle(workspace)}
          </button>
        </small>
      )}
      {!draft && fileBanner}
      {draft ? (
        <fieldset
          data-workspace-brief-editor
          disabled={busy}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && ['s', 'Enter'].includes(e.key)) {
              e.preventDefault()
              e.stopPropagation()
              void save()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
        >
          <label className="brief-section-title" htmlFor="brief-summary">
            项目用途
          </label>
          <textarea
            id="brief-summary"
            placeholder="用一两句话记下这个项目解决什么问题、给谁用。"
            autoFocus
            aria-label="项目说明"
            maxLength={300}
            value={draft.value.summary}
            onChange={(e) =>
              update({ ...draft, dirty: true, value: { ...draft.value, summary: e.target.value } })
            }
          />
          <small>{draft.value.summary.length}/300</small>
          <h2 className="brief-section-title">常用资料</h2>
          {draft.value.facts.map((f, i) => (
            <div className="brief-input-row" key={f.id}>
              {(['label', 'value'] as const).map((field) => (
                <input
                  key={field}
                  aria-label={(field === 'label' ? '名称' : '内容') + (i + 1)}
                  maxLength={field === 'label' ? 16 : 160}
                  placeholder={
                    field === 'label'
                      ? '名称'
                      : electronics
                        ? '文件路径、工艺要求或备注'
                        : '文件路径、网址、命令或备注'
                  }
                  value={f[field]}
                  onChange={(e) =>
                    update({
                      ...draft,
                      dirty: true,
                      value: {
                        ...draft.value,
                        facts: draft.value.facts.map((item, j) =>
                          j === i ? { ...item, [field]: e.target.value } : item,
                        ),
                      },
                    })
                  }
                />
              ))}
              <button
                aria-label={'删除第' + (i + 1) + '条'}
                onClick={() =>
                  update({
                    ...draft,
                    dirty: true,
                    value: { ...draft.value, facts: draft.value.facts.filter((_, j) => j !== i) },
                  })
                }
              >
                ×
              </button>
            </div>
          ))}
          <button
            disabled={draft.value.facts.length >= 10}
            onClick={() =>
              update({
                ...draft,
                dirty: true,
                value: { ...draft.value, facts: [...draft.value.facts, row()] },
              })
            }
          >
            ＋ 添加资料
          </button>
          <footer>
            <button onClick={() => void save()}>保存</button>
            <button onClick={cancel}>取消</button>
            <small>
              提炼草稿会将目录名、README、协作说明与日志标题发给自动任务模型，可能产生费用。
            </small>
            {ai}
            {original && (
              <button
                onClick={() => {
                  update(original)
                }}
              >
                恢复原草稿
              </button>
            )}
            {snapshot?.gitMode.startsWith('git-') && (
              <label>
                <input
                  type="checkbox"
                  checked={draft.tracked}
                  onChange={(e) => update({ ...draft, dirty: true, tracked: e.target.checked })}
                />{' '}
                将项目说明纳入 Git
              </label>
            )}
            {snapshot?.gitMode === 'project-sync' && <small>随项目同步</small>}
          </footer>
          {snapshot &&
            (snapshot.revision !== draft.revision ||
              snapshot.gitMode !== draft.expectedGitMode) && (
              <p role="alert">项目说明已在外部变更，请保留需要的内容后取消并重新编辑。</p>
            )}
        </fieldset>
      ) : snapshot?.status === 'invalid' || snapshot?.status === 'unavailable' ? (
        <div>
          <p>
            {snapshot.status === 'invalid'
              ? '项目说明文件格式有误，原内容已保留。'
              : snapshot.error}
          </p>
          {local && snapshot.status === 'invalid' && (
            <button
              onClick={() =>
                useTabStore.getState().openTab({
                  type: 'editor',
                  filePath: workspace.path + '/' + workspaceBriefPath,
                  title: 'workspace-brief.json',
                  icon: '{}',
                  workspaceRef: workspace,
                })
              }
            >
              打开源文件修复
            </button>
          )}
          <button onClick={() => setReload((n) => n + 1)}>重新加载</button>
        </div>
      ) : memory ? (
        <WorkspaceMemory
          root={workspace.path}
          brief={brief}
          onLegacy={edit}
          valuePart={valuePart}
        />
      ) : filled && brief ? (
        <>
          {brief.summary && <p className="brief-summary">{brief.summary}</p>}
          {brief.facts.length > 0 && <h2 className="brief-section-title">常用资料</h2>}
          {brief.facts.length > 0 && (
            <dl>
              {brief.facts.map((f, i) => (
                <Fragment key={i}>
                  <dt>{f.label}</dt>
                  <dd>
                    {f.value.split(/\s+·\s+/).map((part, j) => (
                      <Fragment key={j}>
                        {j > 0 && ' · '}
                        {valuePart(part)}
                      </Fragment>
                    ))}
                  </dd>
                </Fragment>
              ))}
            </dl>
          )}
        </>
      ) : snapshot && local ? (
        <div className="brief-empty">
          <p>项目说明</p>
          <button onClick={edit}>写说明</button> {ai}
        </div>
      ) : null}
      {!draft && (
        <nav aria-label="快速开工">
          <button onClick={() => useUIStore.getState().showPanel('files')}>浏览文件</button>
          {local && electronics && (
            <button onClick={() => useUIStore.getState().showPanel('production')}>生产检查</button>
          )}
          <button onClick={() => execute('agent.newConversation')}>新建会话</button>
          {!terminalReason && (
            <button onClick={() => execute('terminal.newTab')}>
              {local ? '终端' : '远程终端'}
            </button>
          )}
          <button onClick={() => execute('workspace.progress')}>项目进度</button>
          {memory && !filled && <button onClick={edit}>写说明</button>}
        </nav>
      )}
      {message && <p role="status">{message}</p>}
    </main>
  )
}
