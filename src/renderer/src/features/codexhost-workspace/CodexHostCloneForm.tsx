import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import {
  cloneTokenSchema,
  isCloneFolderName,
  parseRemoteCloneRepository,
} from '@shared/git/remote-clone'
import { IconClose } from '../../components/common/Icons'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import type { InlineOpenError } from './codexhost-workspace-picker-model'
import './codexhost-folder-picker.css'
import './codexhost-clone-form.css'

type OptionsState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; connected: boolean; enabled: boolean; reason?: string }

type Phase =
  | { kind: 'form'; notice?: { tone: 'bad' | 'warn'; message: string } }
  | { kind: 'running'; cancelling: boolean; cancelFailed?: boolean }
  | { kind: 'unknown'; message: string }
  | { kind: 'cloned'; path: string; name: string }

const UNKNOWN_MESSAGE = '与远端的通信中断，无法确认克隆是否完成。'

export interface CodexHostCloneFormProps {
  machine: CodexHostMachine
  cleanMachineName: string
  /** Absolute remote folder the new project folder is created in. */
  parent: string
  /** False outside the remote home folder, where folders can be opened but not listed. */
  browsable: boolean
  /** The picker is opening the cloned folder. */
  opening: boolean
  openError: InlineOpenError | null
  onStartOpen: (path: string, explicitName?: string) => void
  /** `attempted` is true once a clone was sent, so the remote folder may have changed. */
  onBack: (attempted: boolean) => void
  onRunningChange: (running: boolean) => void
  onOpenRemoteDevices: () => void
}

