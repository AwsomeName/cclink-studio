import { z } from 'zod'
import { boundedIdentifierSchema, boundedTextSchema, httpUrlSchema } from './bounded-text-schema'
import { MAX_AGENT_MESSAGE_LENGTH as MAX_MESSAGE_LENGTH } from '../agent-protocol'
import { productNodeRefSchema } from '../app-development'
import { MAX_STORED_AGENT_IMAGE_BYTES as MAX_IMAGE_BYTES } from '../agent-image-limits'

export const resourceRefSchema = z
  .object({
    type: z.enum([
      'file',
      'image',
      'file-range',
      'folder',
      'tab',
      'browser',
      'android',
      'terminal',
      'artifact',
      'project',
      'data-source',
      'saved-query',
      'data-query',
      'data-record',
      'owner-affair',
      'product-node',
    ]),
    productNode: productNodeRefSchema.optional(),
    affairId: z.string().uuid().optional(),
    path: boundedTextSchema(32_768).optional(),
    tabId: boundedIdentifierSchema().optional(),
    workspaceKey: boundedTextSchema(32_768).nullable().optional(),
    sourceId: boundedIdentifierSchema().optional(),
    collection: boundedTextSchema(1_024).optional(),
    savedQueryId: boundedIdentifierSchema().optional(),
    queryId: boundedIdentifierSchema().optional(),
    recordId: boundedIdentifierSchema().optional(),
    sourceUrl: httpUrlSchema().optional(),
    publishedAt: boundedTextSchema(128).optional(),
    collectedAt: boundedTextSchema(128).optional(),
    executedAt: boundedTextSchema(128).optional(),
    total: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    returned: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    truncated: z.boolean().optional(),
    format: z.literal('markdown').optional(),
    startLine: z.number().int().min(0).max(10_000_000).optional(),
    endLine: z.number().int().min(0).max(10_000_000).optional(),
    startColumn: z.number().int().min(0).max(10_000_000).optional(),
    endColumn: z.number().int().min(0).max(10_000_000).optional(),
    terminalMount: z.string().uuid().optional(),
    selectedText: boundedTextSchema(MAX_MESSAGE_LENGTH).optional(),
    sourceSnapshot: boundedTextSchema(MAX_MESSAGE_LENGTH).optional(),
    snapshotHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .optional(),
    dirty: z.boolean().optional(),
    mediaType: z.enum(['image/jpeg', 'image/png', 'image/gif', 'image/webp']).optional(),
    size: z.number().int().positive().max(MAX_IMAGE_BYTES).optional(),
  })
  .strict()
