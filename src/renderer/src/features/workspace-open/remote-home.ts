import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { create } from 'zustand'
import { REMOTE_ERROR_CODE } from '@shared/remote-error'
import { resolveRemoteWorkspaceFilePath } from '@shared/remote-file-path'
import { createRemoteMutationIdentity } from '@shared/remote-mutation-identity'
import { studioHomeFile, studioHomeLimit, studioHomeRules } from '@shared/studio-home'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { revealAgentChatAndFocus } from '../agent-conversations/project-conversations'
import {
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'

function pathOf(
  ref: RemoteWorkspaceRef,
  file: typeof studioHomeFile | typeof studioHomeRules = studioHomeFile,
) {
  const path = resolveRemoteWorkspaceFilePath(ref, file)
  if (!path) throw Error('项目路径无效')
  return path
}
export class HomeTransportError extends Error {}

export async function readRemoteHome(ref: RemoteWorkspaceRef, verify = false, check?: () => void) {
  return readHomeText(ref, pathOf(ref), verify, check)
}

export async function readRemoteRules(ref: RemoteWorkspaceRef) {
  try {
    return (await readHomeText(ref, pathOf(ref, studioHomeRules))) ?? undefined
  } catch {
    return null
  }
}

async function readHomeText(
  ref: RemoteWorkspaceRef,
  path: string,
  verify = false,
  check?: () => void,
) {
  const result = await window.cclinkStudio.remote.readFile({ ref, path })
  check?.()
  if (!result.success || !result.file) {
    const code = result.remoteError?.code
    // Older CCLink providers wrap the filesystem failure in FILE_FAILED.
    if (
      !result.success &&
      !result.unavailable &&
      result.remoteError?.layer !== 'transport' &&
      (code === REMOTE_ERROR_CODE.FILE_NOT_FOUND ||
        (ref.transport === 'cclink' &&
          (!code || code === REMOTE_ERROR_CODE.FILE_FAILED) &&
          /\bENOENT\b|file not found|文件不存在/i.test(
            result.remoteError?.message || result.error || '',
          )))
    )
      return null
    if (result.remoteError?.layer === 'transport')
      throw new HomeTransportError(
        code === REMOTE_ERROR_CODE.REQUEST_TIMEOUT
          ? '读取远程首页超时。'
          : '读取首页时远程连接不可用。',
      )
    throw Error('远程首页暂不可读')
  }
  const { content, complete } = result.file
  if (result.file.path !== path) throw Error('文件路径不符')
  if (verify && ref.transport === 'codexhost') {
    // Host line reads omit the final newline. Its preview uses version-bound
    // byte reads, preserving the difference between a final LF and no LF.
    const original = await window.cclinkStudio.remote.preview({ ref, path })
    check?.()
    if (!original.success || original.value.kind !== 'text') throw Error('未能读取远程原文')
    return checkedText(original.value.text, original.value.complete)
  }
  return checkedText(content, complete)
}
function checkedText(content: string, complete: boolean) {
  if (
    !complete ||
    content.includes('\0') ||
    new TextEncoder().encode(content).length > studioHomeLimit
  )
    throw Error('未能读取完整首页')
  return content
}

export async function creationEnded(ref: RemoteWorkspaceRef, sessionId: string) {
  const view = await window.cclinkStudio.codexHostWorkspace
    .readSession({ sessionId, recent: true })
    .catch(() => null)
  return !!(
    view?.success &&
    view.value.session.id === sessionId &&
    view.value.session.machineId === ref.endpointId &&
    view.value.session.workspacePath === ref.path &&
    !view.value.activeTurnId &&
    !view.value.interactions.length &&
    ['completed', 'failed', 'interrupted'].includes(view.value.turns.at(-1)?.state ?? '')
  )
}

export interface RemoteHomeDraft {
  text: string
  pending?: 'sending' | 'verify' | 'uncertain'
  sessionId?: string
  error?: string
}
// Only UI drafts and receipts live here. File contents and turn progress
// always come from the provider and the existing session service.
export const useRemoteHomes = create<{ drafts: Record<string, RemoteHomeDraft | undefined> }>(
  () => ({ drafts: {} }),
)
export function draftKey(ref: RemoteWorkspaceRef) {
  return JSON.stringify([workspaceRefKey(ref), ref.path])
}
export function putDraft(key: string, draft?: RemoteHomeDraft) {
  useRemoteHomes.setState((s) => {
    const drafts = { ...s.drafts }
    if (draft) drafts[key] = draft
    else delete drafts[key]
    return { drafts }
  })
}

export function openHomeSession(ref: RemoteWorkspaceRef, id: string) {
  const target = captureActiveWorkspaceTarget()
  const store = useCodexHostSessionStore.getState()
  store.select(ref, id)
  void store.loadWorkspace(ref)
  revealAgentChatAndFocus({
    shouldFocus: () =>
      isWorkspaceTargetCurrent(target) &&
      codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)?.selectedSessionId === id,
  })
}
export async function sendHome(ref: RemoteWorkspaceRef, text: string, current: () => boolean) {
  const key = draftKey(ref)
  const before = useRemoteHomes.getState().drafts[key]
  if (!current() || before?.pending || before?.text !== text) return
  const request: RemoteHomeDraft = { text, pending: 'sending' }
  putDraft(key, request)
  const finish = (next: RemoteHomeDraft) => {
    if (useRemoteHomes.getState().drafts[key] === request) putDraft(key, next)
  }
  let sent = false
  try {
    const status = await window.cclinkStudio.remote.getStatus(ref)
    if (status.state !== 'online' || !status.capabilities.file.read)
      throw Error('请先恢复远程文件连接')
    const existing = await readRemoteHome(ref)
    if (existing !== null) throw Error('远端已有首页，未提交创建。')
    if (!current()) throw Error('项目已切换，未提交创建。')
    if (status.capabilities.file.create) {
      const store = useCclinkStore.getState()
      const session =
        store.sessions.find(
          (s) => s.id === store.selectedSessionId && sessionMatchesRemoteWorkspace(s, ref),
        ) ?? (await store.createSession(ref, '创建项目首页', { select: false }))
      if (!current() || !sessionMatchesRemoteWorkspace(session, ref))
        throw Error('项目已切换，未提交创建。')
      sent = true
      const result = await window.cclinkStudio.remote.createFile({
        ref,
        sessionId: session.id,
        ...createRemoteMutationIdentity(),
        path: pathOf(ref),
        type: 'file',
        content: text,
      })
      if (!result.success && result.diskState === 'unchanged') {
        finish({ text, error: '远端拒绝创建，草稿已保留。' })
      } else finish({ text, pending: result.success ? 'verify' : 'uncertain' })
    } else if (ref.transport === 'codexhost' && status.capabilities.agent.session) {
      sent = true
      const result = await window.cclinkStudio.codexHostWorkspace.createSession({
        ref,
        harness: 'codex',
        purpose: 'create-home',
        text,
      })
      if (!result.success) {
        finish({
          text,
          error: result.error.message,
          pending: result.error.code === 'HOME_UNCONFIRMED' ? 'uncertain' : undefined,
        })
        return
      }
      const { id, machineId, workspacePath } = result.value
      if (machineId !== ref.endpointId || workspacePath !== ref.path) throw Error()
      finish({ text, pending: 'verify', sessionId: id })
      if (current()) openHomeSession(ref, id)
    } else throw Error('此连接暂不支持创建，请复制草稿后在远端保存。')
  } catch (e) {
    finish(
      sent
        ? { text, pending: 'uncertain' }
        : { text, error: e instanceof Error ? e.message : '未提交创建，请重试。' },
    )
  }
}
