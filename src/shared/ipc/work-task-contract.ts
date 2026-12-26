import { isProjectAffairPath } from '../work-task/project-affair'
import { reviewSource, reviewProgress, reviewPrompt } from '../work-task/custom-review'
import { designAction } from '../cad/speaker-fit'
import { z } from 'zod'
import { bindIpcParser, ipcArgs, type IpcInvokeDefinition } from './contract'
import { workTaskIpc } from './work-task'
import { absolutePathSchema, boundedIdentifierSchema } from './input-schema'
import { workTaskModes, workTaskResourcePath } from '../work-task/work-task-file'
import { longtermSchedule } from '../work-task/longterm-task-file'

function bind<Args extends unknown[], Result>(
  definition: IpcInvokeDefinition<Args, Result>,
  parseArgs: (args: unknown[]) => Args,
) {
  return bindIpcParser(
    definition,
    parseArgs,
    async () => ({ success: false, error: '短工作参数无效' }) as Result,
  )
}

function one<T>(args: unknown[], schema: z.ZodType<T>): [T] {
  if (args.length !== 1) throw new Error('短工作 IPC 需要且仅需要一个参数')
  return ipcArgs(schema.parse(args[0]))
}

const taskPath = absolutePathSchema.refine((path) => /\.work\.md$/i.test(path), {
  message: '不是短工作文件',
})
const longtermPath = absolutePathSchema.refine((path) => /\.longterm\.md$/i.test(path), {
  message: '不是长期任务文件',
})
const affairPath = absolutePathSchema.refine(isProjectAffairPath)
const sessionPath = z.union([taskPath, affairPath])
const hash = z.string().regex(/^[a-f0-9]{64}$/i)
const resources = z
  .array(z.strictObject({ path: workTaskResourcePath, access: z.enum(['read', 'write']) }))
  .max(50)
const requirements = z
  .array(
    z.strictObject({
      lock: z.string().max(300).optional(),
      tolerance_mm: z.number().nonnegative().max(1000).optional(),
      done_when: z.string().max(300).optional(),
      note: z.string().max(300).optional(),
    }),
  )
  .max(50)
const onFinish = z.enum(['confirm-then-commit', 'auto-commit'])

