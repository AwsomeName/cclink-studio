import type { PersonalSpaceSyncStatus } from '@shared/git'
import { GIT_SYNC_REASON_LABELS } from '@shared/git/git-sync-events'

export interface DiarySyncState {
  busy?: boolean
  status?: PersonalSpaceSyncStatus
  error?: string
  readError?: boolean
  authentication?: boolean
  finishedAt?: number
  revision?: number
}

export function syncTime(at: string) {
  const d = new Date(at)
  if (!Number.isFinite(d.getTime())) return '时间未知'
  const day = d.toDateString() === new Date().toDateString() ? '今天' : d.toLocaleDateString()
  return (
    day + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  )
}

export function diarySyncView(s: DiarySyncState, dirty: boolean) {
  const status = s.status,
    snapshot = status?.snapshot,
    pending = status?.pendingFiles ?? 0
  const view = (
    kind: string,
    title: string,
    detail: string,
    action = '',
    tone: 'info' | 'ok' | 'warn' = 'info',
  ) => ({ kind, title, detail, action, tone })
  if (s.busy) return view('busy', '正在同步', '正在核对这台电脑和仓库的内容…')
  if (s.readError || status?.unavailable)
    return view(
      'read',
      '未能读取同步状态',
      status?.unavailable || '请重新检查本机设置和待上传内容。',
      '重新读取',
      'warn',
    )
  if (!status) return view('loading', '正在读取同步状态', '正在检查本机设置和待上传内容。')
  if (snapshot?.pendingRemoteUrl)
    return view(
      'verify',
      '更换结果待核对',
      s.error || '自动同步已暂停。请核对新仓库，再继续同步。',
      '核对并继续',
      'warn',
    )
  if (!status.configured)
    return view(
      'setup',
      '尚未设置同步',
      s.error || '内容目前保存在这台电脑上。连接仓库后可双向同步。',
      '设置同步',
    )
  if (status.originIssue)
    return view('origin', '同步已暂停', status.originIssue.message, '', 'warn')
  if (snapshot?.conflict)
    return view(
      'conflict',
      '两份内容需要你决定',
      '两边改了同一处，原文均已保留。处理前自动同步暂停。',
      '',
      'warn',
    )
  if (s.authentication)
    return view(
      'auth',
      '需要更新认证',
      s.error || '认证失败，自动同步已暂停。',
      '去 GitHub 设置',
      'warn',
    )
  if (dirty)
    return view(
      'dirty',
      '请先保存内容',
      '我的空间有未保存的编辑，保存后可以继续同步。',
      '查看未保存内容',
      'warn',
    )
  const exit = status.lastExit
  const leftover =
    exit &&
    exit.outcome !== 'succeeded' &&
    (!status.lastSuccessAt || exit.at > status.lastSuccessAt) &&
    pending
  const message = leftover
    ? '上次退出 Studio 时未能上传（' +
      (GIT_SYNC_REASON_LABELS[exit.reasonCode || ''] || '网络或仓库不可用') +
      '）。改动仍在这台电脑上。'
    : s.error
  if (pending)
    return view(
      'pending',
      '待上传 ' + pending + ' 项',
      message || '已保存在本机，下次自动同步时会尝试上传。',
      message ? '重试同步' : '立即同步',
      message ? 'warn' : 'info',
    )
  if (message) return view('failed', '未能同步', message, '重试同步', 'warn')
  if (!status.lastSuccessAt || !snapshot?.target || status.unpushed)
    return view(
      'unverified',
      status.lastSuccessAt ? '等待核对仓库' : '尚未完成首次同步',
      '请同步以确认两端的内容。',
      '立即同步',
    )
  return view(
    'ok',
    '已同步',
    syncTime(status.lastSuccessAt) + ' · 本机没有待上传的内容',
    '立即同步',
    'ok',
  )
}

export function syncLocation(url: string) {
  const ssh = /^git@([\w.-]+):([\w./-]+)$/.exec(url)
  if (ssh) return { service: ssh[1], name: ssh[2].replace(/\.git$/, ''), address: url }
  if (url.startsWith('/'))
    return { service: '本机', name: url.split('/').pop() || url, address: url }
  try {
    const parsed = new URL(url)
    if (
      !['https:', 'ssh:'].includes(parsed.protocol) ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      (parsed.username && parsed.username !== 'git')
    )
      throw Error()
    return {
      service: parsed.host === 'github.com' ? 'GitHub' : parsed.host,
      name: parsed.pathname.slice(1).replace(/\.git$/, ''),
      address: url,
    }
  } catch {
    return { service: '', name: '仓库地址无效', address: '' }
  }
}
