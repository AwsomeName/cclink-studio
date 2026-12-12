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
let developerInstructions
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
  if (!refused && name === 'owner_command') {
    const output = JSON.parse(result.content[0].text)
    if (output.exitCode !== 0) throw Error(name + ': ' + JSON.stringify(output))
    return output.stdout
  }
  return result.content[0]?.text
}
async function turn(p, turnId) {
  const prompt = p.input.find((v) => v.type === 'text').text
  const ticket = prompt.match(/ticket="([^"]+)"/)?.[1]
  const { project, affair } = JSON.parse(
    readFileSync(process.env.BOT_PERMISSION_SMOKE_FACTS, 'utf8'),
  )
  let reply
  if (!ticket && prompt.includes('FULL_ACCESS_DESK')) {
    // ADR 0055: a full-access Bot runs ordinary shell commands with no card or sandbox.
    const { port } = JSON.parse(readFileSync(process.env.BOT_PERMISSION_SMOKE_FACTS, 'utf8'))
    await call('owner_command', {
      command:
        'mkdir -p 外部 && printf full > 外部/full.txt && cat 外部/full.txt | wc -c > 外部/count.txt',
    })
    await call('owner_command', {
      command: 'curl -sf http://127.0.0.1:' + port + '/ping -o net.txt',
    })
    await call('owner_command', { command: 'cat ../保留.md > 上级.txt' })
    await call('owner_command', { command: 'sleep 52 && printf slept > slept.txt' })
    reply = { result: 'FULL_ACCESS_DESK_OK' }
  } else if (!ticket && prompt.includes('DESK_R2_EXTERNAL')) {
    await call('editor_write', { filePath: '读取前.md', content: 'before' })
    const source = await call('editor_read', { filePath: '外部原稿.md' })
    if (!source.includes('SOURCE_MARKER')) throw Error('Missing file contents')
    await call('editor_write', { filePath: '已同意.md', content: 'approved' })
    await call('editor_write', { filePath: '已拒绝.md', content: 'denied' }, true)
    if (process.platform === 'darwin') await call('owner_command', { command: 'pwd' }, true)
    reply = { result: 'DESK_R2_EXTERNAL_OK' }
  } else if (!ticket && studio.enabled) {
    if (
      process.platform === 'darwin' &&
      !prompt.includes('DESK_START') &&
      !prompt.includes('DESK_PROJECT_RULE')
    )
      throw Error('Missing desk project instructions')
    if (prompt.includes('DESK_START') || prompt.includes('DESK_LATE')) {
      const start = prompt.includes('DESK_START')
      if (studio.enabled_tools.includes('owner_command') === start)
        throw Error('Wrong command visibility')
      if (
        start &&
        (developerInstructions.includes('owner_command') ||
          !developerInstructions.includes('命令已停用'))
      )
        throw Error('Unavailable command still advertised')
      for (let i = 0; i < 2; i++) {
        const reason = await call(
          'owner_command',
          { command: i === 0 ? 'ls .' : 'sh denied.sh' },
          true,
        )
        if (!reason.includes('macOS 未能加载') || reason.includes('invalid-policy'))
          throw Error('Bad launcher diagnostic: ' + reason)
      }
      const response = await fetch(studio.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
      const { result } = await response.json()
      if (result.tools.some((t) => t.name === 'owner_command'))
        throw Error('Disabled command in tools/list')
      if (start) await call('editor_write', { filePath: '文件工具状态.md', content: 'available' })
      reply = { result: start ? 'DESK_START_OK' : 'DESK_LATE_OK' }
    } else if (prompt.includes('DESK_UNVERIFIED') && !prompt.includes('DESK_ASK')) {
      await call('owner_command', { command: 'sh approved.sh' })
      await call('owner_command', { command: 'sh denied.sh' }, true)
      reply = { result: 'DESK_UNVERIFIED_OK' }
    } else {
      const ask = prompt.includes('DESK_ASK')
      await call(
        'owner_command',
        { command: ask && process.platform === 'darwin' ? 'sh denied.sh' : 'ls .' },
        ask,
      )
      await call(
        'editor_write',
        { filePath: '主聊天.md', content: ask ? 'must not overwrite' : 'desk write verified' },
        ask,
      )
      if (process.platform === 'darwin' && !ask) {
        await call('editor_write', {
          filePath: 'desk.js',
          content:
            "const fs = require('fs'); const p = " +
            JSON.stringify(join(affair, 'shell.txt')) +
            "; if (fs.readFileSync(p,'utf8') !== 'shell') throw Error('read'); " +
            "try { fs.appendFileSync(p,'bad'); throw Error('write allowed') } catch(e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e }; fs.writeFileSync('desk.txt','desk')",
        })
        await call('owner_command', { command: 'node desk.js' })
      }
      await call('owner_command', { command: 'cat ../保留.md' }, true)
      reply = { result: ask ? 'DESK_ASK_OK' : 'DESK_FULL_OK' }
    }
  } else if (
    ticket &&
    prompt.includes('R2_WORKER') &&
    studio.enabled_tools.includes('editor_write')
  ) {
    const source = await call('owner_command', { command: 'cat worker-input.md' })
    if (!source.includes('WORKER_MARKER')) throw Error('Missing worker input')
    await call('editor_write', { filePath: 'worker-first.md', content: 'approved' })
    await call('editor_write', { filePath: 'worker-next.md', content: 'denied' }, true)
    reply = { files: [] }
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
    const native = process.platform === 'darwin'
    await call('owner_command', { command: 'pwd' }, !native)
    await call('editor_write', { filePath: 'report.sh', content: 'printf shell > shell.txt' })
    await call('owner_command', { command: 'sh report.sh' }, !native)
    if (native) {
      await call('editor_write', { filePath: 'error.sh', content: 'exit 7' })
      const reason = await call('owner_command', { command: 'sh error.sh' }, true)
      if (!reason.includes('退出码 7')) throw Error('Missing command error: ' + reason)
      await call('editor_write', {
        filePath: 'report.js',
        content:
          "require('fs').writeFileSync(" +
          JSON.stringify(join(project, '授权', 'node.txt')) +
          ",'node')",
      })
      await call('owner_command', { command: 'node report.js' })
      await call('editor_write', {
        filePath: 'report.py',
        content: 'open("python.txt","w").write("python")',
      })
      await call('owner_command', { command: 'python report.py' })
    }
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
    developerInstructions = p.developerInstructions
    if (
      deskProfile &&
      process.platform === 'darwin' &&
      (p.config.default_permissions !== ':read-only' || p.config.project_doc_max_bytes !== 0)
    )
      throw Error('Desk cannot start with its named profile inside the credential guard')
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
    if (process.platform === 'darwin') throw Error('Bot command reached the nested endpoint')
    const table = process.argv.find((arg) =>
      arg.startsWith('permissions.' + p.permissionProfile + '.filesystem='),
    )
    if (!table || p.sandboxPolicy) throw Error('Missing mandatory native command profile')
    if (p.command.includes('studio-sandbox-check')) {
      const isWorker = p.command.includes(join(p.cwd, '.owner.json'))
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
