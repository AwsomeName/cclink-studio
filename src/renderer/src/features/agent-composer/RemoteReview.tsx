import { workspaceRefKey } from '@shared/workspace-ref'
import { useEffect, useState } from 'react'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { changeHandoff, startReview } from '../agent-conversations/handoff'
import { quotaMaterial, refreshReview, reviewMaterial } from '../agent-conversations/remote-review'

export function RemoteReview({
  c,
  disabled,
  close,
  automatic = false,
}: {
  c: AgentConversationState
  disabled: boolean
  close: () => void
  automatic?: boolean
}) {
  const [machines, setMachines] = useState<CodexHostMachine[]>()
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const [machineId, setMachineId] = useState('')
  const [consent, setConsent] = useState(false)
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
      setNote(result.value.length ? '' : '请先在设置 → 远程设备与主机中配对 CodexHost。')
    } catch {
      setNote('CodexHost 暂不可用')
    } finally {
      setLoading(false)
    }
  }
  const grant = c.handoff?.remote
  const needsMachines = !c.remoteReview && !(automatic && grant)
  useEffect(() => {
    if (needsMachines) void load()
  }, [needsMachines])
  const material = automatic && !grant ? quotaMaterial(c) : undefined
  if (automatic && grant && !c.remoteReview)
    return (
      <div className="handoff-review">
        <span>
          本会话已授权 {grant.machine.name}。
          {grant.images ? '图文接力，手动或自动切回本机 Codex 时也会带入近期图片。' : '仅文字。'}
          {grant.active ? '继续使用同一远端会话。' : '按顺序接手。'}
        </span>
        {!grant.images && (
          <button
            disabled={disabled}
            onClick={() => {
              changeHandoff(id, { remote: { ...grant, images: true } })
              close()
            }}
          >
            允许本会话发送图片（{grant.history ? '包含早期图片' : '最近 6 条中的图片'}，合计最多 5
            张）
          </button>
        )}
        {!grant.history && (
          <button
            disabled={disabled}
            onClick={() => {
              changeHandoff(id, { remote: { ...grant, history: true } })
              close()
            }}
          >
            允许接手时引用更早的对话{grant.images ? '和图片（合计最多 5 张）' : ''}
          </button>
        )}
        {!grant.active && (
          <button
            disabled={disabled}
            onClick={() => {
              changeHandoff(id, {
                remote: { ...grant, localImageIds: undefined, active: { exhausted: [] } },
              })
              close()
            }}
          >
            切到这台主机
          </button>
        )}
        <button disabled={disabled} onClick={() => changeHandoff(id, { remote: undefined })}>
          {grant.active ? '撤销会话授权并切回本机' : '撤销会话授权'}
        </button>
      </div>
    )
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
            useAgentStore.getState().updateHandoff(id, {
              remoteReview: undefined,
              ...(grant?.active
                ? {
                    handoff: {
                      ...c.handoff,
                      remote: { ...grant, active: { ...grant.active, blocked: 'unknown' } },
                    },
                  }
                : {}),
            })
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
            onChange={(e) => {
              setConsent(false)
              setMachineId(e.target.value)
            }}
          >
            <option value="">请选择已开启对话的主机</option>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} · {m.id.slice(0, 8)}
              </option>
            ))}
          </select>
          {automatic ? (
            <>
              {material && <textarea aria-label="远端接力预览" value={material.text} readOnly />}
              <span>
                接手时引用本工作空间内的首条需求、早期和近期对话（最多 12000
                字）及当前请求，包含历史图片（共最多 5
                张，当前优先，其次按时间从近到远选择）。后续图文沿用同一远端会话。手动或自动切回本机
                Codex 时，首条普通消息也会带入近期图片。每次最多 16000 字。
              </span>
              <span>
                授权仅本会话有效，重开后保留。使用该主机额度并保留记录，远端只读，可能读取远端资料。不会同步本机文件。
              </span>
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={!selected || disabled}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                允许此主机接收本会话的文字和图片
              </label>
              <button
                className="selected"
                disabled={!selected || !consent || disabled}
                onClick={() => {
                  if (!selected || !consent) return
                  changeHandoff(id, {
                    auto: true,
                    remote: {
                      conversationId: id,
                      images: true,
                      history: true,
                      ...(c.importedFrom
                        ? {
                            imported: {
                              source: c.importedFrom.source,
                              sessionId: c.importedFrom.sessionId,
                            },
                          }
                        : {}),
                      machine: selected,
                      workspaceKey: c.runtime.workspaceRef
                        ? workspaceRefKey(c.runtime.workspaceRef)
                        : null,
                    },
                  })
                  close()
                }}
              >
                授权本会话并开启自动接力（含图片）
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => setText((text + '\n' + reviewMaterial(c)).trim().slice(0, 16000))}
              >
                带入最近对话文字
              </button>
              <textarea
                aria-label="发送材料"
                value={text}
                maxLength={16000}
                placeholder="只发送这里的文字，请写明问题并移除敏感内容"
                onChange={(e) => setText(e.target.value)}
              />
              <span>
                使用所选主机的账号额度。远端会创建目录并保留会话，采用只读权限，可能读取远端资料。回复会保存到本会话。不会同步本机文件。
              </span>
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
        </>
      )}
    </div>
  )
}
