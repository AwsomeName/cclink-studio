import { useState } from 'react'
import { AGY_MIN_VERSION } from '@shared/agent-runtime'
import { copyTextToClipboard } from '../../utils/clipboard'
import type { AgySlotStatus } from '../runtime-quota/quota-view'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'

const commands: Partial<Record<AgySlotStatus['state'], string>> = {
  login: 'agy',
  missing: 'agy --version',
  outdated: 'agy update',
}

/** Why agy cannot be used right now and what the user can do. Studio never signs in for them. */
export function AgySetup({
  status,
  checking,
  locked,
  onBack,
  onSwitch,
}: {
  status: AgySlotStatus
  checking: boolean
  locked: boolean
  onBack: () => void
  onSwitch: () => void
}) {
  const [copied, setCopied] = useState('')
  const { state, text, version } = status
  const command = commands[state]
  const usable = state === 'ready' || state === 'failed'
  return (
    <div className="handoff-review">
      {version && (
        <div className="handoff-key">
          <span>当前版本</span>
          <strong>{version}</strong>
        </div>
      )}
      <span role="status">
        {state === 'missing'
          ? '没有在本机找到 agy。请先安装，并在终端运行 agy 登录 Google 账号。安装后可用下面的命令确认。'
          : state === 'login'
            ? 'agy 还没有登录。请在终端运行下面的命令，完成 Google 登录。'
            : state === 'outdated'
              ? `agy 版本过低，需要 ${AGY_MIN_VERSION} 或更高。请在终端升级。`
              : state === 'exhausted'
                ? `${text}。恢复前请使用其他算力位。`
                : state === 'checking'
                  ? '正在检测本机 agy…'
                  : state === 'ready'
                    ? ['本机 agy 可以使用', text].filter(Boolean).join('，') + '。'
                    : `${text}，仍可尝试切换。`}
      </span>
      {command && (
        <div className="handoff-key">
          <code>{command}</code>
          <button
            onClick={() =>
              void copyTextToClipboard(command).then(
                () => setCopied(command),
                () => setCopied(''),
              )
            }
          >
            {copied === command ? '已复制' : '复制命令'}
          </button>
        </div>
      )}
      {(state === 'missing' || state === 'login') && <span>Studio 不代登录，也不保存凭证。</span>}
      <div className="handoff-actions">
        <button onClick={onBack}>返回</button>
        <button
          className={usable ? '' : 'selected'}
          disabled={checking}
          onClick={() => void useRuntimeQuotaStore.getState().refreshThisMachine()}
        >
          {checking ? '检测中…' : '重新检测'}
        </button>
        {usable && (
          <button className="selected" disabled={locked} onClick={onSwitch}>
            切换到 agy
          </button>
        )}
      </div>
    </div>
  )
}
