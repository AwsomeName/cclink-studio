import { describe, expect, it } from 'vitest'
import { botSupervisorIpc, botSupervisorChangedSchema } from '../ipc/bot-supervisor'
import { botSupervisorIpcContracts as contracts } from '../ipc/bot-supervisor-contract'
import { botSupervisorDecisionSchema } from './bot-supervisor-decision'
import { parseBotSupervisionFile, serializeBotSupervisionFile } from './bot-supervision-file'

const source = `---
cclink: bot-supervision/1
id: task-1
scope: project
status: 'running' # 保留注释
verify_commands:
  - pnpm test
updated: 2026-12-27T11:30:00+08:00
---

## 目标与约束
原文 | 结尾空格\x20\x20
<!-- bot:steps -->

- [x] S1 | kind=session | mode=readonly | target=conv_a1 | attempts=1 | 查看
- [ ] S2 | kind=affair | mode=research | target=交办/复核 | attempts=0 | 核对 A | B
<!-- /bot:steps -->
## 自定义标题
<!-- bot:log -->
- 2026-12-27 11:30 [S1 · 通过] 成功
<!-- /bot:log -->
尾注`
function document(raw: string) {
  const result = parseBotSupervisionFile(raw)
  if (result.readOnly) throw Error(JSON.stringify(result.error))
  return result.document
}

describe('bot-supervision/1', () => {
  it.each([source, '\uFEFF' + source.replaceAll('\n', '\r\n') + '\r\n'])(
    'preserves unrelated bytes %#',
    (raw) => {
      const task = document(raw)
      expect(serializeBotSupervisionFile(task)).toBe(raw)
      expect(
        serializeBotSupervisionFile(task, { steps: task.steps.map((s) => ({ ...s, done: true })) }),
      ).toBe(raw.replace('[ ]', '[x]'))
      const updated = '2026-12-27T04:00:00.000Z'
      expect(serializeBotSupervisionFile(task, { status: 'paused_by_user', updated })).toBe(
        raw.replace('running', 'paused_by_user').replace(task.updated, updated),
      )
      const eol = raw.includes('\r\n') ? '\r\n' : '\n'
      expect(serializeBotSupervisionFile(task, { log: [...task.log, '- 已接管'] })).toBe(
        raw.replace('<!-- /bot:log -->', '- 已接管' + eol + '<!-- /bot:log -->'),
      )
    },
  )
  it.each([
    ['id: task-1', 'id: a\nid: b'],
    ['scope: project', 'scope: host\nenabled: true'],
    ['running', 'invalid'],
    ['kind=affair', 'kind=session'],
    ['S2 |', 'S1 |'],
    ['attempts=0', 'attempts=-1'],
    ['<!-- /bot:steps -->', ''],
    ['<!-- bot:log -->', '<!-- bot:log -->\n<!-- bot:log -->'],
    ['- 2026', '2026'],
    ['pnpm test', '&foo bad'],
    ['pnpm test', '[nested]'],
  ])('rejects invalid %s', (a, b) => {
    const raw = source.replace(a, b)
    expect(parseBotSupervisionFile(raw)).toMatchObject({
      readOnly: true,
      error: { code: 'INVALID_LEDGER', line: expect.any(Number) },
    })
    expect(() => serializeBotSupervisionFile({ ...document(source), source: raw })).toThrow()
  })
  it('reads historical period steps but rejects new decisions and plans for them', () => {
    const raw = source.replace('mode=research', 'mode=period')
    expect(serializeBotSupervisionFile(document(raw))).toBe(raw)
    const dispatch = {
      action: 'dispatch_affair',
      stepId: 'S2',
      mode: 'period',
      instruction: '核对',
    }
    expect(botSupervisorDecisionSchema.safeParse(dispatch).success).toBe(false)
    const plan = [{ id: 'S2', kind: 'affair', mode: 'period', description: '核对' }]
    expect(
      botSupervisorDecisionSchema.safeParse({ ...dispatch, mode: 'research', plan }).success,
    ).toBe(false)
  })
  it('denies terminal restart and marker injection', () => {
    expect(() =>
      serializeBotSupervisionFile(document(source.replace('running', 'done')), {
        status: 'running',
      }),
    ).toThrow('状态')
    expect(() =>
      serializeBotSupervisionFile(document(source), { log: ['- x\n<!-- /bot:log -->'] }),
    ).toThrow()
  })
  it.each([
    { action: 'dispatch_session', mode: 'inplace-locked', instruction: '更新文件' },
    { action: 'dispatch_affair', mode: 'research', instruction: '查证' },
    { action: 'steer_retry', instruction: '复核' },
    { action: 'advance_or_complete', summary: '已通过' },
    { action: 'escalate_to_user', reason: '无进展', options: ['重试', '放弃'] },
  ])('validates $action and rejects model authority', (decision) => {
    const input = { ...decision, stepId: 'S1' }
    expect(botSupervisorDecisionSchema.parse(input)).toEqual(input)
    expect(
      botSupervisorDecisionSchema.safeParse({
        ...input,
        conversationId: 'agent-default',
        permissionMode: 'full',
      }).success,
    ).toBe(false)
    expect(botSupervisorDecisionSchema.safeParse({ action: input.action }).success).toBe(false)
  })
  it('rejects extra IPC arguments and renderer supplied ownership', () => {
    const project = { projectId: 'p', rootPath: '/project' }
    expect(Object.keys(contracts)).toEqual(Object.keys(botSupervisorIpc))
    expect(botSupervisorChangedSchema.safeParse({ scope: 'host', projectId: 'p' }).success).toBe(
      false,
    )
    const parser = contracts.setEnabled.parseArgs
    expect(parser([{ ...project, enabled: true }])).toEqual([
      { ...project, enabled: true, workspacePath: project.rootPath },
    ])
    expect(() => parser([{ ...project, enabled: true, managedBy: 'bot' }])).toThrow()
    expect(() => parser([{ ...project, enabled: true }, {}])).toThrow()
  })
})
