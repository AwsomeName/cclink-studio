import { useEffect, useRef, useState } from 'react'
import type {
  CodexHostConnectFailure,
  CodexHostConnectionInput,
  CodexHostInputIssue,
  CodexHostInputPreview,
  CodexHostOriginKind,
  CodexHostSaveOutcome,
  ComputeSlotBoard,
  LocalCodexHostCandidate,
} from '@shared/compute-slots'
import { useEscapeDismiss } from '../../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../common/floating-surface-registry'

export type CodexHostDialogMode =
  | { kind: 'add' }
  | { kind: 'update'; nodeId: string; name: string; host: string }

const PREVIEW_DELAY_MS = 200

const KIND_LABEL: Record<CodexHostOriginKind, string> = {
  loopback: '本机',
  lan: '局域网 · HTTP 明文',
  tailscale: 'Tailscale',
  https: 'HTTPS 加密',
}

type Outcome = Exclude<CodexHostSaveOutcome, { status: 'saved' }> | null

/**
 * Add a CodexHost machine by pasting the link copied from its 设置 → 连接设备 (or
 * `web pair --json`), or update an existing card with a new link.
 *
 * The pasted text stays only in this component (a ref once recognised, so the DOM no longer shows
 * it) and is cleared on close. Parsing, masking, verifying and saving happen in the main process;
 * nothing is sent to the machine until the user presses the button.
 */
/**
 * Refusals of a pasted text that contains a whole token: the text is cleared from the box.
 * `token-incomplete` is left alone so a link being typed in is not wiped half-way.
 */
const CARRIES_TOKEN = new Set<CodexHostInputIssue>([
  'local-link',
  'public-http',
  'client-token',
  'pair-json-mismatch',
  'bare-token',
])

