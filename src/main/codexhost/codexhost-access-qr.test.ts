import jsQR from 'jsqr'
import { expect, it } from 'vitest'
import { isAccessQr, type AccessQr } from '../../shared/codexhost-access'
import { encodeAccessQr } from './codexhost-access-qr'

function decode({ size, modules }: AccessQr) {
  const width = (size + 8) * 4
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255)
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] !== '1') continue
    const x = (4 + (i % size)) * 4
    const y = (4 + Math.floor(i / size)) * 4
    for (let dy = 0; dy < 4; dy++) {
      for (let dx = 0; dx < 4; dx++) {
        const offset = ((y + dy) * width + x + dx) * 4
        pixels.fill(0, offset, offset + 3)
      }
    }
  }
  return jsQR(pixels, width, width)
}

const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']

for (const origin of ['http://192.168.1.22:4400', 'https://office.r.chost.dev']) {
  it.each([16, 43, 64, 200, 512])(`round trips ${origin} with a %i character token`, (length) => {
    const link = origin + '/#token=' + '._~-aB23test9X'.repeat(40).slice(0, length)
    const qr = encodeAccessQr(link)
    expect(isAccessQr(qr)).toBe(true)
    const { size, modules } = qr
    for (const start of [0, size - 7, (size - 7) * size]) {
      finder.forEach((row, i) => {
        const index = start + i * size
        expect(modules.slice(index, index + 7)).toBe(row)
      })
    }
    const decoded = decode(qr)
    expect(decoded?.data).toBe(link)
    expect(size).toBe(17 + 4 * decoded!.version)
  })
}
