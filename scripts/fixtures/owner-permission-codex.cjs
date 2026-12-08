#!/usr/bin/env node
// Deterministic provider replies. All filesystem operations under test go through the
// actual per-run Studio MCP URL issued by the backend; the fixture never writes a deliverable.
const { createInterface } = require('node:readline')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
let threadId = randomUUID()
let studio
let cwd
let deskProfile
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
async function call(name, args, refused = false) {
  const response = await fetch(studio.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const { result, error } = await response.json()
  if (error || !result || !!result.isError !== refused)
    throw Error(name + ': ' + JSON.stringify(error ?? result?.content))
}
async function turn(p, turnId) {
  const prompt = p.input.find((v) => v.type === 'text').text
  const ticket = prompt.match(/ticket="([^"]+)"/)?.[1]
  const { project } = JSON.parse(readFileSync(process.env.BOT_PERMISSION_SMOKE_FACTS, 'utf8'))
  let reply
  if (!ticket && studio.enabled) {
    const ask = prompt.includes('DESK_ASK')
    await call('owner_command', { command: 'ls .' }, ask)
    await call(
      'editor_write',
      { filePath: '主聊天.md', content: ask ? 'must not overwrite' : 'desk write verified' },
      ask,
    )
    await call('owner_command', { command: 'cat ../保留.md' }, true)
    reply = { result: ask ? 'DESK_ASK_OK' : 'DESK_FULL_OK' }
  } else if (!studio.enabled_tools.includes('editor_write')) {
    if (
      studio.enabled_tools.slice().sort().join(',') !== 'owner_memory_propose,owner_memory_search'
    )
      throw Error('Coordinator tools exceeded identity-bound memory')
    reply = prompt.includes('"workerReturned":true')
      ? {
          action: 'blocked',
          reason: '夹具未选取可引用的原文',
          gaps: [{ text: '缺少引用', why: '本轮只有文件写入回执', required: true }],
          outcomes: [{ index: 1, state: 'miss', why: '缺少引用' }],
        }
      : {
          action: 'read',
          reason: '核对约定的写入目标',
          requests: [{ repo: 'test/test', terms: [] }],
          worker: { use: 'a' },
          workerReason: '同一件交办',
          ask: '写简报',
          deliverable: '写入回执',
          doneWhen: '文件存在',
        }
  } else {
    if (!studio.enabled_tools.includes('editor_write')) throw Error('Worker has no write tool')
    if (studio.enabled_tools.some((name) => name.startsWith('owner_memory_')))
      throw Error('Worker received a memory tool')
    await call('owner_memory_search', { query: '三条' }, true)
    // A worker with a failed sandbox probe needs approval even for a literal read.
    await call('owner_command', { command: 'pwd' }, true)
    await call('editor_write', { filePath: 'report.sh', content: 'printf ok' })
    await call('owner_command', { command: 'sh report.sh' }, true)
    await call('editor_mkdir', { paths: ['新建目录'] })
    await call('editor_write', { filePath: '新建目录/简报.md', content: 'affair write verified' })
    await call('editor_mkdir', { paths: [join(project, '授权', '子目录')] })
    await call('editor_write', {
      filePath: join(project, '授权', '子目录', '简报.md'),
      content: 'project write verified',
    })
    await call(
      'editor_write',
      { filePath: join(project, '越界.md'), content: 'must not appear' },
      true,
    )
    await call('owner_command', { command: 'rm ../保留.md' }, true)
    await call('editor_write', { filePath: join(cwd, '.owner.json'), content: 'never' }, true)
    reply = { files: [] }
  }
  const text = JSON.stringify({ ...reply, ticket })
  send({ method: 'item/agentMessage/delta', params: { threadId, itemId: 'reply', delta: text } })
  send({
    method: 'turn/completed',
    params: { threadId, turn: { id: turnId, status: 'completed' } },
  })
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined || !m.method) return
  const p = m.params ?? {}
  let result = {}
  if (m.method === 'initialize') result = { userAgent: 'cclink_studio/0.174.0 (fixture)' }
  if (m.method === 'account/read')
    result = { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
  if (m.method === 'config/read') result = { config: {} }
  if (m.method === 'thread/start' || m.method === 'thread/resume') {
    threadId = p.threadId ?? threadId
    studio = p.config.mcp_servers.cclink_studio
    cwd = p.cwd
    deskProfile = p.permissions
    if (deskProfile && !p.config['permissions.' + deskProfile])
      throw Error('Missing desk read profile')
    if (
      (!deskProfile && p.sandbox !== 'read-only') ||
      p.config['features.shell_tool'] ||
      p.config['features.unified_exec']
    )
      throw Error('An unbrokered native executor is enabled')
    result = {
      thread: { id: threadId },
      cwd,
      modelProvider: 'openai',
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user',
      runtimeWorkspaceRoots: [cwd],
      activePermissionProfile: { id: deskProfile },
      sandbox: {
        type: 'readOnly',
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    }
  }
  if (m.method === 'mcpServerStatus/list')
    result = { data: studio?.enabled ? [{ name: 'cclink_studio', tools: {} }] : [] }
  if (m.method === 'command/exec') {
    const table = process.argv.find((arg) =>
      arg.startsWith('permissions.' + p.permissionProfile + '.filesystem='),
    )
    if (!table || p.sandboxPolicy) throw Error('Missing mandatory native command profile')
    if (p.command.includes('studio-sandbox-check')) {
      const isWorker = p.command.at(-1) === join(p.cwd, '.owner.json')
      if (
        isWorker &&
        ![join(p.cwd, '.owner.json'), join(p.cwd, '调度.md')].every((path) =>
          table.includes(JSON.stringify(path) + ' = "deny"'),
        )
      )
        throw Error('Worker metadata not protected')
      // Negative attestation exercises the actual broker after an allowed editor write.
      result = { exitCode: isWorker ? 1 : 0, stdout: isWorker ? '' : 'studio-isolated', stderr: '' }
    } else {
      if (!deskProfile || p.cwd !== cwd || p.command.at(-1) !== 'ls .')
        throw Error('Unexpected script execution')
      result = { exitCode: 0, stdout: cwd, stderr: '' }
    }
  }
  if (m.method === 'turn/start') {
    const turnId = randomUUID()
    result = { turn: { id: turnId } }
    setTimeout(
      () =>
        turn(p, turnId).catch((e) =>
          send({
            method: 'turn/completed',
            params: {
              threadId,
              turn: { id: turnId, status: 'failed', error: { message: e.message } },
            },
          }),
        ),
      25,
    )
  }
  send({ id: m.id, result })
})
