// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { ServiceConnectionForm } from './api-connections-settings'

it.each(['github', 'claude', 'jimeng'] as const)(
  'keeps %s secrets protected when revealed',
  async (service) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          <ServiceConnectionForm
            service={service}
            settings={DEFAULT_SETTINGS}
            metadata={[]}
            busy={false}
            storageStatus={{
              status: 'ready',
              filePath: '',
              configuredCount: 0,
              legacyEncryptedFiles: [],
            }}
            onRefresh={vi.fn()}
            onComponents={vi.fn()}
            setBusy={vi.fn()}
            setDirty={vi.fn()}
          />,
        ),
      )
      const fields = Array.from(host.querySelectorAll<HTMLInputElement>('input[type=password]'))
      expect(fields).toHaveLength(service === 'jimeng' ? 2 : 1)
      await act(async () =>
        host.querySelector<HTMLButtonElement>('[aria-label="显示输入的密钥"]')!.click(),
      )
      for (const field of fields) {
        expect(field.type).toBe('text')
        expect(field.hasAttribute('data-studio-credential')).toBe(true)
      }
      expect(host.querySelectorAll('[data-studio-credential]')).toHaveLength(fields.length)
      expect(host.querySelector('[data-context-target=setting]')).toBeNull()
    } finally {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    }
  },
)
