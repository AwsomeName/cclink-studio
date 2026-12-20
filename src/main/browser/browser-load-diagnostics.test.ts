import { describe, expect, it } from 'vitest'
import { loadDiagnostic, observeBrowserLoadIssues } from './browser-load-diagnostics'

describe('browser load diagnostics', () => {
  it('shares one listener per Session and ignores stale releases and other views', () => {
    let completed!: (details: Electron.OnCompletedListenerDetails) => void
    let installs = 0
    const session = {
      webRequest: {
        onBeforeRedirect: () => {},
        onCompleted: (fn: typeof completed) => {
          completed = fn
          installs++
        },
        onErrorOccurred: () => {},
      },
    } as unknown as Electron.Session
    const hits: number[] = []
    const release = observeBrowserLoadIssues(session, 1, () => hits.push(-1))
    const current = observeBrowserLoadIssues(session, 1, () => hits.push(1))
    const second = observeBrowserLoadIssues(session, 2, () => hits.push(2))
    release()
    const emit = (webContentsId: number, statusCode = 404) =>
      completed({
        webContentsId,
        statusCode,
        resourceType: 'xhr',
      } as Electron.OnCompletedListenerDetails)
    emit(1)
    emit(2)
    emit(1, 200)
    current()
    emit(1)
    second()
    emit(2)
    expect(hits).toEqual([1, 2])
    expect(installs).toBe(1)
  })
  it('reports network facts without URL credentials, path, query, fragment or free-form errors', () => {
    const result = loadDiagnostic({
      id: 7,
      url: 'https://user:password@mp.toutiao.com/private?token=secret#secret',
      resourceType: 'mainFrame',
      fromCache: true,
      webContentsId: 3,
      statusCode: 200,
      error: 'net::ERR_FAILED secret',
    })
    expect(result).toEqual({
      requestId: 7,
      origin: 'https://mp.toutiao.com',
      resourceType: 'mainFrame',
      fromCache: true,
      webContentsId: 3,
      statusCode: 200,
      error: 'net::ERR_FAILED',
    })
    expect(JSON.stringify(result)).not.toMatch(/secret|password|private/)
  })
  it('does not log local or inline URL contents', () => {
    for (const url of ['file:///private/secret', 'data:text/plain,secret', 'invalid secret']) {
      expect(
        loadDiagnostic({ id: 1, url, resourceType: 'other', fromCache: false }).origin,
      ).toBeUndefined()
    }
  })
})
