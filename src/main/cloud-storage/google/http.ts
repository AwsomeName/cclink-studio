import { httpFailure } from './transfer-http'
import { z } from 'zod'
import { DriveError } from '../errors'

export const driveScope = 'https://www.googleapis.com/auth/drive'
async function request(url: string, init: RequestInit, signal: AbortSignal) {
  try {
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    })
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      if (
        response.status === 401 ||
        z.object({ error: z.literal('invalid_grant') }).safeParse(data).success
      )
        throw new DriveError('invalid_grant')
      if (response.status >= 403) throw httpFailure(response, data)
      if (response.status === 400) throw new DriveError(init.body ? 'auth' : 'cursor')
      throw new DriveError('offline')
    }
    return data
  } catch (e) {
    if (signal.aborted) throw new DriveError('cancelled')
    throw e instanceof DriveError ? e : new DriveError('offline')
  }
}
const token = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
})
export async function exchange(fields: Record<string, string>, signal: AbortSignal) {
  const data = token.safeParse(
    await request(
      'https://oauth2.googleapis.com/token',
      { method: 'POST', body: new URLSearchParams(fields) },
      signal,
    ),
  )
  if (!data.success) throw new DriveError('auth')
  const { scope, access_token, refresh_token, expires_in } = data.data
  if (
    (scope !== undefined || fields.grant_type === 'authorization_code') &&
    !scope?.split(' ').includes(driveScope)
  )
    throw new DriveError('scope')
  return { access: access_token, refresh: refresh_token, expires: Date.now() + expires_in * 1000 }
}
export function metadata(
  access: string,
  signal: AbortSignal,
  path: string,
  params: Record<string, string>,
  body?: object,
  method: 'POST' | 'PATCH' = 'POST',
) {
  return request(
    'https://www.googleapis.com/drive/v3/' + path + '?' + new URLSearchParams(params),
    {
      headers: {
        Authorization: 'Bearer ' + access,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { method, body: JSON.stringify(body) } : {}),
    },
    signal,
  )
}