export function CodexHostConnectionDialog(props: {
  mode: CodexHostDialogMode
  localCandidate: LocalCodexHostCandidate | null
  onUseLocalImport: () => void
  onSaved: (board: ComputeSlotBoard) => void
  onClose: () => void
}): React.ReactElement {
  const api = window.cclinkStudio.computeSlots
  const { mode } = props
  const updating = mode.kind === 'update'
  const [manual, setManual] = useState(false)
  const [draft, setDraft] = useState('')
  const pastedRef = useRef('')
  const [origin, setOrigin] = useState('')
  const [token, setToken] = useState('')
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<CodexHostInputPreview | null>(null)
  const [showGuide, setShowGuide] = useState(!updating)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>(null)
  const [error, setError] = useState<string | null>(null)
  const [blockedUntil, setBlockedUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const requestRef = useRef(0)

  const close = (): void => {
    pastedRef.current = ''
    setDraft('')
    setToken('')
    props.onClose()
  }
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, close)

  // Clear the pasted link however the dialog goes away.
  useEffect(
    () => () => {
      pastedRef.current = ''
    },
    [],
  )

  useEffect(() => {
    if (blockedUntil <= Date.now()) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [blockedUntil])

  const connection = (): CodexHostConnectionInput =>
    manual ? { kind: 'manual', origin, token } : { kind: 'paste', text: pastedRef.current || draft }

  const requestPreview = (input: CodexHostConnectionInput): void => {
    const request = ++requestRef.current
    window.setTimeout(() => {
      if (request !== requestRef.current) return
      void api.previewCodexHostInput({ connection: input }).then((result) => {
        if (request !== requestRef.current) return
        if (!result.success) {
          setPreview(null)
          setError(result.error.message)
          return
        }
        setError(null)
        const next = result.value
        setPreview(next)
        if (next.ok && input.kind === 'paste') {
          // Recognised: keep the text out of the DOM from now on.
          pastedRef.current = input.text
          setDraft('')
          setShowGuide(false)
        } else if (!next.ok && input.kind === 'paste' && CARRIES_TOKEN.has(next.issue)) {
          // Refused, but the text holds a token: clear it and keep only the reason on screen.
          setDraft('')
        }
      })
    }, PREVIEW_DELAY_MS)
  }

  const onPasteChange = (text: string): void => {
    setDraft(text)
    pastedRef.current = ''
    setOutcome(null)
    if (text.trim()) requestPreview({ kind: 'paste', text })
    else {
      requestRef.current++
      setPreview(null)
    }
  }

  const onManualChange = (next: { origin?: string; token?: string }): void => {
    const nextOrigin = next.origin ?? origin
    const nextToken = next.token ?? token
    if (next.origin !== undefined) setOrigin(next.origin)
    if (next.token !== undefined) setToken(next.token)
    setOutcome(null)
    if (nextOrigin.trim() && nextToken.trim()) {
      requestPreview({ kind: 'manual', origin: nextOrigin, token: nextToken })
    } else {
      requestRef.current++
      setPreview(null)
    }
  }

  const clearPasted = (): void => {
    pastedRef.current = ''
    setDraft('')
    setPreview(null)
    setOutcome(null)
    requestRef.current++
  }

  const switchToManual = (prefillOrigin?: string | null): void => {
    clearPasted()
    setManual(true)
    if (prefillOrigin) setOrigin(prefillOrigin)
  }

  const switchToPaste = (): void => {
    setManual(false)
    setOrigin('')
    setToken('')
    setPreview(null)
    setOutcome(null)
    requestRef.current++
  }

  const finish = (result: CodexHostSaveOutcome): void => {
    if (result.status === 'saved') {
      props.onSaved(result.board)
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
    setSaving(true)
    setError(null)
    setOutcome(null)
    try {
      const input = connection()
      const nodeId = target?.nodeId ?? (mode.kind === 'update' ? mode.nodeId : null)
      const result = nodeId
        ? await api.updateCodexHostConnection({ nodeId, connection: input })
        : await api.addCodexHost({
            connection: input,
            ...(name.trim() ? { name: name.trim() } : {}),
          })
      if (!result.success) setError(result.error.message)
      else finish(result.value)
    } finally {
      setSaving(false)
    }
  }

  const ready = preview?.ok === true
  const existing = ready && !updating ? preview.existing : null
  const waitSec = Math.max(0, Math.ceil((blockedUntil - now) / 1000))
  const title = updating ? `更新连接 · ${mode.name}` : '添加主机'

  return (
    <div className="cs-overlay" role="dialog" aria-modal="true" aria-label={title}>
      <form
        className="cs-dialog cs-connect-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready && !existing && !saving && waitSec === 0) void save()
        }}
      >
        <h3>
          {title}
          <span className="cs-muted cs-small"> 只读查看额度 · 不派活</span>
        </h3>
        {!updating && (
          <div className="cs-tabs" role="tablist">
            <button type="button" role="tab" aria-selected="true">
              CodexHost
            </button>
            <button type="button" role="tab" aria-selected="false" disabled title="下一切片提供">
              CCLink
            </button>
            <button type="button" role="tab" aria-selected="false" disabled title="下一切片提供">
              SSH / frp
            </button>
          </div>
        )}
        {updating && (
          <p className="cs-muted cs-small">
            当前地址：<code>{mode.host}</code>
            。粘贴这台电脑最新的登录链接，验证通过后才会替换；链接属于别的电脑时会被拦下。
          </p>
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
                  onClear={clearPasted}
                  label={preview.fromPairJson ? '来自 web pair --json' : '来自登录链接'}
                />
              ) : (
                <label>
                  粘贴登录链接
                  <textarea
                    className="cs-paste"
                    value={draft}
                    autoFocus
                    rows={3}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="粘贴另一台电脑 CodexHost 里“复制登录链接”得到的链接，例如 https://名称.r.chost.dev/#token=… 或 http://192.168.1.20:4400/#token=…"
                    onChange={(event) => onPasteChange(event.target.value)}
                  />
                </label>
              ))}

            {manual && (
              <div className="cs-manual">
                <button type="button" className="cs-link" onClick={switchToPaste}>
                  ← 回到粘贴整条链接
                </button>
                <label>
                  地址
                  <input
                    value={origin}
                    autoFocus
                    onChange={(event) => onManualChange({ origin: event.target.value })}
                    placeholder="http://192.168.1.20:4400 或 https://名称.r.chost.dev"
                  />
                </label>
                <label>
                  远程访问令牌
                  <input
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(event) => onManualChange({ token: event.target.value })}
                  />
                </label>
                {ready && (
                  <p className="cs-muted cs-small">
                    已识别 {preview.host} · {KIND_LABEL[preview.originKind]} · 令牌{' '}
                    {preview.maskedToken}
                  </p>
                )}
              </div>
            )}

            {preview && !preview.ok && preview.issue !== 'empty' && (
              <IssueView
                preview={preview}
                localCandidate={props.localCandidate}
                onUseLocalImport={props.onUseLocalImport}
                onManual={() => switchToManual(preview.prefillOrigin)}
              />
            )}

            {ready && preview.originKind === 'lan' && (
              <p className="cs-callout cs-callout-warn">
                <strong>局域网明文传输（HTTP）</strong>
                ：令牌会以明文经过当前局域网，只建议在自己信任的 Wi‑Fi 使用。跨网络或公共网络请改用
                Tailscale HTTPS 或加密中转。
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
                  {saving ? '正在验证…' : `用此链接更新“${existing.name}”`}
                </button>
              </div>
            )}

            {!updating && !manual && (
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
                <button
                  type="button"
                  className="cs-link"
                  onClick={() => setShowGuide((value) => !value)}
                >
                  {showGuide ? '▾' : '▸'} 去哪复制链接？
                </button>
                {showGuide && (
                  <ol>
                    <li>在另一台电脑打开 CodexHost → 设置 → 连接设备</li>
                    <li>
                      启用一种连接方式：同一 Wi‑Fi、Tailscale（推荐 HTTPS）或加密中转。开启同一
                      Wi‑Fi 会让那边的 Web 重启一次，终端会断开，运行中的任务不受影响
                    </li>
                    <li>点“复制登录链接”，回到这里粘贴</li>
                    <li className="cs-muted">
                      只有终端时：同一局域网运行 <code>codexhost web pair --lan</code>
                      ；跨网络运行 <code>codexhost web pair</code>{' '}
                      并在向导里选中转。复制它输出的链接，或加 <code>--json</code> 后复制整行
                    </li>
                  </ol>
                )}
                {!manual && !ready && (
                  <button type="button" className="cs-link" onClick={() => switchToManual(null)}>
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
            ”复制它的登录链接，或者把它作为新机器添加。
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
          ，和手机等设备共用、不会过期。Studio 只用它读取
          Agent、账号和额度，不派活；令牌只存在本机权限为 0600
          的文件里，不显示、不写日志、不进钥匙串。
        </p>

        {outcome?.status !== 'duplicate' && (
          <div className="cs-actions cs-dialog-actions">
            <span className="cs-muted cs-small cs-grow">
              {ready ? '点按钮后才会连接那台电脑（一次只读校验）' : ''}
            </span>
            <button type="button" onClick={close}>
              取消
            </button>
            {!existing && (
              <button
                className="cs-primary"
                type="submit"
                disabled={!ready || saving || waitSec > 0}
              >
                {saving
                  ? '正在连接…'
                  : waitSec > 0
                    ? `${waitSec} 秒后可重试`
                    : updating
                      ? '验证并更新'
                      : '测试并添加'}
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  )
}

function PreviewCard(props: {
  preview: Extract<CodexHostInputPreview, { ok: true }>
  label: string
  onClear: () => void
}): React.ReactElement {
  const { preview } = props
  return (
    <div className="cs-preview">
      <div className="cs-preview-head">
        <strong>✓ 已识别连接</strong>
        <span className="cs-muted cs-small">还没有连接那台电脑</span>
        <button type="button" className="cs-link" onClick={props.onClear}>
          清除并重新粘贴
        </button>
      </div>
      <div className="cs-preview-row">
        <code>{preview.host}</code>
        <span className={`cs-pill ${preview.originKind === 'lan' ? 'cs-warn' : 'cs-ok'}`}>
          {KIND_LABEL[preview.originKind]}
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
  onManual: () => void
}): React.ReactElement {
  const { preview } = props
  const tone = preview.issue === 'public-http' ? 'bad' : 'warn'
  return (
    <div className={`cs-callout cs-callout-${tone}`} role="status">
      <div>{preview.message}</div>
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
            要添加另一台电脑：到那台电脑的“设置 → 连接设备”复制带 #token= 的登录链接。
          </span>
        </div>
      )}
      {(preview.issue === 'missing-token' || preview.issue === 'bare-token') && (
        <div className="cs-callout-actions">
          <button type="button" onClick={props.onManual}>
            {preview.prefillOrigin ? '带此地址转去手动填写' : '改为分别填写地址和令牌'}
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
          ”相同，只是这次走了另一个地址。为避免出现两张卡片，不会新建。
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
              {props.saving ? '正在更新…' : '更新为新地址与令牌'}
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
        '到那台电脑的 CodexHost“设置 → 连接设备”，启用一种连接方式后点“复制登录链接”（带 #token=）',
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
      title = '对方 CodexHost 正在启动（503）'
      steps = ['等几秒后重试']
      break
    default:
      break
  }
  return (
    <div className="cs-callout cs-callout-bad" role="alert">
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
export function RemoveMachineDialog(props: {
  name: string
  busy: boolean
  onConfirm: () => void
  onClose: () => void
}): React.ReactElement {
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, props.onClose)
  return (
    <div className="cs-overlay" role="dialog" aria-modal="true" aria-label={`移除 ${props.name}`}>
      <div className="cs-dialog">
        <h3>移除主机“{props.name}”？</h3>
        <ul className="cs-remove-notes">
          <li>
            会立即删除 Studio 本机保存的这台电脑的地址和远程访问令牌，不会停止或修改那台电脑上的
            CodexHost。
          </li>
          <li>
            <strong>移除不会让令牌失效。</strong>
            这个令牌由所有已连接设备共用、不会过期。要真正收回权限，请到那台电脑的 CodexHost“设置 →
            连接设备”点“重新生成”（手机等其他设备也需要重新登录）。
          </li>
        </ul>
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
            {props.busy ? '正在移除…' : '移除'}
          </button>
        </div>
      </div>
    </div>
  )
}
