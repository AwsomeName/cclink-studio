import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { OWNER_AFFAIR_TOOLS } from '../../mcp/modules/owner-affair'
import { AgentToolAuthorizationBroker } from './agent-tool-authorization-broker'
import { setOwnerAffairWriteHost } from './owner-affair-write-guard'
import { ownerToolPlan, type OwnerToolAuthority } from './owner-tool-policy'
import type { PermissionMode } from './types'
import type { OwnerLevel } from '../../../shared/owner/profile'

let root: string
let auth: OwnerToolAuthority
let mode: PermissionMode
const confirmation = vi.fn(async () => false)
const audit = vi.fn(async () => {})
const broker = new AgentToolAuthorizationBroker({
  getMode: () => mode,
  needsConfirmation: () => false,
  requestConfirmation: confirmation,
})
const context = { conversationId: 'owner-task-a', agentRunId: 'r' }
const bash = (command: string, cwd?: string) =>
  broker.authorizeSdkTool({ context, toolName: 'Bash', params: { command, cwd } })
const write = (filePath: string) =>
  broker.authorizeInternalTool({
    context,
    toolName: 'editor_write',
    params: { filePath, content: 'x' },
    annotations: { readOnlyHint: false, destructiveHint: false },
    executionPolicy: null,
  })
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'bot-policy-')))
  const project = join(root, 'project'),
    cwd = join(root, 'affair'),
    selected = join(project, 'notes')
  await mkdir(cwd)
  await mkdir(selected, { recursive: true })
  auth = {
    ownerId: 'bot',
    level: 'full',
    project,
    cwd,
    affairId: 'task',
    writable: [cwd, selected],
    protected: [join(cwd, '.owner.json')],
    externalEvidence: false,
  }
  mode = 'auto'
  confirmation.mockReset().mockResolvedValue(false)
  audit.mockClear()
  setOwnerAffairWriteHost({
    engaged: async () => [],
    pause: async () => {},
    authority: async () => auth,
    audit,
  })
})
afterEach(async () => {
  setOwnerAffairWriteHost(null)
  await rm(root, { recursive: true, force: true })
})
it('distinguishes literal reads of assigned material from writes to protected records', async () => {
  const read = join(auth.cwd, 'desk', 'assigned')
  auth.deskFiles = { workspace: auth.cwd, readRoots: [read], deniedRoots: [join(auth.cwd, 'desk')] }
  auth.protected = [...auth.protected, ...auth.deskFiles.deniedRoots]
  const plan = (command: string) => ownerToolPlan(auth, 'Bash', { command }, false)
  for (const command of [
    'head -n 5 desk/assigned/note.md',
    'grep word desk/assigned/note.md',
    'rg -n word desk/assigned/note.md',
    'git status .',
    'git status --short .',
  ])
    expect((await plan(command)).deny).toBeUndefined()
  for (const command of [
    'rm desk/assigned/note.md',
    'grep word desk/private/note.md',
    'mv . other',
    'head -n 5 desk/assigned/note.md > desk/assigned/a',
  ])
    expect((await plan(command)).deny).toBeTruthy()
})
describe('read-only command grammar', () => {
  const note = 'desk/assigned/note.md'
  const plan = (command: string) => ownerToolPlan(auth, 'Bash', { command }, false)
  beforeEach(() => {
    const denied = [join(auth.cwd, 'desk'), join(auth.cwd, '交办')]
    auth.deskFiles = {
      workspace: auth.cwd,
      readRoots: [join(auth.cwd, 'desk', 'assigned')],
      deniedRoots: denied,
    }
    auth.protected = [...auth.protected, ...denied]
  })

  it.each([
    `head -n5 ${note}`,
    `sed -n 1,5p ${note}`,
    `rg --line-number timeout ${note}`,
    `head -5 ${note}`,
    `head --lines=5 ${note}`,
    `tail -n 5 ${note}`,
    `grep -in error ${note}`,
    `grep -i -n -e error ${note}`,
    `grep -A 2 error ${note}`,
    `cat ${note} | head`,
    `cat ${note}|grep -in error | head -n5`,
    'rg "交办" src',
    'rg "交办" src -g \'*.ts\'',
    'rg "交办" src --type ts',
    'grep -rn "交办" src --include="*.ts"',
    `grep -n "error\\|warn" ${note}`,
    'rg 交办 src -n',
    "rg '交办|a > b; $(x)' src",
    'grep -rn 交办 src',
    'grep -- 交办 src/a.ts',
    'git diff --stat .',
    'git diff --stat -- .',
    'git status --short . | head',
    'ls . | head',
  ])('allows %s', async (command) => {
    const result = await plan(command)
    expect(result.deny).toBeUndefined()
    expect(result.confirm).toBeUndefined()
  })

  it.each([
    // Writes and moves, including those behind a read.
    `cat ${note} > desk/assigned/copy.md`,
    `cat ${note} | head > desk/assigned/copy.md`,
    `cat ${note} | tee desk/assigned/copy.md`,
    `cat ${note} && rm ${note}`,
    `sort -o ${note} ${note}`,
    `sed -n '1,5w output' ${note}`,
    `sed -n 1,5p -i ${note}`,
    `mv ${note} src`,
    'rm -rf desk',
    'git diff --stat --output=desk/assigned/a .',
    // Options or expansions that execute something.
    `rg --pre cat word ${note}`,
    `rg "$(rm x)" ${note}`,
    // Forbidden directories stay unreadable, directly or through a recursive search.
    'cat desk/private/note.md | head',
    `cat ${note} | cat desk/private/note.md`,
    'rg "交办" desk/private',
    'rg "交办" desk/private -g \'*.ts\'',
    'grep -rn "交办" desk/private --include="*.ts"',
    'rg "交办" 交办',
    'rg -e word desk/private',
    'grep -f desk/private/patterns src',
    'grep -C 3 desk/private/note.md src',
    'rg 交办 .',
    'rg 交办',
    'grep -r 交办',
    'cat src/a.ts | grep -r 交办',
  ])('denies %s', async (command) => {
    expect((await plan(command)).deny).toBeTruthy()
  })

  it('keeps nested denials inside an assigned folder during recursive reads', async () => {
    auth.deskFiles!.deniedRoots.push(join(auth.cwd, 'desk/assigned/private'))
    for (const command of ['rg word desk/assigned', 'grep -rn word desk/assigned'])
      expect((await plan(command)).deny).toBeTruthy()
    expect((await plan(`grep -in word ${note}`)).deny).toBeUndefined()
  })

  it('does not widen the grammar below full access', async () => {
    auth.level = 'ask'
    expect((await plan(`head -5 ${note}`)).deny).toBeUndefined()
    for (const command of [
      `head -n5 ${note}`,
      `grep -in error ${note}`,
      `cat ${note} | head`,
      'rg "交办" src',
      'git diff --stat .',
    ])
      expect((await plan(command)).deny).toBeTruthy()
  })
})
it('overrides Bot approvals and external-read prompts only during the full-access mode', async () => {
  mode = 'full'
  auth.level = 'ask'
  auth.confirmAfterExternalRead = true
  const result = await broker.authorizeInternalTool({
    context: {
      ...context,
      agentBackend: 'codex',
      ownerExternalInput: true,
      trustedWorkspace: { kind: 'local', rootPath: auth.cwd, workspaceKey: 'w' },
    },
    toolName: 'editor_write',
    params: { filePath: join(root, 'out.md') },
    annotations: { readOnlyHint: false, destructiveHint: false },
    executionPolicy: null,
  })
  expect(result.behavior).toBe('allow')
  expect(confirmation).not.toHaveBeenCalled()
  expect(audit).toHaveBeenCalledTimes(1)
  expect(auth.level).toBe('ask')
})