function describeUrlProblem(value: string): string {
  if (/^(?:https?:\/\/(?:[^/]*@|.*[?#])|ssh:\/\/(?:[^/@]*:[^/]*@|.*[?#]))/iu.test(value)) {
    return '仓库地址不能包含账号、Token、查询参数或片段，请移除后重试。'
  }
  return '暂不支持这个地址。请填写 HTTPS 或 SSH 仓库地址，例如 https://github.com/owner/repo.git。'
}

export function CodexHostCloneForm({
  machine,
  cleanMachineName,
  parent,
  browsable,
  opening,
  openError,
  onStartOpen,
  onBack,
  onRunningChange,
  onOpenRemoteDevices,
}: CodexHostCloneFormProps): React.ReactElement {
  const id = useId()
  const [options, setOptions] = useState<OptionsState>({ kind: 'loading' })
  const [optionsAttempt, setOptionsAttempt] = useState(0)
  const [url, setUrl] = useState('')
  const [editedName, setEditedName] = useState<string | null>(null)
  /** A temporary token may be used for this exact target; `open` shows the token dialog. */
  const [tokenAsk, setTokenAsk] = useState<{ reason: string; open: boolean } | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: 'form' })
  const [check, setCheck] = useState<{ checking: boolean; message: string } | null>(null)
  /** The failed request that allows one temporary token; main revokes it on cancelClone. */
  const challenge = useRef<string | null>(null)
  const checkRequest = useRef(0)
  const submitButton = useRef<HTMLButtonElement>(null)
  /** Only the request stored here may change this view or open a project. */
  const activeRequest = useRef<string | null>(null)
  const cancelWanted = useRef(false)
  const attempted = useRef(false)
  const startOpen = useRef(onStartOpen)

  const repo = parseRemoteCloneRepository(url.trim())
  const github = repo?.kind === 'github-https'
  const urlProblem = url.trim() && !repo ? describeUrlProblem(url.trim()) : ''
  const name = (editedName ?? repo?.name ?? '').trim()
  const nameValid = isCloneFolderName(name)
  const nameProblem =
    !nameValid && (editedName !== null || repo)
      ? '请输入有效的子目录名，只能是单个文件夹名，不能包含路径或特殊字符。'
      : ''
  const base = parent.replace(/\/+$/u, '')
  const target = base + '/' + (name || '…')
  const running = phase.kind === 'running'
  const canSubmit =
    phase.kind === 'form' &&
    !opening &&
    options.kind === 'ready' &&
    options.enabled &&
    !!repo &&
    nameValid

  useEffect(() => {
    startOpen.current = onStartOpen
  }, [onStartOpen])

  useEffect(() => {
    onRunningChange(running)
  }, [onRunningChange, running])

  useEffect(() => {
    let live = true
    const load = async (): Promise<void> => {
      let next: OptionsState
      try {
        const result = await window.cclinkStudio.codexHostWorkspace.cloneOptions({
          machineId: machine.id,
        })
        next = result.success
          ? { kind: 'ready', ...result.value }
          : { kind: 'error', message: result.error.message }
      } catch {
        next = { kind: 'error', message: '暂时无法确认克隆条件，请重试。' }
      }
      if (live) setOptions(next)
    }
    void load()
    return () => {
      live = false
    }
  }, [machine.id, optionsAttempt])

  // Closing the panel or switching computers stops the clone, revokes a pending token request
  // and drops late results.
  useEffect(() => {
    const api = window.cclinkStudio.codexHostWorkspace
    return () => {
      const pending = [activeRequest.current, challenge.current]
      activeRequest.current = null
      challenge.current = null
      checkRequest.current++
      for (const requestId of pending)
        if (requestId) void api.cancelClone({ requestId }).catch(() => {})
    }
  }, [])

  useEscapeDismiss(!opening, () => {
    if (tokenAsk?.open) closeToken()
    else if (running) void cancel()
    else goBack()
  })

  function revoke(requestId: string): void {
    void window.cclinkStudio.codexHostWorkspace.cancelClone({ requestId }).catch(() => {})
  }

  function dropChallenge(): void {
    const requestId = challenge.current
    challenge.current = null
    setTokenAsk(null)
    if (requestId) revoke(requestId)
  }

  /** The permission to use a token belongs to the address and name that were tried. */
  function targetEdited(): void {
    if (!challenge.current) return
    dropChallenge()
    setPhase({ kind: 'form' })
  }

  function goBack(): void {
    dropChallenge()
    checkRequest.current++
    onBack(attempted.current)
  }

  function reloadOptions(): void {
    setOptions({ kind: 'loading' })
    setOptionsAttempt((value) => value + 1)
  }

  function closeToken(): void {
    dropChallenge()
    submitButton.current?.focus()
  }

  /** Read-only: an existing folder does not prove that the clone completed. */
  async function checkTarget(): Promise<void> {
    const seq = ++checkRequest.current
    setCheck({ checking: true, message: '' })
    let message: string
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.prepareOpen({
        machineId: machine.id,
        path: target,
      })
      if (!result.success) message = '暂时无法核对：' + result.error.message
      else if (result.value.ok)
        message =
          '目标文件夹已存在，但这不代表克隆已完成。请在远端电脑确认内容完整后，再返回输入完整路径打开。'
      else if (result.value.code === 'WORKSPACE_NOT_FOUND')
        message = '暂未找到目标文件夹。远端任务可能仍在进行，请稍后再核对，不要立即重复克隆。'
      else if (result.value.code === 'NOT_A_DIRECTORY')
        message = '目标位置是一个文件，不是文件夹。请在远端电脑检查。'
      else message = '暂时无法核对：' + result.value.message
    } catch {
      message = '暂时无法核对目标文件夹，请重试。'
    }
    if (seq === checkRequest.current) setCheck({ checking: false, message })
  }

  /** Without a token the remote computer's own Git access is used; main handles any fallback. */
  async function clone(token?: string): Promise<void> {
    if (!canSubmit || !repo || activeRequest.current) return
    let access: { auth: 'remote' } | { auth: 'temporary'; token: string; challengeId: string } = {
      auth: 'remote',
    }
    if (token === undefined) dropChallenge()
    else {
      if (!github || !challenge.current) return
      access = { auth: 'temporary', token, challengeId: challenge.current }
      // Used up by this request; another failure brings its own challenge.
      challenge.current = null
      setTokenAsk(null)
    }
    const requestId = crypto.randomUUID()
    activeRequest.current = requestId
    cancelWanted.current = false
    attempted.current = true
    setPhase({ kind: 'running', cancelling: false })

    let next: Phase
    let ask: typeof tokenAsk = null
    let unwanted = false
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.cloneProject({
        machineId: machine.id,
        requestId,
        parent,
        url: repo.url,
        name,
        ...access,
      })
      const required = !result.success && result.error.code === 'TOKEN_REQUIRED'
      const uncertain = !result.success && result.error.code === 'ACCESS_UNCERTAIN'
      if (result.success) next = { kind: 'cloned', path: result.value.path, name }
      else if (result.error.code === 'CLONE_UNKNOWN')
        next = { kind: 'unknown', message: result.error.message || UNKNOWN_MESSAGE }
      else if ((required || uncertain) && cancelWanted.current) {
        // Nothing was cloned and the user no longer wants it, so do not ask for a token.
        unwanted = true
        next = { kind: 'form', notice: { tone: 'warn', message: '已取消克隆。' } }
      } else {
        // An unclear refusal may be a wrong address, so only the user can open the dialog.
        if (github && (required || uncertain))
          ask = { reason: result.error.message, open: required }
        next = {
          kind: 'form',
          notice: { tone: cancelWanted.current ? 'warn' : 'bad', message: result.error.message },
        }
      }
    } catch {
      // The request may already have reached the remote computer, so this is not a plain failure.
      next = { kind: 'unknown', message: UNKNOWN_MESSAGE }
    }

    if (activeRequest.current !== requestId) return
    activeRequest.current = null
    if (unwanted) revoke(requestId)
    challenge.current = ask ? requestId : null
    setPhase(next)
    setTokenAsk(ask)
    // Conditions may have changed. Not while a token may be entered: reloading blocks its submit.
    if (next.kind === 'form' && !ask) reloadOptions()
    if (next.kind === 'cloned' && !cancelWanted.current) startOpen.current(next.path, next.name)
  }

  async function cancel(): Promise<void> {
    const requestId = activeRequest.current
    if (!requestId || phase.kind !== 'running' || phase.cancelling) return
    cancelWanted.current = true
    setPhase({ kind: 'running', cancelling: true })
    let accepted: boolean
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.cancelClone({ requestId })
      accepted = result.success
    } catch {
      accepted = false
    }
    // Once accepted, cloneProject itself reports how the remote task ended.
    if (!accepted && activeRequest.current === requestId)
      setPhase({ kind: 'running', cancelling: false, cancelFailed: true })
  }

  function renderForm(notice: Extract<Phase, { kind: 'form' }>['notice']): React.ReactElement {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void clone()
        }}
      >
        <div className="chf-clone-body">
          <div className="chf-clone-field">
            <label htmlFor={id + '-url'}>仓库地址</label>
            <input
              id={id + '-url'}
              value={url}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="https://github.com/owner/repo.git"
              aria-invalid={!!urlProblem}
              aria-describedby={id + '-url-hint'}
              onChange={(event) => {
                targetEdited()
                setUrl(event.target.value)
              }}
            />
            <small
              id={id + '-url-hint'}
              className={urlProblem ? 'bad' : undefined}
              role={urlProblem ? 'alert' : undefined}
            >
              {urlProblem || '支持 HTTPS 和 SSH 仓库地址'}
            </small>
          </div>
          <div className="chf-clone-row">
            <div className="chf-clone-field">
              <label htmlFor={id + '-parent'}>远端父目录</label>
              <input id={id + '-parent'} value={parent} title={parent} readOnly />
            </div>
            <div className="chf-clone-field">
              <label htmlFor={id + '-name'}>子目录名</label>
              <input
                id={id + '-name'}
                value={editedName ?? repo?.name ?? ''}
                autoComplete="off"
                spellCheck={false}
                placeholder="根据仓库地址自动填写"
                aria-invalid={!!nameProblem}
                aria-describedby={nameProblem ? id + '-name-hint' : undefined}
                onChange={(event) => {
                  targetEdited()
                  setEditedName(event.target.value)
                }}
              />
            </div>
          </div>
          {nameProblem && (
            <small id={id + '-name-hint'} className="bad" role="alert">
              {nameProblem}
            </small>
          )}
          <div className="chf-clone-target">
            <span>完整远端目标</span>
            <code>{target}</code>
            <small>在“{cleanMachineName}”上新建这个文件夹并克隆，不会覆盖已有目录。</small>
          </div>
          {renderOptions()}
          {notice && (
            <div className={'chs-picker-callout ' + notice.tone} role="alert">
              {notice.message}
              {tokenAsk && !tokenAsk.open && (
                <>
                  <span>请先确认仓库地址无误。如果是私有仓库，可改用临时 Token。</span>
                  <button
                    type="button"
                    className="chs-picker-link-btn"
                    onClick={() => setTokenAsk({ ...tokenAsk, open: true })}
                  >
                    地址无误，改用临时 Token
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <footer>
          <span>目标电脑：{cleanMachineName}</span>
          <button type="button" className="chs-picker-secondary-btn" onClick={goBack}>
            取消
          </button>
          <button
            ref={submitButton}
            type="submit"
            className="chs-picker-primary-btn"
            disabled={!canSubmit}
          >
            克隆并打开
          </button>
        </footer>
      </form>
    )
  }

  function renderOptions(): React.ReactElement {
    if (options.kind === 'loading')
      return <small aria-live="polite">正在确认克隆条件和 GitHub 连接状态…</small>
    if (options.kind === 'error')
      return (
        <div className="chs-picker-callout warn" role="alert">
          {options.message}
          <button type="button" className="chs-picker-link-btn" onClick={reloadOptions}>
            重新检查
          </button>
        </div>
      )
    if (!options.enabled)
      return (
        <div className="chs-picker-callout warn" role="alert">
          {options.reason || '当前连接暂不支持从 Git 克隆。'}
          <button type="button" className="chs-picker-link-btn" onClick={reloadOptions}>
            重新检查
          </button>
        </div>
      )
    return (
      <small>
        {repo && !github
          ? '使用远端电脑上已配置的 Git 凭据或 SSH 密钥。'
          : options.connected
            ? '优先使用远端电脑的 Git 权限，需要时使用 Studio 已连接的 GitHub 账号。'
            : '优先使用远端电脑的 Git 权限，需要时再填写仅本次使用的 Token。'}
      </small>
    )
  }

  function renderRunning(state: Extract<Phase, { kind: 'running' }>): React.ReactElement {
    return (
      <div className="chf-clone-body">
        <div className="cclink-panel-state chs-picker-opening-state chf-clone-state" role="status">
          <div className="chs-picker-spinner" aria-hidden="true" />
          <strong>{state.cancelling ? '正在取消克隆…' : '正在克隆“' + name + '”…'}</strong>
          <span>
            {cleanMachineName} · {target}
          </span>
          <small>
            {state.cancelling
              ? '正在等待远端确认，完成后会显示结果。'
              : '由远端电脑直接下载，仓库较大时需要更久。关闭窗口会取消克隆。'}
          </small>
          {state.cancelFailed && <small className="bad">取消请求未送达，克隆可能仍在进行。</small>}
          <button
            type="button"
            className="chs-picker-secondary-btn"
            disabled={state.cancelling}
            onClick={() => void cancel()}
          >
            {state.cancelFailed ? '重试取消' : '取消克隆'}
          </button>
        </div>
      </div>
    )
  }

  function renderUnknown(message: string): React.ReactElement {
    return (
      <>
        <div className="chf-clone-body">
          <div className="chs-picker-callout warn" role="alert">
            <strong>克隆结果待确认</strong>
            <span>{message}</span>
            <span>
              为避免重复克隆，Studio 不会自动重试。
              {browsable
                ? '请返回目录，检查目标文件夹是否完整。'
                : '目标在主目录之外，无法浏览，但可以核对文件夹是否存在。'}
            </span>
          </div>
          <div className="chf-clone-target">
            <span>完整远端目标</span>
            <code>{target}</code>
            {check && (
              <small role="status">{check.checking ? '正在核对目标文件夹…' : check.message}</small>
            )}
          </div>
        </div>
        <footer>
          <span>目标电脑：{cleanMachineName}</span>
          {browsable ? (
            <button type="button" className="chs-picker-primary-btn" onClick={goBack}>
              返回目录检查
            </button>
          ) : (
            <>
              <button type="button" className="chs-picker-secondary-btn" onClick={goBack}>
                返回
              </button>
              <button
                type="button"
                className="chs-picker-primary-btn"
                disabled={check?.checking}
                onClick={() => void checkTarget()}
              >
                核对目标文件夹
              </button>
            </>
          )}
        </footer>
      </>
    )
  }

  function renderCloned(state: Extract<Phase, { kind: 'cloned' }>): React.ReactElement {
    const authFailed =
      openError?.code === 'AUTH_FAILED' || openError?.code === 'LOCAL_TOKEN_REJECTED'
    return (
      <>
        <div className="chf-clone-body">
          <div
            className={'chs-picker-callout ' + (openError ? 'bad' : '')}
            role={openError ? 'alert' : 'status'}
          >
            <strong>
              {opening
                ? '克隆完成，正在打开项目…'
                : openError
                  ? '克隆已完成，但打开失败'
                  : '克隆已完成，项目尚未打开'}
            </strong>
            {openError && (
              <span>
                {openError.title}。{openError.body}
              </span>
            )}
            {authFailed && (
              <button type="button" className="chs-picker-link-btn" onClick={onOpenRemoteDevices}>
                更新连接
              </button>
            )}
          </div>
          <div className="chf-clone-target">
            <span>项目位置</span>
            <code>{state.path}</code>
          </div>
        </div>
        <footer>
          <span>目标电脑：{cleanMachineName}</span>
          <button
            type="button"
            className="chs-picker-secondary-btn"
            disabled={opening}
            onClick={goBack}
          >
            返回目录
          </button>
          <button
            type="button"
            className="chs-picker-primary-btn"
            disabled={opening}
            onClick={() => onStartOpen(state.path, state.name)}
          >
            {openError ? '重试打开' : '打开项目'}
          </button>
        </footer>
      </>
    )
  }

  return (
    <div className="chf chf-clone">
      <div className="chf-clone-title">
        {phase.kind === 'form' && (
          <button type="button" className="chs-picker-back" onClick={goBack}>
            ← 返回目录
          </button>
        )}
        <strong>从 Git 克隆到 {cleanMachineName}</strong>
      </div>
      {phase.kind === 'form'
        ? renderForm(phase.notice)
        : phase.kind === 'running'
          ? renderRunning(phase)
          : phase.kind === 'unknown'
            ? renderUnknown(phase.message)
            : renderCloned(phase)}
      {tokenAsk?.open && repo && github && (
        <TemporaryTokenDialog
          reason={tokenAsk.reason}
          source={'github.com/' + repo.owner + '/' + repo.name}
          destination={cleanMachineName + ' · ' + target}
          onClose={closeToken}
          onSubmit={(token) => void clone(token)}
        />
      )}
    </div>
  )
}

/** The token lives only in this uncontrolled input and is wiped on every way out. */
function TemporaryTokenDialog({
  reason,
  source,
  destination,
  onClose,
  onSubmit,
}: {
  reason: string
  source: string
  destination: string
  onClose: () => void
  onSubmit: (token: string) => void
}): React.ReactElement {
  const id = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [filled, setFilled] = useState(false)
  const [problem, setProblem] = useState('')

  useLayoutEffect(() => {
    const element = input.current
    element?.focus()
    return () => {
      if (element) element.value = ''
    }
  }, [])

  function takeToken(): string {
    const element = input.current
    if (!element) return ''
    const token = element.value.trim()
    element.value = ''
    setFilled(false)
    return token
  }

  function leave(action: () => void): void {
    takeToken()
    action()
  }

  function confirm(): void {
    const token = takeToken()
    if (!token) return
    const parsed = cloneTokenSchema.safeParse(token)
    if (parsed.success) {
      onSubmit(token)
      return
    }
    setProblem(
      parsed.error.issues.some((issue) => issue.code === 'too_big')
        ? 'Token 过长，请确认只粘贴了 Token 本身，然后重新输入。'
        : 'Token 格式不正确，只能包含英文字母、数字、下划线和连字符，请重新输入。',
    )
    input.current?.focus()
  }

  function keepFocusInside(event: React.KeyboardEvent): void {
    if (event.key !== 'Tab') return
    const controls = Array.from(
      dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input') ?? [],
    )
    const edge = event.shiftKey ? controls[0] : controls.at(-1)
    if (document.activeElement !== edge) return
    event.preventDefault()
    ;(event.shiftKey ? controls.at(-1) : controls[0])?.focus()
  }

  return (
    <div
      className="chf-token-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) leave(onClose)
      }}
    >
      <div
        ref={dialog}
        className="chf-token"
        role="dialog"
        aria-modal="true"
        aria-labelledby={id + '-title'}
        aria-describedby={id + '-reason'}
        onKeyDown={keepFocusInside}
      >
        <div className="chf-token-head">
          <strong id={id + '-title'}>临时 Git Token</strong>
          <button
            type="button"
            className="chs-picker-close"
            aria-label="关闭 Token 窗口"
            onClick={() => leave(onClose)}
          >
            <IconClose size={14} />
          </button>
        </div>
        <div className="chf-token-body">
          <div id={id + '-reason'} className="chs-picker-callout warn">
            {reason}
          </div>
          <dl>
            <dt>源仓库</dt>
            <dd>{source}</dd>
            <dt>克隆到</dt>
            <dd>{destination}</dd>
          </dl>
          <div className="chf-clone-field">
            <label htmlFor={id + '-token'}>GitHub Token</label>
            <input
              ref={input}
              id={id + '-token'}
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!problem}
              aria-describedby={problem ? id + '-problem' : undefined}
              onChange={(event) => {
                setFilled(!!event.target.value.trim())
                setProblem('')
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                confirm()
              }}
            />
            {problem && (
              <small id={id + '-problem'} className="bad" role="alert">
                {problem}
              </small>
            )}
            <small>仅用于本次克隆，不会保存。建议使用只读且限定仓库的 Token。</small>
          </div>
        </div>
        <div className="chf-token-foot">
          <button type="button" className="chs-picker-secondary-btn" onClick={() => leave(onClose)}>
            取消
          </button>
          <button
            type="button"
            className="chs-picker-primary-btn"
            disabled={!filled}
            onClick={confirm}
          >
            继续
          </button>
        </div>
      </div>
    </div>
  )
}
