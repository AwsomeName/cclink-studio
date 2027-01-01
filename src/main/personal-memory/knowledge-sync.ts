import { randomBytes } from 'node:crypto'
import {
  knowledgePlan,
  utcMonth,
  type Library,
  type KnowledgeCopy,
  type MemoryRequest,
} from '../../shared/personal-memory'
import { CloudError } from '../cloud-services/provider'
import { knowledgeKey, type KnowledgeClient } from './knowledge'
import { check, type MemoryStore } from './store'

type State = Library['knowledge']
type Enable = Extract<MemoryRequest, { op: 'knowledge' }>
const same = (a: State, b: State) => a.account === b.account && a.instance === b.instance
const matches = (c: KnowledgeCopy, e: { id: string; version: number }) =>
  c.id === e.id && c.version === e.version

export async function bindKnowledge(store: MemoryStore, input: Enable, current: () => boolean) {
  const verify = () => check(current(), '记忆视图已关闭')
  await store.update((data) => {
    verify()
    check(data.revision === input.revision, '记忆已变化，请重新核对账号')
    const k = data.knowledge
    if (k.account !== input.account || !k.instance) {
      check(
        !k.copies.length && !data.folders.some((f) => f.knowledge),
        '请先关闭所有知识库文件夹并完成撤回',
      )
      data.knowledge = {
        account: input.account,
        instance: 'studio-memory-' + randomBytes(12).toString('hex'),
        copies: [],
        ready: false,
        usage: k.usage,
      }
      data.revision++
    } else {
      delete k.permissionDenied
      delete k.error
      for (const c of k.copies) if (c.status === 'error') c.status = 'removing'
    }
  }, verify)
}

function failure(k: State, err: unknown, writing: boolean) {
  k.error = '知识库同步失败，请核对网络、账号与实例配置后重试'
  if (!(err instanceof CloudError)) return
  if (err.code === 'public') k.error = err.message
  else if (writing && (['http-402', 'http-507'].includes(err.code) || err.codes.includes(7069))) {
    k.writeBlockedMonth = utcMonth()
    k.error = '写入或存储额度不足，本月暂停上传，仍可撤回'
  } else if (err.code === 'http-429') {
    k.retryAt = Date.now() + Math.max(1000, err.retryAfterMs ?? 30000)
    k.error = '知识库请求受限，稍后自动重试'
  } else if (['http-401', 'http-403', 'disconnected'].includes(err.code))
    k.error = '请核对 Cloudflare 账号与 AI Search:Edit 权限'
  else if (err.code === 'config' || err.code === 'response')
    k.error = '知识库配置或响应不匹配，已停止，请核对实例'
}

export async function syncKnowledge(
  store: MemoryStore,
  clientFor: (account: string, instance: string) => KnowledgeClient,
  live: () => boolean,
) {
  const initial = (await store.read()).knowledge
  if (!live() || !initial.account || !initial.instance || (initial.retryAt ?? 0) > Date.now())
    return
  const verify = () => check(live(), '知识库同步已停止')
  const update = (edit: (k: State, s: Library) => void) =>
    store.update((s) => {
      verify()
      check(same(initial, s.knowledge), '知识库目标已变化')
      edit(s.knowledge, s)
    }, verify)
  const client = clientFor(initial.account, initial.instance)
  if (!initial.ready) {
    try {
      await client.create()
      await update((k) => {
        k.ready = true
        delete k.error
      })
    } catch (e) {
      if (live()) await update((k) => failure(k, e, false))
      return
    }
  }
  const processed = new Set<string>()
  while (live()) {
    const data = await store.read()
    const k = data.knowledge
    if (!live() || !same(k, initial) || (k.retryAt ?? 0) > Date.now()) return
    const plan = knowledgePlan(data)
    const removing = plan.remove.length > 0
    const batch: KnowledgeCopy[] = []
    const fresh = new Set<string>()
    if (removing) batch.push(...plan.remove.slice(0, 4))
    else
      for (const note of plan.pending) {
        const key = knowledgeKey(note)
        if (processed.has(key)) continue
        const old = k.copies.find((c) => matches(c, note))
        if (old?.status === 'error') continue
        if (k.writeBlockedMonth === utcMonth() && !old?.itemId) continue
        if (!old) fresh.add(key)
        batch.push(
          old ?? { id: note.id, version: note.version, key, status: 'intent', at: Date.now() },
        )
        if (batch.length === 4) break
      }
    if (!batch.length) return
    const admitted: KnowledgeCopy[] = []
    await update((state, s) => {
      const latest = knowledgePlan(s)
      for (const row of batch) {
        if (
          removing
            ? !latest.remove.some((c) => c.key === row.key)
            : latest.remove.length || latest.versions.get(row.id) !== row.version
        )
          continue
        if (removing) row.status = 'removing'
        if (fresh.has(row.key)) state.copies.push(row)
        else if (removing) state.copies.find((c) => c.key === row.key)!.status = 'removing'
        admitted.push(row)
      }
    })
    const results = await Promise.all(
      admitted.map(async (row) => {
        processed.add(row.key)
        try {
          verify()
          let id = row.itemId
          const found = !id && !fresh.has(row.key) ? await client.lookup(row.key) : undefined
          id ??= found?.id
          verify()
          if (removing) {
            if (id) await client.remove(id)
            return { row, deleted: true }
          }
          const note = data.entries.find((e) => matches(row, e))!
          const current = async () => {
            const now = await store.read()
            return (
              live() &&
              same(now.knowledge, k) &&
              knowledgePlan(now).versions.get(row.id) === row.version
            )
          }
          const remote =
            found ?? (id ? await client.status(id, row.key) : await client.upload(note, current))
          return { row, remote }
        } catch (error) {
          return { row, error }
        }
      }),
    )
    if (!live()) return
    let failed = false
    await update((state, s) => {
      const { versions } = knowledgePlan(s)
      for (const result of results) {
        const { row } = result
        const copy = state.copies.find((c) => c.key === row.key)
        if (!copy) continue
        if (result.deleted) {
          state.copies = state.copies.filter((c) => c !== copy)
          continue
        }
        if ('error' in result) {
          failed = true
          failure(state, result.error, !removing && !row.itemId)
          continue
        }
        if (result.remote) {
          const { id, status } = result.remote
          if (result.remote.warnings?.length) copy.warning = true
          copy.itemId = id
          copy.at = Date.now()
          copy.status = !versions.has(row.id)
            ? 'removing'
            : versions.get(row.id) !== row.version
              ? 'queued'
              : status === 'skipped' || status === 'outdated'
                ? 'error'
                : status
        }
      }
      if (!failed) {
        if (state.copies.some((c) => c.status === 'error')) state.error = '知识库索引失败，请重试'
        else if (state.writeBlockedMonth !== utcMonth()) delete state.error
      }
    })
    if (failed) return
  }
}