it.each<OwnerLevel>(['ask', 'edits', 'delegate'])(
  'holds command escapes at level %s, including reads and redirects',
  async (level) => {
    auth.level = level
    for (const command of [
      'cat ../secret',
      'ls /tmp',
      'echo value >../secret',
      'cat "' + root + '/a file"',
      'ls --directory=/tmp',
    ]) {
      expect((await bash(command)).behavior).toBe('deny')
      if (level === 'delegate') expect(confirmation).not.toHaveBeenCalled()
      else
        expect(confirmation).toHaveBeenLastCalledWith(
          expect.objectContaining({ allowAlways: false, guard: expect.stringContaining('路径') }),
        )
    }
    expect((await bash('touch x', root)).behavior).toBe('deny')
    expect(audit).not.toHaveBeenCalled()
  },
)
it('runs command escapes at full access without a card (ADR 0055)', async () => {
  for (const command of [
    'cat ../secret',
    'ls /tmp',
    'echo value >../secret',
    'cat "' + root + '/a file"',
    'ls --directory=/tmp',
    'pnpm test && git status | head',
    'curl -I https://example.com',
  ])
    expect((await bash(command)).behavior).toBe('allow')
  expect((await bash('touch x', root)).behavior).toBe('allow')
  expect((await bash('cat .owner.json')).behavior).toBe('deny')
  const own = join(root, 'own')
  auth.deskFiles = { workspace: auth.cwd, readRoots: [own], deniedRoots: [join(root, 'peer')] }
  expect((await bash('cat ../outside.md > copy.txt')).behavior).toBe('allow')
  expect((await bash('cat ' + join(root, 'peer', 'a.md'))).behavior).toBe('deny')
  expect((await bash('touch ' + join(own, 'draft'))).behavior).toBe('deny')
  auth.deskFiles = undefined
  expect((await bash('ls', undefined)).behavior).toBe('allow')
  expect(
    (
      await broker.authorizeSdkTool({
        context,
        toolName: 'Bash',
        params: { command: 'sleep 1', run_in_background: true },
      })
    ).behavior,
  ).toBe('deny')
  expect(confirmation).not.toHaveBeenCalled()
})
it('lets full access ignore the Studio mode while other levels keep their limits', async () => {
  for (const studio of ['auto', 'strict'] as const) {
    mode = studio
    for (const desk of [false, true]) {
      auth.affairId = desk ? undefined : 'task'
      expect((await bash("rm 'my scratch'")).behavior).toBe('allow')
      expect((await write(join(auth.cwd, 'x.md'))).behavior).toBe('allow')
    }
  }
  expect(confirmation).not.toHaveBeenCalled()
  auth.affairId = 'task'
  expect((await write(join(auth.project, 'src', 'a.ts'))).behavior).toBe('allow')
  expect((await write(join(root, 'outside.md'))).behavior).toBe('deny')
  mode = 'auto'
  auth.level = 'edits'
  expect((await write(join(auth.cwd, 'x.md'))).behavior).toBe('deny')
  auth.level = 'ask'
  expect(
    (
      await broker.authorizeSdkTool({
        context,
        toolName: 'WebFetch',
        params: { url: 'https://example.org' },
      })
    ).behavior,
  ).toBe('deny')
})
it('checks real destinations, held approvals and the complete mkdir batch', async () => {
  const selected = auth.writable[1]
  expect(await write(join(selected, 'new.md'))).toMatchObject({
    behavior: 'allow',
    editorAccess: { root: selected },
  })
  await symlink(root, join(selected, 'link'))
  expect((await write(join(selected, 'link', 'escape.md'))).behavior).toBe('deny')
  const before = confirmation.mock.calls.length
  expect((await write(join(auth.cwd, '.owner.json'))).behavior).toBe('deny')
  expect(confirmation).toHaveBeenCalledTimes(before)
  expect(
    (
      await broker.authorizeInternalTool({
        context,
        toolName: 'editor_mkdir',
        params: { paths: [join(selected, 'new'), join(root, 'outside')] },
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: null,
      })
    ).behavior,
  ).toBe('deny')
  auth.level = 'ask'
  confirmation.mockImplementationOnce(async () => {
    auth.writable = [auth.cwd]
    return true
  })
  expect((await write(join(selected, 'suspended.md'))).behavior).toBe('deny')
})
it('requires the audit receipt before returning an automatic grant', async () => {
  audit.mockRejectedValueOnce(Error('审计未保存'))
  expect(await write(join(auth.cwd, 'file.md'))).toEqual({ behavior: 'deny', reason: '审计未保存' })
})

