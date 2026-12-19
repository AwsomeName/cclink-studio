// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { Editor } from '@tiptap/core'
import { renderMermaid } from './mermaid-frame-session'

it('keeps simultaneous document loads independent when one diagram is cancelled', async () => {
  const controllers = [new AbortController(), new AbortController()]
  const jobs = controllers.map(({ signal }) =>
    renderMermaid({} as Editor, 'graph TD\nA-->B', signal).catch((error: Error) => error.message),
  )
  try {
    const frames = [...document.querySelectorAll('iframe')]
    expect(frames).toHaveLength(2)
    const urls = frames.map((frame) => new URL(frame.src))
    expect(urls[0].hash).not.toBe(urls[1].hash)
    for (const url of urls) {
      expect(url.search).not.toContain(url.hash.slice(1))
      url.hash = ''
    }
    expect(urls[0].href).not.toBe(urls[1].href)
    controllers[0].abort()
    expect(frames[0].isConnected).toBe(false)
    expect(frames[1].isConnected).toBe(true)
  } finally {
    controllers.forEach((controller) => controller.abort())
    await Promise.all(jobs)
  }
  expect(document.querySelector('iframe')).toBeNull()
})
