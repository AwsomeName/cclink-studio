import type { Session } from 'electron'
import { onDemandAutomation } from '../playwright/browser-automation-mode'
import { BrowserPostProtection } from './browser-post-protection'

type Details = Electron.OnErrorOccurredListenerDetails | Electron.OnCompletedListenerDetails
type Observer = (issue: Details) => void
const observed = new WeakMap<
  Session,
  { listeners: Map<number, Observer>; posts?: BrowserPostProtection }
>()

// Electron has one listener per WebRequest event. Share the developer diagnostics
// listener, and keep only the callback for the current WebContents in this Session.
export function observeBrowserLoadIssues(
  session: Session,
  id: number,
  observer: Observer,
): () => void {
  const { listeners } = install(session)
  listeners.set(id, observer)
  return () => {
    if (listeners.get(id) === observer) listeners.delete(id)
  }
}

/** Opt-in developer diagnostics: never log headers, bodies, query strings or credentials. */
export function installBrowserRequestObservers(session: Session) {
  if (onDemandAutomation || process.env.CCLINK_BROWSER_LOAD_DIAGNOSTICS === '1')
    return install(session).posts
}

export function browserPostProtection(session: Session) {
  const posts = observed.get(session)?.posts
  if (!posts) throw new Error('未安装提交请求保护，禁止派发')
  return posts
}

function install(session: Session) {
  const existing = observed.get(session)
  if (existing) return existing
  const listeners = new Map<number, Observer>()
  const record = (details: Details) => {
    if (process.env.CCLINK_BROWSER_LOAD_DIAGNOSTICS === '1')
      console.info('[BrowserLoad]', JSON.stringify(loadDiagnostic(details)))
    if (details.webContentsId && details.resourceType !== 'mainFrame')
      listeners.get(details.webContentsId)?.(details)
  }
  const posts = onDemandAutomation ? new BrowserPostProtection(session) : undefined
  if (posts) session.webRequest.onBeforeRedirect(({ id }) => posts.settled(id))
  session.webRequest.onErrorOccurred((details) => {
    posts?.settled(details.id, true)
    record(details)
  })
  session.webRequest.onCompleted((details) => {
    posts?.settled(details.id)
    if (details.resourceType === 'mainFrame' || details.statusCode >= 400) record(details)
  })
  const state = { listeners, posts }
  observed.set(session, state)
  return state
}

export function loadDiagnostic(details: {
  id: number
  url: string
  resourceType: string
  fromCache: boolean
  webContentsId?: number
  error?: string
  statusCode?: number
}) {
  let origin: string | undefined
  try {
    const parsed = new URL(details.url)
    if (['http:', 'https:'].includes(parsed.protocol)) origin = parsed.origin
  } catch {
    /* Invalid and non-web URLs are deliberately omitted. */
  }
  return {
    requestId: details.id,
    origin,
    resourceType: details.resourceType,
    webContentsId: details.webContentsId,
    fromCache: details.fromCache,
    statusCode: details.statusCode,
    error: details.error?.match(/(?:net::)?ERR_[A-Z_]+/u)?.[0],
  }
}