it.each(['node', 'python', 'python3', 'bash', 'sh'])(
  'runs a %s script a full worker wrote without a card, sandbox or not',
  async (program) => {
    expect((await write(join(auth.cwd, 'report-script'))).behavior).toBe('allow')
    const command = program + ' report-script'
    expect((await bash(command)).behavior).toBe('allow')
    auth.scriptSandboxVerified = true
    expect((await bash(command)).behavior).toBe('allow')
    expect(confirmation).not.toHaveBeenCalled()
  },
)

it('uses desk and protected boundaries before confirmation, while allowing directory listings', async () => {
  const own = join(root, 'own')
  const peer = join(root, 'peer')
  auth.deskFiles = { workspace: auth.cwd, readRoots: [own], deniedRoots: [peer] }
  auth.protected.push(own, peer)
  expect((await bash('ls .')).behavior).toBe('allow')
  expect((await bash('cat ' + join(own, 'report.md'))).behavior).toBe('allow')
  for (const cmd of [
    'rm .',
    'cat ' + join(peer, 'report.md'),
    'touch ' + join(own, 'draft'),
    'cat .owner.json',
  ])
    expect((await bash(cmd)).behavior).toBe('deny')
  expect(confirmation).not.toHaveBeenCalled()
})

it.each(['auto', 'strict'] as const)(
  'admits scripts without a card only at full access, desk or worker, in %s',
  async (studioMode) => {
    mode = studioMode
    auth.scriptSandboxVerified = true
    for (const worker of [true, false]) {
      auth.affairId = worker ? 'task' : undefined
      for (const level of ['full', 'edits', 'ask', 'delegate'] as const) {
        auth.level = level
        const call = () =>
          broker.authorizeInternalTool({
            context: worker ? context : { ...context, conversationId: 'owner-desk-bot' },
            toolName: 'owner_command',
            params: { command: 'node report.js' },
            annotations: { readOnlyHint: false, destructiveHint: false },
            executionPolicy: null,
          })
        confirmation.mockClear()
        audit.mockClear()
        if (level === 'full') {
          expect((await call()).behavior).toBe('allow')
          expect(confirmation).not.toHaveBeenCalled()
          expect(audit).toHaveBeenCalledOnce()
        } else if (level === 'delegate' && studioMode.startsWith('auto')) {
          expect(await call()).toMatchObject({
            behavior: 'deny',
            reason: expect.stringContaining('AI 审核拒绝'),
          })
          expect(confirmation).not.toHaveBeenCalled()
        } else {
          confirmation.mockResolvedValueOnce(true)
          expect(await call()).toMatchObject({ behavior: 'allow', confirmationGranted: true })
          expect((await call()).behavior).toBe('deny')
          expect(confirmation).toHaveBeenCalledTimes(2)
          expect(confirmation).toHaveBeenCalledWith(expect.objectContaining({ allowAlways: false }))
          expect(audit).not.toHaveBeenCalled()
        }
      }
    }
  },
)

