import { randomInt, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import listenShim from './bot-gate-listen.cjs?raw'

// Only the control port is real. Virtual listeners live for one command and
// the relay pairs two authenticated inbound streams, never dials a host port.
export async function withGateLoopback<T>(
  cache: string,
  run: (options: string, relayPort: number) => Promise<T>,
) {
  const key = randomUUID()
  const listeners = new Map<string, Socket>()
  const sockets = new Set<Socket>()
  const waiting = new Map<string, Socket>()
  const control = createServer((socket) => {
    if (sockets.size >= 512) return socket.destroy()
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => sockets.delete(socket))
    socket.setTimeout(5000, () => socket.destroy())
    let header = Buffer.alloc(0)
    const read = (data: Buffer) => {
      // The client's first application write may share the header packet.
      const end = data.indexOf(10)
      const size = end < 0 ? data.length : end
      if (header.length + size > 128) return socket.destroy()
      header = Buffer.concat([header, data.subarray(0, size)])
      if (end < 0) return
      socket.pause()
      socket.off('data', read)
      socket.setTimeout(0)
      if (end + 1 < data.length) socket.unshift(data.subarray(end + 1))
      const [token, action, host, value] = header.toString('latin1').split(' ')
      if (token !== key) return socket.destroy()
      if (action === 'accept') {
        const client = waiting.get(host)
        if (!client) return socket.destroy()
        waiting.delete(host)
        socket.on('close', () => client.destroy())
        client.on('close', () => socket.destroy())
        socket.write('ready\n')
        socket.pipe(client).pipe(socket)
        return
      }
      if (
        (host !== '127.0.0.1' && host !== '::1') ||
        !/^\d{1,5}$/.test(value) ||
        Number(value) > 65535
      )
        return socket.destroy()
      let port = Number(value)
      if (action === 'listen' && !port) {
        do {
          port = randomInt(49152, 65536)
        } while (listeners.has(host + ':' + port))
      }
      const target = host + ':' + port
      const listener = listeners.get(target)
      if (action === 'listen') {
        if (listener || listeners.size >= 32)
          return socket.end('EADDRINUSE\n', () => socket.destroy())
        listeners.set(target, socket)
        socket.on('close', () => listeners.delete(target))
        socket.write(port + '\n')
        socket.on('data', () => socket.destroy())
        socket.resume()
        return
      }
      if (action === 'check')
        return socket.end(listener && !listener.destroyed ? 'ok' : 'denied', () => socket.destroy())
      if (action !== 'dial' || !listener || listener.destroyed || waiting.size >= 128)
        return socket.destroy()
      const id = randomUUID()
      waiting.set(id, socket)
      socket.on('close', () => waiting.delete(id))
      listener.write(id + '\n')
    }
    socket.on('data', read)
  })
  try {
    control.listen(0, '127.0.0.1')
    await once(control, 'listening')
    const address = control.address()
    if (!address || typeof address === 'string') throw Error('本机测试监听未就绪')
    const path = join(cache, 'gate-listen.cjs')
    await writeFile(
      path,
      'const gatePort=' + address.port + ', gateKey=' + JSON.stringify(key) + '\n' + listenShim,
      { flag: 'wx', mode: 0o600 },
    )
    return await run('--require=' + JSON.stringify(path), address.port)
  } finally {
    control.close()
    for (const socket of sockets) socket.destroy()
  }
}
