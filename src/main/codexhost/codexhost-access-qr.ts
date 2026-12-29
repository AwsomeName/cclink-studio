import { encode } from 'uqr'
import type { AccessQr } from '../../shared/codexhost-access'

/** Encodes offline. The result carries the token, so callers must not log or keep it. */
export function encodeAccessQr(link: string): AccessQr {
  const { data, size } = encode(link, { ecc: 'M', boostEcc: false, border: 0 })
  return {
    size,
    modules: data.map((row) => row.map((dark) => (dark ? '1' : '0')).join('')).join(''),
  }
}
