import { isProjectAffairPath } from '../project-affair/project-affair'
import { z } from 'zod'
import { bind, one } from './task-parsers'
import { projectAffairIpc } from './project-affair'
import { absolutePathSchema, boundedIdentifierSchema } from './input-schema'

const affairPath = absolutePathSchema.refine(isProjectAffairPath)
const hash = z.string().regex(/^[a-f0-9]{64}$/i)
export const projectAffairIpcContracts = {
  listProjectAffairs: bind(projectAffairIpc.listProjectAffairs, (args) => {
    return args.length ? one(args, absolutePathSchema) : ([] as [])
  }),
  readProjectAffair: bind(projectAffairIpc.readProjectAffair, (args) =>
    one(args, z.strictObject({ path: affairPath })),
  ),
  createProjectAffair: bind(projectAffairIpc.createProjectAffair, (args) =>
    one(
      args,
      z.strictObject({
        root: absolutePathSchema,
        title: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .regex(/^[^\r\n]+$/),
        goal: z.string().trim().min(1).max(12000),
        acceptance: z.string().trim().max(4000),
        codePaths: z.string().trim().min(1).max(2000).optional(),
      }),
    ),
  ),
  advanceProjectAffair: bind(projectAffairIpc.advanceProjectAffair, (args) =>
    one(
      args,
      z.strictObject({
        path: affairPath,
        id: z.uuid(),
        revision: hash,
        action: z.enum(['single', 'auto', 'pause', 'reviewed', 'reject', 'merge', 'reconcile']),
        reason: z.string().trim().max(1000).optional(),
      }),
    ),
  ),
  saveProjectPlan: bind(projectAffairIpc.saveProjectPlan, (args) =>
    one(
      args,
      z.strictObject({
        path: affairPath,
        id: z.uuid(),
        expectedHash: hash,
        plan: z
          .string()
          .max(40000)
          .refine((text) => !!text.trim()),
      }),
    ),
  ),
  getSession: bind(projectAffairIpc.getSession, (args) =>
    one(args, z.strictObject({ path: affairPath })),
  ),
  bindSession: bind(projectAffairIpc.bindSession, (args) =>
    one(
      args,
      z.strictObject({
        path: affairPath,
        conversationId: boundedIdentifierSchema(),
      }),
    ),
  ),
} as const
