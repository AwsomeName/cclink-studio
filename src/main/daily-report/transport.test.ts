import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { it, expect, vi } from 'vitest'
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gunzipSync } from 'node:zlib'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import {
  nodePath,
  payload,
  sendPart,
  verifyChunk,
  uploadTerminal,
  uploadCache,
  cleanupCache,
} from './transport'
import { remoteReport } from './remote'
const terminal = vi.hoisted(() => ({
  output: (_: string) => {},
  write: vi.fn(),
  dispose: vi.fn(),
  terminate: vi.fn(async () => {}),
}))
vi.mock('../terminal/terminal-codexhost-execution-adapter', () => ({
  CodexHostTerminalExecutionAdapter: class {
    onEvent(cb: (event: unknown) => void) {
      terminal.output = (data) => cb({ kind: 'output', data })
      return () => {}
    }
    async start() {
      return { status: 'running' }
    }
    write = terminal.write
    dispose = terminal.dispose
    terminate = terminal.terminate
  },
}))
const ref = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'host',
  path: '/project',
  workspaceId: 'repo',
} as RemoteWorkspaceRef
const config = {
  version: 1 as const,
  repo: 'private/destination',
  projectId: 'secret-project',
  enabled: true,
}
const job = { action: 'bind' as const, config }
const signal = new AbortController().signal
it('accepts a complete token in prose and retries only the corrupt part', async () => {
  const part = payload(job).chunks(2400)[1]
  const reply = '好的，已执行。\n' + part.ack + '\n完成。'
  expect(verifyChunk(reply, part.ack)).toBe(true)
  expect(verifyChunk(part.ack + '0', part.ack)).toBe(false)
  const send = vi.fn().mockResolvedValueOnce('OK 1 wrong').mockResolvedValueOnce(reply)
  await sendPart(part, send)
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1])
  expect(send).toHaveBeenCalledTimes(2)
})
it('ignores terminal echo and waits for the delayed nonce before short commands', async () => {
  const pack = payload(job)
  const parts = pack.chunks(420)
  let probes = 0
  let ready = false,
    index = 0
  terminal.write.mockImplementation(async ({ data }: { data: string }) => {
    expect(Buffer.byteLength(data)).toBeLessThan(900)
    if (data.includes('CCLINK_READY')) {
      probes++
      terminal.output(data)
      const nonce = data.match(/[a-f0-9]{32}/)![0]
      setTimeout(() => {
        ready = true
        terminal.output('__CCLINK_READY_' + nonce + '__')
      }, 5000)
    } else {
      expect(ready).toBe(true)
      expect(data).toBe(parts[index].command + '\r')
      terminal.output(parts[index++].ack)
    }
  })
  expect(await uploadTerminal({} as CclinkStudioRuntimeState, ref, pack, signal)).toBe(parts.length)
  expect(probes).toBe(1)
  expect(index).toBe(parts.length)
}, 12000)
it('cleans a broken terminal and switches to a fresh directory for session delivery', async () => {
  let failed = '',
    fallback = ''
  terminal.write.mockImplementation(async ({ data }: { data: string }) => {
    if (data.includes('CCLINK_READY'))
      terminal.output('__CCLINK_READY_' + data.match(/[a-f0-9]{32}/)![0] + '__')
    else if (data.includes('writeFileSync')) {
      failed = data
      throw Error('lost')
    }
  })
  const runtime = {
    codexHostRemoteProvider: {
      getStatus: async () => ({ state: 'online', capabilities: { shell: { pty: true } } }),
    },
    codexHostSessionService: {
      pinMachine: () => () => {},
      ensureMachineOnline: async () => {},
      reportingRuntime: async () => ({ harness: 'codex', mode: ':danger-full-access' }),
      createSession: async ({ text }: { text: string }) => {
        fallback = text
        throw Error('fallback started')
      },
    },
  } as unknown as CclinkStudioRuntimeState
  await expect(remoteReport(runtime, ref, job, signal)).rejects.toThrow('fallback started')
  expect(failed).toContain('studio-')
  expect(fallback).toContain('writeFileSync')
  expect(fallback).not.toContain(failed.match(/studio-daily-report-[a-f0-9-]{36}/)![0])
  expect(terminal.terminate).toHaveBeenCalled()
  expect(terminal.dispose).toHaveBeenCalled()
})
it('caches only a generic runner and reclaims a disconnected upload on reconnect', async () => {
  const root = mkdtempSync(join(tmpdir(), 'report-cache-'))
  try {
    const pack = payload(job)
    expect(pack.data).toBe(payload({ action: 'read' }).data)
    const script = gunzipSync(Buffer.from(pack.data, 'base64')).toString()
    expect(script).not.toContain(config.repo)
    expect(script).not.toContain(config.projectId)
    const deleteFile = vi
      .fn()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce({ success: true })
    const runtime = {
      cclinkRemoteService: { createFile: async () => ({ success: true }), deleteFile },
    } as unknown as CclinkStudioRuntimeState
    const cache = await uploadCache(runtime, ref, 'session', pack, root)
    await expect(cache!.cleanup()).rejects.toThrow('offline')
    await cleanupCache(runtime, ref, root)
    expect(deleteFile.mock.calls[1][0]).toMatchObject({
      path: ref.path + '/' + cache!.cache,
      sessionId: 'session',
      expectedSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(readdirSync(join(root, 'daily-reporting'))).toHaveLength(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
    expect(existsSync(root)).toBe(false)
  }
})
it('returns a clean terminal preflight without selecting a runtime or creating a conversation', async () => {
  const createSession = vi.fn(),
    reportingRuntime = vi.fn()
  const runtime = {
    codexHostRemoteProvider: {
      getStatus: async () => ({ state: 'online', capabilities: { shell: { pty: true } } }),
    },
    codexHostSessionService: {
      pinMachine: () => () => {},
      ensureMachineOnline: async () => {},
      createSession,
      reportingRuntime,
    },
  } as unknown as CclinkStudioRuntimeState
  terminal.write.mockImplementation(async ({ data }: { data: string }) => {
    if (data.includes('CCLINK_READY'))
      terminal.output('__CCLINK_READY_' + data.match(/[a-f0-9]{32}/)![0] + '__')
    else if (data.includes('const preflight=true')) {
      terminal.output(
        'CCCHECK ' +
          data.match(/studio-daily-report-[a-f0-9-]{36}/)![0] +
          ' ' +
          Buffer.from(JSON.stringify({ status: '昨日无新进展' })).toString('base64') +
          ' END',
      )
    } else {
      const index = data.match(/OK (\d+) /)![1],
        chunk = data.match(/writeFileSync\(file,'([^']+)'/)![1]
      terminal.output('OK ' + index + ' ' + createHash('sha256').update(chunk).digest('hex'))
    }
  })
  expect(
    (
      await remoteReport(
        runtime,
        ref,
        { action: 'run', config, date: '2026-12-30', runId: 'clean' },
        signal,
      )
    ).status,
  ).toBe('昨日无新进展')
  expect(createSession).not.toHaveBeenCalled()
  expect(reportingRuntime).not.toHaveBeenCalled()
})
it.skipIf(process.platform === 'win32').each([
  ['.nvm/versions/node', 'bin'],
  ['.local/share/fnm/node-versions', 'installation/bin'],
  ['Library/Application Support/fnm/node-versions', 'installation/bin'],
])('selects the highest version in %s numerically', (base, suffix) => {
  const root = mkdtempSync(join(tmpdir(), 'studio nvm '))
  try {
    for (const version of ['10.9.0', '22.9.10', '22.11.2', '22.11.11', '9.1.2']) {
      const bin = join(root, base, 'v' + version, suffix)
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'node'), '#!/bin/sh\necho ' + version, { mode: 0o755 })
    }
    expect(
      execFileSync('sh', ['-c', nodePath + '; node'], {
        env: { HOME: root, PATH: '/usr/bin:/bin' },
      })
        .toString()
        .trim(),
    ).toBe('22.11.11')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
