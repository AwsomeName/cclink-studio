import { anyRemoteWorkspaceRefSchema } from '../ipc/remote-workspace-ref-schema'
import type { RemoteGitRequest, RemoteGitResult } from './git-types'
import { z } from 'zod'
import {
  gitTransferInputSchema,
  diaryPreviewInputSchema,
  type DiaryPreviewInput,
  type DiaryRepositoryPreview,
  type GitTransferInput,
  type GitTransferResult,
} from './git-transfer'
import { bindIpcParser, defineIpcCall } from '../ipc/contract'
import type { ProjectSyncPreview } from './project-sync'
import { gitSyncSkipInputSchema, type GitSyncEvent, type GitSyncSkipInput } from './git-sync-events'
import { gitSyncPrefsSchema, type GitSyncPrefs } from './git-sync-prefs'
import type {
  GitSyncInput,
  GitCommitInput,
  GitDiffRequest,
  GitDiffResult,
  GitOperationResult,
  GitPushInput,
  GitRepositorySnapshot,
  PersonalSpaceSyncStatus,
} from './git-types'

const syncInputSchema = z
  .object({
    workspacePath: z.string().refine(isValidWorkspacePath),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
    commit: z
      .object({
        message: z
          .string()
          .trim()
          .min(1)
          .max(1000)
          .refine((v) => !v.includes('\0')),
        pathsToStage: z
          .array(
            z
              .string()
              .min(1)
              .max(4096)
              .refine((v) => !v.includes('\0')),
          )
          .max(2000),
      })
      .strict()
      .optional(),
  })
  .strict()

export const gitPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !/[\\\p{Cc}]/u.test(path) &&
      !path
        .split('/')
        .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'),
  )
const target = { ref: anyRemoteWorkspaceRefSchema }
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const remoteRead = z.discriminatedUnion('action', [
  z.object({ ...target, action: z.literal('status') }).strict(),
  z.object({ ...target, action: z.literal('log'), revision }).strict(),
  z
    .object({
      ...target,
      action: z.literal('diff'),
      revision,
      path: gitPathSchema,
      area: z.enum(['staged', 'unstaged', 'untracked', 'conflicted']),
    })
    .strict(),
])
export const gitIpc = {
  readRemote: defineIpcCall<[RemoteGitRequest], RemoteGitResult>('git:readRemote', 'workspace'),
  shareWorkspaceSettings: defineIpcCall<[string], GitOperationResult>(
    'git:shareWorkspaceSettings',
    'local-root',
  ),
  transfer: defineIpcCall<[GitTransferInput], GitTransferResult>('git:transfer', 'workspace'),
  getSnapshot: defineIpcCall<[workspacePath: string], GitRepositorySnapshot>(
    'git:getRepositorySnapshot',
  ),
  getDiff: defineIpcCall<[input: GitDiffRequest], GitDiffResult>('git:getDiff'),
  commit: defineIpcCall<[input: GitCommitInput], GitOperationResult>('git:commit', 'local-root'),
  sync: defineIpcCall<[GitSyncInput], GitOperationResult>('git:sync', 'local-root'),
  push: defineIpcCall<[input: GitPushInput], GitOperationResult>('git:push', 'local-root'),
  previewProjectSync: defineIpcCall<[workspacePath: string], ProjectSyncPreview>(
    'git:previewProjectSync',
  ),
  listSyncEvents: defineIpcCall<[workspacePath: string | null], GitSyncEvent[]>(
    'git:listSyncEvents',
  ),
  recordSyncSkip: defineIpcCall<[input: GitSyncSkipInput], void>('git:recordSyncSkip'),
  previewDiaryRepository: defineIpcCall<[DiaryPreviewInput], DiaryRepositoryPreview>(
    'git:previewDiaryRepository',
  ),
  getPersonalSpaceSyncStatus: defineIpcCall<[workspacePath: string], PersonalSpaceSyncStatus>(
    'git:getPersonalSpaceSyncStatus',
  ),
  getSyncPrefs: defineIpcCall<[workspacePath: string], GitSyncPrefs>('git:getSyncPrefs'),
  setSyncPrefs: defineIpcCall<[workspacePath: string, prefs: GitSyncPrefs], GitSyncPrefs>(
    'git:setSyncPrefs',
    'local-root',
  ),
} as const

