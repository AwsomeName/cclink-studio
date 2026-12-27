import React, { useEffect, useRef, useState } from 'react'
import type {
  CodexHostConnectFailure,
  VerifiedCodexHostManifest,
  CodexHostInputPreview,
  CodexHostOriginKind,
  CodexHostSaveOutcome,
  ComputeSlotBoard,
  LocalCodexHostCandidate,
} from '@shared/compute-slots'
import { useEscapeDismiss } from '../../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../common/floating-surface-registry'
import './compute-slots.css'

export type CodexHostDialogMode =
  | { kind: 'add' }
  | { kind: 'update'; nodeId: string; name: string; host: string }

const KIND_LABEL: Record<CodexHostOriginKind, string> = {
  loopback: '本机',
  lan: '局域网 · HTTP 明文',
  tailscale: 'Tailscale',
  https: 'HTTPS 加密',
  'relay-v2': 'Relay v2 · 端到端加密',
}

type Outcome = Exclude<CodexHostSaveOutcome, { status: 'saved' }> | null

export function CodexHostConnectionDialog(props: {
  mode: CodexHostDialogMode
  localCandidate: LocalCodexHostCandidate | null
  onUseLocalImport: () => void
  hasRemoteHost?: boolean
  onSaved: (board: ComputeSlotBoard, nodeId: string) => void
  onClose: () => void
}): React.ReactElement {
  const api = window.cclinkStudio.computeSlots
  const { mode } = props
  const updating = mode.kind === 'update'
  const [manual, setManual] = useState(false)
  const [draft, setDraft] = useState('')
  const draftId = useRef('')
  const [origin, setOrigin] = useState('')
  const [token, setToken] = useState('')
  const [manualClipboardTokenId, setManualClipboardTokenId] = useState('')
  const [clipboardEmptyNotice, setClipboardEmptyNotice] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<CodexHostInputPreview | null>(null)
  const [showGuide, setShowGuide] = useState(!updating)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>(null)
  const [error, setError] = useState<string | null>(null)
  const [blockedUntil, setBlockedUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const requestRef = useRef(0)
  const [verified, setVerified] = useState<VerifiedCodexHostManifest | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [gui, setGui] = useState(updating || Boolean(props.hasRemoteHost))
  const [route, setRoute] = useState('同一 Wi-Fi')
  const [asNew, setAsNew] = useState(false)
  const editId = useRef('')
  const [typing, setTyping] = useState(false)
  const lastId = useRef('')
  const carriedTokenId = useRef('')
  const newId = () => {
    const id = crypto.randomUUID()
    lastId.current = id
    return id
  }
  const rememberToken = (id: string) => {
    carriedTokenId.current = id
    setManualClipboardTokenId(id)
  }
  const release = React.useCallback(() => {
    for (const draftId of new Set([lastId.current, carriedTokenId.current])) {
      if (draftId) void api.clearCodexHostDraft({ draftId })
    }
    lastId.current = ''
    carriedTokenId.current = ''
  }, [api])
  const pasteInputRef = useRef<HTMLTextAreaElement | null>(null)
  const manualOriginInputRef = useRef<HTMLInputElement | null>(null)
  const manualTokenInputRef = useRef<HTMLInputElement | null>(null)

  const close = (): void => {
    requestRef.current++
    draftId.current = ''
    setDraft('')
    setToken('')
    setManualClipboardTokenId('')
    release()
    props.onClose()
  }
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, close)

  useEffect(
    () => () => {
      requestRef.current++
      release()
      draftId.current = ''
    },
    [release],
  )

  const modeKey = mode.kind === 'update' ? `update:${mode.nodeId}` : 'add'
  const prevModeKey = useRef(modeKey)
  useEffect(() => {
    if (prevModeKey.current === modeKey) return
    release()
    setVerified(null)
    setAsNew(false)
    editId.current = ''
    setTyping(false)
    prevModeKey.current = modeKey
    requestRef.current++
    draftId.current = ''
    setManual(false)
    setDraft('')
    setOrigin('')
    setToken('')
    setManualClipboardTokenId('')
    setClipboardEmptyNotice(null)
    setName('')
    setPreview(null)
    setShowGuide(!updating)
    setOutcome(null)
    setError(null)
  }, [modeKey, updating, release])

  useEffect(() => {
    if (blockedUntil <= Date.now()) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [blockedUntil])

  // Keep only a same-length mask while typing. Apply edits to the original in main,
  // including replacements in the middle, so a paused typist never submits a truncated token.
  const editInput = async (
    value: string,
    manualToken: boolean,
    dropped = false,
    caret = value.length,
  ): Promise<void> => {
    const old = manualToken ? token : draft
    let start = 0
    let end = old.length
    let stop = value.length
    const previousId = editId.current
    if (previousId && !dropped) {
      while (start < caret && start < end && start < stop && old[start] === value[start]) start++
      while (end > start && stop > start && old[end - 1] === value[stop - 1]) {
        end--
        stop--
      }
    }
    const request = ++requestRef.current
    const id = newId()
    editId.current = id
    draftId.current = ''
    setVerified(null)
    setOutcome(null)
    setPreview(null)
    setError(null)
    setClipboardEmptyNotice(null)
    const singleEdit = !dropped && (Boolean(previousId) || value.length <= 1)
    setTyping(Boolean(singleEdit))
    const display = manualToken ? setToken : setDraft
    display('•'.repeat(value.length))
    const result = await api.previewCodexHostInput({
      connection: {
        draftId: id,
        text: value.slice(start, stop),
        ...(previousId && !dropped ? { edit: { previousId, start, end } } : {}),
        ...(manualToken ? { origin } : {}),
      },
    })
    if (request !== requestRef.current) return
    if (!result.success) {
      editId.current = ''
      display('')
      setError(result.error.message)
      return
    }
    if (manualToken || (!result.value.ok && result.value.issue === 'bare-token')) rememberToken(id)
    setPreview(result.value)
    if (result.value.ok) draftId.current = id
    if (!singleEdit) {
      editId.current = ''
      display(result.value.ok || manualToken ? '' : result.value.maskedEcho)
    }
  }

  const pasteLinkFromClipboard = async (): Promise<void> => {
    editId.current = ''
    setTyping(false)
    const request = ++requestRef.current
    const id = newId()
    setVerified(null)
    setPreview(null)
    draftId.current = ''
    setOutcome(null)
    setError(null)
    setClipboardEmptyNotice(null)
    const result = await api.previewCodexHostInput({
      connection: { draftId: id },
    })
    if (request !== requestRef.current) return
    if (!result.success) {
      setPreview(null)
      setError(result.error.message)
      return
    }
    const next = result.value
    if (next.ok) {
      draftId.current = id
      setDraft('')
      setPreview(next)

      return
    }
    if (next.issue === 'empty') {
      setDraft('')
      setPreview(null)
      setClipboardEmptyNotice('剪贴板为空，请先去那台电脑复制登录链接')
      pasteInputRef.current?.focus()
      return
    }
    setDraft(next.maskedEcho)
    if (next.issue === 'bare-token') rememberToken(id)
    setPreview(next)
    pasteInputRef.current?.focus()
  }

  const runManualPreview = async (
    nextOrigin: string,
    nextClipboardTokenId: string,
  ): Promise<void> => {
    const request = ++requestRef.current
    const id = newId()
    const connection = { draftId: id, origin: nextOrigin, tokenDraftId: nextClipboardTokenId }
    const result = await api.previewCodexHostInput({ connection })
    if (request !== requestRef.current) return
    if (!result.success) {
      setPreview(null)
      setError(result.error.message)
      return
    }
    setError(null)
    setPreview(result.value)

    if (result.value.ok) {
      draftId.current = id
    }
  }

  const changeOrigin = (value: string) => {
    editId.current = ''
    setToken('')
    setTyping(false)
    setOrigin(value)
    setVerified(null)
    setOutcome(null)
    setPreview(null)
    draftId.current = ''
    requestRef.current++
    if (manualClipboardTokenId) void runManualPreview(value, manualClipboardTokenId)
  }

  const pasteManualTokenFromClipboard = async (): Promise<void> => {
    editId.current = ''
    setTyping(false)
    const request = ++requestRef.current
    const id = newId()
    setVerified(null)
    setPreview(null)
    draftId.current = ''
    setOutcome(null)
    setError(null)
    setClipboardEmptyNotice(null)
    const result = await api.previewCodexHostInput({
      connection: { draftId: id, origin },
    })
    if (request !== requestRef.current) return
    if (!result.success) {
      setPreview(null)
      setError(result.error.message)
      return
    }
    const next = result.value
    if (!next.ok && next.issue === 'empty') {
      setManualClipboardTokenId('')
      setPreview(null)
      setClipboardEmptyNotice('剪贴板为空，请先复制远程访问令牌')
      manualTokenInputRef.current?.focus()
      return
    }
    setToken('')
    rememberToken(id)
    if (!origin.trim()) {
      setPreview(null)
      manualOriginInputRef.current?.focus()
      return
    }
    setPreview(next)
    if (next.ok) {
      draftId.current = id
    }
  }

  const clearPasted = (keepToken = false): void => {
    editId.current = ''
    setTyping(false)
    if (!keepToken) release()
    setVerified(null)
    setAsNew(false)
    setName('')
    draftId.current = ''
    setDraft('')
    setPreview(null)
    setOutcome(null)
    setError(null)
    setClipboardEmptyNotice(null)
    requestRef.current++
  }

  const switchToManual = (prefillOrigin?: string | null): void => {
    const keepToken = preview?.ok === false && preview.issue === 'bare-token'
    clearPasted(keepToken)
    setToken('')
    if (!keepToken) setManualClipboardTokenId('')
    setManual(true)
    setOrigin(prefillOrigin ?? '')
  }

  const switchToPaste = (): void => {
    clearPasted()
    setManual(false)
    setOrigin('')
    setToken('')
    setManualClipboardTokenId('')
  }

  const finish = (result: CodexHostSaveOutcome): void => {
    if (result.status === 'saved') {
      props.onSaved(result.board, result.nodeId)
      close()
      return
    }
    if (result.status === 'failed' && result.failure.retryAfterSec) {
      setBlockedUntil(Date.now() + result.failure.retryAfterSec * 1000)
      setNow(Date.now())
    }
    setOutcome(result)
  }

  const save = async (target?: { nodeId: string }): Promise<void> => {
    const request = requestRef.current
    setSaving(true)
    setError(null)
    setOutcome(null)
    try {
      const input = { draftId: draftId.current }
      if (!verified) {
        const start = performance.now()
        const checked = await api.verifyCodexHostInput({ connection: input })
        if (request !== requestRef.current) return
        if (!checked.success) setError(checked.error.message)
        else if (!checked.value.ok) finish({ status: 'failed', failure: checked.value.failure })
        else {
          setVerified(checked.value.manifest)
          setName(checked.value.manifest.hostname.slice(0, 64))
          setElapsed(Math.round(performance.now() - start))
          const duplicate = checked.value.duplicate
          if (mode.kind === 'update' && checked.value.matchedNodeId !== mode.nodeId) {
            finish({
              status: 'other-machine',
              expectedName: mode.name,
              incomingHostname: checked.value.manifest.hostname,
            })
          } else if (
            duplicate &&
            mode.kind === 'add' &&
            (duplicate.incoming.originKind === 'relay-v2' ||
              duplicate.existing.thisMachine ||
              duplicate.existing.host !== duplicate.incoming.host)
          ) {
            finish(duplicate)
          }
        }
        return
      }
      const nodeId = target?.nodeId ?? (!asNew && mode.kind === 'update' ? mode.nodeId : null)
      const result = nodeId
        ? await api.updateCodexHostConnection({ nodeId, connection: input })
        : await api.addCodexHost({
            connection: input,
            ...(name.trim() ? { name: name.trim() } : {}),
          })
      if (request !== requestRef.current) return
      if (!result.success) setError(result.error.message)
      else finish(result.value)
    } finally {
      setSaving(false)
    }
  }

  const ready = preview?.ok === true && !typing
  const existing = ready && !updating ? preview.existing : null
  const waitSec = Math.max(0, Math.ceil((blockedUntil - now) / 1000))
  const title = updating && !asNew ? `更新连接 · ${mode.name}` : '添加主机'

  return (
    <div className="compute-slots cs-overlay" role="dialog" aria-modal="true" aria-label={title}>
      <form
        className="cs-dialog cs-connect-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          if (
            ready &&
            outcome?.status !== 'duplicate' &&
            outcome?.status !== 'other-machine' &&
            !(existing && verified) &&
            !saving &&
            waitSec === 0
          )
            void save()
        }}
      >
        <h3>
          {title}
          <span className="cs-muted cs-small"> 令牌具有整机访问权限，项目对话需单独开启</span>
        </h3>
        {updating && (
          <p className="cs-muted cs-small">
            当前地址：<code>{mode.host}</code>
            。粘贴这台电脑最新的登录链接，验证通过后才会替换；链接属于别的电脑时会被拦下。
          </p>
        )}

        <button type="button" className="cs-link" onClick={() => setShowGuide(!showGuide)}>
          {showGuide ? '收起左侧引导' : '展开被控端引导'}
        </button>
        <div className={showGuide ? 'cs-pair-columns' : 'cs-pair-single'}>
          {showGuide && (
            <aside className="cs-pair-guide">
              <h4>另一台电脑 · 被控端</h4>
              <p>
                在另一台电脑打开 CodexHost → 设置 → 连接设备，点「复制登录链接」。 已使用 Relay v2
                或 v1 的主机无需更换中转方式。回到这里粘贴并测试连接。
              </p>
              <details>
                <summary>其他方式获取链接</summary>
                <label>
                  准备方式
                  <select
                    value={gui ? 'gui' : 'cli'}
                    onChange={(e) => setGui(e.target.value === 'gui')}
                  >
                    <option value="cli">终端命令行</option>
                    <option value="gui">已有 CodexHost 界面</option>
                  </select>
                </label>
                {!gui && (
                  <>
                    <p>请使用兼容的 Node.js 版本（例如 22.19+ 的 22.x），再运行</p>
                    <code>npm i -g @codexhost/cli</code>
                    <details>
                      <summary>command not found？</summary>
                      <code>
                        npx @codexhost/cli web pair{route === '同一 Wi-Fi' ? ' --lan' : ''}
                      </code>
                      <p>也可直接运行</p>
                      <code>
                        {'"$(npm prefix -g)/bin/codexhost" web pair'}
                        {route === '同一 Wi-Fi' ? ' --lan' : ''}
                      </code>
                    </details>
                  </>
                )}
                <label>
                  连接方式
                  <select value={route} onChange={(e) => setRoute(e.target.value)}>
                    {['同一 Wi-Fi', 'Tailscale', '官方加密中转'].map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <h4>获取登录链接</h4>
                {gui ? (
                  <p>打开设置 → 连接设备，启用{route}，点「复制登录链接」。</p>
                ) : (
                  <code>codexhost web pair{route === '同一 Wi-Fi' ? ' --lan' : ''}</code>
                )}
                <p>
                  {route === '同一 Wi-Fi'
                    ? '首次开启会重启一次 Web 服务。请使用受信任 Wi-Fi。'
                    : route === 'Tailscale'
                      ? '两机登录同一 Tailscale，在向导选择 Tailscale。'
                      : '在向导选择官方加密中转，两机可跨网连接。'}
                </p>
              </details>
              <h4>传到本机</h4>
              <p>
                复制登录链接、URL / Token 两行或 --json 整行。使用通用剪贴板、AirDrop
                或私聊发给自己，请勿发到公开群。
              </p>
            </aside>
          )}
          <section className="cs-pair-local">
            <h4>当前电脑 · Studio</h4>
            {props.localCandidate && !updating && (
              <button type="button" onClick={props.onUseLocalImport}>
                接入本机 CodexHost
              </button>
            )}
            {outcome?.status === 'duplicate' ? (
              <DuplicateView
                outcome={outcome}
                saving={saving}
                onUpdate={() => void save({ nodeId: outcome.existing.nodeId })}
                onCancel={close}
              />
            ) : (
              <>
                {!manual &&
                  (ready ? (
                    <PreviewCard
                      preview={preview}
                      onClear={() => clearPasted()}
                      connected={Boolean(verified)}
                      label={
                        preview.sourceFormat === 'pair-json'
                          ? '来自 web pair --json'
                          : preview.sourceFormat === 'url-token-lines'
                            ? '来自 URL / Token 两行'
                            : '来自登录链接'
                      }
                    />
                  ) : (
                    <div className="cs-field">
                      <div className="cs-field-head">
                        <label htmlFor="cs-codexhost-link">登录链接</label>
                        <button
                          type="button"
                          className="cs-paste-action"
                          onClick={() => void pasteLinkFromClipboard()}
                        >
                          从剪贴板粘贴
                        </button>
                      </div>
                      <textarea
                        data-studio-credential=""
                        id="cs-codexhost-link"
                        ref={pasteInputRef}
                        className="cs-paste"
                        value={draft}
                        maxLength={8192}
                        autoFocus
                        rows={3}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={
                          '粘贴 Relay v2、v1 或直连链接，例如 http://192.168.1.20:4400/#token=…\n也支持粘贴 codexhost web pair --json 的整行输出'
                        }
                        onDrop={(event) => {
                          event.preventDefault()
                          void editInput(event.dataTransfer.getData('text/plain'), false, true)
                        }}
                        onPaste={(event) => {
                          event.preventDefault()
                          void pasteLinkFromClipboard()
                        }}
                        onChange={(event) =>
                          void editInput(
                            event.target.value,
                            false,
                            false,
                            event.target.selectionStart ?? 0,
                          )
                        }
                      />
                    </div>
                  ))}

                {manual && (
                  <div className="cs-manual">
                    <button type="button" className="cs-link" onClick={switchToPaste}>
                      ← 回到粘贴整条链接
                    </button>
                    <label>
                      地址
                      <input
                        ref={manualOriginInputRef}
                        value={origin}
                        maxLength={2048}
                        autoFocus={!origin}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) => changeOrigin(event.target.value)}
                        placeholder="http://192.168.1.20:4400 或 https://名称.r.chost.dev"
                      />
                    </label>
                    <div className="cs-field">
                      <div className="cs-field-head">
                        <label htmlFor="cs-codexhost-token">远程访问令牌</label>
                        <button
                          type="button"
                          className="cs-paste-action"
                          onClick={() => void pasteManualTokenFromClipboard()}
                        >
                          从剪贴板粘贴
                        </button>
                      </div>
                      <input
                        id="cs-codexhost-token"
                        ref={manualTokenInputRef}
                        type="password"
                        value={token}
                        maxLength={8192}
                        autoFocus={Boolean(origin)}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={
                          manualClipboardTokenId
                            ? '已从剪贴板读取令牌（直接输入可覆盖）'
                            : '粘贴或输入远程访问令牌'
                        }
                        onPaste={(event) => {
                          event.preventDefault()
                          void pasteManualTokenFromClipboard()
                        }}
                        onDrop={(event) => {
                          event.preventDefault()
                          void editInput(event.dataTransfer.getData('text/plain'), true, true)
                        }}
                        onChange={(event) =>
                          void editInput(
                            event.target.value,
                            true,
                            false,
                            event.target.selectionStart ?? 0,
                          )
                        }
                      />
                    </div>
                    {ready && (
                      <p className="cs-muted cs-small">
                        已识别 {preview.host} · {KIND_LABEL[preview.originKind]} · 令牌{' '}
                        {preview.maskedToken}
                      </p>
                    )}
                  </div>
                )}

                {typing && (
                  <button
                    type="button"
                    disabled={!preview}
                    onClick={() => {
                      setTyping(false)
                      editId.current = ''
                      setToken('')
                      setDraft(preview && !preview.ok ? preview.maskedEcho : '')
                    }}
                  >
                    识别输入
                  </button>
                )}
                {clipboardEmptyNotice && (
                  <p className="cs-callout cs-callout-warn" role="status">
                    {clipboardEmptyNotice}
                  </p>
                )}

                {preview && !typing && !preview.ok && preview.issue !== 'empty' && (
                  <IssueView
                    preview={preview}
                    localCandidate={props.localCandidate}
                    onUseLocalImport={props.onUseLocalImport}
                    onClear={switchToPaste}
                    onManual={() => switchToManual(preview.prefillOrigin)}
                  />
                )}

                {ready && preview.originKind === 'lan' && (
                  <p className="cs-callout cs-callout-warn">
                    <strong>局域网明文传输（HTTP）</strong>
                    ：令牌会以明文经过当前局域网，只建议在自己信任的 Wi‑Fi
                    使用。跨网络或公共网络请改用 Tailscale HTTPS 或加密中转。
                  </p>
                )}

                {existing && (
                  <div className="cs-callout cs-callout-info">
                    这个地址已经在看板上：“{existing.name}”。
                    <button
                      type="button"
                      className="cs-primary"
                      disabled={saving || waitSec > 0}
                      onClick={() => void save({ nodeId: existing.nodeId })}
                    >
                      {saving
                        ? '正在验证…'
                        : verified
                          ? `用此链接更新“${existing.name}”`
                          : '测试连接'}
                    </button>
                  </div>
                )}

                {saving && !verified && (
                  <p role="status">正在测试连接… 核验网络、令牌和版本与 nodeId</p>
                )}
                {verified && (
                  <div className="cs-preview" role="status">
                    <div>
                      ✓ 网络可达 · {ready && preview.host} · {elapsed} ms
                    </div>
                    <div>✓ 令牌有效</div>
                    <div>
                      ✓ 版本兼容 · v{verified.version} · {verified.platform} · {verified.hostname} ·{' '}
                      {verified.nodeId}
                    </div>
                  </div>
                )}
                {verified && !existing && (!updating || asNew) && (
                  <label>
                    <span>
                      名称
                      <span className="cs-muted cs-small">（选填，留空自动使用对方主机名）</span>
                    </span>
                    <input
                      value={name}
                      maxLength={64}
                      placeholder="例如：书房 Mac"
                      onChange={(event) => setName(event.target.value)}
                    />
                  </label>
                )}

                {!manual && (
                  <div className="cs-guide">
                    {!manual && !ready && (
                      <button
                        type="button"
                        className="cs-link"
                        onClick={() => switchToManual(null)}
                      >
                        ▸ 改为分别填写地址和令牌
                      </button>
                    )}
                  </div>
                )}
              </>
            )}

            {outcome?.status === 'failed' && (
              <FailureView
                failure={outcome.failure}
                waitSec={waitSec}
                localCandidate={props.localCandidate}
                onUseLocalImport={props.onUseLocalImport}
              />
            )}
            {outcome?.status === 'other-machine' && (
              <div className="cs-callout cs-callout-bad" role="alert">
                <strong>这个链接属于另一台电脑</strong>：它是“{outcome.incomingHostname}”，不是“
                {outcome.expectedName}”。没有做任何修改。请回到“{outcome.expectedName}
                ”复制它的登录链接。
                <button
                  type="button"
                  onClick={() => {
                    setAsNew(true)
                    setOutcome(null)
                  }}
                >
                  将「{outcome.incomingHostname}」作为新主机添加
                </button>
              </div>
            )}
            {error && (
              <p className="cs-banner cs-banner-bad" role="alert">
                {error}
              </p>
            )}

            <p className="cs-callout">
              <strong>权限说明</strong>
              ：链接里的远程访问令牌等于那台电脑的<strong>完整控制权</strong>
              ，和手机等设备共用、不会过期。Studio 默认只读，可查额度、浏览远程文件。开启对话后，AI
              可修改文件和执行命令。到被控电脑「设置 → 连接设备 →
              重新生成」即可让旧链接立即失效。令牌只存在本机权限为 0600
              的文件里，不显示、不写日志、不进钥匙串。
            </p>

            {outcome?.status !== 'duplicate' && (
              <div className="cs-actions cs-dialog-actions">
                <span className="cs-muted cs-small cs-grow">
                  {ready && !verified ? '测试使用一次只读校验' : ''}
                </span>
                <button type="button" onClick={close}>
                  取消
                </button>
                {!existing && (
                  <button
                    className="cs-primary"
                    type="submit"
                    disabled={
                      !ready || saving || waitSec > 0 || outcome?.status === 'other-machine'
                    }
                  >
                    {saving
                      ? '正在连接…'
                      : waitSec > 0
                        ? `${waitSec} 秒后可重试`
                        : !verified
                          ? outcome?.status === 'failed'
                            ? '重试连接'
                            : '测试连接'
                          : updating && !asNew
                            ? '验证并更新'
                            : '添加主机'}
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </form>
    </div>
  )
}

function PreviewCard(props: {
  preview: Extract<CodexHostInputPreview, { ok: true }>
  connected: boolean
  label: string
  onClear: () => void
}): React.ReactElement {
  const { preview } = props
  return (
    <div className="cs-preview">
      <div className="cs-preview-head">
        <strong>✓ 已识别连接</strong>
        <span className="cs-muted cs-small">
          {props.connected ? '已通过只读校验' : '还没有连接那台电脑'}
        </span>
        <button type="button" className="cs-link" onClick={props.onClear}>
          清除并重新粘贴
        </button>
      </div>
      <div className="cs-preview-row">
        <code>{preview.host}</code>
        <span className={`cs-pill ${preview.originKind === 'lan' ? 'cs-warn' : 'cs-ok'}`}>
          {preview.originKind === 'https' && preview.host.endsWith('.r.chost.dev')
            ? 'Relay v1 · HTTPS'
            : KIND_LABEL[preview.originKind]}
        </span>
      </div>
      <div className="cs-muted cs-small">
        远程访问令牌 {preview.maskedToken} · {preview.tokenLength} 位 · {props.label}
      </div>
    </div>
  )
}

function IssueView(props: {
  preview: Extract<CodexHostInputPreview, { ok: false }>
  localCandidate: LocalCodexHostCandidate | null
  onUseLocalImport: () => void
  onClear: () => void
  onManual: () => void
}): React.ReactElement {
  const { preview } = props
  const tone = preview.issue === 'public-http' ? 'bad' : 'warn'
  return (
    <div className={`cs-callout cs-callout-${tone}`} role="status">
      <strong>看起来你粘的是{preview.detectedLabel}</strong>
      <div>{preview.message}</div>
      <button type="button" onClick={props.onClear}>
        清空并重新粘贴
      </button>
      {preview.issue === 'local-link' && (
        <div className="cs-callout-actions">
          {props.localCandidate ? (
            <button type="button" className="cs-primary" onClick={props.onUseLocalImport}>
              添加这台电脑：改用本机一键接入
            </button>
          ) : (
            <span className="cs-muted cs-small">
              要添加这台电脑，请先在本机运行 <code>codexhost web</code>。
            </span>
          )}
          <span className="cs-muted cs-small">
            要添加另一台电脑：到那台电脑的“设置 → 连接设备”复制完整的登录链接。
          </span>
        </div>
      )}
      {(preview.issue === 'missing-token' || preview.issue === 'bare-token') && (
        <div className="cs-callout-actions">
          <button type="button" onClick={props.onManual}>
            {preview.prefillOrigin ? '带此地址转去手动填写' : '带此令牌转去手动填写'}
          </button>
        </div>
      )}
    </div>
  )
}

function DuplicateView(props: {
  outcome: Extract<CodexHostSaveOutcome, { status: 'duplicate' }>
  saving: boolean
  onUpdate: () => void
  onCancel: () => void
}): React.ReactElement {
  const { existing, incoming } = props.outcome
  return (
    <>
      <div className="cs-callout cs-callout-info">
        <div>
          <strong>这台电脑已经在看板上</strong>
          ：它报告的设备标识与“{existing.name}
          ”相同，更新只改变 Studio 的连接，保留项目和会话，不修改主机间的配对和同步。
        </div>
      </div>
      <div className="cs-compare">
        <div>
          <div className="cs-muted cs-small">看板上已有</div>
          <strong>{existing.name}</strong>
          <code>{existing.host}</code>
        </div>
        <div>
          <div className="cs-muted cs-small">这次粘贴（已通过校验）</div>
          <strong>{incoming.hostname}</strong>
          <code>{incoming.host}</code>
          <span className="cs-muted cs-small">{KIND_LABEL[incoming.originKind]}</span>
        </div>
      </div>
      {existing.thisMachine && (
        <p className="cs-muted cs-small">
          “{existing.name}”是通过本机回环地址接入的，更安全也不依赖局域网，建议保留。
        </p>
      )}
      <div className="cs-actions cs-dialog-actions">
        <span className="cs-muted cs-small cs-grow">
          {existing.thisMachine ? '' : `更新后保留名称“${existing.name}”，并立即刷新`}
        </span>
        {existing.thisMachine ? (
          <button type="button" className="cs-primary" onClick={props.onCancel}>
            保留本机直连并关闭
          </button>
        ) : (
          <>
            <button type="button" onClick={props.onCancel}>
              取消
            </button>
            <button
              type="button"
              className="cs-primary"
              disabled={props.saving}
              onClick={props.onUpdate}
            >
              {props.saving
                ? '正在更新…'
                : incoming.originKind === 'relay-v2'
                  ? '仅更新 Studio 连接'
                  : '更新为新地址与令牌'}
            </button>
          </>
        )}
      </div>
    </>
  )
}

function FailureView(props: {
  failure: CodexHostConnectFailure
  waitSec: number
  localCandidate: LocalCodexHostCandidate | null
  onUseLocalImport: () => void
}): React.ReactElement {
  const { failure } = props
  const host = failure.host ?? '这台电脑'
  let title = failure.message
  let steps: string[] = []
  switch (failure.code) {
    case 'local-token-rejected':
      title = '这是本机令牌，不能用来跨电脑连接（401）'
      steps = [
        '到那台电脑的 CodexHost“设置 → 连接设备”，启用一种连接方式后点“复制登录链接”（支持 Relay v1 和 v2）',
        '终端里打印的 127.0.0.1/?token= 链接只能在那台电脑本机使用',
      ]
      break
    case 'auth':
      title = '远程访问令牌无效，或已被重新生成（401）'
      steps = [
        '到那台电脑的“设置 → 连接设备”，确认是否点过“重新生成”，然后重新复制登录链接',
        '1 分钟内连续出错 10 次会被对方暂时限流',
      ]
      break
    case 'rate-limited':
      title = '验证失败次数过多，已被对方暂时限流（429）'
      steps = [
        props.waitSec > 0 ? `请等约 ${props.waitSec} 秒后再试` : '现在可以重试',
        '重试前先到那台电脑重新复制最新的登录链接',
      ]
      break
    case 'unreachable':
      title = `无法连接 ${host}`
      steps = failure.localNetworkHint
        ? [
            '检查 macOS“本地网络”权限：系统设置 → 隐私与安全性 → 本地网络，允许 CCLink Studio（打开后仍不行就重启 Studio）',
            '确认两台电脑在同一 Wi‑Fi，且那台电脑的 CodexHost 已启用“同一 Wi‑Fi”',
            '检查那台电脑的防火墙是否放行端口，或改用 Tailscale / 加密中转',
          ]
        : [
            '确认那台电脑开着、没有休眠，codexhost web 正在运行',
            '确认中转或 Tailscale 在线，端口正确（默认 4400）',
            '检查本机代理是否拦截了这个地址',
          ]
      break
    case 'timeout':
      title = '连接超时（15 秒没有响应）'
      steps = ['确认那台电脑没有休眠、网络互通', '可以换一种连接方式（Tailscale 或加密中转）再试']
      break
    case 'incompatible':
      title = '这个地址不是 CodexHost，或版本太旧'
      steps = [
        '确认端口是 CodexHost Web 的端口（默认 4400，不是外部客户端的 4398）',
        '在那台电脑升级 @codexhost/cli 后重试',
      ]
      break
    case 'not-ready':
      title = '对方 CodexHost 尚未就绪'
      steps = ['等几秒后重试']
      break
    default:
      break
  }
  if (failure.originKind === 'relay-v2') {
    title = failure.message
    steps =
      failure.code === 'auth'
        ? ['从目标电脑的 CodexHost 重新复制当前登录链接。无需重新生成令牌。']
        : failure.code === 'rate-limited'
          ? ['请稍后重试，保留原来的中转方式。']
          : [
              '确认目标电脑已唤醒且中转在线，再重试连接。',
              '未保存新链接，原连接和主机同步设置保持不变。',
            ]
  }
  return (
    <div className="cs-callout cs-callout-bad" role="alert">
      {['auth', 'local-token-rejected', 'incompatible', 'not-ready', 'rate-limited'].includes(
        failure.code,
      ) && <div>✓ 网络可达</div>}
      <strong>{title}</strong>
      {steps.length > 0 && (
        <ol>
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {failure.code === 'local-token-rejected' && props.localCandidate && (
        <div className="cs-callout-actions">
          <span className="cs-muted cs-small">想添加的其实是这台电脑？</span>
          <button type="button" onClick={props.onUseLocalImport}>
            改用本机一键接入
          </button>
        </div>
      )}
      <div className="cs-muted cs-small">
        没有保存任何内容
        {failure.networkCode ? ` · 错误码 ${failure.networkCode}` : ''}
      </div>
    </div>
  )
}

/** Remove confirmation: says plainly that removing does not revoke the token. */
/** The one host removal confirmation; each source says what removing means for it. */
export function RemoveMachineDialog(props: {
  name: string
  busy: boolean
  onConfirm: () => void
  onClose: () => void
  notes?: React.ReactNode
  confirmLabel?: string
  error?: string | null
}): React.ReactElement {
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, props.onClose)
  const confirmLabel = props.confirmLabel ?? '移除'
  return (
    <div
      className="compute-slots cs-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`移除 ${props.name}`}
    >
      <div className="cs-dialog">
        <h3>移除主机“{props.name}”？</h3>
        <ul className="cs-remove-notes">
          {props.notes ?? (
            <>
              <li>
                会立即删除 Studio 本机保存的这台电脑的地址和远程访问令牌，不会停止或修改那台电脑上的
                CodexHost。
              </li>
              <li>
                <strong>移除不会让令牌失效。</strong>
                这个令牌由所有已连接设备共用、不会过期。要真正收回权限，请到那台电脑的
                CodexHost“设置 → 连接设备”点“重新生成”（手机等其他设备也需要重新登录）。
              </li>
            </>
          )}
        </ul>
        {props.error && (
          <p className="cs-banner cs-banner-bad" role="alert">
            {props.error}
          </p>
        )}
        <div className="cs-actions cs-dialog-actions">
          <button type="button" onClick={props.onClose}>
            取消
          </button>
          <button
            type="button"
            className="cs-danger"
            disabled={props.busy}
            onClick={props.onConfirm}
          >
            {props.busy ? '正在移除…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
