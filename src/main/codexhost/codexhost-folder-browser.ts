import { posix } from 'node:path'
import type {
  CodexHostDirectory,
  CodexHostPrepareOpenErrorCode,
} from '../../shared/codexhost-workspace'
import { CodexHostError, record, type CodexHostClient } from './codexhost-client'
import { childPath, relativeInsideRoot } from './codexhost-path-fence'

/** Only these messages may cross the picker IPC. Host errors can include private paths. */
export class FolderError extends Error {
  constructor(
    readonly code: CodexHostPrepareOpenErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export function folderError(code: string, message: string): FolderError {
  if (
    /\b(EACCES|EPERM)\b|permission denied|operation not permitted|access denied/iu.test(message) ||
    /\/(permission-denied|access-denied|forbidden)$/u.test(code)
  )
    return new FolderError(
      'ACCESS_DENIED',
      '远端拒绝访问。请检查那台电脑上的文件夹权限，或选择其他位置。',
    )
  if (
    /\bENOTDIR\b|not[-_\s]+a?[-_\s]*dir(?:ectory)?|is[-_\s]+a[-_\s]+(?:regular[-_\s]+)?file|不是目录|不是文件夹/iu.test(
      code + ' ' + message,
    )
  )
    return new FolderError('NOT_A_DIRECTORY', '这是一个文件，请选择它所在的文件夹。')
  if (code === 'workspace-file/outside-workspace') return unsafePath()
  if (code === 'workspace-file/not-found' || /\bENOENT\b|no such file or directory/iu.test(message))
    return new FolderError('WORKSPACE_NOT_FOUND', '远端找不到这个文件夹。请从上一级目录重新选择。')
  return new FolderError('REMOTE_ERROR', '远端未能核验文件夹，请重试。')
}

function unsafePath() {
  return new FolderError('UNVERIFIED_PATH', '此位置是链接或无法核验，请选择原文件夹。')
}

/** One disposable, read-only home scope per picker. Never put it in the workspace scope cache. */
export class CodexHostFolderBrowser {
  private scope?: Promise<string>
  private readonly controller = new AbortController()
  constructor(
    readonly machineId: string,
    readonly home: string,
    private readonly client: CodexHostClient,
  ) {}
  close() {
    this.controller.abort()
    this.scope = undefined
  }

  private async list(path: string, check?: () => void) {
    const options = { signal: this.controller.signal }
    for (let attempt = 0; attempt < 2; attempt++) {
      check?.()
      const pending = (this.scope ??= this.client.startScopeThread(this.home, options))
      try {
        const threadId = await pending
        check?.()
        const result = await this.client.workspaceFiles(
          'workspaceFiles/list',
          threadId,
          { path },
          options,
        )
        if (!result.ok) {
          if (result.code === 'gateway/lookup-not-found' && !attempt) {
            if (this.scope === pending) this.scope = undefined
            continue
          }
          throw folderError(result.code, result.message)
        }
        const { entries, truncated, path: returned } = result.value
        if (!Array.isArray(entries) || (returned !== path && !(path === '.' && returned === '')))
          throw unsafePath()
        return { entries: entries.map(record), truncated: truncated === true }
      } catch (error) {
        if (this.scope === pending && !(error instanceof FolderError)) this.scope = undefined
        if (error instanceof CodexHostError && error.code === 'remote-error')
          throw folderError('', error.message)
        throw error
      }
    }
    throw unsafePath()
  }

  /** A renderer may submit an arbitrary descendant without visiting any parent. */
  async verify(dir: string, check?: () => void): Promise<string> {
    const fenced = relativeInsideRoot(this.home, dir)
    if (!fenced.ok) throw new FolderError('INVALID_PATH', '只能浏览远端主目录以内的文件夹。')
    if (fenced.relative === '.') return '.'
    let parent = '.'
    const segments = fenced.relative.split('/')
    if (segments.length > 64)
      throw new FolderError('INVALID_PATH', '目录层级过深，请选择上级目录。')
    for (const part of segments) {
      const { entries, truncated } = await this.list(parent, check)
      const entry = entries.find((e) => e.name === part)
      if (!entry && !truncated) throw folderError('workspace-file/not-found', '')
      if (entry?.type === 'file') throw folderError('', 'ENOTDIR')
      if (entry?.type !== 'directory') throw unsafePath()
      parent = posix.join(parent, part)
    }
    return parent
  }

  async directories(dir: string, limit: number): Promise<CodexHostDirectory> {
    const relative = await this.verify(dir)
    const { entries, truncated } = await this.list(relative)
    const children = new Set<string>()
    for (const { type, name } of entries) {
      if (
        type === 'directory' &&
        typeof name === 'string' &&
        !name.includes('\\') &&
        childPath(dir, name)
      )
        children.add(name)
    }
    return {
      path: dir,
      parent: dir === this.home ? null : posix.dirname(dir),
      children: [...children].slice(0, limit).sort((a, b) => a.localeCompare(b)),
      ...(truncated || children.size > limit ? { truncated: true } : {}),
    }
  }
}