export const gitIpcContracts = {
  readRemote: bindIpcParser(gitIpc.readRemote, (args) => z.tuple([remoteRead]).parse(args)),
  shareWorkspaceSettings: bindIpcParser(gitIpc.shareWorkspaceSettings, (args) => {
    if (
      args.length !== 1 ||
      typeof args[0] !== 'string' ||
      !isValidWorkspacePath(args[0]) ||
      !/^(?:\/|[A-Za-z]:[\\/])/.test(args[0])
    )
      throw Error('项目配置工作空间路径无效')
    return [args[0]] as [string]
  }),
  transfer: bindIpcParser(gitIpc.transfer, (args): [GitTransferInput] => [
    gitTransferInputSchema.parse(args[0]),
  ]),
  getSnapshot: bindIpcParser(gitIpc.getSnapshot, (args): [workspacePath: string] => {
    if (args.length !== 1 || typeof args[0] !== 'string') {
      throw new Error('Git 状态请求需要一个工作空间路径')
    }
    const workspacePath = args[0].trim()
    if (!isValidWorkspacePath(workspacePath)) {
      throw new Error('Git 状态工作空间路径无效')
    }
    return [workspacePath]
  }),
  getDiff: bindIpcParser(gitIpc.getDiff, (args): [input: GitDiffRequest] => {
    if (args.length !== 1 || !args[0] || typeof args[0] !== 'object') {
      throw new Error('Git Diff 请求无效')
    }
    const input = args[0] as Partial<GitDiffRequest>
    if (
      typeof input.workspacePath !== 'string' ||
      !isValidWorkspacePath(input.workspacePath) ||
      typeof input.path !== 'string' ||
      !input.path ||
      input.path.length > 4_096 ||
      input.path.includes('\u0000') ||
      !['staged', 'unstaged', 'untracked', 'conflicted'].includes(input.area ?? '')
    ) {
      throw new Error('Git Diff 请求无效')
    }
    return [input as GitDiffRequest]
  }),
  commit: bindIpcParser(gitIpc.commit, (args): [input: GitCommitInput] => {
    if (args.length !== 1 || !args[0] || typeof args[0] !== 'object') {
      throw new Error('Git 提交请求无效')
    }
    const input = args[0] as Partial<GitCommitInput>
    const message = typeof input.message === 'string' ? input.message.trim() : ''
    if (
      typeof input.workspacePath !== 'string' ||
      !isValidWorkspacePath(input.workspacePath) ||
      typeof input.expectedRevision !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.expectedRevision) ||
      !message ||
      message.length > 1_000 ||
      /\u0000/.test(message) ||
      !Array.isArray(input.pathsToStage) ||
      input.pathsToStage.length > 2_000 ||
      input.pathsToStage.some(
        (path) =>
          typeof path !== 'string' || !path || path.length > 4_096 || path.includes('\u0000'),
      )
    ) {
      throw new Error('Git 提交请求无效')
    }
    return [{ ...input, message, pathsToStage: [...new Set(input.pathsToStage)] } as GitCommitInput]
  }),
  sync: bindIpcParser(gitIpc.sync, (args): [GitSyncInput] => {
    if (args.length !== 1) throw Error('同步请求无效')
    return [syncInputSchema.parse(args[0])]
  }),
  push: bindIpcParser(gitIpc.push, (args): [input: GitPushInput] => {
    if (args.length !== 1 || !args[0] || typeof args[0] !== 'object') {
      throw new Error('Git Push 请求无效')
    }
    const input = args[0] as Partial<GitPushInput>
    if (
      typeof input.workspacePath !== 'string' ||
      !isValidWorkspacePath(input.workspacePath) ||
      typeof input.expectedHeadOid !== 'string' ||
      !/^[a-f0-9]{7,64}$/i.test(input.expectedHeadOid)
    ) {
      throw new Error('Git Push 请求无效')
    }
    return [input as GitPushInput]
  }),
  previewProjectSync: bindIpcParser(gitIpc.previewProjectSync, (args): [workspacePath: string] => {
    if (args.length !== 1 || typeof args[0] !== 'string' || !isValidWorkspacePath(args[0].trim()))
      throw new Error('项目路径无效')
    return [args[0].trim()]
  }),
  listSyncEvents: bindIpcParser(gitIpc.listSyncEvents, (args): [workspacePath: string | null] => {
    if (args.length !== 1) throw new Error('同步记录请求无效')
    if (args[0] === null) return [null]
    if (typeof args[0] !== 'string' || !isValidWorkspacePath(args[0]))
      throw new Error('同步记录请求的项目路径无效')
    return [args[0].trim()]
  }),
  recordSyncSkip: bindIpcParser(gitIpc.recordSyncSkip, (args): [input: GitSyncSkipInput] => {
    if (args.length !== 1) throw new Error('同步跳过记录无效')
    const input = gitSyncSkipInputSchema.parse(args[0])
    if (!isValidWorkspacePath(input.workspacePath)) throw new Error('同步跳过记录的项目路径无效')
    return [input]
  }),
  previewDiaryRepository: bindIpcParser(
    gitIpc.previewDiaryRepository,
    (args): [DiaryPreviewInput] => [diaryPreviewInputSchema.parse(args[0])],
  ),
  getPersonalSpaceSyncStatus: bindIpcParser(
    gitIpc.getPersonalSpaceSyncStatus,
    (args): [workspacePath: string] => {
      if (args.length !== 1 || typeof args[0] !== 'string' || !isValidWorkspacePath(args[0]))
        throw new Error('同步状态请求的路径无效')
      return [args[0].trim()]
    },
  ),
  getSyncPrefs: bindIpcParser(gitIpc.getSyncPrefs, (args): [workspacePath: string] => {
    if (args.length !== 1 || typeof args[0] !== 'string' || !isValidWorkspacePath(args[0]))
      throw new Error('同步偏好请求的项目路径无效')
    return [args[0].trim()]
  }),
  setSyncPrefs: bindIpcParser(
    gitIpc.setSyncPrefs,
    (args): [workspacePath: string, prefs: GitSyncPrefs] => {
      if (args.length !== 2 || typeof args[0] !== 'string' || !isValidWorkspacePath(args[0]))
        throw new Error('同步偏好请求的项目路径无效')
      return [args[0].trim(), gitSyncPrefsSchema.parse(args[1])]
    },
  ),
} as const

function isValidWorkspacePath(workspacePath: string): boolean {
  const value = workspacePath.trim()
  return (
    Boolean(value) && value.length <= 32_768 && !/[\u0000\r\n]/.test(value) && isAbsolutePath(value)
  )
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')
}
