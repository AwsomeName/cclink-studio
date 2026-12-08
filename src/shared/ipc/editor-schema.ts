import { z } from 'zod'

const relocationPath = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => path.trim() !== '' && !path.includes('\0'))
const relocationId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_-]+$/)
export const relocationMoveSchema = z
  .object({ sourcePath: relocationPath, targetPath: relocationPath })
  .strict()
export const editorMoveSchema = z
  .object({
    moves: z.array(relocationMoveSchema).min(1).max(200),
    createParents: z.boolean().default(true),
    summary: z.string().max(120).optional(),
  })
  .strict()
export const editorMkdirSchema = z
  .object({ paths: z.array(relocationPath).min(1).max(100) })
  .strict()
export const relocationPrepareResultSchema = z
  .object({
    id: relocationId,
    ok: z.boolean(),
    lockId: relocationId.optional(),
    dirtyPaths: z.array(relocationPath).max(200).optional(),
    activeWorkspaceMismatch: z.boolean().optional(),
  })
  .strict()
export const relocationCommitResultSchema = z
  .object({
    id: relocationId,
    applied: z.boolean(),
    deferredToRecovery: z.boolean().optional(),
    warnings: z.array(z.string().max(256)).max(32).optional(),
  })
  .strict()
