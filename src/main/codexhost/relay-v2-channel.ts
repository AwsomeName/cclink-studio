import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

// CodexHost Relay v2 wire protocol (0.53.0). Each socket has a fresh authenticated
// handshake. Reconnection belongs to the existing session cursor, never replay HTTP writes.
function proof(key: string, direction: 'c2h' | 'h2c', host: string, ...parts: Buffer[]) {
  const mac = createHmac('sha256', key).update('ch-v2-' + direction + '|' + host)
  for (const item of parts) mac.update('|').update(item)
  return mac.digest()
}

function nonce(seq: bigint) {
  const iv = Buffer.alloc(12)
  iv.writeBigUInt64BE(seq, 4)
  return iv
}

function open(key: Buffer, seq: bigint, body: Buffer) {
  if (body.length < 16) throw new Error('Truncated relay frame')
  const iv = nonce(seq)
  const cipher = createDecipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(iv.subarray(4))
  cipher.setAuthTag(body.subarray(-16))
  return Buffer.concat([cipher.update(body.subarray(0, -16)), cipher.final()])
}

export class RelayHandshake {
  private readonly exchange = createECDH('prime256v1')
  private readonly pub = this.exchange.generateKeys()
  private readonly salt = randomBytes(16)
  constructor(
    private readonly hostId: string,
    private readonly key: string,
  ) {}
  hello() {
    return Buffer.concat([
      Buffer.of(1),
      this.pub,
      this.salt,
      proof(this.key, 'c2h', this.hostId, this.pub, this.salt),
    ])
  }
  accept(reply: Buffer) {
    if (
      reply.length < 132 ||
      reply[0] !== 2 ||
      reply[1] !== 4 ||
      reply.readUInt16BE(114) !== reply.length - 116
    )
      throw new Error('Invalid server hello')
    const remote = reply.subarray(1, 66),
      salt = reply.subarray(66, 82)
    const expected = proof(this.key, 'h2c', this.hostId, this.pub, remote, this.salt, salt)
    if (!timingSafeEqual(expected, reply.subarray(82, 114))) throw new Error('Invalid server proof')
    const secret = Buffer.concat([this.exchange.computeSecret(remote), Buffer.from(this.key)])
    const keys = Buffer.from(
      hkdfSync(
        'sha256',
        secret,
        Buffer.concat([this.salt, salt]),
        'ch-v2-session|' + this.hostId,
        64,
      ),
    )
    const incoming = keys.subarray(32)
    const meta = JSON.parse(open(incoming, 0n, reply.subarray(116)).toString())
    if (meta?.protocol !== 2 || meta.hostId !== this.hostId || typeof meta.appVersion !== 'string')
      throw new Error('Relay identity mismatch')
    return new RelayChannel(keys.subarray(0, 32), incoming, !!meta.tunnelSessionId)
  }
}

export class RelayChannel {
  private tx = 0n
  private rx = 0n
  constructor(
    private readonly sendKey: Buffer,
    private readonly receiveKey: Buffer,
    readonly supportsAck: boolean,
  ) {}
  ack() {
    return nonce(this.rx).subarray(4)
  }
  encode(kind: number, id: number, body: Buffer = Buffer.alloc(0)) {
    const iv = nonce(++this.tx)
    const header = Buffer.alloc(5)
    header[0] = kind
    header.writeUInt32BE(id, 1)
    const cipher = createCipheriv('aes-256-gcm', this.sendKey, iv)
    cipher.setAAD(iv.subarray(4))
    return Buffer.concat([
      Buffer.of(3),
      iv.subarray(4),
      cipher.update(header),
      cipher.update(body),
      cipher.final(),
      cipher.getAuthTag(),
    ])
  }
  decode(packet: Buffer) {
    if (packet.length < 30 || packet[0] !== 3 || packet.readBigUInt64BE(1) !== this.rx + 1n)
      throw new Error('Invalid relay sequence')
    const plain = open(this.receiveKey, this.rx + 1n, packet.subarray(9))
    this.rx++
    return { kind: plain[0], id: plain.readUInt32BE(1), body: plain.subarray(5) }
  }
}
