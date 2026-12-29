import { z } from 'zod'
import { absolutePathSchema } from './input-schema'
import { customCapabilityIpc, capabilityWorkspaceSchema } from './custom-capability'
import { bindIpcParser } from './contract'
import { capabilityId, capabilityManifest } from '../custom-capability/capability-schema'
import { statePatch } from '../custom-capability/capability-bridge'
const base = z.strictObject({
  workspaceRef: capabilityWorkspaceSchema.refine(
    (ref) => ref.kind !== 'local' || absolutePathSchema.safeParse(ref.path).success,
  ),
})
const item = base.extend({ id: capabilityId })
const edit = item.extend({ expectedHash: z.string().regex(/^[a-f0-9]{64}$/) })
const remoteEdit = edit.omit({ workspaceRef: true })
const mounted = item.extend({ instance: z.uuid() })
const session = item.extend({ mode: z.enum(['design', 'work']) })
const rect = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
})
const { name, description } = capabilityManifest.shape
const inputs = {
  plan: base.extend({
    action: z.discriminatedUnion('type', [
      z.strictObject({ type: z.literal('create'), name, description: description.optional() }),
      remoteEdit.extend({ type: z.literal('rename'), name }),
      remoteEdit.extend({ type: z.literal('sidebar'), enabled: z.boolean() }),
      remoteEdit.extend({ type: z.literal('remove') }),
      remoteEdit.extend({ type: z.literal('restore'), snapshotId: z.uuid() }),
    ]),
  }),
  verify: base.extend({ marker: z.uuid() }),
  preview: mounted.extend({ snapshotId: z.uuid().optional() }),
  list: base,
  open: item,
  create: base.extend({ name, description: description.optional() }),
  rename: edit.extend({ name }),
  setSidebar: edit.extend({ enabled: z.boolean() }),
  remove: edit,
  trust: edit,
  snapshots: item,
  restore: edit.extend({ snapshotId: z.uuid().optional() }),
  mount: mounted.extend({ preview: z.uuid().optional() }),
  bounds: mounted.extend({
    sequence: z.number().int().positive(),
    slot: z.enum(['sidebar', 'main']),
    rect: rect.nullable(),
  }),
  unmount: mounted,
  setState: mounted.extend({ patch: statePatch }),
  dataFiles: item,
  session: session,
  bindSession: session.extend({ conversationId: z.string().min(1).max(512), replace: z.boolean() }),
  ackAgentRequest: item.extend({
    requestId: z.uuid(),
    status: z.enum(['drafted', 'submitted', 'draft-exists', 'busy']),
  }),
}
export type CapabilityInputs = { [K in keyof typeof inputs]: z.output<(typeof inputs)[K]> }
export const customCapabilityIpcContracts = {
  plan: bindIpcParser(customCapabilityIpc.plan, (args) => z.tuple([inputs.plan]).parse(args)),
  verify: bindIpcParser(customCapabilityIpc.verify, (args) => z.tuple([inputs.verify]).parse(args)),
  preview: bindIpcParser(customCapabilityIpc.preview, (args) =>
    z.tuple([inputs.preview]).parse(args),
  ),
  list: bindIpcParser(customCapabilityIpc.list, (args) => z.tuple([inputs.list]).parse(args)),
  open: bindIpcParser(customCapabilityIpc.open, (args) => z.tuple([inputs.open]).parse(args)),
  create: bindIpcParser(customCapabilityIpc.create, (args) => z.tuple([inputs.create]).parse(args)),
  rename: bindIpcParser(customCapabilityIpc.rename, (args) => z.tuple([inputs.rename]).parse(args)),
  setSidebar: bindIpcParser(customCapabilityIpc.setSidebar, (args) =>
    z.tuple([inputs.setSidebar]).parse(args),
  ),
  remove: bindIpcParser(customCapabilityIpc.remove, (args) => z.tuple([inputs.remove]).parse(args)),
  trust: bindIpcParser(customCapabilityIpc.trust, (args) => z.tuple([inputs.trust]).parse(args)),
  snapshots: bindIpcParser(customCapabilityIpc.snapshots, (args) =>
    z.tuple([inputs.snapshots]).parse(args),
  ),
  restore: bindIpcParser(customCapabilityIpc.restore, (args) =>
    z.tuple([inputs.restore]).parse(args),
  ),
  mount: bindIpcParser(customCapabilityIpc.mount, (args) => z.tuple([inputs.mount]).parse(args)),
  bounds: bindIpcParser(customCapabilityIpc.bounds, (args) => z.tuple([inputs.bounds]).parse(args)),
  unmount: bindIpcParser(customCapabilityIpc.unmount, (args) =>
    z.tuple([inputs.unmount]).parse(args),
  ),
  setState: bindIpcParser(customCapabilityIpc.setState, (args) =>
    z.tuple([inputs.setState]).parse(args),
  ),
  dataFiles: bindIpcParser(customCapabilityIpc.dataFiles, (args) =>
    z.tuple([inputs.dataFiles]).parse(args),
  ),
  session: bindIpcParser(customCapabilityIpc.session, (args) =>
    z.tuple([inputs.session]).parse(args),
  ),
  bindSession: bindIpcParser(customCapabilityIpc.bindSession, (args) =>
    z.tuple([inputs.bindSession]).parse(args),
  ),
  ackAgentRequest: bindIpcParser(customCapabilityIpc.ackAgentRequest, (args) =>
    z.tuple([inputs.ackAgentRequest]).parse(args),
  ),
}
