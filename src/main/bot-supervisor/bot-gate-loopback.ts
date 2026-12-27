import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import listenShim from './bot-gate-listen.cjs?raw'

// On Darwin the Seatbelt "localhost" bind filter also accepts INADDR_ANY.
// Keep native binds denied. This per-command listener only accepts literal
// loopback hosts and pairs incoming clients with outbound sandbox sockets.
// It never connects to an address or opens a path supplied by a command.
export async function withGateLoopback<T>(cache: string, run: (options: string) => Promise<T>) {
  const key = randomUUID()
  const servers = new Set<Server>()
  const sockets = new Set<Socket>()
  const waiting = new Map<string, Socket>()
  function track(socket: Socket) {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => sockets.delete(socket))
  }
  const control = createServer((socket) => {
    if (sockets.size >= 512) return socket.destroy()
    track(socket)
    socket.setTimeout(5000, () => socket.destroy())
    let line = ''
    const read = (data: Buffer) => {
      line += data.toString('latin1')
      if (line.length > 128) return socket.destroy()
      if (!line.endsWith('\n')) return
      socket.off('data', read)
      socket.setTimeout(0)
      const [token, target, value] = line.trimEnd().split(' ')
      if (token !== key) return socket.destroy()
      const client = waiting.get(target)
      if (client) {
        waiting.delete(target)
        socket.on('close', () => client.destroy())
        client.on('close', () => socket.destroy())
        socket.write('ready\n')
        socket.pipe(client).pipe(socket)
        return
      }
      if (
        servers.size >= 32 ||
        (target !== '127.0.0.1' && target !== '::1') ||
        !/^\d{1,5}$/.test(value) ||
        Number(value) > 65535
      )
        return socket.destroy()
      const listener = createServer({ pauseOnConnect: true }, (incoming) => {
        if (waiting.size >= 128 || sockets.size >= 512 || socket.destroyed)
          return incoming.destroy()
        track(incoming)
        const id = randomUUID()
        waiting.set(id, incoming)
        incoming.on('close', () => waiting.delete(id))
        socket.write(id + '\n')
      })
      servers.add(listener)
      listener.on('error', (error: NodeJS.ErrnoException) =>
        socket.end((error.code ?? 'EPERM') + '\n'),
      )
      socket.on('close', () => {
        servers.delete(listener)
        listener.close()
      })
      listener.listen(Number(value), target, () => {
        const address = listener.address()
        if (address && typeof address !== 'string') socket.write(address.port + '\n')
      })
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
    return await run('--require=' + JSON.stringify(path))
  } finally {
    control.close()
    for (const server of servers) server.close()
    for (const socket of sockets) socket.destroy()
  }
}
