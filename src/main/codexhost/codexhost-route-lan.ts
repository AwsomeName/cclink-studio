import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { connect, isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

function interfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name, items]) =>
    (items ?? []).filter((i) => !i.internal && i.family === 'IPv4').map((i) => ({ ...i, name })),
  )
}

export function networkKey() {
  try {
    return interfaces()
      .map((i) => i.name + '/' + i.cidr)
      .sort()
      .join(',')
  } catch {
    return ''
  }
}

export class TrustRequired extends Error {}

// Plain HTTP has no TLS peer certificate. For an explicitly trusted LAN, also
// require the same directly attached device and interface before sending a bearer.
// This guards address reuse, not a malicious network. Never enumerate other hosts.
export async function localPeer(origin: string, signal: AbortSignal, warm = true) {
  const url = new URL(origin)
  const ip = url.hostname
  if (!isIPv4(ip)) throw new TrustRequired('请使用同网段的 IPv4 地址或 HTTPS')
  const local = interfaces().find(
    (i) =>
      i.netmask !== '0.0.0.0' &&
      i.netmask
        .split('.')
        .every(
          (mask, n) =>
            (Number(i.address.split('.')[n]) & Number(mask)) ===
            (Number(ip.split('.')[n]) & Number(mask)),
        ),
  )
  if (!local || local.address === ip) throw new Error('不在此局域网')
  if (warm)
    await new Promise<void>((resolve, reject) => {
      const socket = connect({ host: ip, port: Number(url.port || 80), signal })
      socket.once('error', reject).once('connect', () => {
        socket.destroy()
        resolve()
      })
      socket.once('close', () => reject(new Error('已关闭')))
    })
  signal.throwIfAborted()
  const output =
    process.platform === 'linux'
      ? await readFile('/proc/net/arp', 'utf8')
      : (
          await promisify(execFile)(
            process.platform === 'win32' ? 'arp.exe' : '/usr/sbin/arp',
            process.platform === 'win32' ? ['-a', ip, '-N', local.address] : ['-n', ip],
            { signal, timeout: 1000, maxBuffer: 16384 },
          )
        ).stdout
  const line = output
    .split('\n')
    .find(
      (row) =>
        row.replace(/[()]/g, '').trim().split(/\s+/).includes(ip) &&
        (process.platform === 'win32' || row.split(/\s+/).includes(local.name)),
    )
  const mac = line?.match(/\b(?:[a-f0-9]{1,2}[:-]){5}[a-f0-9]{1,2}\b/i)?.[0]
  if (!mac || /^(?:0+[:-]){5}0+$/.test(mac)) throw new TrustRequired('未确认直连设备，请使用 HTTPS')
  return [local.name, local.mac, mac.toLowerCase()].join('/')
}
