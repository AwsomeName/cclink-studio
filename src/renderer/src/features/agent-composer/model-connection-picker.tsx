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
  const [items, setItems] = useState<ModelConnection[]>([])
  const [target, setTarget] = useState('')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    void window.cclinkStudio.credentials
      ?.connections?.({ action: 'status' })
      .then((r) => {
        if (current && r.success) setItems(r.state.items)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [])
  const choices = items.flatMap((item) =>
    (['opencode', 'claude'] as const).flatMap((agent) => {
      const b = item.bindings[agent]
      return b ? [{ agent, item, b, id: agent + item.id }] : []
    }),
  )
  if (!choices.length) return null
  const selected = choices.find((c) => c.id === target)
  const selection = binding && 'selection' in binding ? binding.selection : undefined
  const current = choices.find(
    (c) =>
      (isOpenCode(binding)
        ? c.agent === 'opencode'
        : binding?.kind === 'claude-code' && c.agent === 'claude') &&
      (selection
        ? selection.id === c.item.id && c.b.generation === selection.generation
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
