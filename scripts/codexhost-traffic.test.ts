// Explicit loopback benchmark, outside the regular unit suite. Only counters leave the fixture.
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import {
  CodexHostSessionError,
  CodexHostSessionService,
} from '../src/main/codexhost/codexhost-session-service'
import { CodexHostSessionNotifications } from '../src/main/codexhost/codexhost-session-notifications'
import { CodexHostSessionStore } from '../src/main/codexhost/codexhost-session-store'
import { projectSession, sessionKey } from '../src/main/codexhost/codexhost-session-key'
import {
  startCodexHostSessionSync,
  useCodexHostSessionStore as ui,
} from '../src/renderer/src/features/codexhost-workspace/codexhost-session-store'
import { useWorkspaceStore } from '../src/renderer/src/stores/workspace-store'
import { useOpenProjectsStore } from '../src/renderer/src/stores/open-projects-store'
import type { CodexHostSessionChangedEvent } from '../src/shared/codexhost-session'
import type { RemoteWorkspaceRef } from '../src/shared/workspace-ref'

const hash = (value: string) => createHash('sha256').update(value).digest('base64url').slice(0, 32)
const machine = '71eeaf05-7049-4605-9964-009a675e1d13'
const identity = { hostname: 'fixture', nodeId: 'fixture-node' }
const state = ui.getState
let notify: (event: CodexHostSessionChangedEvent) => void
async function until(check: () => boolean) {
  const limit = performance.now() + 5000
  while (!check()) {
    if (performance.now() > limit) throw Error('Projection timeout')
    await delay(2)
  }
}

