import { useEffect } from 'react'
import { create } from 'zustand'
import type {
  ChangePlan,
  ChangeRequest,
  ChangeResponse,
  ChangeScope,
  ChangeStatus,
} from '@shared/ipc/project-change'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { ProjectSessionPort, projectCurrent, storageKey } from './project-session-port'
import { revealRemote, type Receipt } from './remote-session-command'

type View = {
  message: string
  busy?: boolean
  marker?: string
  session?: string
  legacy?: { key: string; raw: string }
}
const views = create<Record<string, View | undefined>>(() => ({}))
const keyOf = (ref: RemoteWorkspaceRef, scope: ChangeScope) =>
  JSON.stringify([storageKey(ref, ''), scope, useWorkspaceStore.getState().generation])
const message = (e: unknown) => (e instanceof Error ? e.message : '核对失败')
function channel(ref: RemoteWorkspaceRef, scope: ChangeScope) {
  const current = projectCurrent(ref)
  const key = keyOf(ref, scope)
  const check = () => {
    if (!current()) throw Error('项目或账号已切换')
  }
  const update = (view?: View) => {
    if (current()) views.setState({ [key]: view })
  }
  const call = async (request: ChangeRequest) => {
    check()
    const result = await window.cclinkStudio.projectChange({ workspaceRef: ref, request })
    check()
    return result
  }
  let legacy: View['legacy']
  async function migrate() {
    if (scope !== 'promotion') return
    check()
    const key = storageKey(ref, 'pending')
    const raw = localStorage.getItem(key)
    if (raw === null) return
    legacy = { key, raw }
    const result = await call({ op: 'migrate', key, raw })
    check()
    if (!result.status) throw Error('迁移旧回执失败，已保留')
    const latest = localStorage.getItem(key)
    if (latest === raw) localStorage.removeItem(key)
    else if (latest !== null) throw Error('旧回执已变化，请重新核对')
    legacy = undefined
  }
  function failure(error: unknown, previous?: Pick<View, 'marker' | 'session'>) {
    if (legacy) {
      update({ legacy, message: '旧宣发回执未能迁移，已保留本机记录。请先核对远程会话。' })
    } else update({ marker: previous?.marker, session: previous?.session, message: message(error) })
  }
  return { call, migrate, check, update, failure, key }
}
export class UnverifiedChange extends Error {
  constructor(readonly status: ChangeStatus) {
    const results = { verified: '已核对', mismatch: '不符', unchanged: '未变化', unknown: '未知' }
    const files = status.checks.map(
      (f) => f.path + ' ' + results[f.result] + (f.reason ? '（' + f.reason + '）' : ''),
    )
    const label =
      status.state === 'completed'
        ? status.checks.some((c) => c.result === 'unknown')
          ? '远端已完成，回读未完成'
          : '远端已完成，回读与预期不符'
        : status.state === 'failed'
          ? '远端执行失败'
          : '结果未知，未重发'
    super([label, status.failure, files.join('、')].filter(Boolean).join(' · '))
  }
}
function present(result: ChangeResponse, update: (view?: View) => void) {
  const status = result.status!
  if (status.state !== 'verified') {
    const error = new UnverifiedChange(status)
    update({ marker: status.marker, session: status.session, message: error.message })
    throw error
  }
  update({ message: '已回读远程文件并核验' })
  return result.detail
}

