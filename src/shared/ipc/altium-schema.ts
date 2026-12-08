import { z } from 'zod'
import { ALTIUM_MAX_BOARD_COMPONENTS } from '../altium-preview'
import { ALTIUM_INDEX_MAX_FILES } from './altium'
import { fsPathSchema } from './fs-schema'

export const altiumIndexPartsRequestSchema = z
  .object({
    roots: z.array(fsPathSchema).min(1).max(32),
    forceRefresh: z.boolean().optional(),
  })
  .strict()

export const altiumIndexedPartSchema = z
  .object({
    designator: z.string().min(1).max(64),
    comment: z.string().max(200).optional(),
    footprint: z.string().max(200).optional(),
    side: z.enum(['top', 'bottom', 'unknown']),
    partId: z.number().int().min(1).max(256).optional(),
    partCount: z.number().int().min(1).max(256).optional(),
  })
  .strict()

export const altiumIndexedDocumentSchema = z
  .object({
    path: fsPathSchema,
    fileName: z.string().min(1).max(512),
    documentKind: z.enum(['schematic', 'pcb']),
    mtimeMs: z.number().finite().nonnegative(),
    size: z.number().int().nonnegative(),
    projectPath: fsPathSchema.optional(),
    projectOrder: z.number().int().nonnegative().max(256).optional(),
    parts: z.array(altiumIndexedPartSchema).max(ALTIUM_MAX_BOARD_COMPONENTS),
    pinNames: z.array(z.string().min(1).max(64)).max(2_000),
  })
  .strict()

export const altiumIndexSkippedEntrySchema = z
  .object({
    path: fsPathSchema,
    reason: z.enum([
      'outside-workspace',
      'missing',
      'too-large',
      'limit-reached',
      'parse-failed',
      'unsupported',
    ]),
  })
  .strict()

export const altiumIndexPartsResponseSchema = z
  .object({
    documents: z.array(altiumIndexedDocumentSchema).max(ALTIUM_INDEX_MAX_FILES),
    skipped: z.array(altiumIndexSkippedEntrySchema).max(256),
  })
  .strict()
