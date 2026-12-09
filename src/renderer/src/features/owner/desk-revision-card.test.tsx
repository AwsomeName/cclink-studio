import { deriveAffairPresentation } from '@shared/owner/affair-presentation'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { DeskRevisionCard } from './desk-revision-card'
import type { Affair } from '@shared/owner/affair'

it('keeps an incompatible same-version proposal dismissible without crashing the affair tab', () => {
  vi.stubGlobal('React', React)
  try {
    const a: Affair = {
      id: 'a',
      title: '交办',
      goal: '修订',
      sources: [],
      confirmed: true,
      updated: 1,
      issue: '',
      run: null,
      attempt: null,
      method: null,
      result: null,
      research: {
        phase: 'checking',
        chat: [],
        log: [],
        docs: [],
        report: null,
        plan: { scope: '范围', output: '交付', repos: [], outcomes: [] },
      },
      directory: {
        path: '/affair',
        files: [],
        revision: 2,
        deskRevision: {
          id: 'p',
          revision: 2,
          expiresAt: Date.now() + 60000,
          changes: { edits: [{ field: 'outcome', index: 2, text: '修订' }] },
        },
      },
    }
    const html = renderToStaticMarkup(
      <DeskRevisionCard a={a} presentation={deriveAffairPresentation(a, { now: Date.now() })} />,
    )
    expect(html).toContain('<button disabled="">采纳</button>')
    expect(html).toContain('<button>拒绝</button>')
  } finally {
    vi.unstubAllGlobals()
  }
})
