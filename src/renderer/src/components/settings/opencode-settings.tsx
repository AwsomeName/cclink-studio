import { useCallback, useEffect, useRef, useState } from 'react'
import { runOpenCodeAction, useOpenCodeStatusStore } from '../../stores/opencode-status-store'
import { type OpenCodeAction } from '@shared/opencode'
import { useAppPageStore } from '../../stores/app-page-store'

export function useOpenCode() {
  const { status, error } = useOpenCodeStatusStore()
  const [notice, setNotice] = useState('')
  const seq = useRef(0)
  const run = useCallback(async (input: OpenCodeAction) => {
    const id = ++seq.current
    const ok = await runOpenCodeAction(input)
    if (ok && id === seq.current && input.action !== 'status')
      setNotice(
        input.action === 'check'
          ? '已核对 Studio 内置兼容版本目录'
          : input.action === 'verify'
            ? '已验证并保存。模型列表可读，调用额度以 OpenAI 账单为准。'
            : input.action === 'select'
              ? '模型偏好已保存'
              : input.action === 'remove'
                ? '已删除本机密钥'
                : '',
      )
    return ok
  }, [])
  useEffect(() => {
    void run({ action: 'status' })
  }, [run])
  useEffect(() => {
    if (!status?.phase && !status?.active) return
    const timer = setTimeout(() => void run({ action: 'status' }), 700)
    return () => clearTimeout(timer)
  }, [status, run])
  return { status, run, error, notice }
}
export function Controls({
  state,
  componentRow = false,
}: {
  state: ReturnType<typeof useOpenCode>
  componentRow?: boolean
}) {
  const { status: s, run, error, notice } = state
  const latest = s?.version && s.version === s.available
  return (
    <>
      <div className={componentRow ? 'component-row-actions' : 'connections-actions'}>
        {s?.phase ? (
          <>
            <span>
              {s.phase} {s.percent != null ? s.percent + '%' : ''}
            </span>
            <button
              className="settings-secondary-btn"
              disabled={s.phase === '启用中'}
              onClick={() => void run({ action: 'cancel' })}
            >
              取消
            </button>
          </>
        ) : !s?.available ? (
          <span>{s ? '暂仅支持 Apple 芯片 Mac' : '读取中…'}</span>
        ) : (
          <button
            className="settings-secondary-btn"
            disabled={s.active}
            onClick={() => void run({ action: latest ? 'check' : 'install' })}
          >
            {s.active
              ? '任务运行中'
              : latest
                ? '检查更新'
                : s.version
                  ? '一键更新至 ' + s.available
                  : '一键安装'}
          </button>
        )}
        {componentRow && (
          <button
            type="button"
            className="connections-inline-link"
            onClick={() => useAppPageStore.getState().openSettings('connections:opencode')}
          >
            配置 API Key ↗
          </button>
        )}
      </div>
      {(error || s?.error || notice) && (
        <p
          role="status"
          className={'connections-feedback ' + (error || s?.error ? 'error' : 'success')}
        >
          {error || s?.error || notice}
        </p>
      )}
    </>
  )
}
export function OpenCodeComponentRow() {
  const state = useOpenCode()
  return (
    <tr>
      <td>
        <strong>本机 OpenCode</strong>
        <small>使用已关联的模型服务</small>
      </td>
      <td>Studio 管理</td>
      <td>{state.status?.version ?? '未安装'}</td>
      <td>{state.status?.available ?? '—'}</td>
      <td>{state.status?.version ?? '—'}</td>
      <td>
        <Controls state={state} componentRow />
      </td>
    </tr>
  )
}
