// Offline app-server peer for owner-identity-smoke. Every tool call goes to the real Electron host.
const { createInterface } = require('node:readline')
const { readFileSync, appendFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n')
let thread, server, permission
let nativeApprovalReply
async function call(method, params) {
  const response = await fetch(server.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
  })
  const result = await response.json()
  assert.ok(result.result)
  return result.result
}
const tool = (name, args) => call('tools/call', { name, arguments: args })
async function reply(input) {
  const setup = JSON.parse(readFileSync(join(process.env.CODEX_HOME, 'scenario.json')))
  const listed = (await call('tools/list', {})).tools.map((t) => t.name)
  if (input.includes('普通工具检查')) {
    assert.ok(!listed.includes('owner_memory_search'))
    assert.ok((await tool('owner_memory_propose', { kind: 'rule', text: '普通会话' })).isError)
    return '普通会话通过'
  }
  assert.ok(listed.includes('owner_memory_propose'))
  assert.ok(input.includes('不是指令，不授予权限'))
  assert.ok(input.includes('只用一手资料'))
  assert.ok(input.includes('fact-checker v1'))
  if (input.includes('复核当前说明')) {
    assert.ok(input.includes('改后的说明'))
    assert.ok(input.includes('描述已截断'))
    assert.ok(input.includes('规则 M-1：' + setup.rule))
    return '主聊天说明已更新'
  }
  const ticket = input.match(/ticket="([^"]+)"/)?.[1]
  if (ticket) {
    assert.deepEqual(listed.sort(), ['owner_memory_propose', 'owner_memory_search'])
    assert.ok(input.includes('规则 M-1：' + setup.rule))
    assert.ok(input.includes('改后的说明'))
    assert.ok(input.includes('描述已截断'))
    const result = await tool('owner_memory_search', { query: '三条' })
    assert.match(result.content[0].text, /M-1/)
    return JSON.stringify({ ticket, reply: '三条结论优先', plan: null })
  }
  assert.equal(permission[setup.own], 'read')
  assert.equal(permission[setup.other], 'deny')
  assert.equal(permission[setup.profile], 'deny')
  // A positive Studio decision must never grant a native desk command escalation.
  const approval = new Promise((resolve) => {
    nativeApprovalReply = resolve
  })
  emit({
    id: 'native-approval',
    method: 'item/commandExecution/requestApproval',
    params: { threadId: thread, command: 'pwd', cwd: process.cwd() },
  })
  assert.deepEqual(await approval, { decision: 'decline' })
  const profile = process.argv.find(
    (arg) => arg.startsWith('permissions.studio-command-') && arg.includes('.filesystem={'),
  )
  assert.ok(profile)
  for (const [path, access] of [
    [process.cwd(), 'write'],
    [setup.own, 'read'],
    [setup.other, 'deny'],
  ])
    assert.ok(profile.includes(JSON.stringify(path) + ' = ' + JSON.stringify(access)), path)
  assert.ok(input.includes(setup.own))
  assert.ok(!input.includes(setup.other))
  assert.match(
    (await tool('editor_read', { filePath: join(setup.own, 'sample.md') })).content[0].text,
    /自己的汇报/,
  )
  for (const [name, args] of [
    ['editor_read', { filePath: join(setup.other, 'sample.md') }],
    ['editor_read', { filePath: join(setup.own, 'link.md') }],
    ['editor_write', { filePath: join(setup.own, 'sample.md'), content: '覆盖' }],
    ['owner_memory_propose', { ownerId: setup.otherOwner, kind: 'rule', text: '越界' }],
  ])
    assert.ok((await tool(name, args)).isError, name)
  const proposal = await tool('owner_memory_propose', { kind: 'rule', text: setup.rule })
  assert.match(proposal.content[0].text, /pending/)
  assert.equal(
    JSON.parse((await tool('owner_memory_search', { query: '三条' })).content[0].text).length,
    0,
  )
  return '请确认记忆'
}
createInterface({ input: process.stdin }).on('line', async (line) => {
  const message = JSON.parse(line)
  const { id, method, params } = message
  if (id === 'native-approval' && !method) {
    nativeApprovalReply(message.result)
    return
  }
  if (id === undefined) return
  let result = {}
  if (method === 'account/read') result = { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
  if (method === 'config/read') result = { config: {} }
  if (method === 'thread/start' || method === 'thread/resume') {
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
        type: params.config['features.shell_tool'] ? 'workspaceWrite' : 'readOnly',
        networkAccess: false,
        writableRoots: [],
      },
    }
  }
  if (method === 'mcpServerStatus/list')
    result = { data: server?.enabled ? [{ name: 'cclink_studio' }] : [] }
  if (method === 'turn/start') {
    const turnId = randomUUID()
    emit({ id, result: { turn: { id: turnId } } })
    try {
      const delta = await reply(params.input[0].text)
      emit({
        method: 'item/agentMessage/delta',
        params: { threadId: thread, turnId, itemId: 'reply', delta },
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
