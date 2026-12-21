import { createPortal } from 'react-dom'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import type { LocalCodexHostCandidate } from '@shared/compute-slots'

/**
 * The one confirmation before Studio reads this computer's CodexHost token. The token is read in
 * the main process only after “确认接入”; this dialog never sees it.
 */
export function LocalCodexHostImportDialog(props: {
  candidate: LocalCodexHostCandidate
  busy: boolean
  error: string | null
  onConfirm: () => void
  onClose: () => void
}): React.ReactElement {
  const { candidate } = props
  const replacing = !!candidate.existingNodeId
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, props.onClose)
  // Portaled: inside the status bar it would inherit `white-space: nowrap` and its font.
  return createPortal(
    <div className="rq-overlay" role="dialog" aria-modal="true" aria-labelledby="rq-import-title">
      <div className="rq-dialog">
        <h3 id="rq-import-title">{replacing ? '重新读取本机令牌' : '接入本机 CodexHost'}</h3>
        <p>
          检测到本机 CodexHost：<code>{candidate.origin}</code>
          {candidate.version ? ` · v${candidate.version}` : ''}
        </p>
        <ul>
          <li>
            Studio 会读取 <code>~/.codexhost/web-service-ready.json</code> 里的 Web
            访问令牌。这个令牌等于本机 CodexHost 的控制权。
          </li>
          <li>
            令牌只保存在 Studio 数据目录里权限为 0600 的文件中，不显示、不写日志、不进钥匙串。
          </li>
          <li>Studio 只用它调用只读接口查看 Agent、账号和额度，不派活、不登录或登出任何账号。</li>
          <li>之后随时可以在「设置 → CodexHost」移除这台机器。</li>
        </ul>
        {props.error && !props.busy && (
          <p className="rq-error" role="alert">
            {props.error}
          </p>
        )}
        <div className="rq-dialog-actions">
          <button type="button" onClick={props.onClose}>
            取消
          </button>
          <button
            type="button"
            className="rq-primary"
            disabled={props.busy}
            onClick={props.onConfirm}
          >
            {props.busy ? '正在接入…' : replacing ? '确认重新读取' : '确认接入'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
