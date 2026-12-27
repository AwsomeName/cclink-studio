import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { identityColorIndex } from './identity-color'

export type RemoteHost = Pick<RemoteWorkspaceRef, 'transport' | 'endpointId'>

const STORAGE_KEY = 'cclink-studio:remote-host-tones:v1'
const MAX_HOSTS = 128
const tones = ['blue', 'amber', 'violet', 'mint', 'pink', 'cyan', 'orange', 'lime'] as const
type Tone = (typeof tones)[number]

/** 主机条使用带通道前缀的键。只解第一层，保留端点本身的大小写和冒号。 */
export function remoteHostFromKey(key: string): RemoteHost | undefined {
  const separator = key.indexOf(':')
  const transport = key.slice(0, separator)
  if (separator < 0 || (transport !== 'codexhost' && transport !== 'cclink')) return
  return { transport, endpointId: key.slice(separator + 1) }
}

// Map 和持久化对象均按最近使用顺序排列，最旧在前。
let cache: Map<string, Tone> | undefined

function loadTones(): Map<string, Tone> {
  const table = new Map<string, Tone>()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return table
    const data: unknown = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return table
    for (const [key, value] of Object.entries(data).slice(-MAX_HOSTS)) {
      const tone = tones.find((item) => item === value)
      if (tone && remoteHostFromKey(key)?.endpointId.trim()) table.set(key, tone)
    }
  } catch {
    // 存储不可用或旧数据损坏时仍可在内存中分配。
  }
  return table
}

function allocate(key: string, table: Map<string, Tone>): Tone {
  const counts = tones.map(() => 0)
  for (const tone of table.values()) counts[tones.indexOf(tone)]++
  const start = identityColorIndex(key, tones.length)
  let best = start
  for (let i = 1; i < tones.length; i++) {
    const index = (start + i) % tones.length
    if (counts[index] < counts[best]) best = index
  }
  return tones[best]
}

export function remoteHostColor({ transport, endpointId }: RemoteHost): string | undefined {
  if (!endpointId.trim()) return
  const key = `${transport}:${endpointId}`
  const table = (cache ??= loadTones())
  let tone = table.get(key)
  if (tone) {
    // 命中只更新内存顺序，下次新增主机时一起保存，避免每次渲染同步写盘。
    table.delete(key)
    table.set(key, tone)
  } else {
    if (table.size >= MAX_HOSTS) table.delete(table.keys().next().value!)
    tone = allocate(key, table)
    table.set(key, tone)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(table)))
    } catch {
      // 拒绝写入或空间不足时继续使用本次会话的映射。
    }
  }
  return `var(--remote-host-${tone})`
}

/** 只供测试模拟重启，不清除已保存的偏好。 */
export function resetRemoteHostToneCacheForTests(): void {
  cache = undefined
}
