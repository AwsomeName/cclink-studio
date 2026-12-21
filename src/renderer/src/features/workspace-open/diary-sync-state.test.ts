import { describe, expect, it } from 'vitest'
import type { PersonalSpaceSyncStatus } from '@shared/git'
import { diarySyncView, syncLocation } from './diary-sync-state'
const snapshot = {
  workspacePath: '/space',
  remoteUrl: '/repo',
  branch: 'main',
  head: 'a',
  target: 'a',
  checkedAt: '2026-12-21T08:00:00Z',
  changes: '',
  localChanges: '',
  diverged: false,
}
const status: PersonalSpaceSyncStatus = {
  configured: true,
  changed: 0,
  unpushed: 0,
  pendingFiles: 0,
  paused: false,
  lastSuccessAt: snapshot.checkedAt,
  snapshot,
}
describe('我的空间 · 页面和底栏', () => {
  it('只在已读到本机状态并确认最近一次收发后显示成功', () => {
    expect(diarySyncView({}, false).kind).toBe('loading')
    expect(diarySyncView({ status, readError: true }, false).kind).toBe('read')
    expect(diarySyncView({ status: { ...status, unavailable: 'unreadable' } }, false).kind).toBe(
      'read',
    )
    expect(diarySyncView({ status: { ...status, configured: false } }, false).kind).toBe('setup')
    expect(diarySyncView({ status: { ...status, lastSuccessAt: undefined } }, false).kind).toBe(
      'unverified',
    )
    expect(diarySyncView({ status: { ...status, unpushed: 1 } }, false).kind).toBe('unverified')
    expect(diarySyncView({ status }, false).kind).toBe('ok')
  })
  it('手动确认、认证、编辑、失败和退出未传优先于成功时间', () => {
    const pending = {
      ...status,
      pendingFiles: 2,
      lastExit: { at: '2026-12-21T09:00:00Z', outcome: 'failed' as const },
    }
    expect(diarySyncView({ status: pending }, false)).toMatchObject({
      title: '待上传 2 项',
      action: '重试同步',
    })
    expect(diarySyncView({ status: pending }, false).detail).toContain('上次退出 Studio')
    expect(diarySyncView({ status: pending }, true).kind).toBe('dirty')
    expect(diarySyncView({ status: pending, authentication: true }, false).kind).toBe('auth')
    expect(
      diarySyncView({ status: { ...status, snapshot: { ...snapshot, conflict: 'both' } } }, false)
        .kind,
    ).toBe('conflict')
    expect(
      diarySyncView(
        { status: { ...status, snapshot: { ...snapshot, pendingRemoteUrl: '/next' } } },
        false,
      ).kind,
    ).toBe('verify')
    expect(diarySyncView({ status, error: '未能同步' }, false).kind).toBe('failed')
    expect(diarySyncView({ status, busy: true }, true).kind).toBe('busy')
  })
  it('地址变动优先于上次成功，禁止未核对直接同步', () => {
    const paused = diarySyncView(
      {
        status: {
          ...status,
          originIssue: { kind: 'changed', current: '/other', message: '请核对地址' },
        },
      },
      false,
    )
    expect(paused).toMatchObject({ kind: 'origin', action: '', detail: '请核对地址', tone: 'warn' })
  })
  it('地址摘要区分服务和路径，拒绝展示带凭证的 URL', () => {
    expect(syncLocation('https://github.com/example/space.git')).toMatchObject({
      service: 'GitHub',
      name: 'example/space',
    })
    expect(syncLocation('git@host:me/diary.git').name).toBe('me/diary')
    expect(syncLocation('https://user:secret@host/x').address).toBe('')
    expect(syncLocation('/home/example/diary.git').service).toBe('本机')
  })
})
