import { createWorkspaceSchema } from '../workspace-settings'
import { z } from 'zod'
import { bindIpcParser, ipcArgs } from './contract'
import { personalAppIpc } from './personal-app'

const coord = z.number().int().min(0).max(65536)
const base = z.object({
  dark: z.boolean().optional(),
  workspacePath: z.string().min(1).max(4096),
  instance: z.string().uuid(),
})
export const requestSchema = z.union([
  base
    .extend({
      action: z.enum([
        'open',
        'settings',
        'cancel',
        'compare',
        'stopEdit',
        'status',
        'initGit',
        'start',
        'addViews',
        'preview',
        'default',
        'close',
        'check',
      ]),
    })
    .strict(),
  base
    .extend({ action: z.literal('customize'), request: z.string().trim().min(1).max(8000) })
    .strict(),
  base
    .extend({
      action: z.literal('apply'),
      records: z.boolean().optional(),
      digest: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict(),
  base
    .extend({
      action: z.literal('route'),
      page: z.string().max(39),
      date: z
        .string()
        .regex(/^\d{4}-\d\d-\d\d$/)
        .optional(),
    })
    .strict(),
  base
    .extend({
      action: z.literal('bounds'),
      rect: z.object({ x: coord, y: coord, width: coord, height: coord }).strict().nullable(),
    })
    .strict(),
])
const privateRemote = z
  .object({
    kind: z.literal('remote'),
    account: z.string().trim().min(1).max(80),
    repo: z
      .string()
      .regex(/^[a-zA-Z0-9._-]{1,100}$/)
      .refine((n) => !/^\.+$/.test(n)),
  })
  .strict()
const create = z
  .object({
    action: z.literal('create'),
    name: createWorkspaceSchema.shape.directoryName.refine(
      (name) => !name.startsWith('.') && name.length <= 80,
    ),
    source: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('local') }).strict(),
      privateRemote,
      z
        .object({
          kind: z.literal('import'),
          url: z
            .string()
            .trim()
            .max(2048)
            .regex(/^(?:https:\/\/|ssh:\/\/|git@)[^\s?#\\]+$/)
            .refine((address) => {
              if (address.startsWith('git@'))
                return /^git@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+$/.test(address)
              try {
                const parsed = new URL(address)
                return (
                  !!parsed.hostname &&
                  parsed.pathname.length > 1 &&
                  !parsed.password &&
                  (parsed.protocol === 'ssh:' || !parsed.username)
                )
              } catch {
                return false
              }
            }),
          username: z.string().max(256).optional(),
          token: z.string().max(2048).optional(),
          sshKeyPath: z.string().max(4096).optional(),
        })
        .strict(),
    ]),
  })
  .strict()
export const customRequestSchema = z.union([
  base.extend({ action: z.literal('applicationInfo') }).strict(),
  base
    .extend({
      action: z.enum(['applicationCheck', 'applicationConnect']),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  base
    .extend({
      action: z.literal('projectRemote'),
      source: privateRemote,
      existing: z.literal(true).optional(),
    })
    .strict(),
  base
    .extend({
      action: z.enum(['startService', 'grantService', 'stopService', 'denyService']),
      digest: z.string().regex(/^[0-9a-f]{64}$/),
      serviceHash: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict(),
  create,
  base
    .extend({
      action: z.enum([
        'projectInfo',
        'projectDetect',
        'projectInit',
        'projectSeed',
        'projectDismiss',
      ]),
    })
    .strict(),
  base
    .extend({
      action: z.enum([
        'open',
        'reviewProject',
        'checkAppLeave',
        'refresh',
        'close',
        'check',
        'seed',
        'preview',
        'default',
        'cancel',
        'stopEdit',
        'serviceProgress',
        'cancelService',
        'enableEditor',
        'revoke',
      ]),
    })
    .strict(),
  base.extend({ action: z.literal('apply'), digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  base
    .extend({ action: z.literal('customize'), request: z.string().trim().min(1).max(8000) })
    .strict(),
  requestSchema.options[3],
  requestSchema.options[4],
])
const frontend = base.extend({ frontendId: z.string().uuid() })
const task = base.extend({ generation: z.number().int().nonnegative() })
const builtinTask = z.enum(['report', 'index'])
const declaredTask = z
  .templateLiteral(['workspace:', z.string()])
  .refine((id) => /^workspace:[a-z][a-z0-9-]{0,39}$/.test(id))
export const frontendSchema = z.union([
  base.extend({ action: z.literal('checkSiteLeave') }).strict(),
  base.extend({ action: z.literal('listTasks') }).strict(),
  task.extend({ action: z.enum(['addTask', 'runTask']), taskId: builtinTask }).strict(),
  task
    .extend({
      action: z.literal('runTask'),
      taskId: declaredTask,
      revision: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  task
    .extend({
      action: z.literal('cancelTask'),
      taskId: z.union([builtinTask, declaredTask]),
      runId: z.string().uuid(),
    })
    .strict(),
  base.extend({ action: z.literal('list') }).strict(),
  base
    .extend({
      action: z.enum(['startSite', 'startServiceOnly', 'stopSite']),
      onlyRunning: z.boolean().optional(),
      generation: z.number().int().nonnegative(),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  base
    .extend({
      action: z.literal('setSiteKeepAlive'),
      keepAlive: z.boolean(),
      generation: z.number().int().nonnegative(),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  frontend
    .extend({
      action: z.enum(['requestSummary', 'allowSummary', 'revokeSummary']),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  base
    .extend({
      action: z.literal('add'),
      name: z
        .string()
        .trim()
        .min(1)
        .max(32)
        .regex(/^[^\x00-\x1f/\\]+$/),
      pin: z.boolean(),
      dashboard: z.boolean().optional(),
    })
    .strict(),
  base
    .extend({
      action: z.literal('pin'),
      target: z.union([z.string().uuid(), z.enum(['registered', 'legacy', 'managed'])]).nullable(),
    })
    .strict(),
  frontend
    .extend({
      action: z.literal('preview'),
      expectedDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
  frontend.extend({ action: z.enum(['close', 'editor', 'stopEdit', 'inspect']) }).strict(),
  frontend
    .extend({ action: z.literal('customize'), request: z.string().trim().min(1).max(8000) })
    .strict(),
  frontend
    .extend({ action: z.literal('bounds'), rect: requestSchema.options[4].shape.rect })
    .strict(),
])
import { memoryRequest } from '../personal-memory'
export const personalAppIpcContracts = {
  memory: bindIpcParser(
    personalAppIpc.memory,
    (args) => ipcArgs(z.tuple([memoryRequest]).parse(args)[0]),
    () => ({ error: '请检查记忆内容、名称、邮箱及同步目标' }),
  ),
  frontend: bindIpcParser(personalAppIpc.frontend, (args) =>
    ipcArgs(z.tuple([frontendSchema]).parse(args)[0]),
  ),
  workspace: bindIpcParser(personalAppIpc.workspace, (args) =>
    ipcArgs(z.tuple([customRequestSchema]).parse(args)[0]),
  ),
  control: bindIpcParser(personalAppIpc.control, (args) =>
    ipcArgs(z.tuple([requestSchema]).parse(args)[0]),
  ),
}
