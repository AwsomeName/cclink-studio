import { it, expect } from 'vitest'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { busy, listeners } from './port-guard'
it.skipIf(process.platform !== 'darwin').each(['127.0.0.1', '::1', '0.0.0.0', '::'])(
  'reports listener on %s without killing',
  async (host) => {
    const server = createServer().listen(0, host)
    try {
      await once(server, 'listening')
      const port = (server.address() as { port: number }).port
      expect((await busy(port))?.pid).toBe(process.pid)
      expect(server.listening).toBe(true)
    } finally {
      server.close()
    }
  },
)

it.skipIf(process.platform !== 'darwin')(
  'keeps the live listener when a sibling PID has gone',
  async () => {
    const server = createServer().listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      const port = (server.address() as { port: number }).port
      const found = await listeners(undefined, [process.pid, 99999999])
      expect(found.some((l) => l.port === port)).toBe(true)
    } finally {
      server.close()
    }
  },
)
