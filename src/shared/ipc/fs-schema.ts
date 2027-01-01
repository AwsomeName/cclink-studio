import { z } from 'zod'

const MAX_TEXT_BYTES = 64 * 1024 * 1024
const MAX_ASSET_BASE64_BYTES = 160 * 1024 * 1024

export const fsPathSchema = z
  .string()
  .min(1)
  .max(32_768)
  .refine((value) => !value.includes('\0'), 'Path must not contain NUL bytes')
export const fsWatchIdSchema = z.string().uuid()
export const fsTextByteLimitSchema = z.number().int().positive().max(MAX_TEXT_BYTES)
export const fsTextContentSchema = z.string().max(MAX_TEXT_BYTES)

export const PPTX_MAX_FILE_BYTES = 32 * 1024 * 1024

export const presentationPreviewSchema = z
  .object({
    kind: z.literal('presentation'),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    fileName: z.string(),
    path: fsPathSchema,
    size: z.number().int().nonnegative().max(PPTX_MAX_FILE_BYTES),
    bytes: z
      .instanceof(Uint8Array)
      .refine(
        (bytes) =>
          bytes.buffer.byteLength === bytes.byteLength && bytes.byteLength <= PPTX_MAX_FILE_BYTES,
      ),
    blocks: z.array(
      z.object({
        type: z.literal('slide'),
        index: z.number().int(),
        title: z.string(),
        lines: z.array(z.string()),
      }),
    ),
    truncated: z.boolean(),
    warning: z.string().optional(),
  })
  .refine((result) => result.size === result.bytes.byteLength)

export type PresentationPreview = z.infer<typeof presentationPreviewSchema>

export const fsRenderOptionsSchema = z
  .object({
    altiumShowHidden: z.boolean().optional(),
    altiumLayer: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[\w .-]+$/)
      .optional(),
    kicadLayer: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[\w.]+$/)
      .optional(),
    kicadSheet: z.number().int().min(0).max(255).optional(),
  })
  .strict()

export const fsSearchWorkspaceSchema = z
  .object({
    workspaceKey: fsPathSchema,
    generation: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    requestId: z.string().uuid(),
    query: z.string().trim().min(1).max(256),
    maxResults: z.number().int().min(1).max(500).optional(),
    scope: z.enum(['current', 'registered']).optional(),
    includeText: z.boolean().optional(),
    projectPaths: z.array(fsPathSchema).max(256).optional(),
  })
  .strict()

export const fsFileRelocationOperationIdSchema = z.union([
  z.string().regex(/^file-relocation-[0-9]+-[0-9]+$/),
  z.string().uuid(),
])

export const fsFileRelocationMoveSchema = z
  .object({ sourcePath: fsPathSchema, targetPath: fsPathSchema })
  .strict()

export const fsBeginFileRelocationSchema = z
  .object({
    operationId: fsFileRelocationOperationIdSchema,
    workspacePath: fsPathSchema,
    moves: z.array(fsFileRelocationMoveSchema).min(1).max(8),
  })
  .strict()

export const fsCommitFileRelocationSchema = z
  .object({
    operationId: fsFileRelocationOperationIdSchema,
    moves: z.array(fsFileRelocationMoveSchema).min(1).max(8),
  })
  .strict()

export const fsSaveTextDocumentSchema = z
  .object({
    saveAsId: z.string().uuid().optional(),
    externalTabId: z.string().trim().min(1).max(512).optional(),
    filePath: fsPathSchema,
    content: fsTextContentSchema,
    expectedHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .nullable()
      .optional(),
    force: z.boolean().optional(),
  })
  .strict()

export const fsDocumentPathPairSchema = z
  .object({
    documentPath: fsPathSchema,
    sourcePath: fsPathSchema,
  })
  .strict()

export const fsSaveDocumentAssetSchema = z
  .object({
    documentPath: fsPathSchema,
    fileName: z.string().min(1).max(255),
    mimeType: z.string().startsWith('image/').max(128),
    content: z.string().max(MAX_ASSET_BASE64_BYTES),
    encoding: z.literal('base64'),
  })
  .strict()

export const fsMarkdownSaveAsSchema = z
  .object({
    saveAsId: fsSaveTextDocumentSchema.shape.saveAsId,
    expectedHash: fsSaveTextDocumentSchema.shape.expectedHash,
    sourcePath: fsPathSchema.optional(),
    targetPath: fsPathSchema,
    content: fsTextContentSchema,
  })
  .strict()

export const fsPathPairSchema = z
  .object({
    sourcePath: fsPathSchema,
    targetPath: fsPathSchema,
  })
  .strict()

export const fsDocumentTargetPathSchema = z
  .object({
    documentPath: fsPathSchema,
    targetPath: fsPathSchema,
  })
  .strict()

export const fsMarkdownTrashSchema = z
  .object({
    workspacePath: fsPathSchema,
    documentPath: fsPathSchema,
    includeAssets: z.boolean(),
  })
  .strict()

/** ADR 0082: one folder of the local disk for the workbench folder tab. */
export const fsBrowseDirectorySchema = z
  .object({
    path: fsPathSchema,
    showHidden: z.boolean(),
  })
  .strict()

export const fsScopedPathSchema = z
  .object({
    workspacePath: fsPathSchema,
    targetPath: fsPathSchema,
  })
  .strict()

export const clipboardTextSchema = z.string().max(16 * 1024 * 1024)

export const clipboardTargetSchema = z
  .object({
    targetWorkspacePath: fsPathSchema,
    targetDirectory: fsPathSchema,
    internalRevision: z.number().int().nonnegative().optional(),
  })
  .strict()

export const fsCopyEntrySchema = z
  .object({
    sourceWorkspacePath: fsPathSchema,
    sourcePath: fsPathSchema,
    targetWorkspacePath: fsPathSchema,
    targetDirectory: fsPathSchema,
  })
  .strict()
