// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import { CloudPage } from './CloudPage'
import { CloudflareSettings } from '../../components/settings/CloudflareSettings'
import { useAppPageStore } from '../../stores/app-page-store'
import type {
  CloudWorkspaceInput,
  CloudSettingsInput,
  CloudItem,
  CloudAccount,
  CloudSnapshot,
} from '@shared/ipc/cloud-services'

it('returns from Settings to the wizard, binds without publishing and reviews a single deployment', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const account = 'a'.repeat(32)
  const accounts: CloudAccount[] = []
  const items: CloudItem[] = []
  const resource = { kind: 'Worker' as const, key: 'demo', name: 'demo', account }
  const workspace = vi.fn(async (path: string, input: CloudWorkspaceInput) => {
    expect(path).toBe('/app')
    const snapshot: CloudSnapshot = { accounts: [...accounts], items: [...items] }
    if (input.action === 'discover') snapshot.resources = [resource]
    if (input.action === 'pipeline')
      snapshot.pipeline = {
        repository: 'test/demo',
        workflow: 'cclink-staging-demo.yml',
        health: 'https://demo.example.com/health',
      }
    if (input.action === 'bind') {
      items.push({
        ...input.target,
        id: 'id',
        history: [],
        last: { checked: Date.now(), version: 'live', traffic: 100, summary: '当前流量版本' },
      })
      snapshot.items = [...items]
    }
    if (input.action === 'review')
      snapshot.review = { version: 'live', sha: 'commit', ticket: 'ticket', binding: items[0] }
    if (input.action === 'deploy')
      snapshot.items = [
        {
          ...items[0],
          history: [{ operation: 'op', started: Date.now(), phase: 'queued', sha: 'commit' }],
        },
      ]
    return { ok: true, value: snapshot }
  })
  const settings = vi.fn(async (input: CloudSettingsInput) => {
    if (input.action === 'save')
      accounts.push({
        alias: input.alias,
        account,
        access: ['Worker'],
        projects: 0,
        verified: '2026-01-01',
        configured: true,
      })
    return { ok: true, value: { accounts: [...accounts], items: [] } }
  })
  vi.stubGlobal('cclinkStudio', { cloudServices: { workspace, settings } })
  function Harness() {
    const page = useAppPageStore((s) => s.page)
    return (
      <>
        <CloudPage root="/app" />
        {page === 'settings' && (
          <CloudflareSettings
            writable
            busy={false}
            setBusy={() => {}}
            setDirty={() => {}}
            refresh={async () => {}}
          />
        )}
      </>
    )
  }
  const div = document.createElement('div')
  const app = createRoot(div)
  const click = async (text: string) => {
    const b = [...div.querySelectorAll('button')].find((b) => b.textContent === text)
    expect(b?.disabled, text + ': ' + div.textContent).toBe(false)
    await act(async () => b!.click())
  }
  const deployments = () => workspace.mock.calls.filter(([, input]) => input.action === 'deploy')
  try {
    await act(async () => app.render(<Harness />))
    await click('添加云服务')
    await click('前往 Studio 设置配置')
    expect(useAppPageStore.getState().settingsSection).toBe('connections:cloudflare')
    const fields = div.querySelectorAll('.connections-form input')
    for (const [i, value] of ['Demo', account, 'sampleToken'].entries()) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          fields[i],
          value,
        )
        fields[i].dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await click('保存并验证')
    expect(useAppPageStore.getState().page).toBe('workbench')
    expect(div.textContent).toContain('demo')
    await act(async () => div.querySelector<HTMLInputElement>('.cloud-choice input')!.click())
    await click('下一步')
    await act(async () => div.querySelectorAll<HTMLInputElement>('.cloud-choice input')[1].click())
    await click('下一步')
    await click('保存关联（不发布）')
    expect(div.textContent).toContain('当前流量版本')
    await click('部署更新')
    expect(div.textContent).toContain('commit')
    await click('取消')
    expect(deployments()).toHaveLength(0)
    await click('部署更新')
    await click('确认部署到测试')
    expect(deployments()).toEqual([['/app', { action: 'deploy', ticket: 'ticket' }]])
    expect(div.textContent).toContain('排队中')
  } finally {
    await act(async () => {
      app.unmount()
    })
    useAppPageStore.getState().showWorkbench()
    vi.unstubAllGlobals()
  }
})