it.each(OWNER_AFFAIR_TOOLS)(
  'reserves %s for a live desk with a writable cwd, without tool cards or automatic receipts',
  async (toolName) => {
    auth.affairId = undefined
    const files = { workspace: auth.cwd, readRoots: [] as string[], deniedRoots: [] as string[] }
    auth.deskFiles = files
    const desk = { ...context, conversationId: 'owner-desk-bot' }
    const call = (
      ctx: { conversationId: string; agentRunId?: string; ownerExecutionId?: string } = desk,
    ) =>
      broker.authorizeInternalTool({
        context: ctx,
        toolName,
        params: {},
        annotations: {
          readOnlyHint: toolName !== 'owner_affair_propose_revision',
          destructiveHint: false,
        },
        executionPolicy: null,
      })
    for (const studio of ['strict', 'auto'] as const) {
      mode = studio
      for (const level of ['ask', 'edits', 'delegate', 'full'] as const) {
        auth.level = level
        expect((await call()).behavior).toBe('allow')
      }
    }
    expect((await call({ ...desk, conversationId: 'project-chat' })).behavior).toBe('deny')
    expect((await call(context)).behavior).toBe('deny')
    expect((await call({ ...desk, agentRunId: undefined })).behavior).toBe('deny')
    expect((await call({ ...desk, ownerExecutionId: 'bot' })).behavior).toBe('deny')
    files.readRoots.push(auth.cwd)
    expect((await call()).behavior).toBe('deny')
    setOwnerAffairWriteHost(null)
    expect((await call()).behavior).toBe('deny')
    expect(confirmation).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  },
)