async function scenario(name: string) {
  const stats = new Map<string, { count: number; up: number; down: number; duplicate: number }>()
  const seen = new Set<string>()
  function metric(type: string) {
    if (!stats.has(type)) stats.set(type, { count: 0, up: 0, down: 0, duplicate: 0 })
    return stats.get(type)!
  }
  function measure(type: string, body: string, reply: unknown, units: unknown[]) {
    const row = metric(type)
    row.count++
    row.up += Buffer.byteLength(body)
    const wire = JSON.stringify(reply)
    row.down += Buffer.byteLength(wire)
    for (const unit of units) {
      const json = JSON.stringify(unit)
      const key = hash(json)
      if (seen.has(key)) row.duplicate += Buffer.byteLength(json)
      seen.add(key)
    }
    return wire
  }
  const refs: RemoteWorkspaceRef[] = Array.from({ length: name === 'multi' ? 4 : 1 }, (_, i) => ({
    kind: 'remote',
    transport: 'codexhost',
    endpointId: machine,
    path: '/fixture' + i,
    workspaceId: 'p' + i,
  }))
  const threads = refs.flatMap((ref, i) =>
    Array.from({ length: name === 'multi' ? 4 : 1 }, (_, j) => ({
      id: 't' + i + j,
      cwd: ref.path,
      name: 'test',
      createdAt: 1,
      updatedAt: 100 - j,
      status: { type: 'active' },
    })),
  )
  const target = threads[0]!
  const key = sessionKey({ machineId: machine, workspacePath: target.cwd, id: target.id })
  let stream: ServerResponse
  let epoch = 'one'
  let step = 0
  let sequence = 0
  let ended = name === 'idle'
  const legacy = name === 'legacy'
  function event(value: object) {
    const line = JSON.stringify({ ...value, cursor: { epoch, sequence: ++sequence } }) + '\n'
    metric('events').down += Buffer.byteLength(line)
    stream.write(line)
  }
  function turn(thread: string, n: number) {
    const live = n === 0 && !ended
    const id = thread + '-' + n
    const items: object[] = [
      {
        id: id + 'u',
        type: 'userMessage',
        content: [
          { type: 'text', text: 'q' + n },
          ...(name === 'image' && n === 1
            ? [{ type: 'image', url: 'data:image/png;base64,' + 'A'.repeat(1024 * 1024) }]
            : []),
        ],
      },
    ]
    if (name === 'tool' && n < 5)
      for (let j = 0; j < 8; j++)
        items.push({
          id: id + 'c' + j,
          type: 'commandExecution',
          status: 'completed',
          command: 'test',
          aggregatedOutput: 'x'.repeat(48 * 1024),
        })
    items.push({
      id: id + 'a',
      type: 'agentMessage',
      text: n === 0 ? 'v' + step : 'a'.repeat(n < 5 ? 32 * 1024 : 1024),
    })
    return { id, startedAt: 100 - n, status: live ? 'inProgress' : 'completed', items }
  }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const { method, params, threadId, knownTurns } = JSON.parse(body || '{}')
    const json = (type: string, reply: unknown, units: unknown[] = [reply]) =>
      res.end(measure(type, body, reply, units))
    if (req.url?.endsWith('/manifest'))
      return json('manifest', { ...identity, version: legacy ? '0.41.0' : '0.55.0' })
    if (req.url?.includes('/events')) {
      stream = res
      metric('events').count++
      res.writeHead(200, { 'content-type': 'application/x-ndjson' })
      event({ type: 'hello', reset: epoch !== 'one' })
      return
    }
    const thread = threads.find((t) => t.id === (threadId ?? params?.threadId))
    if (method === 'thread/list') {
      const data = threads.filter((t) => t.cwd === params.cwd)
      return json(method, { result: { data, nextCursor: null } }, data)
    }
    if (method === 'thread/read') return json(method, { result: { thread } })
    if (method === 'thread/turns/list') {
      const start = Number(params.cursor)
      const data = Array.from({ length: Math.min(params.limit, 25 - start) }, (_, i) =>
        turn(params.threadId, start + i),
      )
      const nextCursor = start + data.length < 25 ? String(start + data.length) : null
      return json(
        method,
        { result: { data, nextCursor } },
        data.flatMap((t) => t.items),
      )
    }
    if (req.url?.endsWith('/snapshot')) {
      if (legacy && knownTurns) return res.writeHead(400).end()
      const data = Array.from({ length: 5 }, (_, n) => {
        const row = turn(threadId, n)
        if (!knownTurns || row.status === 'inProgress') return row
        const fingerprint = hash(epoch + JSON.stringify(row))
        return knownTurns.some(
          (k: { id: string; fingerprint: string }) =>
            k.id === row.id && k.fingerprint === fingerprint,
        )
          ? { id: row.id, status: row.status, unchanged: true, items: [], fingerprint }
          : { ...row, fingerprint }
      })
      return json(
        'snapshot',
        {
          result: {
            thread,
            cursor: { epoch, sequence },
            activeTurnId: ended ? null : data[0]!.id,
            interactions: [],
            turnsPage: { data, nextCursor: '5' },
          },
        },
        data.flatMap((t) => t.items),
      )
    }
    if (method === 'codexhost/harness/plugins/list' || method === 'codexhost/thread/inspect')
      return json(method, { result: { plugins: [] } })
    res.writeHead(400).end()
  })
  const root = await mkdtemp(join(tmpdir(), 'studio-traffic-'))
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Fixture unavailable')
    const connection = {
      id: machine,
      origin: 'http://127.0.0.1:' + address.port,
      remoteNodeId: identity.nodeId,
      token: randomUUID(),
      name: 'Fixture',
      addedAt: 1,
    }
    const store = new CodexHostSessionStore(root)
    store.upsert({
      id: target.id,
      machineId: machine,
      workspacePath: target.cwd,
      title: 'test',
      createdAt: 1,
      updatedAt: 1,
      harness: 'codex',
    })
    const service = new CodexHostSessionService({
      notifications: new CodexHostSessionNotifications({ send: () => '', fullAccess: () => false }),
      store,
      connections: { list: () => [], get: () => connection },
      random: () => 0.5,
      emit: (event) => notify(service.projectEvent(event)),
    })
    vi.stubGlobal('window', {
      cclinkStudio: {
        codexHostWorkspace: {
          watch: () => {},
          onSessionChanged: (cb: typeof notify) => {
            notify = cb
          },
          listSessions: async ({ ref }: { ref: RemoteWorkspaceRef }) => {
            const list = await service.listWorkspace(ref)
            return {
              success: true,
              value: { ...list, sessions: list.sessions.map(projectSession) },
            }
          },
          readSession: async ({ sessionId, recent }: { sessionId: string; recent?: boolean }) => {
            try {
              const view = await service.readSession(sessionId, !recent)
              return { success: true, value: { ...view, session: projectSession(view.session) } }
            } catch (error) {
              if (!(error instanceof CodexHostSessionError)) throw error
              return { success: false, error: { code: error.code, message: error.message } }
            }
          },
        },
      },
    })
    try {
      // The measured conversation is foreground. Background deltas are intentionally throttled.
      useWorkspaceStore.setState({ activeWorkspaceRef: refs[0]! })
      startCodexHostSessionSync()
      useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: refs })
      const start = performance.now()
      service.watch([machine], refs)
      await until(() => state().links[machine] === 'online')
      await Promise.all(refs.map((ref) => state().loadWorkspace(ref)))
      const firstMs = performance.now() - start
      expect(state().views[key]?.turns.length).toBe(25)
      await until(() => Object.keys(state().activities).length === threads.length)
      await delay(300)
      const times: number[] = []
      if (name === 'idle') await delay(61_000)
      else
        for (let i = 1; i <= 12; i++) {
          const begin = performance.now()
          step = i
          ended = i === 12
          if (name === 'reconnect' && i === 6) {
            epoch = 'two'
            stream!.end()
          } else {
            for (const t of threads)
              event({
                type: 'changed',
                threadId: t.id,
                method: ended ? 'turn/completed' : 'item/agentMessage/delta',
              })
          }
          await until(() => {
            const item = state().views[key]?.turns.at(-1)?.items.at(-1)
            return item?.kind === 'assistant' && item.text === 'v' + i
          })
          times.push(performance.now() - begin)
          await delay(Math.max(0, 250 - times.at(-1)!))
        }
      await delay(1200)
      const view = state().views[key]!
      expect(view.turns.at(-1)?.state).toBe('completed')
      expect(view.turns.length).toBe(name === 'reconnect' ? 5 : 25)
      expect(view.turns.every((t) => t.items.length >= 2)).toBe(true)
      if (name === 'image') expect(view.turns.at(-2)?.items[0]).toMatchObject({ images: 1 })
      if (name === 'reconnect') {
        expect(view.epoch).toBe('two')
        expect(view.historyIncomplete).toBe(true)
        await state().loadSession(key)
        expect(state().views[key]?.turns.length).toBe(25)
      }
      times.sort((a, b) => a - b)
      console.log(
        JSON.stringify({
          name,
          firstMs: Math.round(firstMs),
          medianMs: Math.round(times[Math.floor(times.length / 2)] ?? 0),
          maxMs: Math.round(times.at(-1) ?? 0),
          stats: Object.fromEntries(stats),
        }),
      )
    } finally {
      service.dispose()
      useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [] })
      useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
      ui.setState(ui.getInitialState(), true)
      vi.unstubAllGlobals()
    }
  } finally {
    server.closeAllConnections()
    server.close()
    await rm(root, { recursive: true, force: true })
  }
}
it.each(['long', 'tool', 'multi', 'reconnect', 'image', 'legacy', 'idle'])('%s', scenario)
