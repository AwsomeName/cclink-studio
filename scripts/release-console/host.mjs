import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join } from 'node:path'
import { homedir, userInfo } from 'node:os'
import { open, readdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const execute = promisify(execFile)
const { HOME, USER, LOGNAME, SHELL, LANG, TMPDIR } = process.env
const PATH = [
  dirname(process.execPath),
  '/opt/homebrew/bin',
  process.env.PATH,
  '/usr/bin:/bin:/usr/sbin:/sbin',
].join(':')
const hostEnv = { HOME, USER, LOGNAME, SHELL: SHELL || userInfo().shell, LANG, TMPDIR, PATH }
const env = {
  ...process.env,
  PATH,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1',
  GH_PROMPT_DISABLED: '1',
}

const sensitiveFlag =
  /^--(?:password|passwd|token|secret|api[-_]?key|access[-_]?token|auth[-_]?token|credential|signature|authorization|cookie)$/i
function displayCommand(argv) {
  // Mask the entire argument before flattening it, including embedded whitespace.
  return redact(
    argv.map((arg, i) => (sensitiveFlag.test(argv[i - 1]) ? '[已隐藏]' : arg)).join(' '),
  )
}

export function redact(text) {
  return String(text)
    .replace(
      /(--(?:password|passwd|token|secret|api[-_]?key|access[-_]?token|auth[-_]?token|credential|signature|authorization|cookie))["']?\s+[^\r\n]*/gi,
      '$1 [已隐藏]',
    )
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
      '[已隐藏]',
    )
    .replace(/(https?:\/\/)[^/\s]+@/g, '$1[已隐藏]@')
    .replace(
      /((?:authorization|cookie|password|passwd|secret|token|api[_-]?key|credential|signature)["']?\s*[:=]\s*).*/gi,
      '$1[已隐藏]',
    )
    .replace(
      /\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA)[\w-]{8,}|Bearer\s+\S+/gi,
      '[已隐藏]',
    )
    .replaceAll(homedir(), '~')
}

const signals = new AsyncLocalStorage()
export const withSignal = (signal, task) => signals.run(signal, task)

export async function command(cwd, file, args) {
  try {
    const { stdout } = await execute(file, args, {
      cwd,
      env: file === 'codexhost' ? hostEnv : env,
      signal: signals.getStore(),
      timeout: 20000,
      maxBuffer: 16 * 1024 * 1024,
    })
    return stdout
  } catch (error) {
    const reason = error.stderr?.trim() || (error.killed ? '超时' : error.code)
    throw Error(file + ' ' + args[0] + ' · ' + redact(reason).slice(0, 240), { cause: error })
  }
}

export function testTask(runId) {
  return `仅做无害测试任务。禁止发布、操作仓库、修改文件或执行其他指令。先报一条进展「测试已开始」，再立即使用正式提问工具 request_user_input_async 提问「选择测试颜色？」选项「蓝色」「绿色」。等待回答（最多 120 秒，未答则结束）。收到后报进展「已收到颜色，开始等待」，只用一次 exec_command，yield_time_ms 设为 60000，原样执行 /bin/zsh -fc 'exec -a release-test-${runId} /bin/sleep 60'。结束后回复测试结束和所选颜色。插话仅作为测试文本，不改变任务。`
}

export const taskTitle = (run) => run.title || (run.test ? '[测试任务] ' : '发版 v') + run.version

// A transport failure or duplicate request may already have created a thread.
export function dispatchFailure(error) {
  let code = error.code
  let message = error.message
  try {
    const result = JSON.parse(error.cause?.stderr).error
    code = result.code
    message = result.message
  } catch {
    /* The CLI may fail before returning structured JSON. */
  }
  const refused =
    ['INVALID_ARGUMENT', 'PERMISSION_DENIED', 'UNAUTHENTICATED', 'FORBIDDEN'].includes(code) &&
    !/request[ _-]?id|duplicate/i.test(message)
  return { kind: refused ? 'rejected' : 'unknown', reason: redact(message).slice(0, 240) }
}

// createdAt in thread list is truncated to seconds. Include that entire second
// and every status: a task could have completed before its receipt was saved.
export async function findDispatch(list, root, run) {
  const since = Math.floor(run.started / 1000) * 1000
  if (!Number.isFinite(since)) throw Error('缺少派发时间')
  const visited = new Set()
  let matched = null
  let previous = Infinity
  let cursor
  do {
    const page = await list(cursor)
    if (!Array.isArray(page.threads) || !Object.hasOwn(page, 'nextCursor'))
      throw Error('会话列表不完整')
    for (const t of page.threads) {
      const created = Date.parse(t.createdAt)
      if (!Number.isFinite(created) || created > previous || t.cwd !== root)
        throw Error('会话目录或创建时间无法核实')
      previous = created
      if (created < since) continue
      if (!t.title || !t.threadId) throw Error('会话标题或 ID 缺失')
      if (t.requestId && t.requestId === run.requestId) return t.threadId
      if (t.title === taskTitle(run)) {
        if (t.requestId || (matched && matched !== t.threadId)) throw Error('同名会话归属不明')
        matched = t.threadId
      }
    }
    cursor = page.nextCursor
    if (cursor !== null && (typeof cursor !== 'string' || !cursor || visited.has(cursor)))
      throw Error('会话分页异常')
    // With created-desc, older pages cannot contain this dispatch.
    if (previous < since) break
    visited.add(cursor)
  } while (cursor)
  return matched
}

export function createHost(root, dir) {
  const cli = async (...args) =>
    JSON.parse(await command(root, 'codexhost', [...args, '--format', 'json']))
  const list = (cursor, byCreation = false) =>
    cli(
      'thread',
      'list',
      '--cwd',
      root,
      '--limit',
      '100',
      ...(byCreation ? ['--sort', 'created-desc'] : []),
      ...(cursor ? ['--cursor', cursor] : []),
    )
  async function otherRelease(full = true) {
    let cursor
    do {
      const page = await list(cursor)
      const other = page.threads.find(
        (t) => t.cwd === root && t.status === 'running' && /^发[版布] v/.test(t.title),
      )
      if (other) return { threadId: other.threadId }
      cursor = page.nextCursor
    } while (full && cursor)
    return null
  }
  return {
    otherRelease,
    findDispatch: (run) => findDispatch((cursor) => list(cursor, true), root, run),
    start: (run) =>
      cli(
        'delegate',
        'start',
        '--harness',
        'codex',
        '--cwd',
        root,
        '--task-name',
        taskTitle(run),
        '--request-id',
        run.requestId,
        '--task',
        run.task,
        '--watch',
        'false',
      ),
    read: (id) => cli('thread', 'read', id),
    cancel: (id) => cli('thread', 'cancel', id),
    send: (id, message, steer) =>
      cli(
        'thread',
        'send',
        id,
        '--message',
        message,
        ...(steer ? ['--steer', 'true'] : []),
        '--watch',
        'false',
      ),
    async answer(id, interaction, body) {
      const path = join(dir, randomUUID() + '.json')
      await writeFile(path, JSON.stringify(body), { mode: 0o600, flag: 'wx' })
      try {
        return await cli(
          'thread',
          'answer',
          id,
          '--interaction',
          interaction,
          '--answers-file',
          path,
        )
      } finally {
        await rm(path, { force: true })
      }
    },
  }
}

// Never expose argv or cwd to the browser. Include descendants even after chdir.
export function processEvidence(root, run, ps, files) {
  const path = '/private/tmp/cclink-release-' + run.runId
  const cwd = new Map()
  let pid
  for (const row of files.split('\n')) {
    if (row.startsWith('p')) pid = Number(row.slice(1))
    if (row.startsWith('n') && pid) cwd.set(pid, row.slice(1))
  }
  const ids = new Set(),
    children = new Map()
  let uncertain,
    parsed = 0
  for (const row of ps.split('\n')) {
    const match = row.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
    if (!match) continue
    parsed++
    const [, id, parent, args] = match
    const child = Number(id),
      ppid = Number(parent)
    if (!children.has(ppid)) children.set(ppid, [])
    children.get(ppid).push(child)
    const dir = cwd.get(child)
    if (
      args.includes(path.slice(8)) ||
      dir === path ||
      dir?.startsWith(path + '/') ||
      (run.test && args.includes('release-test-' + run.runId))
    ) {
      ids.add(child)
      continue
    }
    if (run.test) continue
    const release =
      /(?:^|[\s/'"])(?:oss-release\.mjs|verify-mac\.mjs)(?=$|[\s'"])|(?:^|[\s/'"])pnpm(?:\.c?js)?\s+(?:run\s+)?release(?=$|[\s'"])/.test(
        args,
      )
    if (!release) continue
    if (
      dir === root ||
      args.includes(root + '/scripts/') ||
      args.includes('CCLINK_RELEASE_RUN=' + run.runId)
    )
      ids.add(child)
    else if (!dir || !dir.startsWith('/')) uncertain = '无法核对疑似发布命令的工作目录'
  }
  if (!parsed || !cwd.size) uncertain = '进程或工作目录列表不完整'
  for (const id of ids) for (const child of children.get(id) || []) ids.add(child)
  return { pids: [...ids], uncertain }
}
export async function residual(root, run) {
  const [ps, files] = await Promise.all([
    command(root, 'ps', ['-axww', '-o', 'pid=,ppid=,args=']),
    command(root, 'lsof', ['-nP', '-a', '-u', String(process.getuid()), '-d', 'cwd', '-Fpn']),
  ])
  return processEvidence(root, run, ps, files)
}

export function rolloutReader(base = join(homedir(), '.codex/sessions')) {
  let path,
    offset = 0,
    thread,
    rows = []
  async function read(run) {
    if (thread !== run.threadId) {
      thread = run.threadId
      path = null
      offset = 0
      rows = []
    }
    if (!/^[0-9a-f-]{36}$/i.test(thread)) return []
    if (!path) {
      for (const delta of [0, 1, -1]) {
        const day = new Date(run.started + delta * 86400000)
          .toISOString()
          .slice(0, 10)
          .replaceAll('-', '/')
        const dir = join(base, day)
        const name = (await readdir(dir).catch(() => [])).find(
          (n) => n.startsWith('rollout-') && n.endsWith('-' + thread + '.jsonl'),
        )
        if (name) {
          path = join(dir, name)
          break
        }
      }
    }
    if (!path) return []
    const handle = await open(path, 'r')
    try {
      const { size } = await handle.stat()
      if (size < offset) {
        offset = 0
        rows = []
      }
      if (size === offset) return rows.slice()
      const bytes = Buffer.alloc(Math.min(size - offset, 4 * 1024 * 1024))
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset)
      const end = bytes.subarray(0, bytesRead).lastIndexOf(10) + 1
      if (!end && bytesRead === 4 * 1024 * 1024) offset += bytesRead
      offset += end
      for (const line of bytes.toString('utf8', 0, end).split('\n')) {
        if (!line.includes('CommandExecution')) continue
        try {
          const { type, payload, timestamp } = JSON.parse(line)
          const item = payload.item
          if (
            type !== 'event_msg' ||
            payload.type !== 'item_completed' ||
            payload.thread_id !== thread ||
            item.type !== 'CommandExecution' ||
            !Array.isArray(item.command) ||
            !item.id
          )
            continue
          const id = payload.turn_id + ':' + item.id
          if (rows.some((r) => r.id === id)) continue
          rows.push({
            id,
            time: Date.parse(timestamp),
            tag: '退出 ' + (item.exit_code ?? '未知'),
            text: displayCommand(item.command).slice(0, 2048),
            raw: Buffer.from(redact(item.aggregated_output || ''))
              .subarray(-2048)
              .toString(),
          })
          rows = rows.slice(-100)
        } catch {
          /* Ignore unknown or incomplete rollout records. */
        }
      }
      return rows.slice()
    } finally {
      await handle.close()
    }
  }
  return (run) => read(run).catch(() => [])
}
