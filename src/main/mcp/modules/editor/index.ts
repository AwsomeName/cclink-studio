import { assertAgentTarget } from '../../../agent-core/tools/space-source-protection'
import {
  editorMoveSchema,
  editorMkdirSchema,
  relocationPrepareResultSchema,
  relocationCommitResultSchema,
} from '../../../../shared/ipc/editor-schema'
import { summarizeToolConfirmation } from '../../tool-confirmation-summary'
import {
  inspectNativeSchedulingToolUse,
  inspectNativeSchedulingSymlinkToolUse,
} from '../../../agent-core/backends/claude-native-scheduling-policy'
/**
 * 编辑器工具模块
 *
 * 提供工作空间编辑、目录创建与文件搬移工具。
 * Agent 写入 Markdown → 渲染进程实时渲染为富文本。
 *
 * 工具通过 IPC 推送内容到渲染进程，等待 ack 确认。
 * 这与 PermissionManager 的 requestConfirmation 模式类似。
 */

import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { ToolModule, ToolDefinition, ToolExecutionContext } from '../../types'
import {
  editorIpcEvents,
  type RelocationPrepare,
  type RelocationCommit,
  type EditorReadRequest,
  type EditorSaveRequest,
  type EditorSessionState,
  type EditorSessionStateRequest,
} from '../../../../shared/ipc/editor'
import type {
  FsRenderResult,
  FsSaveTextDocumentResult,
  FsTextDocumentSnapshot,
} from '../../../../shared/ipc/fs'
import type { FileService, DirEntry } from '../../../fs/file-service'
import type { FileAccessContext } from '../../../fs/file-service'
import { isOfficeTextExtractable, officeRenderResultToText } from './office-text'

export interface EditorFileAccess extends Partial<
  Pick<
    FileService,
    'relocateEntries' | 'mkdirEntries' | 'moveConfirmationReason' | 'moveSummaryFacts'
  >
> {
  readFile(filePath: string): Promise<{ content: string; encoding: string }>
  readDir(dirPath: string, options?: { showHiddenFiles?: boolean }): Promise<DirEntry[]>
  readTextDocument(filePath: string): Promise<FsTextDocumentSnapshot>
  /** 只读解析（docx/pptx/xlsx 等），用于把 Office 文件提取成文本。 */
  renderFile?(filePath: string): Promise<FsRenderResult>
  /** Versioned, atomic document save (the same path the editor's own save uses). */
  saveTextDocument(input: {
    filePath: string
    content: string
    /** `null`: the file must not exist yet. */
    expectedHash?: string | null
  }): Promise<FsSaveTextDocumentResult>
  withAccess?<T>(context: FileAccessContext, operation: () => T): T
}

/** The renderer must answer quickly; a hung renderer must not let a write slip past a draft. */
const SESSION_STATE_TIMEOUT = 5_000