export const workTaskIpcContracts = {
  migrateProjectAffair: bind(workTaskIpc.migrateProjectAffair, (args) =>
    one(
      args,
      z.strictObject({
        root: absolutePathSchema,
        id: z.uuid(),
        revision: z.number().int().positive(),
      }),
    ),
  ),
  listProjectAffairs: bind(workTaskIpc.listProjectAffairs, (args) => {
    if (args.length) throw Error('不接受参数')
    return [] as []
  }),
  readProjectAffair: bind(workTaskIpc.readProjectAffair, (args) =>
    one(args, z.strictObject({ path: affairPath })),
  ),
  createProjectAffair: bind(workTaskIpc.createProjectAffair, (args) =>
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
        schedule: longtermSchedule.optional(),
        codePaths: z.string().trim().min(1).max(2000).optional(),
      }),
    ),
  ),
  advanceProjectAffair: bind(workTaskIpc.advanceProjectAffair, (args) =>
    one(
      args,
      z.strictObject({
        path: affairPath,
        id: z.uuid(),
        revision: hash,
        action: z.enum([
          'trial',
          'enable',
          'disable',
          'resolve',
          'single',
          'auto',
          'pause',
          'reviewed',
          'reject',
          'merge',
          'reconcile',
        ]),
        reason: z.string().trim().max(1000).optional(),
      }),
    ),
  ),
  saveProjectPlan: bind(workTaskIpc.saveProjectPlan, (args) =>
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
  review: bind(workTaskIpc.review, (args) =>
    one(
      args,
      z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('create'),
          root: absolutePathSchema,
          title: z.string().trim().min(1).max(120),
          input: reviewSource,
        }),
        z.strictObject({
          kind: z.literal('save'),
          root: absolutePathSchema,
          path: taskPath,
          expectedHash: hash,
          progress: reviewProgress,
        }),
      ]),
    ),
  ),
  reviewChat: bind(workTaskIpc.reviewChat, (args) => one(args, reviewPrompt)),
  list: bind(workTaskIpc.list, (args) => {
    if (args.length !== 0) throw new Error('不接受参数')
    return [] as []
  }),
  read: bind(workTaskIpc.read, (args) => one(args, z.strictObject({ path: taskPath }))),
  create: bind(workTaskIpc.create, (args) =>
    one(
      args,
      z.strictObject({
        folder: z.string().max(1024).optional(),
        title: z.string().trim().min(1).max(120),
        goal: z.string().max(20_000),
        mode: z.enum(workTaskModes),
        resources,
        requirements: requirements.optional(),
        onFinish: onFinish.optional(),
      }),
    ),
  ),
  updateGoal: bind(workTaskIpc.updateGoal, (args) =>
    one(args, z.strictObject({ path: taskPath, expectedHash: hash, goal: z.string().max(20_000) })),
  ),
  updateProperties: bind(workTaskIpc.updateProperties, (args) =>
    one(
      args,
      z.strictObject({
        path: taskPath,
        expectedHash: hash,
        patch: z.strictObject({
          title: z.string().trim().min(1).max(120).optional(),
          mode: z.enum(workTaskModes).optional(),
          resources: resources.optional(),
          requirements: requirements.optional(),
          on_finish: onFinish.optional(),
        }),
      }),
    ),
  ),
  transition: bind(workTaskIpc.transition, (args) =>
    one(
      args,
      z.strictObject({
        path: taskPath,
        to: z.enum(['dropped']),
        reason: z.string().max(300),
      }),
    ),
  ),
  complete: bind(workTaskIpc.complete, (args) =>
    one(
      args,
      z.strictObject({
        path: taskPath,
        reviewHash: hash.optional(),
        note: z.string().trim().min(1).max(300).optional(),
      }),
    ),
  ),
  getSession: bind(workTaskIpc.getSession, (args) =>
    one(args, z.strictObject({ path: sessionPath })),
  ),
  bindSession: bind(workTaskIpc.bindSession, (args) =>
    one(
      args,
      z.strictObject({
        path: sessionPath,
        conversationId: boundedIdentifierSchema(),
      }),
    ),
  ),
  getAffair: bind(workTaskIpc.getAffair, (args) => one(args, z.strictObject({ path: taskPath }))),
  bindAffair: bind(workTaskIpc.bindAffair, (args) =>
    one(args, z.strictObject({ path: taskPath, affairId: z.uuid() })),
  ),
  designStep: bind(workTaskIpc.designStep, (args) => one(args, designAction)),
  partBaseline: bind(workTaskIpc.partBaseline, (args) =>
    one(args, z.strictObject({ path: taskPath })),
  ),
  listLongterm: bind(workTaskIpc.listLongterm, (args) => {
    if (args.length !== 0) throw new Error('不接受参数')
    return [] as []
  }),
  readLongterm: bind(workTaskIpc.readLongterm, (args) =>
    one(args, z.strictObject({ path: longtermPath })),
  ),
  createLongterm: bind(workTaskIpc.createLongterm, (args) =>
    one(
      args,
      z.strictObject({
        folder: z.string().max(1024).optional(),
        title: z.string().trim().min(1).max(120),
        duty: z.string().trim().min(1).max(500),
        resources: z.array(workTaskResourcePath).min(1).max(50),
        schedule: longtermSchedule,
        rules: z.array(z.string().trim().min(1).max(300)).max(30),
        trialRun: z.boolean(),
      }),
    ),
  ),
  updateLongterm: bind(workTaskIpc.updateLongterm, (args) =>
    one(
      args,
      z.strictObject({
        path: longtermPath,
        expectedHash: hash,
        duty: z.string().trim().min(1).max(500),
        schedule: longtermSchedule,
        rules: z.array(z.string().trim().min(1).max(300)).max(30),
      }),
    ),
  ),
} as const
