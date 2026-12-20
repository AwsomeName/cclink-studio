import { setBotEdit, useBotEdits, useBotSaveState, saveBotSettings } from './bot-setting-drafts'
import { useState } from 'react'
import { MEMORY_TIDY_THRESHOLD, type MemoryTidyPlan } from '@shared/owner/memory'
import { useOwnerMemory } from './owner-profiles-store'
import { MemoryList } from './owner-people'

export function OwnerMemorySettings({ ownerId }: { ownerId: string }) {
  const saving = useBotSaveState((s) => s[ownerId]?.busy)
  const text = useBotEdits((s) => s[ownerId]?.rule) ?? ''
  const setText = (value: string) => setBotEdit(ownerId, 'rule', value || undefined)
  const [plan, setPlan] = useState<MemoryTidyPlan>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const entries = useOwnerMemory((s) => s.entries[ownerId])
  const active = entries?.filter((e) => e.status === 'active') ?? []
  const api = window.cclinkStudio.ownerMemory
  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  async function decide(ids: string[], accept: boolean) {
    if (!plan) return
    await api.decideTidy(ownerId, plan.token, ids, accept)
    const rest = plan.changes.filter((c) => !ids.includes(c.ids[0]))
    setPlan(rest.length ? { ...plan, changes: rest } : undefined)
    await useOwnerMemory.getState().load(ownerId)
  }
  return (
    <>
      <MemoryList ownerId={ownerId} />
      <fieldset disabled={busy || saving}>
        <legend>手动新增规则</legend>
        <textarea
          aria-label="新规则"
          maxLength={300}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          disabled={!text.trim()}
          onClick={() =>
            void saveBotSettings(ownerId, async () => {
              await api.addRule(ownerId, text)
              setText('')
              await useOwnerMemory.getState().load(ownerId)
            })
          }
        >
          确认新增并生效
        </button>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>记忆整理</legend>
        {active.length >= MEMORY_TIDY_THRESHOLD && (
          <p>已有 {active.length} 条生效记忆，可以整理相近的条目。</p>
        )}
        <button
          disabled={!active.length}
          onClick={() => void run(async () => setPlan(await api.tidy(ownerId)))}
        >
          整理
        </button>
        {busy && <span role="status">处理中…</span>}
        {plan &&
          (!plan.changes.length ? (
            <p>没有整理建议。</p>
          ) : (
            <>
              {plan.changes.map((c) => (
                <article key={c.ids[0]}>
                  <b>{{ merge: '合并', rewrite: '改写', delete: '删除' }[c.action]}</b>
                  {c.ids.map((id) => (
                    <p key={id}>
                      {id} · {active.find((e) => e.id === id)?.text ?? '条目已变化'}
                    </p>
                  ))}
                  {c.text && <p>建议正文 · {c.text}</p>}
                  <button onClick={() => void run(() => decide([c.ids[0]], true))}>接受</button>
                  <button onClick={() => void run(() => decide([c.ids[0]], false))}>拒绝</button>
                </article>
              ))}
              <button
                onClick={() =>
                  void run(() =>
                    decide(
                      plan.changes.map((c) => c.ids[0]),
                      true,
                    ),
                  )
                }
              >
                全部接受
              </button>
              <button
                onClick={() =>
                  void run(() =>
                    decide(
                      plan.changes.map((c) => c.ids[0]),
                      false,
                    ),
                  )
                }
              >
                全部拒绝
              </button>
            </>
          ))}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </>
  )
}
