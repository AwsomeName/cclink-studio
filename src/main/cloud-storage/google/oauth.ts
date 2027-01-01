import { createServer } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { shell } from 'electron'
import { DriveError } from '../errors'
import { driveScope, exchange } from './http'

export type Client = { clientId: string; clientSecret: string }
export async function authorize(client: Client, signal: AbortSignal, timeout = 180000) {
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(64).toString('base64url')
  const server = createServer()
  let redirect = ''
  let consumed = false
  const abort = new AbortController()
  const combined = AbortSignal.any([signal, abort.signal])
  const timer = setTimeout(() => abort.abort(), timeout)
  try {
    const code = await new Promise<string>((resolve, reject) => {
      const cancel = () => reject(new DriveError(signal.aborted ? 'cancelled' : 'timeout'))
      if (combined.aborted) return cancel()
      combined.addEventListener('abort', cancel, { once: true })
      server.on('error', () => reject(new DriveError('auth')))
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Connection', 'close')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        const url = URL.parse(req.url ?? '', redirect)
        if (
          consumed ||
          combined.aborted ||
          req.method !== 'GET' ||
          !url ||
          url.origin !== redirect ||
          req.headers.host !== url.host ||
          url.pathname !== '/' ||
          url.searchParams.getAll('state').length !== 1 ||
          url.searchParams.get('state') !== state
        ) {
          res.writeHead(400).end('Invalid callback')
          return
        }
        consumed = true
        const values = url.searchParams.getAll('code')
        if (url.searchParams.has('error') || values.length !== 1 || !values[0]) {
          res.writeHead(400).end('授权未完成，请返回 Studio。')
          reject(new DriveError('auth'))
          return
        }
        res.end('已收到授权回调，请返回 Studio 查看核验结果。')
        resolve(values[0])
      })
      server.listen({ port: 0, host: '127.0.0.1', signal: combined }, () => {
        const addr = server.address()
        if (!addr || typeof addr === 'string' || combined.aborted) return cancel()
        redirect = 'http://127.0.0.1:' + addr.port
        const params = new URLSearchParams({
          client_id: client.clientId,
          redirect_uri: redirect + '/',
          response_type: 'code',
          scope: driveScope,
          access_type: 'offline',
          prompt: 'consent select_account',
          state,
          code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        })
        void shell
          .openExternal('https://accounts.google.com/o/oauth2/v2/auth?' + params)
          .catch(() => reject(new DriveError('auth')))
      })
    })
    server.close()
    const result = await exchange(
      {
        client_id: client.clientId,
        client_secret: client.clientSecret,
        code,
        code_verifier: verifier,
        redirect_uri: redirect + '/',
        grant_type: 'authorization_code',
      },
      combined,
    )
    combined.throwIfAborted()
    if (!result.refresh) throw new DriveError('auth')
    return { ...result, refresh: result.refresh }
  } catch (error) {
    if (combined.aborted) throw new DriveError(signal.aborted ? 'cancelled' : 'timeout')
    throw error
  } finally {
    clearTimeout(timer)
    abort.abort()
    server.closeAllConnections()
    server.close()
  }
}
