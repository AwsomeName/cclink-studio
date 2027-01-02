import { z } from 'zod'
import type {
  CodexHostPolicy,
  HostProbeResult,
  HostsSnapshot,
  SetupPasswordlessResult,
  SshConfigScan,
  SshHost,
} from '../hosts'
import { HOST_NAME_LIMIT, HOST_NOTE_LIMIT, MAX_HOSTS } from '../hosts'
import { defineIpcInvoke, defineNoArgsIpc, ipcArgs } from './contract'
import { transferRequest, type TransferRequest, type TransferReply } from './host-transfer'

const id = z.uuid()
/** Also safe as an unquoted shell word, because the copyable command contains these values. */
export const hostAddressSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}._:%-]*[\p{L}\p{N}\p{M}])?\.?$/u, '主机地址格式无效')
export const hostAliasSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}\p{M}._:@%+-]*$/u, '主机别名格式无效')
export const hostUserSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}\p{M}._-]*$/u, '用户名格式无效')
export const hostPortSchema = z.number().int().min(1).max(65535)
export const hostLinksSchema = z
  .object({
    codexhost: z.string().min(1).max(256).optional(),
    cclink: z.string().min(1).max(256).optional(),
  })
  .strict()
const password = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => !/[\0\r\n]/.test(value), '密码不能包含换行')
export const hostNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(HOST_NAME_LIMIT)
  .refine((value) => !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value), '名称包含不可见字符')
export const hostNoteSchema = z.string().trim().max(HOST_NOTE_LIMIT)

const editable = {
  name: hostNameSchema,
  user: hostUserSchema.optional(),
  port: hostPortSchema,
  address: hostAddressSchema,
  auth: z.enum(['key', 'password']),
  lan: z.boolean(),
  production: z.boolean(),
  note: hostNoteSchema,
  links: hostLinksSchema,
}
const createInput = z.object({ ...editable, password: password.optional() }).strict()
const updateInput = z
  .object({
    id,
    ...editable,
    /** Omitted keeps the saved password, null removes it. */
    password: password.nullable().optional(),
  })
  .strict()
const flagsInput = z.discriminatedUnion('flag', [
  z
    .object({
      id,
      flag: z.literal('allowAi'),
      value: z.boolean(),
      /** Turning it on requires the risk dialog shown next to the switch. */
      riskAccepted: z.boolean().optional(),
    })
    .strict(),
  z.object({ id, flag: z.literal('production'), value: z.boolean() }).strict(),
])
const codexHostFlagInput = z.discriminatedUnion('flag', [
  z.object({ machineId: id, flag: z.literal('blockAi'), value: z.boolean() }).strict(),
  z.object({ machineId: id, flag: z.literal('production'), value: z.boolean() }).strict(),
  z.object({ machineId: id, flag: z.literal('note'), value: hostNoteSchema }).strict(),
])
const probeInput = z.union([
  z.object({ id }).strict(),
  z.object({ address: hostAddressSchema, port: hostPortSchema }).strict(),
])
const setupPasswordlessInput = z
  .object({
    id,
    /** One-time password for installing the public key. Never persisted. */
    password: password.optional(),
    /** Generate ~/.ssh/id_ed25519 when this computer has no public key yet. */
    createKeyIfMissing: z.boolean().optional(),
  })
  .strict()
const focusInput = z
  .object({ hostId: z.string().min(1).max(300), workspacePath: z.string().min(1).max(4096) })
  .strict()
  .nullable()

export type CreateHostInput = z.infer<typeof createInput>
export type UpdateHostInput = z.infer<typeof updateInput>
export type SetHostFlagInput = z.infer<typeof flagsInput>
export type SetCodexHostFlagInput = z.infer<typeof codexHostFlagInput>
export type ProbeHostInput = z.infer<typeof probeInput>
export type SetupPasswordlessInput = z.infer<typeof setupPasswordlessInput>
export type HostFocus = z.infer<typeof focusInput>

export const hostsIpcEvents = { usageChanged: 'hosts:usageChanged' } as const
export const hostsIpc = {
  transfer: defineIpcInvoke<[TransferRequest], TransferReply>('hosts:transfer', (args) =>
    ipcArgs(z.tuple([transferRequest]).parse(args)[0]),
  ),
  revokeUsage: defineIpcInvoke<[string], void>('hosts:revokeUsage', (args) =>
    ipcArgs(id.parse(args[0])),
  ),
  list: defineNoArgsIpc<HostsSnapshot>('hosts:list'),
  create: defineIpcInvoke<[CreateHostInput], SshHost>('hosts:create', (args) =>
    ipcArgs(createInput.parse(args[0])),
  ),
  update: defineIpcInvoke<[UpdateHostInput], SshHost>('hosts:update', (args) =>
    ipcArgs(updateInput.parse(args[0])),
  ),
  remove: defineIpcInvoke<[string], void>('hosts:remove', (args) => ipcArgs(id.parse(args[0]))),
  setFlag: defineIpcInvoke<[SetHostFlagInput], SshHost>('hosts:setFlag', (args) =>
    ipcArgs(flagsInput.parse(args[0])),
  ),
  setCodexHostFlag: defineIpcInvoke<[SetCodexHostFlagInput], CodexHostPolicy>(
    'hosts:setCodexHostFlag',
    (args) => ipcArgs(codexHostFlagInput.parse(args[0])),
  ),
  probe: defineIpcInvoke<[ProbeHostInput], HostProbeResult>('hosts:probe', (args) =>
    ipcArgs(probeInput.parse(args[0])),
  ),
  setupPasswordless: defineIpcInvoke<[SetupPasswordlessInput], SetupPasswordlessResult>(
    'hosts:installPublicKey',
    (args) => ipcArgs(setupPasswordlessInput.parse(args[0])),
  ),
  scanSshConfig: defineNoArgsIpc<SshConfigScan>('hosts:scanSshConfig'),
  importSshConfig: defineIpcInvoke<[string[]], SshHost[]>('hosts:importSshConfig', (args) =>
    ipcArgs(z.array(hostAliasSchema).min(1).max(MAX_HOSTS).parse(args[0])),
  ),
  /** Which host the hosts workbench is showing, so a chat there knows what "this host" means. */
  focus: defineIpcInvoke<[HostFocus], void>('hosts:focus', (args) =>
    ipcArgs(focusInput.parse(args[0])),
  ),
}

export interface HostsApi {
  transfer(request: TransferRequest): Promise<TransferReply>
  revokeUsage(grantId: string): Promise<void>
  onUsageChanged(callback: () => void): () => void
  list(): Promise<HostsSnapshot>
  create(input: CreateHostInput): Promise<SshHost>
  update(input: UpdateHostInput): Promise<SshHost>
  remove(id: string): Promise<void>
  setFlag(input: SetHostFlagInput): Promise<SshHost>
  setCodexHostFlag(input: SetCodexHostFlagInput): Promise<CodexHostPolicy>
  probe(input: ProbeHostInput): Promise<HostProbeResult>
  setupPasswordless(input: SetupPasswordlessInput): Promise<SetupPasswordlessResult>
  scanSshConfig(): Promise<SshConfigScan>
  importSshConfig(aliases: string[]): Promise<SshHost[]>
  focus(input: HostFocus): Promise<void>
}
