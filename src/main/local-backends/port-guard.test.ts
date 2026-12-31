import { it, expect } from 'vitest'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { busy } from './port-guard'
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
