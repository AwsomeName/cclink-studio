import { z } from 'zod'
import { boundedIdentifierSchema, boundedTextSchema } from './bounded-text-schema'

export const remoteWorkspacePathSchema = boundedTextSchema(4_096)
  .trim()
  .min(1)
  .refine(isAbsoluteRemotePath, '远程路径必须是规范的 POSIX、Windows 盘符或 UNC 绝对路径')

const remoteWorkspaceRefFields = {
  kind: z.literal('remote'),
  endpointId: boundedIdentifierSchema(256),
  workspaceId: boundedIdentifierSchema(256),
  path: remoteWorkspacePathSchema,
  label: boundedTextSchema(256).optional(),
  endpointName: boundedTextSchema(256).optional(),
}

/** CCLink 远程工作空间引用；CCLink 专用接口只接受这一种。 */
export const remoteWorkspaceRefSchema = z
  .object({ ...remoteWorkspaceRefFields, transport: z.literal('cclink') })
  .strict()

/** CodexHost 远程工作空间引用（ADR 0045）。 */
export const codexHostWorkspaceRefSchema = z
  .object({ ...remoteWorkspaceRefFields, transport: z.literal('codexhost') })
  .strict()

/** 任意 transport 的远程工作空间引用，供与 transport 无关的工作空间、Tab 和远程文件接口使用。 */
export const anyRemoteWorkspaceRefSchema = z.discriminatedUnion('transport', [
  remoteWorkspaceRefSchema,
  codexHostWorkspaceRefSchema,
])

function isAbsoluteRemotePath(path: string): boolean {
  if (path.includes('\0')) return false
  if (path.startsWith('/')) return !path.includes('\\')
  if (/^[A-Za-z]:\\/u.test(path)) return !path.includes('/')
  if (/^\\\\[^\\/]+\\[^\\/]+(?:\\.*)?$/u.test(path)) return !path.includes('/')
  return false
}

// Shared by renderer-facing product types and the main project read contracts.
export const projectRefSchema = z.union([
  z
    .object({
      kind: z.literal('local'),
      path: boundedTextSchema(32768)
        .min(1)
        .refine((path) => path.startsWith('/') && !path.includes('\0')),
    })
    .strict(),
  anyRemoteWorkspaceRefSchema,
])
