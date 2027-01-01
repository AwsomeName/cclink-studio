import { DriveError } from '../errors'

const origin = 'https://www.googleapis.com'
export function sessionUri(value?: string | null) {
  try {
    const u = new URL(value ?? '')
    if (
      u.origin === origin &&
      !u.username &&
      !u.password &&
      !u.hash &&
      /^\/upload\/drive\/v3\/files(?:\/[\w-]+)?$/.test(u.pathname) &&
      ![...u.searchParams.keys()].some((key) =>
        /^(access_token|refresh_token|authorization)$/i.test(key),
      ) &&
      u.searchParams.getAll('upload_id').length === 1 &&
      u.searchParams.get('upload_id')
    )
      return u.href
  } catch {
    /* Never surface the URL. */
  }
  throw new DriveError('invalid_response')
}
export function httpFailure(response: Response, data: unknown, session = false): DriveError {
  const { status } = response
  const seconds = response.headers.get('retry-after')
  const delay = seconds
    ? /^\d+$/.test(seconds)
      ? Number(seconds) * 1000
      : Date.parse(seconds) - Date.now()
    : 0
  const retry = Number.isFinite(delay) && delay > 0 ? Math.min(86400000, delay) : undefined
  const reasons = (data as { error?: { errors?: Array<{ reason: string }> } })?.error?.errors
  const has = (reason: string) =>
    Array.isArray(reasons) && reasons.some((e) => e?.reason === reason)
  if (status === 416) return new DriveError('range_end')
  if (status === 401) return new DriveError('invalid_grant')
  if (status === 409) return new DriveError('uncertain')
  if (session && (status === 404 || status === 410 || status === 400))
    return new DriveError('session_expired')
  if (has('storageQuotaExceeded')) return new DriveError('storage_full')
  if (has('uploadLimitExceeded') || has('dailyUploadLimitExceeded'))
    return new DriveError('quota', undefined, retry)
  if (status === 429 || status >= 500 || has('rateLimitExceeded') || has('userRateLimitExceeded'))
    return new DriveError('rate', undefined, retry)
  return new DriveError(status === 403 || status === 404 ? 'forbidden' : 'invalid_response')
}
export async function transferHttp(
  url: string,
  access: string,
  signal: AbortSignal,
  init: RequestInit,
  session = false,
) {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { ...init.headers, Authorization: 'Bearer ' + access },
      redirect: 'manual',
      signal,
    })
    if (
      (session && response.status === 308 && !response.headers.has('location')) ||
      [200, 201, 206].includes(response.status)
    )
      return response
    throw httpFailure(response, await response.json().catch(() => null), session)
  } catch (e) {
    if (signal.aborted) throw new DriveError('cancelled')
    throw e instanceof DriveError ? e : new DriveError('offline')
  }
}
export async function initiate(
  access: string,
  signal: AbortSignal,
  parent: string,
  name: string,
  id: string,
  size: number,
  update: boolean,
) {
  const url = origin + '/upload/drive/v3/files' + (update ? '/' + id : '') + '?uploadType=resumable'
  const response = await transferHttp(
    url,
    access,
    AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    {
      method: update ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(size),
        'X-Upload-Content-Type': 'application/octet-stream',
      },
      body: JSON.stringify(update ? {} : { id, name, parents: [parent] }),
    },
  )
  await response.body?.cancel()
  return sessionUri(response.headers.get('location'))
}
export async function send(
  access: string,
  signal: AbortSignal,
  uri: string,
  size: number,
  start: number,
  chunk?: Uint8Array<ArrayBuffer>,
) {
  const range = chunk?.length ? start + '-' + (start + chunk.length - 1) : '*'
  const response = await transferHttp(
    sessionUri(uri),
    access,
    AbortSignal.any([signal, AbortSignal.timeout(600000)]),
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes ' + range + '/' + size,
      },
      body: chunk ?? new Uint8Array(0),
    },
    true,
  )
  await response.body?.cancel()
  if (response.status === 200 || response.status === 201) return 'complete' as const
  if (response.status !== 308) throw new DriveError('invalid_response')
  const received = response.headers.get('range')
  if (!received) return 0
  const match = /^bytes=0-(\d+)$/i.exec(received)
  const offset = match ? Number(match[1]) + 1 : NaN
  if (!Number.isSafeInteger(offset) || offset > size) throw new DriveError('invalid_response')
  return offset
}
