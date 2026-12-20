import { useEffect, useState } from 'react'
import { isOpenCode, type AgentRuntimeBinding } from '@shared/agent-runtime'
import { consumerNames, providerNames, type ModelConnection } from '@shared/model-connections'
import { startModelConversation } from './start-model-conversation'

export function ModelConnectionPicker({
  binding,
  disabled,
  installed,
  close,
}: {
  binding?: AgentRuntimeBinding
  disabled: boolean
  installed: boolean
  close: () => void
}) {
  const [items, setItems] = useState<ModelConnection[]>()
  const [unavailable, setUnavailable] = useState(false)
  const [target, setTarget] = useState('')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    const connections = window.cclinkStudio.credentials?.connections
    if (!connections) {
      setUnavailable(true)
      return
    }
    void connections({ action: 'status' })
      .then((r) => {
        if (!current) return
        if (r.success) setItems(r.state.items)
        else setUnavailable(true)
      })
      .catch(() => {
        if (current) setUnavailable(true)
      })
    return () => {
      current = false
    }
  }, [])
  if (!items)
    return (
      <div className="handoff-review" role="status">
        {unavailable ? '读取连接失败，请检查 Agent 设置。' : '正在读取连接…'}
      </div>
    )
  const choices = items.flatMap((item) =>
    (['opencode', 'claude'] as const).flatMap((agent) => {
      const b = item.bindings[agent]
      return b ? [{ agent, item, b, id: agent + item.id }] : []
    }),
  )
  const selected = choices.find((c) => c.id === target)
  const selection = binding && 'selection' in binding ? binding.selection : undefined
  if (!choices.length)
    return selection ? (
      <div className="handoff-review">
        <span>原连接已变更，请重新关联并新建会话</span>
      </div>
    ) : (
      <div className="handoff-review">暂无已关联的连接，请先在 Agent 设置中关联模型。</div>
    )
  const current = choices.find(
    (c) =>
      (isOpenCode(binding)
        ? c.agent === 'opencode'
        : binding?.kind === 'claude-code' && c.agent === 'claude') &&
      (selection
        ? selection.id === c.item.id &&
          selection.provider === c.item.provider &&
          c.b.generation === selection.generation &&
          c.item.models.includes(selection.model)
        : c.b.preferred),
  )
  return (
    <div className="handoff-review">
      {current && (
        <span>
          当前 · {providerNames[current.item.provider]} / {current.item.label} /{' '}
          {selection?.model ?? current.b.model}
        </span>
      )}
      {selection && !current && <span>原连接已变更，请新建会话</span>}
      <select
        aria-label="使用其他连接新建会话"
        disabled={disabled}
        value={target}
        onChange={(e) => {
          setTarget(e.target.value)
          setError('')
          setDraft('')
        }}
      >
        <option value="">使用其他连接新建会话…</option>
        {choices.map(({ id, agent, item, b }) => (
          <option
            key={id}
            value={id}
            disabled={(agent === 'opencode' && !installed) || !item.models.includes(b.model)}
          >
            {consumerNames[agent]} · {providerNames[item.provider]} / {item.label} / {b.model}
          </option>
        ))}
      </select>
      {selected && (
        <>
          <span>只带入下面的说明，不传递原会话和附件。首发时确认计费。</span>
          <textarea
            disabled={disabled}
            placeholder="交接说明（可选）"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={8000}
          />
          <button
            disabled={disabled}
            onClick={() => {
              try {
                startModelConversation(selected.agent, selected.item, draft)
                close()
              } catch (e) {
                setError((e as Error).message)
              }
            }}
          >
            新建会话并填写草稿
          </button>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
