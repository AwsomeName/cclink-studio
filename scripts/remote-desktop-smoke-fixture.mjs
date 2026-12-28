import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
const WIDTH = 320
const HEIGHT = 200

/** Minimal RFB 3.8 server: no auth, one gray frame, then ignores input. */
async function startFakeVnc() {
  const sockets = new Set()
  const stats = { opened: 0, closed: 0 }
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    stats.opened++
    socket.on('close', () => stats.closed++)
    socket.on('error', () => {})
    let stage = 'version'
    let framed = false
    socket.write('RFB 003.008\n')
    socket.on('data', (data) => {
      if (stage === 'version') {
        stage = 'security'
        socket.write(Buffer.from([1, 1])) // one type: None
      } else if (stage === 'security') {
        stage = 'init'
        socket.write(Buffer.from([0, 0, 0, 0])) // SecurityResult OK
      } else if (stage === 'init') {
        stage = 'running'
        const name = Buffer.from('Keep-alive smoke')
        const init = Buffer.alloc(24)
        init.writeUInt16BE(WIDTH, 0)
        init.writeUInt16BE(HEIGHT, 2)
        Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]).copy(init, 4)
        init.writeUInt32BE(name.length, 20)
        socket.write(Buffer.concat([init, name]))
      } else if (!framed && data.includes(3)) {
        framed = true
        const header = Buffer.alloc(16)
        header.writeUInt8(0, 0)
        header.writeUInt16BE(1, 2)
        header.writeUInt16BE(WIDTH, 8)
        header.writeUInt16BE(HEIGHT, 10)
        header.writeInt32BE(0, 12) // Raw
        socket.write(Buffer.concat([header, Buffer.alloc(WIDTH * HEIGHT * 4, 0x80)]))
      }
    })
  })

  for (let port = 5999; port >= 5900; port--) {
    try {
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
      return {
        port,
        stats,
        async close() {
          for (const socket of sockets) socket.destroy()
          await new Promise((resolve) => server.close(resolve))
        },
      }
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
    }
  }
  throw new Error('No free loopback VNC port')
}

export async function withDesktopSmoke(scenario) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-vnc-')))
  console.log('Temporary profile:', root)
  let s, vnc
  try {
    s = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp', background: true })
    vnc = await startFakeVnc()
    const launch = (env = {}) =>
      s.launch({ ...env, HOME: s.home, CODEX_HOME: join(root, 'codex'), TMPDIR: root })
    await scenario({ s, launch, ...vnc })
  } finally {
    try {
      await s?.close()
    } finally {
      await vnc?.close()
      await rm(root, { recursive: true, force: true })
    }
  }
}