type Action = {
  plan: ChangePlan
  folder?: string
  text?: string
  canReveal?: () => boolean
  bound?: (id: string, session: string) => void
  sent?: () => void
}
export async function runChange(ref: RemoteWorkspaceRef, action: Action) {
  const { plan } = action
  const { scope } = plan
  const { call, migrate, check: current, update, failure, key } = channel(ref, scope)
  current()
  if (views.getState()[key]?.busy) throw Error('请先核对上一条远程指令')
  const old = views.getState()[key]
  update({ busy: true, message: '正在准备远端操作…' })
  let prepared: ChangeResponse
  try {
    await migrate()
    current()
    prepared = await call({ op: 'prepare', plan })
    current()
  } catch (e) {
    failure(e, old)
    throw e
  }
  const { command, status } = prepared
  const marker = status!.marker
  const receipt: Receipt = { marker }
  const progress = (message: string) =>
    update({ busy: true, marker, session: receipt.session, message })
  progress('正在发送远程指令…')
  const check = () => {
    current()
    if (views.getState()[key]?.marker !== marker) throw Error('已停止等待，未重发')
  }
  // A queued send may outlive dispatchRemote (e.g. while advance waits).
  // Persist the session as soon as both submission and binding are known.
  let sentReceipt: Promise<ChangeResponse> | undefined
  let submitted = false
  function reportSent() {
    if (!submitted || !receipt.session || sentReceipt) return
    sentReceipt = call({ op: 'report', scope, ...receipt, state: 'sent' })
    // Dispatch may reject or never resolve. The durable plan still blocks replay.
    void sentReceipt.catch(() => {})
  }
  let failed: string | undefined
  let outcome: 'unknown' | 'completed' | 'failed' = 'unknown'
  try {
    try {
      await ProjectSessionPort.dispatch(
        ref,
        command
          ? { capabilityId: command.id, mode: 'design', name: command.name }
          : scope === 'promotion'
            ? { folder: action.folder! }
            : { plan: marker, ...(scope === 'frontend' ? { frontend: true } : {}) },
        command?.text ?? action.text!,
        check,
        (session, turn) => {
          check()
          Object.assign(receipt, { session, turn })
          reportSent()
          if (command) action.bound?.(command.id, session)
          progress(scope === 'frontend' && submitted ? '已发送，等待远端回执' : '等待远端回执')
        },
        () => {
          submitted = true
          check()
          reportSent()
          progress('已发送')
          action.sent?.()
        },
        action.canReveal,
      )
      check()
      if (!sentReceipt) throw Error('未收到会话回执')
      await sentReceipt
      check()
      const result = await ProjectSessionPort.wait(ref, receipt, check, progress, (m) => {
        failed = m
      })
      check()
      outcome = result === 'unknown' ? 'unknown' : 'completed'
    } catch (e) {
      check()
      if (!submitted) {
        await call({ op: 'end', scope, marker })
        current()
        update({ message: message(e) })
        throw e
      }
      outcome = failed ? 'failed' : 'unknown'
      failed = failed ?? message(e)
    }
    await call({ op: 'report', scope, ...receipt, state: outcome, failure: failed?.slice(0, 2048) })
    check()
    progress(outcome === 'completed' ? '远端已完成，正在回读核对' : '正在回读核对，未重发')
    const result = await call({ op: 'verify', scope, marker })
    check()
    return present(result, update)
  } catch (e) {
    if (views.getState()[key]?.marker === marker && !(e instanceof UnverifiedChange))
      update({ marker, session: receipt.session, message: message(e) })
    throw e
  }
}

// Recovery has no dispatch path. Reconnect, reload and explicit retries only
// ask the main process to compare originals against the saved expectations.
export function useChangeStatus(ref: RemoteWorkspaceRef | undefined, scope: ChangeScope) {
  const key = ref ? keyOf(ref, scope) : ''
  return views((s) => s[key])
}

export function useChangeView(
  ref: RemoteWorkspaceRef | undefined,
  scope: ChangeScope,
  onVerified?: () => void,
) {
  const generation = useWorkspaceStore((s) => s.generation)
  const online = useWorkspaceStore((s) => s.remoteStatus?.state === 'online')
  useCclinkStore((s) => s.session.user?.id)
  const key = ref ? keyOf(ref, scope) : ''
  const view = useChangeStatus(ref, scope)
  const resume = async () => {
    if (!ref || views.getState()[key]?.busy) return
    const { call, migrate, check, update, failure } = channel(ref, scope)
    let pending: ChangeStatus | undefined
    try {
      await migrate()
      check()
      pending = (await call({ op: 'pending', scope })).status
      check()
      if (views.getState()[key]?.busy) return
      if (!pending) {
        const latest = views.getState()[key]
        if (latest?.marker || latest?.legacy) update()
        return
      }
      const { marker, session } = pending
      update({ marker, session, busy: true, message: '正在回读核对，未重发' })
      const result = await call({ op: 'verify', scope, marker })
      check()
      if (views.getState()[key]?.marker !== marker) return
      present(result, update)
      onVerified?.()
    } catch (e) {
      if (e instanceof UnverifiedChange) return
      const latest = views.getState()[key]
      if (pending ? latest?.marker === pending.marker : !latest?.busy) failure(e, pending)
    }
  }
  useEffect(() => {
    if (ref) void resume()
  }, [key, generation, online])
  const end = async () => {
    if (!ref || !view || key !== keyOf(ref, scope) || views.getState()[key] !== view) return
    const { call, update, check } = channel(ref, scope)
    if (view.legacy) {
      const legacy = view.legacy
      try {
        check()
        if (
          legacy.key !== storageKey(ref, 'pending') ||
          localStorage.getItem(legacy.key) !== legacy.raw
        )
          throw Error('旧回执已变化，请重新核对')
        localStorage.removeItem(legacy.key)
      } catch (e) {
        update({ ...view, message: message(e) })
        return
      }
      update()
      // A different receipt may already exist in main. Never end it implicitly.
      await resume()
      return
    }
    update()
    if (view.marker) {
      try {
        await call({ op: 'end', scope, marker: view.marker })
      } catch (e) {
        update({ ...view, busy: false, message: message(e) })
      }
    }
  }
  return {
    view,
    resume,
    end,
    reveal: ref && view?.session ? () => revealRemote(ref, view.session!) : undefined,
  }
}
