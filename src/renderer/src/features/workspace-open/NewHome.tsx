import { createHomeDraft } from './home-v2-draft'
import { hasV2Header, readProjectHome } from '@shared/project-home-v2'
import { useEffect, useRef, useState } from 'react'
import { ChatConsentDialog } from '../codexhost-workspace/ChatConsentDialog'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { draftKey, putDraft, sendHome, openHomeSession, useRemoteHomes } from './remote-home'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { studioHomeFile, studioHomeLimit } from '@shared/studio-home'
import { useFsStore } from '../../stores/fs-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useHomeRefresh } from './home-refresh'
import { homeErrorReason } from './home-error'
import { parseStudioHome, isLegacyHome } from './studio-home-document'

export function NewHome({
  root,
  name,
  reload,
  remote,
  existing,
  failed,
  onView,
}: {
  remote?: RemoteWorkspaceRef
  existing?: boolean
  failed?: boolean
  onView?: () => void
  root: string
  name: string
  reload: () => Promise<void>
}) {
  const [localDraft, setLocalDraft] = useState<string>()
  const key = remote ? draftKey(remote) : ''
  const receipt = useRemoteHomes((s) => s.drafts[key])
  const draft = remote ? receipt?.text : localDraft
  const host = remote?.transport === 'codexhost'
  const [consent, setConsent] = useState<'generate' | 'save'>()
  const [copy, setCopy] = useState('')
  const mounted = useRef(true)
  const generation = useWorkspaceStore((s) => s.generation)
  function current() {
    const state = useWorkspaceStore.getState()
    return (
      mounted.current &&
      generation === state.generation &&
      (!remote || workspaceRefKey(state.activeWorkspaceRef) === workspaceRefKey(remote))
    )
  }
  function setDraft(text?: string) {
    setCopy('')
    if (remote) putDraft(key, text === undefined ? undefined : { text })
    else setLocalDraft(text)
  }
  const { setDrafting } = useHomeRefresh()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'generate' | 'save'>()
  const request = useRef<string | undefined>(undefined)
  const editing = !remote && (draft !== undefined || busy === 'generate')
  useEffect(() => {
    setDrafting?.(editing)
    return () => setDrafting?.(false)
  }, [editing, setDrafting])
  function cancel() {
    if (request.current)
      void window.cclinkStudio.workspaceState.cancelBrief(request.current).catch(() => {})
    request.current = undefined
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      cancel()
    }
  }, [])
  async function run(action: 'generate' | 'save', confirmed = false) {
    if (!current() || busy || receipt?.pending) return
    setError('')
    if (action === 'save') {
      if (!draft || existing || failed) return
      const error = hasV2Header(draft)
        ? readProjectHome(draft).error
        : isLegacyHome(draft)
          ? parseStudioHome(draft).warnings.join('；')
          : undefined
      if (error) {
        setError(error)
        return
      }
      if (draft.includes('\0') || new TextEncoder().encode(draft).length > studioHomeLimit) {
        setError('请使用不超过 128 KB 的 UTF-8 文本。')
        return
      }
    }
    if (host && remote) {
      setBusy('save')
      try {
        const api = window.cclinkStudio.codexHostWorkspace
        const response = await api.listSessions({ ref: remote })
        if (!current()) return
        if (!response.success) throw Error(response.error.message)
        if (!response.value.chatEnabled) {
          if (!confirmed) {
            setConsent(action)
            return
          }
          const enabled = await api.setChatEnabled({ machineId: remote.endpointId, enabled: true })
          if (!enabled.success) throw Error(enabled.error.message)
          if (!current()) return
          void useCodexHostSessionStore.getState().loadWorkspace(remote)
        }
      } catch (e) {
        setError(homeErrorReason(e))
        return
      } finally {
        setBusy(undefined)
      }
    }
    if (action === 'generate') await generate()
    else if (remote && draft) await sendHome(remote, draft, current)
    else await save()
  }
  async function generate() {
    if (request.current) return
    const id = crypto.randomUUID()
    request.current = id
    setBusy('generate')
    setError('')
    try {
      if (remote) {
        const text = await window.cclinkStudio.workspaceState.draftRemoteHome(remote, id)
        if (request.current === id && current()) setDraft(createHomeDraft(name, text))
        return
      }
      const result = await window.cclinkStudio.workspaceState.homeFile(root, {
        action: 'draft',
        id,
      })
      if (result.status === 'draft' && request.current === id)
        setDraft(createHomeDraft(name, result.text))
    } catch (e) {
      if (request.current === id)
        setError('生成失败：' + homeErrorReason(e) + '。也可以用模板创建。')
    } finally {
      if (request.current === id) {
        request.current = undefined
        setBusy(undefined)
      }
    }
  }
  async function save() {
    if (!draft || busy) return
    setBusy('save')
    setError('')
    const generation = useWorkspaceStore.getState().generation
    try {
      await window.cclinkStudio.workspaceState.homeFile(root, { action: 'create', text: draft })
      setDraft(undefined)
      if (useWorkspaceStore.getState().generation === generation)
        void useFsStore.getState().refreshWorkspace()
    } catch (e) {
      setError('未能创建首页：' + homeErrorReason(e) + '。已有文件不会被覆盖。')
    } finally {
      setBusy(undefined)
      await reload()
    }
  }
  return (
    <section className={'studio-home-create' + (remote ? ' remote-home-create' : '')}>
      {consent && remote && (
        <ChatConsentDialog
          machineName={remote.endpointName || '当前远程主机'}
          onCancel={() => setConsent(undefined)}
          onConfirmed={() => {
            setConsent(undefined)
            void run(consent, true)
          }}
        />
      )}
      <strong>{draft !== undefined ? '预览并编辑首页草稿' : '用项目文件管理首页'}</strong>
      {draft === undefined ? (
        <p>
          根目录还没有 {studioHomeFile}。
          {remote
            ? host
              ? '该主机的只读 AI 会话将参考筛选后的目录和 README 摘要起草'
              : '将把筛选后的远程目录名称和 README 摘要交给 Studio 自动任务模型起草'
            : '生成时会将经过筛选的目录、文档、日志和近期提交摘要交给自动任务模型'}
          ，可能消耗额度。确认后才创建文件。
        </p>
      ) : (
        <>
          <p>
            {remote
              ? host
                ? '确认后会将草稿发给远程 Agent，用 Node.js 新建 STUDIO_HOME.md。已有文件不会被覆盖，操作可能消耗额度。'
                : '确认后在远程项目根目录新建 STUDIO_HOME.md，不覆盖已有文件。'
              : '保存到项目根目录的 STUDIO_HOME.md，可随 Git 提交。'}
            请核对内容和排期，勿写入私密信息。
          </p>
          <textarea
            aria-label="首页草稿"
            spellCheck={false}
            rows={15}
            disabled={!!busy || !!receipt?.pending || !!consent}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              setError('')
            }}
          />
        </>
      )}
      {(error || receipt?.error) && <p role="alert">{error || receipt?.error}</p>}
      {existing && !receipt?.error && <p role="alert">远端已有首页，保留了当前草稿。</p>}
      {receipt?.pending && (
        <p role="status">
          {receipt.pending === 'sending'
            ? '正在提交创建请求…'
            : receipt.pending === 'uncertain' || failed
              ? '创建结果待核对，请重新读取。不会重复提交。'
              : receipt.sessionId
                ? '等待远程创建，请在会话中处理审批。'
                : '正在核对远程文件…'}
        </p>
      )}
      {copy && <p role="status">{copy}</p>}
      <div>
        {busy === 'generate' ? (
          <>
            <span role="status">正在生成首页…</span>
            <button
              onClick={() => {
                cancel()
                setBusy(undefined)
              }}
            >
              取消生成
            </button>
          </>
        ) : draft !== undefined ? (
          <>
            {existing ? (
              <button onClick={onView}>查看已有首页</button>
            ) : receipt?.pending ? (
              !failed && (
                <button disabled={receipt.pending === 'sending'} onClick={() => void reload()}>
                  重新读取
                </button>
              )
            ) : (
              <button
                disabled={!!busy || !draft.trim() || failed || !!consent}
                onClick={() => void run('save')}
              >
                确认创建首页
              </button>
            )}
            {remote && receipt?.sessionId && (
              <button onClick={() => openHomeSession(remote, receipt.sessionId!)}>
                查看创建会话
              </button>
            )}
            {remote && (
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(draft).then(
                    () => setCopy('草稿已复制'),
                    () => setCopy('复制失败，请手动复制'),
                  )
                }
              >
                复制草稿
              </button>
            )}
            <button
              disabled={!!busy || receipt?.pending === 'sending' || !!consent}
              onClick={() => {
                if (
                  receipt?.pending &&
                  !window.confirm(
                    '远程创建可能仍在进行。放弃草稿会停止核对，不会撤销已发出的请求。继续吗？',
                  )
                )
                  return
                setDraft(undefined)
                setError('')
              }}
            >
              放弃草稿
            </button>
          </>
        ) : (
          <>
            <button disabled={!!busy || !!consent} onClick={() => void run('generate')}>
              AI 生成首页
            </button>
            <button
              disabled={!!busy || !!consent}
              onClick={() => {
                setError('')
                setDraft(createHomeDraft(name))
              }}
            >
              用模板创建
            </button>
          </>
        )}
      </div>
    </section>
  )
}
