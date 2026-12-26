import { useEffect, useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { startReview } from '../agent-conversations/handoff'
import { refreshReview, reviewMaterial } from '../agent-conversations/remote-review'

export function RemoteReview({
  c,
  disabled,
  close,
}: {
  c: AgentConversationState
  disabled: boolean
  close: () => void
}) {
  const [machines, setMachines] = useState<CodexHostMachine[]>()
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const [machineId, setMachineId] = useState('')
  const [text, setText] = useState('')
  const selected = machines?.find((m) => m.id === machineId)
  const id = c.id
  async function load() {
    setLoading(true)
    setNote('正在读取已配对的主机…')
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.listMachines()
      if (!result.success) {
        setNote(result.error.message)
        return
      }
      setMachines(result.value)
      setNote(result.value.length ? '' : '请先在「设置 → CodexHost」添加主机。')
    } catch {
      setNote('CodexHost 暂不可用')
    } finally {
      setLoading(false)
    }
  }
  const needsMachines = !c.remoteReview
  useEffect(() => {
    if (needsMachines) void load()
  }, [needsMachines])
  if (c.remoteReview)
    return (
      <div className="handoff-review">
        <strong>远端 Codex · {c.remoteReview.name}</strong>
        <span>会话 {c.remoteReview.sessionId}</span>
        <button
          onClick={() => {
            void refreshReview(id)
            close()
          }}
        >
          查询原任务
        </button>
        <button
          onClick={() => {
            useAgentStore
              .getState()
              .addSystemMessage('已停止取回远端结果，远端任务可能仍在运行。', id)
            useAgentStore.getState().updateHandoff(id, { remoteReview: undefined })
            close()
          }}
        >
          停止取回（不取消远端）
        </button>
      </div>
    )
  return (
    <div className="handoff-review">
      {!loading && note && !machines?.length && (
        <button disabled={disabled} onClick={() => void load()}>
          重新读取主机
        </button>
      )}
      {note && <span>{note}</span>}
      {!!machines?.length && (
        <>
          <select
            aria-label="远端主机"
            value={machineId}
            onChange={(e) => setMachineId(e.target.value)}
          >
            <option value="">请选择已开启对话的主机</option>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {m.id.slice(0, 8)}
              </option>
            ))}
          </select>
          <button onClick={() => setText((text + '\n' + reviewMaterial(c)).trim().slice(0, 16000))}>
            带入最近对话文字
          </button>
          <span>
            使用所选主机的账号额度。远端会创建目录并保留会话，采用只读权限，可能读取远端资料。回复会保存到本会话。不会同步本机文件。
          </span>
          <textarea
            aria-label="发送材料"
            value={text}
            maxLength={16000}
            placeholder="只发送这里的文字，请写明问题并移除敏感内容"
            onChange={(e) => setText(e.target.value)}
          />
          <button
            className="selected"
            disabled={!selected || !text.trim() || disabled}
            onClick={() => {
              if (selected) {
                void startReview(id, selected, text)
                close()
              }
            }}
          >
            确认发送至 {selected?.name ?? '远端'} · {text.trim().length} 字
          </button>
        </>
      )}
    </div>
  )
}
