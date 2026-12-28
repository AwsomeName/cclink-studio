// Offline app-server peer for project affairs and supervisor tests.
const { createInterface } = process.getBuiltinModule('node:readline')
const { readFileSync, appendFileSync } = process.getBuiltinModule('node:fs')
const { join } = process.getBuiltinModule('node:path')
const assert = process.getBuiltinModule('node:assert/strict')
const { randomUUID } = process.getBuiltinModule('node:crypto')
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n')
let cwd, thread, server, permission
async function reply(input) {
  const setup = JSON.parse(readFileSync(join(process.env.CODEX_HOME, 'scenario.json')))
  if (setup.botSupervisor) return (await import('./bot-supervisor.cjs')).default(input, cwd)
  if (setup.projectAffair) {
    if (input.includes('交办代码执行者。') || input.includes('交办代码独立验收员。')) {
      const data = JSON.parse(input.split('\n').find((x) => x.startsWith('{"goal":')))
      appendFileSync(
        join(process.env.CODEX_HOME, 'code-trace'),
        JSON.stringify({ thread, evaluate: !!data.diff }) + '\n',
      )
      if (!data.diff) {
        assert.equal(data.files[0].name, 'sum.js')
        const value = data.feedback.includes('test exit 9') ? 3 : 2
        return JSON.stringify({ edits: [{ path: 'sum.js', before: '= 1', after: '= ' + value }] })
      }
      assert.ok(data.diff.includes('+module.exports = 3'))
      assert.deepEqual(
        data.gates.map((g) => g.exitCode),
        [0, 0],
      )
      return JSON.stringify({
        checks: data.checks.map((_, index) => ({ index, pass: true, reason: '核对差异与退出码' })),
      })
    }
    const exec = input.includes('交办执行者。')
    if (exec || input.includes('交办独立验收员。')) {
      const data = JSON.parse(input.split('\n').find((x) => x.startsWith('{"goal":')))
      const step = data.step
      appendFileSync(
        join(process.env.CODEX_HOME, 'affair-trace'),
        JSON.stringify({ thread, step, exec }) + '\n',
      )
      assert.equal(data.sources[0].name, '报告.md')
      if (exec) {
        const paragraphs = [
          { text: '实测透过率 90%', source: '报告.md', quote: '实测可见光透过率为百分之九十' },
        ]
        if (step === 2)
          paragraphs.push({
            text: '校准时间为 12 月 3 日',
            source: '校准.txt',
            quote: '校准日期为十二月三日',
          })
        return JSON.stringify({ paragraphs })
      }
      assert.ok(data.draft)
      assert.ok(!data.feedback)
      return JSON.stringify({
        checks: data.checks.map((_, index) => ({
          index,
          pass: true,
          reason: '校对原文，数字一致',
        })),
      })
    }
    assert.ok(input.includes('当前为交办方案讨论') && input.includes('400–700nm'))
    return '已读到交办方案中的可见光波段'
  }
  throw Error('Unexpected test scenario')
}
createInterface({ input: process.stdin }).on('line', async (line) => {
  const message = JSON.parse(line)
  const { id, method, params } = message
  if (id === undefined) return
  let result = {}
  if (method === 'account/read') result = { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
  if (method === 'config/read') result = { config: {} }
  if (method === 'thread/start' || method === 'thread/resume') {
    cwd = params.cwd
    thread = params.threadId || randomUUID()
    server = params.config.mcp_servers.cclink_studio
    permission = params.config['permissions.' + params.permissions]?.filesystem
    result = {
      thread: { id: thread },
      modelProvider: 'openai',
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      cwd: params.cwd,
      runtimeWorkspaceRoots: params.runtimeWorkspaceRoots,
      activePermissionProfile: { id: params.permissions },
      sandbox: {
        type:
          params.sandbox === 'danger-full-access'
            ? 'dangerFullAccess'
            : params.config['features.shell_tool'] ||
                permission?.[':workspace_roots']?.['.'] === 'write' ||
                params.sandbox === 'workspace-write'
              ? 'workspaceWrite'
              : 'readOnly',
        networkAccess: false,
        writableRoots: [],
      },
    }
  }
  if (method === 'mcpServerStatus/list')
    result = { data: server?.enabled ? [{ name: 'cclink_studio' }] : [] }
  if (method === 'thread/compact/start') {
    assert.equal(params.threadId, thread)
    emit({ id, result: {} })
    const turn = { id: randomUUID(), status: 'completed' }
    emit({ method: 'turn/completed', params: { threadId: thread, turn } })
    return
  }
  if (method === 'turn/start') {
    const turnId = randomUUID()
    emit({ id, result: { turn: { id: turnId } } })
    try {
      const delta = await reply(params.input[0].text, params.input)
      emit({
        method: 'item/agentMessage/delta',
        params: { threadId: thread, turnId, itemId: turnId, delta },
      })
      emit({
        method: 'turn/completed',
        params: { threadId: thread, turn: { id: turnId, status: 'completed' } },
      })
    } catch (e) {
      appendFileSync(join(process.env.CODEX_HOME, 'fixture-errors'), String(e.stack) + '\n')
      emit({
        method: 'turn/completed',
        params: {
          threadId: thread,
          turn: { id: turnId, status: 'failed', error: { message: String(e) } },
        },
      })
    }
    return
  }
  emit({ id, result })
})
