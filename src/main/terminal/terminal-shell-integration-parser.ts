const prefix = '\x1b]6973;'
const maxBytes = 64 * 1024

export type ShellIntegrationEvent = { cwd: string } | { command: string }

function decode(value: string): string {
  return value.replace(/\\(\\|x(?:1b|07|0a|0d|09))/g, (_, code: string) =>
    code === '\\' ? '\\' : String.fromCharCode(parseInt(code.slice(1), 16)),
  )
}

// node-pty already decodes UTF-8. Retain only a possible prefix or one bounded frame.
export class ShellIntegrationParser {
  private pending = ''
  private bytes = 0
  private discarding = false

  constructor(private readonly nonce: string) {}

  get needsTimeout() {
    // Never time out into raw output once the private frame header is recognized.
    return !!this.pending && this.pending.length < prefix.length
  }

  flush(): string {
    const tail = this.needsTimeout ? this.pending : ''
    this.pending = ''
    this.bytes = 0
    this.discarding = false
    return tail
  }

  push(chunk: string): { output: string; events: ShellIntegrationEvent[] } {
    const events: ShellIntegrationEvent[] = []
    let output = ''
    let i = 0
    while (i < chunk.length) {
      if (!this.discarding && this.pending.length < prefix.length) {
        if (!this.pending) {
          const start = chunk.indexOf('\x1b', i)
          if (start < 0) {
            output += chunk.slice(i)
            break
          }
          output += chunk.slice(i, start)
          i = start
        }
        if (chunk[i] !== prefix[this.pending.length]) {
          output += this.flush()
          continue
        }
        this.pending += chunk[i++]
        this.bytes++
        continue
      }
      // A raw ESC cannot occur inside a payload. Resynchronize at the next escape.
      const end = /[\x07\x1b]/g
      end.lastIndex = i
      const stop = end.exec(chunk)?.index ?? chunk.length
      const part = chunk.slice(i, stop)
      if (!this.discarding) {
        this.bytes += Buffer.byteLength(part)
        if (this.bytes >= maxBytes) {
          this.pending = ''
          this.discarding = true
        } else this.pending += part
      }
      i = stop
      if (i === chunk.length) break
      const frame = this.pending
      const plain = this.flush()
      if (chunk[i] === '\x1b') {
        output += plain
        continue
      }
      i++
      const header = prefix + this.nonce + ';'
      if (!this.nonce || !frame.startsWith(header) || frame[header.length + 1] !== ';') continue
      const value = decode(frame.slice(header.length + 2))
      if (frame[header.length] === 'P') events.push({ cwd: value })
      if (frame[header.length] === 'E') events.push({ command: value })
    }
    return { output, events }
  }
}
