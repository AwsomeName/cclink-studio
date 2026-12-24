// Optional attachment regression. Uses a fresh read-only Codex Thread and two real model calls.
// Only generated, non-secret bytes are submitted. Never pass credentials as an attachment.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
export async function checkAttachments(root, cwd, origin, token, draft) {
  const post = async (path, body, type = 'application/octet-stream') => {
    const res = await fetch(origin + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'content-type': type },
      body,
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
    })
    const json = await res.json().catch(() => ({}))
    if (!path.endsWith('snapshot'))
      console.log(path.split('?')[0], res.status, json.ok, json.error?.code)
    return json
  }
  const rpc = async (method, params) =>
    (await post('/api/ch/v1/rpc', JSON.stringify({ method, params }), 'application/json')).result
  const { thread } = await rpc('thread/start', {
    cwd,
    permissions: ':read-only',
    approvalPolicy: 'on-request',
  })
  const threadId = thread.id
  async function terminalTest(phase) {
    const id = randomUUID()
    const web = async (method, args) => {
      const body = await post(
        '/api/' + method,
        JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
        'application/json',
      )
      console.log(
        phase,
        method,
        body.result?.ok,
        body.result?.error?.code,
        body.result?.value?.state,
      )
      return body.result
    }
    const c = await web('terminal/create', {
      agentId: threadId,
      request: { id, cols: 80, rows: 24 },
    })
    if (phase === 'empty thread') assert.equal(c?.error?.code, 'gateway/lookup-not-found')
    // A completed CH turn did not consistently give the Web terminal a session row.
    // Preserve both observations. The clone test requires a separate, working Web draft.
    else if (!c?.ok) assert.equal(c?.error?.code, 'gateway/lookup-not-found')
    if (c?.ok) {
      try {
        assert(c.value?.cwd === cwd && c.value?.id === id)
      } finally {
        assert((await web('terminal/close', { agentId: threadId, id })).ok)
      }
    }
  }
  await terminalTest('empty thread')
  const scope = randomUUID()
  const bytes = randomBytes(65536)
  const upload = (t) =>
    post('/api/peer/v1/uploads?' + new URLSearchParams({ ...t, name: 'probe.bin' }), bytes)
  const before = await upload({ threadId })
  assert.equal(before.error?.code, 'session/not-found')
  assert(
    (
      await post(
        '/api/peer/v1/uploads?' + new URLSearchParams({ threadId: draft, name: 'draft.bin' }),
        randomBytes(2048),
      )
    ).ok,
  )
  const staged = await upload({ scope })
  assert(staged.ok)
  console.log(Object.keys(staged.value.file))
  const { receiptId } = staged.value
  const prompt = async () =>
    post(
      '/api/peer/v1/prompt',
      JSON.stringify({
        threadId,
        scope,
        requestId: randomUUID(),
        content: [
          {
            type: 'text',
            text: '隔离验证，请勿读取文件、不要调用工具，仅回复收到的附件的文件名。',
          },
          { type: 'file', receiptId },
        ],
      }),
      'application/json',
    )
  const check = async () => {
    let match = false
    for (const name of await readdir(join(root, 'host', 'web', 'attachments', 'files'), {
      recursive: true,
    })) {
      const path = join(root, 'host', 'web', 'attachments', 'files', name)
      const stat = await lstat(path).catch(() => null)
      if (stat?.isFile() && stat.size === bytes.length && (await readFile(path)).equals(bytes))
        match = true
    }
    assert(match)
    assert.deepEqual(await readdir(cwd), [])
    console.log('File intact in Host attachment directory. Project empty.')
  }
  await check()
  let pId
  const wait = async (id) => {
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 1000))
      const snap = (
        await post(
          '/api/ch/v1/snapshot',
          JSON.stringify({ threadId, truncateToolOutput: true }),
          'application/json',
        )
      ).result
      const t = snap?.turnsPage?.data?.find((t) => t.id === id)
      if (t && t.status !== 'inProgress') {
        assert.equal(t.status, 'completed')
        if (id === pId) {
          assert(JSON.stringify(t).includes('attachments/files/'))
          assert(t.items.some((x) => x.type === 'agentMessage' && x.text.includes('probe.bin')))
        }
        console.log(
          'turn',
          t.status,
          'items',
          t.items.map((x) => x.type),
          'name visible',
          JSON.stringify(t).includes('probe.bin'),
          'path visible',
          JSON.stringify(t).includes('attachments/files/'),
          'name in answer',
          t.items.some((x) => x.type === 'agentMessage' && x.text.includes('probe.bin')),
        )
        return
      }
    }
    throw Error('timeout')
  }
  if (!before.ok) {
    const t = await rpc('turn/start', {
      threadId,
      clientUserMessageId: randomUUID(),
      input: [{ type: 'text', text: '隔离验证。只回复 OK，禁止使用工具。', text_elements: [] }],
    })
    await wait(t.turn.id)
    await terminalTest('after turn')
    console.log('upload after materialized')
    const later = await post(
      '/api/peer/v1/uploads?' + new URLSearchParams({ threadId, name: 'separate.bin' }),
      randomBytes(2048),
    )
    if (!later.ok) assert.equal(later.error?.code, 'session/not-found')
  }
  console.log('bind via prompt')
  const p = await prompt()
  assert(p.ok && p.value?.turnId)
  pId = p.value.turnId
  await wait(pId)
  assert.equal((await prompt()).error?.code, 'session/attachment-invalid')
  await check()
}
