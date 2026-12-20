import { createRequire } from 'node:module'
import { assertViewDialogSupport } from './electron-view-dialog'
import type { Browser } from 'playwright-core'

// Private API boundary for the isolated, single-view path only. Never change the
// shared playwright-core instance or its WebSocket transport.
const SUPPORTED_VERSION = '1.60.0'

export interface ProtocolCommand {
  id: number
  method: string
  params?: Record<string, unknown>
  sessionId?: string
}

export interface ViewTransport {
  onmessage?: (message: object) => void
  onclose?: () => void
  send(message: ProtocolCommand): void
  close(): void
}

interface Channel {
  dispatch(message: unknown): void
  onmessage: (message: unknown) => void
}
interface Client extends Channel {
  useRawBuffers(): void
  getObjectWithKnownName(name: 'Playwright'): { _preLaunchedBrowser(): Browser }
}

interface InternalChromium {
  _connectOverCDPImpl(
    progress: unknown,
    transport: ViewTransport,
    close: () => Promise<void>,
    options: { noDefaults: true },
  ): Promise<unknown>
}

interface CoreBundle {
  inprocess: {
    playwright: {
      _connection: {
        constructor: new (platform: unknown) => Client
        _platform: unknown
      }
    }
  }
  server: {
    nullProgress: unknown
    createPlaywright(options: { sdkLanguage: 'javascript' }): { chromium: InternalChromium }
    DispatcherConnection: new (local: true) => Channel
    RootDispatcher: new (channel: Channel) => object
    PlaywrightDispatcher: new (
      scope: object,
      server: object,
      options: { denyLaunch: true; sharedBrowser: true; preLaunchedBrowser: unknown },
    ) => object
  }
}

/** Build a private dispatcher pair with a single transport. No address lookup or socket. */
export function createViewConnector(): (transport: ViewTransport) => Promise<Browser> {
  assertViewDialogSupport()
  const load = createRequire(__filename)
  if (load('playwright-core/package.json').version !== SUPPORTED_VERSION)
    throw new Error('按需连接未验证当前 Playwright 版本')
  const { inprocess, server } = load('playwright-core/lib/coreBundle') as CoreBundle
  const template = inprocess.playwright._connection
  const api = server.createPlaywright({ sdkLanguage: 'javascript' })
  const chromium = api.chromium
  if (typeof chromium._connectOverCDPImpl !== 'function' || !template._platform)
    throw new Error('Playwright 进程内连接接口不兼容')

  return async (transport) => {
    const client = new template.constructor(template._platform)
    client.useRawBuffers()
    const channel = new server.DispatcherConnection(true)
    // Playwright builds its object graph synchronously, then dispatches calls asynchronously.
    channel.onmessage = (message) => client.dispatch(message)
    client.onmessage = (message) => channel.dispatch(message)
    const preLaunchedBrowser = await chromium._connectOverCDPImpl(
      server.nullProgress,
      transport,
      async () => transport.close(),
      { noDefaults: true },
    )
    new server.PlaywrightDispatcher(new server.RootDispatcher(channel), api, {
      denyLaunch: true,
      sharedBrowser: true,
      preLaunchedBrowser,
    })
    const browser = client.getObjectWithKnownName('Playwright')._preLaunchedBrowser()
    channel.onmessage = (message) => setImmediate(() => client.dispatch(message))
    client.onmessage = (message) => setImmediate(() => channel.dispatch(message))
    return browser
  }
}
