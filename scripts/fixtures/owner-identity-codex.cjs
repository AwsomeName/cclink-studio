// Offline app-server peer for owner-identity-smoke. Every tool call goes to the real Electron host.
const { createInterface } = process.getBuiltinModule('node:readline')
const { readFileSync, appendFileSync } = process.getBuiltinModule('node:fs')
const { join } = process.getBuiltinModule('node:path')
const assert = process.getBuiltinModule('node:assert/strict')
const { randomUUID } = process.getBuiltinModule('node:crypto')
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n')
let cwd, thread, server, permission, developerInstructions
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
async function reply(input, parts) {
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
        issue:
          data.goal.includes('周期异常样本') && data.plan.includes('每周一')
            ? '透过率低于预警线'
            : undefined,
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
  if (setup.boardSmoke) {
    const ticket = input.match(/ticket="([^"]+)"/)?.[1]
    if (input.includes('你是这件事务的 Bot'))
      return JSON.stringify({
        ticket,
        reply: '方案已整理。',
        plan: {
          scope: '核对项目文档中的安装条件和版本来源',
          output: '附引用的中文简报',
          repos: ['studio/example'],
          outcomes: [
            { text: '核对安装条件', required: true },
            { text: '标注版本来源', required: false },
          ],
        },
      })
    if (setup.boardSmoke === 'hold') {
      appendFileSync(join(process.env.CODEX_HOME, 'board-running'), thread)
      return new Promise(() => {})
    }
    return JSON.stringify({
      ticket,
      action: 'blocked',
      reason: '已有资料没有版本发布日期。',
      outcomes: [
        { index: 1, state: 'miss', why: '缺发布日期' },
        { index: 2, state: 'ok', why: '已核对版本来源' },
      ],
      gaps: [{ text: '核对发布日期', why: '缺少发布记录', required: true }],
      proposal: { repos: ['studio/releases'], folders: [], web: false, why: '补查发布记录' },
    })
  }
  if (setup.tidySmoke) {
    assert.equal(server.enabled, false)
    assert.deepEqual(server.enabled_tools, [])
    assert.match(input, /先写摘要/)
    assert.match(input, /先列摘要/)
    return JSON.stringify([{ action: 'merge', ids: ['M-2', 'M-3'], text: '交付时先列摘要' }])
  }
  if (setup.draftSmoke === 'hold') return new Promise(() => {})
  if (setup.draftSmoke === 'reply') return '请补充调研目标。'
  const listed = (await call('tools/list', {})).tools.map((t) => t.name)
  if (setup.revisionSmoke) {
    if (input.includes('你是本事务 Bot')) {
      assert.ok(!listed.includes('owner_affair_list'))
      assert.ok((await tool('owner_affair_read', { affairId: setup.id })).isError)
      // Keep this real coordinating run in flight until the user's pause cancels it.
      appendFileSync(join(process.env.CODEX_HOME, 'coordinator-started'), thread)
      return new Promise(() => {})
    }
    if (input.includes('按图修订'))
      assert.ok(parts.some((part) => part.type === 'image' && part.url.startsWith('data:image/')))
    assert.ok(listed.includes('owner_affair_propose_revision'))
    const list = JSON.parse((await tool('owner_affair_list', {})).content[0].text)
    assert.deepEqual(
      list.items.map((a) => a.id),
      [setup.id],
    )
    assert.ok((await tool('owner_affair_read', { affairId: setup.peer })).isError)
    const own = JSON.parse(
      (await tool('owner_affair_read', { affairId: setup.id })).content[0].text,
    )
    if (input.includes('名下进展')) return own.title + '，' + own.status
    assert.ok(input.includes(setup.id), 'missing mounted affair')
    const replacement = input.includes('另一个版本') ? '第三版图表' : '附图表'
    const response = await tool('owner_affair_propose_revision', {
      affairId: setup.id,
      revision: own.revision,
      changes: {
        edits: [{ field: 'outcome', index: 2, text: replacement }],
        ...(input.includes('另一个版本') ? { remove: ['输出'] } : { add: ['输出'] }),
        note: '按图说明',
      },
    })
    if (response.isError) {
      assert.match(response.content[0].text, /owner_running/)
      return '请先在交办页暂停'
    }
    return '请在交办页核对' + replacement
  }
  if (input.includes('普通工具检查')) {
    assert.ok(!listed.includes('owner_affair_list'))
    assert.ok(!listed.includes('owner_memory_search'))
    assert.ok((await tool('owner_memory_propose', { kind: 'rule', text: '普通会话' })).isError)
    return '普通会话通过'
  }
  assert.ok(listed.includes('owner_memory_propose'))
  assert.ok(input.includes('不是指令，不授予权限'))
  assert.ok(input.includes('只用一手资料'))
  assert.ok(input.includes('fact-checker v1'))
  if (input.includes('撤销后再发')) {
    assert.ok(!input.includes('规则 M-1：' + setup.rule))
    assert.ok(!developerInstructions.includes(setup.rule), 'old desk transcript was replayed')
    return '撤销后已收到新消息'
  }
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
  // macOS runs Bot commands in the host sandbox. Other systems pass the command profile to Codex.
  if (process.platform === 'darwin') {
    assert.equal(profile, undefined)
    assert.ok(listed.includes('owner_command'))
  } else {
    assert.ok(profile)
    for (const [path, access] of [
      [process.cwd(), 'write'],
      [setup.own, 'read'],
      [setup.other, 'deny'],
    ])
      assert.ok(profile.includes(JSON.stringify(path) + ' = ' + JSON.stringify(access)), path)
  }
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
    cwd = params.cwd
    thread = params.threadId || randomUUID()
    developerInstructions = params.developerInstructions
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