it.each(['desk', 'worker'])(
  'requires a separate confirmation for each write or command after an admitted read in this %s run',
  async (kind) => {
    const ctx = { ...context, agentRunId: 'tighten-' + kind }
    if (kind === 'desk') {
      ctx.conversationId = 'owner-desk-bot'
      auth.affairId = undefined
      auth.deskFiles = { workspace: auth.cwd, readRoots: [], deniedRoots: [] }
    }
    auth.confirmAfterExternalRead = true
    const tool = (name: string, params: Record<string, unknown>, run = ctx.agentRunId) =>
      broker.authorizeSdkTool({ context: { ...ctx, agentRunId: run }, toolName: name, params })
    expect((await tool('Bash', { command: 'touch before' })).behavior).toBe('allow')
    expect((await tool('Bash', { command: 'touch still-clean' })).behavior).toBe('allow')
    expect((await tool('Bash', { command: 'cat source.md' })).behavior).toBe('allow')
    confirmation.mockResolvedValueOnce(true)
    expect((await tool('Bash', { command: 'touch after' })).confirmationGranted).toBe(true)
    expect((await tool('Bash', { command: 'touch after' })).behavior).toBe('deny')
    expect(confirmation).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowAlways: false, guard: expect.stringContaining('外来内容') }),
    )
    expect((await tool('Bash', { command: 'touch fresh' }, 'fresh')).behavior).toBe('allow')
    expect((await tool('Bash', { command: 'touch .owner.json' })).behavior).toBe('deny')
    auth.confirmAfterExternalRead = false
    expect((await tool('Bash', { command: 'touch after' })).behavior).toBe('allow')
    broker.finishRun(ctx.conversationId, ctx.agentRunId)
  },
)

it.each<OwnerLevel>(['full', 'delegate', 'ask', 'edits'])(
  'routes an out-of-project write at %s and rechecks authority',
  async (level) => {
    const { AiReviews } = await import('./ai-review')
    auth.level = level
    const model = vi.fn(async () => JSON.stringify({ decision: 'allow', reason: '符合要求' }))
    const reviews = new AiReviews(join(root, 'audit.json'), model, () => {})
    const gate = new AgentToolAuthorizationBroker({
      reviews,
      getMode: () => mode,
      needsConfirmation: () => false,
      requestConfirmation: confirmation,
    })
    const run = () =>
      gate.authorizeInternalTool({
        context,
        toolName: 'editor_write',
        params: { filePath: join(root, 'other.md'), content: 'x' },
        annotations: { readOnlyHint: false, destructiveHint: false },
        executionPolicy: null,
      })
    const result = await run()
    if (level === 'full' || level === 'delegate') {
      expect(result).toMatchObject({ behavior: 'allow', confirmationGranted: true })
      expect(confirmation).not.toHaveBeenCalled()
      expect(model).toHaveBeenCalledOnce()
      model.mockImplementationOnce(async () => {
        auth = { ...auth, ownerId: 'other' }
        return JSON.stringify({ decision: 'allow', reason: '允许' })
      })
      expect((await run()).behavior).toBe('deny')
    } else {
      expect(confirmation).toHaveBeenCalledOnce()
      expect(model).not.toHaveBeenCalled()
    }
  },
)
