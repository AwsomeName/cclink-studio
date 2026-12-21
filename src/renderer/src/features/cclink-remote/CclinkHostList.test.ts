import { describe, expect, it } from 'vitest'
import type { CclinkServer } from '@shared/cclink'
import { duplicateNames, idSuffix, lastSeenText } from './CclinkHostList'
import { cclinkAccountLabel } from './CclinkPanel'

const server = (id: string, name: string): CclinkServer => ({
  id,
  name,
  hostname: name,
  os: 'darwin',
  status: 'offline',
  agentVersion: 'unknown',
  lastSeen: 0,
  workspaces: [],
})

describe('CCLink host list', () => {
  it('flags names shared by several hosts and tells them apart by id suffix', () => {
    const servers = [server('a-2d19', 'MBP'), server('b-9f3a', 'MBP'), server('c-1c8e', 'Air')]
    expect([...duplicateNames(servers)]).toEqual(['MBP'])
    expect(idSuffix('agent_9f3a')).toBe('…9f3a')
  })

  it('says when an offline host was last seen, and nothing for a missing time', () => {
    const now = Date.UTC(2026, 11, 21)
    expect(lastSeenText(0, now)).toBeNull()
    expect(lastSeenText(now - 30_000, now)).toBe('最后在线 刚刚')
    expect(lastSeenText(now - 5 * 60_000, now)).toBe('最后在线 5 分钟前')
    expect(lastSeenText(now - 3 * 3_600_000, now)).toBe('最后在线 3 小时前')
    expect(lastSeenText(now - 18 * 86_400_000, now)).toBe('最后在线 18 天前')
  })

  it('shows the phone suffix instead of the cloud placeholder name', () => {
    expect(cclinkAccountLabel({ nickname: 'User', phone: '13800008392' })).toBe(
      'CCLink · 尾号 8392',
    )
    expect(cclinkAccountLabel({ nickname: 'User', phone: null })).toBe('CCLink 用户')
    expect(cclinkAccountLabel({ nickname: '小刘', phone: null })).toBe('小刘')
  })
})
