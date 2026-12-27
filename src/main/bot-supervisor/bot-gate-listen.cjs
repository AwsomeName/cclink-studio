// Loaded only in the gate's Node processes. The native sandbox still enforces
// network isolation if a program clears NODE_OPTIONS or bypasses this adapter.
const net = process.getBuiltinModule('node:net')
const original = net.Server.prototype.listen
const nativeConnect = net.Socket.prototype.connect
function connect(request) {
  const socket = nativeConnect.call(new net.Socket(), gatePort, '127.0.0.1')
  socket.write(gateKey + ' ' + request + '\n')
  return socket
}
// net.connect, HTTP agents and fetch all use Socket.connect. Authorize before
// emitting 'connect' and have the relay check the live registration again when
// it pairs the streams. The OS enforces the port restriction independently.
net.Socket.prototype.connect = function (...args) {
  const params = Array.isArray(args[0]) ? args[0] : args
  const opts =
    typeof params[0] === 'object'
      ? params[0]
      : { port: params[0], host: typeof params[1] === 'string' ? params[1] : undefined }
  if (!opts || opts.path || !/^\d+$/.test(String(opts.port))) return nativeConnect.apply(this, args)
  const host = opts.host === 'localhost' ? '::1' : (opts.host ?? '127.0.0.1')
  if (host !== '127.0.0.1' && host !== '::1') return nativeConnect.apply(this, args)
  const target = host + ' ' + opts.port
  const callback = params.at(-1)
  nativeConnect.call(
    this,
    {
      port: gatePort,
      host: 'gate.invalid',
      family: 4,
      lookup(_name, _options, done) {
        const check = connect('check ' + target)
        let response = ''
        check.setEncoding('ascii').on('data', (chunk) => {
          response += chunk
        })
        check.on('error', () => check.destroy())
        check.once('close', () => {
          if (response === 'ok') done(null, '127.0.0.1', 4)
          else done(Object.assign(Error('Unregistered gate listener'), { code: 'EPERM' }))
        })
      },
    },
    typeof callback === 'function' ? callback : undefined,
  )
  this.write(gateKey + ' dial ' + target + '\n')
  return this
}
net.Server.prototype.listen = function (...args) {
  const options =
    typeof args[0] === 'object'
      ? args[0]
      : { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined }
  if (!options || !/^\d+$/.test(String(options.port))) return original.apply(this, args)
  const host = options.host === 'localhost' ? '::1' : (options.host ?? '127.0.0.1')
  const callback = args.at(-1)
  if (typeof callback === 'function') this.once('listening', callback)
  if (host !== '127.0.0.1' && host !== '::1') {
    process.nextTick(() =>
      this.emit(
        'error',
        Object.assign(Error('Only loopback listeners are allowed'), { code: 'EPERM' }),
      ),
    )
    return this
  }
  const control = connect('listen ' + host + ' ' + options.port)
  let address = null,
    buffer = ''
  const clients = new Set()
  this.address = () => address
  Object.defineProperty(this, 'listening', { configurable: true, get: () => !!address })
  this.ref = () => {
    control.ref()
    return this
  }
  this.unref = () => {
    control.unref()
    return this
  }
  this.close = (done) => {
    if (done) this.once('close', done)
    control.destroy()
    return this
  }
  control.on('close', () => {
    address = null
    for (const socket of clients) socket.destroy()
    this.emit('close')
  })
  control.on('error', (error) => this.emit('error', error))
  control.setEncoding('ascii').on('data', (data) => {
    buffer += data
    while (buffer.includes('\n')) {
      const end = buffer.indexOf('\n')
      const message = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (!address) {
        if (!Number(message))
          return this.emit('error', Object.assign(Error(message), { code: message }))
        address = { address: host, port: Number(message), family: host === '::1' ? 'IPv6' : 'IPv4' }
        this.emit('listening')
        continue
      }
      const socket = connect('accept ' + message)
      clients.add(socket)
      socket.on('close', () => clients.delete(socket))
      socket.on('error', () => socket.destroy())
      let prefix = Buffer.alloc(0)
      const receive = (chunk) => {
        prefix = Buffer.concat([prefix, chunk])
        if (prefix.length < 6) return
        socket.off('data', receive)
        socket.pause()
        socket.unshift(prefix.subarray(6))
        this.emit('connection', socket)
        socket.resume()
      }
      socket.on('data', receive)
    }
  })
  return this
}
