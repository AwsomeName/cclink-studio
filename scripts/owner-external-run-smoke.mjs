#!/usr/bin/env node
// Owner slice 1 · P0 (docs/features/owner-slice-1-development-plan.md): a run started by the main
// process must show up in the renderer's conversation record, for each local runtime.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/owner-external-run-smoke.mjs
// Needs a signed-in Codex and/or Claude Code; a runtime that is not ready is reported, not hidden.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-external-run-')
const s = await makeHome(root, 'p0')
const results = []
const find = (node, id) => {
  if (!node || typeof node !== 'object') return null
  if (node.id === id && Array.isArray(node.messages)) return node
  for (const value of Object.values(node)) {
    const hit = find(value, id)
    if (hit) return hit
  }
  return null
}
const textOf = (m) =>
  (m.rawText ?? (m.content ?? []).map((b) => b.text ?? '').join('')).slice(0, 200)
// The renderer persists conversation records through the workspace state service; reading the
// file proves the record exists outside renderer memory, not just on screen.
async function persisted(id, runId, deadline = Date.now() + 180000) {
  let last = null
  while (Date.now() < deadline) {
    const raw = await readFile(join(s.profile, 'workspace-state.json'), 'utf8').catch(() => '')
    const c = raw ? find(JSON.parse(raw), id) : null
    if (c) {
      last = {
        title: c.title,
        runStatus: c.runStatus,
        lastRunId: c.lastRunId,
        messages: c.messages.map((m) => ({ role: m.role, text: textOf(m) })),
      }
      if (
        c.lastRunId === runId &&
        c.runStatus &&
        c.runStatus !== 'running' &&
        c.runStatus !== 'starting'
      )
        return last
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  return { error: 'timeout', last }
}
try {
  const page = await s.launch({ CCLINK_STUDIO_SMOKE_HOOKS: '1' })
  const runtimes = (process.env.OWNER_P0_RUNTIMES ?? 'codex,claude-code').split(',')
  for (const kind of runtimes) {
    const conversationId = 'owner-p0-' + kind + '-' + Date.now()
    const started = await s.app.evaluate(
      async (_electron, input) => {
        const hooks = globalThis.__cclinkSmoke
        if (!hooks) return { error: 'smoke hooks missing' }
        try {
          const { runId } = await hooks.agentBridge.startStudioRun({
            conversationId: input.conversationId,
            title: 'P0 验证 · ' + input.kind,
            text: '这是 Studio 主进程发起的连通性检查。请只回复两个字：收到',
            origin: 'owner',
            context: {
              runtimeBinding: { kind: input.kind },
              disableBuiltinTools: true,
              allowedTools: [],
            },
          })
          return { runId }
        } catch (error) {
          return { error: String(error?.message ?? error) }
        }
      },
      { conversationId, kind },
    )
    if (started.error) {
      results.push({ kind, ok: false, reason: 'start: ' + started.error })
      console.log('✗ ' + kind + ' 未能开始：' + started.error)
      continue
    }
    const outcome = await persisted(conversationId, started.runId)
    const ok =
      !outcome.error &&
      outcome.runStatus === 'completed' &&
      outcome.messages.some((m) => m.role === 'user' && m.text.includes('〔Owner 派工〕')) &&
      outcome.messages.some((m) => m.role === 'assistant' && m.text.includes('收到'))
    results.push({ kind, ok, runId: started.runId, ...outcome })
    console.log((ok ? '✓ ' : '✗ ') + kind + ' ' + JSON.stringify(outcome).slice(0, 600))
  }
  await page.screenshot({ path: join(root, 'p0-final.png') })
  await s.close()
} catch (e) {
  await s.fail(e)
}
console.log(JSON.stringify(results, null, 2))
if (!results.length || results.some((r) => !r.ok)) process.exitCode = 1
