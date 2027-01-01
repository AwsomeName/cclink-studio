import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, vi, expect } from 'vitest'
import { GoogleDriveSettings } from './GoogleDriveSettings'
it('keeps BYO guidance, scope, client fields and separate local disconnect visible', () => {
  vi.stubGlobal('React', React)
  try {
    const html = renderToStaticMarkup(
      <GoogleDriveSettings
        busy={false}
        writable={true}
        setBusy={vi.fn()}
        setDirty={vi.fn()}
        refresh={vi.fn()}
      />,
    )
    for (const text of [
      'Desktop app',
      '3 分钟',
      'NO_SYSTEM_KEYCHAIN',
      '系统默认浏览器',
      '项目绑定',
      '二期预留 NAS',
      'data-studio-credential',
      '7 天',
      'drive.file',
      '无需绑卡',
      'type="password"',
      '重新核验',
      '断开本机连接',
    ])
      expect(html).toContain(text)
  } finally {
    vi.unstubAllGlobals()
  }
})