/** 等待中的编辑器操作 */
interface PendingOperation {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

/**
 * Agents often pass project-relative paths ("需求说明.md"). Node would resolve them against the
 * Studio process directory, so resolve them against the run's trusted local project instead.
 */
export function withProjectRelativePaths(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Record<string, unknown> {
  const root =
    context?.trustedWorkspace?.kind === 'local' ? context.trustedWorkspace.rootPath : null
  if (!root) return params
  let next = params
  for (const key of ['filePath', 'dirPath'] as const) {
    const value = params[key]
    if (typeof value !== 'string' || !value.trim() || isAbsolute(value.trim())) continue
    next = { ...next, [key]: resolve(root, value.trim()) }
  }
  if (Array.isArray(params.paths))
    next = {
      ...next,
      paths: params.paths.map((value) =>
        typeof value === 'string' && value.trim() ? resolve(root, value) : value,
      ),
    }
  if (Array.isArray(params.moves))
    next = {
      ...next,
      moves: params.moves.map((value) => {
        if (!value || typeof value !== 'object') return value
        const move = { ...value }
        for (const key of ['sourcePath', 'targetPath'])
          if (typeof move[key] === 'string' && move[key].trim())
            move[key] = resolve(root, move[key])
        return move
      }),
    }
  return next
}

/** 超时时间（毫秒） */
const OPERATION_TIMEOUT = 30_000

/**
 * 编辑器与工作区文本工具定义
 */
const EDITOR_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'editor_mkdir',
    description: '在当前本地工作空间递归创建目录，已有目录跳过，已有文件拒绝。不会删除或覆盖文件。',
    inputSchema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          minItems: 1,
          maxItems: 100,
          items: { type: 'string', minLength: 1, maxLength: 4096 },
        },
      },
      required: ['paths'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'editor_move',
    description:
      '移动或重命名本地工作空间内文件和目录。targetPath 含最终文件名。未保存草稿整批拒绝（EDITOR_SESSION_DIRTY），同名拒绝（EEXIST）。Markdown 配套 .assets 自动随迁，Tab 跟随新路径。不会删除文件。',
    inputSchema: {
      type: 'object',
      properties: {
        moves: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: {
            type: 'object',
            properties: {
              sourcePath: { type: 'string', minLength: 1, maxLength: 4096 },
              targetPath: { type: 'string', minLength: 1, maxLength: 4096 },
            },
            required: ['sourcePath', 'targetPath'],
          },
        },
        createParents: { type: 'boolean', description: '自动创建目标父目录，默认 true' },
        summary: { type: 'string', maxLength: 120 },
      },
      required: ['moves'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'editor_write',
    description:
      '写入完整 Markdown 文档。必须指定 filePath，内容持久化到磁盘并自动创建父目录。若用户正在编辑器中修改该文件且尚未保存，会拒绝写入并返回 EDITOR_SESSION_DIRTY，不覆盖任何一方。图片显示宽度只能写成 <img src="路径" alt="说明" width="像素">；其他原始 HTML 所在的 Markdown 块会按原文显示和编辑。',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: '完整的 Markdown 内容',
        },
        filePath: {
          type: 'string',
          description: '目标文件路径。',
        },
        title: {
          type: 'string',
          description: '创建新 Tab 时的标题（如 "Report.md"）。默认 "Untitled.md"。',
        },
      },
      required: ['content', 'filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'editor_append',
    description:
      '在 Markdown 文档末尾追加内容。必须指定 filePath，内容持久化到磁盘。用户有未保存修改时返回 EDITOR_SESSION_DIRTY。',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: '要追加的 Markdown 内容',
        },
        filePath: {
          type: 'string',
          description: '目标文件路径。',
        },
      },
      required: ['content', 'filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'editor_insert',
    description:
      '在 Markdown 文档指定位置插入内容。必须指定 filePath，position 可选 "start" 或 "end"。用户有未保存修改时返回 EDITOR_SESSION_DIRTY。',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: '要插入的 Markdown 内容',
        },
        position: {
          type: 'string',
          description: '插入位置："start" 或 "end"。默认 "end"。',
        },
        filePath: {
          type: 'string',
          description: '目标文件路径。',
        },
      },
      required: ['content', 'position', 'filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'editor_read',
    description:
      '读取文本文件；xlsx/xlsm/docx/pptx 会自动提取为只读文本（表格按工作表、Tab 分隔）。指定 filePath 时直接读取磁盘文件，不要求文件已在编辑器中打开；省略 filePath 时读取当前活跃编辑器内容。不要用浏览器打开本地目录。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: '可选的文件路径。省略则读取当前活跃的编辑器 Tab。',
        },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'editor_list',
    description:
      '列出本地目录中的文件和子目录，用于先确认项目结构再读取文件。不要猜测文件名，也不要用浏览器打开 file:// 目录。',
    inputSchema: {
      type: 'object',
      properties: {
        dirPath: {
          type: 'string',
          description: '要列出的绝对目录路径。',
        },
        showHiddenFiles: {
          type: 'boolean',
          description: '是否显示点号开头的隐藏文件，默认 false。',
        },
      },
      required: ['dirPath'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'editor_save',
    description: '保存指定编辑器文件到磁盘，必须提供 filePath。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: '要保存的文件路径。',
        },
      },
      required: ['filePath'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

/**
 * 编辑器工具模块
 *
 * 将 Agent 的编辑请求通过 IPC 转发到渲染进程，
 * 等待渲染进程确认后返回结果。
 */
export class EditorToolModule implements ToolModule {
  readonly name = 'editor'
  readonly tools: ToolDefinition[] = EDITOR_TOOL_DEFINITIONS

  private mainWindow: BrowserWindow | null
  private readonly fileAccess: EditorFileAccess
  private pending: Map<string, PendingOperation> = new Map()

  constructor(mainWindow: BrowserWindow, fileAccess: EditorFileAccess) {
    this.mainWindow = mainWindow
    this.fileAccess = fileAccess
  }

  async getExecutionPolicy(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ) {
    if (toolName !== 'editor_move' || context?.workTaskPolicy || context?.scheduledTaskPolicy)
      return null
    if (
      context?.trustedWorkspace?.kind !== 'local' ||
      !this.fileAccess.withAccess ||
      !this.fileAccess.moveConfirmationReason
    )
      throw new Error('OUTSIDE_WORKSPACE: 需要可信本地工作空间')
    const root = context.trustedWorkspace.rootPath
    const facts = await this.fileAccess.withAccess(
      { trustedWorkspace: context.trustedWorkspace, ownerDeskFiles: context.ownerDeskFiles },
      () => this.fileAccess.moveSummaryFacts?.(params),
    )
    const summary = summarizeToolConfirmation(
      toolName,
      params,
      root,
      facts,
      !!context.trustedWorkspace.machineAccess,
    )
    const reason = await this.fileAccess.withAccess(
      { trustedWorkspace: context.trustedWorkspace, ownerDeskFiles: context.ownerDeskFiles },
      () => this.fileAccess.moveConfirmationReason!(params),
    )
    return reason
      ? {
          requireConfirmation: true,
          riskLevel: 'write' as const,
          allowAlways: false,
          reason,
          guard: reason,
          summary,
        }
      : { requireConfirmation: false, summary }
  }

  private relocationReply(id: string, timeoutMs: number, send: () => void): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => this.rejectOperation(id, 'EDITOR_SESSION_UNKNOWN: 工作台响应超时'),
        timeoutMs,
      )
      this.pending.set(id, { resolve, reject, timeout })
      try {
        send()
      } catch (error) {
        this.rejectOperation(id, 'EDITOR_SESSION_UNKNOWN: ' + String(error))
      }
    })
  }

  private async moveEntries(params: Record<string, unknown>, context: ToolExecutionContext) {
    if (context.trustedWorkspace?.kind !== 'local' || !this.fileAccess.relocateEntries)
      throw new Error('OUTSIDE_WORKSPACE')
    const workspacePath = context.trustedWorkspace.rootPath
    const window = this.mainWindow!
    const lockId = randomUUID()
    const start = Date.now()
    let prepareSent = false
    let diskCommitted = false
    try {
      const result = await this.fileAccess.relocateEntries(params, {
        operationId: lockId,
        signal: AbortSignal.any([
          AbortSignal.timeout(55_000),
          ...(context.abortSignal ? [context.abortSignal] : []),
        ]),
        prepare: async (moves) => {
          if (!context.confirmationGranted) {
            const reason = await this.fileAccess.moveConfirmationReason?.(params)
            if (reason) throw new Error('CONFIRMATION_REQUIRED: ' + reason)
          }
          const request: RelocationPrepare = {
            id: lockId,
            workspacePath,
            sourcePaths: moves.map((m) => m.sourcePath),
            targetPaths: moves.map((m) => m.targetPath),
          }
          prepareSent = true
          const reply = relocationPrepareResultSchema.parse(
            await this.relocationReply(lockId, SESSION_STATE_TIMEOUT, () =>
              window.webContents.send(editorIpcEvents.relocationPrepareRequest, request),
            ),
          )
          if (reply.dirtyPaths?.length)
            throw new Error(
              'EDITOR_SESSION_DIRTY: 请先保存或放弃修改：' + reply.dirtyPaths.join('、'),
            )
          if (!reply.ok || reply.lockId !== lockId)
            throw new Error('EDITOR_SESSION_UNKNOWN: 未取得保存锁')
        },
      })
      diskCommitted = true
      let projection: 'applied' | 'warning' | 'deferred-to-recovery' = 'applied'
      let warnings: string[] | undefined
      if (result.moved.length) {
        const request: RelocationCommit = {
          id: randomUUID(),
          operationId: result.operationId,
          workspacePath,
          lockId,
          moves: result.moved.map(({ sourcePath, targetPath, companionMoves }) => ({
            sourcePath,
            targetPath,
            companionMoves,
          })),
          relocatedMarkdownTargets: result.moved
            .filter(
              (m) =>
                m.kind === 'file' &&
                /\.(?:md|markdown)$/i.test(m.sourcePath) &&
                /\.(?:md|markdown)$/i.test(m.targetPath),
            )
            .map((m) => m.targetPath),
        }
        try {
          const reply = relocationCommitResultSchema.parse(
            await this.relocationReply(request.id, 10_000, () =>
              window.webContents.send(editorIpcEvents.relocationCommitRequest, request),
            ),
          )
          projection = reply.applied
            ? 'applied'
            : reply.deferredToRecovery
              ? 'deferred-to-recovery'
              : 'warning'
          warnings = reply.warnings
        } catch {
          projection = 'deferred-to-recovery'
        }
      }
      console.info('[FileRelocation]', {
        operationId: result.operationId,
        conversationId: context.conversationId,
        agentRunId: context.agentRunId,
        toolName: 'editor_move',
        requestedCount: result.moved.length + result.unchanged.length,
        movedCount: result.moved.length,
        createdDirCount: result.createdDirs.length,
        confirmationRequired: context.confirmationGranted === true,
        confirmationOutcome: context.confirmationGranted ? 'approved' : 'automatic',
        projection,
        durationMs: Date.now() - start,
      })
      return { ...result, projection, warnings }
    } catch (error) {
      console.warn('[FileRelocation] failed', {
        operationId: lockId,
        toolName: 'editor_move',
        conversationId: context.conversationId,
        agentRunId: context.agentRunId,
        errorCode: String(error).match(/\b[A-Z][A-Z_]{2,}\b/)?.[0],
        durationMs: Date.now() - start,
      })
      throw error
    } finally {
      // A commit reply can time out while the renderer is still rebasing open files.
      // Its commit handler or safety TTL releases that lock; abort only pre-commit work.
      if (
        prepareSent &&
        !diskCommitted &&
        !window.isDestroyed() &&
        !window.webContents.isDestroyed?.()
      )
        window.webContents.send(editorIpcEvents.relocationAbort, { lockId, reason: 'aborted' })
    }
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    context?.abortSignal?.throwIfAborted()
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      throw new Error(
        toolName === 'editor_move' ? 'EDITOR_SESSION_UNKNOWN: 主窗口不可用' : '主窗口不可用',
      )
    }

    if (toolName === 'editor_move' || toolName === 'editor_mkdir') {
      if (context?.trustedWorkspace?.kind !== 'local' || !this.fileAccess.withAccess)
        throw new Error('OUTSIDE_WORKSPACE')
      const denial =
        inspectNativeSchedulingToolUse(toolName, params) ??
        (await inspectNativeSchedulingSymlinkToolUse(
          toolName,
          params,
          context.trustedWorkspace.rootPath,
        ))
      if (denial) throw new Error(denial.reason)
      if (toolName === 'editor_move') editorMoveSchema.parse(params)
      else editorMkdirSchema.parse(params)
    }
    params = withProjectRelativePaths(params, context)
    const desk = context?.ownerDeskFiles
    if (desk && (toolName === 'editor_read' || toolName === 'editor_save') && !params.filePath)
      throw Error('Bot 文件操作需要明确的项目路径')
    const operation = async (): Promise<unknown> => {
      const action = toolName.replace(/^editor_/, '')
      if (
        ['write', 'append', 'insert', 'save'].includes(action) &&
        typeof params.filePath === 'string' &&
        /\.kicad_pcb$/i.test(params.filePath.trim())
      ) {
        throw Error('电路板修改请使用 board_read 和 board_edit，由用户在当前画布审阅保存。')
      }
      switch (action) {
        case 'mkdir':
          if (!this.fileAccess.mkdirEntries) throw new Error('文件服务不可用')
          return this.fileAccess.mkdirEntries(params, context?.abortSignal)
        case 'move':
          return this.moveEntries(params, context!)
        case 'write':
          return this.sendContentUpdate('write', params, context?.abortSignal)
        case 'append':
          return this.sendContentUpdate('append', params, context?.abortSignal)
        case 'insert':
          return this.sendContentUpdate('insert', params, context?.abortSignal)
        case 'read':
          return this.requestRead(params)
        case 'list':
          return this.listDirectory(params)
        case 'save':
          if (typeof params.filePath === 'string') await assertAgentTarget(params.filePath.trim())
          return this.requestSave(params)
        default:
          throw new Error(`未知编辑器工具: ${toolName}`)
      }
    }
    return this.fileAccess.withAccess
      ? this.fileAccess.withAccess(
          { trustedWorkspace: context?.trustedWorkspace, ownerDeskFiles: context?.ownerDeskFiles },
          operation,
        )
      : operation()
  }

  /**
   * 推送内容更新到渲染进程，等待 ack
   */
  private async sendContentUpdate(
    type: 'write' | 'append' | 'insert',
    params: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<unknown> {
    const filePath = typeof params.filePath === 'string' ? params.filePath.trim() : ''
    const content = typeof params.content === 'string' ? params.content : ''
    if (!filePath) throw new Error('编辑器写入必须提供明确的文件路径')
    // An open document with unsaved edits owns the text: never write around the user's draft.
    const session = await this.querySessionState(filePath)
    if (session.dirty || session.conflict) {
      throw new Error(
        `EDITOR_SESSION_DIRTY: 用户正在编辑器中修改 ${filePath}，${
          session.conflict ? '且有待处理的外部变更冲突' : '且有未保存的修改'
        }；为避免覆盖，本次未写入。请让用户先保存或放弃修改后再试。`,
      )
    }
    abortSignal?.throwIfAborted()
    const disk = await this.readDiskDocument(filePath)
    const nextContent = mergeEditorContent(type, disk?.content ?? '', content, params.position)
    abortSignal?.throwIfAborted()
    const result = await this.fileAccess.saveTextDocument({
      filePath,
      content: nextContent,
      expectedHash: disk ? disk.hash : null,
    })
    if (result.status === 'conflict') {
      throw new Error(
        `EDITOR_DISK_CHANGED: ${filePath} 在写入期间被其他程序修改或创建，本次未写入；请重新读取后再试。`,
      )
    }
    return {
      success: true,
      persisted: true,
      verified: true,
      filePath,
      bytes: Buffer.byteLength(result.snapshot.content, 'utf-8'),
    }
  }

  /** The current disk text and its version, or null for a file that does not exist yet. */
  private async readDiskDocument(filePath: string): Promise<FsTextDocumentSnapshot | null> {
    try {
      const raw = await this.fileAccess.readFile(filePath)
      if (raw.encoding !== 'utf-8') throw new Error(`不支持修改二进制文件: ${filePath}`)
      return await this.fileAccess.readTextDocument(filePath)
    } catch (error) {
      if (isMissingFileError(error)) return null
      throw error
    }
  }

  /** Ask the renderer whether `filePath` has an editor session with unsaved edits. */
  querySessionState(filePath: string): Promise<EditorSessionState> {
    const window = this.mainWindow
    if (!window || window.isDestroyed()) {
      return Promise.resolve({ open: false, dirty: false, conflict: false })
    }
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new Error('EDITOR_SESSION_UNKNOWN: 无法确认编辑器中该文件是否有未保存修改，本次未写入'),
        )
      }, SESSION_STATE_TIMEOUT)
      this.pending.set(id, {
        resolve: (state) => resolve(state as EditorSessionState),
        reject,
        timeout,
      })
      const request: EditorSessionStateRequest = { id, filePath }
      window.webContents.send(editorIpcEvents.sessionStateRequest, request)
    })
  }

  /**
   * 请求读取编辑器内容（renderer → main 返回内容）
   */
  private async requestRead(params: Record<string, unknown>): Promise<unknown> {
    if (Object.keys(params).some((key) => key !== 'filePath')) {
      throw new Error('editor_read 只接受 filePath 参数；读取磁盘文件请传入 filePath，不是 path。')
    }
    if (
      params.filePath !== undefined &&
      (typeof params.filePath !== 'string' || !params.filePath.trim())
    ) {
      throw new Error('editor_read 的 filePath 必须是非空文件路径；读取当前编辑器请省略该参数。')
    }
    const filePath = typeof params.filePath === 'string' ? params.filePath.trim() : ''
    if (filePath) {
      if (/\.pdf$/i.test(filePath))
        throw new Error(
          'PDF 请在本地项目对话中挂载原件，用 pdf_search 检索、pdf_read 读取文字、pdf_render 核对原页。',
        )
      if (isOfficeTextExtractable(filePath) && this.fileAccess.renderFile) {
        const rendered = await this.fileAccess.renderFile(filePath)
        const text = officeRenderResultToText(rendered)
        if (text !== null) return { content: text, extractedFrom: 'office' }
        const reason = rendered.kind === 'unsupported' ? rendered.reason : rendered.kind
        throw new Error(`无法从 Office 文件提取文本: ${filePath}（${reason}）`)
      }
      const result = await this.fileAccess.readFile(filePath)
      if (result.encoding !== 'utf-8') {
        throw new Error(`不支持把二进制文件作为文本读取: ${filePath}`)
      }
      return { content: result.content }
    }

    return this.requestActiveEditorRead()
  }

  private requestActiveEditorRead(): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = randomUUID()

      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('编辑器读取超时'))
      }, OPERATION_TIMEOUT)

      this.pending.set(id, { resolve, reject, timeout })

      const request: EditorReadRequest = { id }
      this.mainWindow!.webContents.send(editorIpcEvents.readRequest, request)
    })
  }

  private async listDirectory(params: Record<string, unknown>): Promise<unknown> {
    const dirPath = typeof params.dirPath === 'string' ? params.dirPath.trim() : ''
    if (!dirPath) throw new Error('缺少要列出的目录路径')
    const entries = await this.fileAccess.readDir(dirPath, {
      showHiddenFiles: params.showHiddenFiles === true,
    })
    return { dirPath, entries }
  }

  /**
   * 请求保存编辑器
   */
  private requestSave(params: Record<string, unknown>): Promise<unknown> {
    const filePath = typeof params.filePath === 'string' ? params.filePath.trim() : ''
    if (!filePath) return Promise.reject(new Error('编辑器保存必须提供明确的文件路径'))
    return new Promise((resolve, reject) => {
      const id = randomUUID()

      const timeout = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('编辑器保存超时'))
      }, OPERATION_TIMEOUT)

      this.pending.set(id, { resolve, reject, timeout })

      const request: EditorSaveRequest = {
        id,
        filePath,
      }
      this.mainWindow!.webContents.send(editorIpcEvents.saveRequest, request)
    })
  }

  /**
   * 确认操作已完成（由 IPC handler 调用）
   */
  resolveOperation(id: string, result: unknown): void {
    const op = this.pending.get(id)
    if (!op) {
      console.warn(`[EditorToolModule] 未找到操作: ${id}`)
      return
    }

    clearTimeout(op.timeout)
    this.pending.delete(id)
    op.resolve(result)
  }

  /**
   * 拒绝操作（由 IPC handler 调用）
   */
  rejectOperation(id: string, error: string): void {
    const op = this.pending.get(id)
    if (!op) return

    clearTimeout(op.timeout)
    this.pending.delete(id)
    op.reject(new Error(error))
  }

  /** 销毁 */
  destroy(): void {
    for (const [, op] of this.pending) {
      clearTimeout(op.timeout)
      op.reject(new Error('模块销毁'))
    }
    this.pending.clear()
    this.mainWindow = null
  }
}

function mergeEditorContent(
  type: 'write' | 'append' | 'insert',
  current: string,
  content: string,
  position: unknown,
): string {
  if (type === 'write') return content
  return type === 'insert' && position === 'start'
    ? joinMarkdown(content, current)
    : joinMarkdown(current, content)
}

function joinMarkdown(before: string, after: string): string {
  if (!before) return after
  if (!after) return before
  return `${before.replace(/\s+$/, '')}\n\n${after.replace(/^\s+/, '')}`
}

function isMissingFileError(error: unknown): boolean {
  return (
    (error instanceof Error && /\bENOENT\b/.test(error.message)) ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT')
  )
}
